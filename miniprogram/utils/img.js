// 隐藏 canvas 帮手：像素采样 / 裁剪导出 / 压缩 dataURL 全走同一块画布
// 用法：页面放 <canvas type="2d" id="workCanvas" class="work-canvas"></canvas>，
//       onReady 里 const work = await img.bindPage('#workCanvas')
function loadImage(canvas, src) {
  return new Promise((resolve, reject) => {
    const image = canvas.createImage();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("图片加载失败"));
    image.src = src;
  });
}

class WorkCanvas {
  constructor(node) {
    this.canvas = node;
    this.ctx = node.getContext("2d");
  }

  ensure(w, h) {
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    return this.ctx;
  }

  loadImage(src) {
    return loadImage(this.canvas, src);
  }

  // 导出当前画布内容为 jpg 临时文件
  exportJpg(quality) {
    return new Promise((resolve, reject) => {
      wx.canvasToTempFilePath({
        canvas: this.canvas,
        fileType: "jpg",
        quality,
        destWidth: this.canvas.width,
        destHeight: this.canvas.height,
        success: (r) => resolve(r.tempFilePath),
        fail: () => reject(new Error("画布导出失败")),
      });
    });
  }

  // 画到画布上并返回尺寸
  async drawScaled(src, maxEdge) {
    const img = await this.loadImage(src);
    const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    this.ensure(w, h);
    this.ctx.drawImage(img, 0, 0, w, h);
    return { w, h };
  }

  // 下采样后的 RGBA 像素（自顶向下，与网页 canvas.getImageData 一致）
  async pixels(src, maxEdge) {
    const { w, h } = await this.drawScaled(src, maxEdge);
    const data = this.ctx.getImageData(0, 0, w, h).data;
    return { width: w, height: h, data };
  }

  // 上传前压缩：最长边 maxEdge、quality，返回 dataURL（Worker 只认这个格式）
  // 默认 800/0.7：历史/收藏卡片窗口（半屏宽×440rpx 高）3x 屏也够清晰，再大是浪费
  async compressToDataUrl(src, maxEdge = 800, quality = 0.7) {
    await this.drawScaled(src, maxEdge);
    const path = await this.exportJpg(quality);
    const b64 = await new Promise((resolve, reject) => {
      wx.getFileSystemManager().readFile({
        filePath: path, encoding: "base64",
        success: res => resolve(res.data),
        fail: () => reject(new Error("读取压缩图片失败")),
      });
    });
    return "data:image/jpeg;base64," + b64;
  }
}

// 从页面查询 canvas 节点并包成 WorkCanvas
function bindPage(canvasId) {
  return new Promise((resolve, reject) => {
    wx.createSelectorQuery()
      .select(canvasId)
      .fields({ node: true })
      .exec((res) => {
        if (res && res[0] && res[0].node) resolve(new WorkCanvas(res[0].node));
        else reject(new Error("canvas 节点未找到：" + canvasId));
      });
  });
}

async function compress(page, src, maxEdge, quality) {
  if (!page.work) page.work = await bindPage("#workCanvas");
  return page.work.compressToDataUrl(src, maxEdge, quality);
}

function choosePhoto(success, sourceType = ["album", "camera"]) {
  wx.chooseMedia({
    count: 1, mediaType: ["image"], sizeType: ["original"], sourceType,
    success(res) {
      const file = res.tempFiles && res.tempFiles[0];
      if (file && file.tempFilePath) return success(file.tempFilePath);
    },
    fail(err) {
      if (!/cancel/i.test(err.errMsg || "")) wx.showToast({ title: "选择照片失败，请检查权限", icon: "none" });
    },
  });
}

function preview(current, urls = [current]) {
  if (!current) return;
  wx.previewImage({
    current, urls,
    fail: () => wx.showToast({ title: "预览失败，请刷新后重试", icon: "none" }),
  });
}

// 触摸开始时同步记录坐标，结束后再查布局，短按不会被异步节点查询吞掉。
function beginTap(e) {
  const { clientX, clientY } = e.touches[0];
  return { clientX, clientY, time: Date.now() };
}

async function endTap(start, e, selector) {
  const touch = e.changedTouches[0];
  if (!start || !touch || Date.now() - start.time >= 600) return null;
  if (Math.abs(touch.clientX - start.clientX) + Math.abs(touch.clientY - start.clientY) > 12) return null;
  const rect = await new Promise(resolve => {
    wx.createSelectorQuery().select(selector).boundingClientRect(resolve).exec();
  });
  return rect && rect.width && rect.height ? { touch, rect } : null;
}

module.exports = { loadImage, beginTap, endTap, bindPage, compress, choosePhoto, preview };
