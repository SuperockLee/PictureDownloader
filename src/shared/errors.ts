import type { AppErrorCode, IpcError, IpcResult } from './models'

const FRIENDLY_MESSAGES: Record<AppErrorCode, string> = {
  INVALID_INPUT: '请输入有效的豆瓣人物详情页链接或影人 ID。',
  MOVIE_NOT_FOUND: '没有找到对应的人物，请检查人物 ID 或详情页链接。',
  PARSE_FAILED: '豆瓣页面结构无法识别，请稍后重试。',
  ACCESS_RESTRICTED: '豆瓣限制了当前网络访问，请稍后重试或登录豆瓣后重试。',
  NETWORK_TIMEOUT: '请求超时，请检查网络连接后重试。',
  NETWORK_ERROR: '网络连接失败，请稍后重试。',
  LOGIN_REQUIRED: '豆瓣要求登录后才能继续。',
  ORIGINAL_UNAVAILABLE: '原图暂时不可用。',
  IMAGE_INVALID: '下载到的内容不是有效图片。',
  DIRECTORY_CREATE_FAILED: '无法创建保存目录，请检查目录权限或磁盘状态。',
  FILE_CONFLICT: '无法安全处理同名文件。',
  WRITE_FAILED: '写入文件失败，请检查磁盘空间和目录权限。',
  CANCELLED: '任务已取消。',
  INTERNAL_ERROR: '发生了意外的应用错误，请重试。'
}

export class AppError extends Error {
  readonly code: AppErrorCode
  readonly context?: IpcError['context']
  readonly retryAfterMs?: number

  constructor(
    code: AppErrorCode,
    message = FRIENDLY_MESSAGES[code],
    options: { context?: IpcError['context']; retryAfterMs?: number; cause?: unknown } = {}
  ) {
    super(message, { cause: options.cause })
    this.name = 'AppError'
    this.code = code
    this.context = options.context
    this.retryAfterMs = options.retryAfterMs
  }

  toIpc(): IpcError {
    return {
      code: this.code,
      message: this.message,
      ...(this.context ? { context: this.context } : {})
    }
  }
}

export function toIpcError(error: unknown): IpcError {
  if (error instanceof AppError) return error.toIpc()
  return { code: 'INTERNAL_ERROR', message: FRIENDLY_MESSAGES.INTERNAL_ERROR }
}

export function ok<T>(value: T): IpcResult<T> {
  return { ok: true, value }
}

export function fail(error: unknown): IpcResult<never> {
  return { ok: false, error: toIpcError(error) }
}

export function messageForCode(code: AppErrorCode): string {
  return FRIENDLY_MESSAGES[code]
}
