import { database } from "./database.js";
import { json, pagination } from "./http.js";
import { cosDeleteObject, cosSignedUrl, parsePhoto, storePhoto } from "./photos.js";
import { FittingError, generateFitting } from "./fitting-image.js";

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

async function tryonCreate(env, body) {
  if (!env.TRYON_IMAGE_KEY) return json({ error: "试穿服务暂未配置" }, 503);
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

  let stage = "generate";
  try {
    const img = await generateFitting(env, personKey, idea.photo_key);
    stage = "save";
    const key = await storePhoto(env, img);
    const photoUrl = await cosSignedUrl(env, key);
    await sql`UPDATE outfit_tryons SET status = 'done', result_key = ${key}, error = '' WHERE id = ${id}`;
    return json({
      ok: true, id, created_at: rows[0].created_at, status: "done",
      photo_url: photoUrl,
    });
  } catch (e) {
    const msg = stage === "save" ? "试穿图已生成，但保存失败，请先检查试穿记录" :
      e instanceof FittingError ? e.message :
      e?.name === "TimeoutError" || e?.name === "AbortError" ? "试穿请求超时，请稍后查看试穿记录" :
      "生图服务连接异常，请稍后查看试穿记录";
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
    error: r.error || "",
  };
  if (r.result_key) out.photo_url = await cosSignedUrl(env, r.result_key);
  if (r.inspiration_key) out.inspiration_photo_url = await cosSignedUrl(env, r.inspiration_key);
  return out;
}

async function tryonGet(env, id) {
  const sql = await database(env);
  const [row] = await sql`SELECT t.*, i.photo_key AS inspiration_key FROM outfit_tryons t
    LEFT JOIN outfit_inspirations i ON i.id = t.inspiration_id WHERE t.id = ${id}`;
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
  const { limit, offset } = pagination(url, 50);
  const sql = await database(env);
  const rows = await sql`SELECT t.id, t.created_at, t.inspiration_id, t.inspiration_note,
      t.garment_name, t.result_key, t.status, t.error, i.photo_key AS inspiration_key
    FROM outfit_tryons t LEFT JOIN outfit_inspirations i ON i.id = t.inspiration_id
    ORDER BY t.created_at DESC, t.id DESC LIMIT ${limit + 1} OFFSET ${offset}`;
  const items = await Promise.all(rows.slice(0, limit).map(r => signTryon(env, r)));
  return json({ items, has_more: rows.length > limit });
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
