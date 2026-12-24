import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { NetworkClient } from '../network/types'
import type { ParseMovieResult } from '../../shared/models'
import { doubanImageHeadersForUrl } from '../network/douban-image-headers'

interface AllowedMedia {
  thumbnailUrl: string
  originalUrl: string | null
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** Maps opaque renderer IDs to vetted URLs and provides a bounded thumbnail cache. */
export class PreviewService {
  private readonly allowed = new Map<string, AllowedMedia>()
  private readonly lru = new Map<string, number>()
  private cacheBytes = 0

  constructor(
    private readonly network: NetworkClient,
    private readonly cacheDir: string,
    private readonly maxCacheBytes = 128 * 1024 * 1024
  ) {}

  register(result: ParseMovieResult): void {
    this.allowed.clear()
    for (const image of result.images) {
      this.allowed.set(image.id, { thumbnailUrl: image.thumbnailUrl, originalUrl: image.originalUrl })
    }
  }

  getPreviewUrl(imageId: string, kind: 'thumbnail' | 'original'): string {
    return `app-media://image/${encodeURIComponent(imageId)}?kind=${kind}`
  }

  private resolve(rawUrl: string): { imageId: string; kind: 'thumbnail' | 'original'; url: string } | null {
    try {
      const parsed = new URL(rawUrl)
      if (parsed.protocol !== 'app-media:' || parsed.hostname !== 'image') return null
      const imageId = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))
      const kind = parsed.searchParams.get('kind') === 'original' ? 'original' : 'thumbnail'
      const media = this.allowed.get(imageId)
      if (!media) return null
      const url = kind === 'original' ? (media.originalUrl ?? media.thumbnailUrl) : media.thumbnailUrl
      return { imageId, kind, url }
    } catch {
      return null
    }
  }

  async handle(rawUrl: string): Promise<Response> {
    const resolved = this.resolve(rawUrl)
    if (!resolved) return new Response('Not found', { status: 404 })
    if (resolved.kind === 'thumbnail') {
      const cached = await this.readCache(resolved.url)
      if (cached) return new Response(new Uint8Array(cached.data), { headers: { 'content-type': cached.type, 'cache-control': 'private, max-age=3600' } })
    }
    try {
      const response = await this.network.fetch(resolved.url, {
        signal: AbortSignal.timeout(20_000),
        headers: doubanImageHeadersForUrl(resolved.url)
      })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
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
