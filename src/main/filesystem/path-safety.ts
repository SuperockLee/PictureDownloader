import { randomUUID } from 'node:crypto'
import { mkdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { AppError } from '../../shared/errors'
import { sanitizeFileName } from './filename'

export interface DownloadDirectories {
  rootDir: string
  targetDir: string
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel)
}

export function safeChildPath(parent: string, ...components: string[]): string {
  const parentResolved = resolve(parent)
  const target = resolve(parentResolved, ...components)
  if (!isInside(parentResolved, target) && target !== parentResolved) {
    throw new AppError('WRITE_FAILED')
  }
  return target
}

export function assertSafeFileTarget(directory: string, fileName: string): string {
  if (!fileName || fileName === '.' || fileName === '..' || fileName.includes('/') || fileName.includes('\\')) {
    throw new AppError('WRITE_FAILED')
  }
  const target = safeChildPath(directory, fileName)
  if (resolve(target) === resolve(directory)) throw new AppError('WRITE_FAILED')
  return target
}

/** Creates <root>/<person name>/ before any image request; all originals live directly inside. */
export async function ensureDownloadDirectories(rootInput: string, personName: string): Promise<DownloadDirectories> {
  try {
    if (!rootInput || !isAbsolute(rootInput)) throw new Error('Root directory must be absolute')
    const rootDir = resolve(rootInput)
    const rootStat = await stat(rootDir).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        await mkdir(rootDir, { recursive: true })
        return stat(rootDir)
      }
      throw error
    })
    if (!rootStat.isDirectory()) throw new Error('Root path is not a directory')

    const personComponent = sanitizeFileName(personName).fileName
    const targetDir = safeChildPath(rootDir, personComponent)
    await mkdir(targetDir, { recursive: true })

    const realRoot = await realpath(rootDir)
    const realTarget = await realpath(targetDir)
    if (!isInside(realRoot, realTarget)) throw new Error('Person directory escaped root')
    return { rootDir, targetDir }
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('DIRECTORY_CREATE_FAILED', undefined, { cause: error })
  }
}

export function makePartPath(targetDir: string): string {
  return assertSafeFileTarget(targetDir, `.douban-tp-${randomUUID()}.part`)
}
