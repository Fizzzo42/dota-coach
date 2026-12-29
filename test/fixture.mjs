// Fully synthetic OpenDota data and a mocked Worker environment.
import fs from "node:fs";
import { createD1 } from "./d1.mjs";
import { makeCtx } from "./harness.mjs";
import { HEROES, PATCHES } from "../src/constants.js";

export const W = (await import("../dist/worker.js")).default;
export const AID = 1234567, MID = 8000000001;
export const now = () => Math.floor(Date.now() / 1000);
export const [PATCH_ID, PATCH] = PATCHES.at(-1);
const unit = (i) => "npc_dota_hero_" + HEROES[i + 1].k;
const series = (f) => Array.from({ length: 31 }, (_, i) => f(i));

export function makeMatch(mid = MID, aid = AID, o = {}) {
  const players = Array.from({ length: 10 }, (_, i) => {
    const foe = unit(i < 5 ? i + 5 : i - 5), slot = i < 5 ? i : 128 + i - 5;
    return {
      account_id: i === 0 ? aid : 2000 + i, personaname: "Persona" + i, player_slot: slot, hero_id: i + 1, isRadiant: i < 5,
      kills: 5, deaths: 3, assists: 8, last_hits: 180, denies: 10, gold_per_min: 500 - i * 10, xp_per_min: 600, level: 20,
      hero_damage: 18000, tower_damage: 3000, hero_healing: 0, net_worth: 15000, gold: 900, rank_tier: 54, party_size: 1, leaver_status: 0,
      item_0: 1, item_1: 63, item_2: 0, item_3: 0, item_4: 0, item_5: 0, backpack_0: 0, backpack_1: 0, backpack_2: 0, item_neutral: 0,
      lane: (i % 3) + 1, lane_role: (i % 3) + 1, is_roaming: false, position_est: (i % 5) + 1, lane_efficiency_pct: 70,
      gold_t: series((m) => m * 500), xp_t: series((m) => m * 600), lh_t: series((m) => m * 6), dn_t: series((m) => Math.floor(m / 3)),
      kills_log: [300, 700, 900, 1200, 1500].map((time) => ({ time, key: foe })),
      deaths_log: [500, 1000, 1300].map((time) => ({ time, key: foe, gold_lost: 100, gold_fed: 300, time_dead: 30 })),
      killed_by: { [foe]: 3 },
      purchase_log: [{ time: -80, key: "tango" }, { time: 400, key: "power_treads" }, { time: 900, key: "blink" }, { time: 1400, key: "black_king_bar" }],
      obs_log: [{ time: 200, type: "obs_log", x: 120, y: 130, ehandle: 1, player_slot: slot }],
      obs_left_log: [{ time: 400, type: "obs_left_log", x: 120, y: 130, ehandle: 1, attackername: foe }],
      sen_log: [{ time: 250, type: "sen_log", x: 120, y: 130, ehandle: 2 }], sen_left_log: [{ time: 600, ehandle: 2 }],
      obs_placed: 1, sen_placed: 1, purchase_ward_observer: 1, purchase_ward_sentry: 1, observer_kills: 0, sentry_kills: 0,
      camps_stacked: 2, runes: { 0: 1 }, buyback_log: [{ time: 1310, slot: i, player_slot: slot }], stuns: 12.5,
      teamfight_participation: 0.6, actions_per_min: 150, life_state_dead: 90,
      damage: { [foe]: 18000, npc_dota_creep_badguys_melee: 20000, npc_dota_badguys_tower1_mid: 3000 }, damage_taken: { [foe]: 9000 },
      gold_reasons: { 12: 3000, 13: 8000 }, ability_uses: { antimage_blink: 20 }, ability_upgrades_arr: [5003, 5004, 5003],
      ability_targets: { antimage_mana_void: { [foe]: 2 } }, item_uses: { blink: 10 },
      benchmarks: { gold_per_min: { raw: 500, pct: 0.6 }, xp_per_min: { raw: 600, pct: 0.5 }, hero_damage_per_min: { raw: 600, pct: 0.4 } },
    };
  });
  return {
    version: 22, match_id: mid, radiant_win: true, duration: 1800, start_time: now() - 7200, game_mode: 22, lobby_type: 7, patch: PATCH_ID,
    radiant_score: 25, dire_score: 15, first_blood_time: 300, od_data: { has_api: true, has_parsed: true }, chat: [{ key: "hi" }],
    radiant_gold_adv: series((m) => (m >= 17 && m < 20 ? -2000 : m * 150)),
    objectives: [{ time: 300, type: "CHAT_MESSAGE_FIRSTBLOOD", key: "5", slot: 0, player_slot: 0 }, { time: 800, type: "building_kill", unit: unit(0), key: "npc_dota_badguys_tower1_mid", slot: 0, player_slot: 0 }, { time: 1500, type: "CHAT_MESSAGE_ROSHAN_KILL", team: 2 }],
    teamfights: [{ start: 980, end: 1030, last_death: 1010, deaths: 3, players: players.map((_, i) => ({ deaths: i % 3 === 0 ? 1 : 0, buybacks: 0, damage: 800, healing: 0, gold_delta: 100, xp_delta: 100, xp_start: 0, xp_end: 100, killed: {}, deaths_pos: {}, ability_uses: {}, item_uses: {} })) }],
    players, ...o,
  };
}
export const POP = { start_game_items: { 44: 100 }, early_game_items: { 63: 90 }, mid_game_items: { 1: 80 }, late_game_items: { 116: 70 } };
export const REVIEW = { headline: "Fixture headline about tempo", grade: "B+", summary: "A steady game with a few costly deaths.", went_well: ["Consistent farming"],
  improve: [["Avoid solo dives", "deaths"], ["Farm faster early", "farming"], ["Join fights sooner", "teamfights"]].map(([title, category]) => ({ title, category, when: "10-20 min", evidence: "Fixture evidence", advice: "Fixture advice" })),
  next_game_focus: "Keep a teleport ready" };

export function setup() {
  const DB = createD1(fs.readFileSync("src/schema.sql", "utf8"));
  const s = { ai: 0, mode: [], od: {}, calls: [] };
  const AI = { async run() {
    s.ai++;
    const mode = s.mode.shift();
    if (mode === "throw") throw new Error("model timed out");
    return { choices: [{ message: { content: mode === "junk" ? "!!!!" : JSON.stringify(REVIEW) } }], usage: { prompt_tokens: 3000, completion_tokens: 1500, neurons: 230 } };
  } };
  const env = { DB, AI, SESSION_KEY: "test-key", ADMIN_SECRET: "test-admin" };
  s.fetch = async (u, o) => {
    u = String(u); s.calls.push(u);
    let m;
    if ((m = /opendota\.com\/api\/matches\/(\d+)/.exec(u))) return s.od[m[1]] ? Response.json(s.od[m[1]]) : new Response("{}", { status: 429 });
    if (/opendota\.com\/api\/players\//.test(u)) return Response.json({ profile: { personaname: "Tester", avatarfull: "https://avatars.steamstatic.com/a.jpg" } });
    if (u.includes("steamcommunity.com/id/known")) return new Response("<steamID64>" + (76561197960265728n + BigInt(AID)) + "</steamID64>");
    if (u.includes("siteverify")) return Response.json({ success: o.body.get("response") === "good" });
    if (u.includes("patchnoteslist")) return Response.json({ patches: [{ patch_number: PATCH }] });
    if (u.includes("patchnotes?")) return Response.json({ heroes: [{ hero_id: 1, hero_notes: [{ note: "Base armor increased by 1" }] }] });
    return new Response("{}", { status: 404 });
  };
  let n = 0;
  s.env = env; s.db = DB.sqlite;
  s.raw = async (path, { body, ip, admin, headers = {}, method } = {}) => {
    const ctx = makeCtx();
    const h = { "cf-connecting-ip": ip || "10.0." + Math.floor(++n / 250) + "." + (n % 250), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(admin ? { authorization: "Bearer test-admin" } : {}), ...headers };
    const r = await W.fetch(new Request("https://x.test" + path, { method: method || (body !== undefined ? "POST" : "GET"), headers: h, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }), env, ctx);
    await ctx.drain();
    return r;
  };
  s.call = async (path, o) => { const r = await s.raw(path, o); return { status: r.status, ...(await r.json()) }; };
  s.analyze = async (mid = MID, aid = AID, match = makeMatch(mid, aid), o = {}) => {
    const r = await s.call("/api/analyze", { body: { account_id: aid, match_id: mid, match, popularity: POP }, ...o });
    return r.pending ? { ...r, ...(await s.call("/api/analysis/" + mid + "/" + aid)) } : r;
  };
  return s;
}
