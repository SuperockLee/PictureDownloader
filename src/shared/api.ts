import type {
  AuthStatus,
  DownloadSnapshot,
  IpcResult,
  ParseMovieResult,
  ParsePersonResult,
  SearchCandidate,
  SettingsPatch,
  StartDownloadRequest,
  ThemeLocation,
  UISettings
} from './models'

export interface DoubanTpApi {
  parseImages(input: string): Promise<IpcResult<ParseMovieResult | ParsePersonResult>>
  searchImages(query: string): Promise<IpcResult<SearchCandidate[]>>
  startDownload(request: StartDownloadRequest): Promise<IpcResult<DownloadSnapshot>>
  cancelDownload(): Promise<IpcResult<DownloadSnapshot>>
  retryFailed(): Promise<IpcResult<DownloadSnapshot>>
  requestLogin(): Promise<IpcResult<boolean>>
  openSaveDirectory(): Promise<IpcResult<boolean>>
  chooseDirectory(): Promise<IpcResult<string | null>>
  openSource(imageId: string): Promise<IpcResult<boolean>>
  getSettings(): Promise<IpcResult<UISettings>>
  updateSettings(patch: SettingsPatch): Promise<IpcResult<UISettings>>
  locateTheme(): Promise<IpcResult<ThemeLocation>>
  login(): Promise<IpcResult<AuthStatus>>
  getAuthStatus(): Promise<IpcResult<AuthStatus>>
  logout(): Promise<IpcResult<AuthStatus>>
  clearSession(): Promise<IpcResult<AuthStatus>>
  getInitialSnapshot(): Promise<IpcResult<DownloadSnapshot>>
  previewUrl(imageId: string, kind: 'thumbnail' | 'original'): string
  onDownloadSnapshot(listener: (snapshot: DownloadSnapshot) => void): () => void
  onAuthStatus(listener: (status: AuthStatus) => void): () => void
}
