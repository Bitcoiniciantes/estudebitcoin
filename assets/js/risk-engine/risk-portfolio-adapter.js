/** Ponte única ticker → motor de carteira. */
(function (global, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(global);
  else global.RiskPortfolioAdapter = factory(global);
})(typeof globalThis !== "undefined" ? globalThis : this, function (host) {
  "use strict";
  var state = null, quotes = {}, listeners = [], attached = false, lastSignature = "";
  function normalize(symbol) { return host.BI && host.BI.normalizeSymbol ? host.BI.normalizeSymbol(symbol) : String(symbol || "").trim().toUpperCase().replace(/USDT$/, ""); }
  function marketOf(value) { return String(value || "CRYPTO").toUpperCase() === "STOCKS" ? "STOCKS" : "CRYPTO"; }
  function keyFor(symbol, market) { return marketOf(market) + ":" + normalize(symbol); }
  function engine() { if (host.RiskPortfolioEngine) return host.RiskPortfolioEngine; if (typeof require === "function") return require("./risk-portfolio-engine.js"); throw new Error("RiskPortfolioEngine não carregado."); }
  function notify(result) { listeners.slice().forEach(function (fn) { try { fn(result); } catch (e) {} }); }
  /* Compatibilidade de leitura: mantém também a sigla pura para CRIPTO.
     STOCKS nunca ocupa a sigla pura, então não há colisão entre mercados. */
  function compatQuotes() {
    var out = {};
    Object.keys(quotes).forEach(function (key) {
      out[key] = quotes[key];
      if (key.indexOf("CRYPTO:") === 0) out[key.slice(7)] = quotes[key];
    });
    return out;
  }
  function quoteFor(market, symbol) {
    return quotes[keyFor(symbol, market)] || null;
  }
  function snapshot() {
    if (!state) return null;
    var positions = state.positions.map(function (p) {
      var market = marketOf(p.market), symbol = normalize(p.symbol), quote = quoteFor(market, symbol);
      return Object.assign({}, p, { market: market, symbol: symbol,
        currentPrice: quote && Number.isFinite(quote.price) && quote.price > 0 ? quote.price : null });
    });
    var sig = JSON.stringify(positions.map(function (p) {
      var q = quoteFor(p.market, p.symbol);
      return [p.market + ":" + p.symbol, p.currentPrice, q && q.stale ? 1 : 0];
    }));
    if (sig === lastSignature) return null;
    lastSignature = sig;
    var input = { referenceBalance: state.referenceBalance, referencePrices: state.referencePrices, positions: positions };
    if (state.equityBasis) input.equityBasis = state.equityBasis;
    var result = engine().calculate(input);
    result.quotes = compatQuotes();
    result.missingQuotes = result.success ? result.missingQuoteKeys : positions.filter(function (p) { return !p.currentPrice; }).map(function (p) { return p.market + ":" + p.symbol; });
    notify(result); return result;
  }
  function configure(next) { state = next && typeof next === "object" ? next : null; lastSignature = ""; return snapshot(); }
  function onTicker(event) {
    var d = event && event.detail, p = d && Number(d.price), symbol = normalize(d && d.symbol), market = marketOf(d && d.market);
    if (!symbol || !Number.isFinite(p) || p <= 0) return;
    quotes[keyFor(symbol, market)] = { price: p, timestamp: d.timestamp || null,
      marketTimestamp: d.marketTimestamp || null, marketState: d.marketState || "UNKNOWN",
      timeKnown: d.timeKnown === true, source: d.source || "ticker", stale: d.stale === true, market: market };
    snapshot();
  }
  function attach() { if (!attached && host.addEventListener) { host.addEventListener("estudebitcoin:ticker-price", onTicker); attached = true; } return attached; }
  function detach() { if (attached && host.removeEventListener) host.removeEventListener("estudebitcoin:ticker-price", onTicker); attached = false; }
  /* Marca atraso e força reavaliação: o preço pode ser o mesmo, mas o
     indicador visual de atraso mudou. */
  function markStale(symbol, market) {
    var key = keyFor(symbol, market);
    if (!quotes[key]) return false;
    quotes[key].stale = true;
    lastSignature = "";
    snapshot();
    return true;
  }
  return { configure: configure, attach: attach, detach: detach, onResult: function (fn) { if (typeof fn === "function") listeners.push(fn); return fn; }, offResult: function (fn) { listeners = listeners.filter(function (x) { return x !== fn; }); }, getQuotes: compatQuotes, getQuote: function (symbol, market) { return quoteFor(market, symbol); }, getSnapshot: snapshot, normalizeSymbol: normalize, markStale: markStale, assetKey: keyFor };
});
