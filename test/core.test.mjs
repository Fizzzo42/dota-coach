import test from "node:test";
import assert from "node:assert/strict";
import * as F from "../src/facts.js";
import { sanitizeMeta, buildPatchContext, emptyPatchContext } from "../src/meta.js";
import { validateReview } from "../src/validate.js";
import { trimMatch } from "../src/trim.js";
import { userPrompt, SYSTEM_PROMPT } from "../src/prompt.js";
import { makeMatch, AID, POP, PATCH, setup } from "./fixture.mjs";

test("helpers", () => {
  assert.equal(F.rankName(54), "Legend 4"); assert.equal(F.rankName(80), "Immortal"); assert.equal(F.rankName(0), "Unknown");
  assert.equal(F.heroName(1), "Anti-Mage"); assert.equal(F.itemName("blink"), "Blink Dagger");
  assert.equal(F.mmss(125), "2:05");
  const d = F.damageBreakdown({ npc_dota_hero_axe: 10, npc_dota_roshan: 5 });
  assert.equal(d.totals.heroes, 10); assert.equal(d.totals.roshan, 5);
  const sw = F.goldSwings([0, 0, -3000, -3000], [{ time: 100 }]);
  assert.equal(sw.length, 1); assert.ok(sw[0].you_died);
});

test("teamfight participation", () => {
  const heal = { damage: 0, healing: 240, deaths: 0, killed: {}, ability_uses: {} }, dmg = { ...heal, damage: 400 };
  assert.equal(F.participatedInTeamfight(heal), false);
  assert.equal(F.participatedInTeamfight(dmg), true);
  assert.equal(F.participatedInTeamfight({ ...heal, ability_uses: { queenofpain_blink: 1 } }), true);
  const ps = [{ account_id: 1, player_slot: 0 }, { account_id: 2, player_slot: 1 }];
  assert.equal(F.teamfightPlayer({ players: [heal, dmg] }, ps, ps[1]), dmg);
});

test("fact sheet", () => {
  const m = trimMatch(makeMatch());
  assert.equal(m.chat, undefined); assert.equal(m.players[0].personaname, undefined);
  const f = F.buildFacts(m, AID, POP);
  assert.equal(f.stats.kda, "5/3/8"); assert.equal(f.match.result, "WIN");
  assert.equal(f.teamfights.total, 1); assert.equal(f.teamfights.you_participated, 1);
  assert.equal(f.vision.observers_placed, 1);
  assert.ok(f.laning && f.throw_moments.length);
  assert.equal(F.buildFacts(makeMatch(), 2005, null).match.result, "LOSS");
  assert.ok(userPrompt(f).includes("5/3/8") && SYSTEM_PROMPT.length > 100);
});

test("patch context", async (t) => {
  t.mock.method(globalThis, "fetch", setup().fetch);
  const store = new Map(), cache = { get: async (k) => store.get(k), put: async (k, v) => store.set(k, v) };
  const meta = sanitizeMeta({ hero_stats: [{ id: 1, "7_pick": 100, "7_win": 55 }, { id: 999 }], matchups: [{ hero_id: 6, games_played: 10, wins: 4 }, { hero_id: 7, games_played: 1, wins: 5 }], current_patch: { name: PATCH, date: "2026-01-01" } });
  assert.equal(meta.hero_stats.length, 1); assert.equal(meta.matchups.length, 1);
  const c = await buildPatchContext(cache, makeMatch(), AID, meta);
  assert.equal(c.availability, "full"); assert.match(c.hero, /55\.0%/); assert.match(c.patch_changes[0], /armor/);
  assert.equal((await buildPatchContext(cache, makeMatch(), AID, null)).availability, "notes_only");
  assert.equal(emptyPatchContext(makeMatch()).availability, "unavailable");
  assert.equal(sanitizeMeta({}), null);
});

test("review validation corrects wrong numbers", () => {
  const facts = { stats: { kda: "12/12/30", kills: 12, deaths: 12, assists: 30, teamfight_participation_pct: 60, share_of_team_hero_damage_pct: 22 },
    teamfights: { total: 27, you_participated: 26, kill_participation_pct: 60 }, vision: { observers_placed: 2, sentries_placed: 0 },
    percentiles_vs_same_hero: { hero_damage_per_min: "743 (better than 48% of recent Queen of Pain games)" } };
  const c = validateReview({ headline: "You got 30 kills and were in 27/27 teamfights", grade: "B", summary: "You dealt 48% of team damage and placed 1 observer.", went_well: ["12/30/12 KDA"],
    improve: [{ title: "Fight", when: "all", evidence: "present in 27 of 27 teamfights", advice: "join all 27 teamfights", category: "teamfights" }], next_game_focus: "You only placed 1 observer" }, facts);
  assert.match(c.headline, /30 assists/); assert.match(c.headline, /26\/27/);
  assert.match(c.summary, /the 48th percentile/); assert.match(c.summary, /2 observers/);
  assert.match(c.went_well[0], /12\/12\/30/); assert.match(c.improve[0].evidence, /26 of 27/);
  const base = (focus) => ({ headline: "ok", grade: "B", summary: "ok", went_well: [], improve: [{ title: "Die less in lane", when: "0-10", evidence: "e", advice: "a", category: "deaths" }], next_game_focus: focus });
  const goal = "Place at least 3 observers and 2 sentries before 10:00";
  assert.match(validateReview(base(goal), { ...facts, vision: { observers_placed: 10, sentries_placed: 24 } }).next_game_focus, /2 sentries/);
  const core = validateReview(base("Place at least 3 observer wards before 10:00"), { ...facts, player: { role: "Pos 2 (mid)" }, focus_guidance: { role: "core", warding_is_a_real_issue: false } });
  assert.match(core.next_game_focus, /die less/i);
  const sup = validateReview(base("Place at least 3 observer wards before 10:00"), { ...facts, player: { role: "Pos 5 (hard support)" }, focus_guidance: { role: "support", warding_is_a_real_issue: true } });
  assert.match(sup.next_game_focus, /3 observer/);
});
