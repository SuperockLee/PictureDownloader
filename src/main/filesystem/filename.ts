export interface FileNameResult {
  fileName: string
  warnings: string[]
}

const WINDOWS_RESERVED = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i
const DEFAULT_MAX_BYTES = 255

function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

function truncateToBytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  let used = 0
  let result = ''
  for (const char of value) {
    const size = byteLength(char)
    if (used + size > maxBytes) break
    result += char
    used += size
  }
  return result
}

function splitExtension(fileName: string): { stem: string; extension: string } {
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0 || dot === fileName.length - 1) return { stem: fileName, extension: '' }
  return { stem: fileName.slice(0, dot), extension: fileName.slice(dot) }
}

function fitWithWarning(fileName: string, maxBytes: number): FileNameResult {
  if (byteLength(fileName) <= maxBytes) return { fileName, warnings: [] }
  const { stem, extension } = splitExtension(fileName)
  const extensionBytes = byteLength(extension)
  if (extensionBytes >= maxBytes) {
    return { fileName: truncateToBytes(fileName, maxBytes) || '_', warnings: ['FILENAME_TRUNCATED'] }
  }
  const truncatedStem = truncateToBytes(stem, maxBytes - extensionBytes)
  return {
    fileName: (truncatedStem || '_') + extension,
    warnings: ['FILENAME_TRUNCATED']
  }
}

/** Minimal, deliberate filename cleanup. It never invents or changes an extension. */
export function sanitizeFileName(input: string, platform: NodeJS.Platform = process.platform, maxBytes = DEFAULT_MAX_BYTES): FileNameResult {
  const windows = platform === 'win32'
  let value = ''
  for (const char of input) {
    const code = char.codePointAt(0) ?? 0
    const control = code <= 0x1f || code === 0x7f
    const forbidden = control || char === '/' || char === '\\' || (windows && /[<>:"|?*]/.test(char))
    value += forbidden ? '_' : char
  }

  // Trailing spaces and dots are unsafe on Windows and confusing on every platform.
  value = value.replace(/[ .]+$/g, '')
  if (!value || value === '.' || value === '..') value = '_'
  if (windows && WINDOWS_RESERVED.test(value)) value = `_${value}`
  return fitWithWarning(value, maxBytes)
}

export function withConflictSuffix(fileName: string, index: number, maxBytes = DEFAULT_MAX_BYTES): string {
  if (index <= 0) return fileName
  const { stem, extension } = splitExtension(fileName)
  const suffix = ` (${index})`
  const available = maxBytes - byteLength(suffix) - byteLength(extension)
  return `${truncateToBytes(stem, Math.max(1, available)) || '_'}${suffix}${extension}`
}

function parseParameters(header: string): Map<string, string> {
  const result = new Map<string, string>()
  let index = header.indexOf(';')
  if (index < 0) return result
  index += 1
  while (index < header.length) {
    while (index < header.length && /[\s;]/.test(header[index])) index += 1
    const keyStart = index
    while (index < header.length && !/[\s=;]/.test(header[index])) index += 1
    const key = header.slice(keyStart, index).toLowerCase()
    while (index < header.length && /\s/.test(header[index])) index += 1
    if (!key || header[index] !== '=') {
      while (index < header.length && header[index] !== ';') index += 1
      continue
    }
    index += 1
    while (index < header.length && /\s/.test(header[index])) index += 1
    let value = ''
    if (header[index] === '"') {
      index += 1
      while (index < header.length) {
        const char = header[index++]
        if (char === '"' && header[index - 2] !== '\\') break
        if (char === '\\' && index < header.length) {
          const next = header[index++]
          value += next === '"' || next === '\\' ? next : `\\${next}`
        } else {
          value += char
        }
      }
      while (index < header.length && header[index] !== ';') index += 1
    } else {
      const start = index
      while (index < header.length && header[index] !== ';') index += 1
      value = header.slice(start, index).trim()
    }
    result.set(key, value)
  }
  return result
}

function decodeExtendedValue(value: string): string | null {
  const match = /^([^']*)'[^']*'(.*)$/.exec(value)
  if (!match) return null
  const charset = match[1].toLowerCase()
  const encoded = match[2]
  try {
    if (charset === 'utf-8' || charset === 'utf8') return decodeURIComponent(encoded)
    if (charset === 'iso-8859-1' || charset === 'latin1') {
      return encoded.replace(/%([0-9a-f]{2})|[^%]+/gi, (part, hex: string | undefined) =>
        hex ? String.fromCharCode(parseInt(hex, 16)) : part
      )
    }
  } catch {
    return null
  }
  return null
}

function usableCandidate(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..') return null
  if (trimmed.includes('\0')) return null
  return value
}

export function fileNameFromContentDisposition(header: string | null | undefined): string | null {
  if (!header) return null
  const params = parseParameters(header)
  const extended = params.get('filename*')
  if (extended) {
    const candidate = usableCandidate(decodeExtendedValue(extended))
    if (candidate) return candidate
  }
  return usableCandidate(params.get('filename'))
}

export function fileNameFromUrl(rawUrl: string): string | null {
  try {
    const pathname = new URL(rawUrl).pathname
    const segment = pathname.split('/').pop() ?? ''
    if (!segment) return null
    return usableCandidate(decodeURIComponent(segment))
  } catch {
    return null
  }
}

export interface OriginalNameInput {
  contentDisposition: string | null
  finalUrl: string
  imageId: string
  formatExtension: string
  platform?: NodeJS.Platform
}

export function resolveOriginalFileName(input: OriginalNameInput): FileNameResult {
  const candidate =
    fileNameFromContentDisposition(input.contentDisposition) ||
    fileNameFromUrl(input.finalUrl) ||
    `${input.imageId}.${input.formatExtension.replace(/^\./, '')}`
  return sanitizeFileName(candidate, input.platform)
}
