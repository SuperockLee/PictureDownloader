import { describe, expect, it } from 'vitest'
import {
  activeDownloadElapsedMs,
  estimateRemainingDownloadMs,
  formatDownloadDuration
} from '../../src/shared/download-time'

describe('download timing helpers', () => {
  it('formats seconds, minutes and hours for predicted and completed durations', () => {
    expect(formatDownloadDuration(0)).toBe('0 秒')
    expect(formatDownloadDuration(800)).toBe('不到 1 秒')
    expect(formatDownloadDuration(59_400)).toBe('59 秒')
    expect(formatDownloadDuration(60_000)).toBe('1 分')
    expect(formatDownloadDuration(83_000)).toBe('1 分 23 秒')
    expect(formatDownloadDuration(3_723_000)).toBe('1 小时 2 分 3 秒')
    expect(formatDownloadDuration(Number.NaN)).toBe('0 秒')
  })

  it('adds the current active segment only while the task is running', () => {
    const timing = { elapsedMs: 5000, activeSince: 100_000 }
    expect(activeDownloadElapsedMs(timing, 'running', 104_000)).toBe(9000)
    expect(activeDownloadElapsedMs(timing, 'awaiting_login', 104_000)).toBe(5000)
    expect(activeDownloadElapsedMs(timing, 'completed', 104_000)).toBe(5000)
    expect(activeDownloadElapsedMs(timing, 'running', 99_000)).toBe(5000)
  })

  it('estimates remaining time from completed items and active elapsed time', () => {
    const timing = { elapsedMs: 5000, activeSince: 100_000 }
    expect(estimateRemainingDownloadMs({ status: 'running', timing, completed: 1, total: 4, now: 104_000 })).toBe(27_000)
    expect(estimateRemainingDownloadMs({ status: 'running', timing, completed: 0, total: 4, now: 104_000 })).toBeNull()
    expect(estimateRemainingDownloadMs({ status: 'awaiting_login', timing, completed: 1, total: 4, now: 104_000 })).toBeNull()
    expect(estimateRemainingDownloadMs({ status: 'running', timing, completed: 4, total: 4, now: 104_000 })).toBe(0)
    expect(estimateRemainingDownloadMs({ status: 'running', timing: { elapsedMs: 0, activeSince: 1000 }, completed: 1, total: 2, now: 1000 })).toBeNull()
  })
})
