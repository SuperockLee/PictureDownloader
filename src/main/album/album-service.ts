import { z } from 'zod'
import { AppError } from '../../shared/errors'
import { MovieImageSchema, ParseAlbumResultSchema, type Album, type MovieImage, type ParseAlbumResult } from '../../shared/models'
import type { RuntimeConfig } from '../app/runtime-config'
import { parseMobilePhotoPage } from '../douban/mobile-adapter'
import type { NetworkClient } from '../network/types'
import { normalizeAlbumInput } from './album-input'

const DEFAULT_API_ROOT = 'https://m.douban.com/rexxar/api/v2/photo_album'
const PAGE_SIZE = 50
const PAGE_INTERVAL_MS = 600
const MAX_IMAGES = 20_000
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.40'

const AlbumDetailSchema = z.object({
  id: z.union([z.string(), z.number().int().positive()]),
  title: z.string().min(1),
  description: z.string().nullable().optional(),
  abstract: z.string().nullable().optional(),
  photos_count: z.number().int().nonnegative().nullable().optional(),
  cover_url: z.string().nullable().optional(),
  privacy: z.string().optional()
}).passthrough()

function hostMatches(hostname: string, suffixes: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return suffixes.some((suffix) => host === suffix.replace(/^\./, '') || host.endsWith(`.${suffix.replace(/^\./, '')}`))
}

export class AlbumService {
  constructor(private readonly network: NetworkClient, private readonly config: RuntimeConfig, private readonly delay: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {}

  async parseAlbum(input: string): Promise<ParseAlbumResult> {
    const normalized = normalizeAlbumInput(input)
    if (!normalized) throw new AppError('INVALID_INPUT', '请输入有效的豆瓣相册链接。')
    const root = this.config.albumApiOrigin ?? DEFAULT_API_ROOT
    const interval = this.config.fastDownloads ? 0 : PAGE_INTERVAL_MS
    let requested = false
    const request = async (url: string, notFoundCode?: 'ORIGINAL_UNAVAILABLE'): Promise<unknown> => {
      if (requested && interval > 0) await this.delay(interval)
      requested = true
      return this.fetchJson(url, normalized.id, notFoundCode)
    }
    const raw = await request(`${root}/${normalized.id}`, 'ORIGINAL_UNAVAILABLE')
    const detail = AlbumDetailSchema.safeParse(raw)
    if (!detail.success || detail.data.privacy === 'private') throw new AppError('ACCESS_RESTRICTED', '这个豆瓣相册不是公开相册，无法解析。')
    const data = detail.data
    const album: Album = {
      id: normalized.id,
      name: data.title.replace(/\s+/g, ' ').trim(),
      description: data.description?.trim() || data.abstract?.trim() || null,
      photoCount: data.photos_count ?? null,
      detailUrl: normalized.canonicalUrl,
      coverUrl: data.cover_url && this.imageAllowed(data.cover_url) ? data.cover_url : null
    }
    const images: MovieImage[] = []
    const seen = new Set<string>()
    let start = 0
    let total = album.photoCount ?? Number.POSITIVE_INFINITY
    for (let page = 0; page < 400 && start < total; page += 1) {
      const payload = await request(`${root}/${normalized.id}/photos?start=${start}&count=${PAGE_SIZE}`)
      const collection = parseMobilePhotoPage(payload, 'still', { assetOrigin: this.config.mobileAssetOrigin })
      for (const image of collection.images) {
        if (seen.has(image.id)) continue
        seen.add(image.id)
        images.push(MovieImageSchema.parse({ ...image, sourceUrl: image.sourceUrl.startsWith('https://') ? image.sourceUrl : album.detailUrl }))
      }
      if (images.length > MAX_IMAGES) throw new AppError('PARSE_FAILED', '相册图片数量超出安全上限。')
      total = collection.total || total
      if (!collection.returned) break
      start += collection.returned
    }
    return ParseAlbumResultSchema.parse({ album, images })
  }

  private imageAllowed(raw: string): boolean {
    try {
      const url = new URL(raw)
      if (!this.config.testMode && url.protocol !== 'https:') return false
      if (this.config.testMode && url.protocol !== 'https:' && url.protocol !== 'http:') return false
      return hostMatches(url.hostname, this.config.allowedImageSuffixes)
    } catch { return false }
  }

  private async fetchJson(url: string, albumId: string, notFoundCode?: 'ORIGINAL_UNAVAILABLE'): Promise<unknown> {
    const origin = new URL(url).origin
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let response: Response
      try {
        response = await this.network.fetch(url, {
          signal: AbortSignal.timeout(15_000),
          headers: { accept: 'application/json', origin, referer: `${origin}/photos/album/${albumId}/`, 'user-agent': MOBILE_UA }
        })
      } catch (error) {
        lastError = error
        if (attempt < 2) { await this.delay(300 * 2 ** attempt); continue }
        throw new AppError(error instanceof Error && /Timeout|Abort/.test(error.name) ? 'NETWORK_TIMEOUT' : 'NETWORK_ERROR', undefined, { cause: error })
      }
      if (response.status === 404) { await response.body?.cancel().catch(() => undefined); throw new AppError(notFoundCode ?? 'PARSE_FAILED') }
      if (response.status === 401 || response.status === 403 || response.status === 418) { await response.body?.cancel().catch(() => undefined); throw new AppError('ACCESS_RESTRICTED', '豆瓣相册暂时无法访问，可能已删除、设为私密或受到访问限制。') }
      if (response.status === 429 || response.status === 408 || response.status >= 500) {
        await response.body?.cancel().catch(() => undefined); lastError = new AppError('NETWORK_ERROR')
        if (attempt < 2) { await this.delay(500 * 2 ** attempt); continue }
        throw lastError
      }
      if (!response.ok) throw new AppError('PARSE_FAILED')
      try { return JSON.parse(await response.text()) as unknown } catch (error) { throw new AppError('PARSE_FAILED', undefined, { cause: error }) }
    }
    throw lastError instanceof AppError ? lastError : new AppError('NETWORK_ERROR', undefined, { cause: lastError })
  }
}
