import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PreviewService } from '../../src/main/preview/preview-service'
import type { NetworkClient } from '../../src/main/network/types'
import type { ParseMovieResult } from '../../src/shared/models'

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'douban-tp-preview-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const result: ParseMovieResult = {
  movie: { id: '1', name: '预览测试', year: 2000, detailUrl: 'https://movie.douban.com/subject/1/', coverUrl: null },
  images: [
    { id: 'allowed-id', category: 'still', thumbnailUrl: 'https://img1.doubanio.com/t.jpg', originalUrl: 'https://img1.doubanio.com/o.jpg', sourceUrl: 'https://movie.douban.com/photos/photo/1/', width: 10, height: 10, fileNameHint: null }
  ]
}

describe('PreviewService', () => {
  it('serves only registered opaque IDs and never accepts a renderer-supplied remote URL', async () => {
    let calls = 0
    const network: NetworkClient = {
      async fetch() {
        calls += 1
        return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } })
      }
    }
    const preview = new PreviewService(network, directory)
    preview.register(result)
    expect((await preview.handle('app-media://image/unknown?kind=thumbnail')).status).toBe(404)
    expect((await preview.handle('app-media://image/https%3A%2F%2Fevil.example%2Fa.jpg')).status).toBe(404)
    expect(calls).toBe(0)
    expect(preview.getPreviewUrl('allowed-id', 'thumbnail')).toBe('app-media://image/allowed-id?kind=thumbnail')
  })

  it('caches a thumbnail by address digest and serves it without a second network request', async () => {
    let calls = 0
    const network: NetworkClient = {
      async fetch(url, init) {
        calls += 1
        expect(url).toBe('https://img1.doubanio.com/t.jpg')
        expect(init?.headers).toMatchObject({ referer: 'https://movie.douban.com/', 'user-agent': expect.stringContaining('Chrome/') })
        return new Response(new Uint8Array([9, 8, 7, 6]), { headers: { 'content-type': 'image/jpeg' } })
      }
    }
    const preview = new PreviewService(network, directory)
    preview.register(result)
    const url = preview.getPreviewUrl('allowed-id', 'thumbnail')
    const first = await preview.handle(url)
    expect(first.status).toBe(200)
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(new Uint8Array([9, 8, 7, 6]))
    const second = await preview.handle(url)
    expect(second.status).toBe(200)
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(new Uint8Array([9, 8, 7, 6]))
    expect(calls).toBe(1)
  })
})
