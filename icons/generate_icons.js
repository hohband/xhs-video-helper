/**
 * 图标生成脚本
 * 使用 Canvas 绘制小红书风格的红色播放按钮图标
 * 运行方式：在 Node.js 环境中执行，或手动在浏览器中执行
 * 
 * 由于 Chrome 扩展需要 PNG 图标，这里使用一个巧妙的方式：
 * 在安装扩展时，Background Service Worker 中动态生成图标
 * 或者直接将此脚本在浏览器 Console 中运行，生成 base64 图标
 */

// 使用 Canvas 生成图标的函数（可在浏览器中运行）
function generateIcon(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // 背景：圆角矩形
  const radius = size * 0.2;
  const padding = size * 0.08;
  ctx.beginPath();
  ctx.roundRect(padding, padding, size - padding * 2, size - padding * 2, radius);
  ctx.fillStyle = '#FF2442';
  ctx.fill();

  // 播放三角形
  const centerX = size * 0.46;
  const centerY = size * 0.5;
  const triSize = size * 0.25;

  ctx.beginPath();
  ctx.moveTo(centerX - triSize * 0.4, centerY - triSize);
  ctx.lineTo(centerX + triSize * 0.8, centerY);
  ctx.lineTo(centerX - triSize * 0.4, centerY + triSize);
  ctx.closePath();
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  // 下载箭头（小装饰）
  const arrowY = size * 0.78;
  const arrowSize = size * 0.1;
  ctx.beginPath();
  ctx.moveTo(size * 0.5, arrowY - arrowSize);
  ctx.lineTo(size * 0.5, arrowY + arrowSize * 0.5);
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = size * 0.04;
  ctx.lineCap = 'round';
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(size * 0.5 - arrowSize * 0.6, arrowY + arrowSize * 0.1);
  ctx.lineTo(size * 0.5, arrowY + arrowSize * 0.5);
  ctx.lineTo(size * 0.5 + arrowSize * 0.6, arrowY + arrowSize * 0.1);
  ctx.stroke();

  return canvas.toDataURL('image/png');
}

// 生成不同尺寸的图标
if (typeof document !== 'undefined') {
  const sizes = [16, 48, 128];
  for (const size of sizes) {
    const dataUrl = generateIcon(size);
    console.log(`Icon ${size}x${size}:`);
    console.log(dataUrl);
  }
}
