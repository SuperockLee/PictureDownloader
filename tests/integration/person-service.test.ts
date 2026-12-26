import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RuntimeConfig } from '../../src/main/app/runtime-config'
import type { NetworkClient, NetworkRequestInit } from '../../src/main/network/types'
import { PersonService } from '../../src/main/person/person-service'

const fixture = (name: string): string => readFileSync(join(process.cwd(), 'tests/fixtures', name), 'utf8')
const config: RuntimeConfig = {
  testMode: false,
  detailOrigin: null,
  photoOrigin: null,
  mobileApiOrigin: null,
  mobileAssetOrigin: null,
  personApiOrigin: null,
  personageApiOrigin: null,
  searchOrigin: null,
  subjectSearchOrigin: null,
  subjectPageSearchOrigin: null,
  albumApiOrigin: null,
  personSearchOrigin: null,
  locationUrl: null,
  loginUrl: 'https://accounts.douban.com/passport/login',
  successUrlPattern: null,
  allowedImageSuffixes: ['doubanio.com', 'douban.com'],
  allowedSourceSuffixes: ['movie.douban.com'],
  loginAllowedOrigins: ['https://accounts.douban.com'],
  cookieDomainSuffixes: ['douban.com'],
  authCookieNames: ['dbcl2'],
  fastDownloads: false
}

class MockNetwork implements NetworkClient {
  readonly calls: string[] = []
  readonly requests: Array<{ url: string; init?: NetworkRequestInit }> = []
  constructor(private readonly handler: (url: string, init?: NetworkRequestInit) => Response | Promise<Response>) {}
  fetch(url: string, init?: NetworkRequestInit): Promise<Response> {
    this.calls.push(url)
    this.requests.push({ url, init })
    return Promise.resolve(this.handler(url, init))
  }
}

describe('PersonService', () => {
  it('parses the person and pages through every official photo with conservative spacing', async () => {
    const delays: number[] = []
    const network = new MockNetwork((url) => {
      if (url === 'https://m.douban.com/rexxar/api/v2/celebrity/1054521') return new Response(fixture('person-detail.json'))
      if (url.includes('/photos?start=0&count=50')) return new Response(fixture('person-photos-page1.json'))
      if (url.includes('/photos?start=2&count=50')) return new Response(fixture('person-photos-page2.json'))
      throw new Error(`Unexpected URL ${url}`)
    })
    const result = await new PersonService(network, config, async (ms) => { delays.push(ms) }).parsePerson('https://movie.douban.com/celebrity/1054521/')
    expect(result.person).toMatchObject({ id: '1054521', name: '蒂姆·罗宾斯', englishName: 'Tim Robbins' })
    expect(result.images).toHaveLength(3)
    // Douban's default order is popularity-based; person downloads use create_time newest first.
    expect(result.images.map((image) => image.id)).toEqual(['douban-2158216625', 'douban-2158216624', 'douban-2158216623'])
    expect(result.images.every((image) => image.category === 'still')).toBe(true)
    expect(result.images.find((image) => image.id === 'douban-2158216623')).toMatchObject({
      thumbnailUrl: 'https://img1.doubanio.com/view/photo/s/public/p2158216623.jpg',
      originalUrl: 'https://img1.doubanio.com/view/photo/raw/public/p2158216623.jpg',
      width: 594,
      height: 439
    })
    expect(delays).toEqual([600, 600])
    expect(network.requests[0].init?.headers?.['user-agent']).toContain('iPhone')
    expect(network.requests[0].init?.headers?.referer).toBe('https://m.douban.com/movie/celebrity/1054521/')
  })

  it('rejects invalid movie URLs before any request and maps missing people to MOVIE_NOT_FOUND', async () => {
    const invalid = new MockNetwork(() => new Response('unused'))
    await expect(new PersonService(invalid, config).parsePerson('https://movie.douban.com/subject/1292052/')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(invalid.calls).toEqual([])
    const missing = new MockNetwork(() => new Response('missing', { status: 404 }))
    await expect(new PersonService(missing, config).parsePerson('999')).rejects.toMatchObject({ code: 'MOVIE_NOT_FOUND' })
    expect(missing.calls).toHaveLength(1)
  })

  it('maps CDN/API access restrictions and malformed payloads to stable errors', async () => {
    const restricted = new MockNetwork(() => new Response('limited', { status: 418 }))
    await expect(new PersonService(restricted, config).parsePerson('1054521')).rejects.toMatchObject({ code: 'ACCESS_RESTRICTED' })
    const malformed = new MockNetwork(() => new Response('{broken'))
    await expect(new PersonService(malformed, config).parsePerson('1054521')).rejects.toMatchObject({ code: 'PARSE_FAILED' })
  })

  it('resolves a new personage URL through celebrity_id and loads that person\'s complete gallery', async () => {
    const delays: number[] = []
    const network = new MockNetwork((url) => {
      if (url === 'https://m.douban.com/rexxar/api/v2/personage/27210551') return new Response(fixture('personage-detail.json'))
      if (url.includes('/celebrity/1004860/photos?start=0&count=50')) return new Response(fixture('person-photos-page1.json'))
      if (url.includes('/celebrity/1004860/photos?start=2&count=50')) return new Response(fixture('person-photos-page2.json'))
      throw new Error(`Unexpected URL ${url}`)
    })
    const result = await new PersonService(network, config, async (ms) => { delays.push(ms) }).parsePerson('https://www.douban.com/personage/27210551/')
    expect(result.person).toMatchObject({ id: '1004860', name: '奥黛丽·塔图', detailUrl: 'https://www.douban.com/personage/27210551/' })
    expect(result.images).toHaveLength(3)
    expect(delays).toEqual([600, 600])
    expect(network.requests[0].init?.headers?.referer).toBe('https://m.douban.com/personage/27210551/')
    expect(network.requests[1].init?.headers?.referer).toBe('https://m.douban.com/movie/celebrity/1004860/')
  })
})
