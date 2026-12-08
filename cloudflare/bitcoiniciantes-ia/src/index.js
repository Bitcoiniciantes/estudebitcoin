import { createRemoteJWKSet, jwtVerify } from "jose";
const GEMINI_MODEL = "gemini-3.5-flash-lite";
const GROQ_MODEL = "llama-3.3-70b-versatile";
const AI_PROVIDER_TIMEOUT_MS = 10000;
const SCENARIOS = new Set(["ALTA", "BAIXA", "NEUTRO", "RISCO ELEVADO"]);

function corsHeaders(request) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
  };
  return headers;
}

function json(request, body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders(request) });
}

const PUBLIC_MARKERS_SCHEMA_VERSION = 2;
const PUBLIC_MARKERS_MAX_DRAWINGS = 100;
const PUBLIC_MARKERS_MAX_BODY_BYTES = 64 * 1024;

function publicMarkerKey(url) {
  const asset = url.searchParams.get("asset") || "";
  if (!/^[a-zA-Z0-9:_.=^-]{3,120}$/.test(asset)) return null;
  return `public-markers:${asset}`;
}

function isValidDrawingPrice(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value < 1e15;
}

function isValidDrawingTime(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function validateV2Drawing(item, index) {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return { error: `Desenho invalido no indice ${index}: objeto esperado.` };
  }
  let id;
  if (item.id !== undefined) {
    if (typeof item.id !== "string" || item.id.trim().length === 0 || item.id.length > 120) {
      return { error: `Desenho invalido no indice ${index}: id invalido.` };
    }
    id = item.id.trim();
  }
  let color;
  if (item.color !== undefined) {
    if (typeof item.color !== "string" || item.color.trim().length === 0 || item.color.length > 32) {
      return { error: `Desenho invalido no indice ${index}: color invalida.` };
    }
    color = item.color.trim();
  }
  if (item.type === "hline") {
    if (!isValidDrawingPrice(item.price)) {
      return { error: `Desenho invalido no indice ${index}: price de hline invalido.` };
    }
    const normalized = { type: "hline", price: item.price };
    if (id !== undefined) normalized.id = id;
    if (color !== undefined) normalized.color = color;
    return { drawing: normalized };
  }
  if (item.type === "ray") {
    if (
      !isValidDrawingTime(item.t1) ||
      !isValidDrawingPrice(item.p1) ||
      !isValidDrawingTime(item.t2) ||
      !isValidDrawingPrice(item.p2) ||
      item.t1 === item.t2
    ) {
      return { error: `Desenho invalido no indice ${index}: ancoras (t1, p1, t2, p2) de ray invalidas.` };
    }
    const normalized = { type: "ray", t1: item.t1, p1: item.p1, t2: item.t2, p2: item.p2 };
    if (id !== undefined) normalized.id = id;
    if (color !== undefined) normalized.color = color;
    return { drawing: normalized };
  }
  return { error: `Desenho invalido no indice ${index}: tipo desconhecido.` };
}

export function validateV2DrawingsPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { status: 400, error: "Payload JSON deve ser um objeto." };
  }
  if (body.schemaVersion !== PUBLIC_MARKERS_SCHEMA_VERSION) {
    return { status: 400, error: "schemaVersion invalido; esperado 2." };
  }
  if (!Array.isArray(body.drawings)) {
    return { status: 400, error: "Campo drawings deve ser um array." };
  }
  if (body.drawings.length > PUBLIC_MARKERS_MAX_DRAWINGS) {
    return { status: 413, error: `Limite maximo de ${PUBLIC_MARKERS_MAX_DRAWINGS} desenhos excedido.` };
  }
  const drawings = [];
  for (let i = 0; i < body.drawings.length; i += 1) {
    const result = validateV2Drawing(body.drawings[i], i);
    if (result.error) return { status: 422, error: result.error };
    drawings.push(result.drawing);
  }
  return { drawings };
}

function emptyV2MarkersResponse() {
  return {
    schemaVersion: PUBLIC_MARKERS_SCHEMA_VERSION,
    rev: 0,
    updatedAt: null,
    drawings: [],
  };
}

function readStoredV2Markers(stored) {
  if (!stored || typeof stored !== "object" || stored.schemaVersion !== PUBLIC_MARKERS_SCHEMA_VERSION || !Array.isArray(stored.drawings)) {
    return emptyV2MarkersResponse();
  }
  const validated = validateV2DrawingsPayload({ schemaVersion: stored.schemaVersion, drawings: stored.drawings });
  if (validated.error) return emptyV2MarkersResponse();
  const rev = Number.isInteger(stored.rev) && stored.rev >= 0 ? stored.rev : 0;
  const updatedAt = typeof stored.updatedAt === "string"
    ? stored.updatedAt
    : (Number.isFinite(stored.updatedAt) && stored.updatedAt > 0 ? new Date(stored.updatedAt).toISOString() : null);
  return {
    schemaVersion: PUBLIC_MARKERS_SCHEMA_VERSION,
    rev,
    updatedAt,
    drawings: validated.drawings,
  };
}

export async function publicMarkers(request, url, env) {
  const key = publicMarkerKey(url);
  if (!key) return json(request, { error: "Ativo invalido." }, 400);
  if (!env.PUBLIC_MARKERS) return json(request, { error: "Marcacoes indisponiveis." }, 503);

  if (request.method === "GET") {
    const stored = await env.PUBLIC_MARKERS.get(key, "json");
    return json(request, readStoredV2Markers(stored), 200);
  }

  if (request.method !== "POST") return json(request, { error: "Metodo nao permitido." }, 405);
  let rawBody;
  try {
    rawBody = await request.text();
  } catch {
    return json(request, { error: "Falha ao ler o corpo da requisicao." }, 400);
  }
  if (new TextEncoder().encode(rawBody).byteLength > PUBLIC_MARKERS_MAX_BODY_BYTES) {
    return json(request, { error: "Payload muito grande." }, 413);
  }
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return json(request, { error: "Envie um JSON valido." }, 400);
  }
  const validated = validateV2DrawingsPayload(body);
  if (validated.error) {
    return json(request, { error: validated.error }, validated.status);
  }
  const existing = await env.PUBLIC_MARKERS.get(key, "json");
  const prevRev = existing && existing.schemaVersion === PUBLIC_MARKERS_SCHEMA_VERSION && Number.isInteger(existing.rev) && existing.rev >= 0
    ? existing.rev
    : 0;
  const payload = {
    schemaVersion: PUBLIC_MARKERS_SCHEMA_VERSION,
    rev: prevRev + 1,
    updatedAt: new Date().toISOString(),
    drawings: validated.drawings,
  };
  await env.PUBLIC_MARKERS.put(key, JSON.stringify(payload), { expirationTtl: 60 * 60 * 24 * 180 });
  return json(request, payload, 200);
}
function publicPositionsKey(url) {
  const account = url.searchParams.get("account") || "";
  if (!/^[a-zA-Z0-9:_.=-]{3,120}$/.test(account)) return null;
  return "preditivo-positions:" + account;
}
function cleanPublicPositions(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).flatMap((position) => {
    const id = typeof position?.id === "string" ? position.id.slice(0, 120) : "";
    const asset = typeof position?.asset === "string" ? position.asset.trim().toUpperCase().slice(0, 32) : "";
    const side = position?.side === "LONG" || position?.side === "SHORT" ? position.side : "";
    const averagePrice = Number(position?.averagePrice);
    const quantity = Number(position?.quantity);
    if (!id || !/^[A-Za-z0-9._-]+$/.test(id) || !asset || !/^[A-Z0-9.-]+$/.test(asset) || !side || !Number.isFinite(averagePrice) || averagePrice <= 0 || averagePrice >= 1e15 || !Number.isFinite(quantity) || quantity <= 0 || quantity >= 1e15) return [];
    return [{ id, asset, side, averagePrice, quantity }];
  });
}
async function publicPositions(request, url, env) {
  const key = publicPositionsKey(url);
  if (!key) return json(request, { error: "Conta invalida." }, 400);
  if (!env.PUBLIC_MARKERS) return json(request, { error: "Posicoes indisponiveis." }, 503);
  if (request.method === "GET") {
    const stored = await env.PUBLIC_MARKERS.get(key, "json");
    return json(request, { positions: cleanPublicPositions(stored?.positions), updatedAt: Number(stored?.updatedAt) || 0 });
  }
  if (request.method !== "POST") return json(request, { error: "Metodo nao permitido." }, 405);
  let body;
  try { body = await request.json(); } catch { return json(request, { error: "Envie um JSON valido." }, 400); }
  const payload = { positions: cleanPublicPositions(body?.positions), updatedAt: Date.now() };
  await env.PUBLIC_MARKERS.put(key, JSON.stringify(payload), { expirationTtl: 60 * 60 * 24 * 365 });
  return json(request, payload);
}
function asText(value, maxLength = 1800) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function num(value, fractionDigits = 2) {
  return Number.isFinite(value)
    ? value.toLocaleString("pt-BR", { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits })
    : "não informado";
}

// ---------- Notícias (RSS Cointelegraph) ----------

function decodeXml(value) {
  return value.replace("<![CDATA[", "").replace("]]>", "").replaceAll("&amp;", "&").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").trim();
}
function rssTag(xml, tag) {
  const start = xml.indexOf("<" + tag);
  if (start < 0) return "";
  const open = xml.indexOf(">", start);
  const end = xml.indexOf("</" + tag + ">", open);
  return open < 0 || end < 0 ? "" : decodeXml(xml.slice(open + 1, end));
}

const NEWS_TAGS = { BTC: "bitcoin", ETH: "ethereum", SOL: "solana", LINK: "chainlink", AVAX: "avalanche", POL: "polygon", PAXG: "pax-gold" };
const NEWS_QUERIES = {
  BTC: "Bitcoin criptomoeda",
  ETH: "Ethereum criptomoeda",
  SOL: "Solana criptomoeda",
  LINK: "Chainlink criptomoeda",
  AVAX: "Avalanche AVAX criptomoeda",
  POL: "Polygon POL criptomoeda",
  PAXG: "ouro mercado",
  MSTR: "Strategy MSTR Bitcoin",
  QBTS: "D-Wave Quantum QBTS ações",
  QUBT: "Quantum Computing QUBT ações",
  BE: "Bloom Energy BE ações",
  MP: "MP Materials ações",
  GLW: "Corning GLW ações",
  SNDK: "SanDisk SNDK ações",
  RIO: "Rio Tinto RIO ações",
  BHP: "BHP Group ações",
  SPCX: "SPCX ações",
  NVDA: "Nvidia ações",
  AMD: "AMD ações",
  TSLA: "Tesla ações",
  GOOGL: "Google Alphabet ações",
  META: "Meta ações",
  AAPL: "Apple ações",
  PRATA: "prata mercado",
  COBRE: "cobre mercado",
  URANIO: "urânio mercado",
};

const BING_QUERIES = {
  BTC: "Bitcoin cryptocurrency price news",
  ETH: "Ethereum cryptocurrency price news",
  SOL: "Solana SOL price news",
  LINK: "Chainlink LINK price news",
  AVAX: "Avalanche AVAX price news",
  POL: "Polygon POL price news",
  PAXG: "gold price market news",
  MSTR: "Strategy MSTR MicroStrategy Bitcoin",
  QBTS: "D-Wave Quantum QBTS stock news",
  QUBT: "Quantum Computing QUBT stock news",
  BE: "Bloom Energy BE stock news",
  MP: "MP Materials stock news",
  GLW: "Corning GLW stock news",
  SNDK: "SanDisk SNDK stock news",
  RIO: "Rio Tinto RIO stock news",
  BHP: "BHP Group stock news",
  SPCX: "SPCX stock news",
  NVDA: "Nvidia stock news",
  AMD: "AMD Advanced Micro Devices stock",
  TSLA: "Tesla stock news",
  GOOGL: "Alphabet Google stock news",
  META: "Meta stock news",
  AAPL: "Apple stock news",
  PRATA: "silver price market news",
  COBRE: "copper price market news",
  URANIO: "uranium price market news",
};


const SEC_TICKERS = new Set([
  "MSTR", "NVDA", "AMD", "TSLA", "GOOGL", "META", "AAPL", "QBTS", "QUBT",
  "SNDK", "GLW", "BE", "MP", "RIO", "BHP", "SPCX",
]);
const SEC_FORMS = new Set(["8-K", "10-Q", "10-K", "20-F", "40-F", "6-K"]);
const SEC_USER_AGENT = "Bitcoiniciantes/1.0 (contato: joelhamad@yahoo.com.br)";
const SEC_TICKERS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
function parseRssItems(xml, defaultSource, limit = 60) {
  return xml.split("<item>").slice(1, limit + 1).map((raw) => {
    const item = raw.split("</item>")[0];
    const title = rssTag(item, "title");
    const url = rssTag(item, "link");
    const publishedAt = rssTag(item, "pubDate");
    const description = rssTag(item, "description");
    return {
      title,
      url,
      description,
      source: rssTag(item, "source") || defaultSource,
      publishedAt: publishedAt && !Number.isNaN(Date.parse(publishedAt)) ? new Date(publishedAt).toISOString() : null,
    };
  }).filter((item) => item.title && (item.url.startsWith("https://") || item.url.startsWith("http://")));
}

const NEWS_FETCH_TIMEOUT_MS = 8000;
const NEWS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

async function fetchWithTimeout(url, timeoutMs = NEWS_FETCH_TIMEOUT_MS, extraHeaders = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36", ...extraHeaders }, signal: controller.signal });
    if (!response.ok) throw new Error(`news-${response.status}`);
    return response;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRssItems(url, defaultSource, attempts = 1, timeoutMs = NEWS_FETCH_TIMEOUT_MS) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetchWithTimeout(url, timeoutMs);
      return parseRssItems(await response.text(), defaultSource);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("news-failed");
}

async function fetchSecTickerMap() {
  const cacheKey = "https://bitcoiniciantes-ia.workers.dev/_cache/sec/company-tickers";
  try {
    const cached = await caches.default.match(cacheKey);
    const cachedAt = Number(cached?.headers.get("X-Cached-At")) || 0;
    if (cached && Date.now() - cachedAt < SEC_TICKERS_CACHE_TTL_MS) return cached.json();
  } catch {}
  const response = await fetch("https://www.sec.gov/files/company_tickers.json", {
    headers: { "User-Agent": SEC_USER_AGENT, "Accept-Encoding": "gzip, deflate" },
  });
  if (!response.ok) throw new Error(`sec-tickers-${response.status}`);
  const payload = await response.json();
  try {
    await caches.default.put(cacheKey, new Response(JSON.stringify(payload), {
      headers: { "Content-Type": "application/json", "X-Cached-At": String(Date.now()) },
    }));
  } catch {}
  return payload;
}

async function fetchSecFilings(symbol) {
  if (!SEC_TICKERS.has(symbol)) return [];
  try {
    const tickers = await fetchSecTickerMap();
    const ticker = Object.values(tickers).find((item) => String(item?.ticker || "").toUpperCase() === symbol);
    if (!ticker?.cik_str) return [];
    const cik = String(ticker.cik_str).padStart(10, "0");
    const response = await fetch(`https://data.sec.gov/submissions/CIK${cik}.json`, {
      headers: { "User-Agent": SEC_USER_AGENT, "Accept-Encoding": "gzip, deflate" },
    });
    if (!response.ok) throw new Error(`sec-submissions-${response.status}`);
    const filings = (await response.json())?.filings?.recent || {};
    const cutoff = Date.now() - NEWS_MAX_AGE_MS;
    return (filings.form || []).flatMap((form, index) => {
      if (!SEC_FORMS.has(form)) return [];
      const date = filings.filingDate?.[index];
      const publishedAt = date && !Number.isNaN(Date.parse(date)) ? new Date(`${date}T12:00:00Z`).toISOString() : null;
      if (publishedAt && Date.parse(publishedAt) < cutoff) return [];
      const accession = String(filings.accessionNumber?.[index] || "").replaceAll("-", "");
      const document = String(filings.primaryDocument?.[index] || "");
      if (!accession || !document) return [];
      return [{
        title: `${form} protocolado por ${ticker.title || symbol}`,
        description: "Documento oficial registrado na SEC.",
        url: `https://www.sec.gov/Archives/edgar/data/${Number(ticker.cik_str)}/${accession}/${document}`,
        source: "SEC EDGAR",
        publishedAt,
      }];
    });
  } catch {
    return [];
  }
}
function newsQuery(asset) {
  const symbol = String(asset || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);
  if (!symbol) return "financial markets";
  return NEWS_QUERIES[symbol] || `${symbol} cryptocurrency market`;
}

const NEWS_PATTERNS = {
  BTC: /\b(?:bitcoin|btc)\b/i,
  ETH: /\b(?:ethereum|ether|eth)\b/i,
  SOL: /\b(?:solana|sol)\b/i,
  LINK: /\b(?:chainlink|link)\b/i,
  AVAX: /\b(?:avalanche|avax)\b/i,
  POL: /\b(?:polygon|pol)\b/i,
  PAXG: /\b(?:pax gold|paxg|gold|ouro)\b/i,
  MSTR: /\b(?:strategy|microstrategy|mstr)\b/i,
  QBTS: /\b(?:d-wave|d wave|qbts)\b/i,
  QUBT: /\b(?:quantum computing|qubt)\b/i,
  BE: /\b(?:bloom energy|\bbe\b)\b/i,
  MP: /\b(?:mp materials|mp)\b/i,
  GLW: /\b(?:corning|glw)\b/i,
  SNDK: /\b(?:sandisk|sndk)\b/i,
  RIO: /\b(?:rio tinto|\brio\b)\b/i,
  BHP: /\b(?:bhp)\b/i,
  SPCX: /\b(?:spcx)\b/i,
  NVDA: /\b(?:nvidia|nvda)\b/i,
  AMD: /\b(?:amd|advanced micro devices)\b/i,
  TSLA: /\b(?:tesla|tsla)\b/i,
  GOOGL: /\b(?:google|alphabet|googl)\b/i,
  META: /\b(?:meta|facebook)\b/i,
  AAPL: /\b(?:apple|aapl)\b/i,
  PRATA: /\b(?:silver|prata)\b/i,
  COBRE: /\b(?:copper|cobre)\b/i,
  URANIO: /\b(?:uranium|uranio|urânio)\b/i,
};
const LOW_QUALITY_NEWS = /\b(?:casino|price prediction|top sites|betting|gambling)\b/i;

const NICHE_SOURCES = {
  PAXG: [
    ["https://goldsilver.com/feed/", "GoldSilver.com"],
    ["https://investingnews.com/feed/", "Investing News Network"],
  ],
  PRATA: [
    ["https://silverdoctors.com/feed/", "Silver Doctors"],
    ["https://goldsilver.com/feed/", "GoldSilver.com"],
    ["https://investingnews.com/feed/", "Investing News Network"],
    ["https://www.mining.com/feed/", "Mining.com"],
  ],
  COBRE: [
    ["https://investingnews.com/feed/", "Investing News Network"],
    ["https://www.mining.com/feed/", "Mining.com"],
    ["https://www.nasdaq.com/feed/rssoutbound?category=Commodities", "Nasdaq Commodities"],
  ],
  URANIO: [
    ["https://www.world-nuclear-news.org/rss", "World Nuclear News"],
    ["https://investingnews.com/feed/", "Investing News Network"],
    ["https://www.mining.com/feed/", "Mining.com"],
  ],
};

function isRelevantNews(item, symbol) {
  if (LOW_QUALITY_NEWS.test(item.title)) return false;
  const pattern = NEWS_PATTERNS[symbol] || new RegExp(`\\b${symbol.replace(/[^A-Z0-9]/g, "")}\\b`, "i");
  return pattern.test(item.title) || (item.description && pattern.test(item.description.slice(0, 400)));
}

async function fetchAssetNewsItems(asset) {
  const symbol = String(asset || "").toUpperCase();
  const tag = NEWS_TAGS[symbol];
  const cutoff = Date.now() - NEWS_MAX_AGE_MS;
  const secItemsPromise = fetchSecFilings(symbol);

  const clean = (items) => {
    const seen = new Set();
    return items
      .filter((item) => isRelevantNews(item, symbol))
      .filter((item) => !item.publishedAt || Date.parse(item.publishedAt) >= cutoff)
      .filter((item) => {
        const key = item.title.toLowerCase().replace(/\s+-\s+[^-]+$/, "").replace(/\s+/g, " ").trim();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => (Date.parse(b.publishedAt || "") || 0) - (Date.parse(a.publishedAt || "") || 0));
  };

  const fulfilled = (results) => results.flatMap((result) => result.status === "fulfilled" ? result.value : []);
  const localRequests = [fetchRssItems("https://www.criptofacil.com/feed/", "CriptoFácil")];
  if (tag) localRequests.push(fetchRssItems("https://cointelegraph.com/rss/tag/" + tag, "Cointelegraph"));
  const generalRequests = [
    fetchRssItems("https://www.theblock.co/rss.xml", "The Block"),
    fetchRssItems("https://decrypt.co/feed", "Decrypt"),
    fetchRssItems("https://www.coindesk.com/arc/outboundfeeds/rss/", "CoinDesk"),
    fetchRssItems("https://www.infomoney.com.br/feed/", "InfoMoney"),
    fetchRssItems("https://livecoins.com.br/feed/", "LiveCoins"),
    fetchRssItems("https://exame.com/feed/", "Exame"),
    fetchRssItems("https://beincrypto.com/feed/", "BeInCrypto"),
    fetchRssItems("https://ambcrypto.com/feed/", "AMBCrypto"),
  ];
  const nicheSources = NICHE_SOURCES[symbol] || [];
  const bingUrl = `https://www.bing.com/news/search?format=rss&q=${encodeURIComponent(BING_QUERIES[symbol] || `${symbol} market news`)}`;
  const googleUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(`${newsQuery(symbol)} when:7d`)}&hl=pt-BR&gl=BR&ceid=BR:pt-419`;
  const fallbackQueries = {
    BTC: "Bitcoin cryptocurrency", ETH: "Ethereum cryptocurrency", SOL: "Solana cryptocurrency", LINK: "Chainlink cryptocurrency", AVAX: "Avalanche AVAX cryptocurrency", POL: "Polygon POL cryptocurrency", PAXG: "gold market", MSTR: "Strategy MSTR Bitcoin",
    QBTS: "D-Wave Quantum QBTS ações", QUBT: "Quantum Computing QUBT ações", BE: "Bloom Energy BE stock", MP: "MP Materials ações", GLW: "Corning GLW ações", SNDK: "SanDisk SNDK ações", RIO: "Rio Tinto RIO ações", BHP: "BHP Group ações", SPCX: "SPCX ações",
    NVDA: "Nvidia stock", AMD: "AMD stock", TSLA: "Tesla stock", GOOGL: "Google Alphabet stock", META: "Meta stock", AAPL: "Apple stock", PRATA: "silver market price", COBRE: "copper market price", URANIO: "uranium market price",
  };
  const globalGoogleUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(`${fallbackQueries[symbol] || symbol} when:7d`)}&hl=en-US&gl=US&ceid=US:en`;
  const [localResults, generalResults, nicheResults, bingResults, googleResults, secItems] = await Promise.all([
    Promise.allSettled(localRequests),
    Promise.allSettled(generalRequests),
    Promise.allSettled(nicheSources.map(([url, source]) => fetchRssItems(url, source))),
    Promise.allSettled([fetchRssItems(bingUrl, "Bing Notícias", 1, NEWS_FETCH_TIMEOUT_MS)]),
    Promise.allSettled([
      fetchRssItems(googleUrl, "Google News Brasil", 1, NEWS_FETCH_TIMEOUT_MS),
      fetchRssItems(globalGoogleUrl, "Google News Internacional", 1, NEWS_FETCH_TIMEOUT_MS),
    ]),
    secItemsPromise,
  ]);

  return clean([
    ...secItems,
    ...fulfilled(localResults),
    ...fulfilled(generalResults),
    ...fulfilled(nicheResults),
    ...fulfilled(bingResults),
    ...fulfilled(googleResults),
  ]).slice(0, 3);
}

const NEWS_CACHE_TTL_MS = 5 * 60 * 1000;

async function cachedNewsBody(symbol) {
  try {
    const key = `https://bitcoiniciantes-ia.workers.dev/_cache/news/v2/${symbol}`;
    const cached = await caches.default.match(key);
    if (!cached) return null;
    const stale = Date.now() - (Number(cached.headers.get("X-Cached-At")) || 0) > NEWS_CACHE_TTL_MS;
    if (stale) return null;
    return cached.json();
  } catch {
    return null;
  }
}

async function storeNewsBody(symbol, body) {
  try {
    const key = `https://bitcoiniciantes-ia.workers.dev/_cache/news/v2/${symbol}`;
    const response = new Response(JSON.stringify(body), {
      headers: { "Content-Type": "application/json", "X-Cached-At": String(Date.now()) },
    });
    await caches.default.put(key, response);
  } catch {
    // cache opcional
  }
}

async function assetNews(request, asset) {
  const symbol = String(asset || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20) || "BTC";
  const cached = await cachedNewsBody(symbol);
  if (cached) return json(request, cached);
  const items = await fetchAssetNewsItems(symbol);
  const body = { asset, updatedAt: new Date().toISOString(), items };
  if (items.length) await storeNewsBody(symbol, body);
  return json(request, body);
}

// ---------- Cotações (Yahoo Finance) para ativos sem par na Binance ----------

const QUOTE_SYMBOLS = {
  PRATA: "SI=F",
  COBRE: "HG=F",
  OURO: "GC=F",
  URANIO: "URNM",
};

function parseYahooQuote(raw, symbol) {
  const result = raw && Array.isArray(raw.chart?.result) ? raw.chart.result[0] : null;
  if (!result) return null;
  const meta = result.meta || {};
  if (typeof meta.regularMarketPrice !== "number") return null;
  const prev = typeof meta.chartPreviousClose === "number" ? meta.chartPreviousClose : typeof meta.previousClose === "number" ? meta.previousClose : null;
  const changePercent = prev ? ((meta.regularMarketPrice - prev) / prev) * 100 : null;
  return {
    symbol: meta.symbol || symbol,
    price: meta.regularMarketPrice,
    changePercent,
    volume: typeof meta.regularMarketVolume === "number" ? meta.regularMarketVolume : null,
    currency: meta.currency || "USD",
  };
}

async function cachedQuoteBody(symbol) {
  try {
    const key = `https://bitcoiniciantes-ia.workers.dev/_cache/quote/${symbol}`;
    const cached = await caches.default.match(key);
    if (!cached) return null;
    const stale = Date.now() - (Number(cached.headers.get("X-Cached-At")) || 0) > NEWS_CACHE_TTL_MS;
    if (stale) return null;
    return cached.json();
  } catch {
    return null;
  }
}

async function storeQuoteBody(symbol, body) {
  try {
    const key = `https://bitcoiniciantes-ia.workers.dev/_cache/quote/${symbol}`;
    const response = new Response(JSON.stringify(body), {
      headers: { "Content-Type": "application/json", "X-Cached-At": String(Date.now()) },
    });
    await caches.default.put(key, response);
  } catch {
    // cache opcional
  }
}

async function assetQuote(request, asset) {
  const symbol = String(asset || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);
  const yahooSymbol = QUOTE_SYMBOLS[symbol];
  if (!yahooSymbol) return json(request, { error: "Ativo sem fonte de cotacao.", asset }, 404);
  const cached = await cachedQuoteBody(symbol);
  if (cached) return json(request, cached);
  let quote = null;
  try {
    const response = await fetchWithTimeout(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=1d&range=1d`);
    quote = parseYahooQuote(await response.json(), yahooSymbol);
  } catch (error) {
    console.error(`quote-${symbol}-error`, error);
  }
  const body = quote
    ? { asset, ...quote, source: "Yahoo Finance", updatedAt: new Date().toISOString() }
    : { asset, error: "Cotacao indisponivel." };
  if (quote) await storeQuoteBody(symbol, body);
  return json(request, body);
}

// ---------- Widget de cotações em lote (CRIPTO via Binance no browser; STOCKS via Yahoo aqui) ----------

const QUOTE_CACHE_TTL_MS = 20 * 1000;
const QUOTE_CACHE_MAX_ENTRIES = 64;
// Isolate-local only: entries and in-flight requests are not shared across isolates.
const quotesCache = new Map();
// 3y é uma série longa (busca por period1/period2); 60s basta para não repetir o download.
const QUOTE_CACHE_TTL_3Y_MS = 60 * 1000;
// 1wk existe só para o RSI semanal (indicador de 14 semanas): a série é longa
// (5y = ~262 velas) e o valor muda devagar. 1h evita rebaixar tudo a cada minuto.
const QUOTE_CACHE_TTL_1WK_MS = 60 * 60 * 1000;
const QUOTE_INDEX_SYMBOLS = new Set(["^GSPC", "^NDX", "^BVSP"]);
const QUOTE_WINDOWS = {
  "1h": {
    range: "1d",
    interval: "60m",
    windowMs: 60 * 60 * 1000,
    fallbacks: [{ range: "1mo", interval: "1d", windowMs: 24 * 60 * 60 * 1000 }],
  },
  "24h": { range: "1mo", interval: "1d", windowMs: 24 * 60 * 60 * 1000 },
  "7d": { range: "1mo", interval: "1d", windowMs: 7 * 24 * 60 * 60 * 1000 },
  "30d": { range: "3mo", interval: "1d", windowMs: 30 * 24 * 60 * 60 * 1000 },
  "90d": { range: "6mo", interval: "1d", windowMs: 90 * 24 * 60 * 60 * 1000 },
  "1y": { range: "2y", interval: "1d", windowMs: 365 * 24 * 60 * 60 * 1000 },
  // Yahoo não tem range=3y: busca explícita por period1/period2 (1110 dias de
  // lookback para cobrir 1096 dias + feriados/fins de semana).
  "3y": { interval: "1d", windowMs: 1096 * 24 * 60 * 60 * 1000, lookbackDays: 1110 },
  // Janela INTERNA (sem botão na UI): fonte exclusiva do RSI semanal da aba B3.
  // 5y devolve ~262 velas — muito mais que as 40 do downsample, por isso o RSI
  // é calculado sobre `points` antes da redução. Nunca alimenta preço/variação.
  "1wk": { range: "5y", interval: "1wk", windowMs: 7 * 24 * 60 * 60 * 1000, rsi: 14 },
};

function downsample(points, max) {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  const out = [];
  for (let i = 0; i < max; i += 1) out.push(points[Math.round(i * step)]);
  return out;
}

// RSI de Wilder (suavização exponencial, alpha = 1/period). Recebe a série de
// fechamentos CRUA e em ordem cronológica — nunca a versão reduzida pelo
// downsample, que distorce o indicador (40 pontos de uma série de 262 velas
// espaçam as amostras e mudam o RSI em até ~4 pontos).
// Retorna null quando não há histórico suficiente (period + 1 fechamentos) ou
// quando a série é totalmente plana (ganho = perda = 0).
function rsiWilder(closes, period = 14) {
  const n = Number(period) > 0 ? Math.floor(Number(period)) : 14;
  if (!Array.isArray(closes) || closes.length < n + 1) return null;
  // Valida a série inteira antes de diferenciar: `null - 3` vira -3 em JS e
  // passaria pelo Number.isFinite do delta, mascarando dado ausente.
  for (let i = 0; i < closes.length; i += 1) {
    if (!Number.isFinite(closes[i])) return null;
  }
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i += 1) {
    const delta = closes[i] - closes[i - 1];
    if (delta >= 0) gain += delta;
    else loss -= delta;
  }
  gain /= n;
  loss /= n;
  for (let i = n + 1; i < closes.length; i += 1) {
    const delta = closes[i] - closes[i - 1];
    gain = (gain * (n - 1) + Math.max(delta, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-delta, 0)) / n;
  }
  if (loss === 0) return gain === 0 ? null : 100;
  return 100 - 100 / (1 + gain / loss);
}

function exchangeDateKey(seconds, timeZone) {
  if (!Number.isFinite(seconds)) return null;
  const date = new Date(seconds * 1000);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const part = (type) => parts.find((item) => item.type === type)?.value;
    const year = part("year");
    const month = part("month");
    const day = part("day");
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {}
  return date.toISOString().slice(0, 10);
}

// Converte meia-noite de uma data civil da bolsa para UTC. O segundo passe
// resolve semanas em que o offset muda por horário de verão. `gmtoffset` é
// apenas fallback para runtimes sem suporte ao fuso IANA informado pelo Yahoo.
function exchangeLocalMidnightUtc(year, month, day, timeZone, gmtoffset) {
  const localAsUtc = Date.UTC(year, month - 1, day);
  try {
    const offsetAt = (utcMs) => {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(utcMs));
      const part = (type) => Number(parts.find((item) => item.type === type)?.value);
      return Date.UTC(part("year"), part("month") - 1, part("day"),
        part("hour"), part("minute"), part("second")) - utcMs;
    };
    const first = localAsUtc - offsetAt(localAsUtc);
    return localAsUtc - offsetAt(first);
  } catch {
    return localAsUtc - (Number(gmtoffset) || 0) * 1000;
  }
}

// Semana de negociação (segunda 00:00 local) que contém `nowMs`. As velas
// semanais fechadas do Yahoo são carimbadas na abertura de segunda-feira
// local; a vela em formação pode vir com o horário do último negócio. Início
// e fim são convertidos separadamente para preservar a virada de DST.
function exchangeWeekBounds(nowMs, meta) {
  const timeZone = (meta && meta.exchangeTimezoneName) || "UTC";
  const dateKey = exchangeDateKey(Math.floor(nowMs / 1000), timeZone);
  if (!dateKey) return { start: null, end: null };
  const [year, month, day] = dateKey.split("-").map(Number);
  const localMidnightUtc = Date.UTC(year, month - 1, day);
  const dow = (new Date(localMidnightUtc).getUTCDay() + 6) % 7; // 0 = segunda
  const mondayLocalUtc = localMidnightUtc - dow * 24 * 60 * 60 * 1000;
  const monday = new Date(mondayLocalUtc);
  const nextMonday = new Date(mondayLocalUtc + 7 * 24 * 60 * 60 * 1000);
  const gmtoffset = meta && meta.gmtoffset;
  const start = exchangeLocalMidnightUtc(
    monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate(), timeZone, gmtoffset,
  );
  const end = exchangeLocalMidnightUtc(
    nextMonday.getUTCFullYear(), nextMonday.getUTCMonth() + 1, nextMonday.getUTCDate(), timeZone, gmtoffset,
  );
  return { start, end };
}

function fillLastCandle(result, nowMs, symbol) {
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const closes = result.indicators?.quote?.[0]?.close;
  if (!timestamps.length || !Array.isArray(closes)) return null;
  const lastIndex = timestamps.length - 1;
  const lastTime = timestamps[lastIndex];
  const lastClose = closes[lastIndex];
  if (Number.isFinite(lastClose) && lastClose > 0) return null;
  const meta = result.meta || {};
  const regularPrice = Number(meta.regularMarketPrice);
  const regularTime = Number(meta.regularMarketTime);
  if (!Number.isFinite(regularPrice) || regularPrice <= 0) {
    console.warn(`[quote-fill] ${symbol}: regularMarketPrice invalido; candle final descartado.`);
    return null;
  }
  if (!Number.isFinite(regularTime)) {
    console.warn(`[quote-fill] ${symbol}: regularMarketTime invalido; candle final descartado.`);
    return null;
  }
  if (Number.isFinite(nowMs) && lastTime * 1000 > nowMs + 60 * 1000) {
    console.warn(`[quote-fill] ${symbol}: candle final no futuro; preenchimento nao aplicado.`);
    return null;
  }
  const timeZone = meta.exchangeTimezoneName || "UTC";
  const candleDate = exchangeDateKey(lastTime, timeZone);
  const regularDate = exchangeDateKey(regularTime, timeZone);
  if (!candleDate || !regularDate || candleDate !== regularDate) {
    console.warn(`[quote-fill] ${symbol}: data do candle (${candleDate}) diferente de regularMarketTime (${regularDate}); preenchimento nao aplicado.`);
    return null;
  }
  const volumes = result.indicators?.quote?.[0]?.volume;
  return {
    time: lastTime,
    close: regularPrice,
    volume: Array.isArray(volumes) ? volumes[lastIndex] : undefined,
  };
}

function yahooMarketState(meta, nowSeconds) {
  const raw = String(meta && meta.marketState || "").toUpperCase();
  if (raw === "REGULAR") return "REGULAR";
  if (raw === "PRE" || raw === "PREPRE") return "PRE";
  if (raw === "POST" || raw === "POSTPOST") return "POST";
  if (raw === "CLOSED") return "CLOSED";
  const period = meta && meta.currentTradingPeriod;
  if (period && Number.isFinite(nowSeconds)) {
    for (const name of ["pre", "regular", "post"]) {
      const item = period[name];
      if (item && Number.isFinite(item.start) && Number.isFinite(item.end) && nowSeconds >= item.start && nowSeconds < item.end) {
        return name === "regular" ? "REGULAR" : name.toUpperCase();
      }
    }
  }
  return "UNKNOWN";
}

function yahooMarketTimestamp(meta, state) {
  const field = state === "PRE" ? "preMarketTime" : state === "POST" ? "postMarketTime" : "regularMarketTime";
  const seconds = Number(meta && meta[field]);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : null;
}

function computeQuote(raw, symbol, cfg, nowMs = Date.now()) {
  const result = raw && Array.isArray(raw.chart?.result) ? raw.chart.result[0] : null;
  if (!result) return null;
  const meta = result.meta || {};
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const closes = result.indicators?.quote?.[0]?.close;
  if (!timestamps.length || !Array.isArray(closes)) return null;
  const volumes = result.indicators?.quote?.[0]?.volume;
  const lastIndex = timestamps.length - 1;
  const points = [];
  for (let index = 0; index < timestamps.length; index += 1) {
    const close = closes[index];
    if (!Number.isFinite(close)) continue;
    if (index === lastIndex && close <= 0) continue;
    points.push({ time: timestamps[index], close, volume: volumes ? volumes[index] : undefined });
  }
  // RSI (só quando a janela pede): série CRUA, antes do downsample e antes do
  // fillLastCandle — o fill injeta o preço vivo como um ponto extra da última
  // vela e, na semana em formação, contaria o mesmo período duas vezes.
  const rsiCloses = cfg.rsi ? points.map((point) => point.close) : null;
  // Série FECHADA para o RSI dinâmico do cliente: remove TODAS as velas da
  // semana em curso. O Yahoo pode devolver mais de uma vela na semana corrente
  // (a parcial até o último dia fechado + o pregão de hoje); ambas precisam
  // sair para o cliente acrescentar a cotação regular mais recente UMA única
  // vez como fechamento provisório. `rsiWeekEnd` deixa o cliente invalidar o
  // memo na virada da semana mesmo dentro do TTL de 1h.
  const rsiWeek = cfg.rsi ? exchangeWeekBounds(nowMs, meta) : null;
  const rsiClosedCloses = cfg.rsi
    ? points
        .filter((point) => !(rsiWeek && rsiWeek.start !== null &&
          point.time * 1000 >= rsiWeek.start && point.time * 1000 < rsiWeek.end))
        .map((point) => point.close)
    : null;
  const filled = fillLastCandle(result, nowMs, symbol);
  if (filled) points.push(filled);
  const last = points[points.length - 1];
  if (!last) return null;
  const baseTime = last.time - cfg.windowMs / 1000;
  const longWindowMs = new Set([
    30 * 24 * 60 * 60 * 1000,
    90 * 24 * 60 * 60 * 1000,
    365 * 24 * 60 * 60 * 1000,
    1096 * 24 * 60 * 60 * 1000,
  ]);
  const shortHistory = longWindowMs.has(cfg.windowMs) && points[0].time > baseTime;
  let base = points[0];
  for (const point of points) {
    if (point.time <= baseTime) base = point;
    else break;
  }
  if (base.time >= last.time) base = points[Math.max(0, points.length - 2)] || base;
  const changePct = base.close ? ((last.close - base.close) / base.close) * 100 : 0;
  const marketState = yahooMarketState(meta, Math.floor(nowMs / 1000));
  const quote = {
    symbol: meta.symbol || symbol,
    name: meta.shortName || meta.longName || symbol,
    price: last.close,
    changePct,
    volume: Number.isFinite(last.volume) ? last.volume : null,
    currency: meta.currency || "USD",
    closes: downsample(points.map((point) => point.close), 40),
    baseClose: Number.isFinite(base?.close) && base.close > 0 ? base.close : null,
    baseTime: Number.isFinite(base?.time) ? base.time : null,
    // Tempo da fonte de mercado, nunca o relógio do Worker. `updatedAt`
    // continua a indicar somente quando esta resposta foi obtida.
    marketTimestamp: yahooMarketTimestamp(meta, marketState),
    marketState,
  };
  if (rsiCloses) quote.rsi = rsiWilder(rsiCloses, cfg.rsi);
  if (rsiClosedCloses) {
    quote.rsiCloses = rsiClosedCloses;
    quote.rsiWeekStart = rsiWeek.start;
    quote.rsiWeekEnd = rsiWeek.end;
  }
  if (shortHistory) quote.shortHistory = true;
  return quote;
}

const PRE_MARKET_FUTURES = { "^GSPC": "ES=F", "^NDX": "NQ=F" };
const PRE_MARKET_MAX_AGE_SECONDS = 10 * 60;
const PRE_MARKET_MAX_DECLARED_DELAY_MINUTES = 15;

function yahooChartResultMap(raw) {
  const rows = raw && raw.spark && Array.isArray(raw.spark.result) ? raw.spark.result : [];
  const map = Object.create(null);
  for (const row of rows) {
    const result = row && Array.isArray(row.response) ? row.response[0] : null;
    const symbol = result && result.meta && result.meta.symbol;
    if (symbol) map[String(symbol).toUpperCase()] = result;
  }
  return map;
}

function isYahooPreMarket(meta, nowSeconds) {
  const period = meta && meta.currentTradingPeriod;
  const pre = period && period.pre;
  const regular = period && period.regular;
  return meta && meta.exchangeTimezoneName === "America/New_York" &&
    Number.isFinite(pre && pre.start) && Number.isFinite(pre && pre.end) &&
    Number.isFinite(regular && regular.start) && Number.isFinite(regular && regular.end) &&
    pre.start < regular.start && pre.end === regular.start &&
    nowSeconds >= pre.start && nowSeconds < regular.start;
}

function latestValidPoint(result, notAfterSeconds) {
  const timestamps = result && Array.isArray(result.timestamp) ? result.timestamp : [];
  const closes = result && result.indicators && result.indicators.quote &&
    result.indicators.quote[0] && result.indicators.quote[0].close;
  if (!Array.isArray(closes)) return null;
  for (let index = Math.min(timestamps.length, closes.length) - 1; index >= 0; index -= 1) {
    const time = Number(timestamps[index]);
    const close = Number(closes[index]);
    if (Number.isFinite(time) && time <= notAfterSeconds && Number.isFinite(close) && close > 0) {
      return { time, close };
    }
  }
  return null;
}

function lastCompletedRegularPeriod(meta, nowSeconds) {
  const groups = meta && Array.isArray(meta.tradingPeriods) ? meta.tradingPeriods : [];
  let latest = null;
  for (const group of groups) {
    const periods = Array.isArray(group) ? group : [group];
    for (const period of periods) {
      if (!period || !Number.isFinite(period.start) || !Number.isFinite(period.end)) continue;
      if (period.start >= period.end || period.end > nowSeconds) continue;
      if (!latest || period.end > latest.end) latest = period;
    }
  }
  return latest;
}

function yahooDelayMinutes(meta) {
  const delay = Number(meta && meta.exchangeDataDelayedBy);
  return Number.isFinite(delay) && delay > 0 && delay <= PRE_MARKET_MAX_DECLARED_DELAY_MINUTES ? delay : null;
}

function preMarketCurrentAgeLimit(meta) {
  const delayMinutes = yahooDelayMinutes(meta);
  return delayMinutes === null ? PRE_MARKET_MAX_AGE_SECONDS : delayMinutes * 60 + 120;
}

function computePreMarketEstimates(raw, nowMs = Date.now()) {
  const nowSeconds = Math.floor(nowMs / 1000);
  const results = yahooChartResultMap(raw);
  const estimates = Object.create(null);
  for (const indexSymbol of Object.keys(PRE_MARKET_FUTURES)) {
    const indexResult = results[indexSymbol];
    const futureSymbol = PRE_MARKET_FUTURES[indexSymbol];
    const futureResult = results[futureSymbol];
    if (!indexResult || !futureResult || !isYahooPreMarket(indexResult.meta, nowSeconds)) continue;
    const referenceSession = lastCompletedRegularPeriod(indexResult.meta, nowSeconds);
    if (!referenceSession) continue;
    const officialClose = latestValidPoint(indexResult, referenceSession.end);
    const futureReference = latestValidPoint(futureResult, referenceSession.end);
    const futureCurrent = latestValidPoint(futureResult, nowSeconds + 60);
    if (!officialClose || !futureReference || !futureCurrent) continue;
    if (referenceSession.end - officialClose.time > PRE_MARKET_MAX_AGE_SECONDS) continue;
    if (referenceSession.end - futureReference.time > PRE_MARKET_MAX_AGE_SECONDS) continue;
    const currentAge = nowSeconds - futureCurrent.time;
    const delayMinutes = yahooDelayMinutes(futureResult.meta);
    if (currentAge < -60 || currentAge > preMarketCurrentAgeLimit(futureResult.meta)) continue;
    const changePct = ((futureCurrent.close - futureReference.close) / futureReference.close) * 100;
    const price = officialClose.close * (1 + changePct / 100);
    if (!Number.isFinite(changePct) || !Number.isFinite(price) || price <= 0) continue;
    estimates[indexSymbol] = { price, changePct, asOf: futureCurrent.time, future: futureSymbol, delayMinutes };
  }
  return estimates;
}

function pruneQuotesCache(nowMs) {
  for (const [key, entry] of quotesCache) {
    if (entry.expiresAt <= nowMs) quotesCache.delete(key);
  }
}

function cachedQuotesBody(key) {
  pruneQuotesCache(Date.now());
  const entry = quotesCache.get(key);
  if (!entry) return null;
  // Map insertion order supplies a small LRU bound.
  quotesCache.delete(key);
  quotesCache.set(key, entry);
  return entry.body;
}

function storeQuotesBody(key, body, ttlMs) {
  const nowMs = Date.now();
  pruneQuotesCache(nowMs);
  quotesCache.delete(key);
  quotesCache.set(key, { body, expiresAt: nowMs + ttlMs });
  while (quotesCache.size > QUOTE_CACHE_MAX_ENTRIES) {
    quotesCache.delete(quotesCache.keys().next().value);
  }
}

function mapLimit(items, limit, worker) {
  return new Promise((resolve) => {
    const results = new Array(items.length);
    let index = 0;
    let running = 0;
    (function next() {
      while (running < limit && index < items.length) {
        const i = index;
        index += 1;
        running += 1;
        Promise.resolve()
          .then(() => worker(items[i], i))
          .then((value) => { results[i] = value; })
          .catch(() => { results[i] = null; })
          .finally(() => {
            running -= 1;
            if (running === 0 && index >= items.length) resolve(results);
            else next();
          });
      }
    })();
  });
}

// O TTL de 1h do `1wk` não pode atravessar a virada da semana: a série
// guardada ainda não contém a semana que acabou de fechar. Se qualquer quote
// do corpo tem `rsiWeekEnd` no passado, o cache é ignorado e a série é
// refeita — uma vez por virada, não a cada 15s.
function quotesCacheExpiredByWeek(body, nowMs) {
  if (!body || body.window !== "1wk" || !body.entries) return false;
  for (const quote of Object.values(body.entries)) {
    const weekEnd = Number(quote && quote.rsiWeekEnd);
    if (Number.isFinite(weekEnd) && weekEnd > 0 && nowMs >= weekEnd) return true;
  }
  return false;
}

function quotesInRequestedOrder(rawAssets, cached) {
  const bySymbol = cached.entries;
  const body = {
    window: cached.window,
    updatedAt: cached.updatedAt,
    quotes: rawAssets.map((symbol) => bySymbol[symbol]).filter(Boolean),
  };
  if (cached.preMarketEstimates && Object.keys(cached.preMarketEstimates).length) {
    body.preMarketEstimates = cached.preMarketEstimates;
  }
  return body;
}

async function assetQuotes(request) {
  const url = new URL(request.url);
  const rawAssets = (url.searchParams.get("assets") || "")
    .split(",")
    .map((item) => item.trim().toUpperCase().replace(/[^A-Z0-9^.\-=]/g, ""))
    .filter((item) => item && item.length <= 12 && (!item.startsWith("^") || QUOTE_INDEX_SYMBOLS.has(item)))
    .slice(0, 26);
  const windowKey = QUOTE_WINDOWS[url.searchParams.get("window")] ? url.searchParams.get("window") : "24h";
  if (!rawAssets.length) return json(request, { error: "Informe assets.", window: windowKey }, 400);
  const cfg = QUOTE_WINDOWS[windowKey];
  const cacheKey = `${[...new Set(rawAssets)].sort().join(",")}|${windowKey}`;
  // Repeated symbols are separate Yahoo requests; a per-symbol cache cannot preserve their individual results.
  const hasRepeatedAssets = new Set(rawAssets).size !== rawAssets.length;
  const cacheTtlMs =
    windowKey === "1wk"
      ? QUOTE_CACHE_TTL_1WK_MS
      : windowKey === "3y"
        ? QUOTE_CACHE_TTL_3Y_MS
        : QUOTE_CACHE_TTL_MS;
  if (!hasRepeatedAssets) {
    const cached = cachedQuotesBody(cacheKey);
    if (cached && !quotesCacheExpiredByWeek(cached, Date.now())) {
      return json(request, quotesInRequestedOrder(rawAssets, cached));
    }
  }
  const load = (async () => {
    const configs = [cfg].concat(cfg.fallbacks || []);
    const nowMs = Date.now();
    const sessionMeta = Object.create(null);
    const results = await mapLimit(rawAssets, 4, async (symbol) => {
      for (const item of configs) {
        try {
          // 3y: sem range equivalente no Yahoo — period1/period2 explícitos.
          const query = item.lookbackDays
            ? `interval=${item.interval}&period1=${Math.floor((nowMs - item.lookbackDays * 24 * 60 * 60 * 1000) / 1000)}&period2=${Math.floor(nowMs / 1000)}`
            : `interval=${item.interval}&range=${item.range}`;
          const response = await fetchWithTimeout(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`);
          const raw = await response.json();
          if (windowKey === "24h" && PRE_MARKET_FUTURES[symbol]) {
            const result = raw && Array.isArray(raw.chart?.result) ? raw.chart.result[0] : null;
            if (result && result.meta) sessionMeta[symbol] = result.meta;
          }
          const quote = computeQuote(raw, symbol, item, nowMs);
          if (quote) return quote;
        } catch (error) {
          // tenta a próxima configuração
        }
      }
      return null;
    });
    const quotes = results.filter(Boolean);
    const body = { window: windowKey, updatedAt: new Date(nowMs).toISOString(), quotes };
    const preMarketIndexes = [...new Set(rawAssets)].filter((symbol) =>
      PRE_MARKET_FUTURES[symbol] && isYahooPreMarket(sessionMeta[symbol], Math.floor(nowMs / 1000)));
    let preMarketEstimates = Object.create(null);
    if (preMarketIndexes.length) {
      const sparkSymbols = [];
      for (const symbol of preMarketIndexes) sparkSymbols.push(symbol, PRE_MARKET_FUTURES[symbol]);
      try {
        const sparkUrl = `https://query1.finance.yahoo.com/v7/finance/spark?symbols=${encodeURIComponent(sparkSymbols.join(","))}&range=5d&interval=5m&includePrePost=true`;
        const sparkResponse = await fetchWithTimeout(sparkUrl);
        preMarketEstimates = computePreMarketEstimates(await sparkResponse.json(), nowMs);
        if (Object.keys(preMarketEstimates).length) body.preMarketEstimates = preMarketEstimates;
      } catch (error) {
        console.error("pre-market-estimate-error", error);
      }
    }
    const entries = Object.create(null);
    rawAssets.forEach((symbol, index) => {
      if (results[index] && !entries[symbol]) entries[symbol] = results[index];
    });
    const cacheBody = { window: windowKey, updatedAt: body.updatedAt, entries, preMarketEstimates };
    if (!hasRepeatedAssets && quotes.length && results.every(Boolean)) storeQuotesBody(cacheKey, cacheBody, cacheTtlMs);
    return { body, cacheBody };
  })();
  return json(request, (await load).body);
}

// ---------- Busca de ticker por nome de empresa (brapi, catálogo B3) ----------
const TICKER_SEARCH_PREFIX = "https://bitcoiniciantes-ia.workers.dev/_cache/tickersearch/";
const TICKER_SEARCH_TTL_MS = 24 * 60 * 60 * 1000;

async function assetTickerSearch(request, rawName, env) {
  const token = String((env && env.BRAPI_TOKEN) || "");
  if (!token) return json(request, { error: "Busca indisponivel (token nao configurado).", code: "no_token" }, 503);
  const q = String(rawName || "").trim().slice(0, 40);
  if (q.length < 2) return json(request, { error: "Informe ao menos 2 letras." }, 400);
  const cacheKey = TICKER_SEARCH_PREFIX + encodeURIComponent(q.toUpperCase());
  try {
    const cached = await caches.default.match(cacheKey);
    if (cached && (Date.now() - (Number(cached.headers.get("X-Cached-At")) || 0)) <= TICKER_SEARCH_TTL_MS) {
      return json(request, await cached.json());
    }
  } catch {
    // cache opcional
  }
  let results = [];
  try {
    const response = await fetchWithTimeout(
      `https://brapi.dev/api/v2/tickers?search=${encodeURIComponent(q)}`,
      10000,
      { Authorization: `Bearer ${token}` }
    );
    const payload = await response.json();
    const raw = Array.isArray(payload) ? payload
      : Array.isArray(payload && payload.tickers) ? payload.tickers
      : Array.isArray(payload && payload.results) ? payload.results
      : Array.isArray(payload && payload.stocks) ? payload.stocks : [];
    results = raw.slice(0, 8).map((it) => ({
      ticker: String((it && (it.symbol || it.ticker || it.stock)) || "").trim().toUpperCase(),
      name: String((it && (it.longName || it.shortName || it.name)) || "").trim() || null,
    })).filter((it) => it.ticker);
  } catch (error) {
    console.error(`tickersearch-${q}-error`, error);
  }
  const body = { query: q.toUpperCase(), results, fetchedAt: new Date().toISOString() };
  try {
    await caches.default.put(cacheKey, new Response(JSON.stringify(body), {
      headers: { "Content-Type": "application/json", "X-Cached-At": String(Date.now()) },
    }));
  } catch {
    // cache opcional
  }
  return json(request, body);
}

// ---------- Fundamentos (LPA/VPA p/ Preço Justo de Graham) ----------
// Brapi PRIMEIRO (secret BRAPI_TOKEN); Finnhub como FALLBACK campo a campo
// (secret FINNHUB_TOKEN — ausente = caminho dorme, sem quebrar nada).
// Regra inviolável: Finnhub NUNCA sobrescreve dado válido da brapi — só
// preenche campo ausente/inválido. Cache 24h do normalizado final (v5).
const FUND_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FUND_CACHE_PREFIX = "https://bitcoiniciantes-ia.workers.dev/_cache/fundamentals/v7/";

function normFundSymbol(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[\s_\/]/g, "-").slice(0, 16);
}

// Candidatos brapi: como digitado; B3 sem sufixo tenta .SA; EUA tenta BDR 34.
function fundCandidates(raw) {
  const base = normFundSymbol(raw).replace(/-/g, "");
  if (!base) return [];
  const out = [base];
  if (/^[A-Z]{4}\d{1,2}$/.test(base)) out.push(base + ".SA");
  else if (/^[A-Z]{1,5}$/.test(base)) out.push(base + "34");
  return [...new Set(out)];
}

// ---------- Rate limit de /api/fundamentals (anti-abuso APROXIMADO) ----------
// Limite: 50 consultas UPSTREAM (cache-miss) por IP por dia. Chave
// fund:rl:{YYYY-MM-DD}:{IP} no PUBLIC_MARKERS existente (sem binding novo).
// IMPORTANTE:
// - GET → incremento → PUT NÃO é atômico e o KV tem consistência eventual:
//   rajadas concorrentes podem ultrapassar o limite em pequena margem.
// - caches.default é POR DATACENTER: o mesmo ticker pode gerar cache-miss
//   (e consumir contador) em locais diferentes. A estimativa de consumo
//   por cache-miss é: 1 GET KV + 1 PUT KV.
// - Sem contador global nesta versão (a cota de writes é agregada à conta;
//   2 PUTs por consulta dobraria o consumo). Proteção contra rotação de IP:
//   PENDENTE (revisitar só com abuso real, com mecanismo fora do KV).
const FUND_RL_LIMIT = 50;

function rlKeyFor(ip, nowMs) {
  const day = new Date(nowMs).toISOString().slice(0, 10); // UTC: YYYY-MM-DD
  return `fund:rl:${day}:${ip}`;
}

// Segundos até a próxima virada UTC. KV rejeita expirationTtl < 60,
// então o mínimo é 60 (cobre requests nos últimos segundos do dia).
function rlTtlSeconds(nowMs) {
  const d = new Date(nowMs);
  const nextMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(60, Math.floor((nextMidnight - nowMs) / 1000));
}

function rlClientIp(request) {
  try {
    return String(request.headers.get("CF-Connecting-IP") || "").trim().slice(0, 64);
  } catch {
    return "";
  }
}

// Mantém a linha de exportação histórica para consumidores/testes legados.
export { rlKeyFor, rlTtlSeconds, FUND_RL_LIMIT, computeQuote, exchangeDateKey, rsiWilder, QUOTE_WINDOWS };
export { quotesCacheExpiredByWeek };
export { yahooMarketState, yahooMarketTimestamp };
export { computePreMarketEstimates, isYahooPreMarket, preMarketCurrentAgeLimit, yahooDelayMinutes };
function pickNum(...vals) {
  for (const v of vals) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

// Varredura defensiva do mapa `metric` do Finnhub (/stock/metric?metric=all).
// Não assume nomes exatos: prioriza chaves conhecidas, depois qualquer chave
// com 'eps'/'bookvalue' (excluindo crescimento/estimativas). Retorna {lpa, vpa}
// com null no que não achar — nunca inventa número.
function scanFinnhubMetric(metric) {
  const flat = {};
  try {
    for (const k of Object.keys(metric || {})) {
      flat[String(k).toLowerCase().replace(/[^a-z]/g, '')] = metric[k];
    }
  } catch { return { lpa: null, vpa: null }; }
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const pick = (names) => {
    for (const n of names) {
      const v = num(flat[n]);
      if (v != null) return v;
    }
    return null;
  };
  let lpa = pick(['earningspersharedilutedttm', 'earningspersharettm', 'epsdilutedttm', 'epsttm', 'dilutedepsttm', 'basicepsttm', 'eps', 'earningspershare']);
  if (lpa == null) {
    for (const k of Object.keys(flat)) {
      if (!k.includes('eps')) continue;
      if (/growth|est|surprise|target|forecast|revision/.test(k)) continue;
      const v = num(flat[k]);
      if (v != null) { lpa = v; break; }
    }
  }
  let vpa = pick(['bookvaluepersharettm', 'bookvaluepershare', 'bookvalue', 'bvps']);
  if (vpa == null) {
    for (const k of Object.keys(flat)) {
      if (!k.includes('bookvalue')) continue;
      if (/growth|ratio/.test(k)) continue;
      const v = num(flat[k]);
      if (v != null) { vpa = v; break; }
    }
  }
  return { lpa, vpa };
}

async function assetFundamentals(request, rawSymbol, env) {
  const token = String((env && env.BRAPI_TOKEN) || "");
  if (!token) return json(request, { error: "Fundamentos indisponiveis (token nao configurado).", code: "no_token" }, 503);
  const cands = fundCandidates(rawSymbol);
  if (!cands.length) return json(request, { error: "Ativo invalido." }, 400);
  const cacheKey = FUND_CACHE_PREFIX + encodeURIComponent(cands[0]);
  try {
    const cached = await caches.default.match(cacheKey);
    if (cached && (Date.now() - (Number(cached.headers.get("X-Cached-At")) || 0)) <= FUND_CACHE_TTL_MS) {
      return json(request, await cached.json());
    }
  } catch {
    // cache opcional
  }
  // ---- Rate limit por IP (SOMENTE em cache-miss; hit acima já retornou) ----
  // Fail-open: qualquer exceção no KV → segue p/ o upstream normalmente.
  const rlIp = rlClientIp(request);
  const rlKey = rlIp ? rlKeyFor(rlIp, Date.now()) : null;
  let rlCount = 0;
  let rlEnforced = false;
  if (rlKey && env.PUBLIC_MARKERS) {
    try {
      const raw = await env.PUBLIC_MARKERS.get(rlKey);
      const n = Number(raw);
      rlCount = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
      rlEnforced = true;
    } catch (error) {
      console.error(`fundamentals-rl-get-error`, error);
    }
  }
  if (rlEnforced && rlCount >= FUND_RL_LIMIT) {
    return json(request, { error: "rate limit exceeded", code: "rate_limited" }, 429);
  }
  // Incremento ANTES do upstream: consome mesmo se todas as fontes falharem.
  if (rlEnforced) {
    try {
      await env.PUBLIC_MARKERS.put(rlKey, String(rlCount + 1), { expirationTtl: rlTtlSeconds(Date.now()) });
    } catch (error) {
      console.error(`fundamentals-rl-put-error`, error);
    }
  }
  // ---- 1) BRAPI (fonte primária, fluxo inalterado) ----
  let bq = null;
  let bvpa = null;
  for (const sym of cands) {
    try {
      const response = await fetchWithTimeout(
        `https://brapi.dev/api/quote/${encodeURIComponent(sym)}?fundamental=true`,
        10000,
        { Authorization: `Bearer ${token}` }
      );
      const payload = await response.json();
      const q = payload && Array.isArray(payload.results) ? payload.results[0] : null;
      const lpa = Number(q && q.earningsPerShare);
      if (!q || !Number.isFinite(lpa)) continue;
      const price = Number.isFinite(Number(q.regularMarketPrice)) ? Number(q.regularMarketPrice) : null;
      let vpa = pickNum(q.bookValuePerShare, q.bookValue, q.bvps);
      // Sem VPA direto na cotação: deriva de P/VP (VPA = preço / P/VP)...
      if (vpa == null && price != null) {
        const pvps = pickNum(q.priceToBook, q.price_to_book);
        if (pvps) vpa = price / pvps;
      }
      // ...ou busca no endpoint de estatísticas (objeto OU série).
      // VPA = preço / P/VP.
      if (vpa == null) {
        try {
          const statRes = await fetchWithTimeout(
            `https://brapi.dev/api/v2/stocks/statistics?symbols=${encodeURIComponent(sym)}`,
            10000,
            { Authorization: `Bearer ${token}` }
          );
          const statPayload = await statRes.json();
          const list = statPayload && Array.isArray(statPayload.results) ? statPayload.results : [];
          const raw = list.length ? list[0].data : null;
          // data pode ser objeto (current) ou série (history: array).
          const entries = Array.isArray(raw) ? raw.slice().reverse() : (raw && typeof raw === 'object' ? [raw] : []);
          for (const data of entries) {
            if (!data || typeof data !== 'object') continue;
            const flat = {};
            for (const k of Object.keys(data)) {
              flat[String(k).toLowerCase().replace(/[^a-z]/g, '')] = data[k];
            }
            vpa = pickNum(
              flat.bookvaluepershare, flat.bookvalue, flat.bvps, flat.vpa,
              flat.valorpatrimonialporacao, flat.patrimonioliquidopora
            );
            if (vpa == null && price != null) {
              const pvps = pickNum(flat.pricetobook, flat.pvp, flat.pvpvp);
              if (pvps) vpa = price / pvps;
            }
            if (vpa != null) break;
          }
        } catch (statError) {
          console.error(`fundamentals-stats-${sym}-error`, statError);
        }
      }
      bq = q;
      bvpa = vpa;
      break;
    } catch (error) {
      console.error(`fundamentals-${sym}-error`, error);
    }
  }

  const good = (v) => Number.isFinite(v) && v > 0;
  const blpa = bq ? Number(bq.earningsPerShare) : NaN;
  let lpa = good(blpa) ? blpa : null;
  let vpa = good(bvpa) ? bvpa : null;
  let lpaSrc = lpa != null ? 'brapi' : null;
  let vpaSrc = vpa != null ? 'brapi' : null;

  // ---- 2) FINNHUB (fallback, SOMENTE se algo faltar) ----
  // Matriz: brapi completa → nem chama; brapi incompleta/timeout/5xx/4xx/429
  // → tenta; sem FINNHUB_TOKEN → caminho dorme.
  const finnhubToken = String((env && env.FINNHUB_TOKEN) || "");
  if ((!lpa || !vpa) && finnhubToken) {
    for (const sym of cands) {
      try {
        const response = await fetchWithTimeout(
          `https://finnhub.io/api/v1/stock/metric?symbol=${encodeURIComponent(sym)}&metric=all&token=${encodeURIComponent(finnhubToken)}`,
          10000
        );
        const payload = await response.json();
        const found = scanFinnhubMetric(payload && payload.metric);
        if (found.lpa == null && found.vpa == null) continue;
        // Anti-substituição: só preenche o que a brapi não entregou válido.
        if (!lpa && found.lpa != null) { lpa = found.lpa; lpaSrc = 'finnhub'; }
        if (!vpa && found.vpa != null) { vpa = found.vpa; vpaSrc = 'finnhub'; }
        if (lpa && vpa) break;
      } catch (error) {
        console.error(`fundamentals-finnhub-${sym}-error`, error);
      }
    }
  }

  // ---- 3) HG BRASIL (fallback B3-ONLY, SOMENTE se VPA ainda faltar) ----
  // B3 sem VPA após brapi+finnhub (ex: BBAS3): financials.equity_per_share
  // é o VPA direto (fallback: equity/quota_count). Sem HG_FINANCE_KEY,
  // caminho dorme. HG não expõe LPA confiável — nem tenta.
  const hgKey = String((env && env.HG_FINANCE_KEY) || "");
  const isB3 = /^[A-Z]{4}\d{1,2}$/.test(cands[0]);
  let hgName = null;
  if (!vpa && isB3 && hgKey) {
    try {
      const response = await fetchWithTimeout(
        `https://api.hgbrasil.com/finance/stock_price?symbol=${encodeURIComponent(cands[0])}&key=${encodeURIComponent(hgKey)}`,
        10000
      );
      const payload = await response.json();
      const r = payload && payload.results ? payload.results[cands[0]] : null;
      const fin = r && r.financials && typeof r.financials === 'object' ? r.financials : null;
      if (fin) {
        let hvpa = pickNum(fin.equity_per_share, fin.equityPerShare);
        if (hvpa == null && Number.isFinite(Number(fin.equity)) &&
            Number.isFinite(Number(fin.quota_count)) && Number(fin.quota_count) > 0) {
          const derived = Number(fin.equity) / Number(fin.quota_count);
          if (Number.isFinite(derived) && derived > 0) hvpa = derived;
        }
        if (hvpa != null && hvpa > 0) { vpa = hvpa; vpaSrc = 'hgbrasil'; }
      }
      if (r && (r.company_name || r.name)) hgName = String(r.company_name || r.name);
    } catch (error) {
      console.error(`fundamentals-hg-${cands[0]}-error`, error);
    }
  }

  if (!bq && lpa == null && vpa == null) {
    return json(request, { error: "Fundamentos indisponiveis para este ativo.", code: "no_data" }, 404);
  }
  const fbSrc = [lpaSrc, vpaSrc].find((s) => s && s !== 'brapi') || 'brapi';
  const body = {
    ticker: cands[0],
    symbol: (bq && (bq.symbol || cands[0])) || cands[0],
    name: (bq && (bq.longName || bq.shortName)) || hgName || null,
    lpa,
    vpa,
    price: bq && Number.isFinite(Number(bq.regularMarketPrice)) ? Number(bq.regularMarketPrice) : null,
    currency: (bq && bq.currency) || null,
    source: fbSrc,
    sourceDetail: { lpa: lpaSrc, vpa: vpaSrc },
    fetchedAt: new Date().toISOString(),
  };
  try {
    await caches.default.put(cacheKey, new Response(JSON.stringify(body), {
      headers: { "Content-Type": "application/json", "X-Cached-At": String(Date.now()) },
    }));
  } catch {
    // cache opcional
  }
  return json(request, body);
}

// ---------- Candles OHLC (Yahoo) para ações/ETFs no Termômetro ----------

const CANDLE_PERIODS = {
  "15M": { interval: "15m", range: "1mo", group: 1 },
  "1H": { interval: "1h", range: "6mo", group: 1 },
  "4H": { interval: "1h", range: "6mo", group: 4 },
  "1D": { interval: "1d", range: "1y", group: 1 },
  "1S": { interval: "1wk", range: "5y", group: 1 },
  "1M": { interval: "1mo", range: "max", group: 1 },
};
const CANDLE_SYMBOL_ALIAS = { PRATA: "SI=F", COBRE: "HG=F", OURO: "GC=F", URANIO: "URNM" };

function isValidCandle(candle) {
  if (!candle) return false;
  const open = Number(candle.open), high = Number(candle.high), low = Number(candle.low), close = Number(candle.close);
  return [open, high, low, close].every(Number.isFinite)
    && open > 0 && high > 0 && low > 0 && close > 0
    && high >= low
    && high >= Math.max(open, close)
    && low <= Math.min(open, close);
}

function buildCandles(raw, groupSize) {
  const result = raw && Array.isArray(raw.chart?.result) ? raw.chart.result[0] : null;
  if (!result) return null;
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const quote = result.indicators?.quote?.[0];
  if (!timestamps.length || !quote) return null;
  const opens = quote.open, highs = quote.high, lows = quote.low, closes = quote.close, volumes = quote.volume;
  const points = [];
  for (let i = 0; i < timestamps.length; i += 1) {
    let open = opens[i], high = highs[i], low = lows[i], close = closes[i];
    if (![open, high, low, close].every(Number.isFinite)) continue;
    if (open === 0 && high === 0 && low === 0 && close > 0) {
      // Yahoo sometimes emits the current daily/weekly/monthly bar with only
      // the close populated. Keep it as a coherent flat candle instead of
      // allowing zero to stretch the chart scale.
      open = high = low = close;
    }
    const candle = { open, high, low, close };
    if (!isValidCandle(candle)) continue;
    points.push({
      time: timestamps[i] * 1000,
      open, high, low, close,
      volume: Number.isFinite(volumes?.[i]) ? volumes[i] : 0,
    });
  }
  if (!points.length) return null;
  if (groupSize > 1) {
    const grouped = [];
    for (let i = 0; i < points.length; i += groupSize) {
      const chunk = points.slice(i, i + groupSize);
      if (!chunk.length) continue;
      grouped.push({
        time: chunk[0].time,
        open: chunk[0].open,
        high: Math.max(...chunk.map((c) => c.high)),
        low: Math.min(...chunk.map((c) => c.low)),
        close: chunk[chunk.length - 1].close,
        volume: chunk.reduce((s, c) => s + c.volume, 0),
      });
    }
    return grouped;
  }
  return points;
}

const CANDLE_CACHE_TTL_MS = 60 * 1000;

async function cachedCandlesBody(key) {
  try {
    const cached = await caches.default.match(`https://bitcoiniciantes-ia.workers.dev/_cache/candles/${key}`);
    if (!cached) return null;
    const stale = Date.now() - (Number(cached.headers.get("X-Cached-At")) || 0) > CANDLE_CACHE_TTL_MS;
    if (stale) return null;
    return cached.json();
  } catch {
    return null;
  }
}

async function storeCandlesBody(key, body) {
  try {
    const response = new Response(JSON.stringify(body), {
      headers: { "Content-Type": "application/json", "X-Cached-At": String(Date.now()) },
    });
    await caches.default.put(`https://bitcoiniciantes-ia.workers.dev/_cache/candles/${key}`, response);
  } catch {
    // cache opcional
  }
}

async function assetCandles(request, asset, period) {
  const symbol = String(asset || "").toUpperCase().trim().replace(/[^A-Z0-9^.\-=]/g, "").slice(0, 20);
  if (!symbol) return json(request, { error: "Informe asset." }, 400);
  const yahooSymbol = CANDLE_SYMBOL_ALIAS[symbol] || symbol;
  const periodKey = CANDLE_PERIODS[period] ? period : "1D";
  const cfg = CANDLE_PERIODS[periodKey];
  const cacheKey = `${symbol}|${periodKey}`;
  const cached = await cachedCandlesBody(cacheKey);
  if (cached && Array.isArray(cached.candles) && cached.candles.length && cached.candles.every(isValidCandle)) {
    return json(request, cached);
  }
  let candles = null;
  try {
    const response = await fetchWithTimeout(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=${cfg.interval}&range=${cfg.range}`);
    candles = buildCandles(await response.json(), cfg.group);
  } catch (error) {
    console.error(`candles-${symbol}-error`, error);
  }
  if (candles) candles = candles.slice(-130);
  const body = candles && candles.length
    ? { asset: symbol, symbol: yahooSymbol, pair: `${symbol}/USD`, source: "Yahoo Finance via Worker", updatedAt: Date.now(), period: periodKey, candles }
    : { asset: symbol, error: "Candles indisponíveis." };
  if (candles && candles.length) await storeCandlesBody(cacheKey, body);
  return json(request, body);
}

// ---------- Prompt: EstudeBitcoin (chat livre, sem mudança) ----------

function buildEstudeBitcoinPrompt(data) {
  const asset = asText(data.asset, 24).toUpperCase() || "BTC";
  const period = asText(data.period, 12) || "1D";
  const marketData = asText(data.marketData, 3000);
  const question = asText(data.question, 700);
  return {
    asset,
    period,
    messages: [
      {
        role: "system",
        content: "Voce e o Analista IA do EstudeBitcoin. Responda em portugues do Brasil, com clareza para iniciantes, tom prudente e sem recomendacao financeira personalizada. Use somente os dados fornecidos; quando faltar dado, diga isso de forma direta. Nao invente precos, indicadores ou noticias.\n\nRetorne SOMENTE em Markdown, exatamente nesta ordem, deixando uma linha em branco apos cada titulo:\n## Resumo\nUm paragrafo de no maximo 45 palavras.\n\n## Dados-chave\nDe 4 a 5 bullets curtos. Comece cada bullet com um rotulo em negrito, como **Preco atual:** ou **RSI:**. Priorize preco, variacao, nota/confianca, RSI, suporte/resistencia e volume quando existirem.\n\n## Riscos\nNo maximo 2 bullets; cite somente riscos sustentados pelos dados recebidos.\n\n## Proximo passo educativo\nNo maximo 2 bullets objetivos, ensinando o que observar ou estudar.\n\nCalibracao obrigatoria do RSI: abaixo de 30 = sobrevenda; de 30 ate abaixo de 45 = zona neutra-baixa; de 45 ate 55 = zona neutra; acima de 55 ate 70 = zona neutra-alta; acima de 70 = sobrecompra. Um RSI de 43,9 NAO e sobrevenda e nao significa reversao iminente. Use numeros no formato brasileiro e no maximo duas casas decimais.",
      },
      {
        role: "user",
        content: `Ativo: ${asset}\nPeriodo: ${period}\nDados de mercado: ${marketData || "Nao informado"}\nPergunta do usuario: ${question || "Explique o cenario atual com base nos dados."}`,
      },
    ],
  };
}

// ---------- Prompt: Termômetro (JSON estruturado) ----------

const TERMOMETRO_SYSTEM_PROMPT = `Você é o Analista Digital do Termômetro. Interprete os dados técnicos e as notícias recebidas.

Regras obrigatórias:
- Use SOMENTE os dados fornecidos. Nunca invente preços, indicadores, sinais ou notícias que não estejam nos dados.
- Cite pelo menos 2 sinais individuais pelo nome exato (campo "title" da lista de sinais), explicando como cada um pesa a favor ou contra o cenário.
- Se alguma notícia recebida for relevante para o período analisado, conecte-a à leitura em até 1 frase. Se nenhuma for relevante, não mencione notícias.
- Proibido usar frases genéricas e vagas como "sinais divididos entre tendência e força relativa" ou equivalentes — sempre aponte o sinal específico por trás da afirmação.
- Aponte também o que enfraquece ou contradiz o cenário (não seja unilateral).
- Nunca dê recomendação de compra/venda direta. É conteúdo educacional, não é conselho financeiro.
- Português do Brasil, tom direto e técnico, sem enrolação, sem markdown.

Responda SOMENTE com um JSON válido, sem nenhum texto fora dele, neste formato exato:
{
  "headline": "string curta, até 12 palavras",
  "scenario": "ALTA" | "BAIXA" | "NEUTRO" | "RISCO ELEVADO",
  "summary": "string, até 90 palavras, um parágrafo só",
  "strategy": ["2 a 3 itens curtos, ações/condições a observar"],
  "risks": ["1 a 3 itens curtos"],
  "invalidation": "string curta: o que invalidaria essa leitura"
}`;

function formatSignals(signals) {
  if (!Array.isArray(signals) || !signals.length) return "Nenhum sinal individual recebido.";
  return signals
    .slice(0, 12)
    .map((s) => `- ${asText(s?.title, 60) || "?"} [${asText(s?.group, 30) || "?"}] nota ${Number.isFinite(s?.score) ? s.score : "?"}: ${asText(s?.summary, 140)}`)
    .join("\n");
}

function formatNews(items) {
  if (!items?.length) return "Nenhuma notícia relevante encontrada nas últimas horas.";
  return items.map((n) => {
    const summary = asText(n.description, 260);
    return `- ${asText(n.title, 140)} (${asText(n.source, 40)})${summary ? `: ${summary}` : ""}`;
  }).join("\n");
}

function formatTermometroContext(data, news) {
  const multiRsi = data.multiRsi
    ? `RSI geral: ${num(data.multiRsi.general)} (alta: ${num(data.multiRsi.bullCount)} / baixa: ${num(data.multiRsi.bearCount)}, sinal: ${asText(data.multiRsi.signal, 30)})`
    : "RSI multi-período: não informado";
  return [
    `Ativo: ${asText(data.asset, 24) || "?"}`,
    `Período: ${asText(data.period, 12) || "?"}`,
    `Preço atual: ${num(data.currentPrice)}`,
    `Nota (score, -100 a 100): ${num(data.score)}`,
    `Confiança (concordância dos sinais, %): ${num(data.confidence)}`,
    `Variação recente (%): ${num(data.change)}`,
    `Suporte: ${num(data.support)} | Resistência: ${num(data.resistance)}`,
    `Entrada condicional: ${num(data.entry)} | Stop: ${num(data.stop)} | Alvo: ${num(data.target)}`,
    `Volume relativo à média: ${num(data.volumeRatio)}x`,
    multiRsi,
    "",
    "Sinais individuais:",
    formatSignals(data.signals),
    "",
    "Notícias recentes do ativo:",
    formatNews(news),
  ].join("\n");
}

function buildTermometroPrompt(data, news) {
  const localScenario = asText(data?.localPreview?.scenario, 20).toUpperCase();
  const requiredScenario = SCENARIOS.has(localScenario) ? localScenario : null;
  return {
    asset: asText(data.asset, 24).toUpperCase() || "BTC",
    period: asText(data.period, 12) || "1D",
    requiredScenario,
    messages: [
      { role: "system", content: TERMOMETRO_SYSTEM_PROMPT },
      { role: "user", content: `Cenario oficial calculado pelo Termometro: ${requiredScenario || "nao informado"}. O campo scenario, o headline, o summary, a estrategia, os riscos e a invalidacao DEVEM ser coerentes com esse cenario oficial. Nao escolha outro cenario. Para preços, níveis e propor��es, use formato brasileiro com no m�ximo 2 casas decimais, como 66.123,23.` },
      { role: "user", content: `Dados do Termômetro:\n${formatTermometroContext(data, news)}\n\nResponda SOMENTE com o JSON pedido.` },
    ],
  };
}

function parseTermometroAnalysis(raw) {
  if (!raw) return null;
  try {
    // alguns modelos ainda envolvem o JSON em ```json ... ``` mesmo em modo estruturado
    const cleaned = raw.trim().replace(/^```json/i, "").replace(/^```/, "").replace(/```$/, "").trim();
    const obj = JSON.parse(cleaned);
    const ok =
      typeof obj.headline === "string" &&
      SCENARIOS.has(obj.scenario) &&
      typeof obj.summary === "string" &&
      Array.isArray(obj.strategy) && obj.strategy.every((s) => typeof s === "string") &&
      Array.isArray(obj.risks) && obj.risks.every((s) => typeof s === "string") &&
      typeof obj.invalidation === "string";
    return ok ? obj : null;
  } catch {
    return null;
  }
}

function boundedText(value, fallback, maxLength) {
  const text = asText(value, maxLength);
  return text || fallback;
}
function boundedItems(value, fallback, maxItems = 3) {
  if (!Array.isArray(value)) return fallback;
  const items = value.map((item) => asText(item, 180)).filter(Boolean).slice(0, maxItems);
  return items.length ? items : fallback;
}
function normalizeScenarioText(value) {
  return asText(value, 2400).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function contradictsScenario(value, scenario) {
  const text = normalizeScenarioText(value);
  const bearish = /\b(?:tendencia|cenario|vies|direcao|movimento|pressao)\s+(?:de\s+)?(?:baixa|baixista)\b|\bem baixa\b/.test(text);
  const bullish = /\b(?:tendencia|cenario|vies|direcao|movimento|pressao)\s+(?:de\s+)?(?:alta|altista)\b|\bem alta\b/.test(text);
  if (scenario === "NEUTRO") return bearish || bullish;
  if (scenario === "ALTA") return bearish || /\bcenario neutro\b|\bsem direcao\b/.test(text);
  if (scenario === "BAIXA") return bullish || /\bcenario neutro\b|\bsem direcao\b/.test(text);
  return false;
}

// ---------- Provedores ----------

async function fetchAiProvider(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_PROVIDER_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
async function generateWithGemini(env, messages, { jsonMode = false } = {}) {
  if (!env.GEMINI_API_KEY) return null;
  const response = await fetchAiProvider(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${env.GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: messages
          .filter((message) => message.role !== "system")
          .map((message) => ({ role: "user", parts: [{ text: message.content }] })),
        systemInstruction: { parts: [{ text: messages[0].content }] },
        generationConfig: {
          temperature: 0.35,
          maxOutputTokens: 900,
          ...(jsonMode ? { responseMimeType: "application/json" } : {}),
        },
      }),
    },
  );
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`gemini-${response.status} - Google Payload: ${errorText}`);
  }
  const payload = await response.json();
  return asText(payload?.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join(""), 6000);
}

async function generateWithGroq(env, messages, { jsonMode = false } = {}) {
  if (!env.GROQ_API_KEY) return null;
  const response = await fetchAiProvider("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.GROQ_API_KEY}` },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages,
      temperature: 0.35,
      max_tokens: 900,
      ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
  });
  if (!response.ok) throw new Error(`groq-${response.status}`);
  const payload = await response.json();
  return asText(payload?.choices?.[0]?.message?.content, 6000);
}

function buildFinAiPrompt(data) {
  const question = asText(data?.question, 1000)
  const context = asText(JSON.stringify(data?.context || {}), 9000)
  return {
    messages: [
      { role: "system", content: "Voce e o assistente financeiro do FinAI. Responda em portugues do Brasil, com clareza, sem inventar dados e sem prometer resultados. Use somente o contexto fornecido. Inclua um aviso breve quando a resposta envolver decisao financeira." },
      { role: "user", content: `Contexto financeiro: ${context}\n\nPergunta: ${question}` },
    ],
  }
}
const FIREBASE_JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));

async function verifyFirebaseUser(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token || !env.FIREBASE_PROJECT_ID) return null;
  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
      audience: env.FIREBASE_PROJECT_ID,
    });
    return typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  } catch (error) {
    console.error("firebase-token-error", error);
    return null;
  }
}

async function uploadInvoice(request, env) {
  const userId = await verifyFirebaseUser(request, env);
  if (!userId) return json(request, { error: "Autenticacao Firebase invalida." }, 401);
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json(request, { error: "Supabase nao configurado no Worker." }, 503);

  const form = await request.formData();
  const file = form.get("file");
  const transactionId = String(form.get("transactionId") || "");
  if (!(file instanceof File) || !transactionId) return json(request, { error: "Envie o arquivo e o ID da transacao." }, 400);
  const allowedTypes = new Set(["image/jpeg", "image/png", "application/pdf"]);
  if (!allowedTypes.has(file.type)) return json(request, { error: "Tipo de nota fiscal nao permitido." }, 415);
  if (file.size > 5 * 1024 * 1024) return json(request, { error: "A nota fiscal deve ter no maximo 5 MB." }, 413);
  if (!/^[A-Za-z0-9_-]{8,120}$/.test(transactionId)) return json(request, { error: "ID de transacao invalido." }, 400);

  const originalName = String(form.get("fileName") || file.name || "nota-fiscal");
  const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120);
  const path = `usuarios/${userId}/notas-fiscais/${transactionId}-${safeName}`;
  const endpoint = `${env.SUPABASE_URL.replace(/\/$/, "")}/storage/v1/object/notas-fiscais/${path.split("/").map(encodeURIComponent).join("/")}`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": file.type,
      "x-upsert": "false",
    },
    body: await file.arrayBuffer(),
  });
  if (!response.ok) {
    const detail = await response.text();
    console.error("supabase-upload-error", response.status, detail);
    return json(request, { error: "Nao foi possivel armazenar a nota fiscal." }, 502);
  }
  return json(request, { ok: true, path, name: originalName });
}
// ---------- Handler ----------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request) });

    if (request.method === "GET" && url.pathname === "/health") {
      return json(request, { ok: true, service: "bitcoiniciantes-ia", providers: ["gemini", "groq"] });
    }
    if (request.method === "GET" && (url.pathname === "/v1/news" || url.pathname === "/api/asset-news")) {
      return assetNews(request, url.searchParams.get("asset"));
    }
    if (request.method === "GET" && url.pathname === "/api/quote") {
      return assetQuote(request, url.searchParams.get("asset"));
    }
    if (request.method === "GET" && url.pathname === "/api/quotes") {
      return assetQuotes(request);
    }
    if (request.method === "GET" && url.pathname === "/api/fundamentals") {
      return assetFundamentals(request, url.searchParams.get("symbol"), env);
    }
    if (request.method === "GET" && url.pathname === "/api/tickers/search") {
      return assetTickerSearch(request, url.searchParams.get("name"), env);
    }
    if (request.method === "GET" && url.pathname === "/api/candles") {
      return assetCandles(request, url.searchParams.get("asset"), url.searchParams.get("period"));
    }

    if ((request.method === "GET" || request.method === "POST") && url.pathname === "/api/public-markers") {
      return publicMarkers(request, url, env);
    }
    if ((request.method === "GET" || request.method === "POST") && url.pathname === "/api/public-positions") {
      return publicPositions(request, url, env);
    }    const isTermometro = url.pathname === "/api/ai-analysis";
    const isEstudeBitcoin = url.pathname === "/v1/analyze";
    if (request.method === "POST" && url.pathname === "/v1/finai-invoice") return uploadInvoice(request, env);
    const isFinAi = url.pathname === "/v1/finai-assistant";
    if (request.method !== "POST" || (!isTermometro && !isEstudeBitcoin && !isFinAi)) {
      return json(request, { error: "Rota nao encontrada." }, 404);
    }

    let data;
    try {
      data = await request.json();
    } catch {
      return json(request, { error: "Envie um JSON valido." }, 400);
    }

    if (isFinAi) {
      const prompt = buildFinAiPrompt(data || {})
      const providers = [
        { name: "gemini", model: GEMINI_MODEL, run: () => generateWithGemini(env, prompt.messages) },
        { name: "groq", model: GROQ_MODEL, run: () => generateWithGroq(env, prompt.messages) },
      ]
      for (const provider of providers) {
        try {
          const answer = await provider.run()
          if (answer) return json(request, { provider: provider.name, model: provider.model, answer })
        } catch (error) { console.error(`${provider.name}-finai-error`, error) }
      }
      return json(request, { error: "Nenhum provedor de IA esta disponivel agora." }, 503)
    }
    if (isEstudeBitcoin) {
      const prompt = buildEstudeBitcoinPrompt(data || {});
      const providers = [
        { name: "gemini", model: GEMINI_MODEL, run: () => generateWithGemini(env, prompt.messages) },
        { name: "groq", model: GROQ_MODEL, run: () => generateWithGroq(env, prompt.messages) },
      ];
      for (const provider of providers) {
        try {
          const analysis = await provider.run();
          if (!analysis) continue;
          return json(request, {
            provider: provider.name,
            model: provider.model,
            asset: prompt.asset,
            period: prompt.period,
            analysis,
            disclaimer: "Conteudo educativo; nao constitui recomendacao de investimento.",
          });
        } catch (error) {
          console.error(`${provider.name}-error`, error);
        }
      }
      return json(request, { error: "Nenhum provedor de IA esta disponivel agora." }, 503);
    }

    // ---- Termômetro ----
    const local = data?.localPreview || {};
    const news = await Promise.race([
      fetchAssetNewsItems(data?.asset),
      new Promise((resolve) => setTimeout(() => resolve([]), 5000)),
    ]);
    const prompt = buildTermometroPrompt(data || {}, news);
    const providers = [
      { name: "gemini", run: () => generateWithGemini(env, prompt.messages, { jsonMode: true }) },
      { name: "groq", run: () => generateWithGroq(env, prompt.messages, { jsonMode: true }) },
    ];

    for (const provider of providers) {
      try {
        const raw = await provider.run();
        if (!raw) continue;
        const parsed = parseTermometroAnalysis(raw);
        if (!parsed) continue;
        if (prompt.requiredScenario && parsed.scenario !== prompt.requiredScenario) {
          console.warn(`${provider.name}-scenario-mismatch`, { expected: prompt.requiredScenario, received: parsed.scenario });
          continue;
        }
        const narrative = [parsed.summary, ...parsed.strategy, ...parsed.risks, parsed.invalidation].join(" ");
        if (prompt.requiredScenario && contradictsScenario(narrative, prompt.requiredScenario)) {
          console.warn(`${provider.name}-narrative-mismatch`, { expected: prompt.requiredScenario });
          continue;
        }
        // Fallback campo-a-campo: usa o que a IA gerou; se algo faltar ou vier
        // malformado, cai de volta pro template local só naquele campo.
        return json(request, {
          headline: boundedText(local.headline, `${prompt.asset} em ${prompt.period}`, 120),
          scenario: prompt.requiredScenario || parsed.scenario || "NEUTRO",
          summary: boundedText(parsed?.summary, local.summary || "", 700),
          strategy: boundedItems(parsed?.strategy, local.strategy || []),
          risks: boundedItems(parsed?.risks, local.risks || []),
          invalidation: boundedText(parsed?.invalidation, local.invalidation || "", 240),
          provider: provider.name,
          generatedAt: new Date().toISOString(),
        });
      } catch (error) {
        console.error(`${provider.name}-error`, error);
      }
    }

    // Nenhum provedor respondeu: devolve o template local puro, mas sinaliza
    // isso pro front-end (o AiAnalysisCard pode usar esse campo se quiser
    // avisar o usuário que a IA não confirmou a leitura).
    return json(request, { ...local, provider: null, degraded: true, generatedAt: new Date().toISOString() });
  },
};
