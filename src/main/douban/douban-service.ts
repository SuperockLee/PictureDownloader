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
import { parseMobileMovie, parseMobilePhotoPage } from './mobile-adapter'
import { isSecurityChallengePage, parseMovieDetail, parsePhotoPage } from './parser'

// Douban desktop photo pages use S for stills (剧照), R for posters (海报), and W for wallpapers.
const PHOTO_TYPE: Record<ImageCategory, string> = { still: 'S', poster: 'R', wallpaper: 'W' }
const PAGE_LIMIT = 4 * 1024 * 1024
const PAGE_MAX_PAGES = 100
const MOBILE_API_ROOT = 'https://m.douban.com/rexxar/api/v2/movie'
const MOBILE_PAGE_SIZE = 50
const MOBILE_REQUEST_INTERVAL_MS = 600
const MOBILE_MAX_IMAGES = 20_000
const MOBILE_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.40'
const MOBILE_ENDPOINT: Record<ImageCategory, string> = {
  still: 'photos',
  poster: 'covers',
  wallpaper: 'wallpapers'
}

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
    if (isSecurityChallengePage(page.html)) return this.parseViaMobileApi(normalized)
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

  /**
   * Douban may answer desktop HTML with its sec.douban.com proof-of-work page. We never execute
   * or solve that challenge. Instead, use Douban's own mobile movie endpoints, which expose the
   * same public movie metadata and three photo collections without any credential or bypass.
   */
  private async parseViaMobileApi(normalized: NormalizedMovieInput): Promise<ParseMovieResult> {
    const mobileApiRoot = this.config.mobileApiOrigin ?? MOBILE_API_ROOT
    const intervalMs = this.config.fastDownloads ? 0 : MOBILE_REQUEST_INTERVAL_MS
    let hasRequested = false
    const requestMobile = async (url: string, options: { notFoundCode?: 'MOVIE_NOT_FOUND' } = {}): Promise<unknown> => {
      if (hasRequested && intervalMs > 0) await this.delay(intervalMs)
      hasRequested = true
      return this.fetchMobileJson(url, normalized.id, options)
    }
    const moviePayload = await requestMobile(`${mobileApiRoot}/${normalized.id}`, {
      notFoundCode: 'MOVIE_NOT_FOUND'
    })
    const movie = parseMobileMovie(moviePayload, normalized.id, normalized.canonicalUrl)
    const images: MovieImage[] = []
    for (const category of IMAGE_CATEGORIES) {
      let start = 0
      let total = Number.POSITIVE_INFINITY
      const visitedStarts = new Set<number>()
      for (let pageIndex = 0; pageIndex < PAGE_MAX_PAGES && start < total; pageIndex += 1) {
        if (visitedStarts.has(start)) break
        visitedStarts.add(start)
        const endpoint = MOBILE_ENDPOINT[category]
        const url = `${mobileApiRoot}/${normalized.id}/${endpoint}?start=${start}&count=${MOBILE_PAGE_SIZE}`
        const payload = await requestMobile(url)
        const collection = parseMobilePhotoPage(payload, category, { assetOrigin: this.config.mobileAssetOrigin })
        images.push(...collection.images)
        if (images.length > MOBILE_MAX_IMAGES) throw new AppError('PARSE_FAILED', '豆瓣返回的图片数量超出安全上限。')
        total = collection.total
        if (!collection.returned) break
        start += collection.returned
      }
    }
    return this.secureResult(movie, images)
  }

  private async fetchMobileJson(
    url: string,
    movieId: string,
    options: { notFoundCode?: 'MOVIE_NOT_FOUND' } = {}
  ): Promise<unknown> {
    let lastError: unknown
    const requestOrigin = new URL(url).origin
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let response: Response
      try {
        response = await this.network.fetch(url, {
          signal: AbortSignal.timeout(15_000),
          headers: {
            accept: 'application/json',
            'accept-language': 'zh-CN,zh;q=0.9',
            origin: requestOrigin,
            referer: `${requestOrigin}/movie/subject/${movieId}/`,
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
        throw new AppError(options.notFoundCode ?? 'PARSE_FAILED')
      }
      if (response.status === 403 || response.status === 418) {
        await response.body?.cancel().catch(() => undefined)
        throw new AppError('ACCESS_RESTRICTED')
      }
      if (response.status === 429 || response.status === 408 || response.status >= 500) {
        await response.body?.cancel().catch(() => undefined)
        lastError = new AppError('NETWORK_ERROR', '豆瓣服务暂时不可用。', { context: { status: response.status } })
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
      const body = await this.readLimitedBody(response)
      if (isSecurityChallengePage(body)) throw new AppError('ACCESS_RESTRICTED')
      try {
        return JSON.parse(body) as unknown
      } catch (error) {
        throw new AppError('PARSE_FAILED', undefined, { cause: error })
      }
    }
    throw lastError instanceof AppError ? lastError : new AppError('NETWORK_ERROR', undefined, { cause: lastError })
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
      const { fallbackUrl: rawFallbackUrl, ...rawWithoutFallback } = raw
      const fallbackUrl = rawFallbackUrl && this.imageUrlAllowed(rawFallbackUrl) ? rawFallbackUrl : null
      const sourceUrl = this.sourceUrlAllowed(raw.sourceUrl) ? raw.sourceUrl : movie.detailUrl
      images.push(MovieImageSchema.parse({
        ...rawWithoutFallback,
        originalUrl,
        ...(fallbackUrl ? { fallbackUrl } : {}),
        sourceUrl
      }))
    }
    const safeMovie: Movie = {
      ...movie,
      coverUrl: movie.coverUrl && this.imageUrlAllowed(movie.coverUrl) ? movie.coverUrl : null
    }
    return ParseMovieResultSchema.parse({ movie: safeMovie, images })
  }
}
