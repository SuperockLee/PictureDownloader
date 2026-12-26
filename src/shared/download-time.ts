import type { DownloadTaskStatus, DownloadTiming } from './models'

export interface DownloadEstimateInput {
  status: DownloadTaskStatus
  timing: DownloadTiming
  completed: number
  total: number
  now: number
}

/** Returns active download time, including the current running segment when present. */
export function activeDownloadElapsedMs(timing: DownloadTiming, status: DownloadTaskStatus, now: number): number {
  const base = Math.max(0, timing.elapsedMs)
  if (status !== 'running' || timing.activeSince === null) return base
  return base + Math.max(0, now - timing.activeSince)
}

/**
 * Estimates remaining active download time from the average pace of already-finished items.
 * Returns null until at least one item has finished, and is only meaningful while running.
 */
export function estimateRemainingDownloadMs(input: DownloadEstimateInput): number | null {
  if (input.status !== 'running' || input.total <= 0 || input.completed <= 0) return null
  const remaining = Math.max(0, input.total - input.completed)
  if (remaining === 0) return 0
  const elapsed = activeDownloadElapsedMs(input.timing, input.status, input.now)
  if (elapsed <= 0) return null
  return Math.max(1, Math.round((elapsed / input.completed) * remaining))
}

/** Formats a duration without changing its underlying millisecond value. */
export function formatDownloadDuration(durationMs: number): string {
  const safeMs = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0
  if (safeMs > 0 && safeMs < 1000) return '不到 1 秒'
  const totalSeconds = Math.round(safeMs / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours} 小时${minutes > 0 ? ` ${minutes} 分` : ''}${seconds > 0 ? ` ${seconds} 秒` : ''}`
  }
  if (minutes > 0) return `${minutes} 分${seconds > 0 ? ` ${seconds} 秒` : ''}`
  return `${seconds} 秒`
}
