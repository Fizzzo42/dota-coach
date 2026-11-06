CREATE TABLE IF NOT EXISTS players (
  account_id INTEGER PRIMARY KEY,
  watch_until INTEGER DEFAULT 0,
  last_checked INTEGER DEFAULT 0,
  last_start INTEGER DEFAULT 0,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS players_watch ON players(watch_until, last_checked);
CREATE TABLE IF NOT EXISTS analyses (
  match_id INTEGER NOT NULL,
  account_id INTEGER NOT NULL,
  status TEXT NOT NULL,           -- parsing | running | done | basic | failed
  hero_id INTEGER,
  start_time INTEGER,
  facts TEXT,
  review TEXT,
  model TEXT,
  in_tok INTEGER, out_tok INTEGER, neurons REAL,
  error TEXT,
  source TEXT,                    -- manual | auto
  attempts INTEGER DEFAULT 0,
  parse_requested_at INTEGER,
  created_at INTEGER,
  updated_at INTEGER,
  PRIMARY KEY (match_id, account_id)
);
CREATE INDEX IF NOT EXISTS analyses_status ON analyses(status, updated_at);
CREATE INDEX IF NOT EXISTS analyses_acct ON analyses(account_id, start_time);
CREATE INDEX IF NOT EXISTS analyses_created ON analyses(created_at DESC);
CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, v REAL NOT NULL, exp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cache (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL);
