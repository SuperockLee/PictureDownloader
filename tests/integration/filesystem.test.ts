import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanupStaleParts, FileCommitter, sha256File } from '../../src/main/filesystem/committer'
import { assertSafeFileTarget, ensureDownloadDirectories, makePartPath } from '../../src/main/filesystem/path-safety'

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'douban-tp-files-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('download directory preparation', () => {
  it('always creates all three categories, reuses existing directories and preserves files', async () => {
    const existing = join(directory, '测试_影片', '海报', 'keep.jpg')
    await mkdir(join(directory, '测试_影片', '海报'), { recursive: true })
    await writeFile(existing, 'existing-bytes')
    const dirs = await ensureDownloadDirectories(directory, '测试:影片. ')
    expect(dirs.movieDir).toBe(join(directory, '测试_影片'))
    expect(Object.keys(dirs.categories).sort()).toEqual(['poster', 'still', 'wallpaper'])
    for (const categoryDir of Object.values(dirs.categories)) expect((await stat(categoryDir)).isDirectory()).toBe(true)
    expect(await readFile(existing, 'utf8')).toBe('existing-bytes')
  })

  it('neutralizes traversal components and keeps every path inside the selected root', async () => {
    const dirs = await ensureDownloadDirectories(directory, '../../逃逸/电影?')
    const rel = relative(resolve(directory), resolve(dirs.movieDir))
    expect(rel === '..' || rel.startsWith('..\\') || isAbsolute(rel)).toBe(false)
    expect(dirs.movieDir).not.toContain('..\\')
    expect(dirs.movieDir).not.toContain('../')
  })

  it('fails with DIRECTORY_CREATE_FAILED when the root is a file', async () => {
    const file = join(directory, 'not-a-directory')
    await writeFile(file, 'x')
    await expect(ensureDownloadDirectories(file, '影片')).rejects.toMatchObject({ code: 'DIRECTORY_CREATE_FAILED' })
  })

  it('rejects a file target that is not a safe single path component', async () => {
    const dir = join(directory, 'category')
    await mkdir(dir)
    expect(() => assertSafeFileTarget(dir, '../escape.jpg')).toThrowError(expect.objectContaining({ code: 'WRITE_FAILED' }))
    expect(() => assertSafeFileTarget(dir, '..')).toThrowError(expect.objectContaining({ code: 'WRITE_FAILED' }))
    expect(assertSafeFileTarget(dir, 'poster.jpg')).toBe(join(dir, 'poster.jpg'))
  })
})

describe('non-overwriting file commit', () => {
  async function part(name: string, content: Buffer): Promise<{ path: string; hash: string; size: number }> {
    const path = makePartPath(directory)
    await writeFile(path, content)
    return { path, hash: createHash('sha256').update(content).digest('hex'), size: content.length }
  }

  it('skips identical content and suffixes different content without overwriting', async () => {
    const committer = new FileCommitter()
    const firstBytes = Buffer.from('first-image-content')
    const first = await part('placeholder', firstBytes)
    const one = await committer.commit({ tempPath: first.path, directory, fileName: 'poster.jpg', sha256: first.hash, size: first.size })
    expect(one).toMatchObject({ status: 'saved', fileName: 'poster.jpg' })

    const duplicate = await part('placeholder', firstBytes)
    const two = await committer.commit({ tempPath: duplicate.path, directory, fileName: 'poster.jpg', sha256: duplicate.hash, size: duplicate.size })
    expect(two).toMatchObject({ status: 'skipped', fileName: 'poster.jpg' })

    const otherBytes = Buffer.from('other-image-different-size')
    const other = await part('placeholder', otherBytes)
    const three = await committer.commit({ tempPath: other.path, directory, fileName: 'poster.jpg', sha256: other.hash, size: other.size })
    expect(three).toMatchObject({ status: 'saved', fileName: 'poster (1).jpg' })
    expect((await readFile(join(directory, 'poster.jpg'))).equals(firstBytes)).toBe(true)
    expect((await readFile(join(directory, 'poster (1).jpg'))).equals(otherBytes)).toBe(true)
    await Promise.all([first.path, duplicate.path, other.path].map((path) => rm(path, { force: true })))
  })

  it('serializes concurrent commits to the same name and never loses a file', async () => {
    const committer = new FileCommitter()
    const payloads = Array.from({ length: 10 }, (_, index) => Buffer.from(`concurrent-image-${index}`))
    const prepared = await Promise.all(payloads.map((payload) => part('concurrent', payload)))
    const results = await Promise.all(
      prepared.map((item) => committer.commit({ tempPath: item.path, directory, fileName: 'still.jpg', sha256: item.hash, size: item.size }))
    )
    expect(results.every((item) => item.status === 'saved')).toBe(true)
    expect(new Set(results.map((item) => item.fileName)).size).toBe(10)
    expect(results.map((item) => item.fileName).sort()).toEqual(expect.arrayContaining(['still.jpg', 'still (1).jpg', 'still (9).jpg']))
    const stored = await Promise.all(results.map((item) => sha256File(join(directory, item.fileName))))
    expect(new Set(stored).size).toBe(10)
    await Promise.all(prepared.map((item) => rm(item.path, { force: true })))
  })

  it('handles equal-size different content by comparing hashes, not just byte counts', async () => {
    const committer = new FileCommitter()
    const a = Buffer.from('AAAA')
    const b = Buffer.from('BBBB')
    const first = await part('a', a)
    const second = await part('b', b)
    await committer.commit({ tempPath: first.path, directory, fileName: 'equal.jpg', sha256: first.hash, size: first.size })
    const result = await committer.commit({ tempPath: second.path, directory, fileName: 'equal.jpg', sha256: second.hash, size: second.size })
    expect(result).toMatchObject({ status: 'saved', fileName: 'equal (1).jpg' })
    await Promise.all([first.path, second.path].map((path) => rm(path, { force: true })))
  })
})

describe('stale temporary file cleanup', () => {
  it('removes only app-owned part names and leaves final or unrelated files untouched', async () => {
    const owned = makePartPath(directory)
    await writeFile(owned, 'partial')
    await writeFile(join(directory, '.douban-tp-not-owned.part'), 'keep')
    await writeFile(join(directory, 'poster.jpg'), 'final')
    expect(await cleanupStaleParts([directory])).toBe(1)
    await expect(access(owned)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(directory)).sort()).toEqual(['.douban-tp-not-owned.part', 'poster.jpg'])
  })
})
