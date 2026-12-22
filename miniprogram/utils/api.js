const { dateText } = require("./dates");
const BASE = "https://outfit.tuqingyu.xyz";

// 并发相同读取共享请求。写入成功后不再复用写入前的读取。
const inflight = new Map();
function request(method, path, body, timeout = 30000) {
  if (method !== "GET") {
    return send(method, path, body, timeout).then(result => {
      inflight.clear();
      return result;
    });
  }
  if (inflight.has(path)) return inflight.get(path);
  const pending = send(method, path, body, timeout).finally(() => {
    if (inflight.get(path) === pending) inflight.delete(path);
  });
  inflight.set(path, pending);
  return pending;
}

function send(method, path, body, timeout) {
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

function listRecords(limit = 30, garmentId, filters = {}) {
  const params = { limit, garment_id: garmentId, ...filters };
  const query = Object.keys(params)
    .filter(k => params[k] !== undefined && params[k] !== null && params[k] !== "")
    .map(k => k + "=" + encodeURIComponent(params[k])).join("&");
  return request("GET", "/api/records?" + query);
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
function listInspirations(limit = 30, offset = 0) {
  return request("GET", `/api/inspirations?limit=${limit}&offset=${offset}`);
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
// 分类、推荐、试穿共享同一份完整衣橱，避免第 61 件起无法选择。
async function listItems() {
  const items = [];
  let page;
  do {
    page = await request("GET", "/api/items?limit=100&offset=" + items.length);
    items.push(...page.items);
  } while (page.has_more && page.items.length);
  return { items };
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

function listTryons(limit = 30) {
  return request("GET", `/api/tryons?limit=${limit}`);
}

module.exports = { listRecords, saveRecord, updateRecord, deleteRecord, listInspirations, saveInspiration, deleteInspiration, listItems, saveItem, updateItem, deleteItem, getStats, dateText, tryonPersonGet, tryonPersonPut, tryonCreate, listTryons };
