// Compact current-patch context for the AI review. OpenDota numbers arrive from
// the browser (Worker IPs are often blocked). Valve patch notes are fetched here
// and cached in D1 for a day (dota2.com is fine from Workers).
import { ABILITIES, ITEM_IDS, PATCHES } from "./constants.js";
import { heroName, itemName } from "./facts.js";

const MAX_CHARS = 1200; // ~300 tokens

export function sanitizeMeta(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  if (Array.isArray(raw.hero_stats)) {
    out.hero_stats = raw.hero_stats.slice(0, 8).map((h) => {
      if (!h || typeof h !== "object") return null;
      const id = Number(h.id);
      if (!Number.isInteger(id) || id < 1 || id > 300) return null;
      const n = (k) => {
        const v = Number(h[k]);
        return Number.isFinite(v) && v >= 0 && v < 1e8 ? Math.round(v) : 0;
      };
      return { id, "7_pick": n("7_pick"), "7_win": n("7_win"), "8_pick": n("8_pick"), "8_win": n("8_win") };
    }).filter(Boolean);
  }
  if (Array.isArray(raw.matchups)) {
    out.matchups = raw.matchups.slice(0, 10).map((m) => {
      if (!m || typeof m !== "object") return null;
      const hero_id = Number(m.hero_id);
      const games_played = Number(m.games_played);
      const wins = Number(m.wins);
      if (!Number.isInteger(hero_id) || hero_id < 1 || hero_id > 300) return null;
      if (!Number.isFinite(games_played) || games_played < 0 || games_played > 1e7) return null;
      if (!Number.isFinite(wins) || wins < 0 || wins > games_played) return null;
      return { hero_id, games_played: Math.round(games_played), wins: Math.round(wins) };
    }).filter(Boolean);
  }
  if (raw.current_patch && typeof raw.current_patch === "object") {
    const name = String(raw.current_patch.name || "");
    const date = String(raw.current_patch.date || "");
    const id = Number(raw.current_patch.id);
    if (/^\d+\.\d+[a-z]?$/i.test(name) && name.length <= 12) {
      out.current_patch = {
        id: Number.isInteger(id) && id >= 0 && id < 400 ? id : undefined,
        name,
        date: /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : undefined,
      };
    }
  }
  return Object.keys(out).length ? out : null;
}

function pct(wins, picks) {
  return picks ? `${((100 * wins) / picks).toFixed(1)}%` : null;
}
function wrLine(label, wins, picks) {
  const p = pct(wins, picks);
  return p ? `${label} ${p} WR (${picks} picks)` : null;
}
function highRankLine(row) {
  if (!row) return null;
  const d = wrLine("Divine", row["7_win"], row["7_pick"]);
  const i = wrLine("Immortal", row["8_win"], row["8_pick"]);
  return [d, i].filter(Boolean).join("; ") || null;
}
function cleanNote(s) {
  return String(s || "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}
function abilityName(id) {
  return ABILITIES[id] || ABILITIES[String(id)] || "ability";
}
function extractHeroNotes(notes, heroId) {
  const out = [];
  for (const h of notes.heroes || []) {
    if (!h || h.hero_id !== heroId) continue;
    for (const n of h.hero_notes || []) { const t = cleanNote(n && n.note); if (t) out.push(t); }
    for (const a of h.abilities || []) {
      const name = abilityName(a.ability_id);
      for (const n of a.ability_notes || []) { const t = cleanNote(n && n.note); if (t) out.push(`${name}: ${t}`); }
    }
    for (const n of h.talent_notes || []) { const t = cleanNote(n && n.note); if (t) out.push(t); }
  }
  return out;
}
function extractItemNotes(notes, itemIds) {
  const out = [];
  for (const it of notes.items || []) {
    if (!it || !itemIds.has(Number(it.ability_id))) continue;
    const name = itemName(ITEM_IDS[it.ability_id] || ITEM_IDS[String(it.ability_id)]) || `item ${it.ability_id}`;
    for (const n of it.ability_notes || []) { const t = cleanNote(n && n.note); if (t) out.push(`${name}: ${t}`); }
  }
  return out;
}
function playerItemIds(me) {
  const ids = new Set();
  for (const it of me.purchase_log || []) {
    const key = it && it.key;
    if (!key || typeof key !== "string") continue;
    for (const [id, k] of Object.entries(ITEM_IDS)) if (k === key) { ids.add(Number(id)); break; }
  }
  // also final inventory slots
  for (const slot of ["item_0", "item_1", "item_2", "item_3", "item_4", "item_5"]) {
    const id = Number(me[slot]);
    if (Number.isInteger(id) && id > 0) ids.add(id);
  }
  return ids;
}

async function cachedJson(cache, key, url, ttl) {
  const hit = await cache.get(key);
  if (hit) return hit;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 12000);
  try {
    const r = await fetch(url, { headers: { "user-agent": "dota-coach" }, signal: ac.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    await cache.put(key, data, ttl);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function valveChanges(cache, major, heroId, itemIds) {
  if (!major) return [];
  let list;
  try {
    list = await cachedJson(cache, "valve:patchlist", "https://www.dota2.com/datafeed/patchnoteslist", 86400);
  } catch {
    return [];
  }
  const versions = (list && list.patches || [])
    .map((p) => p && p.patch_number)
    .filter((v) => typeof v === "string" && v.startsWith(major))
    .slice(-8);
  const bullets = [];
  for (const ver of versions) {
    let notes;
    try {
      notes = await cachedJson(cache, "valve:notes:" + ver, `https://www.dota2.com/datafeed/patchnotes?version=${encodeURIComponent(ver)}&language=english`, 14 * 86400);
    } catch { continue; }
    if (!notes || typeof notes !== "object") continue;
    for (const t of extractHeroNotes(notes, heroId)) bullets.push(`${ver} ${t}`);
    for (const t of extractItemNotes(notes, itemIds)) bullets.push(`${ver} ${t}`);
  }
  return bullets;
}

export function emptyPatchContext(match) {
  const matchPatch = (PATCHES.find((p) => p[0] === (match && match.patch)) || [0, null])[1];
  return {
    rule: "Cite only these patch/meta numbers. Do not invent win rates, pick rates, or patch-note changes.",
    availability: "unavailable",
    availability_note: "Current-patch rates and notes could not be loaded. Do not invent win rates or patch changes. You may still compare popular_items_on_this_hero if that field is present.",
    current_patch: matchPatch || "unknown",
    match_patch: matchPatch || undefined,
  };
}

function clip(obj, max = MAX_CHARS) {
  let s = JSON.stringify(obj);
  if (s.length <= max) return obj;
  const changes = Array.isArray(obj.patch_changes) ? obj.patch_changes.slice() : [];
  while (s.length > max && changes.length) {
    changes.pop();
    obj = { ...obj, patch_changes: changes };
    s = JSON.stringify(obj);
  }
  if (s.length > max && Array.isArray(obj.matchups_vs)) {
    obj = { ...obj, matchups_vs: obj.matchups_vs.slice(0, 3) };
    s = JSON.stringify(obj);
  }
  if (s.length > max) {
    const { patch_changes, matchups_vs, lane_opponents, ...rest } = obj;
    obj = rest;
  }
  return obj;
}

export async function buildPatchContext(cache, match, accountId, clientMeta) {
  const players = Array.isArray(match.players) ? match.players : [];
  const me = players.find((p) => Number(p.account_id) === Number(accountId));
  if (!me) return null;
  const hid = Number(me.hero_id) || 0;
  const rad = me.player_slot < 128;
  const enemies = players.filter((p) => p && (p.player_slot < 128) !== rad);
  const laneOpp = enemies.filter((p) => me.lane != null && p.lane === me.lane);
  const matchPatch = (PATCHES.find((p) => p[0] === match.patch) || [0, null])[1];
  const client = clientMeta || {};
  const current = client.current_patch || (matchPatch ? { name: matchPatch } : null);
  const statsBy = Object.fromEntries((client.hero_stats || []).map((h) => [h.id, h]));
  const muBy = Object.fromEntries((client.matchups || []).map((m) => [m.hero_id, m]));

  const heroWr = highRankLine(statsBy[hid]);
  const lane = laneOpp.map((p) => {
    const line = highRankLine(statsBy[p.hero_id]);
    return line ? `${heroName(p.hero_id)}: ${line}` : null;
  }).filter(Boolean);

  const matchups = enemies.map((p) => {
    const mu = muBy[p.hero_id];
    if (!mu || !mu.games_played) return null;
    return `${heroName(p.hero_id)} ${pct(mu.wins, mu.games_played)} of ${mu.games_played}`;
  }).filter(Boolean);

  let changes = [];
  try {
    changes = await valveChanges(cache, (current && current.name) || matchPatch, hid, playerItemIds(me));
  } catch { changes = []; }

  const ctx = {
    rule: "Cite only these patch/meta numbers. Do not invent win rates, pick rates, or patch-note changes.",
    current_patch: current && current.date ? `${current.name} (${current.date})` : (current && current.name) || matchPatch || "unknown",
    match_patch: matchPatch || undefined,
    hero: heroName(hid) + (heroWr ? ` — ${heroWr}` : ""),
    lane_opponents: lane.length ? lane : undefined,
    matchups_vs: matchups.length ? matchups : undefined,
    patch_changes: changes.length ? changes : undefined,
    rates_note: (statsBy[hid] && !statsBy[hid]["8_pick"]) ? "Immortal (8_*) pick counts are empty in this OpenDota snapshot; Divine (7_*) is used." : undefined,
  };
  const hasRates = !!(heroWr || matchups.length);
  const hasNotes = !!(changes.length);
  if (hasRates) ctx.availability = "full";
  else if (hasNotes) ctx.availability = "notes_only";
  else if (ctx.current_patch && ctx.current_patch !== "unknown") ctx.availability = "partial";
  else ctx.availability = "unavailable";
  if (!hasRates) {
    ctx.availability_note = hasNotes
      ? "High-rank win rates were not available for this review (client meta missing or failed). Cite only the patch notes below and popular_items_on_this_hero. Do not invent rates."
      : "High-rank rates and patch notes were limited or missing. Do not invent win rates, pick rates, or patch-note changes.";
  }
  for (const k of Object.keys(ctx)) if (ctx[k] == null) delete ctx[k];
  return clip(ctx);
}
