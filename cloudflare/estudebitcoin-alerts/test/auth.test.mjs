import test from "node:test";
import assert from "node:assert/strict";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createWorker } from "../src/index.js";

const PROJECT_ID = "mural-bitcoiniciantes";
const ISSUER = `https://securetoken.google.com/${PROJECT_ID}`;

const ENV = {
  FIREBASE_PROJECT_ID: PROJECT_ID,
  ALLOWED_ORIGINS: "https://estudebitcoin.pages.dev",
};

const { publicKey, privateKey } = await generateKeyPair("RS256");
const publicJwk = await exportJWK(publicKey);
publicJwk.kid = "test-key-1";
publicJwk.alg = "RS256";
publicJwk.use = "sig";

const testJwks = createLocalJWKSet({ keys: [publicJwk] });
const worker = createWorker({ jwks: testJwks });

async function signTestToken({
  sub = "user-123",
  email = "user@example.com",
  emailVerified = true,
  provider = "google.com",
  issuer = ISSUER,
  audience = PROJECT_ID,
  expiresIn = "1h",
  signingKey = privateKey,
} = {}) {
  const payload = {
    email,
    email_verified: emailVerified,
    firebase: {
      sign_in_provider: provider,
    },
  };
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
    .setSubject(sub)
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(signingKey);
}

async function callAuthCheck(token, query = "") {
  const headers = { Origin: "https://estudebitcoin.pages.dev" };
  if (token !== undefined) {
    headers.Authorization = `Bearer ${token}`;
  }
  const req = new Request(`https://alerts.example.com/api/auth/check${query}`, {
    method: "GET",
    headers,
  });
  return worker.fetch(req, ENV);
}

test("retorna 401 quando Authorization esta ausente", async () => {
  const res = await callAuthCheck(undefined);
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.code, "AUTH_MISSING_TOKEN");
});

test("retorna 401 quando o token e malformado", async () => {
  const res = await callAuthCheck("token-invalido-qualquer");
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.code, "AUTH_INVALID_TOKEN");
});

test("retorna 401 quando o token foi assinado por outra chave", async () => {
  const otherPair = await generateKeyPair("RS256");
  const token = await signTestToken({ signingKey: otherPair.privateKey });
  const res = await callAuthCheck(token);
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.code, "AUTH_INVALID_TOKEN");
});

test("retorna 401 quando o token esta expirado", async () => {
  const token = await signTestToken({ expiresIn: "-10m" });
  const res = await callAuthCheck(token);
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.code, "AUTH_INVALID_TOKEN");
});

test("retorna 401 quando issuer ou audience estao incorretos", async () => {
  const badIss = await signTestToken({ issuer: "https://securetoken.google.com/outro" });
  const resIss = await callAuthCheck(badIss);
  assert.equal(resIss.status, 401);

  const badAud = await signTestToken({ audience: "outro-projeto" });
  const resAud = await callAuthCheck(badAud);
  assert.equal(resAud.status, 401);
});

test("retorna 403 quando a sessao e anonima", async () => {
  const token = await signTestToken({
    sub: "anon-uid-1",
    email: undefined,
    emailVerified: false,
    provider: "anonymous",
  });
  const res = await callAuthCheck(token);
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.code, "AUTH_ANONYMOUS_FORBIDDEN");
});

test("retorna 403 quando provider=password e email_verified=false", async () => {
  const token = await signTestToken({
    sub: "pwd-unverified-1",
    provider: "password",
    emailVerified: false,
  });
  const res = await callAuthCheck(token);
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.code, "AUTH_EMAIL_NOT_VERIFIED");
});

test("retorna 200 para login Google e ignora user_id enviado na query", async () => {
  const token = await signTestToken({
    sub: "google-uid-real",
    email: "joao@gmail.com",
    provider: "google.com",
    emailVerified: true,
  });
  const res = await callAuthCheck(token, "?user_id=atacante-uid");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.uid, "google-uid-real");
  assert.equal(body.email, "joao@gmail.com");
});

test("retorna 200 para provider=password com email_verified=true", async () => {
  const token = await signTestToken({
    sub: "pwd-verified-1",
    email: "maria@example.com",
    provider: "password",
    emailVerified: true,
  });
  const res = await callAuthCheck(token);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.uid, "pwd-verified-1");
  assert.equal(body.email, "maria@example.com");
});
