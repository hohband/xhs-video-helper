/**
 * 共享工具函数模块
 * 提供 URL 解析、视频信息处理、消息通信等通用功能
 */

const XhsUtils = (() => {
  'use strict';

  /** 视频 URL 常见文件扩展名 */
  const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.m3u8'];

  /** 非视频静态资源扩展名（用于排除误判） */
  const NON_VIDEO_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.ico', '.css', '.js', '.woff', '.woff2', '.ttf'];

  /** 小红书视频 URL 常见域名关键词（向后兼容） */
  const VIDEO_URL_KEYWORDS = ['sns-video', 'xhscdn'];

  /** 抖音视频 CDN 域名关键词 */
  const DOUYIN_CDN_KEYWORDS = ['douyinvod', 'bytecdn.cn', 'pstatp.com', 'toutiaovod'];

  /** 无水印视频 URL 标识 */
  const NO_WATERMARK_INDICATORS = ['no watermark', 'nwm', 'origin', 'source'];

  /** 中文兜底文案；Chrome i18n 不可用时仍能正常显示 */
  const FALLBACK_MESSAGES = {
    appName: '短视频下载器',
    appShortName: '短视频下载',
    appDescription: '一键下载小红书和抖音中的视频，支持批量下载和无水印视频提取',
    refresh: '重新检测',
    detectingVideos: '正在检测视频...',
    redetectingVideos: '正在重新检测...',
    openXhsPage: '请打开小红书或抖音页面后使用',
    openVideoPageHint: '请打开包含视频的小红书或抖音页面',
    unableDetectRefresh: '无法检测视频，请刷新页面',
    noVideoDetected: '未检测到视频',
    detectedVideoCount: '已检测到 $1 个视频',
    batchVideoCount: '共 $1 个视频',
    statusVideoCount: '$1 个视频',
    downloadAll: '全部下载',
    footerText: '仅用于个人学习 · 请尊重原创内容',
    coverAlt: '封面',
    noWatermark: '无水印',
    unknownTitle: '未知标题',
    networkCapture: '网络捕获',
    pageDetected: '页面检测',
    download: '下载',
    downloadVideo: '下载视频',
    downloading: '下载中...',
    downloaded: '已下载',
    redownload: '重新下载',
    retry: '重试',
    copyLink: '复制链接',
    refreshFailed: '刷新失败，请重试',
    currentVideoNotFound: '未检测到当前视频，请稍等后重试',
    downloadRequestFailed: '下载请求发送失败，请重试',
    downloadStarted: '视频下载已开始',
    downloadComplete: '视频下载完成: $1',
    missingVideoUrl: '缺少视频 URL',
    unsafeUrlProtocol: '不安全的 URL 协议',
    invalidVideoUrl: '视频 URL 格式无效: $1',
    allDownloadMethodsFailed: '所有下载方案均失败',
    downloadFailedWithError: '下载失败: $1',
    downloadInterrupted: '下载中断',
    fileNamePrefix: '短视频',
    unknownAuthor: '未知作者',
    videoFallbackTitle: '视频',
    unknownFileSize: '未知大小'
  };

  /**
   * 获取当前 UI 语言
   * @returns {string}
   */
  function getLocale() {
    try {
      if (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage) {
        return chrome.i18n.getUILanguage();
      }
    } catch (e) {
      // Keep fallback below.
    }
    if (typeof navigator !== 'undefined' && navigator.language) return navigator.language;
    return 'zh-CN';
  }

  /**
   * 获取本地化文案
   * @param {string} key
   * @param {string|string[]} substitutions
   * @returns {string}
   */
  function t(key, substitutions = []) {
    const args = Array.isArray(substitutions) ? substitutions : [substitutions];
    try {
      if (typeof chrome !== 'undefined' && chrome.i18n?.getMessage) {
        const message = chrome.i18n.getMessage(key, args);
        if (message) return message;
      }
    } catch (e) {
      // Keep fallback below.
    }

    let message = FALLBACK_MESSAGES[key] || key;
    args.forEach((value, index) => {
      message = message.replace(new RegExp(`\\$${index + 1}`, 'g'), String(value));
    });
    return message;
  }

  /**
   * 应用 data-i18n 标记到当前文档
   * @param {Document|HTMLElement} root
   */
  function localizeDocument(root = document) {
    root.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    root.querySelectorAll('[data-i18n-title]').forEach((el) => {
      el.title = t(el.dataset.i18nTitle);
    });
    root.querySelectorAll('[data-i18n-alt]').forEach((el) => {
      el.alt = t(el.dataset.i18nAlt);
    });
  }

  /**
   * 判断 URL 是否为视频资源链接
   * 排除图片、CSS、JS 等静态资源，但对视频 CDN 保持宽松匹配
   * @param {string} url - 待检测的 URL
   * @returns {boolean} 是否为视频 URL
   */
  function isVideoUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const lowerUrl = url.toLowerCase();
    const pathPart = lowerUrl.split('?')[0];
    let urlObj = null;
    try {
      urlObj = new URL(url);
    } catch (e) {
      // 相对 URL 继续使用字符串规则判断。
    }

    // 先排除明确的非视频静态资源后缀
    const nonVideoExts = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.ico', '.css', '.js', '.woff', '.woff2', '.ttf', '.html', '.json'];
    for (const ext of nonVideoExts) {
      if (pathPart.endsWith(ext)) return false;
    }

    // 检查视频文件扩展名
    for (const ext of VIDEO_EXTENSIONS) {
      if (pathPart.includes(ext)) return true;
    }

    // 小红书视频 CDN。不要把所有 xhscdn 资源都算作视频，图片也大量走这个域名。
    if (lowerUrl.includes('sns-video')) return true;
    if (isLikelyXhsVideoCdnUrl(lowerUrl, pathPart, urlObj)) return true;

    // 抖音视频 CDN
    for (const keyword of DOUYIN_CDN_KEYWORDS) {
      if (lowerUrl.includes(keyword)) {
        if (keyword === 'douyinvod' || keyword === 'toutiaovod') return true;
        if (isLikelyDouyinVideoCdnUrl(lowerUrl, pathPart, urlObj)) return true;
      }
    }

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
   * @param {URL|null} urlObj
   * @returns {boolean}
   */
  function isLikelyDouyinVideoCdnUrl(lowerUrl, pathPart, urlObj) {
    const hasDouyinCdn = DOUYIN_CDN_KEYWORDS.some(kw => lowerUrl.includes(kw));
    if (!hasDouyinCdn) return false;
    if (lowerUrl.includes('douyinvod') || lowerUrl.includes('toutiaovod')) return true;
    const videoPath = /\/(video|vod|play|media|aweme)\b/.test(pathPart);
    const staticPath = /\.(jpg|jpeg|png|gif|webp|css|js|woff|woff2|ttf)$/i.test(pathPart);
    return !staticPath && videoPath;
  }

  /**
   * 从 URL 中去除水印参数，尝试获取无水印版本
   * @param {string} url - 原始视频 URL
   * @returns {string} 处理后的 URL
   */
  function tryRemoveWatermark(url) {
    if (!url) return url;
    try {
      const normalizedUrl = url.startsWith('//') ? `https:${url}` : url;
      const baseUrl = typeof location !== 'undefined' ? location.href : undefined;
      const urlObj = new URL(normalizedUrl, baseUrl);
      // 移除常见水印相关参数（小红书 + 抖音）
      urlObj.searchParams.delete('watermark');
      urlObj.searchParams.delete('wm');
      urlObj.searchParams.delete('watermark_type');
      urlObj.searchParams.delete('ratio');
      urlObj.searchParams.delete('abtest');
      urlObj.searchParams.delete('policy');
      // 尝试替换路径中的水印标识
      let pathname = urlObj.pathname;
      pathname = pathname.replace(/\/wm\//i, '/');
      pathname = pathname.replace(/_wm/i, '');
      pathname = pathname.replace(/\/watermark\//i, '/');
      urlObj.pathname = pathname;
      return urlObj.toString();
    } catch (e) {
      return url;
    }
  }

  /**
   * 生成安全的文件名（始终以 .mp4 结尾）
   * @param {string} author - 作者名
   * @param {string} title - 视频标题
   * @returns {string} 安全的文件名
   */
  function sanitizeFileName(author, title) {
    const safeAuthor = (author || t('unknownAuthor')).replace(/[\\/:*?"<>|]/g, '_').substring(0, 20);
    const safeTitle = (title || t('videoFallbackTitle')).replace(/[\\/:*?"<>|]/g, '_').substring(0, 40);
    let name = `${t('fileNamePrefix')}_${safeAuthor}_${safeTitle}`;
    // 去掉已有的扩展名，确保最终以 .mp4 结尾
    name = name.replace(/\.(mp4|webm|m3u8|css|js|jpg|png|gif|webp)$/i, '');
    return name + '.mp4';
  }

  /**
   * 从 URL 中提取视频 ID
   * @param {string} url - 视频 URL
   * @returns {string} 视频 ID
   */
  function extractVideoId(url) {
    if (!url) return '';
    const match = url.match(/\/([a-f0-9]{24,})/i) || url.match(/video\/([^/?]+)/);
    return match ? match[1] : url.substring(url.lastIndexOf('/') + 1, url.lastIndexOf('.'));
  }

  /**
   * 截断文本到指定长度
   * @param {string} text - 原始文本
   * @param {number} maxLength - 最大长度
   * @returns {string} 截断后的文本
   */
  function truncateText(text, maxLength = 50) {
    if (!text) return '';
    return text.length > maxLength ? text.substring(0, maxLength) + '...' : text;
  }

  /**
   * 格式化文件大小
   * @param {number} bytes - 字节数
   * @returns {string} 格式化后的字符串
   */
  function formatFileSize(bytes) {
    if (!bytes || bytes <= 0) return t('unknownFileSize');
    const units = ['B', 'KB', 'MB', 'GB'];
    let index = 0;
    let size = bytes;
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024;
      index++;
    }
    return `${size.toFixed(1)} ${units[index]}`;
  }

  /**
   * 生成唯一 ID
   * @returns {string} 唯一标识符
   */
  function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substring(2, 8);
  }

  /**
   * 去重视频列表
   * 只有可信 noteId 才按笔记聚合，否则回退到视频 URL 路径，避免瀑布流父级 id 误删不同卡片。
   * @param {Array} videos - 视频信息列表
   * @returns {Array} 去重后的列表
   */
  function deduplicateVideos(videos) {
    const byKey = new Map();
    const order = [];

    for (const rawVideo of videos) {
      const video = normalizeVideoCandidate(rawVideo);
      if (!video) continue;

      const key = getVideoDedupKey(video);
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, video);
        order.push(key);
        continue;
      }

      byKey.set(key, mergeDuplicateVideos(existing, video));
    }

    return order.map((key) => byKey.get(key));
  }

  /**
   * 标准化待合并的视频候选
   * @param {object} video
   * @returns {object|null}
   */
  function normalizeVideoCandidate(video) {
    if (!video || !video.url || !isVideoUrl(video.url)) return null;

    const cleanUrl = tryRemoveWatermark(video.url);
    return {
      ...video,
      id: video.id || generateId(),
      url: cleanUrl,
      originalUrl: video.originalUrl || video.url,
      noWatermark: Boolean(video.noWatermark || cleanUrl !== video.url)
    };
  }

  /**
   * 生成稳定去重 key
   * @param {object} video
   * @returns {string}
   */
  function getVideoDedupKey(video) {
    const noteId = getReliableNoteId(video);
    if (noteId) return `note:${noteId}`;

    const urlKey = getUrlWithoutQuery(video.url);
    const cardKey = getStableText(video.cardUrl || video.cardId);
    return cardKey ? `card:${cardKey}|url:${urlKey}` : `url:${urlKey}`;
  }

  /**
   * 判断 noteId 是否足够可信，可用于跨码流聚合
   * @param {object} video
   * @returns {string}
   */
  function getReliableNoteId(video) {
    const noteId = getStableText(video.noteId);
    if (!noteId || video.noteIdTrusted === false || video.noteIdSource === 'generic-id') return '';
    if (video.noteIdTrusted === true) return noteId;
    // 小红书 hex ID (16-32 chars) 或 抖音 numeric ID (15-20 digits)
    return /^[a-f0-9]{16,32}$/i.test(noteId) || /^\d{15,20}$/.test(noteId) ? noteId : '';
  }

  /**
   * 合并重复候选，保留评分更高的下载 URL，同时补齐更完整的元信息
   * @param {object} existing
   * @param {object} incoming
   * @returns {object}
   */
  function mergeDuplicateVideos(existing, incoming) {
    const existingScore = scoreVideoCandidate(existing);
    const incomingScore = scoreVideoCandidate(incoming);
    const primary = incomingScore > existingScore ? incoming : existing;
    const secondary = primary === incoming ? existing : incoming;

    return {
      ...secondary,
      ...primary,
      id: primary.id || secondary.id || generateId(),
      title: chooseText(primary.title, secondary.title),
      author: chooseText(primary.author, secondary.author),
      cover: chooseCover(primary.cover, secondary.cover),
      noteId: getReliableNoteId(primary) || getReliableNoteId(secondary) || chooseText(primary.noteId, secondary.noteId),
      noteIdTrusted: primary.noteIdTrusted === true || secondary.noteIdTrusted === true,
      noteIdSource: primary.noteIdSource || secondary.noteIdSource || '',
      cardUrl: primary.cardUrl || secondary.cardUrl || '',
      originalUrl: primary.originalUrl || secondary.originalUrl || primary.url,
      noWatermark: Boolean(primary.noWatermark || secondary.noWatermark),
      timestamp: Math.min(primary.timestamp || Date.now(), secondary.timestamp || Date.now()),
      qualityScore: Math.max(existingScore, incomingScore)
    };
  }

  /**
   * 给候选打分，避免低质量 network/performance 条目覆盖 page-api 元信息
   * @param {object} video
   * @returns {number}
   */
  function scoreVideoCandidate(video) {
    const sourceWeights = {
      'page-api': 80,
      api: 70,
      dom: 55,
      network: 35,
      performance: 25
    };

    let score = sourceWeights[video.source] || 40;
    if (getReliableNoteId(video)) score += 25;
    if (video.title) score += 12;
    if (video.author) score += 6;
    if (isUsableCoverUrl(video.cover)) score += 18;
    if (video.noWatermark) score += 8;
    if (/\.mp4(?:$|\?)/i.test(video.url)) score += 5;
    if (/\.m3u8(?:$|\?)/i.test(video.url)) score -= 3;
    return score;
  }

  /**
   * 取更适合展示的文本
   * @param {string} preferred
   * @param {string} fallback
   * @returns {string}
   */
  function chooseText(preferred, fallback) {
    const first = getStableText(preferred);
    const second = getStableText(fallback);
    if (!first) return second;
    if (!second) return first;
    return first.length >= second.length ? first : second;
  }

  /**
   * 取更适合展示的封面 URL
   * @param {string} preferred
   * @param {string} fallback
   * @returns {string}
   */
  function chooseCover(preferred, fallback) {
    if (isUsableCoverUrl(preferred)) return preferred;
    if (isUsableCoverUrl(fallback)) return fallback;
    return '';
  }

  /**
   * 判断封面是否可用于展示
   * @param {string} url
   * @returns {boolean}
   */
  function isUsableCoverUrl(url) {
    if (!url || typeof url !== 'string' || isVideoUrl(url)) return false;
    const lower = url.toLowerCase();
    if (lower.startsWith('data:image/')) return true;
    if (!/^https?:\/\//i.test(lower) && !lower.startsWith('//')) return false;
    return !/(avatar|icon|sprite|logo|placeholder)/i.test(lower);
  }

  /**
   * 去掉查询参数后的 URL
   * @param {string} url
   * @returns {string}
   */
  function getUrlWithoutQuery(url) {
    if (!url || typeof url !== 'string') return '';
    try {
      const urlObj = new URL(url, typeof location !== 'undefined' ? location.href : undefined);
      urlObj.search = '';
      urlObj.hash = '';
      return urlObj.toString();
    } catch (e) {
      return url.split('?')[0].split('#')[0];
    }
  }

  /**
   * 稳定化文本字段
   * @param {any} value
   * @returns {string}
   */
  function getStableText(value) {
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number') return String(value);
    return '';
  }

  /**
   * 安全地发送 Chrome 消息
   * @param {object} message - 消息对象
   * @returns {Promise} 响应 Promise
   */
  function sendMessage(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve(response);
          }
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  /**
   * 解析小红书/抖音页面中的笔记/视频 ID
   * @param {string} url - 页面 URL
   * @returns {string|null} ID
   */
  function extractNoteId(url) {
    if (!url) return null;
    // 抖音：详情页 /video/123、图文 /note/123，以及首页弹窗播放 ?modal_id=123
    const douyinMatch = url.match(/douyin\.com\/(?:video|note)\/(\d+)/i) ||
                        url.match(/[?&]modal_id=(\d+)/i);
    if (douyinMatch) return douyinMatch[1];
    const match = url.match(/xiaohongshu\.com\/explore\/([a-f0-9]+)/i) ||
                  url.match(/xiaohongshu\.com\/discovery\/item\/([a-f0-9]+)/i) ||
                  url.match(/xiaohongshu\.com\/search_result\/.*notes=([a-f0-9]+)/i);
    return match ? match[1] : null;
  }

  /**
   * 判断当前页面是否为小红书笔记详情页或抖音视频详情页
   * @param {string} url - 页面 URL
   * @returns {boolean}
   */
  function isNotePage(url) {
    if (!url) return false;
    return /xiaohongshu\.com\/explore\//i.test(url) ||
           /xiaohongshu\.com\/discovery\/item\//i.test(url) ||
           /douyin\.com\/(?:video|note)\/\d+/i.test(url) ||
           /douyin\.com\/.*[?&]modal_id=\d+/i.test(url);
  }

  /**
   * 判断当前页面是否为发现页或主页
   * @param {string} url - 页面 URL
   * @returns {boolean}
   */
  function isFeedPage(url) {
    if (!url) return false;
    return /xiaohongshu\.com\/(explore|search_result|user\/profile)/i.test(url) ||
           /douyin\.com/i.test(url);
  }

  /**
   * 判断当前页面是否为抖音视频详情页
   * @param {string} url - 页面 URL
   * @returns {boolean}
   */
  function isDouyinVideoPage(url) {
    if (!url) return false;
    return /douyin\.com\/(?:video|note)\/\d+/i.test(url) ||
           /douyin\.com\/.*[?&]modal_id=\d+/i.test(url);
  }

  /**
   * 检测 URL 对应的平台
   * @param {string} url - 页面 URL
   * @returns {'xhs'|'douyin'|'unknown'}
   */
  function detectPlatform(url) {
    if (!url) return 'unknown';
    if (url.includes('xiaohongshu.com')) return 'xhs';
    if (url.includes('douyin.com')) return 'douyin';
    return 'unknown';
  }

  // 导出模块
  return {
    isVideoUrl,
    tryRemoveWatermark,
    sanitizeFileName,
    extractVideoId,
    truncateText,
    formatFileSize,
    generateId,
    deduplicateVideos,
    t,
    getLocale,
    localizeDocument,
    sendMessage,
    extractNoteId,
    isNotePage,
    isFeedPage,
    isDouyinVideoPage,
    detectPlatform,
    VIDEO_URL_KEYWORDS,
    DOUYIN_CDN_KEYWORDS,
    NO_WATERMARK_INDICATORS,
    isLikelyXhsVideoCdnUrl,
    isLikelyDouyinVideoCdnUrl
  };
})();

// 在 Node / Service Worker 环境中导出
if (typeof self !== 'undefined' && typeof importScripts === 'function') {
  self.XhsUtils = XhsUtils;
}
