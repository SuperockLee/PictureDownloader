import { z } from 'zod'
import { AppError } from '../../shared/errors'
import {
  MovieImageSchema,
  MovieSchema,
  type ImageCategory,
  type Movie,
  type MovieImage
} from '../../shared/models'

const AssetSchema = z
  .object({
    url: z.string().min(1),
    width: z.number().int().positive().nullable().optional(),
    height: z.number().int().positive().nullable().optional()
  })
  .passthrough()

const MobileImageSchema = z
  .object({
    large: AssetSchema.nullable().optional(),
    normal: AssetSchema.nullable().optional(),
    small: AssetSchema.nullable().optional(),
    raw: z.union([AssetSchema, z.string().min(1)]).nullable().optional()
  })
  .passthrough()

const MobilePhotoSchema = z
  .object({
    id: z.union([z.string().min(1), z.number().int().positive()]),
    url: z.string().min(1).nullable().optional(),
    create_time: z.string().nullable().optional(),
    image: MobileImageSchema
  })
  .passthrough()

const MobileMovieSchema = z
  .object({
    id: z.union([z.string().min(1), z.number().int().positive()]),
    title: z.string().min(1),
    year: z.union([z.string(), z.number().int()]).nullable().optional(),
    cover_url: z.string().min(1).nullable().optional(),
    url: z.string().min(1).nullable().optional()
  })
  .passthrough()

const MobileCollectionSchema = z
  .object({
    start: z.number().int().nonnegative().optional().default(0),
    count: z.number().int().nonnegative().optional().default(0),
    total: z.number().int().nonnegative().optional().default(0),
    photos: z.array(MobilePhotoSchema).optional().default([])
  })
  .passthrough()

export interface MobileCollection {
  images: MovieImage[]
  total: number
  start: number
  returned: number
  timestamps?: Record<string, string | null>
}

export interface MobileParseOptions {
  /** Controlled E2E builds remap CDN origins to a local mock server while preserving paths. */
  assetOrigin?: string | null
  withTimestamps?: boolean
}

function rewriteAssetUrl(url: string | null, options: MobileParseOptions): string | null {
  if (!url || !options.assetOrigin) return url
  const origin = options.assetOrigin.replace(/\/+$/, '')
  const parsed = new URL(url)
  return `${origin}${parsed.pathname}${parsed.search}`
}

function reliableThumbnailUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl)
    if (/^img\d+\.doubanio\.com$/i.test(url.hostname) && /^\/view\/photo\/(?:s|small|m|normal)\//.test(url.pathname)) {
      url.hostname = 'img1.doubanio.com'
      return url.toString()
    }
  } catch {
    // The model schema will reject an invalid URL shape later.
  }
  return rawUrl
}

function stableLargeAssetUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl)
    if (!/(^|\.)doubanio\.com$/i.test(url.hostname)) return rawUrl
    const match = /^\/view\/photo\/(?:l|large)\/(public|movie_poster|celebrity)\/([^/]+)$/.exec(url.pathname)
    if (!match) return rawUrl
    // img1's resized-large object can be absent for older photos; img3 consistently serves the same /l/ object.
    return `https://img3.doubanio.com/view/photo/l/${match[1]}/${match[2]}`
  } catch {
    return rawUrl
  }
}

function parseYear(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null
  const match = /(?:18|19|20|21)\d{2}/.exec(String(value))
  if (!match) return null
  const year = Number(match[0])
  return year >= 1800 && year <= 2300 ? year : null
}

export function parseMobileMovie(payload: unknown, expectedId: string, canonicalDetailUrl: string): Movie {
  const parsed = MobileMovieSchema.safeParse(payload)
  if (!parsed.success) throw new AppError('PARSE_FAILED', undefined, { cause: parsed.error })
  const data = parsed.data
  const id = String(data.id)
  if (id !== expectedId) throw new AppError('PARSE_FAILED')
  return MovieSchema.parse({
    id,
    name: data.title.replace(/\s+/g, ' ').trim(),
    year: parseYear(data.year),
    detailUrl: canonicalDetailUrl,
    coverUrl: data.cover_url?.trim() || null
  })
}

/**
 * Anonymous mobile responses return raw=null. The original img2/img3/img9 shards can reject
 * Electron requests or malform img2 raw redirects (/l/public/public/...). The same CDN accepts
 * the canonical raw object on img1 for every sampled movie photo, so derive that stable origin.
 */
function publicOriginalFromStableAsset(image: z.infer<typeof MobileImageSchema>): string | null {
  const raw = typeof image.raw === 'string' ? image.raw : image.raw?.url
  if (raw) {
    try {
      const url = new URL(raw)
      if (/^img\d+\.doubanio\.com$/i.test(url.hostname) && /^\/view\/photo\/raw\/(?:public|movie_poster|celebrity)\/[^/]+$/.test(url.pathname)) {
        return `https://img1.doubanio.com${url.pathname}`
      }
    } catch {
      // Preserve an opaque provider URL; secureResult validates it later.
    }
    return raw
  }
  for (const asset of [image.small, image.normal, image.large]) {
    if (!asset) continue
    try {
      const url = new URL(asset.url)
      if (!/(^|\.)doubanio\.com$/i.test(url.hostname)) continue
      // Signed mobile resize URLs use a different purpose and must not be treated as originals.
      if (/(^|\.)qnmob\d*-sign\./i.test(url.hostname) || /^qnmob\d*-sign\./i.test(url.hostname)) continue
      const match = /^\/view\/photo\/(?:s|small|m|normal|l|large|raw)\/(public|movie_poster|celebrity)\/([^/]+)$/.exec(url.pathname)
      if (!match) continue
      return `https://img1.doubanio.com/view/photo/raw/${match[1]}/${match[2]}`
    } catch {
      // Try the next candidate.
    }
  }
  return null
}

export function parseMobilePhotoPage(payload: unknown, category: ImageCategory, options: MobileParseOptions = {}): MobileCollection {
  const parsed = MobileCollectionSchema.safeParse(payload)
  if (!parsed.success) throw new AppError('PARSE_FAILED', undefined, { cause: parsed.error })
  const { photos, total, start, count } = parsed.data
  const images: MovieImage[] = []
  const timestamps: Record<string, string | null> = {}
  for (const photo of photos) {
    const thumbnailUrl = reliableThumbnailUrl((photo.image.small?.url || photo.image.normal?.url || photo.image.large?.url || '').trim())
    if (!thumbnailUrl) continue
    const id = `douban-${String(photo.id)}`
    if (options.withTimestamps) timestamps[id] = photo.create_time?.trim() || null
    const originalUrl = rewriteAssetUrl(publicOriginalFromStableAsset(photo.image), options)
    const largeUrl = photo.image.large?.url?.trim()
    const fallbackUrl = rewriteAssetUrl(largeUrl ? stableLargeAssetUrl(largeUrl) : null, options)
    const distinctFallbackUrl = fallbackUrl && fallbackUrl !== originalUrl ? fallbackUrl : null
    const dimensions = photo.image.raw && typeof photo.image.raw === 'object'
      ? photo.image.raw
      : (photo.image.large ?? photo.image.small ?? photo.image.normal ?? null)
    images.push(
      MovieImageSchema.parse({
        id,
        category,
        thumbnailUrl: rewriteAssetUrl(thumbnailUrl, options) as string,
        originalUrl,
        ...(distinctFallbackUrl ? { fallbackUrl: distinctFallbackUrl } : {}),
        sourceUrl: photo.url || `https://movie.douban.com/photos/photo/${String(photo.id)}/`,
        width: dimensions?.width ?? null,
        height: dimensions?.height ?? null,
        fileNameHint: null
      })
    )
  }
  return { images, total, start, returned: count || photos.length, ...(options.withTimestamps ? { timestamps } : {}) }
}
