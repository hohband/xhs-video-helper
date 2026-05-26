/**
 * 共享工具函数模块
 * 提供 URL 解析、视频信息处理、消息通信等通用功能
 */

const XhsUtils = (() => {
  'use strict';

  /** 小红书视频 URL 常见域名关键词 */
  const VIDEO_URL_KEYWORDS = ['sns-video', 'xhscdn', '.mp4'];

  /** 无水印视频 URL 标识 */
  const NO_WATERMARK_INDICATORS = ['no watermark', 'nwm', 'origin', 'source'];

  /** 视频 URL 常见文件扩展名 */
  const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.m3u8', '.ts'];

  /**
   * 判断 URL 是否为视频资源链接
   * @param {string} url - 待检测的 URL
   * @returns {boolean} 是否为视频 URL
   */
  function isVideoUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const lowerUrl = url.toLowerCase();
    // 检查已知 CDN 域名
    if (lowerUrl.includes('sns-video') || lowerUrl.includes('xhscdn')) return true;
    // 检查视频文件扩展名（需在查询参数之前）
    const pathPart = lowerUrl.split('?')[0];
    for (const ext of VIDEO_EXTENSIONS) {
      if (pathPart.includes(ext)) return true;
    }
    return false;
  }

  /**
   * 从 URL 中去除水印参数，尝试获取无水印版本
   * @param {string} url - 原始视频 URL
   * @returns {string} 处理后的 URL
   */
  function tryRemoveWatermark(url) {
    if (!url) return url;
    try {
      const urlObj = new URL(url);
      // 移除常见水印相关参数
      urlObj.searchParams.delete('watermark');
      urlObj.searchParams.delete('wm');
      urlObj.searchParams.delete('watermark_type');
      // 尝试替换路径中的水印标识
      let pathname = urlObj.pathname;
      pathname = pathname.replace(/\/wm\//i, '/');
      pathname = pathname.replace(/_wm/i, '');
      urlObj.pathname = pathname;
      return urlObj.toString();
    } catch (e) {
      return url;
    }
  }

  /**
   * 生成安全的文件名
   * @param {string} author - 作者名
   * @param {string} title - 视频标题
   * @returns {string} 安全的文件名
   */
  function sanitizeFileName(author, title) {
    const safeAuthor = (author || '未知作者').replace(/[\\/:*?"<>|]/g, '_').substring(0, 20);
    const safeTitle = (title || '视频').replace(/[\\/:*?"<>|]/g, '_').substring(0, 40);
    return `小红书_${safeAuthor}_${safeTitle}.mp4`;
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
    if (!bytes || bytes <= 0) return '未知大小';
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
   * 去重视频列表（基于 URL）
   * @param {Array} videos - 视频信息列表
   * @returns {Array} 去重后的列表
   */
  function deduplicateVideos(videos) {
    const seen = new Set();
    return videos.filter((video) => {
      if (!video || !video.url) return false;
      const key = video.url.split('?')[0]; // 忽略查询参数差异
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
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
   * 解析小红书笔记页面中的笔记 ID
   * @param {string} url - 页面 URL
   * @returns {string|null} 笔记 ID
   */
  function extractNoteId(url) {
    if (!url) return null;
    const match = url.match(/xiaohongshu\.com\/explore\/([a-f0-9]+)/i) ||
                  url.match(/xiaohongshu\.com\/discovery\/item\/([a-f0-9]+)/i) ||
                  url.match(/xiaohongshu\.com\/search_result\/.*notes=([a-f0-9]+)/i);
    return match ? match[1] : null;
  }

  /**
   * 判断当前页面是否为小红书笔记详情页
   * @param {string} url - 页面 URL
   * @returns {boolean}
   */
  function isNotePage(url) {
    if (!url) return false;
    return /xiaohongshu\.com\/explore\//i.test(url) ||
           /xiaohongshu\.com\/discovery\/item\//i.test(url);
  }

  /**
   * 判断当前页面是否为发现页或主页
   * @param {string} url - 页面 URL
   * @returns {boolean}
   */
  function isFeedPage(url) {
    if (!url) return false;
    return /xiaohongshu\.com\/(explore|search_result|user\/profile)/i.test(url);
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
    sendMessage,
    extractNoteId,
    isNotePage,
    isFeedPage,
    VIDEO_URL_KEYWORDS,
    NO_WATERMARK_INDICATORS
  };
})();

// 在 Node / Service Worker 环境中导出
if (typeof self !== 'undefined' && typeof importScripts === 'function') {
  self.XhsUtils = XhsUtils;
}
