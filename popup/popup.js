/**
 * Popup 逻辑
 * 管理视频列表显示、下载操作、状态更新
 */

(() => {
  'use strict';

  /** 当前检测到的视频列表 */
  let videoList = [];

  /** Popup 当前展示一次稳定快照，避免页面预加载导致数量跳动 */
  let hasLoadedSnapshot = false;

  /** 主动加载快照期间忽略异步推送，避免渲染过程数量跳动 */
  let isLoadingSnapshot = false;

  /** 下载状态追踪 */
  const downloadStatus = new Map();

  /** DOM 元素引用 */
  const elements = {
    videoList: document.getElementById('videoList'),
    emptyState: document.getElementById('emptyState'),
    statusText: document.getElementById('statusText'),
    statusCount: document.getElementById('statusCount'),
    refreshBtn: document.getElementById('refreshBtn'),
    retryBtn: document.getElementById('retryBtn'),
    downloadAllBtn: document.getElementById('downloadAllBtn'),
    batchBar: document.getElementById('batchBar'),
    batchInfo: document.getElementById('batchInfo')
  };

  const icons = {
    download14: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    download16: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    spinner14: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" class="spin-icon"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    spinner16: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" class="spin-icon"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    check14: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };

  /**
   * 初始化 Popup
   */
  async function init() {
    applyLocalization();
    bindEvents();
    await loadVideos();
  }

  /**
   * 应用静态页面文案
   */
  function applyLocalization() {
    document.documentElement.lang = XhsUtils.getLocale().toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
    document.title = XhsUtils.t('appName');
    XhsUtils.localizeDocument(document);
  }

  /**
   * 渲染图标 + 文案按钮内容
   * @param {string} icon
   * @param {string} label
   * @returns {string}
   */
  function buttonHtml(icon, label) {
    return `${icon}<span>${escapeHtml(label)}</span>`;
  }

  /**
   * 绑定事件监听器
   */
  function bindEvents() {
    elements.refreshBtn.addEventListener('click', handleRefresh);
    elements.retryBtn.addEventListener('click', handleRefresh);
    elements.downloadAllBtn.addEventListener('click', handleDownloadAll);

    // 监听来自 Background / Content Script 的消息
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message.type === 'VIDEOS_UPDATED' && !hasLoadedSnapshot && !isLoadingSnapshot) {
        videoList = message.data.videos || [];
        renderVideoList();
        hasLoadedSnapshot = true;
      }
      sendResponse({ received: true });
    });
  }

  /**
   * 加载视频列表
   */
  async function loadVideos() {
    updateStatus(XhsUtils.t('detectingVideos'));
    renderSkeleton();
    isLoadingSnapshot = true;

    try {
      // 获取当前活动标签页
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

      if (!tab || !tab.url || (!tab.url.includes('xiaohongshu.com') && !tab.url.includes('douyin.com'))) {
        videoList = [];
        showEmpty(XhsUtils.t('openXhsPage'));
        hasLoadedSnapshot = true;
        return;
      }

      // 向 Content Script 请求视频列表
      const response = await chrome.tabs.sendMessage(tab.id, { type: 'GET_VIDEOS' });

      if (response && response.videos) {
        videoList = response.videos;
      }

      // 同时从 Background 获取网络捕获的 URL
      const capturedResponse = await chrome.runtime.sendMessage({
        type: 'GET_CAPTURED_URLS',
        data: { tabId: tab.id }
      });
      if (capturedResponse && capturedResponse.urls && (XhsUtils.isNotePage(tab.url) || videoList.length === 0)) {
        mergeCapturedUrls(capturedResponse.urls, tab.url);
      }

      renderVideoList();
      hasLoadedSnapshot = true;
    } catch (err) {
      console.error('[短视频下载器] 加载视频失败:', err);
      showEmpty(XhsUtils.t('unableDetectRefresh'));
    } finally {
      isLoadingSnapshot = false;
    }
  }

  /**
   * 合并网络捕获的视频 URL
   * @param {Array} capturedUrls - 捕获的视频 URL 列表
   * @param {string} pageUrl - 当前标签页 URL
   */
  function mergeCapturedUrls(capturedUrls, pageUrl = '') {
    if (!capturedUrls || capturedUrls.length === 0) return;

    const existingUrls = new Set(videoList.map((v) => v.url.split('?')[0]));
    const pageNoteId = XhsUtils.isNotePage(pageUrl) ? XhsUtils.extractNoteId(pageUrl) : '';

    for (const item of capturedUrls) {
      const url = item.url;
      if (!url) continue;
      if (!XhsUtils.isVideoUrl(url)) continue;

      const cleanUrl = XhsUtils.tryRemoveWatermark(url);
      const baseUrl = cleanUrl.split('?')[0];

      if (!existingUrls.has(baseUrl)) {
        videoList.push({
          id: XhsUtils.generateId(),
          url: cleanUrl,
          originalUrl: url,
          noWatermark: cleanUrl !== url,
          title: item.title || '',
          author: item.author || '',
          cover: item.cover || '',
          noteId: item.noteId || pageNoteId || '',
          noteIdTrusted: Boolean(item.noteIdTrusted || pageNoteId),
          noteIdSource: item.noteIdSource || (pageNoteId ? 'page-url' : ''),
          cardUrl: item.cardUrl || '',
          source: item.source || 'network',
          timestamp: item.timestamp || Date.now()
        });
        existingUrls.add(baseUrl);
      }
    }
  }

  /**
   * 渲染骨架屏占位（加载态）
   * @param {number} count - 占位卡片数量
   */
  function renderSkeleton(count = 3) {
    elements.emptyState.style.display = 'none';
    elements.batchBar.style.display = 'none';
    elements.videoList.style.display = 'flex';
    elements.videoList.innerHTML = '';

    for (let i = 0; i < count; i++) {
      const card = document.createElement('div');
      card.className = 'skeleton-card';
      card.innerHTML = `
        <div class="skeleton-cover"></div>
        <div class="skeleton-info">
          <div class="skeleton-line w-90"></div>
          <div class="skeleton-line w-60"></div>
          <div class="skeleton-line w-40"></div>
        </div>
      `;
      elements.videoList.appendChild(card);
    }
  }

  /**
   * 渲染视频列表
   */
  function renderVideoList() {
    // 去重
    videoList = XhsUtils.deduplicateVideos(videoList);

    if (videoList.length === 0) {
      showEmpty(XhsUtils.t('noVideoDetected'));
      return;
    }

    // 隐藏空状态
    elements.emptyState.style.display = 'none';
    elements.videoList.style.display = 'flex';

    // 更新状态
    updateStatus(XhsUtils.t('detectedVideoCount', [String(videoList.length)]));

    // 显示批量操作栏
    if (videoList.length > 1) {
      elements.batchBar.style.display = 'flex';
      elements.batchInfo.textContent = XhsUtils.t('batchVideoCount', [String(videoList.length)]);
    } else {
      elements.batchBar.style.display = 'none';
    }

    // 渲染列表
    elements.videoList.innerHTML = '';
    for (const video of videoList) {
      const card = createVideoCard(video);
      elements.videoList.appendChild(card);
    }
  }

  /**
   * 创建视频卡片元素
   * @param {object} video - 视频信息
   * @returns {HTMLElement} 卡片元素
   */
  function createVideoCard(video) {
    const card = document.createElement('div');
    card.className = 'video-card';
    card.dataset.videoId = video.id;

    const status = downloadStatus.get(video.id);

    // 构建封面区域
    const coverWrapper = document.createElement('div');
    coverWrapper.className = 'cover-wrapper';

    const safeCover = getSafeImageSrc(video.cover);
    if (safeCover) {
      const img = document.createElement('img');
      img.src = safeCover;
      img.alt = XhsUtils.t('coverAlt');
      img.loading = 'lazy';
      img.onerror = function () {
        coverWrapper.innerHTML = '';
        const placeholder = document.createElement('div');
        placeholder.className = 'cover-placeholder';
        placeholder.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><rect x="2" y="4" width="20" height="16" rx="2" stroke="#c5c5cd" stroke-width="1.5"/><path d="M10 9l5 3-5 3V9z" stroke="#c5c5cd" stroke-width="1.5"/></svg>';
        coverWrapper.appendChild(placeholder);
        if (video.noWatermark) {
          const badge = document.createElement('span');
          badge.className = 'no-watermark-badge';
          badge.textContent = XhsUtils.t('noWatermark');
          coverWrapper.appendChild(badge);
        }
      };
      coverWrapper.appendChild(img);
    } else {
      const placeholder = document.createElement('div');
      placeholder.className = 'cover-placeholder';
      placeholder.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><rect x="2" y="4" width="20" height="16" rx="2" stroke="#c5c5cd" stroke-width="1.5"/><path d="M10 9l5 3-5 3V9z" stroke="#c5c5cd" stroke-width="1.5"/></svg>';
      coverWrapper.appendChild(placeholder);
    }

    if (video.noWatermark) {
      const badge = document.createElement('span');
      badge.className = 'no-watermark-badge';
      badge.textContent = XhsUtils.t('noWatermark');
      coverWrapper.appendChild(badge);
    }

    // 构建信息区域
    const infoDiv = document.createElement('div');
    infoDiv.className = 'video-info';

    const titleDiv = document.createElement('div');
    titleDiv.className = 'video-title';
    titleDiv.title = video.title || XhsUtils.t('unknownTitle');
    titleDiv.textContent = video.title || XhsUtils.t('unknownTitle');
    infoDiv.appendChild(titleDiv);

    const metaDiv = document.createElement('div');
    metaDiv.className = 'video-meta';
    if (video.author) {
      const authorSpan = document.createElement('span');
      authorSpan.className = 'video-author';
      authorSpan.textContent = '@' + video.author;
      metaDiv.appendChild(authorSpan);
    }
    const sourceSpan = document.createElement('span');
    sourceSpan.className = 'video-source';
    sourceSpan.textContent = video.source === 'network' ? XhsUtils.t('networkCapture') : XhsUtils.t('pageDetected');
    metaDiv.appendChild(sourceSpan);
    infoDiv.appendChild(metaDiv);

    // 构建操作按钮
    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'video-actions';

    const downloadBtn = document.createElement('button');
    downloadBtn.className = 'download-btn' + (status ? ' ' + status.className : '');
    downloadBtn.dataset.action = 'download';
    if (status && status.completed) downloadBtn.disabled = true;
    downloadBtn.innerHTML = (status && status.text)
      ? buttonHtml(icons.download14, status.text)
      : buttonHtml(icons.download14, XhsUtils.t('download'));
    actionsDiv.appendChild(downloadBtn);

    const copyBtn = document.createElement('button');
    copyBtn.className = 'copy-btn';
    copyBtn.dataset.action = 'copy';
    copyBtn.title = XhsUtils.t('copyLink');
    copyBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><rect x="9" y="9" width="13" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="1.5"/></svg>';
    actionsDiv.appendChild(copyBtn);

    infoDiv.appendChild(actionsDiv);

    card.appendChild(coverWrapper);
    card.appendChild(infoDiv);

    // 绑定下载按钮事件
    downloadBtn.addEventListener('click', () => handleDownload(video, downloadBtn));

    // 绑定复制按钮事件
    copyBtn.addEventListener('click', () => handleCopyUrl(video.url, copyBtn));

    return card;
  }

  /**
   * 处理单个视频下载
   * @param {object} video - 视频信息
   * @param {HTMLElement} btn - 下载按钮元素
   */
  async function handleDownload(video, btn) {
    const fileName = XhsUtils.sanitizeFileName(video.author, video.title);

    // 更新按钮状态
    btn.classList.add('downloading');
    btn.innerHTML = buttonHtml(icons.spinner14, XhsUtils.t('downloading'));
    btn.disabled = true;

    downloadStatus.set(video.id, { className: 'downloading', text: XhsUtils.t('downloading'), completed: false });

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'DOWNLOAD_VIDEO',
        data: {
          url: video.url,
          fileName: fileName,
          videoInfo: {
            id: video.id,
            title: video.title,
            author: video.author,
            cover: video.cover,
            noteId: video.noteId
          }
        }
      });

      if (response && response.success) {
        btn.classList.remove('downloading');
        btn.classList.add('downloaded');
        btn.innerHTML = buttonHtml(icons.check14, XhsUtils.t('downloaded'));
        btn.disabled = true;

        downloadStatus.set(video.id, { className: 'downloaded', text: XhsUtils.t('downloaded'), completed: true });

        // 3 秒后恢复按钮
        setTimeout(() => {
          btn.classList.remove('downloaded');
          btn.innerHTML = buttonHtml(icons.download14, XhsUtils.t('redownload'));
          btn.disabled = false;
          downloadStatus.set(video.id, { className: '', text: XhsUtils.t('redownload'), completed: false });
        }, 3000);
      } else {
        throw new Error(response?.error || XhsUtils.t('downloadRequestFailed'));
      }
    } catch (err) {
      console.error('[短视频下载器] 下载失败:', err);
      btn.classList.remove('downloading');
      btn.innerHTML = buttonHtml(icons.download14, XhsUtils.t('retry'));
      btn.disabled = false;

      downloadStatus.set(video.id, { className: '', text: XhsUtils.t('retry'), completed: false });
    }
  }

  /**
   * 处理复制视频 URL
   * @param {string} url - 视频 URL
   * @param {HTMLElement} btn - 复制按钮元素
   */
  async function handleCopyUrl(url, btn) {
    try {
      await navigator.clipboard.writeText(url);

      // 临时改变按钮样式
      const originalHtml = btn.innerHTML;
      btn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
          <path d="M5 13l4 4L19 7" stroke="#4caf50" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      `;
      btn.style.borderColor = '#4caf50';

      setTimeout(() => {
        btn.innerHTML = originalHtml;
        btn.style.borderColor = '';
      }, 1500);
    } catch (err) {
      console.error('[短视频下载器] 复制失败:', err);
    }
  }

  /**
   * 处理全部下载
   */
  async function handleDownloadAll() {
    if (videoList.length === 0) return;

    elements.downloadAllBtn.disabled = true;
    elements.downloadAllBtn.innerHTML = buttonHtml(icons.spinner16, XhsUtils.t('downloading'));

    // 依次下载，避免并发太多
    for (const video of videoList) {
      const status = downloadStatus.get(video.id);
      if (status && status.completed) continue;

      const fileName = XhsUtils.sanitizeFileName(video.author, video.title);

      try {
        await chrome.runtime.sendMessage({
          type: 'DOWNLOAD_VIDEO',
          data: {
            url: video.url,
            fileName: fileName,
            videoInfo: {
              id: video.id,
              title: video.title,
              author: video.author,
              cover: video.cover,
              noteId: video.noteId
            }
          }
        });

        // 间隔 500ms，避免下载队列拥堵
        await new Promise((resolve) => setTimeout(resolve, 500));
      } catch (err) {
        console.error('[短视频下载器] 批量下载中某项失败:', err);
      }
    }

    elements.downloadAllBtn.disabled = false;
    elements.downloadAllBtn.innerHTML = buttonHtml(icons.download16, XhsUtils.t('downloadAll'));

    // 重新渲染列表以更新按钮状态
    renderVideoList();
  }

  /**
   * 处理刷新 / 重新检测
   */
  async function handleRefresh() {
    hasLoadedSnapshot = false;
    videoList = [];
    elements.refreshBtn.classList.add('spinning');
    updateStatus(XhsUtils.t('redetectingVideos'));

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

      if (tab && tab.url && (tab.url.includes('xiaohongshu.com') || tab.url.includes('douyin.com'))) {
        await chrome.tabs.sendMessage(tab.id, { type: 'REDETECT' });
        // 等待一会儿让 Content Script 重新检测
        await new Promise((resolve) => setTimeout(resolve, 2000));
        await loadVideos();
      } else {
        showEmpty(XhsUtils.t('openXhsPage'));
      }
    } catch (err) {
      console.error('[短视频下载器] 刷新失败:', err);
      showEmpty(XhsUtils.t('refreshFailed'));
    } finally {
      elements.refreshBtn.classList.remove('spinning');
    }
  }

  /**
   * 显示空状态
   * @param {string} message - 提示消息
   */
  function showEmpty(message) {
    elements.videoList.style.display = 'none';
    elements.emptyState.style.display = 'flex';
    elements.batchBar.style.display = 'none';

    // 更新空状态文案
    const descEl = elements.emptyState.querySelector('.empty-desc');
    if (descEl && message) {
      descEl.textContent = message;
    }

    updateStatus(message);
  }

  /**
   * 更新状态栏文本
   * @param {string} text - 状态文本
   */
  function updateStatus(text) {
    if (elements.statusText) {
      elements.statusText.textContent = text;
    }
    if (elements.statusCount && videoList.length > 0) {
      elements.statusCount.textContent = XhsUtils.t('statusVideoCount', [String(videoList.length)]);
    } else {
      elements.statusCount.textContent = '';
    }
  }

  /**
   * HTML 转义
   * @param {string} str - 待转义的字符串
   * @returns {string} 转义后的字符串
   */
  function escapeHtml(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  /**
   * 只允许安全图片 URL 进入 img.src，避免消息数据绕过上游过滤。
   * @param {string} value
   * @returns {string}
   */
  function getSafeImageSrc(value) {
    if (!value || typeof value !== 'string') return '';
    if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(value)) return value;

    try {
      const url = value.startsWith('//') ? `https:${value}` : value;
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : '';
    } catch (e) {
      return '';
    }
  }

  // 启动
  document.addEventListener('DOMContentLoaded', init);
})();
