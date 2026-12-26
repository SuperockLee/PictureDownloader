import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from 'playwright/test'

test.describe.configure({ mode: 'serial' })

const ROOT = process.cwd()
const JPEG = await readFile(join(ROOT, 'tests/fixtures/images/valid.jpg'))
const DETAIL = await readFile(join(ROOT, 'tests/fixtures/person-detail.json'), 'utf8')
const PAGE1 = await readFile(join(ROOT, 'tests/fixtures/person-photos-page1.json'), 'utf8')
const PAGE2 = await readFile(join(ROOT, 'tests/fixtures/person-photos-page2.json'), 'utf8')
const PERSONAGE_SEARCH_DETAIL = await readFile(join(ROOT, 'tests/fixtures/personage-search-detail.json'), 'utf8')

interface Harness { app: ElectronApplication; page: Page; close(): Promise<void> }

function hasAuthCookie(request: IncomingMessage): boolean {
  return (request.headers.cookie ?? '').includes('e2e_session=e2e-secret-session-token')
}

async function startHarness(): Promise<Harness> {
  let baseUrl = ''
  const server = createServer((request, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', baseUrl)
    if (url.pathname === '/j/subject_suggest') {
      if (url.searchParams.get('q') !== '银幕与蒂姆') { response.writeHead(200, { 'content-type': 'application/json' }); response.end('[]'); return }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify([
        { title: '银幕测试片', sub_title: 'Screen Test Movie', year: '1994', img: `${baseUrl}/view/photo/s/public/p9001.jpg`, id: '1292052', type: 'movie' },
        { title: '蒂姆·罗宾斯', sub_title: 'Tim Robbins', img: `${baseUrl}/view/photo/s/public/p17525.jpg`, id: '1054521', type: 'celebrity' }
      ]))
      return
    }
    if (url.pathname === '/rexxar/api/v2/search/subjects') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ subjects: { items: [] } }))
      return
    }
    if (url.pathname === '/movie/subject_search') {
      const visible = url.searchParams.get('search_text') === '玉蒲团之玉女心经' && hasAuthCookie(request)
      const items = visible ? [{
        id: 1449776,
        title: '玉蒲团之玉女心经\u200e (1996)',
        url: 'https://movie.douban.com/subject/1449776/',
        cover_url: `${baseUrl}/view/photo/s/public/p9004.jpg`,
        abstract: '中国香港 / 剧情 / 97分钟'
      }] : []
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<html><script>window.__DATA__ = ${JSON.stringify({ items, total: items.length, error_info: '' })};\nwindow.__USER__ = {};</script></html>`)
      return
    }
    if (url.pathname === '/passport/login') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<!doctype html><html><head><title>登录豆瓣</title></head><body>
        <h1>登录测试账号</h1>
        <button id="login" onclick="fetch('/mock-login',{method:'POST'}).then(()=>location.href='/login/success')">登录测试账号</button>
      </body></html>`)
      return
    }
    if (url.pathname === '/mock-login' && request.method === 'POST') {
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
    if (url.pathname === '/rexxar/api/v2/search/personage') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ items: url.searchParams.get('q') === '张艺谋' ? [{ target: {
        id: '27260166', title: '张艺谋', latin_title: 'Yimou Zhang', subtype: 'person',
        cover: { normal: { url: `${baseUrl}/view/photo/s/public/p27260166.jpg` } }
      } }] : [] }))
      return
    }
    if (url.pathname === '/subject/1292052/') {
      const movie = { name: '银幕测试片', year: 1994, images: [
        { id: 'movie-still', category: 'still', thumbnailUrl: `${baseUrl}/view/photo/s/public/p9002.jpg`, originalUrl: `${baseUrl}/view/photo/raw/public/p9002.jpg`, sourceUrl: `${baseUrl}/photos/photo/9002/`, width: 320, height: 200 },
        { id: 'movie-poster', category: 'poster', thumbnailUrl: `${baseUrl}/view/photo/s/public/p9003.jpg`, originalUrl: `${baseUrl}/view/photo/raw/public/p9003.jpg`, sourceUrl: `${baseUrl}/photos/photo/9003/`, width: 320, height: 200 }
      ] }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); response.end(`<h1>银幕测试片</h1><script id="douban-tp-data" type="application/json">${JSON.stringify(movie)}</script>`); return
    }
    if (url.pathname === '/subject/1449776/') {
      const movie = { name: '玉蒲团之玉女心经', year: 1996, images: [
        { id: 'yupu-still', category: 'still', thumbnailUrl: `${baseUrl}/view/photo/s/public/p9004.jpg`, originalUrl: `${baseUrl}/view/photo/raw/public/p9004.jpg`, sourceUrl: `${baseUrl}/photos/photo/9004/`, width: 800, height: 600 }
      ] }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); response.end(`<h1>玉蒲团之玉女心经</h1><script id="douban-tp-data" type="application/json">${JSON.stringify(movie)}</script>`); return
    }
    if (url.pathname === '/rexxar/api/v2/celebrity/1054521') {
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(DETAIL); return
    }
    if (url.pathname === '/rexxar/api/v2/celebrity/1054521/photos') {
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(url.searchParams.get('start') === '2' ? PAGE2 : PAGE1); return
    }
    if (url.pathname === '/rexxar/api/v2/celebrity/1054398/photos') {
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(url.searchParams.get('start') === '2' ? PAGE2 : PAGE1); return
    }
    if (url.pathname === '/rexxar/api/v2/personage/27260166') {
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(PERSONAGE_SEARCH_DETAIL); return
    }
    if (url.pathname.startsWith('/view/photo/')) {
      response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) }); response.end(JPEG); return
    }
    response.writeHead(404); response.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  baseUrl = `http://127.0.0.1:${address.port}`
  const baseDir = await mkdtemp(join(tmpdir(), 'douban-tp-search-e2e-'))
  const userData = join(baseDir, 'user-data'); await mkdir(userData, { recursive: true })
  const configPath = join(baseDir, 'config.json')
  await writeFile(configPath, JSON.stringify({
    detailOrigin: baseUrl, mobileApiOrigin: `${baseUrl}/rexxar/api/v2/movie`, mobileAssetOrigin: baseUrl,
    personApiOrigin: `${baseUrl}/rexxar/api/v2/celebrity`, personageApiOrigin: `${baseUrl}/rexxar/api/v2/personage`, searchOrigin: baseUrl,
    personSearchOrigin: `${baseUrl}/rexxar/api/v2/search/personage`, subjectSearchOrigin: `${baseUrl}/rexxar/api/v2/search/subjects`,
    subjectPageSearchOrigin: `${baseUrl}/movie/subject_search`,
    loginUrl: `${baseUrl}/passport/login`, successUrlPattern: '/login/success', authCookieNames: ['e2e_session'],
    allowedImageSuffixes: ['127.0.0.1'], allowedSourceSuffixes: ['127.0.0.1'], cookieDomainSuffixes: ['127.0.0.1'], fastDownloads: true
  }))
  const app = await electron.launch({ args: ['--no-sandbox', '.'], cwd: ROOT, env: { ...process.env, DOUBAN_TP_E2E: '1', DOUBAN_TP_E2E_CONFIG: configPath, DOUBAN_TP_E2E_USER_DATA: userData, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' } })
  const page = await app.firstWindow(); await page.getByTestId('movie-input').waitFor({ timeout: 12_000 })
  return { app, page, async close() { await app.close().catch(() => undefined); await new Promise<void>((resolve) => server.close(() => resolve())); await rm(baseDir, { recursive: true, force: true }) } }
}

async function search(page: Page): Promise<void> {
  await page.getByTestId('movie-input').fill('银幕与蒂姆')
  await page.getByTestId('parse-button').click()
  await expect(page.getByTestId('search-results')).toBeVisible()
  await expect(page.getByTestId('search-result-count')).toContainText('2 个候选')
  await expect(page.getByTestId('search-group-movie')).toBeVisible()
  await expect(page.getByTestId('search-group-person')).toBeVisible()
}

test('名称搜索按电影和人物分组展示候选及预览图', async () => {
  const harness = await startHarness()
  try {
    await search(harness.page)
    const card = harness.page.getByTestId('search-candidate-movie-1292052')
    const poster = card.locator('img')
    await expect.poll(() => poster.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(320)
    await expect(card.locator('.search-candidate-arrow')).toHaveCount(0)
    await expect(card).not.toContainText('选择 →')
    const posterBox = await card.locator('.search-candidate-poster').boundingBox()
    expect(posterBox?.width).toBeGreaterThanOrEqual(80)
    expect(posterBox?.height).toBeGreaterThanOrEqual(110)
    const titleSize = await card.locator('.search-candidate-copy strong').evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))
    expect(titleSize).toBeGreaterThanOrEqual(19)
  } finally { await harness.close() }
})

test('点击电影候选后自动进入现有电影解析和三类分类界面', async () => {
  const harness = await startHarness()
  try {
    await search(harness.page)
    await harness.page.getByTestId('search-candidate-movie-1292052').click()
    await expect(harness.page.getByTestId('movie-info')).toContainText('银幕测试片')
    await expect(harness.page.getByTestId('tab-still')).toContainText('1')
    await expect(harness.page.getByTestId('tab-poster')).toContainText('1')
    await expect(harness.page.getByTestId('search-results')).toHaveCount(0)
  } finally { await harness.close() }
})

test('点击人物候选后自动解析该人物全部图片', async () => {
  const harness = await startHarness()
  try {
    await search(harness.page)
    await harness.page.getByTestId('search-candidate-person-1054521').click()
    await expect(harness.page.getByTestId('movie-info')).toContainText('蒂姆·罗宾斯')
    await expect(harness.page.getByTestId('total-image-count')).toContainText('3 张')
    await expect(harness.page.getByTestId('search-results')).toHaveCount(0)
  } finally { await harness.close() }
})

test('影视联想无结果时使用人物搜索补全候选并可进入人物图片页', async () => {
  const harness = await startHarness()
  try {
    await harness.page.getByTestId('movie-input').fill('张艺谋')
    await harness.page.getByTestId('parse-button').click()
    await expect(harness.page.getByTestId('search-results')).toBeVisible()
    const candidate = harness.page.getByTestId('search-candidate-person-27260166')
    await expect(candidate).toContainText('张艺谋')
    await expect(candidate).toContainText('Yimou Zhang')
    await candidate.click()
    await expect(harness.page.getByTestId('movie-info')).toContainText('张艺谋')
    await expect(harness.page.getByTestId('total-image-count')).toContainText('3 张')
  } finally { await harness.close() }
})

test('登录豆瓣后按网页端搜索页找到匿名态不可见的电影并进入解析页', async () => {
  const harness = await startHarness()
  try {
    await harness.page.getByTestId('movie-input').fill('玉蒲团之玉女心经')
    await harness.page.getByTestId('parse-button').click()
    await expect(harness.page.getByTestId('search-results')).toBeVisible()
    await expect(harness.page.getByTestId('search-result-count')).toContainText('0 个候选')

    await harness.page.getByTestId('auth-status').click()
    const loginPromise = harness.app.waitForEvent('window')
    await harness.page.getByText('登录豆瓣', { exact: true }).click()
    const loginPage = await loginPromise
    await loginPage.locator('#login').click()
    await expect(harness.page.getByTestId('auth-status')).toContainText('豆瓣已登录')

    await harness.page.getByTestId('parse-button').click()
    await expect(harness.page.getByTestId('search-results')).toBeVisible()
    const candidate = harness.page.getByTestId('search-candidate-movie-1449776')
    await expect(candidate).toContainText('玉蒲团之玉女心经')
    await expect(candidate).toContainText('1996')
    await candidate.click()
    await expect(harness.page.getByTestId('movie-info')).toContainText('玉蒲团之玉女心经')
    await expect(harness.page.getByTestId('tab-still')).toContainText('1')
  } finally { await harness.close() }
})
