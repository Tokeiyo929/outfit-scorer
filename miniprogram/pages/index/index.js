// 打分页：天气卡 → 拍照/选图 → 裁剪 → 拖分界线 → 点照取色 → 保存
const img = require("../../utils/img");
const analyzer = require("../../utils/analyzer");
const cm = require("../../utils/colormath");
const api = require("../../utils/api");
const weather = require("../../utils/weather");
const reco = require("../../utils/recommend");

const MAX_CROP_EDGE = 1600;   // 裁剪输出最长边
const SAMPLE_EDGE = 260;      // 识别采样最长边

// 搭配分析三档配色
const HARMONY_COLORS = { "同色系": "#3a9e5f", "协调": "#4a90d9", "反差": "#e8613c" };

// 单品：槽位对应的仓库分类 + 喜欢档展示
const SLOT_CATEGORIES = { top: ["打底", "毛衣", "外套"], bottom: ["裤子"] };
const GARMENT_LIKE_LABELS = ["偏喜欢", "很喜欢", "超喜欢"];
const GARMENT_LIKE_COLORS = ["#6aa84f", "#3a9e5f", "#1f7a45"];

function harmonyOf(top, bottom) {
  const res = cm.pairHarmony(top && top.hsl, bottom && bottom.hsl);
  return res ? { ...res, color: HARMONY_COLORS[res.type] || "#8a867e" } : null;
}

// 单品雷点/喜欢计数：历史记录里被标雷或标喜欢的上衣/裤子按 id 累计，供推荐加权
function garmentMarks(records) {
  const bad = {}, like = {};
  for (const r of records || []) {
    if (!r || (!r.top_bad && !r.bottom_bad && !r.top_like && !r.bottom_like)) continue;
    for (const g of Array.isArray(r.garments) ? r.garments : []) {
      if (!g || !g.id) continue;
      const isTop = (g.category || "") !== "裤子";
      if (isTop && r.top_bad) bad[g.id] = (bad[g.id] || 0) + 1;
      if (!isTop && r.bottom_bad) bad[g.id] = (bad[g.id] || 0) + 1;
      if (isTop && r.top_like) like[g.id] = (like[g.id] || 0) + 1;
      if (!isTop && r.bottom_like) like[g.id] = (like[g.id] || 0) + 1;
    }
  }
  return { bad, like };
}

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

Page({
  data: {
    stage: "pick", // pick | crop | preview | result

    // 天气
    weather: null,
    weatherBusy: false,
    weatherError: "",
    manualCity: "",
    usingSavedCity: undefined, // 本次天气用的是记忆的城市时显示 🔄

    // 照片
    croppedPath: "",
    photoBoxH: 0,
    boundary: 0.52,

    // 结果
    pickMode: "top",
    topInfo: null,    // {hsl:{h,s,l}, hex, name, pos:{x,y}|null}
    bottomInfo: null,
    harmony: null,    // {type, desc, color} 上/下装配色分析
    topGarment: null,    // 关联的单品 {id, name, category, color}
    bottomGarment: null,
    pairLast: "",        // 这套组合上次穿过的时间提示，空=没有重复

    // 单品选择浮层
    garmentPickerOpen: false,
    garmentPickerSlot: "top",
    garmentOptions: [],
    garmentBusy: false,
    topBad: false,
    bottomBad: false,
    topLike: false,
    bottomLike: false,
    score: 70,
    comment: "",
    saveBusy: false,
    saveState: "",

    // 今日推荐浮层
    recoOpen: false,
    recoBusy: false,
    recoList: [],   // { key, top, bottom, harmony, reasons, score }
    recoRound: 0,

    // 今日打卡状态（防重复打卡的轻提示）
    todayCount: 0,

    // 打卡里程碑庆祝弹窗（0=不显示，>0=连续打卡天数）
    milestone: 0,

    // 最近 3 次穿搭（首页横滑条，checkToday 顺手带回来）
    recent: [],
  },

  // 非渲染状态
  work: null,          // 隐藏工作画布
  crop: null,          // 裁剪画布 { canvas, ctx, w, h }
  cropImg: null,       // 裁剪画布上的 Image
  srcW: 0, srcH: 0,    // 源图像素尺寸
  scale: 1, ox: 0, oy: 0,
  contain: 1, cover: 1,
  zoomSlider: 0,
  cropLastTouch: null,
  samplePd: null,      // 识别后的下采样像素缓冲
  photoRect: null,     // 照片显示区域（touchstart 时缓存）
  touchStart: null,    // 结果阶段区分 tap/滑动
  contentW: 0,
  recoItems: null,     // 今日推荐的仓库单品缓存（一次拉取，换一批本地重排）

  onLoad() {
    const ww = wx.getSystemInfoSync().windowWidth;
    this.contentW = ww - 48; // wrap 24rpx + card 24rpx 内边距各两侧
    this.setData({
      cropBoxH: Math.round(this.contentW * 1.25),
    });
  },

  async onReady() {
    try {
      this.work = await img.bindPage("#workCanvas");
    } catch (e) {
      wx.showToast({ title: "画布初始化失败", icon: "none" });
    }
  },

  onShareAppMessage() {
    const n = this.data.todayCount || 0;
    return {
      title: n ? `今天已打卡${n}套穿搭 · 来一起记录` : "拍照给穿搭打分 · 今日穿这套好看吗",
      path: "/pages/index/index",
    };
  },

  onShow() {
    // 灵感页「拿去打分」跳过来：先接住暂存图，直接进裁剪
    const app = getApp();
    const pending = app.globalData && app.globalData.pendingScorePhoto;
    if (pending) {
      app.globalData.pendingScorePhoto = "";
      this.startCrop(pending);
      return;
    }
    this.loadWeather();
    this.checkToday(); // 静默查今天打过几套，防重复打卡
  },

  // 今天已打卡几套：拉最近 30 条按本地日期数；失败静默（只是提示，不阻塞）
  async checkToday() {
    try {
      const now = new Date();
      const day = (t) => {
        const d = new Date(t);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      };
      const resp = await api.listRecords(30);
      const n = resp.records.filter((r) => day(r.created_at) === day(now)).length;
      if (n !== this.data.todayCount) this.setData({ todayCount: n });
      // 同一份数据顺手取最近 3 条，给首页「最近穿搭」横滑条
      this.setData({
        recent: resp.records.slice(0, 3).map((r) => ({
          id: r.id,
          photo_url: r.photo_url,
          score: r.score,
        })),
      });
    } catch (e) { /* 静默 */ }
  },

  goHistory() {
    wx.switchTab({ url: "/pages/history/history" });
  },

  // ---------------- 天气 ----------------
  async loadWeather(cityName) {
    if (this.data.weatherBusy) return;
    // 没指定城市就先用上次手动查过的（存过就不用每次定位）
    let usingSaved = false;
    if (!cityName) {
      const saved = wx.getStorageSync("weather_city");
      if (saved) {
        cityName = saved;
        usingSaved = true;
      }
    }
    this.setData({ weatherBusy: true, weatherError: "" });
    const r = await weather.loadWeather(cityName);
    if (r.ok) {
      if (cityName) wx.setStorageSync("weather_city", cityName); // 手动查过的城市记下来
      this.setData({ weatherBusy: false, weather: r.weather, usingSavedCity: usingSaved || undefined });
    } else {
      this.setData({ weatherBusy: false, weatherError: r.error, usingSavedCity: undefined });
    }
  },

  // 点城市名：清掉记忆的城市，重新定位
  resetCity() {
    wx.removeStorageSync("weather_city");
    this.setData({ usingSavedCity: undefined });
    this.loadWeather();
  },

  onManualCityInput(e) {
    this.setData({ manualCity: e.detail.value });
  },

  queryManualCity() {
    const name = (this.data.manualCity || "").trim();
    if (!name) return;
    this.loadWeather(name);
  },

  // ---------------- 选拍照/相册 ----------------
  chooseCamera() {
    this.pickImage(["camera"]);
  },

  chooseAlbum() {
    this.pickImage(["album"]);
  },

  pickImage(sourceType) {
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType,
      sizeType: ["original"],
      success: (res) => {
        const path = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (path) this.startCrop(path);
      },
    });
  },

  // ---------------- 裁剪 ----------------
  // 裁剪画布在 wx:if 里，先切 stage 挂载，再绑节点
  async bindCropCanvas() {
    this.setData({ stage: "crop" });
    const query = () => new Promise((resolve) =>
      wx.createSelectorQuery().select("#cropCanvas").fields({ node: true }).exec(
        (r) => resolve(r && r[0] && r[0].node)));
    let node = await query();
    for (let i = 0; i < 10 && !node; i++) {
      await new Promise((r) => setTimeout(r, 50));
      node = await query();
    }
    if (!node) throw new Error("裁剪画布未找到");
    const dpr = wx.getSystemInfoSync().pixelRatio || 2;
    const cssW = Math.round(this.contentW);
    const cssH = Math.round(this.data.cropBoxH);
    node.width = cssW * dpr;
    node.height = cssH * dpr;
    const ctx = node.getContext("2d");
    ctx.scale(dpr, dpr);
    this.crop = { canvas: node, ctx };
  },

  async startCrop(path) {
    try {
      if (!this.crop) await this.bindCropCanvas();
      const info = await new Promise((resolve, reject) =>
        wx.getImageInfo({ src: path, success: resolve, fail: reject }));
      const image = await this.crop.canvas.createImage();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error("图片加载失败"));
        image.src = path;
      });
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
    this.setData({ zoomSlider: v });
    this.drawCrop();
  },

  cancelPhoto() {
    this.crop = null;
    this.cropImg = null;
    this.sourcePath = null;
    this.samplePd = null;
    this.setData({
      stage: "pick",
      croppedPath: "",
      topInfo: null, bottomInfo: null,
      topBad: false, bottomBad: false,
      topLike: false, bottomLike: false,
      harmony: null,
      topGarment: null, bottomGarment: null,
      pickMode: "top", score: 70, comment: "",
      saveState: "", boundary: 0.52,
      pairLast: "",
    });
  },

  // 裁剪完成 → 输出最长边 1600
  async onCropDone() {
    if (!this.cropImg || !this.work) return;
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
      wx.showLoading({ title: "处理中" });
      // 直接从原图按源坐标重绘（不经裁剪画布，避免二次重采样）
      const srcImg = await this.work.loadImage(this.sourcePath);
      this.work.ensure(outW, outH);
      this.work.ctx.drawImage(srcImg, sx, sy, sw, sh, 0, 0, outW, outH);
      const croppedPath = await this.work.exportJpg(0.92);
      const info = await new Promise((resolve, reject) =>
        wx.getImageInfo({ src: croppedPath, success: resolve, fail: reject }));
      wx.hideLoading();
      this.setData({
        stage: "preview",
        croppedPath,
        photoBoxH: Math.round(this.contentW * info.height / info.width),
        boundary: 0.52,
        topInfo: null, bottomInfo: null,
        pickMode: "top", score: 70, comment: "",
        saveState: "", topBad: false, bottomBad: false,
        topLike: false, bottomLike: false, harmony: null,
        topGarment: null, bottomGarment: null,
        pairLast: "",
      });
    } catch (e) {
      wx.hideLoading();
      wx.showToast({ title: "裁剪失败，重试一下", icon: "none" });
    }
  },

  // ---------------- 预览：拖分界线 ----------------
  noop() {},

  // 连续打卡里程碑：7/14/30/60/100/200/365 天弹一次庆祝；同一天同档只弹一次
  async celebrateMilestone() {
    const MILESTONES = [7, 14, 30, 60, 100, 200, 365];
    try {
      const resp = await api.getStats();
      const n = resp && resp.streak;
      if (!n || MILESTONES.indexOf(n) === -1) return;
      const d = new Date();
      const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const tag = `${n}@${today}`;
      if (wx.getStorageSync("milestone_shown") === tag) return;
      wx.setStorageSync("milestone_shown", tag);
      this.setData({ milestone: n });
    } catch (e) { /* 静默：庆祝不是关键路径 */ }
  },

  closeMilestone() {
    this.setData({ milestone: 0 });
  },

  async boundaryTouchStart(e) {
    this.photoRect = await this.queryPhotoRect();
    this.applyBoundary(e.touches[0].clientY);
  },

  boundaryTouchMove(e) {
    this.applyBoundary(e.touches[0].clientY);
  },

  applyBoundary(clientY) {
    const r = this.photoRect;
    if (!r) return;
    const f = (clientY - r.top) / Math.max(1, r.height);
    this.setData({ boundary: clamp(f, 0.15, 0.85) });
  },

  queryPhotoRect() {
    return new Promise((resolve) => {
      wx.createSelectorQuery().select("#photoBox").boundingClientRect((rect) => {
        resolve(rect || null);
      }).exec();
    });
  },

  async reCrop() {
    if (!this.cropImg) { this.cancelPhoto(); return; }
    try {
      // 画布随 wx:if 卸载，重进裁剪需重新绑节点
      this.crop = null;
      await this.bindCropCanvas();
      this.drawCrop();
    } catch (e) {
      wx.showToast({ title: "画布初始化失败", icon: "none" });
    }
  },

  // ---------------- 识别 ----------------
  async analyze() {
    if (!this.work || !this.data.croppedPath) return;
    try {
      wx.showLoading({ title: "识别中" });
      const pd = await this.work.pixels(this.data.croppedPath, SAMPLE_EDGE);
      wx.hideLoading();
      const result = analyzer.analyzeImage(pd, this.data.boundary);
      this.samplePd = pd;
      const topInfo = this.infoOf(result.top);
      const bottomInfo = result.bottom.coverage > 0 ? this.infoOf(result.bottom) : null;
      this.setData({
        stage: "result",
        pickMode: "top",
        topInfo,
        bottomInfo,
        harmony: harmonyOf(topInfo, bottomInfo),
      });
    } catch (e) {
      wx.hideLoading();
      wx.showToast({ title: "识别失败，重试一下", icon: "none" });
    }
  },

  infoOf(region) {
    const hsl = cm.rgb2hsl(region.rgb[0], region.rgb[1], region.rgb[2]);
    return { hsl, hex: cm.hexStr(hsl), name: cm.colorName(hsl.h, hsl.s, hsl.l), pos: null };
  },

  // ---------------- 结果：点照取色 ----------------
  async photoTouchStart(e) {
    this.photoRect = await this.queryPhotoRect();
    const t = e.touches[0];
    this.touchStart = { x: t.clientX, y: t.clientY, time: Date.now() };
  },

  photoTouchEnd(e) {
    if (!this.touchStart || !this.photoRect) return;
    const t = e.changedTouches[0];
    const moved = Math.abs(t.clientX - this.touchStart.x) + Math.abs(t.clientY - this.touchStart.y);
    const quick = Date.now() - this.touchStart.time < 600;
    this.touchStart = null;
    if (moved > 12 || !quick) return; // 滑动视页面，不算取色
    const r = this.photoRect;
    const fx = (t.clientX - r.left) / Math.max(1, r.width);
    const fy = (t.clientY - r.top) / Math.max(1, r.height);
    this.pickColorAt(fx, fy);
  },

  pickColorAt(fx, fy) {
    if (!this.samplePd) return;
    const hit = analyzer.pickColor(this.samplePd, fx, fy);
    if (!hit) return;
    const info = {
      hsl: hit.hsl, hex: cm.hexStr(hit.hsl), name: cm.colorName(hit.hsl.h, hit.hsl.s, hit.hsl.l),
      pos: hit.pos,
    };
    if (this.data.pickMode === "top") {
      const topInfo = info, bottomInfo = this.data.bottomInfo;
      this.setData({ topInfo, pickMode: "bottom", harmony: harmonyOf(topInfo, bottomInfo) });
    } else {
      const topInfo = this.data.topInfo, bottomInfo = info;
      this.setData({ bottomInfo, pickMode: "top", harmony: harmonyOf(topInfo, bottomInfo) });
    }
  },

  setPickMode(e) {
    this.setData({ pickMode: e.currentTarget.dataset.mode });
  },

  // ---------------- 单品（从仓库挑） ----------------
  async openGarmentPicker(e) {
    const slot = e.currentTarget.dataset.slot === "bottom" ? "bottom" : "top";
    this.setData({ garmentPickerOpen: true, garmentPickerSlot: slot, garmentBusy: true, garmentOptions: [] });
    try {
      const resp = await api.listItems(100);
      const cats = SLOT_CATEGORIES[slot];
      const options = resp.items
        .filter((it) => cats.includes(it.category || "打底"))
        .map((it) => ({
          id: it.id,
          name: it.name || "",
          category: it.category || "",
          color: it.color || {},
          photo_url: it.photo_url || "",
          wear_count: it.wear_count || 0,
          likeLabel: GARMENT_LIKE_LABELS[it.like_level] || GARMENT_LIKE_LABELS[0],
          likeColor: GARMENT_LIKE_COLORS[it.like_level] || GARMENT_LIKE_COLORS[0],
        }));
      if (this.data.garmentPickerOpen) this.setData({ garmentBusy: false, garmentOptions: options });
    } catch (err) {
      if (this.data.garmentPickerOpen) this.setData({ garmentBusy: false });
      wx.showToast({ title: "单品加载失败", icon: "none" });
    }
  },

  closeGarmentPicker() {
    this.setData({ garmentPickerOpen: false });
  },

  pickGarment(e) {
    const id = e.currentTarget.dataset.id;
    const g = this.data.garmentOptions.find((o) => String(o.id) === String(id));
    if (!g) return;
    const garment = { id: g.id, name: g.name, category: g.category, color: g.color };
    this.setData({
      garmentPickerOpen: false,
      [this.data.garmentPickerSlot === "bottom" ? "bottomGarment" : "topGarment"]: garment,
    });
    this.checkPairHistory();
  },

  // 选完两件单品后查历史：这套组合最近什么时候穿过
  async checkPairHistory() {
    const { topGarment, bottomGarment } = this.data;
    if (!topGarment || !bottomGarment) { this.setData({ pairLast: "" }); return; }
    try {
      if (!this.pairRecords) {
        const resp = await api.listRecords(50);
        this.pairRecords = resp.records;
      }
      const sameId = (g, garment) => (g || []).some((x) => String(x.id) === String(garment.id));
      const hit = this.pairRecords
        .filter((r) => sameId(r.garments, topGarment) && sameId(r.garments, bottomGarment))
        .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
      if (!hit) { this.setData({ pairLast: "" }); return; }
      const days = Math.floor((Date.now() - new Date(hit.created_at).getTime()) / 86400000);
      const when = api.dateText(hit.created_at);
      this.setData({ pairLast: days <= 14 ? `这套组合刚在 ${when} 穿过` : `这套组合上次 ${when} 穿过` });
    } catch (e) { /* 历史查不到不影响保存 */ }
  },

  goWardrobe() {
    this.setData({ garmentPickerOpen: false, recoOpen: false });
    wx.switchTab({ url: "/pages/wardrobe/wardrobe" });
  },

  // ---------------- 今日推荐 ----------------
  async openReco() {
    if (this.data.recoOpen) return;
    this.setData({ recoOpen: true, recoBusy: true, recoList: [] });
    try {
      if (!this.recoItems) {
        const resp = await api.listItems(100);
        this.recoItems = resp.items;
      }
      if (!this.pairRecords) {
        const resp = await api.listRecords(50);
        this.pairRecords = resp.records;
      }
      this.buildReco();
    } catch (e) {
      if (this.data.recoOpen) this.setData({ recoBusy: false });
      wx.showToast({ title: "推荐加载失败", icon: "none" });
    }
  },

  buildReco() {
    const feels = this.data.weather && typeof this.data.weather.feels === "number" ? this.data.weather.feels : null;
    this.setData({
      recoBusy: false,
      recoList: reco.recommend(this.recoItems, feels, this.data.recoRound, this.pairRecords, garmentMarks(this.pairRecords)),
    });
  },

  moreReco() {
    this.setData({ recoRound: this.data.recoRound + 1 });
    this.buildReco();
  },

  closeReco() {
    this.setData({ recoOpen: false });
  },

  // 采用推荐组合：填进结果阶段的单品槽，用户只需按推荐拍照
  useReco(e) {
    const key = e.currentTarget.dataset.key;
    const pair = this.data.recoList.find((p) => p.key === key);
    if (!pair) return;
    const toGarment = (g) => ({
      id: g.id,
      name: g.name,
      category: g.category,
      color: { name: g.label, hex: g.hex, hsl: g.hslStr },
    });
    this.setData({
      recoOpen: false,
      topGarment: toGarment(pair.top),
      bottomGarment: toGarment(pair.bottom),
    });
    this.checkPairHistory();
    wx.showToast({ title: "已采用，按推荐拍照吧", icon: "none" });
  },

  // 点建议行（鞋/外套）→ 跳历史页看该单品的穿搭
  goSuggestion(e) {
    const { id, name, category, hex } = e.currentTarget.dataset;
    if (!id) return;
    wx.setStorageSync("historyGarmentFilter", { id, name, category, hex });
    wx.switchTab({ url: "/pages/history/history" });
  },

  toggleTopBad() { this.setData({ topBad: !this.data.topBad, topLike: false }); },
  toggleBottomBad() { this.setData({ bottomBad: !this.data.bottomBad, bottomLike: false }); },
  // 雷点/喜欢互斥：标喜先清雷，标雷先清喜
  toggleTopLike() { this.setData({ topLike: !this.data.topLike, topBad: false }); },
  toggleBottomLike() { this.setData({ bottomLike: !this.data.bottomLike, bottomBad: false }); },

  onScoreChanging(e) {
    this.setData({ score: e.detail.value });
  },

  onCommentInput(e) {
    this.setData({ comment: e.detail.value });
  },

  // ---------------- 保存 ----------------
  canSave() {
    return !!this.data.topInfo && !!this.data.topGarment && !!this.data.bottomGarment && !this.data.saveBusy;
  },

  async save() {
    if (!this.canSave() || !this.work) return;
    this.setData({ saveBusy: true, saveState: "" });
    try {
      const photo = await this.work.compressToDataUrl(this.data.croppedPath);
      const t = this.data.topInfo, b = this.data.bottomInfo;
      const record = {
        top: { name: t.name, hex: t.hex, hsl: cm.hslStr(t.hsl) },
        bottom: b
          ? { name: b.name, hex: b.hex, hsl: cm.hslStr(b.hsl) }
          : { name: "", hex: "", hsl: "" },
        boundary: this.data.boundary,
        score: Math.round(this.data.score),
        comment: (this.data.comment || "").trim(),
        topBad: this.data.topBad,
        bottomBad: this.data.bottomBad,
        topLike: this.data.topLike,
        bottomLike: this.data.bottomLike,
        grade: this.data.harmony ? this.data.harmony.type : "",
        sub: this.data.harmony ? this.data.harmony.desc : "",
        garments: [
          { id: this.data.topGarment.id, slot: "top" },
          { id: this.data.bottomGarment.id, slot: "bottom" },
        ],
      };
      await api.saveRecord(photo, record);
      // 新记录影响组合回顾与推荐，缓存失效下次重拉
      this.pairRecords = null;
      this.recoItems = null;
      this.setData({ saveBusy: false, saveState: "已保存", todayCount: this.data.todayCount + 1 });
      this.checkToday(); // 刷新防重复计数 + 最近穿搭条
      this.celebrateMilestone(); // 命中里程碑就弹庆祝，静默失败
    } catch (e) {
      this.setData({ saveBusy: false, saveState: "保存失败：" + e.message });
    }
  },
});
