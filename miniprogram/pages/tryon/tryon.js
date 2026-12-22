const garments = require("../../utils/garments");
const actions = require("../../utils/actions");
// 试衣间：AI 试穿（阿里云 Aidge AiTryOn 同步接口，后端一次请求直接出图）
// 流程：默认身材照存一次 → 从仓库挑一件 → 同步生成（10~60s）→ 出图 → 可存相册
const img = require("../../utils/img");
const api = require("../../utils/api");

Page({
  data: {
    loading: true,
    loadError: "",
    photoBusy: false,
    personUrl: "",
    personBusy: false,
    items: [],
    selectedId: "",
    genBusy: false,
    result: "",
    records: [],
    error: "",
  },

  work: null,
  onShow() {
    this.visible = true;
    const id = actions.takePending("tryonGarmentId");
    if (id) this.pendingGarmentId = String(id);
    return this.loadAll();
  },

  onHide() { this.visible = false; },

  onPullDownRefresh() {
    this.loadAll().finally(() => wx.stopPullDownRefresh());
  },

  async loadAll() {
    const personRevision = this.personRevision;
    const current = actions.latest(this, "loadRequest");
    this.setData({ loading: true, loadError: "" });
    try {
      const [person, wardrobe, history] = await Promise.all([
        api.tryonPersonGet(), api.listItems(), api.listTryons(30).catch(() => null),
      ]);
      if (!current()) return;
      this.itemRows = wardrobe.items;
      const items = wardrobe.items.map(row => ({
        id: String(row.id),
        name: row.name || (row.color && row.color.name) || "未命名",
        category: row.category,
        colorHex: (row.color && row.color.hex) || "#d8d5cd",
        darkText: garments.needDarkText(row.color && row.color.hex),
        photoUrl: row.photo_url || "",
      }));
      const pending = this.pendingGarmentId;
      const selected = items.find(it => it.id === (pending || this.data.selectedId));
      const update = {
        loading: false, items,
        selectedId: selected && selected.photoUrl ? selected.id : "",
        personUrl: this.data.personBusy || personRevision !== this.personRevision ? this.data.personUrl : person.photo_url || "",
        loadError: history ? "" : "试穿记录加载失败，点此重试",
      };
      if (history) update.records = history.items.filter(r => r.photo_url).map(r => ({
        id: r.id, photoUrl: r.photo_url, name: r.garment_name || "试穿",
        slot: r.garment_slot === "bottom" ? "裤" : (r.garment_slot === "top" ? "上衣" : ""),
      }));
      this.pendingGarmentId = "";
      this.setData(update, () => {
        if (!current() || !pending || !this.visible) return;
        if (!selected) return wx.showToast({ title: "仓库里没找到那件", icon: "none" });
        wx.pageScrollTo({ selector: ".garment-bar", duration: 300 });
        if (!selected.photoUrl && !this.busy()) this.retakeGarmentPhoto(selected.id);
      });
    } catch (e) {
      if (current()) this.setData({ loading: false, loadError: "试衣间加载失败，点此重试" });
    }
  },

  busy() {
    return this.data.genBusy || this.data.personBusy || this.data.photoBusy;
  },

  /* ---------- 身材照 ---------- */
  choosePerson() {
    if (this.busy()) return;
    img.choosePhoto(async path => {
      if (this.busy()) return;
      this.setData({ personBusy: true, error: "" });
      try {
        const photo = await img.compress(this, path, 1024, 0.75);
        const resp = await api.tryonPersonPut(photo);
        this.personRevision = {};
        this.setData({ personUrl: resp.photo_url, result: "" });
        wx.showToast({ title: "身材照已保存", icon: "success" });
      } catch (e) {
        this.setData({ error: "身材照保存失败：" + e.message });
      } finally {
        this.setData({ personBusy: false });
      }
    });
  },

  /* ---------- 选衣服 ---------- */
  pickGarment(e) {
    if (this.busy() || this.data.loading) return;
    const id = String(e.currentTarget.dataset.id);
    const it = this.data.items.find((x) => x.id === id);
    if (!it) return;
    // 无图单品：先补拍衣服照（补完自动选中）
    if (!it.photoUrl) { this.retakeGarmentPhoto(id); return; }
    this.setData({ selectedId: this.data.selectedId === id ? "" : id });
  },

  retakeGarmentPhoto(id) {
    const it = this.data.items.find((x) => x.id === id);
    if (!it) return;
    wx.showModal({
      title: "这件还没有照片",
      content: "拍一张平铺/挂着的衣服照，AI 才知道这件长什么样",
      confirmText: "拍一张",
      cancelText: "算了",
      success: (res) => {
        if (!res.confirm) return;
        img.choosePhoto(async path => {
          if (this.busy()) return;
          this.setData({ photoBusy: true, error: "" });
          try {
            const photo = await img.compress(this, path, 1024, 0.75);
            const row = this.itemRows.find(r => String(r.id) === id);
            if (!row) throw new Error("单品已不存在");
            const resp = await api.updateItem(id, {
              category: row.category, name: row.name, color: row.color,
              likeLevel: row.like_level, location: row.location, note: row.note, photo,
            });
            this.loadRequest = null;
            const items = this.data.items.map(it => it.id === id ? { ...it, photoUrl: resp.photo_url } : it);
            this.setData({ items, selectedId: id, loading: false });
          } catch (e) {
            this.setData({ error: "补图失败：" + e.message });
          } finally {
            this.setData({ photoBusy: false });
          }
        });
      },
    });
  },

  /* ---------- 生成试穿 ---------- */
  generate() {
    if (this.busy() || this.data.loading || this.confirming) return;
    if (!this.data.personUrl) { wx.showToast({ title: "先拍身材照", icon: "none" }); return; }
    if (!this.data.selectedId) { wx.showToast({ title: "先选一件衣服", icon: "none" }); return; }
    this.confirming = true;
    const id = this.data.selectedId;
    wx.showModal({
      title: "开始 AI 试穿？",
      content: "生成一次约消耗一次额度（几毛钱），耗时 10~60 秒",
      confirmText: "生成",
      success: (res) => { if (res.confirm) this.startTryon(id); },
      complete: () => { this.confirming = false; },
    });
  },

  async startTryon(id) {
    if (this.busy() || !id || id !== this.data.selectedId || !this.data.personUrl) return;
    this.setData({ genBusy: true, result: "", error: "" });
    try {
      const resp = await api.tryonCreate(id, "");
      if (!resp.photo_url) throw new Error("没有收到结果图");
      this.loadRequest = null;
      const garment = this.data.items.find(it => it.id === id);
      const record = { id: resp.id, photoUrl: resp.photo_url, name: garment ? garment.name : "试穿" };
      const records = [record, ...this.data.records.filter(r => r.id !== resp.id)].slice(0, 30);
      this.setData({ result: resp.photo_url, records, loading: false });
      if (this.visible) img.preview(resp.photo_url);
    } catch (e) {
      this.setData({ error: "生成失败：" + e.message + "。请先下拉刷新试穿记录，避免重复生成。" });
    } finally {
      this.setData({ genBusy: false });
    }
  },

  previewResult() {
    img.preview(this.data.result);
  },

  saveResult() {
    const url = this.data.result;
    if (!url) return;
    // COS 图先下载到本地再存相册
    wx.downloadFile({
      url,
      success: (res) => {
        if (res.statusCode !== 200 || !res.tempFilePath) {
          wx.showToast({ title: "下载图片失败", icon: "none" });
          return;
        }
        wx.saveImageToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => wx.showToast({ title: "已存相册", icon: "success" }),
          fail: (e) => {
            if (/auth/.test(e.errMsg || "")) {
              wx.showModal({
                title: "需要相册权限",
                content: "去设置里打开「保存到相册」权限",
                confirmText: "去设置",
                success: (r) => { if (r.confirm) wx.openSetting(); },
              });
            } else {
              wx.showToast({ title: "保存失败", icon: "none" });
            }
          },
        });
      },
      fail: () => wx.showToast({ title: "下载图片失败", icon: "none" }),
    });
  },

  previewRecord(e) {
    const url = e.currentTarget.dataset.url;
    img.preview(url, this.data.records.map(r => r.photoUrl));
  },

});
