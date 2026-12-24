import { createHash } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { copyFile, link, readdir, stat, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { AppError } from '../../shared/errors'
import { assertSafeFileTarget } from './path-safety'
import { withConflictSuffix } from './filename'

const PART_NAME = /^\.douban-tp-[0-9a-f-]{36}\.part$/i
const HARD_LINK_UNSUPPORTED = new Set(['EPERM', 'EXDEV', 'ENOTSUP', 'ENOSYS', 'EINVAL', 'ENOTDIR'])

/** Serializes all target-directory selection and commit operations. */
export class DirectoryLock {
  private readonly tails = new Map<string, Promise<void>>()

  async withLock<T>(directory: string, task: () => Promise<T>): Promise<T> {
    const key = resolve(directory)
    const previous = this.tails.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    const tail = previous.then(() => gate)
    this.tails.set(key, tail)
    await previous
    try {
      return await task()
    } finally {
      release()
      if (this.tails.get(key) === tail) this.tails.delete(key)
    }
  }
}

export async function sha256File(filePath: string): Promise<string> {
  const { createReadStream } = await import('node:fs')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

export interface CommitRequest {
  tempPath: string
  directory: string
  fileName: string
  sha256: string
  size: number
}

export interface CommitResult {
  status: 'saved' | 'skipped'
  fileName: string
  size: number
}

/** Chooses or creates a non-overwriting path using an atomic hard link with exclusive-copy fallback. */
export class FileCommitter {
  constructor(private readonly lock = new DirectoryLock()) {}

  async commit(request: CommitRequest): Promise<CommitResult> {
    return this.lock.withLock(request.directory, async () => {
      for (let index = 0; index < 100_000; index += 1) {
        const candidate = withConflictSuffix(request.fileName, index)
        const target = assertSafeFileTarget(request.directory, candidate)
        let existing: Awaited<ReturnType<typeof stat>> | null = null
        try {
          existing = await stat(target)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'ENOENT') throw new AppError('FILE_CONFLICT', undefined, { cause: error })
        }

        if (existing) {
          if (existing.isFile() && existing.size === request.size) {
            try {
              if ((await sha256File(target)) === request.sha256) {
                return { status: 'skipped', fileName: candidate, size: request.size }
              }
            } catch {
              // Unreadable existing files are never overwritten; continue to a safe suffix.
            }
          }
          continue
        }

        try {
          await link(request.tempPath, target)
          return { status: 'saved', fileName: candidate, size: request.size }
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code ?? ''
          if (code === 'EEXIST') continue
          if (!HARD_LINK_UNSUPPORTED.has(code)) {
            throw new AppError('WRITE_FAILED', undefined, { cause: error })
          }
        }

        try {
          await copyFile(request.tempPath, target, fsConstants.COPYFILE_EXCL)
          return { status: 'saved', fileName: candidate, size: request.size }
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'EEXIST') continue
          throw new AppError('WRITE_FAILED', undefined, { cause: error })
        }
      }
      throw new AppError('FILE_CONFLICT')
    })
  }
}

export async function cleanupStaleParts(directories: string[]): Promise<number> {
  let removed = 0
  for (const directory of directories) {
    let names: string[]
    try {
      names = await readdir(directory)
    } catch {
      continue
    }
    for (const name of names) {
      if (!PART_NAME.test(name)) continue
      try {
        await unlink(resolve(directory, name))
        removed += 1
      } catch {
        // A stale part that cannot be removed must not block a download attempt.
      }
    }
  }
  return removed
}
