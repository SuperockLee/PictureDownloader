import { createHash } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { NetworkClient } from '../network/types'
import type { ParseAlbumResult, ParseMovieResult, ParsePersonResult, ParseWebResult } from '../../shared/models'
import { doubanImageHeadersForUrl } from '../network/douban-image-headers'
import type { AdaptiveRequestGate } from '../network/adaptive-request-gate'

interface AllowedMedia {
  thumbnailUrl: string
  originalUrl: string | null
  headers: Record<string, string> | null
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function retryAfterMs(value: string | null, now: number): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined
}

/** Maps opaque renderer IDs to vetted URLs and provides a bounded thumbnail cache. */
export class PreviewService {
  private readonly allowed = new Map<string, AllowedMedia>()
  private readonly lru = new Map<string, number>()
  private cacheBytes = 0

  constructor(
    private readonly network: NetworkClient,
    private readonly cacheDir: string,
    private readonly maxCacheBytes = 128 * 1024 * 1024,
    private readonly requestGate: AdaptiveRequestGate | null = null
  ) {}

  register(result: ParseMovieResult | ParsePersonResult | ParseAlbumResult | ParseWebResult, headers: Record<string, string> | null = null): void {
    this.allowed.clear()
    for (const image of result.images) {
      this.allowed.set(image.id, { thumbnailUrl: image.thumbnailUrl, originalUrl: image.originalUrl, headers })
    }
  }

  registerSearchCandidates(candidates: Array<{ previewId: string; thumbnailUrl: string }>): void {
    this.allowed.clear()
    for (const candidate of candidates) {
      this.allowed.set(candidate.previewId, { thumbnailUrl: candidate.thumbnailUrl, originalUrl: null, headers: null })
    }
  }

  getPreviewUrl(imageId: string, kind: 'thumbnail' | 'original'): string {
    return `app-media://image/${encodeURIComponent(imageId)}?kind=${kind}`
  }

  private resolve(rawUrl: string): { imageId: string; kind: 'thumbnail' | 'original'; url: string; headers: Record<string, string> | null } | null {
    try {
      const parsed = new URL(rawUrl)
      if (parsed.protocol !== 'app-media:' || parsed.hostname !== 'image') return null
      const imageId = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))
      const kind = parsed.searchParams.get('kind') === 'original' ? 'original' : 'thumbnail'
      const media = this.allowed.get(imageId)
      if (!media) return null
      const url = kind === 'original' ? (media.originalUrl ?? media.thumbnailUrl) : media.thumbnailUrl
      return { imageId, kind, url, headers: media.headers ? { ...media.headers } : null }
    } catch {
      return null
    }
  }

  async handle(rawUrl: string, requestSignal?: AbortSignal): Promise<Response> {
    const resolved = this.resolve(rawUrl)
    if (!resolved) return new Response('Not found', { status: 404 })
    if (resolved.kind === 'thumbnail') {
      const cached = await this.readCache(resolved.url)
      if (cached) return new Response(new Uint8Array(cached.data), { headers: { 'content-type': cached.type, 'cache-control': 'private, max-age=3600' } })
    }
    const remainingCooldown = this.requestGate?.cooldownRemaining() ?? 0
    if (remainingCooldown > 0) {
      return new Response('Preview paused after CDN rate limit', {
        status: 503,
        headers: { 'retry-after': String(Math.max(1, Math.ceil(remainingCooldown / 1000))) }
      })
    }
    try {
      const timeoutSignal = AbortSignal.timeout(20_000)
      const combinedSignal = requestSignal ? AbortSignal.any([requestSignal, timeoutSignal]) : timeoutSignal
      const load = async (): Promise<Response> => {
        const result = await this.network.fetch(resolved.url, {
          signal: combinedSignal,
          headers: resolved.headers ?? doubanImageHeadersForUrl(resolved.url)
        })
        const host = new URL(resolved.url).hostname
        if (!result.ok && (host === 'douban.com' || host.endsWith('.douban.com') || host.endsWith('.doubanio.com'))) {
          this.requestGate?.noteThrottle(result.status, retryAfterMs(result.headers.get('retry-after'), Date.now()))
        }
        return result
      }
      const response = this.requestGate ? await this.requestGate.run(combinedSignal, load) : await load()
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        if (response.status === 403 || response.status === 418 || response.status === 429) {
          return new Response('Preview paused after CDN rate limit', { status: 503 })
        }
        return new Response('Preview unavailable', { status: 502 })
      }
      const contentType = response.headers.get('content-type') || 'application/octet-stream'
      if (resolved.kind === 'thumbnail') {
        const bytes = Buffer.from(await response.arrayBuffer())
        if (bytes.length <= 16 * 1024 * 1024) await this.writeCache(resolved.url, bytes, contentType)
        return new Response(new Uint8Array(bytes), { headers: { 'content-type': contentType, 'cache-control': 'private, max-age=3600' } })
      }
      return new Response(response.body, { status: 200, headers: { 'content-type': contentType, 'cache-control': 'private, max-age=300' } })
    } catch {
      return new Response('Preview unavailable', { status: 504 })
    }
  }

  private cachePath(url: string): string {
    return join(this.cacheDir, `${digest(url)}.cache`)
  }

  private typePath(url: string): string {
    return join(this.cacheDir, `${digest(url)}.type`)
  }

  private async readCache(url: string): Promise<{ data: Buffer; type: string } | null> {
    const key = digest(url)
    try {
      const data = await readFile(this.cachePath(url))
      const type = await readFile(this.typePath(url), 'utf8')
      const existing = this.lru.get(key)
      if (existing === undefined) this.cacheBytes += data.length
      this.lru.delete(key)
      this.lru.set(key, data.length)
      while (this.cacheBytes > this.maxCacheBytes && this.lru.size > 1) {
        const oldest = this.lru.keys().next().value as string
        const size = this.lru.get(oldest) ?? 0
        this.lru.delete(oldest)
        this.cacheBytes -= size
        await unlink(join(this.cacheDir, `${oldest}.cache`)).catch(() => undefined)
        await unlink(join(this.cacheDir, `${oldest}.type`)).catch(() => undefined)
      }
      return { data, type: type || 'application/octet-stream' }
    } catch {
      return null
    }
  }

  private async writeCache(url: string, data: Buffer, type: string): Promise<void> {
    try {
      await mkdir(this.cacheDir, { recursive: true })
      const key = digest(url)
      await writeFile(this.cachePath(url), data)
      await writeFile(this.typePath(url), type, 'utf8')
      const previous = this.lru.get(key)
      if (previous !== undefined) this.cacheBytes -= previous
      this.lru.delete(key)
      this.lru.set(key, data.length)
      this.cacheBytes += data.length
      while (this.cacheBytes > this.maxCacheBytes && this.lru.size > 1) {
        const oldest = this.lru.keys().next().value as string
        const size = this.lru.get(oldest) ?? 0
        this.lru.delete(oldest)
        this.cacheBytes -= size
        await unlink(join(this.cacheDir, `${oldest}.cache`)).catch(() => undefined)
        await unlink(join(this.cacheDir, `${oldest}.type`)).catch(() => undefined)
      }
    } catch {
      // A preview cache miss must not prevent displaying the image.
    }
  }
}
