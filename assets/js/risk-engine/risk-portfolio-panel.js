/** Interface e sincronização do Risk Engine Multicripto. */
(function (global, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(global);
  else { global.RiskPortfolioPanel = factory(global); if (global.document) global.document.readyState === "loading" ? global.document.addEventListener("DOMContentLoaded", global.RiskPortfolioPanel.bind) : global.RiskPortfolioPanel.bind(); }
})(typeof globalThis !== "undefined" ? globalThis : this, function (host) {
  "use strict";
  var PANEL = "risk_portfolio", VERSION = 3, MAX = 10, positions = [], balance = 0, referenceAt = null, referencePrices = {}, initial = null, power = null, last = null, bound = false, uid = null, sessionGeneration = null, lastPullRequestId = 0, lastMutationAt = null, rowsSignature = null, demo = false, activeMarket = "CRYPTO", stocksFetchAt = 0, restoreIssue = null;
  var FALLBACK_KEY = "eb_panel_risk_portfolio";
  var STOCK_WORKER = "https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/quotes";
  var OPEN_QUOTE_MAX_AGE_MS = 20 * 60 * 1000, CLOSED_QUOTE_MAX_AGE_MS = 4 * 24 * 60 * 60 * 1000;
  /* Demonstração: só cripto (sem ações). Não é salva até o usuário editar. */
  var DEMO = [
    { symbol: "AVAX", side: "LONG", quantity: 109.5678, averagePrice: 8.21 },
    { symbol: "ETH", side: "LONG", quantity: 0.25273989, averagePrice: 1978.32 },
    { symbol: "LINK", side: "LONG", quantity: 126.1869, averagePrice: 9.906 },
    { symbol: "BTC", side: "LONG", quantity: 0.03489119, averagePrice: 65919.21 },
    { symbol: "SOL", side: "LONG", quantity: 13.2609, averagePrice: 80.16 }
  ];
  var COINS = {
    BTC: { name: "Bitcoin", color: "#f7931a" },
    ETH: { name: "Ethereum", color: "#8a9cf7" },
    SOL: { name: "Solana", color: "#b57bff" },
    LINK: { name: "Chainlink", color: "#4f7cf6" },
    AVAX: { name: "Avalanche", color: "#e84142" },
    RENDER: { name: "Render", color: "#c084fc" },
    PAXG: { name: "Pax Gold", color: "#f5c451" }
  };
  var STOCKS = {
    AAPL: { name: "Apple", color: "#9db6c2" }, AMD: { name: "AMD", color: "#ed1c24" }, GOOGL: { name: "Alphabet", color: "#60a5fa" }, META: { name: "Meta", color: "#60a5fa" },
    MSFT: { name: "Microsoft", color: "#60a5fa" }, MSTR: { name: "Strategy", color: "#ef4444" }, NVDA: { name: "NVIDIA", color: "#76b900" }, TSLA: { name: "Tesla", color: "#ef4444" }
  };
  var RISK_CLASS = {
    "BAIXO NO CENÁRIO": "rp-risk-baixo-no-cenario",
    "ATENÇÃO": "rp-risk-atencao",
    "ELEVADO": "rp-risk-elevado",
    "CRÍTICO": "rp-risk-critico",
    "POSSÍVEL LIQUIDAÇÃO": "rp-risk-critico",
    "NEUTRO (HEDGE)": "rp-risk-neutro",
    "INDETERMINADO": "rp-risk-indeterminado"
  };
  var RISK_TONE = {
    "BAIXO NO CENÁRIO": "green",
    "ATENÇÃO": "amber",
    "ELEVADO": "red",
    "CRÍTICO": "red",
    "POSSÍVEL LIQUIDAÇÃO": "red",
    "NEUTRO (HEDGE)": "neutral",
    "INDETERMINADO": "neutral"
  };
  function $(s) { return document.querySelector(s); }
  /* Parser pt-BR do painel. Mesma regra de milhar de parseMoeda
     (risk-engine-panel.js): vírgula = decimal e pontos em grupos de três são
     milhares; sem vírgula, "3.000" e "1.234.567" são milhares; "3000.12" e
     "0.03489119" são decimais. O tipo do campo decide o limite de casas e a
     validação: quantidade aceita até 8 decimais; percentual aceita negativos.
     Entrada vazia/inválida vira NaN — nunca 0 silencioso. */
  function parsePtNumber(value, kind) {
    var s = String(value == null ? "" : value).trim();
    if (!s) return NaN;
    s = s.replace(/[\s\u00a0\u202f]/g, "");
    var n;
    if (s.indexOf(",") !== -1) {
      if (!/^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+),\d+$/.test(s)) return NaN;
      n = Number(s.replace(/\./g, "").replace(",", "."));
    } else if (/^[+-]?[1-9]\d{0,2}(?:\.\d{3})+$/.test(s)) {
      n = Number(s.replace(/\./g, ""));
    } else if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(s)) {
      n = Number(s);
    } else {
      return NaN;
    }
    if (!Number.isFinite(n)) return NaN;
    if (kind === "quantity") {
      var decimals = (s.split(/[.,]/).pop() || "").length;
      if (s.indexOf(",") === -1 && /^[+-]?[1-9]\d{0,2}(?:\.\d{3})+$/.test(s)) decimals = 0;
      if (decimals > 8) return NaN;
    }
    return n;
  }
  function num(v, kind) { return parsePtNumber(v, kind || "money"); }
  function symbol(s) { return host.BI && host.BI.normalizeSymbol ? host.BI.normalizeSymbol(s) : String(s || "").trim().toUpperCase().replace(/USDT$/, ""); }
  function market(v) { return String(v || "CRYPTO").toUpperCase() === "STOCKS" ? "STOCKS" : "CRYPTO"; }
  function assetKey(p) { return market(p && p.market) + ":" + symbol(p && p.symbol); }
  /* Referências mantêm compatibilidade: CRIPTO usa a sigla pura (BTC) e
     STOCKS usa STOCKS:NVDA — sem colisão entre mercados. */
  function refKey(p) { return market(p && p.market) === "STOCKS" ? "STOCKS:" + symbol(p && p.symbol) : symbol(p && p.symbol); }
  function quoteOf(p, q) {
    if (!p) return null;
    var m = market(p.market), s = symbol(p.symbol);
    return (q && (q[m + ":" + s] || (m === "CRYPTO" ? q[s] : null))) || null;
  }
  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function usd(v) { return Number.isFinite(v) ? v.toLocaleString("pt-BR", { style: "currency", currency: "USD" }) : "—"; }
  function fmt(v, d) { return Number.isFinite(v) ? v.toLocaleString("pt-BR", { minimumFractionDigits: d || 2, maximumFractionDigits: d || 2 }) : "—"; }
  function inputNumber(v, min, max) {
    if (!Number.isFinite(v)) return "";
    return v.toLocaleString("pt-BR", { minimumFractionDigits: min || 0, maximumFractionDigits: max == null ? 8 : max }).replace(/\u00a0/g, " ");
  }
  function text(id, value, cls) {
    var el = typeof id === "string" ? $(id) : id;
    if (!el) return;
    el.textContent = value;
    if (cls != null) el.className = cls;
  }
  function status(v) { text("#rp-status", v || ""); }
  function quotes() { return host.RiskPortfolioAdapter.getQuotes(); }
  /* Saldo informado ≠ saldo zero: zero explícito passa por setReference e grava referenceAt. */
  function hasBalance() { return referenceAt != null || balance > 0; }
  function unavailable(id, label) { text(id, label); var el = $(id); if (el) el.title = "Informe o valor depositado na corretora para calcular."; }
  function valid(p) { return p && symbol(p.symbol) && (p.side === "LONG" || p.side === "SHORT") && Number(p.quantity) > 0 && Number(p.averagePrice) > 0 && Number.isFinite(Number(p.quantity)) && Number.isFinite(Number(p.averagePrice)); }
  function ensureRefs() {
    /* Modelo do painel: "Depositado na corretora" = capital depositado (base A).
       Referência contábil alinhada ao preço médio para garantir equity = depositado + PnL. */
    for (var i = 0; i < positions.length; i++) {
      referencePrices[refKey(positions[i])] = positions[i].averagePrice;
    }
  }
  function payload() { return { schemaVersion: VERSION, equityBasis: "deposited", model: "quantfury-account-balance-simulation", referenceBalance: balance, referenceTimestamp: referenceAt, referencePrices: referencePrices, settings: { initialWealth: null, tradingPower: power }, positions: positions.map(function (p) { return { id: p.id, market: market(p.market), symbol: p.symbol, side: p.side, quantity: p.quantity, averagePrice: p.averagePrice, invested: p.quantity * p.averagePrice }; }) }; }
  function currentSessionGeneration() {
    return host.EstudeAuth && host.EstudeAuth.getSessionGeneration ? host.EstudeAuth.getSessionGeneration() : null;
  }
  function markMutation() { lastMutationAt = new Date().toISOString(); }
  function apply(data) {
    /* Aceita apenas o formato canônico (capital depositado). Estados legados/ambíguos são
       ignorados (persistência do painel pode ser reinicializada) para eliminar interferência
       de referências históricas e garantir resultados determinísticos. */
    if (!data || ![2, VERSION].includes(Number(data.schemaVersion)) || data.equityBasis !== "deposited" || !Array.isArray(data.positions) || data.positions.length > MAX) return false;
    var rawBalance = data.referenceBalance;
    if (typeof rawBalance !== "number" && typeof rawBalance !== "string") return false;
    if (typeof rawBalance === "string" && !rawBalance.trim()) return false;
    var referenceBalance = Number(rawBalance);
    if (!Number.isFinite(referenceBalance) || referenceBalance < 0) return false;
    var seen = {}, next = [];
    for (var i = 0; i < data.positions.length; i++) { var p = data.positions[i], s = symbol(p && p.symbol), m = market(p && p.market), key = m + ":" + s + ":" + (p && p.side); if (!valid(p) || seen[key]) return false; seen[key] = true; next.push({ id: typeof p.id === "string" ? p.id : "rp-" + m + "-" + s + "-" + p.side, market: m, symbol: s, side: p.side, quantity: Number(p.quantity), averagePrice: Number(p.averagePrice) }); }
    positions = next; balance = referenceBalance; referenceAt = typeof data.referenceTimestamp === "string" ? data.referenceTimestamp : null; referencePrices = {};
    var settings = data.settings || {}; initial = null; power = settings.tradingPower != null && Number.isFinite(Number(settings.tradingPower)) ? Number(settings.tradingPower) : null;
    ensureRefs();
    demo = false; restoreIssue = null; syncDemoNotice(); return true;
  }
  function syncDemoNotice() {
    var el = $("#rp-demo"); if (el) el.hidden = !demo;
    var p = $("#rp-demo-text");
    if (p) p.innerHTML = (uid
      ? "<b>Dados de exemplo.</b> Estas 5 criptomoedas são apenas demonstração e ainda não foram salvas. Edite qualquer campo para guardar a carteira na sua conta."
      : "<b>Dados de exemplo.</b> Você está como visitante: as alterações não são salvas e, ao recarregar, o exemplo volta. Entre para guardar sua carteira.")
      + (restoreIssue === "incompatible" ? " <b>Sua carteira salva está em um formato antigo e foi preservada; limpe o exemplo para criar uma nova.</b>" : "");
  }
  function seedDemo() {
    demo = true;
    positions = DEMO.map(function (p) { return { id: "rp-CRYPTO-" + p.symbol, market: "CRYPTO", symbol: p.symbol, side: p.side, quantity: p.quantity, averagePrice: p.averagePrice }; });
    balance = 3000; referenceAt = new Date().toISOString();
    referencePrices = { AVAX: 8.21, ETH: 1978.32, LINK: 9.906, BTC: 65919.21, SOL: 80.16 };
    initial = null; power = null; rowsSignature = null; last = null;
    ensureRefs();
  }
  function clearDemo() {
    demo = false; restoreIssue = null;
    positions = []; balance = 0; referenceAt = null; referencePrices = {}; initial = null; power = null; rowsSignature = null; last = null;
    fillInputs(); configure(); syncDemoNotice();
    status("Exemplo removido. Informe o saldo e adicione suas posições.");
  }
  function fallbackStore() {
    try { return host.localStorage || (typeof localStorage !== "undefined" ? localStorage : null); }
    catch (e) { return null; }
  }
  function saveFallback(data) {
    if (!uid) return false;
    var store = fallbackStore(); if (!store) return false;
    try {
      store.setItem(FALLBACK_KEY, JSON.stringify({ params: data, updatedAt: new Date().toISOString(), owner: uid }));
      return true;
    } catch (e) { return false; }
  }
  function loadFallback() {
    if (!uid) return null;
    var store = fallbackStore(); if (!store) return null;
    try {
      var obj = JSON.parse(store.getItem(FALLBACK_KEY));
      if (!obj || obj.owner !== uid || !obj.params) return null;
      return obj;
    } catch (e) { return null; }
  }
  /* Visitante (sem uid) nunca grava: só memória. Logado confirma a carteira de exemplo. */
  function save() {
    if (!uid) { syncDemoNotice(); status("Modo visitante: as alterações ficam apenas nesta sessão. Entre para salvar."); return false; }
    /* Carteira salva incompatível nunca é sobrescrita automaticamente por
       dados de demonstração. O usuário precisa limpar o exemplo antes. */
    if (demo && restoreIssue) {
      status("Carteira salva incompatível foi preservada. Limpe o exemplo para criar uma nova carteira.");
      return false;
    }
    if (demo) { demo = false; syncDemoNotice(); }
    markMutation();
    var data = payload(), ok = false;
    try {
      if (host.PanelSync && host.PanelSync.saveLocal) ok = !!host.PanelSync.saveLocal(PANEL, data);
    } catch (e) { ok = false; }
    /* PanelSync é opcional: sem ele (ou com falha local), grava no mesmo
       localStorage do painel — somente para usuário autenticado. */
    if (!ok) ok = saveFallback(data);
    status(ok ? "Salvo localmente." : "Erro de sincronização.");
    return ok;
  }
  function restore(currentUid) {
    if (!currentUid) return false;
    var saved = null;
    try {
      if (host.PanelSync && host.PanelSync.loadLocal) saved = host.PanelSync.loadLocal(PANEL);
    } catch (e) { saved = null; }
    if (!saved) saved = loadFallback();
    if (!saved || !saved.params) return false;
    if (saved.owner !== currentUid) return false;
    if (apply(saved.params)) { lastMutationAt = typeof saved.updatedAt === "string" ? saved.updatedAt : null; return true; }
    restoreIssue = "incompatible";
    return false;
  }
  function adapterState() { return { referenceBalance: balance, referencePrices: referencePrices, positions: positions, equityBasis: "deposited" }; }
  function configure() { var result = host.RiskPortfolioAdapter.configure(adapterState()); render(result || last); }
  function positionSignature() { return positions.map(function (p) { return [p.id, market(p.market), p.symbol, p.side, p.quantity, p.averagePrice].join("|"); }).join(";"); }
  function setLive(row, key, value, cls) {
    var el = row && row.querySelector('[data-live="' + key + '"]');
    if (!el) return;
    el.textContent = value;
    if (key === "pnl") el.className = "rp-cell-num rp-pnl" + (cls ? " " + cls : "");
  }
  function buildRows() {
    var body = $("#rp-positions"); if (!body) return;
    body.innerHTML = "";
    if (!positions.length) {
      body.innerHTML = '<tr class="rp-empty-row"><td colspan="10" data-label="">Nenhum ativo cadastrado. Use <b>+ Adicionar ativo</b> para começar.</td></tr>';
      return;
    }
    positions.forEach(function (p, i) {
      var isStock = market(p.market) === "STOCKS", coin = (isStock ? STOCKS[p.symbol] : COINS[p.symbol]) || { name: p.symbol, color: "#9db6c2" };
      var key = !isStock && COINS[p.symbol] ? p.symbol.toLowerCase() : "btc";
      var row = document.createElement("tr");
      row.className = "rp-row";
      row.dataset.index = i;
      row.innerHTML =
        '<td class="rp-cell-asset" data-label="Ativo">' +
          '<span class="rp-asset">' +
            '<span class="rp-coin' + (isStock ? ' rp-stock-coin' : '') + '" style="--coin:' + coin.color + '">' + (isStock ? '<b>' + esc(p.symbol.slice(0, 1)) + '</b>' : '<svg class="rp-coin-svg" aria-hidden="true"><use href="#rp-coin-' + key + '"/></svg>') + '</span>' +
            '<span class="rp-asset-name"><strong>' + esc(p.symbol) + '</strong><small>' + esc(coin.name) + '</small></span>' +
          '</span>' +
        '</td>' +
        '<td class="rp-cell-market" data-label="Mercado"><span class="rp-market-badge rp-market-' + (isStock ? 'stock' : 'crypto') + '">' + (isStock ? 'STOCKS' : 'CRIPTO') + '</span></td>' +
        '<td class="rp-cell-side" data-label="Lado"><select class="rp-side' + (p.side === "SHORT" ? " rp-side-short" : "") + '" data-field="side" aria-label="Lado de ' + esc(p.symbol) + '"><option value="LONG"' + (p.side === "LONG" ? " selected" : "") + '>LONG</option><option value="SHORT"' + (p.side === "SHORT" ? " selected" : "") + '>SHORT</option></select></td>' +
        '<td class="rp-cell-num" data-label="Investido" data-live="invested">—</td>' +
        '<td class="rp-cell-qty rp-cell-num" data-label="Quantidade"><input data-field="quantity" inputmode="decimal" value="' + inputNumber(Number(p.quantity), 0, 8) + '" aria-label="Quantidade de ' + esc(p.symbol) + '"></td>' +
        '<td class="rp-cell-avg rp-cell-num" data-label="Preço médio"><input data-field="averagePrice" inputmode="decimal" value="' + inputNumber(Number(p.averagePrice), 2, 8) + '" aria-label="Preço médio de ' + esc(p.symbol) + '"></td>' +
        '<td class="rp-cell-num rp-current-quote" data-label="Preço atual" data-live="price">—</td>' +
        '<td class="rp-cell-num" data-label="Valor atual" data-live="value">—</td>' +
        '<td class="rp-cell-num rp-pnl" data-label="P/L" data-live="pnl">—</td>' +
        '<td class="rp-cell-del" data-label=""><button type="button" class="rp-delete" data-delete="' + i + '" aria-label="Excluir ' + esc(p.symbol) + '"><svg class="rp-ico" aria-hidden="true"><use href="#rp-i-trash"/></svg></button></td>';
      body.appendChild(row);
    });
  }
  function updateRows(result) {
    var body = $("#rp-positions"); if (!body) return;
    var byKey = {}, bySymbol = {};
    if (result && result.success && Array.isArray(result.positions)) result.positions.forEach(function (r) {
      byKey[r.key || (market(r.market) + ":" + r.symbol)] = r;
      if (!bySymbol[r.symbol]) bySymbol[r.symbol] = r;
    });
    var q = quotes();
    Array.prototype.forEach.call(body.querySelectorAll(".rp-row"), function (row, i) {
      var p = positions[i]; if (!p) return;
      var quote = quoteOf(p, q), r = byKey[assetKey(p)] || (market(p.market) === "CRYPTO" ? bySymbol[p.symbol] : null);
      var available = r && r.quoted !== false && Number.isFinite(r.marketValue);
      setLive(row, "invested", usd(p.quantity * p.averagePrice));
      var quoteLabel = quote && quote.price > 0 ? usd(quote.price) : "Cotação indisponível";
      if (quote && quote.price > 0) {
        if (quote.stale) quoteLabel += " (atrasada)";
        else if (quote.marketState === "CLOSED") quoteLabel += " (Mercado fechado)";
        else if (quote.market === "STOCKS" && quote.timeKnown === false) quoteLabel += " (horário desconhecido)";
      }
      setLive(row, "price", quoteLabel);
      setLive(row, "value", available ? usd(r.marketValue) : "—");
      setLive(row, "pnl", available && Number.isFinite(r.pnl) ? usd(r.pnl) : "—", available && Number.isFinite(r.pnl) ? (r.pnl < 0 ? "rp-negative" : r.pnl > 0 ? "rp-positive" : "") : "");
    });
  }
  function setLiquidationAlert(visible) {
    var alert = $("#rp-liquidation-alert");
    if (alert) alert.hidden = !visible;
  }
  function setDivergentAlert(visible) {
    var alert = $("#rp-divergent-alert");
    if (alert) alert.hidden = !visible;
  }
  function updateEssentials() { /* seção essencial simplificada: saldo na corretora como referência */ }
  function renderRows() {
    var sig = positionSignature();
    if (sig !== rowsSignature) { buildRows(); rowsSignature = sig; }
    var add = $("#rp-add-toggle");
    if (add) {
      add.disabled = positions.length >= MAX;
      add.title = add.disabled ? "Limite de 10 posições atingido" : "Adicionar ativo";
    }
    text("#rp-count", positions.length + " de " + MAX);
  }
  function insufficient(id, label, note) {
    text(id, label);
    var el = $(id); if (el) el.title = note || "";
  }
  function render(result) {
    renderRows(); updateEssentials();
    var q = quotes(), validQuotes = positions.filter(function (p) { return quoteOf(p, q) && quoteOf(p, q).price > 0; }).length;
    var missingQuotes = positions.length - validQuotes;
    var stockQuotes = positions.filter(function (p) { return market(p.market) === "STOCKS"; }).map(function (p) { return quoteOf(p, q); });
    var staleStocks = stockQuotes.some(function (quote) { return quote && quote.stale; });
    var closedStocks = stockQuotes.some(function (quote) { return quote && !quote.stale && quote.marketState === "CLOSED"; });
    var unknownStockTime = stockQuotes.some(function (quote) { return quote && !quote.stale && quote.timeKnown === false; });
    var latestAt = positions.reduce(function (latest, p) { var quote = quoteOf(p, q), at = quote && new Date(quote.timestamp).getTime(); return Number.isFinite(at) && at > latest ? at : latest; }, 0);
    if (positions.length && validQuotes > 0 && missingQuotes > 0) {
      text("#rp-updated", "Atualizado parcialmente (" + validQuotes + "/" + positions.length + ")" + (staleStocks ? " — cotação de STOCKS atrasada" : closedStocks ? " — Mercado fechado" : unknownStockTime ? " — horário de STOCKS desconhecido" : ""));
    } else {
      text("#rp-updated", validQuotes ? (staleStocks ? "Cotação de STOCKS atrasada" : closedStocks ? "Mercado fechado" : unknownStockTime ? "Horário de STOCKS desconhecido" : "Atualizado — " + new Date(latestAt || Date.now()).toLocaleTimeString("pt-BR")) : (positions.length ? "Cotação atrasada ou indisponível" : "Nenhum ativo cadastrado"));
    }
    text("#rp-valid-quotes", validQuotes + " de " + positions.length + " ativos com cotação");
    if (!result || !result.success) {
      ["#rp-equity", "#rp-exposure", "#rp-pnl", "#rp-leverage", "#rp-drop", "#rp-adverse", "#rp-loss", "#rp-risk", "#rp-invested", "#rp-market", "#rp-table-pnl"].forEach(function (id) { text(id, "—", ""); });
      ["#rp-equity", "#rp-pnl", "#rp-leverage", "#rp-drop", "#rp-loss", "#rp-risk"].forEach(function (id) { var el = $(id); if (el) el.title = ""; });
      ["#rp-pnl-card", "#rp-equity-card", "#rp-risk-card"].forEach(function (id) { var el = $(id); if (el) el.dataset.tone = "neutral"; });
      setLiquidationAlert(false);
      setDivergentAlert(false);
      last = null; updateRows(null); return;
    }
    last = result;
    var informed = hasBalance();
    var complete = result.quotesComplete !== false;
    var partialNote = "Métricas consolidadas incompletas: " + validQuotes + " de " + positions.length + " cotações.";
    text("#rp-equity", informed ? usd(result.equity) + (complete ? "" : " (parcial)") : "Aguardando depósito", informed && result.equity < 0 ? "rp-negative" : "");
    setLiquidationAlert(informed && complete && result.equity <= 0);
    setDivergentAlert(informed && complete && result.divergentRisk === true);
    text("#rp-exposure", usd(result.exposure) + (complete ? "" : " (parcial)"));
    text("#rp-pnl", usd(result.pnlTotal) + (complete ? "" : " (parcial)"), result.pnlTotal < 0 ? "rp-negative" : result.pnlTotal > 0 ? "rp-positive" : "");
    var dropLabel = $("#rp-drop-card .rp-card-label");
    if (dropLabel) dropLabel.textContent = result.uniformDirection === "alta" ? "Resistência uniforme à alta" : "Resistência uniforme à queda";
    if (informed) {
      if (!complete) {
        insufficient("#rp-leverage", "Indisponível", partialNote);
        insufficient("#rp-drop", "Indisponível", partialNote);
        insufficient("#rp-adverse", "Indisponível", partialNote);
        insufficient("#rp-loss", "Indisponível", partialNote);
        text("#rp-risk", "INDETERMINADO", RISK_CLASS["INDETERMINADO"]);
        var partialRisk = $("#rp-risk"); if (partialRisk) partialRisk.title = partialNote;
      } else {
        text("#rp-leverage", result.leverage === null ? "Patrimônio não positivo" : fmt(result.leverage) + "x");
        var levEl = $("#rp-leverage"); if (levEl) levEl.title = result.riskNote && result.hedge ? result.riskNote : "";
        if (result.riskState === "NEUTRO (HEDGE)") {
          text("#rp-drop", "Neutro");
          var dropNeutral = $("#rp-drop"); if (dropNeutral) dropNeutral.title = result.riskNote || "Carteira direcionalmente neutra.";
        } else if (result.distanceExceeds100 && result.uniformDirection === "queda") {
          text("#rp-drop", fmt(result.uniformDistanceRaw) + "% teóricos");
          var dropLong = $("#rp-drop"); if (dropLong) dropLong.title = result.riskNote || "Queda uniforme não esgota integralmente o patrimônio.";
        } else {
          text("#rp-drop", result.uniformDropToZero === null ? "Não aplicável" : fmt(result.uniformDropToZero) + "%");
          var dropEl = $("#rp-drop"); if (dropEl) dropEl.title = result.riskNote || "";
        }
        if (result.adverseDistancePercent === null) text("#rp-adverse", "Não aplicável");
        else if (result.adverseExceeds100) text("#rp-adverse", fmt(result.adverseDistancePercent) + "% teóricos");
        else text("#rp-adverse", fmt(result.adverseDistancePercent) + "%");
        text("#rp-loss", usd(result.additionalLossSupported));
        var lossEl = $("#rp-loss"); if (lossEl) lossEl.title = result.liquidationModel === "THEORETICAL" ? "Patrimônio teórico; a liquidação efetiva depende das regras da corretora." : "";
        text("#rp-risk", result.riskState, RISK_CLASS[result.riskState] || "");
        var riskHint = $("#rp-risk"); if (riskHint) riskHint.title = result.riskNote || "";
      }
    } else {
      unavailable("#rp-leverage", "Indisponível");
      unavailable("#rp-drop", "Indisponível");
      unavailable("#rp-adverse", "Indisponível");
      unavailable("#rp-loss", "Indisponível");
      text("#rp-risk", "Depósito não informado", RISK_CLASS["INDETERMINADO"]);
      var riskHint = $("#rp-risk"); if (riskHint) riskHint.title = "Informe o valor depositado na corretora para avaliar o risco de liquidação.";
    }
    text("#rp-invested", usd(result.investedTotal));
    text("#rp-market", usd(result.marketValue) + (complete ? "" : " (parcial)"));
    text("#rp-table-pnl", usd(result.pnlTotal) + (complete ? "" : " (parcial)"), result.pnlTotal < 0 ? "rp-negative" : result.pnlTotal > 0 ? "rp-positive" : "");
    var pnlCard = $("#rp-pnl-card"); if (pnlCard) pnlCard.dataset.tone = !complete ? "neutral" : result.pnlTotal < 0 ? "red" : result.pnlTotal > 0 ? "green" : "neutral";
    var equityCard = $("#rp-equity-card"); if (equityCard) { equityCard.dataset.tone = informed && complete ? "green" : "neutral"; var eq = $("#rp-equity"); if (eq) eq.title = !informed ? "Informe o valor depositado na corretora para calcular o patrimônio." : (!complete ? partialNote : ""); }
    var riskCard = $("#rp-risk-card"); if (riskCard) riskCard.dataset.tone = informed && complete ? (RISK_TONE[result.riskState] || "neutral") : "neutral";
    updateRows(result);
  }
  function fillInputs() {
    $("#rp-balance").value = (balance > 0 || referenceAt != null) ? fmt(balance, 2) : "";
    updateEssentials();
  }
  function reset() { positions = []; balance = 0; referenceAt = null; referencePrices = {}; initial = null; power = null; rowsSignature = null; demo = false; restoreIssue = null; syncDemoNotice(); fillInputs(); configure(); }
  function applyDeposit() {
    var v = num($("#rp-balance").value, "money");
    if (!Number.isFinite(v) || v < 0) return status("Informe um valor de depósito válido.");
    balance = v;
    if (referenceAt == null) {
      referenceAt = new Date().toISOString();
      referencePrices = {};
      positions.forEach(function (p) { referencePrices[refKey(p)] = p.averagePrice; });
    } else {
      ensureRefs();
    }
    save(); configure();
  }
  function setMarket(next) {
    activeMarket = market(next);
    var stocks = activeMarket === "STOCKS", select = $("#rp-symbol"), manual = $("#rp-stock-symbol");
    if (select) { select.hidden = stocks; select.disabled = stocks; }
    if (manual) { manual.hidden = !stocks; manual.disabled = !stocks; }
    ["#rp-tab-crypto", "#rp-tab-stocks"].forEach(function (id) { var tab = $(id); if (!tab) return; var on = tab.dataset.market === activeMarket; tab.classList.toggle("is-active", on); tab.setAttribute("aria-selected", on ? "true" : "false"); });
  }
  function selectedSymbol() { return activeMarket === "STOCKS" ? symbol($("#rp-stock-symbol").value) : symbol($("#rp-symbol").value); }
  function fetchStockQuotes(force) {
    var assets = positions.filter(function (p) { return market(p.market) === "STOCKS"; }).map(function (p) { return p.symbol; });
    assets = assets.filter(function (s, i) { return assets.indexOf(s) === i; });
    if (!assets.length || (!force && Date.now() - stocksFetchAt < 20000)) return Promise.resolve({ ok: true, missing: [] });
    stocksFetchAt = Date.now();
    return fetch(STOCK_WORKER + "?assets=" + encodeURIComponent(assets.join(",")) + "&window=24h", { cache: "no-store" })
      .then(function (response) { if (!response.ok) throw new Error("Worker HTTP " + response.status); return response.json(); })
      .then(function (payload) {
        if (!payload || !Array.isArray(payload.quotes)) throw new Error("Payload de STOCKS inválido");
        /* `updatedAt` continua sendo a hora de obtenção do payload. O frescor
           da cotação usa exclusivamente `marketTimestamp` por ativo. */
        var receivedAt = payload.updatedAt != null ? new Date(payload.updatedAt).getTime() : NaN;
        if (!Number.isFinite(receivedAt)) throw new Error("Payload de STOCKS sem updatedAt válido");
        var seen = {};
        payload.quotes.forEach(function (quote) {
          var s = symbol(quote && quote.symbol), price = Number(quote && quote.price);
          if (!s || !Number.isFinite(price) || price <= 0) return;
          var marketState = String(quote.marketState || "UNKNOWN").toUpperCase();
          if (["REGULAR", "CLOSED", "PRE", "POST"].indexOf(marketState) === -1) marketState = "UNKNOWN";
          var marketAt = quote.marketTimestamp != null ? new Date(quote.marketTimestamp).getTime() : NaN;
          var timeKnown = Number.isFinite(marketAt);
          var ageLimit = marketState === "CLOSED" ? CLOSED_QUOTE_MAX_AGE_MS : OPEN_QUOTE_MAX_AGE_MS;
          var quoteStale = !timeKnown || Date.now() - marketAt > ageLimit || marketAt - Date.now() > 60 * 1000;
          seen[s] = true;
          host.dispatchEvent(new CustomEvent("estudebitcoin:ticker-price", { detail: { symbol: s, price: price, market: "STOCKS", source: quote.source || "Yahoo Finance", timestamp: timeKnown ? new Date(marketAt).toISOString() : null, marketTimestamp: timeKnown ? new Date(marketAt).toISOString() : null, marketState: marketState, timeKnown: timeKnown, stale: quoteStale } }));
        });
        var missing = assets.filter(function (s) { return !seen[s]; });
        missing.forEach(function (s) { if (host.RiskPortfolioAdapter.markStale) host.RiskPortfolioAdapter.markStale(s, "STOCKS"); });
        return { ok: true, missing: missing };
      })
      .catch(function () {
        assets.forEach(function (s) { if (host.RiskPortfolioAdapter.markStale) host.RiskPortfolioAdapter.markStale(s, "STOCKS"); });
        return { ok: false, missing: assets };
      });
  }
  function add() {
    var s = selectedSymbol(), side = $("#rp-side").value, quantity = num($("#rp-quantity").value, "quantity"), price = num($("#rp-average").value, "money"), m = activeMarket;
    if (!s || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(price) || price <= 0) return status("Ativo, quantidade e preço médio devem ser positivos (quantidade com até 8 casas decimais).");
    var old = positions.filter(function (p) { return p.symbol === s && market(p.market) === m && p.side === side; })[0];
    if (old) {
      var updated = host.RiskPortfolioEngine.addPurchase(old, quantity, price);
      positions[positions.indexOf(old)] = updated;
      referencePrices[refKey(updated)] = updated.averagePrice;
    } else {
      if (positions.length >= MAX) return status("Limite de 10 posições atingido.");
      positions.push({ id: "rp-" + m + "-" + s + "-" + side, market: m, symbol: s, side: side, quantity: quantity, averagePrice: price });
      referencePrices[refKey(positions[positions.length - 1])] = price;
    }
    $("#rp-quantity").value = ""; $("#rp-average").value = ""; if (m === "STOCKS") $("#rp-stock-symbol").value = "";
    closeAddForm();
    save(); configure();
    status(old ? "Aporte acumulado em " + s + "." : s + " adicionado à carteira.");
  }
  function openAddForm() { var form = $("#rp-add-form"); if (!form || positions.length >= MAX) return; form.hidden = false; setMarket(activeMarket); var s = activeMarket === "STOCKS" ? $("#rp-stock-symbol") : $("#rp-symbol"); if (s && s.focus) s.focus(); }
  function closeAddForm() { var form = $("#rp-add-form"); if (form) form.hidden = true; }
  function refreshQuotes() {
    fetchStockQuotes(true).then(function (info) {
      var result = host.RiskPortfolioAdapter.configure(adapterState()); render(result || last);
      var q = quotes(), n = positions.filter(function (p) { return quoteOf(p, q) && quoteOf(p, q).price > 0; }).length;
      if (!info || info.ok === false) status("Falha ao atualizar STOCKS. Mantida a última cotação válida.");
      else if (info.missing && info.missing.length) status("Cotação indisponível ou atrasada para " + info.missing.join(", ") + ". Mantida a última cotação válida.");
      else status(positions.length ? "Cotações atualizadas — " + n + " de " + positions.length + " ativos." : "Nenhuma posição para atualizar.");
    });
  }
  function simulateDrop() {
    var out = $("#rp-scenario-result"); if (!out) return;
    var pct = num($("#rp-scenario").value, "percent"), q = quotes();
    if (!Number.isFinite(pct)) { out.textContent = "Informe uma variação válida."; return; }
    if (pct < -100) { out.textContent = "A variação deve ser maior ou igual a -100%."; return; }
    if (!positions.length) { out.textContent = "Adicione ao menos uma posição para simular."; return; }
    var missing = positions.filter(function (p) { return !quoteOf(p, q) || !(quoteOf(p, q).price > 0); });
    if (missing.length) { out.textContent = "Cotação indisponível para: " + missing.map(function (p) { return p.symbol; }).join(", ") + "."; return; }
    var changes = {}, inputPositions = positions.map(function (p) { changes[assetKey(p)] = pct; return { market: market(p.market), symbol: p.symbol, side: p.side, quantity: p.quantity, averagePrice: p.averagePrice, currentPrice: quoteOf(p, q).price }; });
    var simulated = host.RiskPortfolioEngine.simulate({ referenceBalance: balance, referencePrices: referencePrices, positions: inputPositions, equityBasis: "deposited" }, changes);
    if (!simulated.success) { out.textContent = simulated.message || "Não foi possível simular."; return; }
    if (!hasBalance()) {
      out.textContent = "Cenário de " + fmt(pct, 2) + "%: resultado do cenário " + usd(simulated.additionalPnl) + " nos ativos. Informe o valor depositado na corretora para calcular patrimônio e risco.";
      out.className = simulated.additionalPnl < 0 ? "rp-negative" : simulated.additionalPnl > 0 ? "rp-positive" : "";
      return;
    }
    out.textContent = "Cenário de " + fmt(pct, 2) + "%: patrimônio " + usd(simulated.equity) + " • resultado do cenário " + usd(simulated.additionalPnl) + " • risco " + simulated.riskState + ".";
    out.className = simulated.additionalPnl < 0 ? "rp-negative" : simulated.additionalPnl > 0 ? "rp-positive" : "";
  }
  function bind() {
    /* PanelSync é opcional: sem Firebase/auth o painel continua local. */
    if (bound || !document.getElementById("rp-painel") || !host.RiskPortfolioAdapter || !host.RiskPortfolioEngine) return false; bound = true;
    var boot = host.EstudeAuth && host.EstudeAuth.getUser ? host.EstudeAuth.getUser() : null;
    uid = boot && boot.id ? boot.id : null;
    sessionGeneration = currentSessionGeneration();
    if (!uid || !restore(uid)) {
      seedDemo();
      if (restoreIssue) status("Carteira salva incompatível com este painel. Nada foi sobrescrito; exibindo dados de exemplo.");
    }
    fillInputs(); host.RiskPortfolioAdapter.attach(); host.RiskPortfolioAdapter.onResult(render);
    $("#rp-add").addEventListener("click", add);
    var demoClear = $("#rp-demo-clear"); if (demoClear) demoClear.addEventListener("click", clearDemo);
    var toggle = $("#rp-add-toggle"); if (toggle) toggle.addEventListener("click", openAddForm);
    var cancel = $("#rp-add-cancel"); if (cancel) cancel.addEventListener("click", closeAddForm);
    ["#rp-tab-crypto", "#rp-tab-stocks"].forEach(function (id) { var tab = $(id); if (tab) tab.addEventListener("click", function () { setMarket(tab.dataset.market); }); });
    var refresh = $("#rp-refresh"); if (refresh) refresh.addEventListener("click", refreshQuotes);
    $("#rp-reference").addEventListener("click", applyDeposit); $("#rp-balance").addEventListener("change", applyDeposit);
    var simulate = $("#rp-simulate"); if (simulate) simulate.addEventListener("click", simulateDrop);
    $("#rp-positions").addEventListener("click", function (e) { var btn = e.target.closest("[data-delete]"); var i = btn ? Number(btn.dataset.delete) : NaN; if (Number.isInteger(i) && positions[i]) { delete referencePrices[refKey(positions[i])]; positions.splice(i, 1); rowsSignature = null; save(); configure(); } });
    $("#rp-positions").addEventListener("change", function (e) {
      var row = e.target.closest(".rp-row"), i = row && Number(row.dataset.index), field = e.target.dataset.field;
      var v = field === "side" ? e.target.value : num(e.target.value, field === "quantity" ? "quantity" : "money");
      if (!Number.isInteger(i) || !field || (field !== "side" && (!Number.isFinite(v) || v <= 0))) return status(field === "quantity" ? "Quantidade inválida (até 8 casas decimais)." : "Quantidade e preço médio devem ser positivos.");
      positions[i][field] = v;
      if (field === "averagePrice") referencePrices[refKey(positions[i])] = positions[i].averagePrice;
      ensureRefs(); save(); configure();
    });
    host.addEventListener("estudebitcoin:auth-change", function (ev) {
      var u = ev.detail && ev.detail.user;
      sessionGeneration = ev.detail && Number.isInteger(ev.detail.sessionGeneration)
        ? ev.detail.sessionGeneration : currentSessionGeneration();
      lastPullRequestId = 0;
      lastMutationAt = null;
      if (!u) {
        var wasLogged = !!uid; uid = null;
        if (wasLogged) { reset(); seedDemo(); fillInputs(); rowsSignature = null; configure(); }
        syncDemoNotice();
        return status(wasLogged ? "Você saiu da conta. Exibindo dados de exemplo." : "Modo visitante: as alterações não são salvas.");
      }
      var previous = uid; uid = u.id;
      if (restore(uid)) { fillInputs(); rowsSignature = null; configure(); return status("Carteira restaurada."); }
      if (previous && previous !== uid) reset();
      if (!positions.length) seedDemo();
      fillInputs(); rowsSignature = null; configure(); syncDemoNotice();
      status("Dados de exemplo — edite para salvar na sua conta.");
    });
    host.addEventListener("estudebitcoin:panel-pull", function (ev) {
      var d = ev.detail, pullAt = d && typeof d.updatedAt === "string" ? d.updatedAt : null;
      /* Eventos antigos, de outra conta, de sessão encerrada ou fora de ordem
         são deliberadamente ignorados. Sem UID/token não há compatibilidade
         insegura para este painel: o estado não pode atravessar sessões. */
      if (!uid || !d || d.panel !== PANEL || d.uid !== uid ||
        d.sessionGeneration !== sessionGeneration || !Number.isInteger(d.requestId) ||
        d.requestId <= lastPullRequestId || !pullAt || (lastMutationAt && pullAt <= lastMutationAt)) return;
      if (apply(d.params)) {
        lastPullRequestId = d.requestId;
        lastMutationAt = pullAt;
        fillInputs(); rowsSignature = null; configure(); status("Sincronizado.");
      }
    });
    function currentPanelEvent(d) { return !!(d && d.panel === PANEL && d.uid === uid && d.sessionGeneration === sessionGeneration); }
    host.addEventListener("estudebitcoin:panel-push-start", function (ev) { if (currentPanelEvent(ev.detail)) status("Sincronizando..."); });
    host.addEventListener("estudebitcoin:panel-push-success", function (ev) { if (currentPanelEvent(ev.detail)) status("Sincronizado."); });
    host.addEventListener("estudebitcoin:panel-push-error", function (ev) { if (currentPanelEvent(ev.detail)) status("Erro de sincronização."); });
    setMarket(activeMarket); configure(); fetchStockQuotes(false); setInterval(function () { fetchStockQuotes(false); }, 30000); syncDemoNotice(); return true;
  }
  return { bind: bind, getState: payload, applyState: apply, _test: { parsePtNumber: parsePtNumber, num: num, assetKey: assetKey, refKey: refKey, quoteOf: quoteOf } };
});
