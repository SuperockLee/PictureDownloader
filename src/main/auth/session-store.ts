import { createHash } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { z } from 'zod'
import { atomicWriteFile } from '../filesystem/atomic-write'

export interface PersistedCookie {
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
  expirationDate?: number
}

export interface EncryptionPort {
  isAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

const CookieSchema = z
  .object({
    name: z.string().min(1).max(1024),
    value: z.string().max(65536),
    domain: z.string().min(1).max(512),
    path: z.string().min(1).max(2048),
    secure: z.boolean(),
    httpOnly: z.boolean(),
    sameSite: z.enum(['unspecified', 'no_restriction', 'lax', 'strict']).optional(),
    expirationDate: z.number().finite().optional()
  })
  .strict()

const PayloadSchema = z
  .object({ version: z.literal(1), savedAt: z.number().int(), cookies: z.array(CookieSchema).max(2000) })
  .strict()

const EnvelopeSchema = z
  .object({
    version: z.literal(1),
    checksum: z.string().regex(/^[a-f0-9]{64}$/),
    data: z.string().min(1)
  })
  .strict()

export interface CookieFilterOptions {
  domainSuffixes?: string[]
  allowedPaths?: string[]
}

function domainMatches(domain: string, suffix: string): boolean {
  const normalizedDomain = domain.replace(/^\./, '').toLowerCase()
  const normalizedSuffix = suffix.replace(/^\./, '').toLowerCase()
  return normalizedDomain === normalizedSuffix || normalizedDomain.endsWith(`.${normalizedSuffix}`)
}

function pathAllowed(cookiePath: string, allowedPaths: string[]): boolean {
  return allowedPaths.some((prefix) => {
    if (prefix === '/') return cookiePath === '/'
    return cookiePath === prefix || cookiePath.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)
  })
}

export function filterCookiesForDouban(
  cookies: PersistedCookie[],
  nowSeconds: number,
  options: CookieFilterOptions = {}
): PersistedCookie[] {
  const suffixes = options.domainSuffixes ?? ['douban.com']
  const allowedPaths = options.allowedPaths ?? ['/', '/subject', '/photos']
  const seen = new Set<string>()
  const result: PersistedCookie[] = []
  for (const cookie of cookies) {
    if (!cookie.name || cookie.value.length > 65536) continue
    if (cookie.expirationDate !== undefined && cookie.expirationDate <= nowSeconds) continue
    if (!suffixes.some((suffix) => domainMatches(cookie.domain, suffix))) continue
    if (!pathAllowed(cookie.path, allowedPaths)) continue
    const key = `${cookie.name}\0${cookie.domain.toLowerCase()}\0${cookie.path}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain.toLowerCase(),
      path: cookie.path,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
      ...(cookie.expirationDate !== undefined ? { expirationDate: cookie.expirationDate } : {})
    })
  }
  return result
}

export class SessionStore {
  constructor(
    private readonly filePath: string,
    private readonly encryption: EncryptionPort,
    private readonly now: () => number = Date.now,
    private readonly filter: CookieFilterOptions = {}
  ) {}

  async save(cookies: PersistedCookie[]): Promise<boolean> {
    if (!this.encryption.isAvailable()) return false
    const filtered = filterCookiesForDouban(cookies, Math.floor(this.now() / 1000), this.filter)
    if (!filtered.length) {
      await this.clear()
      return true
    }
    try {
      const payload = JSON.stringify({ version: 1, savedAt: this.now(), cookies: filtered } satisfies z.infer<typeof PayloadSchema>)
      const encrypted = this.encryption.encryptString(payload)
      const data = encrypted.toString('base64')
      const checksum = createHash('sha256').update(data).digest('hex')
      const envelope = JSON.stringify({ version: 1, checksum, data } satisfies z.infer<typeof EnvelopeSchema>)
      await atomicWriteFile(this.filePath, envelope)
      return true
    } catch {
      return false
    }
  }

  async load(): Promise<PersistedCookie[] | null> {
    if (!this.encryption.isAvailable()) return null
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const envelope = EnvelopeSchema.parse(JSON.parse(raw))
      const checksum = createHash('sha256').update(envelope.data).digest('hex')
      if (checksum !== envelope.checksum) return null
      const payload = PayloadSchema.parse(JSON.parse(this.encryption.decryptString(Buffer.from(envelope.data, 'base64'))))
      return filterCookiesForDouban(payload.cookies, Math.floor(this.now() / 1000), this.filter)
    } catch {
      return null
    }
  }

  async clear(): Promise<void> {
    await rm(this.filePath, { force: true })
  }
}
