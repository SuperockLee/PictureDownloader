import { AppError } from '../../shared/errors'
import {
  IMAGE_CATEGORIES,
  MovieImageSchema,
  ParseMovieResultSchema,
  type ImageCategory,
  type Movie,
  type MovieImage,
  type ParseMovieResult
} from '../../shared/models'
import type { NetworkClient } from '../network/types'
import type { RuntimeConfig } from '../app/runtime-config'
import { normalizeMovieInput, type NormalizedMovieInput } from './input'
import { parseMovieDetail, parsePhotoPage } from './parser'

const PHOTO_TYPE: Record<ImageCategory, string> = { still: 'R', poster: 'S', wallpaper: 'W' }
const PAGE_LIMIT = 4 * 1024 * 1024
const PAGE_MAX_PAGES = 100

function hostMatches(hostname: string, suffixes: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return suffixes.some((suffix) => {
    const clean = suffix.toLowerCase().replace(/^\./, '')
    return host === clean || host.endsWith(`.${clean}`)
  })
}

export class DoubanService {
  constructor(
    private readonly network: NetworkClient,
    private readonly config: RuntimeConfig,
    private readonly delay: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  ) {}

  async parseMovie(rawInput: string): Promise<ParseMovieResult> {
    const normalized = normalizeMovieInput(rawInput)
    const detailUrl = this.targetDetailUrl(normalized)
    const page = await this.fetchPage(detailUrl, { notFoundCode: 'MOVIE_NOT_FOUND' })
    if (!page) throw new AppError('MOVIE_NOT_FOUND')
    const parsed = parseMovieDetail(page.html, normalized)
    let images: MovieImage[]
    if (parsed.embeddedImages !== null) {
      images = parsed.embeddedImages
    } else {
      images = []
      for (const category of IMAGE_CATEGORIES) {
        images.push(...(await this.fetchCategory(normalized, category)))
      }
    }
    return this.secureResult(parsed.movie, images)
  }

  private targetDetailUrl(normalized: NormalizedMovieInput): string {
    return this.config.detailOrigin
      ? new URL(`/subject/${normalized.id}/`, this.config.detailOrigin).toString()
      : normalized.canonicalUrl
  }

  private async fetchCategory(normalized: NormalizedMovieInput, category: ImageCategory): Promise<MovieImage[]> {
    const base = this.config.photoOrigin ?? 'https://movie.douban.com'
    let url = new URL(`/subject/${normalized.id}/photos?type=${PHOTO_TYPE[category]}`, base).toString()
    const collected: MovieImage[] = []
    const visited = new Set<string>()
    for (let pageIndex = 0; pageIndex < PAGE_MAX_PAGES; pageIndex += 1) {
      if (visited.has(url)) break
      visited.add(url)
      const page = await this.fetchPage(url, { allowNotFound: pageIndex === 0 })
      if (!page) break
      const parsed = parsePhotoPage(page.html, category, page.url, normalized.canonicalUrl)
      collected.push(...parsed.images)
      if (!parsed.nextPageUrl) break
      if (this.config.photoOrigin) {
        const next = new URL(parsed.nextPageUrl)
        url = new URL(`${next.pathname}${next.search}`, this.config.photoOrigin).toString()
      } else {
        url = parsed.nextPageUrl
      }
    }
    return collected
  }

  private async fetchPage(
    url: string,
    options: { allowNotFound?: boolean; notFoundCode?: 'MOVIE_NOT_FOUND' } = {}
  ): Promise<{ html: string; url: string } | null> {
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let response: Response
      try {
        response = await this.network.fetch(url, {
          signal: AbortSignal.timeout(15_000),
          headers: { accept: 'text/html,application/xhtml+xml' }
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

      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined)
        if (options.allowNotFound) return null
        throw new AppError(options.notFoundCode ?? 'PARSE_FAILED')
      }
      if (response.status === 429 || response.status === 408 || response.status >= 500) {
        await response.body?.cancel().catch(() => undefined)
        lastError = new AppError('NETWORK_ERROR', '豆瓣页面暂时不可用。', { context: { status: response.status } })
        if (attempt < 2) {
          await this.delay(300 * 2 ** attempt)
          continue
        }
        throw lastError
      }
      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel().catch(() => undefined)
        throw new AppError('PARSE_FAILED', undefined, { context: { status: response.status } })
      }
      const html = await this.readLimitedBody(response)
      return { html, url: response.url || url }
    }
    throw lastError instanceof AppError ? lastError : new AppError('NETWORK_ERROR', undefined, { cause: lastError })
  }

  private async readLimitedBody(response: Response): Promise<string> {
    if (!response.body) throw new AppError('PARSE_FAILED')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const next = await reader.read()
        if (next.done) break
        total += next.value.byteLength
        if (total > PAGE_LIMIT) {
          await reader.cancel()
          throw new AppError('PARSE_FAILED', '豆瓣页面内容过大，无法安全解析。')
        }
        chunks.push(next.value)
      }
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError('NETWORK_ERROR', undefined, { cause: error })
    }
    const combined = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      combined.set(chunk, offset)
      offset += chunk.byteLength
    }
    return new TextDecoder('utf-8').decode(combined)
  }

  private imageUrlAllowed(raw: string | null): boolean {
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

  private sourceUrlAllowed(raw: string): boolean {
    try {
      const url = new URL(raw)
      if (!this.config.testMode && url.protocol !== 'https:') return false
      return hostMatches(url.hostname, this.config.allowedSourceSuffixes)
    } catch {
      return false
    }
  }

  private secureResult(movie: Movie, rawImages: MovieImage[]): ParseMovieResult {
    const seen = new Set<string>()
    const images: MovieImage[] = []
    for (const raw of rawImages) {
      if (seen.has(raw.id) || !this.imageUrlAllowed(raw.thumbnailUrl)) continue
      seen.add(raw.id)
      const originalUrl = raw.originalUrl && this.imageUrlAllowed(raw.originalUrl) ? raw.originalUrl : null
      const sourceUrl = this.sourceUrlAllowed(raw.sourceUrl) ? raw.sourceUrl : movie.detailUrl
      images.push(MovieImageSchema.parse({ ...raw, originalUrl, sourceUrl }))
    }
    const safeMovie: Movie = {
      ...movie,
      coverUrl: movie.coverUrl && this.imageUrlAllowed(movie.coverUrl) ? movie.coverUrl : null
    }
    return ParseMovieResultSchema.parse({ movie: safeMovie, images })
  }
}
