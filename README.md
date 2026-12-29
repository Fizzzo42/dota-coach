# Dota Coach

A free Dota 2 coach: dashboard, benchmarks, laning, deaths and vision analysis, plus AI match reviews for your recent public games. Built on OpenDota.

**Live:** https://dota-coach.coolsolutions.ch · Part of the AI projects on [CoolSolutions.ch](https://coolsolutions.ch) · This repository is the source of truth.

## Setup & Secrets

Never commit real values. Set secrets with `npx wrangler secret put <NAME>` (or `node scripts/deploy.mjs --first`).

| Name | Type | Purpose |
|---|---|---|
| `ADMIN_SECRET` | Worker secret | Protects `/admin` and the admin API. The deploy script reads it from the untracked `ADMIN_SECRET.txt` |
| `SESSION_KEY` | Worker secret | Random key that signs sessions |
| `TURNSTILE_SECRET` | Worker secret | Cloudflare Turnstile secret key |
| `TURNSTILE_SITEKEY` | Worker var | Turnstile site key (public) |
| `DB` | D1 binding | Database `dota-coach` |
| `AI` | Workers AI binding | Match reviews |
| `RL` / `RL_HEAVY` | Rate limit bindings | 60 and 10 requests per 60 s |
| cron | Trigger | `17 * * * *` |

No OpenDota or Steam API key is needed. `deploy/config.json` holds the (non-secret) D1 id and site key; replace them when deploying to another account.

## Build & deploy

```bash
npm install
npm run build
node scripts/deploy.mjs          # first time: node scripts/deploy.mjs --first
```

## Project notes

AI reviews of recent public Dota 2 matches. Live at **https://dota-coach.fizzzo42.workers.dev**.

Search your in-game name (from your browser, via OpenDota, so Worker IP limits don't get in the way), or paste a Dota friend ID (Steam32), a Steam64 ID, a Steam profile link (`/profiles/…` or `/id/vanity`), an OpenDota / Dotabuff / STRATZ player link, or a match ID to pick from that game's players. Pick one of your 20 latest matches from the last 14 days and get a coach-style review: a grade, 3-5 prioritised fixes with timestamps and numbers, what went well, and one focus for your next game. Every player and match has a shareable URL (`/p/<account>` and `/p/<account>/m/<match>`). Opening a reviewed match link shows that review's grade, headline and next-game focus in the page title and Open Graph tags, and the review itself has Copy link / Save share card buttons (the card is drawn in the browser, with no extra Worker cost).

### What you get (v2, 2026-11-05)

- **Player dashboard** (`/p/<account>`): win rate, K/D/A, GPM/XPM, a benchmark score (0-100, how GPM, XPM, last hits, hero damage and deaths rank against OpenDota's `/benchmarks` for that hero), form strip, a "form" chart of the last 20 games with a 5-game average, win rate by game length and solo vs party, hero pool with win rate and per-hero benchmark score, lane win rates (parsed games).
- **Patterns in your games**: plain statistics over the last 60 normal/ranked games (deaths in wins vs losses, tilt after losses, session fatigue, long vs short games, best/worst hero, hero pool spread, weakest/strongest benchmark).
- **"Your focus for next game"** card: the latest AI review's focus, or the top pattern.
- **Coach history**: all AI reviews of the player, with the mistake categories that keep coming back, a grade strip over time, and the habit that shows up most often.
- **Recent AI reviews** on the start page: the latest reviews anyone requested, with the player the review is for (persona and avatar from OpenDota), hero, result and K/D/A. Requesters are not stored separately from the reviewed player, so the list labels that player as "requested for" and never shows IPs or visitor ids.
- **Match deep dive** (`/p/<account>/m/<match>`, tabs, `#laning` etc. are linkable): the Coach tab leads with the AI review's next-game focus and top fixes (or an instant "top things to fix" card if there is no review yet), then a compact **From the replay** card (time dead, gold lost, damage split, who you hit, lane efficiency, Roshan presence, the biggest gold swing) and a **This patch** card (the hero's Divine/Immortal win rate from OpenDota `/heroStats` plus popular core items vs what you bought). Other tabs cover benchmark percentiles, laning at 10:00 vs lane opponents + last-hit curve, net-worth vs enemy in your role, team gold/XP advantage with your deaths marked, gold sources, item timeline + popular items on the hero, every death in context (pick-off vs teamfight, gold lost, team lead), teamfight table, ward map, an interactive vision timeline (which observers and sentries are up at each second, plus recent team deaths), runes, scoreboard. Kill participation and teamfight presence are shown as two different numbers. Hover a match-header stat for a plain-language tip.
- **AI review** now tags each fix with a category and, when earlier reviews exist, comments on progress (`previous_reviews` are read from D1, not from the upload).
- Remembers the last 6 profiles locally; Web Share on mobile; bulk "request parse" for up to 5 unparsed recent games.

All dashboard and deep-dive numbers are computed in the visitor's browser from OpenDota, so they cost the Worker nothing and need no AI.

### Architecture

```
Browser (single page, src/ui.html)
  ├─ OpenDota API (directly, with the visitor's own IP and quota): profile, recent matches, match, parse request, item popularity, heroStats, hero matchups, constants/patch
  └─ Worker dota-coach (src/worker.js), Cloudflare Free plan
       ├─ D1 "dota-coach": analyses (cached reviews), counters (budgets and rate limits), cache (Steam vanity lookups)
       ├─ GET /api/reviews/recent: latest finished AI reviews (read-only, no AI) for the start-page feed
       ├─ GET /api/reviews/<account>: the player's finished reviews (read-only, no AI) for the coach history
       ├─ Workers AI: @cf/openai/gpt-oss-120b
       ├─ Turnstile widget "dota-coach" (managed) → 12 h signed session cookie
       └─ Rate Limiting bindings RL (60/min/IP) and RL_HEAVY (10/min/IP)
```

**Why the browser talks to OpenDota.** OpenDota rate-limits per IP. Cloudflare Workers make outbound requests from shared IPs, and those IPs are far past OpenDota's free daily limit (the probe got `429 daily api limit exceeded`, remaining-day −15648). A key-based OpenDota plan would need billing. So the page fetches OpenDota data directly (OpenDota allows CORS), and the Worker only gets the one match the visitor wants reviewed.

**Review flow.**
1. The page checks `/api/status` (budget and session). If needed, it shows the Turnstile check and gets a session cookie.
2. It fetches `/matches/{id}`. **A review can only be requested once OpenDota has parsed the replay.** Until then the match page shows a "Request parse" button (`POST /request/{id}` to OpenDota, from the visitor's browser, at most once per 10 min per match). The page then checks OpenDota on its own (every 30 s at first, then every 2 min, and again when you come back to the tab) and unlocks the review once the replay is parsed. The match list shows "Not parsed yet" for those games. Auto-review requests the parse and picks the game up at a later 5-minute check once it's parsed.
3. The parse gate is also enforced by the Worker (see below), so there is no basic-stats fallback any more. Old `basic` reviews stay viewable.
4. The page drops unused heavy fields (`src/trim.js`) and POSTs the match to `/api/analyze`. That's about 140 KB for a parsed match.
5. The Worker sanitizes the data, checks it, builds the fact sheet (`src/facts.js`), calls the model once, and stores the result in D1 forever.

**Fact sheet** (`src/facts.js`). It contains numbers and game constants only:
- **Context:** role and position, lane, rank, allies and enemies.
- **Benchmarks and laning:** percentiles against the same hero, and laning at 10 min against the lane opponents.
- **Timelines and timings:** a 5-40 min timeline, item timings, ability casts and the skill build.
- **Play events:** vision (for supports), each death with its fight context, map side and team gold lead, kills timing, teamfights, runes, buybacks, gold sources, damage taken and objectives.
- **Verified findings:** extra locked sentences the model should quote: exact K/D/A, kill participation vs teamfight presence, ward counts and lifetimes (including who dewarded you), unused key actives (bought vs `item_uses` vs later deaths), ending unspent gold, backpack contents, power-rune totals, time spent dead and gold lost to deaths, lane efficiency, damage split (heroes / buildings / Roshan / creeps, and who you hit most), whether that damage landed on enemy cores vs supports, objective presence (alive or dead for your team's Roshan, Tormentor and tower kills), the biggest gold swings against your team, your biggest single hit, smoke use, and popular core items you bought or skipped. OpenDota has no inventory-at-death snapshot, so a BKB "in the backpack during a death" can only be inferred, not proven.
- **Item benchmark:** the most popular items on that hero, plus `item_vs_popular` (bought vs skipped popular mid/late items, with your timings). There is still no "typical timing in your bracket" dataset in the free API.
- **Current-patch context** (`current_patch_context`, ~300 tokens): always attached to every review. It has an `availability` flag (`full`, `partial`, `notes_only`, or `unavailable`) so a missing client-meta upload or a Valve cache miss is labelled instead of silent. When rates load, it includes the hero's Divine/Immortal win rate, lane-opponent rates, matchup rates vs the five enemies, and a short list of Valve patch-note changes for that hero and the items the player bought. OpenDota numbers are fetched in the browser (same reason as the other stats) and POSTed with the match; Valve notes (`https://www.dota2.com/datafeed/patchnoteslist` and `/patchnotes?version=X&language=english`) are fetched by the Worker and cached in D1 for a day. The prompt tells the model to cite only these meta numbers, use them to judge the build and matchup, and not invent patch changes or win rates.

The prompt (`src/prompt.js`) tells the model to use only these facts. General knowledge has to be labelled as general advice, and the review should be tailored to hero, role and bracket.

**Teamfight presence.** A player is in a recorded teamfight only if they dealt damage, died, got a kill, or used an ability in that fight (`teamfights[].players[i]`, same index as `match.players`). Healing or lifesteal alone does not count — that previously marked Queen of Pain as 27/27 in match 9077774232. OpenDota's `teamfight_participation` is a different number: (kills + assists) / team kills. The UI and the fact sheet keep both, and label them separately.

**Number checks (`src/validate.js`).** After the model writes a review, the Worker rewrites a few known slips against the fact sheet: swapped kills/assists, `N/N teamfights` that disagrees with `you_participated/total`, cited ward counts ("you placed N observers"), a percentile written as "% of team damage", and a K/D/A whose three numbers are a permutation of the real one. Target language is left alone ("Place at least 3 observers" is not rewritten to the player's actual count), which previously turned a core's "place 2 wards" into "place 0 wards". For a core, a next-game focus about warding is rewritten to a non-vision improve point unless they bought or placed a support-like number of wards (6+). It does not invent new advice.

### Anti-abuse and limits (all in `CFG` at the top of `src/worker.js`)

| Measure | Value |
|---|---|
| One review per (match_id, account_id), cached forever once it succeeds; re-requests are free and don't need Turnstile | A failed or timed-out attempt is refunded (player, visitor and site daily slots) and can be retried. Max 3 failed attempts per match per UTC day, with a 60s cooldown. Stuck `running` rows older than 180s are marked failed and refunded (hourly cron, and whenever the remaining count is read). Site remaining is `min(count cap left, floor((8000 − neurons used today) / typical review cost))`, where the typical cost is the p75 of the last week's completed reviews (fallback 360 if none). The analyze gate uses the same figure, so the UI does not advertise a review the server would refuse. Failed attempts do not count. |
| Hard global AI budget per UTC day | 8,000 neurons (Cloudflare Workers AI free allocation is 10,000/day, reset at 00:00 UTC; the extra 2,000 is a ~20% safety margin) **and** 30 reviews |
| Budget accounting | 700 neurons reserved before each call, settled with the real `usage.neurons`; Workers AI error 3036 locks the day. If the model returns an unreadable review, one extra call is made after reserving another 700 neurons (no second daily-review slot). The retry is skipped when there is not enough neuron headroom. |
| Turnstile (managed) before any new review → HMAC-signed HttpOnly session cookie | 12 h, max 20 verifications per IP per day |
| New reviews per IP (IPv6 keyed by /64) per day | 8 |
| New reviews per browser session per day | 8 |
| New reviews per Dota account per day | 6 (admin/`watch.mjs` skips this, so regenerating saved reviews does not block that player's auto-reviews the same day) |
| Only recent matches | last 14 days, ≥ 10 min, the account must be in the match (admin may refresh an older saved review) |
| Parsed replays only | `/api/analyze` returns `409 {"error":"Replay not parsed yet…","need_parse":true}` unless the upload has a parser `version`, isn't flagged `od_data.has_parsed=false`, and the player has `gold_t`/`lh_t` timelines. The Worker also asks OpenDota itself (`/matches/{id}`, reads only the first bytes, 4 s timeout, positive answers cached 30 days) and refuses if OpenDota says unparsed. If OpenDota can't be reached from the Worker, the upload check decides. **As of 2026-11-01 that is always the case**: the probe below got `429 minute rate limit exceeded` (remaining-day −26,398) from the Worker, so in practice the gate trusts the uploaded data, like the rest of the trust model. All of this runs before the budget, quotas and the AI call, so a refused request uses no quota (only the per-minute burst counter). Admin/`watch.mjs` requests are gated too. |
| Burst limits | RL 60/min (all API), RL_HEAVY 10/min (POST + resolve), plus an exact D1 counter of 12/min for the same routes |
| Input validation | numeric IDs only; POST must be same-origin JSON; 8 KB body cap (1.5 MB for `/api/analyze`) |
| No user text reaches the model | uploaded match JSON is sanitized so only numbers, booleans and `[A-Za-z0-9_]{0,64}` strings survive (no names, chat or sentences) |
| Strict security headers | CSP, nosniff, `frame-ancestors 'none'` |
| Admin view | `/admin`, protected by the `ADMIN_SECRET` Worker secret (Bearer header, HMAC-compared) |

**Trust model.** The match JSON comes from the visitor's browser, so a malicious user could upload invented stats for a match they are really in. What that buys them:
- A wrong review of that match.
- It still costs them Turnstile solves and counts against every cap above.

The parse gate's OpenDota cross-check stops someone from passing an unparsed match off as parsed whenever OpenDota answers the Worker. Since only the first review of a (match, player) pair is stored, they could also pre-empt the real review of their own recent match. The owner can delete a bad review with the admin `delete_review` action.

### Costs

Everything runs on the Cloudflare Free plan: Workers, D1, Workers AI, Turnstile and Rate Limiting. No paid plan or billing is enabled. On the Free plan, Workers AI refuses requests over the daily allocation (error 3036) instead of billing.

**Measured cost per review with gpt-oss-120b:**

| Review | Input tokens | Output tokens | Neurons |
|---|---|---|---|
| 1 | 3,450 | 2,545 | 283 |
| 2 | 3,627 | 1,450 | 214 |
| 3 | 3,911 | 1,710 | 241 |

That's roughly 210-300 neurons per review, so about 30-45 reviews fit in 10k neurons. The caps (8k neurons, 30 reviews) leave headroom.

**Model choice.** `@cf/openai/gpt-oss-120b`:
- It's the strongest reasoning model that the Free plan allows. deepseek-v4.x, glm-5.x and kimi-k2.x return 403 / 5035 on Free.
- It's cheap per review, and a review takes about 20-35 s.
- nemotron-3-120b cost about 2× the neurons, was slower and truncated its output. llama-3.3-70b, qwen3-30b and gemma-4-26b are weaker at numeric reasoning.

### Admin

Get usage stats:

```bash
S=https://dota-coach.fizzzo42.workers.dev; A="authorization: Bearer $(cat ADMIN_SECRET.txt)"
curl -s $S/api/admin -H "$A"
```

Simulate an exhausted budget for N minutes, then switch it back:

```bash
curl -s -X POST $S/api/admin -H "$A" -H 'content-type: application/json' -d '{"action":"force_budget_exhausted","minutes":5}'
curl -s -X POST $S/api/admin -H "$A" -H 'content-type: application/json' -d '{"action":"force_budget_exhausted","off":true}'
```

Check whether the Worker can reach OpenDota right now (the parse gate's cross-check needs it):

```bash
curl -s -X POST $S/api/admin -H "$A" -H 'content-type: application/json' -d '{"action":"probe_opendota","match_id":123}'
```

Delete a review so it can be regenerated (or use `watch.mjs --match <id> --regen`, which deletes then re-runs the current fact sheet):

```bash
curl -s -X POST $S/api/admin -H "$A" -H 'content-type: application/json' -d '{"action":"delete_review","match_id":123,"account_id":456}'
```

The browser version is at `/admin`; paste the secret there.

### Auto-review of new games

- **In the browser:** with "Auto-review new games" on (stored per browser), opening the player page detects matches newer than the last visit and reviews the newest one from the last 24 h. While the tab stays open, it re-checks every 5 minutes.
- **Background:** a Worker cron can't do this, because OpenDota blocks Worker IPs (see above). The cron runs hourly for housekeeping only. For a background watcher, run this on your own PC:
  ```bash
  ADMIN_SECRET=$(cat ADMIN_SECRET.txt) node scripts/watch.mjs <account_id> --loop
  ADMIN_SECRET=$(cat ADMIN_SECRET.txt) node scripts/watch.mjs <account_id> --match <id> --regen
  ```
  It uses your IP for OpenDota and the admin token instead of Turnstile. The global budget and per-player caps still apply.

### Build and redeploy

```bash
npm install                       # esbuild (+ better-sqlite3 for the local test)
python3 scripts/gen_constants.py  # optional: refresh heroes/items/abilities after a patch
node scripts/build.mjs            # → dist/worker.js
node scripts/localtest.mjs        # local smoke test with SQLite D1 shim + mock AI
node scripts/devserver.mjs 8787   # full local site on http://localhost:8787 (SQLite D1, mock AI, no Turnstile)
node scripts/deploy.mjs           # → deploy/step_worker.js (no secrets inside)
```

Then run `deploy/step_worker.js` with the Cloudflare API, for example through the Cloudflare MCP `execute` tool with `code: "$file:/abs/path/deploy/step_worker.js"`. It:
- uploads the Worker with its bindings, keeping existing secrets (`keep_bindings: ["secret_text"]`);
- enables workers.dev;
- sets the cron.

`node scripts/deploy.mjs --first` also creates the Turnstile widget and sets `SESSION_KEY`, `ADMIN_SECRET` (from `ADMIN_SECRET.txt`) and `TURNSTILE_SECRET`. It writes to `/tmp` because the output contains a secret; delete the file after use.

The D1 schema is in `src/schema.sql`. Database `dota-coach` has id `a8c5770b-2433-49aa-928b-1489da7c3fdd`.

### Known limitations

- **Visitor-supplied data.** OpenDota data is fetched by the visitor's browser, so reviews depend on the visitor's OpenDota quota (60/min, about 2-3k/day per IP). The trust model is described above.
- **No background auto-review from the Worker.** It needs the page to be open, or the local `watch.mjs`.
- **Parse waits happen in the open tab.** If the visitor closes it, the parse request still goes to OpenDota, and the button is unlocked the next time the match page is opened after parsing finished. Replays OpenDota can't parse (e.g. expired replays) can't be reviewed.
- **Patch-sensitive constants.** Hero, item and ability constants are baked in, so rerun `gen_constants.py` after a big patch. The model's general Dota knowledge may lag the current patch. Ability and item advice is prompted to stick to the hero's real abilities, but it can still be off.
- **No bracket timing benchmarks.** Item comparisons use OpenDota popularity (what high-rank public games buy) plus your purchase times, not a "typical BKB minute in Archon" table — that dataset is not in the free API. The quick check's thresholds (last hits at 10, first big item, wards per 10 min) are rules of thumb by role.
- **No dynamic Open Graph image.** A server-rendered PNG (WASM SVG-to-PNG or drawing text into a bitmap) would exceed the Workers Free CPU limit of 10 ms per request, and Cloudflare Images / Browser Rendering are paid. Review links still get a matching title and description; the share card is drawn in the visitor's browser.
- **Fonts** come from Google Fonts (CSP allows fonts.googleapis.com / fonts.gstatic.com).
- **Approximate burst limits.** The Rate Limiting binding is approximate and per location; the D1 counter backs it up. Rotating-IP attackers are still bounded by Turnstile, the per-session, per-player and global caps.
- **CPU.** The Free plan has a 10 ms CPU limit per request. Sanitize plus fact building measured about 2-7 ms locally for a parsed match.

## Testing & CI

```bash
npm ci && npx playwright install chromium
npm test
```

`npm test` builds the Worker and runs the quota, fact-sheet, validation and API tests plus a headless Chromium walkthrough. All match data is synthetic and OpenDota and Workers AI are mocked.

GitHub Actions (`.github/workflows/ci.yml`) runs these checks on every push to `main` and every pull request. No secrets are needed. Dependabot (`.github/dependabot.yml`) checks for updates monthly, groups minor and patch updates into one PR and keeps major updates separate.
