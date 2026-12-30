import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { open, unlink } from 'node:fs/promises'
import { basename } from 'node:path'
import PQueue from 'p-queue'
import { AppError } from '../../shared/errors'
import {
  DEFAULT_DOWNLOAD_PARAMS,
  DownloadSnapshotSchema,
  type AppErrorCode,
  type DownloadCounts,
  type DownloadItemStatus,
  type DownloadParams,
  type DownloadSnapshot,
  type DownloadTaskStatus,
  type Movie,
  type MovieImage,
  type Person,
  type Album,
  type WebGallery
} from '../../shared/models'
import { FileCommitter, cleanupStaleParts } from '../filesystem/committer'
import { resolveOriginalFileName } from '../filesystem/filename'
import { validateImageFile, type ValidatedImage } from '../filesystem/image-validator'
import { ensureDownloadDirectories, ensurePersonDownloadDirectory, makePartPath, type DownloadDirectories, type PersonDownloadDirectory } from '../filesystem/path-safety'
import { headersToRecord, type NetworkClient } from '../network/types'
import { doubanImageHeadersForUrl } from '../network/douban-image-headers'
import type { AdaptiveRequestGate } from '../network/adaptive-request-gate'
import { RequestRateLimiter, abortError, timerDelay, type DelayFunction } from './rate-limiter'

export interface DownloadAuthHooks {
  openLogin(): void
  closeLogin(): void
}

export interface DownloadManagerOptions {
  network: NetworkClient
  requestGate?: AdaptiveRequestGate
  auth: DownloadAuthHooks
  onSnapshot(snapshot: DownloadSnapshot): void
  committer?: FileCommitter
  validateImage?: (filePath: string) => Promise<ValidatedImage>
  delay?: DelayFunction
  now?: () => number
  defaultParams?: Partial<DownloadParams>
}

export interface StartDownloadInput {
  movie?: Movie
  person?: Person
  album?: Album
  web?: WebGallery
  imageHeaders?: Record<string, string>
  images: MovieImage[]
  rootDir: string
  params?: Partial<DownloadParams>
}

interface InternalItem {
  id: string
  image: MovieImage
  status: DownloadItemStatus
  attempt: number
  savedFileName: string | null
  size: number | null
  errorCode: AppErrorCode | null
  errorMessage: string | null
}

interface LoginGate {
  promise: Promise<void>
  resume: () => void
}

interface Task {
  id: string
  movie: Movie | null
  person: Person | null
  album: Album | null
  web: WebGallery | null
  rootDir: string
  params: DownloadParams
  items: InternalItem[]
  status: DownloadTaskStatus
  queue: PQueue
  abortController: AbortController
  active: Set<Promise<void>>
  loginGate: LoginGate | null
  directories: DownloadDirectories | PersonDownloadDirectory | null
  imageHeaders: Record<string, string> | null
  error: DownloadSnapshot['error']
  startedAt: number | null
  finishedAt: number | null
  elapsedMs: number
  activeSince: number | null
  version: number
}

interface RetryableHttpError extends Error {
  retryable: true
  retryAfterMs?: number
}

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504])
const TERMINAL_STATUSES = new Set<DownloadTaskStatus>(['completed', 'partial_failure', 'failed', 'cancelled'])

function isRetryableHttpError(error: unknown): error is RetryableHttpError {
  return Boolean(error && typeof error === 'object' && (error as { retryable?: unknown }).retryable === true)
}

function retryableHttpError(status: number, retryAfterMs?: number): RetryableHttpError {
  const error = new Error(`Retryable HTTP status ${status}`) as RetryableHttpError
  error.retryable = true
  error.retryAfterMs = retryAfterMs
  return error
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined
  const seconds = Number(value.trim())
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const date = Date.parse(value)
  if (Number.isFinite(date)) return Math.max(0, date - Date.now())
  return undefined
}

function isExplicitLoginResponse(response: Response, headers: Record<string, string>, bodyPrefix = ''): boolean {
  let path = ''
  try {
    path = new URL(response.url || 'https://invalid.local/').pathname
  } catch {
    path = ''
  }
  if (/\/(?:accounts|passport)\/login/.test(path)) return true
  if (headers['x-douban-login-required'] === '1' || /doubanlogin/i.test(headers['www-authenticate'] ?? '')) return true
  if (bodyPrefix) {
    const lower = bodyPrefix.toLowerCase()
    return (
      (lower.includes('/accounts/login') || lower.includes('/passport/login')) &&
      (lower.includes('登录豆瓣') || lower.includes('login-form') || lower.includes('登录后'))
    )
  }
  return false
}

function bodyLooksLikeLogin(prefix: Uint8Array): string {
  if (prefix.length === 0) return ''
  // Login marker text is ASCII plus a few Chinese words; UTF-8 decoding is sufficient for detection.
  return Buffer.from(prefix).toString('utf8').slice(0, 16384)
}

async function peekLoginPrefix(response: Response, signal: AbortSignal, idleMs: number, onTimeout: () => void): Promise<{ prefix: Uint8Array; stream: ReadableStream<Uint8Array> | null }> {
  if (!response.body) return { prefix: new Uint8Array(), stream: null }
  const reader = response.body.getReader()
  const prefix = new Uint8Array()
  try {
    const first = await readWithIdle(reader, idleMs, signal, onTimeout)
    if (first.done) return { prefix, stream: null }
    const combined = first.value
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(combined)
      },
      async pull(controller) {
        const next = await reader.read()
        if (next.done) controller.close()
        else controller.enqueue(next.value)
      },
      cancel(reason) {
        return reader.cancel(reason)
      }
    })
    return { prefix: combined.slice(0, 16384), stream }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  }
}

function readWithIdle(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleMs: number,
  signal: AbortSignal,
  onTimeout: () => void
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) return Promise.reject(abortError(signal))
  return new Promise((resolve, reject) => {
    let settled = false
    const cleanup = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      cleanup()
      fn()
    }
    const onAbort = (): void => finish(() => reject(abortError(signal)))
    const timer = setTimeout(() => {
      if (settled) return
      onTimeout()
      finish(() => reject(abortError(signal)))
    }, idleMs)
    signal.addEventListener('abort', onAbort, { once: true })
    reader.read().then(
      (result) => finish(() => resolve(result)),
      (error: unknown) => finish(() => reject(error))
    )
  })
}

export class DownloadManager {
  private readonly network: NetworkClient
  private readonly requestGate: AdaptiveRequestGate | null
  private readonly auth: DownloadAuthHooks
  private readonly onSnapshot: (snapshot: DownloadSnapshot) => void
  private readonly committer: FileCommitter
  private readonly validateImage: (filePath: string) => Promise<ValidatedImage>
  private readonly delay: DelayFunction
  private readonly now: () => number
  private readonly defaults: DownloadParams
  private task: Task | null = null

  constructor(options: DownloadManagerOptions) {
    this.network = options.network
    this.requestGate = options.requestGate ?? null
    this.auth = options.auth
    this.onSnapshot = options.onSnapshot
    this.committer = options.committer ?? new FileCommitter()
    this.validateImage = options.validateImage ?? validateImageFile
    this.delay = options.delay ?? timerDelay
    this.now = options.now ?? Date.now
    this.defaults = { ...DEFAULT_DOWNLOAD_PARAMS, ...options.defaultParams }
  }

  getSnapshot(): DownloadSnapshot {
    return DownloadSnapshotSchema.parse(this.buildSnapshot())
  }

  async start(input: StartDownloadInput): Promise<DownloadSnapshot> {
    if (this.task && !TERMINAL_STATUSES.has(this.task.status)) {
      throw new AppError('FILE_CONFLICT', '已有下载任务正在进行，请等待完成或先取消。')
    }
    if (!input.movie && !input.person && !input.album && !input.web) throw new AppError('INVALID_INPUT')
    const params: DownloadParams = { ...this.defaults, ...input.params }
    const startedAt = this.now()
    const task: Task = {
      id: randomUUID(),
      movie: input.movie ? { ...input.movie } : null,
      person: input.person ? { ...input.person } : null,
      album: input.album ? { ...input.album } : null,
      web: input.web ? { ...input.web } : null,
      imageHeaders: input.imageHeaders ? { ...input.imageHeaders } : null,
      rootDir: input.rootDir,
      params,
      items: input.images.map((image) => ({
        id: randomUUID(),
        image: { ...image },
        status: 'waiting',
        attempt: 0,
        savedFileName: null,
        size: null,
        errorCode: null,
        errorMessage: null
      })),
      status: 'running',
      queue: new PQueue({ concurrency: params.concurrency }),
      abortController: new AbortController(),
      active: new Set(),
      loginGate: null,
      directories: null,
      error: null,
      startedAt,
      finishedAt: null,
      elapsedMs: 0,
      activeSince: startedAt,
      version: 0
    }
    this.task = task
    this.emit(task)
    try {
      if (input.person || input.album || input.web) {
        const directory = await ensurePersonDownloadDirectory(input.rootDir, (input.person?.name ?? input.album?.name ?? input.web!.title))
        task.directories = directory
        task.rootDir = directory.rootDir
        await cleanupStaleParts([directory.targetDir])
      } else {
        const directory = await ensureDownloadDirectories(input.rootDir, input.movie!.name)
        task.directories = directory
        task.rootDir = directory.rootDir
        await cleanupStaleParts(Object.values(directory.categories))
      }
    } catch (error) {
      const appError = error instanceof AppError ? error : new AppError('DIRECTORY_CREATE_FAILED', undefined, { cause: error })
      const finishedAt = this.now()
      this.pauseTiming(task, finishedAt)
      task.status = 'failed'
      task.error = { code: appError.code, message: appError.message, stage: 'prepare' }
      task.finishedAt = finishedAt
      this.emit(task)
      return this.getSnapshot()
    }
    const limiter = new RequestRateLimiter(params.minIntervalMs, this.now, this.delay)
    for (const item of task.items) this.enqueue(task, item, limiter)
    return this.getSnapshot()
  }

  async cancel(): Promise<DownloadSnapshot> {
    const task = this.task
    if (!task || TERMINAL_STATUSES.has(task.status)) return this.getSnapshot()
    if (task.status === 'cancelling') {
      await Promise.allSettled([...task.active])
      return this.getSnapshot()
    }
    task.status = 'cancelling'
    this.pauseTiming(task)
    task.abortController.abort(new AppError('CANCELLED'))
    this.auth.closeLogin()
    task.loginGate?.resume()
    task.loginGate = null
    task.queue.clear()
    for (const item of task.items) {
      if (item.status === 'waiting' || item.status === 'retry_wait' || item.status === 'awaiting_login') {
        item.status = 'cancelled'
        item.errorCode = 'CANCELLED'
        item.errorMessage = '任务已取消'
      }
    }
    this.emit(task)
    await Promise.allSettled([...task.active])
    if (this.task === task && task.status === 'cancelling') {
      task.status = 'cancelled'
      task.finishedAt = this.now()
      this.emit(task)
    }
    return this.getSnapshot()
  }

  async retryFailed(): Promise<DownloadSnapshot> {
    const task = this.task
    if (!task || (task.status !== 'partial_failure' && task.status !== 'failed')) return this.getSnapshot()
    const allFailedBecausePrepare = task.error?.stage === 'prepare'
    if (task.error?.code === 'DIRECTORY_CREATE_FAILED') {
      try {
        task.directories = task.person || task.album || task.web
          ? await ensurePersonDownloadDirectory(task.rootDir, (task.person?.name ?? task.album?.name ?? task.web!.title))
          : await ensureDownloadDirectories(task.rootDir, task.movie!.name)
      } catch (error) {
        const appError = error instanceof AppError ? error : new AppError('DIRECTORY_CREATE_FAILED', undefined, { cause: error })
        task.error = { code: appError.code, message: appError.message, stage: 'prepare' }
        this.emit(task)
        return this.getSnapshot()
      }
    }
    const candidates = task.items.filter((item) => (allFailedBecausePrepare ? item.status === 'waiting' : item.status === 'failed'))
    if (!candidates.length) return this.getSnapshot()
    task.status = 'running'
    task.error = null
    task.finishedAt = null
    this.resumeTiming(task)
    task.abortController = new AbortController()
    task.loginGate = null
    task.queue = new PQueue({ concurrency: task.params.concurrency })
    for (const item of candidates) {
      item.status = 'waiting'
      item.attempt = 0
      item.errorCode = null
      item.errorMessage = null
    }
    this.emit(task)
    const limiter = new RequestRateLimiter(task.params.minIntervalMs, this.now, this.delay)
    for (const item of candidates) this.enqueue(task, item, limiter)
    return this.getSnapshot()
  }

  requestLogin(): boolean {
    const task = this.task
    if (!task || task.status !== 'awaiting_login') return false
    this.auth.openLogin()
    return true
  }

  onLoginWindowClosed(): void {
    const task = this.task
    if (!task || task.status !== 'awaiting_login') return
    // Closing the login window preserves the paused task and its selection snapshot.
    this.emit(task)
  }

  onLoginSucceeded(): void {
    const task = this.task
    if (!task || task.status !== 'awaiting_login' || task.abortController.signal.aborted) return
    const gate = task.loginGate
    task.loginGate = null
    task.status = 'running'
    this.resumeTiming(task)
    gate?.resume()
    const limiter = new RequestRateLimiter(task.params.minIntervalMs, this.now, this.delay)
    for (const item of task.items) {
      if (item.status === 'awaiting_login') {
        item.status = 'waiting'
        item.errorCode = null
        item.errorMessage = null
        this.enqueue(task, item, limiter)
      }
    }
    task.queue.start()
    this.emit(task)
    this.finishIfReady(task)
  }

  private enqueue(task: Task, item: InternalItem, limiter: RequestRateLimiter): void {
    if (this.task !== task || task.abortController.signal.aborted || task.loginGate) return
    void task.queue.add(async () => {
      let running: Promise<void> | null = null
      try {
        running = this.processItem(task, item, limiter)
        task.active.add(running)
        await running
      } finally {
        if (running) task.active.delete(running)
        this.finishIfReady(task)
      }
    })
  }

  private async processItem(task: Task, item: InternalItem, limiter: RequestRateLimiter): Promise<void> {
    if (task.abortController.signal.aborted || task.status === 'cancelling') {
      this.markCancelled(item)
      return
    }
    const primaryUrl = item.image.originalUrl ?? item.image.fallbackUrl
    if (!primaryUrl) {
      this.markFailed(item, new AppError('ORIGINAL_UNAVAILABLE', '这张图片没有可用的原图地址。'))
      return
    }
    let downloadUrl = primaryUrl
    // When the API already omitted raw, the first request is already the largest available image.
    let fallbackTried = !item.image.originalUrl && Boolean(item.image.fallbackUrl)

    const itemController = new AbortController()
    let overallExpired = false
    const onTaskAbort = (): void => itemController.abort(task.abortController.signal.reason ?? new AppError('CANCELLED'))
    if (task.abortController.signal.aborted) onTaskAbort()
    else task.abortController.signal.addEventListener('abort', onTaskAbort, { once: true })
    const overallTimer = setTimeout(() => {
      overallExpired = true
      itemController.abort(new AppError('NETWORK_TIMEOUT', '这张图片下载超时。'))
    }, task.params.itemTimeoutMs)

    try {
      for (let attempt = 1; attempt <= task.params.maxRetries + 1; attempt += 1) {
        if (itemController.signal.aborted) throw abortError(itemController.signal)
        item.attempt = attempt
        item.status = 'downloading'
        item.errorCode = null
        item.errorMessage = null
        this.emit(task)

        const attemptController = new AbortController()
        const onItemAbort = (): void => attemptController.abort(itemController.signal.reason ?? new AppError('CANCELLED'))
        itemController.signal.addEventListener('abort', onItemAbort, { once: true })
        let headerTimer: ReturnType<typeof setTimeout> | null = null
        let gateRelease: (() => void) | null = null

        try {
          await limiter.acquire(attemptController.signal)
          gateRelease = this.requestGate ? await this.requestGate.acquire(attemptController.signal) : null
          headerTimer = setTimeout(() => {
            attemptController.abort(new AppError('NETWORK_TIMEOUT', '连接豆瓣原图服务超时。'))
          }, task.params.responseHeaderTimeoutMs)
          const response = await this.network.fetch(downloadUrl, {
            signal: attemptController.signal,
            headers: task.imageHeaders ? { ...task.imageHeaders } : doubanImageHeadersForUrl(downloadUrl)
          })
          if (headerTimer) {
            clearTimeout(headerTimer)
            headerTimer = null
          }
          const headers = headersToRecord(response.headers)

          if (isExplicitLoginResponse(response, headers)) {
            await response.body?.cancel().catch(() => undefined)
            gateRelease?.()
            gateRelease = null
            await this.handleLoginRequired(task, item)
            return
          }
          const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
          const originalHost = (() => { try { return new URL(downloadUrl).hostname.toLowerCase() } catch { return '' } })()
          const isDoubanImage = originalHost === 'douban.com' || originalHost.endsWith('.douban.com') || originalHost.endsWith('.doubanio.com')
          if (isDoubanImage) this.requestGate?.noteThrottle(response.status, retryAfterMs)
          gateRelease?.()
          gateRelease = null
          if (RETRYABLE_STATUSES.has(response.status)) {
            await response.body?.cancel().catch(() => undefined)
            throw retryableHttpError(response.status, retryAfterMs)
          }
          if (response.status === 418) {
            await response.body?.cancel().catch(() => undefined)
            throw new AppError('ORIGINAL_UNAVAILABLE', '豆瓣图片服务触发了临时访问限制，应用已自动冷却后续请求，请稍后重试失败项。', {
              context: { status: 418 }
            })
          }
          if (response.status === 403 && task.web && originalHost.endsWith('cnu.cc')) {
            await response.body?.cancel().catch(() => undefined)
            throw retryableHttpError(response.status, retryAfterMs)
          }
          if (response.status < 200 || response.status >= 300) {
            await response.body?.cancel().catch(() => undefined)
            throw new AppError('ORIGINAL_UNAVAILABLE', `${task.web ? '目标网站' : '豆瓣'}返回了 HTTP ${response.status}，原图暂不可用。`, {
              context: { status: response.status }
            })
          }

          const idleTimeout = (): void => {
            attemptController.abort(new AppError('NETWORK_TIMEOUT', '下载响应长时间没有数据。'))
          }
          const peeked = await peekLoginPrefix(response, attemptController.signal, task.params.bodyIdleTimeoutMs, idleTimeout)
          const loginHtml = bodyLooksLikeLogin(peeked.prefix)
          if (isExplicitLoginResponse(response, headers, loginHtml)) {
            await peeked.stream?.cancel().catch(() => undefined)
            await this.handleLoginRequired(task, item)
            return
          }

          const categoryDir = task.person || task.album || task.web
            ? (task.directories as PersonDownloadDirectory).targetDir
            : (task.directories as DownloadDirectories).categories[item.image.category]
          const tempPath = makePartPath(categoryDir)
          let actualSize = 0
          let sha256 = ''
          try {
            const stream = peeked.stream
            if (!stream) throw new AppError('IMAGE_INVALID', '原图响应没有文件内容。')
            const handle = await open(tempPath, 'wx', 0o600)
            const hash = createHash('sha256')
            try {
              const reader = stream.getReader()
              while (true) {
                const chunk = await readWithIdle(reader, task.params.bodyIdleTimeoutMs, attemptController.signal, idleTimeout)
                if (chunk.done) break
                const buffer = Buffer.from(chunk.value)
                if (buffer.length === 0) continue
                hash.update(buffer)
                actualSize += buffer.length
                let offset = 0
                while (offset < buffer.length) {
                  const result = await handle.write(buffer, offset, buffer.length - offset)
                  if (result.bytesWritten <= 0) throw new AppError('WRITE_FAILED')
                  offset += result.bytesWritten
                }
              }
              sha256 = hash.digest('hex')
            } finally {
              await handle.close()
            }

            const declaredLength = headers['content-length']
            if (declaredLength !== undefined && /^\d+$/.test(declaredLength) && Number(declaredLength) !== actualSize) {
              throw new AppError('IMAGE_INVALID', '图片内容不完整，与响应长度不一致。')
            }
            const validated = await this.validateImage(tempPath)
            if (itemController.signal.aborted) throw abortError(itemController.signal)
            if (validated.width < task.params.minImageWidth || validated.height < task.params.minImageHeight) {
              item.status = 'skipped'
              item.savedFileName = null
              item.size = null
              return
            }
            const name = resolveOriginalFileName({
              contentDisposition: headers['content-disposition'] ?? null,
              finalUrl: response.url || downloadUrl,
              imageId: item.image.id,
              formatExtension: validated.extension
            })
            const committed = await this.committer.commit({
              tempPath,
              directory: categoryDir,
              fileName: name.fileName,
              sha256,
              size: actualSize
            })
            item.status = committed.status === 'saved' ? 'success' : 'skipped'
            item.savedFileName = committed.fileName
            item.size = committed.size
            item.errorCode = null
            item.errorMessage = null
            return
          } finally {
            await unlink(tempPath).catch(() => undefined)
          }
        } catch (error) {
          if (this.isTaskCancelled(task)) {
            this.markCancelled(item)
            return
          }
          const normalized = this.normalizeAttemptError(error, attemptController, overallExpired)
          const missingRawOriginal = normalized instanceof AppError && normalized.code === 'ORIGINAL_UNAVAILABLE' && normalized.context?.status === 404
          if (!fallbackTried && item.image.fallbackUrl && item.image.fallbackUrl !== downloadUrl && missingRawOriginal) {
            fallbackTried = true
            downloadUrl = item.image.fallbackUrl
            // The largest available image is an immediate substitute for this same attempt.
            attempt -= 1
            continue
          }
          const failureCode = (normalized as { code?: unknown }).code
          const retryable =
            isRetryableHttpError(normalized) ||
            failureCode === 'NETWORK_ERROR' ||
            failureCode === 'NETWORK_TIMEOUT' ||
            (normalized instanceof AppError && (normalized.code === 'NETWORK_ERROR' || normalized.code === 'NETWORK_TIMEOUT'))
          const retryAvailable = attempt <= task.params.maxRetries && !overallExpired && !itemController.signal.aborted
          if (retryable && retryAvailable) {
            const delayMs = this.retryDelay(normalized, attempt, task.params)
            item.status = 'retry_wait'
            item.errorCode = normalized instanceof AppError ? normalized.code : 'NETWORK_ERROR'
            item.errorMessage = normalized.message
            this.emit(task)
            await this.delay(delayMs, itemController.signal)
            if (task.loginGate) await this.waitWhileLoginPaused(task, itemController.signal)
            continue
          }
          const failure = normalized instanceof AppError ? normalized : new AppError('NETWORK_ERROR', '网络请求失败，已用完重试次数。', { cause: normalized })
          this.markFailed(item, failure)
          return
        } finally {
          gateRelease?.()
          if (headerTimer) clearTimeout(headerTimer)
          itemController.signal.removeEventListener('abort', onItemAbort)
          attemptController.abort()
        }
      }
    } catch (error) {
      if (this.isTaskCancelled(task)) {
        this.markCancelled(item)
        return
      }
      const failure = error instanceof AppError ? error : new AppError('NETWORK_ERROR', '下载被中断。', { cause: error })
      this.markFailed(item, failure)
    } finally {
      clearTimeout(overallTimer)
      task.abortController.signal.removeEventListener('abort', onTaskAbort)
      this.emit(task)
    }
  }

  private normalizeAttemptError(error: unknown, attemptController: AbortController, overallExpired: boolean): Error {
    if (attemptController.signal.aborted && attemptController.signal.reason instanceof Error) {
      return attemptController.signal.reason
    }
    if (overallExpired) return new AppError('NETWORK_TIMEOUT', '这张图片下载超时。')
    if (error instanceof AppError) return error
    if (isRetryableHttpError(error)) return error
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) return new AppError('NETWORK_TIMEOUT')
    if (error instanceof Error) {
      // fetch/stream transport errors are retryable; local filesystem and image errors are AppError.
      return Object.assign(new Error(error.message, { cause: error }), { code: 'NETWORK_ERROR' as const })
    }
    return Object.assign(new Error('Network failure'), { code: 'NETWORK_ERROR' as const })
  }

  private isTaskCancelled(task: Task): boolean {
    return task.abortController.signal.aborted || task.status === 'cancelling'
  }

  private retryDelay(error: Error, attempt: number, params: DownloadParams): number {
    const backoff = Math.min(params.retryMaxDelayMs, params.retryBaseDelayMs * 2 ** (attempt - 1))
    const retryAfter = isRetryableHttpError(error) ? (error.retryAfterMs ?? 0) : 0
    return Math.min(params.retryMaxDelayMs, Math.max(backoff, retryAfter))
  }

  private async waitWhileLoginPaused(task: Task, signal: AbortSignal): Promise<void> {
    const gate = task.loginGate
    if (!gate) return
    if (signal.aborted) throw abortError(signal)
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => reject(abortError(signal))
      signal.addEventListener('abort', onAbort, { once: true })
      gate.promise.then(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      })
    })
  }

  private async handleLoginRequired(task: Task, item: InternalItem): Promise<void> {
    item.status = 'awaiting_login'
    item.errorCode = 'LOGIN_REQUIRED'
    item.errorMessage = '豆瓣要求登录后继续下载。'
    let release!: () => void
    if (!task.loginGate) {
      const promise = new Promise<void>((resolve) => {
        release = resolve
      })
      task.loginGate = { promise, resume: () => release() }
      task.status = 'awaiting_login'
      this.pauseTiming(task)
      task.queue.pause()
      this.emit(task)
      this.auth.openLogin()
    } else {
      this.emit(task)
    }
  }

  private markFailed(item: InternalItem, error: AppError): void {
    item.status = 'failed'
    item.errorCode = error.code
    item.errorMessage = error.message
  }

  private markCancelled(item: InternalItem): void {
    if (item.status === 'success' || item.status === 'skipped') return
    item.status = 'cancelled'
    item.errorCode = 'CANCELLED'
    item.errorMessage = '任务已取消'
  }

  private finishIfReady(task: Task): void {
    if (this.task !== task || task.status !== 'running' || task.active.size > 0 || task.queue.size > 0 || task.loginGate) return
    const failed = task.items.filter((item) => item.status === 'failed').length
    const finishedAt = this.now()
    this.pauseTiming(task, finishedAt)
    task.status = failed > 0 ? 'partial_failure' : 'completed'
    task.finishedAt = finishedAt
    this.emit(task)
  }

  private pauseTiming(task: Task, at = this.now()): void {
    if (task.activeSince === null) return
    task.elapsedMs += Math.max(0, at - task.activeSince)
    task.activeSince = null
  }

  private resumeTiming(task: Task): void {
    if (task.activeSince === null) task.activeSince = this.now()
  }

  private emit(task: Task): void {
    task.version += 1
    try {
      this.onSnapshot(this.getSnapshot())
    } catch {
      // A stale observer must not corrupt task state.
    }
  }

  private counts(task: Task | null): DownloadCounts {
    const counts: DownloadCounts = {
      total: task?.items.length ?? 0,
      waiting: 0,
      downloading: 0,
      retryWaiting: 0,
      awaitingLogin: 0,
      success: 0,
      skipped: 0,
      failed: 0,
      cancelled: 0,
      finished: 0
    }
    for (const item of task?.items ?? []) {
      switch (item.status) {
        case 'waiting':
          counts.waiting += 1
          break
        case 'downloading':
          counts.downloading += 1
          break
        case 'retry_wait':
          counts.retryWaiting += 1
          break
        case 'awaiting_login':
          counts.awaitingLogin += 1
          break
        case 'success':
          counts.success += 1
          counts.finished += 1
          break
        case 'skipped':
          counts.skipped += 1
          counts.finished += 1
          break
        case 'failed':
          counts.failed += 1
          counts.finished += 1
          break
        case 'cancelled':
          counts.cancelled += 1
          counts.finished += 1
          break
      }
    }
    return counts
  }

  private buildSnapshot(): DownloadSnapshot {
    const task = this.task
    if (!task) {
      return {
        version: 0,
        taskId: null,
        status: 'idle',
        movie: null,
        person: null,
        album: null,
        web: null,
        rootDir: null,
        items: [],
        counts: this.counts(null),
        concurrency: this.defaults.concurrency,
        startedAt: null,
        finishedAt: null,
        timing: { elapsedMs: 0, activeSince: null },
        error: null
      }
    }
    return {
      version: task.version,
      taskId: task.id,
      status: task.status,
      movie: task.movie,
      person: task.person,
      album: task.album,
      web: task.web,
      rootDir: task.rootDir,
      items: task.items.map((item) => ({
        id: item.id,
        imageId: item.image.id,
        category: item.image.category,
        title: basename(item.image.sourceUrl) || item.image.id,
        status: item.status,
        attempt: item.attempt,
        savedFileName: item.savedFileName,
        size: item.size,
        errorCode: item.errorCode,
        errorMessage: item.errorMessage
      })),
      counts: this.counts(task),
      concurrency: task.params.concurrency,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      timing: { elapsedMs: task.elapsedMs, activeSince: task.activeSince },
      error: task.error
    }
  }
}
