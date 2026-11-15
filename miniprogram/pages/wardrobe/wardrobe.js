// 仓库页：自己衣服的照片（不常穿/怕忘的），方形小卡片
// 每件：三档喜欢度（偏喜欢/很喜欢/超喜欢）+ 自动识色 + 放置位置 + 一句评价
const img = require("../../utils/img");
const az = require("../../utils/analyzer");
const cm = require("../../utils/colormath");
const api = require("../../utils/api");

// 三档喜欢度：档位越高绿越深
const LIKE_LABELS = ["偏喜欢", "很喜欢", "超喜欢"];
const LIKE_COLORS = ["#6aa84f", "#3a9e5f", "#1f7a45"];

Page({
  data: {
    list: [],
    busy: false,
    error: "",

    // 三档喜欢度（wxml 不能调函数，预置常量）
    likeLabels: LIKE_LABELS,
    likeColors: LIKE_COLORS,

    // 添加浮层
    addOpen: false,
    pendingPath: "",
    pendingColor: null, // { name, hex, hsl }
    likeLevel: 0,
    location: "",
    note: "",
    saveBusy: false,

    // 编辑浮层
    editOpen: false,
    edit: null, // { id, photoUrl, color, likeLevel, location, note }
    newPhotoPath: "",
    editBusy: false,
    editError: "",
  },

  work: null,

  noop() { /* 阻止浮层点击冒泡到遮罩 */ },

  async onReady() {
    try {
      this.work = await img.bindPage("#workCanvas");
    } catch (e) { /* 识色/压缩时才会用到 */ }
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
      this.setData({
        busy: false,
        list: resp.items.map((r) => ({
          ...r,
          dateText: api.dateText(r.created_at),
          like: {
            label: LIKE_LABELS[r.like_level] || LIKE_LABELS[0],
            color: LIKE_COLORS[r.like_level] || LIKE_COLORS[0],
          },
        })),
      });
    } catch (e) {
      this.setData({ busy: false, error: "仓库加载失败，检查网络后重试" });
    }
  },

  // 识别单件衣服主色：小图分簇取主色 → 中文色名
  async recognizeColor(path) {
    try {
      if (!this.work) this.work = await img.bindPage("#workCanvas");
      const pd = await this.work.pixels(path, 240);
      const res = az.itemColor(pd);
      const hsl = cm.rgb2hsl(res.rgb[0], res.rgb[1], res.rgb[2]);
      return { name: cm.colorName(hsl.h, hsl.s, hsl.l), hex: cm.hexStr(hsl), hsl: cm.hslStr(hsl) };
    } catch (e) {
      return { name: "未知", hex: "#808080", hsl: "" };
    }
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
        const color = await this.recognizeColor(path);
        this.setData({
          addOpen: true,
          pendingPath: path,
          pendingColor: color,
          likeLevel: 0, location: "", note: "", error: "",
        });
      },
    });
  },

  pickLike(e) {
    this.setData({ likeLevel: Number(e.currentTarget.dataset.level) || 0 });
  },

  onLocationInput(e) {
    this.setData({ location: e.detail.value });
  },

  onNoteInput(e) {
    this.setData({ note: e.detail.value });
  },

  cancelAdd() {
    this.setData({ addOpen: false, pendingPath: "", pendingColor: null, likeLevel: 0, location: "", note: "" });
  },

  async saveAdd() {
    if (this.data.saveBusy || !this.data.pendingPath) return;
    this.setData({ saveBusy: true });
    try {
      if (!this.work) this.work = await img.bindPage("#workCanvas");
      const photo = await this.work.compressToDataUrl(this.data.pendingPath);
      await api.saveItem(photo, {
        color: this.data.pendingColor || { name: "", hex: "", hsl: "" },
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
  openEdit(e) {
    const id = e.currentTarget.dataset.id;
    const rec = this.data.list.find((r) => String(r.id) === String(id));
    if (!rec) return;
    this.setData({
      editOpen: true,
      editError: "",
      newPhotoPath: "",
      edit: {
        id: rec.id,
        photoUrl: rec.photo_url || "",
        color: rec.color || { name: "", hex: "", hsl: "" },
        likeLevel: rec.like_level || 0,
        location: rec.location || "",
        note: rec.note || "",
      },
    });
  },

  closeEdit() {
    this.setData({ editOpen: false, edit: null, newPhotoPath: "", editError: "" });
  },

  pickEditLike(e) {
    this.setData({ "edit.likeLevel": Number(e.currentTarget.dataset.level) || 0 });
  },

  onEditLocationInput(e) {
    this.setData({ "edit.location": e.detail.value });
  },

  onEditNoteInput(e) {
    this.setData({ "edit.note": e.detail.value });
  },

  // 换照片后重新识色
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
        this.setData({ newPhotoPath: path, "edit.color": color });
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
