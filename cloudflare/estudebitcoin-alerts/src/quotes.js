import { parsePriceToScaled } from "./domain.js";
import { createLogger } from "./logger.js";

const QUOTE_TIMEOUT_MS = 8000;

async function fetchJsonWithTimeout(fetchFn, url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), QUOTE_TIMEOUT_MS);
  try {
    let response;
    try {
      response = await fetchFn(url, { ...init, signal: controller.signal });
    } catch (fetchErr) {
      if (fetchErr && typeof fetchErr === "object") {
        fetchErr.isNetworkOrTimeout = true;
      }
      throw fetchErr;
    }
    if (!response.ok) {
      const err = new Error(`HTTP ${response.status}`);
      err.httpStatus = response.status;
      throw err;
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function classifyCircuitFailure(err) {
  if (err?.isNetworkOrTimeout || err?.name === "AbortError") {
    return "timeout_or_network";
  }
  const status = Number(err?.httpStatus || 0);
  if (status === 429) return "http_429";
  if (status >= 500 && status <= 599) return `http_${status}`;
  return null;
}

function parseTimestampMs(raw, fallback) {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      return num < 1e12 ? num * 1000 : num;
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

function mapSpotKlines(rawKlines) {
  if (!Array.isArray(rawKlines)) return [];
  const candles = [];
  for (const k of rawKlines) {
    if (!Array.isArray(k) || k.length < 7) continue;
    const openTime = Number(k[0]);
    const closeTime = Number(k[6]);
    const openScaled = parsePriceToScaled(k[1], { allowThousandsDot: false });
    const highScaled = parsePriceToScaled(k[2], { allowThousandsDot: false });
    const lowScaled = parsePriceToScaled(k[3], { allowThousandsDot: false });
    const closeScaled = parsePriceToScaled(k[4], { allowThousandsDot: false });
    if (
      !Number.isFinite(openTime) ||
      !Number.isFinite(closeTime) ||
      !openScaled ||
      !highScaled ||
      !lowScaled ||
      !closeScaled
    ) {
      continue;
    }
    candles.push({
      openTime,
      closeTime,
      openScaled,
      highScaled,
      lowScaled,
      closeScaled,
    });
  }
  return candles;
}

function mapServiceCandles(rawCandles) {
  if (!Array.isArray(rawCandles)) return [];
  const candles = [];
  for (const c of rawCandles) {
    if (!c || typeof c !== "object") continue;
    const openTime = parseTimestampMs(c.time, 0);
    const openScaled = parsePriceToScaled(c.open, { allowThousandsDot: false });
    const highScaled = parsePriceToScaled(c.high, { allowThousandsDot: false });
    const lowScaled = parsePriceToScaled(c.low, { allowThousandsDot: false });
    const closeScaled = parsePriceToScaled(c.close, { allowThousandsDot: false });
    if (!openTime || !openScaled || !highScaled || !lowScaled || !closeScaled) {
      continue;
    }
    candles.push({
      openTime,
      openScaled,
      highScaled,
      lowScaled,
      closeScaled,
    });
  }
  return candles;
}

async function fetchSpotExchangeQuote({
  provider,
  tickerUrl,
  klinesUrl,
  providerSymbol,
  options,
}) {
  const fetchFn = options.fetch || fetch;
  const now = typeof options.now === "function" ? options.now() : Date.now();
  const tickerData = await fetchJsonWithTimeout(fetchFn, tickerUrl);
  const priceScaled = parsePriceToScaled(tickerData?.price, { allowThousandsDot: false });
  if (!priceScaled) {
    throw new Error(`Cotacao cripto invalida para ${providerSymbol} (${provider}).`);
  }

  let candles = [];
  const quoteAt = now;
  let lastCandleCloseAt = null;

  if (options.includeCandles && klinesUrl) {
    const klinesData = await fetchJsonWithTimeout(fetchFn, klinesUrl);
    candles = mapSpotKlines(klinesData);
    if (candles.length > 0) {
      const last = candles[candles.length - 1];
      lastCandleCloseAt = last.closeTime || last.openTime || null;
    }
  }

  return {
    priceScaled,
    quoteAt,
    lastCandleCloseAt,
    provider,
    candles,
  };
}

async function fetchOkxQuote(providerSymbol, options) {
  const fetchFn = options.fetch || fetch;
  const now = typeof options.now === "function" ? options.now() : Date.now();
  const instId = providerSymbol.endsWith("USDT")
    ? `${providerSymbol.slice(0, -4)}-USDT`
    : providerSymbol;
  const url = `https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(
    instId
  )}`;
  const payload = await fetchJsonWithTimeout(fetchFn, url);
  const item = Array.isArray(payload?.data) ? payload.data[0] : null;
  const priceScaled = parsePriceToScaled(item?.last, { allowThousandsDot: false });
  if (!priceScaled) {
    throw new Error(`Cotacao cripto invalida para ${providerSymbol} (okx).`);
  }
  const quoteAt = parseTimestampMs(item?.ts, now);
  return {
    priceScaled,
    quoteAt,
    provider: "okx",
    candles: [],
  };
}

async function fetchCryptoQuote(providerSymbol, env, options) {
  const logger = createLogger(env);
  const encoded = encodeURIComponent(providerSymbol);
  const circuit = options?.providerCircuit instanceof Map ? options.providerCircuit : null;

  const providers = [
    {
      name: "mexc",
      run: () =>
        fetchSpotExchangeQuote({
          provider: "mexc",
          tickerUrl: `https://api.mexc.com/api/v3/ticker/price?symbol=${encoded}`,
          klinesUrl: `https://api.mexc.com/api/v3/klines?symbol=${encoded}&interval=1m&limit=60`,
          providerSymbol,
          options,
        }),
    },
    {
      name: "binance_vision",
      run: () =>
        fetchSpotExchangeQuote({
          provider: "binance_vision",
          tickerUrl: `https://data-api.binance.vision/api/v3/ticker/price?symbol=${encoded}`,
          klinesUrl: `https://data-api.binance.vision/api/v3/klines?symbol=${encoded}&interval=1m&limit=60`,
          providerSymbol,
          options,
        }),
    },
    {
      name: "okx",
      run: () => fetchOkxQuote(providerSymbol, options),
    },
  ];

  let lastErr = null;
  for (const p of providers) {
    if (circuit && circuit.has(p.name)) {
      continue;
    }
    try {
      return await p.run();
    } catch (err) {
      lastErr = err;
      const tripReason = classifyCircuitFailure(err);
      if (circuit && tripReason) {
        circuit.set(p.name, tripReason);
      }
      logger.warn("crypto_quote_provider_failed", {
        provider: p.name,
        providerSymbol,
        status: err?.httpStatus ?? null,
        circuitTripped: Boolean(circuit && tripReason),
        reason: String(err?.message || "unknown_error").slice(0, 140),
      });
    }
  }

  throw lastErr || new Error(`Cotacao cripto indisponivel para ${providerSymbol}.`);
}

async function fetchTraditionalQuote(providerSymbol, env, options) {
  const circuit = options?.providerCircuit instanceof Map ? options.providerCircuit : null;
  if (circuit && circuit.has("bitcoiniciantes-ia")) {
    throw new Error(
      `Provedor bitcoiniciantes-ia suspenso no ciclo (${circuit.get("bitcoiniciantes-ia")}).`
    );
  }
  const service = env?.QUOTES_SERVICE;
  if (!service || typeof service.fetch !== "function") {
    throw new Error("Service Binding QUOTES_SERVICE indisponivel.");
  }

  const now = typeof options.now === "function" ? options.now() : Date.now();
  const quoteReq = new Request(
    `https://bitcoiniciantes-ia.internal/api/quotes?assets=${encodeURIComponent(
      providerSymbol
    )}`
  );
  let quoteData;
  try {
    quoteData = await fetchJsonWithTimeout(
      (u, init) => service.fetch(u instanceof Request ? u : new Request(u, init)),
      quoteReq
    );
  } catch (err) {
    const tripReason = classifyCircuitFailure(err);
    if (circuit && tripReason) circuit.set("bitcoiniciantes-ia", tripReason);
    throw err;
  }

  const quotes = Array.isArray(quoteData?.quotes) ? quoteData.quotes : [];
  const match = quotes.find(
    (item) => String(item?.symbol || "").toUpperCase() === providerSymbol.toUpperCase()
  );
  const priceScaled = parsePriceToScaled(match?.price, { allowThousandsDot: false });
  if (!priceScaled) {
    throw new Error(`Cotacao indisponivel para ${providerSymbol}.`);
  }

  const quoteAt = parseTimestampMs(
    match?.marketTimestamp || quoteData?.updatedAt,
    now
  );

  let candles = [];
  if (options.includeCandles) {
    const candlesReq = new Request(
      `https://bitcoiniciantes-ia.internal/api/candles?asset=${encodeURIComponent(
        providerSymbol
      )}&period=15M`
    );
    let candlesData;
    try {
      candlesData = await fetchJsonWithTimeout(
        (u, init) => service.fetch(u instanceof Request ? u : new Request(u, init)),
        candlesReq
      );
    } catch (err) {
      const tripReason = classifyCircuitFailure(err);
      if (circuit && tripReason) circuit.set("bitcoiniciantes-ia", tripReason);
      throw err;
    }
    candles = mapServiceCandles(candlesData?.candles);
  }

  return {
    priceScaled,
    quoteAt,
    provider: "bitcoiniciantes-ia",
    candles,
  };
}

/**
 * Busca cotacao atual (e opcionalmente candles) no provedor adequado ao mercado.
 * Na criacao/edicao manual nao rejeita fechamento fora do pregao.
 */
export async function fetchAssetQuote(market, providerSymbol, env, options = {}) {
  if (typeof options.quoteFetcher === "function") {
    return options.quoteFetcher({
      market,
      providerSymbol,
      includeCandles: Boolean(options.includeCandles),
    });
  }

  if (market === "crypto") {
    return fetchCryptoQuote(providerSymbol, env, options);
  }

  if (market === "b3" || market === "stock") {
    return fetchTraditionalQuote(providerSymbol, env, options);
  }

  throw new Error(`Mercado nao suportado: ${market}`);
}
