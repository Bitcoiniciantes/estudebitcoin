import test from "node:test";
import assert from "node:assert/strict";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createWorker } from "../src/index.js";
import { createD1Mock } from "./helpers/d1-mock.mjs";

const PROJECT_ID = "mural-bitcoiniciantes";
const ISSUER = `https://securetoken.google.com/${PROJECT_ID}`;
const ORIGIN = "https://estudebitcoin.pages.dev";

const { publicKey, privateKey } = await generateKeyPair("RS256");
const publicJwk = await exportJWK(publicKey);
publicJwk.kid = "alerts-test-key";
publicJwk.alg = "RS256";
publicJwk.use = "sig";
const testJwks = createLocalJWKSet({ keys: [publicJwk] });

async function signUserToken(sub) {
  return new SignJWT({
    email: `${sub}@example.com`,
    email_verified: true,
    firebase: { sign_in_provider: "google.com" },
  })
    .setProtectedHeader({ alg: "RS256", kid: "alerts-test-key" })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience(PROJECT_ID)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
}

function createHarness(initialNow = 1_700_000_000_000) {
  let currentNow = initialNow;
  let currentPrices = {
    BTCUSDT: 4600000000000, // 46,000.00
    "PETR4.SA": 3994000000, // 39.94
    NVDA: 13771000000, // 137.71
  };
  const db = createD1Mock();
  const worker = createWorker({
    jwks: testJwks,
    now: () => currentNow,
    quoteFetcher: async ({ providerSymbol }) => ({
      priceScaled: currentPrices[providerSymbol] ?? 10000000000,
      quoteAt: currentNow,
      provider: "mock",
      candles: [],
    }),
  });
  const env = {
    DB: db,
    FIREBASE_PROJECT_ID: PROJECT_ID,
    ALLOWED_ORIGINS: ORIGIN,
    MAX_ACTIVE_ALERTS_PER_USER: "30",
  };
  return {
    db,
    env,
    worker,
    setNow: (v) => {
      currentNow = v;
    },
    advanceMs: (ms) => {
      currentNow += ms;
    },
    setPrice: (symbol, priceScaled) => {
      currentPrices[symbol] = priceScaled;
    },
    linkTelegram: (userId, chatId, status = "active") => {
      db.sqlite
        .prepare(
          `INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username, status, linked_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET telegram_chat_id = excluded.telegram_chat_id, status = excluded.status, updated_at = excluded.updated_at`
        )
        .run(userId, chatId, userId, status, currentNow, currentNow);
    },
  };
}

async function apiRequest(worker, env, { method, path, token, body }) {
  const headers = { Origin: ORIGIN };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return worker.fetch(
    new Request(`https://alerts.example.com${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    env
  );
}

test("POST /api/alerts exige Telegram ativo (412) e rejeita target === current (422)", async () => {
  const h = createHarness();
  const tokenA = await signUserToken("user-a");

  const resNoTg = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "crypto", ticker: "BTC", targetPrice: 50000 },
  });
  assert.equal(resNoTg.status, 412);
  assert.equal((await resNoTg.json()).code, "TELEGRAM_NOT_LINKED");

  h.linkTelegram("user-a", "chat-a", "active");

  const resEqual = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "crypto", ticker: "BTC", targetPrice: 46000 },
  });
  assert.equal(resEqual.status, 422);
  assert.equal((await resEqual.json()).code, "TARGET_EQUALS_CURRENT");
});

test("POST /api/alerts permite escada de precos (201) e bloqueia duplicata identica (409)", async () => {
  const h = createHarness();
  h.linkTelegram("user-a", "chat-a", "active");
  const tokenA = await signUserToken("user-a");

  const r1 = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "crypto", ticker: "BTC", targetPrice: "50000" },
  });
  assert.equal(r1.status, 201);
  const b1 = await r1.json();
  assert.equal(b1.alert.direction, "ABOVE");
  assert.equal(b1.alert.targetPriceScaled, 5000000000000);

  const r2 = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "crypto", ticker: "BTC", targetPrice: "55000" },
  });
  assert.equal(r2.status, 201);

  const rDup = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "crypto", ticker: "BTCUSDT", targetPrice: 50000 },
  });
  assert.equal(rDup.status, 409);
  assert.equal((await rDup.json()).code, "ALERT_DUPLICATE");
});

test("POST /api/alerts aplica limite MAX_ACTIVE_ALERTS_PER_USER (429)", async () => {
  const h = createHarness();
  h.linkTelegram("user-a", "chat-a", "active");
  const tokenA = await signUserToken("user-a");

  for (let i = 1; i <= 30; i += 1) {
    const res = await apiRequest(h.worker, h.env, {
      method: "POST",
      path: "/api/alerts",
      token: tokenA,
      body: { market: "crypto", ticker: "BTC", targetPrice: 50000 + i * 100 },
    });
    assert.equal(res.status, 201);
  }

  const res31 = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "crypto", ticker: "BTC", targetPrice: 90000 },
  });
  assert.equal(res31.status, 429);
  assert.equal((await res31.json()).code, "MAX_ACTIVE_ALERTS_REACHED");
});

test("Isolamento IDOR: Usuario B recebe 404 ao tentar PATCH ou DELETE em alerta do Usuario A", async () => {
  const h = createHarness();
  h.linkTelegram("user-a", "chat-a", "active");
  h.linkTelegram("user-b", "chat-b", "active");
  const tokenA = await signUserToken("user-a");
  const tokenB = await signUserToken("user-b");

  const createdRes = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "b3", ticker: "PETR4", targetPrice: "42,50" },
  });
  assert.equal(createdRes.status, 201);
  const { alert } = await createdRes.json();

  const patchB = await apiRequest(h.worker, h.env, {
    method: "PATCH",
    path: `/api/alerts/${alert.id}`,
    token: tokenB,
    body: { targetPrice: "45,00" },
  });
  assert.equal(patchB.status, 404);

  const deleteB = await apiRequest(h.worker, h.env, {
    method: "DELETE",
    path: `/api/alerts/${alert.id}`,
    token: tokenB,
  });
  assert.equal(deleteB.status, 404);

  // Alerta de A permanece intacto
  const listA = await apiRequest(h.worker, h.env, {
    method: "GET",
    path: "/api/alerts",
    token: tokenA,
  });
  const bodyA = await listA.json();
  assert.equal(bodyA.alerts.length, 1);
  assert.equal(bodyA.alerts[0].targetPriceScaled, 4250000000);
});

test("PATCH reseta armed_at, recalcula direction e suporta reativacao de paused_no_telegram", async () => {
  const h = createHarness(10_000_000);
  h.linkTelegram("user-a", "chat-a", "active");
  const tokenA = await signUserToken("user-a");

  const createdRes = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "stock", ticker: "NVDA", targetPrice: 150 },
  });
  const created = (await createdRes.json()).alert;
  assert.equal(created.direction, "ABOVE");
  assert.equal(created.armedAt, 10_000_000);

  // Avanca tempo e muda preco para editar abaixo do atual -> BELOW e armedAt atualizado
  h.advanceMs(60_000);
  h.setPrice("NVDA", 14500000000); // 145.00
  const patchRes = await apiRequest(h.worker, h.env, {
    method: "PATCH",
    path: `/api/alerts/${created.id}`,
    token: tokenA,
    body: { targetPrice: 140 },
  });
  assert.equal(patchRes.status, 200);
  const patched = (await patchRes.json()).alert;
  assert.equal(patched.direction, "BELOW");
  assert.equal(patched.armedAt, 10_060_000);
  assert.equal(patched.armedPriceScaled, 14500000000);

  // Desvincula Telegram -> alerta vai para paused_no_telegram
  const delLink = await apiRequest(h.worker, h.env, {
    method: "DELETE",
    path: "/api/telegram/link",
    token: tokenA,
  });
  assert.equal(delLink.status, 200);

  // Sem Telegram ativo nao consegue reativar -> 412
  const reactivateFail = await apiRequest(h.worker, h.env, {
    method: "PATCH",
    path: `/api/alerts/${created.id}`,
    token: tokenA,
    body: { reactivate: true },
  });
  assert.equal(reactivateFail.status, 412);

  // Reconecta Telegram e reativa -> 200 e armedAt resetado
  h.advanceMs(30_000);
  h.linkTelegram("user-a", "chat-a", "active");
  const reactivateOk = await apiRequest(h.worker, h.env, {
    method: "PATCH",
    path: `/api/alerts/${created.id}`,
    token: tokenA,
    body: { reactivate: true },
  });
  assert.equal(reactivateOk.status, 200);
  const reactivated = (await reactivateOk.json()).alert;
  assert.equal(reactivated.status, "active");
  assert.equal(reactivated.armedAt, 10_090_000);
});

test("DELETE /api/account/alerts-data remove todos os dados do usuario no D1 sem afetar outros usuarios", async () => {
  const h = createHarness();
  h.linkTelegram("user-a", "chat-a", "active");
  h.linkTelegram("user-b", "chat-b", "active");
  const tokenA = await signUserToken("user-a");
  const tokenB = await signUserToken("user-b");

  await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "crypto", ticker: "BTC", targetPrice: 50000 },
  });
  await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenB,
    body: { market: "crypto", ticker: "BTC", targetPrice: 52000 },
  });
  h.db.sqlite
    .prepare(
      "INSERT INTO telegram_link_tokens (token_hash, user_id, expires_at, used_at) VALUES ('hash-a', 'user-a', 9999999999, NULL)"
    )
    .run();

  const wipeRes = await apiRequest(h.worker, h.env, {
    method: "DELETE",
    path: "/api/account/alerts-data",
    token: tokenA,
  });
  assert.equal(wipeRes.status, 200);

  assert.equal(
    h.db.sqlite.prepare("SELECT COUNT(*) AS c FROM price_alerts WHERE user_id = 'user-a'").get().c,
    0
  );
  assert.equal(
    h.db.sqlite.prepare("SELECT COUNT(*) AS c FROM telegram_links WHERE user_id = 'user-a'").get().c,
    0
  );
  assert.equal(
    h.db.sqlite.prepare("SELECT COUNT(*) AS c FROM telegram_link_tokens WHERE user_id = 'user-a'").get().c,
    0
  );

  // Dados do Usuario B continuam preservados
  assert.equal(
    h.db.sqlite.prepare("SELECT COUNT(*) AS c FROM price_alerts WHERE user_id = 'user-b'").get().c,
    1
  );
  assert.equal(
    h.db.sqlite.prepare("SELECT COUNT(*) AS c FROM telegram_links WHERE user_id = 'user-b'").get().c,
    1
  );
});

test("GET /api/alerts retorna campos de auditoria completos nos disparos", async () => {
  const h = createHarness(10_000_000);
  h.linkTelegram("user-a", "chat-a", "active");
  const tokenA = await signUserToken("user-a");

  h.db.sqlite
    .prepare(
      `INSERT INTO price_alerts (
        id, user_id, market, ticker, provider_symbol,
        target_price_scaled, direction, status,
        armed_price_scaled, armed_at,
        triggered_price_scaled, triggered_quote_at, triggered_at,
        created_at, updated_at
      ) VALUES (
        'trig-audit-1', 'user-a', 'crypto', 'BTC', 'BTCUSDT',
        4597500000000, 'BELOW', 'triggered',
        4700000000000, 9000000,
        4597000000000, 9500000, 9500500,
        9000000, 9500500
      )`
    )
    .run();

  const res = await apiRequest(h.worker, h.env, {
    method: "GET",
    path: "/api/alerts",
    token: tokenA,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.triggered.length, 1);
  const item = body.triggered[0];
  assert.equal(item.direction, "BELOW");
  assert.equal(item.target_price_scaled, 4597500000000);
  assert.equal(item.triggered_price_scaled, 4597000000000);
  assert.equal(item.triggered_quote_at, 9500000);
  assert.equal(item.triggered_at, 9500500);
  assert.equal(item.triggeredPriceFormatted, "45.970,00 USDT");
});

test("Rate limit por UID em POST e PATCH /api/alerts retorna 429 com Retry-After e libera apos 60s", async () => {
  const h = createHarness(20_000_000);
  h.env.ALERT_WRITE_RATE_LIMIT_MAX = "3";
  h.linkTelegram("user-a", "chat-a", "active");
  h.linkTelegram("user-b", "chat-b", "active");
  const tokenA = await signUserToken("user-a");
  const tokenB = await signUserToken("user-b");

  // 2 POSTs + 1 PATCH = 3 mutacoes permitidas para user-a
  const r1 = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "crypto", ticker: "BTC", targetPrice: 50000 },
  });
  assert.equal(r1.status, 201);
  const { alert } = await r1.json();

  const r2 = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "crypto", ticker: "BTC", targetPrice: 51000 },
  });
  assert.equal(r2.status, 201);

  const r3 = await apiRequest(h.worker, h.env, {
    method: "PATCH",
    path: `/api/alerts/${alert.id}`,
    token: tokenA,
    body: { targetPrice: 52000 },
  });
  assert.equal(r3.status, 200);

  // 4a mutacao de user-a na mesma janela -> 429 com Retry-After
  const r4 = await apiRequest(h.worker, h.env, {
    method: "PATCH",
    path: `/api/alerts/${alert.id}`,
    token: tokenA,
    body: { targetPrice: 53000 },
  });
  assert.equal(r4.status, 429);
  const retryAfter = Number(r4.headers.get("Retry-After"));
  assert.ok(Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 60);
  const body4 = await r4.json();
  assert.equal(body4.code, "RATE_LIMITED");
  assert.equal(body4.retryAfter, retryAfter);

  // user-b nao e afetado pelo rate limit de user-a
  const rB = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenB,
    body: { market: "crypto", ticker: "BTC", targetPrice: 55000 },
  });
  assert.equal(rB.status, 201);

  // Apos 61s a janela de user-a reseta
  h.advanceMs(61_000);
  const r5 = await apiRequest(h.worker, h.env, {
    method: "PATCH",
    path: `/api/alerts/${alert.id}`,
    token: tokenA,
    body: { targetPrice: 54000 },
  });
  assert.equal(r5.status, 200);
});

test("PATCH (edicao e reativacao) zera delivery_attempts e lease_expires_at", async () => {
  const h = createHarness(30_000_000);
  h.linkTelegram("user-a", "chat-a", "active");
  const tokenA = await signUserToken("user-a");

  const createRes = await apiRequest(h.worker, h.env, {
    method: "POST",
    path: "/api/alerts",
    token: tokenA,
    body: { market: "crypto", ticker: "BTC", targetPrice: 50000 },
  });
  const { alert } = await createRes.json();

  // Simula alerta pausado com delivery_attempts = 2 e lease_expires_at preenchido
  h.db.sqlite
    .prepare(
      "UPDATE price_alerts SET status = 'paused_no_telegram', delivery_attempts = 2, lease_expires_at = 999999999 WHERE id = ?"
    )
    .run(alert.id);

  const reactRes = await apiRequest(h.worker, h.env, {
    method: "PATCH",
    path: `/api/alerts/${alert.id}`,
    token: tokenA,
    body: { reactivate: true },
  });
  assert.equal(reactRes.status, 200);

  let row = h.db.sqlite
    .prepare("SELECT status, delivery_attempts, lease_expires_at FROM price_alerts WHERE id = ?")
    .get(alert.id);
  assert.equal(row.status, "active");
  assert.equal(row.delivery_attempts, 0);
  assert.equal(row.lease_expires_at, null);

  // Tambem zera ao editar alerta ativo que ja teve tentativas anteriores
  h.db.sqlite
    .prepare("UPDATE price_alerts SET delivery_attempts = 2 WHERE id = ?")
    .run(alert.id);
  const editRes = await apiRequest(h.worker, h.env, {
    method: "PATCH",
    path: `/api/alerts/${alert.id}`,
    token: tokenA,
    body: { targetPrice: 51000 },
  });
  assert.equal(editRes.status, 200);
  row = h.db.sqlite
    .prepare("SELECT delivery_attempts, lease_expires_at FROM price_alerts WHERE id = ?")
    .get(alert.id);
  assert.equal(row.delivery_attempts, 0);
  assert.equal(row.lease_expires_at, null);
});
