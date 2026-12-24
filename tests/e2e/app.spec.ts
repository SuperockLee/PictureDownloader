import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from 'playwright/test'

test.describe.configure({ mode: 'serial' })

const ROOT = process.cwd()
const JPEG = await readFile(join(ROOT, 'tests/fixtures/images/valid.jpg'))
const PERSON_DETAIL = await readFile(join(ROOT, 'tests/fixtures/person-detail.json'), 'utf8')
const PERSON_NAME = '蒂姆·罗宾斯'

interface MockState {
  manyImages: boolean
  paginated: boolean
  recoverAvailable: boolean
  slowAborted: boolean
  downloadHits: Record<string, number>
  loginWrites: number
}

interface TestHarness {
  app: ElectronApplication
  page: Page
  baseDir: string
  saveRoot: string
  userData: string
  state: MockState
  close(): Promise<void>
}

function photo(id: number, index: number): Record<string, unknown> {
  return {
    id: String(id),
    url: `https://www.douban.com/personage/27260288/photo/${id}/`,
    image: {
      large: { url: `https://img3.doubanio.com/view/photo/l/public/p${id}.jpg`, width: 1200 + index, height: 800 + index },
      normal: { url: `https://img3.doubanio.com/view/photo/m/public/p${id}.jpg`, width: 600, height: 400 },
      small: { url: `https://img3.doubanio.com/view/photo/s/public/p${id}.jpg`, width: 600, height: 400 },
      raw: null
    }
  }
}

function photoPage(state: MockState, start: number): Record<string, unknown> {
  if (state.manyImages) {
    const ids = Array.from({ length: 35 }, (_, index) => 2001 + index)
    return { start: 0, count: ids.length, total: ids.length, photos: ids.map(photo) }
  }
  const ids = [1001, 1002, 1003, 1004, 1005, 1006]
  if (!state.paginated) return { start: 0, count: ids.length, total: ids.length, photos: ids.map(photo) }
  const pageIds = start === 0 ? ids.slice(0, 3) : ids.slice(3)
  return { start, count: pageIds.length, total: ids.length, photos: pageIds.map(photo) }
}

function hasAuthCookie(request: IncomingMessage): boolean {
  return (request.headers.cookie ?? '').includes('e2e_session=e2e-secret-session-token')
}

async function startHarness(): Promise<TestHarness> {
  const state: MockState = { manyImages: false, paginated: false, recoverAvailable: false, slowAborted: false, downloadHits: {}, loginWrites: 0 }
  let baseUrl = ''
  const server = createServer((request, response) => { void handleRequest(request, response, state, () => baseUrl) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Mock server did not bind')
  baseUrl = `http://127.0.0.1:${address.port}`

  const baseDir = await mkdtemp(join(tmpdir(), 'douban-tp-person-e2e-'))
  const saveRoot = join(baseDir, 'originals')
  const userData = join(baseDir, 'user-data')
  const configPath = join(baseDir, 'e2e-config.json')
  await mkdir(saveRoot, { recursive: true })
  await mkdir(userData, { recursive: true })
  await writeFile(configPath, JSON.stringify({
    detailOrigin: baseUrl,
    mobileApiOrigin: `${baseUrl}/rexxar/api/v2/movie`,
    mobileAssetOrigin: baseUrl,
    personApiOrigin: `${baseUrl}/rexxar/api/v2/celebrity`,
    loginUrl: `${baseUrl}/passport/login`,
    successUrlPattern: '/login/success',
    allowedImageSuffixes: ['127.0.0.1'],
    allowedSourceSuffixes: ['127.0.0.1', 'www.douban.com'],
    loginAllowedOrigins: [baseUrl],
    cookieDomainSuffixes: ['127.0.0.1'],
    authCookieNames: ['e2e_session'],
    fastDownloads: true
  }))
  const app = await electron.launch({
    args: ['--no-sandbox', '.'],
    cwd: ROOT,
    env: { ...process.env, DOUBAN_TP_E2E: '1', DOUBAN_TP_E2E_CONFIG: configPath, DOUBAN_TP_E2E_USER_DATA: userData, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' }
  })
  const page = await app.firstWindow()
  try {
    await page.getByTestId('person-input').waitFor({ timeout: 12_000 })
  } catch (error) {
    const log = await readFile(join(userData, 'logs', 'douban-tp.log'), 'utf8').catch(() => '(no log)')
    throw new Error(`Renderer did not start: ${String(error)}\n${log}`)
  }
  await app.evaluate(({ dialog }, selectedPath) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selectedPath] })) as typeof dialog.showOpenDialog
  }, saveRoot)
  await app.evaluate(({ shell }) => {
    shell.openPath = async (target: string) => {
      ;(globalThis as unknown as { __doubanTpOpenedPath: string }).__doubanTpOpenedPath = target
      return ''
    }
  })
  return {
    app, page, baseDir, saveRoot, userData, state,
    async close() {
      await app.close().catch(() => undefined)
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(baseDir, { recursive: true, force: true })
    }
  }
}

async function handleRequest(request: IncomingMessage, response: ServerResponse, state: MockState, getBase: () => string): Promise<void> {
  const url = new URL(request.url ?? '/', getBase())
  if (url.pathname === '/rexxar/api/v2/celebrity/1054521') {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(PERSON_DETAIL)
    return
  }
  if (url.pathname === '/rexxar/api/v2/celebrity/1054521/photos') {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify(photoPage(state, Number(url.searchParams.get('start') ?? '0'))))
    return
  }
  if (url.pathname === '/passport/login') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><html><head><title>登录豆瓣</title></head><body><button id="login" onclick="fetch('/mock-login',{method:'POST'}).then(()=>location.href='/login/success')">登录测试账号</button></body></html>`)
    return
  }
  if (url.pathname === '/mock-login' && request.method === 'POST') {
    state.loginWrites += 1
    response.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': 'e2e_session=e2e-secret-session-token; Path=/; HttpOnly; SameSite=Lax' })
    response.end('ok')
    return
  }
  if (url.pathname === '/login/success') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<html><body>登录成功</body></html>')
    return
  }
  if (url.pathname.startsWith('/view/photo/')) {
    if (!['https://movie.douban.com/', 'http://movie.douban.com/'].includes(request.headers.referer ?? '')) {
      response.writeHead(418, { 'content-type': 'text/plain' })
      response.end('referer required')
      return
    }
    const match = /^\/view\/photo\/(raw|l|s|m|large)\/(public|movie_poster|celebrity)\/p(\d+)\.jpg$/.exec(url.pathname)
    if (!match) {
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('image not found')
      return
    }
    const [, size, , photoId] = match
    if (size !== 'raw') {
      response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) })
      response.end(JPEG)
      return
    }
    state.downloadHits[photoId] = (state.downloadHits[photoId] ?? 0) + 1
    if (photoId === '1002' && !hasAuthCookie(request)) {
      response.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'x-douban-login-required': '1' })
      response.end('<html><body>登录豆瓣后继续</body></html>')
      return
    }
    if (photoId === '1005' || (photoId === '1003' && !state.recoverAvailable)) {
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('original unavailable')
      return
    }
    if (photoId === '1004') {
      response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) })
      response.write(JPEG.subarray(0, 72))
      request.once('close', () => { state.slowAborted = true })
      setTimeout(() => { if (!response.destroyed) response.end() }, 15_000).unref()
      return
    }
    response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) })
    response.end(JPEG)
    return
  }
  response.writeHead(404, { 'content-type': 'text/plain' })
  response.end('not found')
}

async function parsePerson(page: Page, input = 'https://movie.douban.com/celebrity/1054521/', expectedName = PERSON_NAME): Promise<void> {
  await page.getByTestId('person-input').fill(input)
  await page.getByTestId('parse-button').click()
  await expect(page.getByTestId('person-info')).toContainText(expectedName)
}

async function chooseDirectory(page: Page): Promise<void> {
  await page.getByTestId('choose-directory-button').click()
  await expect(page.getByTestId('save-directory')).toContainText('originals')
}

async function selectImages(page: Page, ids: number[]): Promise<void> {
  for (const id of ids) await page.getByTestId(`pick-douban-${id}`).click()
  await expect(page.getByTestId('selected-count')).toHaveText(String(ids.length))
}

async function waitForPart(directory: string, timeoutMs = 3500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const names = await readdir(directory).catch(() => [])
    if (names.some((name) => name.startsWith('.douban-tp-') && name.endsWith('.part'))) return true
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return false
}

test('1. 输入人物详情页链接后展示人物资料、全部图片数量和真实缩略图预览', async () => {
  const harness = await startHarness()
  try {
    await parsePerson(harness.page, 'https://movie.douban.com/celebrity/1054521/?from=share')
    await expect(harness.page.getByTestId('person-info')).toContainText('Tim Robbins')
    await expect(harness.page.getByTestId('total-image-count')).toContainText('6 张')
    const thumbnail = harness.page.getByTestId('image-card-douban-1001').locator('img')
    await expect.poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(320)
    await harness.page.getByTestId('image-card-douban-1001').locator('.image-stage').click()
    await expect(harness.page.getByTestId('preview-modal')).toBeVisible()
    await harness.page.locator('.ant-modal-close').click()
    expect(await readdir(harness.saveRoot)).toEqual([])
  } finally { await harness.close() }
})

test('2. 下载原图直接保存到所选目录下的人物同名文件夹，不创建电影或分类目录', async () => {
  const harness = await startHarness()
  try {
    await parsePerson(harness.page)
    await selectImages(harness.page, [1001, 1006])
    await chooseDirectory(harness.page)
    await harness.page.getByTestId('start-download-button').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    await expect(harness.page.getByTestId('count-success')).toHaveText('2')
    const personDir = join(harness.saveRoot, PERSON_NAME)
    expect((await readdir(personDir)).sort()).toEqual(['p1001.jpg', 'p1006.jpg'])
    expect((await readFile(join(personDir, 'p1001.jpg'))).equals(JPEG)).toBe(true)
    await harness.page.getByTestId('open-directory-button').click()
    await expect.poll(() => harness.app.evaluate(() => (globalThis as unknown as { __doubanTpOpenedPath?: string }).__doubanTpOpenedPath)).toBe(personDir)
  } finally { await harness.close() }
})

test('3. 单项失败继续任务，只重试失败项目并最终全部完成', async () => {
  const harness = await startHarness()
  try {
    await parsePerson(harness.page)
    await selectImages(harness.page, [1003, 1006])
    await chooseDirectory(harness.page)
    await harness.page.getByTestId('start-download-button').click()
    await expect(harness.page.getByTestId('task-panel')).toContainText('部分项目未完成')
    await expect(harness.page.getByTestId('count-success')).toHaveText('1')
    await expect(harness.page.getByTestId('count-failed')).toHaveText('1')
    harness.state.recoverAvailable = true
    await harness.page.getByTestId('retry-button').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    expect(harness.state.downloadHits['1006']).toBe(1)
    expect((await readdir(join(harness.saveRoot, PERSON_NAME))).sort()).toEqual(['p1003.jpg', 'p1006.jpg'])
  } finally { await harness.close() }
})

test('4. 人物图片要求登录时暂停并弹出独立窗口，登录后自动恢复下载', async () => {
  const harness = await startHarness()
  try {
    await parsePerson(harness.page)
    await selectImages(harness.page, [1002])
    await chooseDirectory(harness.page)
    const loginPromise = harness.app.waitForEvent('window')
    await harness.page.getByTestId('start-download-button').click()
    const login = await loginPromise
    await expect(harness.page.getByTestId('login-required-banner')).toBeVisible()
    await login.locator('#login').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    expect((await readdir(join(harness.saveRoot, PERSON_NAME)))).toEqual(['p1002.jpg'])
    const encrypted = await readFile(join(harness.userData, 'douban-session.enc'))
    expect(encrypted.toString('utf8')).not.toContain('e2e-secret-session-token')
  } finally { await harness.close() }
})

test('5. 关闭登录窗口后保留人物选择和暂停任务，可重新登录恢复', async () => {
  const harness = await startHarness()
  try {
    await parsePerson(harness.page)
    await selectImages(harness.page, [1002])
    await chooseDirectory(harness.page)
    const firstPromise = harness.app.waitForEvent('window')
    await harness.page.getByTestId('start-download-button').click()
    const first = await firstPromise
    await expect(harness.page.getByTestId('login-required-banner')).toBeVisible()
    await first.close()
    await expect(harness.page.getByTestId('auth-status')).toContainText('等待重新登录')
    await expect(harness.page.getByTestId('selected-count')).toHaveText('1')
    const secondPromise = harness.app.waitForEvent('window')
    await harness.page.getByTestId('relogin-button').click()
    const second = await secondPromise
    await second.locator('#login').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
  } finally { await harness.close() }
})

test('6. 取消人物图片任务会中止下载并保留此前完成的原图，不留下临时文件', async () => {
  const harness = await startHarness()
  try {
    await parsePerson(harness.page)
    await selectImages(harness.page, [1001, 1004])
    await chooseDirectory(harness.page)
    await harness.page.getByTestId('start-download-button').click()
    await expect(harness.page.getByTestId('count-success')).toHaveText('1')
    const personDir = join(harness.saveRoot, PERSON_NAME)
    expect(await waitForPart(personDir)).toBe(true)
    await harness.page.getByTestId('cancel-button').click()
    await expect(harness.page.getByTestId('task-panel')).toContainText('任务已取消')
    expect(await readdir(personDir)).toEqual(['p1001.jpg'])
    await expect.poll(() => harness.state.slowAborted).toBe(true)
  } finally { await harness.close() }
})

test('7. 清除会话后下一次人物图片下载会再次要求登录', async () => {
  const harness = await startHarness()
  try {
    await parsePerson(harness.page)
    await selectImages(harness.page, [1002])
    await chooseDirectory(harness.page)
    const firstPromise = harness.app.waitForEvent('window')
    await harness.page.getByTestId('start-download-button').click()
    const first = await firstPromise
    await first.locator('#login').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    const clearPromise = harness.app.waitForEvent('window')
    await harness.page.getByTestId('auth-status').click()
    await harness.page.getByText('清除会话并重新登录', { exact: true }).click()
    const clearWindow = await clearPromise
    await clearWindow.close()
    await expect(harness.page.getByTestId('auth-status')).toContainText('等待重新登录')
    await parsePerson(harness.page)
    await selectImages(harness.page, [1002])
    const nextPromise = harness.app.waitForEvent('window')
    await harness.page.getByTestId('start-download-button').click()
    const next = await nextPromise
    await expect(harness.page.getByTestId('login-required-banner')).toBeVisible()
    await next.close()
  } finally { await harness.close() }
})

test('8. 移动端人物链接会分页解析全部图片，并保存到人物文件夹', async () => {
  const harness = await startHarness()
  try {
    harness.state.paginated = true
    await parsePerson(harness.page, 'https://m.douban.com/movie/celebrity/1054521/photos')
    await expect(harness.page.getByTestId('total-image-count')).toContainText('6 张')
    await selectImages(harness.page, [1006])
    await chooseDirectory(harness.page)
    await harness.page.getByTestId('start-download-button').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    expect(await readdir(join(harness.saveRoot, PERSON_NAME))).toEqual(['p1006.jpg'])
  } finally { await harness.close() }
})

test('9. 人物图片较多时首批只渲染 24 张，通过加载更多逐批显示', async () => {
  const harness = await startHarness()
  try {
    harness.state.manyImages = true
    await parsePerson(harness.page)
    await expect(harness.page.getByTestId('total-image-count')).toContainText('35 张')
    await expect(harness.page.locator('[data-testid^="image-card-"]')).toHaveCount(24)
    await harness.page.getByTestId('load-more-images').click()
    await expect(harness.page.locator('[data-testid^="image-card-"]')).toHaveCount(35)
    await expect(harness.page.getByTestId('load-more-images')).toHaveCount(0)
  } finally { await harness.close() }
})
