/**
 * Content Script - 视频检测与提取
 * 注入小红书页面，自动检测视频元素，提取下载链接，注入下载按钮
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

  /** 已处理的视频元素集合 */
  let processedElements = new WeakSet();

  /** 网络请求捕获的视频 URL 缓存 */
  const capturedVideoUrls = new Map();

  /**
   * 初始化 Content Script
   */
  function init() {
    currentPageUrl = window.location.href;
    console.log('[XHS下载器] Content Script 已加载');

    // 注入网络请求拦截
    injectNetworkInterceptor();

    // 初始检测
    setTimeout(() => {
      detectVideos();
    }, 1500);

    // 监听 DOM 变化
    setupMutationObserver();

    // 监听 SPA 路由变化
    setupNavigationListener();

    // 监听来自 Popup / Background 的消息
    setupMessageListener();

    // 注入下载按钮
    injectDownloadButtons();
  }

  /**
   * 注入网络请求拦截器
   * 通过 Performance API 和 XHR/Fetch 拦截捕获视频请求
   */
  function injectNetworkInterceptor() {
    // 方案 A：Performance API 获取网络请求中的视频资源
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.initiatorType === 'video' || XhsUtils.isVideoUrl(entry.name)) {
            const url = entry.name;
            if (url && !capturedVideoUrls.has(url)) {
              console.log('[XHS下载器] Performance API 捕获视频 URL:', url);
              capturedVideoUrls.set(url, {
                url: url,
                timestamp: Date.now(),
                source: 'performance'
              });
            }
          }
        }
      });
      observer.observe({ entryTypes: ['resource'] });
    } catch (e) {
      console.warn('[XHS下载器] PerformanceObserver 不可用:', e);
    }

    // 方案 C：拦截 XHR 响应，解析 API 中的视频数据
    interceptXHR();

    // 方案 C 补充：拦截 Fetch 响应
    interceptFetch();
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
          // 检测小红书 API 响应中的视频数据
          if (url.includes('xhscdn') || url.includes('sns-video') || url.includes('note/') || url.includes('feed')) {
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
        if (url.includes('note/') || url.includes('feed') || url.includes('homefeed')) {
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
        if (!capturedVideoUrls.has(vInfo.url)) {
          console.log('[XHS下载器] API 响应中提取视频 URL:', vInfo.url);
          capturedVideoUrls.set(vInfo.url, {
            ...vInfo,
            timestamp: Date.now(),
            source: 'api'
          });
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
  function findVideoUrlsInObject(obj, depth = 0) {
    const results = [];
    if (depth > 10 || !obj) return results;

    if (typeof obj === 'string') {
      if (XhsUtils.isVideoUrl(obj)) {
        const cleanUrl = XhsUtils.tryRemoveWatermark(obj);
        results.push({
          url: cleanUrl,
          originalUrl: obj,
          noWatermark: cleanUrl !== obj
        });
      }
      return results;
    }

    if (Array.isArray(obj)) {
      for (const item of obj) {
        results.push(...findVideoUrlsInObject(item, depth + 1));
      }
      return results;
    }

    if (typeof obj === 'object') {
      // 检查常见的小红书视频数据结构字段
      const videoKeys = ['url', 'stream_url', 'master_url', 'backup_urls',
                         'video_url', 'media_url', 'origin_video_key',
                         'consumer', 'origin_video', 'no_watermark'];

      for (const key of videoKeys) {
        if (obj[key]) {
          if (typeof obj[key] === 'string' && XhsUtils.isVideoUrl(obj[key])) {
            const cleanUrl = XhsUtils.tryRemoveWatermark(obj[key]);
            results.push({
              url: cleanUrl,
              originalUrl: obj[key],
              noWatermark: cleanUrl !== obj[key],
              noteId: obj.note_id || obj.id || '',
              title: obj.title || obj.display_title || '',
              author: obj.user?.nickname || obj.author?.nickname || '',
              cover: obj.cover?.url || obj.cover || ''
            });
          } else if (Array.isArray(obj[key])) {
            for (const item of obj[key]) {
              const url = typeof item === 'string' ? item : (item?.url || item?.master_url || '');
              if (XhsUtils.isVideoUrl(url)) {
                const cleanUrl = XhsUtils.tryRemoveWatermark(url);
                results.push({
                  url: cleanUrl,
                  originalUrl: url,
                  noWatermark: cleanUrl !== url,
                  noteId: obj.note_id || obj.id || '',
                  title: obj.title || obj.display_title || '',
                  author: obj.user?.nickname || obj.author?.nickname || '',
                  cover: obj.cover?.url || obj.cover || ''
                });
              }
            }
          } else if (typeof obj[key] === 'object' && obj[key]) {
            const subUrl = obj[key].url || obj[key].master_url || '';
            if (XhsUtils.isVideoUrl(subUrl)) {
              const cleanUrl = XhsUtils.tryRemoveWatermark(subUrl);
              results.push({
                url: cleanUrl,
                originalUrl: subUrl,
                noWatermark: cleanUrl !== subUrl,
                noteId: obj.note_id || obj.id || '',
                title: obj.title || obj.display_title || '',
                author: obj.user?.nickname || obj.author?.nickname || '',
                cover: obj.cover?.url || obj.cover || ''
              });
            }
          }
        }
      }

      // 递归搜索其他字段
      for (const value of Object.values(obj)) {
        if (typeof value === 'object' || Array.isArray(value)) {
          results.push(...findVideoUrlsInObject(value, depth + 1));
        }
      }
    }

    return results;
  }

  /**
   * 检测页面中的视频元素
   */
  function detectVideos() {
    const videos = [];

    // 方案 B：从 DOM 中查找 <video> 标签
    const videoElements = document.querySelectorAll('video');

    for (const videoEl of videoElements) {
      const info = extractVideoInfoFromElement(videoEl);
      if (info) {
        videos.push(info);
      }
    }

    // 合并网络请求捕获的视频 URL
    for (const [url, info] of capturedVideoUrls) {
      const existing = videos.find((v) => v.url === info.url);
      if (!existing) {
        // 尝试从页面获取补充信息
        const pageInfo = extractPageVideoInfo();
        videos.push({
          id: XhsUtils.generateId(),
          url: info.url,
          originalUrl: info.originalUrl || info.url,
          noWatermark: info.noWatermark || false,
          title: info.title || pageInfo.title || '',
          author: info.author || pageInfo.author || '',
          cover: info.cover || pageInfo.cover || '',
          noteId: info.noteId || pageInfo.noteId || '',
          source: 'network',
          timestamp: Date.now()
        });
      }
    }

    // 去重并更新
    const newVideos = XhsUtils.deduplicateVideos(videos);
    const hasChanges = newVideos.length !== detectedVideos.length ||
      newVideos.some((v, i) => v.url !== detectedVideos[i]?.url);

    if (hasChanges) {
      detectedVideos = newVideos;
      notifyVideosUpdated();
    }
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

    // 清理 blob URL - 如果是 blob URL，尝试从捕获中找原始 URL
    if (videoUrl.startsWith('blob:')) {
      const realUrl = findRealUrlForBlob(videoEl);
      if (!realUrl) return null;
      videoUrl = realUrl;
    }

    if (!XhsUtils.isVideoUrl(videoUrl)) return null;

    const cleanUrl = XhsUtils.tryRemoveWatermark(videoUrl);
    const pageInfo = extractPageVideoInfo();
    const videoId = XhsUtils.generateId();

    // 将 DOM 引用存储在独立的 Map 中，避免序列化和 GC 问题
    videoElementMap.set(videoId, videoEl);

    return {
      id: videoId,
      url: cleanUrl,
      originalUrl: videoUrl,
      noWatermark: cleanUrl !== videoUrl,
      title: pageInfo.title || '',
      author: pageInfo.author || '',
      cover: pageInfo.cover || getVideoPoster(videoEl) || '',
      noteId: pageInfo.noteId || '',
      source: 'dom',
      timestamp: Date.now()
    };
  }

  /**
   * 对于 blob URL，尝试找到对应的真实视频 URL
   * @param {HTMLVideoElement} videoEl - video 元素
   * @returns {string|null} 真实视频 URL
   */
  function findRealUrlForBlob(videoEl) {
    // 优先从网络捕获中查找
    for (const [url, info] of capturedVideoUrls) {
      if (XhsUtils.isVideoUrl(url)) {
        return info.url || url;
      }
    }

    // 从 Performance API 获取
    const resources = performance.getEntriesByType('resource');
    for (const entry of resources) {
      if (entry.initiatorType === 'video' || XhsUtils.isVideoUrl(entry.name)) {
        return entry.name;
      }
    }

    return null;
  }

  /**
   * 获取视频元素的封面图
   * @param {HTMLVideoElement} videoEl - video 元素
   * @returns {string} 封面图 URL
   */
  function getVideoPoster(videoEl) {
    return videoEl.poster || '';
  }

  /**
   * 从页面 DOM 提取当前笔记的视频相关信息
   * @returns {object} 页面视频信息
   */
  function extractPageVideoInfo() {
    const info = {
      title: '',
      author: '',
      cover: '',
      noteId: XhsUtils.extractNoteId(window.location.href)
    };

    // 提取标题
    const titleEl = document.querySelector(
      '#detail-title, .note-content .title, [class*="title"], .note-item .title'
    );
    if (titleEl) {
      info.title = titleEl.textContent?.trim() || '';
    }

    // 提取作者
    const authorEl = document.querySelector(
      '.author-wrapper .username, .user-nickname, [class*="author"] [class*="name"], .author .name'
    );
    if (authorEl) {
      info.author = authorEl.textContent?.trim() || '';
    }

    // 提取封面
    const coverEl = document.querySelector(
      '.note-content img, .media-container img, [class*="cover"] img'
    );
    if (coverEl) {
      info.cover = coverEl.src || '';
    }

    // 如果在列表页，尝试从最近的有视频的卡片中提取信息
    if (!info.title) {
      const noteCard = document.querySelector('.note-item, [class*="note-item"], .feeds-container .note-item');
      if (noteCard) {
        const cardTitle = noteCard.querySelector('.title, [class*="title"]');
        if (cardTitle) info.title = cardTitle.textContent?.trim() || '';
        const cardAuthor = noteCard.querySelector('.author, [class*="author"] [class*="name"]');
        if (cardAuthor) info.author = cardAuthor.textContent?.trim() || '';
        const cardCover = noteCard.querySelector('img');
        if (cardCover) info.cover = cardCover.src || '';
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
              // 检查是否有新增的笔记卡片（可能包含视频）
              if (node.classList?.contains('note-item') ||
                  node.querySelector?.('[class*="note-item"]') ||
                  node.querySelector?.('[class*="video"]')) {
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
   * 处理页面导航
   */
  function handleNavigation() {
    const newUrl = window.location.href;
    if (newUrl !== currentPageUrl) {
      console.log('[XHS下载器] 检测到页面导航:', currentPageUrl, '->', newUrl);
      currentPageUrl = newUrl;
      // 重置状态
      detectedVideos = [];
      processedElements = new WeakSet();
      videoElementMap.clear();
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
  function injectDownloadButtons() {
    const videoElements = document.querySelectorAll('video');

    for (const videoEl of videoElements) {
      if (processedElements.has(videoEl)) continue;

      // 找到视频的容器元素
      const container = videoEl.closest(
        '.media-container, .note-content, .video-container, [class*="player"], [class*="video"]'
      ) || videoEl.parentElement;

      if (!container) continue;

      // 标记为已处理
      processedElements.add(videoEl);

      // 创建下载按钮
      const downloadBtn = document.createElement('div');
      downloadBtn.className = 'xhs-download-btn';
      downloadBtn.innerHTML = `
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17h16" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span>下载视频</span>
      `;

      // 绑定点击事件
      downloadBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();

        const videoInfo = extractVideoInfoFromElement(videoEl);
        if (videoInfo) {
          downloadVideo(videoInfo);
        } else {
          // 如果无法从元素提取，尝试使用已捕获的 URL
          if (capturedVideoUrls.size > 0) {
            const firstEntry = capturedVideoUrls.values().next().value;
            if (firstEntry) {
              const fallbackUrl = typeof firstEntry === 'string' ? firstEntry : (firstEntry.url || '');
              if (fallbackUrl) {
                downloadVideo({
                  id: XhsUtils.generateId(),
                  url: fallbackUrl,
                  title: '',
                  author: '',
                  source: 'network'
                });
              }
            }
          }
        }
      });

      container.style.position = 'relative';
      container.appendChild(downloadBtn);
    }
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
      console.error('[XHS下载器] 发送下载请求失败:', err);
      showToast('下载请求发送失败，请重试');
    });

    // 显示下载提示
    showToast('视频下载已开始');
  }

  /**
   * 处理备用下载请求（从 Background Service Worker 转发）
   * 在页面上下文中 fetch 视频 Blob，创建临时链接触发下载
   * @param {object} data - { url, fileName }
   * @returns {Promise<object>}
   */
  async function handleFallbackDownload(data) {
    if (!data || !data.url) {
      throw new Error('缺少视频 URL');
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
    a.download = data.fileName || `小红书视频_${Date.now()}.mp4`;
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
          capturedVideoUrls.clear();
          videoElementMap.clear();
          document.querySelectorAll('.xhs-download-btn').forEach((el) => el.remove());
          setTimeout(() => {
            detectVideos();
            injectDownloadButtons();
          }, 500);
          sendResponse({ success: true });
          break;

        case 'DOWNLOAD_COMPLETE':
          showToast('视频下载完成: ' + (message.data?.fileName || ''));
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
