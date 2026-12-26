import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RuntimeConfig } from '../../src/main/app/runtime-config'
import { DoubanService } from '../../src/main/douban/douban-service'
import type { NetworkClient, NetworkRequestInit } from '../../src/main/network/types'

const fixture = (name: string): string => readFileSync(join(process.cwd(), 'tests/fixtures', name), 'utf8')

const production: RuntimeConfig = {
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
  allowedImageSuffixes: ['doubanio.com'],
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

describe('DoubanService parsing contracts', () => {
  it('fetches only the canonical subject URL and validates returned image hosts', async () => {
    const network = new MockNetwork(() => new Response(fixture('detail-normal.html'), { status: 200, headers: { 'content-type': 'text/html' } }))
    const service = new DoubanService(network, production)
    const result = await service.parseMovie('https://movie.douban.com/subject/1292052/photos?type=S&utm_source=evil')
    expect(network.calls).toEqual(['https://movie.douban.com/subject/1292052/'])
    expect(result.movie.name).toBe('银幕测试片')
    expect(result.images).toHaveLength(3)
    expect(result.images.every((image) => image.originalUrl?.startsWith('https://img'))).toBe(true)
  })

  it('rejects unsafe input before making a network request', async () => {
    const network = new MockNetwork(() => new Response('should not happen'))
    const service = new DoubanService(network, production)
    await expect(service.parseMovie('https://evil.example/subject/123/')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(network.calls).toEqual([])
  })

  it('maps HTTP 404 to MOVIE_NOT_FOUND, an explicit login page to LOGIN_REQUIRED, and never retries 404', async () => {
    const notFound = new MockNetwork(() => new Response('missing', { status: 404 }))
    await expect(new DoubanService(notFound, production).parseMovie('123')).rejects.toMatchObject({ code: 'MOVIE_NOT_FOUND' })
    expect(notFound.calls).toHaveLength(1)
    const login = new MockNetwork(() => new Response(fixture('detail-login.html'), { status: 200 }))
    await expect(new DoubanService(login, production).parseMovie('123')).rejects.toMatchObject({ code: 'LOGIN_REQUIRED' })
  })

  it('retries transient page failures a bounded number of times before parsing', async () => {
    let calls = 0
    const delays: number[] = []
    const network = new MockNetwork(() => {
      calls += 1
      if (calls < 3) return new Response('busy', { status: 503 })
      return new Response(fixture('detail-empty.html'), { status: 200 })
    })
    const service = new DoubanService(network, production, async (ms) => { delays.push(ms) })
    const result = await service.parseMovie('1292052')
    expect(result.movie.name).toBe('空分类影片')
    expect(calls).toBe(3)
    expect(delays).toEqual([300, 600])
  })

  it('fetches three separate photo categories when only real HTML lists are available', async () => {
    const config: RuntimeConfig = {
      ...production,
      testMode: true,
      detailOrigin: 'http://127.0.0.1:4173',
      photoOrigin: 'http://127.0.0.1:4173',
      loginUrl: 'http://127.0.0.1:4173/passport/login',
      allowedImageSuffixes: ['doubanio.com', '127.0.0.1'],
      allowedSourceSuffixes: ['movie.douban.com', '127.0.0.1'],
      loginAllowedOrigins: ['http://127.0.0.1:4173']
    }
    const network = new MockNetwork((url) => {
      if (url.endsWith('/subject/1292052/')) return new Response('<h1><span property="v:itemreviewed">真实页面影片</span><span class="year">(1999)</span></h1>')
      if (url.includes('type=S') && url.includes('start=2')) return new Response(fixture('photo-page-empty.html'))
      if (url.includes('type=S')) return new Response(fixture('photo-page.html'))
      return new Response(fixture('photo-page-empty.html'))
    })
    const result = await new DoubanService(network, config).parseMovie('1292052')
    expect(result.movie.name).toBe('真实页面影片')
    expect(result.images.filter((image) => image.category === 'still')).toHaveLength(2)
    expect(result.images.filter((image) => image.category === 'poster')).toEqual([])
    expect(result.images.filter((image) => image.category === 'wallpaper')).toEqual([])
    expect(network.calls.some((url) => url.includes('type=R'))).toBe(true)
    expect(network.calls.some((url) => url.includes('type=S'))).toBe(true)
    expect(network.calls.some((url) => url.includes('type=W'))).toBe(true)
    expect(network.calls.find((url) => url.includes('type=S'))).toContain('/photos?type=S')
    expect(network.calls.find((url) => url.includes('type=R'))).toContain('/photos?type=R')
    expect(network.calls.some((url) => url.includes('start=2'))).toBe(true)
  })

  it('drops untrusted thumbnail hosts and downgrades untrusted original hosts to unavailable', async () => {
    const html = '<h1>影片</h1><script id="douban-tp-data" type="application/json">{"images":[{"id":"bad-thumb","category":"still","thumbnailUrl":"https://evil.example/a.jpg","originalUrl":"https://img1.doubanio.com/raw/a.jpg"},{"id":"bad-original","category":"poster","thumbnailUrl":"https://img1.doubanio.com/m/a.jpg","originalUrl":"http://img1.doubanio.com/raw/a.jpg"}]}</script>'
    const network = new MockNetwork(() => new Response(html))
    const result = await new DoubanService(network, production).parseMovie('1')
    expect(result.images.map((image) => image.id)).toEqual(['bad-original'])
    expect(result.images[0].originalUrl).toBeNull()
  })

  it('uses the three official mobile collections when the desktop HTML is a security challenge', async () => {
    const delays: number[] = []
    const network = new MockNetwork((url) => {
      if (url === 'https://movie.douban.com/subject/1292052/') return new Response(fixture('detail-security-challenge.html'), { status: 200 })
      if (url === 'https://m.douban.com/rexxar/api/v2/movie/1292052') return new Response(fixture('mobile-movie.json'))
      if (url.includes('/1292052/photos?start=0&count=50')) return new Response(fixture('mobile-stills-page1.json'))
      if (url.includes('/1292052/photos?start=2&count=50')) return new Response(fixture('mobile-stills-page2.json'))
      if (url.includes('/1292052/covers?start=0&count=50')) return new Response(fixture('mobile-covers.json'))
      if (url.includes('/1292052/wallpapers?start=0&count=50')) return new Response(fixture('mobile-wallpapers.json'))
      throw new Error(`Unexpected URL: ${url}`)
    })
    const service = new DoubanService(network, production, async (ms) => { delays.push(ms) })
    const result = await service.parseMovie('https://movie.douban.com/subject/1292052/?from=share')
    expect(result.movie).toMatchObject({ id: '1292052', name: '肖申克的救赎', year: 1994 })
    expect(Object.fromEntries(['still', 'poster', 'wallpaper'].map((category) => [category, result.images.filter((image) => image.category === category).length]))).toEqual({ still: 3, poster: 1, wallpaper: 1 })
    expect(result.images.find((image) => image.category === 'poster')?.originalUrl).toBe('https://img1.doubanio.com/view/photo/raw/public/p480747492.jpg')
    expect(result.images.find((image) => image.category === 'wallpaper')?.originalUrl).toBe('https://img1.doubanio.com/view/photo/raw/public/p1189287866.jpg')
    expect(network.calls[0]).toBe('https://movie.douban.com/subject/1292052/')
    expect(network.calls.some((url) => url === 'https://m.douban.com/rexxar/api/v2/movie/1292052/photos?start=2&count=50')).toBe(true)
    const mobileRequest = network.requests.find((request) => request.url.startsWith('https://m.douban.com/'))
    expect(mobileRequest?.init?.headers?.['user-agent']).toContain('iPhone')
    expect(mobileRequest?.init?.headers?.referer).toBe('https://m.douban.com/movie/subject/1292052/')
    expect(delays).toEqual([600, 600, 600, 600])
  })

  it('maps an unavailable mobile movie to MOVIE_NOT_FOUND and a mobile 403 to ACCESS_RESTRICTED', async () => {
    const notFound = new MockNetwork((url) => {
      if (url === 'https://movie.douban.com/subject/1292052/') return new Response(fixture('detail-security-challenge.html'))
      return new Response('missing', { status: 404 })
    })
    await expect(new DoubanService(notFound, production).parseMovie('1292052')).rejects.toMatchObject({ code: 'MOVIE_NOT_FOUND' })
    expect(notFound.calls).toHaveLength(2)

    const forbidden = new MockNetwork((url) => {
      if (url === 'https://movie.douban.com/subject/1292052/') return new Response(fixture('detail-security-challenge.html'))
      return new Response('forbidden', { status: 403 })
    })
    await expect(new DoubanService(forbidden, production).parseMovie('1292052')).rejects.toMatchObject({ code: 'ACCESS_RESTRICTED' })
    expect(forbidden.calls).toHaveLength(2)
  })

  it('maps malformed mobile JSON to PARSE_FAILED rather than leaking raw response content', async () => {
    const network = new MockNetwork((url) => {
      if (url === 'https://movie.douban.com/subject/1292052/') return new Response(fixture('detail-security-challenge.html'))
      return new Response('{broken-json')
    })
    await expect(new DoubanService(network, production).parseMovie('1292052')).rejects.toMatchObject({ code: 'PARSE_FAILED' })
  })
})
