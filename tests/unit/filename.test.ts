import { describe, expect, it } from 'vitest'
import {
  fileNameFromContentDisposition,
  fileNameFromUrl,
  resolveOriginalFileName,
  sanitizeFileName,
  withConflictSuffix
} from '../../src/main/filesystem/filename'

describe('Content-Disposition filename rules', () => {
  it('prefers RFC 6266 filename* and decodes UTF-8 percent encoding', () => {
    const header = `attachment; filename="fallback.jpg"; filename*=UTF-8''%E9%93%B6%E5%B9%95%20%E6%B5%B7%E6%8A%A5.jpg`
    expect(fileNameFromContentDisposition(header)).toBe('银幕 海报.jpg')
  })

  it('supports quoted escapes, semicolons and unquoted filenames', () => {
    expect(fileNameFromContentDisposition('attachment; filename="a\\\"b;c.jpg"')).toBe('a"b;c.jpg')
    expect(fileNameFromContentDisposition('inline; filename=plain.png')).toBe('plain.png')
    expect(fileNameFromContentDisposition(`attachment; filename*=UTF-8''bad%E0%A4%A; filename="recovery.webp"`)).toBe('recovery.webp')
  })

  it('ignores empty, dot and traversal-only names', () => {
    expect(fileNameFromContentDisposition('attachment; filename=""')).toBeNull()
    expect(fileNameFromContentDisposition('attachment; filename=".."')).toBeNull()
  })

  it('decodes only the final URL path component and discards query/fragment', () => {
    expect(fileNameFromUrl('https://img1.doubanio.com/view/photo/raw/public/%E7%94%BB%E9%9D%A2%201.jpg?token=secret#top')).toBe('画面 1.jpg')
    expect(fileNameFromUrl('https://img1.doubanio.com/path/')).toBeNull()
    expect(fileNameFromUrl('https://img1.doubanio.com/%E0%A4%A.jpg')).toBeNull()
  })

  it('uses filename* then filename then URL then image ID plus actual format', () => {
    const common = { imageId: 'fallback-id', formatExtension: 'webp', platform: 'win32' as const }
    expect(resolveOriginalFileName({ ...common, contentDisposition: `attachment; filename*=UTF-8''%E5%8E%9F%E5%9B%BE.jpg`, finalUrl: 'https://img1.doubanio.com/path/url.png' }).fileName).toBe('原图.jpg')
    expect(resolveOriginalFileName({ ...common, contentDisposition: 'attachment; filename="header.jpg"', finalUrl: 'https://img1.doubanio.com/path/url.png' }).fileName).toBe('header.jpg')
    expect(resolveOriginalFileName({ ...common, contentDisposition: null, finalUrl: 'https://img1.doubanio.com/path/encoded%20name.png?x=1' }).fileName).toBe('encoded name.png')
    expect(resolveOriginalFileName({ ...common, contentDisposition: null, finalUrl: 'https://img1.doubanio.com/path/' }).fileName).toBe('fallback-id.webp')
  })
})

describe('minimal cross-platform filename cleanup', () => {
  it.each([
    ['a<b>c:d"e/f\\g|h?i*j.jpg', 'a_b_c_d_e_f_g_h_i_j.jpg'],
    ['poster...   ', 'poster'],
    ['\u0000\u001fname.jpg', '__name.jpg'],
    ['合法的中文·名称（导演剪辑）.jpg', '合法的中文·名称（导演剪辑）.jpg'],
    ['', '_'],
    ['...', '_']
  ])('cleans %s to %s on Windows', (input, expected) => {
    expect(sanitizeFileName(input, 'win32').fileName).toBe(expected)
  })

  it('protects Windows reserved device names, including names with extensions', () => {
    expect(sanitizeFileName('CON.jpg', 'win32').fileName).toBe('_CON.jpg')
    expect(sanitizeFileName('lpt1', 'win32').fileName).toBe('_lpt1')
    expect(sanitizeFileName('COM10.txt', 'win32').fileName).toBe('COM10.txt')
    expect(sanitizeFileName('CON', 'linux').fileName).toBe('CON')
  })

  it('truncates on code-point boundaries while keeping the extension', () => {
    const input = `${'光'.repeat(100)}.jpeg`
    const result = sanitizeFileName(input, 'win32')
    expect(Buffer.byteLength(result.fileName)).toBeLessThanOrEqual(255)
    expect(result.fileName.endsWith('.jpeg')).toBe(true)
    expect(result.warnings).toContain('FILENAME_TRUNCATED')
    expect(result.fileName).not.toContain('\uFFFD')
  })

  it('adds browser-style conflict suffixes before the original extension', () => {
    expect(withConflictSuffix('poster.jpg', 1)).toBe('poster (1).jpg')
    expect(withConflictSuffix('no-extension', 2)).toBe('no-extension (2)')
    expect(withConflictSuffix('archive.tar.gz', 3)).toBe('archive.tar (3).gz')
    expect(Buffer.byteLength(withConflictSuffix(`${'x'.repeat(260)}.jpg`, 12))).toBeLessThanOrEqual(255)
  })
})
