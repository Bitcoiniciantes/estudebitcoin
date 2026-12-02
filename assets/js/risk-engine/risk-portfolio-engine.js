/** Motor puro do painel multicripto. Não representa uma liquidação oficial. */
(function (global, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else global.RiskPortfolioEngine = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  var RISK_THRESHOLDS = { LOW: 30, ATTENTION: 15, ELEVATED: 5 };
  function finitePositive(n) { return typeof n === "number" && Number.isFinite(n) && n > 0; }
  function finite(n) { return typeof n === "number" && Number.isFinite(n); }
  function fmt2(n) { return finite(n) ? n.toFixed(2).replace(".", ",") : "—"; }
  function fail(code, message) { return { success: false, code: code, message: message }; }
  function riskState(distance) {
    if (!finite(distance)) return "INDETERMINADO";
    if (distance > RISK_THRESHOLDS.LOW) return "BAIXO NO CENÁRIO";
    if (distance > RISK_THRESHOLDS.ATTENTION) return "ATENÇÃO";
    if (distance > RISK_THRESHOLDS.ELEVATED) return "ELEVADO";
    return "CRÍTICO";
  }
  function marketOf(value) { return String(value || "CRYPTO").toUpperCase() === "STOCKS" ? "STOCKS" : "CRYPTO"; }
  function assetKey(market, symbol) { return marketOf(market) + ":" + symbol; }
  function has(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
  /* Referências: identidade canônica market:symbol. Payloads antigos guardam
     CRIPTO pela sigla pura (BTC); STOCKS sempre usa STOCKS:NVDA. */
  function lookupRef(ref, market, symbol) {
    var key = assetKey(market, symbol);
    if (has(ref, key) && finitePositive(ref[key])) return ref[key];
    if (marketOf(market) === "CRYPTO" && has(ref, symbol) && finitePositive(ref[symbol])) return ref[symbol];
    return null;
  }
  function validatePosition(p, i) {
    if (!p || typeof p !== "object" || typeof p.symbol !== "string" || !p.symbol ||
      (p.side !== "LONG" && p.side !== "SHORT") || !finitePositive(p.quantity) ||
      !finitePositive(p.averagePrice)) {
      return "Posição inválida no índice " + i + ".";
    }
    return null;
  }
  function calculate(input) {
    if (!input || typeof input !== "object" || !finite(input.referenceBalance) || input.referenceBalance < 0) {
      return fail("INVALID_BALANCE", "Saldo de referência deve ser finito e maior ou igual a zero.");
    }
    var positions = input.positions;
    if (!Array.isArray(positions) || positions.length > 10) return fail("INVALID_POSITIONS", "Informe de zero a dez posições válidas.");
    var ref = input.referencePrices && typeof input.referencePrices === "object" ? input.referencePrices : {};
    var depositedBasis = input.equityBasis === "deposited";
    /* Preço 0 só é cotação válida em cenário simulado (-100%): uma cotação
       real de mercado zero continua sendo tratada como indisponível. */
    var allowZeroPrice = input.allowZeroPrice === true;
    var results = [], pnlTotal = 0, variationAfterReference = 0, exposure = 0, directionalExposure = 0;
    var longExposure = 0, shortExposure = 0, quoteCount = 0;
    for (var i = 0; i < positions.length; i++) {
      var p = positions[i], invalid = validatePosition(p, i);
      if (invalid) return fail("INVALID_POSITION", invalid);
      var market = marketOf(p.market), key = assetKey(market, p.symbol);
      var sign = p.side === "LONG" ? 1 : -1;
      var quoted = finite(p.currentPrice) && (p.currentPrice > 0 || (allowZeroPrice && p.currentPrice === 0));
      var storedRef = lookupRef(ref, market, p.symbol);
      var hasStoredRef = storedRef !== null;
      var refBasis = depositedBasis ? p.averagePrice : (hasStoredRef ? storedRef : p.averagePrice);
      var reportedRef = depositedBasis ? p.averagePrice : (hasStoredRef ? storedRef : null);
      var value = quoted ? p.quantity * p.currentPrice : null;
      var pnl = quoted ? sign * p.quantity * (p.currentPrice - p.averagePrice) : null;
      var changeSinceReference = quoted ? sign * p.quantity * (p.currentPrice - refBasis) : null;
      if (quoted) {
        quoteCount += 1;
        pnlTotal += pnl;
        variationAfterReference += changeSinceReference;
        exposure += Math.abs(value);
        directionalExposure += sign * value;
        if (sign > 0) longExposure += Math.abs(value); else shortExposure += Math.abs(value);
      }
      results.push({ symbol: p.symbol, market: market, key: key, side: p.side, quantity: p.quantity,
        averagePrice: p.averagePrice, currentPrice: quoted ? p.currentPrice : null, quoted: quoted,
        marketValue: value, pnl: pnl, pnlPercent: quoted ? (pnl / (p.quantity * p.averagePrice)) * 100 : null,
        referencePrice: reportedRef, changeSinceReference: changeSinceReference });
    }
    var totalCount = results.length;
    var quotesComplete = quoteCount === totalCount;
    var equity = input.referenceBalance + variationAfterReference;
    var leverage = quotesComplete && equity > 0 ? exposure / equity : null;
    var additionalLoss = quotesComplete ? (equity > 0 ? equity : 0) : null;
    var direction = quotesComplete ? (directionalExposure > 0 ? "LONG" : directionalExposure < 0 ? "SHORT" : (totalCount ? "NEUTRO" : null)) : null;
    var hedge = quotesComplete && direction === "NEUTRO" && exposure > 0;
    var rawDistance = quotesComplete && equity > 0 && directionalExposure !== 0
      ? (equity / Math.abs(directionalExposure)) * 100 : null;
    var distanceExceeds100 = rawDistance !== null && rawDistance > 100;
    var adverseDistancePercent = null;
    var adverseExceeds100 = false;
    if (quotesComplete && equity > 0 && exposure > 0) {
      adverseDistancePercent = (equity / exposure) * 100;
      adverseExceeds100 = adverseDistancePercent > 100 && direction !== "SHORT";
    }
    // Divergente: residual de hedge material (gross - |net|) acima do limiar.
    // Posicoes predominantemente direcionais com hedge residual insignificante
    // nao devem disparar risco divergente (critério objetivo, BLOCO 1).
    var divergentRiskEpsilon = 0.01;
    var residualHedge = exposure - Math.abs(directionalExposure);
    var divergentRisk = quotesComplete && equity > 0 && exposure > 0 && residualHedge > 0 && residualHedge > exposure * divergentRiskEpsilon;
    var uniformDirection = direction === "LONG" ? "queda" : direction === "SHORT" ? "alta" : null;
    /* LONG: uma queda uniforme de 100% só reduz a exposição líquida até o seu
       tamanho; acima de 100% o patrimônio não chega a zero nesse cenário.
       SHORT: altas acima de 100% são possíveis, então o percentual real é
       informado (nunca truncado). */
    var uniformDropToZero = null;
    if (rawDistance !== null) {
      if (direction === "LONG") uniformDropToZero = rawDistance > 100 ? null : rawDistance;
      else if (direction === "SHORT") uniformDropToZero = rawDistance;
    }
    var note = null;
    if (!quotesComplete) note = "Métricas consolidadas incompletas: " + quoteCount + " de " + totalCount + " cotações.";
    else if (equity <= 0) note = "Patrimônio teórico ≤ 0: possível liquidação. A liquidação efetiva depende das regras da corretora.";
    else if (hedge) note = "Carteira direcionalmente neutra (hedge): alavancagem bruta de " + (leverage === null ? "—" : fmt2(leverage)) + "x; movimentos divergentes entre ativos podem gerar perdas.";
    else if (direction === "LONG" && distanceExceeds100) note = "Distância teórica de " + fmt2(rawDistance) + "%: uma queda uniforme de até 100% não esgota integralmente o patrimônio.";
    else if (direction === "SHORT" && distanceExceeds100) note = "Alta uniforme de " + fmt2(rawDistance) + "% até patrimônio zero; altas acima de 100% são possíveis.";
    var state;
    if (!quotesComplete) state = "INDETERMINADO";
    else if (equity <= 0) state = "POSSÍVEL LIQUIDAÇÃO";
    else if (hedge) state = "NEUTRO (HEDGE)";
    else state = riskState(rawDistance);
    return { success: true, positions: results, investedTotal: results.reduce(function (sum, p) { return sum + p.quantity * p.averagePrice; }, 0),
      marketValue: results.reduce(function (sum, p) { return sum + (p.marketValue === null ? 0 : p.marketValue); }, 0),
      pnlTotal: pnlTotal, exposure: exposure, longExposure: longExposure, shortExposure: shortExposure,
      netExposure: directionalExposure, directionalExposure: directionalExposure,
      referenceBalance: input.referenceBalance, variationAfterReference: variationAfterReference, equity: equity, leverage: leverage,
      grossLeverage: leverage, additionalLossSupported: additionalLoss, uniformDropToZero: uniformDropToZero,
      uniformDistancePercent: uniformDropToZero, uniformDistanceRaw: rawDistance, uniformDirection: uniformDirection,
      distanceExceeds100: distanceExceeds100, direction: direction, hedge: hedge,
      adverseDistancePercent: adverseDistancePercent, adverseExceeds100: adverseExceeds100, divergentRisk: divergentRisk,
      riskState: state, riskNote: note, possibleLiquidation: quotesComplete && equity <= 0, liquidationModel: "THEORETICAL",
      quotesComplete: quotesComplete, quoteCount: quoteCount, validQuoteCount: quoteCount, positionCount: totalCount,
      missingQuoteKeys: results.filter(function (p) { return !p.quoted; }).map(function (p) { return p.key; }),
      referenceComplete: depositedBasis ? true : results.every(function (p) { return p.referencePrice !== null; }),
      equityBasis: depositedBasis ? "deposited" : (input.equityBasis || "reference") };
  }
  function simulate(input, changes) {
    var base = calculate(input); if (!base.success) return base;
    changes = changes && typeof changes === "object" ? changes : {};
    var invalid = null;
    var altered = input.positions.map(function (p) {
      var market = marketOf(p.market), key = assetKey(market, p.symbol), raw;
      if (has(changes, key)) raw = changes[key];
      else if (market === "CRYPTO" && has(changes, p.symbol)) raw = changes[p.symbol];
      var pct = 0;
      if (raw !== undefined) {
        if (raw === null || raw === "" || typeof raw === "boolean") {
          invalid = invalid || "Variação inválida para " + p.symbol + ".";
          return Object.assign({}, p, { market: market });
        }
        pct = Number(raw);
        if (!Number.isFinite(pct) || pct < -100) {
          invalid = invalid || "Variação deve ser finita e maior ou igual a -100%.";
          return Object.assign({}, p, { market: market });
        }
      }
      return Object.assign({}, p, { market: market,
        currentPrice: finitePositive(p.currentPrice) ? p.currentPrice * (1 + pct / 100) : p.currentPrice });
    });
    if (invalid) return fail("INVALID_SIMULATION", invalid);
    var simulated = calculate(Object.assign({}, input, { positions: altered, allowZeroPrice: true }));
    if (!simulated.success) return simulated;
    simulated.baseEquity = base.equity;
    simulated.additionalPnl = simulated.equity - base.equity;
    return simulated;
  }
  function criticalPrice(input, symbol) {
    var base = calculate(input); if (!base.success) return base;
    /* Aceita a identidade canônica market:symbol e, por compatibilidade, a
       sigla pura quando ela é inequívoca. */
    var wanted = String(symbol || "");
    var matches = input.positions.filter(function (x) { return assetKey(x.market, x.symbol) === wanted; });
    if (!matches.length) matches = input.positions.filter(function (x) { return x.symbol === wanted; });
    var p = matches[0];
    if (!p) return fail("UNKNOWN_POSITION", "Posição não encontrada.");
    if (matches.length > 1) return fail("AMBIGUOUS_POSITION", "Use market:symbol (ex.: CRYPTO:BTC ou STOCKS:BTC).");
    if (!finitePositive(p.currentPrice)) return fail("QUOTE_UNAVAILABLE", "Cotação indisponível para a posição.");
    if (!(base.equity > 0)) {
      return { success: true, symbol: p.symbol, market: marketOf(p.market), key: assetKey(marketOf(p.market), p.symbol), price: null, direction: null, message: "Equidade não positiva: preço crítico indisponível (posição liquidada/negativa)." };
    }
    var price = p.side === "LONG" ? p.currentPrice - base.equity / p.quantity : p.currentPrice + base.equity / p.quantity;
    if (p.side === "LONG" && price < 0) return { success: true, symbol: p.symbol, market: marketOf(p.market), key: assetKey(p.market, p.symbol), price: null, message: "Não atinge o limite com queda isolada de até 100%." };
    return { success: true, symbol: p.symbol, market: marketOf(p.market), key: assetKey(p.market, p.symbol), price: price, direction: p.side === "LONG" ? "queda" : "alta" };
  }
  function addPurchase(position, quantity, price) {
    if (!position || !finitePositive(position.quantity) || !finitePositive(position.averagePrice) || !finitePositive(quantity) || !finitePositive(price)) return null;
    var totalQuantity = position.quantity + quantity;
    return Object.assign({}, position, { quantity: totalQuantity, averagePrice: ((position.quantity * position.averagePrice) + (quantity * price)) / totalQuantity });
  }
  return { calculate: calculate, simulate: simulate, criticalPrice: criticalPrice, addPurchase: addPurchase,
    RISK_THRESHOLDS: RISK_THRESHOLDS, assetKey: assetKey, marketOf: marketOf };
});
