import { z } from 'zod'

export const IMAGE_CATEGORIES = ['still', 'poster', 'wallpaper'] as const
export const ImageCategorySchema = z.enum(IMAGE_CATEGORIES)
export type ImageCategory = z.infer<typeof ImageCategorySchema>

export const CATEGORY_LABELS: Record<ImageCategory, string> = {
  still: '剧照',
  poster: '海报',
  wallpaper: '壁纸'
}

export const MovieImageSchema = z
  .object({
    id: z.string().min(1).max(256),
    category: ImageCategorySchema,
    thumbnailUrl: z.string().min(1),
    originalUrl: z.string().min(1).nullable(),
    fallbackUrl: z.string().min(1).max(4096).nullable().optional(),
    sourceUrl: z.string().min(1),
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
    fileNameHint: z.string().max(1024).nullable().default(null)
  })
  .strict()
export type MovieImage = z.infer<typeof MovieImageSchema>

export const MovieSchema = z
  .object({
    id: z.string().regex(/^\d+$/),
    name: z.string().min(1).max(256),
    year: z.number().int().min(1800).max(2300).nullable(),
    detailUrl: z.string().min(1),
    coverUrl: z.string().min(1).nullable().default(null)
  })
  .strict()
export type Movie = z.infer<typeof MovieSchema>

export const ParseMovieResultSchema = z
  .object({ movie: MovieSchema, images: z.array(MovieImageSchema).max(20000) })
  .strict()
export type ParseMovieResult = z.infer<typeof ParseMovieResultSchema>

export const PersonSchema = z
  .object({
    id: z.string().regex(/^\d+$/),
    name: z.string().min(1).max(256),
    englishName: z.string().max(256).nullable(),
    detailUrl: z.string().min(1),
    coverUrl: z.string().min(1).nullable().default(null),
    occupation: z.string().max(512).nullable().default(null)
  })
  .strict()
export type Person = z.infer<typeof PersonSchema>

export const ParsePersonResultSchema = z
  .object({ person: PersonSchema, images: z.array(MovieImageSchema).max(20000) })
  .strict()
export type ParsePersonResult = z.infer<typeof ParsePersonResultSchema>

export const SearchCandidateSchema = z
  .object({
    id: z.string().regex(/^\d+$/),
    type: z.enum(['movie', 'person']),
    title: z.string().min(1).max(256),
    subtitle: z.string().max(512).nullable(),
    year: z.string().max(16).nullable(),
    reference: z.string().min(1),
    previewId: z.string().min(1)
  })
  .strict()
export type SearchCandidate = z.infer<typeof SearchCandidateSchema>

export const AlbumSchema = z
  .object({
    id: z.string().regex(/^\d+$/),
    name: z.string().min(1).max(256),
    description: z.string().max(2000).nullable(),
    photoCount: z.number().int().nonnegative().nullable(),
    detailUrl: z.string().min(1),
    coverUrl: z.string().min(1).nullable().default(null)
  })
  .strict()
export type Album = z.infer<typeof AlbumSchema>

export const ParseAlbumResultSchema = z
  .object({ album: AlbumSchema, images: z.array(MovieImageSchema).max(20000) })
  .strict()
export type ParseAlbumResult = z.infer<typeof ParseAlbumResultSchema>

export const WebGallerySchema = z
  .object({
    title: z.string().min(1).max(256),
    pageUrl: z.string().min(1),
    host: z.string().min(1).max(512)
  })
  .strict()
export type WebGallery = z.infer<typeof WebGallerySchema>

export const ParseWebResultSchema = z
  .object({ web: WebGallerySchema, images: z.array(MovieImageSchema).max(20000) })
  .strict()
export type ParseWebResult = z.infer<typeof ParseWebResultSchema>

export const ItemStatusSchema = z.enum([
  'waiting',
  'downloading',
  'retry_wait',
  'awaiting_login',
  'success',
  'skipped',
  'failed',
  'cancelled'
])
export type DownloadItemStatus = z.infer<typeof ItemStatusSchema>

export const TaskStatusSchema = z.enum([
  'idle',
  'running',
  'awaiting_login',
  'cancelling',
  'completed',
  'partial_failure',
  'failed',
  'cancelled'
])
export type DownloadTaskStatus = z.infer<typeof TaskStatusSchema>

export const ErrorCodeSchema = z.enum([
  'INVALID_INPUT',
  'MOVIE_NOT_FOUND',
  'PARSE_FAILED',
  'ACCESS_RESTRICTED',
  'NETWORK_TIMEOUT',
  'NETWORK_ERROR',
  'LOGIN_REQUIRED',
  'ORIGINAL_UNAVAILABLE',
  'IMAGE_INVALID',
  'DIRECTORY_CREATE_FAILED',
  'FILE_CONFLICT',
  'WRITE_FAILED',
  'CANCELLED',
  'INTERNAL_ERROR'
])
export type AppErrorCode = z.infer<typeof ErrorCodeSchema>

export const DownloadItemSchema = z
  .object({
    id: z.string(),
    imageId: z.string(),
    category: ImageCategorySchema,
    title: z.string(),
    status: ItemStatusSchema,
    attempt: z.number().int().min(0),
    savedFileName: z.string().nullable(),
    size: z.number().int().nonnegative().nullable(),
    errorCode: ErrorCodeSchema.nullable(),
    errorMessage: z.string().nullable()
  })
  .strict()
export type DownloadItem = z.infer<typeof DownloadItemSchema>

export const DownloadCountsSchema = z
  .object({
    total: z.number().int().nonnegative(),
    waiting: z.number().int().nonnegative(),
    downloading: z.number().int().nonnegative(),
    retryWaiting: z.number().int().nonnegative(),
    awaitingLogin: z.number().int().nonnegative(),
    success: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
    finished: z.number().int().nonnegative()
  })
  .strict()
export type DownloadCounts = z.infer<typeof DownloadCountsSchema>

export const DownloadTaskErrorSchema = z
  .object({ code: ErrorCodeSchema, message: z.string(), stage: z.string().nullable() })
  .strict()

export const DownloadTimingSchema = z
  .object({
    /** Active download time already accumulated before `activeSince`. */
    elapsedMs: z.number().int().nonnegative(),
    /** Start timestamp of the current active segment, or null while paused or terminal. */
    activeSince: z.number().int().nonnegative().nullable()
  })
  .strict()
export type DownloadTiming = z.infer<typeof DownloadTimingSchema>

export const DownloadSnapshotSchema = z
  .object({
    version: z.number().int().nonnegative(),
    taskId: z.string().nullable(),
    status: TaskStatusSchema,
    movie: MovieSchema.nullable(),
    person: PersonSchema.nullable(),
    album: AlbumSchema.nullable(),
    web: WebGallerySchema.nullable(),
    rootDir: z.string().nullable(),
    items: z.array(DownloadItemSchema),
    counts: DownloadCountsSchema,
    concurrency: z.number().int().min(1).max(4),
    startedAt: z.number().nullable(),
    finishedAt: z.number().nullable(),
    timing: DownloadTimingSchema,
    error: DownloadTaskErrorSchema.nullable()
  })
  .strict()
export type DownloadSnapshot = z.infer<typeof DownloadSnapshotSchema>

export const AuthStateSchema = z.enum([
  'not_logged_in',
  'logged_in',
  'login_required',
  'login_window_open',
  'session_not_persistent'
])
export type AuthState = z.infer<typeof AuthStateSchema>

export const AuthStatusSchema = z
  .object({
    state: AuthStateSchema,
    persistent: z.boolean(),
    hasSavedSession: z.boolean(),
    message: z.string().nullable()
  })
  .strict()
export type AuthStatus = z.infer<typeof AuthStatusSchema>

export const WindowBoundsSchema = z
  .object({
    x: z.number().int(),
    y: z.number().int(),
    width: z.number().int().min(800),
    height: z.number().int().min(560)
  })
  .strict()

export const ThemeLocationSchema = z
  .object({
    label: z.string().min(1).max(64),
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180)
  })
  .strict()
export type ThemeLocation = z.infer<typeof ThemeLocationSchema>

export const UISettingsSchema = z
  .object({
    version: z.literal(1).default(1),
    recentDirectory: z.string().max(4096).nullable().default(null),
    concurrency: z.number().int().min(1).max(4).default(1),
    themeLocation: ThemeLocationSchema.nullable().default(null),
    windowBounds: WindowBoundsSchema.nullable().default(null)
  })
  .strict()
export type UISettings = z.infer<typeof UISettingsSchema>

export const SettingsPatchSchema = z
  .object({
    recentDirectory: z.string().max(4096).nullable().optional(),
    concurrency: z.number().int().min(1).max(4).optional(),
    themeLocation: ThemeLocationSchema.nullable().optional(),
    windowBounds: WindowBoundsSchema.nullable().optional()
  })
  .strict()
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>

export const StartDownloadRequestSchema = z
  .object({
    imageIds: z.array(z.string().min(1)).min(1).max(20000),
    rootDir: z.string().min(1).max(4096),
    concurrency: z.number().int().min(1).max(4)
  })
  .strict()
export type StartDownloadRequest = z.infer<typeof StartDownloadRequestSchema>

export const ParseImagesRequestSchema = z.object({ input: z.string().min(1).max(2048) }).strict()
export const SearchImagesRequestSchema = z.object({ query: z.string().min(1).max(256) }).strict()
export const EmptyRequestSchema = z.object({}).strict()
export const OpenSourceRequestSchema = z.object({ imageId: z.string().min(1).max(256) }).strict()

export const IpcErrorSchema = z
  .object({
    code: ErrorCodeSchema,
    message: z.string(),
    context: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional()
  })
  .strict()
export type IpcError = z.infer<typeof IpcErrorSchema>
export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: IpcError }

export const DownloadParamsSchema = z
  .object({
    concurrency: z.number().int().min(1).max(4),
    minIntervalMs: z.number().int().min(0),
    responseHeaderTimeoutMs: z.number().int().positive(),
    bodyIdleTimeoutMs: z.number().int().positive(),
    itemTimeoutMs: z.number().int().positive(),
    maxRetries: z.number().int().min(0).max(5),
    retryBaseDelayMs: z.number().int().nonnegative(),
    retryMaxDelayMs: z.number().int().nonnegative(),
    minImageWidth: z.number().int().nonnegative().default(0),
    minImageHeight: z.number().int().nonnegative().default(0)
  })
  .strict()
export type DownloadParams = z.infer<typeof DownloadParamsSchema>

export const DEFAULT_DOWNLOAD_PARAMS: DownloadParams = {
  concurrency: 1,
  minIntervalMs: 1500,
  responseHeaderTimeoutMs: 15000,
  bodyIdleTimeoutMs: 30000,
  itemTimeoutMs: 300000,
  maxRetries: 2,
  retryBaseDelayMs: 800,
  retryMaxDelayMs: 8000,
  minImageWidth: 0,
  minImageHeight: 0
}
