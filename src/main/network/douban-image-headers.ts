/** Normal browser image request headers expected by Douban's image CDN. */
export const DOUBAN_IMAGE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
  referer: 'https://movie.douban.com/',
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
})

export function doubanImageHeadersForUrl(url: string): Record<string, string> {
  try {
    // HTTPS-to-HTTP referrer downgrades are blocked by Chromium. Only the controlled local
    // E2E mock uses HTTP; all production Douban image URLs remain HTTPS.
    if (new URL(url).protocol === 'http:') return { ...DOUBAN_IMAGE_HEADERS, referer: 'http://movie.douban.com/' }
  } catch {
    // Fall through to the production headers; URL validation happens elsewhere.
  }
  return { ...DOUBAN_IMAGE_HEADERS }
}
