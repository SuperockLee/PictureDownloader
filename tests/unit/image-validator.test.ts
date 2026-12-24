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
    ['valid.webp', 'image/webp', 'webp', 240, 160]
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
})
