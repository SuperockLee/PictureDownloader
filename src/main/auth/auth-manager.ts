import { BrowserWindow, safeStorage, session, type Cookie, type Session } from 'electron'
import type { RuntimeConfig } from '../app/runtime-config'
import type { SafeLogger } from '../app/logger'
import type { AuthStatus } from '../../shared/models'
import { SessionStore, type EncryptionPort, type PersistedCookie } from './session-store'

export interface AuthManagerOptions {
  config: RuntimeConfig
  sessionFilePath: string
  logger: SafeLogger
  onStateChanged(status: AuthStatus): void
  onLoginSucceeded(): void
  onLoginWindowClosed(): void
}

function hostMatches(hostname: string, suffixes: string[]): boolean {
  const host = hostname.toLowerCase().replace(/^\./, '').replace(/\.$/, '')
  return suffixes.some((suffix) => {
    const clean = suffix.toLowerCase().replace(/^\./, '')
    return host === clean || host.endsWith(`.${clean}`)
  })
}

function cookieUrl(cookie: Pick<PersistedCookie, 'domain' | 'path' | 'secure'>): string {
  const host = cookie.domain.replace(/^\./, '')
  return `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path || '/'}`
}

function toPersistedCookie(cookie: Cookie): PersistedCookie {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain ?? '',
    path: cookie.path ?? '/',
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
    ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
    ...(cookie.expirationDate !== undefined ? { expirationDate: cookie.expirationDate } : {})
  }
}

function encryptionPort(logger: SafeLogger): EncryptionPort {
  return {
    isAvailable(): boolean {
      try {
        if (!safeStorage.isEncryptionAvailable()) return false
        if (process.platform === 'linux') {
          const backend = safeStorage.getSelectedStorageBackend()
          if (!backend || backend === 'basic_text' || backend === 'unknown') return false
        }
        return true
      } catch {
        return false
      }
    },
    encryptString(plainText: string): Buffer {
      try {
        return safeStorage.encryptString(plainText)
      } catch (error) {
        logger.error('auth.encrypt_failed', { code: 'INTERNAL_ERROR' })
        throw error
      }
    },
    decryptString(encrypted: Buffer): string {
      try {
        return safeStorage.decryptString(encrypted)
      } catch (error) {
        logger.error('auth.decrypt_failed', { code: 'INTERNAL_ERROR' })
        throw error
      }
    }
  }
}

export class AuthManager {
  private readonly config: RuntimeConfig
  private readonly logger: SafeLogger
  private readonly onStateChanged: (status: AuthStatus) => void
  private readonly onLoginSucceeded: () => void
  private readonly onLoginWindowClosed: () => void
  private readonly authSession: Session
  private readonly encryption: EncryptionPort
  private readonly store: SessionStore
  private loginWindow: BrowserWindow | null = null
  private closingInternal = false
  private hasSavedSession = false
  private lastState: AuthStatus['state'] = 'not_logged_in'
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private persistTail: Promise<void> = Promise.resolve()

  constructor(options: AuthManagerOptions) {
    this.config = options.config
    this.logger = options.logger
    this.onStateChanged = options.onStateChanged
    this.onLoginSucceeded = options.onLoginSucceeded
    this.onLoginWindowClosed = options.onLoginWindowClosed
    this.authSession = session.fromPartition('douban-tp-auth', { cache: false })
    this.encryption = encryptionPort(options.logger)
    this.store = new SessionStore(options.sessionFilePath, this.encryption, Date.now, {
      domainSuffixes: this.config.cookieDomainSuffixes,
      allowedPaths: ['/', '/subject', '/photos']
    })
  }

  async initialize(): Promise<void> {
    this.authSession.cookies.on('changed', () => {
      this.schedulePersist()
      void this.maybeCompleteLogin()
    })
    const saved = await this.store.load()
    if (saved?.length) {
      for (const cookie of saved) {
        try {
          await this.authSession.cookies.set({
            url: cookieUrl(cookie),
            name: cookie.name,
            value: cookie.value,
            domain: cookie.domain,
            path: cookie.path,
            secure: cookie.secure,
            httpOnly: cookie.httpOnly,
            ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
            ...(cookie.expirationDate !== undefined ? { expirationDate: cookie.expirationDate } : {})
          })
        } catch {
          this.logger.warn('auth.cookie_restore_failed', { code: 'INTERNAL_ERROR' })
        }
      }
      this.hasSavedSession = saved.some((cookie) => this.isAuthCookie(cookie))
    }
    const loggedIn = await this.isLoggedIn()
    this.logger.info('auth.initialized', { status: loggedIn ? 'logged_in' : 'not_logged_in', count: saved?.length ?? 0 })
    await this.emitCurrentState()
  }

  getNetworkSession(): Session {
    return this.authSession
  }

  async getStatus(): Promise<AuthStatus> {
    const persistent = this.encryption.isAvailable()
    const loggedIn = await this.isLoggedIn()
    let state = this.lastState
    if (this.loginWindow && !this.loginWindow.isDestroyed()) state = 'login_window_open'
    else if (!persistent) state = 'session_not_persistent'
    else if (loggedIn) state = 'logged_in'
    else if (this.lastState === 'login_required' || this.lastState === 'login_window_open') state = 'login_required'
    else state = 'not_logged_in'
    return {
      state,
      persistent,
      hasSavedSession: this.hasSavedSession,
      message: !persistent ? '系统安全存储不可用，本次登录仅在应用运行期间有效。' : null
    }
  }

  async isLoggedIn(): Promise<boolean> {
    try {
      const cookies = await this.authSession.cookies.get({ domain: undefined })
      return cookies.some((cookie) => this.isAuthCookie(toPersistedCookie(cookie)))
    } catch {
      return false
    }
  }

  openLoginWindow(): void {
    if (this.loginWindow && !this.loginWindow.isDestroyed()) {
      if (this.loginWindow.isMinimized()) this.loginWindow.restore()
      this.loginWindow.show()
      this.loginWindow.focus()
      return
    }
    const window = new BrowserWindow({
      width: 480,
      height: 680,
      minWidth: 380,
      minHeight: 520,
      title: '登录豆瓣',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        session: this.authSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        devTools: !this.config.testMode
      }
    })
    this.loginWindow = window
    this.closingInternal = false
    window.setMenuBarVisibility(false)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const guardNavigation = (event: Electron.Event, url: string): void => {
      if (!this.isAllowedLoginNavigation(url)) {
        event.preventDefault()
        this.logger.warn('auth.navigation_blocked', { stage: 'login' })
      }
    }
    window.webContents.on('will-navigate', guardNavigation)
    window.webContents.on('will-redirect', guardNavigation)
    window.webContents.on('did-navigate', () => void this.maybeCompleteLogin())
    window.webContents.on('did-navigate-in-page', () => void this.maybeCompleteLogin())
    window.webContents.on('did-finish-load', () => void this.maybeCompleteLogin())
    window.on('close', () => {
      if (this.closingInternal) return
      this.logger.info('auth.login_window_closed', { stage: 'user_close' })
      this.loginWindow = null
      const status = this.lastState
      this.lastState = 'login_required'
      void this.emitStatus({
        state: 'login_required',
        persistent: this.encryption.isAvailable(),
        hasSavedSession: this.hasSavedSession,
        message: status === 'login_window_open' ? '登录窗口已关闭，下载任务保持暂停。' : null
      })
      this.onLoginWindowClosed()
    })
    window.on('closed', () => {
      // Normally the native `close` event above handles a user close. Some window-manager
      // paths destroy the web contents directly and only emit `closed`; treat that identically
      // so the task cannot remain stuck in a false "window open" state.
      if (this.loginWindow === window) {
        this.loginWindow = null
        if (!this.closingInternal) {
          this.logger.info('auth.login_window_closed', { stage: 'destroyed' })
          this.lastState = 'login_required'
          void this.emitStatus({
            state: 'login_required',
            persistent: this.encryption.isAvailable(),
            hasSavedSession: this.hasSavedSession,
            message: '登录窗口已关闭，下载任务保持暂停。'
          })
          this.onLoginWindowClosed()
        }
      }
    })
    window.once('ready-to-show', () => {
      if (!window.isDestroyed()) window.show()
    })
    void this.emitStatus({
      state: 'login_window_open',
      persistent: this.encryption.isAvailable(),
      hasSavedSession: this.hasSavedSession,
      message: null
    })
    this.logger.info('auth.login_window_opened', { stage: 'login' })
    void window.loadURL(this.config.loginUrl)
  }

  closeLoginWindow(): void {
    const window = this.loginWindow
    if (!window || window.isDestroyed()) return
    this.closingInternal = true
    this.loginWindow = null
    window.destroy()
    this.closingInternal = false
    void this.emitCurrentState()
  }

  async logout(): Promise<AuthStatus> {
    this.closeLoginWindow()
    const cookies = await this.authSession.cookies.get({})
    for (const cookie of cookies) {
      if (!hostMatches(cookie.domain ?? '', this.config.cookieDomainSuffixes)) continue
      try {
        await this.authSession.cookies.remove(cookieUrl(toPersistedCookie(cookie)), cookie.name)
      } catch {
        // Continue removing the remaining cookies and the encrypted file.
      }
    }
    await this.store.clear()
    this.hasSavedSession = false
    this.lastState = 'not_logged_in'
    this.logger.info('auth.logged_out', { status: 'not_logged_in' })
    return this.emitCurrentState()
  }

  async clearSession(openLogin = true): Promise<AuthStatus> {
    await this.logout()
    if (openLogin) this.openLoginWindow()
    return this.getStatus()
  }

  async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    await this.persistNow()
    await this.persistTail
  }

  dispose(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer)
    if (this.loginWindow && !this.loginWindow.isDestroyed()) {
      this.closingInternal = true
      this.loginWindow.destroy()
    }
    this.loginWindow = null
  }

  private isAuthCookie(cookie: PersistedCookie): boolean {
    return (
      cookie.value.length > 0 &&
      this.config.authCookieNames.includes(cookie.name) &&
      hostMatches(cookie.domain, this.config.cookieDomainSuffixes) &&
      (cookie.expirationDate === undefined || cookie.expirationDate > Date.now() / 1000)
    )
  }

  private isAllowedLoginNavigation(raw: string): boolean {
    if (raw === 'about:blank') return true
    try {
      const url = new URL(raw)
      if (this.config.testMode) {
        return this.config.loginAllowedOrigins.includes(url.origin)
      }
      return url.protocol === 'https:' && (url.hostname === 'douban.com' || url.hostname.endsWith('.douban.com'))
    } catch {
      return false
    }
  }

  private async maybeCompleteLogin(): Promise<void> {
    const window = this.loginWindow
    if (!window || window.isDestroyed() || this.closingInternal) return
    const url = window.webContents.getURL()
    if (!url || !this.isAllowedLoginNavigation(url)) return
    let atSuccessUrl: boolean
    if (this.config.successUrlPattern) {
      atSuccessUrl = new RegExp(this.config.successUrlPattern).test(url)
    } else {
      let path = ''
      try {
        path = new URL(url).pathname
      } catch {
        path = '/'
      }
      atSuccessUrl = !/\/(?:accounts|passport)\/login(?:\/|$)/.test(path) && path !== '/login'
    }
    if (!atSuccessUrl || !(await this.isLoggedIn())) return
    if (this.loginWindow !== window || window.isDestroyed()) return
    this.closingInternal = true
    this.loginWindow = null
    window.close()
    this.closingInternal = false
    this.lastState = 'logged_in'
    await this.persistNow()
    await this.emitCurrentState()
    this.logger.info('auth.login_succeeded', { status: 'logged_in' })
    this.onLoginSucceeded()
  }

  private schedulePersist(): void {
    if (!this.encryption.isAvailable() || this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      void this.persistNow()
    }, 350)
  }

  private persistNow(): Promise<void> {
    const operation = this.persistTail.then(async () => {
      if (!this.encryption.isAvailable()) return
      try {
        const cookies = (await this.authSession.cookies.get({})).map(toPersistedCookie)
        const saved = await this.store.save(cookies)
        const authenticated = cookies.some((cookie) => this.isAuthCookie(cookie))
        if (saved) this.hasSavedSession = authenticated
        else this.logger.warn('auth.persist_failed', { code: 'WRITE_FAILED' })
      } catch {
        this.logger.warn('auth.persist_failed', { code: 'WRITE_FAILED' })
      }
    })
    this.persistTail = operation.catch(() => undefined)
    return operation
  }

  private async emitCurrentState(): Promise<AuthStatus> {
    const status = await this.getStatus()
    this.lastState = status.state
    this.onStateChanged(status)
    return status
  }

  private async emitStatus(status: AuthStatus): Promise<void> {
    this.lastState = status.state
    this.onStateChanged(status)
  }
}
