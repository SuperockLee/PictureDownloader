import { randomUUID } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export async function atomicWriteFile(filePath: string, data: string | Uint8Array, mode = 0o600): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${randomUUID()}.tmp`
  await writeFile(tempPath, data, { mode, flag: 'wx' })
  await rename(tempPath, filePath)
}
