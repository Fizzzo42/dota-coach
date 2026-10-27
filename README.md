# Dota Coach

AI reviews of recent public Dota 2 matches. Live at **https://dota-coach.fizzzo42.workers.dev**.

Paste a Dota friend ID (Steam32), a Steam64 ID, a Steam profile link (`/profiles/…` or `/id/vanity`), or an OpenDota / Dotabuff / STRATZ player link. Pick one of your 20 latest matches from the last 14 days and get a coach-style review: a grade, 3-5 prioritised fixes with timestamps and numbers, what went well, and one focus for your next game. Every player and match has a shareable URL (`/p/<account>` and `/p/<account>/m/<match>`).

## Architecture

```
Browser (single page, src/ui.html)
  ├─ OpenDota API (directly, with the visitor's own IP and quota): profile, recent matches, match, parse request, item popularity
  └─ Worker dota-coach (src/worker.js), Cloudflare Free plan
       ├─ D1 "dota-coach": analyses (cached reviews), counters (budgets and rate limits), cache (Steam vanity lookups)
       ├─ Workers AI: @cf/openai/gpt-oss-120b
       ├─ Turnstile widget "dota-coach" (managed) → 12 h signed session cookie
       └─ Rate Limiting bindings RL (60/min/IP) and RL_HEAVY (10/min/IP)
```

**Why the browser talks to OpenDota.** OpenDota rate-limits per IP. Cloudflare Workers make outbound requests from shared IPs, and those IPs are far past OpenDota's free daily limit (the probe got `429 daily api limit exceeded`, remaining-day −15648). A key-based OpenDota plan would need billing. So the page fetches OpenDota data directly (OpenDota allows CORS), and the Worker only gets the one match the visitor wants reviewed.

**Review flow.**
1. The page checks `/api/status` (budget and session). If needed, it shows the Turnstile check and gets a session cookie.
2. It fetches `/matches/{id}`. If the replay isn't parsed, it sends `POST /request/{id}` to OpenDota and shows "Analyzing… waiting for OpenDota to parse". It re-checks every 20 s.
3. If parsing takes more than 15 minutes, or the visitor clicks "Don't wait", the review uses basic stats only (`status: basic`).
4. The page drops unused heavy fields (`src/trim.js`) and POSTs the match to `/api/analyze`. That's about 140 KB for a parsed match.
5. The Worker sanitizes the data, checks it, builds the fact sheet (`src/facts.js`), calls the model once, and stores the result in D1 forever.

**Fact sheet** (`src/facts.js`). It contains numbers and game constants only:
- **Context:** role and position, lane, rank, allies and enemies.
- **Benchmarks and laning:** percentiles against the same hero, and laning at 10 min against the lane opponents.
- **Timelines and timings:** a 5-40 min timeline, item timings, ability casts and the skill build.
- **Play events:** vision (for supports), each death with its fight context, map side and team gold lead, kills timing, teamfights, runes, buybacks, gold sources, damage taken and objectives.
- **Item benchmark:** the most popular items on that hero.

The prompt (`src/prompt.js`) tells the model to use only these facts. General knowledge has to be labelled as general advice, and the review should be tailored to hero, role and bracket.

## Anti-abuse and limits (all in `CFG` at the top of `src/worker.js`)

| Measure | Value |
|---|---|
| One review per (match_id, account_id), cached forever; re-requests are free and don't need Turnstile | – |
| Hard global AI budget per UTC day | 8,000 neurons (free allocation is 10,000) **and** 30 reviews |
| Budget accounting | 700 neurons reserved before each call, settled with the real `usage.neurons`; Workers AI error 3036 locks the day |
| Turnstile (managed) before any new review → HMAC-signed HttpOnly session cookie | 12 h, max 20 verifications per IP per day |
| New reviews per IP (IPv6 keyed by /64) per day | 8 |
| New reviews per browser session per day | 8 |
| New reviews per Dota account per day | 6 |
| Only recent matches | last 14 days, ≥ 10 min, the account must be in the match |
| Burst limits | RL 60/min (all API), RL_HEAVY 10/min (POST + resolve), plus an exact D1 counter of 12/min for the same routes |
| Input validation | numeric IDs only; POST must be same-origin JSON; 8 KB body cap (1.5 MB for `/api/analyze`) |
| No user text reaches the model | uploaded match JSON is sanitized so only numbers, booleans and `[A-Za-z0-9_]{0,64}` strings survive (no names, chat or sentences) |
| Strict security headers | CSP, nosniff, `frame-ancestors 'none'` |
| Admin view | `/admin`, protected by the `ADMIN_SECRET` Worker secret (Bearer header, HMAC-compared) |

**Trust model.** The match JSON comes from the visitor's browser, so a malicious user could upload invented stats for a match they are really in. What that buys them:
- A wrong review of that match.
- It still costs them Turnstile solves and counts against every cap above.

Since only the first review of a (match, player) pair is stored, they could also pre-empt the real review of their own recent match. The owner can delete a bad review with the admin `delete_review` action.

## Costs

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

## Admin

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

Delete a review so it can be regenerated:

```bash
curl -s -X POST $S/api/admin -H "$A" -H 'content-type: application/json' -d '{"action":"delete_review","match_id":123,"account_id":456}'
```

The browser version is at `/admin`; paste the secret there.

## Auto-review of new games

- **In the browser:** with "Auto-review new games" on (stored per browser), opening the player page detects matches newer than the last visit and reviews the newest one from the last 24 h. While the tab stays open, it re-checks every 5 minutes.
- **Background:** a Worker cron can't do this, because OpenDota blocks Worker IPs (see above). The cron runs hourly for housekeeping only. For a background watcher, run this on your own PC:
  ```bash
  ADMIN_SECRET=$(cat ADMIN_SECRET.txt) node scripts/watch.mjs <account_id> --loop
  ```
  It uses your IP for OpenDota and the admin token instead of Turnstile. The global budget and per-player caps still apply.

## Build and redeploy

```bash
npm install                       # esbuild (+ better-sqlite3 for the local test)
python3 scripts/gen_constants.py  # optional: refresh heroes/items/abilities after a patch
node scripts/build.mjs            # → dist/worker.js
node scripts/localtest.mjs        # local smoke test with SQLite D1 shim + mock AI
node scripts/deploy.mjs           # → deploy/step_worker.js (no secrets inside)
```

Then run `deploy/step_worker.js` with the Cloudflare API, for example through the Cloudflare MCP `execute` tool with `code: "$file:/abs/path/deploy/step_worker.js"`. It:
- uploads the Worker with its bindings, keeping existing secrets (`keep_bindings: ["secret_text"]`);
- enables workers.dev;
- sets the cron.

`node scripts/deploy.mjs --first` also creates the Turnstile widget and sets `SESSION_KEY`, `ADMIN_SECRET` (from `ADMIN_SECRET.txt`) and `TURNSTILE_SECRET`. It writes to `/tmp` because the output contains a secret; delete the file after use.

The D1 schema is in `src/schema.sql`. Database `dota-coach` has id `a8c5770b-2433-49aa-928b-1489da7c3fdd`.

## Known limitations

- **Visitor-supplied data.** OpenDota data is fetched by the visitor's browser, so reviews depend on the visitor's OpenDota quota (60/min, about 2-3k/day per IP). The trust model is described above.
- **No background auto-review from the Worker.** It needs the page to be open, or the local `watch.mjs`.
- **Parse waits happen in the open tab.** If the visitor closes it, the parse request still goes to OpenDota, and the review resumes the next time the match page is opened.
- **Patch-sensitive constants.** Hero, item and ability constants are baked in, so rerun `gen_constants.py` after a big patch. The model's general Dota knowledge may lag the current patch. Ability and item advice is prompted to stick to the hero's real abilities, but it can still be off.
- **No timing benchmarks.** Item benchmarks are popularity only; there's no "typical timing in your bracket" dataset.
- **Approximate burst limits.** The Rate Limiting binding is approximate and per location; the D1 counter backs it up. Rotating-IP attackers are still bounded by Turnstile, the per-session, per-player and global caps.
- **CPU.** The Free plan has a 10 ms CPU limit per request. Sanitize plus fact building measured about 2-7 ms locally for a parsed match.
