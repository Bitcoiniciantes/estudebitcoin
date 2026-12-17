import { parsePriceToScaled } from "./domain.js";

const QUOTE_TIMEOUT_MS = 8000;

async function fetchJsonWithTimeout(fetchFn, url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), QUOTE_TIMEOUT_MS);
  try {
    const response = await fetchFn(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function parseTimestampMs(raw, fallback) {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

function mapBinanceKlines(rawKlines) {
  if (!Array.isArray(rawKlines)) return [];
  const candles = [];
  for (const k of rawKlines) {
    if (!Array.isArray(k) || k.length < 7) continue;
    const openTime = Number(k[0]);
    const closeTime = Number(k[6]);
    const openScaled = parsePriceToScaled(k[1]);
    const highScaled = parsePriceToScaled(k[2]);
    const lowScaled = parsePriceToScaled(k[3]);
    const closeScaled = parsePriceToScaled(k[4]);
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
    const openScaled = parsePriceToScaled(c.open);
    const highScaled = parsePriceToScaled(c.high);
    const lowScaled = parsePriceToScaled(c.low);
    const closeScaled = parsePriceToScaled(c.close);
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

async function fetchCryptoQuote(providerSymbol, options) {
  const fetchFn = options.fetch || fetch;
  const now = typeof options.now === "function" ? options.now() : Date.now();
  const tickerUrl = `https://data-api.binance.vision/api/v3/ticker/price?symbol=${encodeURIComponent(
    providerSymbol
  )}`;

  const tickerData = await fetchJsonWithTimeout(fetchFn, tickerUrl);
  const priceScaled = parsePriceToScaled(tickerData?.price);
  if (!priceScaled) {
    throw new Error(`Cotacao cripto invalida para ${providerSymbol}.`);
  }

  let candles = [];
  let quoteAt = now;

  if (options.includeCandles) {
    const klinesUrl = `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(
      providerSymbol
    )}&interval=1m&limit=10`;
    const klinesData = await fetchJsonWithTimeout(fetchFn, klinesUrl);
    candles = mapBinanceKlines(klinesData);
    if (candles.length > 0) {
      const last = candles[candles.length - 1];
      quoteAt = Math.min(now, last.closeTime || last.openTime || now);
    }
  }

  return {
    priceScaled,
    quoteAt,
    provider: "binance_vision",
    candles,
  };
}

async function fetchTraditionalQuote(providerSymbol, env, options) {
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
  const quoteData = await fetchJsonWithTimeout(
    (u, init) => service.fetch(u instanceof Request ? u : new Request(u, init)),
    quoteReq
  );

  const quotes = Array.isArray(quoteData?.quotes) ? quoteData.quotes : [];
  const match = quotes.find(
    (item) => String(item?.symbol || "").toUpperCase() === providerSymbol.toUpperCase()
  );
  const priceScaled = parsePriceToScaled(match?.price);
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
    const candlesData = await fetchJsonWithTimeout(
      (u, init) => service.fetch(u instanceof Request ? u : new Request(u, init)),
      candlesReq
    );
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
    return fetchCryptoQuote(providerSymbol, options);
  }

  if (market === "b3" || market === "stock") {
    return fetchTraditionalQuote(providerSymbol, env, options);
  }

  throw new Error(`Mercado nao suportado: ${market}`);
}
