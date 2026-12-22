import { garmentStats } from "./stats.js";
import { database } from "./database.js";
import { json, pagination } from "./http.js";
import { cosSignedUrl, cosDeleteObject, parsePhoto, storePhoto } from "./photos.js";

import { garmentFields } from "./items.js";

/* ---------------- 记录（穿搭） ---------------- */
/* 一次 JOIN 取这批穿搭关联的单品，按 outfit 分组 */
async function loadGarmentsByOutfit(env, sql, rows, photos) {
  const map = new Map();
  if (!rows.length) return map;
  const ids = rows.map(r => r.id);
  const ogRows = await sql`SELECT og.outfit_id, og.slot,
      g.id AS gid, g.photo_key AS gphoto, g.category, g.name AS gname,
      g.color_name, g.color_hex, g.color_hsl, g.like_level
    FROM outfit_garments og JOIN garments g ON g.id = og.garment_id
    WHERE og.outfit_id = ANY(${ids}::bigint[])
    ORDER BY og.slot DESC`;
  const urls = new Map();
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
    if (photos === "all" && g.gphoto) {
      if (!urls.has(g.gphoto)) urls.set(g.gphoto, cosSignedUrl(env, g.gphoto));
      item.photo_url = await urls.get(g.gphoto);
    }
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

async function signRecords(env, sql, rows, photos) {
  const garmentsByOutfit = await loadGarmentsByOutfit(env, sql, rows, photos);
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
    if (photos !== "none" && r.photo_key) out.photo_url = await cosSignedUrl(env, r.photo_key);
    return out;
  }));
}

/* 标志位兼容：蛇形优先，驼峰兜底（小程序端发驼峰，老网页端发蛇形） */
const flagOf = (obj, snake, camel) => !!(obj && (obj[snake] !== undefined ? obj[snake] : obj[camel]));

/* 关联穿搭单品：{id} 关联已有；无 id 但带颜色则新建单品（老网页端容错） */
function linkQueries(sql, outfitId, list) {
  const queries = [];
  if (!Array.isArray(list)) return queries;
  for (const g of list) {
    if (!g) continue;
    const slot = String(g.slot || "").slice(0, 8);
    if (g.id) {
      queries.push(sql`INSERT INTO outfit_garments (outfit_id, garment_id, slot)
        VALUES (${outfitId}, ${g.id}, ${slot}) ON CONFLICT DO NOTHING`);
    } else if (g.color) {
      const f = garmentFields(g);
      queries.push(sql`WITH created AS (
        INSERT INTO garments (category, name, color_name, color_hex, color_hsl, like_level, location, note)
        VALUES (${f.category}, ${f.name}, ${f.color_name}, ${f.color_hex}, ${f.color_hsl},
                ${f.like_level}, ${f.location}, ${f.note}) RETURNING id
      ) INSERT INTO outfit_garments (outfit_id, garment_id, slot)
        SELECT ${outfitId}, id, ${slot} FROM created`);
    }
  }
  return queries;
}

async function writeOutfit(sql, queries, env, newKey) {
  try {
    const [rows] = await sql.transaction(queries);
    return rows;
  } catch (e) {
    // 仅在数据库明确回滚时清理新图，网络中断时提交结果可能未知。
    if (e.code && /^[0-9A-Z]{5}$/.test(e.code) && newKey) await cosDeleteObject(env, newKey);
    if (e.code === "23503") return null;
    throw e;
  }
}

async function saveRecord(env, body) {
  const rec = body && body.record;
  const parsed = parsePhoto(body && body.photo);
  if (!parsed) {
    return json({ error: "photo 数据URL缺失或格式不对" }, 400);
  }
  if (parsed.error) return json({ error: parsed.error }, parsed.status || 413);
  const sql = await database(env);
  const key = await storePhoto(env, parsed);
  const t = (rec && rec.top) || {}, b = (rec && rec.bottom) || {};
  const insert = sql`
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
  // currval 只读本次事务所在连接刚创建的穿搭 ID，兼容改过表名的旧序列。
  const outfitId = sql`currval(pg_get_serial_sequence('outfits', 'id'))`;
  const rows = await writeOutfit(sql, [insert, ...linkQueries(sql, outfitId, rec && rec.garments)], env, key);
  if (!rows) return json({ error: "单品已删除，请重新选择" }, 409);
  const photoUrl = await cosSignedUrl(env, key);
  return json({ ok: true, id: rows[0].id, created_at: rows[0].created_at, photo_key: key, photo_url: photoUrl });
}

/* 编辑历史记录：评分/点评/雷点，可选换照片+改单品组成（传了就传 COS 新key、删旧图） */
async function updateRecord(env, id, body) {
  const rec = body || {};
  const sql = await database(env);
  const rows = await sql`SELECT id, photo_key FROM outfits WHERE id = ${id}`;
  if (!rows.length) return json({ error: "记录不存在" }, 404);

  const parsed = parsePhoto(rec.photo);
  if (parsed && parsed.error) return json({ error: parsed.error }, parsed.status || 413);
  const photoKey = parsed ? await storePhoto(env, parsed) : rows[0].photo_key;

  const update = sql`
    UPDATE outfits SET
      score = ${Math.max(0, Math.min(100, Math.round(Number(rec.score) || 0)))},
      comment = ${String(rec.comment || "")},
      top_bad = ${flagOf(rec, "top_bad", "topBad")},
      bottom_bad = ${flagOf(rec, "bottom_bad", "bottomBad")},
      top_like = ${flagOf(rec, "top_like", "topLike")},
      bottom_like = ${flagOf(rec, "bottom_like", "bottomLike")},
      photo_key = COALESCE(${parsed ? photoKey : null}, photo_key)
    WHERE id = ${id} RETURNING photo_key`;
  const queries = [update];
  if (Array.isArray(rec.garments)) {
    queries.push(sql`DELETE FROM outfit_garments WHERE outfit_id = ${id}`,
      ...linkQueries(sql, id, rec.garments));
  }
  const updated = await writeOutfit(sql, queries, env, parsed && photoKey);
  if (!updated) return json({ error: "单品已删除，请重新选择" }, 409);
  if (!updated.length) return json({ error: "记录不存在" }, 404);
  if (parsed) await cosDeleteObject(env, rows[0].photo_key);
  const photoUrl = await cosSignedUrl(env, updated[0].photo_key);
  return json({ ok: true, id, photo_url: photoUrl });
}

// 用半开区间限定北京时间的自然日或自然月，保留 created_at 索引的可用性。
function dateRange(day, month) {
  if (!day && !month) return [null, null];
  const date = day || month + "-01";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const end = new Date(date + "T00:00:00Z");
  if (isNaN(end.getTime()) || end.toISOString().slice(0, 10) !== date) return null;
  if (day) end.setUTCDate(end.getUTCDate() + 1);
  else end.setUTCMonth(end.getUTCMonth() + 1);
  return [date, end.toISOString().slice(0, 10)].map(d => d + "T00:00:00+08:00");
}

async function listRecords(env, url) {
  const { limit, offset } = pagination(url);
  const params = url.searchParams;
  const garmentId = params.get("garment_id");
  const color = params.get("color");
  const range = dateRange(params.get("day"), params.get("month"));
  if (!range || (garmentId && !/^[1-9]\d{0,17}$/.test(garmentId))) return json({ error: "筛选条件无效" }, 400);
  const sql = await database(env);
  if (params.get("summary") === "wear" && garmentId) return garmentStats(sql, garmentId);
  if (params.get("summary") === "1") {
    const [rows, [today]] = await sql.transaction([
      sql`SELECT id, created_at, score, photo_key FROM outfits ORDER BY created_at DESC, id DESC LIMIT 3`,
      sql`SELECT COUNT(*)::int AS n FROM outfits WHERE created_at >=
        date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'`,
    ]);
    const records = await Promise.all(rows.map(async r => ({
      id: r.id, created_at: r.created_at, score: r.score, photo_url: await cosSignedUrl(env, r.photo_key),
    })));
    return json({ records, today_count: today.n });
  }
  const [from, to] = range;
  const order = params.get("sort") === "score"
    ? sql`o.score DESC, o.created_at DESC, o.id DESC`
    : sql`o.created_at DESC, o.id DESC`;
  const rows = await sql`SELECT o.* FROM outfits o
    WHERE (${from}::timestamptz IS NULL OR (o.created_at >= ${from} AND o.created_at < ${to}))
    AND (${garmentId}::bigint IS NULL OR EXISTS (
      SELECT 1 FROM outfit_garments og WHERE og.outfit_id = o.id AND og.garment_id = ${garmentId}))
    AND (${color}::text IS NULL OR o.top_name = ${color} OR o.bottom_name = ${color} OR EXISTS (
      SELECT 1 FROM outfit_garments og JOIN garments g ON g.id = og.garment_id
      WHERE og.outfit_id = o.id AND g.color_name = ${color}))
    ORDER BY ${order} LIMIT ${limit + 1} OFFSET ${offset}`;
  const photos = params.get("photos") || "all";
  const records = await signRecords(env, sql, rows.slice(0, limit), photos);
  return json({ records, has_more: rows.length > limit });
}

async function deleteRecord(env, id) {
  const sql = await database(env);
  const rows = await sql`DELETE FROM outfits WHERE id = ${id} RETURNING photo_key`;
  if (!rows.length) return json({ error: "记录不存在" }, 404);
  let photo_deleted = false;
  if (rows[0].photo_key) photo_deleted = await cosDeleteObject(env, rows[0].photo_key);
  return json({ ok: true, photo_deleted });
}

export { listRecords, saveRecord, updateRecord, deleteRecord };
