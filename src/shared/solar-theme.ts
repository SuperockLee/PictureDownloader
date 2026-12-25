export type UiTheme = 'light' | 'dark'

export interface GeoCoordinates {
  latitude: number
  longitude: number
}

export interface SolarTimes {
  sunrise: number | null
  sunset: number | null
  polar: 'day' | 'night' | null
}

const RAD = Math.PI / 180

// Representative cities keep the calculation fully offline. Users in the same time zone as one
// of these cities get sunset/sunrise within the normal variation of that time zone.
const TIMEZONE_COORDINATES: Record<string, GeoCoordinates> = {
  'Asia/Shanghai': { latitude: 31.23, longitude: 121.47 },
  'Asia/Chongqing': { latitude: 29.56, longitude: 106.55 },
  'Asia/Harbin': { latitude: 45.8, longitude: 126.53 },
  'Asia/Urumqi': { latitude: 43.83, longitude: 87.62 },
  'Asia/Hong_Kong': { latitude: 22.32, longitude: 114.17 },
  'Asia/Macau': { latitude: 22.2, longitude: 113.54 },
  'Asia/Taipei': { latitude: 25.03, longitude: 121.57 },
  'Asia/Tokyo': { latitude: 35.68, longitude: 139.69 },
  'Asia/Seoul': { latitude: 37.57, longitude: 126.98 },
  'Asia/Singapore': { latitude: 1.35, longitude: 103.82 },
  'Asia/Bangkok': { latitude: 13.76, longitude: 100.5 },
  'Asia/Jakarta': { latitude: -6.2, longitude: 106.85 },
  'Asia/Manila': { latitude: 14.6, longitude: 120.98 },
  'Asia/Kolkata': { latitude: 22.57, longitude: 88.36 },
  'Asia/Dubai': { latitude: 25.2, longitude: 55.27 },
  'Europe/London': { latitude: 51.51, longitude: -0.13 },
  'Europe/Paris': { latitude: 48.86, longitude: 2.35 },
  'Europe/Berlin': { latitude: 52.52, longitude: 13.4 },
  'Europe/Madrid': { latitude: 40.42, longitude: -3.7 },
  'Europe/Rome': { latitude: 41.9, longitude: 12.5 },
  'Europe/Moscow': { latitude: 55.76, longitude: 37.62 },
  'America/New_York': { latitude: 40.71, longitude: -74.0 },
  'America/Chicago': { latitude: 41.88, longitude: -87.63 },
  'America/Denver': { latitude: 39.74, longitude: -104.99 },
  'America/Los_Angeles': { latitude: 34.05, longitude: -118.24 },
  'America/Toronto': { latitude: 43.65, longitude: -79.38 },
  'America/Vancouver': { latitude: 49.28, longitude: -123.12 },
  'America/Sao_Paulo': { latitude: -23.55, longitude: -46.63 },
  'Australia/Sydney': { latitude: -33.87, longitude: 151.21 },
  'Australia/Perth': { latitude: -31.95, longitude: 115.86 },
  'Pacific/Auckland': { latitude: -36.85, longitude: 174.76 },
  'Africa/Cairo': { latitude: 30.04, longitude: 31.24 },
  'Africa/Johannesburg': { latitude: -26.2, longitude: 28.05 }
}

function localParts(date: Date, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number } {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  const values: Record<string, number> = {}
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') values[part.type] = Number(part.value)
  }
  return { year: values.year, month: values.month, day: values.day, hour: values.hour, minute: values.minute }
}

export function coordinatesForTimeZone(timeZone: string, date = new Date()): GeoCoordinates {
  const known = TIMEZONE_COORDINATES[timeZone]
  if (known) return known
  // Unknown zones still get a reasonable local schedule from their current UTC offset.
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' }).formatToParts(date)
  const label = parts.find((part) => part.type === 'timeZoneName')?.value ?? 'GMT+0'
  const match = /GMT([+-])(\d{1,2})(?::?(\d{2}))?/.exec(label)
  const offset = match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) + Number(match[3] ?? 0) / 60) : 0
  return { latitude: 35, longitude: Math.max(-180, Math.min(180, offset * 15)) }
}

/** NOAA-style solar position calculation. Event timestamps are UTC milliseconds. */
export function calculateSolarTimes(date: Date, coordinates: GeoCoordinates): SolarTimes {
  const { year, month, day } = localParts(date, 'UTC')
  const startOfYear = Date.UTC(year, 0, 1)
  const dayOfYear = Math.floor((Date.UTC(year, month - 1, day) - startOfYear) / 86_400_000) + 1
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1)
  const equationOfTime =
    229.18 *
    (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma) - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma))
  const declination =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma)
  const latitude = coordinates.latitude * RAD
  const zenith = 90.833 * RAD
  const cosineHourAngle = Math.cos(zenith) / (Math.cos(latitude) * Math.cos(declination)) - Math.tan(latitude) * Math.tan(declination)
  if (cosineHourAngle > 1) return { sunrise: null, sunset: null, polar: 'night' }
  if (cosineHourAngle < -1) return { sunrise: null, sunset: null, polar: 'day' }
  const hourAngle = Math.acos(cosineHourAngle) / RAD
  const sunriseMinutes = 720 - 4 * (coordinates.longitude + hourAngle) - equationOfTime
  const sunsetMinutes = 720 - 4 * (coordinates.longitude - hourAngle) - equationOfTime
  const utcMidnight = Date.UTC(year, month - 1, day)
  return {
    sunrise: utcMidnight + sunriseMinutes * 60_000,
    sunset: utcMidnight + sunsetMinutes * 60_000,
    polar: null
  }
}

export function solarThemeAt(date: Date, timeZone: string, coordinates = coordinatesForTimeZone(timeZone, date)): UiTheme {
  const local = localParts(date, timeZone)
  const localDateReference = new Date(Date.UTC(local.year, local.month - 1, local.day, 12))
  const times = calculateSolarTimes(localDateReference, coordinates)
  if (times.polar) return times.polar === 'day' ? 'light' : 'dark'
  const timestamp = date.getTime()
  return times.sunrise !== null && times.sunset !== null && timestamp >= times.sunrise && timestamp < times.sunset ? 'light' : 'dark'
}

export function currentSolarTheme(date = new Date(), coordinates?: GeoCoordinates | null): UiTheme {
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    return solarThemeAt(date, timeZone, coordinates ?? coordinatesForTimeZone(timeZone, date))
  } catch {
    return 'light'
  }
}
