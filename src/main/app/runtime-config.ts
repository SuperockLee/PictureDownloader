import { readFileSync } from 'node:fs'
import { z } from 'zod'

const TestConfigSchema = z
  .object({
    detailOrigin: z.string().min(1).optional(),
    photoOrigin: z.string().min(1).optional(),
    mobileApiOrigin: z.string().min(1).optional(),
    mobileAssetOrigin: z.string().min(1).optional(),
    personApiOrigin: z.string().min(1).optional(),
    personageApiOrigin: z.string().min(1).optional(),
    searchOrigin: z.string().min(1).optional(),
    subjectSearchOrigin: z.string().min(1).optional(),
    subjectPageSearchOrigin: z.string().min(1).optional(),
    albumApiOrigin: z.string().min(1).optional(),
    personSearchOrigin: z.string().min(1).optional(),
    locationUrl: z.string().min(1).optional(),
    loginUrl: z.string().min(1).optional(),
    successUrlPattern: z.string().min(1).optional(),
    allowedImageSuffixes: z.array(z.string().min(1)).optional(),
    allowedSourceSuffixes: z.array(z.string().min(1)).optional(),
    loginAllowedOrigins: z.array(z.string().min(1)).optional(),
    cookieDomainSuffixes: z.array(z.string().min(1)).optional(),
    authCookieNames: z.array(z.string().min(1)).optional(),
    fastDownloads: z.boolean().optional()
  })
  .strict()

export interface RuntimeConfig {
  testMode: boolean
  detailOrigin: string | null
  photoOrigin: string | null
  mobileApiOrigin: string | null
  mobileAssetOrigin: string | null
  personApiOrigin: string | null
  personageApiOrigin: string | null
  searchOrigin: string | null
  subjectSearchOrigin: string | null
  subjectPageSearchOrigin: string | null
  albumApiOrigin: string | null
  personSearchOrigin: string | null
  locationUrl: string | null
  loginUrl: string
  successUrlPattern: string | null
  allowedImageSuffixes: string[]
  allowedSourceSuffixes: string[]
  loginAllowedOrigins: string[]
  cookieDomainSuffixes: string[]
  authCookieNames: string[]
  fastDownloads: boolean
}

function originOf(input: string): string {
  return new URL(input).origin
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv, packaged: boolean): RuntimeConfig {
  const defaults: RuntimeConfig = {
    testMode: false,
    detailOrigin: null,
    photoOrigin: null,
    mobileApiOrigin: null,
    mobileAssetOrigin: null,
    personApiOrigin: null,
    personageApiOrigin: null,
    searchOrigin: null,
    subjectSearchOrigin: null,
    subjectPageSearchOrigin: null,
    albumApiOrigin: null,
    personSearchOrigin: null,
    locationUrl: null,
    loginUrl: 'https://accounts.douban.com/passport/login',
    successUrlPattern: null,
    allowedImageSuffixes: ['doubanio.com', 'douban.com'],
    allowedSourceSuffixes: ['movie.douban.com'],
    loginAllowedOrigins: ['https://accounts.douban.com', 'https://movie.douban.com', 'https://www.douban.com'],
    cookieDomainSuffixes: ['douban.com'],
    authCookieNames: ['dbcl2'],
    fastDownloads: false
  }

  // Redirects are an unpackaged-only test facility and are deliberately ignored by packaged apps.
  if (packaged || env.DOUBAN_TP_E2E !== '1' || !env.DOUBAN_TP_E2E_CONFIG) return defaults
  try {
    const override = TestConfigSchema.parse(JSON.parse(readFileSync(env.DOUBAN_TP_E2E_CONFIG, 'utf8')))
    const config: RuntimeConfig = { ...defaults, ...override, testMode: true }
    if (!config.loginAllowedOrigins.includes(originOf(config.loginUrl))) {
      config.loginAllowedOrigins = [...config.loginAllowedOrigins, originOf(config.loginUrl)]
    }
    return config
  } catch {
    return defaults
  }
}
