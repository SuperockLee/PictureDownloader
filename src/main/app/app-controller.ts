import { isAbsolute, relative, resolve } from 'node:path'
import { dialog, shell, type BrowserWindow } from 'electron'
import { AppError } from '../../shared/errors'
import type { AuthStatus, DownloadSnapshot, ParsePersonResult, SettingsPatch, StartDownloadRequest } from '../../shared/models'
import type { AuthManager } from '../auth/auth-manager'
import type { PersonService } from '../person/person-service'
import type { DownloadManager } from '../downloads/download-manager'
import { sanitizeFileName } from '../filesystem/filename'
import type { PreviewService } from '../preview/preview-service'
import type { SettingsStore } from '../settings/settings-store'
import type { RuntimeConfig } from './runtime-config'

export interface AppControllerDependencies {
  config: RuntimeConfig
  people: PersonService
  downloads: DownloadManager
  preview: PreviewService
  settings: SettingsStore
  auth: AuthManager
  getWindow(): BrowserWindow | null
}

export class AppController {
  private current: ParsePersonResult | null = null

  constructor(private readonly deps: AppControllerDependencies) {}

  async parseImages(input: string): Promise<ParsePersonResult> {
    const result = await this.deps.people.parsePerson(input)
    this.current = result
    this.deps.preview.register(result)
    return result
  }

  async startDownload(request: StartDownloadRequest): Promise<DownloadSnapshot> {
    if (!this.current) throw new AppError('INVALID_INPUT', '请先解析一位人物。')
    const requestedIds = [...new Set(request.imageIds)]
    const selectedSet = new Set(requestedIds)
    const images = this.current.images.filter((image) => selectedSet.has(image.id))
    if (!images.length || images.length !== requestedIds.length) {
      throw new AppError('INVALID_INPUT', '所选图片已失效，请重新解析后选择。')
    }
    const params = this.deps.config.fastDownloads
      ? { concurrency: request.concurrency, minIntervalMs: 0, responseHeaderTimeoutMs: 4000, bodyIdleTimeoutMs: 4000, itemTimeoutMs: 12000, maxRetries: 2, retryBaseDelayMs: 20, retryMaxDelayMs: 100 }
      : { concurrency: request.concurrency }
    return this.deps.downloads.start({
      person: this.current.person,
      images,
      rootDir: request.rootDir,
      params
    })
  }

  async chooseDirectory(): Promise<string | null> {
    const window = this.deps.getWindow()
    const settings = await this.deps.settings.get()
    const options: Electron.OpenDialogOptions = {
      title: '选择保存根目录',
      buttonLabel: '使用此目录',
      properties: ['openDirectory', 'createDirectory'],
      ...(settings.recentDirectory ? { defaultPath: settings.recentDirectory } : {})
    }
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    const selected = result.filePaths[0]
    await this.deps.settings.update({ recentDirectory: selected })
    return selected
  }

  async openSaveDirectory(): Promise<boolean> {
    const snapshot = this.deps.downloads.getSnapshot()
    if (!snapshot.person || !snapshot.rootDir) return false
    const personComponent = sanitizeFileName(snapshot.person.name).fileName
    const root = resolve(snapshot.rootDir)
    const directory = resolve(root, personComponent)
    const rel = relative(root, directory)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false
    const error = await shell.openPath(directory)
    if (error) throw new AppError('WRITE_FAILED', '无法打开保存目录。')
    return true
  }

  async openSource(imageId: string): Promise<boolean> {
    const image = this.current?.images.find((item) => item.id === imageId)
    if (!image) throw new AppError('INVALID_INPUT')
    let url: URL
    try {
      url = new URL(image.sourceUrl)
    } catch {
      throw new AppError('INVALID_INPUT')
    }
    const doubanHost = url.hostname === 'douban.com' || url.hostname.endsWith('.douban.com')
    if (!this.deps.config.testMode && (url.protocol !== 'https:' || !doubanHost)) {
      throw new AppError('INVALID_INPUT')
    }
    if (this.deps.config.testMode && !doubanHost && !this.deps.config.allowedSourceSuffixes.some((suffix) => url.hostname === suffix || url.hostname.endsWith(`.${suffix}`))) {
      throw new AppError('INVALID_INPUT')
    }
    await shell.openExternal(url.toString())
    return true
  }

  async updateSettings(patch: SettingsPatch): Promise<Awaited<ReturnType<SettingsStore['update']>>> {
    return this.deps.settings.update(patch)
  }

  getAuthStatus(): Promise<AuthStatus> {
    return this.deps.auth.getStatus()
  }

  logout(): Promise<AuthStatus> {
    return this.deps.auth.logout()
  }

  clearSession(): Promise<AuthStatus> {
    return this.deps.auth.clearSession(true)
  }
}
