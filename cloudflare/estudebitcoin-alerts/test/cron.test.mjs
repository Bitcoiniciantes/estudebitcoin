import test from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../src/index.js";
import { evaluateAlertTrigger, runCronCycle } from "../src/cron.js";
import { isMarketOpen } from "../src/market-hours.js";
import { createD1Mock } from "./helpers/d1-mock.mjs";

function createCronHarness(initialNow = 1_797_526_800_000) {
  let currentNow = initialNow;
  const db = createD1Mock();
  const sentMessages = [];
  let quoteMap = {};
  let telegramHandler = async ({ chatId, text, parseMode }) => {
    sentMessages.push({ chatId, text, parseMode });
    return { ok: true, status: 200 };
  };

  const env = {
    DB: db,
    CRON_ENABLED: "true",
    MAX_ASSETS_PER_RUN: "20",
    QUOTE_MAX_AGE_CRYPTO_SEC: "300",
    QUOTE_MAX_AGE_STOCK_SEC: "300",
    QUOTE_MAX_AGE_B3_SEC: "1500",
  };

  const options = {
    now: () => currentNow,
    isMarketOpen: () => true,
    quoteFetcher: async ({ providerSymbol }) => {
      const q = quoteMap[providerSymbol];
      if (!q) throw new Error("missing mock quote");
      return typeof q === "function" ? q() : q;
    },
    telegramSend: (args) => telegramHandler(args),
  };

  const worker = createWorker(options);

  return {
    db,
    env,
    options,
    worker,
    sentMessages,
    setNow: (v) => {
      currentNow = v;
    },
    advanceMs: (ms) => {
      currentNow += ms;
    },
    setQuote: (symbol, quote) => {
      quoteMap[symbol] = quote;
    },
    setTelegramHandler: (fn) => {
      telegramHandler = fn;
    },
    linkUser: (userId, chatId, status = "active") => {
      db.sqlite
        .prepare(
          `INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username, status, linked_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET status = excluded.status`
        )
        .run(userId, chatId, userId, status, currentNow, currentNow);
    },
    insertAlert: ({
      id,
      userId = "user-a",
      market = "crypto",
      ticker = "BTC",
      providerSymbol = "BTCUSDT",
      target = 5000000000000,
      direction = "ABOVE",
      status = "active",
      armedPrice = 4600000000000,
      armedAt = currentNow - 120_000,
      leaseExpiresAt = null,
      deliveryAttempts = 0,
      nextAttemptAt = null,
    }) => {
      db.sqlite
        .prepare(
          `INSERT INTO price_alerts (
            id, user_id, market, ticker, provider_symbol,
            target_price_scaled, direction, status,
            armed_price_scaled, armed_at, lease_expires_at,
            delivery_attempts, next_attempt_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          userId,
          market,
          ticker,
          providerSymbol,
          target,
          direction,
          status,
          armedPrice,
          armedAt,
          leaseExpiresAt,
          deliveryAttempts,
          nextAttemptAt,
          armedAt,
          armedAt
        );
    },
  };
}

test("Kill Switch aborta se CRON_ENABLED !== 'true' ou system_config.cron_enabled !== '1'", async () => {
  const h = createCronHarness();
  h.linkUser("user-a", "chat-a");
  h.insertAlert({ id: "a1", target: 4500000000000, direction: "BELOW" });
  h.setQuote("BTCUSDT", {
    priceScaled: 4400000000000,
    quoteAt: Date.now(),
    provider: "mock",
    candles: [],
  });

  const resEnvOff = await runCronCycle(
    { ...h.env, CRON_ENABLED: "false" },
    h.options
  );
  assert.equal(resEnvOff.skipped, true);
  assert.equal(resEnvOff.reason, "env_disabled");
  assert.equal(h.sentMessages.length, 0);

  h.db.sqlite
    .prepare("UPDATE system_config SET value = '0' WHERE key = 'cron_enabled'")
    .run();
  const resDbOff = await runCronCycle(h.env, h.options);
  assert.equal(resDbOff.skipped, true);
  assert.equal(resDbOff.reason, "db_disabled");
  assert.equal(h.sentMessages.length, 0);
});

test("Calendario de pregao respeita Cripto 24/7, B3, EUA, fins de semana e feriados", () => {
  // Domingo 2026-12-20T15:00:00Z -> Cripto aberto, B3 e EUA fechados
  const sunday = Date.parse("2026-12-20T15:00:00Z");
  assert.equal(isMarketOpen("crypto", sunday), true);
  assert.equal(isMarketOpen("b3", sunday), false);
  assert.equal(isMarketOpen("stock", sunday), false);

  // Quinta 2026-12-17T15:00:00Z (12:00 BRT, 10:00 EST) -> todos abertos
  const thursday = Date.parse("2026-12-17T15:00:00Z");
  assert.equal(isMarketOpen("crypto", thursday), true);
  assert.equal(isMarketOpen("b3", thursday), true);
  assert.equal(isMarketOpen("stock", thursday), true);

  // Feriado B3 (2026-11-20 Consciencia Negra, 15:00Z = 12:00 BRT) -> B3 fechado, EUA aberto
  const b3Holiday = Date.parse("2026-11-20T15:00:00Z");
  assert.equal(isMarketOpen("b3", b3Holiday), false);
  assert.equal(isMarketOpen("stock", b3Holiday), true);

  // Feriado NYSE (2026-11-26 Thanksgiving, 15:00Z = 10:00 EST) -> EUA fechado, B3 aberto
  const nyseHoliday = Date.parse("2026-11-26T15:00:00Z");
  assert.equal(isMarketOpen("stock", nyseHoliday), false);
  assert.equal(isMarketOpen("b3", nyseHoliday), true);

  // Horario de verao EUA (2026-07-15T13:45:00Z = 09:45 EDT -> aberto; 20:15Z = 16:15 EDT -> fechado)
  assert.equal(isMarketOpen("stock", Date.parse("2026-07-15T13:45:00Z")), true);
  assert.equal(isMarketOpen("stock", Date.parse("2026-07-15T20:15:00Z")), false);
});

test("Frescor por mercado: descarta >5m em Cripto/EUA, aceita 16m na B3 e descarta >25m na B3", async () => {
  const now = 1_797_526_800_000;
  const h = createCronHarness(now);
  h.linkUser("user-a", "chat-a");

  h.insertAlert({
    id: "btc-stale",
    market: "crypto",
    ticker: "BTC",
    providerSymbol: "BTCUSDT",
    target: 5000000000000,
    direction: "ABOVE",
  });
  h.insertAlert({
    id: "nvda-stale",
    market: "stock",
    ticker: "NVDA",
    providerSymbol: "NVDA",
    target: 14000000000,
    direction: "ABOVE",
  });
  h.insertAlert({
    id: "petr-ok",
    market: "b3",
    ticker: "PETR4",
    providerSymbol: "PETR4.SA",
    target: 4000000000,
    direction: "ABOVE",
    armedAt: now - 20 * 60 * 1000,
  });
  h.insertAlert({
    id: "vale-stale",
    market: "b3",
    ticker: "VALE3",
    providerSymbol: "VALE3.SA",
    target: 6000000000,
    direction: "ABOVE",
  });

  // Cripto 6m atras (>5m -> stale)
  h.setQuote("BTCUSDT", {
    priceScaled: 5200000000000,
    quoteAt: now - 6 * 60 * 1000,
    provider: "binance_vision",
    candles: [],
  });
  // EUA 6m atras (>5m -> stale)
  h.setQuote("NVDA", {
    priceScaled: 14500000000,
    quoteAt: now - 6 * 60 * 1000,
    provider: "bitcoiniciantes-ia",
    candles: [],
  });
  // B3 16m atras (<=25m -> aceito e dispara!)
  h.setQuote("PETR4.SA", {
    priceScaled: 4050000000,
    quoteAt: now - 16 * 60 * 1000,
    provider: "bitcoiniciantes-ia",
    candles: [],
  });
  // B3 26m atras (>25m -> stale)
  h.setQuote("VALE3.SA", {
    priceScaled: 6200000000,
    quoteAt: now - 26 * 60 * 1000,
    provider: "bitcoiniciantes-ia",
    candles: [],
  });

  const res = await runCronCycle(h.env, h.options);
  assert.equal(res.assetsChecked, 4);
  assert.equal(res.staleQuotes, 3);
  assert.equal(res.alertsSent, 1);
  assert.equal(h.sentMessages.length, 1);
  assert.ok(h.sentMessages[0].text.includes("PETR4"));
});

test("Regra estrita de toque: pavio de candle anterior a armed_at nao dispara falso positivo", () => {
  const armedAt = 1_700_000_000_000;
  const alert = {
    target_price_scaled: 5000000000000,
    direction: "ABOVE",
    armed_at: armedAt,
  };

  // Candle abriu 10s antes de armed_at com high acima do alvo, mas currentPrice abaixo
  const resOldWick = evaluateAlertTrigger(
    alert,
    {
      priceScaled: 4900000000000,
      candles: [
        {
          openTime: armedAt - 10_000,
          highScaled: 5100000000000,
          lowScaled: 4800000000000,
        },
      ],
    },
    0
  );
  assert.equal(resOldWick.triggered, false);

  // Candle abriu DEPOIS de armed_at e DEPOIS de prevCheckedAt com high acima do alvo -> dispara
  const resNewWick = evaluateAlertTrigger(
    alert,
    {
      priceScaled: 4950000000000,
      candles: [
        {
          openTime: armedAt + 60_000,
          highScaled: 5050000000000,
          lowScaled: 4900000000000,
        },
      ],
    },
    armedAt
  );
  assert.equal(resNewWick.triggered, true);
  assert.equal(resNewWick.triggerPriceScaled, 5050000000000);
});

test("Claim concorrente: apenas uma execucao reivindica e envia o alerta", async () => {
  const now = 1_797_526_800_000;
  const h = createCronHarness(now);
  h.linkUser("user-a", "chat-a");
  h.insertAlert({ id: "race-1", target: 5000000000000, direction: "ABOVE" });
  h.setQuote("BTCUSDT", {
    priceScaled: 5100000000000,
    quoteAt: now,
    provider: "mock",
    candles: [],
  });

  const [r1, r2] = await Promise.all([
    runCronCycle(h.env, h.options),
    runCronCycle(h.env, h.options),
  ]);

  assert.equal(r1.alertsSent + r2.alertsSent, 1);
  assert.equal(h.sentMessages.length, 1);
});

test("Lease recovery recupera alerta preso em sending (<3 tentativas -> active; >=3 -> failed)", async () => {
  const now = 1_797_526_800_000;
  const h = createCronHarness(now);
  h.linkUser("user-a", "chat-a");

  h.insertAlert({
    id: "lease-retry",
    status: "sending",
    leaseExpiresAt: now - 10_000,
    deliveryAttempts: 1,
  });
  h.insertAlert({
    id: "lease-fail",
    target: 5100000000000,
    status: "sending",
    leaseExpiresAt: now - 10_000,
    deliveryAttempts: 3,
  });

  // Nao dispara agora pois next_attempt_at foi agendado no futuro
  const res = await runCronCycle(h.env, h.options);
  assert.equal(res.skipped, false);

  const retryRow = h.db.sqlite
    .prepare("SELECT status, lease_expires_at, next_attempt_at, last_error FROM price_alerts WHERE id = 'lease-retry'")
    .get();
  assert.equal(retryRow.status, "active");
  assert.equal(retryRow.lease_expires_at, null);
  assert.ok(retryRow.next_attempt_at > now);
  assert.equal(retryRow.last_error, "lease_expired_retry");

  const failRow = h.db.sqlite
    .prepare("SELECT status, lease_expires_at, last_error FROM price_alerts WHERE id = 'lease-fail'")
    .get();
  assert.equal(failRow.status, "failed");
  assert.equal(failRow.lease_expires_at, null);
  assert.equal(failRow.last_error, "lease_expired_max_attempts");
});

test("Tratamento de erro Telegram: 403 bloqueia link e pausa outros alertas; 429 respeita retry_after; 5xx faz backoff ate failed", async () => {
  const now = 1_797_526_800_000;
  const h = createCronHarness(now);

  // Caso 403
  h.linkUser("user-403", "chat-403");
  h.insertAlert({ id: "a403-1", userId: "user-403", target: 5000000000000 });
  h.insertAlert({ id: "a403-2", userId: "user-403", target: 6000000000000 }); // nao disparou ainda

  // Caso 429
  h.linkUser("user-429", "chat-429");
  h.insertAlert({ id: "a429-1", userId: "user-429", target: 5000000000000 });

  // Caso 5xx
  h.linkUser("user-500", "chat-500");
  h.insertAlert({ id: "a500-1", userId: "user-500", target: 5000000000000 });

  h.setQuote("BTCUSDT", () => ({
    priceScaled: 5100000000000,
    quoteAt: h.options.now(),
    provider: "mock",
    candles: [],
  }));

  h.setTelegramHandler(async ({ chatId }) => {
    if (chatId === "chat-403") return { ok: false, status: 403, retryAfter: 0 };
    if (chatId === "chat-429") return { ok: false, status: 429, retryAfter: 45 };
    return { ok: false, status: 502, retryAfter: 0 };
  });

  await runCronCycle(h.env, h.options);

  // Verifica 403 -> pausa alerta reivindicado como paused_no_telegram para recuperacao posterior
  assert.equal(
    h.db.sqlite.prepare("SELECT status FROM telegram_links WHERE user_id = 'user-403'").get().status,
    "blocked"
  );
  const row403_1 = h.db.sqlite
    .prepare("SELECT status, last_error FROM price_alerts WHERE id = 'a403-1'")
    .get();
  assert.equal(row403_1.status, "paused_no_telegram");
  assert.equal(row403_1.last_error, "bot_blocked");
  assert.equal(
    h.db.sqlite.prepare("SELECT status FROM price_alerts WHERE id = 'a403-2'").get().status,
    "paused_no_telegram"
  );

  // Verifica 429: volta para active sem penalizar delivery_attempts
  const row429 = h.db.sqlite
    .prepare("SELECT status, delivery_attempts, next_attempt_at FROM price_alerts WHERE id = 'a429-1'")
    .get();
  assert.equal(row429.status, "active");
  assert.equal(row429.delivery_attempts, 0);
  assert.equal(row429.next_attempt_at, now + 45 * 1000);

  // Verifica 5xx: tentativa 1 -> active com backoff 1m
  let row500 = h.db.sqlite
    .prepare("SELECT status, delivery_attempts, next_attempt_at FROM price_alerts WHERE id = 'a500-1'")
    .get();
  assert.equal(row500.status, "active");
  assert.equal(row500.delivery_attempts, 1);
  assert.equal(row500.next_attempt_at, now + 60_000);

  // Avanca 2m -> tentativa 2 -> active com backoff 5m
  h.advanceMs(2 * 60_000);
  await runCronCycle(h.env, h.options);
  row500 = h.db.sqlite
    .prepare("SELECT status, delivery_attempts FROM price_alerts WHERE id = 'a500-1'")
    .get();
  assert.equal(row500.status, "active");
  assert.equal(row500.delivery_attempts, 2);

  // Avanca 6m -> tentativa 3 -> failed definitivo
  h.advanceMs(6 * 60_000);
  await runCronCycle(h.env, h.options);
  row500 = h.db.sqlite
    .prepare("SELECT status, delivery_attempts, last_error FROM price_alerts WHERE id = 'a500-1'")
    .get();
  assert.equal(row500.status, "failed");
  assert.equal(row500.delivery_attempts, 3);
  assert.equal(row500.last_error, "telegram_http_502");
});

test("0 writes em price_alerts quando nenhum alerta dispara e limpeza de registros >30 dias", async () => {
  const now = 1_797_526_800_000;
  const h = createCronHarness(now);
  h.linkUser("user-a", "chat-a");
  h.insertAlert({ id: "no-hit-1", target: 9000000000000, direction: "ABOVE" });
  h.setQuote("BTCUSDT", {
    priceScaled: 4600000000000,
    quoteAt: now,
    provider: "mock",
    candles: [],
  });

  // Dados antigos (>30 dias) para testar purga
  const oldTs = now - 31 * 24 * 60 * 60 * 1000;
  h.db.sqlite
    .prepare("INSERT INTO cron_runs (id, started_at) VALUES ('old-run', ?)")
    .run(oldTs);
  h.db.sqlite
    .prepare("INSERT INTO telegram_processed_updates (update_id, processed_at) VALUES (9999, ?)")
    .run(oldTs);

  // Espiona writes em price_alerts durante runCronCycle
  let priceAlertsWrites = 0;
  let assetStateWrites = 0;
  const origPrepare = h.db.prepare.bind(h.db);
  const spiedDb = {
    prepare(sql) {
      const upper = sql.trim().toUpperCase();
      if (
        (upper.startsWith("UPDATE PRICE_ALERTS") ||
          upper.startsWith("INSERT INTO PRICE_ALERTS") ||
          upper.startsWith("DELETE FROM PRICE_ALERTS"))
      ) {
        priceAlertsWrites += 1;
      }
      if (upper.includes("INTO ASSET_MONITOR_STATE")) {
        assetStateWrites += 1;
      }
      return origPrepare(sql);
    },
    batch(stmts) {
      return h.db.batch(stmts);
    },
  };

  const res = await runCronCycle({ ...h.env, DB: spiedDb }, h.options);
  assert.equal(res.assetsChecked, 1);
  assert.equal(res.alertsClaimed, 0);
  assert.equal(priceAlertsWrites, 0);
  assert.equal(assetStateWrites, 1);

  assert.equal(
    h.db.sqlite.prepare("SELECT * FROM cron_runs WHERE id = 'old-run'").get(),
    undefined
  );
  assert.equal(
    h.db.sqlite.prepare("SELECT * FROM telegram_processed_updates WHERE update_id = 9999").get(),
    undefined
  );
  assert.equal(h.db.sqlite.prepare("SELECT COUNT(*) AS c FROM cron_runs").get().c, 1);
});

test("Caso QBTC11: cotacao com quoteAt anterior a armed_at nao dispara retroativamente", async () => {
  const now = 1_797_526_800_000;
  const h = createCronHarness(now);
  h.linkUser("user-a", "chat-a");

  h.insertAlert({
    id: "qbtc11-1",
    market: "b3",
    ticker: "QBTC11",
    providerSymbol: "QBTC11.SA",
    target: 2000000000, // 20.00
    direction: "ABOVE",
    armedPrice: 1950000000,
    armedAt: now - 60_000, // criado ha 1 min
  });

  // Cotacao B3 com delay de 15 min (anterior a armed_at) ja acima do alvo
  h.setQuote("QBTC11.SA", {
    priceScaled: 2100000000,
    quoteAt: now - 15 * 60 * 1000,
    provider: "bitcoiniciantes-ia",
    candles: [],
  });

  const res = await runCronCycle(h.env, h.options);
  assert.equal(res.assetsChecked, 1);
  assert.equal(res.staleQuotes, 0);
  assert.equal(res.alertsSent, 0);
  assert.equal(h.sentMessages.length, 0);

  const row = h.db.sqlite
    .prepare("SELECT status FROM price_alerts WHERE id = 'qbtc11-1'")
    .get();
  assert.equal(row.status, "active");
});

test("Vela de 15M entre checagens de 5 min dispara por high/low e ignora vela aberta antes de armed_at", () => {
  const T = 1_700_000_000_000;
  const prevCheckedAt = T + 5 * 60 * 1000;

  const alertAbove = {
    market: "b3",
    target_price_scaled: 5000000000,
    direction: "ABOVE",
    armed_at: T,
  };

  // Vela de 15M abriu em T (sem closeTime explicito -> T + 15min > prevCheckedAt) e tocou high >= target
  const resAbove = evaluateAlertTrigger(
    alertAbove,
    {
      priceScaled: 4800000000,
      quoteAt: prevCheckedAt + 60_000,
      candles: [
        {
          openTime: T,
          highScaled: 5050000000,
          lowScaled: 4750000000,
        },
      ],
    },
    prevCheckedAt
  );
  assert.equal(resAbove.triggered, true);
  assert.equal(resAbove.triggerPriceScaled, 5050000000);

  // Vela aberta antes de armed_at (T - 1ms) nao dispara mesmo com closeTime > prevCheckedAt
  const resBeforeArmed = evaluateAlertTrigger(
    alertAbove,
    {
      priceScaled: 4800000000,
      quoteAt: prevCheckedAt + 60_000,
      candles: [
        {
          openTime: T - 1,
          highScaled: 5200000000,
          lowScaled: 4700000000,
        },
      ],
    },
    prevCheckedAt
  );
  assert.equal(resBeforeArmed.triggered, false);

  // Caso BELOW com lowScaled <= target em vela 15M entre checagens
  const alertBelow = {
    market: "stock",
    target_price_scaled: 10000000000,
    direction: "BELOW",
    armed_at: T,
  };
  const resBelow = evaluateAlertTrigger(
    alertBelow,
    {
      priceScaled: 10200000000,
      quoteAt: prevCheckedAt + 60_000,
      candles: [
        {
          openTime: T + 60_000,
          highScaled: 10400000000,
          lowScaled: 9900000000,
        },
      ],
    },
    prevCheckedAt
  );
  assert.equal(resBelow.triggered, true);
  assert.equal(resBelow.triggerPriceScaled, 9900000000);
});

test("Ticker cripto fresco com vela antiga (>5 min) nao marca stale_quote", async () => {
  const now = 1_797_526_800_000;
  const h = createCronHarness(now);
  h.linkUser("user-a", "chat-a");
  h.insertAlert({
    id: "low-liq-1",
    market: "crypto",
    ticker: "LOWLIQ",
    providerSymbol: "LOWLIQUSDT",
    target: 200000000, // 2.00
    direction: "ABOVE",
    armedPrice: 150000000,
    armedAt: now - 60_000,
  });

  // Ticker lido agora (quoteAt = now), mas ultima vela fechada ha 15 min
  h.setQuote("LOWLIQUSDT", {
    priceScaled: 160000000,
    quoteAt: now,
    lastCandleCloseAt: now - 15 * 60 * 1000,
    provider: "mexc",
    candles: [
      {
        openTime: now - 16 * 60 * 1000,
        closeTime: now - 15 * 60 * 1000,
        openScaled: 155000000,
        highScaled: 160000000,
        lowScaled: 150000000,
        closeScaled: 158000000,
      },
    ],
  });

  const res = await runCronCycle(h.env, h.options);
  assert.equal(res.assetsChecked, 1);
  assert.equal(res.staleQuotes, 0);
  const state = h.db.sqlite
    .prepare("SELECT last_error FROM asset_monitor_state WHERE provider_symbol = 'LOWLIQUSDT'")
    .get();
  assert.equal(state.last_error, null);
});

test("Falha fatal em runCronCycle grava error_summary em cron_runs", async () => {
  const now = 1_797_526_800_000;
  const h = createCronHarness(now);

  await assert.rejects(
    () =>
      runCronCycle(h.env, {
        ...h.options,
        isMarketOpen: () => {
          throw new Error("boom_market_hours");
        },
      }),
    /boom_market_hours/
  );

  const run = h.db.sqlite.prepare("SELECT * FROM cron_runs").get();
  assert.ok(run);
  assert.ok(String(run.error_summary).includes("boom_market_hours"));
});

test("Cron envia mensagem HTML compacta de 2 linhas e limpa telegram_link_tokens expirados/usados", async () => {
  const now = 1_797_526_800_000;
  const h = createCronHarness(now);
  h.linkUser("user-a", "chat-a");
  h.insertAlert({
    id: "ptbr-msg-1",
    market: "crypto",
    ticker: "BTC",
    providerSymbol: "BTCUSDT",
    target: 4597500000000, // 45.975,00
    direction: "BELOW",
    armedPrice: 4700000000000,
    armedAt: now - 60_000,
  });
  h.insertAlert({
    id: "ptbr-msg-2",
    market: "b3",
    ticker: "PETR4",
    providerSymbol: "PETR4.SA",
    target: 4000000000, // 40,00
    direction: "ABOVE",
    armedPrice: 3900000000,
    armedAt: now - 20 * 60 * 1000,
  });

  h.db.sqlite
    .prepare(
      "INSERT INTO telegram_link_tokens (token_hash, user_id, expires_at, used_at) VALUES ('expired-h', 'user-a', ?, NULL)"
    )
    .run(now - 1000);
  h.db.sqlite
    .prepare(
      "INSERT INTO telegram_link_tokens (token_hash, user_id, expires_at, used_at) VALUES ('used-h', 'user-a', ?, ?)"
    )
    .run(now + 60_000, now - 500);
  h.db.sqlite
    .prepare(
      "INSERT INTO telegram_link_tokens (token_hash, user_id, expires_at, used_at) VALUES ('valid-h', 'user-a', ?, NULL)"
    )
    .run(now + 60_000);

  h.setQuote("BTCUSDT", {
    priceScaled: 4597000000000,
    quoteAt: now,
    provider: "mexc",
    candles: [],
  });
  h.setQuote("PETR4.SA", {
    priceScaled: 4050000000,
    quoteAt: now - 10 * 60 * 1000,
    provider: "bitcoiniciantes-ia",
    candles: [],
  });

  const res = await runCronCycle(h.env, h.options);
  assert.equal(res.alertsSent, 2);
  assert.equal(h.sentMessages.length, 2);

  const btcMsg = h.sentMessages.find((m) => m.text.includes("BTC"));
  assert.equal(btcMsg.parseMode, "HTML");
  assert.equal(
    btcMsg.text,
    "🔴 <b>BTC</b> · <code>45.970,00 USDT</code> <i>(Cripto)</i>\nAlvo: abaixo de <code>45.975,00 USDT</code>"
  );
  assert.ok(!btcMsg.text.includes("Alerta de Preço EstudeBitcoin"));

  const b3Msg = h.sentMessages.find((m) => m.text.includes("PETR4"));
  assert.equal(b3Msg.parseMode, "HTML");
  assert.equal(
    b3Msg.text,
    "🟢 <b>PETR4</b> · <code>R$ 40,50</code> <i>(B3)</i>\nAlvo: acima de <code>R$ 40,00</code>"
  );

  assert.equal(
    h.db.sqlite.prepare("SELECT * FROM telegram_link_tokens WHERE token_hash = 'expired-h'").get(),
    undefined
  );
  assert.equal(
    h.db.sqlite.prepare("SELECT * FROM telegram_link_tokens WHERE token_hash = 'used-h'").get(),
    undefined
  );
  assert.ok(
    h.db.sqlite.prepare("SELECT * FROM telegram_link_tokens WHERE token_hash = 'valid-h'").get()
  );
});

test("P2-1: recupera cruzamento por pavio ocorrido durante 20 min de indisponibilidade sem duplicar disparo", async () => {
  const T0 = 1_797_526_800_000;
  const h = createCronHarness(T0);
  h.linkUser("user-a", "chat-a");
  h.insertAlert({
    id: "gap-recovery-1",
    market: "crypto",
    ticker: "BTC",
    providerSymbol: "BTCUSDT",
    target: 5000000000000, // 50.000,00
    direction: "ABOVE",
    armedPrice: 4800000000000,
    armedAt: T0,
  });

  // 20 minutos de indisponibilidade (T+5m, T+10m com erro de provedor; T+15m, T+20m com stale_quote)
  for (const offsetMin of [5, 10]) {
    h.setNow(T0 + offsetMin * 60_000);
    h.setQuote("BTCUSDT", () => {
      throw new Error("HTTP 503");
    });
    const r = await runCronCycle(h.env, h.options);
    assert.equal(r.alertsSent, 0);
    const st = h.db.sqlite
      .prepare("SELECT last_checked_at, last_error FROM asset_monitor_state WHERE provider_symbol = 'BTCUSDT'")
      .get();
    assert.equal(st.last_checked_at, T0 + offsetMin * 60_000); // fila continua girando
  }

  for (const offsetMin of [15, 20]) {
    h.setNow(T0 + offsetMin * 60_000);
    h.setQuote("BTCUSDT", {
      priceScaled: 4850000000000,
      quoteAt: T0 - 10 * 60_000, // stale (>5m)
      provider: "mexc",
      candles: [],
    });
    const r = await runCronCycle(h.env, h.options);
    assert.equal(r.staleQuotes, 1);
    assert.equal(r.alertsSent, 0);
    const st = h.db.sqlite
      .prepare("SELECT last_checked_at FROM asset_monitor_state WHERE provider_symbol = 'BTCUSDT'")
      .get();
    assert.equal(st.last_checked_at, T0 + offsetMin * 60_000);
  }

  // T+25m: provedor recupera com preco atual abaixo do alvo (48.900), mas lookback traz o pavio de T+12m (50.100)
  // Tambem inclui vela anterior a armed_at (T0 - 60s) acima do alvo para garantir que continua ignorada
  const recoveryNow = T0 + 25 * 60_000;
  h.setNow(recoveryNow);
  const recoveryCandles = [
    {
      openTime: T0 - 60_000,
      closeTime: T0 - 1,
      openScaled: 4900000000000,
      highScaled: 5200000000000,
      lowScaled: 4850000000000,
      closeScaled: 4880000000000,
    },
    {
      openTime: T0 + 12 * 60_000,
      closeTime: T0 + 13 * 60_000 - 1,
      openScaled: 4890000000000,
      highScaled: 5010000000000,
      lowScaled: 4880000000000,
      closeScaled: 4900000000000,
    },
  ];
  h.setQuote("BTCUSDT", {
    priceScaled: 4890000000000,
    quoteAt: recoveryNow,
    provider: "mexc",
    candles: recoveryCandles,
  });

  const resRecovery = await runCronCycle(h.env, h.options);
  assert.equal(resRecovery.alertsClaimed, 1);
  assert.equal(resRecovery.alertsSent, 1);
  assert.equal(h.sentMessages.length, 1);

  const rowAfter = h.db.sqlite
    .prepare("SELECT status, triggered_price_scaled FROM price_alerts WHERE id = 'gap-recovery-1'")
    .get();
  assert.equal(rowAfter.status, "triggered");
  assert.equal(rowAfter.triggered_price_scaled, 5010000000000);

  // T+30m: ciclo seguinte com a mesma vela ainda no lookback -> zero duplicidade
  h.setNow(T0 + 30 * 60_000);
  h.setQuote("BTCUSDT", {
    priceScaled: 4895000000000,
    quoteAt: T0 + 30 * 60_000,
    provider: "mexc",
    candles: recoveryCandles,
  });
  const resNext = await runCronCycle(h.env, h.options);
  assert.equal(resNext.alertsClaimed, 0);
  assert.equal(resNext.alertsSent, 0);
  assert.equal(h.sentMessages.length, 1);
});

test("Etapa 2: contabiliza ativos distintos, evita falso warn na abertura B3 e alerta em >=75% do lookback (crypto ou rotacao)", async () => {
  const now = 1_797_526_800_000;
  const h = createCronHarness(now);
  h.env.MAX_ASSETS_PER_RUN = "10";
  h.linkUser("user-a", "chat-a");

  // 4 alertas distribuidos em apenas 2 ativos distintos (BTCUSDT e PETR4.SA)
  h.insertAlert({ id: "c1", market: "crypto", ticker: "BTC", providerSymbol: "BTCUSDT", target: 9000000000000 });
  h.insertAlert({ id: "c2", market: "crypto", ticker: "BTC", providerSymbol: "BTCUSDT", target: 9100000000000 });
  h.insertAlert({ id: "b1", market: "b3", ticker: "PETR4", providerSymbol: "PETR4.SA", target: 6000000000 });
  h.insertAlert({ id: "b2", market: "b3", ticker: "PETR4", providerSymbol: "PETR4.SA", target: 6100000000 });

  // PETR4 com gap de 16h (abertura matinal da B3) e BTC sem checagem previa -> NAO deve emitir warn
  const sixteenHoursMs = 16 * 60 * 60 * 1000;
  h.db.sqlite
    .prepare(
      "INSERT INTO asset_monitor_state (market, provider_symbol, last_checked_at) VALUES ('b3', 'PETR4.SA', ?)"
    )
    .run(now - sixteenHoursMs);

  h.setQuote("BTCUSDT", { priceScaled: 4600000000000, quoteAt: now, provider: "mexc", candles: [] });
  h.setQuote("PETR4.SA", { priceScaled: 3900000000, quoteAt: now, provider: "bitcoiniciantes-ia", candles: [] });

  const warns = [];
  const origWarn = console.warn;
  console.warn = (msg) => warns.push(String(msg));
  try {
    const res1 = await runCronCycle(h.env, h.options);
    assert.equal(res1.distinctActiveAssets, 2);
    assert.equal(res1.assetsChecked, 2);
    assert.equal(res1.estimatedRotationMs, 5 * 60 * 1000);
    assert.equal(res1.maxCheckIntervalMs, sixteenHoursMs);
    assert.equal(res1.maxCryptoCheckIntervalMs, 0);
    assert.equal(
      warns.filter((w) => w.includes("cron_rotation_lookback_warning")).length,
      0
    );

    // Agora BTC (crypto 24/7) fica 46 min sem checar (>= 75% de 60 min) -> DEVE emitir warn
    const fortySixMinMs = 46 * 60 * 1000;
    h.db.sqlite
      .prepare(
        "UPDATE asset_monitor_state SET last_checked_at = ? WHERE market = 'crypto' AND provider_symbol = 'BTCUSDT'"
      )
      .run(now - fortySixMinMs);

    const res2 = await runCronCycle(h.env, h.options);
    assert.equal(res2.maxCryptoCheckIntervalMs, fortySixMinMs);
    assert.equal(
      warns.filter((w) => w.includes("cron_rotation_lookback_warning")).length,
      1
    );

    // Tambem dispara warn por estimatedRotationMs >= 45 min (ex.: 9 ativos distintos com MAX_ASSETS_PER_RUN = 1)
    warns.length = 0;
    h.db.sqlite
      .prepare("UPDATE asset_monitor_state SET last_checked_at = ?")
      .run(now - 5 * 60 * 1000);
    for (let i = 1; i <= 7; i += 1) {
      const sym = `COIN${i}USDT`;
      h.insertAlert({
        id: `rot-${i}`,
        market: "crypto",
        ticker: `COIN${i}`,
        providerSymbol: sym,
        target: 9000000000000,
      });
      h.setQuote(sym, { priceScaled: 1000000000, quoteAt: now, provider: "mexc", candles: [] });
    }
    const res3 = await runCronCycle({ ...h.env, MAX_ASSETS_PER_RUN: "1" }, h.options);
    assert.equal(res3.distinctActiveAssets, 9);
    assert.equal(res3.estimatedRotationMs, 45 * 60 * 1000);
    assert.equal(
      warns.filter((w) => w.includes("cron_rotation_lookback_warning")).length,
      1
    );
  } finally {
    console.warn = origWarn;
  }
});

test("Lease recovery pausa alerta em sending se o vinculo Telegram nao estiver ativo", async () => {
  const now = 1_797_526_800_000;
  const h = createCronHarness(now);

  // user-unlinked nao tem registro em telegram_links; user-blocked tem status='blocked'
  h.linkUser("user-blocked", "chat-blocked", "blocked");

  h.insertAlert({
    id: "lease-unlinked",
    userId: "user-unlinked",
    status: "sending",
    leaseExpiresAt: now - 10_000,
    deliveryAttempts: 1,
  });
  h.insertAlert({
    id: "lease-blocked",
    userId: "user-blocked",
    target: 5200000000000,
    status: "sending",
    leaseExpiresAt: now - 10_000,
    deliveryAttempts: 3,
  });

  const res = await runCronCycle(h.env, h.options);
  assert.equal(res.skipped, false);

  const r1 = h.db.sqlite
    .prepare("SELECT status, lease_expires_at, next_attempt_at FROM price_alerts WHERE id = 'lease-unlinked'")
    .get();
  assert.equal(r1.status, "paused_no_telegram");
  assert.equal(r1.lease_expires_at, null);
  assert.equal(r1.next_attempt_at, null);

  const r2 = h.db.sqlite
    .prepare("SELECT status, lease_expires_at, next_attempt_at FROM price_alerts WHERE id = 'lease-blocked'")
    .get();
  assert.equal(r2.status, "paused_no_telegram");
  assert.equal(r2.lease_expires_at, null);
  assert.equal(r2.next_attempt_at, null);
});
