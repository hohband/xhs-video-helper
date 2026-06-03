/**
 * Content Script - 视频检测与提取
 * 注入小红书/抖音页面，自动检测视频元素，提取下载链接，注入下载按钮
 */

(() => {
  'use strict';

  /** 已检测到的视频信息缓存（不含 DOM 引用，可安全序列化） */
  let detectedVideos = [];

  /** 视频元素映射：videoId -> HTMLVideoElement（仅内部使用，不传递到外部） */
  const videoElementMap = new Map();

  /** MutationObserver 实例 */
  let observer = null;

  /** 页面状态标记 */
  let currentPageUrl = '';

  /** 当前 SPA 页面开始时间（performance.now），用于排除上一条笔记残留的资源记录 */
  let currentPageStartedAt = 0;

  /** 页面主世界拦截器状态 */
  let pageInterceptorInjected = false;

  /** DOM 初始化状态 */
  let domInitialized = false;

  /** 已处理的视频元素集合 */
  let processedElements = new WeakSet();

  /** 网络请求捕获的视频 URL 缓存 */
  const capturedVideoUrls = new Map();

  /**
   * 初始化 Content Script
   */
  function init() {
    currentPageUrl = window.location.href;
    currentPageStartedAt = performance.now();
    console.log('[短视频下载器] Content Script 已加载');

    // 注入网络请求拦截
    injectNetworkInterceptor();

    // 监听 SPA 路由变化
    setupNavigationListener();

    // 监听来自 Popup / Background 的消息
    setupMessageListener();

    runWhenBodyReady(() => {
      if (domInitialized) return;
      domInitialized = true;

      // 初始检测
      setTimeout(() => {
        detectVideos();
      }, 1500);

      // 监听 DOM 变化
      setupMutationObserver();

      // 注入下载按钮
      injectDownloadButtons();
    });
  }

  /**
   * 等待 document.body 可用后执行 DOM 相关逻辑
   * @param {Function} callback
   */
  function runWhenBodyReady(callback) {
    if (document.body) {
      callback();
      return;
    }
    document.addEventListener('DOMContentLoaded', callback, { once: true });
  }

  /**
   * 注入网络请求拦截器
   * 通过 Performance API 和 XHR/Fetch 拦截捕获视频请求
   */
  function injectNetworkInterceptor() {
    injectPageInterceptor();
    setupPageInterceptorBridge();

    // 方案 A：Performance API 获取网络请求中的视频资源
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (isPerformanceVideoEntry(entry)) {
            const url = entry.name;
            if (upsertCapturedVideo({ url }, 'performance')) {
              console.log('[短视频下载器] Performance API 捕获视频 URL:', url);
            }
          }
        }
      });
      observer.observe({ entryTypes: ['resource'] });
    } catch (e) {
      console.warn('[短视频下载器] PerformanceObserver 不可用:', e);
    }

    // 方案 C：拦截 XHR 响应，解析 API 中的视频数据
    interceptXHR();

    // 方案 C 补充：拦截 Fetch 响应
    interceptFetch();
  }

  /**
   * Performance API 中 poster 等静态资源也可能由 video 发起，需先排除。
   * @param {PerformanceResourceTiming} entry
   * @returns {boolean}
   */
  function isPerformanceVideoEntry(entry) {
    if (!entry?.name || isClearlyNonVideoUrl(entry.name)) return false;
    return entry.initiatorType === 'video' || XhsUtils.isVideoUrl(entry.name);
  }

  /**
   * 判断 URL 是否明确为非视频静态资源
   * @param {string} url
   * @returns {boolean}
   */
  function isClearlyNonVideoUrl(url) {
    if (!url || typeof url !== 'string') return true;
    const pathPart = url.toLowerCase().split('?')[0];
    return /\.(jpg|jpeg|png|gif|webp|svg|ico|css|js|woff|woff2|ttf|html|json)$/.test(pathPart);
  }

  /**
   * 注入页面主世界拦截器，捕获页面自身 fetch/XHR 返回的视频 URL
   */
  function injectPageInterceptor() {
    if (pageInterceptorInjected) return;
    pageInterceptorInjected = true;

    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('content/page-interceptor.js');
    script.async = false;
    script.onload = () => script.remove();

    const parent = document.documentElement || document.head || document.body;
    if (parent) {
      parent.appendChild(script);
    } else {
      document.addEventListener('DOMContentLoaded', () => {
        (document.documentElement || document.head || document.body)?.appendChild(script);
      }, { once: true });
    }
  }

  /**
   * 接收页面主世界拦截器发送的视频 URL
   */
  function setupPageInterceptorBridge() {
    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      const message = event.data;
      if (!message || message.source !== 'xhs-video-downloader-page' || message.type !== 'VIDEO_URLS_FOUND') {
        return;
      }

      const videos = Array.isArray(message.videos) ? message.videos : [];
      let hasNewVideo = false;

      for (const vInfo of videos) {
        if (upsertCapturedVideo(vInfo, 'page-api', { apiUrl: message.apiUrl || '' })) {
          console.log('[短视频下载器] 页面请求中提取视频 URL:', vInfo.url);
          hasNewVideo = true;
        }
      }

      if (hasNewVideo) {
        detectVideos();
        injectDownloadButtons();
      }
    });
  }

  /**
   * 写入网络/API 捕获的视频候选。相同 URL 后到的结构化信息可以补齐先到的 performance 条目。
   * @param {object} vInfo
   * @param {string} source
   * @param {object} extra
   * @returns {boolean} 是否新增或改善了候选
   */
  function upsertCapturedVideo(vInfo, source, extra = {}) {
    if (!vInfo?.url || !XhsUtils.isVideoUrl(vInfo.url)) return false;

    const cleanUrl = XhsUtils.tryRemoveWatermark(vInfo.url);
    const candidate = {
      ...vInfo,
      ...extra,
      url: cleanUrl,
      originalUrl: vInfo.originalUrl || vInfo.url,
      noWatermark: Boolean(vInfo.noWatermark || cleanUrl !== vInfo.url),
      source: source || vInfo.source || 'network',
      pageUrl: window.location.href,
      pageNoteId: XhsUtils.extractNoteId(window.location.href) || '',
      timestamp: Date.now()
    };

    const existing = capturedVideoUrls.get(cleanUrl);
    if (!existing) {
      capturedVideoUrls.set(cleanUrl, candidate);
      return true;
    }

    const [merged] = XhsUtils.deduplicateVideos([existing, candidate]);
    const changed = JSON.stringify(merged) !== JSON.stringify(existing);
    if (changed) {
      capturedVideoUrls.set(cleanUrl, {
        ...existing,
        ...merged,
        timestamp: candidate.timestamp
      });
    }
    return changed;
  }

  /**
   * 拦截 XMLHttpRequest 响应
   */
  function interceptXHR() {
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...args) {
      this._xhsUrl = url;
      return originalOpen.call(this, method, url, ...args);
    };

    XMLHttpRequest.prototype.send = function (...args) {
      this.addEventListener('load', function () {
        try {
          const url = this._xhsUrl || '';
          // 检测小红书/抖音 API 响应中的视频数据
          if (url.includes('xhscdn') || url.includes('sns-video') || url.includes('note/') || url.includes('feed') ||
              url.includes('aweme/') || url.includes('douyinvod') || url.includes('bytecdn')) {
            const contentType = this.getResponseHeader('content-type') || '';
            if (contentType.includes('application/json')) {
              const responseText = this.responseText;
              if (responseText) {
                extractVideoUrlsFromApiResponse(responseText, url);
              }
            }
          }
        } catch (e) {
          // 静默处理错误
        }
      }, { once: true });
      return originalSend.apply(this, args);
    };
  }

  /**
   * 拦截 Fetch 响应
   */
  function interceptFetch() {
    const originalFetch = window.fetch;
    window.fetch = async function (...args) {
      const response = await originalFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
        if (url.includes('note/') || url.includes('feed') || url.includes('homefeed') ||
            url.includes('aweme/') || url.includes('douyinvod') || url.includes('bytecdn')) {
          const cloned = response.clone();
          cloned.text().then((text) => {
            extractVideoUrlsFromApiResponse(text, url);
          }).catch(() => {});
        }
      } catch (e) {
        // 静默处理错误
      }
      return response;
    };
  }

  /**
   * 从 API 响应文本中提取视频 URL
   * @param {string} responseText - API 响应文本
   * @param {string} apiUrl - API URL
   */
  function extractVideoUrlsFromApiResponse(responseText, apiUrl) {
    try {
      const data = JSON.parse(responseText);
      const videoUrls = findVideoUrlsInObject(data);
      for (const vInfo of videoUrls) {
        if (upsertCapturedVideo(vInfo, 'api', { apiUrl })) {
          console.log('[短视频下载器] API 响应中提取视频 URL:', vInfo.url);
        }
      }
    } catch (e) {
      // 非 JSON 响应，忽略
    }
  }

  /**
   * 递归查找对象中的视频 URL
   * @param {any} obj - 待搜索的对象
   * @param {number} depth - 递归深度
   * @returns {Array} 找到的视频信息列表
   */
  function findVideoUrlsInObject(obj, depth = 0, context = {}) {
    const results = [];
    if (depth > 10 || !obj) return results;

    if (typeof obj === 'string') {
      if (XhsUtils.isVideoUrl(obj)) {
        const cleanUrl = XhsUtils.tryRemoveWatermark(obj);
        results.push({
          url: cleanUrl,
          originalUrl: obj,
          noWatermark: cleanUrl !== obj,
          ...context
        });
      }
      return results;
    }

    if (Array.isArray(obj)) {
      for (const item of obj) {
        results.push(...findVideoUrlsInObject(item, depth + 1, context));
      }
      return results;
    }

    if (typeof obj === 'object') {
      const nextContext = extractVideoContext(obj, context);
      // 检查常见的小红书/抖音视频数据结构字段
      const videoKeys = ['url', 'stream_url', 'streamUrl', 'master_url',
                         'masterUrl', 'backup_urls', 'backupUrls',
                         'video_url', 'videoUrl', 'media_url', 'mediaUrl',
                         'mp4_url', 'h264_url', 'h265_url', 'play_url',
                         'download_url', 'main_url', 'url_default', 'url_list',
                         'origin_video_key', 'consumer', 'origin_video',
                         'no_watermark',
                         // 抖音字段
                         'play_addr', 'download_addr', 'bit_rate',
                         'play_api', 'download_suffix_logo_addr'];

      for (const key of videoKeys) {
        if (obj[key]) {
          if (typeof obj[key] === 'string' && XhsUtils.isVideoUrl(obj[key])) {
            const cleanUrl = XhsUtils.tryRemoveWatermark(obj[key]);
            results.push({
              url: cleanUrl,
              originalUrl: obj[key],
              noWatermark: cleanUrl !== obj[key],
              ...nextContext
            });
          } else if (Array.isArray(obj[key])) {
            for (const item of obj[key]) {
              const url = typeof item === 'string' ? item : (item?.url || item?.master_url || item?.masterUrl || item?.video_url || item?.videoUrl || '');
              if (XhsUtils.isVideoUrl(url)) {
                const cleanUrl = XhsUtils.tryRemoveWatermark(url);
                results.push({
                  url: cleanUrl,
                  originalUrl: url,
                  noWatermark: cleanUrl !== url,
                  ...nextContext
                });
              }
            }
          } else if (typeof obj[key] === 'object' && obj[key]) {
            const subUrl = obj[key].url || obj[key].master_url || obj[key].masterUrl || obj[key].video_url || obj[key].videoUrl || '';
            if (XhsUtils.isVideoUrl(subUrl)) {
              const cleanUrl = XhsUtils.tryRemoveWatermark(subUrl);
              results.push({
                url: cleanUrl,
                originalUrl: subUrl,
                noWatermark: cleanUrl !== subUrl,
                ...nextContext
              });
            }
          }
        }
      }

      // 递归搜索其他字段
      for (const value of Object.values(obj)) {
        if (typeof value === 'object' || Array.isArray(value)) {
          results.push(...findVideoUrlsInObject(value, depth + 1, nextContext));
        }
      }
    }

    return results;
  }

  /**
   * 从当前对象提取可继承的视频元信息
   * @param {object} obj
   * @param {object} context
   * @returns {object}
   */
  function extractVideoContext(obj, context = {}) {
    const noteId = firstTrustedNoteId(obj);
    const title = firstNonEmpty(
      obj.note_card?.display_title,
      obj.note_card?.title,
      obj.noteCard?.displayTitle,
      obj.noteCard?.title,
      obj.display_title,
      obj.displayTitle,
      obj.title,
      obj.desc,
      // 抖音字段
      obj.aweme_detail?.desc,
      obj.aweme?.desc
    );
    const author = firstNonEmpty(
      obj.user?.nickname,
      obj.user?.nick_name,
      obj.user?.name,
      obj.author?.nickname,
      obj.author?.name,
      obj.note_card?.user?.nickname,
      obj.note_card?.user?.nick_name,
      obj.noteCard?.user?.nickname,
      // 抖音字段
      obj.aweme?.author?.nickname,
      obj.aweme_detail?.author?.nickname
    );
    const cover = firstVideoCover(obj);
    const hasCardScope = Boolean(
      noteId ||
      obj.note_card ||
      obj.noteCard ||
      obj.video ||
      obj.video_info ||
      obj.videoInfo ||
      obj.aweme ||
      obj.aweme_detail ||
      (title && cover)
    );

    return {
      noteId: noteId || context.noteId || '',
      noteIdTrusted: Boolean(noteId || context.noteIdTrusted),
      noteIdSource: noteId ? 'explicit' : (context.noteIdSource || ''),
      title: title || context.title || '',
      author: author || context.author || '',
      cover: hasCardScope && cover ? cover : (context.cover || '')
    };
  }

  /**
   * 只接受小红书明确笔记字段或抖音 aweme_id，不使用裸 id，避免把列表/容器 id 当作 noteId。
   * @param {object} obj
   * @returns {string}
   */
  function firstTrustedNoteId(obj) {
    return firstNonEmpty(
      obj.note_id,
      obj.noteId,
      obj.note_card?.note_id,
      obj.note_card?.noteId,
      obj.noteCard?.note_id,
      obj.noteCard?.noteId,
      obj.note?.note_id,
      obj.note?.noteId,
      // 抖音字段
      obj.aweme_id,
      obj.aweme?.aweme_id,
      obj.aweme_detail?.aweme_id
    );
  }

  /**
   * 获取第一个非空值
   * @param {...any} values
   * @returns {string}
   */
  function firstNonEmpty(...values) {
    for (const value of values) {
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (typeof value === 'number') return String(value);
    }
    return '';
  }

  /**
   * 从常见小红书/抖音字段中获取封面图
   * @param {object} obj
   * @returns {string}
   */
  function firstVideoCover(obj) {
    const candidates = [
      obj.cover,
      obj.cover?.url,
      obj.cover?.url_default,
      obj.cover?.urlDefault,
      obj.cover?.url_pre,
      obj.image,
      obj.image?.url,
      obj.note_card?.cover,
      obj.note_card?.cover?.url,
      obj.noteCard?.cover,
      obj.video?.cover,
      obj.video?.cover?.url,
      obj.video_info?.cover,
      obj.videoInfo?.cover,
      // 抖音字段
      obj.aweme?.video?.cover?.url_list?.[0],
      obj.aweme?.video?.origin_cover?.url_list?.[0],
      obj.aweme_detail?.video?.cover?.url_list?.[0],
      obj.aweme_detail?.video?.origin_cover?.url_list?.[0]
    ];

    const imageLists = [obj.image_list, obj.imageList, obj.images, obj.note_card?.image_list, obj.noteCard?.imageList];
    for (const list of imageLists) {
      if (Array.isArray(list) && list.length > 0) {
        candidates.push(list[0]?.url, list[0]?.url_default, list[0]?.urlDefault, list[0]?.url_pre, list[0]?.trace_id);
      }
    }

    for (const candidate of candidates) {
      const url = normalizeCoverUrl(candidate);
      if (url) return url;
    }
    return '';
  }

  /**
   * 标准化封面 URL，排除视频资源
   * @param {any} value
   * @returns {string}
   */
  function normalizeCoverUrl(value) {
    const url = typeof value === 'string' ? value : '';
    if (!url || XhsUtils.isVideoUrl(url)) return '';
    if (/(avatar|icon|sprite|logo|placeholder)/i.test(url)) return '';
    if (url.startsWith('//')) return `https:${url}`;
    if (/^https?:\/\//i.test(url) || url.startsWith('data:image/')) return url;
    return '';
  }

  /**
   * 递归遍历 Shadow DOM 查找元素
   * @param {string} selector - CSS 选择器
   * @returns {Array<HTMLElement>}
   */
  function querySelectorAllDeep(selector) {
    const results = [];
    // 遍历常规 DOM
    document.querySelectorAll(selector).forEach(el => results.push(el));
    // 遍历所有 Shadow Root
    const allElements = document.querySelectorAll('*');
    for (const el of allElements) {
      if (el.shadowRoot) {
        el.shadowRoot.querySelectorAll(selector).forEach(child => results.push(child));
      }
    }
    return results;
  }

  /**
   * 检测页面中的视频元素
   * 支持常规 DOM、Shadow DOM、Canvas 播放器
   */
  function detectVideos() {
    const videos = [];

    // 方案 B-1：从 DOM 中查找 <video> 标签（含 Shadow DOM）
    const videoElements = querySelectorAllDeep('video');

    for (const videoEl of videoElements) {
      const info = extractVideoInfoFromElement(videoEl);
      if (info) {
        videos.push(info);
      }
    }

    // 方案 B-2：检测 Canvas 播放器（小红书新版可能使用 Canvas 渲染）
    const canvasElements = querySelectorAllDeep('canvas');
    for (const canvas of canvasElements) {
      const rect = canvas.getBoundingClientRect();
      // 只有足够大的 Canvas 才可能是视频播放器
      if (rect.width > 200 && rect.height > 200) {
        // 尝试从网络捕获中找匹配尺寸的视频
        const canvasVideo = findVideoForCanvas(canvas);
        if (canvasVideo) {
          videos.push(canvasVideo);
        }
      }
    }

    const capturedValues = Array.from(capturedVideoUrls.values());
    const isNotePage = XhsUtils.isNotePage(window.location.href);
    const structuredCaptured = capturedValues.filter(hasStructuredVideoInfo);
    const capturedToMerge = isNotePage || structuredCaptured.length === 0
      ? capturedValues
      : structuredCaptured;

    // 合并网络请求捕获的视频 URL
    for (const info of capturedToMerge) {
      const existing = videos.find((v) => v.url === info.url);
      if (!existing) {
        // 只有笔记详情页才使用全页元信息；搜索/瀑布流页会导致标题封面串到所有视频。
        const pageInfo = XhsUtils.isNotePage(window.location.href) ? extractPageVideoInfo() : {};
        videos.push({
          id: XhsUtils.generateId(),
          url: info.url,
          originalUrl: info.originalUrl || info.url,
          noWatermark: info.noWatermark || false,
          title: info.title || pageInfo.title || '',
          author: info.author || pageInfo.author || '',
          cover: info.cover || pageInfo.cover || '',
          noteId: info.noteId || pageInfo.noteId || '',
          noteIdTrusted: Boolean(info.noteIdTrusted || pageInfo.noteIdTrusted),
          noteIdSource: info.noteIdSource || pageInfo.noteIdSource || '',
          cardUrl: info.cardUrl || '',
          source: info.source || 'network',
          timestamp: Date.now()
        });
      }
    }

    // 去重并更新
    const newVideos = XhsUtils.deduplicateVideos(videos).sort(compareVideos);
    const hasChanges = newVideos.length !== detectedVideos.length ||
      newVideos.some((v, i) => v.url !== detectedVideos[i]?.url);

    if (hasChanges) {
      detectedVideos = newVideos;
      notifyVideosUpdated();
    }
  }

  /**
   * 是否带有可稳定展示的卡片元信息
   * @param {object} info
   * @returns {boolean}
   */
  function hasStructuredVideoInfo(info) {
    return Boolean(info && (
      info.title ||
      info.cover ||
      (info.noteId && info.noteIdTrusted !== false) ||
      info.source === 'page-api' ||
      info.source === 'api'
    ));
  }

  /**
   * 视频排序，避免异步捕获顺序导致弹窗列表抖动
   * @param {object} a
   * @param {object} b
   * @returns {number}
   */
  function compareVideos(a, b) {
    const aKey = (a.noteId && a.noteIdTrusted !== false ? a.noteId : a.url) || '';
    const bKey = (b.noteId && b.noteIdTrusted !== false ? b.noteId : b.url) || '';
    return aKey.localeCompare(bKey);
  }

  /**
   * 从 video 元素提取视频信息
   * @param {HTMLVideoElement} videoEl - video DOM 元素
   * @returns {object|null} 视频信息对象
   */
  function extractVideoInfoFromElement(videoEl) {
    // 获取视频 URL
    let videoUrl = videoEl.src || '';

    // 检查 <source> 子元素
    if (!videoUrl) {
      const sourceEl = videoEl.querySelector('source');
      if (sourceEl) {
        videoUrl = sourceEl.src || '';
      }
    }

    if (!videoUrl) {
      // 检查 currentSrc
      videoUrl = videoEl.currentSrc || '';
    }

    if (!videoUrl) return null;

    let isBlob = false;
    let matchedBlobInfo = null;

    // 清理 blob URL - 如果是 blob URL，尝试从捕获中找原始 URL
    if (videoUrl.startsWith('blob:')) {
      isBlob = true;
      const matched = findCapturedVideoForCurrentPage(videoEl);
      if (matched?.url) {
        matchedBlobInfo = matched;
        videoUrl = matched.url;
      }
      // 如果找不到真实 URL，仍然继续，后续会用网络捕获兜底
    }

    // 对非 blob URL 进行视频格式校验；blob URL 放宽校验
    if (!isBlob && !XhsUtils.isVideoUrl(videoUrl)) return null;

    // blob URL 且没找到真实 URL 时，尝试用网络捕获的最新 URL兜底
    if (isBlob && videoUrl.startsWith('blob:') && capturedVideoUrls.size > 0) {
      const fallback = findCapturedVideoForCurrentPage(videoEl);
      if (fallback?.url) {
        matchedBlobInfo = fallback;
        videoUrl = fallback.url;
      }
    }

    // 如果最终还是 blob URL 或无效 URL，放弃
    if (!videoUrl || videoUrl.startsWith('blob:')) return null;

    const pageInfo = XhsUtils.isNotePage(window.location.href) ? extractPageVideoInfo() : {};
    const matchedInfo = isBlob ? (matchedBlobInfo || findCapturedVideoForCurrentPage(videoEl, pageInfo)) : null;
    const cleanUrl = XhsUtils.tryRemoveWatermark(videoUrl);
    const videoId = XhsUtils.generateId();

    // 将 DOM 引用存储在独立的 Map 中，避免序列化和 GC 问题
    videoElementMap.set(videoId, videoEl);

    return {
      id: videoId,
      url: cleanUrl,
      originalUrl: videoUrl,
      noWatermark: cleanUrl !== videoUrl,
      title: matchedInfo?.title || pageInfo.title || '',
      author: matchedInfo?.author || pageInfo.author || '',
      cover: matchedInfo?.cover || pageInfo.cover || getVideoPoster(videoEl) || '',
      noteId: matchedInfo?.noteId || pageInfo.noteId || '',
      noteIdTrusted: Boolean(matchedInfo?.noteIdTrusted || pageInfo.noteIdTrusted),
      noteIdSource: matchedInfo?.noteIdSource || pageInfo.noteIdSource || '',
      source: 'dom',
      timestamp: Date.now()
    };
  }

  /**
   * 为当前页面选择最可信的视频候选。
   * @param {HTMLVideoElement|HTMLCanvasElement} mediaEl
   * @param {object} pageInfo
   * @returns {object|null}
   */
  function findCapturedVideoForCurrentPage(mediaEl, pageInfo = null) {
    const context = pageInfo || (XhsUtils.isNotePage(window.location.href) ? extractPageVideoInfo() : {});
    const capturedMatch = rankCurrentPageVideoCandidates(collectCurrentPageVideoCandidates(false), context, mediaEl)[0]?.info;
    if (capturedMatch) return capturedMatch;

    return rankCurrentPageVideoCandidates(collectCurrentPageVideoCandidates(true), context, mediaEl)[0]?.info || null;
  }

  /**
   * 收集当前 SPA 页面内可用的视频候选，避免 performance 里上一条笔记的资源残留。
   * @param {boolean} includePerformanceFallback
   * @returns {Array<object>}
   */
  function collectCurrentPageVideoCandidates(includePerformanceFallback = false) {
    const byUrl = new Map();

    for (const info of capturedVideoUrls.values()) {
      addVideoCandidate(byUrl, info);
    }

    if (includePerformanceFallback) {
      const resources = performance.getEntriesByType('resource');
      for (const entry of resources) {
        if (!isPerformanceVideoEntry(entry)) continue;
        if (entry.startTime < currentPageStartedAt - 250) continue;
        addVideoCandidate(byUrl, {
          url: XhsUtils.tryRemoveWatermark(entry.name),
          originalUrl: entry.name,
          noWatermark: XhsUtils.tryRemoveWatermark(entry.name) !== entry.name,
          source: 'performance',
          pageUrl: window.location.href,
          pageNoteId: XhsUtils.extractNoteId(window.location.href) || '',
          timestamp: Math.round(performance.timeOrigin + entry.startTime)
        });
      }
    }

    return Array.from(byUrl.values());
  }

  /**
   * 根据当前笔记上下文给候选排序。
   * @param {Array<object>} candidates
   * @param {object} context
   * @param {HTMLElement} mediaEl
   * @returns {Array<{info: object, score: number}>}
   */
  function rankCurrentPageVideoCandidates(candidates, context, mediaEl) {
    return candidates
      .map((info) => ({
        info,
        score: scoreCapturedVideoCandidate(info, context, mediaEl)
      }))
      .filter((item) => item.score > -1000)
      .sort((a, b) => b.score - a.score);
  }

  /**
   * 向候选 Map 写入 URL 有效的视频候选。
   * @param {Map<string, object>} byUrl
   * @param {object} info
   */
  function addVideoCandidate(byUrl, info) {
    if (!info?.url || !XhsUtils.isVideoUrl(info.url)) return;
    const cleanUrl = XhsUtils.tryRemoveWatermark(info.url);
    const existing = byUrl.get(cleanUrl);
    const normalized = {
      ...info,
      url: cleanUrl,
      originalUrl: info.originalUrl || info.url,
      timestamp: info.timestamp || Date.now()
    };
    if (!existing || scoreCandidateCompleteness(normalized) >= scoreCandidateCompleteness(existing)) {
      byUrl.set(cleanUrl, normalized);
    }
  }

  /**
   * 候选完整度评分，用于同 URL 合并。
   * @param {object} info
   * @returns {number}
   */
  function scoreCandidateCompleteness(info) {
    let score = 0;
    if (info.source === 'page-api' || info.source === 'api') score += 1000;
    if (info.noteId || info.pageNoteId) score += 500;
    if (info.title) score += 120;
    if (info.cover) score += 120;
    score += Math.max(0, 100 - Math.min(100, (Date.now() - (info.timestamp || 0)) / 1000));
    return score;
  }

  /**
   * 当前页候选评分。明确属于其它笔记的候选会被排除。
   * @param {object} info
   * @param {object} pageInfo
   * @param {HTMLElement} mediaEl
   * @returns {number}
   */
  function scoreCapturedVideoCandidate(info, pageInfo, mediaEl) {
    const currentNoteId = pageInfo?.noteId || XhsUtils.extractNoteId(window.location.href) || '';
    const candidateNoteId = info.noteId || info.pageNoteId || '';

    if (currentNoteId && candidateNoteId && candidateNoteId !== currentNoteId) {
      return -Infinity;
    }

    if (info.pageUrl && info.pageUrl !== window.location.href) {
      const infoNoteId = XhsUtils.extractNoteId(info.pageUrl) || '';
      if (!currentNoteId || (infoNoteId && infoNoteId !== currentNoteId)) {
        return -Infinity;
      }
    }

    let score = 0;
    if (currentNoteId && candidateNoteId === currentNoteId) score += 1200;
    if (info.pageUrl === window.location.href) score += 400;
    if (info.source === 'page-api' || info.source === 'api') score += 220;
    if (info.source === 'performance') score += 80;
    if (info.title) score += 40;
    if (info.cover) score += 40;
    if (info.noWatermark) score += 20;
    if (/\.mp4(?:$|\?)/i.test(info.url)) score += 12;
    if (/\.m3u8(?:$|\?)/i.test(info.url)) score -= 5;

    const mediaRect = mediaEl?.getBoundingClientRect?.();
    if (mediaRect && mediaRect.width > 100 && mediaRect.height > 100) {
      score += 10;
    }

    score += Math.max(0, 100 - Math.min(100, (Date.now() - (info.timestamp || 0)) / 1000));
    return score;
  }

  /**
   * 获取视频元素的封面图
   * @param {HTMLVideoElement} videoEl - video 元素
   * @returns {string} 封面图 URL
   */
  function getVideoPoster(videoEl) {
    return videoEl.poster || '';
  }

  /** 常见噪声文本黑名单 */
  const NOISE_TEXTS = ['沪icp备', '京icp备', '版权所有', 'all rights reserved', '隐私政策', '用户协议', '营业执照', '举报', '联系我们'];

  /**
   * 判断文本是否为噪声（页脚备案信息等）
   * @param {string} text
   * @returns {boolean}
   */
  function isNoiseText(text) {
    if (!text) return true;
    const lower = text.toLowerCase();
    return NOISE_TEXTS.some(noise => lower.includes(noise));
  }

  /**
   * 判断元素是否属于扩展注入的 UI
   * @param {Element} el
   * @returns {boolean}
   */
  function isExtensionUiElement(el) {
    return Boolean(el?.closest?.('.xhs-download-btn, .xhs-toast') ||
      el?.querySelector?.('.xhs-download-btn, .xhs-toast'));
  }

  /**
   * 在 RENDER_DATA 中递归查找抖音 aweme_detail 对象
   * @param {object} obj - 待搜索对象
   * @param {string} targetId - 目标 aweme_id（可选）
   * @param {number} depth - 递归深度
   * @returns {object|null}
   */
  function findDouyinDetail(obj, targetId, depth = 0) {
    if (depth > 8 || !obj || typeof obj !== 'object') return null;

    if (obj.aweme_detail && typeof obj.aweme_detail === 'object') {
      if (!targetId || obj.aweme_detail.aweme_id === targetId) {
        return obj.aweme_detail;
      }
    }

    if (Array.isArray(obj)) {
      for (const item of obj) {
        const found = findDouyinDetail(item, targetId, depth + 1);
        if (found) return found;
      }
      return null;
    }

    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object') {
        const found = findDouyinDetail(value, targetId, depth + 1);
        if (found) return found;
      }
    }
    return null;
  }

  /**
   * 从页面 DOM 提取当前笔记的视频相关信息
   * 适配小红书新版页面（CSS-in-JS 随机类名）和抖音页面
   * @returns {object} 页面视频信息
   */
  function extractPageVideoInfo() {
    const info = {
      title: '',
      author: '',
      cover: '',
      noteId: XhsUtils.extractNoteId(window.location.href),
      noteIdTrusted: false,
      noteIdSource: ''
    };
    if (info.noteId) {
      info.noteIdTrusted = true;
      info.noteIdSource = 'page-url';
    }

    // ========== 策略 1: 从 window.__INITIAL_STATE__ 获取（最准确）==========
    try {
      const initialState = window.__INITIAL_STATE__;
      if (initialState) {
        // 尝试多种可能的数据路径
        const noteData =
          initialState?.note?.noteDetailMap?.[info.noteId]?.note ||
          initialState?.note?.note ||
          initialState?.noteData ||
          initialState?.feed?.notes?.find(n => n.noteId === info.noteId) ||
          initialState?.explore?.notes?.find(n => n.noteId === info.noteId);

        if (noteData) {
          info.title = noteData.title || noteData.desc || '';
          info.author = noteData.user?.nickname || noteData.user?.name || noteData.author || '';
          info.cover = noteData.cover?.url || noteData.imageList?.[0]?.url || noteData.video?.cover?.url || '';
          if (info.title || info.author) return info;
        }
      }
    } catch (e) { /* 静默处理 */ }

    // ========== 策略 1b: 从 RENDER_DATA 获取（抖音）==========
    try {
      const renderDataEl = document.getElementById('RENDER_DATA');
      if (renderDataEl && renderDataEl.textContent) {
        const decoded = decodeURIComponent(renderDataEl.textContent);
        const renderData = JSON.parse(decoded);
        const douyinDetail = findDouyinDetail(renderData, info.noteId);
        if (douyinDetail) {
          info.title = info.title || douyinDetail.desc || '';
          info.author = info.author || douyinDetail.author?.nickname || '';
          info.cover = info.cover ||
            douyinDetail.video?.cover?.url_list?.[0] ||
            douyinDetail.video?.origin_cover?.url_list?.[0] || '';
          if (!info.noteId && douyinDetail.aweme_id) {
            info.noteId = douyinDetail.aweme_id;
            info.noteIdTrusted = true;
            info.noteIdSource = 'render-data';
          }
          if (info.title || info.author) return info;
        }
      }
    } catch (e) { /* 静默处理 */ }

    // ========== 策略 2: 从 JSON-LD 结构化数据获取 ==========
    try {
      const jsonLdScripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const script of jsonLdScripts) {
        const data = JSON.parse(script.textContent);
        const videoObj = Array.isArray(data['@graph']) 
          ? data['@graph'].find(item => item['@type'] === 'VideoObject')
          : data['@type'] === 'VideoObject' ? data : null;
        if (videoObj) {
          info.title = videoObj.name || videoObj.headline || '';
          info.author = videoObj.author?.name || '';
          info.cover = videoObj.thumbnailUrl || '';
          if (info.title || info.author) return info;
        }
      }
    } catch (e) { /* 静默处理 */ }

    // ========== 策略 3: 从页面 script 标签中的 SSR 数据获取 ==========
    try {
      const scripts = document.querySelectorAll('script:not([src])');
      for (const script of scripts) {
        const text = script.textContent;
        if (text.includes('noteId') && text.includes('title')) {
          const match = text.match(/"title"\s*:\s*"([^"]{1,200})"/);
          if (match && !info.title) info.title = match[1];
          const authorMatch = text.match(/"nickname"\s*:\s*"([^"]{1,100})"/);
          if (authorMatch && !info.author) info.author = authorMatch[1];
        }
      }
    } catch (e) { /* 静默处理 */ }

    // ========== 策略 4: 基于标签层级和文本内容的选择器 ==========

    // 策略 4-抖音: 使用 data-e2e 属性选择器
    if (XhsUtils.isDouyinVideoPage && XhsUtils.isDouyinVideoPage(window.location.href)) {
      try {
        const dyTitle = document.querySelector('[data-e2e="video-desc"]');
        if (dyTitle && !info.title) {
          const text = dyTitle.textContent?.trim() || '';
          if (text && !isNoiseText(text)) info.title = text;
        }
        const dyAuthor = document.querySelector('[data-e2e="user-info"] a, [data-e2e="browse-username"]');
        if (dyAuthor && !info.author) {
          const text = dyAuthor.textContent?.trim() || '';
          if (text && text.length <= 30 && !isNoiseText(text)) info.author = text;
        }
        if (info.title || info.author) return info;
      } catch (e) { /* 静默处理 */ }
    }

    try {
      const noteAuthorLink = Array.from(document.querySelectorAll('a[href*="/user/profile/"]'))
        .find((el) => {
          const href = el.href || '';
          const text = el.textContent?.trim() || '';
          return text &&
            text.length <= 30 &&
            !isNoiseText(text) &&
            href.includes('pc_note') &&
            !href.includes('pc_comment') &&
            (el.classList.contains('name') || el.querySelector('.username'));
        });
      const noteAuthor = noteAuthorLink?.textContent?.trim() || '';
      if (noteAuthor && (!info.author || info.author.startsWith('小红薯'))) {
        info.author = noteAuthor;
      }
    } catch (e) { /* 静默处理 */ }

    // 标题：优先 h1，其次找页面中最大的文本块（小红书标题通常在笔记头部）
    if (!info.title) {
      const h1 = document.querySelector('h1');
      if (h1) {
        const text = h1.textContent?.trim() || '';
        if (text && !isNoiseText(text)) info.title = text;
      }

      if (!info.title) {
        // 找页面上文字内容最多的 span/div（小红书新版标题通常在一个独立的文本块中）
        const textBlocks = Array.from(document.querySelectorAll('span, div'))
          .filter(el => {
            const text = el.textContent?.trim() || '';
            return text.length >= 5 && text.length <= 200 &&
              !isExtensionUiElement(el) &&
              !isNoiseText(text) &&
              el.children.length <= 3 && // 不要嵌套太深的容器
              !el.querySelector('img, video, button, a'); // 不包含多媒体或交互元素
          })
          .sort((a, b) => (b.textContent?.length || 0) - (a.textContent?.length || 0));
        if (textBlocks.length > 0) {
          info.title = textBlocks[0].textContent?.trim() || '';
        }
      }
    }

    // 作者：找头像旁边的昵称文字
    if (!info.author) {
      // 策略 4a: 找与头像图片相邻的文本元素
      const avatars = document.querySelectorAll('img[src*="avatar"], img[alt*="头像"], [style*="avatar"]');
      for (const avatar of avatars) {
        const parent = avatar.closest('a, div, span');
        if (parent) {
          const siblings = parent.querySelectorAll('span, div');
          for (const sib of siblings) {
            const text = sib.textContent?.trim() || '';
            if (text.length >= 1 && text.length <= 30 && text !== info.title && !isNoiseText(text)) {
              info.author = text;
              break;
            }
          }
          if (info.author) break;
        }
      }
      // 策略 4b: 找页面上较短的文字（可能是昵称），排除噪声
      if (!info.author) {
        const shortTexts = Array.from(document.querySelectorAll('span, div, a'))
          .filter(el => !isExtensionUiElement(el))
          .map(el => el.textContent?.trim() || '')
          .filter(text => text.length >= 1 && text.length <= 20 && text !== info.title && !isNoiseText(text))
          .filter((v, i, a) => a.indexOf(v) === i); // 去重
        if (shortTexts.length > 0) {
          info.author = shortTexts[0];
        }
      }
    }

    // 封面：找页面上最大的图片（排除头像、图标）
    if (!info.cover) {
      const images = Array.from(document.querySelectorAll('img'))
        .filter(img => {
          const src = img.src || '';
          return src.length > 0 &&
            !src.includes('avatar') &&
            !src.includes('icon') &&
            !src.includes('logo') &&
            img.naturalWidth > 200; // 排除小图标
        })
        .sort((a, b) => (b.naturalWidth * b.naturalHeight) - (a.naturalWidth * a.naturalHeight));
      if (images.length > 0) {
        info.cover = images[0].src;
      }
    }

    return info;
  }

  /**
   * 设置 MutationObserver 监听 DOM 变化
   */
  function setupMutationObserver() {
    if (observer) {
      observer.disconnect();
    }

    observer = new MutationObserver((mutations) => {
      let shouldRedetect = false;

      for (const mutation of mutations) {
        if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
          for (const node of mutation.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              // 检查是否有新增的 video 元素
              if (node.tagName === 'VIDEO' || node.querySelector?.('video')) {
                shouldRedetect = true;
                break;
              }
              // 检查是否有新增的笔记卡片或媒体内容（适配随机类名）
              const html = node.outerHTML?.toLowerCase() || '';
              if (html.includes('<video') ||
                  html.includes('img') && html.includes('span') ||
                  node.tagName === 'IMG') {
                shouldRedetect = true;
                break;
              }
            }
          }
        }
        if (shouldRedetect) break;
      }

      if (shouldRedetect) {
        // 延迟检测，等待内容渲染
        setTimeout(() => {
          detectVideos();
          injectDownloadButtons();
        }, 500);
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  /**
   * 监听 SPA 路由变化
   */
  function setupNavigationListener() {
    // 监听 popstate 事件
    window.addEventListener('popstate', () => {
      handleNavigation();
    });

    // 拦截 pushState / replaceState
    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;

    history.pushState = function (...args) {
      originalPushState.apply(this, args);
      handleNavigation();
    };

    history.replaceState = function (...args) {
      originalReplaceState.apply(this, args);
      handleNavigation();
    };

    // 监听 hashchange
    window.addEventListener('hashchange', () => {
      handleNavigation();
    });
  }

  /**
   * 通知 Background 清空当前标签页的网络捕获缓存
   * 避免 SPA 导航后上一页的视频 URL 仍残留在后台缓存中
   */
  function clearBackgroundCapturedUrls() {
    XhsUtils.sendMessage({ type: 'CLEAR_CAPTURED_URLS' }).catch(() => {
      // 扩展上下文可能已失效，静默处理
    });
  }

  /**
   * 处理页面导航
   */
  function handleNavigation() {
    const newUrl = window.location.href;
    if (newUrl !== currentPageUrl) {
      console.log('[短视频下载器] 检测到页面导航:', currentPageUrl, '->', newUrl);
      currentPageUrl = newUrl;
      currentPageStartedAt = performance.now();
      // 重置状态：必须清空网络捕获缓存，否则上一篇笔记的视频会串到当前页
      detectedVideos = [];
      processedElements = new WeakSet();
      videoElementMap.clear();
      capturedVideoUrls.clear();
      clearBackgroundCapturedUrls();
      // 移除旧的下载按钮
      document.querySelectorAll('.xhs-download-btn').forEach((el) => el.remove());
      // 延迟重新检测
      setTimeout(() => {
        detectVideos();
        injectDownloadButtons();
      }, 2000);
    }
  }

  /**
   * 在视频元素旁注入下载按钮
   */
  /**
   * 为 Canvas 视频播放器查找对应的网络视频
   * @param {HTMLCanvasElement} canvas
   * @returns {object|null}
   */
  function findVideoForCanvas(canvas) {
    const pageInfo = XhsUtils.isNotePage(window.location.href) ? extractPageVideoInfo() : {};
    const latest = findCapturedVideoForCurrentPage(canvas, pageInfo);
    if (!latest?.url) return null;
    return {
      id: XhsUtils.generateId(),
      url: latest.url,
      originalUrl: latest.originalUrl || latest.url,
      noWatermark: latest.noWatermark || false,
      title: latest.title || pageInfo.title || '',
      author: latest.author || pageInfo.author || '',
      cover: latest.cover || pageInfo.cover || '',
      noteId: latest.noteId || pageInfo.noteId || '',
      noteIdTrusted: Boolean(latest.noteIdTrusted || pageInfo.noteIdTrusted),
      noteIdSource: latest.noteIdSource || pageInfo.noteIdSource || '',
      source: latest.source || 'network',
      timestamp: Date.now()
    };
  }

  /**
   * 在视频/Canvas 元素旁注入下载按钮
   */
  function injectDownloadButtons() {
    // 为 <video> 标签注入按钮（含 Shadow DOM）
    const videoElements = querySelectorAllDeep('video');
    for (const videoEl of videoElements) {
      if (processedElements.has(videoEl)) continue;
      let container = findVideoContainer(videoEl);
      if (!container) continue;
      processedElements.add(videoEl);
      injectBtnToContainer(container, () => extractVideoInfoFromElement(videoEl));
    }

    // 为 Canvas 播放器注入按钮
    const canvasElements = querySelectorAllDeep('canvas');
    for (const canvas of canvasElements) {
      if (processedElements.has(canvas)) continue;
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 200 && rect.height > 200) {
        let container = findVideoContainer(canvas);
        if (!container) container = canvas.parentElement;
        if (!container) continue;
        processedElements.add(canvas);
        injectBtnToContainer(container, () => findVideoForCanvas(canvas));
      }
    }
  }

  /**
   * 将下载按钮注入到指定容器
   * @param {HTMLElement} container
   * @param {Function} getVideoInfo
   */
  function injectBtnToContainer(container, getVideoInfo) {
    if (container.querySelector('.xhs-download-btn')) return;

    const downloadBtn = document.createElement('div');
    downloadBtn.className = 'xhs-download-btn';
    downloadBtn.innerHTML = `
	      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
	        <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17h16" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
	      </svg>
	      <span>${XhsUtils.t('downloadVideo')}</span>
	    `;

    downloadBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const videoInfo = getVideoInfo();
      if (videoInfo) {
        downloadVideo(videoInfo);
      } else {
        const pageInfo = XhsUtils.isNotePage(window.location.href) ? extractPageVideoInfo() : {};
        const latest = findCapturedVideoForCurrentPage(container, pageInfo);
        if (latest?.url) {
          downloadVideo({
            id: XhsUtils.generateId(),
            url: latest.url,
            title: latest.title || pageInfo.title || '',
            author: latest.author || pageInfo.author || '',
            cover: latest.cover || pageInfo.cover || '',
            noteId: latest.noteId || pageInfo.noteId || '',
            noteIdTrusted: Boolean(latest.noteIdTrusted || pageInfo.noteIdTrusted),
            noteIdSource: latest.noteIdSource || pageInfo.noteIdSource || '',
            source: latest.source || 'network'
          });
        } else {
          showToast(XhsUtils.t('currentVideoNotFound'));
        }
      }
    });

    container.style.position = 'relative';
    container.appendChild(downloadBtn);
  }

  /**
   * 查找视频/Canvas 元素的合适容器
   * @param {HTMLElement} el
   * @returns {HTMLElement|null}
   */
  function findVideoContainer(el) {
    // 策略 1: 向上查找固定比例的容器（覆盖 9:16 ~ 16:9）
    let parent = el.parentElement;
    for (let i = 0; i < 6 && parent; i++) {
      const rect = parent.getBoundingClientRect();
      const ratio = rect.width / (rect.height || 1);
      // 小红书视频常见比例: 0.56 (9:16), 0.75 (3:4), 1.0 (1:1), 1.78 (16:9)
      if (rect.width > 150 && (ratio >= 0.4 && ratio <= 2.0)) {
        return parent;
      }
      parent = parent.parentElement;
    }

    // 策略 2: 直接父元素（如果足够大）
    const directParent = el.parentElement;
    if (directParent) {
      const pRect = directParent.getBoundingClientRect();
      if (pRect.width > 100 && pRect.height > 100) {
        return directParent;
      }
    }

    // 策略 3: offsetParent
    if (el.offsetParent && el.offsetParent !== document.body) {
      return el.offsetParent;
    }

    return el.parentElement;
  }
  /**
   * 下载视频
   * @param {object} videoInfo - 视频信息
   */
  function downloadVideo(videoInfo) {
    const fileName = XhsUtils.sanitizeFileName(videoInfo.author, videoInfo.title);

    XhsUtils.sendMessage({
      type: 'DOWNLOAD_VIDEO',
      data: {
        url: videoInfo.url,
        fileName: fileName,
        videoInfo: {
          id: videoInfo.id || XhsUtils.generateId(),
          title: videoInfo.title || '',
          author: videoInfo.author || '',
          cover: videoInfo.cover || '',
          noteId: videoInfo.noteId || ''
        }
      }
    }).catch((err) => {
      console.error('[短视频下载器] 发送下载请求失败:', err);
      showToast(XhsUtils.t('downloadRequestFailed'));
    });

    // 显示下载提示
    showToast(XhsUtils.t('downloadStarted'));
  }

  /**
   * 处理备用下载请求（从 Background Service Worker 转发）
   * 在页面上下文中 fetch 视频 Blob，创建临时链接触发下载
   * @param {object} data - { url, fileName }
   * @returns {Promise<object>}
   */
  async function handleFallbackDownload(data) {
    if (!data || !data.url) {
      throw new Error(XhsUtils.t('missingVideoUrl'));
    }

    const response = await fetch(data.url, {
      method: 'GET',
      mode: 'cors',
      headers: { 'Accept': 'video/*' }
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const blob = await response.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = data.fileName || `${XhsUtils.t('fileNamePrefix')}_${XhsUtils.t('videoFallbackTitle')}_${Date.now()}.mp4`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    // 延迟释放 blob URL
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);

    return { success: true };
  }

  /**
   * 显示 Toast 提示
   * @param {string} message - 提示消息
   */
  function showToast(message) {
    // 移除已有的 toast
    const existing = document.querySelector('.xhs-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'xhs-toast';
    toast.textContent = message;
    document.body.appendChild(toast);

    // 动画显示
    requestAnimationFrame(() => {
      toast.classList.add('show');
    });

    // 自动消失
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 300);
    }, 2500);
  }

  /**
   * 设置消息监听器
   */
  function setupMessageListener() {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      switch (message.type) {
        case 'GET_VIDEOS':
          detectVideos(); // 重新检测
          sendResponse({ videos: detectedVideos });
          break;

        case 'DOWNLOAD_VIDEO_FROM_POPUP':
          downloadVideo(message.data);
          sendResponse({ success: true });
          break;

        case 'REDETECT':
          detectedVideos = [];
          videoElementMap.clear();
          document.querySelectorAll('.xhs-download-btn').forEach((el) => el.remove());
          setTimeout(() => {
            detectVideos();
            injectDownloadButtons();
          }, 500);
          sendResponse({ success: true });
          break;

        case 'DOWNLOAD_COMPLETE':
          showToast(XhsUtils.t('downloadComplete', [message.data?.fileName || '']));
          sendResponse({ received: true });
          break;

        case 'FALLBACK_DOWNLOAD':
          handleFallbackDownload(message.data)
            .then((result) => sendResponse(result))
            .catch((err) => sendResponse({ success: false, error: err.message }));
          return true; // 异步响应

        default:
          break;
      }
      return true; // 保持消息通道开放
    });
  }

  /**
   * 通知 Background 视频列表已更新
   */
  function notifyVideosUpdated() {
    XhsUtils.sendMessage({
      type: 'VIDEOS_UPDATED',
      data: {
        videos: detectedVideos,
        pageUrl: window.location.href
      }
    }).catch(() => {
      // 扩展上下文可能已失效，静默处理
    });
  }

  // 启动
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
