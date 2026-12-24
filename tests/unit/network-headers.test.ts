import { describe, expect, it } from 'vitest'
import { doubanImageHeadersForUrl } from '../../src/main/network/douban-image-headers'

describe('Douban image request headers', () => {
  it('uses the HTTPS Douban referer and browser image Accept header in production', () => {
    const headers = doubanImageHeadersForUrl('https://img3.doubanio.com/view/photo/s/public/p1.jpg')
    expect(headers).toMatchObject({ referer: 'https://movie.douban.com/', accept: expect.stringContaining('image/webp') })
    expect(headers['user-agent']).toContain('Chrome/')
  })

  it('avoids an HTTPS-to-HTTP referrer downgrade only for the local HTTP test service', () => {
    expect(doubanImageHeadersForUrl('http://127.0.0.1:4321/view/photo/s/public/p1.jpg').referer).toBe('http://movie.douban.com/')
  })
})
