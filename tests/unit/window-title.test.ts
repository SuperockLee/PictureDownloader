import { describe, expect, it } from 'vitest'
import { resolveWindowTitle } from '../../src/shared/window-title'

describe('window title localization', () => {
  it('shows the Chinese name on Chinese systems', () => {
    expect(resolveWindowTitle('zh-CN')).toBe('图片下载器')
    expect(resolveWindowTitle('zh_CN')).toBe('图片下载器')
    expect(resolveWindowTitle('zh-Hans-CN')).toBe('图片下载器')
    expect(resolveWindowTitle('zh-TW')).toBe('图片下载器')
    expect(resolveWindowTitle('ZH-cn')).toBe('图片下载器')
  })

  it('falls back to PictureDownloader for other languages', () => {
    expect(resolveWindowTitle('en-US')).toBe('PictureDownloader')
    expect(resolveWindowTitle('ja-JP')).toBe('PictureDownloader')
    expect(resolveWindowTitle('de-DE')).toBe('PictureDownloader')
  })

  it('falls back to PictureDownloader when the locale is unknown', () => {
    expect(resolveWindowTitle('')).toBe('PictureDownloader')
    expect(resolveWindowTitle('   ')).toBe('PictureDownloader')
    expect(resolveWindowTitle(undefined)).toBe('PictureDownloader')
    expect(resolveWindowTitle(null)).toBe('PictureDownloader')
  })
})
