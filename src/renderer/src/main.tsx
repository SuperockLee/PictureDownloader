import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { resolveWindowTitle } from '../../shared/window-title'
import './styles.css'

// 窗口标题跟随系统语言：中文系统显示中文名，其他语言显示 PictureDownloader
document.title = resolveWindowTitle(navigator.language)

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
