// Local smoke test: runs the bundled worker in Node with a SQLite-backed D1 shim and a mock AI binding.
import Database from "better-sqlite3";
import fs from "fs";
const W = (await import("../dist/worker.js")).default;
const db = new Database(":memory:");
db.exec(fs.readFileSync("src/schema.sql", "utf8"));
const D1 = { async batch(sts) { const out = []; for (const st of sts) out.push(st._reader ? await st.all() : await st.run()); return out; }, prepare(sql) { let n = 0; const conv = sql.replace(/\?(\d*)/g, (_, d) => { n = d ? +d : n + 1; return "@p" + n; }); let args = [{}]; const st = { get _reader() { return db.prepare(conv).reader; },
  bind(...a) { const o = {}; a.forEach((x, i) => { if (conv.includes("@p" + (i + 1))) o["p" + (i + 1)] = typeof x === "boolean" ? (x ? 1 : 0) : x; }); args = [o]; return st; },
  async first() { const s = db.prepare(conv); return s.reader ? s.get(...args) ?? null : (s.run(...args), null); },
  async all() { return { results: db.prepare(conv).all(...args) }; },
  async run() { const s = db.prepare(conv); if (s.reader) { s.all(...args); return { meta: { changes: 1 } }; } const r = s.run(...args); return { meta: { changes: r.changes } }; } }; return st; } };

const assert = (await import("node:assert/strict")).default;
let reads=0;
const env={DB:{prepare(sql){reads++;return D1.prepare(sql)},batch(sts){return D1.batch(sts)}},AI:{run(){throw Error("must not call AI")}}};
const call=async(q="")=>{const r=await W.fetch(new Request("https://test/api/limits"+q),env,{});return [r.status,await r.json()]};
let [status,q]=await call("?player=88367668");
assert.equal(status,200);
assert.equal(reads,3); // stale-running sweep, counters, completed-today count
assert.equal(q.player_reviews_remaining,6);assert.equal(q.site_reviews_remaining_approx,20);
assert.equal(new Date(q.resets_at).getUTCHours(),0);
const d=new Date().toISOString().slice(0,10);
const put=(k,v)=>db.prepare("INSERT OR REPLACE INTO counters(k,v,exp) VALUES(?,?,0)").run(k,v);
put(`pl:${d}:88367668`,6);put(`ai:neu:${d}`,7400);
[,q]=await call("?player=88367668");assert.equal(q.player_reviews_remaining,0);assert.equal(q.site_reviews_remaining_approx,0);
put(`ai:neu:${d}`,0);put(`ai:cnt:${d}`,29);
[,q]=await call();assert.equal(q.site_reviews_remaining_approx,1);assert.equal(q.player_reviews_remaining,null);
put("ai:force_exhausted",Date.now()/1000+3600);
[,q]=await call();assert.equal(q.site_reviews_remaining_approx,0);
assert.deepEqual(Object.keys(q).sort(),["player_reviews_remaining","resets_at","site_reviews_remaining_approx"]);
assert.equal((await call("?player=nope"))[0],400);

// One completed review plus a leftover reserved slot (the 20→17 display bug):
// 342 settled neurons + 700 never-settled reserve, and ai:cnt=2. Remaining must
// drop by 1 (to 19), not by 3, because only one review finished.
put("ai:force_exhausted",0);
put(`ai:neu:${d}`,1042.285);
put(`ai:cnt:${d}`,2);
const start=Math.floor(Date.parse(d+"T00:00:00Z")/1000)+3600;
db.prepare("INSERT INTO analyses(match_id,account_id,status,hero_id,start_time,source,attempts,created_at,updated_at,neurons) VALUES(1,1,'done',1,?,?,1,?,?,?)")
  .run(start,"manual",start,start,342.285);
[,q]=await call();
assert.equal(q.site_reviews_remaining_approx,19);

// A stale running row with saved refund slots is marked failed and refunded
// when /api/limits is read, so the leftover reserve does not keep counting.
const now=Math.floor(Date.now()/1000);
db.prepare("INSERT INTO analyses(match_id,account_id,status,hero_id,start_time,source,attempts,created_at,updated_at) VALUES(2,2,'running',1,?,?,1,?,?)")
  .run(start,"manual",now-200,now-200);
db.prepare("INSERT OR REPLACE INTO cache(k,v,exp) VALUES(?,?,?)").run("slots:2:2", JSON.stringify({aid:2,ipH:"x",sid:"s",site:true,releaseReserve:true}), now+7200);
put(`pl:${d}:2`,1);
[,q]=await call("?player=2");
assert.equal(q.site_reviews_remaining_approx,19);
assert.equal(q.player_reviews_remaining,6);
assert.equal(db.prepare("SELECT status FROM analyses WHERE match_id=2 AND account_id=2").get().status,"failed");
assert.equal(db.prepare("SELECT v FROM counters WHERE k=?").get(`ai:cnt:${d}`).v,1);
assert.ok(Math.abs(db.prepare("SELECT v FROM counters WHERE k=?").get(`ai:neu:${d}`).v - 342.285) < 0.01);

console.log("Quota tests passed: remaining drops by 1 per completed review, stale running refunded on read, no AI or private fields.");
