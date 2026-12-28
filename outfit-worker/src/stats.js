import { database } from "./database.js";
import { json } from "./http.js";

function garmentTitle(row) {
  return (row.brand ? row.brand + " · " : "") + (row.color_name || "") + row.category;
}

/* ---------------- 统计仪表盘（连穿/月度/均分/单品榜） ---------------- */
async function getStats(env) {
  const sql = await database(env);

  const totalsQuery = sql`SELECT COUNT(*)::int AS total,
    COALESCE(AVG(score), 0)::float AS avg_score,
    COALESCE(MAX(score), 0)::int AS best,
    COUNT(*) FILTER (WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')::int AS this_month,
    COUNT(*) FILTER (WHERE top_bad)::int AS bad_top,
    COUNT(*) FILTER (WHERE bottom_bad)::int AS bad_bottom
    FROM outfits`;

  // 连穿天数按北京时间算：返回 YYYY-MM-DD 字符串由前端回数
  const daysQuery = sql`SELECT to_char((created_at AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS d
    FROM outfits WHERE created_at >= now() - interval '366 days'
    GROUP BY 1 ORDER BY 1 DESC LIMIT 366`;

  const trendQuery = sql`SELECT
    COALESCE(AVG(score) FILTER (WHERE created_at >= now() - interval '7 days'), 0)::float AS recent,
    COALESCE(AVG(score) FILTER (WHERE created_at >= now() - interval '30 days' AND created_at < now() - interval '7 days'), 0)::float AS prior
    FROM outfits`;

  // 分数趋势迷你图：最近 20 次打卡的分数（时间正序，前端画条形）
  const recentScoresQuery = sql`SELECT score,
    to_char((created_at AT TIME ZONE 'Asia/Shanghai')::date, 'MM-DD') AS d
    FROM outfits ORDER BY created_at DESC LIMIT 20`;

  // 本月月报：均分 + 最高分一套（一套一行的 DISTINCT ON 取当月最佳）
  const monthBestQuery = sql`SELECT score, comment,
    to_char((created_at AT TIME ZONE 'Asia/Shanghai')::date, 'MM-DD') AS d
    FROM outfits
    WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'
    ORDER BY score DESC, created_at ASC LIMIT 1`;
  const monthAggQuery = sql`SELECT COALESCE(AVG(score), 0)::float AS m_avg,
    COUNT(DISTINCT (created_at AT TIME ZONE 'Asia/Shanghai')::date)::int AS m_days
    FROM outfits WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'`;
  // 本月打卡过的日期（北京时间），前端画打卡月历
  const monthDaysQuery = sql`SELECT to_char((created_at AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS d
    FROM outfits WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' GROUP BY 1`;

  // 年度报告（Spotify Wrapped 式）：按北京时间本年 1 月 1 日起（常量表达式直接内联，无注入面）
  const yearAggQuery = sql`SELECT COUNT(*)::int AS y_total,
    COALESCE(AVG(score), 0)::float AS y_avg FROM outfits
    WHERE created_at >= date_trunc('year', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'`;
  const yearBestQuery = sql`SELECT score, comment,
    to_char((created_at AT TIME ZONE 'Asia/Shanghai')::date, 'MM-DD') AS d
    FROM outfits
    WHERE created_at >= date_trunc('year', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'
    ORDER BY score DESC, created_at ASC LIMIT 1`;
  // 年度最常穿 + 雷点王：都限定在本年穿搭范围内
  const yearTopQuery = sql`SELECT g.id, g.brand, g.category, g.color_name, g.color_hex,
    COUNT(*)::int AS wear_count, COALESCE(AVG(o.score), 0)::float AS avg_score
    FROM outfit_garments og
    JOIN garments g ON g.id = og.garment_id
    JOIN outfits o ON o.id = og.outfit_id
    WHERE o.created_at >= date_trunc('year', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'
    GROUP BY g.id ORDER BY wear_count DESC, avg_score DESC LIMIT 1`;
  const yearBadQuery = sql`SELECT g.id, g.brand, g.category, g.color_name, g.color_hex,
    COUNT(*)::int AS bad_n
    FROM outfits o
    JOIN outfit_garments og ON og.outfit_id = o.id
    JOIN garments g ON g.id = og.garment_id
    WHERE o.created_at >= date_trunc('year', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'
      AND ((og.slot = 'top' AND o.top_bad) OR (og.slot = 'bottom' AND o.bottom_bad))
    GROUP BY g.id ORDER BY bad_n DESC LIMIT 1`;

  // 最常穿：穿着次数 + 该单品参与穿搭的平均分
  const topQuery = sql`SELECT g.id, g.brand, g.category, g.color_name, g.color_hex,
    COUNT(og.outfit_id)::int AS wear_count, COALESCE(AVG(o.score), 0)::float AS avg_score
    FROM outfit_garments og
    JOIN garments g ON g.id = og.garment_id
    JOIN outfits o ON o.id = og.outfit_id
    GROUP BY g.id
    ORDER BY wear_count DESC, avg_score DESC
    LIMIT 6`;

  // 冷落榜：穿得最少、加入最早优先
  const idleQuery = sql`SELECT g.id, g.brand, g.category, g.color_name, g.color_hex,
    COUNT(og.outfit_id)::int AS wear_count, g.created_at
    FROM garments g
    LEFT JOIN outfit_garments og ON og.garment_id = g.id
    GROUP BY g.id
    ORDER BY COUNT(og.outfit_id) ASC, g.created_at ASC
    LIMIT 6`;

  // 颜色榜：哪种颜色穿出的均分最高（至少参与 2 次才算，避免孤例）
  const colorsQuery = sql`SELECT g.color_name AS name, MAX(g.color_hex) AS hex,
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
  const badRankQuery = sql`SELECT g.id, g.brand, g.category, g.color_name, g.color_hex,
    COUNT(*)::int AS bad_n
    FROM outfits o
    JOIN outfit_garments og ON og.outfit_id = o.id
    JOIN garments g ON g.id = og.garment_id
    WHERE (og.slot = 'top' AND o.top_bad) OR (og.slot = 'bottom' AND o.bottom_bad)
    GROUP BY g.id
    ORDER BY bad_n DESC
    LIMIT 6`;

  // Neon 的 HTTP 事务一次发送所有统计查询，整份报表使用同一快照。
  const [
    totals,
    days,
    trend,
    recentScores,
    monthBest,
    monthAgg,
    monthDays,
    yearAgg,
    yearBest,
    yearTop,
    yearBad,
    top,
    idle,
    colors,
    badRank
  ] = await sql.transaction([
    totalsQuery,
    daysQuery,
    trendQuery,
    recentScoresQuery,
    monthBestQuery,
    monthAggQuery,
    monthDaysQuery,
    yearAggQuery,
    yearBestQuery,
    yearTopQuery,
    yearBadQuery,
    topQuery,
    idleQuery,
    colorsQuery,
    badRankQuery
  ], { isolationLevel: "RepeatableRead", readOnly: true });
  recentScores.reverse();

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
    name: garmentTitle(r),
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
        name: garmentTitle(yearTop[0]),
        category: yearTop[0].category || "",
        color_hex: yearTop[0].color_hex || "#808080",
        wear_count: Number(yearTop[0].wear_count || 0),
      } : null,
      bad_king: yearBad[0] ? {
        id: yearBad[0].id,
        name: garmentTitle(yearBad[0]),
        category: yearBad[0].category || "",
        color_hex: yearBad[0].color_hex || "#808080",
        bad_n: Number(yearBad[0].bad_n || 0),
      } : null,
    },
    top: top.map(mapBrief),
    idle: idle.map(mapBrief),
    bad: badRank.map(r => ({
      id: r.id,
      name: garmentTitle(r),
      category: r.category || "",
      color_hex: r.color_hex || "#808080",
      bad_n: Number(r.bad_n || 0),
    })),
    colors: colors.map(r => ({ name: r.name, hex: r.hex || "#808080", n: Number(r.n), avg_score: Math.round(Number(r.avg_score || 0)) })),
  });
}

// 只返回编辑框展示的汇总，避免下载并在端上遍历整份穿搭历史。
async function garmentStats(sql, garmentId) {
  const [[summary], mates] = await sql.transaction([
    sql`WITH worn AS (
      SELECT o.score, o.created_at FROM outfit_garments og JOIN outfits o ON o.id = og.outfit_id
      WHERE og.garment_id = ${garmentId}
    )
    SELECT COUNT(*)::int AS n, ROUND(AVG(score))::int AS avg,
      MAX(score) AS score,
      to_char((SELECT created_at FROM worn ORDER BY score DESC, created_at DESC LIMIT 1)
        AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS date,
      (now() AT TIME ZONE 'Asia/Shanghai')::date -
        (MAX(created_at) AT TIME ZONE 'Asia/Shanghai')::date AS days
    FROM worn`,
    sql`SELECT g.id, g.brand, g.category, g.color_name,
        COALESCE(NULLIF(g.color_hex, ''), '#d8d5cd') AS hex, COUNT(*)::int AS n
      FROM outfit_garments og JOIN outfit_garments mate ON mate.outfit_id = og.outfit_id
      JOIN garments g ON g.id = mate.garment_id
      WHERE og.garment_id = ${garmentId} AND mate.garment_id <> og.garment_id
      GROUP BY g.id ORDER BY n DESC, g.id LIMIT 3`,
  ]);
  return json({ wear: summary.n ? {
    n: summary.n, avg: summary.avg,
    last: summary.days > 0 ? summary.days + " 天前" : "今天",
    best: { score: summary.score, date: summary.date }, mates: mates.map(r => ({ id: r.id, name: garmentTitle(r), hex: r.hex, n: r.n })),
  } : null });
}

export { getStats, garmentStats };
