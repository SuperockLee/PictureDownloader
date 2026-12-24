import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parsePersonDetail } from '../../src/main/person/person-adapter'
import { normalizePersonInput } from '../../src/main/person/person-input'

const detail = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/person-detail.json'), 'utf8')) as unknown

describe('person input normalization', () => {
  it.each([
    ['1054521', 'https://movie.douban.com/celebrity/1054521/'],
    ['https://movie.douban.com/celebrity/1054521/?from=share', 'https://movie.douban.com/celebrity/1054521/'],
    ['https://m.douban.com/movie/celebrity/1054521/photos', 'https://movie.douban.com/celebrity/1054521/']
  ])('accepts celebrity reference %s', (input, canonicalUrl) => {
    expect(normalizePersonInput(input)).toEqual({ id: '1054521', canonicalUrl })
  })

  it.each([
    '0',
    '',
    'https://movie.douban.com/subject/1292052/',
    'https://movie.douban.com/people/someone/',
    'https://www.douban.com/personage/27260288/',
    'https://example.com/celebrity/1054521/',
    'https://movie.douban.com@evil.test/celebrity/1054521/'
  ])('rejects non-celebrity input %s', (input) => {
    expect(() => normalizePersonInput(input)).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }))
  })
})

describe('person detail adapter', () => {
  it('maps the official mobile person payload to the shared model', () => {
    expect(parsePersonDetail(detail, '1054521', 'https://movie.douban.com/celebrity/1054521/')).toEqual({
      id: '1054521',
      name: '蒂姆·罗宾斯',
      englishName: 'Tim Robbins',
      detailUrl: 'https://movie.douban.com/celebrity/1054521/',
      coverUrl: 'https://img9.doubanio.com/view/celebrity/l/public/p17525.jpg',
      occupation: '演员 导演 制片人 / 肖申克的救赎 一九四二 黑水'
    })
  })

  it('rejects malformed or non-person payloads', () => {
    expect(() => parsePersonDetail({ title: '', subtype: 'person' }, '1054521', 'https://movie.douban.com/celebrity/1054521/')).toThrowError(expect.objectContaining({ code: 'PARSE_FAILED' }))
    expect(() => parsePersonDetail({ id: '1', title: '某电影', subtype: 'movie' }, '1054521', 'https://movie.douban.com/celebrity/1054521/')).toThrowError(expect.objectContaining({ code: 'PARSE_FAILED' }))
  })
})
