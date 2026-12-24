import { AppError } from '../../shared/errors'

export interface NormalizedAlbumInput {
  id: string
  canonicalUrl: string
}

export function normalizeAlbumInput(input: string): NormalizedAlbumInput | null {
  const value = input.trim()
  if (!value || value.length > 2048) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.port) return null
  const host = url.hostname.toLowerCase()
  if (host !== 'www.douban.com' && host !== 'douban.com' && host !== 'm.douban.com') return null
  const match = /^\/photos\/album\/(\d+)(?:\/.*)?$/.exec(url.pathname)
  if (!match) return null
  const id = BigInt(match[1])
  if (id <= 0n) throw new AppError('INVALID_INPUT', '请输入有效的豆瓣相册链接。')
  const canonicalId = id.toString()
  return { id: canonicalId, canonicalUrl: `https://www.douban.com/photos/album/${canonicalId}/` }
}
