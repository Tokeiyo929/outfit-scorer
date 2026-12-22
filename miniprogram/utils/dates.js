// 打卡、月历和服务端统计统一按北京时间划分日期。
function beijingDate(value = Date.now()) {
  return new Date(new Date(value).getTime() + 8 * 3600000);
}

function dayKey(value) {
  return beijingDate(value).toISOString().slice(0, 10);
}

function dateText(iso) {
  const d = beijingDate(iso);
  if (isNaN(d.getTime())) return iso || "";
  return (d.getUTCMonth() + 1) + "月" + d.getUTCDate() + "日 " + d.toISOString().slice(11, 16);
}

function recentMonths(value) {
  const now = beijingDate(value);
  now.setUTCDate(1);
  const months = [{ key: "", label: "全部" }];
  for (let i = 0; i < 6; i++) {
    months.push({ key: now.toISOString().slice(0, 7), label: (now.getUTCMonth() + 1) + "月" });
    now.setUTCMonth(now.getUTCMonth() - 1);
  }
  return months;
}

module.exports = { beijingDate, dayKey, dateText, recentMonths };
