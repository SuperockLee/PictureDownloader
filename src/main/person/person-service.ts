import { AppError } from '../../shared/errors'
import {
  MovieImageSchema,
  ParsePersonResultSchema,
  type MovieImage,
  type ParsePersonResult,
  type Person
} from '../../shared/models'
import type { RuntimeConfig } from '../app/runtime-config'
import { parseMobilePhotoPage } from '../douban/mobile-adapter'
import type { NetworkClient } from '../network/types'
import { parsePersonDetail, parsePersonageDetail } from './person-adapter'
import { normalizePersonInput } from './person-input'

const DEFAULT_PERSON_API_ROOT = 'https://m.douban.com/rexxar/api/v2/celebrity'
const DEFAULT_PERSONAGE_API_ROOT = 'https://m.douban.com/rexxar/api/v2/personage'
const PAGE_SIZE = 50
const PAGE_INTERVAL_MS = 600
const MAX_PAGES = 400
const MAX_IMAGES = 20_000
const MOBILE_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.40'

function hostMatches(hostname: string, suffixes: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return suffixes.some((suffix) => {
    const clean = suffix.toLowerCase().replace(/^\./, '')
    return host === clean || host.endsWith(`.${clean}`)
  })
}

export class PersonService {
  constructor(
    private readonly network: NetworkClient,
    private readonly config: RuntimeConfig,
    private readonly delay: (milliseconds: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  ) {}

  async parsePerson(rawInput: string): Promise<ParsePersonResult> {
    const normalized = normalizePersonInput(rawInput)
    const root = this.config.personApiOrigin ?? DEFAULT_PERSON_API_ROOT
    const interval = this.config.fastDownloads ? 0 : PAGE_INTERVAL_MS
    let requested = false
    let refererPath = `/movie/celebrity/${normalized.id}/`
    const request = async (url: string, notFoundCode?: 'MOVIE_NOT_FOUND', path = refererPath): Promise<unknown> => {
      if (requested && interval > 0) await this.delay(interval)
      requested = true
      return this.fetchJson(url, path, notFoundCode)
    }

    let galleryId = normalized.id
    let person: Person
    if (normalized.kind === 'personage') {
      const personageRoot = this.config.personageApiOrigin ?? DEFAULT_PERSONAGE_API_ROOT
      const detail = await request(`${personageRoot}/${normalized.id}`, 'MOVIE_NOT_FOUND', `/personage/${normalized.id}/`)
      const mapped = parsePersonageDetail(detail, normalized.canonicalUrl)
      galleryId = mapped.celebrityId
      refererPath = `/movie/celebrity/${galleryId}/`
      person = mapped.person
    } else {
      const detail = await request(`${root}/${normalized.id}`, 'MOVIE_NOT_FOUND')
      person = parsePersonDetail(detail, normalized.id, normalized.canonicalUrl)
    }
    const images: Array<{ image: MovieImage; createTime: string | null; discoveredOrder: number }> = []
    const seen = new Set<string>()
    let start = 0
    let total = Number.POSITIVE_INFINITY
    for (let page = 0; page < MAX_PAGES && start < total; page += 1) {
      const payload = await request(`${root}/${galleryId}/photos?start=${start}&count=${PAGE_SIZE}`)
      const collection = parseMobilePhotoPage(payload, 'still', { assetOrigin: this.config.mobileAssetOrigin, withTimestamps: true })
      for (const image of collection.images) {
        if (seen.has(image.id)) continue
        seen.add(image.id)
        images.push({ image, createTime: collection.timestamps?.[image.id] ?? null, discoveredOrder: images.length })
      }
      if (images.length > MAX_IMAGES) throw new AppError('PARSE_FAILED', '豆瓣返回的图片数量超出安全上限。')
      total = collection.total
      if (!collection.returned) break
      start += collection.returned
    }
    const timestamp = (value: string | null): number | null => {
      if (!value) return null
      const parsed = Date.parse(value.replace(' ', 'T'))
      return Number.isFinite(parsed) ? parsed : null
    }
    images.sort((left, right) => {
      const leftTime = timestamp(left.createTime)
      const rightTime = timestamp(right.createTime)
      if (leftTime !== null && rightTime !== null && leftTime !== rightTime) return rightTime - leftTime
      if (leftTime !== null && rightTime === null) return -1
      if (leftTime === null && rightTime !== null) return 1
      return left.discoveredOrder - right.discoveredOrder
    })
    return this.secureResult(person, images.map((entry) => entry.image))
  }

  private async fetchJson(url: string, refererPath: string, notFoundCode?: 'MOVIE_NOT_FOUND'): Promise<unknown> {
    const requestOrigin = new URL(url).origin
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let response: Response
      try {
        response = await this.network.fetch(url, {
          signal: AbortSignal.timeout(15_000),
          headers: {
            accept: 'application/json',
            'accept-language': 'zh-CN,zh;q=0.9',
            origin: requestOrigin,
            referer: `${requestOrigin}${refererPath}`,
            'user-agent': MOBILE_USER_AGENT
          }
        })
      } catch (error) {
        lastError = error
        if (attempt < 2) {
          await this.delay(300 * 2 ** attempt)
          continue
        }
        const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
        throw new AppError(timedOut ? 'NETWORK_TIMEOUT' : 'NETWORK_ERROR', undefined, { cause: error })
      }
      if (response.status === 401 || response.headers.get('x-douban-login-required') === '1') {
        await response.body?.cancel().catch(() => undefined)
        throw new AppError('LOGIN_REQUIRED')
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined)
        throw new AppError(notFoundCode ?? 'PARSE_FAILED')
      }
      if (response.status === 403 || response.status === 418) {
        await response.body?.cancel().catch(() => undefined)
        throw new AppError('ACCESS_RESTRICTED')
      }
      if (response.status === 429 || response.status === 408 || response.status >= 500) {
        await response.body?.cancel().catch(() => undefined)
        lastError = new AppError('NETWORK_ERROR', '豆瓣服务暂时不可用。', { context: { status: response.status } })
        if (attempt < 2) {
          await this.delay(500 * 2 ** attempt)
          continue
        }
        throw lastError
      }
      if (response.status < 200 || response.status >= 300) throw new AppError('PARSE_FAILED', undefined, { context: { status: response.status } })
      const text = await response.text()
      try {
        return JSON.parse(text) as unknown
      } catch (error) {
        throw new AppError('PARSE_FAILED', undefined, { cause: error })
      }
    }
    throw lastError instanceof AppError ? lastError : new AppError('NETWORK_ERROR', undefined, { cause: lastError })
  }

  private imageAllowed(raw: string | null): boolean {
    if (!raw) return false
    try {
      const url = new URL(raw)
      if (!this.config.testMode && url.protocol !== 'https:') return false
      if (this.config.testMode && url.protocol !== 'https:' && url.protocol !== 'http:') return false
      return hostMatches(url.hostname, this.config.allowedImageSuffixes)
    } catch {
      return false
    }
  }

  private sourceAllowed(raw: string): boolean {
    try {
      const url = new URL(raw)
      return url.protocol === 'https:' && hostMatches(url.hostname, ['douban.com'])
    } catch {
      return false
    }
  }

  private secureResult(person: Person, rawImages: MovieImage[]): ParsePersonResult {
    const images: MovieImage[] = []
    for (const raw of rawImages) {
      if (!this.imageAllowed(raw.thumbnailUrl)) continue
      const { fallbackUrl: rawFallbackUrl, ...rawWithoutFallback } = raw
      const fallbackUrl = rawFallbackUrl && this.imageAllowed(rawFallbackUrl) ? rawFallbackUrl : null
      images.push(MovieImageSchema.parse({
        ...rawWithoutFallback,
        originalUrl: this.imageAllowed(raw.originalUrl) ? raw.originalUrl : null,
        ...(fallbackUrl ? { fallbackUrl } : {}),
        sourceUrl: this.sourceAllowed(raw.sourceUrl) ? raw.sourceUrl : person.detailUrl
      }))
    }
    return ParsePersonResultSchema.parse({
      person: { ...person, coverUrl: this.imageAllowed(person.coverUrl) ? person.coverUrl : null },
      images
    })
  }
}
