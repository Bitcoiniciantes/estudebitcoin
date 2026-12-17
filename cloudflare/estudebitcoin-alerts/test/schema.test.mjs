import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATION_PATH = path.resolve(
  import.meta.dirname,
  "../migrations/0001_init.sql"
);

function createMemoryDb() {
  const db = new DatabaseSync(":memory:");
  const sql = fs.readFileSync(MIGRATION_PATH, "utf8");
  db.exec(sql);
  return db;
}

test("0001_init.sql cria todas as tabelas e inicializa cron_enabled = '1'", () => {
  const db = createMemoryDb();
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC"
    )
    .all()
    .map((r) => r.name);

  assert.deepEqual(tables, [
    "asset_monitor_state",
    "cron_runs",
    "price_alerts",
    "system_config",
    "telegram_link_tokens",
    "telegram_links",
    "telegram_processed_updates",
  ]);

  const cfg = db
    .prepare("SELECT value FROM system_config WHERE key = 'cron_enabled'")
    .get();
  assert.equal(cfg.value, "1");
});

test("price_alerts rejeita target_price_scaled <= 0 e armed_price_scaled <= 0", () => {
  const db = createMemoryDb();
  const insert = db.prepare(`
    INSERT INTO price_alerts (
      id, user_id, market, ticker, provider_symbol,
      target_price_scaled, direction, status,
      armed_price_scaled, armed_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  assert.throws(() => {
    insert.run("a1", "u1", "crypto", "BTC", "BTCUSDT", 0, "ABOVE", "active", 100, 1000, 1000, 1000);
  });

  assert.throws(() => {
    insert.run("a2", "u1", "crypto", "BTC", "BTCUSDT", 100, "ABOVE", "active", -5, 1000, 1000, 1000);
  });
});

test("idx_alerts_unique_active bloqueia duplicata ativa, permite escada de precos e permite recriar apos triggered/deleted", () => {
  const db = createMemoryDb();
  const insert = db.prepare(`
    INSERT INTO price_alerts (
      id, user_id, market, ticker, provider_symbol,
      target_price_scaled, direction, status,
      armed_price_scaled, armed_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const target1 = 5000000000000; // 50000 * 1e8
  const target2 = 5500000000000; // 55000 * 1e8
  const armed = 4600000000000;

  insert.run("a1", "u1", "crypto", "BTC", "BTCUSDT", target1, "ABOVE", "active", armed, 1000, 1000, 1000);

  // Mesmo usuario, ativo, direcao e target em status ativo/sending/paused_no_telegram -> bloqueado
  assert.throws(() => {
    insert.run("a2", "u1", "crypto", "BTC", "BTCUSDT", target1, "ABOVE", "active", armed, 1001, 1001, 1001);
  });
  assert.throws(() => {
    insert.run("a3", "u1", "crypto", "BTC", "BTCUSDT", target1, "ABOVE", "paused_no_telegram", armed, 1001, 1001, 1001);
  });

  // Escada de precos no mesmo ativo -> permitido
  insert.run("a4", "u1", "crypto", "BTC", "BTCUSDT", target2, "ABOVE", "active", armed, 1002, 1002, 1002);

  // Apos marcar como triggered ou deleted, pode criar o mesmo alvo novamente
  db.prepare("UPDATE price_alerts SET status = 'triggered' WHERE id = 'a1'").run();
  insert.run("a5", "u1", "crypto", "BTC", "BTCUSDT", target1, "ABOVE", "active", armed, 1003, 1003, 1003);

  const count = db.prepare("SELECT COUNT(*) AS c FROM price_alerts WHERE user_id = 'u1'").get().c;
  assert.equal(count, 3);
});

test("telegram_links garante unicidade de telegram_chat_id", () => {
  const db = createMemoryDb();
  const insert = db.prepare(`
    INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username, status, linked_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  insert.run("u1", "999888777", "joel", "active", 1000, 1000);
  assert.throws(() => {
    insert.run("u2", "999888777", "outro", "active", 1001, 1001);
  });
});
