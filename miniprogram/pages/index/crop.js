// 裁剪画布由 wx:if 挂载，状态属于当前打分页实例。
const img = require("../../utils/img");
const actions = require("../../utils/actions");
const MAX_CROP_EDGE = 1600;

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

module.exports = {
  crop: null,          // 裁剪画布 { canvas, ctx, w, h }
  cropImg: null,       // 裁剪画布上的 Image
  srcW: 0, srcH: 0,    // 源图像素尺寸
  scale: 1, ox: 0, oy: 0,
  contain: 1, cover: 1,
  cropLastTouch: null,

  // ---------------- 裁剪 ----------------
  // 裁剪画布在 wx:if 里，先切 stage 挂载，再绑节点
  async bindCropCanvas() {
    await new Promise(resolve => this.setData({ stage: "crop" }, resolve));
    const query = () => new Promise((resolve) =>
      wx.createSelectorQuery().select("#cropCanvas").fields({ node: true }).exec(
        (r) => resolve(r && r[0] && r[0].node)));
    let node = await query();
    for (let i = 0; i < 10 && !node; i++) {
      await new Promise((r) => setTimeout(r, 50));
      node = await query();
    }
    if (!node) throw new Error("裁剪画布未找到");
    const dpr = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).pixelRatio || 2;
    const cssW = Math.round(this.contentW);
    const cssH = Math.round(this.data.cropBoxH);
    node.width = cssW * dpr;
    node.height = cssH * dpr;
    const ctx = node.getContext("2d");
    ctx.scale(dpr, dpr);
    this.crop = { canvas: node, ctx };
  },

  async startCrop(path) {
    const current = actions.latest(this, "cropRequest");
    try {
      await this.bindCropCanvas();
      const info = await new Promise((resolve, reject) =>
        wx.getImageInfo({ src: path, success: resolve, fail: reject }));
      if (!current()) return;
      const image = await img.loadImage(this.crop.canvas, path);
      if (!current()) return;
      this.cropImg = image;
      this.sourcePath = path;
      this.srcW = info.width;
      this.srcH = info.height;
      const w = this.contentW, h = this.data.cropBoxH;
      this.contain = Math.min(w / info.width, h / info.height);
      this.cover = Math.max(w / info.width, h / info.height);
      this.scale = this.contain;
      this.ox = (w - info.width * this.contain) / 2;
      this.oy = (h - info.height * this.contain) / 2;
      this.setData({ stage: "crop", zoomSlider: 0 });
      this.drawCrop();
    } catch (e) {
      if (!current()) return;
      this.cancelPhoto();
      wx.showToast({ title: "照片加载失败", icon: "none" });
    }
  },

  drawCrop() {
    if (!this.crop || !this.cropImg) return;
    const { ctx } = this.crop;
    const w = this.contentW, h = this.data.cropBoxH;
    ctx.fillStyle = "#1c1b19";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(this.cropImg, this.ox, this.oy, this.srcW * this.scale, this.srcH * this.scale);
  },

  clampPan() {
    const w = this.contentW, h = this.data.cropBoxH;
    const dw = this.srcW * this.scale, dh = this.srcH * this.scale;
    this.ox = dw <= w ? (w - dw) / 2 : clamp(this.ox, w - dw, 0);
    this.oy = dh <= h ? (h - dh) / 2 : clamp(this.oy, h - dh, 0);
  },

  cropTouchStart(e) {
    const t = e.touches[0];
    this.cropLastTouch = { x: t.clientX, y: t.clientY };
  },

  cropTouchMove(e) {
    if (!this.cropLastTouch) return;
    const t = e.touches[0];
    this.ox += t.clientX - this.cropLastTouch.x;
    this.oy += t.clientY - this.cropLastTouch.y;
    this.cropLastTouch = { x: t.clientX, y: t.clientY };
    this.clampPan();
    this.drawCrop();
  },

  cropTouchEnd() {
    this.cropLastTouch = null;
  },

  // 缩放围绕画布中心
  zoomChanging(e) {
    if (!this.crop || !this.cropImg) return;
    const v = e.detail.value;
    const w = this.contentW, h = this.data.cropBoxH;
    const old = this.scale;
    const minS = this.contain, maxS = this.cover * 4;
    const cx = (w / 2 - this.ox) / old;
    const cy = (h / 2 - this.oy) / old;
    this.scale = minS * Math.pow(maxS / minS, v / 100);
    this.ox = w / 2 - cx * this.scale;
    this.oy = h / 2 - cy * this.scale;
    this.clampPan();
    if (e.type === "change") this.setData({ zoomSlider: v });
    this.drawCrop();
  },

  // 裁剪完成 → 输出最长边 1600
  async onCropDone() {
    if (!this.cropImg || this.processing) return;
    const w = this.contentW, h = this.data.cropBoxH;
    const vx0 = Math.max(0, this.ox), vy0 = Math.max(0, this.oy);
    const vx1 = Math.min(w, this.ox + this.srcW * this.scale);
    const vy1 = Math.min(h, this.oy + this.srcH * this.scale);
    const sx = (vx0 - this.ox) / this.scale, sy = (vy0 - this.oy) / this.scale;
    const sw = (vx1 - vx0) / this.scale, sh = (vy1 - vy0) / this.scale;
    if (sw < 2 || sh < 2) {
      wx.showToast({ title: "裁剪区域太小", icon: "none" });
      return;
    }
    const outScale = Math.min(1, MAX_CROP_EDGE / Math.max(sw, sh));
    const outW = Math.max(1, Math.round(sw * outScale));
    const outH = Math.max(1, Math.round(sh * outScale));
    try {
      this.processing = true;
      wx.showLoading({ title: "处理中", mask: true });
      if (!this.work) this.work = await img.bindPage("#workCanvas");
      // 直接从原图按源坐标重绘（不经裁剪画布，避免二次重采样）
      const srcImg = await this.work.loadImage(this.sourcePath);
      this.work.ensure(outW, outH);
      this.work.ctx.drawImage(srcImg, sx, sy, sw, sh, 0, 0, outW, outH);
      const croppedPath = await this.work.exportJpg(0.92);
      this.setData({
        stage: "preview", croppedPath,
        photoBoxH: Math.round(this.contentW * outH / outW),
        topInfo: null, bottomInfo: null, harmony: null, pickMode: "top",
      });
    } catch (e) {
      wx.showToast({ title: "裁剪失败，重试一下", icon: "none" });
    } finally {
      this.processing = false;
      wx.hideLoading();
    }
  },


  async boundaryTouchStart(e) {
    this.photoRect = null;
    this.boundaryY = e.touches[0].clientY;
    this.photoRect = await this.queryPhotoRect();
    this.applyBoundary(this.boundaryY);
  },

  boundaryTouchMove(e) {
    this.boundaryY = e.touches[0].clientY;
    this.applyBoundary(this.boundaryY);
  },

  applyBoundary(clientY) {
    const r = this.photoRect;
    if (!r) return;
    const f = (clientY - r.top) / Math.max(1, r.height);
    const boundary = Math.round(clamp(f, 0.15, 0.85) * 1000) / 1000;
    if (boundary !== this.data.boundary) this.setData({ boundary });
  },

  queryPhotoRect() {
    return new Promise((resolve) => {
      wx.createSelectorQuery().select("#photoBox").boundingClientRect((rect) => {
        resolve(rect || null);
      }).exec();
    });
  },

  async reCrop() {
    if (this.data.saveBusy || this.processing) return;
    const current = actions.latest(this, "cropRequest");
    if (!this.cropImg) { this.cancelPhoto(); return; }
    try {
      // 画布随 wx:if 卸载，重进裁剪需重新绑节点
      this.crop = null;
      await this.bindCropCanvas();
      const image = await img.loadImage(this.crop.canvas, this.sourcePath);
      if (!current() || this.data.stage !== "crop") return;
      this.cropImg = image;
      this.drawCrop();
    } catch (e) {
      if (!current()) return;
      this.setData({ stage: "preview" });
      wx.showToast({ title: "画布初始化失败", icon: "none" });
    }
  },
};
