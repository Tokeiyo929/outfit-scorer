// 试衣间：AI 试穿（阿里云百炼 aitryon-plus，后端异步任务轮询）
// 流程：默认身材照存一次 → 从仓库挑一件上衣/裤子 → 提交生成 → 轮询出图 → 可存相册
const img = require("../../utils/img");
const api = require("../../utils/api");

// 可试穿分类（与 worker tryonSlotOf 同步：上衣类→top，裤子→bottom）
const TRYON_CATS = ["打底", "毛衣", "外套", "内着", "裤子"];
const POLL_MS = 3000;      // 轮询间隔
const POLL_MAX_MS = 120000; // 最长等待

Page({
  data: {
    personUrl: "",
    personBusy: false,
    items: [],
    selectedId: "",
    genBusy: false,
    genHint: "",
    result: "",
    records: [],
    error: "",
  },

  work: null,
  pollTimer: null,
  pollStart: 0,
  pollId: "",
  itemRows: [],
  pendingGarmentId: "",

  onLoad(options) {
    if (options && options.garment_id) this.pendingGarmentId = String(options.garment_id);
  },

  async onReady() {
    try { this.work = await img.bindPage("#workCanvas"); } catch (e) { /* 画布不可用时补拍不可用 */ }
  },

  onShow() {
    this.loadAll();
  },
  onHide() { this.stopPoll(); },
  onUnload() { this.stopPoll(); },

  async loadAll() {
    this.setData({ error: "" });
    const [person, itemsRes, recRes] = await Promise.all([
      api.tryonPersonGet().catch(() => ({ photo_url: null })),
      api.listItems(60).catch(() => ({ items: [] })),
      api.listTryons(30).catch(() => ({ items: [] })),
    ]);
    this.itemRows = itemsRes.items || [];
    const items = this.itemRows
      .filter((r) => TRYON_CATS.includes(r.category))
      .map((r) => ({
        id: String(r.id),
        name: r.name || (r.color && r.color.name) || "未命名",
        category: r.category,
        colorHex: (r.color && r.color.hex) || "#d8d5cd",
        darkText: !!(r.color && r.color.dark) || false,
        photoUrl: r.photo_url || "",
      }));
    let selectedId = this.data.selectedId;
    // 从仓库「试穿」按钮跳过来：自动选中那件
    if (this.pendingGarmentId) {
      if (items.some((it) => it.id === this.pendingGarmentId)) {
        selectedId = this.pendingGarmentId;
        this.setData({ selectedId });
        try { wx.pageScrollTo({ selector: ".garment-bar", duration: 300 }); } catch (e) { /* 老基础库没有 selector */ }
      } else {
        wx.showToast({ title: "那件不在可试穿分类里", icon: "none" });
      }
      this.pendingGarmentId = "";
    }
    this.setData({
      personUrl: person.photo_url || "",
      items,
      records: (recRes.items || []).map((r) => ({
        id: r.id,
        photoUrl: r.photo_url || "",
        name: r.garment_name || "试穿",
        slot: r.garment_slot === "bottom" ? "裤" : "上衣",
      })),
    });
  },

  /* ---------- 身材照 ---------- */
  choosePerson() {
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["camera", "album"],
      success: async (res) => {
        const src = res.tempFiles[0].tempFilePath;
        this.setData({ personBusy: true, error: "" });
        try {
          const dataUrl = await img.compressToDataUrl(src, 1024, 0.75);
          const resp = await api.tryonPersonPut(dataUrl);
          this.setData({ personUrl: resp.photo_url, personBusy: false });
          wx.showToast({ title: "身材照已保存", icon: "success" });
        } catch (e) {
          this.setData({ personBusy: false, error: "身材照保存失败：" + (e.message || e) });
        }
      },
    });
  },

  /* ---------- 选衣服 ---------- */
  pickGarment(e) {
    const id = e.currentTarget.dataset.id;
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
        wx.chooseMedia({
          count: 1,
          mediaType: ["image"],
          sourceType: ["camera", "album"],
          success: async (res2) => {
            try {
              const dataUrl = await img.compressToDataUrl(res2.tempFiles[0].tempFilePath, 1024, 0.75);
              const row = this.itemRows.find((r) => String(r.id) === id) || {};
              // updateItem 全量更新，把原字段都带上防止被清空
              await api.updateItem(Number(id), {
                category: it.category,
                name: row.name || "",
                color: row.color || "",
                likeLevel: row.like_level ?? 0,
                location: row.location || "",
                note: row.note || "",
                photo: dataUrl,
              });
              // 刷新该单品照片，并选中它
              await this.loadAll();
              this.setData({ selectedId: id });
              wx.showToast({ title: "已补上照片", icon: "success" });
            } catch (e) {
              wx.showToast({ title: "补图失败：" + (e.message || e), icon: "none" });
            }
          },
        });
      },
    });
  },

  /* ---------- 生成试穿 ---------- */
  generate() {
    if (this.data.genBusy) return;
    if (!this.data.personUrl) { wx.showToast({ title: "先拍身材照", icon: "none" }); return; }
    if (!this.data.selectedId) { wx.showToast({ title: "先选一件衣服", icon: "none" }); return; }
    wx.showModal({
      title: "开始 AI 试穿？",
      content: "生成一次约消耗一次额度（几毛钱），耗时 10~60 秒",
      confirmText: "生成",
      success: (res) => { if (res.confirm) this.startTryon(); },
    });
  },

  async startTryon() {
    this.setData({ genBusy: true, genHint: "提交任务中…", result: "", error: "" });
    this.stopPoll();
    try {
      // 身材照已在「换一张」时存为默认，这里只传 garment_id
      const resp = await api.tryonCreate(Number(this.data.selectedId), "");
      this.pollId = resp.id;
      this.pollStart = Date.now();
      this.setData({ genHint: "排队生成中…" });
      this.pollTimer = setInterval(() => this.pollOnce(), POLL_MS);
      this.pollOnce();
    } catch (e) {
      this.setData({ genBusy: false, genHint: "", error: "提交失败：" + (e.message || e) });
    }
  },

  async pollOnce() {
    if (!this.pollId) return;
    if (Date.now() - this.pollStart > POLL_MAX_MS) {
      this.stopPoll();
      this.setData({ genBusy: false, genHint: "", error: "等了 2 分钟还没出图，稍后在试穿记录里再看" });
      return;
    }
    try {
      const r = await api.tryonGet(this.pollId);
      if (r.status === "done" && r.photo_url) {
        this.stopPoll();
        this.setData({ genBusy: false, genHint: "", result: r.photo_url });
        this.loadAll(); // 刷新记录
        wx.previewImage({ urls: [r.photo_url] });
      } else if (r.status === "failed") {
        this.stopPoll();
        this.setData({ genBusy: false, genHint: "", error: "生成失败：" + (r.error || "未知原因") });
      } else {
        this.setData({ genHint: "AI 织毛衣中…（已等 " + Math.round((Date.now() - this.pollStart) / 1000) + "s）" });
      }
    } catch (e) {
      // 单次轮询失败不算失败，下一轮再试
    }
  },

  stopPoll() {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
  },

  previewResult() {
    if (this.data.result) wx.previewImage({ urls: [this.data.result] });
  },

  saveResult() {
    const url = this.data.result;
    if (!url) return;
    // COS 图先下载到本地再存相册
    wx.downloadFile({
      url,
      success: (res) => {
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
    if (url) wx.previewImage({ urls: [url] });
  },

  noop() {},
});
