import { describe, expect, it } from 'vitest'
import { AppError } from '../../src/shared/errors'
import {
  LocationService,
  PUBLIC_LOCATION_ENDPOINTS,
  parseIpWhoPayload,
  type LocationEndpoint
} from '../../src/main/location/location-service'
import type { NetworkClient, NetworkRequestInit } from '../../src/main/network/types'

class MockNetwork implements NetworkClient {
  readonly requests: Array<{ url: string; init?: NetworkRequestInit }> = []
  constructor(private readonly respond: (url: string, init?: NetworkRequestInit) => Response | Promise<Response>) {}
  fetch(url: string, init?: NetworkRequestInit): Promise<Response> {
    this.requests.push({ url, init })
    return Promise.resolve(this.respond(url, init))
  }
}

describe('LocationService', () => {
  it('locates an approximate city over HTTPS and discards the public IP and unrelated metadata', async () => {
    const network = new MockNetwork(() => new Response(JSON.stringify({
      success: true,
      ip: '203.0.113.9',
      city: '南寧',
      region: '广西壮族自治区',
      country: '中国',
      latitude: '22.8166703',
      longitude: '108.3166722',
      timezone: { id: 'Asia/Shanghai' }
    })))

    const result = await new LocationService(network).locate()

    expect(result).toEqual({ label: '南宁（自动定位）', latitude: 22.8166703, longitude: 108.3166722 })
    expect(network.requests).toHaveLength(1)
    expect(network.requests[0].url).toBe(PUBLIC_LOCATION_ENDPOINTS[0].url)
    expect(network.requests[0].url.startsWith('https://')).toBe(true)
    expect(network.requests[0].init?.headers).toEqual({ accept: 'application/json' })
    expect(network.requests[0].init?.signal).toBeInstanceOf(AbortSignal)
    expect(JSON.stringify(result)).not.toContain('203.0.113.9')
    expect(JSON.stringify(result)).not.toContain('Asia/Shanghai')
  })

  it('falls back to the second HTTPS provider when the first is limited or times out', async () => {
    const limited = new MockNetwork((url) => {
      if (url === PUBLIC_LOCATION_ENDPOINTS[0].url) return new Response('limited', { status: 429 })
      return new Response(JSON.stringify({ ip: '198.51.100.7', city: 'Liuzhou', region: 'Guangxi', loc: '24.3255,109.415' }))
    })
    await expect(new LocationService(limited).locate()).resolves.toEqual({
      label: '柳州（自动定位）', latitude: 24.3255, longitude: 109.415
    })
    expect(limited.requests.map((request) => request.url)).toEqual(PUBLIC_LOCATION_ENDPOINTS.map((endpoint) => endpoint.url))

    const slow: LocationEndpoint = { url: 'https://slow.invalid/location', parse: parseIpWhoPayload }
    const fast: LocationEndpoint = {
      url: 'https://fast.invalid/location',
      parse: () => ({ city: 'Nanning', latitude: 22.8167, longitude: 108.3167 })
    }
    const timed = new MockNetwork((url, init) => {
      if (url === slow.url) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        })
      }
      return new Response('{}')
    })
    await expect(new LocationService(timed, { endpoints: [slow, fast], timeoutMs: 15 }).locate()).resolves.toMatchObject({
      label: '南宁（自动定位）'
    })
    expect(timed.requests.map((request) => request.url)).toEqual([slow.url, fast.url])
  })

  it('builds a coordinate label when the provider omits the city and skips oversized responses', async () => {
    const oversized: LocationEndpoint = {
      url: 'https://oversized.invalid/location',
      parse: () => ({ city: 'Wrong', latitude: 0, longitude: 0 })
    }
    const fallback: LocationEndpoint = {
      url: 'https://fallback.invalid/location',
      parse: (payload) => {
        const value = payload as { loc: string }
        const [latitude, longitude] = value.loc.split(',').map(Number)
        return { city: null, latitude, longitude }
      }
    }
    const network = new MockNetwork((url) => {
      if (url === oversized.url) return new Response('x'.repeat(70 * 1024))
      return new Response(JSON.stringify({ loc: '22.8167,108.3167' }))
    })

    await expect(new LocationService(network, { endpoints: [oversized, fallback] }).locate()).resolves.toEqual({
      label: '自动定位（22.82, 108.32）', latitude: 22.8167, longitude: 108.3167
    })
    expect(network.requests).toHaveLength(2)
  })

  it('rejects malformed, unsuccessful, or out-of-range results with a manual fallback message', async () => {
    const network = new MockNetwork((url) => {
      if (url === PUBLIC_LOCATION_ENDPOINTS[0].url) return new Response(JSON.stringify({ success: false, city: '南宁', latitude: 22.8, longitude: 108.3 }))
      return new Response(JSON.stringify({ city: '错误坐标', loc: '91,200' }))
    })

    const error = await new LocationService(network).locate().catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ code: 'NETWORK_ERROR', message: '自动定位暂时不可用，请手动选择城市或填写经纬度。' })
    expect(network.requests).toHaveLength(2)
  })
})
