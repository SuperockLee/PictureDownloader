import { describe, expect, it } from 'vitest'
import { calculateSolarTimes, coordinatesForTimeZone, solarThemeAt } from '../../src/shared/solar-theme'

function localTime(timestamp: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(timestamp))
}

describe('solar theme schedule', () => {
  it('uses representative offline coordinates for known and unknown time zones', () => {
    expect(coordinatesForTimeZone('Asia/Shanghai')).toEqual({ latitude: 31.23, longitude: 121.47 })
    expect(coordinatesForTimeZone('Etc/GMT-8', new Date('2026-06-21T00:00:00Z'))).toEqual({ latitude: 35, longitude: 120 })
  })

  it('calculates realistic Shanghai summer sunrise and sunset times', () => {
    const times = calculateSolarTimes(new Date(Date.UTC(2026, 5, 21, 12)), coordinatesForTimeZone('Asia/Shanghai'))
    expect(times.polar).toBeNull()
    expect(localTime(times.sunrise!, 'Asia/Shanghai') >= '04:40').toBe(true)
    expect(localTime(times.sunrise!, 'Asia/Shanghai') <= '05:15').toBe(true)
    expect(localTime(times.sunset!, 'Asia/Shanghai') >= '18:55').toBe(true)
    expect(localTime(times.sunset!, 'Asia/Shanghai') <= '19:20').toBe(true)
  })

  it('switches from dark before sunrise to light during day and dark after sunset', () => {
    expect(solarThemeAt(new Date('2026-06-21T03:00:00+08:00'), 'Asia/Shanghai')).toBe('dark')
    expect(solarThemeAt(new Date('2026-06-21T12:00:00+08:00'), 'Asia/Shanghai')).toBe('light')
    expect(solarThemeAt(new Date('2026-06-21T20:00:00+08:00'), 'Asia/Shanghai')).toBe('dark')
  })

  it('handles winter daylight hours and the equinox transition', () => {
    expect(solarThemeAt(new Date('2026-12-21T06:20:00+08:00'), 'Asia/Shanghai')).toBe('dark')
    expect(solarThemeAt(new Date('2026-12-21T08:00:00+08:00'), 'Asia/Shanghai')).toBe('light')
    expect(solarThemeAt(new Date('2026-12-21T17:30:00+08:00'), 'Asia/Shanghai')).toBe('dark')
    expect(solarThemeAt(new Date('2026-03-20T06:30:00+08:00'), 'Asia/Shanghai')).toBe('light')
    expect(solarThemeAt(new Date('2026-03-20T18:30:00+08:00'), 'Asia/Shanghai')).toBe('dark')
  })

  it('keeps polar day light and polar night dark without invalid timestamps', () => {
    const coordinates = { latitude: 78, longitude: 15 }
    expect(calculateSolarTimes(new Date(Date.UTC(2026, 5, 21, 12)), coordinates)).toMatchObject({ sunrise: null, sunset: null, polar: 'day' })
    expect(calculateSolarTimes(new Date(Date.UTC(2026, 11, 21, 12)), coordinates)).toMatchObject({ sunrise: null, sunset: null, polar: 'night' })
    expect(solarThemeAt(new Date('2026-06-21T12:00:00Z'), 'Arctic/Longyearbyen', coordinates)).toBe('light')
    expect(solarThemeAt(new Date('2026-12-21T12:00:00Z'), 'Arctic/Longyearbyen', coordinates)).toBe('dark')
  })

  it('uses explicit city coordinates so western cities are not darkened at Shanghai sunset', () => {
    const date = new Date('2026-12-24T17:30:00+08:00')
    expect(solarThemeAt(date, 'Asia/Shanghai', { latitude: 31.2304, longitude: 121.4737 })).toBe('dark')
    expect(solarThemeAt(date, 'Asia/Shanghai', { latitude: 43.8256, longitude: 87.6168 })).toBe('light')
  })
})
