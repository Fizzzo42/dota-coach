// After the model writes a review, fix number slips against the fact sheet.
// Conservative: only rewrite when a cited figure is a known swap or contradiction.

function clip(x, n) { return typeof x === "string" ? x.slice(0, n) : x; }

export function groundTruth(facts) {
  if (!facts || typeof facts !== "object") return null;
  const st = facts.stats || {};
  let kills = Number(st.kills), deaths = Number(st.deaths), assists = Number(st.assists);
  if (![kills, deaths, assists].every(Number.isFinite)) {
    const m = /^(\d{1,3})\/(\d{1,3})\/(\d{1,3})$/.exec(String(st.kda || ""));
    if (m) { kills = +m[1]; deaths = +m[2]; assists = +m[3]; }
  }
  const tf = facts.teamfights || {};
  const vis = facts.vision || {};
  const percentiles = {};
  for (const [k, v] of Object.entries(facts.percentiles_vs_same_hero || {})) {
    const m = /better than (\d{1,3})%/.exec(String(v));
    if (m) percentiles[k] = +m[1];
  }
  const windows = [];
  if (vis.observers_by_10min_window && typeof vis.observers_by_10min_window === "object") {
    for (const v of Object.values(vis.observers_by_10min_window)) if (Number.isFinite(v)) windows.push(v);
  }
  return {
    kills, deaths, assists,
    kda: Number.isFinite(kills) ? `${kills}/${deaths}/${assists}` : null,
    tfPart: Number.isFinite(Number(tf.you_participated)) ? Number(tf.you_participated) : null,
    tfTotal: Number.isFinite(Number(tf.total)) ? Number(tf.total) : null,
    killPart: st.teamfight_participation_pct != null ? Number(st.teamfight_participation_pct)
      : tf.kill_participation_pct != null ? Number(tf.kill_participation_pct) : null,
    obs: vis.observers_placed != null ? Number(vis.observers_placed) : null,
    sen: vis.sentries_placed != null ? Number(vis.sentries_placed) : null,
    dmgShare: st.share_of_team_hero_damage_pct != null ? Number(st.share_of_team_hero_damage_pct) : null,
    percentiles,
    obsWindows: windows,
  };
}

function fixText(text, g, notes) {
  if (typeof text !== "string" || !g) return text;
  let t = text;

  if (g.kda) {
    t = t.replace(/\b(\d{1,3})\/(\d{1,3})\/(\d{1,3})\b/g, (m, a, b, c) => {
      a = +a; b = +b; c = +c;
      if (a === g.kills && b === g.deaths && c === g.assists) return m;
      const got = [a, b, c].slice().sort((x, y) => x - y).join(",");
      const exp = [g.kills, g.deaths, g.assists].slice().sort((x, y) => x - y).join(",");
      if (got === exp) { notes.push(`corrected K/D/A ${m} → ${g.kda}`); return g.kda; }
      return m;
    });
  }

  const swapRole = (kind, n) => {
    if (kind === "kills" && n === g.kills) return null;
    if (kind === "assists" && n === g.assists) return null;
    if (kind === "deaths" && n === g.deaths) return null;
    if (kind !== "kills" && n === g.kills && n !== g.assists && n !== g.deaths) return `${n} kills`;
    if (kind !== "assists" && n === g.assists && n !== g.kills && n !== g.deaths) return `${n} assists`;
    if (kind !== "deaths" && n === g.deaths && n !== g.kills && n !== g.assists) return `${n} deaths`;
    return null;
  };
  t = t.replace(/\b(\d{1,3})\s+kills\b/gi, (m, n) => {
    const fix = swapRole("kills", +n); if (fix) { notes.push(`corrected "${m}" → "${fix}"`); return fix; } return m;
  });
  t = t.replace(/\b(\d{1,3})\s+assists\b/gi, (m, n) => {
    const fix = swapRole("assists", +n); if (fix) { notes.push(`corrected "${m}" → "${fix}"`); return fix; } return m;
  });
  t = t.replace(/\b(\d{1,3})\s+deaths\b/gi, (m, n) => {
    const fix = swapRole("deaths", +n); if (fix) { notes.push(`corrected "${m}" → "${fix}"`); return fix; } return m;
  });

  if (g.tfPart != null && g.tfTotal != null) {
    t = t.replace(/\b(\d{1,2})\s*\/\s*(\d{1,2})\s+teamfights\b/gi, (m, a, b) => {
      if (+a === g.tfPart && +b === g.tfTotal) return m;
      notes.push(`corrected teamfight count ${a}/${b} → ${g.tfPart}/${g.tfTotal}`);
      return `${g.tfPart}/${g.tfTotal} teamfights`;
    });
    t = t.replace(/\b(?:present|involved|participated|joined)\s+in\s+(\d{1,2})\s+of\s+(\d{1,2})\s+teamfights\b/gi, (m, a, b) => {
      if (+a === g.tfPart && +b === g.tfTotal) return m;
      notes.push(`corrected teamfight presence ${a} of ${b} → ${g.tfPart} of ${g.tfTotal}`);
      return m.replace(`${a} of ${b}`, `${g.tfPart} of ${g.tfTotal}`);
    });
    t = t.replace(/\b(?:all|every one of the)\s+(\d{1,2})\s+teamfights\b/gi, (m, n) => {
      if (+n === g.tfTotal && g.tfPart === g.tfTotal) return m;
      notes.push(`corrected "${m}" → ${g.tfPart} of ${g.tfTotal} teamfights`);
      return `${g.tfPart} of ${g.tfTotal} teamfights`;
    });
  }

  // Rewrite cited ward counts ("you placed 1 observer") but never target language
  // ("Place at least 3 observers"). Rewriting targets turned "place 2" into
  // "place 0" for cores who bought no wards.
  const TARGET_LEAD = /(?:at least|more than|fewer than|less than|at most|under|over|(?<![a-z])place(?!d)|placing|buy|buying|aim for|target)\b/i;
  const rewriteWard = (kind, actual, extras = []) => {
    if (actual == null || !Number.isFinite(actual)) return;
    const ok = new Set([actual, ...extras]);
    const noun = kind === "obs"
      ? (n) => `${n} observer${n === 1 ? "" : "s"}`
      : (n) => `${n} sentr${n === 1 ? "y" : "ies"}`;
    const re = kind === "obs" ? /\b(\d{1,3})\s+observers?\b/gi : /\b(\d{1,3})\s+sentr(?:y|ies)\b/gi;
    t = t.replace(re, (m, n, offset) => {
      n = +n;
      if (n === actual) return m;
      if (ok.has(n) && n !== 1) return m;
      const sentStart = Math.max(t.lastIndexOf(".", offset), t.lastIndexOf("!", offset), t.lastIndexOf("?", offset)) + 1;
      const lead = t.slice(sentStart, offset);
      const before = t.slice(Math.max(0, offset - 28), offset);
      if (TARGET_LEAD.test(lead) || /(?:at least|more than|fewer than|less than|at most|under|over|place|placing|buy|buying|aim for|target)\s+$/i.test(before)) return m;
      notes.push(`corrected "${m}" → ${noun(actual)}`);
      return noun(actual);
    });
  };
  rewriteWard("obs", g.obs, g.obsWindows);
  rewriteWard("sen", g.sen);

  t = t.replace(/\b(\d{1,3})%\s+of(?:\s+your)?\s+team(?:'s)?\s+(?:hero\s+)?damage\b/gi, (m, n) => {
    n = +n;
    if (n === g.dmgShare) return m;
    const hit = Object.entries(g.percentiles).find(([, v]) => v === n);
    if (hit) {
      notes.push(`corrected "${m}" (looked like a percentile, not team damage share)`);
      return `the ${n}th percentile for ${hit[0].replace(/_/g, " ")}`;
    }
    if (g.dmgShare != null) {
      notes.push(`corrected team damage share ${n}% → ${g.dmgShare}%`);
      return `${g.dmgShare}% of team damage`;
    }
    return m;
  });

  return t;
}

export function validateReview(review, facts) {
  const g = groundTruth(facts);
  if (!review || typeof review !== "object" || !g) return review;
  const notes = [];
  const out = {
    headline: clip(fixText(review.headline, g, notes), 240),
    grade: review.grade,
    summary: clip(fixText(review.summary, g, notes), 1200),
    went_well: (Array.isArray(review.went_well) ? review.went_well : []).map((x) => clip(fixText(x, g, notes), 400)),
    improve: (Array.isArray(review.improve) ? review.improve : []).map((x) => ({
      title: clip(fixText(x.title, g, notes), 160),
      when: clip(x.when, 80),
      evidence: clip(fixText(x.evidence, g, notes), 600),
      advice: clip(fixText(x.advice, g, notes), 800),
      category: x.category,
    })),
    next_game_focus: clip(fixText(review.next_game_focus, g, notes), 400),
    progress: review.progress ? clip(fixText(review.progress, g, notes), 400) : undefined,
  };
  if (typeof out.next_game_focus === "string" && /\b(?:at least|place|placing)\s+0\b/i.test(out.next_game_focus)) {
    const first = (out.improve || []).find((x) => x && x.title);
    if (first) {
      notes.push("replaced zero-count next_game_focus");
      out.next_game_focus = clip(first.title + (first.advice ? ": " + first.advice : ""), 400);
    }
  }
  if (isCorePlayer(facts) && !wardingIsRealIssue(facts) && looksLikeWardFocus(out.next_game_focus)) {
    const alt = (out.improve || []).find((x) => x && x.title && x.category !== "vision" && !looksLikeWardFocus(`${x.title} ${x.advice || ""}`));
    if (alt) {
      notes.push("replaced core ward next_game_focus");
      out.next_game_focus = clip(alt.title + (alt.advice ? ": " + alt.advice : ""), 400);
    }
  }
  return out;
}
function isCorePlayer(facts) {
  if (facts.focus_guidance && facts.focus_guidance.role === "core") return true;
  return /Pos [123]\b/.test(String((facts.player && facts.player.role) || ""));
}
function wardingIsRealIssue(facts) {
  if (facts.focus_guidance && typeof facts.focus_guidance.warding_is_a_real_issue === "boolean") return facts.focus_guidance.warding_is_a_real_issue;
  const vis = facts.vision || {};
  return ((vis.observers_placed || 0) + (vis.sentries_placed || 0) >= 6)
    || ((vis.observers_bought || 0) + (vis.sentries_bought || 0) >= 6);
}
function looksLikeWardFocus(s) {
  return /observer|sentr|\bwards?\b/i.test(String(s || ""));
}
