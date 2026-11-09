// Dota Coach: AI match reviews from public OpenDota data, on Cloudflare Workers + D1 + Workers AI.
import { buildFacts, heroName } from "./facts.js";
import { SYSTEM_PROMPT, userPrompt } from "./prompt.js";
import { validateReview } from "./validate.js";
import { sanitizeMeta, buildPatchContext, emptyPatchContext } from "./meta.js";
import { trimMatch } from "./trim.js";
import HTML from "./ui.html";
import ADMIN_HTML from "./admin.html";

// ---------- limits (all hard caps; see README) ----------
const CFG = {
  MODEL: "@cf/openai/gpt-oss-120b",
  DAILY_NEURONS: 8000,        // CF free allocation is 10,000/day at 00:00 UTC; 2,000 headroom (~20%)
  DAILY_ANALYSES: 30,         // hard count cap per UTC day
  RESERVE_NEURONS: 700,       // reserved before each AI call, settled with the real usage afterwards
  PER_IP_DAY: 8,              // new AI reviews per IP per day
  PER_SESSION_DAY: 8,         // new AI reviews per verified browser session per day
  PER_PLAYER_DAY: 6,          // new AI reviews per Dota account per day (manual + auto)
  RUNNING_STALE: 180,         // seconds; a stuck "running" row is treated as failed and refunded
  AI_TIMEOUT_MS: 90_000,      // fail and refund if the model call hangs (waitUntil can die silently)
  REVIEW_COST_FALLBACK: 360,  // neurons/review when no recent completed samples exist
  REVIEW_COST_MIN: 200,
  REVIEW_COST_MAX: 700,
  REVIEW_COST_LOOKBACK_DAYS: 7,
  REVIEW_COST_SAMPLE_LIMIT: 40,
  RETRY_MAX_FAILS: 3,         // failed attempts per match per player per UTC day
  RETRY_COOLDOWN: 60,         // seconds between retries of a failed match
  MAX_MATCH_AGE_DAYS: 14,     // only recent matches (and only the last 20 OpenDota returns)
  SESSION_HOURS: 12, SESSIONS_PER_IP_DAY: 20,
  BURST_PER_MIN: 12,          // lookups/POSTs per IP per minute (exact, D1)
  MAX_UPLOAD: 1_500_000,      // bytes of (trimmed) OpenDota match JSON accepted by /api/analyze
};
const now = () => Math.floor(Date.now() / 1000);
const day = (t = now()) => new Date(t * 1000).toISOString().slice(0, 10);
const endOfDay = () => { const d = new Date(); d.setUTCHours(24, 0, 0, 0); return Math.floor(d / 1000) + 3600; };
const STEAM64_BASE = 76561197960265728n;

class HttpError extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; } }
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

// ---------- D1 helpers ----------
async function bump(env, k, by, exp) {
  // upsert + read back in one batch (RETURNING via .first() came back empty on D1)
  const [, r] = await env.DB.batch([
    env.DB.prepare("INSERT INTO counters(k,v,exp) VALUES(?1,?2,?3) ON CONFLICT(k) DO UPDATE SET v=v+excluded.v, exp=MAX(exp, excluded.exp)").bind(k, by, exp),
    env.DB.prepare("SELECT v FROM counters WHERE k=?1").bind(k),
  ]);
  const row = r && r.results && r.results[0];
  if (!row) throw new Error("counter read failed");
  return row.v;
}
async function getCount(env, k) { const r = await env.DB.prepare("SELECT v FROM counters WHERE k=?1").bind(k).first(); return r ? r.v : 0; }
// increments; if the new value exceeds the limit, rolls back and returns false
async function take(env, k, limit, exp = endOfDay()) {
  const v = await bump(env, k, 1, exp);
  if (v > limit) { await bump(env, k, -1, exp); return false; }
  return true;
}
async function cacheGet(env, k) { const r = await env.DB.prepare("SELECT v, exp FROM cache WHERE k=?1").bind(k).first(); return r && r.exp > now() ? JSON.parse(r.v) : null; }
async function cacheGetStale(env, k) { const r = await env.DB.prepare("SELECT v FROM cache WHERE k=?1").bind(k).first(); return r ? JSON.parse(r.v) : null; }
async function cachePut(env, k, v, ttl) { await env.DB.prepare("INSERT OR REPLACE INTO cache(k,v,exp) VALUES(?1,?2,?3)").bind(k, JSON.stringify(v), now() + ttl).run(); }

// ---------- input parsing ----------
function toAccountId(n) {
  try {
    const b = BigInt(n);
    if (b >= STEAM64_BASE) { const a = b - STEAM64_BASE; return a > 0n && a < 4294967296n ? Number(a) : null; }
    return b > 0n && b < 4294967296n ? Number(b) : null;
  } catch { return null; }
}
async function resolveInput(env, q) {
  q = String(q || "").normalize("NFC").trim().slice(0, 200);
  if (/^\d{1,20}$/.test(q)) return toAccountId(q);
  let m = /(?:opendota\.com|dotabuff\.com|stratz\.com)\/players\/(\d{1,20})/i.exec(q);
  if (m) return toAccountId(m[1]);
  m = /steamcommunity\.com\/profiles\/(\d{17})/i.exec(q);
  if (m) return toAccountId(m[1]);
  // Vanity URLs only (not a bare persona name). Steam has no CORS, so the browser asks us to resolve these.
  m = /steamcommunity\.com\/id\/([A-Za-z0-9_-]{2,32})/i.exec(q);
  if (m) {
    const name = m[1];
    const c = await cacheGet(env, "vanity:" + name.toLowerCase());
    if (c) return c.id;
    const r = await fetch(`https://steamcommunity.com/id/${encodeURIComponent(name)}/?xml=1`, { headers: { "user-agent": "dota-coach" }, redirect: "follow" });
    const body = r.ok ? (await r.text()).slice(0, 4000) : "";
    const s = /<steamID64>(\d{17})<\/steamID64>/.exec(body);
    const id = s ? toAccountId(s[1]) : null;
    await cachePut(env, "vanity:" + name.toLowerCase(), { id }, 86400);
    return id;
  }
  return null;
}
const validId = (x, max = 4294967295) => { const n = Number(x); return Number.isInteger(n) && n > 0 && n <= max ? n : null; };
const validMatch = (x) => { const s = String(x); return /^\d{1,12}$/.test(s) ? Number(s) : null; };

// ---------- crypto: IP hashing, signed session cookie ----------
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function hmac(env, msg) {
  const key = await crypto.subtle.importKey("raw", enc.encode(env.SESSION_KEY || "dev-only-key"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}
const ipOf = (req) => req.headers.get("cf-connecting-ip") || "0.0.0.0";
// IPv6 visitors are keyed by their /64 (one household/device usually owns a whole /64 and can rotate inside it)
function ipKey(ip) {
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [], t = tail ? tail.split(":") : [];
  const full = ip.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return full.slice(0, 4).map((x) => x.padStart(4, "0")).join(":") + "::/64";
}
async function ipHash(env, req) { return (await hmac(env, "ip:" + ipKey(ipOf(req)))).slice(0, 16); }
function timingEq(a, b) { if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
async function getSession(env, req) {
  const c = req.headers.get("cookie") || "";
  const m = /(?:^|;\s*)dcs=([A-Za-z0-9_.-]{10,200})/.exec(c);
  if (!m) return null;
  const [exp, sid, sig] = m[1].split(".");
  if (!exp || !sid || !sig || Number(exp) < now()) return null;
  return timingEq(sig, await hmac(env, `s:${exp}.${sid}`)) ? sid : null;
}
const turnstileOn = (env) => !!(env.TURNSTILE_SECRET && env.TURNSTILE_SITEKEY);

// ---------- AI budget ----------
// Refund any review that has been stuck "running" longer than RUNNING_STALE.
// Called from cron and from the shared quota snapshot, so a hung waitUntil
// (isolate died after reserving a slot) does not keep charging the daily limit
// until the next hourly cleanup.
async function expireAllStale(env) {
  const stale = (await env.DB.prepare("SELECT match_id, account_id FROM analyses WHERE status='running' AND updated_at < ?1").bind(now() - CFG.RUNNING_STALE).all()).results || [];
  for (const r of stale) await failAndRefund(env, r.match_id, r.account_id, "timed out");
  return stale.length;
}

// p75 of recent completed reviews' stored neuron usage, so the remaining count
// tracks what Cloudflare is actually charging. Fallback when we have no samples.
function reviewCostFrom(rows) {
  const vals = (rows || []).map((r) => Number(r.neurons)).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!vals.length) return CFG.REVIEW_COST_FALLBACK;
  const i = Math.min(vals.length - 1, Math.max(0, Math.ceil(vals.length * 0.75) - 1));
  return Math.min(CFG.REVIEW_COST_MAX, Math.max(CFG.REVIEW_COST_MIN, vals[i]));
}

// Same remaining figure for the public UI and the server-side analyze gate:
// min(count cap left, leftover neurons / typical review cost). Zero if we
// could not reserve the next call. Stale reserved neurons should already
// have been refunded by expireAllStale before this runs.
function siteRemaining({ neurons, count, completed, forced, cost }) {
  if (forced || neurons + CFG.RESERVE_NEURONS > CFG.DAILY_NEURONS) return 0;
  const usedSlots = Math.max(count, completed);
  if (usedSlots >= CFG.DAILY_ANALYSES) return 0;
  const byCount = CFG.DAILY_ANALYSES - usedSlots;
  const byNeurons = Math.floor(Math.max(0, CFG.DAILY_NEURONS - neurons) / cost);
  return Math.max(0, Math.min(byCount, byNeurons));
}

function rowsOf(res) { return (res && res.results) || (Array.isArray(res) ? res : []); }
function countOf(row) {
  if (row == null) return 0;
  if (typeof row === "number") return row;
  const n = row.n ?? row.N ?? row["COUNT(*)"];
  return Number(n) || 0;
}
async function quotaSnapshot(env, { playerAid } = {}) {
  await expireAllStale(env);
  const d = day();
  const keys = [`ai:neu:${d}`, `ai:cnt:${d}`, "ai:force_exhausted"];
  if (playerAid) keys.push(`pl:${d}:${playerAid}`);
  const start = Date.parse(d + "T00:00:00Z") / 1000;
  const since = now() - CFG.REVIEW_COST_LOOKBACK_DAYS * 86400;
  // Sequential D1 reads: concurrent prepares on one binding can mix bound parameters.
  const rows = await env.DB.prepare(`SELECT k,v FROM counters WHERE k IN (${keys.map(() => "?").join(",")})`).bind(...keys).all();
  const done = await env.DB.prepare("SELECT COUNT(*) AS n FROM analyses WHERE status IN ('done','basic') AND created_at >= ?1").bind(start).first();
  const costs = await env.DB.prepare("SELECT neurons FROM analyses WHERE status IN ('done','basic') AND neurons > 0 AND created_at >= ?1 ORDER BY created_at DESC LIMIT 40").bind(since).all();
  const values = Object.fromEntries(rowsOf(rows).map((r) => [r.k, r.v]));
  const neurons = values[keys[0]] || 0;
  const count = values[keys[1]] || 0;
  const completed = countOf(done);
  const forced = (values["ai:force_exhausted"] || 0) > now();
  const cost = reviewCostFrom(rowsOf(costs));
  const remaining = siteRemaining({ neurons, count, completed, forced, cost });
  return {
    neurons, count, completed, forced, cost, remaining,
    playerRemaining: playerAid ? Math.max(0, CFG.PER_PLAYER_DAY - (values[keys[3]] || 0)) : null,
    resets_at: new Date(Date.parse(d + "T00:00:00Z") + 86400000).toISOString(),
  };
}

async function budgetState(env) {
  const q = await quotaSnapshot(env);
  return {
    neurons: Math.round(q.neurons),
    count: q.count,
    exhausted: q.remaining <= 0,
    limit_neurons: CFG.DAILY_NEURONS,
    limit_count: CFG.DAILY_ANALYSES,
    forced: q.forced,
  };
}

// Public quota snapshot: no visitor/session data or AI calls.
async function publicLimits(env, url) {
  const raw = url.searchParams.get("player");
  const aid = raw === null ? null : (/^\d{1,10}$/.test(raw) ? validId(raw) : null);
  if (raw !== null && !aid) throw new HttpError(400, "Invalid account ID.");
  const q = await quotaSnapshot(env, { playerAid: aid });
  return json({
    site_reviews_remaining: q.remaining,
    site_reviews_remaining_approx: q.remaining,
    player_reviews_remaining: q.playerRemaining,
    resets_at: q.resets_at,
  });
}
const BUDGET_MSG = "Today's free AI budget is used up (this site runs on a free daily allowance). Reviews resume after 00:00 UTC. Cached reviews still work.";

async function canReserveNeurons(env) {
  const b = await budgetState(env);
  return !b.forced && b.neurons + CFG.RESERVE_NEURONS <= CFG.DAILY_NEURONS;
}
function modelUsage(out) {
  const usage = out && out.usage || {};
  const inTok = usage.prompt_tokens || 0, outTok = usage.completion_tokens || 0;
  const neurons = typeof usage.neurons === "number" ? usage.neurons : (inTok * 0.35 + outTok * 0.75) / 1e6 / 0.011 * 1000;
  return { inTok, outTok, neurons };
}
function modelText(out) {
  let text = out && out.choices && out.choices[0] && out.choices[0].message ? out.choices[0].message.content : (out && out.response);
  return typeof text === "string" ? text : JSON.stringify(text || "");
}
async function callModel(env, facts) {
  try {
    const run = env.AI.run(CFG.MODEL, {
      messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: userPrompt(facts) }],
      max_tokens: 4000, temperature: 0.4,
    });
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("The AI model timed out.")), CFG.AI_TIMEOUT_MS); });
    try { return await Promise.race([run, timeout]); }
    finally { clearTimeout(timer); }
  } catch (e) {
    const msg = String(e && e.message || e);
    if (/3036|daily free allocation/i.test(msg)) await env.DB.prepare("INSERT OR REPLACE INTO counters(k,v,exp) VALUES('ai:force_exhausted',?1,?1)").bind(endOfDay()).run();
    throw new HttpError(502, "The AI model failed: " + msg.slice(0, 200));
  }
}
async function reserveAI(env, { count } = { count: true }) {
  const d = day();
  if (count) {
    if ((await budgetState(env)).exhausted) throw new HttpError(429, BUDGET_MSG, { budget: true });
  } else if (!(await canReserveNeurons(env))) {
    return false;
  }
  await bump(env, `ai:neu:${d}`, CFG.RESERVE_NEURONS, endOfDay() + 86400);
  if (count) {
    const cnt = await bump(env, `ai:cnt:${d}`, 1, endOfDay() + 86400);
    if (cnt > CFG.DAILY_ANALYSES) {
      await bump(env, `ai:neu:${d}`, -CFG.RESERVE_NEURONS, endOfDay());
      await bump(env, `ai:cnt:${d}`, -1, endOfDay());
      throw new HttpError(429, BUDGET_MSG, { budget: true });
    }
  }
  return true;
}
async function settleAI(env, neurons) {
  await bump(env, `ai:neu:${day()}`, neurons - CFG.RESERVE_NEURONS, endOfDay() + 86400);
}
async function runAI(env, facts, hooks = {}) {
  await reserveAI(env, { count: true });
  if (hooks.afterReserve) await hooks.afterReserve();
  let out;
  try { out = await callModel(env, facts); }
  catch (e) { throw e; }
  let used = modelUsage(out);
  await settleAI(env, used.neurons);
  if (hooks.afterSettle) await hooks.afterSettle();
  let parsed = parseReview(modelText(out));
  if (!usableReview(parsed) && await reserveAI(env, { count: false })) {
    // one retry after an unreadable reply; reserve neurons again, do not spend another daily review slot
    if (hooks.afterReserve) await hooks.afterReserve();
    try { out = await callModel(env, facts); }
    catch (e) { throw e; }
    const again = modelUsage(out);
    await settleAI(env, again.neurons);
    if (hooks.afterSettle) await hooks.afterSettle();
    used = { inTok: used.inTok + again.inTok, outTok: used.outTok + again.outTok, neurons: used.neurons + again.neurons };
    parsed = parseReview(modelText(out));
  }
  if (!usableReview(parsed)) throw new HttpError(502, "The AI model returned an unreadable review. Please try again.");
  return { review: validateReview(parsed, facts), inTok: used.inTok, outTok: used.outTok, neurons: used.neurons };
}
function failKey(mid, aid) { return `fail:${day()}:${mid}:${aid}`; }
function slotsKey(mid, aid) { return `slots:${mid}:${aid}`; }
async function saveSlots(env, mid, aid, slots) { await cachePut(env, slotsKey(mid, aid), slots, 2 * 3600); }
async function clearSlots(env, mid, aid) { try { await env.DB.prepare("DELETE FROM cache WHERE k=?1").bind(slotsKey(mid, aid)).run(); } catch {} }
async function refundReviewSlots(env, slots) {
  if (!slots) return;
  const d = day(), exp = endOfDay();
  const dec = async (k) => { if ((await getCount(env, k)) > 0) await bump(env, k, -1, exp); };
  if (slots.aid) await dec(`pl:${d}:${slots.aid}`);
  if (slots.ipH) await dec(`ip:${d}:${slots.ipH}`);
  if (slots.sid) await dec(`ses:${d}:${slots.sid}`);
  if (slots.site) await dec(`ai:cnt:${d}`);
  if (slots.releaseReserve) await bump(env, `ai:neu:${d}`, -CFG.RESERVE_NEURONS, endOfDay() + 86400);
}
async function failAndRefund(env, mid, aid, error) {
  const r = await env.DB.prepare("UPDATE analyses SET status='failed', error=?3, updated_at=?4 WHERE match_id=?1 AND account_id=?2 AND status='running'")
    .bind(mid, aid, String(error || "Review failed.").slice(0, 300), now()).run();
  if (!r.meta.changes) return false;
  await bump(env, failKey(mid, aid), 1, endOfDay() + 86400);
  let slots = null;
  try { slots = await cacheGet(env, slotsKey(mid, aid)); } catch {}
  await refundReviewSlots(env, slots || { aid });
  await clearSlots(env, mid, aid);
  return true;
}
async function expireStaleRunning(env, row) {
  if (!row || row.status !== "running" || row.updated_at > now() - CFG.RUNNING_STALE) return row;
  await failAndRefund(env, row.match_id, row.account_id, "timed out");
  return getRow(env, row.match_id, row.account_id);
}
async function retryState(env, row, mid, aid) {
  if (row && (row.status === "done" || row.status === "basic")) return { allowed: false, retries_left: 0, retry_after: 0 };
  const fails = await getCount(env, failKey(mid, aid));
  const cooldown = row && row.status === "failed" ? CFG.RETRY_COOLDOWN - (now() - row.updated_at) : 0;
  return {
    retries_left: Math.max(0, CFG.RETRY_MAX_FAILS - fails),
    retry_after: Math.max(0, cooldown),
    allowed: fails < CFG.RETRY_MAX_FAILS && cooldown <= 0,
  };
}
function usableReview(r) {
  if (!r || typeof r !== "object") return false;
  if (!/^[A-F][+-]?$/.test(r.grade || "")) return false;
  if (!r.headline || r.headline === "Review") return false;
  if (!Array.isArray(r.improve) || r.improve.length < 3) return false;
  if (/^[!?.,#\s]+$/.test(r.summary || "")) return false;
  return true;
}
// Fixed topic list for "improve" points, so recurring mistakes can be counted across a player's reviews.
const CATEGORIES = ["laning", "farming", "deaths", "positioning", "vision", "itemization", "teamfights", "map_movement", "objectives", "skills"];
function parseReview(text) {
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  const clip = (x, n) => (typeof x === "string" ? x.slice(0, n) : "");
  try {
    const r = JSON.parse(text.slice(s, e + 1));
    return {
      headline: clip(r.headline, 240), grade: /^[A-F][+-]?$/.test(r.grade) ? r.grade : "", summary: clip(r.summary, 1200),
      went_well: (Array.isArray(r.went_well) ? r.went_well : []).slice(0, 4).map((x) => clip(x, 400)),
      improve: (Array.isArray(r.improve) ? r.improve : []).slice(0, 5).map((x) => ({ title: clip(x.title, 160), when: clip(x.when, 80), evidence: clip(x.evidence, 600), advice: clip(x.advice, 800),
        category: CATEGORIES.includes(x.category) ? x.category : undefined })),
      next_game_focus: clip(r.next_game_focus, 400), progress: clip(r.progress, 400) || undefined,
    };
  } catch { return { headline: "Review", summary: text.slice(0, 4000), went_well: [], improve: [], next_game_focus: "" }; }
}

// ---------- untrusted match data (uploaded by the browser, fetched from OpenDota with the visitor's own IP) ----------
// Only numbers, booleans and identifier-like strings survive, so no free text (names, chat, injected instructions) can reach the model.
const SAFE_STR = /^[A-Za-z0-9_]{0,64}$/;
function sanitize(v, depth = 0, budget = { n: 0 }) {
  if (++budget.n > 400000 || depth > 8) throw new HttpError(413, "Match data too large.");
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") return SAFE_STR.test(v) ? v : undefined;
  if (Array.isArray(v)) { const out = []; for (const x of v.slice(0, 5000)) { const y = sanitize(x, depth + 1, budget); if (y !== undefined) out.push(y); } return out; }
  if (typeof v === "object") { const out = {}; for (const k of Object.keys(v)) { if (!SAFE_STR.test(k) || !k) continue; const y = sanitize(v[k], depth + 1, budget); if (y !== undefined) out[k] = y; } return out; }
  return undefined;
}
// A replay counts as parsed only when OpenDota stamped a parser version, didn't flag it unparsed, and the player has per-minute timelines.
const NOT_PARSED_MSG = "Replay not parsed yet. Ask OpenDota to parse it, then try again in a few minutes (usually 1 to 10).";
function isParsed(match, aid) {
  if (!match || !(Number(match.version) > 0)) return false;
  if (match.od_data && match.od_data.has_parsed === false) return false;
  const me = Array.isArray(match.players) ? match.players.find((p) => p && Number(p.account_id) === aid) : null;
  return !!(me && Array.isArray(me.gold_t) && me.gold_t.length >= 5 && Array.isArray(me.lh_t) && me.lh_t.length >= 5);
}
// Second opinion straight from OpenDota, so a doctored upload can't pass as parsed.
// Returns true / false, or null when OpenDota can't be asked (Worker IPs are often rate-limited by OpenDota; see README).
// Only the first bytes are read: OpenDota puts "version" first in a parsed match, and an unparsed match is ~20 KB with od_data.has_parsed=false.
async function openDotaParsed(env, mid) {
  const ck = "odparsed:" + mid;
  try { const c = await cacheGet(env, ck); if (c) return c.parsed; } catch {}
  let res;
  try {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 4000);
    try { res = await fetch(`https://api.opendota.com/api/matches/${mid}`, { headers: { "user-agent": "dota-coach" }, signal: ctl.signal });
      if (!res.ok) { res.body && res.body.cancel().catch(() => {}); return null; }
      const reader = res.body.getReader(), dec = new TextDecoder(); let txt = "";
      while (txt.length < 65536) {
        const { done, value } = await reader.read(); if (done) break; txt += dec.decode(value, { stream: true });
        if (/"version":\s*\d/.test(txt.slice(0, 200)) || /"has_parsed":\s*true/.test(txt)) { reader.cancel().catch(() => {}); await cachePut(env, ck, { parsed: true }, 30 * 86400); return true; }
        if (/"has_parsed":\s*false/.test(txt)) { reader.cancel().catch(() => {}); return false; }
      }
      reader.cancel().catch(() => {});
      return /"version":\s*null/.test(txt) ? false : null;
    } finally { clearTimeout(to); }
  } catch { return null; }
}
// Plausibility checks on the uploaded match. They stop junk and keep the "recent matches only" rule; see README for the trust model.
function checkMatch(match, mid, aid, opts = {}) {
  if (!match || typeof match !== "object" || Number(match.match_id) !== mid || !Array.isArray(match.players) || match.players.length < 2 || match.players.length > 24)
    throw new HttpError(400, "That doesn't look like OpenDota data for this match.");
  const me = match.players.find((p) => p && Number(p.account_id) === aid);
  if (!me) throw new HttpError(403, "This account isn't visible in that match. The player needs 'Expose Public Match Data' enabled in Dota 2.");
  const t = now(), st = Number(match.start_time), dur = Number(match.duration);
  if (!(st < t + 600) || (!(st > t - CFG.MAX_MATCH_AGE_DAYS * 86400) && !opts.allowOld))
    throw new HttpError(403, `Only matches from the last ${CFG.MAX_MATCH_AGE_DAYS} days can be reviewed.`);
  if (!(dur >= 600 && dur <= 6 * 3600)) throw new HttpError(403, "Matches shorter than 10 minutes aren't reviewed.");
  return me;
}
function sanitizePopularity(p) {
  if (!p || typeof p !== "object") return null;
  const out = {};
  for (const k of ["start_game_items", "early_game_items", "mid_game_items", "late_game_items"]) {
    const src = p[k]; if (!src || typeof src !== "object") continue; const o = {}; let n = 0;
    for (const [id, c] of Object.entries(src)) { if (/^\d{1,5}$/.test(id) && Number.isFinite(c) && n++ < 60) o[id] = c; }
    out[k] = o;
  }
  return out;
}

// ---------- analysis rows ----------
async function getRow(env, mid, aid) { return env.DB.prepare("SELECT * FROM analyses WHERE match_id=?1 AND account_id=?2").bind(mid, aid).first(); }
function publicRow(r) {
  if (!r) return null;
  return { match_id: r.match_id, account_id: r.account_id, status: r.status, hero_id: r.hero_id, start_time: r.start_time,
    review: r.review ? JSON.parse(r.review) : null, facts: r.facts ? JSON.parse(r.facts) : null, model: r.model, error: r.error,
    source: r.source, created_at: r.created_at, updated_at: r.updated_at };
}
const finished = (r) => r && (r.status === "done" || r.status === "basic");

// ---------- request handlers ----------
async function isAdmin(env, req) {
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return !!(auth && env.ADMIN_SECRET && timingEq(await hmac(env, "a:" + auth), await hmac(env, "a:" + env.ADMIN_SECRET)));
}
async function apiAnalyze(env, req, ipH, ctx) {
  const raw = await req.text();
  if (raw.length > CFG.MAX_UPLOAD) throw new HttpError(413, "Match data too large.");
  let body; try { body = JSON.parse(raw); } catch { throw new HttpError(400, "Invalid JSON."); }
  const aid = validId(body && body.account_id), mid = validMatch(body && body.match_id);
  if (!aid || !mid) throw new HttpError(400, "Invalid account or match ID.");
  let existing = await expireStaleRunning(env, await getRow(env, mid, aid));
  if (finished(existing)) return json({ cached: true, analysis: publicRow(existing) });           // one review per (match, player), forever
  if (existing && existing.status === "running") return json({ cached: true, analysis: publicRow(existing) });
  const admin = await isAdmin(env, req);
  const sid = admin ? "admin" : await getSession(env, req);
  if (!body.match || typeof body.match !== "object") throw new HttpError(400, "Missing match data.");
  // Parse gate, part 1 (cheap, before Turnstile): an upload that doesn't even claim to be parsed is refused right away.
  if (!(Number(body.match.version) > 0)) throw new HttpError(409, NOT_PARSED_MSG, { need_parse: true });
  if (turnstileOn(env) && !sid) throw new HttpError(401, "Please confirm you're human first.", { need_turnstile: true });
  const match = sanitize(trimMatch(body.match));
  const me = checkMatch(match, mid, aid, { allowOld: admin });
  // Parse gate, part 2: the sanitized upload must carry parsed timelines, and OpenDota itself must not say "unparsed".
  // Both run before any budget, quota or AI call, so a refused request costs the visitor nothing.
  if (!isParsed(match, aid)) throw new HttpError(409, NOT_PARSED_MSG, { need_parse: true });
  if ((await openDotaParsed(env, mid)) === false) throw new HttpError(409, NOT_PARSED_MSG, { need_parse: true, verified: "opendota" });
  if (existing && existing.status === "failed") {
    const wait = CFG.RETRY_COOLDOWN - (now() - existing.updated_at);
    if (wait > 0) throw new HttpError(429, `Please wait ${wait} second${wait === 1 ? "" : "s"} before trying again.`, { retry_after: wait });
    const fails = await getCount(env, failKey(mid, aid));
    if (!admin && fails >= CFG.RETRY_MAX_FAILS) throw new HttpError(429, `This match already had ${CFG.RETRY_MAX_FAILS} failed review attempts today. Try again after 00:00 UTC.`, { retry_limit: true });
  }
  if ((await budgetState(env)).exhausted) throw new HttpError(429, BUDGET_MSG, { budget: true });
  const d = day();
  const took = { aid: null, ipH: null, sid: null, site: false, releaseReserve: false };
  if (!admin) {
    if (!(await take(env, `ip:${d}:${ipH}`, CFG.PER_IP_DAY))) throw new HttpError(429, `Daily limit reached: ${CFG.PER_IP_DAY} new reviews per visitor per day. Already-reviewed matches stay free to view.`);
    took.ipH = ipH;
    if (sid) {
      if (!(await take(env, `ses:${d}:${sid}`, CFG.PER_SESSION_DAY))) {
        await bump(env, `ip:${d}:${ipH}`, -1, endOfDay());
        throw new HttpError(429, "Daily review limit for this browser reached.");
      }
      took.sid = sid;
    }
    if (!(await take(env, `pl:${d}:${aid}`, CFG.PER_PLAYER_DAY))) {
      await bump(env, `ip:${d}:${ipH}`, -1, endOfDay());
      if (sid) await bump(env, `ses:${d}:${sid}`, -1, endOfDay());
      throw new HttpError(429, `This player already got ${CFG.PER_PLAYER_DAY} new reviews today. Try again tomorrow.`);
    }
    took.aid = aid;
  }
  // claim the row so parallel requests can't pay twice
  const t = now();
  let claimed = false;
  if (existing && existing.status === "failed") {
    const upd = await env.DB.prepare("UPDATE analyses SET status='running', error=NULL, hero_id=?3, start_time=?4, source=?5, attempts=COALESCE(attempts,0)+1, updated_at=?6 WHERE match_id=?1 AND account_id=?2 AND status='failed'")
      .bind(mid, aid, Number(me.hero_id) || 0, Number(match.start_time), admin ? "auto" : "manual", t).run();
    claimed = !!upd.meta.changes;
  } else {
    const ins = await env.DB.prepare("INSERT OR IGNORE INTO analyses(match_id,account_id,status,hero_id,start_time,source,attempts,created_at,updated_at) VALUES(?1,?2,'running',?3,?4,?5,1,?6,?6)")
      .bind(mid, aid, Number(me.hero_id) || 0, Number(match.start_time), admin ? "auto" : "manual", t).run();
    claimed = !!ins.meta.changes;
  }
  if (!claimed) {
    await refundReviewSlots(env, took);
    return json({ cached: true, analysis: publicRow(await getRow(env, mid, aid)) });
  }
  await saveSlots(env, mid, aid, took);
  let facts;
  try {
    facts = buildFacts(match, aid, sanitizePopularity(body.popularity));
    try {
      const cache = { get: (k) => cacheGet(env, k), put: (k, v, ttl) => cachePut(env, k, v, ttl) };
      const patch = await buildPatchContext(cache, match, aid, sanitizeMeta(body.meta));
      facts.current_patch_context = patch || emptyPatchContext(match);
    } catch {
      facts.current_patch_context = emptyPatchContext(match);
    }
    const prev = await previousReviews(env, aid, mid, Number(match.start_time));
    if (prev.length) facts.previous_reviews = prev;
  } catch (e) {
    await failAndRefund(env, mid, aid, String(e.message || e).slice(0, 300));
    throw e instanceof HttpError ? e : new HttpError(500, "Review failed.");
  }
  const hooks = {
    async afterReserve() {
      try {
        const cur = (await cacheGet(env, slotsKey(mid, aid))) || took;
        cur.site = true; cur.releaseReserve = true;
        await saveSlots(env, mid, aid, cur);
      } catch {}
    },
    async afterSettle() {
      try {
        const cur = (await cacheGet(env, slotsKey(mid, aid))) || took;
        cur.releaseReserve = false;
        await saveSlots(env, mid, aid, cur);
      } catch {}
    },
  };
  const work = (async () => {
    try {
      const ai = await runAI(env, facts, hooks);
      await env.DB.prepare("UPDATE analyses SET status=?3, facts=?4, review=?5, model=?6, in_tok=?7, out_tok=?8, neurons=?9, error=NULL, updated_at=?10 WHERE match_id=?1 AND account_id=?2 AND status='running'")
        .bind(mid, aid, "done", JSON.stringify(facts), JSON.stringify(ai.review), CFG.MODEL, ai.inTok, ai.outTok, ai.neurons, now()).run();
      await clearSlots(env, mid, aid);
    } catch (e) {
      await failAndRefund(env, mid, aid, String(e.message || e).slice(0, 300));
      if (!(ctx && typeof ctx.waitUntil === "function")) throw e instanceof HttpError ? e : new HttpError(500, "Review failed.");
    }
  })();
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(work);
    return json({ cached: false, pending: true, analysis: publicRow(await getRow(env, mid, aid)) });
  }
  await work;
  return json({ cached: false, analysis: publicRow(await getRow(env, mid, aid)) });
}
async function apiStatuses(env, aid, url) {
  const ids = String(url.searchParams.get("m") || "").split(",").map(validMatch).filter(Boolean).slice(0, 25);
  const rows = ids.length ? (await env.DB.prepare(`SELECT match_id, status, review, updated_at FROM analyses WHERE account_id=?1 AND match_id IN (${ids.map((_, i) => "?" + (i + 2)).join(",")})`).bind(aid, ...ids).all()).results : [];
  const out = {};
  for (const r of rows) {
    if (r.status === "running" && r.updated_at < now() - CFG.RUNNING_STALE) await failAndRefund(env, r.match_id, aid, "timed out");
    const fresh = r.status === "running" && r.updated_at < now() - CFG.RUNNING_STALE ? "failed" : r.status;
    let grade = null; if (r.review) { try { grade = JSON.parse(r.review).grade || null; } catch {} }
    out[r.match_id] = { status: fresh, grade };
  }
  return json({ statuses: out, budget_exhausted: (await budgetState(env)).exhausted });
}

// The player's last few reviews (from our own D1, not from the upload), so the coach can comment on progress.
async function previousReviews(env, aid, mid, st) {
  const rows = (await env.DB.prepare("SELECT hero_id, start_time, review FROM analyses WHERE account_id=?1 AND match_id<>?2 AND status='done' AND start_time < ?3 ORDER BY start_time DESC LIMIT 4").bind(aid, mid, st).all()).results;
  const out = [];
  for (const r of rows) {
    let v = null; try { v = JSON.parse(r.review); } catch {}
    if (!v) continue;
    out.push({ days_before_this_game: Math.round((st - r.start_time) / 8640) / 10, hero: heroName(r.hero_id), grade: v.grade || undefined,
      focus_given: String(v.next_game_focus || "").slice(0, 200), issues: (v.improve || []).slice(0, 3).map((x) => x.category || String(x.title || "").slice(0, 80)) });
  }
  return out;
}
// All finished reviews of one player (read-only, no AI): powers the "coach history" and recurring-mistakes view.
async function apiReviews(env, aid) {
  const rows = (await env.DB.prepare("SELECT match_id, hero_id, start_time, status, review, updated_at FROM analyses WHERE account_id=?1 AND status IN ('done','basic') ORDER BY start_time DESC LIMIT 40").bind(aid).all()).results;
  const reviews = [];
  for (const r of rows) {
    let v = null; try { v = JSON.parse(r.review); } catch {}
    if (!v) continue;
    reviews.push({ match_id: r.match_id, hero_id: r.hero_id, start_time: r.start_time, grade: v.grade || null, headline: v.headline || "",
      next_game_focus: v.next_game_focus || "", improve: (v.improve || []).map((x) => ({ title: x.title, category: x.category || null })) });
  }
  return json({ reviews }, 200, { "cache-control": "private, max-age=30" });
}

const PERSONA_MAX = 64;
function safePersona(name) {
  if (typeof name !== "string") return null;
  const s = name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, PERSONA_MAX).trim();
  return s || null;
}
function safeAvatar(url) {
  return typeof url === "string" && /^https:\/\/avatars\.steamstatic\.com\/[\w./-]+$/.test(url) ? url : null;
}
function publicPlayer(aid, raw) {
  return { account_id: aid, name: raw && raw.name ? raw.name : null, avatar: raw && raw.avatar ? raw.avatar : null };
}
// OpenDota player profile (name + Steam avatar only). Cached; stale cache is used if OpenDota is unreachable (Worker IPs often are).
async function playerPublic(env, aid) {
  const ck = "odplayer:" + aid;
  try { const c = await cacheGet(env, ck); if (c && typeof c === "object") return publicPlayer(aid, c); } catch {}
  try {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 2500);
    try {
      const r = await fetch(`https://api.opendota.com/api/players/${aid}`, { headers: { "user-agent": "dota-coach" }, signal: ctl.signal });
      if (r.ok) {
        const j = await r.json().catch(() => ({}));
        const p = j && j.profile || {};
        const out = publicPlayer(aid, { name: safePersona(p.personaname || p.name), avatar: safeAvatar(p.avatarmedium || p.avatarfull || p.avatar) });
        await cachePut(env, ck, out, 7 * 86400);
        return out;
      }
    } finally { clearTimeout(to); }
  } catch {}
  try { const stale = await cacheGetStale(env, ck); if (stale) return publicPlayer(aid, stale); } catch {}
  return publicPlayer(aid, null);
}
async function hydratePlayers(env, ids) {
  const uniq = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
  const out = {};
  const need = [];
  for (const id of uniq) {
    try {
      const c = await cacheGet(env, "odplayer:" + id);
      if (c) { out[id] = publicPlayer(id, c); continue; }
    } catch {}
    need.push(id);
  }
  const MAX_FETCH = 6;
  await Promise.all(need.map(async (id, i) => {
    if (i >= MAX_FETCH) {
      try { const stale = await cacheGetStale(env, "odplayer:" + id); out[id] = publicPlayer(id, stale); return; } catch {}
      out[id] = publicPlayer(id, null);
      return;
    }
    out[id] = await playerPublic(env, id);
  }));
  return out;
}
// Public feed of finished reviews. Read-only: no AI, no private visitor data.
// Requesters are not stored separately; the reviewed player's account is shown as "requested for".
async function apiRecentReviews(env, url) {
  const rawParam = url.searchParams.get("limit");
  const raw = rawParam == null || rawParam === "" ? 20 : Number(rawParam);
  const limit = Math.min(40, Math.max(1, Number.isInteger(raw) ? raw : 20));
  const ck = "recent_reviews:" + limit;
  try {
    const hit = await cacheGet(env, ck);
    if (hit && Array.isArray(hit.reviews)) return json(hit, 200, { "cache-control": "public, max-age=60" });
  } catch {}
  const rows = (await env.DB.prepare(
    `SELECT match_id, account_id, hero_id, created_at,
            json_extract(facts, '$.stats.kda') AS kda,
            json_extract(facts, '$.match.result') AS result,
            json_extract(review, '$.grade') AS grade,
            json_extract(review, '$.headline') AS headline
     FROM analyses WHERE status IN ('done','basic')
     ORDER BY created_at DESC LIMIT ?1`
  ).bind(limit).all()).results || [];
  const players = await hydratePlayers(env, rows.map((r) => Number(r.account_id)));
  const reviews = rows.map((r) => {
    const aid = Number(r.account_id);
    const player = players[aid] || publicPlayer(aid, null);
    const result = r.result === "WIN" ? "win" : r.result === "LOSS" ? "loss" : null;
    const kda = typeof r.kda === "string" && /^\d{1,3}\/\d{1,3}\/\d{1,3}$/.test(r.kda) ? r.kda : null;
    const grade = typeof r.grade === "string" && /^[A-F][+-]?$/.test(r.grade) ? r.grade : null;
    const headline = typeof r.headline === "string" ? r.headline.slice(0, 240) : null;
    return {
      match_id: r.match_id,
      account_id: aid,
      hero_id: r.hero_id,
      hero: heroName(r.hero_id),
      result, kda, grade, headline,
      requested_at: r.created_at,
      url: `/p/${aid}/m/${r.match_id}`,
      player,
      requested_for: player,
    };
  });
  const payload = { reviews };
  try { await cachePut(env, ck, payload, 60); } catch {}
  return json(payload, 200, { "cache-control": "public, max-age=60" });
}
async function apiSession(env, req, ipH) {
  if (!turnstileOn(env)) return json({ ok: true, disabled: true });
  const body = await req.json().catch(() => ({}));
  const token = typeof body.token === "string" ? body.token.slice(0, 2048) : "";
  if (!token) throw new HttpError(400, "Missing verification token.");
  if (!(await take(env, `sess:${day()}:${ipH}`, CFG.SESSIONS_PER_IP_DAY))) throw new HttpError(429, "Too many verifications today.");
  const fd = new FormData(); fd.append("secret", env.TURNSTILE_SECRET); fd.append("response", token); fd.append("remoteip", ipOf(req));
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: fd });
  const v = await r.json().catch(() => ({}));
  if (!v.success) throw new HttpError(403, "Verification failed. Please try again.");
  const exp = now() + CFG.SESSION_HOURS * 3600; const sid = b64u(crypto.getRandomValues(new Uint8Array(12)));
  const cookie = `dcs=${exp}.${sid}.${await hmac(env, `s:${exp}.${sid}`)}; Path=/; Max-Age=${CFG.SESSION_HOURS * 3600}; HttpOnly; Secure; SameSite=Strict`;
  return json({ ok: true }, 200, { "set-cookie": cookie });
}
async function apiAdmin(env, req, url) {
  if (!(await isAdmin(env, req))) throw new HttpError(401, "Unauthorized");
  if (req.method === "POST") {
    const body = await req.json().catch(() => ({}));
    if (body.action === "force_budget_exhausted") {
      const until = now() + Math.min(Math.max(Number(body.minutes) || 10, 1), 1440) * 60;
      await env.DB.prepare("INSERT OR REPLACE INTO counters(k,v,exp) VALUES('ai:force_exhausted',?1,?1)").bind(body.off ? 0 : until).run();
      return json({ ok: true, forced_until: body.off ? 0 : until });
    }
    if (body.action === "delete_review") { // lets the owner regenerate a bad review
      const mid = validMatch(body.match_id), aid = validId(body.account_id); if (!mid || !aid) throw new HttpError(400, "Invalid IDs.");
      const r = await env.DB.prepare("DELETE FROM analyses WHERE match_id=?1 AND account_id=?2").bind(mid, aid).run();
      return json({ ok: true, deleted: r.meta.changes });
    }
    if (body.action === "probe_opendota") { // diagnostics: can the Worker reach OpenDota right now? (the parse gate's cross-check depends on it)
      const mid = validMatch(body.match_id); if (!mid) throw new HttpError(400, "Invalid match ID.");
      let status = null, headers = {}, snippet = "";
      try { const r = await fetch(`https://api.opendota.com/api/matches/${mid}`, { headers: { "user-agent": "dota-coach" } }); status = r.status;
        for (const k of ["x-rate-limit-remaining-day", "x-rate-limit-remaining-minute", "retry-after"]) headers[k] = r.headers.get(k);
        snippet = (await r.text()).slice(0, 160); } catch (e) { snippet = "fetch error: " + String(e.message || e).slice(0, 160); }
      return json({ status, headers, snippet, verdict: await openDotaParsed(env, mid) });
    }
    throw new HttpError(400, "Unknown action");
  }
  const d = day();
  const [b, statuses, recentRows, cnt] = await Promise.all([
    budgetState(env),
    env.DB.prepare("SELECT status, COUNT(*) n, SUM(neurons) neu FROM analyses GROUP BY status").all(),
    env.DB.prepare("SELECT match_id, account_id, status, source, neurons, in_tok, out_tok, error, created_at, updated_at FROM analyses ORDER BY created_at DESC LIMIT 25").all(),
    env.DB.prepare("SELECT k, v FROM counters WHERE k LIKE ?1 ORDER BY v DESC LIMIT 30").bind(`%:${d}:%`).all(),
  ]);
  return json({ day_utc: d, model: CFG.MODEL, limits: CFG, budget: b, analyses_by_status: statuses.results, recent: recentRows.results, top_counters_today: cnt.results });
}

function escHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
async function pageResponse(env, path) {
  let html = HTML.replace("__SITEKEY__", turnstileOn(env) ? env.TURNSTILE_SITEKEY : "");
  const m = /^\/p\/(\d{1,10})\/m\/(\d{1,12})\/?$/.exec(path);
  if (m) {
    const aid = validId(m[1]), mid = validMatch(m[2]);
    if (aid && mid) {
      try {
        const row = await getRow(env, mid, aid);
        if (finished(row)) {
          let rev = null; try { rev = JSON.parse(row.review); } catch {}
          const hero = heroName(row.hero_id);
          const grade = rev && /^[A-F][+-]?$/.test(rev.grade) ? rev.grade : "";
          const headline = rev && rev.headline ? String(rev.headline).slice(0, 200) : "";
          const focus = rev && rev.next_game_focus ? String(rev.next_game_focus).slice(0, 180) : "";
          const title = `${grade ? grade + " · " : ""}${hero} review — Dota Coach`;
          const desc = [headline, focus ? "Next game: " + focus : ""].filter(Boolean).join(" ").slice(0, 280)
            || `Free AI review of this ${hero} game.`;
          html = html
            .replace(/<title>[^<]*<\/title>/, `<title>${escHtml(title)}</title>`)
            .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escHtml(desc)}">`)
            .replace(/<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${escHtml(title)}">`)
            .replace(/<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${escHtml(desc)}">`);
        }
      } catch {}
    }
  }
  return new Response(html, { headers: SEC_HEADERS });
}

const SEC_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; img-src 'self' data: https://cdn.cloudflare.steamstatic.com https://avatars.steamstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self' https://api.opendota.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin", "cache-control": "public, max-age=60",
};

async function handle(req, env, ctx) {
  const url = new URL(req.url);
  const p = url.pathname;
  if (req.method === "GET" && (p === "/" || /^\/p\/\d{1,10}(\/m\/\d{1,12})?\/?$/.test(p))) {
    return pageResponse(env, p);
  }
  if (req.method === "GET" && p === "/admin") return new Response(ADMIN_HTML, { headers: { ...SEC_HEADERS, "cache-control": "no-store" } });
  if (p === "/robots.txt") return new Response("User-agent: *\nDisallow: /api/\n", { headers: { "content-type": "text/plain" } });
  if (!p.startsWith("/api/")) return new Response("Not found", { status: 404 });

  // CSRF: POSTs must be same-origin JSON
  if (req.method === "POST") {
    const origin = req.headers.get("origin");
    if (origin && origin !== url.origin) throw new HttpError(403, "Bad origin");
    if (!(req.headers.get("content-type") || "").startsWith("application/json")) throw new HttpError(415, "JSON only");
    if (Number(req.headers.get("content-length") || 0) > (p === "/api/analyze" ? CFG.MAX_UPLOAD : 8192)) throw new HttpError(413, "Too large");
  }
  const ipH = await ipHash(env, req);
  // burst limits (Workers Rate Limiting binding, per Cloudflare location)
  if (env.RL && !(await env.RL.limit({ key: ipH })).success) throw new HttpError(429, "Slow down a little - too many requests.");
  const heavy = req.method === "POST" || p === "/api/resolve";
  if (heavy && env.RL_HEAVY && !(await env.RL_HEAVY.limit({ key: ipH })).success) throw new HttpError(429, "Slow down a little - too many requests.");
  // exact backstop in D1 (the binding above is approximate and per location)
  if (heavy) { const mi = Math.floor(now() / 60); if (!(await take(env, `burst:${mi}:${ipH}`, CFG.BURST_PER_MIN, (mi + 2) * 60))) throw new HttpError(429, "Slow down a little - too many requests."); }

  let m;
  if (p === "/api/resolve" && req.method === "GET") {
    const id = await resolveInput(env, url.searchParams.get("q"));
    if (!id) throw new HttpError(400, "Couldn't read that. Paste your Dota friend ID, a Steam profile link, or an OpenDota/Dotabuff/STRATZ player link.");
    return json({ account_id: id });
  }
  if ((m = /^\/api\/statuses\/(\d{1,10})$/.exec(p)) && req.method === "GET") {
    const aid = validId(m[1]); if (!aid) throw new HttpError(400, "Invalid account ID.");
    return apiStatuses(env, aid, url);
  }
  if (p === "/api/limits" && req.method === "GET") return publicLimits(env, url);
  if (p === "/api/reviews/recent" && req.method === "GET") return apiRecentReviews(env, url);
  if ((m = /^\/api\/reviews\/(\d{1,10})$/.exec(p)) && req.method === "GET") {
    const aid = validId(m[1]); if (!aid) throw new HttpError(400, "Invalid account ID.");
    return apiReviews(env, aid);
  }
  if ((m = /^\/api\/analysis\/(\d{1,12})\/(\d{1,10})$/.exec(p)) && req.method === "GET") {
    const mid = validMatch(m[1]), aid = validId(m[2]);
    if (!mid || !aid) throw new HttpError(400, "Invalid IDs.");
    const row = await expireStaleRunning(env, await getRow(env, mid, aid));
    return json({ analysis: publicRow(row), budget: await budgetState(env).then((b) => ({ exhausted: b.exhausted })), retry: await retryState(env, row, mid, aid) });
  }
  if (p === "/api/analyze" && req.method === "POST") return apiAnalyze(env, req, ipH, ctx);
  if (p === "/api/session" && req.method === "POST") return apiSession(env, req, ipH);
  if (p === "/api/status" && req.method === "GET") { const b = await budgetState(env); return json({ budget_exhausted: b.exhausted, turnstile: turnstileOn(env), session: !!(await getSession(env, req)) }); }
  if (p === "/api/admin") return apiAdmin(env, req, url);
  throw new HttpError(404, "Unknown endpoint");
}

// ---------- cron: housekeeping ----------
async function cron(env) {
  const t = now();
  try { await env.DB.prepare("CREATE INDEX IF NOT EXISTS analyses_created ON analyses(created_at DESC)").run(); } catch {}
  await env.DB.prepare("DELETE FROM counters WHERE exp < ?1").bind(t).run();
  await env.DB.prepare("DELETE FROM cache WHERE exp < ?1").bind(t).run();
  await expireAllStale(env);
}

export default {
  async fetch(req, env, ctx) {
    try { return await handle(req, env, ctx); }
    catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error("error", e && e.stack || e);
      return json({ error: status === 500 ? "Something went wrong. Please try again." : e.message, ...(e.extra || {}) }, status);
    }
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(cron(env)); },
};
