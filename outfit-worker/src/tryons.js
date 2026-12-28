import { database } from "./database.js";
import { json, pagination } from "./http.js";
import { cosSignedUrl, parsePhoto, storePhoto } from "./photos.js";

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

/* ---------------- 试穿 handlers ---------------- */
/* 发起试穿（同步）：使用指定穿搭、上传的人像或默认身材照 → 先落 processing 行 →
   Aidge 同步生图（最长约 55s）→ 结果图转存 COS → 更新 done/failed，一次请求返回 photo_url */
async function tryonCreate(env, body) {
  const garmentId = String((body && body.garment_id) || "");
  if (!/^[1-9]\d{0,17}$/.test(garmentId)) return json({ error: "非法 garment_id" }, 400);
  const parsed = parsePhoto(body && body.person_photo);
  if (parsed && parsed.error) return json({ error: parsed.error }, parsed.status || 413);
  const fromHistory = "person_record_id" in body || "person_photo_path" in body;
  if (fromHistory && (parsed || typeof body.person_record_id !== "string" || !/^[1-9]\d{0,17}$/.test(body.person_record_id) ||
      typeof body.person_photo_path !== "string" || !body.person_photo_path)) {
    return json({ error: "请选择一张穿搭历史照片" }, 400);
  }

  const sql = await database(env);
  const gRows = await sql`SELECT id, name, category, photo_key FROM garments WHERE id = ${garmentId}`;
  if (!gRows.length) return json({ error: "衣服不存在" }, 404);
  const g = gRows[0];
  // Aidge 支持上装/外套/下装/连衣裙/袜子/鞋/帽/包等 14 品类且自动识别，无照片才拒绝
  if (!g.photo_key) return json({ error: "这件单品还没有照片，先去仓库拍一张" }, 400);

  let personKey;
  if (fromHistory) {
    // 仅使用数据库中的对象。核对预览路径，防止换图或删除后误用另一张照片。
    const [record] = await sql`SELECT photo_key FROM outfits WHERE id = ${body.person_record_id}`;
    if (!record?.photo_key || "/" + record.photo_key !== body.person_photo_path) {
      return json({ error: "这张穿搭照已删除或更换，请重新选择" }, 409);
    }
    personKey = record.photo_key;
  } else if (parsed) {
    // 传了新人像：存 COS 并顺手记为默认身材照，下次试穿可免传
    personKey = await storePhoto(env, parsed);
    await sql`INSERT INTO outfit_meta (k, v) VALUES ('person_photo_key', ${personKey})
      ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
  } else {
    const meta = await sql`SELECT v FROM outfit_meta WHERE k = 'person_photo_key'`;
    personKey = (meta.length && meta[0].v) || "";
    if (!personKey) return json({ error: "请选择历史穿搭照或添加身材照" }, 400);
    if (body.default_photo_path != null && body.default_photo_path !== "/" + personKey) {
      return json({ error: "默认身材照已更换，请重新确认" }, 409);
    }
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
  const sql = await database(env);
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
  const { limit } = pagination(url, 50);
  const sql = await database(env);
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

async function personGet(env, url) {
  const sql = await database(env);
  const { limit, offset } = pagination(url);
  const [[person], rows] = await sql.transaction([
    sql`SELECT v FROM outfit_meta WHERE k = 'person_photo_key'`,
    sql`SELECT id, created_at, photo_key FROM outfits WHERE photo_key <> ''
        ORDER BY created_at DESC, id DESC LIMIT ${limit + 1} OFFSET ${offset}`,
  ]);
  const records = await Promise.all(rows.slice(0, limit).map(async r => ({
    id: r.id, created_at: r.created_at, photo_url: await cosSignedUrl(env, r.photo_key),
  })));
  return json({
    photo_url: person?.v ? await cosSignedUrl(env, person.v) : null,
    records, has_more: rows.length > limit,
  });
}

/* 换默认身材照。旧图不删：历史试穿行的 person_key 可能还引用它 */
async function personPut(env, body) {
  const parsed = parsePhoto(body && body.photo);
  if (!parsed) return json({ error: "photo 数据URL缺失或格式不对" }, 400);
  if (parsed.error) return json({ error: parsed.error }, parsed.status || 413);
  const sql = await database(env);
  const key = await storePhoto(env, parsed);
  await sql`INSERT INTO outfit_meta (k, v) VALUES ('person_photo_key', ${key})
    ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
  return json({ ok: true, photo_url: await cosSignedUrl(env, key) });
}

export { listTryons, tryonGet, tryonCreate, personGet, personPut };
