# 银幕拾光 · 豆瓣电影图片下载器

基于 Electron、React、TypeScript 和 Ant Design 的桌面端 MVP。输入豆瓣电影详情页链接或纯数字电影 ID，浏览剧照、海报、壁纸，选择需要的内容并把原图保存到本地。

## 使用

```powershell
npm install
npm run dev
```

生产构建与启动：

```powershell
npm run build
npm start
```

Windows 安装包：

```powershell
npm run dist
```

保存结构固定为：

```text
<选择的根目录>/<电影名>/
├── 剧照/
├── 海报/
└── 壁纸/
```

## 已实现能力

- 严格规范化电影 ID 与 `movie.douban.com/subject/<id>/` 地址，拒绝其他主机与路径。
- 解析电影信息、JSON-LD/内嵌数据以及真实豆瓣照片列表；空分类返回 0 张。桌面详情页被 `sec.douban.com` 安全页拦截时，自动改用豆瓣官方移动站的影片、剧照、海报和壁纸公开接口，不执行或破解安全验证；图片统一使用同一豆瓣 CDN 的稳定 `img1` 原始对象地址，避开其他分片的错误重定向与临时拒绝。
- 通过受限 `app-media://` 协议预览缩略图与大图，使用有容量上限的磁盘缓存，并携带豆瓣图片 CDN 所需的正常 Referer 请求头。
- 流式写入应用专用 `.douban-tp-*.part` 临时文件并同步计算 SHA-256；JPEG、PNG、WebP、GIF 使用 `file-type` 与 Sharp 解码校验，豆瓣旧剧照实际返回的 BMP 使用独立结构校验器验证声明主体长度、DIB 头、调色板和像素数据，并允许豆瓣附加在 BMP 主体之后的元数据。
- 按 `Content-Disposition → 原图 URL → 图片 ID + 实际格式` 生成文件名；保留合法 Unicode，处理非法字符、保留设备名、长名称和浏览器式 ` (1)` 后缀。
- 每目录异步互斥，提交时先比较大小和哈希；相同图片跳过，不同图片选择新名称，使用硬链接或排他复制保证不覆盖。
- 显式任务状态机，支持并发 1–4、500 ms 请求间隔、响应头超时、响应体空闲超时、总超时、有限重试和 `Retry-After`。
- 仅在豆瓣明确要求登录时暂停并打开独立沙箱窗口；Cookie 只保存在隔离 Session，通过 Electron `safeStorage` 加密后原子落盘。
- 退出登录和清除会话会删除内存 Cookie 与加密文件；系统安全存储不可用时只保留内存会话。
- 设置通过 Zod 校验并原子写入；损坏文件会备份并恢复默认值。日志只包含白名单内的错误码、阶段、数量和耗时。

## 工程结构

```text
src/
├── main/
│   ├── app/          # 启动、运行时配置、控制器与安全日志
│   ├── auth/         # 隔离登录窗口、Cookie 过滤、加密会话
│   ├── douban/       # 输入规范化、页面适配器与解析服务
│   ├── downloads/    # 队列、限速、重试、取消与显式状态机
│   ├── filesystem/   # 命名、目录边界、图片校验、原子提交
│   ├── ipc/          # 经共享 Schema 校验的窄 IPC
│   ├── preview/      # 受控媒体映射与 LRU 缩略图缓存
│   └── settings/     # 原子 JSON 设置
├── preload/          # contextBridge 类型化桥接
├── renderer/         # React + Ant Design 界面
└── shared/           # DTO、Zod Schema、错误码和 API 类型
```

## 验证

```powershell
npm run typecheck
npm test
npm run build
npm run test:e2e
```

自动化测试不访问真实豆瓣：页面、响应和 JPEG/PNG/WebP/BMP 图片样本位于 `tests/fixtures/`，端到端测试使用本地模拟 HTTP 服务。

`npm run test:e2e` 需要在可创建桌面窗口的 Windows/macOS/Linux 会话中运行。当前仓库的 Windows 命令沙箱不能初始化 Electron 图形进程，因此在本环境执行时应从普通桌面终端启动；测试配置仅在未打包且显式设置 `DOUBAN_TP_E2E=1` 时生效，正式安装包不会接受重定向地址。

## 安全边界

- 主窗口和登录窗口都关闭 Node.js 集成、启用上下文隔离、保持 `webSecurity`；登录窗口不加载预加载脚本。
- 渲染进程不接触 Cookie、本地文件系统或任意远程 URL 请求，只提交图片 ID、保存根目录和并发数。
- 原图下载地址必须来自当前解析结果且位于受信任图片域；原图缺失时直接失败，不用缩略图替代。
- 临时文件与最终文件位于同一分类目录，失败、取消、重试和成功路径都会清理临时文件；下次任务也会清理无引用的应用专用残留。
- 应用不读取登录表单、不保存密码，也不尝试绕过验证码、权限或反爬限制。
