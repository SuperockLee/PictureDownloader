import { describe, expect, it } from 'vitest'
import type { RuntimeConfig } from '../../src/main/app/runtime-config'
import type { NetworkClient, NetworkRequestInit } from '../../src/main/network/types'
import { SearchService } from '../../src/main/search/search-service'

const config: RuntimeConfig = {
  testMode: false, detailOrigin: null, photoOrigin: null, mobileApiOrigin: null, mobileAssetOrigin: null,
  personApiOrigin: null, personageApiOrigin: null, searchOrigin: null, subjectSearchOrigin: null, subjectPageSearchOrigin: null, albumApiOrigin: null, personSearchOrigin: null, locationUrl: null,
  loginUrl: 'https://accounts.douban.com/passport/login', successUrlPattern: null,
  allowedImageSuffixes: ['doubanio.com', 'douban.com'], allowedSourceSuffixes: ['movie.douban.com'],
  loginAllowedOrigins: ['https://accounts.douban.com'], cookieDomainSuffixes: ['douban.com'], authCookieNames: ['dbcl2'], fastDownloads: false
}

class Network implements NetworkClient {
  readonly calls: string[] = []
  readonly requests: Array<{ url: string; init?: NetworkRequestInit }> = []
  constructor(private readonly respond: (url: string, init?: NetworkRequestInit) => Response) {}
  async fetch(url: string, init?: NetworkRequestInit): Promise<Response> {
    this.calls.push(url)
    this.requests.push({ url, init })
    return this.respond(url, init)
  }
}

describe('SearchService', () => {
  it('returns movie and person candidates with canonical references and vetted previews', async () => {
    const network = new Network(() => new Response(JSON.stringify([
      { title: '小丑', sub_title: 'Joker', year: '2019', img: 'https://img1.doubanio.com/poster.jpg', id: '27119724', type: 'movie' },
      { title: '某演员', sub_title: 'Actor', img: 'https://img1.doubanio.com/actor.jpg', id: '1004860', type: 'celebrity' },
      { title: '新版人物', id: '27210551', type: 'personage', url: 'https://www.douban.com/personage/27210551/?suggest=test' },
      { title: '重复电影', img: 'https://img1.doubanio.com/p2.jpg', id: '27119724', type: 'movie' },
      { title: '不支持的书', id: '9', type: 'book' }
    ]), { status: 200 }))
    const result = await new SearchService(network, config).search('  小丑  ')
    expect(result.candidates).toEqual([
      { id: '27119724', type: 'movie', title: '小丑', subtitle: 'Joker', year: '2019', reference: 'https://movie.douban.com/subject/27119724/', previewId: 'search-movie-27119724' },
      { id: '1004860', type: 'person', title: '某演员', subtitle: 'Actor', year: null, reference: 'https://movie.douban.com/celebrity/1004860/', previewId: 'search-person-1004860' },
      { id: '27210551', type: 'person', title: '新版人物', subtitle: null, year: null, reference: 'https://www.douban.com/personage/27210551/', previewId: 'search-person-27210551' }
    ])
    expect(result.previews).toHaveLength(2)
    expect(network.calls[0]).toContain('https://search.douban.com/movie/subject_search?')
    expect(network.calls[1]).toContain('https://m.douban.com/rexxar/api/v2/search/subjects?')
    expect(network.calls[2]).toBe('https://movie.douban.com/j/subject_suggest?q=%E5%B0%8F%E4%B8%91')
  })

  it('requires at least two visible characters and makes no request for an invalid query', async () => {
    const network = new Network(() => new Response('[]'))
    await expect(new SearchService(network, config).search(' 李 ')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(network.calls).toEqual([])
  })

  it('maps throttling and malformed responses to clear errors', async () => {
    await expect(new SearchService(new Network(() => new Response('limited', { status: 418 })), config).search('小丑')).rejects.toMatchObject({ code: 'ACCESS_RESTRICTED' })
    await expect(new SearchService(new Network(() => new Response('{broken')), config).search('小丑')).rejects.toMatchObject({ code: 'PARSE_FAILED' })
  })

  it('supplements an empty subject suggestion with official personage search results', async () => {
    const network = new Network((url) => {
      if (url.includes('/subject_suggest')) return new Response('[]')
      if (url.includes('/rexxar/api/v2/search/subjects')) return new Response(JSON.stringify({ subjects: { items: [] } }))
      return new Response(JSON.stringify({ items: [{ target: {
        id: '27260166', title: '张艺谋', latin_title: 'Yimou Zhang', subtype: 'person',
        cover: { normal: { url: 'https://img2.doubanio.com/view/personage/m/public/zhang.jpg' } }
      } }] }))
    })
    const result = await new SearchService(network, config).search('张艺谋')
    expect(result.candidates).toEqual([{
      id: '27260166', type: 'person', title: '张艺谋', subtitle: 'Yimou Zhang', year: null,
      reference: 'https://www.douban.com/personage/27260166/', previewId: 'search-person-27260166'
    }])
    expect(result.previews).toEqual([{ previewId: 'search-person-27260166', thumbnailUrl: 'https://img1.doubanio.com/view/personage/m/public/zhang.jpg' }])
    expect(network.calls).toHaveLength(4)
    expect(network.calls[0]).toContain('https://search.douban.com/movie/subject_search?')
    expect(network.calls[1]).toContain('https://m.douban.com/rexxar/api/v2/search/subjects?')
  })

  it('parses the server-rendered Douban movie search page used by the website', async () => {
    const pageData = {
      items: [{
        id: 1449776,
        title: '玉蒲团之玉女心经\u200e (1996)',
        url: 'https://movie.douban.com/subject/1449776/',
        cover_url: 'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p123.jpg',
        abstract: '中国香港 / 剧情 / 97分钟'
      }],
      total: 1,
      error_info: ''
    }
    const network = new Network((url) => {
      if (url.includes('/movie/subject_search')) {
        return new Response(`<html><script>window.__DATA__ = ${JSON.stringify(pageData)};\nwindow.__USER__ = {};</script></html>`, {
          headers: { 'content-type': 'text/html; charset=utf-8' }
        })
      }
      if (url.includes('/search/personage')) return new Response(JSON.stringify({ items: [] }))
      throw new Error(`Fallback search should not run: ${url}`)
    })

    const result = await new SearchService(network, config).search('玉蒲团之玉女心经')

    expect(result.candidates).toEqual([{
      id: '1449776', type: 'movie', title: '玉蒲团之玉女心经', subtitle: '中国香港 / 剧情 / 97分钟', year: '1996',
      reference: 'https://movie.douban.com/subject/1449776/', previewId: 'search-movie-1449776'
    }])
    expect(result.previews).toEqual([{
      previewId: 'search-movie-1449776',
      thumbnailUrl: 'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p123.jpg'
    }])
    expect(network.calls.map((url) => new URL(url).pathname)).toEqual([
      '/movie/subject_search', '/rexxar/api/v2/search/personage'
    ])
    expect(Object.fromEntries(new URL(network.calls[0]).searchParams)).toEqual({
      search_text: '玉蒲团之玉女心经', cat: '1002'
    })
    expect(network.requests[0].init?.headers?.accept).toContain('text/html')
  })

  it('uses the subject API when the server-rendered search page is unavailable', async () => {
    const network = new Network((url) => {
      if (url.includes('/subject_suggest')) return new Response('[]')
      if (url.includes('/rexxar/api/v2/search/subjects')) return new Response(JSON.stringify({
        subjects: {
          items: [
            {
              layout: 'subject',
              target_type: 'movie',
              target: {
                id: '1300000',
                title: '少妇的诱惑',
                year: '1992',
                card_subtitle: '意大利 / 剧情 / 丁度·巴拉斯',
                cover_url: 'https://qnmob3-sign.doubanio.com/view/photo/large/public/p123456.jpg?token=test'
              }
            },
            { layout: 'chart', target_type: 'chart', target: { id: 'movie_top250', title: '豆瓣电影 Top250' } }
          ]
        }
      }))
      return new Response(JSON.stringify({ items: [] }))
    })

    const result = await new SearchService(network, config).search('少妇的诱惑')

    expect(result.candidates).toEqual([{
      id: '1300000', type: 'movie', title: '少妇的诱惑', subtitle: '意大利 / 剧情 / 丁度·巴拉斯', year: '1992',
      reference: 'https://movie.douban.com/subject/1300000/', previewId: 'search-movie-1300000'
    }])
    expect(result.previews).toEqual([{
      previewId: 'search-movie-1300000',
      thumbnailUrl: 'https://qnmob3-sign.doubanio.com/view/photo/large/public/p123456.jpg?token=test'
    }])
    expect(network.calls.map((url) => new URL(url).pathname)).toEqual([
      '/movie/subject_search', '/rexxar/api/v2/search/subjects', '/rexxar/api/v2/search/personage'
    ])
    // Electron rejects a cross-origin manual Referer before the request leaves the app.
    expect(network.requests[1].init?.headers?.referer).toBe('https://m.douban.com/search/')
    expect(Object.fromEntries(new URL(network.calls[1]).searchParams)).toEqual({
      q: '少妇的诱惑', type: 'movie', loc_id: '', start: '0', count: '20', sort: 'relevance'
    })
  })

  it('does not keep sending search requests after the new endpoint asks the client to back off', async () => {
    const network = new Network((url) => {
      if (url.includes('/subject_suggest')) return new Response('[]')
      if (url.includes('/rexxar/api/v2/search/subjects')) return new Response('limited', { status: 429 })
      throw new Error('person search must not run during cooldown')
    })

    await expect(new SearchService(network, config).search('少妇的诱惑')).rejects.toMatchObject({ code: 'ACCESS_RESTRICTED' })
    expect(network.calls).toHaveLength(2)
  })
})
