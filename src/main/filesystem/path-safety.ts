import { randomUUID } from 'node:crypto'
import { mkdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { AppError } from '../../shared/errors'
import { CATEGORY_LABELS, IMAGE_CATEGORIES, type ImageCategory } from '../../shared/models'
import { sanitizeFileName } from './filename'

export interface DownloadDirectories {
  rootDir: string
  movieDir: string
  categories: Record<ImageCategory, string>
}

export interface PersonDownloadDirectory {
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

/** Creates the movie directory and all three category directories before any image request. */
export async function ensureDownloadDirectories(rootInput: string, movieName: string): Promise<DownloadDirectories> {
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

    const movieComponent = sanitizeFileName(movieName).fileName
    const movieDir = safeChildPath(rootDir, movieComponent)
    await mkdir(movieDir, { recursive: true })

    const realRoot = await realpath(rootDir)
    const realMovie = await realpath(movieDir)
    if (!isInside(realRoot, realMovie)) throw new Error('Movie directory escaped root')

    const categories = {} as Record<ImageCategory, string>
    for (const category of IMAGE_CATEGORIES) {
      const dir = safeChildPath(movieDir, CATEGORY_LABELS[category])
      await mkdir(dir, { recursive: true })
      const realCategory = await realpath(dir)
      if (!isInside(realMovie, realCategory)) throw new Error('Category directory escaped movie directory')
      categories[category] = dir
    }
    return { rootDir, movieDir, categories }
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('DIRECTORY_CREATE_FAILED', undefined, { cause: error })
  }
}

/** Person mode creates only <root>/<person name>/ and stores every original directly inside. */
export async function ensurePersonDownloadDirectory(rootInput: string, personName: string): Promise<PersonDownloadDirectory> {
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

export function makePartPath(categoryDir: string): string {
  return assertSafeFileTarget(categoryDir, `.douban-tp-${randomUUID()}.part`)
}
