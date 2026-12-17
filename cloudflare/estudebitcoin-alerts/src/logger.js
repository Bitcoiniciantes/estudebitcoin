const SENSITIVE_KEYS = new Set([
  "authorization",
  "token",
  "secret",
  "password",
  "telegram_bot_token",
  "telegram_webhook_secret",
  "x-telegram-bot-api-secret-token",
]);

function redactString(input, secrets) {
  let out = String(input);

  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) {
      out = out.split(secret).join("[REDACTED]");
    }
  }

  out = out.replace(/bot\d+:[A-Za-z0-9_-]{20,}/gi, "bot[REDACTED]");
  out = out.replace(/\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g, "[REDACTED_TOKEN]");
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]");

  return out;
}

/**
 * Sanitiza recursivamente strings, erros e objetos antes de gravar logs.
 */
export function sanitizeForLog(value, secrets = [], seen = new WeakSet()) {
  if (value === null || value === undefined) return value;

  if (typeof value === "string") {
    return redactString(value, secrets);
  }

  if (typeof value !== "object") {
    return value;
  }

  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message || "", secrets),
      ...(value.stack ? { stack: redactString(value.stack, secrets) } : {}),
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForLog(item, secrets, seen));
  }

  const sanitized = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      sanitized[key] = "[REDACTED]";
    } else {
      sanitized[key] = sanitizeForLog(val, secrets, seen);
    }
  }
  return sanitized;
}

export function createLogger(env) {
  const secrets = [env?.TELEGRAM_BOT_TOKEN, env?.TELEGRAM_WEBHOOK_SECRET].filter(
    (item) => typeof item === "string" && item.length > 0
  );

  function write(level, event, data = {}) {
    const entry = {
      level,
      service: "estudebitcoin-alerts",
      event,
      timestamp: new Date().toISOString(),
      ...sanitizeForLog(data, secrets),
    };
    const serialized = JSON.stringify(entry);
    if (level === "error") {
      console.error(serialized);
    } else if (level === "warn") {
      console.warn(serialized);
    } else {
      console.log(serialized);
    }
  }

  return {
    info: (event, data) => write("info", event, data),
    warn: (event, data) => write("warn", event, data),
    error: (event, data) => write("error", event, data),
  };
}
