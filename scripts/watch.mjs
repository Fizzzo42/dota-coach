// Local auto-reviewer (runs from your own PC/IP, because OpenDota blocks Cloudflare's shared Worker IPs).
// Usage: ADMIN_SECRET=$(cat ADMIN_SECRET.txt) node scripts/watch.mjs <account_id> [--match <id>] [--loop] [--regen]
// Without --match it reviews the newest eligible match that has no review yet. --regen deletes the saved review first so it is rewritten with the current fact sheet. --loop re-checks every 10 minutes.
import { trimMatch } from "../src/trim.js";
const SITE = process.env.SITE || "https://dota-coach.fizzzo42.workers.dev", OD = "https://api.opendota.com/api";
const args = process.argv.slice(2), aid = Number(args[0]);
const opt = (k) => { const i = args.indexOf(k); return i > 0 ? args[i + 1] : null; };
if (!aid || !process.env.ADMIN_SECRET) { console.error("usage: ADMIN_SECRET=... node scripts/watch.mjs <account_id> [--match id] [--loop]"); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const od = async (path, method = "GET") => { const r = await fetch(OD + path, { method, headers: { "user-agent": "dota-coach-watch" } }); if (!r.ok) throw new Error(`OpenDota ${r.status} ${path}`); return r.json(); };
const site = async (path, body) => { const r = await fetch(SITE + path, body ? { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + process.env.ADMIN_SECRET }, body: JSON.stringify(body) } : {}); return [r.status, await r.json()]; };
async function once() {
  let mid = Number(opt("--match"));
  if (!mid) {
    const recent = await od(`/players/${aid}/recentMatches`);
    const now = Date.now() / 1000;
    const elig = recent.filter((m) => m.start_time > now - 14 * 86400 && m.duration >= 600);
    const [, st] = await site(`/api/statuses/${aid}?m=${elig.map((m) => m.match_id).join(",")}`);
    const todo = elig.find((m) => !st.statuses[m.match_id] || st.statuses[m.match_id].status === "failed");
    if (!todo) return console.log(new Date().toLocaleString(), "nothing new to review");
    mid = todo.match_id;
  }
  let match = await od(`/matches/${mid}`);
  if (!match.version) {   // the coach only reviews parsed replays (the Worker refuses unparsed ones)
    console.log("requesting parse for", mid); await od(`/request/${mid}`, "POST").catch(() => {});
    for (let i = 0; i < 45 && !match.version; i++) { await sleep(20000); match = await od(`/matches/${mid}`); }
    if (!match.version) return console.log(new Date().toLocaleString(), "replay of", mid, "still not parsed on OpenDota; will retry next time");
  }
  const me = match.players.find((p) => p.account_id === aid);
  const pop = me ? await od(`/heroes/${me.hero_id}/itemPopularity`).catch(() => null) : null;
  let meta = null;
  if (me) {
    const rad = me.player_slot < 128;
    const enemies = match.players.filter((p) => p && (p.player_slot < 128) !== rad);
    const laneOpp = enemies.filter((p) => me.lane != null && p.lane === me.lane);
    const [stats, mus, patches] = await Promise.all([
      od("/heroStats").catch(() => null),
      od(`/heroes/${me.hero_id}/matchups`).catch(() => null),
      od("/constants/patch").catch(() => null),
    ]);
    const want = new Set(match.players.map((p) => p && p.hero_id).filter(Boolean));
    const hero_stats = Array.isArray(stats) ? stats.filter((h) => want.has(h.id)).map((h) => ({ id: h.id, "7_pick": h["7_pick"] | 0, "7_win": h["7_win"] | 0, "8_pick": h["8_pick"] | 0, "8_win": h["8_win"] | 0 })) : [];
    const enemyIds = new Set(enemies.map((p) => p.hero_id));
    const matchups = Array.isArray(mus) ? mus.filter((m) => enemyIds.has(m.hero_id)).map((m) => ({ hero_id: m.hero_id, games_played: m.games_played | 0, wins: m.wins | 0 })) : [];
    const cur = Array.isArray(patches) && patches.length ? patches[patches.length - 1] : null;
    meta = { hero_stats, matchups, current_patch: cur ? { id: cur.id, name: cur.name, date: cur.date } : null };
  }
  if (args.includes("--regen")) {
    const [ds, del] = await site("/api/admin", { action: "delete_review", match_id: mid, account_id: aid });
    console.log("regen delete", ds, del);
  }
  const t = Date.now();
  const [status, res] = await site("/api/analyze", { account_id: aid, match_id: mid, match: trimMatch(match), popularity: pop, meta });
  console.log(status, res.error || `${res.analysis.status} (cached: ${res.cached}) in ${((Date.now() - t) / 1000).toFixed(1)} s -> ${SITE}/p/${aid}/m/${mid}`);
  return res;
}
do { try { await once(); } catch (e) { console.error(e.message); } if (args.includes("--loop")) await sleep(600000); } while (args.includes("--loop"));
