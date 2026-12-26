import { describe, expect, it } from 'vitest'
import type { RuntimeConfig } from '../../src/main/app/runtime-config'
import type { NetworkClient } from '../../src/main/network/types'
import { WebGalleryService, genericImageHeaders } from '../../src/main/web/web-gallery-service'

const config: RuntimeConfig = {
  testMode: true, detailOrigin: null, photoOrigin: null, mobileApiOrigin: null, mobileAssetOrigin: null,
  personApiOrigin: null, personageApiOrigin: null, searchOrigin: null, subjectSearchOrigin: null, subjectPageSearchOrigin: null, albumApiOrigin: null, personSearchOrigin: null, locationUrl: null,
  loginUrl: 'http://127.0.0.1/login', successUrlPattern: null, allowedImageSuffixes: ['127.0.0.1'], allowedSourceSuffixes: ['127.0.0.1'],
  loginAllowedOrigins: [], cookieDomainSuffixes: ['127.0.0.1'], authCookieNames: ['session'], fastDownloads: true
}

describe('WebGalleryService', () => {
  it('extracts page title and images, resolves relative/lazy URLs, deduplicates, and drops declared dimensions below 600px', () => {
    const service = new WebGalleryService({ async fetch() { return new Response('') } }, config)
    const html = `<html><head><title>  示例网页图集  </title></head><body>
      <img src="/images/large.jpg" width="800" height="600" alt="大图">
      <img src="/images/narrow.jpg" width="599" height="900">
      <img src="/images/short.jpg" width="900" height="599">
      <img data-src="/images/lazy.jpg" alt="懒加载">
      <img src="/images/large.jpg">
      <img src="data:image/png;base64,AAAA" width="1000" height="1000">
      <picture><source srcset="/images/source-small.jpg 400w, /images/source-large.jpg 1200w" width="1200" height="800"></picture>
    </body></html>`
    const result = service.parseHtml(html, 'https://example.com/gallery/page.html')
    expect(result.web).toEqual({ title: '示例网页图集', pageUrl: 'https://example.com/gallery/page.html', host: 'example.com' })
    expect(result.images.map((image) => image.originalUrl)).toEqual([
      'https://example.com/images/large.jpg',
      'https://example.com/images/lazy.jpg',
      'https://example.com/images/source-large.jpg'
    ])
    expect(result.images[0]).toMatchObject({ width: 800, height: 600 })
    expect(result.images[1]).toMatchObject({ width: null, height: null })
  })

  it('fetches an arbitrary public page and treats a direct image URL as a single-image gallery', async () => {
    const requested: string[] = []
    const network: NetworkClient = { async fetch(url) {
      requested.push(url)
      if (url.endsWith('.jpg')) return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } })
      return new Response('<title>网页标题</title><img src="/a.jpg" width="1000" height="700">', { headers: { 'content-type': 'text/html' } })
    } }
    const service = new WebGalleryService(network, config)
    expect((await service.parseWeb('http://example.test/page')).images).toHaveLength(1)
    const direct = await service.parseWeb('http://example.test/photo.jpg')
    expect(direct.web.title).toBe('photo')
    expect(direct.images[0].originalUrl).toBe('http://example.test/photo.jpg')
    expect(requested).toEqual(['http://example.test/page', 'http://example.test/photo.jpg'])
  })

  it('blocks local/private addresses in production and provides page-scoped image headers', async () => {
    const production = { ...config, testMode: false }
    const service = new WebGalleryService({ async fetch() { throw new Error('must not fetch') } }, production)
    await expect(service.parseWeb('http://127.0.0.1/private')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(service.parseWeb('file:///C:/secret.txt')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(genericImageHeaders('https://example.com/gallery')).toMatchObject({ referer: 'https://example.com/gallery', accept: expect.stringContaining('image/') })
  })

  it('extracts CNU embedded work images instead of 324px cover and recommendation thumbnails', () => {
    const service = new WebGalleryService({ async fetch() { return new Response('') } }, config)
    const html = `<html><head><title>站点标题</title></head><body>
      <h2 class="work-title"> 阳光吻过腹部 </h2>
      <img src="http://imgoss.cnu.cc/cover.jpg?x-oss-process=style/flow324">
      <div id="imgs_json" style="display:none">[
        {"img":"2612/22/a.jpg","width":3000,"height":2000},
        {"img":"2612/22/b.jpg","width":1333,"height":2000},
        {"img":"2612/22/short.jpg","width":800,"height":500}
      ]</div>
    </body></html>`
    const result = service.parseHtml(html, 'http://www.cnu.cc/works/685832')
    expect(result.web.title).toBe('阳光吻过腹部')
    expect(result.images.map((image) => image.originalUrl)).toEqual([
      'http://imgoss.cnu.cc/2612/22/a.jpg?x-oss-process=style/content',
      'http://imgoss.cnu.cc/2612/22/b.jpg?x-oss-process=style/content'
    ])
    expect(result.images.map((image) => [image.width, image.height])).toEqual([[3000, 2000], [1333, 2000]])
  })
})
