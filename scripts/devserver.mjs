// Local dev server: runs dist/worker.js in Node with a SQLite-backed D1 shim and a mock AI (no Cloudflare, no AI cost).
// Usage: node scripts/build.mjs && node scripts/devserver.mjs [port]   (Turnstile is off locally)
import Database from "better-sqlite3";
import fs from "fs";
import http from "http";
const W = (await import("../dist/worker.js?" + Date.now())).default;
const db = new Database(process.env.DEV_DB || ":memory:");
db.exec(fs.readFileSync("src/schema.sql", "utf8"));
const D1 = { async batch(sts) { const out = []; for (const st of sts) out.push(st._reader ? await st.all() : await st.run()); return out; }, prepare(sql) { let n = 0; const conv = sql.replace(/\?(\d*)/g, (_, d) => { n = d ? +d : n + 1; return "@p" + n; }); let args = [{}]; const st = { get _reader() { return db.prepare(conv).reader; },
  bind(...a) { const o = {}; a.forEach((x, i) => { if (conv.includes("@p" + (i + 1))) o["p" + (i + 1)] = typeof x === "boolean" ? (x ? 1 : 0) : x; }); args = [o]; return st; },
  async first() { const s = db.prepare(conv); return s.reader ? s.get(...args) ?? null : (s.run(...args), null); },
  async all() { return { results: db.prepare(conv).all(...args) }; },
  async run() { const s = db.prepare(conv); if (s.reader) { s.all(...args); return { meta: { changes: 1 } }; } const r = s.run(...args); return { meta: { changes: r.changes } }; } }; return st; } };
const AI = { async run(model, inp) { await new Promise((r) => setTimeout(r, 2500)); const prev = inp.messages[1].content.includes("previous_reviews");
  return { choices: [{ message: { content: JSON.stringify({ headline: "Solid farm, but four avoidable deaths decided the mid game", grade: "C+", summary: "(Local mock review.) You won your lane but lost the map between 15 and 25 minutes after being caught alone twice.",
    went_well: ["Lane won by 600 gold at 10:00", "Good stacking: 5 camps"], improve: [{ title: "Stop farming alone on the enemy side", category: "deaths", when: "17:40", evidence: "Died at 17:40 and 21:05 outside teamfights", advice: "Check the minimap before entering the enemy jungle." }, { title: "Place observers before fights", category: "vision", when: "15-25 min", evidence: "2 observers between 10 and 20 min", advice: "Keep observers on cooldown." }, { title: "Get your first item earlier", category: "itemization", when: "0-20 min", evidence: "First item at 21:30", advice: "Skip extra components." }],
    progress: prev ? "Fewer deaths than in your last reviewed game (4 vs 9). Vision is still the recurring issue." : undefined,
    next_game_focus: "Have 3 observers placed before 10:00" }) } }], usage: { prompt_tokens: 3000, completion_tokens: 1500, neurons: 230 } }; } };
const env = { DB: D1, AI, SESSION_KEY: "dev", ADMIN_SECRET: "dev-admin" };
const port = Number(process.argv[2] || 8787);
http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const r = await W.fetch(new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers: { ...req.headers, "cf-connecting-ip": "127.0.0.1" }, body: req.method === "GET" || req.method === "HEAD" ? undefined : body, duplex: "half" }), env, { waitUntil(p) { Promise.resolve(p).catch((e) => console.error(e)); } });
  const h = Object.fromEntries(r.headers);
  res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log("dev server on http://localhost:" + port));
