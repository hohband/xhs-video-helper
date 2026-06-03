/**
 * Background Service Worker
 * 处理下载请求、网络请求拦截、消息转发等后台任务
 */

'use strict';

/** 已知的视频 URL 缓存（通过 webRequest 捕获） */
const videoUrlCache = new Map();

/** 下载任务追踪 */
const downloadTracker = new Map();

/**
 * 获取后台脚本本地化文案
 * @param {string} key
 * @param {string|string[]} substitutions
 * @returns {string}
 */
function t(key, substitutions = []) {
  const args = Array.isArray(substitutions) ? substitutions : [substitutions];
  try {
    const message = chrome.i18n?.getMessage?.(key, args);
    if (message) return message;
  } catch (e) {
    // Keep fallback below.
  }
  return args.length > 0 ? `${key}: ${args.join(', ')}` : key;
}

/**
 * 初始化 Background Service Worker
 */
function initBackground() {
  // 监听网络请求，捕获视频 URL
  setupWebRequestListener();

  // 监听来自 Content Script 和 Popup 的消息
  setupMessageListener();

  // 监听下载状态变化
  setupDownloadListener();

  console.log('[短视频下载器] Background Service Worker 已启动');
}

/**
 * 设置 webRequest 监听器
 * 拦截小红书/抖音视频请求，捕获视频真实 URL
 */
function setupWebRequestListener() {
  // 监听视频请求的 Response Headers
  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      const url = details.url;
      if (isVideoRequest(url, details)) {
        console.log('[短视频下载器] webRequest 捕获视频请求:', url);
        videoUrlCache.set(url, {
          url: url,
          tabId: details.tabId,
          timestamp: Date.now(),
          type: details.type
        });

        // 清理过期缓存（保留最近 10 分钟）
        cleanupCache();
      }
    },
    { urls: [
      '*://*.xhscdn.com/*', '*://*.sns-video.com/*',
      '*://*.douyinvod.com/*', '*://*.bytecdn.cn/*', '*://*.toutiaovod.com/*'
    ] }
  );

  // 监听请求完成，记录 video 类型请求
  chrome.webRequest.onCompleted.addListener(
    (details) => {
      if (details.type === 'media' || isVideoUrlByPath(details.url)) {
        if (!videoUrlCache.has(details.url)) {
          videoUrlCache.set(details.url, {
            url: details.url,
            tabId: details.tabId,
            timestamp: Date.now(),
            type: details.type,
            statusCode: details.statusCode,
            fromCache: details.fromCache
          });
        }
      }
    },
    { urls: [
      '*://*.xhscdn.com/*', '*://*.sns-video.com/*', '*://*.xiaohongshu.com/*',
      '*://*.douyinvod.com/*', '*://*.bytecdn.cn/*', '*://*.toutiaovod.com/*', '*://*.douyin.com/*'
    ] }
  );
}

/**
 * 判断请求是否为视频请求
 * @param {string} url - 请求 URL
 * @param {object} details - 请求详情
 * @returns {boolean}
 */
function isVideoRequest(url, details) {
  if (details.type === 'media') return true;
  return isVideoUrlByPath(url);
}

/**
 * 通过 URL 路径判断是否为视频 URL
 * @param {string} url - 请求 URL
 * @returns {boolean}
 */
function isVideoUrlByPath(url) {
  if (!url) return false;
  const lower = url.toLowerCase();
  const pathPart = lower.split('?')[0];
  let urlObj = null;
  try {
    urlObj = new URL(url);
  } catch (e) {
    // Keep string-based checks below as fallback.
  }

  // 先排除明确的非视频静态资源，避免 xhscdn 图片/脚本被误判。
  if (/\.(jpg|jpeg|png|gif|webp|svg|ico|css|js|woff|woff2|ttf|html|json)$/.test(pathPart)) {
    return false;
  }

  // 检查视频文件扩展名（需在查询参数之前）
  if (pathPart.includes('.mp4') || pathPart.includes('.webm') || pathPart.includes('.m3u8')) {
    return true;
  }

  // 检查已知视频 CDN 域名。不要把所有 xhscdn 资源都算作视频。
  if (lower.includes('sns-video')) return true;
  if (isLikelyXhsVideoCdnUrl(lower, pathPart, urlObj)) return true;

  // 抖音视频 CDN
  if (lower.includes('douyinvod.com') || lower.includes('toutiaovod.com')) return true;
  if (isLikelyDouyinVideoCdnUrl(lower, pathPart)) return true;

  return false;
}

/**
 * 判断无扩展名 xhscdn 链接是否像真实视频资源
 * @param {string} lowerUrl
 * @param {string} pathPart
 * @param {URL|null} urlObj
 * @returns {boolean}
 */
function isLikelyXhsVideoCdnUrl(lowerUrl, pathPart, urlObj) {
  if (!lowerUrl.includes('xhscdn')) return false;

  const host = urlObj?.hostname?.toLowerCase?.() || '';
  const videoHost = host.includes('video') && !host.includes('webpic') && !host.includes('static');
  const videoPath = /\/(stream|video|media|vod|mv|hls|play)\b/.test(pathPart);
  const staticPath = /\/(fe-platform|formula-static|public\/resource|web-static)\b/.test(pathPart);

  return !staticPath && (videoHost || videoPath);
}

/**
 * 判断抖音 CDN 链接是否为视频资源
 * @param {string} lowerUrl
 * @param {string} pathPart
 * @returns {boolean}
 */
function isLikelyDouyinVideoCdnUrl(lowerUrl, pathPart) {
  if (lowerUrl.includes('douyinvod') || lowerUrl.includes('toutiaovod')) return true;
  if (!lowerUrl.includes('bytecdn') && !lowerUrl.includes('pstatp')) return false;
  const videoPath = /\/(video|vod|play|media|aweme)\b/.test(pathPart);
  const staticPath = /\.(jpg|jpeg|png|gif|webp|css|js|woff|woff2|ttf)$/i.test(pathPart);
  return !staticPath && videoPath;
}

/**
 * 清理过期的 URL 缓存
 */
function cleanupCache() {
  const TEN_MINUTES = 10 * 60 * 1000;
  const now = Date.now();
  for (const [key, value] of videoUrlCache) {
    if (now - value.timestamp > TEN_MINUTES) {
      videoUrlCache.delete(key);
    }
  }
}

/**
 * 设置消息监听器
 */
function setupMessageListener() {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message.type) {
      case 'DOWNLOAD_VIDEO':
        handleDownload(message.data, sender.tab)
          .then(sendResponse)
          .catch((err) => sendResponse({ success: false, error: err.message }));
        return true; // 异步响应

      case 'GET_CAPTURED_URLS':
        // 返回当前标签页捕获的视频 URL
        const tabId = message.data?.tabId || sender.tab?.id;
        const tabUrls = [];
        for (const [key, value] of videoUrlCache) {
          if (tabId && value.tabId === tabId) {
            tabUrls.push(value);
          }
        }
        sendResponse({ urls: tabUrls });
        break;

      case 'CLEAR_CAPTURED_URLS': {
        // SPA 导航/重新检测时清空该标签页的缓存，防止旧笔记视频残留
        const clearTabId = sender.tab?.id;
        if (clearTabId == null) {
          sendResponse({ success: false, error: '缺少来源标签页' });
          break;
        }

        const keysToDelete = [];
        for (const [key, value] of videoUrlCache) {
          if (value.tabId === clearTabId) {
            keysToDelete.push(key);
          }
        }

        for (const key of keysToDelete) {
          videoUrlCache.delete(key);
        }
        sendResponse({ success: true });
        break;
      }

      case 'VIDEOS_UPDATED':
        // 转发视频更新信息到 Popup（如果打开的话）
        forwardToPopup(message);
        sendResponse({ received: true });
        break;

      case 'GET_DOWNLOAD_STATUS':
        sendResponse({ downloads: Array.from(downloadTracker.values()) });
        break;

      case 'GET_LATEST_VIDEOS':
        sendResponse(lastVideoUpdate || { type: null, data: null });
        break;

      default:
        break;
    }
    return false;
  });
}

/**
 * 处理视频下载请求
 * @param {object} data - 下载数据
 * @param {chrome.tabs.Tab} tab - 来源标签页
 * @returns {Promise<object>}
 */
async function handleDownload(data, tab) {
  if (!data || !data.url) {
    throw new Error(t('missingVideoUrl'));
  }

  // URL 合法性校验：仅允许 http/https 协议
  try {
    const urlObj = new URL(data.url);
    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
      throw new Error(t('unsafeUrlProtocol'));
    }
  } catch (e) {
    throw new Error(t('invalidVideoUrl', [e.message]));
  }

  const fileName = data.fileName || `${t('fileNamePrefix')}_${t('videoFallbackTitle')}_${Date.now()}.mp4`;

  try {
    const downloadId = await chrome.downloads.download({
      url: data.url,
      filename: fileName,
      saveAs: false,
      conflictAction: 'uniquify'
    });

    // 记录下载任务
    downloadTracker.set(downloadId, {
      id: downloadId,
      url: data.url,
      fileName: fileName,
      videoInfo: data.videoInfo || {},
      status: 'in_progress',
      startTime: Date.now()
    });

    console.log('[短视频下载器] 下载已开始:', fileName, 'ID:', downloadId);

    return { success: true, downloadId: downloadId };
  } catch (err) {
    console.error('[短视频下载器] 下载失败:', err);

    // 如果直接下载失败，尝试使用 fetch + blob 方式
    return await handleDownloadFallback(data, tab);
  }
}

/**
 * 备用下载方案：通过 chrome.scripting 在页面上下文中 fetch 视频，
 * 转为 Data URL 后使用 chrome.downloads 下载
 * 注：Service Worker 中不支持 URL.createObjectURL，改用 Data URL
 * @param {object} data - 下载数据
 * @param {chrome.tabs.Tab} tab - 来源标签页
 * @returns {Promise<object>}
 */
async function handleDownloadFallback(data, tab) {
  try {
    console.log('[短视频下载器] 尝试备用下载方案...');

    // 方案1：通过 offscreen document 或直接用 chrome.downloads 重试
    // 某些情况下 chrome.downloads.download 失败是因为临时网络问题，重试一次
    const fileName = data.fileName || `${t('fileNamePrefix')}_${t('videoFallbackTitle')}_${Date.now()}.mp4`;

    try {
      const downloadId = await chrome.downloads.download({
        url: data.url,
        filename: fileName,
        saveAs: false,
        conflictAction: 'uniquify'
      });

      downloadTracker.set(downloadId, {
        id: downloadId,
        url: data.url,
        fileName: fileName,
        videoInfo: data.videoInfo || {},
        status: 'in_progress',
        startTime: Date.now(),
        fallback: true
      });

      return { success: true, downloadId: downloadId };
    } catch (retryErr) {
      // 重试也失败，尝试通过 content script 下载
      console.warn('[短视频下载器] 直接重试下载也失败，尝试通过页面下载:', retryErr);
    }

    // 方案2：通过 content script 在页面上下文中 fetch 并触发下载
    if (tab && tab.id) {
      try {
        const response = await chrome.tabs.sendMessage(tab.id, {
          type: 'FALLBACK_DOWNLOAD',
          data: { url: data.url, fileName: fileName }
        });
        if (response && response.success) {
          return { success: true, downloadId: null, fallbackMethod: 'content-script' };
        }
      } catch (msgErr) {
        console.warn('[短视频下载器] 通过页面下载也失败:', msgErr);
      }
    }

    throw new Error(t('allDownloadMethodsFailed'));
  } catch (err) {
    console.error('[短视频下载器] 备用下载方案也失败:', err);
    throw new Error(t('downloadFailedWithError', [err.message]));
  }
}

/**
 * 设置下载状态监听器
 */
function setupDownloadListener() {
  chrome.downloads.onChanged.addListener((delta) => {
    const tracker = downloadTracker.get(delta.id);
    if (!tracker) return;

    if (delta.state) {
      tracker.status = delta.state.current;

      if (delta.state.current === 'complete') {
        tracker.endTime = Date.now();
        console.log('[短视频下载器] 下载完成:', tracker.fileName);

        // 通知 Content Script
        notifyDownloadComplete(tracker);
      } else if (delta.state.current === 'interrupted') {
        tracker.error = delta.error?.current || t('downloadInterrupted');
        console.warn('[短视频下载器] 下载中断:', tracker.fileName, tracker.error);
      }
    }

    // 更新进度
    if (delta.bytesReceived && delta.totalBytes) {
      tracker.bytesReceived = delta.bytesReceived.current;
      tracker.totalBytes = delta.totalBytes.current;
      tracker.progress = Math.round((tracker.bytesReceived / tracker.totalBytes) * 100);
    }
  });
}

/**
 * 通知 Content Script 下载完成
 * @param {object} tracker - 下载任务追踪信息
 */
function notifyDownloadComplete(tracker) {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    for (const tab of tabs) {
      if (tab.url && (tab.url.includes('xiaohongshu.com') || tab.url.includes('douyin.com'))) {
        chrome.tabs.sendMessage(tab.id, {
          type: 'DOWNLOAD_COMPLETE',
          data: {
            fileName: tracker.fileName,
            videoInfo: tracker.videoInfo
          }
        }).catch(() => {
          // 标签页可能未加载 content script
        });
      }
    }
  });
}

/** 缓存最新的视频更新信息，供 Popup 查询 */
let lastVideoUpdate = null;

/**
 * 转发消息到 Popup
 * Popup 打开时会主动查询，此处缓存最新数据供其获取
 * @param {object} message - 消息对象
 */
function forwardToPopup(message) {
  if (message && message.data) {
    lastVideoUpdate = {
      type: message.type,
      data: message.data,
      timestamp: Date.now()
    };
  }
}

// 启动 Background
initBackground();
