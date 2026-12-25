import { createServer, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from 'playwright/test'
import sharp from 'sharp'

const ROOT = process.cwd()
const SMALL = await sharp({ create: { width: 320, height: 200, channels: 3, background: '#336699' } }).jpeg().toBuffer()
const LARGE = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#448866' } }).jpeg().toBuffer()

test('任意公开网页解析图片并按实际尺寸过滤宽或高不足600px的图片', async () => {
  let baseUrl = ''
  const server = createServer((request, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', baseUrl)
    if (url.pathname === '/gallery') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<html><head><title>网页测试图集</title></head><body>
        <img src="/img/large.jpg" width="800" height="600" alt="大图">
        <img src="/img/declared-small.jpg" width="599" height="800" alt="声明宽度不足">
        <img data-src="/img/unknown-small.jpg" alt="实际尺寸不足">
        <img data-src="/img/unknown-large.jpg" alt="实际尺寸达标">
      </body></html>`)
      return
    }
    if (url.pathname === '/img/large.jpg' || url.pathname === '/img/unknown-large.jpg' || url.pathname === '/img/declared-small.jpg') {
      response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(LARGE.length) }); response.end(LARGE); return
    }
    if (url.pathname === '/img/unknown-small.jpg') {
      response.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': String(SMALL.length) }); response.end(SMALL); return
    }
    response.writeHead(404); response.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('no port'); baseUrl = `http://127.0.0.1:${address.port}`
  const baseDir = await mkdtemp(join(tmpdir(), 'douban-tp-web-e2e-'))
  const saveRoot = join(baseDir, 'originals'); const userData = join(baseDir, 'user-data'); const configPath = join(baseDir, 'config.json')
  await mkdir(saveRoot); await mkdir(userData)
  await writeFile(configPath, JSON.stringify({ allowedImageSuffixes: ['127.0.0.1'], allowedSourceSuffixes: ['127.0.0.1'], cookieDomainSuffixes: ['127.0.0.1'], fastDownloads: true }))
  const app = await electron.launch({ args: ['--no-sandbox', '.'], cwd: ROOT, env: { ...process.env, DOUBAN_TP_E2E: '1', DOUBAN_TP_E2E_CONFIG: configPath, DOUBAN_TP_E2E_USER_DATA: userData, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' } })
  try {
    const page = await app.firstWindow(); await page.getByTestId('movie-input').waitFor()
    await app.evaluate(({ dialog }, selectedPath) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [selectedPath] })) as typeof dialog.showOpenDialog }, saveRoot)
    await page.getByTestId('movie-input').fill(`${baseUrl}/gallery`)
    await page.getByTestId('parse-button').click()
    await expect(page.getByTestId('movie-info')).toContainText('网页测试图集')
    await expect(page.getByTestId('movie-info')).toContainText('WEB GALLERY')
    await expect(page.getByTestId('total-image-count')).toContainText('3 张')
    await page.getByTestId('select-all-images').check()
    await page.getByTestId('choose-directory-button').click()
    await page.getByTestId('start-download-button').click()
    await expect(page.getByTestId('task-completed')).toBeVisible()
    await expect(page.getByTestId('count-success')).toHaveText('2')
    await expect(page.getByTestId('count-skipped')).toHaveText('1')
    await expect(page.getByTestId('count-failed')).toHaveText('0')
    expect((await readdir(join(saveRoot, '网页测试图集'))).sort()).toEqual(['large.jpg', 'unknown-large.jpg'])
  } finally { await app.close().catch(() => undefined); await new Promise<void>((resolve) => server.close(() => resolve())); await rm(baseDir, { recursive: true, force: true }) }
})
