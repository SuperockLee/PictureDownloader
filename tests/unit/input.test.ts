import { describe, expect, it } from 'vitest'
import { normalizeMovieInput } from '../../src/main/douban/input'
import { AppError } from '../../src/shared/errors'

describe('normalizeMovieInput', () => {
  it.each([
    ['1292052', '1292052', 'https://movie.douban.com/subject/1292052/'],
    ['  00042  ', '42', 'https://movie.douban.com/subject/42/'],
    ['https://movie.douban.com/subject/1292052/', '1292052', 'https://movie.douban.com/subject/1292052/'],
    ['http://movie.douban.com/subject/1292052/?from=share#photos', '1292052', 'https://movie.douban.com/subject/1292052/'],
    ['https://movie.douban.com/subject/1292052/photos?type=S', '1292052', 'https://movie.douban.com/subject/1292052/']
  ])('accepts %s', (input, id, canonicalUrl) => {
    expect(normalizeMovieInput(input)).toEqual({ id, canonicalUrl })
  })

  it.each([
    '',
    '0',
    'abc',
    '12a',
    'https://example.com/subject/123/',
    'https://movie.douban.com.evil.test/subject/123/',
    'https://movie.douban.com@evil.test/subject/123/',
    'https://movie.douban.com:8443/subject/123/',
    'ftp://movie.douban.com/subject/123/',
    'https://movie.douban.com/celebrity/123/',
    'https://movie.douban.com/subject/abc/',
    'javascript:alert(1)'
  ])('rejects unsafe or malformed input %s', (input) => {
    expect(() => normalizeMovieInput(input)).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }))
  })

  it('maps validation failures to the stable error class', () => {
    try {
      normalizeMovieInput('not a movie')
      throw new Error('expected failure')
    } catch (error) {
      expect(error).toBeInstanceOf(AppError)
      expect((error as AppError).code).toBe('INVALID_INPUT')
    }
  })
})
