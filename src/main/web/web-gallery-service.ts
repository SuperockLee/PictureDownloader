import { createHash } from 'node:crypto'
import * as cheerio from 'cheerio'
import { AppError } from '../../shared/errors'
import { MovieImageSchema, ParseWebResultSchema, type MovieImage, type ParseWebResult } from '../../shared/models'
import type { RuntimeConfig } from '../app/runtime-config'
import type { NetworkClient } from '../network/types'

const MIN_DIMENSION = 600
const MAX_HTML_BYTES = 3 * 1024 * 1024
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'

export function genericImageHeaders(pageUrl: string): Record<string, string> {
  return {
    accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
    referer: pageUrl,
    'user-agent': BROWSER_UA
  }
}

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (/^(?:127|10)\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true
  const match = /^172\.(\d+)\./.exec(host)
  if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) return true
  return host === '::1' || host === '0:0:0:0:0:0:0:1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')
}

function parseDimension(value: string | undefined): number | null {
  if (!value) return null
  const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/i.exec(value)
  if (!match) return null
  const number = Math.round(Number(match[1]))
  return number > 0 ? number : null
}

function largestSrcsetUrl(srcset: string | undefined): string | null {
  if (!srcset) return null
  let selected: { url: string; score: number } | null = null
  for (const candidate of srcset.split(',')) {
    const [url, descriptor = '1x'] = candidate.trim().split(/\s+/, 2)
    if (!url) continue
    const numeric = Number.parseFloat(descriptor)
    const score = Number.isFinite(numeric) ? numeric : 1
    if (!selected || score > selected.score) selected = { url, score }
  }
  return selected?.url ?? null
}

export class WebGalleryService {
  constructor(private readonly network: NetworkClient, private readonly config: RuntimeConfig) {}

  async parseWeb(rawUrl: string): Promise<ParseWebResult> {
    let input: URL
    try { input = new URL(rawUrl.trim()) } catch { throw new AppError('INVALID_INPUT', '请输入有效的 HTTP 或 HTTPS 网页链接。') }
    if (!['http:', 'https:'].includes(input.protocol) || input.username || input.password) {
      throw new AppError('INVALID_INPUT', '只支持公开的 HTTP 或 HTTPS 网页链接。')
    }
    if (!this.config.testMode && isPrivateHostname(input.hostname)) {
      throw new AppError('INVALID_INPUT', '出于安全考虑，通用网页模式不支持本机或内网地址。')
    }
    let response: Response
    try {
      response = await this.network.fetch(input.toString(), {
        signal: AbortSignal.timeout(15_000),
        headers: { accept: 'text/html,application/xhtml+xml,image/avif,image/webp,image/*,*/*;q=0.8', 'user-agent': BROWSER_UA }
      })
    } catch (error) {
      const timedOut = error instanceof Error && /Timeout|Abort/.test(error.name)
      throw new AppError(timedOut ? 'NETWORK_TIMEOUT' : 'NETWORK_ERROR', undefined, { cause: error })
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined)
      throw new AppError('ACCESS_RESTRICTED', '目标网站拒绝访问该页面。')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new AppError('NETWORK_ERROR', `目标网站返回 HTTP ${response.status}。`, { context: { status: response.status } })
    }
    const finalUrl = response.url || input.toString()
    const finalParsed = new URL(finalUrl)
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    if (contentType.startsWith('image/')) {
      await response.body?.cancel().catch(() => undefined)
      const fileName = decodeURIComponent(finalParsed.pathname.split('/').pop() || '') || finalParsed.hostname
      const web = { title: fileName.replace(/\.[^.]+$/, '') || finalParsed.hostname, pageUrl: finalUrl, host: finalParsed.host }
      return ParseWebResultSchema.parse({ web, images: [this.image(fileName, finalUrl, finalUrl, finalUrl, null, null)] })
    }
    const html = await this.readHtml(response)
    return this.parseHtml(html, finalUrl)
  }

  private async readHtml(response: Response): Promise<string> {
    if (!response.body) return ''
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const next = await reader.read()
        if (next.done) break
        total += next.value.byteLength
        if (total > MAX_HTML_BYTES) { await reader.cancel(); throw new AppError('PARSE_FAILED', '网页内容过大，无法安全解析。') }
        chunks.push(next.value)
      }
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError('NETWORK_ERROR', undefined, { cause: error })
    }
    const combined = new Uint8Array(total); let offset = 0
    for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.byteLength }
    return new TextDecoder('utf-8').decode(combined)
  }

  parseHtml(html: string, pageUrl: string): ParseWebResult {
    const $ = cheerio.load(html)
    const page = new URL(pageUrl)
    if (page.hostname === 'cnu.cc' || page.hostname.endsWith('.cnu.cc')) {
      const embedded = $('#imgs_json').first().text().trim()
      if (embedded) {
        try {
          const parsed = JSON.parse(embedded) as unknown
          if (Array.isArray(parsed)) {
            const images: MovieImage[] = []
            const seen = new Set<string>()
            for (const item of parsed) {
              if (!item || typeof item !== 'object') continue
              const record = item as { img?: unknown; width?: unknown; height?: unknown }
              if (typeof record.img !== 'string' || !record.img.trim()) continue
              const width = typeof record.width === 'number' && record.width > 0 ? Math.round(record.width) : null
              const height = typeof record.height === 'number' && record.height > 0 ? Math.round(record.height) : null
              if ((width !== null && width < MIN_DIMENSION) || (height !== null && height < MIN_DIMENSION)) continue
              const path = record.img.trim().replace(/^\/+/, '')
              if (path.includes('..')) continue
              const originalUrl = `http://imgoss.cnu.cc/${path}?x-oss-process=style/content`
              if (seen.has(originalUrl)) continue
              seen.add(originalUrl)
              images.push(this.image(`CNU image ${images.length + 1}`, originalUrl, originalUrl, pageUrl, width, height))
            }
            if (images.length) {
              const title = $('.work-title').first().text().replace(/\s+/g, ' ').trim() || $('title').first().text().replace(/\s+/g, ' ').trim() || page.hostname
              return ParseWebResultSchema.parse({ web: { title, pageUrl, host: page.host }, images })
            }
          }
        } catch {
          // Fall through to ordinary HTML image extraction when embedded data is malformed.
        }
      }
    }
    const rawTitle = $('meta[property="og:title"]').attr('content') || $('title').first().text() || $('h1').first().text() || new URL(pageUrl).hostname
    const title = rawTitle.replace(/\s+/g, ' ').trim().slice(0, 256) || new URL(pageUrl).hostname
    const images: MovieImage[] = []
    const seen = new Set<string>()
    for (const element of $('img, source').toArray()) {
      const node = $(element)
      const rawSource = node.attr('data-original') || node.attr('data-src') || node.attr('data-lazy-src') || largestSrcsetUrl(node.attr('srcset') || node.attr('data-srcset')) || node.attr('src')
      if (!rawSource || rawSource.startsWith('data:')) continue
      let imageUrl: URL
      try { imageUrl = new URL(rawSource.trim(), pageUrl) } catch { continue }
      if (!['http:', 'https:'].includes(imageUrl.protocol) || imageUrl.username || imageUrl.password) continue
      if (!this.config.testMode && isPrivateHostname(imageUrl.hostname)) continue
      imageUrl.hash = ''
      const absolute = imageUrl.toString()
      if (seen.has(absolute)) continue
      const width = parseDimension(node.attr('width'))
      const height = parseDimension(node.attr('height'))
      if ((width !== null && width < MIN_DIMENSION) || (height !== null && height < MIN_DIMENSION)) continue
      seen.add(absolute)
      const alt = node.attr('alt') || `image-${images.length + 1}`
      images.push(this.image(alt, absolute, absolute, pageUrl, width, height))
      if (images.length >= 5000) break
    }
    return ParseWebResultSchema.parse({ web: { title, pageUrl, host: new URL(pageUrl).host }, images })
  }

  private image(title: string, thumbnailUrl: string, originalUrl: string, sourceUrl: string, width: number | null, height: number | null): MovieImage {
    const id = `web-${createHash('sha1').update(originalUrl).digest('hex').slice(0, 20)}`
    return MovieImageSchema.parse({ id, category: 'still', thumbnailUrl, originalUrl, sourceUrl, width, height, fileNameHint: title })
  }
}
