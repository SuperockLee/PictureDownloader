import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SafeLogger } from '../../src/main/app/logger'
import { filterCookiesForDouban, SessionStore, type EncryptionPort, type PersistedCookie } from '../../src/main/auth/session-store'
import { SettingsStore } from '../../src/main/settings/settings-store'
import { DEFAULT_DOWNLOAD_PARAMS } from '../../src/shared/models'

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'douban-tp-state-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('SettingsStore', () => {
  it('uses valid defaults, persists allowed updates and reloads them', async () => {
    const path = join(directory, 'settings.json')
    const store = new SettingsStore(path)
    expect(await store.get()).toMatchObject({ version: 1, recentDirectory: null, concurrency: 3, windowBounds: null })
    await store.update({ recentDirectory: directory, concurrency: 4 })
    const reloaded = new SettingsStore(path)
    expect(await reloaded.get()).toMatchObject({ recentDirectory: directory, concurrency: 4 })
    expect(JSON.parse(await readFile(path, 'utf8')).version).toBe(1)
  })

  it('backs up corrupt JSON and recovers defaults', async () => {
    const path = join(directory, 'settings.json')
    await writeFile(path, '{not json')
    const store = new SettingsStore(path, () => 12345)
    expect(await store.get()).toMatchObject({ concurrency: 3, recentDirectory: null })
    expect(await readdir(directory)).toContain('settings.json.corrupt-12345.bak')
  })

  it('rejects out-of-range settings at the shared schema boundary', async () => {
    const store = new SettingsStore(join(directory, 'settings.json'))
    await expect(store.update({ concurrency: 99 })).rejects.toThrow()
    await expect(store.update({ themeLocation: { label: '无效', latitude: 95, longitude: 0 } })).rejects.toThrow()
  })

  it('persists a validated solar theme location and restores it', async () => {
    const path = join(directory, 'settings.json')
    const store = new SettingsStore(path)
    const location = { label: '乌鲁木齐', latitude: 43.8256, longitude: 87.6168 }
    expect(await store.update({ themeLocation: location })).toMatchObject({ themeLocation: location })
    expect(await new SettingsStore(path).get()).toMatchObject({ themeLocation: location })
  })

  it('uses the faster production download defaults while keeping bounded retries', () => {
    expect(DEFAULT_DOWNLOAD_PARAMS).toMatchObject({ concurrency: 3, minIntervalMs: 600, maxRetries: 2 })
  })
})

class FakeEncryption implements EncryptionPort {
  available = true
  encryptString(plainText: string): Buffer { return Buffer.from(`sealed:${plainText}`, 'utf8') }
  decryptString(encrypted: Buffer): string {
    const value = encrypted.toString('utf8')
    if (!value.startsWith('sealed:')) throw new Error('wrong key')
    return value.slice(7)
  }
  isAvailable(): boolean { return this.available }
}

const cookie = (overrides: Partial<PersistedCookie> = {}): PersistedCookie => ({
  name: 'dbcl2', value: 'private-auth-value', domain: '.douban.com', path: '/', secure: true, httpOnly: true, sameSite: 'lax', ...overrides
})

describe('SessionStore and cookie filtering', () => {
  it('keeps only unexpired Douban download cookies and deduplicates them', () => {
    const filtered = filterCookiesForDouban([
      cookie(),
      cookie({ value: 'duplicate' }),
      cookie({ name: 'foreign', domain: '.example.com' }),
      cookie({ name: 'accounts-only', path: '/accounts' }),
      cookie({ name: 'expired', expirationDate: 99 })
    ], 100)
    expect(filtered.map((item) => item.name)).toEqual(['dbcl2'])
    expect(filtered[0].value).toBe('private-auth-value')
  })

  it('encrypts before writing and restores cookies without plaintext on disk', async () => {
    const path = join(directory, 'session.enc')
    const encryption = new FakeEncryption()
    const store = new SessionStore(path, encryption)
    expect(await store.save([cookie(), cookie({ name: 'bid', value: 'anonymous', domain: 'movie.douban.com' })])).toBe(true)
    const disk = await readFile(path, 'utf8')
    expect(disk).not.toContain('private-auth-value')
    expect(disk).not.toContain('dbcl2')
    const loaded = await store.load()
    expect(loaded?.find((item) => item.name === 'dbcl2')?.value).toBe('private-auth-value')
  })

  it('never writes plaintext when OS encryption is unavailable', async () => {
    const path = join(directory, 'session.enc')
    const encryption = new FakeEncryption()
    encryption.available = false
    const store = new SessionStore(path, encryption)
    expect(await store.save([cookie()])).toBe(false)
    await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a tampered envelope and clearing removes the encrypted file', async () => {
    const path = join(directory, 'session.enc')
    const store = new SessionStore(path, new FakeEncryption())
    await store.save([cookie()])
    const envelope = JSON.parse(await readFile(path, 'utf8'))
    envelope.data = `${envelope.data.slice(0, -4)}AAAA`
    await writeFile(path, JSON.stringify(envelope))
    expect(await store.load()).toBeNull()
    await store.clear()
    await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('SafeLogger', () => {
  it('records operational metadata and drops sensitive or unapproved fields', async () => {
    const path = join(directory, 'logs', 'app.log')
    const logger = new SafeLogger(path, 1024 * 1024, () => new Date('2026-01-02T03:04:05.000Z'))
    logger.info('download.attempt', { code: 'NETWORK_ERROR', attempt: 2, cookie: 'secret', url: 'https://secret/?token=x', path: directory, message: 'private' })
    logger.warn('bad event with spaces', { total: 3, failure: 2 })
    await logger.flush()
    const text = await readFile(path, 'utf8')
    expect(text).toContain('"event":"download.attempt"')
    expect(text).toContain('"attempt":2')
    expect(text).toContain('"event":"invalid_event"')
    expect(text).not.toContain('secret')
    expect(text).not.toContain('token')
    expect(text).not.toContain(directory.replace(/\\/g, '\\\\'))
    expect(text).not.toContain('private')
  })
})
