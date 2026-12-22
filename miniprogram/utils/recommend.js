// 今日推荐：从仓库单品生成穿搭组合（top+bottom 打分排序）
// 打分思路参考成熟开源衣橱项目：wardrobe-Go（穿搭规划+穿着历史）、Outfit-Assistant（天气驱动推荐）、
// fashion-skill（衣橱清单→搭配推荐）：配色协调（色轮理论）+ 喜欢度 + 少穿优先 + 天气适配
const cm = require("./colormath");
const { garmentAt } = require("./garments");

// "hsl(120,30,50%)" → {h:120, s:0.3, l:0.5}（colormath.hslStr 的逆运算）
function parseHsl(str) {
  const m = /^hsl\((-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)%?,(\d+(?:\.\d+)?)%\)$/.exec(String(str || "").trim());
  if (!m) return null;
  return { h: Number(m[1]), s: Number(m[2]) / 100, l: Number(m[3]) / 100 };
}

const HARMONY_BONUS = { "同色系": 26, "协调": 20, "反差": 12 };
const HARMONY_COLOR = { "同色系": "#3a9e5f", "协调": "#4a90d9", "反差": "#e8613c" };

// 天气适配：体感温度 → 上衣分类加分（冷天厚款优先，热天薄打底）
function weatherBonus(category, feels) {
  const thick = category === "毛衣" || category === "外套";
  if (typeof feels !== "number") return 4;
  if (feels < 8) return thick ? 12 : 2;
  if (feels < 15) return thick ? 8 : 5;
  if (feels < 25) return 4;
  return thick ? 0 : 10;
}

// 少穿优先：穿得越少加分越大，平摊穿着（成熟衣橱 App 的 cost-per-wear 思路）
function wearBonus(wearCount) {
  return Math.max(0, 10 - (Number(wearCount) || 0) * 2);
}

// 伪随机扰动：round 作种子，「换一批」能看到不同组合
function jitter(seed) {
  const x = Math.sin(seed) * 43758.5453;
  return (x - Math.floor(x)) * 10;
}

// 历史信号：把最近记录按组合聚合（top_id_bottom_id → 均分/是否标过雷/最近穿过）
// 穿过且被标雷、或均分低的组合少推，穿得开心的组合优先；刚穿过的给重复提醒
function historyMap(history) {
  const map = new Map();
  for (const r of history || []) {
    if (!r || !Array.isArray(r.garments)) continue;
    const top = garmentAt(r.garments, "top");
    const bottom = garmentAt(r.garments, "bottom");
    if (!top || !bottom) continue;
    const key = `${top.id}_${bottom.id}`;
    const cur = map.get(key) || { n: 0, sum: 0, bad: false, lastAt: "" };
    cur.n += 1;
    cur.sum += Number(r.score) || 0;
    cur.bad = cur.bad || !!r.top_bad || !!r.bottom_bad;
    if (r.created_at > cur.lastAt) cur.lastAt = r.created_at;
    map.set(key, cur);
  }
  return map;
}

// 距上次穿的整天数；没穿过返回 null
function daysSince(lastAt) {
  if (!lastAt) return null;
  const t = new Date(lastAt).getTime();
  if (isNaN(t)) return null;
  return Math.max(0, Math.floor((Date.now() - t) / 86400000));
}

function historyPenalty(h) {
  if (!h || !h.n) return { delta: 0, why: null };
  const avg = h.sum / h.n;
  if (h.bad) return { delta: -15, why: "这套穿出过雷点" };
  if (avg < 60) return { delta: -12, why: `上次穿仅${Math.round(avg)}分` };
  if (avg < 75) return { delta: -6, why: `上次穿${Math.round(avg)}分` };
  if (avg >= 85) return { delta: 6, why: `上次穿打了${Math.round(avg)}分` };
  return { delta: 0, why: null };
}

// 单品雷点降权：被嫌弃次数越多扣越狠，常踩雷的件不再无脑进推荐
function badPenalty(n) {
  if (!n) return 0;
  if (n >= 3) return -20;
  if (n === 2) return -12;
  return -6;
}

// 单品喜欢加权：历史里标过「♥ 喜欢」的件轻幅加分（封顶，别盖过雷点）
function likeBonus(n) {
  if (!n) return 0;
  if (n >= 2) return 8;
  return 4;
}

function reasonOf(pair, feels) {
  const rs = [];
  if (pair.harmony) rs.push(`${pair.harmony.type} · ${pair.harmony.desc}`);
  if (typeof feels === "number" && feels < 8 && (pair.top.category === "毛衣" || pair.top.category === "外套")) rs.push("冷天厚款优先");
  if (typeof feels === "number" && feels >= 25 && pair.top.category === "打底") rs.push("热天薄上衣");
  if (!pair.top.wear_count || !pair.bottom.wear_count) rs.push("有件还没穿过");
  return rs;
}

/* items：/api/items 列表；feels：体感温度（无天气传 null）；round：换一批的轮次
   history：可选，最近穿搭记录（用于组合雷点/均分降权加权）
   marks：可选，{bad:{单品id:被嫌弃次数}, like:{单品id:被喜欢次数}}，单品级加权 */
function recommend(items, feels, round, history, marks) {
  const badCounts = (marks && marks.bad) || null;
  const likeCounts = (marks && marks.like) || null;
  const tops = [], bottoms = [], shoes = [], coats = [];
  for (const it of items || []) {
    const rec = {
      id: it.id,
      name: it.name || "",
      label: it.name || (it.color && it.color.name) || "未命名",
      category: it.category || "打底",
      hex: (it.color && it.color.hex) || "#808080",
      hsl: parseHsl(it.color && it.color.hsl),
      hslStr: (it.color && it.color.hsl) || "",
      photo_url: it.photo_url || "",
      like_level: it.like_level || 0,
      wear_count: it.wear_count || 0,
    };
    if (it.category === "裤子") bottoms.push(rec);
    else if (it.category === "鞋子") shoes.push(rec);
    else if (it.category === "外套") { tops.push(rec); coats.push(rec); }
    else if (it.category === "打底" || it.category === "毛衣") tops.push(rec);
  }

  const pairs = [];
  const hist = historyMap(history);
  // 冷天（体感≤12°）外套去叠加建议位：有内搭（打底/毛衣）时上装位不用外套，没内搭才让外套占位
  const innerTops = tops.filter((t) => t.category !== "外套");
  const topPool = typeof feels === "number" && feels <= 12 && innerTops.length ? innerTops : tops;
  for (const t of topPool) {
    for (const b of bottoms) {
      const res = t.hsl && b.hsl ? cm.pairHarmony(t.hsl, b.hsl) : null;
      const prior = hist.get(t.id + "_" + b.id);
      const hp = historyPenalty(prior);
      const lastWornDays = daysSince(prior && prior.lastAt);
      const badN = ((badCounts && badCounts[t.id]) || 0) + ((badCounts && badCounts[b.id]) || 0);
      const likeN = ((likeCounts && likeCounts[t.id]) || 0) + ((likeCounts && likeCounts[b.id]) || 0);
      const score = (res ? HARMONY_BONUS[res.type] : 8)
        + (t.like_level + b.like_level) * 4
        + wearBonus(t.wear_count) + wearBonus(b.wear_count)
        + weatherBonus(t.category, feels)
        + hp.delta
        + badPenalty(badN) + likeBonus(likeN)
        + jitter(round * 7919 + t.id * 31 + b.id * 7);
      const pair = {
        key: `${t.id}_${b.id}`,
        top: t,
        bottom: b,
        harmony: res ? { type: res.type, desc: res.desc, color: HARMONY_COLOR[res.type] || "#8a867e" } : null,
        score: Math.round(score * 10) / 10,
      };
      pair.reasons = reasonOf(pair, feels);
      if (hp.why) pair.reasons.push(hp.why);
      if (badN > 0) pair.reasons.push(`有单品被嫌弃过${badN}次，慎选`);
      if (likeN > 0 && badN === 0) pair.reasons.push("这套有你喜欢的单品");
      if (lastWornDays !== null && lastWornDays <= 14) pair.reasons.push(`${lastWornDays}天前刚穿过`);
      pair.lastWornDays = lastWornDays;
      if (pairs.length < 4 || pair.score > pairs[3].score) {
        pairs.push(pair);
        pairs.sort((a, b) => b.score - a.score);
        if (pairs.length > 4) pairs.pop();
      }
    }
  }
  const top4 = pairs;
  // 鞋子建议：给每套挑一双和裤子配色最搭、又少穿的鞋（只附加展示，不占推荐位）
  for (const pair of top4) {
    let best = null, bestScore = -1;
    for (const sh of shoes) {
      let sc = sh.like_level * 3 + wearBonus(sh.wear_count);
      let type = null;
      if (sh.hsl && pair.bottom.hsl) {
        const res = cm.pairHarmony(pair.bottom.hsl, sh.hsl);
        if (res) { type = res.type; sc += HARMONY_BONUS[res.type]; }
      }
      sc += jitter(round * 104729 + sh.id * 13);
      if (sc > bestScore) { bestScore = sc; best = { id: sh.id, label: sh.label, hex: sh.hex, photo_url: sh.photo_url, type }; }
    }
    if (best) pair.shoes = best;
  }
  // 外套建议：冷天（体感≤12°）且上装不是外套时，挑一件和上装最搭、少穿的外套叠加（只附加展示）
  for (const pair of top4) {
    if (typeof feels !== "number" || feels > 12 || pair.top.category === "外套") continue;
    let best = null, bestScore = -1;
    for (const co of coats) {
      if (co.id === pair.top.id) continue;
      let sc = co.like_level * 3 + wearBonus(co.wear_count);
      let type = null;
      if (co.hsl && pair.top.hsl) {
        const res = cm.pairHarmony(pair.top.hsl, co.hsl);
        if (res) { type = res.type; sc += HARMONY_BONUS[res.type]; }
      }
      sc += jitter(round * 15485863 + co.id * 17);
      if (sc > bestScore) { bestScore = sc; best = { id: co.id, label: co.label, hex: co.hex, photo_url: co.photo_url, type }; }
    }
    if (best) pair.coat = best;
  }
  return top4;
}

module.exports = { recommend, parseHsl };
