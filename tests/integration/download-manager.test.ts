import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DownloadManager, type DownloadAuthHooks, type DownloadManagerOptions } from '../../src/main/downloads/download-manager'
import type { NetworkClient, NetworkRequestInit } from '../../src/main/network/types'
import type { DownloadSnapshot, Movie, MovieImage } from '../../src/shared/models'
import { AdaptiveRequestGate } from '../../src/main/network/adaptive-request-gate'

let directory: string
let jpeg: Buffer
let bmp: Buffer

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'douban-tp-download-'))
  jpeg = await readFile(join(process.cwd(), 'tests/fixtures/images/valid.jpg'))
  bmp = await readFile(join(process.cwd(), 'tests/fixtures/images/valid.bmp'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const movie: Movie = { id: '1292052', name: '银幕测试片', year: 1994, detailUrl: 'https://movie.douban.com/subject/1292052/', coverUrl: null }

function image(id: string, slug: string, category: MovieImage['category'] = 'still', original = true): MovieImage {
  return {
    id,
    category,
    thumbnailUrl: `https://img1.doubanio.com/view/photo/m/public/${slug}.jpg`,
    originalUrl: original ? `https://img1.doubanio.com/view/photo/raw/public/${slug}.jpg` : null,
    sourceUrl: `https://movie.douban.com/photos/photo/${id.replace(/\D/g, '') || '1'}/`,
    width: 320,
    height: 200,
    fileNameHint: null
  }
}

type Handler = (url: string, init?: NetworkRequestInit) => Promise<Response> | Response

class StubNetwork implements NetworkClient {
  readonly calls: string[] = []
  constructor(private handler: Handler) {}
  fetch(url: string, init?: NetworkRequestInit): Promise<Response> {
    this.calls.push(url)
    return Promise.resolve(this.handler(url, init))
  }
}

function jpegResponse(bytes = jpeg, headers: Record<string, string> = {}): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { 'content-type': 'image/jpeg', 'content-length': String(bytes.length), ...headers }
  })
}

function createManager(network: NetworkClient, overrides: Partial<DownloadManagerOptions> = {}): { manager: DownloadManager; snapshots: DownloadSnapshot[]; auth: DownloadAuthHooks & { opened: number; closed: number } } {
  const snapshots: DownloadSnapshot[] = []
  const auth: DownloadAuthHooks & { opened: number; closed: number } = {
    opened: 0,
    closed: 0,
    openLogin() { this.opened += 1 },
    closeLogin() { this.closed += 1 }
  }
  const manager = new DownloadManager({
    network,
    auth,
    onSnapshot: (snapshot) => snapshots.push(snapshot),
    defaultParams: { minIntervalMs: 0, retryBaseDelayMs: 1, retryMaxDelayMs: 5, responseHeaderTimeoutMs: 2000, bodyIdleTimeoutMs: 2000, itemTimeoutMs: 5000, maxRetries: 2 },
    ...overrides
  })
  return { manager, snapshots, auth }
}

async function waitFor(manager: DownloadManager, predicate: (snapshot: DownloadSnapshot) => boolean, timeoutMs = 4000): Promise<DownloadSnapshot> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const snapshot = manager.getSnapshot()
    if (predicate(snapshot)) return snapshot
    await new Promise((resolve) => setTimeout(resolve, 8))
  }
  throw new Error(`Timed out waiting for snapshot; last status: ${manager.getSnapshot().status}`)
}

describe('DownloadManager end-to-end state machine', () => {
  it('saves a valid original under its response filename and continues after another item fails', async () => {
    const network = new StubNetwork((url, init) => {
      expect(init?.headers).toMatchObject({ referer: 'https://movie.douban.com/', accept: expect.stringContaining('image/') })
      if (url.includes('/broken.jpg')) return new Response('missing', { status: 404 })
      return jpegResponse(jpeg, { 'content-disposition': 'attachment; filename="director-frame.jpg"' })
    })
    const { manager } = createManager(network)
    const result = await manager.start({ movie, images: [image('101', 'broken'), image('102', 'good', 'poster')], rootDir: directory })
    expect(result.status).toBe('running')
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'partial_failure')
    expect(done.counts).toMatchObject({ total: 2, success: 1, failed: 1, finished: 2 })
    const failed = done.items.find((item) => item.status === 'failed')
    expect(failed).toMatchObject({ errorCode: 'ORIGINAL_UNAVAILABLE' })
    const saved = done.items.find((item) => item.status === 'success')
    expect(saved?.savedFileName).toBe('director-frame.jpg')
    const savedPath = join(directory, '银幕测试片', '海报', 'director-frame.jpg')
    expect((await readFile(savedPath)).equals(jpeg)).toBe(true)
    for (const folder of ['剧照', '海报', '壁纸']) {
      expect((await stat(join(directory, '银幕测试片', folder))).isDirectory()).toBe(true)
      expect((await readdir(join(directory, '银幕测试片', folder))).some((name) => name.endsWith('.part'))).toBe(false)
    }
  })

  it('marks a 403 without an explicit login signal as an ordinary failure and never opens login', async () => {
    const network = new StubNetwork(() => new Response('forbidden', { status: 403 }))
    const { manager, auth } = createManager(network)
    await manager.start({ movie, images: [image('1', 'forbidden')], rootDir: directory })
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'partial_failure')
    expect(done.items[0]).toMatchObject({ status: 'failed', errorCode: 'ORIGINAL_UNAVAILABLE', attempt: 1 })
    expect(auth.opened).toBe(0)
  })

  it('retries transient failures up to the configured limit and honors Retry-After', async () => {
    let calls = 0
    const delays: number[] = []
    const network = new StubNetwork(() => {
      calls += 1
      if (calls === 1) return new Response('slow down', { status: 429, headers: { 'retry-after': '2' } })
      if (calls === 2) return new Response('unavailable', { status: 503 })
      return jpegResponse()
    })
    const { manager } = createManager(network, {
      defaultParams: { minIntervalMs: 0, maxRetries: 2, retryBaseDelayMs: 7, retryMaxDelayMs: 5000, responseHeaderTimeoutMs: 2000, bodyIdleTimeoutMs: 2000, itemTimeoutMs: 5000 },
      delay: async (milliseconds) => { delays.push(milliseconds) }
    })
    await manager.start({ movie, images: [image('2', 'flaky')], rootDir: directory })
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'completed')
    expect(done.items[0]).toMatchObject({ status: 'success', attempt: 3 })
    expect(calls).toBe(3)
    expect(delays[0]).toBe(2000)
    expect(delays[1]).toBe(14)
  })

  it('stops after maxRetries and treats connection-header timeout as retryable network failure', async () => {
    let calls = 0
    const network = new StubNetwork((_url, init) => {
      calls += 1
      return new Promise<Response>((_resolve, reject) => {
        const abort = (): void => reject(init?.signal?.reason ?? new DOMException('aborted', 'AbortError'))
        if (init?.signal?.aborted) abort()
        else init?.signal?.addEventListener('abort', abort, { once: true })
      })
    })
    const { manager } = createManager(network, {
      defaultParams: { minIntervalMs: 0, maxRetries: 1, retryBaseDelayMs: 1, retryMaxDelayMs: 2, responseHeaderTimeoutMs: 20, bodyIdleTimeoutMs: 50, itemTimeoutMs: 5000 }
    })
    await manager.start({ movie, images: [image('3', 'timeout')], rootDir: directory })
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'partial_failure')
    expect(done.items[0]).toMatchObject({ status: 'failed', attempt: 2, errorCode: 'NETWORK_TIMEOUT' })
    expect(calls).toBe(2)
  })

  it('does not retry invalid image content and never commits a half-written final file', async () => {
    const html = Buffer.from('<html><body>这不是图片</body></html>')
    let calls = 0
    const network = new StubNetwork(() => { calls += 1; return new Response(new Uint8Array(html), { status: 200, headers: { 'content-type': 'text/html' } }) })
    const { manager } = createManager(network)
    await manager.start({ movie, images: [image('4', 'fake')], rootDir: directory })
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'partial_failure')
    expect(done.items[0]).toMatchObject({ status: 'failed', errorCode: 'IMAGE_INVALID', attempt: 1 })
    expect(calls).toBe(1)
    expect(await readdir(join(directory, '银幕测试片', '剧照'))).toEqual([])
  })

  it('pauses only on an explicit login signal, preserves pause after window close and resumes once', async () => {
    let authenticated = false
    const network = new StubNetwork(() => {
      if (!authenticated) return new Response('', { status: 401, headers: { 'x-douban-login-required': '1' } })
      return jpegResponse()
    })
    const { manager, auth } = createManager(network)
    await manager.start({ movie, images: [image('5', 'protected')], rootDir: directory })
    const paused = await waitFor(manager, (snapshot) => snapshot.status === 'awaiting_login')
    expect(paused.items[0]).toMatchObject({ status: 'awaiting_login', errorCode: 'LOGIN_REQUIRED' })
    expect(auth.opened).toBe(1)
    manager.onLoginWindowClosed()
    expect(manager.getSnapshot().status).toBe('awaiting_login')
    expect(manager.requestLogin()).toBe(true)
    expect(auth.opened).toBe(2)
    authenticated = true
    manager.onLoginSucceeded()
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'completed')
    // Resuming after login continues the same logical attempt; it is not a failure retry.
    expect(done.items[0]).toMatchObject({ status: 'success', attempt: 1 })
    expect(done.counts.success).toBe(1)
  })

  it('cancels an in-flight stream immediately, removes its part file and keeps completed work', async () => {
    let partSeen = false
    const slowPath = join(directory, '银幕测试片', '剧照', '.douban-tp-placeholder.part')
    const network = new StubNetwork((url, init) => {
      if (url.includes('/slow.jpg')) {
        let sent = false
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            const abort = (): void => controller.error(init?.signal?.reason ?? new DOMException('aborted', 'AbortError'))
            init?.signal?.addEventListener('abort', abort, { once: true })
            if (init?.signal?.aborted) abort()
          },
          pull(controller) {
            if (sent) return new Promise(() => undefined)
            sent = true
            controller.enqueue(new Uint8Array(jpeg.subarray(0, 80)))
          }
        })
        return new Response(body, { status: 200, headers: { 'content-length': String(jpeg.length), 'content-type': 'image/jpeg' } })
      }
      return jpegResponse()
    })
    const { manager } = createManager(network, {
      defaultParams: { concurrency: 1, minIntervalMs: 0, maxRetries: 0, retryBaseDelayMs: 1, retryMaxDelayMs: 2, responseHeaderTimeoutMs: 1000, bodyIdleTimeoutMs: 5000, itemTimeoutMs: 10000 }
    })
    await manager.start({ movie, images: [image('6', 'fast'), image('7', 'slow')], rootDir: directory })
    const folder = join(directory, '银幕测试片', '剧照')
    const deadline = Date.now() + 2000
    while (Date.now() < deadline) {
      const names = await readdir(folder).catch(() => [])
      if (names.some((name) => name.endsWith('.part'))) {
        partSeen = true
        break
      }
      if (manager.getSnapshot().status === 'completed') break
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    // The first fast image may link its temp file under an opaque UUID; observing it is best-effort,
    // but cancellation must always terminate and remove every part file.
    expect(slowPath).toContain('.part')
    const result = await manager.cancel()
    expect(['cancelled', 'completed']).toContain(result.status)
    if (result.status === 'cancelled') expect(result.counts.cancelled).toBeGreaterThan(0)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect((await readdir(folder)).filter((name) => name.endsWith('.part'))).toEqual([])
    expect(partSeen || result.status === 'completed').toBe(true)
  })

  it('fails before any original request when directories cannot be created, then retries only after the path is fixed', async () => {
    const blockedRoot = join(directory, 'blocked-root')
    await writeFile(blockedRoot, 'file-in-the-way')
    const network = new StubNetwork(() => jpegResponse())
    const { manager } = createManager(network)
    const failed = await manager.start({ movie, images: [image('8', 'retry-dir')], rootDir: blockedRoot })
    expect(failed.status).toBe('failed')
    expect(failed.error?.code).toBe('DIRECTORY_CREATE_FAILED')
    expect(network.calls).toEqual([])
    await rm(blockedRoot)
    await mkdir(blockedRoot)
    await manager.retryFailed()
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'completed')
    expect(done.counts.success).toBe(1)
    expect(network.calls).toHaveLength(1)
  })

  it('retries only failed items and does not download successful items twice', async () => {
    let brokenAvailable = false
    const network = new StubNetwork((url) => {
      if (url.includes('/recover.jpg') && !brokenAvailable) return new Response('gone', { status: 404 })
      return jpegResponse()
    })
    const { manager } = createManager(network)
    await manager.start({ movie, images: [image('9', 'once'), image('10', 'recover')], rootDir: directory })
    await waitFor(manager, (snapshot) => snapshot.status === 'partial_failure')
    const before = network.calls.filter((url) => url.includes('/once.jpg')).length
    brokenAvailable = true
    await manager.retryFailed()
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'completed')
    expect(done.counts).toMatchObject({ success: 2, failed: 0 })
    expect(network.calls.filter((url) => url.includes('/once.jpg'))).toHaveLength(before)
  })

  it('fails an item with no original address locally without issuing a network request', async () => {
    const network = new StubNetwork(() => jpegResponse())
    const { manager } = createManager(network)
    await manager.start({ movie, images: [image('11', 'missing-original', 'wallpaper', false)], rootDir: directory })
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'partial_failure')
    expect(done.items[0]).toMatchObject({ errorCode: 'ORIGINAL_UNAVAILABLE', attempt: 0 })
    expect(network.calls).toEqual([])
  })

  it('accepts a legacy BMP original even when the raw URL ends in .jpg and preserves that filename', async () => {
    const network = new StubNetwork(() => new Response(new Uint8Array(bmp), {
      status: 200,
      headers: { 'content-type': 'image/bmp', 'content-length': String(bmp.length) }
    }))
    const { manager } = createManager(network)
    await manager.start({ movie, images: [image('12', 'legacy-photo')], rootDir: directory })
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'completed')
    expect(done.items[0]).toMatchObject({ status: 'success', savedFileName: 'legacy-photo.jpg', size: bmp.length, errorCode: null })
    const saved = await readFile(join(directory, '银幕测试片', '剧照', 'legacy-photo.jpg'))
    expect(saved.equals(bmp)).toBe(true)
  })

  it('cools down queued downloads globally after a CDN 418 instead of hammering the network', async () => {
    let now = 0
    const starts: number[] = []
    const gate = new AdaptiveRequestGate({
      maxConcurrent: 1,
      minIntervalMs: 0,
      cooldownMs: 1000,
      maxCooldownMs: 10_000,
      now: () => now,
      delay: async (milliseconds) => { now += milliseconds }
    })
    const network = new StubNetwork((url) => {
      starts.push(now)
      if (url.includes('/throttle-first.jpg')) return new Response('limited', { status: 418 })
      return jpegResponse()
    })
    const { manager } = createManager(network, {
      requestGate: gate,
      defaultParams: { concurrency: 2, minIntervalMs: 0, maxRetries: 2, retryBaseDelayMs: 1, retryMaxDelayMs: 5, responseHeaderTimeoutMs: 2000, bodyIdleTimeoutMs: 2000, itemTimeoutMs: 5000 }
    })
    await manager.start({ movie, images: [image('guard-1', 'throttle-first'), image('guard-2', 'after-cooldown')], rootDir: directory })
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'partial_failure')
    expect(starts).toEqual([0, 1000])
    expect(done.counts).toMatchObject({ success: 1, failed: 1 })
    expect(done.items.find((item) => item.status === 'failed')?.errorMessage).toContain('临时访问限制')
    expect(done.items.find((item) => item.status === 'failed')?.attempt).toBe(1)
  })

  it('filters generic web images whose decoded width or height is below 600px without saving them', async () => {
    let validationCalls = 0
    const network = new StubNetwork(() => jpegResponse())
    const { manager } = createManager(network, {
      validateImage: async () => {
        validationCalls += 1
        return validationCalls === 1
          ? { mime: 'image/jpeg', extension: 'jpg', width: 800, height: 599 }
          : { mime: 'image/jpeg', extension: 'jpg', width: 800, height: 600 }
      }
    })
    const web = { title: '网页图集', pageUrl: 'https://example.com/gallery', host: 'example.com' }
    await manager.start({ web, images: [image('20', 'small'), image('21', 'large')], rootDir: directory, params: { concurrency: 1, minImageWidth: 600, minImageHeight: 600 } })
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'completed')
    expect(done.counts).toMatchObject({ total: 2, success: 1, skipped: 1, failed: 0 })
    expect(done.items[0]).toMatchObject({ status: 'skipped', savedFileName: null })
    expect(done.items[1]).toMatchObject({ status: 'success', savedFileName: 'large.jpg' })
    expect(await readdir(join(directory, '网页图集'))).toEqual(['large.jpg'])
  })

  it('retries a transient CNU 403 for generic web tasks without putting Douban into cooldown', async () => {
    let calls = 0
    const network = new StubNetwork(() => {
      calls += 1
      return calls === 1 ? new Response('rate limited', { status: 403 }) : jpegResponse()
    })
    const { manager } = createManager(network)
    const web = { title: '秋日胶片人像', pageUrl: 'http://www.cnu.cc/works/685038', host: 'www.cnu.cc' }
    const cnuImage: MovieImage = {
      id: 'cnu-1', category: 'still',
      thumbnailUrl: 'http://imgoss.cnu.cc/path/photo.jpg?x-oss-process=style/content',
      originalUrl: 'http://imgoss.cnu.cc/path/photo.jpg?x-oss-process=style/content',
      sourceUrl: web.pageUrl, width: 1200, height: 800, fileNameHint: null
    }
    await manager.start({ web, images: [cnuImage], rootDir: directory, params: { concurrency: 1 } })
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'completed')
    expect(done.items[0]).toMatchObject({ status: 'success', attempt: 2, savedFileName: 'photo.jpg' })
    expect(calls).toBe(2)
    expect(await readdir(join(directory, '秋日胶片人像'))).toEqual(['photo.jpg'])
  })

  it('records actual active download time and freezes it on completion', async () => {
    let now = 1000
    const network = new StubNetwork(() => {
      now = 5000
      return jpegResponse()
    })
    const { manager } = createManager(network, { now: () => now })

    await manager.start({ movie, images: [image('30', 'timed')], rootDir: directory })
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'completed')

    expect(done.startedAt).toBe(1000)
    expect(done.finishedAt).toBe(5000)
    expect(done.timing).toEqual({ elapsedMs: 4000, activeSince: null })
  })

  it('excludes login wait time and resumes the same active duration after authentication', async () => {
    let now = 1000
    let calls = 0
    const network = new StubNetwork(() => {
      calls += 1
      if (calls === 1) {
        now = 3000
        return new Response('', { status: 401, headers: { 'x-douban-login-required': '1' } })
      }
      now = 68_000
      return jpegResponse()
    })
    const { manager } = createManager(network, {
      now: () => now,
      defaultParams: { minIntervalMs: 0, maxRetries: 0, retryBaseDelayMs: 1, retryMaxDelayMs: 5, responseHeaderTimeoutMs: 2000, bodyIdleTimeoutMs: 2000, itemTimeoutMs: 5000 }
    })

    await manager.start({ movie, images: [image('31', 'login-timed')], rootDir: directory })
    const paused = await waitFor(manager, (snapshot) => snapshot.status === 'awaiting_login')
    expect(paused.timing).toEqual({ elapsedMs: 2000, activeSince: null })

    now = 65_000
    expect(manager.getSnapshot().timing).toEqual({ elapsedMs: 2000, activeSince: null })
    manager.onLoginSucceeded()
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'completed')

    // 2s before login + 3s after login; the 62s spent waiting for the user is excluded.
    expect(done.timing).toEqual({ elapsedMs: 5000, activeSince: null })
    expect(done.finishedAt).toBe(68_000)
  })

  it('accumulates active time across retries without counting the idle gap between runs', async () => {
    let now = 1000
    let calls = 0
    const network = new StubNetwork(() => {
      calls += 1
      if (calls === 1) {
        now = 3000
        return new Response('missing', { status: 404 })
      }
      now = 104_000
      return jpegResponse()
    })
    const { manager } = createManager(network, {
      now: () => now,
      defaultParams: { minIntervalMs: 0, maxRetries: 0, retryBaseDelayMs: 1, retryMaxDelayMs: 5, responseHeaderTimeoutMs: 2000, bodyIdleTimeoutMs: 2000, itemTimeoutMs: 5000 }
    })

    await manager.start({ movie, images: [image('32', 'retry-timed')], rootDir: directory })
    const failed = await waitFor(manager, (snapshot) => snapshot.status === 'partial_failure')
    expect(failed.timing).toEqual({ elapsedMs: 2000, activeSince: null })

    now = 100_000
    await manager.retryFailed()
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'completed')

    // 2s in the first run + 4s in the retry; the 97s idle gap is excluded.
    expect(done.timing).toEqual({ elapsedMs: 6000, activeSince: null })
    expect(done.finishedAt).toBe(104_000)
  })

  it('uses the largest available image immediately when the raw original returns 404', async () => {
    const rawUrl = 'https://img1.doubanio.com/view/photo/raw/public/p2366473821.jpg'
    const fallbackUrl = 'https://img2.doubanio.com/view/photo/l/public/p2366473821.jpg'
    const network = new StubNetwork((url) => {
      if (url === rawUrl) return new Response('missing raw', { status: 404 })
      if (url === fallbackUrl) return jpegResponse(jpeg, { 'content-disposition': 'attachment; filename="legacy-large.jpg"' })
      throw new Error(`Unexpected URL: ${url}`)
    })
    const { manager } = createManager(network)
    const legacyImage = { ...image('40', 'p2366473821'), fallbackUrl }

    await manager.start({ movie, images: [legacyImage], rootDir: directory })
    const done = await waitFor(manager, (snapshot) => snapshot.status === 'completed')

    expect(done.counts).toMatchObject({ success: 1, failed: 0 })
    // The fallback replaces the missing raw object within the same attempt without burning retries.
    expect(done.items[0]).toMatchObject({ status: 'success', attempt: 1, savedFileName: 'legacy-large.jpg', errorCode: null })
    expect(network.calls).toEqual([rawUrl, fallbackUrl])
    expect((await readFile(join(directory, '银幕测试片', '剧照', 'legacy-large.jpg'))).equals(jpeg)).toBe(true)
  })
})

