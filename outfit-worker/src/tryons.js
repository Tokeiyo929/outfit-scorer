import { database } from "./database.js";
import { json, pagination } from "./http.js";
import { cosDeleteObject, cosSignedUrl, parsePhoto, storePhoto } from "./photos.js";

/* ---------------- AI 试穿（阿里云 Aidge 电商经营助手 AiTryOn，同步接口） ---------------- */
const AIDGE_HOST = "https://aidge.cn-beijing.aliyuncs.com";
const AIDGE_VERSION = "2026-04-28";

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

// DownstreamUnavailable 也可能来自服装识别失败，不能据此自动重试付费请求。
function tryonMessage(message) {
  if (/primary_item_index|must identify an eligible item/i.test(message)) {
    return "未能从灵感图中识别出可试穿的服装。请选择衣服清晰、无遮挡的单人穿搭照，截图请先裁掉工具栏和多余背景。";
  }
  if (/DownstreamUnavailable|service temporarily unavailable/i.test(message)) {
    return "试穿服务暂时不可用，请稍后再试。";
  }
  return message;
}

/* Aidge 同步生成，每次确认只提交一次。 */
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
    try { data = JSON.parse(text); } catch { /* 网关可能返回非 JSON 响应 */ }
    if (!res.ok || !data || data.Success === false || !data.Data?.ImageUrl) {
      console.error("[aidge]", res.status, data?.Code, data?.RequestId);
      const code = data?.Code || (res.status >= 500 ? "DownstreamUnavailable" : res.status);
      const message = tryonMessage(`Aidge ${code}: ${data?.Message || "未返回试穿图片"}`);
      throw new Error(message.replace(/https?:\/\/\S+/gi, "[图片地址]").slice(0, 300));
    }
    return data;
  } catch (e) {
    if (e.name === "AbortError") throw new Error("试穿生成超时（55s），稍后再试");
    throw e;
  } finally {
    clearTimeout(timeout);
  }
}

/* 不指定 ClothType，让 Aidge 根据灵感图识别服装类别。 */
async function tryonGenerate(env, personUrl, inspirationUrl) {
  const data = await aidgeCall(env, {
    ModelImageUrl: personUrl,
    ClothImageUrl: inspirationUrl,
    Resolution: "1K",
  });
  const d = data.Data;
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
function hasPhotoHeader(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  // PNG 的第一个块必须是长度为 13 的 IHDR，仅检查文件签名会放过损坏的默认照。
  const png = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];
  return bytes.length >= 33 && png.every((byte, index) => bytes[index] === byte);
}

async function defaultPhotoUrl(env, key) {
  if (!key) return null;
  const url = await cosSignedUrl(env, key);
  try {
    const response = await fetch(url, { headers: { Range: "bytes=0-32" }, signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    return hasPhotoHeader(new Uint8Array(await response.arrayBuffer())) ? url : null;
  } catch {
    return null;
  }
}

/* 发起试穿（同步）：使用指定穿搭、上传的人像或默认身材照 → 先落 processing 行 →
   Aidge 同步生图（最长约 55s）→ 结果图转存 COS → 更新 done/failed，一次请求返回 photo_url */
async function tryonCreate(env, body) {
  const ideaId = body?.inspiration_id;
  if (typeof ideaId !== "string" || !/^[1-9]\d{0,17}$/.test(ideaId) ||
      typeof body.inspiration_photo_path !== "string" || !body.inspiration_photo_path || "garment_id" in body) {
    return json({ error: "请选择要试穿的灵感图" }, 400);
  }
  const parsed = parsePhoto(body && body.person_photo);
  if (parsed && parsed.error) return json({ error: parsed.error }, parsed.status || 413);
  if (parsed && !hasPhotoHeader(parsed.buf)) return json({ error: "身材照文件损坏，请重新选择" }, 400);
  const fromHistory = "person_record_id" in body || "person_photo_path" in body;
  if (fromHistory && (parsed || typeof body.person_record_id !== "string" || !/^[1-9]\d{0,17}$/.test(body.person_record_id) ||
      typeof body.person_photo_path !== "string" || !body.person_photo_path)) {
    return json({ error: "请选择一张穿搭历史照片" }, 400);
  }

  const sql = await database(env);
  const [idea] = await sql`SELECT photo_key, note FROM outfit_inspirations WHERE id = ${ideaId}`;
  if (!idea?.photo_key || "/" + idea.photo_key !== body.inspiration_photo_path) {
    return json({ error: "灵感图已删除或更换，请重新选择" }, 409);
  }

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
    if (!await defaultPhotoUrl(env, personKey)) {
      return json({ error: "默认身材照无法读取，请从穿搭历史选择一张照片" }, 409);
    }
  }

  const rows = await sql`INSERT INTO outfit_tryons (inspiration_id, inspiration_note, person_key, status)
    VALUES (${ideaId}, ${idea.note}, ${personKey}, 'processing')
    RETURNING id, created_at`;
  const id = rows[0].id;

  try {
    const personUrl = await cosSignedUrl(env, personKey);
    const inspirationUrl = await cosSignedUrl(env, idea.photo_key);
    const gen = await tryonGenerate(env, personUrl, inspirationUrl);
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

async function signTryon(env, r) {
  const out = {
    id: r.id,
    created_at: r.created_at,
    status: r.status,
    inspiration_id: r.inspiration_id,
    title: r.inspiration_id ? (r.inspiration_note || "灵感穿搭") : (r.garment_name || "试穿记录"),
    error: tryonMessage(r.error || ""),
  };
  if (r.result_key) out.photo_url = await cosSignedUrl(env, r.result_key);
  return out;
}

async function tryonGet(env, id) {
  const sql = await database(env);
  const [row] = await sql`SELECT * FROM outfit_tryons WHERE id = ${id}`;
  if (!row) return json({ error: "试穿记录不存在" }, 404);
  return json(await signTryon(env, row));
}

async function tryonDelete(env, id) {
  const sql = await database(env);
  // 结果图生成后不再换图。只清理没有被其他记录或原图引用的对象，清理失败时保留记录供重试。
  const [row] = await sql`SELECT t.status, t.result_key,
    (t.result_key <> ''
      AND NOT EXISTS (SELECT 1 FROM outfit_tryons x WHERE x.person_key = t.result_key
        OR (x.id <> t.id AND x.result_key = t.result_key))
      AND NOT EXISTS (SELECT 1 FROM outfit_meta WHERE k = 'person_photo_key' AND v = t.result_key)
      AND NOT EXISTS (SELECT 1 FROM outfits WHERE photo_key = t.result_key)
      AND NOT EXISTS (SELECT 1 FROM outfit_inspirations WHERE photo_key = t.result_key)
      AND NOT EXISTS (SELECT 1 FROM garments WHERE photo_key = t.result_key)
    ) AS owns_photo
    FROM outfit_tryons t WHERE t.id = ${id}`;
  // 另一台设备已删除，或上次删除回执丢失。
  if (!row) return json({ ok: true });
  if (!["done", "failed"].includes(row.status)) {
    return json({ error: "试穿仍在生成，请稍后刷新再删除" }, 409);
  }
  if (row.owns_photo && !await cosDeleteObject(env, row.result_key)) {
    return json({ error: "未能删除试穿效果图，请稍后重试" }, 502);
  }
  await sql`DELETE FROM outfit_tryons WHERE id = ${id} AND status IN ('done', 'failed')
    AND result_key = ${row.result_key}`;
  return json({ ok: true });
}

async function listTryons(env, url) {
  const { limit } = pagination(url, 50);
  const sql = await database(env);
  const rows = await sql`SELECT id, created_at, inspiration_id, inspiration_note, garment_name, result_key, status, error
    FROM outfit_tryons ORDER BY created_at DESC, id DESC LIMIT ${limit}`;
  const items = await Promise.all(rows.map(r => signTryon(env, r)));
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
    photo_url: await defaultPhotoUrl(env, person?.v),
    records, has_more: rows.length > limit,
  });
}

/* 换默认身材照。旧图不删：历史试穿行的 person_key 可能还引用它 */
async function personPut(env, body) {
  const parsed = parsePhoto(body && body.photo);
  if (!parsed) return json({ error: "photo 数据URL缺失或格式不对" }, 400);
  if (parsed.error) return json({ error: parsed.error }, parsed.status || 413);
  if (!hasPhotoHeader(parsed.buf)) return json({ error: "身材照文件损坏，请重新选择" }, 400);
  const sql = await database(env);
  const key = await storePhoto(env, parsed);
  await sql`INSERT INTO outfit_meta (k, v) VALUES ('person_photo_key', ${key})
    ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`;
  return json({ ok: true, photo_url: await cosSignedUrl(env, key) });
}

export { listTryons, tryonGet, tryonCreate, tryonDelete, personGet, personPut };
