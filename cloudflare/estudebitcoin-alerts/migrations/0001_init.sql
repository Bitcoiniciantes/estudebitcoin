-- Migration 0001: Schema inicial do sistema de alertas Telegram 24/7 (EstudeBitcoin)

CREATE TABLE IF NOT EXISTS system_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO system_config (key, value, updated_at)
VALUES ('cron_enabled', '1', CAST(strftime('%s', 'now') AS INTEGER) * 1000);

CREATE TABLE IF NOT EXISTS telegram_links (
  user_id TEXT PRIMARY KEY,
  telegram_chat_id TEXT NOT NULL UNIQUE,
  telegram_username TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'blocked')),
  linked_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS telegram_link_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_telegram_link_tokens_user_id
  ON telegram_link_tokens(user_id);

CREATE TABLE IF NOT EXISTS telegram_processed_updates (
  update_id INTEGER PRIMARY KEY,
  processed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_monitor_state (
  market TEXT NOT NULL CHECK (market IN ('crypto', 'stock', 'b3')),
  provider_symbol TEXT NOT NULL,
  last_checked_at INTEGER NOT NULL,
  last_quote_price_scaled INTEGER,
  last_quote_at INTEGER,
  last_provider TEXT,
  last_error TEXT,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (market, provider_symbol)
);

CREATE TABLE IF NOT EXISTS price_alerts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  market TEXT NOT NULL CHECK (market IN ('crypto', 'stock', 'b3')),
  ticker TEXT NOT NULL,
  provider_symbol TEXT NOT NULL,
  target_price_scaled INTEGER NOT NULL CHECK (target_price_scaled > 0),
  direction TEXT NOT NULL CHECK (direction IN ('ABOVE', 'BELOW')),
  status TEXT NOT NULL CHECK (status IN ('active', 'sending', 'triggered', 'failed', 'paused_no_telegram', 'deleted')),
  armed_price_scaled INTEGER NOT NULL CHECK (armed_price_scaled > 0),
  armed_at INTEGER NOT NULL,
  triggered_price_scaled INTEGER,
  triggered_quote_at INTEGER,
  triggered_at INTEGER,
  lease_expires_at INTEGER,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_alerts_user_status
  ON price_alerts(user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_alerts_active_asset
  ON price_alerts(status, market, provider_symbol);

CREATE INDEX IF NOT EXISTS idx_alerts_sending_lease
  ON price_alerts(status, lease_expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_unique_active
  ON price_alerts(user_id, market, provider_symbol, direction, target_price_scaled)
  WHERE status IN ('active', 'sending', 'paused_no_telegram');

CREATE TABLE IF NOT EXISTS cron_runs (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  assets_checked INTEGER NOT NULL DEFAULT 0,
  alerts_claimed INTEGER NOT NULL DEFAULT 0,
  alerts_sent INTEGER NOT NULL DEFAULT 0,
  alerts_failed INTEGER NOT NULL DEFAULT 0,
  stale_quotes INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT
);
