import { z } from 'zod'
import { AppError } from '../../shared/errors'
import { ThemeLocationSchema, type ThemeLocation } from '../../shared/models'
import type { NetworkClient } from '../network/types'

const MAX_RESPONSE_BYTES = 64 * 1024
const DEFAULT_TIMEOUT_MS = 8_000

interface LocationCandidate {
  city: string | null
  latitude: number
  longitude: number
}

export interface LocationEndpoint {
  url: string
  parse(payload: unknown): LocationCandidate | null
}

export interface LocationServiceOptions {
  endpoints?: readonly LocationEndpoint[]
  timeoutMs?: number
}

const IpWhoPayloadSchema = z.object({
  success: z.literal(true),
  city: z.string().nullish(),
  region: z.string().nullish(),
  country: z.string().nullish(),
  latitude: z.union([z.number(), z.string()]).nullish(),
  longitude: z.union([z.number(), z.string()]).nullish()
})

const IpInfoPayloadSchema = z.object({
  city: z.string().nullish(),
  region: z.string().nullish(),
  country: z.string().nullish(),
  loc: z.string()
})

// Some IP databases localize Chinese city names to traditional characters or English.
const CITY_NAME_ALIASES: Readonly<Record<string, string>> = {
  beijing: '北京', shanghai: '上海', guangzhou: '广州', shenzhen: '深圳', chengdu: '成都', chongqing: '重庆',
  hangzhou: '杭州', wuhan: '武汉', "xi'an": '西安', xian: '西安', nanjing: '南京', tianjin: '天津', suzhou: '苏州',
  qingdao: '青岛', xiamen: '厦门', kunming: '昆明', guiyang: '贵阳', nanning: '南宁', liuzhou: '柳州', guilin: '桂林',
  beihai: '北海', qinzhou: '钦州', haikou: '海口', sanya: '三亚',
  changsha: '长沙', zhengzhou: '郑州', jinan: '济南', shenyang: '沈阳', dalian: '大连', harbin: '哈尔滨',
  changchun: '长春', shijiazhuang: '石家庄', taiyuan: '太原', hefei: '合肥', fuzhou: '福州', nanchang: '南昌',
  lanzhou: '兰州', xining: '西宁', yinchuan: '银川', urumqi: '乌鲁木齐', lhasa: '拉萨', hohhot: '呼和浩特',
  'hong kong': '香港', macau: '澳门', macao: '澳门', taipei: '台北', tokyo: '东京', seoul: '首尔',
  singapore: '新加坡', london: '伦敦', paris: '巴黎', 'new york': '纽约', 'los angeles': '洛杉矶', sydney: '悉尼',
  南寧: '南宁', 廣州: '广州', 重慶: '重庆', 武漢: '武汉', 蘇州: '苏州', 青島: '青岛', 廈門: '厦门', 貴陽: '贵阳',
  三亞: '三亚', 長沙: '长沙', 鄭州: '郑州', 濟南: '济南', 瀋陽: '沈阳', 大連: '大连', 哈爾濱: '哈尔滨',
  長春: '长春', 石家莊: '石家庄', 蘭州: '兰州', 西寧: '西宁', 銀川: '银川', 烏魯木齊: '乌鲁木齐', 拉薩: '拉萨',
  澳門: '澳门', 臺北: '台北', 東京: '东京', 首爾: '首尔', 倫敦: '伦敦', 紐約: '纽约', 洛杉磯: '洛杉矶'
}

function finiteNumber(value: number | string | null | undefined): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && value.trim()) return Number(value)
  return Number.NaN
}

function cleanPlaceName(value: string | null | undefined): string | null {
  if (!value) return null
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned ? Array.from(cleaned).slice(0, 32).join('') : null
}

function localizedCityName(city: string | null): string | null {
  if (!city) return null
  const withoutSuffix = city.replace(/市$/u, '')
  return CITY_NAME_ALIASES[withoutSuffix] ?? CITY_NAME_ALIASES[withoutSuffix.toLowerCase()] ?? city
}

function candidate(city: string | null | undefined, latitude: unknown, longitude: unknown): LocationCandidate | null {
  const lat = typeof latitude === 'number' ? latitude : Number.NaN
  const lon = typeof longitude === 'number' ? longitude : Number.NaN
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  return { city: cleanPlaceName(city), latitude: lat, longitude: lon }
}

export function parseIpWhoPayload(payload: unknown): LocationCandidate | null {
  const parsed = IpWhoPayloadSchema.safeParse(payload)
  if (!parsed.success) return null
  return candidate(
    parsed.data.city ?? parsed.data.region ?? parsed.data.country,
    finiteNumber(parsed.data.latitude),
    finiteNumber(parsed.data.longitude)
  )
}

export function parseIpInfoPayload(payload: unknown): LocationCandidate | null {
  const parsed = IpInfoPayloadSchema.safeParse(payload)
  if (!parsed.success) return null
  const parts = parsed.data.loc.split(',')
  if (parts.length !== 2) return null
  return candidate(
    parsed.data.city ?? parsed.data.region ?? parsed.data.country,
    finiteNumber(parts[0]),
    finiteNumber(parts[1])
  )
}

export const PUBLIC_LOCATION_ENDPOINTS: readonly LocationEndpoint[] = [
  {
    // HTTPS and a fixed field list: the public IP is never returned to the renderer or written to disk.
    url: 'https://ipwho.is/?lang=zh-CN&fields=success,city,region,country,latitude,longitude',
    parse: parseIpWhoPayload
  },
  {
    url: 'https://ipinfo.io/json',
    parse: parseIpInfoPayload
  }
]

function toThemeLocation(location: LocationCandidate): ThemeLocation {
  const city = localizedCityName(location.city)
  const label = city
    ? `${city}（自动定位）`
    : `自动定位（${location.latitude.toFixed(2)}, ${location.longitude.toFixed(2)}）`
  return ThemeLocationSchema.parse({
    label: Array.from(label).slice(0, 64).join(''),
    latitude: location.latitude,
    longitude: location.longitude
  })
}

async function readLimitedText(response: Response): Promise<string | null> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const next = await reader.read()
    if (next.done) break
    total += next.value.byteLength
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(next.value)
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8').decode(combined)
}

export class LocationService {
  private readonly endpoints: readonly LocationEndpoint[]
  private readonly timeoutMs: number

  constructor(
    private readonly network: NetworkClient,
    options: LocationServiceOptions = {}
  ) {
    this.endpoints = options.endpoints ?? PUBLIC_LOCATION_ENDPOINTS
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  async locate(): Promise<ThemeLocation> {
    let lastError: unknown
    for (const endpoint of this.endpoints) {
      try {
        const response = await this.network.fetch(endpoint.url, {
          signal: AbortSignal.timeout(this.timeoutMs),
          headers: { accept: 'application/json' }
        })
        if (response.status < 200 || response.status >= 300) {
          await response.body?.cancel().catch(() => undefined)
          lastError = new Error(`Location provider returned HTTP ${response.status}`)
          continue
        }
        const body = await readLimitedText(response)
        if (body === null) {
          lastError = new Error('Location provider response exceeded the size limit')
          continue
        }
        const parsed: unknown = JSON.parse(body)
        const location = endpoint.parse(parsed)
        if (!location) {
          lastError = new Error('Location provider returned an unsupported payload')
          continue
        }
        return toThemeLocation(location)
      } catch (error) {
        lastError = error
      }
    }
    throw new AppError('NETWORK_ERROR', '自动定位暂时不可用，请手动选择城市或填写经纬度。', { cause: lastError })
  }
}
