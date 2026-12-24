import React from 'react'
import ReactDOM from 'react-dom/client'
import { App as AntApp, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import App from './App'
import './styles.css'

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: '#b84f32',
          colorInfo: '#b84f32',
          colorSuccess: '#397458',
          colorWarning: '#b47a24',
          colorError: '#b33b33',
          colorText: '#1c2924',
          colorTextSecondary: '#64716b',
          colorBgContainer: '#fffdf8',
          colorBorder: '#dcd7c9',
          borderRadius: 10,
          borderRadiusLG: 16,
          controlHeight: 40,
          fontFamily: '"Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", sans-serif'
        },
        components: {
          Button: { primaryShadow: 'none', fontWeight: 600 },
          Input: { activeShadow: '0 0 0 3px rgba(184,79,50,.12)' },
          Modal: { contentBg: '#fffdf8' },
          Slider: { railSize: 5 }
        }
      }}
    >
      <AntApp>
        <App />
      </AntApp>
    </ConfigProvider>
  </React.StrictMode>
)
