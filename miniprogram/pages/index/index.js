const dates = require("../../utils/dates");
const garments = require("../../utils/garments");
const actions = require("../../utils/actions");
// 打分页：天气卡 → 拍照/选图 → 裁剪 → 拖分界线 → 点照取色 → 保存
const img = require("../../utils/img");
const analyzer = require("../../utils/analyzer");
const cm = require("../../utils/colormath");
const api = require("../../utils/api");
const weather = require("../../utils/weather");
const reco = require("../../utils/recommend");

const cropMethods = require("./crop");
const SAMPLE_EDGE = 260;      // 识别采样最长边

// 搭配分析三档配色
const HARMONY_COLORS = { "同色系": "#3a9e5f", "协调": "#4a90d9", "反差": "#e8613c" };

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
      const isTop = garments.garmentAt(r.garments, "top") === g;
      if (!isTop && garments.garmentAt(r.garments, "bottom") !== g) continue;
      if (isTop && r.top_bad) bad[g.id] = (bad[g.id] || 0) + 1;
      if (!isTop && r.bottom_bad) bad[g.id] = (bad[g.id] || 0) + 1;
      if (isTop && r.top_like) like[g.id] = (like[g.id] || 0) + 1;
      if (!isTop && r.bottom_like) like[g.id] = (like[g.id] || 0) + 1;
    }
  }
  return { bad, like };
}

Page({
  ...cropMethods,
  data: {
    stage: "pick", // pick | crop | preview | result | saved

    // 天气
    weather: null,
    weatherBusy: false,
    weatherError: "",
    manualCity: "",
    usingSavedCity: false, // 本次天气用的是记忆的城市时显示 🔄

    // 照片
    croppedPath: "",
    photoBoxH: 0,
    boundary: 0.52,
    zoomSlider: 0,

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
  samplePd: null,      // 识别后的下采样像素缓冲
  photoRect: null,     // 照片显示区域（touchstart 时缓存）
  touchStart: null,    // 结果阶段区分 tap/滑动
  contentW: 0,
  recoItems: null,     // 今日推荐的仓库单品缓存（一次拉取，换一批本地重排）

  onLoad() {
    const ww = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).windowWidth;
    this.contentW = ww * (750 - 96) / 750; // wrap 24rpx + card 24rpx 内边距各两侧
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
    this.recoItems = null;
    this.pairRecords = null;
    this.recoRequest = null;
    const pending = actions.takePending("pendingScorePhoto");
    if (pending) {
      if (this.data.saveBusy || this.processing) {
        wx.showToast({ title: "正在处理，请稍后再试", icon: "none" });
        return;
      }
      const start = () => {
        this.cancelPhoto();
        this.startCrop(pending);
      };
      if (this.data.stage === "pick" || this.data.saveState === "已保存") start();
      else wx.showModal({ title: "替换当前照片？", content: "未保存的打分会丢失", success: r => { if (r.confirm) start(); } });
      return;
    }
    if (this.data.recoOpen) {
      this.closeReco();
      this.openReco();
    }
    this.loadWeather();
    this.checkToday(); // 静默查今天打过几套，防重复打卡
  },

  // 今天已打卡几套：统计数和最近 3 张照片一起返回；失败静默（只是提示，不阻塞）
  async checkToday() {
    try {
      const current = actions.latest(this, "todayRequest");
      const resp = await api.listRecords(3, null, { summary: 1 });
      if (!current()) return;
      const n = resp.today_count != null ? resp.today_count : resp.records.filter(r => dates.dayKey(r.created_at) === dates.dayKey()).length;
      this.setData({
        todayCount: n,
        recent: resp.records.slice(0, 3).map((r) => ({
          id: r.id,
          photo_url: r.photo_url,
          score: r.score,
        })),
      });
    } catch (e) { /* 静默 */ }
  },

  goHistory() {
    actions.switchTab("/pages/history/history", "resetHistory", true);
  },

  // ---------------- 天气 ----------------
  async loadWeather(cityName) {
    if (!cityName && Date.now() - this.weatherLoadedAt < 10 * 60000) return;
    const current = actions.latest(this, "weatherRequest");
    // 没指定城市就先用上次手动查过的（存过就不用每次定位）
    if (!cityName) {
      const saved = wx.getStorageSync("weather_city");
      if (saved) {
        cityName = saved;
      }
    }
    this.setData({ weatherBusy: true, weatherError: "" });
    const r = await weather.loadWeather(cityName);
    if (!current()) return;
    if (r.ok) {
      this.weatherLoadedAt = Date.now();
      if (cityName) wx.setStorageSync("weather_city", cityName); // 手动查过的城市记下来
      this.setData({ weatherBusy: false, weather: r.weather, usingSavedCity: !!cityName });
    } else {
      this.setData({ weatherBusy: false, weatherError: r.error, usingSavedCity: false });
    }
  },

  // 点城市名：清掉记忆的城市，重新定位
  resetCity() {
    this.weatherLoadedAt = 0;
    wx.removeStorageSync("weather_city");
    this.setData({ usingSavedCity: false });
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
    img.choosePhoto(path => this.startCrop(path), sourceType);
  },

  cancelPhoto() {
    if (this.data.saveBusy) return;
    this.cropRequest = null;
    this.pairRequest = null;
    this.crop = null;
    this.cropImg = null;
    this.sourcePath = null;
    this.samplePd = null;
    this.setData({
      stage: "pick", recoOpen: false, garmentPickerOpen: false,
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

  noop() {},

  // 连续打卡里程碑：7/14/30/60/100/200/365 天弹一次庆祝；同一天同档只弹一次
  async celebrateMilestone() {
    const MILESTONES = [7, 14, 30, 60, 100, 200, 365];
    try {
      const resp = await api.getStats();
      const n = resp && resp.streak;
      if (!n || MILESTONES.indexOf(n) === -1) return;
      const today = dates.dayKey();
      const tag = `${n}@${today}`;
      if (wx.getStorageSync("milestone_shown") === tag) return;
      wx.setStorageSync("milestone_shown", tag);
      this.setData({ milestone: n });
    } catch (e) { /* 静默：庆祝不是关键路径 */ }
  },

  closeMilestone() {
    this.setData({ milestone: 0 });
  },

  // ---------------- 识别 ----------------
  async analyze() {
    if (!this.work || !this.data.croppedPath || this.processing) return;
    try {
      this.processing = true;
      wx.showLoading({ title: "识别中", mask: true });
      const pd = await this.work.pixels(this.data.croppedPath, SAMPLE_EDGE);
      const result = analyzer.analyzeImage(pd, this.data.boundary);
      this.samplePd = pd;
      const topInfo = result.top.coverage > 0 ? this.infoOf(result.top) : null;
      const bottomInfo = result.bottom.coverage > 0 ? this.infoOf(result.bottom) : null;
      this.setData({
        stage: "result",
        pickMode: "top",
        topInfo,
        bottomInfo,
        harmony: harmonyOf(topInfo, bottomInfo),
      });
    } catch (e) {
      wx.showToast({ title: "识别失败，重试一下", icon: "none" });
    } finally {
      this.processing = false;
      wx.hideLoading();
    }
  },

  infoOf(region) {
    const hsl = cm.rgb2hsl(region.rgb[0], region.rgb[1], region.rgb[2]);
    return { hsl, hex: cm.hexStr(hsl), name: cm.colorName(hsl.h, hsl.s, hsl.l), pos: null };
  },

  // ---------------- 结果：点照取色 ----------------
  photoTouchStart(e) {
    this.touchStart = img.beginTap(e);
  },

  async photoTouchEnd(e) {
    const pd = this.samplePd;
    const tap = await img.endTap(this.touchStart, e, "#photoBox");
    if (!tap || pd !== this.samplePd) return;
    const { touch, rect } = tap;
    this.pickColorAt((touch.clientX - rect.left) / rect.width, (touch.clientY - rect.top) / rect.height);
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
  openGarmentPicker: garments.openPicker,
  closeGarmentPicker: garments.closePicker,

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
    const current = actions.latest(this, "pairRequest");
    this.setData({ pairLast: "" });
    const { topGarment, bottomGarment } = this.data;
    if (!topGarment || !bottomGarment) return;
    try {
      if (!this.pairRecords) {
        const resp = await api.listRecords(50, null, { photos: "none" });
        if (!current()) return;
        this.pairRecords = resp.records;
      }
      const sameId = (g, garment) => (g || []).some((x) => String(x.id) === String(garment.id));
      const hit = this.pairRecords
        .find(r => sameId(r.garments, topGarment) && sameId(r.garments, bottomGarment));
      if (!hit) return;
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
    if (this.data.recoOpen || this.data.saveBusy) return;
    const current = actions.latest(this, "recoRequest");
    this.setData({ recoOpen: true, recoBusy: true, recoList: [] });
    try {
      const [items, history] = await Promise.all([
        api.listItems(), api.listRecords(50, null, { photos: "none" }),
      ]);
      if (!current()) return;
      this.recoItems = items.items;
      this.pairRecords = history.records;
      this.buildReco();
    } catch (e) {
      if (!current()) return;
      this.setData({ recoBusy: false, recoOpen: false });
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
    this.recoRequest = null;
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
  goSuggestion: actions.showHistory,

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
    return !!this.data.topInfo && !!this.data.topGarment && !!this.data.bottomGarment && !this.data.saveBusy && this.data.saveState !== "已保存";
  },

  async save() {
    if (!this.canSave() || !this.work) return;
    this.setData({ saveBusy: true, saveState: "" });
    wx.showLoading({ title: "保存中", mask: true });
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
      this.cropImg = this.crop = this.samplePd = this.sourcePath = null;
      this.setData({ stage: "saved", saveBusy: false, saveState: "已保存", todayCount: this.data.todayCount + 1 });
      wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      this.checkToday(); // 刷新防重复计数 + 最近穿搭条
      this.celebrateMilestone(); // 命中里程碑就弹庆祝，静默失败
    } catch (e) {
      this.setData({ saveBusy: false, saveState: "保存失败：" + e.message });
    } finally {
      wx.hideLoading();
    }
  },
});
