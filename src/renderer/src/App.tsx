import { useEffect, useMemo, useState } from 'react'
import {
  App as AntApp,
  Button,
  Checkbox,
  ConfigProvider,
  Dropdown,
  Empty,
  Image,
  Input,
  Modal,
  Progress,
  Select,
  Slider,
  Spin,
  Tooltip,
  theme as antdTheme,
  type MenuProps
} from 'antd'
import {
  AimOutlined,
  CheckOutlined,
  ClearOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  FolderOpenOutlined,
  GlobalOutlined,
  LinkOutlined,
  LockOutlined,
  LoginOutlined,
  LogoutOutlined,
  PictureOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SettingOutlined,
  StopOutlined
} from '@ant-design/icons'
import zhCN from 'antd/locale/zh_CN'
import { estimateRemainingDownloadMs, formatDownloadDuration } from '../../shared/download-time'
import { currentSolarTheme, type UiTheme } from '../../shared/solar-theme'
import type {
  AuthStatus,
  DownloadSnapshot,
  DownloadTaskStatus,
  ImageCategory,
  MovieImage,
  ParseAlbumResult,
  ParseMovieResult,
  ParsePersonResult,
  ParseWebResult,
  SearchCandidate,
  ThemeLocation,
  UISettings
} from '../../shared/models'
import { CATEGORY_LABELS, IMAGE_CATEGORIES } from '../../shared/models'

const api = window.doubanTp

const EMPTY_COUNTS: DownloadSnapshot['counts'] = {
  total: 0,
  waiting: 0,
  downloading: 0,
  retryWaiting: 0,
  awaitingLogin: 0,
  success: 0,
  skipped: 0,
  failed: 0,
  cancelled: 0,
  finished: 0
}

const IDLE_SNAPSHOT: DownloadSnapshot = {
  version: 0,
  taskId: null,
  status: 'idle',
  movie: null,
  person: null,
  album: null,
  web: null,
  rootDir: null,
  items: [],
  counts: EMPTY_COUNTS,
  concurrency: 1,
  startedAt: null,
  finishedAt: null,
  timing: { elapsedMs: 0, activeSince: null },
  error: null
}

const DEFAULT_SETTINGS: UISettings = { version: 1, recentDirectory: null, concurrency: 1, themeLocation: null, windowBounds: null }
const DEFAULT_AUTH: AuthStatus = { state: 'not_logged_in', persistent: true, hasSavedSession: false, message: null }
const IMAGE_PAGE_SIZE = 24

const THEME_CITIES: ThemeLocation[] = [
  { label: '北京', latitude: 39.9042, longitude: 116.4074 }, { label: '上海', latitude: 31.2304, longitude: 121.4737 },
  { label: '广州', latitude: 23.1291, longitude: 113.2644 }, { label: '深圳', latitude: 22.5431, longitude: 114.0579 },
  { label: '成都', latitude: 30.5728, longitude: 104.0668 }, { label: '重庆', latitude: 29.563, longitude: 106.5516 },
  { label: '杭州', latitude: 30.2741, longitude: 120.1551 }, { label: '武汉', latitude: 30.5928, longitude: 114.3055 },
  { label: '西安', latitude: 34.3416, longitude: 108.9398 }, { label: '南京', latitude: 32.0603, longitude: 118.7969 },
  { label: '天津', latitude: 39.0842, longitude: 117.2009 }, { label: '苏州', latitude: 31.2989, longitude: 120.5853 },
  { label: '青岛', latitude: 36.0671, longitude: 120.3826 }, { label: '厦门', latitude: 24.4798, longitude: 118.0894 },
  { label: '昆明', latitude: 24.8801, longitude: 102.8329 }, { label: '贵阳', latitude: 26.647, longitude: 106.6302 },
  { label: '南宁', latitude: 22.817, longitude: 108.3665 }, { label: '海口', latitude: 20.044, longitude: 110.1999 },
  { label: '三亚', latitude: 18.2528, longitude: 109.5119 }, { label: '长沙', latitude: 28.2282, longitude: 112.9388 },
  { label: '郑州', latitude: 34.7466, longitude: 113.6254 }, { label: '济南', latitude: 36.6512, longitude: 117.12 },
  { label: '沈阳', latitude: 41.8057, longitude: 123.4317 }, { label: '大连', latitude: 38.914, longitude: 121.6147 },
  { label: '哈尔滨', latitude: 45.8038, longitude: 126.5349 }, { label: '长春', latitude: 43.8171, longitude: 125.3235 },
  { label: '石家庄', latitude: 38.0428, longitude: 114.5149 }, { label: '太原', latitude: 37.8706, longitude: 112.5489 },
  { label: '合肥', latitude: 31.8206, longitude: 117.2272 }, { label: '福州', latitude: 26.0745, longitude: 119.2965 },
  { label: '南昌', latitude: 28.682, longitude: 115.8579 }, { label: '兰州', latitude: 36.0611, longitude: 103.8343 },
  { label: '西宁', latitude: 36.6171, longitude: 101.7782 }, { label: '银川', latitude: 38.4872, longitude: 106.2309 },
  { label: '乌鲁木齐', latitude: 43.8256, longitude: 87.6168 }, { label: '拉萨', latitude: 29.652, longitude: 91.1721 },
  { label: '呼和浩特', latitude: 40.8424, longitude: 111.749 }, { label: '香港', latitude: 22.3193, longitude: 114.1694 },
  { label: '澳门', latitude: 22.1987, longitude: 113.5439 }, { label: '台北', latitude: 25.033, longitude: 121.5654 },
  { label: '东京', latitude: 35.6762, longitude: 139.6503 }, { label: '首尔', latitude: 37.5665, longitude: 126.978 },
  { label: '新加坡', latitude: 1.3521, longitude: 103.8198 }, { label: '伦敦', latitude: 51.5074, longitude: -0.1278 },
  { label: '巴黎', latitude: 48.8566, longitude: 2.3522 }, { label: '纽约', latitude: 40.7128, longitude: -74.006 },
  { label: '洛杉矶', latitude: 34.0522, longitude: -118.2437 }, { label: '悉尼', latitude: -33.8688, longitude: 151.2093 }
]

const lightTokens = {
  colorPrimary: '#b84f32', colorInfo: '#b84f32', colorSuccess: '#397458', colorWarning: '#b47a24', colorError: '#b33b33',
  colorText: '#1c2924', colorTextSecondary: '#64716b', colorBgContainer: '#fffdf8', colorBorder: '#dcd7c9',
  borderRadius: 10, borderRadiusLG: 16, controlHeight: 40,
  fontFamily: '"Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", sans-serif'
}

const darkTokens = {
  ...lightTokens,
  colorPrimary: '#d97755', colorInfo: '#d97755', colorSuccess: '#68b58a', colorWarning: '#d6a252', colorError: '#e07168',
  colorText: '#f1eadb', colorTextSecondary: '#a9b8b1', colorBgContainer: '#17251f', colorBgElevated: '#1e3028',
  colorBgBase: '#101a16', colorBorder: '#34483f', colorFillSecondary: '#263a31'
}

const STATUS_LABELS: Record<DownloadTaskStatus, string> = {
  idle: '尚未开始',
  running: '正在下载原图',
  awaiting_login: '等待豆瓣登录',
  cancelling: '正在取消任务',
  completed: '下载完成',
  partial_failure: '部分项目未完成',
  failed: '任务无法开始',
  cancelled: '任务已取消'
}

const AUTH_LABELS: Record<AuthStatus['state'], string> = {
  not_logged_in: '豆瓣未登录',
  logged_in: '豆瓣已登录',
  login_required: '等待重新登录',
  login_window_open: '登录窗口已打开',
  session_not_persistent: '临时会话'
}

class ApiFailure extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }): T {
  if (result.ok) return result.value
  throw new ApiFailure(result.error.code, result.error.message)
}

function isActive(status: DownloadTaskStatus): boolean {
  return status === 'running' || status === 'awaiting_login' || status === 'cancelling'
}

function categoryLabel(category: ImageCategory): string {
  return CATEGORY_LABELS[category]
}

export default function App(): React.JSX.Element {
  const [themeLocation, setThemeLocation] = useState<ThemeLocation | null>(null)
  const [uiTheme, setUiTheme] = useState<UiTheme>(() => {
    const initial = currentSolarTheme(new Date(), null)
    document.documentElement.dataset.theme = initial
    return initial
  })
  useEffect(() => {
    const update = (): void => {
      const next = currentSolarTheme(new Date(), themeLocation)
      setUiTheme(next)
      document.documentElement.dataset.theme = next
    }
    update()
    const timer = window.setInterval(update, 30_000)
    return () => window.clearInterval(timer)
  }, [themeLocation])
  const dark = uiTheme === 'dark'
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        token: dark ? darkTokens : lightTokens,
        components: {
          Button: { primaryShadow: 'none', fontWeight: 600 },
          Input: { activeShadow: `0 0 0 3px ${dark ? 'rgba(217,119,85,.2)' : 'rgba(184,79,50,.12)'}` },
          Modal: { contentBg: dark ? '#17251f' : '#fffdf8' },
          Slider: { railSize: 5 }
        }
      }}
    >
      <AntApp><AppContent uiTheme={uiTheme} setThemeLocation={setThemeLocation} /></AntApp>
    </ConfigProvider>
  )
}

function AppContent({ uiTheme, setThemeLocation }: { uiTheme: UiTheme; setThemeLocation: (location: ThemeLocation | null) => void }): React.JSX.Element {
  const { message } = AntApp.useApp()
  const [input, setInput] = useState('')
  const [parsed, setParsed] = useState<ParseMovieResult | ParsePersonResult | ParseAlbumResult | ParseWebResult | null>(null)
  const [parsing, setParsing] = useState(false)
  const [searching, setSearching] = useState(false)
  const [searchResults, setSearchResults] = useState<SearchCandidate[] | null>(null)
  const [activeCategory, setActiveCategory] = useState<ImageCategory>('still')
  const [renderedCount, setRenderedCount] = useState(IMAGE_PAGE_SIZE)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [previewImage, setPreviewImage] = useState<MovieImage | null>(null)
  const [previewOriginal, setPreviewOriginal] = useState(true)
  const [settings, setSettings] = useState<UISettings>(DEFAULT_SETTINGS)
  const [rootDir, setRootDir] = useState('')
  const [snapshot, setSnapshot] = useState<DownloadSnapshot>(IDLE_SNAPSHOT)
  const [clockNow, setClockNow] = useState(() => Date.now())
  const [auth, setAuth] = useState<AuthStatus>(DEFAULT_AUTH)
  const [ready, setReady] = useState(false)
  const [themeModalOpen, setThemeModalOpen] = useState(false)
  const [locatingTheme, setLocatingTheme] = useState(false)
  const [customLatitude, setCustomLatitude] = useState('')
  const [customLongitude, setCustomLongitude] = useState('')

  useEffect(() => {
    let alive = true
    void Promise.all([api.getSettings(), api.getInitialSnapshot(), api.getAuthStatus()])
      .then(([settingsResult, snapshotResult, authResult]) => {
        if (!alive) return
        const loadedSettings = unwrap(settingsResult)
        const loadedSnapshot = unwrap(snapshotResult)
        setSettings(loadedSettings)
        setThemeLocation(loadedSettings.themeLocation)
        setRootDir(loadedSnapshot.rootDir || loadedSettings.recentDirectory || '')
        setSnapshot(loadedSnapshot)
        setClockNow(Date.now())
        setAuth(unwrap(authResult))
        setReady(true)
      })
      .catch((error: unknown) => {
        if (alive) message.error(error instanceof Error ? error.message : '应用初始化失败')
      })
    const unsubscribeSnapshot = api.onDownloadSnapshot((next) => {
      setSnapshot(next)
      setClockNow(Date.now())
    })
    const unsubscribeAuth = api.onAuthStatus((next) => setAuth(next))
    return () => {
      alive = false
      unsubscribeSnapshot()
      unsubscribeAuth()
    }
  }, [message])

  useEffect(() => {
    if (snapshot.status !== 'running') return
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [snapshot.status, snapshot.taskId])

  const taskActive = isActive(snapshot.status)
  const personInfo = parsed && 'person' in parsed ? parsed.person : null
  const albumInfo = parsed && 'album' in parsed ? parsed.album : null
  const webInfo = parsed && 'web' in parsed ? parsed.web : null
  const movieInfo = parsed && 'movie' in parsed ? parsed.movie : null
  const singleGallery = personInfo || albumInfo || webInfo
  const singleGalleryTitle = personInfo?.name ?? albumInfo?.name ?? webInfo?.title ?? null
  const imagesByCategory = useMemo(() => {
    const grouped: Record<ImageCategory, MovieImage[]> = { still: [], poster: [], wallpaper: [] }
    for (const image of parsed?.images ?? []) grouped[image.category].push(image)
    return grouped
  }, [parsed])
  const visibleImages = singleGallery ? parsed!.images : parsed ? imagesByCategory[activeCategory] : []
  const allGalleryImages = parsed?.images ?? []
  const displayedImages = visibleImages.slice(0, renderedCount)
  const selectedInGallery = allGalleryImages.filter((image) => selected.has(image.id)).length
  const allImagesSelected = allGalleryImages.length > 0 && selectedInGallery === allGalleryImages.length
  const themeCityOptions = [
    { value: '', label: '默认：设备时区的代表城市' },
    ...THEME_CITIES.map((city) => ({ value: city.label, label: `${city.label}（${city.latitude.toFixed(2)}, ${city.longitude.toFixed(2)}）` })),
    ...(settings.themeLocation && !THEME_CITIES.some((city) => city.label === settings.themeLocation?.label)
      ? [{ value: settings.themeLocation.label, label: `${settings.themeLocation.label}（${settings.themeLocation.latitude.toFixed(2)}, ${settings.themeLocation.longitude.toFixed(2)}）` }]
      : [])
  ]

  const parseReference = async (value: string, displayValue = value): Promise<void> => {
    const previousSearchResults = searchResults
    setInput(displayValue)
    setSearchResults(null)
    setParsing(true)
    try {
      const result = unwrap(await api.parseImages(value))
      setParsed(result)
      setSelected(new Set())
      setPreviewImage(null)
      setSnapshot(IDLE_SNAPSHOT)
      setActiveCategory('still')
      setRenderedCount(IMAGE_PAGE_SIZE)
      const successText = 'person' in result
        ? `已找到 ${result.person.name}，共 ${result.images.length} 张图片`
        : 'album' in result
          ? `已找到相册《${(result as ParseAlbumResult).album.name}》，共 ${result.images.length} 张图片`
          : 'web' in result
            ? `已解析网页《${(result as ParseWebResult).web.title}》，共 ${result.images.length} 张候选图片`
          : `已找到《${(result as ParseMovieResult).movie.name}》，共 ${result.images.length} 张图片`
      message.success(successText)
    } catch (error) {
      if (previousSearchResults) setSearchResults(previousSearchResults)
      message.error(error instanceof Error ? error.message : '解析失败')
    } finally {
      setParsing(false)
    }
  }

  const handleSearch = async (query: string): Promise<void> => {
    setSearchResults(null)
    setParsed(null)
    setSelected(new Set())
    setSnapshot(IDLE_SNAPSHOT)
    setSearching(true)
    try {
      const results = unwrap(await api.searchImages(query))
      setSearchResults(results)
      if (!results.length) message.info('没有找到匹配的电影或人物；若豆瓣网页登录后可见，请先登录豆瓣再重试')
    } catch (error) {
      message.error(error instanceof Error ? error.message : '搜索失败')
    } finally {
      setSearching(false)
    }
  }

  const handleParse = async (): Promise<void> => {
    const value = input.trim()
    if (!value) {
      message.warning('请输入豆瓣电影或人物名称、详情页链接或对应 ID')
      return
    }
    const directReference = /^\d+$/.test(value) || /^https?:\/\//i.test(value)
    if (directReference) await parseReference(value)
    else await handleSearch(value)
  }

  const toggleImage = (imageId: string, checked: boolean): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (checked) next.add(imageId)
      else next.delete(imageId)
      return next
    })
  }

  const changeCategory = (category: ImageCategory): void => {
    setActiveCategory(category)
    setRenderedCount(IMAGE_PAGE_SIZE)
  }

  const toggleAllImages = (checked: boolean): void => {
    setSelected((current) => {
      const next = new Set(current)
      for (const image of allGalleryImages) {
        if (checked) next.add(image.id)
        else next.delete(image.id)
      }
      return next
    })
  }

  const chooseDirectory = async (): Promise<void> => {
    try {
      const chosen = unwrap(await api.chooseDirectory())
      if (chosen) {
        setRootDir(chosen)
        setSettings((current) => ({ ...current, recentDirectory: chosen }))
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '无法选择目录')
    }
  }

  const updateConcurrency = async (value: number): Promise<void> => {
    setSettings((current) => ({ ...current, concurrency: value }))
    try {
      const updated = unwrap(await api.updateSettings({ concurrency: value }))
      setSettings(updated)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '设置保存失败')
    }
  }

  const saveThemeLocation = async (location: ThemeLocation | null): Promise<void> => {
    try {
      const updated = unwrap(await api.updateSettings({ themeLocation: location }))
      setSettings(updated)
      setThemeLocation(updated.themeLocation)
      setThemeModalOpen(false)
      message.success(location ? `主题将按${location.label}的日出日落切换` : '主题已恢复为设备时区代表城市')
    } catch (error) {
      message.error(error instanceof Error ? error.message : '主题位置保存失败')
    }
  }

  const locateThemeLocation = async (): Promise<void> => {
    if (locatingTheme) return
    setLocatingTheme(true)
    try {
      const location = unwrap(await api.locateTheme())
      const updated = unwrap(await api.updateSettings({ themeLocation: location }))
      setSettings(updated)
      setThemeLocation(updated.themeLocation)
      setThemeModalOpen(false)
      message.success(`自动定位成功：${location.label}`)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '自动定位暂时不可用，请手动选择城市或填写经纬度。')
    } finally {
      setLocatingTheme(false)
    }
  }

  const startDownload = async (): Promise<void> => {
    if (!parsed) return
    if (!rootDir) {
      message.warning('请先选择保存目录')
      return
    }
    if (!selected.size) {
      message.warning('请至少选择一张图片')
      return
    }
    try {
      const next = unwrap(await api.startDownload({ imageIds: [...selected], rootDir, concurrency: settings.concurrency }))
      setSnapshot(next)
      setClockNow(Date.now())
      if (next.status === 'failed' && next.error) message.error(next.error.message)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '无法开始下载')
    }
  }

  const cancelDownload = async (): Promise<void> => {
    try {
      setSnapshot(unwrap(await api.cancelDownload()))
      setClockNow(Date.now())
    } catch (error) {
      message.error(error instanceof Error ? error.message : '取消失败')
    }
  }

  const retryFailed = async (): Promise<void> => {
    try {
      setSnapshot(unwrap(await api.retryFailed()))
      setClockNow(Date.now())
    } catch (error) {
      message.error(error instanceof Error ? error.message : '重试失败')
    }
  }

  const requestLogin = async (): Promise<void> => {
    try {
      unwrap(await api.requestLogin())
    } catch (error) {
      message.error(error instanceof Error ? error.message : '无法打开登录窗口')
    }
  }

  const openDirectory = async (): Promise<void> => {
    try {
      const opened = unwrap(await api.openSaveDirectory())
      if (!opened) message.warning('保存目录尚未创建')
    } catch (error) {
      message.error(error instanceof Error ? error.message : '无法打开保存目录')
    }
  }

  const openSource = async (image: MovieImage): Promise<void> => {
    try {
      unwrap(await api.openSource(image.id))
    } catch (error) {
      message.error(error instanceof Error ? error.message : '无法打开来源页面')
    }
  }

  const handleAuthCommand = async (command: 'login' | 'logout' | 'clear'): Promise<void> => {
    try {
      if (command === 'login') {
        setAuth(unwrap(await api.login()))
        return
      }
      const next = command === 'logout' ? unwrap(await api.logout()) : unwrap(await api.clearSession())
      setAuth(next)
      if (command === 'logout') message.success('已退出豆瓣登录并清除本机会话')
    } catch (error) {
      message.error(error instanceof Error ? error.message : '会话操作失败')
    }
  }

  const authMenu: MenuProps['items'] = [
    { key: 'status', disabled: true, label: auth.persistent ? (auth.hasSavedSession ? '会话已加密保存' : '暂无已保存会话') : '本次登录不会持久保存' },
    { type: 'divider' },
    ...(auth.state !== 'logged_in'
      ? [{ key: 'login', icon: <LoginOutlined />, label: auth.state === 'login_window_open' ? '登录窗口已打开' : '登录豆瓣', disabled: auth.state === 'login_window_open' }]
      : []),
    { key: 'logout', icon: <LogoutOutlined />, label: '退出登录', disabled: auth.state === 'not_logged_in' },
    { key: 'clear', icon: <ClearOutlined />, label: '清除会话并重新登录' }
  ]

  const failedItems = snapshot.items.filter((item) => item.status === 'failed')
  const progressPercent = snapshot.counts.total ? Math.round((snapshot.counts.finished / snapshot.counts.total) * 100) : 0
  const remainingDownloadMs = estimateRemainingDownloadMs({
    status: snapshot.status,
    timing: snapshot.timing,
    completed: snapshot.counts.finished,
    total: snapshot.counts.total,
    now: clockNow
  })
  const remainingTimeText = remainingDownloadMs === null
    ? '正在估算剩余时间…'
    : remainingDownloadMs === 0
      ? '即将完成…'
      : remainingDownloadMs < 1000
        ? '预计还需不到 1 秒'
        : `预计还需 ${formatDownloadDuration(remainingDownloadMs)}`
  const totalDownloadTimeText = snapshot.timing.elapsedMs > 0 && snapshot.timing.elapsedMs < 1000
    ? '总用时不到 1 秒'
    : `总用时 ${formatDownloadDuration(snapshot.timing.elapsedMs)}`
  const previewUrl = previewImage ? api.previewUrl(previewImage.id, previewOriginal && previewImage.originalUrl ? 'original' : 'thumbnail') : ''
  const canRetry = snapshot.status === 'partial_failure' || snapshot.status === 'failed'

  if (!ready) {
    return <div className="boot-screen"><div className="boot-mark">D</div><Spin size="large" /><span>正在准备影像工作台…</span></div>
  }

  return (
    <div className="app-frame" data-theme={uiTheme}>
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">D</div>
          <div><div className="brand-name">银幕拾光</div><div className="brand-sub">DOUBAN ORIGINAL ARCHIVE</div></div>
        </div>
        <div className="topbar-right">
          <span className="local-note"><LockOutlined /> 原图直存 · 本地处理</span>
          <button className="theme-pill" data-testid="theme-location-button" onClick={() => setThemeModalOpen(true)}>
            <GlobalOutlined />
            <span>{settings.themeLocation ? `主题 · ${settings.themeLocation.label}` : `主题 · ${(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC').split('/').pop()?.replaceAll('_', ' ')}`}</span>
          </button>
          <Dropdown
            menu={{ items: authMenu, onClick: ({ key }) => { if (key === 'login' || key === 'logout' || key === 'clear') void handleAuthCommand(key) } }}
            trigger={['click']}
          >
            <button className={`auth-pill auth-${auth.state}`} data-testid="auth-status"><SafetyCertificateOutlined /><span>{AUTH_LABELS[auth.state]}</span></button>
          </Dropdown>
        </div>
      </header>

      <main className="main-shell">
        <section className={`hero ${parsed ? 'hero-compact' : ''}`}>
          <div className="hero-copy">
            <div className="eyebrow"><span /> FILM & PORTRAITS, KEPT FOREVER</div>
            <h1>{parsed ? (webInfo ? '继续挑选网页里的画面。' : albumInfo ? '继续挑选相册里的画面。' : personInfo ? '继续挑选影人的画面。' : '继续挑选你的画面。') : '把喜欢的画面，留在本地。'}</h1>
            {!parsed && <p>直接输入电影名或人名搜索候选，也可以粘贴豆瓣链接或任意公开网页链接。通用网页会过滤宽或高不足 600px 的图片。</p>}
          </div>
          <div className="search-row">
            <div className="search-box">
              <SearchOutlined className="search-icon" />
              <Input variant="borderless" size="large" data-testid="movie-input" value={input} onChange={(event) => setInput(event.target.value)} onPressEnter={() => void handleParse()} disabled={taskActive} placeholder="输入电影名、人名，或粘贴豆瓣详情页链接 / ID" aria-label="豆瓣电影名、人名、详情页链接或 ID" />
            </div>
            <Button type="primary" size="large" className="parse-button" data-testid="parse-button" icon={<SearchOutlined />} loading={parsing || searching} disabled={taskActive} onClick={() => void handleParse()}>解析图片</Button>
          </div>
          {parsed && movieInfo && (
            <div className="movie-strip" data-testid="movie-info">
              <div className="movie-emblem"><span>{movieInfo.name.slice(0, 1)}</span></div>
              <div className="movie-title-block">
                <div className="movie-kicker">DOUBAN SUBJECT · {movieInfo.id}</div>
                <h2>{movieInfo.name}</h2>
                <div className="movie-meta">{movieInfo.year && <span>{movieInfo.year}</span>}<span>{parsed.images.length} 张图片</span><span>仅下载原图</span></div>
              </div>
              <button className="source-link" onClick={() => { const first = parsed.images[0]; if (first) void openSource(first) }}><LinkOutlined /> 来源页面</button>
            </div>
          )}
          {parsed && personInfo && (
            <div className="movie-strip" data-testid="movie-info">
              <div className="movie-emblem"><span>{personInfo.name.slice(0, 1)}</span></div>
              <div className="movie-title-block">
                <div className="movie-kicker">DOUBAN PERSON · {personInfo.id}</div>
                <h2>{personInfo.name}</h2>
                <div className="movie-meta">{personInfo.englishName && <span>{personInfo.englishName}</span>}<span>{parsed.images.length} 张图片</span><span>仅下载原图</span></div>
              </div>
              <button className="source-link" onClick={() => { const first = parsed.images[0]; if (first) void openSource(first) }}><LinkOutlined /> 人物来源页</button>
            </div>
          )}
          {parsed && albumInfo && (
            <div className="movie-strip" data-testid="movie-info">
              <div className="movie-emblem"><span>{albumInfo.name.slice(0, 1)}</span></div>
              <div className="movie-title-block">
                <div className="movie-kicker">DOUBAN ALBUM · {albumInfo.id}</div>
                <h2>{albumInfo.name}</h2>
                <div className="movie-meta"><span>{parsed.images.length} 张图片</span><span>仅下载原图</span><span>直接保存到相册同名文件夹</span></div>
              </div>
              <button className="source-link" onClick={() => { const first = parsed.images[0]; if (first) void openSource(first) }}><LinkOutlined /> 相册来源页</button>
            </div>
          )}
          {parsed && webInfo && (
            <div className="movie-strip" data-testid="movie-info">
              <div className="movie-emblem"><span>{webInfo.title.slice(0, 1)}</span></div>
              <div className="movie-title-block">
                <div className="movie-kicker">WEB GALLERY · {webInfo.host}</div>
                <h2>{webInfo.title}</h2>
                <div className="movie-meta"><span>{parsed.images.length} 张候选图片</span><span>仅保留宽高均不低于 600px</span><span>仅下载原图</span></div>
              </div>
              <button className="source-link" onClick={() => { const first = parsed.images[0]; if (first) void openSource(first) }}><LinkOutlined /> 网页来源页</button>
            </div>
          )}
        </section>

        {!parsed && searchResults !== null && (
          <section className="search-results-panel" data-testid="search-results">
            <div className="search-results-head">
              <div>
                <div className="section-label">DOUBAN SEARCH</div>
                <h2>请选择要解析的电影或人物</h2>
              </div>
              <span data-testid="search-result-count">共 {searchResults.length} 个候选</span>
            </div>
            {searchResults.length === 0 ? (
              <div className="search-results-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有找到匹配的电影或人物" /></div>
            ) : (
              <div className="search-result-groups">
                {(['movie', 'person'] as const).map((type) => {
                  const group = searchResults.filter((candidate) => candidate.type === type)
                  if (!group.length) return null
                  return (
                    <div className="search-result-group" key={type} data-testid={`search-group-${type}`}>
                      <h3>{type === 'movie' ? '电影' : '人物'} <span>{group.length}</span></h3>
                      <div className="search-candidate-grid">
                        {group.map((candidate) => (
                          <button
                            key={`${candidate.type}-${candidate.id}`}
                            className="search-candidate"
                            data-testid={`search-candidate-${candidate.type}-${candidate.id}`}
                            onClick={() => void parseReference(candidate.reference, candidate.title)}
                          >
                            <span className="search-candidate-poster">
                              <img loading="lazy" src={api.previewUrl(candidate.previewId, 'thumbnail')} alt="" onError={(event) => { event.currentTarget.style.display = 'none' }} />
                              <b>{candidate.title.slice(0, 1)}</b>
                            </span>
                            <span className="search-candidate-copy">
                              <strong>{candidate.title}</strong>
                              <small>{candidate.year ? `${candidate.year} · ` : ''}{candidate.subtitle || candidate.id}</small>
                            </span>
                            <span className="search-candidate-arrow">选择 →</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        )}

        {!parsed && searchResults === null ? (
          <section className="landing-grid">
            <div className="steps-panel">
              <div className="section-label">HOW IT WORKS</div>
              <h2>三步，把电影或影人的画面收进文件夹。</h2>
              <div className="steps">
                <div className="step-card"><span className="step-no">01</span><div><strong>解析电影或人物</strong><p>电影链接继续解析三类图片；人物详情页链接解析该人物全部图片。</p></div></div>
                <div className="step-card"><span className="step-no">02</span><div><strong>挑选图片</strong><p>电影按三类展示；人物、相册与通用网页统一展示，通用网页过滤不足 600px 的图片。</p></div></div>
                <div className="step-card"><span className="step-no">03</span><div><strong>原图入库</strong><p>电影保留分类目录；人物、相册和网页原图直接保存到各自同名文件夹。</p></div></div>
              </div>
            </div>
            <div className="poster-composition" aria-hidden="true">
              <div className="poster-card poster-a"><span>STILL 01</span><div className="sun-disc" /></div>
              <div className="poster-card poster-b"><span>POSTER</span><div className="horizon" /></div>
              <div className="poster-card poster-c"><span>WALLPAPER</span><div className="light-beam" /></div>
              <div className="composition-caption">FILMS · PORTRAITS · ORIGINALS</div>
            </div>
          </section>
        ) : (
          <div className={`workspace ${snapshot.status !== 'idle' ? 'with-status' : ''}`}>
            <section className="gallery-panel">
              <div className="gallery-head">
                {singleGallery ? (
                  <div className="gallery-title"><strong>全部图片</strong><span data-testid="total-image-count">{visibleImages.length} 张</span></div>
                ) : (
                  <div className="category-tabs" role="tablist" aria-label="图片分类">
                    {IMAGE_CATEGORIES.map((category) => (
                      <button key={category} role="tab" aria-selected={activeCategory === category} data-testid={`tab-${category}`} className={`category-tab ${activeCategory === category ? 'active' : ''}`} onClick={() => changeCategory(category)}>
                        <span>{categoryLabel(category)}</span><b>{imagesByCategory[category].length}</b>
                      </button>
                    ))}
                  </div>
                )}
                <label className="select-all">
                  <Checkbox data-testid="select-all-images" checked={allImagesSelected} indeterminate={selectedInGallery > 0 && !allImagesSelected} disabled={allGalleryImages.length === 0 || taskActive} onChange={(event) => toggleAllImages(event.target.checked)}>
                    {singleGallery ? (allImagesSelected ? '取消全选' : '全选全部图片') : (allImagesSelected ? '取消全选三类' : '全选三类图片')}
                  </Checkbox>
                </label>
              </div>

              {visibleImages.length ? (
                <>
                  <div className="image-grid" data-testid="image-grid">
                  {displayedImages.map((image, index) => {
                    const isSelected = selected.has(image.id)
                    return (
                      <article key={image.id} className={`image-card ${isSelected ? 'selected' : ''}`} data-testid={`image-card-${image.id}`}>
                        <button className="image-stage" aria-label={`查看 ${image.id} 大图`} onClick={() => { setPreviewImage(image); setPreviewOriginal(true) }}>
                          <Image loading="lazy" src={api.previewUrl(image.id, 'thumbnail')} alt={`${singleGalleryTitle ?? categoryLabel(image.category)} ${index + 1}`} preview={false} fallback="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='300'%3E%3Crect width='100%25' height='100%25' fill='%23e7e0d3'/%3E%3C/svg%3E" />
                          {!image.originalUrl && <span className="no-original">原图地址缺失</span>}
                          <span className="view-hint"><PictureOutlined /> 查看大图</span>
                        </button>
                        <div className="image-info">
                          <button className={`pick-button ${isSelected ? 'picked' : ''}`} data-testid={`pick-${image.id}`} disabled={taskActive} onClick={() => toggleImage(image.id, !isSelected)} aria-pressed={isSelected}>
                            {isSelected ? <CheckOutlined /> : null}<span>{isSelected ? '已选' : '选择'}</span>
                          </button>
                          <div className="dimensions">{image.width && image.height ? `${image.width} × ${image.height}` : '原始尺寸待下载校验'}</div>
                        </div>
                      </article>
                    )
                  })}
                  </div>
                  {renderedCount < visibleImages.length && (
                    <div className="load-more-row">
                      <Button data-testid="load-more-images" onClick={() => setRenderedCount((count) => count + IMAGE_PAGE_SIZE)}>
                        加载更多{singleGallery ? '图片' : categoryLabel(activeCategory)}
                      </Button>
                      <span>已显示 {displayedImages.length} / {visibleImages.length} 张，逐批加载可降低访问频率</span>
                    </div>
                  )}
                </>
              ) : (
                <div className="empty-category" data-testid={singleGallery ? 'empty-images' : `empty-${activeCategory}`}>
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={singleGallery ? '这里暂时没有可浏览的图片（0 张图片）' : `这个分类暂时没有${categoryLabel(activeCategory)}（0 张图片）`} />
                </div>
              )}
            </section>

            {snapshot.status !== 'idle' && (
              <aside className="task-panel" data-testid="task-panel">
                <div className="task-heading"><div><div className="section-label">DOWNLOAD DESK</div><h3>{STATUS_LABELS[snapshot.status]}</h3></div><span className={`status-orb status-${snapshot.status}`} /></div>
                {snapshot.error && <div className="task-alert" role="alert"><ExclamationCircleOutlined /><span>{snapshot.error.message}</span></div>}
                {snapshot.status === 'awaiting_login' && <div className="login-callout" data-testid="login-required-banner"><LockOutlined /><div><strong>豆瓣要求登录</strong><p>请在独立窗口中完成登录。关闭窗口后任务仍会保留，可稍后继续。</p></div></div>}
                <div className="progress-block">
                  <div className="progress-top"><span>总体进度</span><strong>{progressPercent}%</strong></div>
                  <Progress percent={progressPercent} showInfo={false} strokeColor={uiTheme === 'dark' ? '#d97755' : '#b84f32'} trailColor={uiTheme === 'dark' ? '#2b4036' : '#e9e3d7'} />
                  <div className="progress-detail">已完成 {snapshot.counts.finished} / {snapshot.counts.total}</div>
                  {snapshot.status === 'running' && <div className="remaining-time" data-testid="remaining-download-time">{remainingTimeText}</div>}
                  {snapshot.status === 'awaiting_login' && <div className="remaining-time is-paused" data-testid="remaining-download-time">等待登录，剩余时间暂停</div>}
                </div>
                <div className="count-grid">
                  <div><b data-testid="count-success">{snapshot.counts.success}</b><span>成功</span></div>
                  <div><b data-testid="count-skipped">{snapshot.counts.skipped}</b><span>跳过</span></div>
                  <div className={snapshot.counts.failed ? 'has-failure' : ''}><b data-testid="count-failed">{snapshot.counts.failed}</b><span>失败</span></div>
                  <div><b>{snapshot.counts.cancelled}</b><span>取消</span></div>
                </div>
                {(snapshot.counts.downloading > 0 || snapshot.counts.retryWaiting > 0) && <div className="live-note"><Spin size="small" /><span>{snapshot.counts.downloading} 张正在获取{snapshot.counts.retryWaiting ? ` · ${snapshot.counts.retryWaiting} 张等待重试` : ''}</span></div>}
                {failedItems.length > 0 && <div className="failed-list"><div className="failed-title">未完成项目</div>{failedItems.map((item) => <div className="failed-row" key={item.id}><span>{singleGallery ? '原图' : categoryLabel(item.category)} · {item.title}</span><small>{item.errorMessage || '下载失败'}</small></div>)}</div>}
                <div className="task-actions">
                  {snapshot.status === 'awaiting_login' && <Button type="primary" icon={<LoginOutlined />} data-testid="relogin-button" onClick={() => void requestLogin()}>重新登录</Button>}
                  {taskActive && snapshot.status !== 'cancelling' && <Button danger icon={<StopOutlined />} data-testid="cancel-button" onClick={() => void cancelDownload()}>取消任务</Button>}
                  {canRetry && (failedItems.length > 0 || snapshot.status === 'failed') && <Button type="primary" icon={<ReloadOutlined />} data-testid="retry-button" onClick={() => void retryFailed()}>重试失败项</Button>}
                  {snapshot.status !== 'running' && snapshot.status !== 'cancelling' && (snapshot.movie || snapshot.person || snapshot.album || snapshot.web) && <Button icon={<FolderOpenOutlined />} data-testid="open-directory-button" onClick={() => void openDirectory()}>打开保存目录</Button>}
                </div>
                {snapshot.status === 'completed' && (
                  <div className="task-success" data-testid="task-completed">
                    <CheckOutlined />
                    <div><span>全部图片下载完成，原图已安全保存到本地。</span><strong data-testid="download-total-time">{totalDownloadTimeText}</strong></div>
                  </div>
                )}
              </aside>
            )}
          </div>
        )}
      </main>

      {parsed && (
        <footer className="action-dock">
          <div className="dock-inner">
            <div className="dock-selection"><span className="selection-count" data-testid="selected-count">{selected.size}</span><div><strong>已选图片</strong><small>只保存原图，不使用缩略图替代</small></div></div>
            <div className="dock-divider" />
            <div className="dock-directory">
              <div className="directory-copy"><span><FolderOpenOutlined /> 保存到</span><Tooltip title={rootDir || '尚未选择目录'}><strong data-testid="save-directory">{rootDir || '请选择保存目录'}</strong></Tooltip></div>
              <Button data-testid="choose-directory-button" disabled={taskActive} onClick={() => void chooseDirectory()}>选择目录</Button>
            </div>
            <div className="dock-settings"><SettingOutlined /><span>并发</span><Slider min={1} max={4} value={settings.concurrency} disabled={taskActive} onChange={(value: number) => setSettings((current) => ({ ...current, concurrency: value }))} onChangeComplete={(value: number) => void updateConcurrency(value)} style={{ width: 74, margin: '0 4px' }} tooltip={{ formatter: (value) => `${value} 路` }} /><b>{settings.concurrency}</b></div>
            <Button type="primary" size="large" className="download-button" data-testid="start-download-button" icon={<DownloadOutlined />} loading={snapshot.status === 'cancelling'} disabled={taskActive || selected.size === 0 || !rootDir} onClick={() => void startDownload()}>下载所选原图</Button>
          </div>
        </footer>
      )}

      <Modal open={themeModalOpen} onCancel={() => setThemeModalOpen(false)} footer={null} width={540} centered destroyOnHidden className="theme-location-modal" title="日出日落主题位置">
        <p className="theme-help">深色主题是否生效取决于当地真实经纬度。全国使用同一时区时，不同城市的实际日落可能相差很久。点击自动定位时，应用会向公网 IP 地理服务发起一次请求以获取近似城市与经纬度；应用只把返回的城市和坐标保存在本机，不保存公网 IP，也不会在后台持续定位或追踪。VPN、代理或运营商出口可能带来偏差，也可以手动选择城市或填写经纬度。</p>
        <div className="theme-auto">
          <Button block icon={<AimOutlined />} loading={locatingTheme} data-testid="auto-locate-location" onClick={() => void locateThemeLocation()}>自动定位当前电脑位置</Button>
          <small>仅在点击时请求一次，不使用 GPS，也不在后台定位。</small>
        </div>
        <label className="theme-field">
          <span>城市</span>
          <Select
            showSearch
            optionFilterProp="label"
            value={settings.themeLocation?.label ?? ''}
            options={themeCityOptions}
            onChange={(value: string) => {
              if (!value) {
                void saveThemeLocation(null)
                return
              }
              const selectedLocation = THEME_CITIES.find((city) => city.label === value)
                ?? (settings.themeLocation?.label === value ? settings.themeLocation : null)
              if (selectedLocation) void saveThemeLocation(selectedLocation)
            }}
          />
        </label>
        <div className="theme-custom">
          <label><span>纬度（-90 到 90）</span><Input type="number" value={customLatitude} onChange={(event) => setCustomLatitude(event.target.value)} placeholder="例如 30.67" /></label>
          <label><span>经度（-180 到 180）</span><Input type="number" value={customLongitude} onChange={(event) => setCustomLongitude(event.target.value)} placeholder="例如 104.07" /></label>
          <Button
            onClick={() => {
              const latitude = Number(customLatitude)
              const longitude = Number(customLongitude)
              if (customLatitude.trim() === '' || customLongitude.trim() === '' || !Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
                message.warning('请输入有效的纬度和经度')
                return
              }
              void saveThemeLocation({ label: `自定义 ${latitude.toFixed(2)}, ${longitude.toFixed(2)}`, latitude, longitude })
            }}
          >使用自定义位置</Button>
        </div>
        {settings.themeLocation && <Button type="link" onClick={() => void saveThemeLocation(null)}>恢复为设备时区代表城市</Button>}
      </Modal>

      <Modal open={previewImage !== null} onCancel={() => setPreviewImage(null)} footer={null} width={980} centered destroyOnHidden className="preview-modal" title={previewImage ? `${singleGalleryTitle ?? categoryLabel(previewImage.category)} · ${previewImage.id}` : ''}>
        {previewImage && (
          <div className="preview-layout" data-testid="preview-modal">
            <div className="preview-canvas"><img key={previewUrl} src={previewUrl} alt="大图预览" onError={() => { if (previewOriginal) setPreviewOriginal(false) }} /></div>
            <div className="preview-meta">
              <div><span>原始尺寸</span><strong>{previewImage.width && previewImage.height ? `${previewImage.width} × ${previewImage.height}` : '下载后自动校验'}</strong></div>
              <div><span>当前预览</span><strong>{previewOriginal && previewImage.originalUrl ? '原图' : '缩略图'}</strong></div>
              <Button icon={<LinkOutlined />} onClick={() => void openSource(previewImage)}>打开豆瓣来源页面</Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
