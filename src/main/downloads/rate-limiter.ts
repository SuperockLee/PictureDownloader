export type DelayFunction = (milliseconds: number, signal?: AbortSignal) => Promise<void>

export function abortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason
  return new DOMException('The operation was aborted', 'AbortError')
}

export const timerDelay: DelayFunction = (milliseconds, signal) => {
  if (signal?.aborted) return Promise.reject(abortError(signal))
  if (milliseconds <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, milliseconds)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError(signal))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Spaces request starts globally within a task while allowing multiple streams to stay open. */
export class RequestRateLimiter {
  private tail: Promise<void> = Promise.resolve()
  private nextAllowedAt = 0

  constructor(
    private readonly intervalMs: number,
    private readonly now: () => number = Date.now,
    private readonly delay: DelayFunction = timerDelay
  ) {}

  acquire(signal?: AbortSignal): Promise<void> {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const previous = this.tail
    this.tail = previous.then(() => gate)
    return (async () => {
      await previous
      try {
        if (signal?.aborted) throw abortError(signal)
        const wait = Math.max(0, this.nextAllowedAt - this.now())
        if (wait > 0) await this.delay(wait, signal)
        if (signal?.aborted) throw abortError(signal)
        this.nextAllowedAt = this.now() + this.intervalMs
      } finally {
        release()
      }
    })()
  }
}
