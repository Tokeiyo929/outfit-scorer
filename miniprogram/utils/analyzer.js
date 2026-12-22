// 识别算法：analyzeImage/pickColor
// 输入是 utils/img.js 产出的像素缓冲 {width, height, data(RGBA, 自顶向下)}
const cm = require("./colormath");

// 每个色簇只累计 RGB 和数量，不保存逐像素数组。相同数量时保留先出现的色簇。
function addSample(bins, key, r, g, b) {
  let bin = bins.get(key);
  if (!bin) {
    bin = { r: 0, g: 0, b: 0, n: 0 };
    bins.set(key, bin);
  }
  bin.r += r;
  bin.g += g;
  bin.b += b;
  bin.n++;
}

function dominant(bins, total) {
  let best = null;
  for (const bin of bins.values()) {
    if (!best || bin.n > best.n) best = bin;
  }
  if (!best) return { rgb: [128, 128, 128], coverage: 0 };
  const { r, g, b, n } = best;
  return { rgb: [Math.round(r / n), Math.round(g / n), Math.round(b / n)], coverage: n / total };
}

function background({ width, height, data }) {
  const bins = new Map();
  function sample(x, y) {
    const i = (y * width + x) * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    addSample(bins, ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5), r, g, b);
  }
  const edges = n => [0, 1, 2, 3, n - 4, n - 3, n - 2, n - 1].filter(v => v >= 0 && v < n);
  const xs = edges(width), ys = edges(height);
  for (let x = 0; x < width; x++) for (const y of ys) sample(x, y);
  for (let y = 0; y < height; y++) for (const x of xs) sample(x, y);
  return dominant(bins, width * ys.length + height * xs.length).rgb;
}

function region(pd, bg, x0, x1, y0, y1, threshold = 46) {
  const { width, height, data } = pd;
  const left = Math.trunc(width * x0), right = Math.trunc(width * x1);
  const start = Math.trunc(height * y0), end = Math.trunc(height * y1);
  const bins = new Map();
  for (let y = start; y < end; y++) {
    for (let x = left; x < right; x++) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const dr = r - bg[0], dg = g - bg[1], db = b - bg[2];
      if (dr * dr + dg * dg + db * db < threshold * threshold) continue;
      const { h, s, v } = cm.rgb2hsv(r, g, b);
      if (cm.isSkin(h, s, v)) continue;
      // 饱和度和亮度量化后均为 0..4，各占 3 位。
      const key = (Math.trunc(h / 20) << 6) | (Math.trunc(s * 4) << 3) | Math.trunc(v * 4);
      addSample(bins, key, r, g, b);
    }
  }
  const result = dominant(bins, (right - left) * (end - start));
  if (threshold === 46 && result.coverage < 0.05) return region(pd, bg, x0, x1, y0, y1, 18);
  return result;
}

function analyzeImage(pd, boundary) {
  const bgAvg = background(pd);
  const top = region(pd, bgAvg, 0.24, 0.76, 0.22, Math.max(0.28, boundary - 0.04));
  const bottom = region(pd, bgAvg, 0.24, 0.76, Math.min(0.82, boundary + 0.04), 0.88);
  return { top, bottom, bgAvg };
}

// 照片上取色：7x7 小块平均，容忍压缩噪点。fx/fy 为图片比例坐标 0~1
function pickColor(pd, fx, fy) {
  if (!(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1)) return null;
  const r = 3;
  const x = Math.round(fx * pd.width);
  const y = Math.round(fy * pd.height);
  const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r);
  const x1 = Math.min(pd.width - 1, x + r), y1 = Math.min(pd.height - 1, y + r);
  let s0 = 0, s1 = 0, s2 = 0, n = 0;
  for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      const i = (yy * pd.width + xx) * 4;
      s0 += pd.data[i]; s1 += pd.data[i + 1]; s2 += pd.data[i + 2];
      n++;
    }
  }
  if (n <= 0) return null;
  const hsl = cm.rgb2hsl(s0 / n, s1 / n, s2 / n);
  return { hsl, pos: { x: fx, y: fy } };
}

// 单件衣服主色（仓库页）：边缘框背景 + 全图分簇取主色，避开肤色
function itemColor(pd) {
  return region(pd, background(pd), 0.12, 0.88, 0.06, 0.94);
}

module.exports = { analyzeImage, pickColor, itemColor };
