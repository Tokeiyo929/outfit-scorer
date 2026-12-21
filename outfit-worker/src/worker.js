// Outfit Worker - 穿搭打分记录 API（照片存腾讯 COS，数据存 Neon Postgres）
// 结构沿用 MyFood myfood-worker 的实现
import { neon } from "@neondatabase/serverless";

const CONFIG = {
  storage: { prefix: "outfit/", signature_expiry: 600, upload_signed_url_expiry: 3600, upload_timeout: 90000 },
  image: { max_upload_bytes: 8 * 1024 * 1024, signed_url_expiry: 604800 },
  records: { max_page_size: 100, default_page_size: 30 },
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const json = (v, status = 200) => new Response(JSON.stringify(v), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS_HEADERS },
});

/* 老表改名（幂等）：outfit_records→outfits（穿搭表）、outfit_items→garments（服装表/单品库） */
async function renameLegacyTables(sql) {
  const reg = await sql`SELECT
    to_regclass('outfits') AS outfits,
    to_regclass('outfit_records') AS records,
    to_regclass('garments') AS garments,
    to_regclass('outfit_items') AS items`;
  const r = reg[0] || {};
  if (!r.outfits && r.records) await sql`ALTER TABLE outfit_records RENAME TO outfits`;
  if (!r.garments && r.items) await sql`ALTER TABLE outfit_items RENAME TO garments`;
  // 旧索引名删掉，下面按新表名重建（避免同列双索引）
  await sql`DROP INDEX IF EXISTS outfit_records_created_idx`;
  await sql`DROP INDEX IF EXISTS outfit_items_created_idx`;
}

/* 老穿搭回填单品关联（只跑一次）：按内联颜色建/复用单品，上衣→打底、裤子→裤子。
   用 3 条集合式 SQL 完成（Workers 免费版单次调用限 50 次 DB 子请求，不能逐条循环） */
async function backfillGarments(sql) {
  // 1) 建单品：同分类同色去重
  await sql`INSERT INTO garments (category, color_name, color_hex, color_hsl)
    SELECT DISTINCT '打底', top_name, top_hex, top_hsl FROM outfits o
    WHERE (o.top_name <> '' OR o.top_hex <> '')
      AND NOT EXISTS (SELECT 1 FROM outfit_garments og WHERE og.outfit_id = o.id)
      AND NOT EXISTS (SELECT 1 FROM garments g
        WHERE g.category = '打底' AND g.color_name = o.top_name AND g.color_hex = o.top_hex)`;
  await sql`INSERT INTO garments (category, color_name, color_hex, color_hsl)
    SELECT DISTINCT '裤子', bottom_name, bottom_hex, bottom_hsl FROM outfits o
    WHERE (o.bottom_name <> '' OR o.bottom_hex <> '')
      AND NOT EXISTS (SELECT 1 FROM outfit_garments og WHERE og.outfit_id = o.id)
      AND NOT EXISTS (SELECT 1 FROM garments g
        WHERE g.category = '裤子' AND g.color_name = o.bottom_name AND g.color_hex = o.bottom_hex)`;

  // 2) 关联：按颜色把单品挂回没有对应槽位关联的老穿搭
  await sql`INSERT INTO outfit_garments (outfit_id, garment_id, slot)
    SELECT DISTINCT o.id, gg.id, 'top' FROM outfits o
    CROSS JOIN LATERAL (
      SELECT g.id FROM garments g
      WHERE g.category = '打底' AND g.color_name = o.top_name AND g.color_hex = o.top_hex
      ORDER BY g.id LIMIT 1
    ) AS gg(id)
    WHERE (o.top_name <> '' OR o.top_hex <> '')
      AND NOT EXISTS (SELECT 1 FROM outfit_garments og WHERE og.outfit_id = o.id AND og.slot = 'top')
    ON CONFLICT DO NOTHING`;
  await sql`INSERT INTO outfit_garments (outfit_id, garment_id, slot)
    SELECT DISTINCT o.id, gg.id, 'bottom' FROM outfits o
    CROSS JOIN LATERAL (
      SELECT g.id FROM garments g
      WHERE g.category = '裤子' AND g.color_name = o.bottom_name AND g.color_hex = o.bottom_hex
      ORDER BY g.id LIMIT 1
    ) AS gg(id)
    WHERE (o.bottom_name <> '' OR o.bottom_hex <> '')
      AND NOT EXISTS (SELECT 1 FROM outfit_garments og WHERE og.outfit_id = o.id AND og.slot = 'bottom')
    ON CONFLICT DO NOTHING`;
}

let schemaPromise;
function ensureSchema(sql) {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await renameLegacyTables(sql);

      // 穿搭表（原 outfit_records）
      await sql`CREATE TABLE IF NOT EXISTS outfits (
        id BIGSERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        photo_key VARCHAR(300) NOT NULL DEFAULT '',
        top_name VARCHAR(64) NOT NULL DEFAULT '',
        top_hex VARCHAR(8) NOT NULL DEFAULT '',
        top_hsl VARCHAR(64) NOT NULL DEFAULT '',
        bottom_name VARCHAR(64) NOT NULL DEFAULT '',
        bottom_hex VARCHAR(8) NOT NULL DEFAULT '',
        bottom_hsl VARCHAR(64) NOT NULL DEFAULT '',
        boundary REAL NOT NULL DEFAULT 0.52,
        score INT NOT NULL DEFAULT 0,
        grade VARCHAR(16) NOT NULL DEFAULT '',
        sub VARCHAR(200) NOT NULL DEFAULT '',
        comments TEXT NOT NULL DEFAULT '[]'
      )`;
      await sql`CREATE INDEX IF NOT EXISTS outfits_created_idx ON outfits (created_at DESC)`;
      await sql`ALTER TABLE outfits ADD COLUMN IF NOT EXISTS comment TEXT NOT NULL DEFAULT ''`;
      await sql`ALTER TABLE outfits ADD COLUMN IF NOT EXISTS top_bad BOOLEAN NOT NULL DEFAULT false`;
      await sql`ALTER TABLE outfits ADD COLUMN IF NOT EXISTS bottom_bad BOOLEAN NOT NULL DEFAULT false`;
      await sql`ALTER TABLE outfits ADD COLUMN IF NOT EXISTS top_like BOOLEAN NOT NULL DEFAULT false`;
      await sql`ALTER TABLE outfits ADD COLUMN IF NOT EXISTS bottom_like BOOLEAN NOT NULL DEFAULT false`;

      // 服装表（单品库，原 outfit_items）
      await sql`CREATE TABLE IF NOT EXISTS garments (
        id BIGSERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        photo_key VARCHAR(300) NOT NULL DEFAULT '',
        category VARCHAR(16) NOT NULL DEFAULT '打底',
        name VARCHAR(64) NOT NULL DEFAULT '',
        color_name VARCHAR(64) NOT NULL DEFAULT '',
        color_hex VARCHAR(8) NOT NULL DEFAULT '',
        color_hsl VARCHAR(64) NOT NULL DEFAULT '',
        like_level SMALLINT NOT NULL DEFAULT 0,
        location VARCHAR(64) NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT ''
      )`;
      await sql`ALTER TABLE garments ADD COLUMN IF NOT EXISTS category VARCHAR(16) NOT NULL DEFAULT '打底'`;
      await sql`ALTER TABLE garments ADD COLUMN IF NOT EXISTS name VARCHAR(64) NOT NULL DEFAULT ''`;
      await sql`CREATE INDEX IF NOT EXISTS garments_created_idx ON garments (created_at DESC)`;
      await sql`CREATE INDEX IF NOT EXISTS garments_category_idx ON garments (category)`;

      // 穿搭 × 单品关联（slot 预留 top/bottom/以后鞋包等）
      await sql`CREATE TABLE IF NOT EXISTS outfit_garments (
        outfit_id BIGINT NOT NULL REFERENCES outfits(id) ON DELETE CASCADE,
        garment_id BIGINT NOT NULL REFERENCES garments(id) ON DELETE CASCADE,
        slot VARCHAR(8) NOT NULL DEFAULT '',
        PRIMARY KEY (outfit_id, garment_id)
      )`;
      await sql`CREATE INDEX IF NOT EXISTS outfit_garments_garment_idx ON outfit_garments (garment_id)`;
      await sql`CREATE TABLE IF NOT EXISTS outfit_meta (k VARCHAR(64) PRIMARY KEY, v VARCHAR(64) NOT NULL DEFAULT '')`;

      // 灵感收藏
      await sql`CREATE TABLE IF NOT EXISTS outfit_inspirations (
        id BIGSERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        photo_key VARCHAR(300) NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT ''
      )`;
      await sql`CREATE INDEX IF NOT EXISTS outfit_inspirations_created_idx ON outfit_inspirations (created_at DESC)`;

      // AI 试穿记录（阿里云 Aidge AiTryOn 同步接口，结果图转存 COS；task_id 列为异步版遗留，不再使用）
      await sql`CREATE TABLE IF NOT EXISTS outfit_tryons (
        id BIGSERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        garment_id BIGINT NOT NULL DEFAULT 0,
        garment_name VARCHAR(64) NOT NULL DEFAULT '',
        garment_slot VARCHAR(8) NOT NULL DEFAULT '',
        person_key VARCHAR(300) NOT NULL DEFAULT '',
        result_key VARCHAR(300) NOT NULL DEFAULT '',
        status VARCHAR(16) NOT NULL DEFAULT 'pending',
        task_id VARCHAR(128) NOT NULL DEFAULT '',
        error TEXT NOT NULL DEFAULT ''
      )`;
      await sql`CREATE INDEX IF NOT EXISTS outfit_tryons_created_idx ON outfit_tryons (created_at DESC)`;

      // 一次性回填：老穿搭按内联颜色补单品关联
      const mark = await sql`SELECT v FROM outfit_meta WHERE k = 'garment_backfill_v1'`;
      if (!mark.length) {
        await backfillGarments(sql);
        await sql`INSERT INTO outfit_meta (k, v) VALUES ('garment_backfill_v1', '1') ON CONFLICT DO NOTHING`;
      }
    })().catch(error => { schemaPromise = null; throw error; });
  }
  return schemaPromise;
}

/* ---------------- COS（与 myfood-worker 同一套签名实现） ---------------- */
function cosConfig(env) {
  const { COS_SECRET_ID: secretId, COS_SECRET_KEY: secretKey, COS_BUCKET: bucket, COS_REGION: region } = env;
  if (![secretId, secretKey, bucket, region].every(value => typeof value === "string" && value)) {
    throw new Error("COS configuration missing");
  }
  return { secretId, secretKey, host: `${bucket}.cos.${region}.myqcloud.com` };
}

async function sha1HexStr(data) {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(data));
  return hex(new Uint8Array(buf));
}
async function hmacSha1(data, key) {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(data));
  return hex(new Uint8Array(sig));
}
function hex(buf) { return [...buf].map(b => b.toString(16).padStart(2, "0")).join(""); }

function cosAuth(method, path, host, secretId, secretKey, expiry) {
  return (async () => {
    const formatStr = `${method}\n${path}\n\nhost=${host}\n`;
    const sha1Hex = await sha1HexStr(formatStr);
    const now = Math.floor(Date.now() / 1000) - 60;
    const end = now + expiry;
    const signTime = `${now};${end}`;
    const strToSign = `sha1\n${signTime}\n${sha1Hex}\n`;
    const signKey = await hmacSha1(signTime, secretKey);
    const signature = await hmacSha1(strToSign, signKey);
    return `q-sign-algorithm=sha1&q-ak=${secretId}&q-sign-time=${signTime}&q-key-time=${signTime}&q-header-list=host&q-url-param-list=&q-signature=${signature}`;
  })();
}

async function cosSignedUrl(env, key) {
  if (!key) return "";
  const { secretId, secretKey, host } = cosConfig(env);
  const q = await cosAuth("get", "/" + key, host, secretId, secretKey, CONFIG.image.signed_url_expiry);
  return `https://${host}/${key}?${q}`;
}

async function cosPut(env, key, body, contentType) {
  const { secretId, secretKey, host } = cosConfig(env);
  const auth = await cosAuth("put", "/" + key, host, secretId, secretKey, CONFIG.storage.upload_signed_url_expiry);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CONFIG.storage.upload_timeout);
  try {
    const response = await fetch(`https://${host}/${encodeURI(key)}`, {
      method: "PUT",
      headers: { Authorization: auth, "Content-Type": contentType },
      body,
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("COS upload failed: " + response.status);
  } catch (e) {
    if (e.name === "AbortError") throw new Error("COS upload timeout");
    throw e;
  } finally {
    clearTimeout(timeout);
  }
}

async function cosDeleteObject(env, key) {
  if (!key.startsWith(CONFIG.storage.prefix)) return false;
  const { secretId, secretKey, host } = cosConfig(env);
  const auth = await cosAuth("delete", "/" + key, host, secretId, secretKey, CONFIG.storage.signature_expiry);
  const res = await fetch(`https://${host}/${encodeURI(key)}?${auth}`, { method: "DELETE", headers: { "User-Agent": "outfit-worker" } });
  return res.ok;
}

/* ---------------- AI 试穿（阿里云 Aidge 电商经营助手 AiTryOn，同步接口） ---------------- */
/* Aidge 支持 14 个服装配饰品类且不传 ClothType 时自动识别，所以衣柜全品类都能试 */
const AIDGE_HOST = "https://aidge.cn-beijing.aliyuncs.com";
const AIDGE_VERSION = "2026-04-28";

function tryonSlotOf(category) {
  // 仅用于记录显示：上衣类/裤子/其他
  if (["打底", "毛衣", "外套", "内着"].includes(category)) return "top";
  if (category === "裤子") return "bottom";
  return "";
}

/* RFC3986 百分号编码（阿里云 POP 签名要求：~ ! 不编码） */
function popEncode(s) {
  return encodeURIComponent(String(s)).replace(
    /[!'()*]/g,
    c => "%" + c.charCodeAt(0).toString(16).toUpperCase()
  );
}

/* 组装一次 Aidge RPC 请求的认证参数。
   官方鉴权只有一种：RAM 用户 AccessKey 的 POP ACS1 HMAC-SHA1 签名（不支持 Bearer API Key） */
async function aidgeAuthParams(env, bizParams) {
  const biz = { ...bizParams };
  if (env.AIDGE_ACCESS_KEY_ID && env.AIDGE_ACCESS_KEY_SECRET) {
    // POP RPC 签名：公共参数 + 业务参数按 key 排序拼接，HMAC-SHA1(secret + "&")
    biz.Format = "JSON";
    biz.AccessKeyId = env.AIDGE_ACCESS_KEY_ID;
    biz.SignatureMethod = "HMAC-SHA1";
    biz.SignatureVersion = "1.0";
    biz.SignatureNonce = crypto.randomUUID().replace(/-/g, "");
    biz.Timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const canonical = Object.keys(biz).sort().map(k => popEncode(k) + "=" + popEncode(biz[k])).join("&");
    const toSign = "POST&%2F&" + popEncode(canonical);
    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(env.AIDGE_ACCESS_KEY_SECRET + "&"),
      { name: "HMAC", hash: "SHA-1" }, false, ["sign"]
    );
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(toSign));
    biz.Signature = btoa(String.fromCharCode(...new Uint8Array(sig)));
  }
  return biz;
}

/* Aidge 统一外呼：同步生图最长 55s；响应非 JSON / Success=false 都带上原文报错 */
async function aidgeCall(env, bizParams) {
  const params = await aidgeAuthParams(env, {
    Action: "AiTryOn", Version: AIDGE_VERSION,
    // RPC 公共参数两种认证都必带（Bearer 也不例外，缺了网关直接 MissingTimestamp）
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    SignatureNonce: crypto.randomUUID().replace(/-/g, ""),
    ...bizParams,
  });
  const headers = { "Content-Type": "application/x-www-form-urlencoded" };
  if (!(env.AIDGE_ACCESS_KEY_ID && env.AIDGE_ACCESS_KEY_SECRET)) {
    throw new Error("试穿服务未配置：请先在 outfit-worker 配置 RAM AccessKey（AIDGE_ACCESS_KEY_ID + AIDGE_ACCESS_KEY_SECRET）");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 55000);
  try {
    const res = await fetch(AIDGE_HOST + "/", {
      method: "POST",
      headers,
      body: new URLSearchParams(params).toString(),
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { /* 非 JSON 也带上原文报错 */ }
    if (!res.ok || !data) {
      const msg = (data && (data.Message || data.Code)) || text.slice(0, 200);
      throw new Error(`Aidge ${res.status}: ${msg}`);
    }
    if (data.Success === false) {
      throw new Error(`Aidge ${data.Code || ""}: ${data.Message || "调用失败"}`.slice(0, 300));
    }
    return data;
  } catch (e) {
    if (e.name === "AbortError") throw new Error("试穿生成超时（55s），稍后再试");
    throw e;
  } finally {
    clearTimeout(timeout);
  }
}

/* 调 AiTryOn：人像 + 服装图（COS 签名 URL），返回结果图临时 URL */
async function tryonGenerate(env, personUrl, garmentUrl) {
  const data = await aidgeCall(env, {
    ModelImageUrl: personUrl,
    ClothImageUrl: garmentUrl,
    Resolution: "1K",
    Mode: "lite", // lite 便宜够用；plus 更稳但更贵
    Quality: "high",
  });
  const d = (data && data.Data) || {};
  if (!d.ImageUrl) throw new Error("Aidge 未返回结果图：" + (data.Message || "").slice(0, 200));
  return { url: d.ImageUrl, width: d.ImageWidth || "", height: d.ImageHeight || "" };
}

/* 把 Aidge 给的临时结果图（带过期签名）拉下来转存 COS */
async function fetchImageBytes(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error("试穿结果图下载失败: " + res.status);
    const buf = new Uint8Array(await res.arrayBuffer());
    const contentType = res.headers.get("content-type") || "image/png";
    return { buf, contentType, ext: contentType.includes("jpeg") ? "jpg" : "png" };
  } catch (e) {
    if (e.name === "AbortError") throw new Error("试穿结果图下载超时");
    throw e;
  } finally {
    clearTimeout(timeout);
  }
}

/* ---------------- 记录（穿搭） ---------------- */
/* 一次 JOIN 取这批穿搭关联的单品，按 outfit 分组 */
async function loadGarmentsByOutfit(env, sql, rows) {
  const map = new Map();
  if (!rows.length) return map;
  const ids = rows.map(r => Number(r.id));
  const ogRows = await sql`SELECT og.outfit_id, og.slot,
      g.id AS gid, g.photo_key AS gphoto, g.category, g.name AS gname,
      g.color_name, g.color_hex, g.color_hsl, g.like_level
    FROM outfit_garments og JOIN garments g ON g.id = og.garment_id
    WHERE og.outfit_id = ANY(${ids}::bigint[])
    ORDER BY og.slot DESC`;
  for (const g of ogRows) {
    const key = String(g.outfit_id);
    const item = {
      id: g.gid,
      slot: g.slot || "",
      category: g.category || "",
      name: g.gname || "",
      color: { name: g.color_name, hex: g.color_hex, hsl: g.color_hsl },
      like_level: g.like_level,
    };
    if (g.gphoto) item.photo_url = await cosSignedUrl(env, g.gphoto);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

async function signRecords(env, sql, rows) {
  const garmentsByOutfit = await loadGarmentsByOutfit(env, sql, rows);
  return Promise.all(rows.map(async r => {
    const out = {
      id: r.id,
      created_at: r.created_at,
      top: { name: r.top_name, hex: r.top_hex, hsl: r.top_hsl },
      bottom: { name: r.bottom_name, hex: r.bottom_hex, hsl: r.bottom_hsl },
      boundary: r.boundary,
      score: r.score,
      grade: r.grade || "",
      sub: r.sub || "",
      comment: r.comment || "",
      top_bad: !!r.top_bad,
      bottom_bad: !!r.bottom_bad,
      top_like: !!r.top_like,
      bottom_like: !!r.bottom_like,
      garments: garmentsByOutfit.get(String(r.id)) || [],
    };
    if (r.photo_key) out.photo_url = await cosSignedUrl(env, r.photo_key);
    return out;
  }));
}

function todayStamp() {
  return new Date().toISOString().slice(0, 10).replace(/-/g, "");
}

/* 照片数据URL解析：{buf, contentType, ext} / {error} / null（没传） */
function parsePhoto(photo) {
  if (typeof photo !== "string" || !photo.startsWith("data:image/")) return null;
  const commaIdx = photo.indexOf(",");
  const meta = photo.slice(5, commaIdx); // image/jpeg;base64
  const b64 = photo.slice(commaIdx + 1);
  const buf = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  if (buf.byteLength > CONFIG.image.max_upload_bytes) {
    return { error: `照片太大：${(buf.byteLength / 1024 / 1024).toFixed(1)}MB 上限 8MB` };
  }
  const contentType = meta.includes("png") ? "image/png" : "image/jpeg";
  const ext = contentType === "image/png" ? "png" : "jpg";
  return { buf, contentType, ext };
}
async function storePhoto(env, parsed) {
  // 平铺存储：日期做文件名前缀，不按天建目录（outfit/20261109_1793...-ab3k2x.jpg）
  const key = `${CONFIG.storage.prefix}${todayStamp()}_${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${parsed.ext}`;
  await cosPut(env, key, parsed.buf, parsed.contentType);
  return key;
}

/* 标志位兼容：蛇形优先，驼峰兜底（小程序端发驼峰，老网页端发蛇形） */
const flagOf = (obj, snake, camel) => !!(obj && (obj[snake] !== undefined ? obj[snake] : obj[camel]));

/* 关联穿搭单品：{id} 关联已有；无 id 但带颜色则新建单品（老网页端容错） */
async function linkGarments(sql, outfitId, list) {
  if (!Array.isArray(list)) return;
  for (const g of list) {
    if (!g) continue;
    let gid = g.id ? Number(g.id) : 0;
    if (!gid && g.color) {
      const f = garmentFields(g);
      const ins = await sql`INSERT INTO garments
        (category, name, color_name, color_hex, color_hsl, like_level, location, note)
        VALUES (${f.category}, ${f.name}, ${f.color_name}, ${f.color_hex}, ${f.color_hsl},
                ${f.like_level}, ${f.location}, ${f.note}) RETURNING id`;
      gid = Number(ins[0].id);
    }
    if (!gid) continue;
    await sql`INSERT INTO outfit_garments (outfit_id, garment_id, slot)
      VALUES (${outfitId}, ${gid}, ${String(g.slot || "").slice(0, 8)}) ON CONFLICT DO NOTHING`;
  }
}

async function saveRecord(env, body) {
  const rec = body && body.record;
  const parsed = parsePhoto(body && body.photo);
  if (!parsed) {
    return json({ error: "photo 数据URL缺失或格式不对" }, 400);
  }
  if (parsed.error) return json({ error: parsed.error }, 413);
  const key = await storePhoto(env, parsed);

  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const t = (rec && rec.top) || {}, b = (rec && rec.bottom) || {};
  const rows = await sql`
    INSERT INTO outfits
      (photo_key, top_name, top_hex, top_hsl, bottom_name, bottom_hex, bottom_hsl,
       boundary, score, comment, top_bad, bottom_bad, top_like, bottom_like, grade, sub)
    VALUES
      (${key}, ${String(t.name || "")}, ${String(t.hex || "")}, ${String(t.hsl || "")},
       ${String(b.name || "")}, ${String(b.hex || "")}, ${String(b.hsl || "")},
       ${Number(rec && rec.boundary) || 0.52},
       ${Math.max(0, Math.min(100, Math.round(Number(rec && rec.score) || 0)))},
       ${String((rec && rec.comment) || "")},
       ${flagOf(rec, "top_bad", "topBad")}, ${flagOf(rec, "bottom_bad", "bottomBad")},
       ${flagOf(rec, "top_like", "topLike")}, ${flagOf(rec, "bottom_like", "bottomLike")},
       ${String((rec && rec.grade) || "").slice(0, 16)}, ${String((rec && rec.sub) || "").slice(0, 200)})
    RETURNING id, created_at`;
  await linkGarments(sql, rows[0].id, rec && rec.garments);
  const photoUrl = await cosSignedUrl(env, key);
  return json({ ok: true, id: rows[0].id, created_at: rows[0].created_at, photo_key: key, photo_url: photoUrl });
}

/* 编辑历史记录：评分/点评/雷点，可选换照片+改单品组成（传了就传 COS 新key、删旧图） */
async function updateRecord(env, id, body) {
  const rec = body || {};
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const rows = await sql`SELECT id, photo_key FROM outfits WHERE id = ${id}`;
  if (!rows.length) return json({ error: "记录不存在" }, 404);

  const parsed = parsePhoto(rec.photo);
  if (parsed && parsed.error) return json({ error: parsed.error }, 413);
  let photoKey = rows[0].photo_key;
  if (parsed) {
    const newKey = await storePhoto(env, parsed);
    await cosDeleteObject(env, photoKey); // 删旧照片，失败不阻塞编辑
    photoKey = newKey;
  }

  await sql`
    UPDATE outfits SET
      score = ${Math.max(0, Math.min(100, Math.round(Number(rec.score) || 0)))},
      comment = ${String(rec.comment || "")},
      top_bad = ${flagOf(rec, "top_bad", "topBad")},
      bottom_bad = ${flagOf(rec, "bottom_bad", "bottomBad")},
      top_like = ${flagOf(rec, "top_like", "topLike")},
      bottom_like = ${flagOf(rec, "bottom_like", "bottomLike")},
      photo_key = ${photoKey}
    WHERE id = ${id}`;
  // 只有显式传 garments 才替换组成，否则保留原关联
  if (Array.isArray(rec.garments)) {
    await sql`DELETE FROM outfit_garments WHERE outfit_id = ${id}`;
    await linkGarments(sql, id, rec.garments);
  }
  const photoUrl = photoKey ? await cosSignedUrl(env, photoKey) : "";
  return json({ ok: true, id, photo_url: photoUrl });
}

async function listRecords(env, url) {
  const limit = Math.min(Number(url.searchParams.get("limit")) || CONFIG.records.default_page_size, CONFIG.records.max_page_size);
  const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
  const garmentId = url.searchParams.get("garment_id");
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  // 带 garment_id 时只看这件单品参与过的穿搭
  const rows = garmentId
    ? await sql`SELECT o.* FROM outfits o
        JOIN outfit_garments og ON og.outfit_id = o.id AND og.garment_id = ${garmentId}
        ORDER BY o.created_at DESC, o.id DESC LIMIT ${limit} OFFSET ${offset}`
    : await sql`SELECT * FROM outfits ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`;
  const records = await signRecords(env, sql, rows);
  return json({ records, has_more: rows.length === limit });
}

async function deleteRecord(env, id) {
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const rows = await sql`SELECT photo_key FROM outfits WHERE id = ${id}`;
  if (!rows.length) return json({ error: "记录不存在" }, 404);
  let photo_deleted = false;
  if (rows[0].photo_key) photo_deleted = await cosDeleteObject(env, rows[0].photo_key);
  await sql`DELETE FROM outfits WHERE id = ${id}`;
  return json({ ok: true, photo_deleted });
}

/* ---------------- 统计仪表盘（连穿/月度/均分/单品榜） ---------------- */
async function getStats(env) {
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);

  const totals = await sql`SELECT COUNT(*)::int AS total,
    COALESCE(AVG(score), 0)::float AS avg_score,
    COALESCE(MAX(score), 0)::int AS best,
    COUNT(*) FILTER (WHERE created_at >= date_trunc('month', now()))::int AS this_month,
    COUNT(*) FILTER (WHERE top_bad)::int AS bad_top,
    COUNT(*) FILTER (WHERE bottom_bad)::int AS bad_bottom
    FROM outfits`;

  // 连穿天数按北京时间算：返回 YYYY-MM-DD 字符串由前端回数
  const days = await sql`SELECT to_char((created_at AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS d
    FROM outfits WHERE created_at >= now() - interval '120 days'
    GROUP BY 1 ORDER BY 1 DESC LIMIT 120`;

  const trend = await sql`SELECT
    COALESCE(AVG(score) FILTER (WHERE created_at >= now() - interval '7 days'), 0)::float AS recent,
    COALESCE(AVG(score) FILTER (WHERE created_at >= now() - interval '30 days' AND created_at < now() - interval '7 days'), 0)::float AS prior
    FROM outfits`;

  // 分数趋势迷你图：最近 20 次打卡的分数（时间正序，前端画条形）
  const recentScores = await sql`SELECT score,
    to_char((created_at AT TIME ZONE 'Asia/Shanghai')::date, 'MM-DD') AS d
    FROM outfits ORDER BY created_at DESC LIMIT 20`;
  recentScores.reverse();

  // 本月月报：均分 + 最高分一套（一套一行的 DISTINCT ON 取当月最佳）
  const monthBest = await sql`SELECT score, comment,
    to_char((created_at AT TIME ZONE 'Asia/Shanghai')::date, 'MM-DD') AS d
    FROM outfits
    WHERE created_at >= date_trunc('month', now())
    ORDER BY score DESC, created_at ASC LIMIT 1`;
  const monthAgg = await sql`SELECT COALESCE(AVG(score), 0)::float AS m_avg,
    COUNT(DISTINCT (created_at AT TIME ZONE 'Asia/Shanghai')::date)::int AS m_days
    FROM outfits WHERE created_at >= date_trunc('month', now())`;
  // 本月打卡过的日期（北京时间），前端画打卡月历
  const monthDays = await sql`SELECT to_char((created_at AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS d
    FROM outfits WHERE created_at >= date_trunc('month', now()) GROUP BY 1`;

  // 年度报告（Spotify Wrapped 式）：按北京时间本年 1 月 1 日起（常量表达式直接内联，无注入面）
  const yearAgg = await sql`SELECT COUNT(*)::int AS y_total,
    COALESCE(AVG(score), 0)::float AS y_avg FROM outfits
    WHERE created_at >= date_trunc('year', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'`;
  const yearBest = await sql`SELECT score, comment,
    to_char((created_at AT TIME ZONE 'Asia/Shanghai')::date, 'MM-DD') AS d
    FROM outfits
    WHERE created_at >= date_trunc('year', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'
    ORDER BY score DESC, created_at ASC LIMIT 1`;
  // 年度最常穿 + 雷点王：都限定在本年穿搭范围内
  const yearTop = await sql`SELECT g.id, g.name, g.category, g.color_name, g.color_hex,
    COUNT(*)::int AS wear_count, COALESCE(AVG(o.score), 0)::float AS avg_score
    FROM outfit_garments og
    JOIN garments g ON g.id = og.garment_id
    JOIN outfits o ON o.id = og.outfit_id
    WHERE o.created_at >= date_trunc('year', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'
    GROUP BY g.id ORDER BY wear_count DESC, avg_score DESC LIMIT 1`;
  const yearBad = await sql`SELECT g.id, g.name, g.category, g.color_name, g.color_hex,
    COUNT(*)::int AS bad_n
    FROM outfits o
    JOIN outfit_garments og ON og.outfit_id = o.id
    JOIN garments g ON g.id = og.garment_id
    WHERE o.created_at >= date_trunc('year', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'
      AND ((og.slot = 'top' AND o.top_bad) OR (og.slot = 'bottom' AND o.bottom_bad))
    GROUP BY g.id ORDER BY bad_n DESC LIMIT 1`;

  // 最常穿：穿着次数 + 该单品参与穿搭的平均分
  const top = await sql`SELECT g.id, g.name, g.category, g.color_name, g.color_hex,
    COUNT(og.outfit_id)::int AS wear_count, COALESCE(AVG(o.score), 0)::float AS avg_score
    FROM outfit_garments og
    JOIN garments g ON g.id = og.garment_id
    JOIN outfits o ON o.id = og.outfit_id
    GROUP BY g.id
    ORDER BY wear_count DESC, avg_score DESC
    LIMIT 6`;

  // 冷落榜：穿得最少、加入最早优先
  const idle = await sql`SELECT g.id, g.name, g.category, g.color_name, g.color_hex,
    COUNT(og.outfit_id)::int AS wear_count, g.created_at
    FROM garments g
    LEFT JOIN outfit_garments og ON og.garment_id = g.id
    GROUP BY g.id
    ORDER BY COUNT(og.outfit_id) ASC, g.created_at ASC
    LIMIT 6`;

  // 颜色榜：哪种颜色穿出的均分最高（至少参与 2 次才算，避免孤例）
  const colors = await sql`SELECT g.color_name AS name, MAX(g.color_hex) AS hex,
    COUNT(*)::int AS n, COALESCE(AVG(o.score), 0)::float AS avg_score
    FROM outfit_garments og
    JOIN garments g ON g.id = og.garment_id
    JOIN outfits o ON o.id = og.outfit_id
    WHERE g.color_name <> ''
    GROUP BY g.color_name
    HAVING COUNT(*) >= 2
    ORDER BY avg_score DESC, n DESC
    LIMIT 5`;

  // 雷点单品：被标记雷位的上衣/裤子排行，定位具体踩雷件
  const badRank = await sql`SELECT g.id, g.name, g.category, g.color_name, g.color_hex,
    COUNT(*)::int AS bad_n
    FROM outfits o
    JOIN outfit_garments og ON og.outfit_id = o.id
    JOIN garments g ON g.id = og.garment_id
    WHERE (og.slot = 'top' AND o.top_bad) OR (og.slot = 'bottom' AND o.bottom_bad)
    GROUP BY g.id
    ORDER BY bad_n DESC
    LIMIT 6`;

  // 连穿：从今天往回数，今天没打就从昨天起算
  const daySet = new Set(days.map(r => r.d));
  const keyOf = (dt) => {
    const t = new Date(dt.getTime() + 8 * 3600 * 1000);
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
  };
  let streak = 0;
  let cursor = new Date();
  if (!daySet.has(keyOf(cursor))) cursor = new Date(Date.now() - 86400 * 1000);
  while (daySet.has(keyOf(cursor))) { streak += 1; cursor = new Date(cursor.getTime() - 86400 * 1000); }

  const t = totals[0] || {};
  const tr = trend[0] || {};
  const mapBrief = (r) => ({
    id: r.id,
    name: r.name || r.color_name || "未命名",
    category: r.category || "",
    color_hex: r.color_hex || "#808080",
    wear_count: Number(r.wear_count || 0),
    avg_score: r.avg_score != null ? Math.round(r.avg_score) : null,
    idle_days: r.created_at ? Math.max(0, Math.floor((Date.now() - new Date(r.created_at).getTime()) / 86400000)) : null,
  });
  return json({
    total: Number(t.total || 0),
    this_month: Number(t.this_month || 0),
    bad_top: Number(t.bad_top || 0),
    bad_bottom: Number(t.bad_bottom || 0),
    avg_score: Math.round(Number(t.avg_score || 0)),
    best_score: Number(t.best || 0),
    streak,
    recent_avg: Math.round(Number(tr.recent || 0)),
    prior_avg: Math.round(Number(tr.prior || 0)),
    // 最近 20 次打卡分数（旧→新），历史页画迷你趋势条
    recent_scores: recentScores.map(r => ({ d: r.d, score: Number(r.score) })),
    month_avg: Math.round(Number((monthAgg[0] || {}).m_avg || 0)),
    month_days: Number((monthAgg[0] || {}).m_days || 0),
    month_best: monthBest[0] ? { score: Number(monthBest[0].score), date: monthBest[0].d, comment: monthBest[0].comment || "" } : null,
    month_days_list: monthDays.map(r => r.d),
    // 年度报告：总数/均分/最高一套/最常穿单品/雷点王（北京时间算年份）
    yearly: {
      year: new Date(Date.now() + 8 * 3600 * 1000).getUTCFullYear(),
      total: Number((yearAgg[0] || {}).y_total || 0),
      avg_score: Math.round(Number((yearAgg[0] || {}).y_avg || 0)),
      best: yearBest[0] ? { score: Number(yearBest[0].score), date: yearBest[0].d, comment: yearBest[0].comment || "" } : null,
      top_garment: yearTop[0] ? {
        id: yearTop[0].id,
        name: yearTop[0].name || yearTop[0].color_name || "未命名",
        category: yearTop[0].category || "",
        color_hex: yearTop[0].color_hex || "#808080",
        wear_count: Number(yearTop[0].wear_count || 0),
      } : null,
      bad_king: yearBad[0] ? {
        id: yearBad[0].id,
        name: yearBad[0].name || yearBad[0].color_name || "未命名",
        category: yearBad[0].category || "",
        color_hex: yearBad[0].color_hex || "#808080",
        bad_n: Number(yearBad[0].bad_n || 0),
      } : null,
    },
    top: top.map(mapBrief),
    idle: idle.map(mapBrief),
    bad: badRank.map(r => ({
      id: r.id,
      name: r.name || r.color_name || "未命名",
      category: r.category || "",
      color_hex: r.color_hex || "#808080",
      bad_n: Number(r.bad_n || 0),
    })),
    colors: colors.map(r => ({ name: r.name, hex: r.hex || "#808080", n: Number(r.n), avg_score: Math.round(Number(r.avg_score || 0)) })),
  });
}

/* ---------------- 灵感收藏（喜欢的别人穿搭图） ---------------- */
async function signInspirations(env, rows) {
  return Promise.all(rows.map(async r => {
    const out = { id: r.id, created_at: r.created_at, note: r.note || "" };
    if (r.photo_key) out.photo_url = await cosSignedUrl(env, r.photo_key);
    return out;
  }));
}

async function listInspirations(env, url) {
  const limit = Math.min(Number(url.searchParams.get("limit")) || CONFIG.records.default_page_size, CONFIG.records.max_page_size);
  const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const rows = await sql`SELECT * FROM outfit_inspirations ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`;
  const inspirations = await signInspirations(env, rows);
  return json({ inspirations, has_more: rows.length === limit });
}

async function saveInspiration(env, body) {
  const parsed = parsePhoto(body && body.photo);
  if (!parsed) return json({ error: "photo 数据URL缺失或格式不对" }, 400);
  if (parsed.error) return json({ error: parsed.error }, 413);
  const key = await storePhoto(env, parsed);
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const rows = await sql`
    INSERT INTO outfit_inspirations (photo_key, note)
    VALUES (${key}, ${String((body && body.note) || "").slice(0, 200)})
    RETURNING id, created_at`;
  const photoUrl = await cosSignedUrl(env, key);
  return json({ ok: true, id: rows[0].id, created_at: rows[0].created_at, photo_key: key, photo_url: photoUrl });
}

async function deleteInspiration(env, id) {
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const rows = await sql`SELECT photo_key FROM outfit_inspirations WHERE id = ${id}`;
  if (!rows.length) return json({ error: "收藏不存在" }, 404);
  let photo_deleted = false;
  if (rows[0].photo_key) photo_deleted = await cosDeleteObject(env, rows[0].photo_key);
  await sql`DELETE FROM outfit_inspirations WHERE id = ${id}`;
  return json({ ok: true, photo_deleted });
}

/* ---------------- 服装表（单品库：自己衣服的照片：分类/识色/喜欢档/位置/评价） ---------------- */
const clampLike = (v) => Math.max(0, Math.min(2, Math.round(Number(v) || 0)));
const CATEGORIES = ["打底", "毛衣", "外套", "裤子", "鞋子", "袜子", "内着", "配饰"];

function garmentFields(it) {
  const c = (it && it.color) || {};
  return {
    category: CATEGORIES.includes(it && it.category) ? it.category : "打底",
    name: String((it && it.name) || "").slice(0, 64),
    color_name: String(c.name || ""),
    color_hex: String(c.hex || ""),
    color_hsl: String(c.hsl || ""),
    like_level: clampLike(it && it.likeLevel),
    location: String((it && it.location) || "").slice(0, 64),
    note: String((it && it.note) || "").slice(0, 200),
  };
}

async function signItems(env, rows) {
  return Promise.all(rows.map(async r => {
    const out = {
      id: r.id,
      created_at: r.created_at,
      category: r.category || "",
      name: r.name || "",
      color: { name: r.color_name, hex: r.color_hex, hsl: r.color_hsl },
      like_level: r.like_level,
      location: r.location || "",
      note: r.note || "",
      wear_count: Number(r.wear_count || 0),
      bad_n: Number(r.bad_n || 0),
    };
    if (r.last_worn_at) out.last_worn_at = r.last_worn_at;
    if (r.photo_key) out.photo_url = await cosSignedUrl(env, r.photo_key);
    return out;
  }));
}

async function listItems(env, url) {
  const limit = Math.min(Number(url.searchParams.get("limit")) || CONFIG.records.default_page_size, CONFIG.records.max_page_size);
  const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const rows = await sql`SELECT g.*, COUNT(og.outfit_id)::int AS wear_count,
    (SELECT MAX(o.created_at) FROM outfit_garments og2 JOIN outfits o ON o.id = og2.outfit_id
      WHERE og2.garment_id = g.id) AS last_worn_at,
    (SELECT COUNT(*) FROM outfit_garments og3 JOIN outfits o3 ON o3.id = og3.outfit_id
      WHERE og3.garment_id = g.id AND ((og3.slot = 'top' AND o3.top_bad) OR (og3.slot = 'bottom' AND o3.bottom_bad))) AS bad_n
    FROM garments g LEFT JOIN outfit_garments og ON og.garment_id = g.id
    GROUP BY g.id
    ORDER BY g.like_level DESC, g.created_at DESC, g.id DESC
    LIMIT ${limit} OFFSET ${offset}`;
  const items = await signItems(env, rows);
  return json({ items, has_more: rows.length === limit });
}

async function saveItem(env, body) {
  const parsed = parsePhoto(body && body.photo);
  if (!parsed) return json({ error: "photo 数据URL缺失或格式不对" }, 400);
  if (parsed.error) return json({ error: parsed.error }, 413);
  const key = await storePhoto(env, parsed);
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const f = garmentFields(body && body.item);
  const rows = await sql`
    INSERT INTO garments (photo_key, category, name, color_name, color_hex, color_hsl, like_level, location, note)
    VALUES (${key}, ${f.category}, ${f.name}, ${f.color_name}, ${f.color_hex}, ${f.color_hsl},
            ${f.like_level}, ${f.location}, ${f.note})
    RETURNING id, created_at`;
  const photoUrl = await cosSignedUrl(env, key);
  return json({ ok: true, id: rows[0].id, created_at: rows[0].created_at, photo_key: key, photo_url: photoUrl });
}

/* 编辑单品：分类/名称/喜欢档/位置/评价/颜色，可选换照片（传了就传 COS 新key、删旧图） */
async function updateItem(env, id, body) {
  const it = body || {};
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const rows = await sql`SELECT id, photo_key FROM garments WHERE id = ${id}`;
  if (!rows.length) return json({ error: "衣服不存在" }, 404);

  const parsed = parsePhoto(it.photo);
  if (parsed && parsed.error) return json({ error: parsed.error }, 413);
  let photoKey = rows[0].photo_key;
  if (parsed) {
    const newKey = await storePhoto(env, parsed);
    await cosDeleteObject(env, photoKey); // 删旧照片，失败不阻塞编辑
    photoKey = newKey;
  }

  const f = garmentFields(it);
  await sql`
    UPDATE garments SET
      category = ${f.category},
      name = ${f.name},
      color_name = ${f.color_name},
      color_hex = ${f.color_hex},
      color_hsl = ${f.color_hsl},
      like_level = ${f.like_level},
      location = ${f.location},
      note = ${f.note},
      photo_key = ${photoKey}
    WHERE id = ${id}`;
  const photoUrl = photoKey ? await cosSignedUrl(env, photoKey) : "";
  return json({ ok: true, id, photo_url: photoUrl });
}

async function deleteItem(env, id) {
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const rows = await sql`SELECT photo_key FROM garments WHERE id = ${id}`;
  if (!rows.length) return json({ error: "衣服不存在" }, 404);
  let photo_deleted = false;
  if (rows[0].photo_key) photo_deleted = await cosDeleteObject(env, rows[0].photo_key);
  await sql`DELETE FROM garments WHERE id = ${id}`;
  return json({ ok: true, photo_deleted });
}

/* ---------------- 试穿 handlers ---------------- */
/* 发起试穿（同步）：人像可选（缺省复用 outfit_meta 默认身材照）→ 先落 processing 行 →
   Aidge 同步生图（最长约 55s）→ 结果图转存 COS → 更新 done/failed，一次请求返回 photo_url */
async function tryonCreate(env, body) {
  const garmentId = Number(body && body.garment_id);
  if (!Number.isInteger(garmentId) || garmentId <= 0) return json({ error: "非法 garment_id" }, 400);
  const parsed = parsePhoto(body && body.person_photo);
  if (parsed && parsed.error) return json({ error: parsed.error }, 413);

  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const gRows = await sql`SELECT id, name, category, photo_key FROM garments WHERE id = ${garmentId}`;
  if (!gRows.length) return json({ error: "衣服不存在" }, 404);
  const g = gRows[0];
  // Aidge 支持上装/外套/下装/连衣裙/袜子/鞋/帽/包等 14 品类且自动识别，无照片才拒绝
  if (!g.photo_key) return json({ error: "这件单品还没有照片，先去仓库拍一张" }, 400);

  let personKey;
  if (parsed) {
    // 传了新人像：存 COS 并顺手记为默认身材照，下次试穿可免传
    personKey = await storePhoto(env, parsed);
    await sql`INSERT INTO outfit_meta (k, v) VALUES ('person_photo_key', ${personKey})
      ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
  } else {
    const meta = await sql`SELECT v FROM outfit_meta WHERE k = 'person_photo_key'`;
    personKey = (meta.length && meta[0].v) || "";
    if (!personKey) return json({ error: "还没设默认身材照，先去试衣间拍一张" }, 400);
  }

  const rows = await sql`INSERT INTO outfit_tryons (garment_id, garment_name, garment_slot, person_key, status)
    VALUES (${garmentId}, ${g.name || g.category}, ${tryonSlotOf(g.category)}, ${personKey}, 'processing')
    RETURNING id, created_at`;
  const id = rows[0].id;

  try {
    const personUrl = await cosSignedUrl(env, personKey);
    const garmentUrl = await cosSignedUrl(env, g.photo_key);
    const gen = await tryonGenerate(env, personUrl, garmentUrl);
    const img = await fetchImageBytes(gen.url);
    const key = await storePhoto(env, img);
    await sql`UPDATE outfit_tryons SET status = 'done', result_key = ${key}, error = '' WHERE id = ${id}`;
    return json({
      ok: true, id, created_at: rows[0].created_at, status: "done",
      photo_url: await cosSignedUrl(env, key),
      width: gen.width, height: gen.height,
    });
  } catch (e) {
    const msg = String((e && e.message) || "试穿生成失败").slice(0, 500);
    console.error("[tryon-create]", id, msg);
    await sql`UPDATE outfit_tryons SET status = 'failed', error = ${msg} WHERE id = ${id}`.catch(() => {});
    return json({ error: msg, id, status: "failed" }, 502);
  }
}

/* 查单个试穿：同步模式下无外部任务可轮询，直接透传行状态 */
async function tryonGet(env, id) {
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const rows = await sql`SELECT * FROM outfit_tryons WHERE id = ${id}`;
  if (!rows.length) return json({ error: "试穿记录不存在" }, 404);
  const r = rows[0];
  const out = {
    id: r.id,
    created_at: r.created_at,
    status: r.status,
    garment_id: r.garment_id,
    garment_name: r.garment_name,
    garment_slot: r.garment_slot,
    error: r.error || "",
  };
  if (r.result_key) out.photo_url = await cosSignedUrl(env, r.result_key);
  return json(out);
}

async function listTryons(env, url) {
  const limit = Math.min(Number(url.searchParams.get("limit")) || 30, 50);
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const rows = await sql`SELECT id, created_at, garment_id, garment_name, garment_slot, result_key, status, error
    FROM outfit_tryons ORDER BY created_at DESC, id DESC LIMIT ${limit}`;
  const items = await Promise.all(rows.map(async r => {
    const out = {
      id: r.id,
      created_at: r.created_at,
      status: r.status,
      garment_id: r.garment_id,
      garment_name: r.garment_name,
      garment_slot: r.garment_slot,
      error: r.error || "",
    };
    if (r.result_key) out.photo_url = await cosSignedUrl(env, r.result_key);
    return out;
  }));
  return json({ items });
}

async function personGet(env) {
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const rows = await sql`SELECT v FROM outfit_meta WHERE k = 'person_photo_key'`;
  if (!rows.length || !rows[0].v) return json({ photo_url: null });
  return json({ photo_url: await cosSignedUrl(env, rows[0].v) });
}

/* 换默认身材照。旧图不删：历史试穿行的 person_key 可能还引用它 */
async function personPut(env, body) {
  const parsed = parsePhoto(body && body.photo);
  if (!parsed) return json({ error: "photo 数据URL缺失或格式不对" }, 400);
  if (parsed.error) return json({ error: parsed.error }, 413);
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  const key = await storePhoto(env, parsed);
  await sql`INSERT INTO outfit_meta (k, v) VALUES ('person_photo_key', ${key})
    ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
  return json({ ok: true, photo_url: await cosSignedUrl(env, key) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    try {
      if (path === "/api/health") return json({ ok: true, ts: Date.now() });
      // 穿搭：/api/records 为老路径别名
      if ((path === "/api/records" || path === "/api/outfits") && request.method === "GET") return await listRecords(env, url);
      if ((path === "/api/records" || path === "/api/outfits") && request.method === "POST") return await saveRecord(env, await request.json());
      if (request.method === "PUT" && (path.startsWith("/api/records/") || path.startsWith("/api/outfits/"))) {
        const id = Number(path.slice(path.lastIndexOf("/") + 1));
        if (!Number.isInteger(id) || id <= 0) return json({ error: "非法 id" }, 400);
        return await updateRecord(env, id, await request.json());
      }
      if (request.method === "DELETE" && (path.startsWith("/api/records/") || path.startsWith("/api/outfits/"))) {
        const id = Number(path.slice(path.lastIndexOf("/") + 1));
        if (!Number.isInteger(id) || id <= 0) return json({ error: "非法 id" }, 400);
        return await deleteRecord(env, id);
      }
      if (path === "/api/stats" && request.method === "GET") return await getStats(env);
      if (path === "/api/inspirations" && request.method === "GET") return await listInspirations(env, url);
      if (path === "/api/inspirations" && request.method === "POST") return await saveInspiration(env, await request.json());
      if (path.startsWith("/api/inspirations/") && request.method === "DELETE") {
        const id = Number(path.slice("/api/inspirations/".length));
        if (!Number.isInteger(id) || id <= 0) return json({ error: "非法 id" }, 400);
        return await deleteInspiration(env, id);
      }
      // 单品：/api/items 为老路径别名
      if ((path === "/api/items" || path === "/api/garments") && request.method === "GET") return await listItems(env, url);
      if ((path === "/api/items" || path === "/api/garments") && request.method === "POST") return await saveItem(env, await request.json());
      if (request.method === "PUT" && (path.startsWith("/api/items/") || path.startsWith("/api/garments/"))) {
        const id = Number(path.slice(path.lastIndexOf("/") + 1));
        if (!Number.isInteger(id) || id <= 0) return json({ error: "非法 id" }, 400);
        return await updateItem(env, id, await request.json());
      }
      if (request.method === "DELETE" && (path.startsWith("/api/items/") || path.startsWith("/api/garments/"))) {
        const id = Number(path.slice(path.lastIndexOf("/") + 1));
        if (!Number.isInteger(id) || id <= 0) return json({ error: "非法 id" }, 400);
        return await deleteItem(env, id);
      }
      // AI 试穿
      if (path === "/api/tryons/person" && request.method === "GET") return await personGet(env);
      if (path === "/api/tryons/person" && request.method === "PUT") return await personPut(env, await request.json());
      if (path === "/api/tryons" && request.method === "GET") return await listTryons(env, url);
      if (path === "/api/tryons" && request.method === "POST") return await tryonCreate(env, await request.json());
      if (path.startsWith("/api/tryons/") && request.method === "GET") {
        const id = Number(path.slice("/api/tryons/".length));
        if (!Number.isInteger(id) || id <= 0) return json({ error: "非法 id" }, 400);
        return await tryonGet(env, id);
      }
      return json({ error: "not found" }, 404);
    } catch (error) {
      console.error("[outfit-worker]", path, error && error.message);
      return json({ error: error && error.message || "internal error" }, 500);
    }
  },
};
