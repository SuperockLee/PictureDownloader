import { createServer, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from 'playwright/test'

test.describe.configure({ mode: 'serial' })

const ROOT = process.cwd()
const JPEG = await readFile(join(ROOT, 'tests/fixtures/images/valid.jpg'))
const DETAIL = await readFile(join(ROOT, 'tests/fixtures/person-detail.json'), 'utf8')
const PAGE1 = await readFile(join(ROOT, 'tests/fixtures/person-photos-page1.json'), 'utf8')
const PAGE2 = await readFile(join(ROOT, 'tests/fixtures/person-photos-page2.json'), 'utf8')
const PERSONAGE_DETAIL = await readFile(join(ROOT, 'tests/fixtures/personage-detail.json'), 'utf8')

interface Harness { app: ElectronApplication; page: Page; saveRoot: string; originalOrder: string[]; close(): Promise<void> }

async function startHarness(): Promise<Harness> {
  let baseUrl = ''
  const originalOrder: string[] = []
  const server = createServer((request, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', baseUrl)
    if (url.pathname === '/rexxar/api/v2/celebrity/1054521') {
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(DETAIL); return
    }
    if (url.pathname === '/rexxar/api/v2/celebrity/1054521/photos') {
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(url.searchParams.get('start') === '2' ? PAGE2 : PAGE1); return
    }
    if (url.pathname === '/rexxar/api/v2/personage/27210551') {
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(PERSONAGE_DETAIL); return
    }
    if (url.pathname === '/rexxar/api/v2/celebrity/1004860/photos') {
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(url.searchParams.get('start') === '2' ? PAGE2 : PAGE1); return
    }
    if (url.pathname.startsWith('/view/photo/')) {
      if (request.headers.referer !== 'http://movie.douban.com/' && request.headers.referer !== 'https://movie.douban.com/') {
        response.writeHead(418); response.end('referer required'); return
      }
      if (url.pathname.includes('/raw/')) originalOrder.push(url.pathname.match(/p(\d+)\.jpg$/)?.[1] ?? url.pathname)
      response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) }); response.end(JPEG); return
    }
    response.writeHead(404); response.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Mock server did not bind')
  baseUrl = `http://127.0.0.1:${address.port}`
  const baseDir = await mkdtemp(join(tmpdir(), 'douban-tp-person-e2e-'))
  const saveRoot = join(baseDir, 'originals')
  const userData = join(baseDir, 'user-data')
  const configPath = join(baseDir, 'config.json')
  await mkdir(saveRoot, { recursive: true }); await mkdir(userData, { recursive: true })
  await writeFile(configPath, JSON.stringify({
    personApiOrigin: `${baseUrl}/rexxar/api/v2/celebrity`, personageApiOrigin: `${baseUrl}/rexxar/api/v2/personage`, mobileAssetOrigin: baseUrl,
    allowedImageSuffixes: ['127.0.0.1'], allowedSourceSuffixes: ['127.0.0.1'],
    cookieDomainSuffixes: ['127.0.0.1'], fastDownloads: true
  }))
  const app = await electron.launch({
    args: ['--no-sandbox', '.'], cwd: ROOT,
    env: { ...process.env, DOUBAN_TP_E2E: '1', DOUBAN_TP_E2E_CONFIG: configPath, DOUBAN_TP_E2E_USER_DATA: userData, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' }
  })
  const page = await app.firstWindow()
  await page.getByTestId('movie-input').waitFor({ timeout: 12_000 })
  await app.evaluate(({ dialog }, selectedPath) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selectedPath] })) as typeof dialog.showOpenDialog
  }, saveRoot)
  await app.evaluate(({ shell }) => {
    shell.openPath = async (target: string) => {
      ;(globalThis as unknown as { __doubanTpOpenedPath: string }).__doubanTpOpenedPath = target; return ''
    }
  })
  return { app, page, saveRoot, originalOrder, async close() {
    await app.close().catch(() => undefined)
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(baseDir, { recursive: true, force: true })
  } }
}

async function parsePerson(page: Page, input: string): Promise<void> {
  await page.getByTestId('movie-input').fill(input)
  await page.getByTestId('parse-button').click()
  await expect(page.getByTestId('movie-info')).toContainText('蒂姆·罗宾斯')
  await expect(page.getByTestId('movie-info')).toContainText('Tim Robbins')
  await expect(page.getByTestId('total-image-count')).toContainText('3 张')
  await expect(page.getByTestId('tab-still')).toHaveCount(0)
}

test('人物模式解析人物链接并在同一界面展示全部图片', async () => {
  const harness = await startHarness()
  try {
    await parsePerson(harness.page, 'https://movie.douban.com/celebrity/1054521/')
    const thumbnail = harness.page.getByTestId('image-card-douban-2158216623').locator('img')
    await expect.poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(320)
  } finally { await harness.close() }
})

test('人物模式把原图直接保存到所选目录下的人物同名文件夹', async () => {
  const harness = await startHarness()
  try {
    await parsePerson(harness.page, 'https://movie.douban.com/celebrity/1054521/')
    await harness.page.getByTestId('pick-douban-2158216623').click()
    await harness.page.getByTestId('pick-douban-2158216624').click()
    await harness.page.getByTestId('choose-directory-button').click()
    await expect(harness.page.getByTestId('save-directory')).toContainText('originals')
    await harness.page.getByTestId('start-download-button').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    const personDir = join(harness.saveRoot, '蒂姆·罗宾斯')
    expect((await readdir(personDir)).sort()).toEqual(['p2158216623.jpg', 'p2158216624.jpg'])
    expect((await readFile(join(personDir, 'p2158216623.jpg'))).equals(JPEG)).toBe(true)
    await harness.page.getByTestId('open-directory-button').click()
    await expect.poll(() => harness.app.evaluate(() => (globalThis as unknown as { __doubanTpOpenedPath?: string }).__doubanTpOpenedPath)).toBe(personDir)
  } finally { await harness.close() }
})

test('人物模式支持移动端详情链接并分页解析全部图片', async () => {
  const harness = await startHarness()
  try {
    await parsePerson(harness.page, 'https://m.douban.com/movie/celebrity/1054521/photos')
    await expect(harness.page.getByTestId('image-card-douban-2158216625')).toBeAttached()
  } finally { await harness.close() }
})

test('人物模式支持新版 www.douban.com/personage 链接并按人物名直接保存', async () => {
  const harness = await startHarness()
  try {
    await harness.page.getByTestId('movie-input').fill('https://www.douban.com/personage/27210551/')
    await harness.page.getByTestId('parse-button').click()
    await expect(harness.page.getByTestId('movie-info')).toContainText('奥黛丽·塔图')
    await expect(harness.page.getByTestId('total-image-count')).toContainText('3 张')
    await harness.page.getByTestId('pick-douban-2158216623').click()
    await harness.page.getByTestId('choose-directory-button').click()
    await harness.page.getByTestId('start-download-button').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    expect(await readdir(join(harness.saveRoot, '奥黛丽·塔图'))).toEqual(['p2158216623.jpg'])
  } finally { await harness.close() }
})

test('人物全部图片按豆瓣发布时间从新到旧依次下载', async () => {
  const harness = await startHarness()
  try {
    await parsePerson(harness.page, 'https://movie.douban.com/celebrity/1054521/')
    await expect(harness.page.locator('[data-testid^="image-card-"]')).toHaveCount(3)
    const ids = await harness.page.locator('[data-testid^="image-card-"]').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-testid')))
    expect(ids).toEqual(['image-card-douban-2158216625', 'image-card-douban-2158216624', 'image-card-douban-2158216623'])
    await harness.page.getByTestId('select-all-images').check()
    await harness.page.getByTestId('choose-directory-button').click()
    await harness.page.getByTestId('start-download-button').click()
    await expect(harness.page.getByTestId('task-completed')).toBeVisible()
    expect(harness.originalOrder).toEqual(['2158216625', '2158216624', '2158216623'])
  } finally { await harness.close() }
})
