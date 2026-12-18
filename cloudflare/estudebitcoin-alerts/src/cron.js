import { formatPriceByMarket } from "./domain.js";
import { createLogger } from "./logger.js";
import { isMarketOpen } from "./market-hours.js";
import { fetchAssetQuote } from "./quotes.js";
import { sendTelegramMessage } from "./telegram-api.js";

const LEASE_DURATION_MS = 5 * 60 * 1000;
const MAX_DELIVERY_ATTEMPTS = 3;
const BACKOFF_MS = [1 * 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000];
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const CRON_INTERVAL_MS = 5 * 60 * 1000;
const CRON_LOOKBACK_MS = 60 * 60 * 1000;
const LOOKBACK_WARN_THRESHOLD_MS = Math.floor(CRON_LOOKBACK_MS * 0.75); // 45 min

function getNow(options) {
  return typeof options?.now === "function" ? options.now() : Date.now();
}

function getMaxAssetsPerRun(env) {
  const n = Number(env?.MAX_ASSETS_PER_RUN);
  return Number.isInteger(n) && n > 0 ? n : 10;
}

function getMaxQuoteAgeMs(market, env) {
  const defaults = { crypto: 300, stock: 300, b3: 1500 };
  const envKeys = {
    crypto: "QUOTE_MAX_AGE_CRYPTO_SEC",
    stock: "QUOTE_MAX_AGE_STOCK_SEC",
    b3: "QUOTE_MAX_AGE_B3_SEC",
  };
  const raw = Number(env?.[envKeys[market]]);
  const sec = Number.isFinite(raw) && raw > 0 ? raw : defaults[market] || 300;
  return sec * 1000;
}

function getBackoffMs(attempts) {
  const idx = Math.max(0, Math.min(BACKOFF_MS.length - 1, Number(attempts) - 1));
  return BACKOFF_MS[idx];
}

/**
 * Avalia se o alerta foi atingido respeitando estritamente armed_at.
 * Candles com abertura anterior a armed_at NAO usam high/low.
 * Nao filtra por prevCheckedAt para nao perder pavios ocorridos durante
 * janelas de indisponibilidade ou stale_quote do provedor.
 */
export function evaluateAlertTrigger(alert, quote) {
  const target = alert.target_price_scaled;
  const direction = alert.direction;
  const current = quote.priceScaled;
  const armedAt = Number(alert.armed_at);

  const isHit = (price) => {
    if (!Number.isFinite(price) || price <= 0) return false;
    return direction === "ABOVE" ? price >= target : price <= target;
  };

  const quoteAt = Number(quote?.quoteAt);
  if (Number.isFinite(quoteAt) && quoteAt >= armedAt && isHit(current)) {
    return { triggered: true, triggerPriceScaled: current };
  }

  const candles = Array.isArray(quote.candles) ? quote.candles : [];
  for (const candle of candles) {
    if (!candle || !Number.isFinite(candle.openTime)) continue;
    // Regra estrita: apenas candles abertos a partir de armed_at usam high/low
    if (candle.openTime >= armedAt) {
      const candidate = direction === "ABOVE" ? candle.highScaled : candle.lowScaled;
      if (isHit(candidate)) {
        return { triggered: true, triggerPriceScaled: candidate };
      }
    }
  }

  return { triggered: false, triggerPriceScaled: null };
}

async function recoverExpiredLeases(env, now) {
  const expired = await env.DB.prepare(
    `SELECT pa.id, pa.delivery_attempts, tl.status AS link_status
     FROM price_alerts pa
     LEFT JOIN telegram_links tl ON tl.user_id = pa.user_id
     WHERE pa.status = 'sending' AND pa.lease_expires_at IS NOT NULL AND pa.lease_expires_at < ?`
  )
    .bind(now)
    .all();

  for (const row of expired?.results || []) {
    if (row.link_status !== "active") {
      await env.DB.prepare(
        `UPDATE price_alerts
         SET status = 'paused_no_telegram',
             lease_expires_at = NULL,
             next_attempt_at = NULL,
             updated_at = ?
         WHERE id = ? AND status = 'sending'`
      )
        .bind(now, row.id)
        .run();
      continue;
    }
    if (Number(row.delivery_attempts || 0) >= MAX_DELIVERY_ATTEMPTS) {
      await env.DB.prepare(
        `UPDATE price_alerts
         SET status = 'failed',
             lease_expires_at = NULL,
             last_error = 'lease_expired_max_attempts',
             updated_at = ?
         WHERE id = ? AND status = 'sending'`
      )
        .bind(now, row.id)
        .run();
    } else {
      const nextAttempt = now + getBackoffMs(row.delivery_attempts || 1);
      await env.DB.prepare(
        `UPDATE price_alerts
         SET status = 'active',
             lease_expires_at = NULL,
             next_attempt_at = ?,
             last_error = 'lease_expired_retry',
             updated_at = ?
         WHERE id = ? AND status = 'sending'`
      )
        .bind(nextAttempt, now, row.id)
        .run();
    }
  }
}

async function upsertAssetMonitorState(env, state) {
  await env.DB.prepare(
    `INSERT INTO asset_monitor_state (
      market, provider_symbol, last_checked_at,
      last_quote_price_scaled, last_quote_at, last_provider,
      last_error, consecutive_errors
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(market, provider_symbol) DO UPDATE SET
      last_checked_at = excluded.last_checked_at,
      last_quote_price_scaled = COALESCE(excluded.last_quote_price_scaled, asset_monitor_state.last_quote_price_scaled),
      last_quote_at = COALESCE(excluded.last_quote_at, asset_monitor_state.last_quote_at),
      last_provider = COALESCE(excluded.last_provider, asset_monitor_state.last_provider),
      last_error = excluded.last_error,
      consecutive_errors = CASE
        WHEN excluded.last_error IS NULL THEN 0
        ELSE asset_monitor_state.consecutive_errors + 1
      END`
  )
    .bind(
      state.market,
      state.providerSymbol,
      state.lastCheckedAt,
      state.lastQuotePriceScaled ?? null,
      state.lastQuoteAt ?? null,
      state.lastProvider ?? null,
      state.lastError ?? null,
      state.lastError ? 1 : 0
    )
    .run();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatMarketLabel(market) {
  const m = String(market || "").toLowerCase();
  if (m === "crypto") return "Cripto";
  if (m === "stock") return "EUA";
  if (m === "b3") return "B3";
  return String(market || "").toUpperCase();
}

function buildAlertMessage(alert, triggerPriceScaled) {
  const isAbove = String(alert.direction || "").toUpperCase() === "ABOVE";
  const emoji = isAbove ? "🟢" : "🔴";
  const dirLabel = isAbove ? "acima de" : "abaixo de";
  const targetStr = formatPriceByMarket(alert.target_price_scaled, alert.market);
  const currentStr = formatPriceByMarket(triggerPriceScaled, alert.market);
  const marketLabel = formatMarketLabel(alert.market);
  return (
    `${emoji} <b>${escapeHtml(alert.ticker)}</b> · <code>${escapeHtml(currentStr)}</code> <i>(${escapeHtml(marketLabel)})</i>\n` +
    `Alvo: ${dirLabel} <code>${escapeHtml(targetStr)}</code>`
  );
}

async function deliverClaimedAlert(env, claimed, chatId, triggerPriceScaled, quoteAt, options, logger) {
  const now = getNow(options);
  const text = buildAlertMessage(claimed, triggerPriceScaled);

  let sendRes;
  try {
    sendRes = await sendTelegramMessage(env, chatId, text, {
      ...options,
      parseMode: "HTML",
    });
  } catch (err) {
    logger.warn("cron_telegram_send_exception", { alertId: claimed.id, err });
    sendRes = { ok: false, status: 500, retryAfter: 0, errorMessage: String(err?.message || "timeout") };
  }

  if (sendRes?.ok) {
    await env.DB.prepare(
      `UPDATE price_alerts
       SET status = 'triggered',
           triggered_price_scaled = ?,
           triggered_quote_at = ?,
           triggered_at = ?,
           lease_expires_at = NULL,
           last_error = NULL,
           updated_at = ?
       WHERE id = ? AND status = 'sending'`
    )
      .bind(triggerPriceScaled, quoteAt, now, now, claimed.id)
      .run();
    return "sent";
  }

  if (sendRes?.status === 403) {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE telegram_links SET status = 'blocked', updated_at = ? WHERE user_id = ?"
      ).bind(now, claimed.user_id),
      env.DB.prepare(
        `UPDATE price_alerts
         SET status = 'paused_no_telegram', lease_expires_at = NULL, last_error = 'bot_blocked', updated_at = ?
         WHERE id = ?`
      ).bind(now, claimed.id),
      env.DB.prepare(
        `UPDATE price_alerts
         SET status = 'paused_no_telegram', updated_at = ?
         WHERE user_id = ? AND status = 'active' AND id != ?`
      ).bind(now, claimed.user_id, claimed.id),
    ]);
    return "failed";
  }

  if (sendRes?.status === 429) {
    const retrySec = Number(sendRes.retryAfter) > 0 ? Number(sendRes.retryAfter) : 60;
    const nextAttempt = now + retrySec * 1000;
    await env.DB.prepare(
      `UPDATE price_alerts
       SET status = 'active',
           lease_expires_at = NULL,
           delivery_attempts = CASE WHEN delivery_attempts > 0 THEN delivery_attempts - 1 ELSE 0 END,
           next_attempt_at = ?,
           last_error = 'telegram_rate_limited',
           updated_at = ?
       WHERE id = ? AND status = 'sending'`
    )
      .bind(nextAttempt, now, claimed.id)
      .run();
    return "retry";
  }

  const attempts = Number(claimed.delivery_attempts || 1);
  if (attempts >= MAX_DELIVERY_ATTEMPTS) {
    await env.DB.prepare(
      `UPDATE price_alerts
       SET status = 'failed',
           lease_expires_at = NULL,
           last_error = ?,
           updated_at = ?
       WHERE id = ? AND status = 'sending'`
    )
      .bind(`telegram_http_${sendRes?.status || 0}`, now, claimed.id)
      .run();
    return "failed";
  }

  const nextAttempt = now + getBackoffMs(attempts);
  await env.DB.prepare(
    `UPDATE price_alerts
     SET status = 'active',
         lease_expires_at = NULL,
         next_attempt_at = ?,
         last_error = ?,
         updated_at = ?
     WHERE id = ? AND status = 'sending'`
  )
    .bind(nextAttempt, `telegram_http_${sendRes?.status || 0}`, now, claimed.id)
    .run();
  return "retry";
}

export async function runCronCycle(env, options = {}) {
  const logger = createLogger(env);
  const now = getNow(options);

  if (String(env?.CRON_ENABLED || "") !== "true") {
    logger.info("cron_skipped", { reason: "env_disabled" });
    return { skipped: true, reason: "env_disabled" };
  }

  const cfg = await env.DB.prepare(
    "SELECT value FROM system_config WHERE key = 'cron_enabled'"
  ).first();
  if (!cfg || cfg.value !== "1") {
    logger.info("cron_skipped", { reason: "db_disabled" });
    return { skipped: true, reason: "db_disabled" };
  }

  const runId = crypto.randomUUID();
  let assetsChecked = 0;
  let distinctActiveAssets = 0;
  let estimatedRotationMs = 0;
  let maxCheckIntervalMs = 0;
  let maxCryptoCheckIntervalMs = 0;
  let slowestAsset = null;
  let slowestCryptoAsset = null;
  let alertsClaimed = 0;
  let alertsSent = 0;
  let alertsFailed = 0;
  let staleQuotes = 0;
  const errors = [];
  const providerCircuit = new Map();

  try {
    await recoverExpiredLeases(env, now);

    const checkMarket = options.isMarketOpen || isMarketOpen;
    const openMarkets = ["crypto", "stock", "b3"].filter((m) =>
      checkMarket(m, now)
    );

    if (openMarkets.length > 0) {
      const placeholders = openMarkets.map(() => "?").join(", ");
      const maxAssets = getMaxAssetsPerRun(env);

      const countRow = await env.DB.prepare(
        `SELECT COUNT(DISTINCT pa.market || ':' || pa.provider_symbol) AS total_assets
         FROM price_alerts pa
         INNER JOIN telegram_links tl ON tl.user_id = pa.user_id AND tl.status = 'active'
         WHERE pa.status = 'active'
           AND (pa.next_attempt_at IS NULL OR pa.next_attempt_at <= ?)
           AND pa.market IN (${placeholders})`
      )
        .bind(now, ...openMarkets)
        .first();
      distinctActiveAssets = Number(countRow?.total_assets || 0);
      estimatedRotationMs =
        distinctActiveAssets > 0
          ? Math.ceil(distinctActiveAssets / maxAssets) * CRON_INTERVAL_MS
          : 0;

      const assetsRes = await env.DB.prepare(
        `SELECT DISTINCT pa.market, pa.provider_symbol, COALESCE(ams.last_checked_at, 0) AS prev_checked_at
         FROM price_alerts pa
         INNER JOIN telegram_links tl ON tl.user_id = pa.user_id AND tl.status = 'active'
         LEFT JOIN asset_monitor_state ams
           ON ams.market = pa.market AND ams.provider_symbol = pa.provider_symbol
         WHERE pa.status = 'active'
           AND (pa.next_attempt_at IS NULL OR pa.next_attempt_at <= ?)
           AND pa.market IN (${placeholders})
         ORDER BY COALESCE(ams.last_checked_at, 0) ASC
         LIMIT ?`
      )
        .bind(now, ...openMarkets, maxAssets)
        .all();

      const assets = assetsRes?.results || [];
      for (const asset of assets) {
        assetsChecked += 1;
        const prevChecked = Number(asset.prev_checked_at || 0);
        if (prevChecked > 0 && now >= prevChecked) {
          const intervalMs = now - prevChecked;
          if (intervalMs > maxCheckIntervalMs) {
            maxCheckIntervalMs = intervalMs;
            slowestAsset = `${asset.market}:${asset.provider_symbol}`;
          }
          if (asset.market === "crypto" && intervalMs > maxCryptoCheckIntervalMs) {
            maxCryptoCheckIntervalMs = intervalMs;
            slowestCryptoAsset = `${asset.market}:${asset.provider_symbol}`;
          }
        }
        let quote;
        try {
          quote = await fetchAssetQuote(asset.market, asset.provider_symbol, env, {
            ...options,
            includeCandles: true,
            providerCircuit,
          });
        } catch (err) {
          errors.push(`${asset.provider_symbol}:quote_error`);
          await upsertAssetMonitorState(env, {
            market: asset.market,
            providerSymbol: asset.provider_symbol,
            lastCheckedAt: now,
            lastError: String(err?.message || "quote_error").slice(0, 120),
          });
          continue;
        }

        const maxAgeMs = getMaxQuoteAgeMs(asset.market, env);
        const quoteAgeMs = now - Number(quote?.quoteAt || 0);
        if (
          !Number.isFinite(quote?.quoteAt) ||
          quote.quoteAt <= 0 ||
          quoteAgeMs > maxAgeMs
        ) {
          staleQuotes += 1;
          await upsertAssetMonitorState(env, {
            market: asset.market,
            providerSymbol: asset.provider_symbol,
            lastCheckedAt: now,
            lastQuotePriceScaled: quote?.priceScaled ?? null,
            lastQuoteAt: quote?.quoteAt ?? null,
            lastProvider: quote?.provider ?? null,
            lastError: "stale_quote",
          });
          continue;
        }

        await upsertAssetMonitorState(env, {
          market: asset.market,
          providerSymbol: asset.provider_symbol,
          lastCheckedAt: now,
          lastQuotePriceScaled: quote.priceScaled,
          lastQuoteAt: quote.quoteAt,
          lastProvider: quote.provider,
          lastError: null,
        });

        const candidateAlerts = await env.DB.prepare(
          `SELECT pa.*, tl.telegram_chat_id
           FROM price_alerts pa
           INNER JOIN telegram_links tl ON tl.user_id = pa.user_id AND tl.status = 'active'
           WHERE pa.status = 'active'
             AND pa.market = ?
             AND pa.provider_symbol = ?
             AND (pa.next_attempt_at IS NULL OR pa.next_attempt_at <= ?)`
        )
          .bind(asset.market, asset.provider_symbol, now)
          .all();

        for (const alert of candidateAlerts?.results || []) {
          const evalRes = evaluateAlertTrigger(alert, quote);
          if (!evalRes.triggered) continue;

          const claimRes = await env.DB.prepare(
            `UPDATE price_alerts
             SET status = 'sending',
                 lease_expires_at = ?,
                 delivery_attempts = delivery_attempts + 1,
                 updated_at = ?
             WHERE id = ? AND status = 'active'
             RETURNING *`
          )
            .bind(now + LEASE_DURATION_MS, now, alert.id)
            .run();

          const claimed = claimRes?.results?.[0];
          if (!claimed) continue;

          alertsClaimed += 1;
          const outcome = await deliverClaimedAlert(
            env,
            claimed,
            alert.telegram_chat_id,
            evalRes.triggerPriceScaled,
            quote.quoteAt,
            options,
            logger
          );
          if (outcome === "sent") alertsSent += 1;
          if (outcome === "failed") alertsFailed += 1;
        }
      }
    }

    const finishedAt = getNow(options);
    const cutoff = finishedAt - RETENTION_MS;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO cron_runs (
          id, started_at, finished_at, assets_checked, alerts_claimed, alerts_sent, alerts_failed, stale_quotes, error_summary
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        runId,
        now,
        finishedAt,
        assetsChecked,
        alertsClaimed,
        alertsSent,
        alertsFailed,
        staleQuotes,
        errors.length ? errors.join("; ").slice(0, 500) : null
      ),
      env.DB.prepare("DELETE FROM cron_runs WHERE started_at < ?").bind(cutoff),
      env.DB.prepare(
        "DELETE FROM telegram_processed_updates WHERE processed_at < ?"
      ).bind(cutoff),
      env.DB.prepare(
        "DELETE FROM telegram_link_tokens WHERE expires_at < ? OR used_at IS NOT NULL"
      ).bind(finishedAt),
    ]);

    const effectiveRotationLagMs = Math.max(
      maxCryptoCheckIntervalMs,
      estimatedRotationMs
    );
    if (effectiveRotationLagMs >= LOOKBACK_WARN_THRESHOLD_MS) {
      logger.warn("cron_rotation_lookback_warning", {
        runId,
        distinctActiveAssets,
        assetsChecked,
        estimatedRotationMs,
        maxCryptoCheckIntervalMs,
        maxCheckIntervalMs,
        lookbackMs: CRON_LOOKBACK_MS,
        utilizationPct: Math.round((effectiveRotationLagMs / CRON_LOOKBACK_MS) * 100),
        slowestCryptoAsset,
        slowestAsset,
      });
    }

    const trippedProviders = Array.from(providerCircuit.entries()).map(
      ([provider, reason]) => `${provider}:${reason}`
    );

    logger.info("cron_completed", {
      runId,
      assetsChecked,
      distinctActiveAssets,
      estimatedRotationMs,
      maxCheckIntervalMs,
      maxCryptoCheckIntervalMs,
      alertsClaimed,
      alertsSent,
      alertsFailed,
      staleQuotes,
      trippedProviders,
    });

    return {
      skipped: false,
      runId,
      assetsChecked,
      distinctActiveAssets,
      estimatedRotationMs,
      maxCheckIntervalMs,
      maxCryptoCheckIntervalMs,
      alertsClaimed,
      alertsSent,
      alertsFailed,
      staleQuotes,
      trippedProviders,
    };
  } catch (err) {
    const finishedAt = getNow(options);
    const fatalMsg = `fatal: ${String(err?.message || err).slice(0, 300)}`;
    const fatalSummary = (errors.length ? `${errors.join("; ")}; ${fatalMsg}` : fatalMsg).slice(0, 500);
    try {
      await env.DB.prepare(
        `INSERT INTO cron_runs (
          id, started_at, finished_at, assets_checked, alerts_claimed, alerts_sent, alerts_failed, stale_quotes, error_summary
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          runId,
          now,
          finishedAt,
          assetsChecked,
          alertsClaimed,
          alertsSent,
          alertsFailed,
          staleQuotes,
          fatalSummary
        )
        .run();
    } catch (recordErr) {
      logger.error("cron_fatal_record_failed", { runId, err: recordErr });
    }
    logger.error("cron_fatal_error", { runId, err });
    throw err;
  }
}
