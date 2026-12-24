import { z } from 'zod'
import { AppError } from '../../shared/errors'
import { SearchCandidateSchema, type SearchCandidate } from '../../shared/models'
import type { RuntimeConfig } from '../app/runtime-config'
import type { AdaptiveRequestGate } from '../network/adaptive-request-gate'
import type { NetworkClient } from '../network/types'

const RawCandidateSchema = z
  .object({
    id: z.union([z.string().min(1), z.number().int().positive()]),
    title: z.string().min(1),
    sub_title: z.string().nullable().optional(),
    year: z.union([z.string(), z.number().int()]).nullable().optional(),
    img: z.string().nullable().optional(),
    url: z.string().optional(),
    type: z.string()
  })
  .passthrough()

const RawResultsSchema = z.array(RawCandidateSchema)

export interface SearchPreviewMedia {
  previewId: string
  thumbnailUrl: string
}

export interface SearchServiceResult {
  candidates: SearchCandidate[]
  previews: SearchPreviewMedia[]
}

function hostMatches(hostname: string, suffixes: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return suffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix.replace(/^\./, '')}`))
}

export class SearchService {
  constructor(
    private readonly network: NetworkClient,
    private readonly config: RuntimeConfig,
    private readonly requestGate: AdaptiveRequestGate | null = null
  ) {}

  async search(rawQuery: string): Promise<SearchServiceResult> {
    const query = rawQuery.trim().replace(/\s+/g, ' ')
    if ([...query.replace(/\s/g, '')].length < 2) {
      throw new AppError('INVALID_INPUT', '请输入至少 2 个字符的电影名或人名。')
    }
    const base = this.config.searchOrigin ?? 'https://movie.douban.com'
    const url = new URL('/j/subject_suggest', base)
    url.searchParams.set('q', query)
    const signal = AbortSignal.timeout(12_000)
    const load = async (): Promise<Response> => {
      const response = await this.network.fetch(url.toString(), {
        signal,
        headers: {
          accept: 'application/json',
          'accept-language': 'zh-CN,zh;q=0.9',
          referer: `${new URL(base).origin}/`,
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
        }
      })
      if (!response.ok) this.requestGate?.noteThrottle(response.status, undefined)
      return response
    }
    let response: Response
    try {
      response = this.requestGate ? await this.requestGate.run(signal, load) : await load()
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      throw new AppError(timedOut ? 'NETWORK_TIMEOUT' : 'NETWORK_ERROR', undefined, { cause: error })
    }
    if (response.status === 403 || response.status === 418 || response.status === 429) {
      await response.body?.cancel().catch(() => undefined)
      throw new AppError('ACCESS_RESTRICTED', '豆瓣搜索暂时限制了访问，请稍后重试。')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new AppError('NETWORK_ERROR', '豆瓣搜索暂时不可用，请稍后重试。', { context: { status: response.status } })
    }
    const text = await response.text()
    if (text.length > 512 * 1024) throw new AppError('PARSE_FAILED', '豆瓣搜索结果过大，无法安全解析。')
    let parsed: z.infer<typeof RawResultsSchema>
    try {
      parsed = RawResultsSchema.parse(JSON.parse(text) as unknown)
    } catch (error) {
      throw new AppError('PARSE_FAILED', undefined, { cause: error })
    }
    const candidates: SearchCandidate[] = []
    const previews: SearchPreviewMedia[] = []
    const seen = new Set<string>()
    for (const raw of parsed) {
      if (raw.type !== 'movie' && raw.type !== 'celebrity') continue
      const id = String(raw.id)
      const type = raw.type === 'movie' ? 'movie' : 'person'
      const key = `${type}:${id}`
      if (seen.has(key)) continue
      seen.add(key)
      const previewId = `search-${type}-${id}`
      const candidate = SearchCandidateSchema.parse({
        id,
        type,
        title: raw.title.replace(/\s+/g, ' ').trim(),
        subtitle: raw.sub_title?.trim() || null,
        year: raw.year === null || raw.year === undefined || String(raw.year).trim() === '' ? null : String(raw.year).trim(),
        reference: type === 'movie' ? `https://movie.douban.com/subject/${id}/` : `https://movie.douban.com/celebrity/${id}/`,
        previewId
      })
      candidates.push(candidate)
      if (raw.img && this.imageAllowed(raw.img)) previews.push({ previewId, thumbnailUrl: raw.img })
      if (candidates.length >= 30) break
    }
    return { candidates, previews }
  }

  private imageAllowed(raw: string): boolean {
    try {
      const url = new URL(raw)
      if (!this.config.testMode && url.protocol !== 'https:') return false
      if (this.config.testMode && url.protocol !== 'https:' && url.protocol !== 'http:') return false
      return hostMatches(url.hostname, this.config.allowedImageSuffixes)
    } catch {
      return false
    }
  }
}
