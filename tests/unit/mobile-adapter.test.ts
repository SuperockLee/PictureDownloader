import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseMobileMovie, parseMobilePhotoPage } from '../../src/main/douban/mobile-adapter'

function fixtureJson(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures', name), 'utf8')) as unknown
}

describe('Douban mobile official API adapter', () => {
  it('validates movie metadata and converts string years to the shared model', () => {
    expect(parseMobileMovie(fixtureJson('mobile-movie.json'), '1292052', 'https://movie.douban.com/subject/1292052/')).toEqual({
      id: '1292052',
      name: '肖申克的救赎',
      year: 1994,
      detailUrl: 'https://movie.douban.com/subject/1292052/',
      coverUrl: 'https://img3.doubanio.com/view/photo/m_ratio_poster/public/p2936346968.jpg'
    })
  })

  it('rejects a mismatched movie ID and malformed payloads instead of returning incorrect data', () => {
    expect(() => parseMobileMovie(fixtureJson('mobile-movie.json'), '999', 'https://movie.douban.com/subject/999/')).toThrowError(
      expect.objectContaining({ code: 'PARSE_FAILED' })
    )
    expect(() => parseMobileMovie({ nope: true }, '1292052', 'https://movie.douban.com/subject/1292052/')).toThrowError(
      expect.objectContaining({ code: 'PARSE_FAILED' })
    )
  })

  it('maps anonymous stills to stable thumbnails and raw originals on the reliable img1 CDN shard', () => {
    const page = parseMobilePhotoPage(fixtureJson('mobile-stills-page1.json'), 'still')
    expect(page).toMatchObject({ total: 3, start: 0, returned: 2 })
    expect(page.images[0]).toMatchObject({
      id: 'douban-2635663142',
      category: 'still',
      thumbnailUrl: 'https://img1.doubanio.com/view/photo/s/public/p2635663142.jpg',
      originalUrl: 'https://img1.doubanio.com/view/photo/raw/public/p2635663142.jpg',
      fallbackUrl: 'https://img3.doubanio.com/view/photo/l/public/p2635663142.jpg',
      width: 1168,
      height: 1600
    })
    expect(page.images[1].originalUrl).toBe('https://img1.doubanio.com/view/photo/raw/public/p456482220.jpg')
    expect(page.images[1].fallbackUrl).toBe('https://img3.doubanio.com/view/photo/l/public/p456482220.jpg')
    const nextPage = parseMobilePhotoPage(fixtureJson('mobile-stills-page2.json'), 'still')
    // Canonicalizing img2 to img1 avoids both its doubled-bucket redirect and shard-level 403s.
    expect(nextPage.images[0].originalUrl).toBe('https://img1.doubanio.com/view/photo/raw/public/p490575120.jpg')
    expect(nextPage.images[0].fallbackUrl).toBe('https://img3.doubanio.com/view/photo/l/public/p490575120.jpg')
  })

  it('ignores signed resized preview URLs when deriving poster and wallpaper originals', () => {
    const poster = parseMobilePhotoPage(fixtureJson('mobile-covers.json'), 'poster').images[0]
    expect(poster).toMatchObject({
      category: 'poster',
      thumbnailUrl: 'https://img1.doubanio.com/view/photo/s/public/p480747492.jpg',
      originalUrl: 'https://img1.doubanio.com/view/photo/raw/public/p480747492.jpg',
      fallbackUrl: 'https://img3.doubanio.com/view/photo/l/public/p480747492.jpg'
    })
    const wallpaper = parseMobilePhotoPage(fixtureJson('mobile-wallpapers.json'), 'wallpaper').images[0]
    expect(wallpaper).toMatchObject({
      category: 'wallpaper',
      thumbnailUrl: 'https://img1.doubanio.com/view/photo/s/public/p1189287866.jpg',
      originalUrl: 'https://img1.doubanio.com/view/photo/raw/public/p1189287866.jpg',
      fallbackUrl: 'https://img3.doubanio.com/view/photo/l/public/p1189287866.jpg'
    })
  })

  it('canonicalizes even an API-supplied raw URL from an unstable CDN shard to img1', () => {
    const parsed = parseMobilePhotoPage(
      {
        total: 1,
        photos: [
          {
            id: '9001',
            image: {
              small: { url: 'https://img2.doubanio.com/view/photo/s/public/p9001.jpg' },
              raw: { url: 'https://img2.doubanio.com/view/photo/raw/public/p9001.jpg?token=ephemeral' }
            }
          }
        ]
      },
      'still'
    )
    expect(parsed.images[0]).toMatchObject({
      thumbnailUrl: 'https://img1.doubanio.com/view/photo/s/public/p9001.jpg',
      originalUrl: 'https://img1.doubanio.com/view/photo/raw/public/p9001.jpg'
    })
  })

  it('returns an empty collection cleanly and skips entries without any preview image', () => {
    expect(parseMobilePhotoPage({ start: 0, count: 0, total: 0, photos: [] }, 'poster')).toEqual({ images: [], total: 0, start: 0, returned: 0 })
    const parsed = parseMobilePhotoPage({ total: 1, photos: [{ id: '1', image: {} }] }, 'still')
    expect(parsed.images).toEqual([])
  })
})
