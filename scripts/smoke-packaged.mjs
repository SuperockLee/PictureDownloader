import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright'

const root = process.cwd()
const executablePath = join(root, 'release', 'win-unpacked', 'PictureDownloader.exe')
const userData = await mkdtemp(join(tmpdir(), 'douban-tp-packaged-smoke-'))
let app
try {
  app = await electron.launch({
    executablePath,
    // The repository's CI workspace ACL is intentionally not granted to AppContainer.
    // This switch affects only the local smoke launcher; packaged BrowserWindow prefs stay intact.
    args: ['--no-sandbox', `--user-data-dir=${userData}`],
    env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' }
  })
  const page = await app.firstWindow()
  await page.getByTestId('movie-input').waitFor({ timeout: 20_000 })
  const packagedIcon = join(root, 'release', 'win-unpacked', 'resources', 'icon.png')
  await access(packagedIcon)
  const chineseSystem = await page.evaluate(() => navigator.language.toLowerCase().startsWith('zh'))
  const expectedTitle = chineseSystem ? '图片下载器' : 'PictureDownloader'
  if ((await page.title()) !== expectedTitle) throw new Error(`Unexpected window title: ${await page.title()}`)
  const runtime = await app.evaluate(({ app: electronApp }) => ({
    isPackaged: electronApp.isPackaged,
    version: electronApp.getVersion(),
    executable: electronApp.getPath('exe'),
    appPath: electronApp.getAppPath()
  }))
  const executableIconBytes = await app.evaluate(async ({ app: electronApp }) => {
    const icon = await electronApp.getFileIcon(electronApp.getPath('exe'), { size: 'large' })
    return icon.toPNG().length
  })
  if (!executableIconBytes || executableIconBytes < 100) throw new Error('Packaged executable icon is unavailable')
  if (!runtime.isPackaged || !runtime.appPath.includes('app.asar')) throw new Error(`Unexpected runtime: ${JSON.stringify(runtime)}`)
  const sharpDecodedBytes = await app.evaluate(async ({ app: electronApp }) => {
    const requireFromApp = process.getBuiltinModule('node:module').createRequire(`${electronApp.getAppPath()}/package.json`)
    const sharp = requireFromApp('sharp')
    return (await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } }).png().toBuffer()).length
  })
  if (!sharpDecodedBytes || sharpDecodedBytes < 20) throw new Error('Packaged Sharp native decoder did not produce PNG bytes')
  console.log(JSON.stringify({ ok: true, title: await page.title(), executableIconBytes, sharpDecodedBytes, ...runtime }))
} finally {
  if (app) await app.close().catch(() => undefined)
  await rm(userData, { recursive: true, force: true })
}
