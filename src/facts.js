// Builds a compact, numbers-only fact sheet for one player's slot in an OpenDota match.
// Only game data goes in (hero/item/ability names from constants, numbers). Never persona names, chat, or other free text.
import { HEROES, ITEMS, ITEM_IDS, ABILITIES, ABILITY_KEYS, PATCHES } from "./constants.js";

const RANKS = ["Uncalibrated", "Herald", "Guardian", "Crusader", "Archon", "Legend", "Ancient", "Divine", "Immortal"];
export function rankName(rt) {
  if (!rt || rt < 10) return "Unknown";
  const t = Math.floor(rt / 10), s = rt % 10;
  if (t >= 8) return "Immortal";
  return `${RANKS[t] || "Unknown"}${s ? " " + s : ""}`;
}
export const heroName = (id) => (HEROES[id] && HEROES[id].n) || `Hero #${Number(id) || 0}`;
const heroByKey = {};
for (const [id, h] of Object.entries(HEROES)) heroByKey[h.k] = h.n;
const safeKey = (k) => (typeof k === "string" && /^[a-z0-9_]{1,64}$/.test(k) ? k : null);
function unitName(key) {
  if (typeof key !== "string") return "unknown";
  if (key.startsWith("npc_dota_hero_")) return heroByKey[key.slice(14)] || "a hero";
  if (/tower/.test(key)) return "tower";
  if (/roshan/.test(key)) return "Roshan";
  if (/creep|siege|flagbearer/.test(key)) return "creeps";
  if (/neutral/.test(key)) return "neutral creeps";
  if (/lone_druid_bear/.test(key)) return "Spirit Bear";
  return "other unit";
}
export const itemName = (k) => { k = safeKey(k); return k ? (ITEMS[k] ? ITEMS[k][0] : k.replace(/_/g, " ")) : "?"; };
const itemCost = (k) => (ITEMS[k] ? ITEMS[k][1] : 0);
const itemById = (id) => (id ? ITEM_IDS[id] || null : null);
export const mmss = (s) => {
  s = Math.round(Number(s) || 0); const neg = s < 0; s = Math.abs(s);
  return `${neg ? "-" : ""}${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const r1 = (x) => Math.round((Number(x) || 0) * 10) / 10;
const pct = (x) => Math.round((Number(x) || 0) * 100);
const at = (arr, i) => (Array.isArray(arr) && arr.length ? arr[Math.min(i, arr.length - 1)] : null);
const LANE = { 1: "bottom", 2: "mid", 3: "top", 4: "jungle", 5: "jungle" };
const LANE_ROLE = { 1: "safe lane", 2: "mid lane", 3: "off lane", 4: "jungle" };
const POS = { 1: "Pos 1 (carry)", 2: "Pos 2 (mid)", 3: "Pos 3 (offlane)", 4: "Pos 4 (soft support)", 5: "Pos 5 (hard support)" };
const GAME_MODES = { 1: "All Pick", 2: "Captains Mode", 3: "Random Draft", 4: "Single Draft", 5: "All Random", 16: "Captains Draft", 18: "Ability Draft", 22: "All Pick", 23: "Turbo" };
const LOBBY = { 0: "Unranked/Normal", 7: "Ranked", 1: "Practice", 2: "Tournament" };
const RUNES = { 0: "Double Damage", 1: "Haste", 2: "Illusion", 3: "Invisibility", 4: "Regeneration", 5: "Bounty", 6: "Arcane", 7: "Water", 8: "Wisdom", 9: "Shield" };
const BUILDING = (k) => {
  const m = /npc_dota_(goodguys|badguys)_(tower|melee_rax|range_rax|fort)(\d)?_?(top|mid|bot)?/.exec(k || "");
  if (!m) return null;
  return `${m[1] === "goodguys" ? "Radiant" : "Dire"} ${m[2] === "tower" ? "T" + (m[3] || "") : m[2] === "fort" ? "Ancient" : m[2].replace("_", " ")}${m[4] ? " " + m[4] : ""}`;
};
const isRad = (p) => p.player_slot < 128;

// position estimate when OpenDota didn't give one
function estimatePos(p, team) {
  if (p.position_est >= 1 && p.position_est <= 5) return p.position_est;
  if (p.lane_role === 2) return 2;
  const sorted = [...team].sort((a, b) => (b.gold_per_min || 0) - (a.gold_per_min || 0));
  const rank = sorted.indexOf(p);
  if (p.lane_role === 1) return rank <= 1 ? 1 : 5;
  if (p.lane_role === 3) return rank <= 2 ? 3 : 4;
  return [1, 2, 3, 4, 5][rank] || 5;
}
function mapSide(x, y, radiant) {
  if (x == null || y == null) return null;
  const d = x + y - 256;
  if (Math.abs(d) < 10) return "river";
  const radHalf = d < 0;
  return radHalf === radiant ? "own half of the map" : "enemy half of the map";
}
const KEY_ITEM_MIN_COST = 1000;
const IGNORE_ITEMS = new Set(["tpscroll", "ward_observer", "ward_sentry", "ward_dispenser", "smoke_of_deceit", "dust", "tango", "clarity", "flask", "enchanted_mango", "faerie_fire", "branches", "blood_grenade", "famango", "tome_of_knowledge", "cheese", "aegis", "refresher_shard"]);

export function buildFacts(match, accountId, popularity) {
  const players = Array.isArray(match.players) ? match.players : [];
  const me = players.find((p) => Number(p.account_id) === Number(accountId));
  if (!me) return null;
  const parsed = !!(match.version || (match.od_data && match.od_data.has_parsed));
  const rad = isRad(me);
  const allies = players.filter((p) => isRad(p) === rad);
  const enemies = players.filter((p) => isRad(p) !== rad);
  const dur = match.duration || 0;
  const win = rad === !!match.radiant_win;
  const pos = estimatePos(me, allies);
  const patch = (PATCHES.find((p) => p[0] === match.patch) || [0, "unknown"])[1];
  const h = HEROES[me.hero_id] || {};
  const tsign = rad ? 1 : -1; // radiant_gold_adv is radiant minus dire

  const F = {
    data_quality: parsed ? "full replay parse" : "basic stats only (replay not parsed: no lane/timing/ward/death details available)",
    match: {
      patch, mode: GAME_MODES[match.game_mode] || `mode ${match.game_mode}`, lobby: LOBBY[match.lobby_type] || "other",
      duration: mmss(dur), result: win ? "WIN" : "LOSS", side: rad ? "Radiant" : "Dire",
      score: `${rad ? match.radiant_score : match.dire_score}-${rad ? match.dire_score : match.radiant_score} (team kills vs enemy kills)`,
      first_blood: match.first_blood_time != null ? mmss(match.first_blood_time) : undefined,
    },
    player: {
      hero: heroName(me.hero_id), hero_abilities: h.ab || [], hero_roles: h.r, primary_attr: h.a, attack: h.t,
      role: POS[pos] + (me.position_est ? "" : " (estimated)"),
      lane: me.lane_role ? `${LANE_ROLE[me.lane_role]} (${LANE[me.lane] || "?"})` + (me.is_roaming ? ", roaming" : "") : undefined,
      rank: rankName(me.rank_tier), party_size: me.party_size || undefined,
      abandoned: me.leaver_status > 1 ? true : undefined,
    },
    stats: {
      kda: `${me.kills}/${me.deaths}/${me.assists}`, level: me.level, net_worth: me.net_worth,
      gpm: me.gold_per_min, xpm: me.xp_per_min, last_hits: me.last_hits, denies: me.denies,
      hero_damage: me.hero_damage, tower_damage: me.tower_damage, hero_healing: me.hero_healing || undefined,
      stun_seconds: me.stuns != null ? r1(me.stuns) : undefined,
      teamfight_participation_pct: me.teamfight_participation != null ? pct(me.teamfight_participation) : undefined,
      time_dead: me.life_state_dead != null ? mmss(me.life_state_dead) : undefined,
      apm: me.actions_per_min || undefined,
      courier_kills: me.courier_kills || undefined, roshan_kills: me.roshan_kills || undefined,
      creep_stacks: me.camps_stacked != null ? me.camps_stacked : undefined,
      aghanims_scepter: me.aghanims_scepter ? true : undefined, aghanims_shard: me.aghanims_shard ? true : undefined,
    },
  };
  if (me.benchmarks) {
    const b = {};
    for (const [k, v] of Object.entries(me.benchmarks)) {
      if (!v || v.pct == null) continue;
      b[k] = `${r1(v.raw)} (better than ${pct(v.pct)}% of recent ${heroName(me.hero_id)} games)`;
    }
    F.percentiles_vs_same_hero = b;
  }
  // team context
  const teamDmg = allies.reduce((s, p) => s + (p.hero_damage || 0), 0) || 1;
  const teamNW = allies.reduce((s, p) => s + (p.net_worth || 0), 0) || 1;
  F.stats.share_of_team_hero_damage_pct = Math.round(((me.hero_damage || 0) / teamDmg) * 100);
  F.stats.share_of_team_net_worth_pct = Math.round(((me.net_worth || 0) / teamNW) * 100);

  const pInfo = (p) => ({
    hero: heroName(p.hero_id), role: POS[estimatePos(p, isRad(p) === rad ? allies : enemies)],
    kda: `${p.kills}/${p.deaths}/${p.assists}`, nw: p.net_worth, gpm: p.gold_per_min,
    items: [p.item_0, p.item_1, p.item_2, p.item_3, p.item_4, p.item_5].map(itemById).filter(Boolean).map(itemName),
  });
  F.allies = allies.filter((p) => p !== me).map(pInfo);
  F.enemies = enemies.map(pInfo);
  F.final_items = [me.item_0, me.item_1, me.item_2, me.item_3, me.item_4, me.item_5].map(itemById).filter(Boolean).map(itemName);
  const bp = [me.backpack_0, me.backpack_1, me.backpack_2].map(itemById).filter(Boolean).map(itemName);
  if (bp.length) F.backpack = bp;
  const neu = itemById(me.item_neutral); if (neu) F.neutral_item = itemName(neu);

  if (parsed) {
    // laning (first 10 minutes)
    const t10 = Math.min(10, Math.floor(dur / 60));
    const laneMates = allies.filter((p) => p !== me && p.lane === me.lane && me.lane);
    const laneOpp = enemies.filter((p) => p.lane === me.lane && me.lane);
    const nw10 = (p) => at(p.gold_t, t10);
    const lane = {
      minute: t10,
      me: { lh: at(me.lh_t, t10), dn: at(me.dn_t, t10), gold: nw10(me), xp: at(me.xp_t, t10) },
      lane_efficiency_pct: me.lane_efficiency_pct,
      lane_partners: laneMates.map((p) => ({ hero: heroName(p.hero_id), lh: at(p.lh_t, t10), gold: nw10(p) })),
      lane_opponents: laneOpp.map((p) => ({ hero: heroName(p.hero_id), lh: at(p.lh_t, t10), dn: at(p.dn_t, t10), gold: nw10(p), xp: at(p.xp_t, t10) })),
    };
    const sum = (arr) => arr.reduce((s, p) => s + (nw10(p) || 0), 0);
    if (laneOpp.length) {
      const diff = sum([me, ...laneMates]) - sum(laneOpp);
      lane.lane_gold_diff_at_10 = diff;
      lane.verdict = diff > 1200 ? "lane won clearly" : diff > 400 ? "lane slightly won" : diff < -1200 ? "lane lost clearly" : diff < -400 ? "lane slightly lost" : "lane roughly even";
    }
    const k10 = (me.kills_log || []).filter((k) => k.time < 600).length;
    const d10 = (me.deaths_log || []).filter((d) => d.time < 600).length;
    lane.kills_before_10 = k10; lane.deaths_before_10 = d10;
    F.laning = lane;
    // benchmarks per minute
    const tl = {};
    for (const m of [5, 10, 15, 20, 25, 30, 40]) {
      if (m * 60 > dur) break;
      tl[`${m}min`] = { lh: at(me.lh_t, m), gold: at(me.gold_t, m), xp: at(me.xp_t, m),
        team_gold_lead: Array.isArray(match.radiant_gold_adv) ? tsign * (at(match.radiant_gold_adv, m) || 0) : undefined };
    }
    F.timeline = tl;
    // game flow
    if (Array.isArray(match.radiant_gold_adv) && match.radiant_gold_adv.length) {
      const adv = match.radiant_gold_adv.map((x) => tsign * x);
      const mx = Math.max(...adv), mn = Math.min(...adv);
      F.game_flow = { max_team_gold_lead: mx, at: mmss(adv.indexOf(mx) * 60), max_team_gold_deficit: mn, deficit_at: mmss(adv.indexOf(mn) * 60), final_team_gold_diff: adv[adv.length - 1] };
    }
    // objectives
    const obj = [];
    for (const o of match.objectives || []) {
      if (o.type === "building_kill") { const b = BUILDING(o.key); if (b && /T1|T2|T3|rax|Ancient/.test(b)) obj.push(`${mmss(o.time)} ${b} destroyed`); }
      else if (o.type === "CHAT_MESSAGE_ROSHAN_KILL") obj.push(`${mmss(o.time)} Roshan killed by ${o.team === 2 ? "Radiant" : "Dire"}`);
      else if (o.type === "CHAT_MESSAGE_AEGIS") obj.push(`${mmss(o.time)} Aegis picked up (${(o.player_slot < 128) === rad ? "your team" : "enemy"})`);
    }
    if (obj.length) F.objectives = obj.slice(0, 30);
    // items with timings
    const firstBuy = {}; const buys = [];
    for (const it of me.purchase_log || []) {
      const k = safeKey(it.key); if (!k || IGNORE_ITEMS.has(k)) continue;
      if (firstBuy[k] != null) continue; firstBuy[k] = it.time;
      const c = itemCost(k);
      if (c >= KEY_ITEM_MIN_COST || /boots|treads|phase|tranquil|arcane|wand|bracer|wraith|null_talisman|soul_ring/.test(k)) buys.push(`${mmss(it.time)} ${itemName(k)}`);
    }
    F.item_timings = buys.slice(0, 22);
    const start = (me.purchase_log || []).filter((it) => it.time <= 0).map((it) => itemName(it.key));
    if (start.length) F.starting_items = start;
    const wardsBought = { observer: me.purchase_ward_observer || 0, sentry: me.purchase_ward_sentry || 0 };
    // item & ability usage
    if (me.item_uses) {
      const iu = {};
      for (const [k, v] of Object.entries(me.item_uses)) { const sk = safeKey(k); if (sk && !/ward|tango|mango|clarity|flask|famango|branches/.test(sk)) iu[itemName(sk)] = v; }
      F.item_uses = iu;
    }
    if (me.ability_uses) {
      const au = {};
      for (const [k, v] of Object.entries(me.ability_uses)) { const sk = safeKey(k); if (sk && ABILITY_KEYS[sk] && h.k && sk.startsWith(h.k + "_")) au[ABILITY_KEYS[sk]] = v; }
      F.ability_casts = au;
    }
    // vision
    if (pos >= 4 || (me.obs_placed || 0) + (me.sen_placed || 0) > 3) {
      const obsLife = [];
      const left = {}; for (const l of me.obs_left_log || []) left[l.ehandle] = l.time;
      for (const o of me.obs_log || []) if (left[o.ehandle] != null) obsLife.push(left[o.ehandle] - o.time);
      F.vision = {
        observers_placed: me.obs_placed, sentries_placed: me.sen_placed, observers_bought: wardsBought.observer, sentries_bought: wardsBought.sentry,
        enemy_observers_dewarded: me.observer_kills, enemy_sentries_dewarded: me.sentry_kills,
        first_observer: me.obs_log && me.obs_log[0] ? mmss(me.obs_log[0].time) : "none",
        avg_observer_lifetime: obsLife.length ? mmss(obsLife.reduce((a, b) => a + b, 0) / obsLife.length) + " (max 6:00)" : undefined,
        observers_by_10min_window: windowCount((me.obs_log || []).map((o) => o.time), dur),
        smokes_used: (me.item_uses && me.item_uses.smoke_of_deceit) || 0,
        team_observers_placed: allies.reduce((s, p) => s + (p.obs_placed || 0), 0),
        enemy_team_observers_placed: enemies.reduce((s, p) => s + (p.obs_placed || 0), 0),
      };
    }
    // deaths with context
    const tfs = Array.isArray(match.teamfights) ? match.teamfights : [];
    const myIdx = players.indexOf(me);
    const deaths = (me.deaths_log || []).slice(0, 25).map((d) => {
      const tf = tfs.find((t) => d.time >= t.start - 3 && d.time <= t.end + 3);
      const e = { time: mmss(d.time), killed_by: unitName(d.key), gold_lost: d.gold_lost, respawn_seconds: d.time_dead };
      const adv = Array.isArray(match.radiant_gold_adv) ? at(match.radiant_gold_adv, Math.floor(d.time / 60)) : null;
      if (adv != null) e.team_gold_lead_then = tsign * adv;
      if (tf) {
        let ad = 0, ed = 0;
        tf.players.forEach((tp, i) => { if (!players[i]) return; if (isRad(players[i]) === rad) ad += tp.deaths || 0; else ed += tp.deaths || 0; });
        e.context = `teamfight ${mmss(tf.start)}-${mmss(tf.end)}: your team lost ${ad} heroes, enemy lost ${ed}`;
        const dp = tf.players[myIdx] && tf.players[myIdx].deaths_pos;
        if (dp) { for (const [x, ys] of Object.entries(dp)) { for (const y of Object.keys(ys)) { const s = mapSide(+x, +y, rad); if (s) e.where = s; } } }
      } else e.context = "not during a teamfight (picked off or solo)";
      if (d.time < 600) e.phase = "laning";
      return e;
    });
    F.deaths = deaths;
    F.kills_timing = windowCount((me.kills_log || []).map((k) => k.time), dur);
    // teamfights
    if (tfs.length) {
      let part = 0, won = 0, partWon = 0;
      for (const tf of tfs) {
        let ad = 0, ed = 0; tf.players.forEach((tp, i) => { if (!players[i]) return; if (isRad(players[i]) === rad) ad += tp.deaths || 0; else ed += tp.deaths || 0; });
        const tp = tf.players[myIdx]; const inF = tp && ((tp.damage || 0) > 0 || (tp.healing || 0) > 0 || (tp.deaths || 0) > 0 || Object.keys(tp.ability_uses || {}).length);
        const w = ed > ad; if (w) won++; if (inF) { part++; if (w) partWon++; }
      }
      F.teamfights = { total: tfs.length, you_participated: part, team_won_overall: won, won_when_you_were_there: partWon };
    }
    // runes
    if (me.runes) {
      const r = {}; for (const [k, v] of Object.entries(me.runes)) r[RUNES[k] || `rune ${k}`] = v;
      F.runes = r;
    }
    if ((me.buyback_log || []).length) F.buybacks = me.buyback_log.map((b) => mmss(b.time));
    // gold sources
    if (me.gold_reasons) {
      const GR = { 0: "other", 1: "death (lost)", 6: "sold items", 11: "buildings", 12: "hero kills", 13: "lane creeps", 14: "neutral creeps", 15: "Roshan", 16: "courier", 17: "bounty runes", 20: "wards destroyed" };
      const g = {}; for (const [k, v] of Object.entries(me.gold_reasons)) if (GR[k] && v) g[GR[k]] = v;
      F.gold_sources = g;
    }
    if (me.damage_taken) {
      const byHero = {}; for (const [k, v] of Object.entries(me.damage_taken)) if (k.startsWith("npc_dota_hero_")) { const n = unitName(k); byHero[n] = (byHero[n] || 0) + v; }
      F.damage_taken_from_heroes = byHero;
    }
    if (me.killed_by) {
      const kb = {}; for (const [k, v] of Object.entries(me.killed_by)) { const n = unitName(k); kb[n] = (kb[n] || 0) + v; }
      F.killed_by = kb;
    }
  }
  // skill build (works on unparsed too)
  if (Array.isArray(me.ability_upgrades_arr)) {
    F.skill_build = me.ability_upgrades_arr.slice(0, 18).map((id, i) => `L${i + 1} ${ABILITIES[id] || "ability #" + (Number(id) || 0)}`);
  }
  // popular items on this hero (OpenDota itemPopularity)
  if (popularity) {
    const top = (obj, n) => Object.entries(obj || {}).sort((a, b) => b[1] - a[1]).map(([id]) => itemById(Number(id))).filter((k) => k && !IGNORE_ITEMS.has(k)).slice(0, n).map(itemName);
    F.popular_items_on_this_hero = { early: top(popularity.early_game_items, 6), mid: top(popularity.mid_game_items, 8), late: top(popularity.late_game_items, 8) };
  }
  return F;
}
function windowCount(times, dur) {
  const out = {};
  for (let s = 0; s < Math.max(dur, 600); s += 600) out[`${s / 60}-${s / 60 + 10}min`] = 0;
  for (const t of times) { const s = Math.max(0, Math.floor(t / 600) * 600); const k = `${s / 60}-${s / 60 + 10}min`; out[k] = (out[k] || 0) + 1; }
  return out;
}
