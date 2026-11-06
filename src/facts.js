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
const KEY_ACTIVES = ["black_king_bar", "satanic", "glimmer_cape", "force_staff", "hurricane_pike", "lotus_orb", "aeon_disk", "ghost", "ethereal_blade", "cyclone", "wind_waker", "sheepstick", "orchid", "bloodthorn", "crimson_guard", "pipe", "solar_crest", "holy_locket"];
const POWER_RUNES = { 0: "Double Damage", 1: "Haste", 2: "Illusion", 3: "Invisibility", 4: "Regeneration", 6: "Arcane", 9: "Shield" };

// OpenDota teamfights.players[i] lines up with match.players[i] (slot order 0-4, 128-132).
export function teamfightPlayer(tf, players, me) {
  const list = tf && Array.isArray(tf.players) ? tf.players : [];
  if (!list.length || !me) return null;
  if (list.length === players.length) {
    const i = players.indexOf(me);
    if (i >= 0) return list[i] || null;
    const j = players.findIndex((p) => p && (Number(p.account_id) === Number(me.account_id) || p.player_slot === me.player_slot));
    if (j >= 0) return list[j] || null;
  }
  const sorted = [...players].sort((a, b) => (a.player_slot || 0) - (b.player_slot || 0));
  const i = sorted.indexOf(me);
  return i >= 0 ? list[i] || null : null;
}

// Healing/lifesteal alone is NOT participation (Queen of Pain showed heal in 27/27 fights).
export function participatedInTeamfight(tp) {
  if (!tp || typeof tp !== "object") return false;
  if ((Number(tp.damage) || 0) > 0) return true;
  if ((Number(tp.deaths) || 0) > 0) return true;
  const killed = tp.killed;
  if (killed && typeof killed === "object" && Object.keys(killed).length > 0) return true;
  const uses = tp.ability_uses;
  if (uses && typeof uses === "object" && Object.keys(uses).length > 0) return true;
  return false;
}

function countPowerRunes(p) {
  const r = p && p.runes && typeof p.runes === "object" ? p.runes : {};
  let n = 0;
  for (const k of Object.keys(POWER_RUNES)) n += Number(r[k]) || 0;
  return n;
}

const PERM_BUFF = { 1: "Moon Shard", 2: "Aghanim's Scepter", 12: "Aghanim's Shard" };

function classifyDamageKey(key) {
  if (typeof key !== "string") return { kind: "other" };
  if (key.startsWith("npc_dota_hero_") || key.startsWith("illusion_npc_dota_hero_")) {
    return { kind: "heroes", heroKey: key.replace(/^illusion_/, "").replace(/^npc_dota_hero_/, "") };
  }
  if (/tower|melee_rax|range_rax|_fort/.test(key)) return { kind: "buildings" };
  if (/roshan/.test(key)) return { kind: "roshan" };
  if (/miniboss|tormentor/.test(key)) return { kind: "tormentor" };
  if (/observer|sentry|ward/.test(key)) return { kind: "wards" };
  if (/courier/.test(key)) return { kind: "courier" };
  if (/neutral/.test(key)) return { kind: "neutrals" };
  if (/creep|siege|flagbearer/.test(key)) return { kind: "creeps" };
  return { kind: "other" };
}

export function damageBreakdown(dmg) {
  const totals = { heroes: 0, buildings: 0, creeps: 0, neutrals: 0, roshan: 0, tormentor: 0, wards: 0, other: 0 };
  const byHero = {};
  for (const [k, v] of Object.entries(dmg || {})) {
    const n = Number(v) || 0;
    const c = classifyDamageKey(k);
    totals[c.kind] = (totals[c.kind] || 0) + n;
    if (c.heroKey) byHero[c.heroKey] = (byHero[c.heroKey] || 0) + n;
  }
  return { totals, byHero };
}

export function goldSwings(signedAdv, deaths, windowMin = 2) {
  if (!Array.isArray(signedAdv) || signedAdv.length <= windowMin) return [];
  const swings = [];
  for (let i = windowMin; i < signedAdv.length; i++) {
    const delta = signedAdv[i] - signedAdv[i - windowMin];
    if (delta > -2500) continue;
    const a = i - windowMin, b = i;
    const t0 = a * 60, t1 = b * 60;
    const died = (deaths || []).filter((d) => d.time >= t0 - 15 && d.time <= t1 + 15);
    swings.push({ a, b, gold_change: delta, died });
  }
  swings.sort((x, y) => x.gold_change - y.gold_change);
  const out = [];
  for (const s of swings) {
    if (out.some((o) => !(s.b <= o.a || s.a >= o.b))) continue;
    out.push(s);
    if (out.length >= 3) break;
  }
  return out.map((s) => ({
    from: mmss(s.a * 60), to: mmss(s.b * 60), gold_change: s.gold_change,
    you_died: s.died.length > 0, death_times: s.died.map((d) => mmss(d.time)),
  }));
}

function wasDeadAt(deaths, t) {
  return (deaths || []).some((d) => {
    const start = Number(d.time) || 0;
    const deadFor = Number(d.time_dead) || 45;
    return t >= start && t <= start + deadFor;
  });
}

function lifetimes(log, leftLog, selfHeroKey) {
  const left = {};
  const dewarded = [];
  const selfUnit = selfHeroKey ? "npc_dota_hero_" + selfHeroKey : "";
  for (const l of leftLog || []) {
    if (l && l.ehandle != null) left[l.ehandle] = l;
  }
  const lives = [];
  for (const o of log || []) {
    if (!o || o.ehandle == null || left[o.ehandle] == null) continue;
    const lv = left[o.ehandle];
    lives.push((Number(lv.time) || 0) - (Number(o.time) || 0));
    const atk = typeof lv.attackername === "string" ? lv.attackername : "";
    if (atk.startsWith("npc_dota_hero_") && atk !== selfUnit) dewarded.push({ time: mmss(lv.time), by: unitName(atk) });
  }
  return { lives, dewarded };
}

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
      kda: `${me.kills}/${me.deaths}/${me.assists}`, kills: me.kills, deaths: me.deaths, assists: me.assists,
      level: me.level, net_worth: me.net_worth, unspent_gold_at_end: me.gold,
      gpm: me.gold_per_min, xpm: me.xp_per_min, last_hits: me.last_hits, denies: me.denies,
      hero_damage: me.hero_damage, tower_damage: me.tower_damage, hero_healing: me.hero_healing || undefined,
      stun_seconds: me.stuns != null ? r1(me.stuns) : undefined,
      teamfight_participation_pct: me.teamfight_participation != null ? pct(me.teamfight_participation) : undefined,
      time_dead: me.life_state_dead != null ? mmss(me.life_state_dead) : undefined,
      time_dead_seconds: me.life_state_dead != null ? me.life_state_dead : undefined,
      time_dead_pct: me.life_state_dead != null && dur ? Math.round((me.life_state_dead / dur) * 100) : undefined,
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
    // vision (always include counts so the model cannot invent a ward number)
    {
      const obs = lifetimes(me.obs_log, me.obs_left_log, h.k);
      const sen = lifetimes(me.sen_log, me.sen_left_log, h.k);
      const detailed = pos >= 4 || (me.obs_placed || 0) + (me.sen_placed || 0) > 3;
      const smokesUsed = (me.item_uses && me.item_uses.smoke_of_deceit) || 0;
      const smokesBought = (me.purchase_log || []).filter((it) => it.key === "smoke_of_deceit").length;
      F.vision = {
        observers_placed: me.obs_placed || 0, sentries_placed: me.sen_placed || 0, observers_bought: wardsBought.observer, sentries_bought: wardsBought.sentry,
        enemy_observers_dewarded: me.observer_kills || 0, enemy_sentries_dewarded: me.sentry_kills || 0,
        smokes_used: smokesUsed, smokes_bought: smokesBought || undefined,
      };
      if (obs.lives.length) F.vision.avg_observer_lifetime = mmss(obs.lives.reduce((a, b) => a + b, 0) / obs.lives.length) + " (max 6:00)";
      if (sen.lives.length) F.vision.avg_sentry_lifetime = mmss(sen.lives.reduce((a, b) => a + b, 0) / sen.lives.length) + " (max 7:00)";
      if (obs.dewarded.length) F.vision.your_observers_dewarded = obs.dewarded.slice(0, 6);
      if (detailed) {
        Object.assign(F.vision, {
          first_observer: me.obs_log && me.obs_log[0] ? mmss(me.obs_log[0].time) : "none",
          observers_by_10min_window: windowCount((me.obs_log || []).map((o) => o.time), dur),
          team_observers_placed: allies.reduce((s, p) => s + (p.obs_placed || 0), 0),
          enemy_team_observers_placed: enemies.reduce((s, p) => s + (p.obs_placed || 0), 0),
        });
      }
    }
    // deaths with context
    const tfs = Array.isArray(match.teamfights) ? match.teamfights : [];
    const deaths = (me.deaths_log || []).slice(0, 25).map((d) => {
      const tf = tfs.find((t) => d.time >= t.start - 3 && d.time <= t.end + 3);
      const e = { time: mmss(d.time), killed_by: unitName(d.key), gold_lost: d.gold_lost, respawn_seconds: d.time_dead };
      const adv = Array.isArray(match.radiant_gold_adv) ? at(match.radiant_gold_adv, Math.floor(d.time / 60)) : null;
      if (adv != null) e.team_gold_lead_then = tsign * adv;
      if (tf) {
        let ad = 0, ed = 0;
        tf.players.forEach((tp, i) => { if (!players[i]) return; if (isRad(players[i]) === rad) ad += tp.deaths || 0; else ed += tp.deaths || 0; });
        e.context = `teamfight ${mmss(tf.start)}-${mmss(tf.end)}: your team lost ${ad} heroes, enemy lost ${ed}`;
        const dp = (teamfightPlayer(tf, players, me) || {}).deaths_pos;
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
        const tp = teamfightPlayer(tf, players, me);
        const inF = participatedInTeamfight(tp);
        const w = ed > ad; if (w) won++; if (inF) { part++; if (w) partWon++; }
      }
      F.teamfights = {
        total: tfs.length, you_participated: part, team_won_overall: won, won_when_you_were_there: partWon,
        kill_participation_pct: me.teamfight_participation != null ? pct(me.teamfight_participation) : undefined,
        presence_rule: "counted if you dealt damage, died, got a kill, or used an ability; healing or lifesteal alone does not count",
      };
    }
    // key actives: bought vs used vs deaths afterwards (OpenDota has no inventory-at-death snapshot)
    const keyItems = [];
    for (const k of KEY_ACTIVES) {
      const bought = (me.purchase_log || []).find((it) => it.key === k);
      if (!bought) continue;
      const uses = (me.item_uses && (me.item_uses[k] || 0)) || 0;
      const deathsAfter = (me.deaths_log || []).filter((d) => d.time > bought.time).length;
      keyItems.push({ item: itemName(k), bought_at: mmss(bought.time), uses, deaths_after_purchase: deathsAfter });
    }
    if (keyItems.length) F.key_item_use = keyItems;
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
    const deathGold = (me.deaths_log || []).reduce((s, d) => s + (Number(d.gold_lost) || 0), 0);
    if (deathGold) F.stats.gold_lost_to_deaths = deathGold;
    const db = damageBreakdown(me.damage);
    const topHit = Object.entries(db.byHero).sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([k, v]) => ({ hero: heroByKey[k] || k.replace(/_/g, " "), damage: v }));
    F.damage_split = {
      to_heroes: me.hero_damage != null ? me.hero_damage : db.totals.heroes,
      to_heroes_including_illusions: db.totals.heroes || undefined,
      to_buildings: me.tower_damage != null ? me.tower_damage : db.totals.buildings,
      to_creeps: db.totals.creeps || undefined,
      to_neutrals: db.totals.neutrals || undefined,
      to_roshan: db.totals.roshan || undefined,
      to_tormentor: db.totals.tormentor || undefined,
      top_heroes_hit: topHit.length ? topHit : undefined,
    };
    const coreDmg = { cores: 0, supports: 0 };
    for (const e of enemies) {
      const key = (HEROES[e.hero_id] || {}).k;
      if (!key) continue;
      const d = db.byHero[key] || 0;
      if (estimatePos(e, enemies) <= 3) coreDmg.cores += d; else coreDmg.supports += d;
    }
    if (coreDmg.cores || coreDmg.supports) {
      F.damage_split.vs_enemy_cores = coreDmg.cores;
      F.damage_split.vs_enemy_supports = coreDmg.supports;
    }
    if (me.max_hero_hit && me.max_hero_hit.value) {
      const inf = safeKey(me.max_hero_hit.inflictor);
      F.biggest_single_hit = {
        damage: me.max_hero_hit.value,
        target: unitName(me.max_hero_hit.key),
        with: inf ? (ABILITY_KEYS[inf] || itemName(inf) || inf) : undefined,
        time: me.max_hero_hit.time != null ? mmss(me.max_hero_hit.time) : undefined,
      };
    }
    if (Array.isArray(match.radiant_gold_adv) && match.radiant_gold_adv.length) {
      const signed = match.radiant_gold_adv.map((x) => tsign * x);
      const swings = goldSwings(signed, me.deaths_log || []);
      if (swings.length) F.throw_moments = swings;
    }
    const deathLog = me.deaths_log || [];
    const rosh = [], towers = [], tormentors = [];
    for (const o of match.objectives || []) {
      if (o.type === "CHAT_MESSAGE_ROSHAN_KILL") {
        const ours = o.team === (rad ? 2 : 3);
        rosh.push({ time: mmss(o.time), yours: ours, you_alive: !wasDeadAt(deathLog, o.time) });
      } else if (o.type === "CHAT_MESSAGE_MINIBOSS_KILL") {
        const killer = players.find((p) => p && p.player_slot === o.player_slot);
        const ours = killer ? isRad(killer) === rad : o.team === (rad ? 2 : 3);
        tormentors.push({ time: mmss(o.time), yours: ours, you_alive: !wasDeadAt(deathLog, o.time), you_got_last_hit: o.player_slot === me.player_slot });
      } else if (o.type === "building_kill") {
        const b = BUILDING(o.key);
        if (!b || !/T[123]|rax|Ancient/.test(b)) continue;
        const enemyB = rad ? /Dire/.test(b) : /Radiant/.test(b);
        if (enemyB) towers.push({ time: mmss(o.time), name: b, you_alive: !wasDeadAt(deathLog, o.time) });
      }
    }
    const summarize = (arr, label) => {
      if (!arr.length) return undefined;
      const mine = arr.filter((x) => x.yours !== false);
      const list = label === "tower" ? arr : arr.filter((x) => x.yours);
      if (label === "tower") {
        const alive = arr.filter((x) => x.you_alive).length;
        return { team_took: arr.length, you_alive_for: alive };
      }
      const alive = list.filter((x) => x.you_alive).length;
      return { team_took: list.length, enemy_took: arr.length - list.length, you_alive_for: alive, events: arr.slice(0, 8) };
    };
    const objYou = {};
    const rs = summarize(rosh, "rosh"); if (rs) objYou.roshan = rs;
    const ts = summarize(towers, "tower"); if (ts) objYou.enemy_buildings = ts;
    const ms = summarize(tormentors, "rosh"); if (ms) objYou.tormentors = ms;
    if (Object.keys(objYou).length) F.objective_participation = objYou;
    if (Array.isArray(me.neutral_item_history) && me.neutral_item_history.length) {
      const neus = [];
      for (const n of me.neutral_item_history.slice(0, 8)) {
        const item = safeKey(n.item_neutral);
        const enh = safeKey(n.item_neutral_enhancement);
        if (!item && !enh) continue;
        neus.push(`${mmss(n.time)} ${[item && itemName(item), enh && itemName(enh)].filter(Boolean).join(" + ")}`);
      }
      if (neus.length) F.neutral_items = neus;
    }
    if (Array.isArray(me.permanent_buffs) && me.permanent_buffs.length) {
      const buffs = me.permanent_buffs.map((b) => PERM_BUFF[b.permanent_buff] || null).filter(Boolean);
      if (buffs.length) F.permanent_buffs = buffs;
    }
    if (me.ability_targets && typeof me.ability_targets === "object") {
      const rows = [];
      for (const [ab, targets] of Object.entries(me.ability_targets)) {
        const sk = safeKey(ab);
        if (!sk || !targets || typeof targets !== "object") continue;
        const top = Object.entries(targets).sort((a, b) => (b[1] || 0) - (a[1] || 0)).slice(0, 3)
          .map(([k, v]) => `${unitName(k)} ×${v}`);
        if (top.length) rows.push(`${ABILITY_KEYS[sk] || sk}: ${top.join(", ")}`);
      }
      if (rows.length) F.ability_targets = rows.slice(0, 6);
    }
    if ((me.camps_stacked || 0) > 0) F.stats.creep_stacks = me.camps_stacked;
  }
  // skill build (works on unparsed too)
  if (Array.isArray(me.ability_upgrades_arr)) {
    F.skill_build = me.ability_upgrades_arr.slice(0, 18).map((id, i) => `L${i + 1} ${ABILITIES[id] || "ability #" + (Number(id) || 0)}`);
  }
  // popular items on this hero (OpenDota itemPopularity)
  if (popularity) {
    const top = (obj, n) => Object.entries(obj || {}).sort((a, b) => b[1] - a[1]).map(([id]) => itemById(Number(id))).filter((k) => k && !IGNORE_ITEMS.has(k)).slice(0, n).map(itemName);
    F.popular_items_on_this_hero = { early: top(popularity.early_game_items, 6), mid: top(popularity.mid_game_items, 8), late: top(popularity.late_game_items, 8) };
    const bought = new Set((me.purchase_log || []).map((it) => safeKey(it.key)).filter(Boolean));
    const corePop = [...new Set([...(F.popular_items_on_this_hero.mid || []), ...(F.popular_items_on_this_hero.late || [])])];
    const matched = corePop.filter((n) => {
      // popular list is display names; map back via firstBuy keys
      return [...bought].some((k) => itemName(k) === n);
    });
    const skipped = corePop.filter((n) => !matched.includes(n)).slice(0, 6);
    const withTime = [];
    for (const it of me.purchase_log || []) {
      const k = safeKey(it.key); if (!k) continue;
      const n = itemName(k);
      if (matched.includes(n) && !withTime.some((x) => x.startsWith(n + " "))) withTime.push(`${n} at ${mmss(it.time)}`);
    }
    F.item_vs_popular = {
      note: "Compared with OpenDota popular mid/late items on this hero (not bracket timing benchmarks; those do not exist in the free API).",
      popular_core_you_bought: withTime.slice(0, 8),
      popular_core_you_skipped: skipped,
    };
  }

  const findings = [];
  findings.push(`Your K/D/A was ${me.kills}/${me.deaths}/${me.assists}.`);
  if (F.stats.share_of_team_hero_damage_pct != null) findings.push(`You dealt ${F.stats.share_of_team_hero_damage_pct}% of your team's hero damage.`);
  if (F.teamfights) {
    findings.push(`You were present in ${F.teamfights.you_participated} of ${F.teamfights.total} recorded teamfights (dealt damage, died, got a kill, or used an ability; healing alone does not count).`);
    if (F.teamfights.kill_participation_pct != null) findings.push(`Kill participation was ${F.teamfights.kill_participation_pct}% (your kills + assists, divided by your team's kills). This is not the same as teamfight presence.`);
  } else if (me.teamfight_participation != null) {
    findings.push(`Kill participation was ${pct(me.teamfight_participation)}% (your kills + assists, divided by your team's kills).`);
  }
  const support = pos >= 4;
  const vis = F.vision || {};
  const wardsPlaced = (vis.observers_placed || 0) + (vis.sentries_placed || 0);
  const wardsBought = (vis.observers_bought || 0) + (vis.sentries_bought || 0);
  // A core buying a couple of wards is normal; treat warding as a real issue only at support-like volume.
  const wardingIsIssue = support || wardsPlaced >= 6 || wardsBought >= 6;
  F.focus_guidance = {
    role: support ? "support" : "core",
    warding_is_a_real_issue: wardingIsIssue,
    next_game_focus: support
      ? "Prefer a measurable vision, death or positioning target for a support."
      : "You are a core (position 1-3). next_game_focus MUST be about deaths, farm/last hits, item timings, damage or objectives — not placing or buying wards.",
  };
  if (F.vision) {
    if (wardingIsIssue) {
      findings.push(`You placed ${vis.observers_placed || 0} observer${(vis.observers_placed||0)===1?"":"s"} and ${vis.sentries_placed || 0} sentr${(vis.sentries_placed||0)===1?"y":"ies"} (bought ${vis.observers_bought || 0} observer${(vis.observers_bought||0)===1?"":"s"} and ${vis.sentries_bought || 0} sentr${(vis.sentries_bought||0)===1?"y":"ies"}).`);
      if ((vis.smokes_used || 0) || (vis.smokes_bought || 0)) findings.push(`Smoke: you used ${vis.smokes_used || 0} and bought ${vis.smokes_bought || 0}.`);
      if (vis.avg_observer_lifetime) findings.push(`Your observers lasted ${vis.avg_observer_lifetime} on average.`);
      if ((vis.your_observers_dewarded || []).length) findings.push(`${vis.your_observers_dewarded.length} of your observers were dewarded by a hero.`);
      if ((vis.enemy_observers_dewarded || 0) > 0) findings.push(`You dewarded ${vis.enemy_observers_dewarded} enemy observer${vis.enemy_observers_dewarded===1?"":"s"}.`);
    } else if ((vis.smokes_used || 0) || (vis.smokes_bought || 0)) {
      findings.push(`Smoke: you used ${vis.smokes_used || 0} and bought ${vis.smokes_bought || 0}.`);
    }
  }
  if (F.stats.time_dead) {
    findings.push(`You were dead for ${F.stats.time_dead}${F.stats.time_dead_pct!=null?` (${F.stats.time_dead_pct}% of the game)`:""}${F.stats.gold_lost_to_deaths?` and lost ${F.stats.gold_lost_to_deaths} gold to deaths`:""}.`);
  } else if (F.stats.gold_lost_to_deaths) {
    findings.push(`You lost ${F.stats.gold_lost_to_deaths} gold to deaths.`);
  }
  if (F.laning && F.laning.lane_efficiency_pct != null) {
    findings.push(`Your lane efficiency at 10:00 was ${F.laning.lane_efficiency_pct}%${F.laning.verdict ? ` (${F.laning.verdict})` : ""}.`);
  }
  if (F.damage_split) {
    const ds = F.damage_split;
    findings.push(`Damage split: ${ds.to_heroes} to heroes, ${ds.to_buildings} to buildings${ds.to_roshan ? `, ${ds.to_roshan} to Roshan` : ""}${ds.to_creeps ? `, ${ds.to_creeps} to lane creeps` : ""}.`);
    if (ds.top_heroes_hit && ds.top_heroes_hit.length) {
      findings.push("You dealt the most hero damage (including their illusions) to " + ds.top_heroes_hit.slice(0, 3).map((h) => `${h.hero} (${h.damage})`).join(", ") + ".");
    }
    if (ds.vs_enemy_cores != null && ds.vs_enemy_supports != null && (ds.vs_enemy_cores + ds.vs_enemy_supports) > 0) {
      findings.push(`Of that hero damage (including illusions), ${ds.vs_enemy_cores} hit their cores (pos 1–3) and ${ds.vs_enemy_supports} hit their supports.`);
    }
  }
  if (F.biggest_single_hit) {
    findings.push(`Your biggest single hit was ${F.biggest_single_hit.damage} on ${F.biggest_single_hit.target}${F.biggest_single_hit.with ? ` with ${F.biggest_single_hit.with}` : ""}${F.biggest_single_hit.time ? ` at ${F.biggest_single_hit.time}` : ""}.`);
  }
  if (F.objective_participation) {
    const op = F.objective_participation;
    if (op.roshan) findings.push(`Roshan: your team took ${op.roshan.team_took}, the enemy took ${op.roshan.enemy_took}; you were alive for ${op.roshan.you_alive_for} of your team's Roshan kills.`);
    if (op.enemy_buildings) findings.push(`You were alive for ${op.enemy_buildings.you_alive_for} of ${op.enemy_buildings.team_took} enemy tier-1+ buildings your team destroyed.`);
    if (op.tormentors) findings.push(`Tormentor: your team took ${op.tormentors.team_took}, the enemy took ${op.tormentors.enemy_took}; you were alive for ${op.tormentors.you_alive_for} of your team's.`);
  }
  if (F.throw_moments && F.throw_moments.length) {
    const t = F.throw_moments[0];
    findings.push(`Biggest gold swing against your team: ${t.gold_change} from ${t.from} to ${t.to}${t.you_died ? ` (you died at ${(t.death_times || []).join(", ")})` : " (you did not die in that window)"}.`);
  }
  if ((me.gold || 0) >= 2000) findings.push(`You ended the game with ${me.gold} unspent gold.`);
  if (bp.length) findings.push(`At the end of the game your backpack held: ${bp.join(", ")}. OpenDota does not record whether those items sat in the backpack during earlier deaths.`);
  for (const it of F.key_item_use || []) {
    if (it.uses === 0 && it.deaths_after_purchase > 0) {
      findings.push(`You bought ${it.item} at ${it.bought_at}, used it 0 times, and died ${it.deaths_after_purchase} times after buying it.`);
    } else if (it.item === "Black King Bar" && it.deaths_after_purchase > it.uses) {
      findings.push(`You bought ${it.item} at ${it.bought_at}, used it ${it.uses} times, and died ${it.deaths_after_purchase} times after buying it.`);
    }
  }
  if (parsed) {
    const myPower = countPowerRunes(me);
    const enemyPower = enemies.reduce((s, p) => s + countPowerRunes(p), 0);
    const laneOpp = enemies.filter((p) => p.lane === me.lane && me.lane);
    const lanePower = laneOpp.reduce((s, p) => s + countPowerRunes(p), 0);
    const mine = {};
    for (const [k, name] of Object.entries(POWER_RUNES)) { const n = me.runes && me.runes[k]; if (n) mine[name] = n; }
    if (myPower || enemyPower) {
      F.power_runes = { you: myPower, enemy_team: enemyPower, lane_opponents: laneOpp.length ? lanePower : undefined, yours_by_type: Object.keys(mine).length ? mine : undefined };
      findings.push(`Power runes: you took ${myPower}, the enemy team took ${enemyPower}${laneOpp.length ? `, your lane opponent(s) took ${lanePower}` : ""}.`);
      if (laneOpp.length && lanePower >= myPower + 2) findings.push(`You lost the power-rune contest in your lane (${lanePower} for them, ${myPower} for you).`);
    }
  }
  if (F.item_vs_popular) {
    if ((F.item_vs_popular.popular_core_you_bought || []).length) findings.push("Popular core items you bought: " + F.item_vs_popular.popular_core_you_bought.join(", ") + ".");
    if ((F.item_vs_popular.popular_core_you_skipped || []).length) findings.push("Popular core items you did not buy: " + F.item_vs_popular.popular_core_you_skipped.join(", ") + ". OpenDota has no typical-timing dataset, only popularity.");
  }
  if (F.percentiles_vs_same_hero) {
    const bits = Object.entries(F.percentiles_vs_same_hero).slice(0, 8).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`);
    if (bits.length) findings.push("Hero percentiles (say 'Nth percentile' or 'better than N% of games on this hero', never 'N% of team damage'): " + bits.join("; ") + ".");
  }
  if (findings.length) F.verified_findings = findings;
  return F;
}
function windowCount(times, dur) {
  const out = {};
  for (let s = 0; s < Math.max(dur, 600); s += 600) out[`${s / 60}-${s / 60 + 10}min`] = 0;
  for (const t of times) { const s = Math.max(0, Math.floor(t / 600) * 600); const k = `${s / 60}-${s / 60 + 10}min`; out[k] = (out[k] || 0) + 1; }
  return out;
}
