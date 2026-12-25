import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { validateImageFile } from '../../src/main/filesystem/image-validator'

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'douban-tp-validator-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('validateImageFile', () => {
  it.each([
    ['valid.jpg', 'image/jpeg', 'jpg', 320, 200],
    ['valid.png', 'image/png', 'png', 160, 120],
    ['valid.webp', 'image/webp', 'webp', 240, 160],
    ['valid.bmp', 'image/bmp', 'bmp', 16, 8]
  ])('fully decodes %s', async (name, mime, extension, width, height) => {
    expect(await validateImageFile(join(process.cwd(), 'tests/fixtures/images', name))).toMatchObject({ mime, extension, width, height })
  })

  it('rejects HTML disguised as a JPEG', async () => {
    const path = join(directory, 'fake.jpg')
    await writeFile(path, '<html><body>login</body></html>')
    await expect(validateImageFile(path)).rejects.toMatchObject({ code: 'IMAGE_INVALID' })
  })

  it('rejects truncated and empty responses', async () => {
    const source = join(process.cwd(), 'tests/fixtures/images/valid.jpg')
    const bytes = await readFile(source)
    const truncated = join(directory, 'truncated.jpg')
    const empty = join(directory, 'empty.jpg')
    await writeFile(truncated, bytes.subarray(0, Math.floor(bytes.length / 3)))
    await writeFile(empty, new Uint8Array())
    await expect(validateImageFile(truncated)).rejects.toMatchObject({ code: 'IMAGE_INVALID' })
    await expect(validateImageFile(empty)).rejects.toMatchObject({ code: 'IMAGE_INVALID' })
  })

  it('rejects a truncated BMP and a BMP with an unsupported compression method', async () => {
    const bytes = await readFile(join(process.cwd(), 'tests/fixtures/images/valid.bmp'))
    const truncated = join(directory, 'truncated.bmp')
    await writeFile(truncated, bytes.subarray(0, 100))
    await expect(validateImageFile(truncated)).rejects.toMatchObject({ code: 'IMAGE_INVALID' })

    const badCompression = Buffer.from(bytes)
    badCompression.writeUInt32LE(99, 30)
    const malformed = join(directory, 'malformed.bmp')
    await writeFile(malformed, badCompression)
    await expect(validateImageFile(malformed)).rejects.toMatchObject({ code: 'IMAGE_INVALID' })
  })

  it('accepts a BMP with valid metadata appended after its declared pixel body', async () => {
    const source = await readFile(join(process.cwd(), 'tests/fixtures/images/valid.bmp'))
    const withTrailingMetadata = join(directory, 'trailing-metadata.bmp')
    await writeFile(withTrailingMetadata, Buffer.concat([source, Buffer.from('douban legacy metadata')]))
    await expect(validateImageFile(withTrailingMetadata)).resolves.toMatchObject({ mime: 'image/bmp', width: 16, height: 8 })
  })

  it('accepts Douban BMP files whose declared file size omits the 40-byte DIB header', async () => {
    const source = await readFile(join(process.cwd(), 'tests/fixtures/images/valid.bmp'))
    const underReported = Buffer.from(source)
    underReported.writeUInt32LE(source.length - 40, 2)
    const path = join(directory, 'under-reported-size.bmp')
    await writeFile(path, underReported)
    await expect(validateImageFile(path)).resolves.toMatchObject({ mime: 'image/bmp', width: 16, height: 8 })
  })
})
