// Fields of an OpenDota match that buildFacts never reads; dropped before upload (browser) and before processing (Worker).
export const DROP_TOP = ["chat", "cosmetics", "all_word_counts", "my_word_counts", "replay_url", "draft_timings", "pauses"];
export const DROP_PLAYER = ["lane_pos", "damage", "killed", "damage_targets", "sen_left_log", "purchase", "damage_inflictor_received", "purchase_time",
  "first_purchase_time", "item_win", "item_usage", "neutral_item_history", "ability_targets", "hero_damage_t", "max_hero_hit", "damage_inflictor",
  "hero_hits", "actions", "tower_damage_t", "hero_healing_t", "obs", "sen", "cosmetics", "personaname", "name", "multi_kills", "kill_streaks",
  "life_state", "healing", "lane_efficiency", "permanent_buffs", "connection_log", "my_word_counts", "all_word_counts", "additional_units"];
export function trimMatch(m) {
  for (const k of DROP_TOP) delete m[k];
  for (const p of m.players || []) for (const k of DROP_PLAYER) delete p[k];
  return m;
}
