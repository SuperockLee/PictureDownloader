const CHINESE_WINDOW_TITLE = '图片下载器'
const DEFAULT_WINDOW_TITLE = 'PictureDownloader'

/**
 * 窗口标题按系统语言决定：中文系统显示中文名，其他语言回退到 PictureDownloader。
 * 传入 app.getLocale() 或 navigator.language，形如 `zh-CN`、`zh_CN`、`zh-Hans-CN`、`en-US`。
 */
export function resolveWindowTitle(locale: string | null | undefined): string {
  const normalized = (locale ?? '').trim().toLowerCase().replaceAll('_', '-')
  return normalized.startsWith('zh') ? CHINESE_WINDOW_TITLE : DEFAULT_WINDOW_TITLE
}
