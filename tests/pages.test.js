const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const api = require("../miniprogram/utils/api");

function page(name) {
  const file = require.resolve("../miniprogram/pages/" + name + "/" + name);
  delete require.cache[file];
  let p;
  global.Page = options => { p = options; };
  require(file);
  p.setData = (data, cb) => {
    for (const [path, value] of Object.entries(data)) {
      const keys = path.replace(/\[(\d+)\]/g, ".$1").split(".");
      const last = keys.pop();
      keys.reduce((obj, key) => obj[key], p.data)[last] = value;
    }
    if (cb) cb();
  };
  return p;
}
const tap = dataset => ({ currentTarget: { dataset } });
const app = {};
test.beforeEach(() => {
  app.globalData = {};
  global.getApp = () => app;
  global.wx = {
    showToast() {}, showLoading() {}, hideLoading() {}, pageScrollTo() {},
    getStorageSync() {}, removeStorageSync() {},
    showModal: ({ success }) => success({ confirm: true }),
  };
});

test("仓库跳到试衣 tab，选中指定单品", async t => {
  let url;
  wx.switchTab = o => { url = o.url; };
  page("wardrobe").goTryon(tap({ id: "9" }));
  assert.equal(url, "/pages/tryon/tryon");
  t.mock.method(api, "tryonPersonGet", async () => ({}));
  t.mock.method(api, "listItems", async () => ({ items: [{ id: "9", photo_url: "shirt" }] }));
  t.mock.method(api, "listTryons", async () => ({ items: [] }));
  const room = page("tryon");
  await room.onShow();
  assert.equal(room.data.selectedId, "9");
});

test("身材照通过页面画布压缩并保存", async t => {
  const room = page("tryon");
  room.work = { compressToDataUrl: async src => "jpg:" + src };
  wx.chooseMedia = o => o.success({ tempFiles: [{ tempFilePath: "person" }] });
  t.mock.method(api, "tryonPersonPut", async photo => ({ photo_url: photo }));
  await room.choosePerson();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(room.data.personUrl, "jpg:person");
  assert.equal(room.data.personBusy, false);
});

test("灵感图使用 getImageInfo 返回的 path 进入裁剪", async () => {
  wx.getImageInfo = o => o.success({ path: "wxfile://photo.jpg" });
  wx.switchTab = () => {};
  await page("inspire").useForScore({ photo_url: "photo" });
  assert.equal(app.globalData.pendingScorePhoto, "wxfile://photo.jpg");
});

test("采用搭配后裁剪仍保留关联，已保存不能重复提交", async () => {
  const p = page("index");
  p.data.recoList = [{ key: "a", top: { id: 1 }, bottom: { id: 2 } }];
  p.pairRecords = [];
  p.useReco(tap({ key: "a" }));
  Object.assign(p, { contentW: 100, srcW: 100, srcH: 100, cropImg: {},
    work: { loadImage: async () => ({}), ensure() {}, ctx: { drawImage() {} }, exportJpg: async () => "jpg" } });
  p.data.cropBoxH = 100;
  wx.getImageInfo = o => o.success({ width: 100, height: 100 });
  await p.onCropDone();
  assert.equal(p.data.topGarment.id, 1);
  assert.equal(p.data.bottomGarment.id, 2);
  p.data.topInfo = {};
  p.data.saveState = "已保存";
  assert.equal(p.canSave(), false);
});

test("历史快速切换筛选时只渲染最后一次响应", async t => {
  const p = page("history");
  const replies = [];
  t.mock.method(api, "listRecords", () => new Promise(resolve => replies.push(resolve)));
  const a = p.loadHistory(true);
  p.data.garmentFilter = { id: "2" };
  const b = p.loadHistory(true);
  assert.equal(replies.length, 2);
  replies[1]({ records: [{ id: "new" }] });
  await b;
  replies[0]({ records: [{ id: "old" }] });
  await a;
  assert.equal(p.data.records[0].id, "new");
});

test("删除失败时保留编辑框并提示", async t => {
  const p = page("history");
  p.setData({ editOpen: true, edit: { id: "4" } });
  t.mock.method(api, "deleteRecord", async () => { throw Error("offline"); });
  await p.deleteFromEdit();
  assert.equal(p.data.editOpen, true);
  assert.match(p.data.editError, /删除失败/);
});

test("所有页面的事件都有对应处理函数，模板不调用数组方法", () => {
  for (const path of require("../miniprogram/app.json").pages) {
    const p = page(path.split("/").pop());
    const xml = fs.readFileSync("miniprogram/" + path + ".wxml", "utf8");
    for (const [, handler] of xml.matchAll(/(?:bind|catch):?\w+="(\w+)"/g)) {
      assert.equal(typeof p[handler], "function", path + " " + handler);
    }
    assert.equal(/\{\{[^}]*\.\w+\(/.test(xml), false, path);
  }
});

test("快速切换单品槽，先发的上衣请求不能覆盖裤子", async t => {
  const p = page("index");
  const replies = [];
  t.mock.method(api, "listItems", () => new Promise(resolve => replies.push(resolve)));
  const a = p.openGarmentPicker(tap({ slot: "top" }));
  const b = p.openGarmentPicker(tap({ slot: "bottom" }));
  replies[1]({ items: [{ id: "2", category: "裤子" }] });
  await b;
  replies[0]({ items: [{ id: "1", category: "毛衣" }] });
  await a;
  assert.deepEqual(p.data.garmentOptions.map(g => g.id), ["2"]);
});

test("同一试穿不能并发扣费，离开页面时完成不弹图", async t => {
  const p = page("tryon");
  p.setData({ loading: false, personUrl: "person", selectedId: "5" });
  let finish;
  const create = t.mock.method(api, "tryonCreate", () => new Promise(resolve => { finish = resolve; }));
  const preview = wx.previewImage = t.mock.fn();
  p.visible = true;
  const pending = p.startTryon("5");
  await p.startTryon("5");
  p.onHide();
  finish({ id: "9", photo_url: "done" });
  await pending;
  assert.equal(create.mock.callCount(), 1);
  assert.equal(preview.mock.callCount(), 0);
  assert.equal(p.data.records[0].photoUrl, "done");
  assert.equal(p.data.genBusy, false);
});

test("缺图单品补拍后保留档案并选中", async t => {
  const p = page("tryon");
  const row = { id: "4", name: "帽子", category: "配饰", like_level: 2, note: "夏天" };
  p.itemRows = [row];
  p.work = { compressToDataUrl: async () => "jpeg" };
  p.setData({ loading: false, items: [row] });
  wx.chooseMedia = o => o.success({ tempFiles: [{ tempFilePath: "hat" }] });
  const put = t.mock.method(api, "updateItem", async () => ({ photo_url: "hat-photo" }));
  p.pickGarment(tap({ id: "4" }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(put.mock.calls[0].arguments[1].likeLevel, 2);
  assert.equal(put.mock.calls[0].arguments[1].note, "夏天");
  assert.equal(p.data.selectedId, "4");
  assert.equal(p.data.items[0].photoUrl, "hat-photo");
});

test("列表请求去重，翻页取全衣橱，写入后不复用旧结果", async () => {
  const sent = [];
  wx.request = req => sent.push(req);
  const a = api.listItems();
  const b = api.listItems();
  assert.equal(sent.length, 1);
  sent[0].success({ statusCode: 200, data: { items: [{ id: 1 }], has_more: true } });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(sent[1].url, /offset=1/);
  sent[1].success({ statusCode: 200, data: { items: [{ id: 2 }], has_more: false } });
  assert.deepEqual((await a).items.map(it => it.id), [1, 2]);
  assert.deepEqual(await a, await b);
  const old = api.getStats();
  const write = api.deleteRecord("3");
  sent[3].success({ statusCode: 200, data: {} });
  await write;
  const fresh = api.getStats();
  assert.notEqual(fresh, old);
  sent[4].success({ statusCode: 200, data: { total: 1 } });
  sent[2].success({ statusCode: 200, data: { total: 2 } });
  assert.equal((await fresh).total, 1);
  await old;
});

test("月份跨年，单品槽优先按穿搭记录识别，换一件保留配饰", async t => {
  const dates = require("../miniprogram/utils/dates");
  assert.equal(dates.dayKey("2024-12-31T16:00:00Z"), "2025-01-01");
  assert.deepEqual(dates.recentMonths("2024-12-31T16:00:00Z").slice(1, 3).map(m => m.key), ["2025-01", "2024-12"]);
  const p = page("history");
  const record = { id: "7", garments: [
    { id: "8", category: "配饰", slot: "hat" },
    { id: "9", category: "外套", slot: "bottom" },
  ] };
  t.mock.method(api, "listRecords", async () => ({ records: [record] }));
  const update = t.mock.method(api, "updateRecord", async () => ({}));
  p.refresh = async () => {};
  await p.loadHistory(true);
  p.openEdit(tap({ id: "7" }));
  assert.equal(p.data.edit.bottomId, "9");
  assert.equal(p.data.edit.topId, 0);
  p.setData({ garmentOptions: [{ id: "10", name: "白T" }], garmentPickerSlot: "top" });
  p.pickEditGarment(tap({ id: "10" }));
  await p.saveEdit();
  assert.deepEqual(update.mock.calls[0].arguments[1].garments.map(g => g.id), ["8", "10", "9"]);
});

test("不同颜色的上装和裤子能被识别，点边缘取色安全", () => {
  const az = require("../miniprogram/utils/analyzer");
  const pd = { width: 100, height: 100, data: new Uint8ClampedArray(40000).fill(255) };
  for (let y = 10; y < 90; y++) {
    for (let x = 15; x < 85; x++) pd.data.set(y < 50 ? [0, 0, 255] : [0, 255, 0], (100 * y + x) * 4);
  }
  const result = az.analyzeImage(pd, 0.5);
  assert.deepEqual(result.top.rgb, [0, 0, 255]);
  assert.deepEqual(result.bottom.rgb, [0, 255, 0]);
  assert.equal(az.pickColor(pd, 1, 1).hsl.l, 1);
  assert.equal(az.pickColor(pd, -1, 0), null);
});

test("兼容两种历史 HSL 格式，推荐按分数保留前四组", () => {
  const { recommend, parseHsl } = require("../miniprogram/utils/recommend");
  assert.deepEqual(parseHsl("hsl(120,30%,50%)"), parseHsl("hsl(120,30,50%)"));
  const items = Array.from({ length: 10 }, (_, id) => ({
    id: String(id + 1), category: id < 5 ? "打底" : "裤子",
    color: { hsl: "hsl(120,30%,50%)" },
  }));
  const pairs = recommend(items, 25, 0, []);
  assert.equal(pairs.length, 4);
  assert.ok(pairs.every((p, i) => p.harmony && (!i || p.score <= pairs[i - 1].score)));
});
