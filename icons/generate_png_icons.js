/**
 * 最小化 PNG 图标生成器（纯 JavaScript，无外部依赖）
 * 生成 16x16, 48x48, 128x128 的红色播放按钮图标
 * 运行：node generate_png_icons.js
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/**
 * 创建一个简单的 PNG 文件
 * @param {number} size - 图标尺寸
 * @returns {Buffer} PNG 数据
 */
function createPng(size) {
  // 绘制像素数据
  const pixels = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const color = getPixelColor(x, y, size);
      pixels[idx] = color.r;
      pixels[idx + 1] = color.g;
      pixels[idx + 2] = color.b;
      pixels[idx + 3] = color.a;
    }
  }

  return encodePng(size, size, pixels);
}

/**
 * 获取指定像素的颜色
 * @param {number} x - X 坐标
 * @param {number} y - Y 坐标
 * @param {number} size - 图标总尺寸
 * @returns {{r,g,b,a}} RGBA 颜色值
 */
function getPixelColor(x, y, size) {
  const cx = x / size; // 归一化到 0-1
  const cy = y / size;

  const pad = 0.06;
  const radius = 0.22;

  // 检查是否在圆角矩形内
  if (cx < pad || cx > 1 - pad || cy < pad || cy > 1 - pad) {
    return { r: 0, g: 0, b: 0, a: 0 }; // 透明
  }

  const rx = pad + radius;
  const ry = pad + radius;
  const rw = 1 - 2 * pad;
  const rh = 1 - 2 * pad;

  // 圆角检查
  const corners = [
    { cx: rx, cy: ry },
    { cx: 1 - rx, cy: ry },
    { cx: rx, cy: 1 - ry },
    { cx: 1 - rx, cy: 1 - ry }
  ];

  for (const corner of corners) {
    const dx = cx - corner.cx;
    const dy = cy - corner.cy;
    if ((cx < rx || cx > 1 - rx) && (cy < ry || cy > 1 - ry)) {
      if (dx * dx + dy * dy > radius * radius) {
        return { r: 0, g: 0, b: 0, a: 0 };
      }
    }
  }

  // 在圆角矩形内，默认红色背景
  let r = 255, g = 36, b = 66, a = 255;

  // 播放三角形（白色）
  const triCx = 0.44, triCy = 0.42, triSize = 0.22;
  // 三角形三个顶点
  const p1 = { x: triCx - triSize * 0.5, y: triCy - triSize };
  const p2 = { x: triCx + triSize, y: triCy };
  const p3 = { x: triCx - triSize * 0.5, y: triCy + triSize };

  if (pointInTriangle(cx, cy, p1, p2, p3)) {
    r = 255; g = 255; b = 255; a = 255;
  }

  // 下载箭头（白色线条）
  const arrowTop = 0.68;
  const arrowBottom = 0.78;
  const arrowCx = 0.5;
  const arrowWidth = 0.08;
  const lineThickness = Math.max(0.015, 2.0 / size);

  // 竖线部分
  if (Math.abs(cx - arrowCx) < lineThickness && cy >= arrowTop && cy <= arrowBottom) {
    r = 255; g = 255; b = 255; a = 255;
  }

  // V 形箭头头部
  const vY = arrowBottom;
  if (cy >= vY - lineThickness * 2 && cy <= vY + lineThickness * 2) {
    const expectedX = arrowCx + (cy - vY) * (arrowWidth / lineThickness);
    if (Math.abs(cx - expectedX) < lineThickness * 1.5 ||
        Math.abs(cx - (2 * arrowCx - expectedX)) < lineThickness * 1.5) {
      r = 255; g = 255; b = 255; a = 255;
    }
  }

  return { r, g, b, a };
}

/**
 * 判断点是否在三角形内
 */
function pointInTriangle(px, py, v1, v2, v3) {
  const d1 = sign(px, py, v1.x, v1.y, v2.x, v2.y);
  const d2 = sign(px, py, v2.x, v2.y, v3.x, v3.y);
  const d3 = sign(px, py, v3.x, v3.y, v1.x, v1.y);
  const hasNeg = (d1 < 0) || (d2 < 0) || (d3 < 0);
  const hasPos = (d1 > 0) || (d2 > 0) || (d3 > 0);
  return !(hasNeg && hasPos);
}

function sign(px, py, x1, y1, x2, y2) {
  return (px - x2) * (y1 - y2) - (x1 - x2) * (py - y2);
}

/**
 * 编码 PNG 文件
 * @param {number} width - 宽度
 * @param {number} height - 高度
 * @param {Uint8Array} pixels - RGBA 像素数据
 * @returns {Buffer} PNG 文件 Buffer
 */
function encodePng(width, height, pixels) {
  // PNG 签名
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR chunk
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;  // bit depth
  ihdrData[9] = 6;  // color type: RGBA
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const ihdr = createChunk('IHDR', ihdrData);

  // IDAT chunk - 带过滤行的原始数据
  const pixelsBuf = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  const rawData = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    rawData[y * (1 + width * 4)] = 0; // Filter: None
    const rowStart = y * (1 + width * 4) + 1;
    const pixelStart = y * width * 4;
    pixelsBuf.copy(rawData, rowStart, pixelStart, pixelStart + width * 4);
  }

  const compressed = zlib.deflateSync(rawData);
  const idat = createChunk('IDAT', compressed);

  // IEND chunk
  const iend = createChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdr, idat, iend]);
}

/**
 * 创建 PNG chunk
 * @param {string} type - chunk 类型
 * @param {Buffer} data - chunk 数据
 * @returns {Buffer} 完整的 chunk
 */
function createChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);

  const typeBuffer = Buffer.from(type, 'ascii');
  const crcData = Buffer.concat([typeBuffer, data]);

  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcData), 0);

  return Buffer.concat([length, typeBuffer, data, crc]);
}

/**
 * CRC32 计算
 * @param {Buffer} buf - 数据
 * @returns {number} CRC32 值
 */
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c;
    }
  }

  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc = table[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// 生成图标
const sizes = [16, 48, 128];
const outputDir = __dirname;

for (const size of sizes) {
  const png = createPng(size);
  const filePath = path.join(outputDir, `icon${size}.png`);
  fs.writeFileSync(filePath, png);
  console.log(`已生成: icon${size}.png (${png.length} bytes)`);
}

console.log('图标生成完成！');
