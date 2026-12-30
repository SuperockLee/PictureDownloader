import { createHash } from 'node:crypto'
import * as cheerio from 'cheerio'
import { z } from 'zod'
import { AppError } from '../../shared/errors'
import {
  ImageCategorySchema,
  MovieImageSchema,
  MovieSchema,
  type ImageCategory,
  type Movie,
  type MovieImage
} from '../../shared/models'
import type { NormalizedMovieInput } from './input'

const EmbeddedImageSchema = z
  .object({
    id: z.union([z.string(), z.number()]).optional(),
    category: ImageCategorySchema,
    thumbnailUrl: z.string().min(1),
    originalUrl: z.string().min(1).nullable().optional(),
    sourceUrl: z.string().min(1).optional(),
    width: z.number().int().positive().nullable().optional(),
    height: z.number().int().positive().nullable().optional(),
    fileNameHint: z.string().nullable().optional()
  })
  .strict()

const EmbeddedDataSchema = z
  .object({
    name: z.string().min(1).optional(),
    year: z.number().int().optional(),
    coverUrl: z.string().min(1).nullable().optional(),
    images: z.array(EmbeddedImageSchema).optional()
  })
  .strict()

export interface ParsedDetail {
  movie: Movie
  embeddedImages: MovieImage[] | null
}

function stableId(value: string): string {
  return `img-${createHash('sha1').update(value).digest('hex').slice(0, 16)}`
}

function emptyToNull(value: string | undefined | null): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

function parseYear(text: string | null | undefined): number | null {
  if (!text) return null
  const match = /\b(18\d{2}|19\d{2}|20\d{2}|21\d{2})\b/.exec(text)
  if (!match) return null
  const year = Number(match[1])
  return year >= 1800 && year <= 2300 ? year : null
}

function jsonLdMovie($: cheerio.CheerioAPI): Record<string, unknown> | null {
  for (const element of $('script[type="application/ld+json"]').toArray()) {
    const raw = $(element).text().trim()
    if (!raw) continue
    try {
      const parsed: unknown = JSON.parse(raw)
      const candidates = Array.isArray(parsed) ? parsed : [parsed]
      for (const candidate of candidates) {
        if (!candidate || typeof candidate !== 'object') continue
        const record = candidate as Record<string, unknown>
        const types = Array.isArray(record['@type']) ? record['@type'] : [record['@type']]
        if (types.some((item) => typeof item === 'string' && /movie/i.test(item))) return record
      }
    } catch {
      // Generic JSON-LD blocks are optional; HTML fallbacks below remain usable.
    }
  }
  return null
}

function isMissingPage(html: string): boolean {
  return /页面不存在|没有找到(?:该|这部)?(?:电影|影片)|subject not found|movie not found/i.test(html)
}

export function isExplicitLoginHtml(html: string): boolean {
  const sample = html.slice(0, 65536)
  return /accounts\/login|passport\/login/.test(sample) && /登录豆瓣|豆瓣登录|login-form|id=["']login(?:-form)?["']/i.test(sample)
}

/** Douban's anti-automation page is a self-submitting proof-of-work form at sec.douban.com. */
export function isSecurityChallengePage(html: string): boolean {
  const sample = html.slice(0, 65536)
  return (
    /<form[^>]+(?:id|name)=["']sec["'][^>]*>/i.test(sample) &&
    /<(?:input|script)[^>]*(?:name|id)=["'](?:tok|cha|sol)["']/i.test(sample) &&
    /(?:action=["'][^"']*\/c["']|sec\.douban\.com|sha512\s*\()/i.test(sample)
  )
}

export function parseMovieDetail(html: string, normalized: NormalizedMovieInput): ParsedDetail {
  if (isMissingPage(html)) throw new AppError('MOVIE_NOT_FOUND')
  if (isExplicitLoginHtml(html)) throw new AppError('LOGIN_REQUIRED')

  const $ = cheerio.load(html)
  const ld = jsonLdMovie($)
  let embedded: z.infer<typeof EmbeddedDataSchema> | null = null
  const embeddedNode = $('script#douban-tp-data[type="application/json"]').first()
  if (embeddedNode.length) {
    try {
      embedded = EmbeddedDataSchema.parse(JSON.parse(embeddedNode.text()))
    } catch (error) {
      throw new AppError('PARSE_FAILED', undefined, { cause: error })
    }
  }

  const htmlName = $('h1 span[property="v:itemreviewed"]').first().text().trim() || $('h1').first().text().trim()
  const ldName = typeof ld?.name === 'string' ? ld.name.trim() : ''
  const name = (embedded?.name || ldName || htmlName).replace(/\s+/g, ' ').trim()
  if (!name) throw new AppError('PARSE_FAILED')

  const release =
    $('span[property="v:initialReleaseDate"]').first().attr('content') ||
    $('span[property="v:initialReleaseDate"]').first().text() ||
    (typeof ld?.datePublished === 'string' ? ld.datePublished : null)
  const yearText = $('h1 .year').first().text() || release || ''
  const year = embedded?.year ?? parseYear(yearText) ?? parseYear(name)

  let cover = embedded?.coverUrl ?? null
  if (!cover) {
    const ldImage = ld?.image
    if (typeof ldImage === 'string') cover = ldImage
    else if (ldImage && typeof ldImage === 'object' && 'url' in ldImage) {
      const url = (ldImage as { url?: unknown }).url
      cover = typeof url === 'string' ? url : null
    }
  }
  cover ||= $('meta[property="og:image"]').attr('content') || $('img[rel="v:image"]').attr('src') || null

  const movie = MovieSchema.parse({
    id: normalized.id,
    name,
    year,
    detailUrl: normalized.canonicalUrl,
    coverUrl: cover
  })

  let embeddedImages: MovieImage[] | null = null
  if (embedded) {
    embeddedImages = []
    const seen = new Set<string>()
    for (const raw of embedded.images ?? []) {
      const thumbnailUrl = raw.thumbnailUrl.trim()
      const originalUrl = emptyToNull(raw.originalUrl ?? null)
      const sourceUrl = raw.sourceUrl?.trim() || normalized.canonicalUrl
      const id = raw.id !== undefined && String(raw.id).trim() ? String(raw.id).trim() : stableId(originalUrl || thumbnailUrl || sourceUrl)
      if (seen.has(id)) continue
      seen.add(id)
      embeddedImages.push(
        MovieImageSchema.parse({
          id,
          category: raw.category,
          thumbnailUrl,
          originalUrl,
          sourceUrl,
          width: raw.width ?? null,
          height: raw.height ?? null,
          fileNameHint: raw.fileNameHint ?? null
        })
      )
    }
  }

  return { movie, embeddedImages }
}

/** Heuristic for real Douban photo grids; explicit data-original always takes priority. */
export function deriveOriginalFromThumbnail(thumbnailUrl: string): string | null {
  try {
    const url = new URL(thumbnailUrl)
    const match = /^\/view\/photo\/([^/]+)\/([^/]+)\/(.+)$/.exec(url.pathname)
    if (!match) return null
    const size = match[1]
    if (!/^(?:s|m|l|raw|small|median|large|s_ratio|s_ratio_poster|m_ratio_poster|albumicon|photoicon)$/.test(size)) return null
    // Use the canonical CDN shard that serves raw originals reliably to Electron.
    return `https://img1.doubanio.com/view/photo/raw/${match[2]}/${match[3]}`
  } catch {
    return null
  }
}

/** Derives Douban's largest resized image for fallback when the raw object is gone. */
export function deriveLargeFromThumbnail(thumbnailUrl: string): string | null {
  try {
    const url = new URL(thumbnailUrl)
    if (!/^img\d+\.doubanio\.com$/i.test(url.hostname)) return null
    const match = /^\/view\/photo\/(s|m|l|raw|small|median|large|s_ratio|s_ratio_poster|m_ratio_poster|albumicon|photoicon)\/([^/]+)\/(.+)$/.exec(url.pathname)
    if (!match) return null
    return `https://img3.doubanio.com/view/photo/l/${match[2]}/${match[3]}`
  } catch {
    return null
  }
}

function integerAttribute($: cheerio.CheerioAPI, element: object, name: string): number | null {
  const raw = $(element as never).attr(name)
  if (!raw || !/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

export interface ParsedPhotoPage {
  images: MovieImage[]
  nextPageUrl: string | null
}

export function parsePhotoPage(html: string, category: ImageCategory, pageUrl: string, detailUrl: string): ParsedPhotoPage {
  if (isExplicitLoginHtml(html)) throw new AppError('LOGIN_REQUIRED')
  const $ = cheerio.load(html)
  const images: MovieImage[] = []
  const seen = new Set<string>()
  const rows = $('[data-photo-list] li, .photo-list li, ul.poster-col3 li').toArray()

  for (const row of rows) {
    const li = $(row)
    const anchor = li.find('a[href*="/photos/photo/"]').first()
    const img = li.find('img').first()
    const thumbnail = (img.attr('data-src') || img.attr('src') || '').trim()
    if (!thumbnail) continue
    const explicitOriginal = emptyToNull(li.find('[data-original]').first().attr('data-original'))
    const originalUrl = explicitOriginal || deriveOriginalFromThumbnail(thumbnail)
    const fallbackUrl = deriveLargeFromThumbnail(thumbnail)
    const distinctFallbackUrl = fallbackUrl && fallbackUrl !== originalUrl ? fallbackUrl : null
    const href = anchor.attr('href') || ''
    let sourceUrl: string
    try {
      sourceUrl = new URL(href, pageUrl).toString()
    } catch {
      sourceUrl = detailUrl
    }
    const photoMatch = /\/photos\/photo\/(\d+)/.exec(sourceUrl)
    const pathBase = (() => {
      try {
        return new URL(originalUrl || thumbnail).pathname.split('/').pop()?.replace(/\.[^.]+$/, '') || ''
      } catch {
        return ''
      }
    })()
    const id = photoMatch ? `douban-${photoMatch[1]}` : stableId(pathBase || originalUrl || thumbnail)
    if (seen.has(id)) continue
    seen.add(id)
    images.push(
      MovieImageSchema.parse({
        id,
        category,
        thumbnailUrl: thumbnail,
        originalUrl,
        ...(distinctFallbackUrl ? { fallbackUrl: distinctFallbackUrl } : {}),
        sourceUrl,
        width: integerAttribute($, row, 'data-width'),
        height: integerAttribute($, row, 'data-height'),
        fileNameHint: null
      })
    )
  }

  const nextHref =
    $('link[rel="next"]').first().attr('href') ||
    $('.paginator a.next, .paginator .next a').first().attr('href') ||
    null
  let nextPageUrl: string | null = null
  if (nextHref) {
    try {
      const next = new URL(nextHref, pageUrl)
      if (next.hostname === new URL(pageUrl).hostname) nextPageUrl = next.toString()
    } catch {
      nextPageUrl = null
    }
  }
  return { images, nextPageUrl }
}
