// Tab 页会被复用，跳转参数只在目标页下一次 onShow 时消费。
function switchTab(url, key, value) {
  const state = getApp().globalData;
  state[key] = value;
  wx.switchTab({
    url,
    fail() {
      if (state[key] === value) delete state[key];
      wx.showToast({ title: "页面切换失败，请重试", icon: "none" });
    },
  });
}

function takePending(key) {
  const state = getApp().globalData;
  const value = state[key];
  delete state[key];
  return value;
}

function showHistory(event) {
  const { id, name, category, hex } = event.currentTarget.dataset;
  if (id) switchTab("/pages/history/history", "historyGarmentFilter", { id, name, category, hex });
}

function confirmDelete(title) {
  return new Promise(resolve => wx.showModal({
    title, confirmText: "删除", confirmColor: "#d5442e",
    success: r => resolve(r.confirm), fail: () => resolve(false),
  }));
}

// 同一页面同类请求后发先至时，过期的成功和失败回调都要忽略。
function latest(page, key) {
  const token = {};
  page[key] = token;
  return () => page[key] === token;
}

module.exports = { switchTab, takePending, showHistory, confirmDelete, latest };
