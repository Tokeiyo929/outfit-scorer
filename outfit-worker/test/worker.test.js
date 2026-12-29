import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { neonConfig } from "@neondatabase/serverless";
import worker from "../src/worker.js";

const session = "a".repeat(64);
const headers = { Authorization: "Bearer " + session, "Content-Type": "application/json" };
let loggedIn = true;
const env = {
  TRYON_IMAGE_KEY: "test-only-image-credential",
  LOGIN: {
    idFromName: name => name,
    get(name) {
      assert.equal(name, "outfit-scorer:owner:v1");
      return { async fetch(url, options) {
        const path = new URL(url).pathname;
        const denied = () => Response.json({ ok: false }, { status: 401 });
        if (path === "/auth/send" || path === "/auth/verify") {
          const body = await new Response(options.body).json();
          if (body.phone !== "+8613000000000") return denied();
          if (path === "/auth/send") return Response.json({ ok: true });
          if (body.code !== "123456") return denied();
          loggedIn = true;
          return Response.json({ ok: true, token: session });
        }
        if (!loggedIn || options.headers.Authorization !== headers.Authorization) return denied();
        if (path === "/auth/logout") loggedIn = false;
        else assert.equal(path, "/session");
        return Response.json({ ok: true });
      } };
    },
  },
  DATABASE_URL: "postgresql://local:local@localhost/test",
  COS_SECRET_ID: "local", COS_SECRET_KEY: "local", COS_BUCKET: "test", COS_REGION: "local",
};
const db = new PGlite();
const requests = [];
const storage = [];
const modelImages = [];
const referenceImages = [];
const photo = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";
let defaultHeader;
let generationError;
let uploaded;
let failPhotoDelete;

// 保留 Neon 的实际 SQL 构造、参数编码和响应解析，仅把 HTTP 传输接到内存 PostgreSQL。
async function execute(conn, { query, params }) {
  const result = await conn.query(query, params, { rowMode: "array" });
  const rows = result.rows.map(row => row.map(v => {
    if (v === null) return null;
    if (v instanceof Date) return v.toISOString();
    if (typeof v === "boolean") return v ? "t" : "f";
    return String(v);
  }));
  return { fields: result.fields, rows };
}

test.before(async () => {
  await db.waitReady;
  neonConfig.fetchFunction = async (_, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    try {
      if (!body.queries) return Response.json(await execute(db, body));
      const results = await db.transaction(async tx => {
        const rows = [];
        for (const q of body.queries) rows.push(await execute(tx, q));
        return rows;
      });
      return Response.json({ results });
    } catch (e) {
      return Response.json({ message: e.message, code: e.code }, { status: 400 });
    }
  };
  test.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://relay.tuqingyu.xyz/v1/images/edits") {
      const form = options.body;
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "manual");
      assert.deepEqual(options.headers, { Authorization: "Bearer " + env.TRYON_IMAGE_KEY });
      assert.equal(form.get("model"), "gpt-image-2");
      assert.equal(form.get("n"), "1");
      assert.equal(form.get("quality"), "medium");
      assert.match(form.get("prompt"), /Image 1/);
      assert.doesNotMatch(form.get("prompt"), /custom-instruction|q-signature/);
      const files = form.getAll("image[]");
      assert.deepEqual(files.map(f => f.name), ["person.jpg", "outfit.jpg"]);
      const path = async f => Buffer.from(await f.arrayBuffer()).subarray(3).toString();
      modelImages.push(await path(files[0]));
      referenceImages.push(await path(files[1]));
      if (generationError instanceof Error) throw generationError;
      if (generationError) return Response.json(generationError.body, { status: generationError.status });
      return Response.json({ data: [{ b64_json: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" }] });
    }
    assert.notEqual(options.headers?.Authorization, "Bearer " + env.TRYON_IMAGE_KEY);
    if (!options.method && !options.headers?.Range) {
      assert.equal(options.redirect, "manual");
      assert.equal(new URL(url).hostname, "test.cos.local.myqcloud.com");
      return new Response(Buffer.concat([Buffer.from([255,216,255]), Buffer.from(new URL(url).pathname)]));
    }
    if (options.headers?.Range === "bytes=0-32") return new Response(defaultHeader, { status: 206 });
    if (options.headers?.Range === "bytes=0-2") {
      if (new URL(url).pathname !== uploaded?.path) return new Response(null, { status: 404 });
      return new Response(uploaded.header, { status: 206, headers: { "Content-Range": "bytes 0-2/" + uploaded.size } });
    }
    storage.push([options.method, new URL(url).pathname]);
    if (options.method === "DELETE" && failPhotoDelete) return new Response(null, { status: 503 });
    return new Response(null, { status: 200 });
  });
});

test.beforeEach(async () => {
  loggedIn = true;
  await call("items");
  await db.exec("TRUNCATE outfits, garments, outfit_garments, outfit_tryons, outfit_inspirations RESTART IDENTITY");
  await db.exec("DELETE FROM outfit_meta WHERE k = 'person_photo_key'");
  modelImages.length = 0;
  referenceImages.length = 0;
  defaultHeader = new Uint8Array([255, 216, 255, 224]);
  generationError = null;
  uploaded = null;
  failPhotoDelete = false;
  requests.length = 0;
  storage.length = 0;
});

test.after(async () => {
  test.mock.restoreAll();
  await db.close();
});

async function call(path, method = "GET", body, status = 200) {
  const req = new Request("https://local/api/" + path, { method, headers, body: JSON.stringify(body) });
  const res = await worker.fetch(req, env);
  const data = await res.json();
  assert.equal(res.status, status, JSON.stringify(data));
  return data;
}

test("严格路由、日期和图片输入", async () => {
  await call("records/foo/1", "DELETE", undefined, 404);
  await call("items/1.5", "DELETE", undefined, 400);
  await call("records?day=2025-02-29", "GET", undefined, 400);
  await call("items", "POST", { photo: "data:image/jpeg;base64,!" }, 400);
  await call("items", "POST", { request_id: "invalid", photo }, 400);
  assert.equal(storage.length, 0);
  assert.equal(requests.length, 0);
});

test("从旧单品提取确定的品牌，保留原名及备注，重启后不重复追加", async () => {
  await db.exec(`ALTER TABLE garments DROP COLUMN brand,
    ADD COLUMN name VARCHAR(64) NOT NULL DEFAULT '',
    ADD COLUMN location VARCHAR(64) NOT NULL DEFAULT '';
    INSERT INTO garments(name, note) VALUES
      ('迪卡侬短袖 M', '夏天穿'), ('无标外套', '尺寸 L'), ('', '保留'), ('浪莎棉袜', '浪莎棉袜');
    UPDATE outfit_meta SET v = '3' WHERE k = 'schema'`);
  for (const attempt of [1,2]) {
    const { database } = await import("../src/database.js?restart=" + attempt);
    await database(env);
    const items = (await call("items")).items.reverse();
    assert.deepEqual(items.map(i => [i.brand, i.note]), [
      ["迪卡侬", "迪卡侬短袖 M\n夏天穿"], ["", "无标外套\n尺寸 L"], ["", "保留"], ["浪莎", "浪莎棉袜"],
    ]);
    assert.ok(items.every(i => !("name" in i) && !("location" in i)));
  }
});

test("新增和编辑品牌后，穿搭历史、统计和常搭单品都用新品牌和分类", async () => {
  const saved = await call("items", "POST", { photo, item: { brand: "品牌一", category: "毛衣" } });
  await call("items/" + saved.id, "PUT", { brand: " 品牌二 ", category: "毛衣", color: { name: "蓝色" } });
  await call("records", "POST", { photo, record: { garments: [
    { id: saved.id, slot: "top" }, { brand: "", category: "裤子", color: { name: "黑色" }, slot: "bottom" },
  ] } });
  const parts = (await call("records")).records[0].garments;
  assert.equal(parts.find(item => item.slot === "top").brand, "品牌二");
  assert.equal(parts.find(item => item.slot === "bottom").brand, "");
  const { wear } = await call("records?summary=wear&garment_id=" + saved.id);
  assert.equal(wear.mates[0].name, "黑色裤子");
  assert.ok((await call("stats")).top.some(r => r.name === "品牌二 · 蓝色毛衣"));
});

test("单品直传指定大小、校验值与路径，确认原图后才能入库，重复确认不会重复创建", async () => {
  const meta = { request_id: crypto.randomUUID(), size: 330873, md5: "1B2M2Y8AsgTpgAmY7PhCfg==" };
  const prepare = data => call("items/upload", "POST", data);
  for (const bad of [{ size: 524289 }, { size: -1 }, { size: "1" }, { md5: "?" }, { request_id: "" }]) {
    await call("items/upload", "POST", { ...meta, ...bad }, 400);
  }
  const t = await prepare({ ...meta, photo_key: "outfit/previous.jpg" });
  assert.match(t.authorization, /q-header-list=content-length;content-md5;content-type;host;x-cos-forbid-overwrite&/);
  const path = new URL(t.upload_url).pathname;
  assert.match(path, /^\/outfit\/garment-[0-9a-f]{40}\.jpg$/);
  assert.equal((await prepare(meta)).upload_url, t.upload_url);
  assert.notEqual((await prepare({ ...meta, size: 999 })).upload_url, t.upload_url);
  assert.equal(requests.length, 0);
  const save = (status = 200) => call("items/complete", "POST", { ...meta, item: { brand: "  测试品牌  " } }, status);
  await save(422);
  uploaded = { path, size: meta.size, header: new Uint8Array([1,2,3]) };
  await save(422);
  uploaded.header = new Uint8Array([255,216,255]);
  uploaded.size--;
  await save(422);
  assert.equal((await call("items")).items.length, 0);
  uploaded.size++;
  const [a,b] = await Promise.all([save(),save()]);
  assert.equal(a.id, b.id);
  assert.equal(a.item.brand, "测试品牌");
  assert.equal(a.item.id, a.id);
  assert.equal(a.item.photo_url, a.photo_url);
  assert.equal(a.item.create_id, undefined);
  assert.equal("/" + a.photo_key, path);
  uploaded = null;
  assert.equal((await save()).id, a.id);
  await call("items/complete", "POST", { ...meta, item: { brand: "已修改" } }, 409);
  assert.equal((await call("items")).items.length, 1);
  assert.equal(storage.length, 0);
});

test("新增单品回执丢失时复用原记录，不覆盖字段或重复上传", async () => {
  const request = { request_id: crypto.randomUUID(), photo, item: { brand: "品牌一", category: "毛衣" } };
  const original = await call("items", "POST", request);
  const repeated = await call("items", "POST", request);
  assert.equal(repeated.id, original.id);
  assert.equal(repeated.photo_key, original.photo_key);
  assert.equal(repeated.created_at, original.created_at);
  await call("items", "POST", { ...request, item: { brand: "品牌二" } }, 409);
  await call("items", "POST", { ...request, photo: photo.replace("SkZJ", "AAAB") }, 409);
  assert.equal(storage.length, 1);
  const { items } = await call("items");
  assert.equal(items.length, 1);
  assert.equal(items[0].brand, request.item.brand);
  assert.equal(items[0].create_id, undefined);
  const other = await call("items", "POST", { ...request, request_id: crypto.randomUUID() });
  assert.notEqual(other.id, original.id);
});

test("主备域名并发保存同一单品只保留一条记录和一份照片", async () => {
  const body = { request_id: crypto.randomUUID(), photo, item: { category: "裤子" } };
  const [a, b] = await Promise.all([call("items", "POST", body), call("items", "POST", body)]);
  assert.equal(a.id, b.id);
  assert.equal(a.photo_key, b.photo_key);
  assert.equal((await call("items")).items.length, 1);
  const keys = new Set();
  for (const [method, path] of storage) {
    if (method === "PUT") keys.add(path);
    if (method === "DELETE") keys.delete(path);
  }
  assert.deepEqual([...keys], ["/" + a.photo_key]);
});

test("不提供网页、旧路径或跨域访问", async () => {
  for (const path of ["/", "/index.html", "/api/outfits", "/api/garments"]) {
    const res = await worker.fetch(new Request("https://local" + path, { headers }), env);
    assert.equal(res.status, 404);
  }
  for (const method of ["OPTIONS", "GET", "POST"]) {
    const req = new Request("https://local/api/records", { method, headers: { Origin: "https://example.org" } });
    const res = await worker.fetch(req, env);
    assert.equal(res.status, 403);
    assert.equal(res.headers.has("Access-Control-Allow-Origin"), false);
  }
  assert.equal(requests.length, 0);
  assert.equal(storage.length, 0);
  const native = await worker.fetch(new Request("https://local/api/records", { headers }), env);
  assert.equal(native.status, 200);
  assert.equal(native.headers.has("Access-Control-Allow-Origin"), false);
});

test("按单品颜色、月份和北京时间筛选后再分页", async () => {
  const top = await call("items", "POST", { photo, item: { category: "毛衣", color: { name: "紫" } } });
  const pants = await call("items", "POST", { photo, item: { category: "裤子" } });
  const garments = [{ id: top.id, slot: "top" }, { id: pants.id, slot: "bottom" }];
  const r = await call("records", "POST", { photo, record: { garments, score: 67, bottom_bad: true } });
  await db.query("UPDATE outfits SET created_at = '2024-12-31 16:01:00+00' WHERE id = $1", [r.id]);
  await db.exec("INSERT INTO outfits (created_at, score) SELECT '2025-02-01 00:00+08', n FROM generate_series(1, 100) n");
  const q = "records?month=2025-01&color=" + encodeURIComponent("紫") + "&garment_id=" + top.id;
  const { records, has_more } = await call(q + "&photos=outfit&limit=1");
  assert.equal(has_more, false);
  assert.equal(records.length, 1);
  assert.equal(records[0].id, r.id);
  assert.equal(records[0].garments.length, 2);
  assert.ok(records[0].photo_url);
  assert.equal(records[0].garments[0].photo_url, undefined);
  assert.equal((await call("records?day=2024-12-31")).records.length, 0);
  assert.equal((await call("records?day=2025-01-01&photos=none")).records[0].photo_url, undefined);
  const next = await call("records?month=2025-02&sort=score&limit=30&offset=30");
  assert.equal(next.records[0].score, 70);
  assert.equal(next.has_more, true);
  const { wear } = await call("records?summary=wear&garment_id=" + top.id);
  assert.equal(wear.n, 1);
  assert.equal(wear.best.date, "2025-01-01");
  assert.equal(wear.mates[0].id, pants.id);
  const items = (await call("items")).items;
  assert.equal(items.find(x => x.id === pants.id).bad_n, 1);
  assert.equal(items.find(x => x.id === top.id).wear_count, 1);
});

test("关联失效时保存与编辑一起回滚，旧图保留，新图回收", async () => {
  const { id, photo_key } = await call("records", "POST", {
    photo, record: { score: 82, garments: [{ color: { name: "蓝" }, slot: "top" }] },
  });
  const bad = { score: 91, garments: [{ id: "999999", slot: "top" }] };
  await call("records/" + id, "PUT", { photo, ...bad }, 409);
  const { rows } = await db.query("SELECT score, photo_key, slot FROM outfits JOIN outfit_garments ON outfit_id = id WHERE id = $1", [id]);
  assert.deepEqual(rows, [{ score: 82, photo_key, slot: "top" }]);
  assert.equal(storage.at(-1)[0], "DELETE");
  assert.notEqual(storage.at(-1)[1], "/" + photo_key);
  await call("records", "POST", { photo, record: bad }, 409);
  assert.equal((await db.query("SELECT * FROM outfits WHERE score=91 AND photo_key <> ''")).rows.length, 0);
  await call("records/" + id, "PUT", { photo, score: 77 });
  assert.deepEqual(storage.at(-1), ["DELETE", "/" + photo_key]);
  await call("records/" + id, "DELETE");
  await call("records/" + id, "DELETE", undefined, 404);
});

test("首页只返回三条摘要，统计在一次 Neon 事务内完成", async () => {
  await db.exec("INSERT INTO outfits (score) SELECT 80 FROM generate_series(1, 35)");
  const summary = await call("records?summary=1");
  assert.equal(summary.records.length, 3);
  assert.equal(summary.today_count, 35);
  const before = requests.length;
  const stats = await call("stats");
  assert.equal(requests.length - before, 1);
  assert.equal(stats.recent_scores.length, 20);
  assert.equal(stats.this_month, 35);
  assert.equal(stats.streak, 1);
});

function reference(idea) {
  return { inspiration_id: idea.id, inspiration_photo_path: "/" + idea.photo_key };
}

test("拒绝衣橱单品、已删除或不匹配的灵感图，不调用生成服务", async () => {
  const inspiration = await call("inspirations", "POST", { photo, note: "冬季" });
  assert.equal((await call("inspirations")).inspirations[0].note, "冬季");
  await call("tryons/person", "PUT", { photo });
  assert.ok((await call("tryons/person")).photo_url);
  const garment = await call("items", "POST", { photo });
  await call("tryons", "POST", { garment_id: garment.id }, 400);
  await call("tryons", "POST", { ...reference(inspiration), garment_id: garment.id }, 400);
  await call("tryons", "POST", { ...reference(inspiration), inspiration_photo_path: "/changed.jpg" }, 409);
  await call("inspirations/" + inspiration.id, "DELETE");
  await call("tryons", "POST", reference(inspiration), 409);
  assert.deepEqual(referenceImages, []);
  assert.deepEqual((await call("tryons")).items, []);
});

test("试衣按时间分页仅展示有图的穿搭，复用指定原图且不覆盖默认照", async () => {
  assert.deepEqual(await call("tryons/person"), { photo_url: null, records: [], has_more: false });
  const idea = await call("inspirations", "POST", { photo });
  const older = await call("records", "POST", { photo });
  const latest = await call("records", "POST", { photo });
  await db.exec("INSERT INTO outfits DEFAULT VALUES");
  const first = await call("tryons/person?limit=1");
  assert.equal(first.photo_url, null);
  assert.equal(first.records[0].id, latest.id);
  assert.equal(first.has_more, true);
  const second = await call("tryons/person?limit=1&offset=1");
  assert.equal(second.records[0].id, older.id);
  assert.equal(second.has_more, false);
  const payload = { ...reference(idea), person_record_id: older.id,
    person_photo_path: new URL(second.records[0].photo_url).pathname };
  storage.length = 0;
  await call("tryons", "POST", payload);
  assert.deepEqual(modelImages, ["/" + older.photo_key]);
  assert.deepEqual(referenceImages, ["/" + idea.photo_key]);
  assert.equal(storage.length, 1); // 只保存生成结果
  assert.equal((await call("tryons/person")).photo_url, null);
  const saved = await call("tryons/person", "PUT", { photo });
  await call("tryons", "POST", payload);
  assert.equal(modelImages.at(-1), "/" + older.photo_key);
  assert.equal(new URL((await call("tryons/person")).photo_url).pathname, new URL(saved.photo_url).pathname);
});

test("穿搭照被替换、删除或参数冲突时不调用生成服务，不回退到默认照", async () => {
  const idea = await call("inspirations", "POST", { photo });
  const record = await call("records", "POST", { photo });
  await call("tryons/person", "PUT", { photo });
  const payload = { ...reference(idea), person_record_id: record.id, person_photo_path: "/" + record.photo_key };
  await call("tryons", "POST", { ...payload, person_photo: photo }, 400);
  await call("tryons", "POST", { ...payload, person_record_id: "bad" }, 400);
  await call("tryons", "POST", { ...payload, person_photo_path: undefined }, 400);
  await call("tryons", "POST", { ...reference(idea), default_photo_path: "/outfit/changed.jpg" }, 409);
  await call("records/" + record.id, "PUT", { photo });
  await call("tryons", "POST", payload, 409);
  await call("records/" + record.id, "DELETE");
  await call("tryons", "POST", payload, 409);
  assert.deepEqual(modelImages, []);
  assert.deepEqual((await call("tryons")).items, []);
});

test("灵感试穿不依赖衣橱，删除收藏后生成结果仍可查看，保留此前的记录", async () => {
  await db.exec("INSERT INTO outfit_tryons (garment_name, status) VALUES ('毛衣','done')");
  const idea = await call("inspirations", "POST", { photo, note: "秋日通勤" });
  await call("tryons/person", "PUT", { photo });
  const result = await call("tryons", "POST", reference(idea));
  assert.equal(result.status, "done");
  assert.ok(result.photo_url);
  const page = await call("tryons?limit=1");
  assert.equal(page.has_more, true);
  assert.equal(new URL(page.items[0].inspiration_photo_url).pathname, "/" + idea.photo_key);
  assert.equal(new URL((await call("tryons/" + result.id)).inspiration_photo_url).pathname, "/" + idea.photo_key);
  const older = await call("tryons?limit=1&offset=1");
  assert.equal(older.has_more, false);
  assert.equal(older.items[0].title, "毛衣");
  await call("inspirations/" + idea.id, "DELETE");
  const record = await call("tryons/" + result.id);
  assert.equal(record.inspiration_photo_url, undefined);
  assert.equal(new URL(record.photo_url).pathname, new URL(result.photo_url).pathname);
  assert.equal(record.title, "秋日通勤");
  assert.equal(record.inspiration_id, idea.id);
  const { items } = await call("tryons");
  assert.equal(items[0].id, record.id);
  assert.equal(items[0].inspiration_photo_url, undefined);
  assert.equal(items[1].title, "毛衣");
});

test("灵感清理失败可重试，重复删除只清理指定的原图", async () => {
  const target = await call("inspirations", "POST", { photo });
  const other = await call("inspirations", "POST", { photo });
  const path = "inspirations/" + target.id;
  failPhotoDelete = true;
  await call(path, "DELETE", undefined, 502);
  assert.equal((await call("inspirations")).inspirations.length, 2);
  storage.length = 0;
  failPhotoDelete = false;
  assert.ok((await call(path, "DELETE")).ok);
  assert.ok((await call(path, "DELETE")).ok);
  assert.deepEqual(storage, [["DELETE", "/" + target.photo_key]]);
  assert.deepEqual((await call("inspirations")).inspirations.map(r => r.id), [other.id]);
});

test("删除试穿仅清除选中的效果图，保留原照、灵感和同一组照片生成的其他结果", async () => {
  const idea = await call("inspirations", "POST", { photo });
  const saved = await call("tryons/person", "PUT", { photo });
  const first = await call("tryons", "POST", reference(idea));
  const second = await call("tryons", "POST", reference(idea));
  const path = "tryons/" + first.id;
  storage.length = 0;
  failPhotoDelete = true;
  await call(path, "DELETE", undefined, 502);
  assert.equal((await call(path)).id, first.id);
  failPhotoDelete = false;
  storage.length = 0;
  assert.ok((await call(path, "DELETE")).ok);
  await call(path, "GET", undefined, 404);
  assert.ok((await call(path, "DELETE")).ok);
  assert.deepEqual(storage, [["DELETE", new URL(first.photo_url).pathname]]);
  assert.deepEqual((await call("tryons")).items.map(r => r.id), [second.id]);
  assert.equal(new URL((await call("tryons/person")).photo_url).pathname, new URL(saved.photo_url).pathname);
  assert.equal((await call("inspirations")).inspirations[0].id, idea.id);
  assert.equal(modelImages.length, 2);
});

test("生成中的记录不可删除，删除失败记录和共用图片的记录不清理对象", async () => {
  await db.exec(`INSERT INTO outfit_tryons (status, result_key, person_key) VALUES
    ('processing', '', ''), ('failed', '', ''),
    ('done', 'outfit/shared.jpg', ''), ('done', 'outfit/shared.jpg', ''),
    ('done', 'outfit/source.jpg', 'outfit/source.jpg')`);
  await call("tryons/1", "DELETE", undefined, 409);
  for (const id of [2, 3, 5]) await call("tryons/" + id, "DELETE");
  assert.deepEqual((await call("tryons")).items.map(r => r.id), ["4", "1"]);
  assert.deepEqual(storage, []);
});

test("损坏的默认照不参与预选，也不能提交到生成服务", async () => {
  const idea = await call("inspirations", "POST", { photo });
  const record = await call("records", "POST", { photo });
  await call("tryons/person", "PUT", { photo });
  defaultHeader = new Uint8Array(33);
  defaultHeader.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 82, 15, 223, 78, 73, 72, 68, 82]);
  const portraits = await call("tryons/person");
  assert.equal(portraits.photo_url, null);
  assert.equal(portraits.records[0].id, record.id);
  await call("tryons", "POST", reference(idea), 409);
  const broken = "data:image/png;base64," + Buffer.from(defaultHeader).toString("base64");
  await call("tryons/person", "PUT", { photo: broken }, 400);
  await call("tryons", "POST", { ...reference(idea), person_photo: broken }, 400);
  assert.equal(modelImages.length, 0);
  assert.deepEqual((await call("tryons")).items, []);
  defaultHeader.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
  assert.ok((await call("tryons/person")).photo_url);
});

test("仅允许机主会话访问数据与生图，验证、退出及过期均由独立登录对象负责", async () => {
  for (const path of ["tryons", "tryons/person", "records", "items", "items/upload", "inspirations", "stats", "tryons/1"]) {
    for (const method of ["GET", "POST", "DELETE"]) {
      const res = await worker.fetch(new Request("https://local/api/" + path, { method }), env);
      assert.equal(res.status, 401);
    }
  }
  assert.equal(requests.length, 0);
  assert.equal(storage.length, 0);
  assert.equal(modelImages.length, 0);
  const sms = (action, body) => worker.fetch(new Request("https://local/api/auth/" + action, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), env);
  const phone = "+8613000000000";
  assert.equal((await sms("send", { phone: "wrong" })).status, 401);
  assert.equal((await sms("send", { phone })).status, 200);
  assert.equal((await sms("verify", { phone, code: "000000" })).status, 401);
  assert.equal((await (await sms("verify", { phone, code: "123456" })).json()).token, session);
  assert.ok((await call("auth/session")).ok);
  assert.ok((await call("auth/logout", "POST")).ok);
  await call("auth/session", "GET", undefined, 401);
  await call("tryons", "POST", {}, 401);
  assert.equal(modelImages.length, 0);
});

test("试穿拒绝外部地址、原始报错及异常图片，绝不回传密钥或重试", async () => {
  const idea = await call("inspirations", "POST", { photo });
  await call("tryons/person", "PUT", { photo });
  const payload = { ...reference(idea), model: "other", prompt: "custom-instruction", url: "https://invalid.test" };
  const leak = "secret-in-error " + env.TRYON_IMAGE_KEY;
  const failures = [
    { status: 503, body: { message: leak } },
    { status: 429, body: { error: leak } },
    { status: 200, body: { data: [{ url: "https://invalid.test/" + leak }] } },
    { status: 200, body: { data: [{ b64_json: btoa(leak) }] } },
    new Error(leak),
  ];
  for (generationError of failures) {
    const res = await call("tryons", "POST", payload, 502);
    assert.equal(res.status, "failed");
    assert.equal(JSON.stringify(res).includes(env.TRYON_IMAGE_KEY), false);
    assert.equal((await call("tryons/" + res.id)).error, res.error);
  }
  assert.equal(modelImages.length, failures.length);
  assert.equal(JSON.stringify(await call("tryons")).includes(env.TRYON_IMAGE_KEY), false);
  assert.equal(JSON.stringify(requests).includes(env.TRYON_IMAGE_KEY), false);
  const unconfigured = { ...env, TRYON_IMAGE_KEY: undefined };
  const res = await worker.fetch(new Request("https://local/api/tryons", {
    method: "POST", headers, body: JSON.stringify(payload),
  }), unconfigured);
  assert.equal(res.status, 503);
  assert.equal(modelImages.length, failures.length);
});
