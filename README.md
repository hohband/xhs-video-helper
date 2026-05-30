# 🎬 XHS Video Helper

> 小红书网页视频提取助手 / A Chrome extension for extracting videos from Xiaohongshu (小红书) web pages.

[![Chrome Extension](https://img.shields.io/badge/Chrome%20Extension-Manifest%20V3-blue)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![GitHub Release](https://img.shields.io/github/v/release/hohband/xhs-video-helper?label=release)](https://github.com/hohband/xhs-video-helper/releases)

---

## ✨ Features / 功能特性

| Feature | 说明 |
|---------|------|
| 🔍 **Auto Video Detection** | 通过 Performance API、XHR/Fetch 拦截、DOM 扫描三种方式自动发现页面视频 |
| ⬇️ **One-Click Download** | 在视频旁注入下载按钮，点击即可下载 |
| 📦 **Batch Download** | Popup 弹窗支持一键下载当前页面检测到的所有视频 |
| 💧 **Watermark Removal** | 智能去除视频 URL 中的水印参数，获取更清晰的原始视频 |
| 🔄 **SPA Ready** | 自动监听小红书单页应用（SPA）路由变化，切换笔记时重新检测 |
| 📋 **Copy Link** | 支持复制视频原始链接到剪贴板 |

---

## 📥 Installation / 安装方法

### Option 1: Load Unpacked (Recommended / 推荐)

1. Download or clone this repository:
   ```bash
   git clone https://github.com/hohband/xhs-video-helper.git
   ```

2. Open Chrome and navigate to `chrome://extensions/`

3. Enable **Developer mode** (top-right corner)

4. Click **Load unpacked** and select the project folder

5. Done! Open any Xiaohongshu note page to start using.

### Option 2: Chrome Web Store

> 🚧 Coming soon...

---

## 🚀 Usage / 使用说明

### Download a Single Video / 下载单个视频

1. Open any Xiaohongshu note page (e.g. `https://www.xiaohongshu.com/explore/xxx`)
2. Hover over the video — a red **「下载视频」** button appears at the top-right corner
3. Click the button, and the video will be downloaded to your default download folder

### Batch Download / 批量下载

1. Click the extension icon in the toolbar to open the video list popup
2. The popup automatically detects all videos on the current page
3. Click **「全部下载」** to download all detected videos

### Copy Video Link / 复制视频链接

- In the popup video card, click the **copy link** icon to copy the video URL to clipboard

---

## 🏗️ Project Structure / 项目结构

```
xhs-video-helper/
├── manifest.json              # Chrome Extension Manifest V3
├── background/
│   └── background.js          # Service Worker - background script
├── content/
│   ├── content.js             # Content script - page injection & video detection
│   ├── content.css            # Content script styles - download button & toast
│   └── page-interceptor.js   # Page interceptor - XHR/Fetch hook
├── popup/
│   ├── popup.html             # Popup HTML structure
│   ├── popup.js               # Popup logic - video list & batch actions
│   └── popup.css              # Popup styles - dark theme
├── utils/
│   └── utils.js               # Shared utilities - URL handling & messaging
├── icons/
│   ├── icon16.png             # Extension icon (16x16)
│   ├── icon48.png             # Extension icon (48x48)
│   └── icon128.png            # Extension icon (128x128)
└── docs/                      # Documentation & debug logs
```

---

## 🔧 Technical Architecture / 技术架构

Built on **Chrome Extension Manifest V3**, three core components work together:

### 1. Background Service Worker

- **Network Interception**: Captures video CDN requests via `chrome.webRequest` API
- **Download Management**: Uses `chrome.downloads` API to execute video downloads
- **Message Relay**: Acts as the communication bridge between Content Script and Popup

### 2. Content Script

- **Triple Detection**:
  1. **Performance API** — listens for `resource` type performance entries
  2. **XHR/Fetch Interception** — hooks native request methods to parse video data from XHS API responses
  3. **DOM Scanning** — traverses `<video>` elements to extract `src` / `currentSrc`
- **UI Injection**: Dynamically creates download buttons and inserts them into video containers
- **SPA Adaptation**: Intercepts `history.pushState` / `replaceState` to auto-redetect on route change

### 3. Popup

- **Video Aggregation**: Merges DOM-detected videos from Content Script with network-captured videos from Background
- **State Management**: Tracks each video's download status (pending / downloading / done)
- **Batch Queue**: Sends download requests sequentially with 500ms intervals to avoid congestion

---

## ⚠️ Disclaimer / 免责声明

**English**: This tool is provided for **personal learning and research purposes only**. Please respect copyright — downloaded videos belong to their original creators. Do not use this tool for any commercial purpose or to infringe on the rights of others. Users are solely responsible for any legal consequences arising from the use of this tool.

**中文**：本工具仅用于**个人学习和研究目的**，请勿用于商业用途。下载的视频版权归原博主所有，请遵守相关法律法规，不得侵犯他人合法权益。因使用本工具产生的任何法律纠纷或后果，由使用者自行承担。

---

## 🐛 Bug Reports & Feature Requests

Found a bug or have an idea? Feel free to [open an issue](https://github.com/hohband/xhs-video-helper/issues)!

---

## 📄 License / 许可证

[MIT License](LICENSE)

---

## ⭐ Star History

If you find this project helpful, please consider giving it a star ⭐
