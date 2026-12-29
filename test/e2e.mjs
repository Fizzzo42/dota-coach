import assert from "node:assert/strict";
import { serve, launch, openPage, makeCtx, until } from "./harness.mjs";
import { setup, makeMatch, W, AID, MID, POP, PATCH, PATCH_ID, REVIEW, now } from "./fixture.mjs";

const browser = await launch();
const curve = (v) => [0.1, 0.25, 0.5, 0.75, 0.9].map((percentile, i) => ({ percentile, value: v * (0.5 + i / 4) }));

function opendota(u) {
  const p = u.pathname.replace(/^\/api/, "");
  const profile = { account_id: AID, personaname: "Tester", avatarfull: "https://avatars.steamstatic.com/a.jpg" };
  const match = (id) => makeMatch(id, AID, { start_time: now() - 7200 - (id - MID) * 4000, ...(id === MID + 2 ? { version: null, od_data: { has_api: true, has_parsed: false } } : {}) });
  let m;
  if (p === "/search") return [{ ...profile, similarity: 1, last_match_time: new Date().toISOString() }];
  if (/^\/players\/\d+$/.test(p)) return { profile, rank_tier: 54 };
  if (/^\/players\/\d+\/matches$/.test(p)) return Array.from({ length: 12 }, (_, i) => { const x = match(MID + i), me = x.players[0]; return { ...me, match_id: x.match_id, start_time: x.start_time, duration: x.duration, radiant_win: i % 2 === 0, version: x.version, game_mode: 22, lobby_type: 7, hero_id: (i % 10) + 1, average_rank: 54 }; });
  if ((m = /^\/matches\/(\d+)$/.exec(p))) return match(+m[1]);
  if (p.startsWith("/request/")) return { job: { jobId: 1 } };
  if (p === "/heroStats") return Array.from({ length: 10 }, (_, i) => ({ id: i + 1, "7_pick": 1000, "7_win": 520, "8_pick": 0, "8_win": 0, pub_pick: 5000, pub_win: 2500 }));
  if (p === "/constants/patch") return [{ id: PATCH_ID, name: PATCH, date: "2026-01-01T00:00:00Z" }];
  if (p.endsWith("/itemPopularity")) return POP;
  if (p.endsWith("/matchups")) return [{ hero_id: 6, games_played: 100, wins: 55 }];
  if (p === "/benchmarks") return { result: { gold_per_min: curve(500), xp_per_min: curve(600), kills_per_min: curve(0.2), last_hits_per_min: curve(6), hero_damage_per_min: curve(600), hero_healing_per_min: curve(10), tower_damage: curve(3000) } };
  throw new Error("unmocked OpenDota call " + p);
}

try {
  for (const kind of ["desktop", "mobile"]) {
    const s = setup();
    globalThis.fetch = (u, o) => s.fetch(String(u).replace("/id/Tester", "/id/known"), o);
    const srv = await serve((r) => W.fetch(r, s.env, makeCtx()));
    const unmocked = [];
    const route = async (r, u) => {
      if (u.hostname !== "api.opendota.com") return false;
      let body = {};
      try { body = opendota(u); } catch (e) { unmocked.push(e.message); }
      await r.fulfill({ json: body, headers: { "access-control-allow-origin": "*" } });
      return true;
    };
    const t = await openPage(browser, kind, { route, context: { permissions: ["clipboard-read", "clipboard-write"], acceptDownloads: true } });
    const { page } = t;
    try {
      await page.goto(srv.url + "/");
      await page.fill("#hq", "Tester");
      await page.locator("#hhits", { hasText: "Tester" }).waitFor();
      await page.fill("#hq", String(AID));
      if (kind === "mobile") await page.press("#hq", "Enter"); else await page.click("#hb");
      await page.waitForURL((u) => u.pathname === "/p/" + AID);
      await page.locator("#mlist a").first().waitFor();
      const visible = () => page.locator("#mlist a:visible").count();
      const all = await visible();
      await page.click('.mfilter [data-f="parse"]');
      await until(async () => (await visible()) === 1, "needs-parse filter");
      await page.click('.mfilter [data-f="all"]');
      await until(async () => (await visible()) === all, "all filter");
      if (await page.locator("#morehero").count()) await page.click("#morehero");
      await page.click("#watch");
      await page.locator("#watch", { hasText: "Auto-review on" }).waitFor();
      await page.click("#watch");
      await page.locator("#watch", { hasText: "Auto-review new games" }).waitFor();

      await page.click('#mlist a[href$="/m/' + MID + '"]');
      await page.locator("#tabs").waitFor();
      for (const k of ["overview", "laning", "economy", "items", "deaths", "vision", "board", "coach"]) {
        await page.click("#tab-" + k);
        await page.locator("#pane-" + k).waitFor();
        assert.ok((await page.locator("#pane-" + k).innerText()).trim().length > 20, k + " pane has content");
        if (k === "vision" && (await page.locator("#vnext").isVisible())) { await page.click("#vnext"); await page.click("#vprev"); }
      }
      await page.click("#go");
      await page.getByText(REVIEW.headline).first().waitFor({ timeout: 30000 });
      assert.equal(s.ai, 1);
      await page.click("#copylink");
      const dl = page.waitForEvent("download");
      await page.click("#savecard");
      assert.match((await dl).suggestedFilename(), /\.png$/);

      await page.goto(srv.url + "/p/" + AID + "/m/" + (MID + 2));
      await page.click("#preq");
      await until(() => page.locator("#preq").isDisabled(), "parse requested");

      s.db.prepare("DELETE FROM cache WHERE k LIKE 'recent_reviews:%'").run();
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
      await page.goto(srv.url + "/?fresh=1");
      await page.locator("#recent-ai-list a").first().click();
      await page.getByText(REVIEW.headline).first().waitFor();

      await page.goto(srv.url + "/admin");
      await page.fill("#s", "test-admin");
      await page.click("#f button");
      await page.locator("#o pre").waitFor();
      assert.deepEqual(unmocked, []);
      t.assertClean();
      console.log("PASS e2e", kind);
    } catch (e) {
      console.error(t.errors, unmocked, (await page.locator("body").innerText()).slice(0, 1500));
      throw e;
    } finally { await t.close(); await srv.close(); }
  }
} finally { await browser.close(); }
