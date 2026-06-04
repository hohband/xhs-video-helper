# 抖音兼容性问题排查与修复实录

> 本文记录在为「短视频下载器」扩展增加抖音（douyin.com）支持过程中遇到的三类问题——**视频黑屏只有声音**、**检测到错误视频**、**下载得到 `.html`**——以及对应的根因分析与修复方案。涉及的核心知识点包括 MAIN/ISOLATED world 隔离、MSE 防篡改保护、SPA feed 流的「当前视频」识别，以及视频 CDN 防盗链。

适用版本：Manifest V3。涉及文件：`content/page-interceptor.js`、`content/content.js`、`utils/utils.js`、`background/background.js`、`manifest.json`、`rules/douyin_referer.json`。

---

## 背景架构

扩展用三层结构抓取视频：

| 层 | 运行环境 | 职责 |
|---|---|---|
| `page-interceptor.js` | **MAIN world**（与页面共享 JS 上下文） | 覆盖 `window.fetch` / `XMLHttpRequest`，扫描页面自身 API 响应；只读扫描 `__INITIAL_STATE__` / `RENDER_DATA`，结果用 `postMessage` 回传 |
| `content.js` | **ISOLATED world**（独立 JS 上下文，共享 DOM） | `PerformanceObserver` 被动捕获媒体资源、检测 `<video>`、注入下载按钮、与弹窗通信 |
| `background.js` | Service Worker | `webRequest` 被动抓取真实媒体 URL、执行 `chrome.downloads` 下载 |

这套结构原本是为小红书设计的，移植到抖音时暴露出一系列水土不服的问题。

---

## 问题一：激活扩展后，抖音视频黑屏、只有声音

### 现象
打开抖音网页版，视频只有声音、没有画面；**手动刷新一次后又恢复正常**。

### 根因
两个独立因素叠加：

1. **MAIN world 的全局对象篡改触发了播放器防护。**
   `page-interceptor.js` 在 MAIN world 覆盖了 `window.fetch` 与 `XMLHttpRequest.prototype.open/send`。抖音播放器内置防篡改检测——通过 `fetch.toString()` / `XMLHttpRequest.prototype.open.toString()` 是否包含 `[native code]` 判断原生函数是否被替换。一旦发现被 patch，播放器会禁用 MSE（Media Source Extensions）视频轨作为保护，于是音频照常、画面为黑。这正是「只有声音没有画面」的典型症状。

2. **首次加载时注入下载按钮的 DOM 改动打断了播放器初始化。**
   注入按钮需要给播放器容器设置 `position: relative` 并 `appendChild`。这次 DOM 变更恰好发生在播放器初始化阶段，导致首帧渲染失败；而刷新后时序错开，便不再复现——这解释了「刷新后恢复」的现象。

> 关键诊断线索：**「刷新后恢复」几乎总是指向首次加载阶段的时序/副作用问题**，而非纯粹的逻辑错误。

### 修复

**① 抖音下完全不碰页面全局对象。** 在 `page-interceptor.js` 入口判断域名，仅在非抖音站点安装 `fetch`/`XHR` 覆盖；抖音改为完全依赖被动手段：

```js
// 抖音播放器防篡改：发现 window.fetch / XHR 非原生即禁用视频轨。
const IS_DOUYIN = /(^|\.)douyin\.com$/i.test(location.hostname);

if (!IS_DOUYIN) {
  // 仅小红书安装 fetch/XHR 覆盖
  XMLHttpRequest.prototype.open = function (...) { ... };
  window.fetch = async function (...) { ... };
}
// 只读扫描 RENDER_DATA / __INITIAL_STATE__ 对两个平台都保留——它不篡改任何全局对象
```

抖音的视频 URL 改由两条被动通道获取，二者都**不接触页面全局对象**：
- `background.js` 的 `webRequest`（已存在，捕获 `media` 类型请求）
- `content.js` 的 `PerformanceObserver`

**② 抖音下不注入页面下载按钮。** 在 `content.js` 的 `injectDownloadButtons()` 开头对抖音早返回，从根上消除那次 DOM 改动。检测逻辑保持运行，下载改由弹窗完成。

```js
function injectDownloadButtons() {
  if (XhsUtils.detectPlatform(window.location.href) === 'douyin') {
    return; // 抖音不注入按钮，避免打断播放器初始化
  }
  ...
}
```

### 结果
首次加载即可正常播放，无需刷新。

---

## 问题二：检测到的视频不正确

### 现象
在抖音首页 feed 流中，弹窗里列出的视频与当前正在观看的不是同一个。

### 根因
1. **URL 模式不完整。** 原 `extractNoteId` / `isNotePage` 只识别 `douyin.com/video/(\d+)`。在 feed 流刷视频时 URL 是 `douyin.com/`，拿不到视频 ID，所有基于 ID 的去重/匹配全部失效。
2. **feed 流同时存在多个预加载视频。** 抖音会预加载上/下相邻视频，DOM 中同时存在多个 `<video>`。缺少「当前视频」概念时，代码会把所有捕获到的 URL 一股脑列出，自然包含错误条目。

### 修复

**① 扩展抖音 URL 识别**（`utils.js`）：在 `extractNoteId` / `isNotePage` / `isDouyinVideoPage` 中补充 `/note/(\d+)` 与首页弹窗播放的 `?modal_id=(\d+)`。

**② 只锁定「当前在播」的视频**（`content.js`）：

```js
// 居中可见 + 正在播放（或已有播放进度）= 当前观看的视频
function isLikelyActiveVideo(videoEl) {
  const rect = videoEl.getBoundingClientRect();
  if (rect.width < 120 || rect.height < 120) return false;
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const centerInView = cx >= 0 && cx <= innerWidth && cy >= 0 && cy <= innerHeight;
  if (!centerInView) return false;
  const playing = !videoEl.paused && !videoEl.ended && videoEl.readyState >= 2;
  return playing || videoEl.currentTime > 0;
}
```

`detectVideos` / `injectDownloadButtons` 通过 `getRelevantVideoElements()` 在抖音 feed 流只处理活跃视频；同时在 feed 场景跳过「合并所有网络捕获 URL」的步骤，避免把预加载的相邻视频混进列表。

**③ 监听视频切换信号。** feed 流上下滑动到的相邻视频通常已在 DOM 中，切换时**不会触发 MutationObserver**。改用媒体 `play` 事件（捕获阶段，因为媒体事件不冒泡）作为「当前视频已切换」的信号：

```js
function setupActiveVideoTracking() {
  if (XhsUtils.detectPlatform(location.href) !== 'douyin') return;
  document.addEventListener('play', () => scheduleRedetect(300), true);
}
```

---

## 问题三：下载下来的是 `.html` 而不是视频

### 现象
弹窗中点击下载，得到的文件是 `.html`。但视频在页面里能正常播放。

### 根因
弹窗下载链路是 `popup.js → chrome.runtime DOWNLOAD_VIDEO → background.js → chrome.downloads.download(url)`。

`chrome.downloads.download` 发起的是**浏览器级请求，不携带页面的 `Referer`**。而抖音视频 CDN（`douyinvod.com` 等）有**防盗链**：缺少合法 `Referer` 时，CDN 不返回视频，而是返回一个 HTML 拦截页——于是存盘得到 `.html`。

播放器之所以能正常播，是因为它自己的请求天然带着 `douyin.com` 的 `Referer`。

### 修复
用 `declarativeNetRequest` 给发往抖音 CDN 的请求补上 `Referer` 头。

`manifest.json`：

```jsonc
"permissions": ["downloads", "webRequest", "declarativeNetRequest", "storage", "activeTab"],
"declarative_net_request": {
  "rule_resources": [
    { "id": "douyin_referer", "enabled": true, "path": "rules/douyin_referer.json" }
  ]
}
```

`rules/douyin_referer.json`：

```json
[
  {
    "id": 1,
    "priority": 1,
    "action": {
      "type": "modifyHeaders",
      "requestHeaders": [
        { "header": "referer", "operation": "set", "value": "https://www.douyin.com/" }
      ]
    },
    "condition": {
      "requestDomains": ["douyinvod.com", "toutiaovod.com", "bytecdn.cn", "pstatp.com"],
      "resourceTypes": ["media", "other", "xmlhttprequest"]
    }
  }
]
```

### 关键取舍：只设 `Referer`，不设 `Origin`
最初的草案还设置了 `Origin` 头，但随即移除：

- `Origin` 参与 **CORS** 协商。给播放器自身的分片请求强行加 `Origin`，可能让 CDN 触发 CORS 拒绝，导致视频又黑屏——正是问题一想避免的回归。
- 防盗链只校验 `Referer`，`Origin` 并非必需。
- `Referer` 是浏览器**强制管理的「禁止修改」请求头**，页面 JS 既读不到也改不了，因此这条规则不会成为新的防篡改检测点；对播放器那些已带 `douyin.com` Referer 的请求，重设为同域属于**无副作用的 no-op**。

---

## 经验总结

1. **MAIN world 改全局对象是高风险操作。** 视频站点常有防篡改检测，覆盖 `fetch`/`XHR` 可能触发降级播放。能用被动手段（`webRequest`、`PerformanceObserver`、只读扫描 SSR 数据）就不要 monkey-patch 页面全局对象。
2. **「刷新后恢复」=首次加载副作用。** 这类现象优先怀疑注入时机、DOM 改动、初始化竞态，而非纯逻辑 bug。
3. **跨世界拦截要分清边界。** ISOLATED world 里 patch `fetch`/`XHR` 碰不到页面请求；页面请求只能在 MAIN world 或 `background` 的 `webRequest` 里看到。
4. **SPA feed 流没有「页面 = 单视频」的前提。** 必须显式建立「当前视频」概念（视口居中 + 播放态），并用 `play` 事件而非 MutationObserver 感知切换。
5. **视频 CDN 防盗链是下载失败的常见隐因。** 下载得到 HTML/小文件，先查 `Referer`/`Origin`/cookie；MV3 下用 `declarativeNetRequest` 补头是干净的解法，且要警惕 `Origin` 引入的 CORS 副作用。

---

## 后续可选改进

- **下载兜底**：若个别视频仍因 cookie 校验下载失败，可在 `chrome.downloads` 失败时退回到「在 douyin.com 页面上下文 `fetch` + blob」下载（天然带 Referer 与 cookie）。
- **数据源核实**：抖音 Web 端是否仍提供 `#RENDER_DATA` 需在真实页面确认；若已迁移到 `window._ROUTER_DATA` 等结构，需相应调整只读扫描逻辑。
