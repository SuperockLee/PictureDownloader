import { AppError } from '../../shared/errors'

export interface NormalizedPersonInput {
  id: string
  kind: 'celebrity' | 'personage'
  canonicalUrl: string
}

function canonicalId(raw: string): string {
  if (!/^\d{1,20}$/.test(raw)) throw new AppError('INVALID_INPUT')
  const value = BigInt(raw)
  if (value <= 0n) throw new AppError('INVALID_INPUT')
  return value.toString()
}

/** Accepts a Douban celebrity/person ID or a legacy/mobile celebrity detail URL. */
export function normalizePersonInput(input: string): NormalizedPersonInput {
  const value = input.trim()
  if (!value || value.length > 2048) throw new AppError('INVALID_INPUT')
  if (/^\d+$/.test(value)) {
    const id = canonicalId(value)
    return { id, kind: 'celebrity', canonicalUrl: `https://movie.douban.com/celebrity/${id}/` }
  }

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new AppError('INVALID_INPUT')
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.port) {
    throw new AppError('INVALID_INPUT')
  }
  const host = url.hostname.toLowerCase()
  let match: RegExpExecArray | null = null
  if (host === 'movie.douban.com') match = /^\/celebrity\/(\d+)(?:\/.*)?$/.exec(url.pathname)
  if (host === 'm.douban.com') match = /^\/movie\/celebrity\/(\d+)(?:\/.*)?$/.exec(url.pathname)
  if (host === 'm.douban.com' || host === 'www.douban.com' || host === 'douban.com') {
    const personageMatch = /^\/personage\/(\d+)(?:\/.*)?$/.exec(url.pathname)
    if (personageMatch) {
      const id = canonicalId(personageMatch[1])
      return { id, kind: 'personage', canonicalUrl: `https://www.douban.com/personage/${id}/` }
    }
  }
  if (!match) throw new AppError('INVALID_INPUT')
  const id = canonicalId(match[1])
  return { id, kind: 'celebrity', canonicalUrl: `https://movie.douban.com/celebrity/${id}/` }
}
