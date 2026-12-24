import { readFile } from 'node:fs/promises'
import { fileTypeFromFile } from 'file-type'
import sharp from 'sharp'
import { AppError } from '../../shared/errors'
import { validateBmpBuffer } from './bmp-validator'

const ALLOWED_TYPES = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
  ['image/bmp', 'bmp']
])

const MAX_BMP_FILE_BYTES = 256 * 1024 * 1024

export interface ValidatedImage {
  mime: string
  extension: string
  width: number
  height: number
}

/** Inspects magic bytes and fully decodes without re-encoding or modifying the original. */
export async function validateImageFile(filePath: string): Promise<ValidatedImage> {
  const detected = await fileTypeFromFile(filePath)
  if (!detected || !ALLOWED_TYPES.has(detected.mime)) {
    throw new AppError('IMAGE_INVALID')
  }
  if (detected.mime === 'image/bmp') {
    try {
      const data = await readFile(filePath)
      if (data.length > MAX_BMP_FILE_BYTES) throw new Error('BMP exceeds validation limit')
      const dimensions = validateBmpBuffer(data)
      return { mime: detected.mime, extension: 'bmp', width: dimensions.width, height: dimensions.height }
    } catch (error) {
      throw new AppError('IMAGE_INVALID', undefined, { cause: error })
    }
  }
  try {
    const image = sharp(filePath, { failOn: 'error', limitInputPixels: 268_402_689, animated: true })
    const metadata = await image.metadata()
    if (!metadata.width || !metadata.height) throw new Error('Missing image dimensions')
    // stats() forces pixel decoding, unlike metadata() which only reads the header.
    await image.stats()
    return {
      mime: detected.mime,
      extension: ALLOWED_TYPES.get(detected.mime) as string,
      width: metadata.width,
      height: metadata.height
    }
  } catch (error) {
    throw new AppError('IMAGE_INVALID', undefined, { cause: error })
  }
}
