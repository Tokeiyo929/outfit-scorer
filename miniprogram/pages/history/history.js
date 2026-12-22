const dates = require("../../utils/dates");
const garments = require("../../utils/garments");
const actions = require("../../utils/actions");
// 历史页：列表 / 编辑 / 删除 / 下拉刷新
const img = require("../../utils/img");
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
    months: [],
    monthFilter: "",
    hasMore: false,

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

  onShareAppMessage() {
    const s = this.data.stats;
    return {
      title: s && s.streak > 1 ? `我已连续穿搭打卡${s.streak}天` : "我的穿搭打卡记录",
      path: "/pages/history/history",
    };
  },

  onShow() {
    // 仓库页「穿了N次」跳过来：带上单品筛选
    const pending = actions.takePending("historyGarmentFilter");
    const reset = actions.takePending("resetHistory");
    if (!pending && !reset && (this.data.editOpen || this.previewing)) {
      this.previewing = false;
      return;
    }
    const months = dates.recentMonths();
    this.setData({ months });
    if (pending || reset) {
      this.closeEdit();
      this.setData({ garmentFilter: pending || null, colorFilter: null, dayFilter: null, monthFilter: "" });
    }
    if (!months.some(m => m.key === this.data.monthFilter)) this.setData({ monthFilter: "" });
    this.refresh();
  },

  refresh() {
    return Promise.all([this.loadHistory(true), this.loadStats()]);
  },

  switchMonth(e) {
    this.setData({ monthFilter: e.currentTarget.dataset.m || "", dayFilter: null });
    this.loadHistory(true);
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.busy) return this.loadHistory(false);
  },

  onPullDownRefresh() {
    this.refresh().finally(() => wx.stopPullDownRefresh());
  },

  // ---------------- 统计仪表盘 ----------------
  // 本月打卡月历：按当月日历生成格子，打卡日高亮，今天描边
  buildCalendar(monthDaysList) {
    const now = dates.beijingDate();
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth();
    const firstDow = (new Date(y, m, 1).getDay() + 6) % 7; // 周一开头：0=周一
    const dim = new Date(y, m + 1, 0).getDate();
    const set = new Set(monthDaysList || []);
    const cells = [];
    for (let i = 0; i < firstDow; i++) cells.push({ empty: true, cellId: "empty" + i });
    for (let d = 1; d <= dim; d++) {
      const key = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      cells.push({ d, key, cellId: key, on: set.has(key), today: d === now.getUTCDate() });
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
    this.setData({ monthFilter: "", dayFilter: { key, label: `${Number(mm)}月${Number(dd)}日` } });
    this.loadHistory(true);
  },

  clearDayFilter() {
    this.setData({ dayFilter: null });
    this.loadHistory(true);
  },

  async loadStats() {
    const current = actions.latest(this, "statsRequest");
    try {
      const s = await api.getStats();
      if (!current()) return;
      // 趋势：有前 30 天数据才算涨跌，否则不显示方向
      this.setData({
        stats: { ...s, trendUp: s.prior_avg > 0 ? s.recent_avg >= s.prior_avg : null },
        calCells: this.buildCalendar(s.month_days_list),
        // 分数趋势迷你条：高度按分数占比，三档配色与记录卡徽章一致
        sparkBars: (s.recent_scores || []).map((r, index) => ({
          index, h: Math.max(8, Math.round((r.score / 100) * 100)),
          lv: r.score <= 33 ? 0 : (r.score <= 66 ? 1 : 2),
          tip: `${r.d} 打了${r.score}分`,
        })),
        statsError: "",
      });
    } catch (e) {
      if (current()) this.setData({ statsError: "统计加载失败，下拉可重试" });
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

  async loadHistory(reset) {
    const current = actions.latest(this, "historyRequest");
    const { garmentFilter, colorFilter, dayFilter, monthFilter, records } = this.data;
    const offset = reset ? 0 : records.length;
    this.setData({ busy: true, error: "", ...(reset ? { records: [], hasMore: false } : {}) });
    try {
      const resp = await api.listRecords(30, garmentFilter && garmentFilter.id, {
        offset, month: monthFilter, day: dayFilter && dayFilter.key, color: colorFilter && colorFilter.name,
        photos: "outfit", sort: "score",
      });
      if (!current()) return;
      const batch = resp.records.map(r => {
        const top = garments.garmentAt(r.garments, "top") || {};
        const bottom = garments.garmentAt(r.garments, "bottom") || {};
        return {
          ...r, dateText: dates.dateText(r.created_at),
          scoreLevel: r.score <= 33 ? 0 : (r.score <= 66 ? 1 : 2),
          topId: top.id || 0, topCat: top.category || "上衣",
          bottomId: bottom.id || 0, bottomCat: bottom.category || "裤子",
          topLabel: top.name || (top.color && top.color.name) || (r.top && r.top.name) || "上衣",
          bottomLabel: bottom.name || (bottom.color && bottom.color.name) || (r.bottom && r.bottom.name) || "裤子",
        };
      });
      const update = { busy: false, hasMore: !!resp.has_more };
      if (reset) update.records = batch;
      else batch.forEach((item, i) => { update["records[" + (offset + i) + "]"] = item; });
      this.setData(update);
    } catch (e) {
      if (current()) this.setData({ busy: false, error: "记录加载失败，点此重试" });
    }
  },

  retryHistory() {
    this.loadHistory(!this.data.records.length);
  },

  previewRecord(e) {
    this.previewing = true;
    img.preview(e.currentTarget.dataset.url, this.data.records.map(r => r.photo_url).filter(Boolean));
  },

  deleteRecord(e) {
    return this.removeRecord(e.currentTarget.dataset.id);
  },

  async removeRecord(id) {
    if (this.deleting || this.data.editBusy) return;
    this.deleting = true;
    try {
      if (!await actions.confirmDelete("删除这条记录和照片？")) return;
      this.setData({ editBusy: true, editError: "" });
      await api.deleteRecord(id);
      this.setData({ editBusy: false });
      if (this.data.editOpen) this.closeEdit();
      await this.refresh();
    } catch (e) {
      const title = "删除失败：" + e.message;
      if (this.data.editOpen) this.setData({ editError: title });
      else wx.showToast({ title, icon: "none" });
    } finally {
      this.deleting = false;
      this.setData({ editBusy: false });
    }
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
        topName: rec.topId ? rec.topLabel : "",
        bottomName: rec.bottomId ? rec.bottomLabel : "",
        topId: rec.topId, bottomId: rec.bottomId,
        otherGarments: garments.filter(g => g.id !== rec.topId && g.id !== rec.bottomId)
          .map(g => ({ id: g.id, slot: g.slot || "" })),
      },
    });
  },

  closeEdit() {
    if (this.data.editBusy) return;
    this.pickerRequest = null;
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
    if (!this.data.editBusy) img.choosePhoto(path => this.setData({ newPhotoPath: path }));
  },

  // ---------------- 编辑浮层换单品 ----------------
  openEditGarmentPicker: garments.openPicker,
  closeEditGarmentPicker: garments.closePicker,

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
      "edit.changed": true,
    });
  },

  async saveEdit() {
    if (this.data.editBusy || !this.data.edit) return;
    this.setData({ editBusy: true, editError: "" });
    try {
      let photo;
      if (this.data.newPhotoPath) {
        photo = await img.compress(this, this.data.newPhotoPath);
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
      if (ed.changed) {
        body.garments = [
          ...ed.otherGarments,
          { id: ed.topId, slot: "top" },
          { id: ed.bottomId, slot: "bottom" },
        ].filter(g => g.id);
      }
      await api.updateRecord(ed.id, body);
      this.setData({ editBusy: false });
      this.closeEdit();
      await this.refresh();
    } catch (e) {
      this.setData({ editBusy: false, editError: "保存失败：" + e.message });
    }
  },

  deleteFromEdit() {
    if (this.data.edit) return this.removeRecord(this.data.edit.id);
  },
});
