# 小红书视频下载器 - 调试记录

## 问题描述

在小红书视频页面打开扩展弹窗，显示：
> "未检测到视频" / "无法检测视频，请刷新小红书页面"

页面上的视频播放区域**没有出现红色的「下载视频」按钮**。

---

## 已尝试的修复

### Attempt 1: 移除无效 URL Pattern
**问题**: 加载扩展时报错 `*://sns-video.*.com/*` 不是有效的 URL pattern  
**修复**: 从 `manifest.json` 和 `background.js` 中删除 `*://sns-video.*.com/*`  
**结果**: ✅ 扩展可正常加载，但视频检测问题未解决

---

### Attempt 2: 适配新版页面结构（CSS-in-JS 随机类名）
**假设**: 小红书使用了 CSS-in-JS 随机类名，导致原有的 class-based 选择器失效  
**修复**:
- 重写 `extractPageVideoInfo()`，增加四层回退策略（`__INITIAL_STATE__` → JSON-LD → SSR script → DOM 启发式）
- 替换 `injectDownloadButtons()` 中的 class 选择器为 `findVideoContainer()`（基于宽高比例检测）
- 更新 MutationObserver 不依赖随机类名
- 更新 CSS hover 选择器使用 `:has()`
**结果**: ❌ 视频检测问题未解决（仍然显示"未检测到视频"）

---

### Attempt 3: 排除非视频静态资源 & 噪声文本
**问题**: 之前检测到了 134 个"视频"，但都是图片/CSS/JS，标题显示为"沪ICP备"  
**修复**:
- `isVideoUrl()`: 添加 `NON_VIDEO_EXTENSIONS` 黑名单排除图片/CSS/JS
- `isVideoUrl()`: `xhscdn` 域名需要更严格的路径匹配
- `sanitizeFileName()`: 强制 `.mp4` 后缀
- `extractPageVideoInfo()`: 添加 `NOISE_TEXTS` 黑名单过滤备案信息
**结果**: ❌ 视频检测问题恶化——现在一个都检测不到了（从 134 个假视频变成 0 个）

---

### Attempt 4: 支持 Shadow DOM & Canvas， broaden 域名匹配
**假设**: Content Script 的 `matches` 只匹配 `www.xiaohongshu.com`，用户可能访问不带 www 的域名；或者视频在 Shadow DOM / Canvas 中  
**修复**:
- `manifest.json`: `matches` 增加 `*://xiaohongshu.com/*` 和 `*://*.xiaohongshu.com/*`
- `content.js`: 添加 `querySelectorAllDeep()` 遍历 Shadow DOM
- `content.js`: 添加 Canvas 播放器检测
- `content.js`: 重构 `injectDownloadButtons()`
**结果**: ❌ 仍然"未检测到视频"

---

### Attempt 5: 恢复缺失常量
**问题**: 运行时报错 `VIDEO_URL_KEYWORDS is not defined`  
**修复**: 恢复 `VIDEO_URL_KEYWORDS` 常量定义  
**结果**: ✅ 报错消失，但视频检测问题依旧

---

## 当前状态

- 扩展可以正常加载，无报错
- 在小红书视频页面打开弹窗 → "未检测到视频"
- 页面视频区域**没有出现下载按钮**

---

## 下一步诊断方向

### 方向 A: Content Script 是否真的注入了？
- 在小红书页面按 F12 → Console，看是否有 `[XHS下载器]` 开头的日志
- 如果没有，说明 Content Script 根本没注入（matches 仍有问题 / 页面是 iframe / 其他域名）

### 方向 B: 页面上到底有没有 `<video>` 标签？
- 在 Console 执行 `document.querySelectorAll('video').length`
- 如果返回 0，说明小红书使用了非 video 标签播放（Canvas / WebGL / iframe / blob iframe）

### 方向 C: 网络拦截是否生效？
- 在 Console 看是否有 `[XHS下载器] webRequest 捕获` 或 `[XHS下载器] Performance API 捕获` 日志
- 如果没有，可能是 host_permissions 或背景脚本问题

### 方向 D: 页面 URL 到底是什么？
- 用户可能打开的是小红书 App 内嵌页、小程序、或其他域名
- 需要确认实际 URL

---

## 需要用户提供的信息

1. **浏览器地址栏的完整 URL**（如 `https://www.xiaohongshu.com/explore/xxx`）
2. **F12 → Console 中 `[XHS下载器]` 开头的所有日志**（截图或复制文本）
3. **F12 → Elements 面板，搜索 `video` 标签的结果**（页面上有没有 `<video>` 元素）

---

## Attempt 6: 修复 isVideoUrl 严格性、findVideoContainer 比例范围、blob URL 兜底

**分析**: 经过代码审查，发现三个连锁问题：

1. `isVideoUrl()` 对 `xhscdn` 域名要求路径必须包含 `video/stream/media/play` 或长哈希，
   导致大量合法视频 URL 被过滤，连带导致 `findRealUrlForBlob()` 和 PerformanceObserver 失效。

2. `findVideoContainer()` 的宽高比例限制为 `0.5 ~ 1.2`，排除了常见的 16:9 横屏视频（1.78）。

3. `extractVideoInfoFromElement()` 在 blob URL 找不到真实 URL 时直接返回 null，
   没有兜底保留机制。

**修复计划**:
- 放宽 `isVideoUrl()`：恢复 `xhscdn` 宽松匹配，仅排除明确的图片/CSS/JS 后缀
- 放宽 `findVideoContainer()`：比例范围扩展到 `0.4 ~ 2.0`（覆盖 9:16 ~ 16:9）
- 增加 blob URL 兜底：如果找不到真实 URL，仍然保留视频信息，使用网络捕获的最新 URL
