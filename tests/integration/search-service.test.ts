import { describe, expect, it } from 'vitest'
import type { RuntimeConfig } from '../../src/main/app/runtime-config'
import type { NetworkClient } from '../../src/main/network/types'
import { SearchService } from '../../src/main/search/search-service'

const config: RuntimeConfig = {
  testMode: false, detailOrigin: null, photoOrigin: null, mobileApiOrigin: null, mobileAssetOrigin: null,
  personApiOrigin: null, personageApiOrigin: null, searchOrigin: null, albumApiOrigin: null, personSearchOrigin: null, locationUrl: null,
  loginUrl: 'https://accounts.douban.com/passport/login', successUrlPattern: null,
  allowedImageSuffixes: ['doubanio.com', 'douban.com'], allowedSourceSuffixes: ['movie.douban.com'],
  loginAllowedOrigins: ['https://accounts.douban.com'], cookieDomainSuffixes: ['douban.com'], authCookieNames: ['dbcl2'], fastDownloads: false
}

class Network implements NetworkClient {
  readonly calls: string[] = []
  constructor(private readonly respond: (url: string) => Response) {}
  async fetch(url: string): Promise<Response> { this.calls.push(url); return this.respond(url) }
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
    expect(network.calls[0]).toBe('https://movie.douban.com/j/subject_suggest?q=%E5%B0%8F%E4%B8%91')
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
    expect(network.calls).toHaveLength(2)
  })
})
