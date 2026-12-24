import { createServer, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from 'playwright/test'

const ROOT = process.cwd()
const JPEG = await readFile(join(ROOT, 'tests/fixtures/images/valid.jpg'))
const DETAIL = await readFile(join(ROOT, 'tests/fixtures/album-detail.json'), 'utf8')
const PAGE1 = await readFile(join(ROOT, 'tests/fixtures/person-photos-page1.json'), 'utf8')
const PAGE2 = await readFile(join(ROOT, 'tests/fixtures/person-photos-page2.json'), 'utf8')

test('相册链接解析全部图片并直接保存到相册同名文件夹', async () => {
  let baseUrl = ''
  const server = createServer((request, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', baseUrl)
    if (url.pathname === '/rexxar/api/v2/photo_album/1907079477') { response.writeHead(200, { 'content-type': 'application/json' }); response.end(DETAIL); return }
    if (url.pathname === '/rexxar/api/v2/photo_album/1907079477/photos') { response.writeHead(200, { 'content-type': 'application/json' }); response.end(url.searchParams.get('start') === '2' ? PAGE2 : PAGE1); return }
    if (url.pathname.startsWith('/view/photo/')) { response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(JPEG.length) }); response.end(JPEG); return }
    response.writeHead(404); response.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('no port'); baseUrl = `http://127.0.0.1:${address.port}`
  const baseDir = await mkdtemp(join(tmpdir(), 'douban-tp-album-e2e-'))
  const saveRoot = join(baseDir, 'originals'); const userData = join(baseDir, 'user-data'); const configPath = join(baseDir, 'config.json')
  await mkdir(saveRoot); await mkdir(userData)
  await writeFile(configPath, JSON.stringify({ albumApiOrigin: `${baseUrl}/rexxar/api/v2/photo_album`, mobileAssetOrigin: baseUrl, allowedImageSuffixes: ['127.0.0.1'], allowedSourceSuffixes: ['127.0.0.1'], cookieDomainSuffixes: ['127.0.0.1'], fastDownloads: true }))
  const app = await electron.launch({ args: ['--no-sandbox', '.'], cwd: ROOT, env: { ...process.env, DOUBAN_TP_E2E: '1', DOUBAN_TP_E2E_CONFIG: configPath, DOUBAN_TP_E2E_USER_DATA: userData, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' } })
  try {
    const page = await app.firstWindow(); await page.getByTestId('movie-input').waitFor()
    await app.evaluate(({ dialog }, selectedPath) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selectedPath] })) as typeof dialog.showOpenDialog }, saveRoot)
    await page.getByTestId('movie-input').fill('https://www.douban.com/photos/album/1907079477/')
    await page.getByTestId('parse-button').click()
    await expect(page.getByTestId('movie-info')).toContainText('人物图片：奥黛丽·塔图 Audrey Tautou')
    await expect(page.getByTestId('movie-info')).toContainText('DOUBAN ALBUM')
    await expect(page.getByTestId('total-image-count')).toContainText('3 张')
    await expect(page.getByTestId('tab-still')).toHaveCount(0)
    await page.getByTestId('pick-douban-2158216623').click()
    await page.getByTestId('choose-directory-button').click()
    await page.getByTestId('start-download-button').click()
    await expect(page.getByTestId('task-completed')).toBeVisible()
    expect(await readdir(join(saveRoot, '人物图片：奥黛丽·塔图 Audrey Tautou'))).toEqual(['p2158216623.jpg'])
  } finally { await app.close().catch(() => undefined); await new Promise<void>((resolve) => server.close(() => resolve())); await rm(baseDir, { recursive: true, force: true }) }
})
