// 仓库页：自己衣服的照片（不常穿/怕忘的），方形小卡片
// 每件：三档喜欢度（偏喜欢/很喜欢/超喜欢）+ 自动识色 + 放置位置 + 一句评价
const img = require("../../utils/img");
const az = require("../../utils/analyzer");
const cm = require("../../utils/colormath");
const api = require("../../utils/api");

// 三档喜欢度：档位越高绿越深
const LIKE_LABELS = ["偏喜欢", "很喜欢", "超喜欢"];
const LIKE_COLORS = ["#6aa84f", "#3a9e5f", "#1f7a45"];

// 闲置提醒：最近 30 天没穿（从没穿过的按加入时间算）才提示
function idleText(r) {
  const base = r.last_worn_at || r.created_at;
  if (!base) return "";
  const t = new Date(base).getTime();
  if (isNaN(t)) return "";
  const days = Math.floor((Date.now() - t) / 86400000);
  return days >= 30 ? days + "天没穿" : "";
}
// 闲置分级：≥60 天算重灾（红），≥30 天只是提醒（橙）
function idleHot(r) {
  const base = r.last_worn_at || r.created_at;
  if (!base) return false;
  const t = new Date(base).getTime();
  if (isNaN(t)) return false;
  return Math.floor((Date.now() - t) / 86400000) >= 60;
}

// 单品分类
const CATEGORIES = ["打底", "毛衣", "外套", "裤子", "鞋子", "袜子", "内着", "配饰"];

// 色块卡片文字黑/白：按 hex 亮度
function needDarkText(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6;
}

Page({
  data: {
    list: [],
    filtered: [],
    catFilter: "全部",
    sortMode: "worn",
    sortLabel: "常穿优先",

    // 闲置提醒条：闲置超30天的件数（≥60 天重灾另计），点条进闲置筛选
    idleN: 0,
    idleHotN: 0,
    idleFilter: false,

    // 编辑浮层顶部的穿着数据统计
    gStats: null,
    gStatsBusy: false,
    busy: false,
    error: "",

    // 三档喜欢度（wxml 不能调函数，预置常量）
    likeLabels: LIKE_LABELS,
    likeColors: LIKE_COLORS,
    categories: CATEGORIES,
    // 可 AI 试穿的分类（与 tryon 页同步）
    tryonCats: ["打底", "毛衣", "外套", "内着", "裤子"],

    // 添加浮层
    addOpen: false,
    pendingPath: "",
    pendingColor: null, // { name, hex, hsl }
    pickPos: null,      // 手动取色标记点（px，相对预览框）
    category: "打底",
    name: "",
    likeLevel: 0,
    location: "",
    note: "",
    saveBusy: false,

    // 编辑浮层
    editOpen: false,
    edit: null, // { id, photoUrl, color, category, name, likeLevel, location, note }
    newPhotoPath: "",
    editPickPos: null,
    editBusy: false,
    editError: "",
  },

  work: null,

  // 取色采样缓存（240px 像素 + 原图尺寸，点照取色用）
  pendingPd: null, pendingNatural: null,   // 添加浮层
  editPd: null, editNatural: null,         // 编辑浮层

  noop() { /* 阻止浮层点击冒泡到遮罩 */ },

  async onReady() {
    try {
      this.work = await img.bindPage("#workCanvas");
    } catch (e) { /* 识色/压缩时才会用到 */ }
  },

  onShareAppMessage() {
    const n = this.data.list.length;
    return {
      title: n ? `我的衣橱有${n}件单品 · 搭配不重样` : "我的衣橱 · 收单品搭穿搭",
      path: "/pages/wardrobe/wardrobe",
    };
  },

  onShow() {
    this.loadList(true);
  },

  onPullDownRefresh() {
    this.loadList(true).then(() => wx.stopPullDownRefresh());
  },

  async loadList(force) {
    if (this.data.busy) return;
    if (!force && this.data.list.length) return;
    this.setData({ busy: true, error: "" });
    try {
      const resp = await api.listItems(60);
      const items = resp.items.map((r) => ({
          ...r,
          dateText: api.dateText(r.created_at),
          category: r.category || "打底",
          displayName: r.name || (r.color && r.color.name) || "未命名",
          darkText: needDarkText(r.color && r.color.hex),
          like: {
            label: LIKE_LABELS[r.like_level] || LIKE_LABELS[0],
            color: LIKE_COLORS[r.like_level] || LIKE_COLORS[0],
          },
          idle: idleText(r),
          idleHot: idleHot(r),
        }));
      this.setData({
        busy: false,
        list: items,
        idleN: items.filter((it) => it.idle).length,
        idleHotN: items.filter((it) => it.idleHot).length,
      });
      this.applyFilter();
    } catch (e) {
      this.setData({ busy: false, error: "仓库加载失败，检查网络后重试" });
    }
  },

  // 分类筛选 + 排序：list 全量在内存，纯前端切
  applyFilter() {
    const f = this.data.catFilter;
    let filtered = f === "全部" ? this.data.list.slice() : this.data.list.filter((r) => (r.category || "打底") === f);
    // 闲置筛选：只留 30 天没穿的
    if (this.data.idleFilter) filtered = filtered.filter((r) => r.idle);
    // 常穿优先：穿次多在前，同次数新加入的在前；新加入优先：按创建时间新的在前；
    // 闲置优先：最久没穿的在前（没穿过的按加入时间算）
    if (this.data.sortMode === "worn") {
      filtered.sort((a, b) => (b.wear_count || 0) - (a.wear_count || 0) || String(b.created_at).localeCompare(String(a.created_at)));
    } else if (this.data.sortMode === "idle") {
      filtered.sort((a, b) => String(a.last_worn_at || a.created_at).localeCompare(String(b.last_worn_at || b.created_at)));
    } else {
      filtered.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    }
    this.setData({ filtered });
  },

  switchCat(e) {
    this.setData({ catFilter: e.currentTarget.dataset.cat || "全部" });
    this.applyFilter();
  },

  // 点闲置提醒条：进/出闲置筛选，进时切到闲置优先排序最直观
  toggleIdleFilter() {
    const on = !this.data.idleFilter;
    this.setData({
      idleFilter: on,
      sortMode: on ? "idle" : "worn",
      sortLabel: on ? "闲置优先" : "常穿优先",
    });
    this.applyFilter();
  },

  toggleSort() {
    const LABELS = { worn: "常穿优先", new: "新加入优先", idle: "闲置优先" };
    const mode = { worn: "new", new: "idle", idle: "worn" }[this.data.sortMode] || "worn";
    this.setData({ sortMode: mode, sortLabel: LABELS[mode] });
    this.applyFilter();
  },

  // 点「穿了N次」→ 跳历史页看这件单品的穿搭（catchtap 阻止触发卡片编辑）
  goGarmentHistory(e) {
    const { id, name, category, hex } = e.currentTarget.dataset;
    wx.setStorageSync("historyGarmentFilter", { id, name, category, hex });
    wx.switchTab({ url: "/pages/history/history" });
  },

  // 点「AI试穿」→ 跳试衣间并自动选中这件（catchtap 阻止触发卡片编辑）
  goTryon(e) {
    wx.navigateTo({ url: `/pages/tryon/tryon?garment_id=${e.currentTarget.dataset.id}` });
  },

  // ---------------- 识色帮手 ----------------
  colorOfHsl(hsl) {
    return { name: cm.colorName(hsl.h, hsl.s, hsl.l), hex: cm.hexStr(hsl), hsl: cm.hslStr(hsl) };
  },

  colorOfRegion(region) {
    const hsl = cm.rgb2hsl(region.rgb[0], region.rgb[1], region.rgb[2]);
    return this.colorOfHsl(hsl);
  },

  imageSize(src) {
    return new Promise((resolve, reject) =>
      wx.getImageInfo({ src, success: (r) => resolve({ width: r.width, height: r.height }), fail: reject }));
  },

  queryRect(id) {
    return new Promise((resolve) =>
      wx.createSelectorQuery().select(id).boundingClientRect((rect) => resolve(rect || null)).exec());
  },

  // 识别单件衣服主色：小图分簇取主色 → 中文色名
  async recognizeColor(path) {
    try {
      if (!this.work) this.work = await img.bindPage("#workCanvas");
      const pd = await this.work.pixels(path, 240);
      return this.colorOfRegion(az.itemColor(pd));
    } catch (e) {
      return { name: "未知", hex: "#808080", hsl: "" };
    }
  },

  // aspectFit 预览框内点击 → 图片比例坐标 + 标记点像素坐标
  hitOf(touch, rect, natural) {
    const scale = Math.min(rect.width / natural.width, rect.height / natural.height);
    const dispW = natural.width * scale, dispH = natural.height * scale;
    const ox = (rect.width - dispW) / 2, oy = (rect.height - dispH) / 2;
    const fx = (touch.clientX - rect.left - ox) / dispW;
    const fy = (touch.clientY - rect.top - oy) / dispH;
    if (!(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1)) return null;
    return { fx, fy, px: ox + fx * dispW, py: oy + fy * dispH };
  },

  // ---------------- 添加 ----------------
  addItem() {
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["album", "camera"],
      sizeType: ["original"],
      success: async (res) => {
        const path = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!path) return;
        let color = { name: "未知", hex: "#808080", hsl: "" };
        this.pendingPd = null;
        this.pendingNatural = null;
        try {
          if (!this.work) this.work = await img.bindPage("#workCanvas");
          this.pendingPd = await this.work.pixels(path, 240);
          color = this.colorOfRegion(az.itemColor(this.pendingPd));
          this.pendingNatural = await this.imageSize(path);
        } catch (e) { /* 识色失败用兜底灰 */ }
        this.setData({
          addOpen: true,
          pendingPath: path,
          pendingColor: color,
          pickPos: null,
          category: "打底", name: "",
          likeLevel: 0, location: "", note: "", error: "",
        });
      },
    });
  },

  // 点照取色（添加浮层）：自动识别不准时手动点
  async pickTouchStart(e) {
    this.pickRect = await this.queryRect("#pickPreview");
    const t = e.touches[0];
    this.pickTouch = { x: t.clientX, y: t.clientY, time: Date.now() };
  },

  pickTouchEnd(e) {
    if (!this.pickTouch || !this.pickRect) return;
    const t = e.changedTouches[0];
    const moved = Math.abs(t.clientX - this.pickTouch.x) + Math.abs(t.clientY - this.pickTouch.y);
    const quick = Date.now() - this.pickTouch.time < 600;
    this.pickTouch = null;
    if (moved > 12 || !quick) return; // 滚动浮层不算取色
    if (!this.pendingPd || !this.pendingNatural) {
      wx.showToast({ title: "这张图暂不能取色", icon: "none" });
      return;
    }
    const pos = this.hitOf(t, this.pickRect, this.pendingNatural);
    if (!pos) return;
    const hit = az.pickColor(this.pendingPd, pos.fx, pos.fy);
    if (!hit) return;
    this.setData({ pendingColor: this.colorOfHsl(hit.hsl), pickPos: { x: pos.px, y: pos.py } });
  },

  pickLike(e) {
    this.setData({ likeLevel: Number(e.currentTarget.dataset.level) || 0 });
  },

  pickCategory(e) {
    this.setData({ category: e.currentTarget.dataset.cat || "打底" });
  },

  onNameInput(e) {
    this.setData({ name: e.detail.value });
  },

  onLocationInput(e) {
    this.setData({ location: e.detail.value });
  },

  onNoteInput(e) {
    this.setData({ note: e.detail.value });
  },

  cancelAdd() {
    this.setData({ addOpen: false, pendingPath: "", pendingColor: null, pickPos: null, category: "打底", name: "", likeLevel: 0, location: "", note: "" });
  },

  async saveAdd() {
    if (this.data.saveBusy || !this.data.pendingPath) return;
    this.setData({ saveBusy: true });
    try {
      if (!this.work) this.work = await img.bindPage("#workCanvas");
      const photo = await this.work.compressToDataUrl(this.data.pendingPath);
      await api.saveItem(photo, {
        color: this.data.pendingColor || { name: "", hex: "", hsl: "" },
        category: this.data.category,
        name: (this.data.name || "").trim(),
        likeLevel: this.data.likeLevel,
        location: (this.data.location || "").trim(),
        note: (this.data.note || "").trim(),
      });
      this.setData({ saveBusy: false });
      this.cancelAdd();
      this.loadList(true);
    } catch (e) {
      this.setData({ saveBusy: false, error: "保存失败：" + e.message });
    }
  },

  // ---------------- 编辑 ----------------
  async openEdit(e) {
    const id = e.currentTarget.dataset.id;
    const rec = this.data.list.find((r) => String(r.id) === String(id));
    if (!rec) return;
    this.setData({
      editOpen: true,
      editError: "",
      newPhotoPath: "",
      editPickPos: null,
      gStats: null,
      gStatsBusy: true,
      edit: {
        id: rec.id,
        photoUrl: rec.photo_url || "",
        color: rec.color || { name: "", hex: "", hsl: "" },
        category: rec.category || "打底",
        name: rec.name || "",
        likeLevel: rec.like_level || 0,
        location: rec.location || "",
        note: rec.note || "",
      },
    });
    // 顺手拉这件单品的穿着数据（不阻塞编辑）
    this.loadGarmentStats(rec.id);
    // 预备当前照片的取色采样（网络图失败则点照取色不可用）
    this.editPd = null;
    this.editNatural = null;
    if (rec.photo_url) {
      try {
        if (!this.work) this.work = await img.bindPage("#workCanvas");
        this.editPd = await this.work.pixels(rec.photo_url, 240);
        this.editNatural = await this.imageSize(rec.photo_url);
      } catch (err) { /* 取色不可用，仅提示 */ }
    }
  },

  closeEdit() {
    this.setData({ editOpen: false, edit: null, newPhotoPath: "", editPickPos: null, editError: "", gStats: null, gStatsBusy: false });
    this.editPd = null;
    this.editNatural = null;
  },

  // 这件单品的穿着数据：次数/均分/最近穿/最高分一套/常搭的另一半
  async loadGarmentStats(gid) {
    try {
      const resp = await api.listRecords(100, gid);
      const recs = (resp && resp.records) || [];
      if (!recs.length) { this.setData({ gStats: null, gStatsBusy: false }); return; }
      let sum = 0, lastAt = "", best = null;
      const partner = new Map();
      for (const r of recs) {
        const sc = Number(r.score) || 0;
        sum += sc;
        if (!best || sc > Number(best.score)) best = { score: Math.round(sc), date: (r.created_at || "").slice(0, 10) };
        if (r.created_at > lastAt) lastAt = r.created_at;
        for (const g of Array.isArray(r.garments) ? r.garments : []) {
          if (String(g.id) === String(gid)) continue;
          const cur = partner.get(String(g.id)) || { id: g.id, name: g.name || (g.color && g.color.name) || "未命名", hex: (g.color && g.color.hex) || "#d8d5cd", n: 0 };
          cur.n += 1;
          partner.set(String(g.id), cur);
        }
      }
      const t = lastAt ? new Date(lastAt).getTime() : NaN;
      const days = isNaN(t) ? null : Math.max(0, Math.floor((Date.now() - t) / 86400000));
      this.setData({
        gStats: {
          n: recs.length,
          avg: Math.round(sum / recs.length),
          last: days === null ? "" : days === 0 ? "今天" : days + " 天前",
          best,
          mates: Array.from(partner.values()).sort((a, b) => b.n - a.n).slice(0, 3),
        },
        gStatsBusy: false,
      });
    } catch (err) {
      this.setData({ gStats: null, gStatsBusy: false });
    }
  },

  // 点照取色（编辑浮层）
  async editPickTouchStart(e) {
    this.editRect = await this.queryRect("#editPickBox");
    const t = e.touches[0];
    this.editTouch = { x: t.clientX, y: t.clientY, time: Date.now() };
  },

  editPickTouchEnd(e) {
    if (!this.editTouch || !this.editRect) return;
    const t = e.changedTouches[0];
    const moved = Math.abs(t.clientX - this.editTouch.x) + Math.abs(t.clientY - this.editTouch.y);
    const quick = Date.now() - this.editTouch.time < 600;
    this.editTouch = null;
    if (moved > 12 || !quick) return;
    if (!this.editPd || !this.editNatural) {
      wx.showToast({ title: "这张图暂不能取色", icon: "none" });
      return;
    }
    const pos = this.hitOf(t, this.editRect, this.editNatural);
    if (!pos) return;
    const hit = az.pickColor(this.editPd, pos.fx, pos.fy);
    if (!hit) return;
    this.setData({ "edit.color": this.colorOfHsl(hit.hsl), editPickPos: { x: pos.px, y: pos.py } });
  },

  pickEditLike(e) {
    this.setData({ "edit.likeLevel": Number(e.currentTarget.dataset.level) || 0 });
  },

  pickEditCategory(e) {
    this.setData({ "edit.category": e.currentTarget.dataset.cat || "打底" });
  },

  onEditNameInput(e) {
    this.setData({ "edit.name": e.detail.value });
  },

  onEditLocationInput(e) {
    this.setData({ "edit.location": e.detail.value });
  },

  onEditNoteInput(e) {
    this.setData({ "edit.note": e.detail.value });
  },

  // 换照片后重新识色，并刷新取色采样
  chooseEditPhoto() {
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["album", "camera"],
      sizeType: ["original"],
      success: async (res) => {
        const path = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!path) return;
        const color = await this.recognizeColor(path);
        this.editPd = null;
        this.editNatural = null;
        try {
          if (!this.work) this.work = await img.bindPage("#workCanvas");
          this.editPd = await this.work.pixels(path, 240);
          this.editNatural = await this.imageSize(path);
        } catch (e) { /* 点照取色不可用 */ }
        this.setData({ newPhotoPath: path, "edit.color": color, editPickPos: null });
      },
    });
  },

  async saveEdit() {
    if (this.data.editBusy || !this.data.edit) return;
    this.setData({ editBusy: true, editError: "" });
    try {
      let photo;
      if (this.data.newPhotoPath) {
        if (!this.work) this.work = await img.bindPage("#workCanvas");
        photo = await this.work.compressToDataUrl(this.data.newPhotoPath);
      }
      const ed = this.data.edit;
      await api.updateItem(ed.id, {
        color: ed.color,
        category: ed.category,
        name: (ed.name || "").trim(),
        likeLevel: ed.likeLevel,
        location: (ed.location || "").trim(),
        note: (ed.note || "").trim(),
        photo,
      });
      this.setData({ editBusy: false });
      this.closeEdit();
      this.loadList(true);
    } catch (e) {
      this.setData({ editBusy: false, editError: "保存失败：" + e.message });
    }
  },

  async deleteFromEdit() {
    const ed = this.data.edit;
    if (!ed) return;
    const confirm = await new Promise((resolve) =>
      wx.showModal({
        title: "删除这件衣服和照片？",
        confirmText: "删除",
        confirmColor: "#d5442e",
        success: (r) => resolve(r.confirm),
        fail: () => resolve(false),
      }));
    if (!confirm) return;
    try {
      await api.deleteItem(ed.id);
    } catch (e) { /* 静默，下面统一刷新 */ }
    this.closeEdit();
    this.loadList(true);
  },
});
