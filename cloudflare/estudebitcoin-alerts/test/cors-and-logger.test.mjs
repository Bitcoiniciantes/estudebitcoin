import test from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../src/index.js";
import { sanitizeForLog } from "../src/logger.js";
import { parseAllowedOrigins } from "../src/cors.js";

const ENV = {
  ALLOWED_ORIGINS: "https://estudebitcoin.pages.dev",
  TELEGRAM_BOT_TOKEN: "123456789:AAH_FakeBotTokenForUnitTesting_12345",
  TELEGRAM_WEBHOOK_SECRET: "super-secret-webhook-value",
};

const worker = createWorker();

test("parseAllowedOrigins ignora wildcard e espacos", () => {
  const list = parseAllowedOrigins({
    ALLOWED_ORIGINS: " https://estudebitcoin.pages.dev , * , ",
  });
  assert.deepEqual(list, ["https://estudebitcoin.pages.dev"]);
});

test("CORS libera origem permitida sem wildcard", async () => {
  const req = new Request("https://alerts.example.com/health", {
    method: "GET",
    headers: { Origin: "https://estudebitcoin.pages.dev" },
  });
  const res = await worker.fetch(req, ENV);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://estudebitcoin.pages.dev");
  assert.notEqual(res.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(res.headers.get("Vary"), "Origin");
});

test("CORS bloqueia origem nao autorizada em preflight e omite ACAO em GET", async () => {
  const preflightOk = new Request("https://alerts.example.com/health", {
    method: "OPTIONS",
    headers: { Origin: "https://estudebitcoin.pages.dev" },
  });
  const resOk = await worker.fetch(preflightOk, ENV);
  assert.equal(resOk.status, 204);
  assert.equal(resOk.headers.get("Access-Control-Allow-Origin"), "https://estudebitcoin.pages.dev");

  const preflightEvil = new Request("https://alerts.example.com/health", {
    method: "OPTIONS",
    headers: { Origin: "https://evil.example" },
  });
  const resEvil = await worker.fetch(preflightEvil, ENV);
  assert.equal(resEvil.status, 403);
  assert.equal(resEvil.headers.get("Access-Control-Allow-Origin"), null);

  const getEvil = new Request("https://alerts.example.com/health", {
    method: "GET",
    headers: { Origin: "https://evil.example" },
  });
  const resGetEvil = await worker.fetch(getEvil, ENV);
  assert.equal(resGetEvil.status, 200);
  assert.equal(resGetEvil.headers.get("Access-Control-Allow-Origin"), null);
});

test("sanitizeForLog mascara TELEGRAM_BOT_TOKEN, URL do bot, secret e Bearer", () => {
  const secrets = [ENV.TELEGRAM_BOT_TOKEN, ENV.TELEGRAM_WEBHOOK_SECRET];
  const err = new Error(
    `Falha ao chamar https://api.telegram.org/bot${ENV.TELEGRAM_BOT_TOKEN}/sendMessage`
  );
  const sanitized = sanitizeForLog(
    {
      url: `https://api.telegram.org/bot987654321:AAFakePatternToken9876543210123456789/getMe`,
      webhookSecret: ENV.TELEGRAM_WEBHOOK_SECRET,
      authorization: "Bearer eyJhbGciOiJSUzI1NiJ9.payload.sig",
      headers: {
        Authorization: "Bearer header-secret-token",
        "X-Telegram-Bot-Api-Secret-Token": ENV.TELEGRAM_WEBHOOK_SECRET,
      },
      err,
    },
    secrets
  );

  const serialized = JSON.stringify(sanitized);
  assert.equal(serialized.includes(ENV.TELEGRAM_BOT_TOKEN), false);
  assert.equal(serialized.includes(ENV.TELEGRAM_WEBHOOK_SECRET), false);
  assert.equal(serialized.includes("AAFakePatternToken9876543210123456789"), false);
  assert.equal(serialized.includes("header-secret-token"), false);
  assert.equal(sanitized.authorization, "[REDACTED]");
  assert.equal(sanitized.headers.Authorization, "[REDACTED]");
  assert.equal(sanitized.headers["X-Telegram-Bot-Api-Secret-Token"], "[REDACTED]");
  assert.ok(sanitized.err.message.includes("[REDACTED]"));
});
