const api = require("./api");
const { latest } = require("./actions");

const CATEGORIES = ["打底", "毛衣", "外套", "裤子", "鞋子", "袜子", "内着", "配饰"];
const SLOT_CATEGORIES = { top: ["打底", "毛衣", "外套"], bottom: ["裤子"] };
const LIKE_LABELS = ["偏喜欢", "很喜欢", "超喜欢"];
const LIKE_COLORS = ["#6aa84f", "#3a9e5f", "#1f7a45"];

function garmentAt(items, slot) {
  const list = items || [];
  return list.find(g => g.slot === slot) ||
    list.find(g => !g.slot && SLOT_CATEGORIES[slot].includes(g.category || "打底"));
}

function needDarkText(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return false;
  const n = parseInt(hex.slice(1), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 153;
}

async function openPicker(e) {
  if (this.data.editBusy || this.data.saveBusy) return;
  const slot = e.currentTarget.dataset.slot === "bottom" ? "bottom" : "top";
  const current = latest(this, "pickerRequest");
  this.setData({ garmentPickerOpen: true, garmentPickerSlot: slot, garmentBusy: true, garmentOptions: [], garmentError: "" });
  try {
    const { items } = await api.listItems();
    if (!current() || !this.data.garmentPickerOpen) return;
    const options = items.filter(it => SLOT_CATEGORIES[slot].includes(it.category || "打底"))
      .map(it => ({
        id: it.id,
        name: it.name || (it.color && it.color.name) || "未命名",
        category: it.category || "打底",
        color: it.color || {},
        hex: (it.color && it.color.hex) || "#808080",
        photo_url: it.photo_url || "",
        wear_count: it.wear_count || 0,
        likeLabel: LIKE_LABELS[it.like_level] || LIKE_LABELS[0],
        likeColor: LIKE_COLORS[it.like_level] || LIKE_COLORS[0],
      }));
    this.setData({ garmentBusy: false, garmentOptions: options });
  } catch (err) {
    if (current()) this.setData({ garmentBusy: false, garmentError: "单品加载失败，请关闭后重试" });
  }
}

function closePicker() {
  this.pickerRequest = null;
  this.setData({ garmentPickerOpen: false, garmentOptions: [] });
}

module.exports = { CATEGORIES, LIKE_LABELS, LIKE_COLORS, garmentAt, needDarkText, openPicker, closePicker };
