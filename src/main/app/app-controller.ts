import { isAbsolute, relative, resolve } from 'node:path'
import { dialog, shell, type BrowserWindow } from 'electron'
import { AppError } from '../../shared/errors'
import type { AuthStatus, DownloadSnapshot, ParseAlbumResult, ParseMovieResult, ParsePersonResult, ParseWebResult, SearchCandidate, SettingsPatch, StartDownloadRequest, ThemeLocation } from '../../shared/models'
import type { AlbumService } from '../album/album-service'
import { normalizeAlbumInput } from '../album/album-input'
import type { AuthManager } from '../auth/auth-manager'
import type { DoubanService } from '../douban/douban-service'
import type { PersonService } from '../person/person-service'
import { normalizePersonInput } from '../person/person-input'
import type { DownloadManager } from '../downloads/download-manager'
import type { LocationService } from '../location/location-service'
import { sanitizeFileName } from '../filesystem/filename'
import type { PreviewService } from '../preview/preview-service'
import type { SettingsStore } from '../settings/settings-store'
import type { SearchService } from '../search/search-service'
import type { WebGalleryService } from '../web/web-gallery-service'
import { genericImageHeaders } from '../web/web-gallery-service'
import type { RuntimeConfig } from './runtime-config'

export interface AppControllerDependencies {
  config: RuntimeConfig
  douban: DoubanService
  people: PersonService
  search: SearchService
  albums: AlbumService
  web: WebGalleryService
  downloads: DownloadManager
  preview: PreviewService
  settings: SettingsStore
  auth: AuthManager
  location: LocationService
  getWindow(): BrowserWindow | null
}

export class AppController {
  private current: { kind: 'movie'; result: ParseMovieResult } | { kind: 'person'; result: ParsePersonResult } | { kind: 'album'; result: ParseAlbumResult } | { kind: 'web'; result: ParseWebResult } | null = null

  constructor(private readonly deps: AppControllerDependencies) {}

  async parseImages(input: string): Promise<ParseMovieResult | ParsePersonResult | ParseAlbumResult | ParseWebResult> {
    if (normalizeAlbumInput(input)) {
      const result = await this.deps.albums.parseAlbum(input)
      this.current = { kind: 'album', result }
      this.deps.preview.register(result)
      return result
    }
    if (!/^\d+$/.test(input.trim())) {
      try {
        normalizePersonInput(input)
        const result = await this.deps.people.parsePerson(input)
        this.current = { kind: 'person', result }
        this.deps.preview.register(result)
        return result
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== 'INVALID_INPUT') throw error
      }
    }
    try {
      const result = await this.deps.douban.parseMovie(input)
      this.current = { kind: 'movie', result }
      this.deps.preview.register(result)
      return result
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'INVALID_INPUT' || !/^https?:\/\//i.test(input.trim())) throw error
    }
    const result = await this.deps.web.parseWeb(input)
    this.current = { kind: 'web', result }
    this.deps.preview.register(result, genericImageHeaders(result.web.pageUrl))
    return result
  }

  async searchImages(query: string): Promise<SearchCandidate[]> {
    const result = await this.deps.search.search(query)
    this.deps.preview.registerSearchCandidates(result.previews)
    return result.candidates
  }

  async startDownload(request: StartDownloadRequest): Promise<DownloadSnapshot> {
    if (!this.current) throw new AppError('INVALID_INPUT', '请先解析一部电影、人物或相册。')
    const requestedIds = [...new Set(request.imageIds)]
    const selectedSet = new Set(requestedIds)
    const images = this.current.result.images.filter((image) => selectedSet.has(image.id))
    if (!images.length || images.length !== requestedIds.length) {
      throw new AppError('INVALID_INPUT', '所选图片已失效，请重新解析后选择。')
    }
    const downloadingAllPersonImages = this.current.kind === 'person' && images.length === this.current.result.images.length
    const webPadding = this.current.kind === 'web' ? { minImageWidth: 600, minImageHeight: 600, imageHeaders: genericImageHeaders(this.current.result.web.pageUrl) } : {}
    // Generic pages often use small CDNs/object stores with strict hotlink protection.
    // Keeping these tasks sequential makes downloads reliable without changing movie mode.
    const concurrency = downloadingAllPersonImages || this.current.kind === 'web' ? 1 : request.concurrency
    const params = this.deps.config.fastDownloads
      ? { concurrency, minIntervalMs: 0, responseHeaderTimeoutMs: 4000, bodyIdleTimeoutMs: 4000, itemTimeoutMs: 12000, maxRetries: 2, retryBaseDelayMs: 20, retryMaxDelayMs: 100, ...webPadding }
      : { concurrency, ...webPadding }
    return this.deps.downloads.start({
      ...(this.current.kind === 'movie' ? { movie: this.current.result.movie } : this.current.kind === 'person' ? { person: this.current.result.person } : this.current.kind === 'album' ? { album: this.current.result.album } : { web: this.current.result.web }),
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
    if ((!snapshot.movie && !snapshot.person && !snapshot.album && !snapshot.web) || !snapshot.rootDir) return false
    const movieComponent = sanitizeFileName((snapshot.person?.name ?? snapshot.album?.name ?? snapshot.web?.title ?? snapshot.movie!.name)).fileName
    const root = resolve(snapshot.rootDir)
    const directory = resolve(root, movieComponent)
    const rel = relative(root, directory)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false
    const error = await shell.openPath(directory)
    if (error) throw new AppError('WRITE_FAILED', '无法打开保存目录。')
    return true
  }

  async openSource(imageId: string): Promise<boolean> {
    const image = this.current?.result.images.find((item) => item.id === imageId)
    if (!image) throw new AppError('INVALID_INPUT')
    let url: URL
    try {
      url = new URL(image.sourceUrl)
    } catch {
      throw new AppError('INVALID_INPUT')
    }
    if (this.current?.kind === 'web') {
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new AppError('INVALID_INPUT')
    } else {
      const doubanHost = url.hostname === 'douban.com' || url.hostname.endsWith('.douban.com')
      if (!this.deps.config.testMode && (url.protocol !== 'https:' || !doubanHost)) {
        throw new AppError('INVALID_INPUT')
      }
      if (this.deps.config.testMode && !doubanHost && !this.deps.config.allowedSourceSuffixes.some((suffix) => url.hostname === suffix || url.hostname.endsWith(`.${suffix}`))) {
        throw new AppError('INVALID_INPUT')
      }
    }
    await shell.openExternal(url.toString())
    return true
  }

  async updateSettings(patch: SettingsPatch): Promise<Awaited<ReturnType<SettingsStore['update']>>> {
    return this.deps.settings.update(patch)
  }

  async locateTheme(): Promise<ThemeLocation> {
    return this.deps.location.locate()
  }

  async login(): Promise<AuthStatus> {
    this.deps.auth.openLoginWindow()
    return this.deps.auth.getStatus()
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
