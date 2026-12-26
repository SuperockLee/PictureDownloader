import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { AppError, fail, ok } from '../../shared/errors'
import {
  EmptyRequestSchema,
  OpenSourceRequestSchema,
  ParseImagesRequestSchema,
  SearchImagesRequestSchema,
  SettingsPatchSchema,
  StartDownloadRequestSchema,
  type IpcResult
} from '../../shared/models'
import type { AppController } from '../app/app-controller'
import type { AuthManager } from '../auth/auth-manager'
import type { DownloadManager } from '../downloads/download-manager'
import type { SettingsStore } from '../settings/settings-store'

export const IPC_CHANNELS = {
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

export interface IpcDependencies {
  controller: AppController
  downloads: DownloadManager
  settings: SettingsStore
  auth: AuthManager
  isTrustedSender(event: IpcMainInvokeEvent): boolean
}

export function registerIpc(deps: IpcDependencies): () => void {
  const handlers: string[] = []
  const register = <TSchema extends z.ZodType, TResult>(
    channel: string,
    schema: TSchema,
    handler: (input: z.infer<TSchema>) => Promise<TResult>
  ): void => {
    handlers.push(channel)
    ipcMain.handle(channel, async (event, payload): Promise<IpcResult<TResult>> => {
      if (!deps.isTrustedSender(event)) return fail(new AppError('INVALID_INPUT', '拒绝来自未知窗口的请求。'))
      const parsed = schema.safeParse(payload ?? {})
      if (!parsed.success) return fail(new AppError('INVALID_INPUT'))
      try {
        return ok(await handler(parsed.data))
      } catch (error) {
        return fail(error)
      }
    })
  }

  register(IPC_CHANNELS.parseImages, ParseImagesRequestSchema, ({ input }) => deps.controller.parseImages(input))
  register(IPC_CHANNELS.searchImages, SearchImagesRequestSchema, ({ query }) => deps.controller.searchImages(query))
  register(IPC_CHANNELS.startDownload, StartDownloadRequestSchema, (request) => deps.controller.startDownload(request))
  register(IPC_CHANNELS.cancelDownload, EmptyRequestSchema, () => deps.downloads.cancel())
  register(IPC_CHANNELS.retryFailed, EmptyRequestSchema, () => deps.downloads.retryFailed())
  register(IPC_CHANNELS.requestLogin, EmptyRequestSchema, async () => deps.downloads.requestLogin())
  register(IPC_CHANNELS.openSaveDirectory, EmptyRequestSchema, () => deps.controller.openSaveDirectory())
  register(IPC_CHANNELS.chooseDirectory, EmptyRequestSchema, () => deps.controller.chooseDirectory())
  register(IPC_CHANNELS.openSource, OpenSourceRequestSchema, ({ imageId }) => deps.controller.openSource(imageId))
  register(IPC_CHANNELS.getSettings, EmptyRequestSchema, () => deps.settings.get())
  register(IPC_CHANNELS.updateSettings, SettingsPatchSchema, (patch) => deps.controller.updateSettings(patch))
  register(IPC_CHANNELS.locateTheme, EmptyRequestSchema, () => deps.controller.locateTheme())
  register(IPC_CHANNELS.login, EmptyRequestSchema, () => deps.controller.login())
  register(IPC_CHANNELS.getAuthStatus, EmptyRequestSchema, () => deps.controller.getAuthStatus())
  register(IPC_CHANNELS.logout, EmptyRequestSchema, () => deps.controller.logout())
  register(IPC_CHANNELS.clearSession, EmptyRequestSchema, () => deps.controller.clearSession())
  register(IPC_CHANNELS.getInitialSnapshot, EmptyRequestSchema, async () => deps.downloads.getSnapshot())

  return () => {
    for (const channel of handlers) ipcMain.removeHandler(channel)
  }
}
