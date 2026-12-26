import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RuntimeConfig } from '../../src/main/app/runtime-config'
import type { NetworkClient } from '../../src/main/network/types'
import { AlbumService } from '../../src/main/album/album-service'
import { normalizeAlbumInput } from '../../src/main/album/album-input'

const fixture = (name: string): string => readFileSync(join(process.cwd(), 'tests/fixtures', name), 'utf8')
const config: RuntimeConfig = {
  testMode: false, detailOrigin: null, photoOrigin: null, mobileApiOrigin: null, mobileAssetOrigin: null,
  personApiOrigin: null, personageApiOrigin: null, searchOrigin: null, subjectSearchOrigin: null, subjectPageSearchOrigin: null, albumApiOrigin: null, personSearchOrigin: null, locationUrl: null,
  loginUrl: 'https://accounts.douban.com/passport/login', successUrlPattern: null,
  allowedImageSuffixes: ['doubanio.com', 'douban.com'], allowedSourceSuffixes: ['movie.douban.com'],
  loginAllowedOrigins: ['https://accounts.douban.com'], cookieDomainSuffixes: ['douban.com'], authCookieNames: ['dbcl2'], fastDownloads: false
}

class MockNetwork implements NetworkClient {
  readonly calls: string[] = []
  constructor(private readonly handler: (url: string) => Response) {}
  async fetch(url: string): Promise<Response> { this.calls.push(url); return this.handler(url) }
}

describe('album input', () => {
  it('accepts desktop and mobile album links and rejects other pages', () => {
    expect(normalizeAlbumInput('https://www.douban.com/photos/album/1907079477/?from=share')).toEqual({ id: '1907079477', canonicalUrl: 'https://www.douban.com/photos/album/1907079477/' })
    expect(normalizeAlbumInput('https://m.douban.com/photos/album/1907079477/')).toMatchObject({ id: '1907079477' })
    expect(normalizeAlbumInput('https://www.douban.com/photos/photo/123/')).toBeNull()
    expect(normalizeAlbumInput('https://example.com/photos/album/123/')).toBeNull()
  })
})

describe('AlbumService', () => {
  it('parses album name and pages through every photo with conservative spacing', async () => {
    const delays: number[] = []
    const network = new MockNetwork((url) => {
      if (url === 'https://m.douban.com/rexxar/api/v2/photo_album/1907079477') return new Response(fixture('album-detail.json'))
      if (url.includes('/photos?start=0&count=50')) return new Response(fixture('person-photos-page1.json'))
      if (url.includes('/photos?start=2&count=50')) return new Response(fixture('person-photos-page2.json'))
      throw new Error(`Unexpected ${url}`)
    })
    const result = await new AlbumService(network, config, async (ms) => { delays.push(ms) }).parseAlbum('https://www.douban.com/photos/album/1907079477/')
    expect(result.album).toMatchObject({ id: '1907079477', name: '人物图片：奥黛丽·塔图 Audrey Tautou', photoCount: 3 })
    expect(result.images).toHaveLength(3)
    expect(result.images[0].originalUrl).toBe('https://img1.doubanio.com/view/photo/raw/public/p2158216623.jpg')
    expect(delays).toEqual([600, 600])
  })

  it('rejects private or deleted albums with clear access errors', async () => {
    const privateNetwork = new MockNetwork(() => new Response(JSON.stringify({ id: '1', title: '私密相册', photos_count: 1, privacy: 'private' })))
    await expect(new AlbumService(privateNetwork, config).parseAlbum('https://www.douban.com/photos/album/1/')).rejects.toMatchObject({ code: 'ACCESS_RESTRICTED' })
    const missing = new MockNetwork(() => new Response('missing', { status: 404 }))
    await expect(new AlbumService(missing, config).parseAlbum('https://www.douban.com/photos/album/1/')).rejects.toMatchObject({ code: 'ORIGINAL_UNAVAILABLE' })
  })
})
