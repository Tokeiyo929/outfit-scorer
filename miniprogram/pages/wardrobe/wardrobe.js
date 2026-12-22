const garments = require("../../utils/garments");
const actions = require("../../utils/actions");
// 仓库页：自己衣服的照片（不常穿/怕忘的），方形小卡片
// 每件：三档喜欢度（偏喜欢/很喜欢/超喜欢）+ 自动识色 + 放置位置 + 一句评价
const img = require("../../utils/img");
const az = require("../../utils/analyzer");
const cm = require("../../utils/colormath");
const api = require("../../utils/api");

const { CATEGORIES, LIKE_LABELS, LIKE_COLORS, needDarkText } = garments;

function idleDays(r) {
  const base = new Date(r.last_worn_at || r.created_at).getTime();
  return Math.floor((Date.now() - base) / 86400000);
}

Page({
  data: {
    itemCount: 0,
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
  items: [],

  pendingPd: null,
  editPd: null,

  noop() { /* 阻止浮层点击冒泡到遮罩 */ },

  async onReady() {
    try {
      this.work = await img.bindPage("#workCanvas");
    } catch (e) { /* 识色/压缩时才会用到 */ }
  },

  onShareAppMessage() {
    const n = this.items.length;
    return {
      title: n ? `我的衣橱有${n}件单品 · 搭配不重样` : "我的衣橱 · 收单品搭穿搭",
      path: "/pages/wardrobe/wardrobe",
    };
  },

  onShow() {
    if (!this.data.editOpen && !this.data.addOpen) this.loadList();
  },

  onPullDownRefresh() {
    this.loadList().then(() => wx.stopPullDownRefresh());
  },

  async loadList() {
    const current = actions.latest(this, "listRequest");
    this.setData({ busy: true, error: "" });
    try {
      const resp = await api.listItems();
      if (!current()) return;
      this.items = resp.items.map(r => {
        const days = idleDays(r);
        return {
          ...r,
          dateText: api.dateText(r.created_at),
          category: r.category || "打底",
          displayName: r.name || (r.color && r.color.name) || "未命名",
          darkText: needDarkText(r.color && r.color.hex),
          like: {
            label: LIKE_LABELS[r.like_level] || LIKE_LABELS[0],
            color: LIKE_COLORS[r.like_level] || LIKE_COLORS[0],
          },
          idle: days >= 30 ? days + "天没穿" : "",
          idleHot: days >= 60,
        };
      });
      this.setData({
        busy: false,
        itemCount: this.items.length,
        idleN: this.items.filter((it) => it.idle).length,
        idleHotN: this.items.filter((it) => it.idleHot).length,
      });
      this.applyFilter();
    } catch (e) {
      if (current()) this.setData({ busy: false, error: "仓库加载失败，检查网络后重试" });
    }
  },

  // 分类筛选 + 排序：list 全量在内存，纯前端切
  applyFilter() {
    const f = this.data.catFilter;
    let filtered = f === "全部" ? this.items.slice() : this.items.filter((r) => (r.category || "打底") === f);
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
  goGarmentHistory: actions.showHistory,

  goTryon(e) {
    actions.switchTab("/pages/tryon/tryon", "tryonGarmentId", String(e.currentTarget.dataset.id));
  },

  // ---------------- 识色帮手 ----------------
  colorOfHsl(hsl) {
    return { name: cm.colorName(hsl.h, hsl.s, hsl.l), hex: cm.hexStr(hsl), hsl: cm.hslStr(hsl) };
  },

  colorOfRegion(region) {
    const hsl = cm.rgb2hsl(region.rgb[0], region.rgb[1], region.rgb[2]);
    return this.colorOfHsl(hsl);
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
    img.choosePhoto(async path => {
      let color = { name: "未知", hex: "#808080", hsl: "" };
      this.pendingPd = null;
      try {
        if (!this.work) this.work = await img.bindPage("#workCanvas");
        this.pendingPd = await this.work.pixels(path, 240);
        color = this.colorOfRegion(az.itemColor(this.pendingPd));
      } catch (e) { /* 识色失败时仍可保存照片 */ }
      this.setData({
        addOpen: true, pendingPath: path, pendingColor: color, pickPos: null,
        category: "打底", name: "", likeLevel: 0, location: "", note: "", error: "",
      });
    });
  },

  pickTouchStart(e) {
    this.pickTouch = img.beginTap(e);
  },

  async pickTouchEnd(e) {
    const edit = this.data.editOpen;
    const pd = edit ? this.editPd : this.pendingPd;
    const tap = await img.endTap(this.pickTouch, e, edit ? "#editPickBox" : "#pickPreview");
    if (!tap || pd !== (edit ? this.editPd : this.pendingPd)) return;
    if (!pd) {
      wx.showToast({ title: "这张图暂不能取色", icon: "none" });
      return;
    }
    const pos = this.hitOf(tap.touch, tap.rect, pd);
    if (!pos) return;
    const hit = az.pickColor(pd, pos.fx, pos.fy);
    if (!hit) return;
    this.setData({
      [edit ? "edit.color" : "pendingColor"]: this.colorOfHsl(hit.hsl),
      [edit ? "editPickPos" : "pickPos"]: { x: pos.px, y: pos.py },
    });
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
    if (this.data.saveBusy) return;
    this.pendingPd = null;
    this.setData({ addOpen: false, pendingPath: "", pendingColor: null, pickPos: null, category: "打底", name: "", likeLevel: 0, location: "", note: "" });
  },

  async saveAdd() {
    if (this.data.saveBusy || !this.data.pendingPath) return;
    this.setData({ saveBusy: true });
    try {
      const photo = await img.compress(this, this.data.pendingPath);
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
      this.loadList();
    } catch (e) {
      this.setData({ saveBusy: false, error: "保存失败：" + e.message });
    }
  },

  // ---------------- 编辑 ----------------
  async openEdit(e) {
    const id = e.currentTarget.dataset.id;
    const rec = this.items.find((r) => String(r.id) === String(id));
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
    const current = actions.latest(this, "editImageRequest");
    this.editPd = null;
    if (rec.photo_url) {
      try {
        if (!this.work) this.work = await img.bindPage("#workCanvas");
        const pd = await this.work.pixels(rec.photo_url, 240);
        if (!current()) return;
        this.editPd = pd;
      } catch (err) { /* 取色不可用，仅提示 */ }
    }
  },

  closeEdit() {
    if (this.data.editBusy) return;
    this.statsRequest = null;
    this.editImageRequest = null;
    this.setData({ readingPhoto: false, editOpen: false, edit: null, newPhotoPath: "", editPickPos: null, editError: "", gStats: null, gStatsBusy: false });
    this.editPd = null;
  },

  async loadGarmentStats(gid) {
    const current = actions.latest(this, "statsRequest");
    try {
      const { wear } = await api.listRecords(1, gid, { summary: "wear" });
      if (!current()) return;
      this.setData({ gStats: wear || null, gStatsBusy: false, gStatsError: "" });
    } catch (err) {
      if (current()) this.setData({ gStats: null, gStatsBusy: false, gStatsError: "穿着统计加载失败" });
    }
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
    if (this.data.editBusy || this.data.readingPhoto) return;
    img.choosePhoto(async path => {
      this.setData({ readingPhoto: true, editError: "" });
      const current = actions.latest(this, "editImageRequest");
      try {
        if (!this.work) this.work = await img.bindPage("#workCanvas");
        const pd = await this.work.pixels(path, 240);
        if (!current() || !this.data.edit || this.data.editBusy) return;
        this.editPd = pd;
        this.setData({ newPhotoPath: path, "edit.color": this.colorOfRegion(az.itemColor(pd)), editPickPos: null });
      } catch (e) {
        if (current()) this.setData({ editError: "图片读取失败，请换一张" });
      } finally {
        if (current()) this.setData({ readingPhoto: false });
      }
    });
  },

  async saveEdit() {
    if (this.data.editBusy || this.data.readingPhoto || !this.data.edit) return;
    this.setData({ editBusy: true, editError: "" });
    try {
      let photo;
      if (this.data.newPhotoPath) {
        photo = await img.compress(this, this.data.newPhotoPath);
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
      this.loadList();
    } catch (e) {
      this.setData({ editBusy: false, editError: "保存失败：" + e.message });
    }
  },

  async deleteFromEdit() {
    const ed = this.data.edit;
    if (!ed || this.data.editBusy || !await actions.confirmDelete("删除这件衣服和照片？")) return;
    this.setData({ editBusy: true, editError: "" });
    try {
      await api.deleteItem(ed.id);
      this.setData({ editBusy: false });
      this.closeEdit();
      await this.loadList();
    } catch (e) {
      this.setData({ editBusy: false, editError: "删除失败：" + e.message });
    }
  },
});
