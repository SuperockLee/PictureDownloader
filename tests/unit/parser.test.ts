import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { normalizeMovieInput } from '../../src/main/douban/input'
import { deriveOriginalFromThumbnail, isExplicitLoginHtml, isSecurityChallengePage, parseMovieDetail, parsePhotoPage } from '../../src/main/douban/parser'

const fixture = (name: string): string => readFileSync(join(process.cwd(), 'tests/fixtures', name), 'utf8')
const normalized = normalizeMovieInput('1292052')

describe('movie detail adapter', () => {
  it('extracts movie metadata and all three categories from structured data', () => {
    const parsed = parseMovieDetail(fixture('detail-normal.html'), normalized)
    expect(parsed.movie).toMatchObject({ id: '1292052', name: '银幕测试片', year: 1994 })
    expect(parsed.embeddedImages?.map((image) => image.category)).toEqual(['still', 'still', 'poster'])
    expect(parsed.embeddedImages?.filter((image) => image.category === 'wallpaper')).toEqual([])
    expect(parsed.embeddedImages?.[0]).toMatchObject({ id: 'still-1', width: 1920, height: 1080 })
  })

  it('returns an explicit empty list when every category is empty', () => {
    const parsed = parseMovieDetail(fixture('detail-empty.html'), normalized)
    expect(parsed.movie).toMatchObject({ name: '空分类影片', year: 2001 })
    expect(parsed.embeddedImages).toEqual([])
  })

  it('preserves a missing original as null instead of substituting a thumbnail', () => {
    const parsed = parseMovieDetail(fixture('detail-missing-original.html'), normalized)
    expect(parsed.embeddedImages?.[0]).toMatchObject({ category: 'wallpaper', originalUrl: null })
  })

  it('distinguishes not found, login and changed-structure pages', () => {
    expect(() => parseMovieDetail(fixture('detail-not-found.html'), normalized)).toThrowError(expect.objectContaining({ code: 'MOVIE_NOT_FOUND' }))
    expect(() => parseMovieDetail(fixture('detail-login.html'), normalized)).toThrowError(expect.objectContaining({ code: 'LOGIN_REQUIRED' }))
    expect(() => parseMovieDetail(fixture('detail-changed.html'), normalized)).toThrowError(expect.objectContaining({ code: 'PARSE_FAILED' }))
  })

  it('maps malformed embedded data to PARSE_FAILED', () => {
    const html = '<h1>影片</h1><script id="douban-tp-data" type="application/json">{broken</script>'
    expect(() => parseMovieDetail(html, normalized)).toThrowError(expect.objectContaining({ code: 'PARSE_FAILED' }))
  })

  it('falls back to JSON-LD and visible HTML metadata', () => {
    const html = `
      <script type="application/ld+json">{"@type":"Movie","name":"光影样本","datePublished":"1987-01-01"}</script>
      <h1><span property="v:itemreviewed">备用标题</span></h1>`
    const parsed = parseMovieDetail(html, normalized)
    expect(parsed.movie).toMatchObject({ name: '光影样本', year: 1987 })
    expect(parsed.embeddedImages).toBeNull()
  })
})

describe('photo list adapter', () => {
  it('extracts explicit originals, derives missing originals, and resolves pagination', () => {
    const parsed = parsePhotoPage(fixture('photo-page.html'), 'still', 'https://movie.douban.com/subject/1292052/photos?type=S', normalized.canonicalUrl)
    expect(parsed.images).toHaveLength(2)
    expect(parsed.images[0]).toMatchObject({
      id: 'douban-301',
      originalUrl: 'https://img1.doubanio.com/view/photo/raw/public/p301.jpg',
      fallbackUrl: 'https://img3.doubanio.com/view/photo/l/public/p301.jpg',
      width: 2048,
      height: 1152
    })
    expect(parsed.images[1].originalUrl).toBe('https://img2.doubanio.com/view/photo/raw/public/p302.jpg')
    expect(parsed.nextPageUrl).toBe('https://movie.douban.com/subject/1292052/photos?start=2&type=S')
  })

  it('returns an empty page without fabricating images', () => {
    const parsed = parsePhotoPage(fixture('photo-page-empty.html'), 'wallpaper', 'https://movie.douban.com/subject/1292052/photos?type=W', normalized.canonicalUrl)
    expect(parsed).toEqual({ images: [], nextPageUrl: null })
  })

  it('only rewrites known Douban thumbnail sizes', () => {
    expect(deriveOriginalFromThumbnail('https://img9.doubanio.com/view/photo/s_ratio_poster/public/p1.jpg')).toBe('https://img1.doubanio.com/view/photo/raw/public/p1.jpg')
    expect(deriveOriginalFromThumbnail('https://example.com/unknown/p1.jpg')).toBeNull()
  })

  it('recognizes a login page only with explicit login markers', () => {
    expect(isExplicitLoginHtml(fixture('detail-login.html'))).toBe(true)
    expect(isExplicitLoginHtml('<html><title>403 Forbidden</title></html>')).toBe(false)
  })

  it('recognizes the sec.douban.com proof-of-work page without treating ordinary errors as security checks', () => {
    expect(isSecurityChallengePage(fixture('detail-security-challenge.html'))).toBe(true)
    expect(isSecurityChallengePage(fixture('detail-not-found.html'))).toBe(false)
    expect(isSecurityChallengePage(fixture('detail-login.html'))).toBe(false)
    expect(isSecurityChallengePage('<html><title>403 Forbidden</title></html>')).toBe(false)
  })
})
