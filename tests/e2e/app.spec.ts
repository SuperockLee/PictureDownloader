import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from 'playwright/test'

test.describe.configure({ mode: 'serial' })

const ROOT = process.cwd()
const JPEG = await readFile(join(ROOT, 'tests/fixtures/images/valid.jpg'))
const SECURITY_CHALLENGE_HTML = await readFile(join(ROOT, 'tests/fixtures/detail-security-challenge.html'), 'utf8')
const MOBILE_FIXTURES = {
  movie: await readFile(join(ROOT, 'tests/fixtures/mobile-movie.json'), 'utf8'),
  stillsPage1: await readFile(join(ROOT, 'tests/fixtures/mobile-stills-page1.json'), 'utf8'),
  stillsPage2: await readFile(join(ROOT, 'tests/fixtures/mobile-stills-page2.json'), 'utf8'),
  covers: await readFile(join(ROOT, 'tests/fixtures/mobile-covers.json'), 'utf8'),
  wallpapers: await readFile(join(ROOT, 'tests/fixtures/mobile-wallpapers.json'), 'utf8')
}

interface MockState {
  securityDesktop: boolean
  manyImages: boolean
  recoverAvailable: boolean
  slowAborted: boolean
  downloadHits: Record<string, number>
  loginWrites: number
  locationHits: number
}

interface TestHarness {
  app: ElectronApplication
  page: Page
  baseDir: string
  saveRoot: string
  userData: string
  configPath: string
  state: MockState
  server: ReturnType<typeof createServer>
  close(): Promise<void>
}

function movieHtml(baseUrl: string, manyImages = false): string {
  const baseItems = [
    ['still-good', 'still', 'still-original.jpg'],
    ['still-slow', 'still', 'slow-original.jpg'],
    ['still-login', 'still', 'login-original.jpg'],
    ['poster-ok', 'poster', 'poster-original.jpg'],
    ['poster-recover', 'poster', 'recovered-poster.jpg'],
    ['poster-always-fail', 'poster', 'unavailable-poster.jpg']
  ] as const
  const items = manyImages
    ? [...baseItems, ...Array.from({ length: 30 }, (_, index) => [`extra-${index + 1}`, 'still', `extra-${index + 1}.jpg`] as const)]
    : [...baseItems]
  const images = items.map(([id, category, fileName], index) => ({
    id,
    category,
    thumbnailUrl: `${baseUrl}/images/${id}.jpg?thumb=1`,
    originalUrl: `${baseUrl}/images/${id}.jpg`,
    sourceUrl: `${baseUrl}/photos/photo/${7000 + index}/`,
    width: category === 'poster' ? 1000 : 1920,
    height: category === 'poster' ? 1500 : 1080,
    fileNameHint: fileName
  }))
  return `<!doctype html><html lang="zh-CN"><head><title>银幕测试片</title></head><body>
    <h1><span property="v:itemreviewed">银幕测试片</span><span class="year">(1994)</span></h1>
    <script id="douban-tp-data" type="application/json">${JSON.stringify({ name: '银幕测试片', year: 1994, images })}</script>
  </body></html>`
}

function hasAuthCookie(request: IncomingMessage): boolean {
  return (request.headers.cookie ?? '').includes('e2e_session=e2e-secret-session-token')
}

async function startHarness(): Promise<TestHarness> {
  const state: MockState = { securityDesktop: false, manyImages: false, recoverAvailable: false, slowAborted: false, downloadHits: {}, loginWrites: 0, locationHits: 0 }
  let baseUrl = ''
  const server = createServer((request, response) => {
    void handleRequest(request, response, state, () => baseUrl)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Mock server did not bind to a TCP port')
  baseUrl = `http://127.0.0.1:${address.port}`

  const baseDir = await mkdtemp(join(tmpdir(), 'douban-tp-e2e-'))
  const saveRoot = join(baseDir, 'originals')
  const userData = join(baseDir, 'user-data')
  const configPath = join(baseDir, 'e2e-config.json')
  await mkdir(saveRoot, { recursive: true })
  await mkdir(userData, { recursive: true })
  await writeFile(
    configPath,
    JSON.stringify({
      detailOrigin: baseUrl,
      photoOrigin: baseUrl,
      mobileApiOrigin: `${baseUrl}/rexxar/api/v2/movie`,
      mobileAssetOrigin: baseUrl,
      locationUrl: `${baseUrl}/location`,
      loginUrl: `${baseUrl}/passport/login`,
      successUrlPattern: '/login/success',
      allowedImageSuffixes: ['127.0.0.1'],
      allowedSourceSuffixes: ['127.0.0.1'],
      loginAllowedOrigins: [baseUrl],
      cookieDomainSuffixes: ['127.0.0.1'],
      authCookieNames: ['e2e_session'],
      fastDownloads: true
    })
  )
  const app = await electron.launch({
    // The CI desktop account runs inside a Windows AppContainer whose launch token cannot
    // traverse the downloaded runtime directory. Chromium's OS sandbox would exit before
    // application code runs, so only this local E2E launcher disables that process sandbox;
    // the BrowserWindow security preferences under test remain enabled in main/index.ts.
    args: ['--no-sandbox', '.'],
    cwd: ROOT,
    env: {
      ...process.env,
      DOUBAN_TP_E2E: '1',
      DOUBAN_TP_E2E_CONFIG: configPath,
      DOUBAN_TP_E2E_USER_DATA: userData,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
    }
  })
  const page = await app.firstWindow()
  const browserMessages: string[] = []
  page.on('console', (message) => browserMessages.push(`console.${message.type()}: ${message.text()}`))
  page.on('pageerror', (error) => browserMessages.push(`pageerror: ${error.stack ?? error.message}`))
  try {
    await page.getByTestId('movie-input').waitFor({ timeout: 12_000 })
  } catch (error) {
    const appLog = await readFile(join(userData, 'logs', 'douban-tp.log'), 'utf8').catch(() => '(no application log)')
    throw new Error(`Renderer did not become ready at ${page.url()}. ${browserMessages.join('\n')}\nApplication log:\n${appLog}\n${String(error)}`)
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
    app,
    page,
    baseDir,
    saveRoot,
    userData,
    configPath,
    state,
    server,
    async close() {
      await app.close().catch(() => undefined)
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(baseDir, { recursive: true, force: true })
    }
  }
}

async function handleRequest(request: IncomingMessage, response: ServerResponse, state: MockState, getBase: () => string): Promise<void> {
  const url = new URL(request.url ?? '/', getBase())
  if (url.pathname === '/location') {
    state.locationHits += 1
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ success: true, city: 'Nanning', region: 'Guangxi', country: 'China', latitude: 22.8167, longitude: 108.3167 }))
    return
  }
  if (url.pathname === '/subject/1292052/') {
    if (state.securityDesktop) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(SECURITY_CHALLENGE_HTML)
      return
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(movieHtml(getBase(), state.manyImages))
    return
  }
  if (url.pathname === '/rexxar/api/v2/movie/1292052') {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(MOBILE_FIXTURES.movie)
    return
  }
  if (url.pathname === '/rexxar/api/v2/movie/1292052/photos') {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(url.searchParams.get('start') === '2' ? MOBILE_FIXTURES.stillsPage2 : MOBILE_FIXTURES.stillsPage1)
    return
  }
  if (url.pathname === '/rexxar/api/v2/movie/1292052/covers') {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(MOBILE_FIXTURES.covers)
    return
  }
  if (url.pathname === '/rexxar/api/v2/movie/1292052/wallpapers') {
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    response.end(MOBILE_FIXTURES.wallpapers)
    return
  }
  if (url.pathname === '/passport/login') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><html><head><title>登录豆瓣</title></head><body>
      <h1>模拟豆瓣登录</h1><p>此页面只用于本地端到端测试。</p>
      <button id="login" onclick="fetch('/mock-login',{method:'POST'}).then(()=>location.href='/login/success')">登录测试账号</button>
    </body></html>`)
    return
  }
  if (url.pathname === '/mock-login' && request.method === 'POST') {
    state.loginWrites += 1
    response.writeHead(200, {
      'content-type': 'text/plain',
      'set-cookie': 'e2e_session=e2e-secret-session-token; Path=/; HttpOnly; SameSite=Lax'
    })
    response.end('ok')
    return
  }
  if (url.pathname === '/login/success') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<html><body>登录成功，正在返回应用…</body></html>')
    return
  }
  if (url.pathname.startsWith('/images/')) {
    if (!['https://movie.douban.com/', 'http://movie.douban.com/'].includes(request.headers.referer ?? '')) {
      response.writeHead(418, { 'content-type': 'text/plain' })
      response.end('referer required')
      return
    }
    const key = url.pathname.slice('/images/'.length).replace(/\.jpg$/, '')
    const isThumbnail = url.searchParams.has('thumb')
    if (isThumbnail) {
      response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) })
      response.end(JPEG)
      return
    }
    state.downloadHits[key] = (state.downloadHits[key] ?? 0) + 1
    if (key === 'still-login' && !hasAuthCookie(request)) {
      response.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'x-douban-login-required': '1' })
      response.end('<html><body>登录豆瓣后继续</body></html>')
      return
    }
    if (key === 'poster-always-fail' || (key === 'poster-recover' && !state.recoverAvailable)) {
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('original unavailable')
      return
    }
    if (key === 'still-slow') {
      response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) })
      response.write(JPEG.subarray(0, 72))
      request.once('close', () => { state.slowAborted = true })
      setTimeout(() => { if (!response.destroyed) response.end() }, 15_000).unref()
      return
    }
    const names: Record<string, string> = {
      'still-good': 'still-original.jpg',
      'still-login': 'login-original.jpg',
      'poster-ok': 'poster-original.jpg',
      'poster-recover': 'recovered-poster.jpg'
    }
    const fileName = names[key] ?? `${key}.jpg`
    response.writeHead(200, {
      'content-type': 'image/jpeg',
      'content-length': String(JPEG.length),
      'content-disposition': `attachment; filename="${fileName}"`
    })
    response.end(JPEG)
    return
  }
  if (url.pathname.startsWith('/view/photo/')) {
    if (!['https://movie.douban.com/', 'http://movie.douban.com/'].includes(request.headers.referer ?? '')) {
      response.writeHead(418, { 'content-type': 'text/plain' })
      response.end('referer required')
      return
    }
    const match = /^\/view\/photo\/(raw|l|s|m|large)\/(public|movie_poster|celebrity)\/([^/]+)$/.exec(url.pathname)
    if (!match) {
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('image not found')
      return
    }
    response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) })
    response.end(JPEG)
    return
  }
  response.writeHead(404, { 'content-type': 'text/plain' })
  response.end('not found')
}

async function parseMovie(page: Page, input = '1292052', expectedName = '银幕测试片'): Promise<void> {
  await page.getByTestId('movie-input').fill(input)
  await page.getByTestId('parse-button').click()
  await expect(page.getByTestId('movie-info')).toContainText(expectedName)
}

async function selectAndStart(page: Page, imageIds: string[]): Promise<void> {
  const categories: Record<string, string> = { still: 'still', poster: 'poster' }
  for (const imageId of imageIds) {
    const category = imageId.startsWith('poster') ? 'poster' : (categories[imageId.split('-')[0]] ?? 'still')
    await page.getByTestId(`tab-${category}`).click()
    await page.getByTestId(`pick-${imageId}`).click()
  }
  if (!(await page.getByTestId('save-directory').textContent())?.includes('originals')) {
    await page.getByTestId('choose-directory-button').click()
    await expect(page.getByTestId('save-directory')).toContainText('originals')
  }
  await expect(page.getByTestId('selected-count')).toHaveText(String(imageIds.length))
  await page.getByTestId('start-download-button').click()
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

test('1. 解析固定页面并在真实窗口中展示电影、三类数量、空分类与大图预览', async () => {
  const harness = await startHarness()
  try {
    const chineseSystem = await harness.page.evaluate(() => navigator.language.toLowerCase().startsWith('zh'))
    expect(await harness.page.title()).toBe(chineseSystem ? '图片下载器' : 'PictureDownloader')
    await expect(harness.page.locator('.brand-name')).toHaveText('银幕拾光')
    await expect(harness.page.locator('.brand-sub')).toHaveText('DOUBAN ORIGINAL ARCHIVE')
    await expect(harness.page.getByText('原图直存 · 本地处理')).toHaveCount(0)
    const scrollbarState = await harness.page.evaluate(() => ({
      scrollbarWidth: getComputedStyle(document.documentElement).scrollbarWidth,
      overflowY: getComputedStyle(document.documentElement).overflowY
    }))
    expect(scrollbarState.scrollbarWidth).toBe('none')
    expect(scrollbarState.overflowY).not.toBe('hidden')
    const brandMark = await harness.page.locator('.brand-mark').boundingBox()
    expect(brandMark?.width).toBeGreaterThanOrEqual(50)
    expect(brandMark?.height).toBeGreaterThanOrEqual(50)
    await parseMovie(harness.page, 'https://movie.douban.com/subject/1292052/?from=share')
    await expect(harness.page.getByTestId('tab-still')).toContainText('3')
    await expect(harness.page.getByTestId('tab-poster')).toContainText('3')
    await expect(harness.page.getByTestId('tab-wallpaper')).toContainText('0')
    await expect(harness.page.getByTestId('image-card-still-good')).toBeVisible()
    await harness.page.getByTestId('tab-wallpaper').click()
    await expect(harness.page.getByTestId('empty-wallpaper')).toContainText('0 张图片')
    await harness.page.getByTestId('tab-still').click()
    await harness.page.getByTestId('image-card-still-good').locator('.image-stage').click()
    await expect(harness.page.getByTestId('preview-modal')).toBeVisible()
    await expect(harness.page.getByTestId('preview-modal').locator('img')).toBeVisible()
    await harness.page.locator('.ant-modal-close').click()
    // Viewing the large preview may request the original for display, but must never create files.
    expect(await readdir(harness.saveRoot)).toEqual([])
  } finally {
    await harness.close()
  }
})

test('2. 选择图片与目录后下载原图，更新进度并打开结果目录', async () => {
  const harness = await startHarness()
  try {
    await parseMovie(harness.page)
    await selectAndStart(harness.page, ['still-good', 'poster-ok'])
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    await expect(harness.page.getByTestId('task-completed')).toContainText('全部图片下载完成')
    await expect(harness.page.getByTestId('download-total-time')).toContainText('总用时')
    await expect(harness.page.getByTestId('count-success')).toHaveText('2')
    await expect(harness.page.getByTestId('count-failed')).toHaveText('0')
    const movieDir = join(harness.saveRoot, '银幕测试片')
    expect((await readdir(movieDir)).sort()).toEqual(['剧照', '海报', '壁纸'].sort())
    expect((await readFile(join(movieDir, '剧照', 'still-original.jpg'))).equals(JPEG)).toBe(true)
    expect((await readFile(join(movieDir, '海报', 'poster-original.jpg'))).equals(JPEG)).toBe(true)
    await harness.page.getByTestId('open-directory-button').click()
    await expect.poll(() => harness.app.evaluate(() => (globalThis as unknown as { __doubanTpOpenedPath?: string }).__doubanTpOpenedPath)).toBe(movieDir)
  } finally {
    await harness.close()
  }
})

test('3. 单项失败不终止任务，只重试失败项目并最终完成', async () => {
  const harness = await startHarness()
  try {
    await parseMovie(harness.page)
    await selectAndStart(harness.page, ['poster-ok', 'poster-recover'])
    await expect(harness.page.getByTestId('task-panel')).toContainText('部分项目未完成')
    await expect(harness.page.getByTestId('count-success')).toHaveText('1')
    await expect(harness.page.getByTestId('count-failed')).toHaveText('1')
    await expect(harness.page.locator('.failed-list')).toContainText('原图暂不可用')
    harness.state.recoverAvailable = true
    await harness.page.getByTestId('retry-button').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    await expect(harness.page.getByTestId('count-success')).toHaveText('2')
    await expect(harness.page.getByTestId('count-failed')).toHaveText('0')
    expect(harness.state.downloadHits['poster-ok']).toBe(1)
    expect(harness.state.downloadHits['poster-recover']).toBe(2)
    expect((await readFile(join(harness.saveRoot, '银幕测试片', '海报', 'recovered-poster.jpg'))).equals(JPEG)).toBe(true)
  } finally {
    await harness.close()
  }
})

test('4. 原图要求登录时打开独立窗口，登录后自动关闭并恢复下载且只保存加密会话', async () => {
  const harness = await startHarness()
  try {
    await parseMovie(harness.page)
    const loginPromise = harness.app.waitForEvent('window')
    await selectAndStart(harness.page, ['still-login'])
    const loginPage = await loginPromise
    await expect(harness.page.getByTestId('login-required-banner')).toBeVisible()
    await expect(harness.page.getByTestId('task-panel')).toContainText('等待豆瓣登录')
    await expect(harness.page.getByTestId('remaining-download-time')).toContainText('等待登录，剩余时间暂停')
    await loginPage.locator('#login').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    await expect(harness.page.getByTestId('download-total-time')).toContainText('总用时')
    await expect(harness.page.getByTestId('auth-status')).toContainText('豆瓣已登录')
    expect(loginPage.isClosed()).toBe(true)
    expect(harness.state.loginWrites).toBe(1)
    expect((await readFile(join(harness.saveRoot, '银幕测试片', '剧照', 'login-original.jpg'))).equals(JPEG)).toBe(true)
    await expect.poll(async () => {
      try { return (await readFile(join(harness.userData, 'douban-session.enc'))).length }
      catch { return 0 }
    }).toBeGreaterThan(20)
    const encrypted = await readFile(join(harness.userData, 'douban-session.enc'))
    expect(encrypted.toString('utf8')).not.toContain('e2e-secret-session-token')
    expect(encrypted.toString('utf8')).not.toContain('e2e_session')
  } finally {
    await harness.close()
  }
})

test('5. 关闭登录窗口保持暂停与选择，可稍后重新登录并恢复', async () => {
  const harness = await startHarness()
  try {
    await parseMovie(harness.page)
    const firstLoginPromise = harness.app.waitForEvent('window')
    await selectAndStart(harness.page, ['still-login'])
    const firstLogin = await firstLoginPromise
    await expect(harness.page.getByTestId('login-required-banner')).toBeVisible()
    await firstLogin.close()
    await expect(harness.page.getByTestId('auth-status')).toContainText('等待重新登录')
    await expect(harness.page.getByTestId('login-required-banner')).toBeVisible()
    await expect(harness.page.getByTestId('selected-count')).toHaveText('1')
    await harness.page.waitForTimeout(250)
    await expect(harness.page.getByTestId('task-panel')).toContainText('等待豆瓣登录')
    expect(harness.state.downloadHits['still-login']).toBe(1)
    const secondLoginPromise = harness.app.waitForEvent('window')
    await harness.page.getByTestId('relogin-button').click()
    const secondLogin = await secondLoginPromise
    // The re-login button stays available while the dialog is open and simply refocuses it.
    await expect(harness.page.getByTestId('auth-status')).toContainText('登录窗口已打开')
    try {
      await secondLogin.locator('#login').click()
    } catch (error) {
      const appLog = await readFile(join(harness.userData, 'logs', 'douban-tp.log'), 'utf8').catch(() => '(no log)')
      throw new Error(`Second login window closed unexpectedly at ${secondLogin.url()}.\n${appLog}\n${String(error)}`)
    }
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    expect(harness.page.isClosed()).toBe(false)
  } finally {
    await harness.close()
  }
})

test('6. 取消任务中止下载、清理临时文件并保留已经完成的原图', async () => {
  const harness = await startHarness()
  try {
    await parseMovie(harness.page)
    // With the safer single-concurrency default, keep the fast item before the intentionally
    // stalled stream in the parsed movie order so one completed file is preserved before cancel.
    await selectAndStart(harness.page, ['still-good', 'still-slow'])
    await expect(harness.page.getByTestId('count-success')).toHaveText('1')
    await expect(harness.page.getByTestId('remaining-download-time')).toContainText(/预计还需|正在估算|即将完成/)
    const stillDir = join(harness.saveRoot, '银幕测试片', '剧照')
    expect(await waitForPart(stillDir)).toBe(true)
    await harness.page.getByTestId('cancel-button').click()
    await expect(harness.page.getByTestId('task-panel')).toContainText('任务已取消')
    await expect(harness.page.getByTestId('count-success')).toHaveText('1')
    expect((await readFile(join(stillDir, 'still-original.jpg'))).equals(JPEG)).toBe(true)
    expect(await readdir(stillDir)).toEqual(['still-original.jpg'])
    await expect.poll(() => harness.state.slowAborted).toBe(true)
  } finally {
    await harness.close()
  }
})

test('7. 清除会话后窗口弹出登录页，下一次登录要求会再次触发登录', async () => {
  const harness = await startHarness()
  try {
    await parseMovie(harness.page)
    const loginPromise = harness.app.waitForEvent('window')
    await selectAndStart(harness.page, ['still-login'])
    const loginPage = await loginPromise
    await loginPage.locator('#login').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    await expect(harness.page.getByTestId('auth-status')).toContainText('豆瓣已登录')

    const clearLoginPromise = harness.app.waitForEvent('window')
    await harness.page.getByTestId('auth-status').click()
    await harness.page.getByText('清除会话并重新登录', { exact: true }).click()
    const clearLoginWindow = await clearLoginPromise
    await expect(harness.page.getByTestId('auth-status')).toContainText('登录窗口已打开')
    await clearLoginWindow.close()
    await expect(harness.page.getByTestId('auth-status')).toContainText('等待重新登录')

    await parseMovie(harness.page)
    const nextLoginPromise = harness.app.waitForEvent('window')
    await harness.page.getByTestId('tab-still').click()
    await harness.page.getByTestId('pick-still-login').click()
    await harness.page.getByTestId('start-download-button').click()
    const nextLoginWindow = await nextLoginPromise
    await expect(harness.page.getByTestId('login-required-banner')).toBeVisible()
    await expect(harness.page.getByTestId('selected-count')).toHaveText('1')
    expect(nextLoginWindow.isClosed()).toBe(false)
    await nextLoginWindow.close()
  } finally {
    await harness.close()
  }
})

test('8. 桌面详情页被安全验证拦截时改走官方移动接口，缩略图与原图下载仍可完成', async () => {
  const harness = await startHarness()
  try {
    harness.state.securityDesktop = true
    await parseMovie(harness.page, 'https://movie.douban.com/subject/1292052/', '肖申克的救赎')
    await expect(harness.page.getByTestId('movie-info')).toContainText('1994')
    await expect(harness.page.getByTestId('tab-still')).toContainText('3')
    await expect(harness.page.getByTestId('tab-poster')).toContainText('1')
    await expect(harness.page.getByTestId('tab-wallpaper')).toContainText('1')
    const firstThumbnail = harness.page.getByTestId('image-card-douban-2635663142').locator('img')
    await expect.poll(() => firstThumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(320)
    await harness.page.getByTestId('pick-douban-2635663142').click()
    await harness.page.getByTestId('choose-directory-button').click()
    await expect(harness.page.getByTestId('save-directory')).toContainText('originals')
    await harness.page.getByTestId('start-download-button').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    await expect(harness.page.getByTestId('count-success')).toHaveText('1')
    const saved = join(harness.saveRoot, '肖申克的救赎', '剧照', 'p2635663142.jpg')
    expect((await readFile(saved)).equals(JPEG)).toBe(true)
  } finally {
    await harness.close()
  }
})

test('9. 大图片集合首批只渲染 24 张，通过加载更多逐批显示以降低请求峰值', async () => {
  const harness = await startHarness()
  try {
    harness.state.manyImages = true
    await parseMovie(harness.page)
    await expect(harness.page.getByTestId('tab-still')).toContainText('33')
    await expect(harness.page.locator('[data-testid^="image-card-"]')).toHaveCount(24)
    await expect(harness.page.getByTestId('load-more-images')).toBeVisible()
    await harness.page.getByTestId('load-more-images').click()
    await expect(harness.page.locator('[data-testid^="image-card-"]')).toHaveCount(33)
    await expect(harness.page.getByTestId('load-more-images')).toHaveCount(0)
  } finally {
    await harness.close()
  }
})

test('10. 电影模式只保留一个总复选框，勾选一次即可选中剧照、海报和壁纸全部图片', async () => {
  const harness = await startHarness()
  try {
    await parseMovie(harness.page)
    const selectAll = harness.page.getByTestId('select-all-images')
    await selectAll.check()
    await expect(harness.page.getByTestId('selected-count')).toHaveText('6')
    await harness.page.getByTestId('tab-poster').click()
    await expect(selectAll).toBeChecked()
    await expect(harness.page.getByTestId('selected-count')).toHaveText('6')
    await selectAll.uncheck()
    await expect(harness.page.getByTestId('selected-count')).toHaveText('0')
    await expect(harness.page.getByTestId('tab-wallpaper')).toContainText('0')
  } finally {
    await harness.close()
  }
})

test('11. 主题位置仅在点击自动定位后请求一次并保存到本机设置', async () => {
  const harness = await startHarness()
  try {
    expect(harness.state.locationHits).toBe(0)
    await harness.page.getByTestId('theme-location-button').click()
    await expect(harness.page.getByTestId('auto-locate-location')).toContainText('自动定位当前电脑位置')
    expect(harness.state.locationHits).toBe(0)

    await harness.page.getByTestId('auto-locate-location').click()
    await expect(harness.page.getByTestId('theme-location-button')).toContainText('南宁（自动定位）')
    await expect(harness.page.locator('.theme-location-modal')).toBeHidden()
    expect(harness.state.locationHits).toBe(1)
    await expect.poll(async () => {
      const saved = JSON.parse(await readFile(join(harness.userData, 'settings.json'), 'utf8')) as { themeLocation?: unknown }
      return saved.themeLocation
    }).toEqual({ label: '南宁（自动定位）', latitude: 22.8167, longitude: 108.3167 })
  } finally {
    await harness.close()
  }
})
