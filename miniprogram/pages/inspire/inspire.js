const actions = require("../../utils/actions");
// 灵感收藏页：收藏喜欢的别人穿搭图，宫格浏览，长按可拿去打分或删除
const img = require("../../utils/img");
const api = require("../../utils/api");

Page({
  data: {
    list: [],
    busy: false,
    hasMore: false,
    error: "",

    // 添加浮层
    addOpen: false,
    pendingPath: "",
    note: "",
    saveBusy: false,
  },

  work: null,

  noop() { /* 阻止浮层点击冒泡到遮罩 */ },

  onShareAppMessage() {
    const n = this.data.list.length;
    return {
      title: n ? `收藏了${n}张穿搭灵感 · 一起变会穿` : "穿搭灵感收藏 · 一起变会穿",
      path: "/pages/inspire/inspire",
    };
  },

  onShow() {
    if (this.previewing || this.data.addOpen) {
      this.previewing = false;
      return;
    }
    this.loadList();
  },

  onPullDownRefresh() {
    this.loadList().then(() => wx.stopPullDownRefresh());
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.busy) return this.loadList(true);
  },

  async loadList(append = false) {
    const offset = append ? this.data.list.length : 0;
    const current = actions.latest(this, "listRequest");
    this.setData({ busy: true, error: "" });
    try {
      const resp = await api.listInspirations(30, offset);
      if (!current()) return;
      const batch = resp.inspirations.map(r => ({ ...r, dateText: api.dateText(r.created_at) }));
      const update = { busy: false, hasMore: !!resp.has_more };
      if (append) batch.forEach((item, i) => { update["list[" + (offset + i) + "]"] = item; });
      else update.list = batch;
      this.setData(update);
    } catch (e) {
      if (current()) this.setData({ busy: false, error: "收藏加载失败，检查网络后重试" });
    }
  },

  // ---------------- 添加 ----------------
  addInspire() {
    img.choosePhoto(path => this.setData({ addOpen: true, pendingPath: path, note: "", error: "" }));
  },

  onNoteInput(e) {
    this.setData({ note: e.detail.value });
  },

  cancelAdd() {
    if (this.data.saveBusy) return;
    this.setData({ addOpen: false, pendingPath: "", note: "" });
  },

  async saveInspire() {
    if (this.data.saveBusy || !this.data.pendingPath) return;
    this.setData({ saveBusy: true });
    try {
      const photo = await img.compress(this, this.data.pendingPath);
      await api.saveInspiration(photo, (this.data.note || "").trim());
      this.setData({ saveBusy: false });
      this.cancelAdd();
      this.loadList();
    } catch (e) {
      this.setData({ saveBusy: false, error: "保存失败：" + e.message });
    }
  },

  // 点图看大图：原生画廊，左右滑看全部收藏
  previewItem(e) {
    const id = e.currentTarget.dataset.id;
    const rec = this.data.list.find((r) => String(r.id) === String(id));
    if (!rec || !rec.photo_url) return;
    this.previewing = true;
    img.preview(rec.photo_url, this.data.list.map(r => r.photo_url).filter(Boolean));
  },

  // ---------------- 长按操作 ----------------
  itemLongPress(e) {
    const id = e.currentTarget.dataset.id;
    const rec = this.data.list.find((r) => String(r.id) === String(id));
    if (!rec) return;
    wx.showActionSheet({
      itemList: ["拿去打分", "删除"],
      success: (res) => {
        if (res.tapIndex === 0) this.useForScore(rec);
        else if (res.tapIndex === 1) this.removeItem(rec);
      },
    });
  },

  // 下载原图 → 暂存全局 → 切到打分页自动进入裁剪
  useForScore(rec) {
    wx.showLoading({ title: "取图中" });
    wx.getImageInfo({
      src: rec.photo_url,
      success: (res) => {
        wx.hideLoading();
        if (res.path) actions.switchTab("/pages/index/index", "pendingScorePhoto", res.path);
        else wx.showToast({ title: "取图失败，请重试", icon: "none" });
      },
      fail: () => {
        wx.hideLoading();
        wx.showToast({ title: "取图失败，稍后再试", icon: "none" });
      },
    });
  },

  async removeItem(rec) {
    if (this.deleting || !await actions.confirmDelete("删除这张收藏？")) return;
    this.deleting = true;
    try {
      await api.deleteInspiration(rec.id);
      this.listRequest = null;
      this.setData({ busy: false, list: this.data.list.filter((r) => String(r.id) !== String(rec.id)) });
    } catch (e) {
      wx.showToast({ title: "删除失败，请重试", icon: "none" });
    } finally {
      this.deleting = false;
    }
  },
});
