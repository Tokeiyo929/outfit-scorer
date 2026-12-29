import { database } from "./database.js";
import { json, pagination } from "./http.js";
import { cosSignedUrl, cosDeleteObject, parsePhoto, storePhoto } from "./photos.js";

/* ---------------- 灵感收藏（喜欢的别人穿搭图） ---------------- */
async function signInspirations(env, rows) {
  return Promise.all(rows.map(async r => {
    const out = { id: r.id, created_at: r.created_at, note: r.note || "" };
    if (r.photo_key) out.photo_url = await cosSignedUrl(env, r.photo_key);
    return out;
  }));
}

async function listInspirations(env, url) {
  const { limit, offset } = pagination(url);
  const sql = await database(env);
  const rows = await sql`SELECT * FROM outfit_inspirations ORDER BY created_at DESC, id DESC LIMIT ${limit + 1} OFFSET ${offset}`;
  const inspirations = await signInspirations(env, rows.slice(0, limit));
  return json({ inspirations, has_more: rows.length > limit });
}

async function saveInspiration(env, body) {
  const parsed = parsePhoto(body && body.photo);
  if (!parsed) return json({ error: "photo 数据URL缺失或格式不对" }, 400);
  if (parsed.error) return json({ error: parsed.error }, parsed.status || 413);
  const key = await storePhoto(env, parsed);
  const sql = await database(env);
  const rows = await sql`
    INSERT INTO outfit_inspirations (photo_key, note)
    VALUES (${key}, ${String((body && body.note) || "").slice(0, 200)})
    RETURNING id, created_at`;
  const photoUrl = await cosSignedUrl(env, key);
  return json({ ok: true, id: rows[0].id, created_at: rows[0].created_at, photo_key: key, photo_url: photoUrl });
}

async function deleteInspiration(env, id) {
  const sql = await database(env);
  // 灵感原图在收藏后不再换图。先清理文件，失败时保留记录和对象路径供重试。
  const [idea] = await sql`SELECT photo_key FROM outfit_inspirations WHERE id = ${id}`;
  if (!idea) return json({ ok: true });
  if (idea.photo_key && !await cosDeleteObject(env, idea.photo_key)) {
    return json({ error: "未能删除灵感图，请稍后重试" }, 502);
  }
  await sql`DELETE FROM outfit_inspirations WHERE id = ${id} AND photo_key = ${idea.photo_key}`;
  return json({ ok: true, photo_deleted: !!idea.photo_key });
}

export { listInspirations, saveInspiration, deleteInspiration };
