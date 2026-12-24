import { describe, expect, it } from 'vitest'
import { AdaptiveRequestGate } from '../../src/main/network/adaptive-request-gate'

describe('AdaptiveRequestGate', () => {
  it('spaces request starts globally using the injected clock', async () => {
    const gate = new AdaptiveRequestGate({
      maxConcurrent: 2,
      minIntervalMs: 30,
      cooldownMs: 0
    })
    const starts: number[] = []
    await Promise.all([0, 1, 2, 3].map(() => gate.run(undefined, async () => {
      starts.push(Date.now())
      await new Promise((resolve) => setTimeout(resolve, 15))
    })))
    starts.sort((left, right) => left - right)
    for (let index = 1; index < starts.length; index += 1) expect(starts[index] - starts[index - 1]).toBeGreaterThanOrEqual(25)
  })

  it('never exceeds the concurrency limit and releases a slot exactly once', async () => {
    const releases: Array<() => void> = []
    const gate = new AdaptiveRequestGate({ maxConcurrent: 2, minIntervalMs: 0, cooldownMs: 0 })
    const started: number[] = []
    const tasks = [0, 1, 2].map((index) => gate.run(undefined, () => new Promise<number>((resolve) => {
      started.push(index)
      releases.push(() => resolve(index))
    })))
    await new Promise((resolve) => setImmediate(resolve))
    expect(started).toEqual([0, 1])
    releases.shift()?.()
    releases.shift()?.()
    await new Promise((resolve) => setImmediate(resolve))
    expect(started).toEqual([0, 1, 2])
    releases.shift()?.()
    await expect(Promise.all(tasks)).resolves.toEqual([0, 1, 2])
  })

  it('puts every caller behind a global cooldown and respects a longer Retry-After', async () => {
    let now = 0
    const gate = new AdaptiveRequestGate({
      maxConcurrent: 2,
      minIntervalMs: 0,
      cooldownMs: 1000,
      maxCooldownMs: 10_000,
      now: () => now,
      delay: async (milliseconds) => { now += milliseconds }
    })
    const release = await gate.acquire()
    release()
    gate.noteThrottle(418)
    expect(gate.cooldownRemaining()).toBe(1000)
    await gate.run(undefined, async () => { expect(now).toBe(1000) })
    gate.noteThrottle(500)
    expect(gate.cooldownRemaining()).toBe(0)
    gate.noteThrottle(429, 5000)
    expect(gate.cooldownRemaining()).toBe(5000)
  })

  it('removes an aborted queued caller without consuming its slot later', async () => {
    const gate = new AdaptiveRequestGate({ maxConcurrent: 1, minIntervalMs: 0, cooldownMs: 0 })
    const release = await gate.acquire()
    const controller = new AbortController()
    const pending = gate.acquire(controller.signal)
    controller.abort(new Error('cancelled while queued'))
    await expect(pending).rejects.toThrow('cancelled while queued')
    release()
    const nextRelease = await gate.acquire()
    nextRelease()
  })
})
