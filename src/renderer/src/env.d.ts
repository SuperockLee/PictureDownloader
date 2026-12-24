/// <reference types="vite/client" />
import type { DoubanTpApi } from '../../shared/api'

declare global {
  interface Window {
    doubanTp: DoubanTpApi
  }
}

export {}
