import { database } from "./database.js";
import { json, pagination } from "./http.js";
import { cosSignedUrl, cosDeleteObject, parsePhoto, storePhoto, itemPhotoKey, itemUploadTicket, checkItemPhoto } from "./photos.js";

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
  const { limit, offset } = pagination(url);
  const sql = await database(env);
  const rows = await sql`SELECT g.*, COUNT(og.outfit_id)::int AS wear_count,
    MAX(o.created_at) AS last_worn_at,
    COUNT(*) FILTER (WHERE (og.slot = 'top' AND o.top_bad) OR (og.slot = 'bottom' AND o.bottom_bad))::int AS bad_n
    FROM garments g LEFT JOIN outfit_garments og ON og.garment_id = g.id
    LEFT JOIN outfits o ON o.id = og.outfit_id
    GROUP BY g.id
    ORDER BY g.like_level DESC, g.created_at DESC, g.id DESC
    LIMIT ${limit + 1} OFFSET ${offset}`;
  const items = await signItems(env, rows.slice(0, limit));
  return json({ items, has_more: rows.length > limit });
}

async function itemReceipt(env, row, hash) {
  if (!row || row.create_hash !== hash) {
    return json({ error: "该单品已保存过，请回衣橱刷新后编辑。" }, 409);
  }
  const [item] = await signItems(env, [row]);
  return json({ ok: true, id: row.id, created_at: row.created_at, photo_key: row.photo_key, photo_url: item.photo_url, item });
}

function validRequestId(value) {
  return typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
}

async function directItem(env, body, prepare) {
  const { request_id: id, size, md5 } = body ?? {};
  if (!validRequestId(id) || !Number.isSafeInteger(size) || size < 3 || size > 512 * 1024 ||
      typeof md5 !== "string" || !/^[A-Za-z0-9+/]{21}[AQgw]==$/.test(md5)) {
    return json({ error: "单品照片上传参数无效" }, 400);
  }
  const key = await itemPhotoKey(env, id, size, md5);
  if (prepare) return json({ ok: true, ...await itemUploadTicket(env, key, size, md5) });
  if (!body.item || typeof body.item !== "object") return json({ error: "缺少单品信息" }, 400);
  return createItem(env, body, id, { key, size });
}

async function saveItem(env, body) {
  const requestId = body?.request_id ?? null;
  if (requestId !== null && !validRequestId(requestId)) {
    return json({ error: "单品保存编号无效" }, 400);
  }
  const parsed = parsePhoto(body && body.photo);
  if (!parsed) return json({ error: "photo 数据URL缺失或格式不对" }, 400);
  if (parsed.error) return json({ error: parsed.error }, parsed.status || 413);
  return createItem(env, body, requestId, null, parsed);
}

async function createItem(env, body, requestId, uploaded, parsed) {
  const sql = await database(env);
  const f = garmentFields(body && body.item);
  const findSaved = async () => (await sql`SELECT * FROM garments
    WHERE create_id = ${requestId}`)[0];
  let hash = null;
  if (requestId) {
    const bytes = new TextEncoder().encode(JSON.stringify([f, uploaded?.key ?? body.photo]));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
    const [saved, valid] = await Promise.all([
      findSaved(),
      uploaded ? checkItemPhoto(env, uploaded.key, uploaded.size).catch(() => null) : true,
    ]);
    if (saved) return itemReceipt(env, saved, hash);
    if (valid === null) return json({ error: "照片存储服务暂时无法确认，请再点保存" }, 503);
    if (!valid) return json({ error: "照片未上传完整，请再点保存" }, 422);
  }
  const key = uploaded?.key ?? await storePhoto(env, parsed);
  const [row] = await sql`
    INSERT INTO garments (photo_key, category, name, color_name, color_hex, color_hsl, like_level, location, note, create_id, create_hash)
    VALUES (${key}, ${f.category}, ${f.name}, ${f.color_name}, ${f.color_hex}, ${f.color_hsl},
            ${f.like_level}, ${f.location}, ${f.note}, ${requestId}, ${hash})
    ON CONFLICT (create_id) DO NOTHING
    RETURNING *`;
  if (row) return itemReceipt(env, row, hash);
  // 两个域名并发收到同一份请求时，唯一索引只允许一次写入。
  const winner = await findSaved();
  if (winner?.photo_key !== key) await cosDeleteObject(env, key);
  return itemReceipt(env, winner, hash);
}

/* 编辑单品：分类/名称/喜欢档/位置/评价/颜色，可选换照片（传了就传 COS 新key、删旧图） */
async function updateItem(env, id, body) {
  const it = body || {};
  const sql = await database(env);
  const rows = await sql`SELECT id, photo_key FROM garments WHERE id = ${id}`;
  if (!rows.length) return json({ error: "衣服不存在" }, 404);

  const parsed = parsePhoto(it.photo);
  if (parsed && parsed.error) return json({ error: parsed.error }, parsed.status || 413);
  const photoKey = parsed ? await storePhoto(env, parsed) : rows[0].photo_key;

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
  if (parsed) await cosDeleteObject(env, rows[0].photo_key);
  const photoUrl = photoKey ? await cosSignedUrl(env, photoKey) : "";
  return json({ ok: true, id, photo_url: photoUrl });
}

async function deleteItem(env, id) {
  const sql = await database(env);
  const rows = await sql`DELETE FROM garments WHERE id = ${id} RETURNING photo_key`;
  if (!rows.length) return json({ error: "衣服不存在" }, 404);
  let photo_deleted = false;
  if (rows[0].photo_key) photo_deleted = await cosDeleteObject(env, rows[0].photo_key);
  return json({ ok: true, photo_deleted });
}

export { garmentFields, saveItem, directItem, listItems, updateItem, deleteItem };
