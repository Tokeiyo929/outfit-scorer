// 记录 API —— 与 Worker 端契约零改动复用
// 国内直连自定义域（workers.dev 整域被墙，弃用）
const BASE = "https://outfit.tuqingyu.xyz";

function request(method, path, body, timeout = 30000) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: BASE + path,
      method,
      data: body,
      timeout,
      header: body ? { "Content-Type": "application/json" } : {},
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data);
        } else {
          const msg = (res.data && res.data.error) || `请求失败：${res.statusCode}`;
          reject(new Error(msg));
        }
      },
      fail() {
        reject(new Error("网络异常，检查网络后重试"));
      },
    });
  });
}

// Postgres int8 经 postgres.js 出来是字符串（"10"），id 直接按 string 用
// garmentId 可选：只看这件单品参与过的穿搭
function listRecords(limit = 30, garmentId) {
  const q = garmentId ? `&garment_id=${encodeURIComponent(garmentId)}` : "";
  return request("GET", `/api/records?limit=${limit}${q}`);
}

function saveRecord(photo, record) {
  return request("POST", "/api/records", { photo, record });
}

function updateRecord(id, body) {
  return request("PUT", `/api/records/${id}`, body);
}

function deleteRecord(id) {
  return request("DELETE", `/api/records/${id}`);
}

// ---------------- 灵感收藏 ----------------
function listInspirations(limit = 60) {
  return request("GET", `/api/inspirations?limit=${limit}`);
}

function saveInspiration(photo, note) {
  return request("POST", "/api/inspirations", { photo, note });
}

function deleteInspiration(id) {
  return request("DELETE", `/api/inspirations/${id}`);
}

// ---------------- 统计仪表盘 ----------------
function getStats() {
  return request("GET", `/api/stats`);
}

// ---------------- 衣服仓库 ----------------
function listItems(limit = 60) {
  return request("GET", `/api/items?limit=${limit}`);
}
function saveItem(photo, item) {
  return request("POST", "/api/items", { photo, item });
}

function updateItem(id, body) {
  return request("PUT", `/api/items/${id}`, body);
}

function deleteItem(id) {
  return request("DELETE", `/api/items/${id}`);
}

// ---------------- AI 试穿（阿里云 Aidge AiTryOn，同步出图） ----------------
function tryonPersonGet() {
  return request("GET", `/api/tryons/person`);
}

function tryonPersonPut(photo) {
  return request("PUT", `/api/tryons/person`, { photo });
}

// personPhoto 可选：空串表示复用已存的默认身材照
// 同步生图后端最长等约 55s，这里放宽到 70s
function tryonCreate(garmentId, personPhoto) {
  return request("POST", `/api/tryons`, { garment_id: garmentId, person_photo: personPhoto }, 70000);
}

function tryonGet(id) {
  return request("GET", `/api/tryons/${id}`);
}

function listTryons(limit = 30) {
  return request("GET", `/api/tryons?limit=${limit}`);
}

// "M月d日 HH:mm"，与网页端一致
function dateText(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}

module.exports = { listRecords, saveRecord, updateRecord, deleteRecord, listInspirations, saveInspiration, deleteInspiration, listItems, saveItem, updateItem, deleteItem, getStats, dateText, tryonPersonGet, tryonPersonPut, tryonCreate, tryonGet, listTryons };
