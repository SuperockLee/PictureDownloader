import { timerDelay, type DelayFunction } from '../downloads/rate-limiter'

export interface AdaptiveRequestGateOptions {
  maxConcurrent: number
  minIntervalMs: number
  cooldownMs: number
  maxCooldownMs?: number
  now?: () => number
  delay?: DelayFunction
}

interface Waiter {
  resolve(release: () => void): void
  reject(error: unknown): void
  signal?: AbortSignal
  onAbort?: () => void
}

function abortReason(signal?: AbortSignal): unknown {
  if (signal?.reason instanceof Error) return signal.reason
  return new DOMException('The operation was aborted', 'AbortError')
}

/**
 * One process-wide gate shared by previews and downloads. It spaces request starts, bounds
 * concurrency, and can pause every image request after the CDN asks clients to back off.
 */
export class AdaptiveRequestGate {
  private readonly maxConcurrent: number
  private readonly minIntervalMs: number
  private readonly cooldownMs: number
  private readonly maxCooldownMs: number
  private readonly now: () => number
  private readonly delay: DelayFunction
  private readonly queue: Waiter[] = []
  private active = 0
  private nextStartAt = 0
  private cooldownUntil = 0
  private pumping = false

  constructor(options: AdaptiveRequestGateOptions) {
    this.maxConcurrent = Math.max(1, options.maxConcurrent)
    this.minIntervalMs = Math.max(0, options.minIntervalMs)
    this.cooldownMs = Math.max(0, options.cooldownMs)
    this.maxCooldownMs = Math.max(this.cooldownMs, options.maxCooldownMs ?? 300_000)
    this.now = options.now ?? Date.now
    this.delay = options.delay ?? timerDelay
  }

  cooldownRemaining(): number {
    return Math.max(0, this.cooldownUntil - this.now())
  }

  noteThrottle(status: number, retryAfterMs?: number): void {
    if (status !== 403 && status !== 418 && status !== 429) return
    const requested = retryAfterMs === undefined || !Number.isFinite(retryAfterMs) ? this.cooldownMs : Math.max(this.cooldownMs, retryAfterMs)
    const duration = Math.min(this.maxCooldownMs, Math.max(0, requested))
    if (duration > 0) this.cooldownUntil = Math.max(this.cooldownUntil, this.now() + duration)
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(abortReason(signal))
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, signal }
      if (signal) {
        waiter.onAbort = () => {
          const index = this.queue.indexOf(waiter)
          if (index >= 0) this.queue.splice(index, 1)
          reject(abortReason(signal))
        }
        signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
      this.queue.push(waiter)
      void this.pump()
    })
  }

  async run<T>(signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
    const release = await this.acquire(signal)
    try {
      return await task()
    } finally {
      release()
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) return
    this.pumping = true
    try {
      while (this.active < this.maxConcurrent && this.queue.length > 0) {
        const now = this.now()
        const allowedAt = Math.max(this.nextStartAt, this.cooldownUntil)
        if (allowedAt > now) {
          await this.delay(allowedAt - now)
          continue
        }
        const waiter = this.queue.shift()
        if (!waiter) break
        if (waiter.signal?.aborted) continue
        if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort)
        this.active += 1
        this.nextStartAt = this.now() + this.minIntervalMs
        let released = false
        waiter.resolve(() => {
          if (released) return
          released = true
          this.active -= 1
          void this.pump()
        })
      }
    } finally {
      this.pumping = false
      if (this.active < this.maxConcurrent && this.queue.length > 0) void this.pump()
    }
  }
}
