import { createRemoteJWKSet, jwtVerify } from "jose";

const DEFAULT_FIREBASE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

const DEFAULT_FIREBASE_JWKS = createRemoteJWKSet(new URL(DEFAULT_FIREBASE_JWKS_URL));

function extractBearerToken(request) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) return "";
  return match[1].trim();
}

function authError(status, code, error) {
  return { ok: false, status, code, error };
}

/**
 * Valida o Firebase ID Token para rotas de alertas pessoais.
 * Nunca aceita sessao anonima nem senha sem e-mail verificado.
 * Nunca le user_id de query/body; o UID vem exclusivamente de payload.sub.
 */
export async function verifyAlertsUser(request, env, options = {}) {
  const token = extractBearerToken(request);
  if (!token) {
    return authError(401, "AUTH_MISSING_TOKEN", "Token de autenticacao ausente.");
  }

  const projectId = String(env?.FIREBASE_PROJECT_ID || "").trim();
  if (!projectId) {
    return authError(500, "AUTH_NOT_CONFIGURED", "Autenticacao nao configurada.");
  }

  const keySet = options.jwks || DEFAULT_FIREBASE_JWKS;
  let payload;
  try {
    const verified = await jwtVerify(token, keySet, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
    });
    payload = verified.payload;
  } catch {
    return authError(401, "AUTH_INVALID_TOKEN", "Token de autenticacao invalido ou expirado.");
  }

  if (
    !payload ||
    typeof payload.sub !== "string" ||
    payload.sub.trim().length === 0 ||
    typeof payload.exp !== "number"
  ) {
    return authError(401, "AUTH_INVALID_TOKEN", "Token de autenticacao invalido ou expirado.");
  }

  const provider = payload.firebase?.sign_in_provider;
  if (provider === "anonymous") {
    return authError(
      403,
      "AUTH_ANONYMOUS_FORBIDDEN",
      "Sessao anonima nao permitida. Faca login com Google ou e-mail verificado."
    );
  }

  if (provider === "password" && payload.email_verified !== true) {
    return authError(
      403,
      "AUTH_EMAIL_NOT_VERIFIED",
      "Confirme seu e-mail antes de usar os alertas."
    );
  }

  return {
    ok: true,
    user: {
      uid: payload.sub.trim(),
      email: typeof payload.email === "string" ? payload.email : null,
    },
  };
}
