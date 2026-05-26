# 小红书视频下载器

一款 Chrome 浏览器扩展，用于一键下载小红书（Xiaohongshu）笔记中的视频，支持批量下载和无水印视频提取。

[![Chrome Extension](https://img.shields.io/badge/Chrome%20Extension-Manifest%20V3-blue)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

---

## ✨ 功能特性

| 功能 | 说明 |
|------|------|
| 🔍 **自动视频检测** | 通过 Performance API、XHR/Fetch 拦截、DOM 扫描三种方式自动发现页面视频 |
| ⬇️ **一键下载** | 在视频旁注入下载按钮，点击即可下载 |
| 📦 **批量下载** | Popup 弹窗支持一键下载当前页面检测到的所有视频 |
| 💧 **无水印提取** | 智能去除视频 URL 中的水印参数，获取更清晰的原始视频 |
| 🔄 **SPA 适配** | 自动监听小红书单页应用（SPA）路由变化，切换笔记时重新检测 |
| 📋 **复制链接** | 支持复制视频原始链接到剪贴板 |

---

## 📸 使用截图

> 安装扩展后，打开小红书笔记页面，视频右上角会出现「下载视频」按钮。
>
> 点击浏览器工具栏的扩展图标，可打开视频列表弹窗进行批量操作。

---

## 🚀 安装方法

### 方式一：Chrome 应用商店（推荐）

> 待上架

### 方式二：开发者模式加载（本地安装）

1. 下载本项目源码
   ```bash
   git clone https://gitcode.com/hohband/xhs-video-downloader.git
   ```

2. 打开 Chrome 浏览器，进入扩展管理页面
   ```
   chrome://extensions/
   ```

3. 开启右上角「开发者模式」

4. 点击「加载已解压的扩展程序」，选择项目根目录

5. 安装完成，打开小红书页面即可使用

---

## 📖 使用说明

### 下载单个视频

1. 打开任意小红书笔记页面（如 `https://www.xiaohongshu.com/explore/xxx`）
2. 将鼠标悬停在视频上，右上角会出现红色的「下载视频」按钮
3. 点击按钮，视频将自动下载到浏览器默认下载目录

### 批量下载视频

1. 点击浏览器工具栏的扩展图标，打开视频列表弹窗
2. 弹窗会自动检测当前页面的所有视频
3. 点击「全部下载」按钮，依次下载所有检测到的视频

### 复制视频链接

- 在弹窗的视频卡片中，点击「复制链接」图标按钮，可将视频 URL 复制到剪贴板

---

## 🏗️ 项目结构

```
xhs-video-downloader/
├── manifest.json              # Chrome 扩展清单（Manifest V3）
├── background/
│   └── background.js          # Service Worker - 后台脚本
├── content/
│   ├── content.js             # 内容脚本 - 页面注入与视频检测
│   └── content.css            # 内容脚本样式 - 下载按钮 & Toast
├── popup/
│   ├── popup.html             # 弹窗 HTML 结构
│   ├── popup.js               # 弹窗逻辑 - 视频列表 & 批量操作
│   └── popup.css              # 弹窗样式 - 深色主题
├── utils/
│   └── utils.js               # 共享工具模块 - URL 处理 & 消息通信
└── icons/
    ├── icon16.png             # 扩展图标 (16x16)
    ├── icon48.png             # 扩展图标 (48x48)
    ├── icon128.png            # 扩展图标 (128x128)
    ├── generate_icons.js      # 图标生成脚本
    └── generate_png_icons.js  # PNG 图标批量生成
```

---

## 🔧 技术架构

本项目基于 **Chrome Extension Manifest V3** 架构，由三个核心组件协同工作：

### 1. Background Service Worker

- **网络拦截**：通过 `chrome.webRequest` API 捕获视频 CDN 请求（`xhscdn.com`、`sns-video.com`）
- **下载管理**：调用 `chrome.downloads` API 执行视频下载，追踪下载状态
- **消息中转**：作为 Content Script 与 Popup 之间的通信桥梁

### 2. Content Script

- **三重检测机制**：
  1. **Performance API** — 监听 `resource` 类型的性能条目，捕获视频加载请求
  2. **XHR/Fetch 拦截** — 重写原生请求方法，解析小红书 API 响应中的视频数据
  3. **DOM 扫描** — 遍历页面 `<video>` 元素，提取 `src` / `currentSrc`
- **UI 注入**：动态创建下载按钮并插入到视频容器内
- **SPA 适配**：拦截 `history.pushState` / `replaceState`，监听路由变化自动重新检测

### 3. Popup

- **视频聚合**：从 Content Script 获取 DOM 检测视频，从 Background 获取网络捕获视频，合并去重
- **状态管理**：追踪每个视频的下载状态（待下载 / 下载中 / 已完成）
- **批量队列**：依次发送下载请求，间隔 500ms 避免并发拥堵

### 共享工具模块 (XhsUtils)

- `isVideoUrl()` — 基于域名关键词和文件扩展名识别视频链接
- `tryRemoveWatermark()` — 移除 URL 中的水印参数（`watermark`、`wm`、`_wm` 等）
- `sanitizeFileName()` — 生成安全的下载文件名（作者_标题.mp4）
- `sendMessage()` — Promise 封装的 Chrome 消息通信

---

## 🛠️ 开发说明

### 本地开发

```bash
# 克隆项目
git clone https://gitcode.com/hohband/xhs-video-downloader.git
cd xhs-video-downloader

# 在 Chrome 中加载扩展（见安装方法）
# 修改代码后，在扩展管理页面点击刷新按钮即可生效
```

### 生成图标

```bash
# 生成 PNG 格式图标
node icons/generate_png_icons.js
```

### 文件说明

| 文件 | 行数 | 职责 |
|------|------|------|
| `background/background.js` | ~346 | Service Worker 后台逻辑 |
| `content/content.js` | ~768 | 页面注入、视频检测、DOM 操作 |
| `popup/popup.js` | ~501 | 弹窗交互、视频列表渲染 |
| `utils/utils.js` | ~212 | 工具函数、URL 处理 |
| `manifest.json` | ~48 | 扩展配置与权限声明 |

---

## ⚠️ 免责声明

1. **仅供学习交流**：本工具仅用于个人学习和研究目的，请勿用于商业用途。
2. **尊重版权**：下载的视频版权归原博主所有，请遵守相关法律法规，不得用于侵犯他人合法权益的行为。
3. **平台规则**：使用本工具时请遵守小红书的用户协议和社区规范。
4. **使用风险**：因使用本工具产生的任何法律纠纷或平台处罚，由使用者自行承担。

---

## 📄 许可证

[MIT License](LICENSE)

---

## 🙏 致谢

- 小红书（Xiaohongshu）平台及各位内容创作者
- Chrome Extensions 开发文档与社区
