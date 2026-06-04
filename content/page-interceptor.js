/**
 * Page World Interceptor
 * Runs in the page context so it can observe requests made by Xiaohongshu/Douyin's own scripts.
 */
(() => {
  'use strict';

  if (window.__XHS_VIDEO_DOWNLOADER_INTERCEPTOR__) return;
  window.__XHS_VIDEO_DOWNLOADER_INTERCEPTOR__ = true;

  // 抖音播放器内置防篡改检测：一旦发现 window.fetch / XMLHttpRequest.prototype
  // 不再是原生函数，就会禁用 MSE 视频轨（表现为"只有声音没有画面"）。
  // 因此在抖音域名下绝不覆盖这些全局对象，改为完全依赖被动方式：
  //   1) RENDER_DATA / __INITIAL_STATE__ 的只读扫描（下方仍会执行）
  //   2) background.js 的 webRequest 被动抓取真实媒体 URL
  //   3) content.js 的 PerformanceObserver
  const IS_DOUYIN = /(^|\.)douyin\.com$/i.test(location.hostname);

  const MESSAGE_SOURCE = 'xhs-video-downloader-page';
  const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.m3u8'];
  const NON_VIDEO_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.ico', '.css', '.js', '.woff', '.woff2', '.ttf', '.html', '.json'];

  function isVideoUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const lowerUrl = url.toLowerCase();
    const pathPart = lowerUrl.split('?')[0];
    let urlObj = null;
    try {
      urlObj = new URL(url, window.location.href);
    } catch (e) {
      // Keep string-based checks below as fallback.
    }

    for (const ext of NON_VIDEO_EXTENSIONS) {
      if (pathPart.endsWith(ext)) return false;
    }

    for (const ext of VIDEO_EXTENSIONS) {
      if (pathPart.includes(ext)) return true;
    }

    if (lowerUrl.includes('sns-video')) return true;
    if (isLikelyXhsVideoCdnUrl(lowerUrl, pathPart, urlObj)) return true;

    // 抖音视频 CDN
    const DOUYIN_CDN = ['douyinvod', 'bytecdn.cn', 'pstatp.com', 'toutiaovod'];
    for (const kw of DOUYIN_CDN) {
      if (lowerUrl.includes(kw)) {
        if (kw === 'douyinvod' || kw === 'toutiaovod') return true;
        if (isLikelyDouyinVideoCdnUrl(lowerUrl, pathPart)) return true;
      }
    }

    return false;
  }

  function isLikelyXhsVideoCdnUrl(lowerUrl, pathPart, urlObj) {
    if (!lowerUrl.includes('xhscdn')) return false;

    const host = urlObj?.hostname?.toLowerCase?.() || '';
    const videoHost = host.includes('video') && !host.includes('webpic') && !host.includes('static');
    const videoPath = /\/(stream|video|media|vod|mv|hls|play)\b/.test(pathPart);
    const staticPath = /\/(fe-platform|formula-static|public\/resource|web-static)\b/.test(pathPart);

    return !staticPath && (videoHost || videoPath);
  }

  function isLikelyDouyinVideoCdnUrl(lowerUrl, pathPart) {
    if (lowerUrl.includes('douyinvod') || lowerUrl.includes('toutiaovod')) return true;
    const videoPath = /\/(video|vod|play|media|aweme)\b/.test(pathPart);
    const staticPath = /\.(jpg|jpeg|png|gif|webp|css|js|woff|woff2|ttf)$/i.test(pathPart);
    return !staticPath && videoPath;
  }

  function tryRemoveWatermark(url) {
    if (!url) return url;
    try {
      const urlObj = new URL(url, window.location.href);
      urlObj.searchParams.delete('watermark');
      urlObj.searchParams.delete('wm');
      urlObj.searchParams.delete('watermark_type');
      urlObj.searchParams.delete('ratio');
      urlObj.searchParams.delete('abtest');
      urlObj.searchParams.delete('policy');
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

  function findVideoUrlsInObject(obj, depth = 0, context = {}) {
    const results = [];
    if (depth > 10 || !obj) return results;

    if (typeof obj === 'string') {
      if (isVideoUrl(obj)) {
        const cleanUrl = tryRemoveWatermark(obj);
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
      const videoKeys = [
        'url',
        'stream_url',
        'streamUrl',
        'master_url',
        'masterUrl',
        'backup_urls',
        'backupUrls',
        'video_url',
        'videoUrl',
        'media_url',
        'mediaUrl',
        'mp4_url',
        'h264_url',
        'h265_url',
        'play_url',
        'download_url',
        'main_url',
        'url_default',
        'url_list',
        'origin_video_key',
        'consumer',
        'origin_video',
        'no_watermark',
        // 抖音特有字段
        'play_addr',
        'download_addr',
        'bit_rate',
        'play_api',
        'download_suffix_logo_addr'
      ];

      for (const key of videoKeys) {
        const value = obj[key];
        if (!value) continue;

        if (typeof value === 'string' && isVideoUrl(value)) {
          const cleanUrl = tryRemoveWatermark(value);
          results.push({
            url: cleanUrl,
            originalUrl: value,
            noWatermark: cleanUrl !== value,
            ...nextContext
          });
        } else if (Array.isArray(value)) {
          for (const item of value) {
            const url = typeof item === 'string' ? item : (item?.url || item?.master_url || item?.masterUrl || item?.video_url || item?.videoUrl || '');
            if (isVideoUrl(url)) {
              const cleanUrl = tryRemoveWatermark(url);
              results.push({
                url: cleanUrl,
                originalUrl: url,
                noWatermark: cleanUrl !== url,
                ...nextContext
              });
            }
          }
        } else if (typeof value === 'object') {
          const subUrl = value.url || value.master_url || value.masterUrl || value.video_url || value.videoUrl || '';
          if (isVideoUrl(subUrl)) {
            const cleanUrl = tryRemoveWatermark(subUrl);
            results.push({
              url: cleanUrl,
              originalUrl: subUrl,
              noWatermark: cleanUrl !== subUrl,
              ...nextContext
            });
          }
        }
      }

      for (const value of Object.values(obj)) {
        if (typeof value === 'object' || Array.isArray(value)) {
          results.push(...findVideoUrlsInObject(value, depth + 1, nextContext));
        }
      }
    }

    return results;
  }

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
      obj.aweme_detail?.author?.nickname,
      obj.aweme?.author?.nickname
    );
    const cover = firstVideoCover(obj);
    const hasCardScope = Boolean(
      noteId ||
      obj.note_card ||
      obj.noteCard ||
      obj.video ||
      obj.video_info ||
      obj.videoInfo ||
      obj.aweme_detail ||
      obj.aweme ||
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
      obj.aweme_id,
      obj.aweme_detail?.aweme_id,
      obj.aweme?.aweme_id
    );
  }

  function firstNonEmpty(...values) {
    for (const value of values) {
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (typeof value === 'number') return String(value);
    }
    return '';
  }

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
      obj.aweme_detail?.video?.cover?.url_list?.[0],
      obj.aweme?.video?.cover?.url_list?.[0],
      obj.video?.cover?.url_list?.[0]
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

  function normalizeCoverUrl(value) {
    const url = typeof value === 'string' ? value : '';
    if (!url || isVideoUrl(url)) return '';
    if (/(avatar|icon|sprite|logo|placeholder)/i.test(url)) return '';
    if (url.startsWith('//')) return `https:${url}`;
    if (/^https?:\/\//i.test(url) || url.startsWith('data:image/')) return url;
    return '';
  }

  function postVideos(videos, apiUrl) {
    if (!videos || videos.length === 0) return;
    window.postMessage({
      source: MESSAGE_SOURCE,
      type: 'VIDEO_URLS_FOUND',
      apiUrl,
      videos
    }, '*');
  }

  function scanInitialState(reason) {
    try {
      const state = window.__INITIAL_STATE__;
      if (!state) return;
      postVideos(findVideoUrlsInObject(state), reason || 'initial-state');
    } catch (e) {
      // Ignore page state access errors.
    }
  }

  function scanRenderData(reason) {
    try {
      const el = document.getElementById('RENDER_DATA');
      if (!el || !el.textContent) return;
      const decoded = decodeURIComponent(el.textContent);
      const data = JSON.parse(decoded);
      postVideos(findVideoUrlsInObject(data), reason || 'render-data');
    } catch (e) {
      // Ignore parse errors.
    }
  }

  function extractVideoUrlsFromText(text, apiUrl) {
    try {
      postVideos(findVideoUrlsInObject(JSON.parse(text)), apiUrl);
    } catch (e) {
      // Ignore non-JSON responses.
    }
  }

  function shouldInspectUrl(url) {
    if (!url || typeof url !== 'string') return false;
    // 只检查可能返回 JSON 的 API 端点。绝不匹配裸媒体 CDN 域名
    // （xhscdn / sns-video / douyinvod / bytecdn）——否则会对视频字节流
    // 执行 clone().text()，缓冲整段视频，拖垮甚至阻断播放。
    // 真实媒体 URL 仍由 content.js 的 PerformanceObserver 捕获，不会遗漏。
    return url.includes('/api/sns/') ||
      url.includes('homefeed') ||
      url.includes('note/') ||
      url.includes('aweme/') ||
      url.includes('feed');
  }

  // 仅在非抖音站点（小红书）覆盖 fetch/XHR。抖音下跳过，避免触发防篡改保护。
  if (!IS_DOUYIN) {
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...args) {
      this.__xhsVideoDownloaderUrl = typeof url === 'string' ? url : (url?.toString?.() || '');
      return originalOpen.call(this, method, url, ...args);
    };

    XMLHttpRequest.prototype.send = function (...args) {
      this.addEventListener('load', function () {
        try {
          const url = this.__xhsVideoDownloaderUrl || '';
          if (!shouldInspectUrl(url)) return;
          const contentType = this.getResponseHeader('content-type') || '';
          if (contentType.includes('json') || /^\s*[\[{]/.test(this.responseText || '')) {
            extractVideoUrlsFromText(this.responseText, url);
          }
        } catch (e) {
          // Keep the host page unaffected.
        }
      }, { once: true });

      return originalSend.apply(this, args);
    };

    const originalFetch = window.fetch;
    window.fetch = async function (...args) {
      const response = await originalFetch.apply(this, args);
      try {
        const request = args[0];
        const url = typeof request === 'string' ? request : (request?.url || request?.toString?.() || '');
        const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
        // 仅在 JSON / 文本 API 响应上扫描；绝不 clone 视频等二进制流。
        if (shouldInspectUrl(url) && (contentType.includes('json') || contentType.includes('text'))) {
          response.clone().text()
            .then((text) => extractVideoUrlsFromText(text, url))
            .catch(() => {});
        }
      } catch (e) {
        // Keep the host page unaffected.
      }
      return response;
    };
  }

  scanInitialState('initial-state:document-start');
  scanRenderData('render-data:document-start');
  document.addEventListener('DOMContentLoaded', () => {
    scanInitialState('initial-state:domcontentloaded');
    scanRenderData('render-data:domcontentloaded');
  }, { once: true });
  window.addEventListener('load', () => {
    scanInitialState('initial-state:load');
    scanRenderData('render-data:load');
  }, { once: true });
  setTimeout(() => {
    scanInitialState('initial-state:delay-1500');
    scanRenderData('render-data:delay-1500');
  }, 1500);
  setTimeout(() => {
    scanInitialState('initial-state:delay-4000');
    scanRenderData('render-data:delay-4000');
  }, 4000);
})();
