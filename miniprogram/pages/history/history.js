// 历史页：列表 / 编辑 / 删除 / 下拉刷新
const img = require("../../utils/img");
const cm = require("../../utils/colormath");
const api = require("../../utils/api");

Page({
  data: {
    records: [],
    busy: false,
    error: "",

    // 统计仪表盘（连穿/月度/均分/单品榜）
    stats: null,
    calCells: [], // 本月打卡月历格子
    sparkBars: [], // 最近 20 次打卡分数迷你条
    statsError: "",

    // 榜单点击后的单品筛选
    garmentFilter: null,
    colorFilter: null, // { name, hex } 点颜色榜 chip 进入按色筛选
    dayFilter: null, // { key: 'YYYY-MM-DD', label: 'M月D日' } 点月历打卡日看当天穿搭

    // 月份快筛：最近 6 个月 chip，与单品筛选可叠加
    months: ["全部"],
    monthFilter: "全部",

    // 编辑浮层换单品的选择器
    garmentPickerOpen: false,
    garmentPickerSlot: "",
    garmentOptions: [],
    garmentBusy: false,

    // 编辑浮层
    editOpen: false,
    edit: null, // { id, score, comment, topBad, bottomBad, topLike, bottomLike, photoUrl, topName, bottomName }
    newPhotoPath: "",
    editBusy: false,
    editError: "",
  },

  work: null,

  noop() { /* 阻止浮层点击冒泡到遮罩 */ },

  async onReady() {
    try {
      this.work = await img.bindPage("#workCanvas");
    } catch (e) { /* 换照片压缩时才会用到 */ }
  },

  onShareAppMessage() {
    const s = this.data.stats;
    return {
      title: s && s.streak > 1 ? `我已连续穿搭打卡${s.streak}天` : "我的穿搭打卡记录",
      path: "/pages/history/history",
    };
  },

  onShow() {
    // 仓库页「穿了N次」跳过来：带上单品筛选
    const pending = wx.getStorageSync("historyGarmentFilter");
    if (pending && pending.id) {
      wx.removeStorageSync("historyGarmentFilter");
      this.setData({ garmentFilter: pending });
    }
    this.refreshMonths();
    this.loadHistory(true);
    this.loadStats();
  },

  // 最近 6 个月的月份 chip（先 setDate(1) 防 31 号 setMonth 跳月）
  refreshMonths() {
    const months = ["全部"];
    const d = new Date();
    d.setDate(1);
    for (let i = 0; i < 6; i++) {
      months.push(`${d.getMonth() + 1}月`);
      d.setMonth(d.getMonth() - 1);
    }
    this.setData({ months });
  },

  switchMonth(e) {
    this.setData({ monthFilter: e.currentTarget.dataset.m || "全部" });
    this.loadHistory(true);
  },

  onPullDownRefresh() {
    Promise.all([this.loadHistory(true), this.loadStats()]).then(() => wx.stopPullDownRefresh());
  },

  // ---------------- 统计仪表盘 ----------------
  // 本月打卡月历：按当月日历生成格子，打卡日高亮，今天描边
  buildCalendar(monthDaysList) {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const firstDow = (new Date(y, m, 1).getDay() + 6) % 7; // 周一开头：0=周一
    const dim = new Date(y, m + 1, 0).getDate();
    const set = new Set(monthDaysList || []);
    const cells = [];
    for (let i = 0; i < firstDow; i++) cells.push({ empty: true });
    for (let d = 1; d <= dim; d++) {
      const key = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      cells.push({ d, key, on: set.has(key), today: d === now.getDate() });
    }
    return cells;
  },

  // 点月历打卡日 → 只看当天穿搭；再点同一格取消
  pickCalDay(e) {
    const { key, on } = e.currentTarget.dataset;
    if (!key || !on) return; // 空格和没打卡的日子不可点
    const cur = this.data.dayFilter;
    if (cur && cur.key === key) { this.clearDayFilter(); return; }
    const [, mm, dd] = key.split("-");
    this.setData({ dayFilter: { key, label: `${Number(mm)}月${Number(dd)}日` } });
    this.loadHistory(true);
  },

  clearDayFilter() {
    this.setData({ dayFilter: null });
    this.loadHistory(true);
  },

  async loadStats() {
    try {
      const s = await api.getStats();
      // 趋势：有前 30 天数据才算涨跌，否则不显示方向
      this.setData({
        stats: { ...s, trendUp: s.prior_avg > 0 ? s.recent_avg >= s.prior_avg : null },
        calCells: this.buildCalendar(s.month_days_list),
        // 分数趋势迷你条：高度按分数占比，三档配色与记录卡徽章一致
        sparkBars: (s.recent_scores || []).map((r) => ({
          h: Math.max(8, Math.round((r.score / 100) * 100)),
          lv: r.score <= 33 ? 0 : (r.score <= 66 ? 1 : 2),
          tip: `${r.d} 打了${r.score}分`,
        })),
        statsError: "",
      });
    } catch (e) {
      this.setData({ statsError: "统计加载失败，下拉可重试" });
    }
  },

  // 点榜单/记录卡单品 → 只看它参与过的穿搭
  filterByGarment(e) {
    const { id, name, category, hex } = e.currentTarget.dataset;
    if (!id) return; // 老记录没关联单品，不可点
    this.setData({ garmentFilter: { id, name, category, hex } });
    this.loadHistory(true);
  },

  clearGarmentFilter() {
    this.setData({ garmentFilter: null });
    this.loadHistory(true);
  },

  // 点颜色榜 chip → 看带这个颜色的穿搭；再点同一个 chip 取消
  filterByColor(e) {
    const { name, hex } = e.currentTarget.dataset;
    const cur = this.data.colorFilter;
    if (cur && cur.name === name) {
      this.clearColorFilter();
      return;
    }
    this.setData({ colorFilter: { name, hex } });
    this.loadHistory(true);
  },

  clearColorFilter() {
    this.setData({ colorFilter: null });
    this.loadHistory(true);
  },

  async loadHistory(force) {
    if (this.data.busy) return;
    if (!force && this.data.records.length) return;
    this.setData({ busy: true, error: "" });
    try {
      const f = this.data.garmentFilter;
      // 选了月份/某天就多拉点再前端过滤（单月一般不满 30 条）
      const limit = (this.data.dayFilter || this.data.monthFilter !== "全部") ? 100 : 30;
      const resp = await api.listRecords(limit, f ? f.id : undefined);
      let recs = resp.records;
      // 当天筛选优先于月份筛选（点月历格子进来就是看某天的）
      if (this.data.dayFilter) {
        const want = this.data.dayFilter.key;
        recs = recs.filter((r) => {
          const d = new Date(r.created_at);
          const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
          return key === want;
        });
      } else if (this.data.monthFilter !== "全部") {
        recs = recs.filter((r) => `${new Date(r.created_at).getMonth() + 1}月` === this.data.monthFilter);
      }
      // 颜色筛选：记录的上衣/裤子或附加单品的颜色名对上就算
      if (this.data.colorFilter) {
        const want = this.data.colorFilter.name;
        recs = recs.filter((r) => {
          const names = [(r.top && r.top.name) || "", (r.bottom && r.bottom.name) || ""]
            .concat((r.garments || []).map((g) => g.color_name || g.name || ""));
          return names.indexOf(want) !== -1;
        });
      }
      this.setData({
        busy: false,
        // 评分高在前；同分时新的在前
        records: recs
          .map((r) => {
            // 关联单品 id：记录卡点名字跳该单品的穿搭历史
            const gs = Array.isArray(r.garments) ? r.garments : [];
            const tg = gs.find((g) => (g.category || "打底") !== "裤子") || {};
            const bg = gs.find((g) => (g.category || "") === "裤子") || {};
            return {
              ...r,
              dateText: api.dateText(r.created_at),
              // 三档配色：0-33 红、34-66 黄、67-100 绿
              scoreLevel: r.score <= 33 ? 0 : (r.score <= 66 ? 1 : 2),
              topId: tg.id || 0,
              topCat: tg.category || "上衣",
              bottomId: bg.id || 0,
              bottomCat: bg.category || "裤子",
            };
          })
          .sort((a, b) => b.score - a.score || b.created_at.localeCompare(a.created_at)),
      });
    } catch (e) {
      this.setData({ busy: false, error: "记录加载失败，检查网络后重试" });
    }
  },

  async deleteRecord(e) {
    const id = e.currentTarget.dataset.id;
    const confirm = await new Promise((resolve) =>
      wx.showModal({
        title: "删除这条记录和照片？",
        confirmText: "删除",
        confirmColor: "#d5442e",
        success: (r) => resolve(r.confirm),
        fail: () => resolve(false),
      }));
    if (!confirm) return;
    try {
      await api.deleteRecord(id);
      this.setData({ records: this.data.records.filter((r) => String(r.id) !== String(id)) });
    } catch (err) { /* 删除失败静默 */ }
  },

  // ---------------- 编辑浮层 ----------------
  openEdit(e) {
    const id = e.currentTarget.dataset.id;
    const rec = this.data.records.find((r) => String(r.id) === String(id));
    if (!rec) return;
    const garments = Array.isArray(rec.garments) ? rec.garments : [];
    this.setData({
      editOpen: true,
      editError: "",
      newPhotoPath: "",
      edit: {
        id: rec.id,
        score: rec.score,
        comment: rec.comment,
        topBad: rec.top_bad,
        bottomBad: rec.bottom_bad,
        topLike: rec.top_like,
        bottomLike: rec.bottom_like,
        photoUrl: rec.photo_url || "",
        topName: rec.top.name,
        bottomName: rec.bottom.name,
        // 记录当前关联的单品 id，换单品时替换
        topId: (garments.find((g) => (g.category || "打底") !== "裤子") || {}).id || 0,
        bottomId: (garments.find((g) => (g.category || "") === "裤子") || {}).id || 0,
        garmentText: garments
          .map((g) => `${g.category}·${g.name || (g.color && g.color.name) || ""}`)
          .join(" × "),
      },
    });
  },

  closeEdit() {
    this.setData({ editOpen: false, edit: null, newPhotoPath: "", editError: "", garmentPickerOpen: false });
  },

  onEditScore(e) {
    this.setData({ "edit.score": e.detail.value });
  },

  onEditComment(e) {
    this.setData({ "edit.comment": e.detail.value });
  },

  toggleEditTopBad() {
    this.setData({ "edit.topBad": !this.data.edit.topBad, "edit.topLike": false });
  },

  toggleEditBottomBad() {
    this.setData({ "edit.bottomBad": !this.data.edit.bottomBad, "edit.bottomLike": false });
  },

  // 雷点/喜欢互斥：标喜先清雷，标雷先清喜
  toggleEditTopLike() {
    this.setData({ "edit.topLike": !this.data.edit.topLike, "edit.topBad": false });
  },

  toggleEditBottomLike() {
    this.setData({ "edit.bottomLike": !this.data.edit.bottomLike, "edit.bottomBad": false });
  },

  chooseEditPhoto() {
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["album", "camera"],
      sizeType: ["original"],
      success: (res) => {
        const path = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (path) this.setData({ newPhotoPath: path });
      },
    });
  },

  // ---------------- 编辑浮层换单品 ----------------
  async openEditGarmentPicker(e) {
    const slot = e.currentTarget.dataset.slot === "bottom" ? "bottom" : "top";
    this.setData({ garmentPickerOpen: true, garmentPickerSlot: slot, garmentBusy: true, garmentOptions: [] });
    try {
      const resp = await api.listItems(100);
      // 上衣槽收打底/毛衣/外套，裤子槽只收裤子
      const cats = slot === "bottom" ? ["裤子"] : ["打底", "毛衣", "外套"];
      const options = resp.items
        .filter((it) => cats.includes(it.category || "打底"))
        .map((it) => ({
          id: it.id,
          name: it.name || (it.color && it.color.name) || "未命名",
          category: it.category || "",
          hex: (it.color && it.color.hex) || "#808080",
          photo_url: it.photo_url || "",
          wear_count: it.wear_count || 0,
        }));
      if (this.data.garmentPickerOpen) this.setData({ garmentBusy: false, garmentOptions: options });
    } catch (err) {
      if (this.data.garmentPickerOpen) this.setData({ garmentBusy: false });
    }
  },

  closeEditGarmentPicker() {
    this.setData({ garmentPickerOpen: false });
  },

  pickEditGarment(e) {
    const id = e.currentTarget.dataset.id;
    const g = this.data.garmentOptions.find((o) => String(o.id) === String(id));
    if (!g) return;
    const isBottom = this.data.garmentPickerSlot === "bottom";
    const ed = this.data.edit;
    const topName = isBottom ? ed.topName : g.name;
    const bottomName = isBottom ? g.name : ed.bottomName;
    this.setData({
      garmentPickerOpen: false,
      "edit.topName": topName,
      "edit.bottomName": bottomName,
      "edit.topId": isBottom ? ed.topId : g.id,
      "edit.bottomId": isBottom ? g.id : ed.bottomId,
      "edit.garmentText": `上衣·${topName} × 裤子·${bottomName}`,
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
      const body = {
        score: Math.round(ed.score),
        comment: (ed.comment || "").trim(),
        topBad: ed.topBad,
        bottomBad: ed.bottomBad,
        topLike: ed.topLike,
        bottomLike: ed.bottomLike,
        photo,
      };
      // 两件单品都在时才替换组成（老记录可能没关联单品）
      if (ed.topId && ed.bottomId) {
        body.garments = [
          { id: ed.topId, slot: "top" },
          { id: ed.bottomId, slot: "bottom" },
        ];
      }
      await api.updateRecord(ed.id, body);
      this.setData({ editBusy: false });
      this.closeEdit();
      this.loadHistory(true);
    } catch (e) {
      this.setData({ editBusy: false, editError: "保存失败：" + e.message });
    }
  },

  async deleteFromEdit() {
    const ed = this.data.edit;
    if (!ed) return;
    const confirm = await new Promise((resolve) =>
      wx.showModal({
        title: "删除这条记录和照片？",
        confirmText: "删除",
        confirmColor: "#d5442e",
        success: (r) => resolve(r.confirm),
        fail: () => resolve(false),
      }));
    if (!confirm) return;
    try {
      await api.deleteRecord(ed.id);
    } catch (e) { /* 同列表删除，静默 */ }
    this.closeEdit();
    this.loadHistory(true);
  },
});
