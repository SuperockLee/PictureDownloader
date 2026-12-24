import { AppError } from '../../shared/errors'

export interface NormalizedMovieInput {
  id: string
  canonicalUrl: string
}

function canonicalId(raw: string): string {
  if (!/^\d{1,20}$/.test(raw)) throw new AppError('INVALID_INPUT')
  let value: bigint
  try {
    value = BigInt(raw)
  } catch {
    throw new AppError('INVALID_INPUT')
  }
  if (value <= 0n) throw new AppError('INVALID_INPUT')
  return value.toString()
}

/** Accepts only a numeric Douban movie ID or a movie.douban.com subject URL. */
export function normalizeMovieInput(input: string): NormalizedMovieInput {
  const value = input.trim()
  if (!value || value.length > 2048) throw new AppError('INVALID_INPUT')

  if (/^\d+$/.test(value)) {
    const id = canonicalId(value)
    return { id, canonicalUrl: `https://movie.douban.com/subject/${id}/` }
  }

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new AppError('INVALID_INPUT')
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new AppError('INVALID_INPUT')
  if (url.hostname.toLowerCase() !== 'movie.douban.com') throw new AppError('INVALID_INPUT')
  if (url.username || url.password || url.port) throw new AppError('INVALID_INPUT')

  const match = /^\/subject\/(\d+)(?:\/.*)?$/.exec(url.pathname)
  if (!match) throw new AppError('INVALID_INPUT')
  const id = canonicalId(match[1])
  // Query and hash are deliberately discarded: only the canonical subject is fetched.
  return { id, canonicalUrl: `https://movie.douban.com/subject/${id}/` }
}
