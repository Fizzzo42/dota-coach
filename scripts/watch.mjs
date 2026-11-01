// Local auto-reviewer (runs from your own PC/IP, because OpenDota blocks Cloudflare's shared Worker IPs).
// Usage: ADMIN_SECRET=$(cat ADMIN_SECRET.txt) node scripts/watch.mjs <account_id> [--match <id>] [--loop]
// Without --match it reviews the newest eligible match that has no review yet. --loop re-checks every 10 minutes.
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
  const t = Date.now();
  const [status, res] = await site("/api/analyze", { account_id: aid, match_id: mid, match: trimMatch(match), popularity: pop });
  console.log(status, res.error || `${res.analysis.status} (cached: ${res.cached}) in ${((Date.now() - t) / 1000).toFixed(1)} s -> ${SITE}/p/${aid}/m/${mid}`);
  return res;
}
do { try { await once(); } catch (e) { console.error(e.message); } if (args.includes("--loop")) await sleep(600000); } while (args.includes("--loop"));
