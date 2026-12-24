import { z } from 'zod'
import { AppError } from '../../shared/errors'
import { PersonSchema, type Person } from '../../shared/models'

const PersonDetailSchema = z
  .object({
    id: z.union([z.string().min(1), z.number().int().positive()]),
    title: z.string().min(1),
    latin_title: z.string().nullable().optional(),
    subtype: z.string().optional(),
    cover_img: z.object({ url: z.string().min(1) }).nullable().optional(),
    cover: z
      .object({
        large: z.object({ url: z.string().min(1) }).nullable().optional(),
        normal: z.object({ url: z.string().min(1) }).nullable().optional()
      })
      .nullable()
      .optional(),
    extra: z
      .object({ short_info: z.string().nullable().optional() })
      .passthrough()
      .nullable()
      .optional()
  })
  .passthrough()

export function parsePersonDetail(payload: unknown, expectedId: string, canonicalDetailUrl: string): Person {
  const parsed = PersonDetailSchema.safeParse(payload)
  if (!parsed.success || (parsed.data.subtype && parsed.data.subtype !== 'person')) {
    throw new AppError('PARSE_FAILED', undefined, { cause: parsed.success ? undefined : parsed.error })
  }
  const data = parsed.data
  const name = data.title.replace(/\s+/g, ' ').trim()
  if (!name) throw new AppError('PARSE_FAILED')
  const coverUrl = data.cover_img?.url || data.cover?.large?.url || data.cover?.normal?.url || null
  return PersonSchema.parse({
    id: expectedId,
    name,
    englishName: data.latin_title?.trim() || null,
    detailUrl: canonicalDetailUrl,
    coverUrl,
    occupation: data.extra?.short_info?.trim() || null
  })
}
