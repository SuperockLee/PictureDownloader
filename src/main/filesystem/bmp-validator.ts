const MAX_BMP_PIXELS = 268_402_689
const SUPPORTED_DIB_HEADERS = new Set([40, 52, 56, 108, 124])

export interface BmpInfo {
  width: number
  height: number
}

function invalid(): never {
  throw new Error('Invalid BMP structure')
}

function rowBytes(width: number, bitsPerPixel: number): number {
  return Math.floor((width * bitsPerPixel + 31) / 32) * 4
}

function validateRle(data: Buffer, offset: number, bitsPerPixel: 4 | 8, width: number, height: number): void {
  let position = offset
  let x = 0
  let y = 0
  let ended = false
  while (position + 1 < data.length) {
    const count = data[position]
    const value = data[position + 1]
    position += 2
    if (count > 0) {
      x += count
      if (x > width) invalid()
      continue
    }
    if (value === 0) {
      x = 0
      y += 1
      if (y > height) invalid()
      continue
    }
    if (value === 1) {
      ended = true
      break
    }
    if (value === 2) {
      if (position + 1 >= data.length) invalid()
      x += data[position]
      y += data[position + 1]
      position += 2
      if (x > width || y > height) invalid()
      continue
    }
    if (value < 3) invalid()
    const pixels = value
    const encodedBytes = bitsPerPixel === 8 ? pixels : Math.ceil(pixels / 2)
    const paddedBytes = encodedBytes + (encodedBytes % 2)
    if (position + paddedBytes > data.length || x + pixels > width) invalid()
    x += pixels
    position += paddedBytes
  }
  if (!ended) invalid()
}

/** Validates complete BMP dimensions, headers, palette, pixel table or RLE stream. */
export function validateBmpBuffer(data: Buffer): BmpInfo {
  if (data.length < 26 || data.toString('ascii', 0, 2) !== 'BM') invalid()
  const declaredFileSize = data.readUInt32LE(2)
  // The declared size is not trusted as an exact boundary: some Douban legacy encoders
  // under-report it by the 40-byte DIB header, while others append metadata after it.
  // A file larger than its declaration is still valid if the complete pixel structure exists;
  // a declaration larger than the bytes actually downloaded still indicates truncation.
  if (declaredFileSize !== 0 && declaredFileSize > data.length) invalid()
  const pixelOffset = data.readUInt32LE(10)
  const dibSize = data.readUInt32LE(14)

  let width: number
  let height: number
  let bitsPerPixel: number
  let compression: number
  let paletteEntries = 0
  let paletteEntrySize = 4
  let colorTableOffset = 14 + dibSize

  if (dibSize === 12) {
    if (data.length < 26) invalid()
    width = data.readUInt16LE(18)
    height = data.readUInt16LE(20)
    if (data.readUInt16LE(22) !== 1) invalid()
    bitsPerPixel = data.readUInt16LE(24)
    compression = 0
    paletteEntrySize = 3
  } else {
    if (!SUPPORTED_DIB_HEADERS.has(dibSize) || data.length < 14 + dibSize) invalid()
    width = data.readInt32LE(18)
    const signedHeight = data.readInt32LE(22)
    height = Math.abs(signedHeight)
    if (data.readUInt16LE(26) !== 1) invalid()
    bitsPerPixel = data.readUInt16LE(28)
    compression = data.readUInt32LE(30)
    const colorsUsed = data.readUInt32LE(46)
    if (bitsPerPixel <= 8) {
      const maximumColors = 1 << bitsPerPixel
      if (colorsUsed > maximumColors) invalid()
      paletteEntries = colorsUsed || maximumColors
    } else if (colorsUsed !== 0) {
      paletteEntries = colorsUsed
    }
  }

  if (width <= 0 || height <= 0 || width * height > MAX_BMP_PIXELS) invalid()
  if (![1, 4, 8, 16, 24, 32].includes(bitsPerPixel)) invalid()
  const paletteBytes = paletteEntries * paletteEntrySize
  const minimumPixelOffset = colorTableOffset + paletteBytes
  if (pixelOffset < minimumPixelOffset || pixelOffset >= data.length) invalid()

  const isBitFields = compression === 3
  const isUncompressed = compression === 0
  const isRle = compression === 1 || compression === 2
  if (!isUncompressed && !isRle && !isBitFields) invalid()
  if (isRle && ((compression === 1 && bitsPerPixel !== 8) || (compression === 2 && bitsPerPixel !== 4))) invalid()
  if (isBitFields) {
    if (![16, 32].includes(bitsPerPixel)) invalid()
    // BI_BITFIELDS stores three masks between a 40-byte DIB header and pixel data.
    if (dibSize === 40 && pixelOffset < colorTableOffset + 12) invalid()
  }

  if (isUncompressed || isBitFields) {
    const expectedPixels = rowBytes(width, bitsPerPixel) * height
    if (pixelOffset + expectedPixels > data.length) invalid()
  } else {
    validateRle(data, pixelOffset, compression === 1 ? 8 : 4, width, height)
  }
  return { width, height }
}
