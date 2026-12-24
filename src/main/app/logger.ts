import { appendFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'

type LogLevel = 'info' | 'warn' | 'error'
type SafeValue = string | number | boolean | null

const SAFE_FIELDS = new Set([
  'code',
  'stage',
  'status',
  'count',
  'total',
  'success',
  'skipped',
  'failed',
  'durationMs',
  'attempt',
  'page',
  'version'
])

/** Logs metadata only. Message bodies, URLs, cookie values and local paths never reach the file. */
export class SafeLogger {
  private tail: Promise<void> = Promise.resolve()

  constructor(
    private readonly logPath: string,
    private readonly maxBytes = 1024 * 1024,
    private readonly now: () => Date = () => new Date()
  ) {}

  info(event: string, fields: Record<string, unknown> = {}): void {
    this.enqueue('info', event, fields)
  }

  warn(event: string, fields: Record<string, unknown> = {}): void {
    this.enqueue('warn', event, fields)
  }

  error(event: string, fields: Record<string, unknown> = {}): void {
    this.enqueue('error', event, fields)
  }

  flush(): Promise<void> {
    return this.tail
  }

  private enqueue(level: LogLevel, event: string, fields: Record<string, unknown>): void {
    const safe: Record<string, SafeValue> = {}
    for (const [key, value] of Object.entries(fields)) {
      if (!SAFE_FIELDS.has(key)) continue
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) safe[key] = value
    }
    const cleanEvent = /^[a-z0-9_.-]{1,80}$/i.test(event) ? event : 'invalid_event'
    const line = `${JSON.stringify({ timestamp: this.now().toISOString(), level, event: cleanEvent, ...safe })}\n`
    this.tail = this.tail.then(async () => {
      try {
        await mkdir(dirname(this.logPath), { recursive: true })
        try {
          const current = await stat(this.logPath)
          if (current.size + Buffer.byteLength(line) > this.maxBytes) {
            const previous = `${this.logPath}.1`
            await rm(previous, { force: true })
            await rename(this.logPath, previous)
          }
        } catch {
          // A missing log file needs no rotation.
        }
        await appendFile(this.logPath, line, { encoding: 'utf8', mode: 0o600 })
      } catch {
        // Logging must never interrupt downloads or the UI.
      }
    })
  }
}
