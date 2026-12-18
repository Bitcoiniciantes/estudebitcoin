import test from "node:test";
import assert from "node:assert/strict";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createWorker } from "../src/index.js";
import { sha256Hex } from "../src/telegram-link.js";
import { createD1Mock } from "./helpers/d1-mock.mjs";

const PROJECT_ID = "mural-bitcoiniciantes";
const ISSUER = `https://securetoken.google.com/${PROJECT_ID}`;
const ORIGIN = "https://estudebitcoin.pages.dev";
const WEBHOOK_SECRET = "webhook-secret-test-123";

const { publicKey, privateKey } = await generateKeyPair("RS256");
const publicJwk = await exportJWK(publicKey);
publicJwk.kid = "tg-test-key";
publicJwk.alg = "RS256";
publicJwk.use = "sig";
const testJwks = createLocalJWKSet({ keys: [publicJwk] });

async function signUserToken(sub, email = `${sub}@example.com`) {
  return new SignJWT({
    email,
    email_verified: true,
    firebase: { sign_in_provider: "google.com" },
  })
    .setProtectedHeader({ alg: "RS256", kid: "tg-test-key" })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience(PROJECT_ID)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
}

function createHarness(initialNow = 1_700_000_000_000) {
  let currentNow = initialNow;
  const db = createD1Mock();
  const sentMessages = [];
  const worker = createWorker({
    jwks: testJwks,
    now: () => currentNow,
    telegramSend: async ({ chatId, text }) => {
      sentMessages.push({ chatId, text });
      return { ok: true, status: 200 };
    },
  });
  const env = {
    DB: db,
    FIREBASE_PROJECT_ID: PROJECT_ID,
    ALLOWED_ORIGINS: ORIGIN,
    TELEGRAM_BOT_USERNAME: "estudebitcoin_alertas_bot",
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
  };
  return {
    db,
    env,
    worker,
    sentMessages,
    setNow: (value) => {
      currentNow = value;
    },
    advanceMs: (ms) => {
      currentNow += ms;
    },
  };
}

function insertTestAlert(db, { id, userId, status = "active", target = 5000000000000 }) {
  db.sqlite
    .prepare(
      `INSERT INTO price_alerts (
        id, user_id, market, ticker, provider_symbol,
        target_price_scaled, direction, status,
        armed_price_scaled, armed_at, created_at, updated_at
      ) VALUES (?, ?, 'crypto', 'BTC', 'BTCUSDT', ?, 'ABOVE', ?, 4600000000000, 1000, 1000, 1000)`
    )
    .run(id, userId, target, status);
}

test("GET /api/telegram/link exige auth e retorna estado nao vinculado inicialmente", async () => {
  const { worker, env } = createHarness();

  const unauth = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link", {
      method: "GET",
      headers: { Origin: ORIGIN },
    }),
    env
  );
  assert.equal(unauth.status, 401);

  const token = await signUserToken("user-a");
  const res = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link", {
      method: "GET",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${token}` },
    }),
    env
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, {
    linked: false,
    status: null,
    username: null,
    linkedAt: null,
  });
});

test("POST /api/telegram/link-start retorna 500 se TELEGRAM_BOT_USERNAME estiver vazio e gera deepLink + SHA-256 quando configurado", async () => {
  const { worker, env, db } = createHarness(10_000_000);
  const token = await signUserToken("user-a");

  const missingBotRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link-start", {
      method: "POST",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${token}` },
    }),
    { ...env, TELEGRAM_BOT_USERNAME: "" }
  );
  assert.equal(missingBotRes.status, 500);
  const missingBody = await missingBotRes.json();
  assert.equal(missingBody.code, "TELEGRAM_BOT_NOT_CONFIGURED");

  const okRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link-start", {
      method: "POST",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${token}` },
    }),
    env
  );
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.ok(body.deepLink.startsWith("https://t.me/estudebitcoin_alertas_bot?start="));
  assert.equal(body.expiresAt, 10_000_000 + 10 * 60 * 1000);

  const rawStartToken = body.deepLink.split("?start=")[1];
  const expectedHash = await sha256Hex(rawStartToken);
  const storedRaw = db.sqlite
    .prepare("SELECT * FROM telegram_link_tokens WHERE token_hash = ?")
    .get(rawStartToken);
  assert.equal(storedRaw, undefined);

  const storedHash = db.sqlite
    .prepare("SELECT * FROM telegram_link_tokens WHERE token_hash = ?")
    .get(expectedHash);
  assert.equal(storedHash.user_id, "user-a");
  assert.equal(storedHash.used_at, null);
});

test("POST /api/telegram/webhook rejeita secret invalido com 403", async () => {
  const { worker, env } = createHarness();
  const payload = { update_id: 1, message: { chat: { id: 111, type: "private" }, text: "/status" } };

  const resMissing = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
    env
  );
  assert.equal(resMissing.status, 403);

  const resWrong = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": "errado",
      },
      body: JSON.stringify(payload),
    }),
    env
  );
  assert.equal(resWrong.status, 403);
});

test("Fluxo completo: /start valido vincula, update_id duplicado e ignorado, token nao pode ser reutilizado", async () => {
  const { worker, env, db, sentMessages } = createHarness(20_000_000);
  const jwtA = await signUserToken("user-a");

  const startRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link-start", {
      method: "POST",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${jwtA}` },
    }),
    env
  );
  const { deepLink } = await startRes.json();
  const startToken = deepLink.split("?start=")[1];

  const webhookReq = (updateId, text = `/start ${startToken}`) =>
    worker.fetch(
      new Request("https://alerts.example.com/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
        },
        body: JSON.stringify({
          update_id: updateId,
          message: {
            chat: { id: 555001, type: "private" },
            from: { username: "joel_btc" },
            text,
          },
        }),
      }),
      env
    );

  // 1. /start valido
  const linkRes = await webhookReq(1001);
  assert.equal(linkRes.status, 200);
  assert.equal((await linkRes.json()).action, "linked");
  assert.equal(sentMessages.length, 1);
  assert.ok(sentMessages[0].text.includes("vinculada com sucesso"));

  // Confirma GET /api/telegram/link
  const statusApiRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link", {
      method: "GET",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${jwtA}` },
    }),
    env
  );
  const statusApi = await statusApiRes.json();
  assert.equal(statusApi.linked, true);
  assert.equal(statusApi.status, "active");
  assert.equal(statusApi.username, "joel_btc");

  // 2. Reenvio do mesmo update_id -> idempotente, nao reenvia mensagem
  const dupRes = await webhookReq(1001);
  assert.equal(dupRes.status, 200);
  assert.equal((await dupRes.json()).duplicate, true);
  assert.equal(sentMessages.length, 1);

  // 3. Reutilizacao do mesmo token com novo update_id -> rejeitada
  const reuseRes = await webhookReq(1002);
  assert.equal(reuseRes.status, 200);
  assert.equal((await reuseRes.json()).action, "start_used_token");
  assert.equal(sentMessages.length, 2);
  assert.ok(sentMessages[1].text.includes("já foi utilizado"));
  assert.equal(
    db.sqlite.prepare("SELECT COUNT(*) AS c FROM telegram_links").get().c,
    1
  );
});

test("Token expirado e rejeitado sem criar vinculo", async () => {
  const { worker, env, db, sentMessages, advanceMs } = createHarness(30_000_000);
  const jwtA = await signUserToken("user-a");

  const startRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link-start", {
      method: "POST",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${jwtA}` },
    }),
    env
  );
  const { deepLink } = await startRes.json();
  const startToken = deepLink.split("?start=")[1];

  // Avanca 11 minutos (TTL = 10 min)
  advanceMs(11 * 60 * 1000);

  const res = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 2001,
        message: {
          chat: { id: 555002, type: "private" },
          from: { username: "maria" },
          text: `/start ${startToken}`,
        },
      }),
    }),
    env
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).action, "start_expired_token");
  assert.ok(sentMessages[0].text.includes("expirou"));
  assert.equal(
    db.sqlite.prepare("SELECT COUNT(*) AS c FROM telegram_links").get().c,
    0
  );
});

test("Colisao de telegram_chat_id nao sobrescreve usuario A e orienta /desvincular", async () => {
  const { worker, env, db, sentMessages } = createHarness(40_000_000);
  db.sqlite
    .prepare(
      "INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username, status, linked_at, updated_at) VALUES ('user-a', '777111', 'usera', 'active', 1000, 1000)"
    )
    .run();

  const jwtB = await signUserToken("user-b");
  const startRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link-start", {
      method: "POST",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${jwtB}` },
    }),
    env
  );
  const { deepLink } = await startRes.json();
  const startToken = deepLink.split("?start=")[1];

  const res = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 3001,
        message: {
          chat: { id: 777111, type: "private" },
          from: { username: "userb" },
          text: `/start ${startToken}`,
        },
      }),
    }),
    env
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).action, "start_chat_collision");
  assert.ok(sentMessages[0].text.includes("/desvincular"));

  const owner = db.sqlite
    .prepare("SELECT user_id FROM telegram_links WHERE telegram_chat_id = '777111'")
    .get();
  assert.equal(owner.user_id, "user-a");
});

test("Mensagem em chat nao-privado (group) e ignorada sem resposta", async () => {
  const { worker, env, sentMessages } = createHarness();
  const res = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 4001,
        message: {
          chat: { id: -100999, type: "group" },
          text: "/start qualquer",
        },
      }),
    }),
    env
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ignored, true);
  assert.equal(body.reason, "non_private_chat");
  assert.equal(sentMessages.length, 0);
});

test("/status informa vinculo e contagem de alertas ativos", async () => {
  const { worker, env, db, sentMessages } = createHarness();
  db.sqlite
    .prepare(
      "INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username, status, linked_at, updated_at) VALUES ('user-a', '888222', 'joel', 'active', 1000, 1000)"
    )
    .run();
  insertTestAlert(db, { id: "a1", userId: "user-a", status: "active", target: 5000000000000 });
  insertTestAlert(db, { id: "a2", userId: "user-a", status: "active", target: 5100000000000 });
  insertTestAlert(db, { id: "a3", userId: "user-a", status: "triggered", target: 4900000000000 });

  const res = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 5001,
        message: {
          chat: { id: 888222, type: "private" },
          text: "/status",
        },
      }),
    }),
    env
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).action, "status");
  assert.ok(sentMessages[0].text.includes("Alertas ativos no momento: 2"));
});

test("DELETE /api/telegram/link e /desvincular removem vinculo e pausam alertas ativos do usuario", async () => {
  const { worker, env, db, sentMessages } = createHarness(50_000_000);
  db.sqlite
    .prepare(
      "INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username, status, linked_at, updated_at) VALUES ('user-a', '999001', 'a', 'active', 1000, 1000)"
    )
    .run();
  db.sqlite
    .prepare(
      "INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username, status, linked_at, updated_at) VALUES ('user-b', '999002', 'b', 'active', 1000, 1000)"
    )
    .run();

  insertTestAlert(db, { id: "a1", userId: "user-a", status: "active", target: 5000000000000 });
  insertTestAlert(db, { id: "a2", userId: "user-a", status: "triggered", target: 4500000000000 });
  insertTestAlert(db, { id: "b1", userId: "user-b", status: "active", target: 5200000000000 });

  // 1. DELETE /api/telegram/link para user-a
  const jwtA = await signUserToken("user-a");
  const delRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link", {
      method: "DELETE",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${jwtA}` },
    }),
    env
  );
  assert.equal(delRes.status, 200);
  assert.equal(
    db.sqlite.prepare("SELECT * FROM telegram_links WHERE user_id = 'user-a'").get(),
    undefined
  );
  assert.equal(
    db.sqlite.prepare("SELECT status FROM price_alerts WHERE id = 'a1'").get().status,
    "paused_no_telegram"
  );
  assert.equal(
    db.sqlite.prepare("SELECT status FROM price_alerts WHERE id = 'a2'").get().status,
    "triggered"
  );
  assert.equal(
    db.sqlite.prepare("SELECT status FROM price_alerts WHERE id = 'b1'").get().status,
    "active"
  );

  // 2. /desvincular via webhook para user-b
  const unlinkRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 6001,
        message: {
          chat: { id: 999002, type: "private" },
          text: "/desvincular",
        },
      }),
    }),
    env
  );
  assert.equal(unlinkRes.status, 200);
  assert.equal((await unlinkRes.json()).action, "unlinked");
  assert.equal(
    db.sqlite.prepare("SELECT * FROM telegram_links WHERE user_id = 'user-b'").get(),
    undefined
  );
  assert.equal(
    db.sqlite.prepare("SELECT status FROM price_alerts WHERE id = 'b1'").get().status,
    "paused_no_telegram"
  );
  assert.ok(sentMessages[0].text.includes("desvinculado"));
});

test("DELETE /api/telegram/link e /desvincular apagam tokens pendentes e link-start limita a 3 ativos", async () => {
  const { worker, env, db } = createHarness(60_000_000);
  const jwtA = await signUserToken("user-a");

  for (let i = 0; i < 3; i += 1) {
    const r = await worker.fetch(
      new Request("https://alerts.example.com/api/telegram/link-start", {
        method: "POST",
        headers: { Origin: ORIGIN, Authorization: `Bearer ${jwtA}` },
      }),
      env
    );
    assert.equal(r.status, 200);
  }

  // 4o token pendente -> 429
  const r4 = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link-start", {
      method: "POST",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${jwtA}` },
    }),
    env
  );
  assert.equal(r4.status, 429);
  assert.equal((await r4.json()).code, "TOO_MANY_PENDING_LINK_TOKENS");

  // DELETE /api/telegram/link remove os tokens pendentes do usuario
  const delRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link", {
      method: "DELETE",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${jwtA}` },
    }),
    env
  );
  assert.equal(delRes.status, 200);
  assert.equal(
    db.sqlite.prepare("SELECT COUNT(*) AS c FROM telegram_link_tokens WHERE user_id = 'user-a'").get().c,
    0
  );

  // /desvincular tambem limpa tokens pendentes do usuario
  db.sqlite
    .prepare(
      "INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username, status, linked_at, updated_at) VALUES ('user-b', '999003', 'b', 'active', 1000, 1000)"
    )
    .run();
  db.sqlite
    .prepare(
      "INSERT INTO telegram_link_tokens (token_hash, user_id, expires_at, used_at) VALUES ('tok-b-1', 'user-b', 9999999999, NULL)"
    )
    .run();

  const unlinkRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 7001,
        message: {
          chat: { id: 999003, type: "private" },
          text: "/desvincular",
        },
      }),
    }),
    env
  );
  assert.equal(unlinkRes.status, 200);
  assert.equal(
    db.sqlite.prepare("SELECT COUNT(*) AS c FROM telegram_link_tokens WHERE user_id = 'user-b'").get().c,
    0
  );
});

test("DELETE /api/telegram/link e /desvincular pausam alertas em status sending e limpam lease_expires_at", async () => {
  const { worker, env, db } = createHarness(70_000_000);
  db.sqlite
    .prepare(
      "INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username, status, linked_at, updated_at) VALUES ('user-a', '111001', 'a', 'active', 1000, 1000)"
    )
    .run();
  db.sqlite
    .prepare(
      "INSERT INTO telegram_links (user_id, telegram_chat_id, telegram_username, status, linked_at, updated_at) VALUES ('user-b', '111002', 'b', 'active', 1000, 1000)"
    )
    .run();

  insertTestAlert(db, { id: "s-a", userId: "user-a", status: "sending", target: 5000000000000 });
  insertTestAlert(db, { id: "s-b", userId: "user-b", status: "sending", target: 5100000000000 });
  db.sqlite
    .prepare("UPDATE price_alerts SET lease_expires_at = 70300000 WHERE id IN ('s-a', 's-b')")
    .run();

  const jwtA = await signUserToken("user-a");
  const delRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/link", {
      method: "DELETE",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${jwtA}` },
    }),
    env
  );
  assert.equal(delRes.status, 200);
  const rowA = db.sqlite
    .prepare("SELECT status, lease_expires_at FROM price_alerts WHERE id = 's-a'")
    .get();
  assert.equal(rowA.status, "paused_no_telegram");
  assert.equal(rowA.lease_expires_at, null);

  const unlinkRes = await worker.fetch(
    new Request("https://alerts.example.com/api/telegram/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
      },
      body: JSON.stringify({
        update_id: 7101,
        message: {
          chat: { id: 111002, type: "private" },
          text: "/desvincular",
        },
      }),
    }),
    env
  );
  assert.equal(unlinkRes.status, 200);
  const rowB = db.sqlite
    .prepare("SELECT status, lease_expires_at FROM price_alerts WHERE id = 's-b'")
    .get();
  assert.equal(rowB.status, "paused_no_telegram");
  assert.equal(rowB.lease_expires_at, null);
});
