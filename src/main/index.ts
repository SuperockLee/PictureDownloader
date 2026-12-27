import { mkdir } from 'node:fs/promises'
import { dirname, join, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, ipcMain, protocol } from 'electron'
import { AuthManager } from './auth/auth-manager'
import { AppController } from './app/app-controller'
import { ElectronDirectNetworkClient, ElectronNetworkClient } from './app/electron-network'
import { SafeLogger } from './app/logger'
import { loadRuntimeConfig } from './app/runtime-config'
import { resolveWindowTitle } from '../shared/window-title'
import { DoubanService } from './douban/douban-service'
import { PersonService } from './person/person-service'
import { DownloadManager } from './downloads/download-manager'
import { IPC_CHANNELS, registerIpc } from './ipc/register'
import { PreviewService } from './preview/preview-service'
import { AdaptiveRequestGate } from './network/adaptive-request-gate'
import { SearchService } from './search/search-service'
import { AlbumService } from './album/album-service'
import { WebGalleryService } from './web/web-gallery-service'
import { SettingsStore } from './settings/settings-store'
import { LocationService, parseIpWhoPayload } from './location/location-service'
import { DownloadSnapshotSchema, AuthStatusSchema } from '../shared/models'

const currentDir = dirname(fileURLToPath(import.meta.url))
const isTestRuntime = !app.isPackaged && process.env.DOUBAN_TP_E2E === '1'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
])

if (isTestRuntime && process.env.DOUBAN_TP_E2E_USER_DATA) {
  app.setPath('userData', process.env.DOUBAN_TP_E2E_USER_DATA)
  app.setAppLogsPath(join(process.env.DOUBAN_TP_E2E_USER_DATA, 'logs'))
}

let mainWindow: BrowserWindow | null = null
let cleanupIpc: (() => void) | null = null
let authManager: AuthManager | null = null
let downloadManager: DownloadManager | null = null
let settingsStore: SettingsStore | null = null
let shutdownStarted = false
let shutdownComplete = false

function send(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

function isTrustedIpcSender(event: Electron.IpcMainInvokeEvent): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false
  if (event.sender.id !== mainWindow.webContents.id) return false
  const senderUrl = event.senderFrame?.url ?? ''
  const rendererUrl = mainWindow.webContents.getURL()
  if (!senderUrl || !rendererUrl) return false
  try {
    return new URL(senderUrl).origin === new URL(rendererUrl).origin || senderUrl.startsWith('file:')
  } catch {
    return false
  }
}

async function createMainWindow(settings: SettingsStore): Promise<BrowserWindow> {
  const saved = await settings.get()
  const window = new BrowserWindow({
    width: saved.windowBounds?.width ?? 1240,
    height: saved.windowBounds?.height ?? 840,
    ...(saved.windowBounds ? { x: saved.windowBounds.x, y: saved.windowBounds.y } : {}),
    minWidth: 960,
    minHeight: 680,
    show: false,
    icon: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(currentDir, '../../build/icon.png'),
    backgroundColor: '#f4f0e8',
    title: resolveWindowTitle(app.getLocale()),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(currentDir, '../preload/index.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true
    }
  })
  window.setMenuBarVisibility(false)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window.webContents.getURL()) event.preventDefault()
  })
  let boundsTimer: ReturnType<typeof setTimeout> | null = null
  const saveBounds = (): void => {
    if (window.isDestroyed() || window.isMaximized() || window.isMinimized()) return
    const bounds = window.getBounds()
    void settings.update({ windowBounds: bounds }).catch(() => undefined)
  }
  const scheduleBounds = (): void => {
    if (boundsTimer) clearTimeout(boundsTimer)
    boundsTimer = setTimeout(saveBounds, 400)
  }
  window.on('resize', scheduleBounds)
  window.on('move', scheduleBounds)
  window.on('close', saveBounds)
  window.once('ready-to-show', () => window.show())
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) await window.loadURL(devUrl)
  else await window.loadFile(join(currentDir, '../renderer/index.html'))
  return window
}

async function bootstrap(): Promise<void> {
  const config = loadRuntimeConfig(process.env, app.isPackaged)
  const userData = app.getPath('userData')
  await mkdir(userData, { recursive: true })
  const logger = new SafeLogger(join(app.getPath('logs'), 'douban-tp.log'), config.fastDownloads ? 1024 * 1024 : 1024 * 1024)
  let downloads: DownloadManager
  const auth = new AuthManager({
    config,
    sessionFilePath: join(userData, 'douban-session.enc'),
    logger,
    onStateChanged: (status) => send(IPC_CHANNELS.authEvent, AuthStatusSchema.parse(status)),
    onLoginSucceeded: () => downloads?.onLoginSucceeded(),
    onLoginWindowClosed: () => downloads?.onLoginWindowClosed()
  })
  authManager = auth
  await auth.initialize()
  const network = new ElectronNetworkClient(auth.getNetworkSession())
  const douban = new DoubanService(network, config)
  const people = new PersonService(network, config)
  const imageRequestGate = new AdaptiveRequestGate(
    config.fastDownloads
      ? { maxConcurrent: 10, minIntervalMs: 0, cooldownMs: 0 }
      : { maxConcurrent: 2, minIntervalMs: 700, cooldownMs: 60_000 }
  )
  const search = new SearchService(network, config, imageRequestGate)
  const albums = new AlbumService(network, config)
  const web = new WebGalleryService(network, config)
  downloads = new DownloadManager({
    network,
    requestGate: imageRequestGate,
    auth: {
      openLogin: () => auth.openLoginWindow(),
      closeLogin: () => auth.closeLoginWindow()
    },
    onSnapshot: (snapshot) => send(IPC_CHANNELS.snapshotEvent, DownloadSnapshotSchema.parse(snapshot)),
    ...(config.fastDownloads ? { defaultParams: { minIntervalMs: 0, retryBaseDelayMs: 20, retryMaxDelayMs: 100 } } : {})
  })
  downloadManager = downloads
  const preview = new PreviewService(network, join(app.getPath('sessionData'), 'douban-tp-thumbnails'), 128 * 1024 * 1024, imageRequestGate)
  const settings = new SettingsStore(join(userData, 'settings.json'))
  settingsStore = settings
  const location = new LocationService(new ElectronDirectNetworkClient(), {
    ...(config.locationUrl ? { endpoints: [{ url: config.locationUrl, parse: parseIpWhoPayload }] } : {}),
    ...(config.fastDownloads ? { timeoutMs: 2_000 } : {})
  })
  const controller = new AppController({ config, douban, people, search, albums, web, downloads, preview, settings, auth, location, getWindow: () => mainWindow })
  cleanupIpc = registerIpc({ controller, downloads, settings, auth, isTrustedSender: isTrustedIpcSender })

  protocol.handle('app-media', (request) => preview.handle(request.url, request.signal))
  mainWindow = await createMainWindow(settings)
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  logger.info('app.started', { version: app.getVersion(), status: config.testMode ? 'test' : 'production' })
}

async function shutdown(): Promise<void> {
  cleanupIpc?.()
  cleanupIpc = null
  if (downloadManager) await downloadManager.cancel().catch(() => undefined)
  if (authManager) {
    await authManager.flush().catch(() => undefined)
    authManager.dispose()
  }
  await settingsStore?.get().catch(() => undefined)
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    try {
      await bootstrap()
    } catch (error) {
      const logger = new SafeLogger(join(app.getPath('logs'), 'douban-tp.log'))
      logger.error('app.bootstrap_failed', { code: 'INTERNAL_ERROR' })
      await logger.flush()
      app.quit()
    }
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && !mainWindow && authManager) {
      void createMainWindow(settingsStore as SettingsStore).then((window) => {
        mainWindow = window
      })
    }
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', (event) => {
    if (shutdownComplete) return
    event.preventDefault()
    if (shutdownStarted) return
    shutdownStarted = true
    void shutdown().finally(() => {
      shutdownComplete = true
      app.quit()
    })
  })
}
