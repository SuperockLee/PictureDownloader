import { contextBridge, ipcRenderer } from 'electron'
import type { DoubanTpApi } from '../shared/api'
import type { AuthStatus, DownloadSnapshot, SettingsPatch, StartDownloadRequest } from '../shared/models'

const CHANNELS = {
  parseImages: 'images:parse',
  searchImages: 'images:search',
  startDownload: 'download:start',
  cancelDownload: 'download:cancel',
  retryFailed: 'download:retry-failed',
  requestLogin: 'download:request-login',
  openSaveDirectory: 'download:open-directory',
  chooseDirectory: 'directory:choose',
  openSource: 'source:open',
  getSettings: 'settings:get',
  updateSettings: 'settings:update',
  locateTheme: 'theme:locate',
  login: 'auth:login',
  getAuthStatus: 'auth:get',
  logout: 'auth:logout',
  clearSession: 'auth:clear',
  getInitialSnapshot: 'download:snapshot',
  snapshotEvent: 'event:download-snapshot',
  authEvent: 'event:auth-status'
} as const

const api: DoubanTpApi = {
  parseImages: (input) => ipcRenderer.invoke(CHANNELS.parseImages, { input }),
  searchImages: (query) => ipcRenderer.invoke(CHANNELS.searchImages, { query }),
  startDownload: (request: StartDownloadRequest) => ipcRenderer.invoke(CHANNELS.startDownload, request),
  cancelDownload: () => ipcRenderer.invoke(CHANNELS.cancelDownload, {}),
  retryFailed: () => ipcRenderer.invoke(CHANNELS.retryFailed, {}),
  requestLogin: () => ipcRenderer.invoke(CHANNELS.requestLogin, {}),
  openSaveDirectory: () => ipcRenderer.invoke(CHANNELS.openSaveDirectory, {}),
  chooseDirectory: () => ipcRenderer.invoke(CHANNELS.chooseDirectory, {}),
  openSource: (imageId) => ipcRenderer.invoke(CHANNELS.openSource, { imageId }),
  getSettings: () => ipcRenderer.invoke(CHANNELS.getSettings, {}),
  updateSettings: (patch: SettingsPatch) => ipcRenderer.invoke(CHANNELS.updateSettings, patch),
  locateTheme: () => ipcRenderer.invoke(CHANNELS.locateTheme, {}),
  login: () => ipcRenderer.invoke(CHANNELS.login, {}),
  getAuthStatus: () => ipcRenderer.invoke(CHANNELS.getAuthStatus, {}),
  logout: () => ipcRenderer.invoke(CHANNELS.logout, {}),
  clearSession: () => ipcRenderer.invoke(CHANNELS.clearSession, {}),
  getInitialSnapshot: () => ipcRenderer.invoke(CHANNELS.getInitialSnapshot, {}),
  previewUrl: (imageId, kind) => `app-media://image/${encodeURIComponent(imageId)}?kind=${kind}`,
  onDownloadSnapshot(listener) {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: DownloadSnapshot): void => listener(snapshot)
    ipcRenderer.on(CHANNELS.snapshotEvent, wrapped)
    return () => ipcRenderer.removeListener(CHANNELS.snapshotEvent, wrapped)
  },
  onAuthStatus(listener) {
    const wrapped = (_event: Electron.IpcRendererEvent, status: AuthStatus): void => listener(status)
    ipcRenderer.on(CHANNELS.authEvent, wrapped)
    return () => ipcRenderer.removeListener(CHANNELS.authEvent, wrapped)
  }
}

contextBridge.exposeInMainWorld('doubanTp', api)
