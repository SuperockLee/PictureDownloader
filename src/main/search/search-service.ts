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

const SubjectSearchSchema = z
  .object({
    subjects: z
      .object({
        items: z
          .array(
            z
              .object({
                layout: z.string().nullable().optional(),
                target_type: z.string().nullable().optional(),
                target: z
                  .object({
                    id: z.union([z.string().min(1), z.number().int().positive()]),
                    title: z.string().min(1),
                    year: z.union([z.string(), z.number().int()]).nullable().optional(),
                    card_subtitle: z.string().nullable().optional(),
                    cover_url: z.string().nullable().optional()
                  })
                  .passthrough()
              })
              .passthrough()
          )
          .default([])
      })
      .passthrough()
  })
  .passthrough()

const SubjectSearchPageSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            id: z.union([z.string().min(1), z.number().int().positive()]),
            title: z.string().min(1),
            url: z.string().nullable().optional(),
            cover_url: z.string().nullable().optional(),
            abstract: z.string().nullable().optional()
          })
          .passthrough()
      )
      .default([])
  })
  .passthrough()

const PersonSearchSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            target: z
              .object({
                id: z.union([z.string().min(1), z.number().int().positive()]),
                title: z.string().min(1),
                latin_title: z.string().nullable().optional(),
                subtype: z.string().nullable().optional(),
                url: z.string().nullable().optional(),
                cover: z
                  .object({
                    large: z.object({ url: z.string().min(1) }).nullable().optional(),
                    normal: z.object({ url: z.string().min(1) }).nullable().optional()
                  })
                  .nullable()
                  .optional()
              })
              .passthrough()
          })
          .passthrough()
      )
      .optional()
      .default([])
  })
  .passthrough()

const PERSON_SEARCH_ROOT = 'https://m.douban.com/rexxar/api/v2/search/personage'
const SUBJECT_SEARCH_ROOT = 'https://m.douban.com/rexxar/api/v2/search/subjects'
const SUBJECT_PAGE_SEARCH_ROOT = 'https://search.douban.com/movie/subject_search'
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.40'

export interface SearchPreviewMedia {
  previewId: string
  thumbnailUrl: string
}

export interface SearchServiceResult {
  candidates: SearchCandidate[]
  previews: SearchPreviewMedia[]
}

function extractAssignedJson(html: string, marker: string): unknown | null {
  const markerIndex = html.indexOf(marker)
  if (markerIndex < 0) return null
  const start = html.indexOf('{', markerIndex + marker.length)
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < html.length; index += 1) {
    const character = html[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') {
      inString = true
    } else if (character === '{') {
      depth += 1
    } else if (character === '}') {
      depth -= 1
      if (depth === 0) {
        const json = html.slice(start, index + 1)
        return JSON.parse(json) as unknown
      }
    }
  }
  return null
}

function canonicalCandidate(raw: z.infer<typeof RawCandidateSchema>): { type: 'movie' | 'person'; id: string; reference: string } | null {
  if (raw.url) {
    try {
      const url = new URL(raw.url)
      if (!url.username && !url.password && !url.port && (url.protocol === 'https:' || url.protocol === 'http:')) {
        const host = url.hostname.toLowerCase()
        let match: RegExpExecArray | null = null
        if (host === 'movie.douban.com') {
          match = /^\/subject\/(\d+)(?:\/|$)/.exec(url.pathname)
          if (match && BigInt(match[1]) > 0n) return { type: 'movie', id: BigInt(match[1]).toString(), reference: `https://movie.douban.com/subject/${BigInt(match[1])}/` }
          match = /^\/celebrity\/(\d+)(?:\/|$)/.exec(url.pathname)
          if (match && BigInt(match[1]) > 0n) return { type: 'person', id: BigInt(match[1]).toString(), reference: `https://movie.douban.com/celebrity/${BigInt(match[1])}/` }
        }
        if (host === 'www.douban.com' || host === 'douban.com' || host === 'm.douban.com') {
          match = /^\/personage\/(\d+)(?:\/|$)/.exec(url.pathname)
          if (match && BigInt(match[1]) > 0n) return { type: 'person', id: BigInt(match[1]).toString(), reference: `https://www.douban.com/personage/${BigInt(match[1])}/` }
        }
      }
    } catch {
      // Fall back to type + ID only for recognized entity types below.
    }
  }
  const id = String(raw.id)
  if (!/^\d+$/.test(id) || BigInt(id) <= 0n) return null
  const canonicalId = BigInt(id).toString()
  if (raw.type === 'movie') return { type: 'movie', id: canonicalId, reference: `https://movie.douban.com/subject/${canonicalId}/` }
  if (raw.type === 'celebrity' || raw.type === 'person' || raw.type === 'personage') {
    return { type: 'person', id: canonicalId, reference: raw.type === 'celebrity' ? `https://movie.douban.com/celebrity/${canonicalId}/` : `https://www.douban.com/personage/${canonicalId}/` }
  }
  return null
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
    const candidates: SearchCandidate[] = []
    const previews: SearchPreviewMedia[] = []
    const seen = new Set<string>()
    const merge = (result: SearchServiceResult): void => {
      const knownPreviews = new Set(previews.map((preview) => preview.previewId))
      for (const candidate of result.candidates) {
        const key = `${candidate.type}:${candidate.id}`
        if (seen.has(key) || candidates.length >= 30) continue
        seen.add(key)
        candidates.push(candidate)
      }
      for (const preview of result.previews) {
        if (knownPreviews.has(preview.previewId)) continue
        knownPreviews.add(preview.previewId)
        previews.push(preview)
      }
    }

    let searchError: unknown
    try {
      merge(await this.searchSubjectPage(query))
    } catch (error) {
      // A rate-limit response already put the shared gate into cooldown; do not send another
      // search request that would only deepen the restriction.
      if (error instanceof AppError && error.code === 'ACCESS_RESTRICTED') throw error
      searchError = error
    }
    if (candidates.length === 0) {
      try {
        merge(await this.searchSubjects(query))
      } catch (error) {
        if (error instanceof AppError && error.code === 'ACCESS_RESTRICTED') throw error
        if (!searchError) searchError = error
      }
    }
    if (candidates.length === 0) {
      try {
        merge(await this.searchSuggestions(query))
      } catch (error) {
        if (error instanceof AppError && error.code === 'ACCESS_RESTRICTED') throw error
        if (!searchError) searchError = error
      }
    }

    let people: SearchServiceResult = { candidates: [], previews: [] }
    try {
      people = await this.searchPeople(query)
    } catch (error) {
      // Primary search results are already usable; supplemental people search may be
      // unavailable independently. Only fail when no source produced a candidate.
      if (candidates.length === 0 && error instanceof AppError) throw error
    }
    const existingPeople = new Set(candidates.filter((candidate) => candidate.type === 'person').map((candidate) => `${candidate.title.toLowerCase()}|${(candidate.subtitle ?? '').toLowerCase()}`))
    for (const candidate of people.candidates) {
      const label = `${candidate.title.toLowerCase()}|${(candidate.subtitle ?? '').toLowerCase()}`
      if (existingPeople.has(label)) continue
      existingPeople.add(label)
      candidates.push(candidate)
    }
    const knownPreviews = new Set(previews.map((preview) => preview.previewId))
    for (const preview of people.previews) if (!knownPreviews.has(preview.previewId)) previews.push(preview)
    if (candidates.length === 0 && searchError instanceof AppError) throw searchError
    return { candidates, previews }
  }

  /** Uses the same server-rendered Douban movie search page as the website, including login-only results. */
  private async searchSubjectPage(query: string): Promise<SearchServiceResult> {
    const root = this.config.subjectPageSearchOrigin ?? SUBJECT_PAGE_SEARCH_ROOT
    const url = new URL(root)
    url.searchParams.set('search_text', query)
    url.searchParams.set('cat', '1002')
    const signal = AbortSignal.timeout(15_000)
    const load = async (): Promise<Response> => {
      const response = await this.network.fetch(url.toString(), {
        signal,
        headers: {
          accept: 'text/html,application/xhtml+xml',
          'accept-language': 'zh-CN,zh;q=0.9',
          referer: `${url.origin}/`,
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
    const html = await response.text()
    if (html.length > 2 * 1024 * 1024) throw new AppError('PARSE_FAILED', '豆瓣搜索页面过大，无法安全解析。')
    let parsed: z.infer<typeof SubjectSearchPageSchema>
    try {
      const data = extractAssignedJson(html, 'window.__DATA__')
      parsed = SubjectSearchPageSchema.parse(data)
    } catch (error) {
      throw new AppError('PARSE_FAILED', undefined, { cause: error })
    }
    const candidates: SearchCandidate[] = []
    const previews: SearchPreviewMedia[] = []
    const seen = new Set<string>()
    for (const item of parsed.items) {
      const id = String(item.id)
      if (!/^\d+$/.test(id) || BigInt(id) <= 0n) continue
      const canonicalId = BigInt(id).toString()
      if (seen.has(canonicalId)) continue
      const rawTitle = item.title.replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\s+/g, ' ').trim()
      const yearMatch = /\s*\((\d{4})\)\s*$/.exec(rawTitle)
      const title = rawTitle.slice(0, yearMatch?.index ?? rawTitle.length).trim()
      if (!title) continue
      seen.add(canonicalId)
      const previewId = `search-movie-${canonicalId}`
      candidates.push(SearchCandidateSchema.parse({
        id: canonicalId,
        type: 'movie',
        title,
        subtitle: item.abstract ? Array.from(item.abstract.replace(/\s+/g, ' ').trim()).slice(0, 512).join('') || null : null,
        year: yearMatch?.[1] ?? null,
        reference: `https://movie.douban.com/subject/${canonicalId}/`,
        previewId
      }))
      if (item.cover_url && this.imageAllowed(item.cover_url)) previews.push({ previewId, thumbnailUrl: item.cover_url })
      if (candidates.length >= 30) break
    }
    return { candidates, previews }
  }

  private async searchSuggestions(query: string): Promise<SearchServiceResult> {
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
      const mapped = canonicalCandidate(raw)
      if (!mapped) continue
      const { id, type, reference } = mapped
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
        reference,
        previewId
      })
      candidates.push(candidate)
      if (raw.img && this.imageAllowed(raw.img)) previews.push({ previewId, thumbnailUrl: raw.img })
      if (candidates.length >= 30) break
    }
    return { candidates, previews }
  }

  /**
   * Douban's current web search uses this subject endpoint with the isolated login session. The
   * older suggest endpoint remains a fallback for legacy titles and public autocomplete results.
   */
  private async searchSubjects(query: string): Promise<SearchServiceResult> {
    const root = this.config.subjectSearchOrigin ?? SUBJECT_SEARCH_ROOT
    const url = new URL(root)
    url.searchParams.set('q', query)
    url.searchParams.set('type', 'movie')
    url.searchParams.set('loc_id', '')
    url.searchParams.set('start', '0')
    url.searchParams.set('count', '20')
    url.searchParams.set('sort', 'relevance')
    const signal = AbortSignal.timeout(12_000)
    const load = async (): Promise<Response> => {
      const response = await this.network.fetch(url.toString(), {
        signal,
        headers: {
          accept: 'application/json',
          'accept-language': 'zh-CN,zh;q=0.9',
          // Electron rejects a cross-origin manual Referer before sending; m.douban.com accepts
          // its own search page as the same-origin referrer.
          referer: `${url.origin}/search/`,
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
    if (text.length > 1024 * 1024) throw new AppError('PARSE_FAILED', '豆瓣搜索结果过大，无法安全解析。')
    let parsed: z.infer<typeof SubjectSearchSchema>
    try {
      parsed = SubjectSearchSchema.parse(JSON.parse(text) as unknown)
    } catch (error) {
      throw new AppError('PARSE_FAILED', undefined, { cause: error })
    }
    const candidates: SearchCandidate[] = []
    const previews: SearchPreviewMedia[] = []
    const seen = new Set<string>()
    for (const item of parsed.subjects.items) {
      if (item.layout !== 'subject' || (item.target_type !== 'movie' && item.target_type !== 'tv')) continue
      const id = String(item.target.id)
      if (!/^\d+$/.test(id) || BigInt(id) <= 0n || seen.has(id)) continue
      const canonicalId = BigInt(id).toString()
      seen.add(canonicalId)
      const previewId = `search-movie-${canonicalId}`
      candidates.push(SearchCandidateSchema.parse({
        id: canonicalId,
        type: 'movie',
        title: item.target.title.replace(/\s+/g, ' ').trim(),
        subtitle: item.target.card_subtitle?.replace(/\s+/g, ' ').trim() || null,
        year: item.target.year === null || item.target.year === undefined || String(item.target.year).trim() === '' ? null : String(item.target.year).trim(),
        reference: `https://movie.douban.com/subject/${canonicalId}/`,
        previewId
      }))
      if (item.target.cover_url && this.imageAllowed(item.target.cover_url)) {
        previews.push({ previewId, thumbnailUrl: item.target.cover_url })
      }
      if (candidates.length >= 30) break
    }
    return { candidates, previews }
  }

  private async searchPeople(query: string): Promise<SearchServiceResult> {
    const root = this.config.personSearchOrigin ?? PERSON_SEARCH_ROOT
    const url = new URL(root)
    url.searchParams.set('q', query)
    url.searchParams.set('start', '0')
    url.searchParams.set('count', '10')
    const signal = AbortSignal.timeout(12_000)
    const load = async (): Promise<Response> => {
      const response = await this.network.fetch(url.toString(), {
        signal,
        headers: { accept: 'application/json', origin: url.origin, referer: `${url.origin}/search/`, 'user-agent': MOBILE_UA }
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
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new AppError(response.status === 403 || response.status === 418 || response.status === 429 ? 'ACCESS_RESTRICTED' : 'NETWORK_ERROR')
    }
    let parsed: z.infer<typeof PersonSearchSchema>
    try {
      parsed = PersonSearchSchema.parse(JSON.parse(await response.text()) as unknown)
    } catch (error) {
      throw new AppError('PARSE_FAILED', undefined, { cause: error })
    }
    const candidates: SearchCandidate[] = []
    const previews: SearchPreviewMedia[] = []
    const seen = new Set<string>()
    for (const item of parsed.items) {
      const target = item.target
      if (target.subtype && target.subtype !== 'person') continue
      const id = String(target.id)
      if (!/^\d+$/.test(id) || seen.has(id)) continue
      seen.add(id)
      const previewId = `search-person-${id}`
      candidates.push(SearchCandidateSchema.parse({
        id,
        type: 'person',
        title: target.title.replace(/\s+/g, ' ').trim(),
        subtitle: target.latin_title?.trim() || null,
        year: null,
        reference: `https://www.douban.com/personage/${id}/`,
        previewId
      }))
      const cover = target.cover?.normal?.url || target.cover?.large?.url
      if (cover && this.imageAllowed(cover)) previews.push({ previewId, thumbnailUrl: this.canonicalPreviewUrl(cover) })
    }
    return { candidates, previews }
  }

  private canonicalPreviewUrl(raw: string): string {
    try {
      const url = new URL(raw)
      if (/^img\d+\.doubanio\.com$/i.test(url.hostname)) url.hostname = 'img1.doubanio.com'
      return url.toString()
    } catch { return raw }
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
