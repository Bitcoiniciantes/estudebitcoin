import { verifyAlertsUser } from "./auth.js";
import { jsonResponse } from "./cors.js";
import {
  formatPriceByMarket,
  normalizeMarket,
  normalizeTicker,
  parsePriceToScaled,
  resolveAlertDirection,
  resolveProviderSymbol,
  scaledToPrice,
} from "./domain.js";
import { createLogger } from "./logger.js";
import { fetchAssetQuote } from "./quotes.js";

const WRITE_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const DEFAULT_WRITE_RATE_LIMIT_MAX = 40;
const rateLimitStores = new WeakMap();
const defaultRateLimitStore = new Map();

function getNow(options) {
  return typeof options?.now === "function" ? options.now() : Date.now();
}

function getRateLimitStore(options) {
  if (!options || typeof options !== "object") return defaultRateLimitStore;
  let store = rateLimitStores.get(options);
  if (!store) {
    store = new Map();
    rateLimitStores.set(options, store);
  }
  return store;
}

function checkWriteRateLimit(uid, env, options) {
  const parsedMax = Number(env?.ALERT_WRITE_RATE_LIMIT_MAX);
  const maxPerWindow =
    Number.isInteger(parsedMax) && parsedMax > 0
      ? parsedMax
      : DEFAULT_WRITE_RATE_LIMIT_MAX;
  const now = getNow(options);
  const store = getRateLimitStore(options);

  if (store.size > 500) {
    for (const [key, entry] of store.entries()) {
      if (entry.resetAt <= now) store.delete(key);
    }
  }

  let entry = store.get(uid);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + WRITE_RATE_LIMIT_WINDOW_MS };
    store.set(uid, entry);
  }

  if (entry.count >= maxPerWindow) {
    const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return { allowed: false, retryAfter };
  }

  entry.count += 1;
  return { allowed: true, retryAfter: 0 };
}

function getMaxActiveAlerts(env) {
  const parsed = Number(env?.MAX_ACTIVE_ALERTS_PER_USER);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 30;
}

function isUniqueConstraintError(err) {
  const msg = String(err?.message || "").toLowerCase();
  return msg.includes("unique constraint failed");
}

function serializeAlert(row) {
  return {
    id: row.id,
    market: row.market,
    ticker: row.ticker,
    providerSymbol: row.provider_symbol,
    targetPriceScaled: row.target_price_scaled,
    target_price_scaled: row.target_price_scaled,
    targetPrice: scaledToPrice(row.target_price_scaled),
    targetPriceFormatted: formatPriceByMarket(row.target_price_scaled, row.market),
    direction: row.direction,
    status: row.status,
    armedPriceScaled: row.armed_price_scaled,
    armedPrice: scaledToPrice(row.armed_price_scaled),
    armedAt: row.armed_at,
    triggeredPriceScaled: row.triggered_price_scaled ?? null,
    triggered_price_scaled: row.triggered_price_scaled ?? null,
    triggeredPrice:
      row.triggered_price_scaled != null
        ? scaledToPrice(row.triggered_price_scaled)
        : null,
    triggeredPriceFormatted:
      row.triggered_price_scaled != null
        ? formatPriceByMarket(row.triggered_price_scaled, row.market)
        : null,
    triggeredQuoteAt: row.triggered_quote_at ?? null,
    triggered_quote_at: row.triggered_quote_at ?? null,
    triggeredAt: row.triggered_at ?? null,
    triggered_at: row.triggered_at ?? null,
    lastError: row.last_error ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function requireAuth(request, env, options) {
  const auth = await verifyAlertsUser(request, env, options);
  if (!auth.ok) {
    return {
      ok: false,
      response: jsonResponse(
        request,
        env,
        { error: auth.error, code: auth.code },
        auth.status
      ),
    };
  }
  return auth;
}

async function hasActiveTelegramLink(env, userId) {
  const row = await env.DB.prepare(
    "SELECT status FROM telegram_links WHERE user_id = ?"
  )
    .bind(userId)
    .first();
  return Boolean(row && row.status === "active");
}

async function countActiveAlerts(env, userId) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM price_alerts WHERE user_id = ? AND status IN ('active', 'sending')"
  )
    .bind(userId)
    .first();
  return Number(row?.total || 0);
}

export async function handleListAlerts(request, env, options = {}) {
  const auth = await requireAuth(request, env, options);
  if (!auth.ok) return auth.response;

  const activeRows = await env.DB.prepare(
    `SELECT * FROM price_alerts
     WHERE user_id = ? AND status IN ('active', 'sending', 'paused_no_telegram', 'failed')
     ORDER BY created_at DESC`
  )
    .bind(auth.user.uid)
    .all();

  const triggeredRows = await env.DB.prepare(
    `SELECT * FROM price_alerts
     WHERE user_id = ? AND status = 'triggered'
     ORDER BY triggered_at DESC, updated_at DESC
     LIMIT 50`
  )
    .bind(auth.user.uid)
    .all();

  return jsonResponse(request, env, {
    alerts: (activeRows?.results || []).map(serializeAlert),
    triggered: (triggeredRows?.results || []).map(serializeAlert),
  });
}

export async function handleCreateAlert(request, env, options = {}) {
  const auth = await requireAuth(request, env, options);
  if (!auth.ok) return auth.response;

  const rate = checkWriteRateLimit(auth.user.uid, env, options);
  if (!rate.allowed) {
    return jsonResponse(
      request,
      env,
      {
        error: `Muitas alteracoes em sequencia. Aguarde ${rate.retryAfter}s e tente novamente.`,
        code: "RATE_LIMITED",
        retryAfter: rate.retryAfter,
      },
      429,
      { "Retry-After": String(rate.retryAfter) }
    );
  }

  const logger = createLogger(env);
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(request, env, { error: "Envie um JSON valido." }, 400);
  }

  const market = normalizeMarket(body?.market);
  if (!market) {
    return jsonResponse(
      request,
      env,
      { error: "Mercado invalido. Use crypto, stock ou b3.", code: "INVALID_MARKET" },
      400
    );
  }

  const ticker = normalizeTicker(body?.ticker, market);
  const providerSymbol = ticker ? resolveProviderSymbol(ticker, market) : null;
  if (!ticker || !providerSymbol) {
    return jsonResponse(
      request,
      env,
      { error: "Ticker invalido para o mercado selecionado.", code: "INVALID_TICKER" },
      400
    );
  }

  const targetPriceScaled = parsePriceToScaled(
    body?.targetPrice ?? body?.target_price
  );
  if (!targetPriceScaled) {
    return jsonResponse(
      request,
      env,
      { error: "Preco-alvo invalido.", code: "INVALID_TARGET_PRICE" },
      400
    );
  }

  const telegramOk = await hasActiveTelegramLink(env, auth.user.uid);
  if (!telegramOk) {
    return jsonResponse(
      request,
      env,
      {
        error: "Conecte seu Telegram antes de criar alertas.",
        code: "TELEGRAM_NOT_LINKED",
      },
      412
    );
  }

  const maxAlerts = getMaxActiveAlerts(env);
  const activeCount = await countActiveAlerts(env, auth.user.uid);
  if (activeCount >= maxAlerts) {
    return jsonResponse(
      request,
      env,
      {
        error: `Limite de ${maxAlerts} alertas ativos atingido.`,
        code: "MAX_ACTIVE_ALERTS_REACHED",
      },
      429
    );
  }

  let quote;
  try {
    quote = await fetchAssetQuote(market, providerSymbol, env, {
      ...options,
      includeCandles: false,
    });
  } catch (err) {
    logger.warn("alert_create_quote_failed", { market, providerSymbol, err });
    return jsonResponse(
      request,
      env,
      { error: "Nao foi possivel consultar a cotacao atual do ativo.", code: "QUOTE_UNAVAILABLE" },
      502
    );
  }

  const direction = resolveAlertDirection(targetPriceScaled, quote.priceScaled);
  if (!direction) {
    return jsonResponse(
      request,
      env,
      {
        error: "O preco-alvo deve ser diferente do preco atual.",
        code: "TARGET_EQUALS_CURRENT",
      },
      422
    );
  }

  const now = getNow(options);
  const id = crypto.randomUUID();

  try {
    await env.DB.prepare(
      `INSERT INTO price_alerts (
        id, user_id, market, ticker, provider_symbol,
        target_price_scaled, direction, status,
        armed_price_scaled, armed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
    )
      .bind(
        id,
        auth.user.uid,
        market,
        ticker,
        providerSymbol,
        targetPriceScaled,
        direction,
        quote.priceScaled,
        now,
        now,
        now
      )
      .run();
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return jsonResponse(
        request,
        env,
        {
          error: "Ja existe um alerta identico para este ativo e preco-alvo.",
          code: "ALERT_DUPLICATE",
        },
        409
      );
    }
    throw err;
  }

  const created = await env.DB.prepare("SELECT * FROM price_alerts WHERE id = ?")
    .bind(id)
    .first();

  return jsonResponse(request, env, { alert: serializeAlert(created) }, 201);
}

export async function handlePatchAlert(request, env, alertId, options = {}) {
  const auth = await requireAuth(request, env, options);
  if (!auth.ok) return auth.response;

  const rate = checkWriteRateLimit(auth.user.uid, env, options);
  if (!rate.allowed) {
    return jsonResponse(
      request,
      env,
      {
        error: `Muitas alteracoes em sequencia. Aguarde ${rate.retryAfter}s e tente novamente.`,
        code: "RATE_LIMITED",
        retryAfter: rate.retryAfter,
      },
      429,
      { "Retry-After": String(rate.retryAfter) }
    );
  }

  const logger = createLogger(env);
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(request, env, { error: "Envie um JSON valido." }, 400);
  }

  const existing = await env.DB.prepare(
    "SELECT * FROM price_alerts WHERE id = ? AND user_id = ?"
  )
    .bind(alertId, auth.user.uid)
    .first();

  if (!existing || existing.status === "deleted") {
    return jsonResponse(
      request,
      env,
      { error: "Alerta nao encontrado.", code: "ALERT_NOT_FOUND" },
      404
    );
  }

  const isReactivating =
    existing.status === "paused_no_telegram" && body?.reactivate === true;
  if (existing.status !== "active" && !isReactivating) {
    return jsonResponse(
      request,
      env,
      {
        error: "Este alerta nao pode ser editado no status atual.",
        code: "ALERT_NOT_EDITABLE",
      },
      409
    );
  }

  if (isReactivating) {
    const telegramOk = await hasActiveTelegramLink(env, auth.user.uid);
    if (!telegramOk) {
      return jsonResponse(
        request,
        env,
        {
          error: "Conecte seu Telegram antes de reativar alertas.",
          code: "TELEGRAM_NOT_LINKED",
        },
        412
      );
    }
    const maxAlerts = getMaxActiveAlerts(env);
    const activeCount = await countActiveAlerts(env, auth.user.uid);
    if (activeCount >= maxAlerts) {
      return jsonResponse(
        request,
        env,
        {
          error: `Limite de ${maxAlerts} alertas ativos atingido.`,
          code: "MAX_ACTIVE_ALERTS_REACHED",
        },
        429
      );
    }
  }

  const hasTargetInBody =
    body?.targetPrice !== undefined || body?.target_price !== undefined;
  const targetPriceScaled = hasTargetInBody
    ? parsePriceToScaled(body?.targetPrice ?? body?.target_price)
    : existing.target_price_scaled;

  if (!targetPriceScaled) {
    return jsonResponse(
      request,
      env,
      { error: "Preco-alvo invalido.", code: "INVALID_TARGET_PRICE" },
      400
    );
  }

  let quote;
  try {
    quote = await fetchAssetQuote(existing.market, existing.provider_symbol, env, {
      ...options,
      includeCandles: false,
    });
  } catch (err) {
    logger.warn("alert_patch_quote_failed", {
      market: existing.market,
      providerSymbol: existing.provider_symbol,
      err,
    });
    return jsonResponse(
      request,
      env,
      { error: "Nao foi possivel consultar a cotacao atual do ativo.", code: "QUOTE_UNAVAILABLE" },
      502
    );
  }

  const direction = resolveAlertDirection(targetPriceScaled, quote.priceScaled);
  if (!direction) {
    return jsonResponse(
      request,
      env,
      {
        error: "O preco-alvo deve ser diferente do preco atual.",
        code: "TARGET_EQUALS_CURRENT",
      },
      422
    );
  }

  const now = getNow(options);
  try {
    const res = await env.DB.prepare(
      `UPDATE price_alerts
       SET target_price_scaled = ?,
           direction = ?,
           status = 'active',
           armed_price_scaled = ?,
           armed_at = ?,
           delivery_attempts = 0,
           lease_expires_at = NULL,
           next_attempt_at = NULL,
           last_error = NULL,
           updated_at = ?
       WHERE id = ? AND user_id = ? AND status = ?`
    )
      .bind(
        targetPriceScaled,
        direction,
        quote.priceScaled,
        now,
        now,
        alertId,
        auth.user.uid,
        existing.status
      )
      .run();

    if (!res?.meta?.changes) {
      return jsonResponse(
        request,
        env,
        { error: "Alerta nao encontrado ou alterado concorrentemente.", code: "ALERT_NOT_FOUND" },
        404
      );
    }
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return jsonResponse(
        request,
        env,
        {
          error: "Ja existe um alerta identico para este ativo e preco-alvo.",
          code: "ALERT_DUPLICATE",
        },
        409
      );
    }
    throw err;
  }

  const updated = await env.DB.prepare("SELECT * FROM price_alerts WHERE id = ?")
    .bind(alertId)
    .first();

  return jsonResponse(request, env, { alert: serializeAlert(updated) }, 200);
}

export async function handleDeleteAlert(request, env, alertId, options = {}) {
  const auth = await requireAuth(request, env, options);
  if (!auth.ok) return auth.response;

  const now = getNow(options);
  const res = await env.DB.prepare(
    `UPDATE price_alerts
     SET status = 'deleted', updated_at = ?
     WHERE id = ? AND user_id = ? AND status != 'deleted'`
  )
    .bind(now, alertId, auth.user.uid)
    .run();

  if (!res?.meta?.changes) {
    return jsonResponse(
      request,
      env,
      { error: "Alerta nao encontrado.", code: "ALERT_NOT_FOUND" },
      404
    );
  }

  return jsonResponse(request, env, { ok: true, id: alertId }, 200);
}

export async function handleDeleteAccountAlertsData(request, env, options = {}) {
  const auth = await requireAuth(request, env, options);
  if (!auth.ok) return auth.response;

  await env.DB.batch([
    env.DB.prepare("DELETE FROM price_alerts WHERE user_id = ?").bind(
      auth.user.uid
    ),
    env.DB.prepare("DELETE FROM telegram_links WHERE user_id = ?").bind(
      auth.user.uid
    ),
    env.DB.prepare("DELETE FROM telegram_link_tokens WHERE user_id = ?").bind(
      auth.user.uid
    ),
  ]);

  return jsonResponse(request, env, { ok: true, deleted: true }, 200);
}
