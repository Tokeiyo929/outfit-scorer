import { neon } from "@neondatabase/serverless";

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

async function addTryonInspiration(sql) {
  await sql.transaction([
    sql`ALTER TABLE outfit_tryons ADD COLUMN IF NOT EXISTS inspiration_id BIGINT,
      ADD COLUMN IF NOT EXISTS inspiration_note TEXT NOT NULL DEFAULT ''`,
    sql`INSERT INTO outfit_meta (k, v) VALUES ('schema', '2')
      ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`,
  ]);
}

async function addItemRequestIds(sql) {
  await sql.transaction([
    sql`ALTER TABLE garments ADD COLUMN IF NOT EXISTS create_id UUID,
      ADD COLUMN IF NOT EXISTS create_hash TEXT`,
    sql`CREATE UNIQUE INDEX IF NOT EXISTS garments_create_id_idx ON garments (create_id)`,
    sql`INSERT INTO outfit_meta (k, v) VALUES ('schema', '3')
      ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`,
  ]);
}

async function addGarmentBrand(sql) {
  // 原名包含尺码、款式等信息。整段保留，品牌只匹配已核实的开头。
  await sql.transaction([
    sql`ALTER TABLE garments ADD COLUMN IF NOT EXISTS brand VARCHAR(64) NOT NULL DEFAULT ''`,
    sql`DO $migration$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'garments'::regclass
                 AND attname = 'name' AND NOT attisdropped) THEN
        UPDATE garments SET
          brand = COALESCE(NULLIF(brand, ''), substring(trim(name) from '^(浪莎|迪卡侬|罗蒙|奥康|恒源祥|七匹狼|西铁城|雅戈尔|依波)'), ''),
          note = CASE WHEN note = name OR starts_with(note, name || chr(10)) THEN note
                      ELSE concat_ws(chr(10), name, NULLIF(note, '')) END
        WHERE trim(name) <> '';
      END IF;
    END $migration$`,
    sql`ALTER TABLE garments DROP COLUMN IF EXISTS name, DROP COLUMN IF EXISTS location`,
    sql`INSERT INTO outfit_meta (k, v) VALUES ('schema', '4')
      ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`,
  ]);
}

let schemaPromise;
function ensureSchema(sql) {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      // 已完成迁移的部署，冷启动只读一次版本表。
      const [schema] = await sql`SELECT to_regclass('outfit_meta') AS meta`;
      if (schema.meta) {
        const [version] = await sql`SELECT v FROM outfit_meta WHERE k = 'schema'`;
        if (version?.v === "4") return;
        if (version?.v === "1") await addTryonInspiration(sql);
        if (version?.v === "1" || version?.v === "2") await addItemRequestIds(sql);
        if (["1", "2", "3"].includes(version?.v)) return addGarmentBrand(sql);
      }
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
        sub VARCHAR(200) NOT NULL DEFAULT ''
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
        brand VARCHAR(64) NOT NULL DEFAULT '',
        color_name VARCHAR(64) NOT NULL DEFAULT '',
        color_hex VARCHAR(8) NOT NULL DEFAULT '',
        color_hsl VARCHAR(64) NOT NULL DEFAULT '',
        like_level SMALLINT NOT NULL DEFAULT 0,
        note TEXT NOT NULL DEFAULT ''
      )`;
      await sql`ALTER TABLE garments ADD COLUMN IF NOT EXISTS category VARCHAR(16) NOT NULL DEFAULT '打底'`;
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

      // AI 试穿记录（阿里云 Aidge AiTryOn 同步接口，结果图转存 COS）
      await sql`CREATE TABLE IF NOT EXISTS outfit_tryons (
        id BIGSERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        garment_id BIGINT NOT NULL DEFAULT 0,
        garment_name VARCHAR(64) NOT NULL DEFAULT '',
        garment_slot VARCHAR(8) NOT NULL DEFAULT '',
        person_key VARCHAR(300) NOT NULL DEFAULT '',
        result_key VARCHAR(300) NOT NULL DEFAULT '',
        status VARCHAR(16) NOT NULL DEFAULT 'pending',
        error TEXT NOT NULL DEFAULT ''
      )`;
      await sql`CREATE INDEX IF NOT EXISTS outfit_tryons_created_idx ON outfit_tryons (created_at DESC)`;

      // 一次性回填：老穿搭按内联颜色补单品关联
      const mark = await sql`SELECT v FROM outfit_meta WHERE k = 'garment_backfill_v1'`;
      if (!mark.length) {
        await backfillGarments(sql);
        await sql`INSERT INTO outfit_meta (k, v) VALUES ('garment_backfill_v1', '1') ON CONFLICT DO NOTHING`;
      }
      await addTryonInspiration(sql);
      await addItemRequestIds(sql);
      await addGarmentBrand(sql);
    })().catch(error => { schemaPromise = null; throw error; });
  }
  return schemaPromise;
}

export async function database(env) {
  const sql = neon(env.DATABASE_URL);
  await ensureSchema(sql);
  return sql;
}
