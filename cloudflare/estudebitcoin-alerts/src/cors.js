const ALLOWED_METHODS = "GET, POST, PATCH, DELETE, OPTIONS";
const ALLOWED_HEADERS = "Content-Type, Authorization";
const PREFLIGHT_MAX_AGE = "86400";

/**
 * Faz o parse de ALLOWED_ORIGINS (CSV) ignorando wildcards e entradas vazias.
 */
export function parseAllowedOrigins(env) {
  const raw = String(env?.ALLOWED_ORIGINS || "");
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item !== "*");
}

export function isOriginAllowed(origin, env) {
  if (!origin || typeof origin !== "string") return false;
  const allowed = parseAllowedOrigins(env);
  return allowed.includes(origin);
}

export function corsHeaders(request, env) {
  const headers = {
    Vary: "Origin",
  };
  const origin = request.headers.get("Origin");
  if (origin && isOriginAllowed(origin, env)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = ALLOWED_METHODS;
    headers["Access-Control-Allow-Headers"] = ALLOWED_HEADERS;
    headers["Access-Control-Max-Age"] = PREFLIGHT_MAX_AGE;
  }
  return headers;
}

export function handlePreflight(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin || !isOriginAllowed(origin, env)) {
    return jsonResponse(request, env, { error: "Origem nao permitida." }, 403);
  }
  return new Response(null, {
    status: 204,
    headers: corsHeaders(request, env),
  });
}

export function jsonResponse(request, env, body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(request, env),
      ...extraHeaders,
    },
  });
}
