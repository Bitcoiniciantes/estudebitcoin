/**
 * Regressão do Risk Engine Multiativos — cobre os pontos P0/P1 corrigidos:
 *  1. parser pt-BR (milhar/decimal) e quantidades fracionárias;
 *  2. modelo direcional LONG/SHORT/misto/hedge (inclui hedge alavancado);
 *  3. distâncias acima de 100% (LONG não esgota; SHORT mostra o % real);
 *  4. patrimônio zero/negativo => POSSÍVEL LIQUIDAÇÃO (teórica);
 *  5. identidade market:symbol (colisão CRIPTO/STOCKS eliminada);
 *  6. cotações parciais e atraso (markStale força reavaliação);
 *  7. simulações inválidas rejeitadas (sem coerção silenciosa para 0);
 *  8. persistência íntegra e PanelSync opcional (fallback local).
 *
 * Valores esperados calculados à mão, independentes do motor.
 *
 * Execução: node --test assets/js/risk-engine/risk-portfolio-regression.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const Engine = (await import("./risk-portfolio-engine.js")).default;
const Adapter = (await import("./risk-portfolio-adapter.js")).default;
const panelSrc = fs.readFileSync(path.join(dir, "risk-portfolio-panel.js"), "utf8");

function approx(actual, expected, eps = 1e-9) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= eps * Math.max(1, Math.abs(actual), Math.abs(expected)),
    `expected ${expected}, got ${actual}`);
}

/* ============================ 1. Parser pt-BR ============================ */
function loadPanel(options) {
  options = options || {};
  const store = options.store || new Map();
  const handlers = new Map();
  const windowHandlers = new Map();
  const elements = new Map();
  function el(selector) {
    if (!elements.has(selector)) {
      const node = {
        value: "", textContent: "", innerHTML: "", hidden: false, disabled: false,
        title: "", className: "", dataset: {}, style: {},
        classList: { toggle() {}, add() {}, remove() {} },
        setAttribute() {}, getAttribute() { return null; },
        appendChild() {}, focus() {}, scrollIntoView() {},
        closest() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        addEventListener(type, fn) {
          const key = selector + "|" + type;
          if (!handlers.has(key)) handlers.set(key, []);
          handlers.get(key).push(fn);
        },
        fire(type) {
          (handlers.get(selector + "|" + type) || []).slice().forEach((fn) => fn({ target: node, detail: {} }));
        },
      };
      elements.set(selector, node);
    }
    return elements.get(selector);
  }
  const document = {
    readyState: "complete",
    addEventListener() {},
    getElementById(id) { return el("#" + id); },
    querySelector(selector) { return el(selector); },
    querySelectorAll() { return []; },
    createElement() { return el("__created-" + Math.random()); },
  };
  const host = {
    document,
    localStorage: {
      getItem(key) { return store.has(key) ? store.get(key) : null; },
      setItem(key, value) { store.set(key, String(value)); },
      removeItem(key) { store.delete(key); },
    },
    setInterval() { return 0; },
    addEventListener(type, fn) { if (!windowHandlers.has(type)) windowHandlers.set(type, []); windowHandlers.get(type).push(fn); },
    removeEventListener(type, fn) { windowHandlers.set(type, (windowHandlers.get(type) || []).filter((item) => item !== fn)); },
    dispatchEvent(event) { (windowHandlers.get(event.type) || []).slice().forEach((fn) => fn(event)); return true; },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    EstudeAuth: { getUser() { return options.uid ? { id: options.uid } : null; }, getSessionGeneration() { return options.sessionGeneration == null ? null : options.sessionGeneration; } },
    RiskPortfolioEngine: Engine,
    RiskPortfolioAdapter: {
      configure() { return null; },
      attach() {}, onResult() {}, offResult() {},
      getQuotes() { return {}; },
      markStale() { return false; },
    },
  };
  const mod = { exports: {} };
  const context = vm.createContext({
    globalThis: host, window: host, document, module: mod, exports: mod.exports,
    localStorage: host.localStorage, setInterval: host.setInterval,
  });
  vm.runInContext(panelSrc, context, { filename: "risk-portfolio-panel.js" });
  return { panel: mod.exports, dom: { el, handlers, store }, host };
}

describe("Regressão — parser pt-BR do painel", () => {
  const { panel } = loadPanel({ uid: null });
  const parse = panel._test.parsePtNumber;

  it("aplica a regra de milhar de parseMoeda (3.000 = 3000)", () => {
    assert.equal(parse("3.000"), 3000);
    assert.equal(parse("1.234.567"), 1234567);
    assert.equal(parse("3.000,50"), 3000.5);
    assert.equal(parse("1.234.567,89"), 1234567.89);
    assert.equal(parse("3000.12"), 3000.12);
    assert.equal(parse("1,5"), 1.5);
    assert.equal(parse(" 2 500,25 "), 2500.25);
    assert.equal(parse("-12,5", "percent"), -12.5);
  });

  it("preserva quantidades fracionárias de até 8 casas", () => {
    assert.equal(parse("0,03489119", "quantity"), 0.03489119);
    assert.equal(parse("0.03489119", "quantity"), 0.03489119);
    assert.equal(parse("0.00000001", "quantity"), 1e-8);
    assert.equal(parse("1.234", "quantity"), 1234, "pontos em grupos de três são milhares");
    assert.ok(Number.isNaN(parse("0,000000001", "quantity")), "9 casas decimais é inválido");
  });

  it("entrada vazia ou ambígua vira NaN (nunca 0 silencioso)", () => {
    for (const value of ["", "   ", "abc", "1.2.3", "12,34,56", null, undefined]) {
      assert.ok(Number.isNaN(parse(value)), JSON.stringify(value) + " deve ser NaN");
    }
  });

  it("releitura do campo formatado devolve o mesmo número", () => {
    const formatted = (0.03489119).toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 8 });
    assert.equal(parse(formatted, "quantity"), 0.03489119);
    assert.equal(parse((65919.21).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })), 65919.21);
  });
});

/* ===================== 2–4. Modelo de risco direcional ===================== */
describe("Regressão — modelo direcional e patrimônio", () => {
  it("LONG: queda uniforme acima de 100% não esgota o patrimônio", () => {
    const r = Engine.calculate({ referenceBalance: 10000, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: 100 },
    ] });
    assert.equal(r.success, true);
    approx(r.equity, 10000);
    approx(r.directionalExposure, 100);
    approx(r.uniformDistanceRaw, 10000);
    assert.equal(r.uniformDropToZero, null);
    assert.equal(r.distanceExceeds100, true);
    assert.equal(r.uniformDirection, "queda");
    assert.match(r.riskNote, /não esgota/i);
  });

  it("SHORT: distância acima de 100% mostra o percentual real (nunca truncado)", () => {
    const r = Engine.calculate({ referenceBalance: 1000, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "ETH", side: "SHORT", quantity: 1, averagePrice: 100, currentPrice: 90 },
    ] });
    approx(r.pnlTotal, 10);
    approx(r.equity, 1010);
    approx(r.directionalExposure, -90);
    approx(r.uniformDistanceRaw, 1010 / 90 * 100);
    approx(r.uniformDropToZero, 1010 / 90 * 100);
    assert.equal(r.distanceExceeds100, true);
    assert.equal(r.uniformDirection, "alta");
    assert.match(r.riskNote, /altas acima de 100%/i);
  });

  it("carteira mista direcionalmente neutra => NEUTRO (HEDGE)", () => {
    const r = Engine.calculate({ referenceBalance: 1000, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: 100 },
      { market: "CRYPTO", symbol: "ETH", side: "SHORT", quantity: 1, averagePrice: 100, currentPrice: 100 },
    ] });
    approx(r.equity, 1000);
    approx(r.directionalExposure, 0);
    approx(r.exposure, 200);
    assert.equal(r.hedge, true);
    assert.equal(r.riskState, "NEUTRO (HEDGE)");
    assert.equal(r.uniformDropToZero, null);
    assert.match(r.riskNote, /divergentes/i);
  });

  it("hedge com alavancagem bruta alta não vira falso conforto", () => {
    const r = Engine.calculate({ referenceBalance: 100, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 10, averagePrice: 100, currentPrice: 100 },
      { market: "CRYPTO", symbol: "ETH", side: "SHORT", quantity: 10, averagePrice: 100, currentPrice: 100 },
    ] });
    approx(r.equity, 100);
    approx(r.exposure, 2000);
    approx(r.leverage, 20);
    approx(r.grossLeverage, 20);
    assert.equal(r.riskState, "NEUTRO (HEDGE)");
    assert.match(r.riskNote, /alavancagem bruta de 20,00x/i);
  });

  it("misto não neutro usa a exposição líquida (não a bruta) para a distância", () => {
    const r = Engine.calculate({ referenceBalance: 1000, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 10, averagePrice: 100, currentPrice: 100 },
      { market: "CRYPTO", symbol: "ETH", side: "SHORT", quantity: 5, averagePrice: 100, currentPrice: 100 },
    ] });
    approx(r.exposure, 1500);
    approx(r.directionalExposure, 500);
    approx(r.leverage, 1.5);
    approx(r.uniformDistanceRaw, 200);
    assert.equal(r.uniformDropToZero, null, "LONG com distância > 100% não esgota em queda uniforme");
    assert.equal(r.riskState, "BAIXO NO CENÁRIO");
  });

  it("patrimônio zero e negativo => POSSÍVEL LIQUIDAÇÃO (teórica)", () => {
    const zero = Engine.calculate({ referenceBalance: 828, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 6012, currentPrice: 5184 },
    ] });
    approx(zero.equity, 0);
    assert.equal(zero.leverage, null);
    assert.equal(zero.additionalLossSupported, 0);
    assert.equal(zero.uniformDropToZero, null);
    assert.equal(zero.riskState, "POSSÍVEL LIQUIDAÇÃO");
    assert.equal(zero.possibleLiquidation, true);
    assert.equal(zero.liquidationModel, "THEORETICAL");
    assert.match(zero.riskNote, /corretora/i);

    const neg = Engine.calculate({ referenceBalance: 100, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 6012, currentPrice: 5184 },
    ] });
    approx(neg.equity, -728);
    assert.equal(neg.riskState, "POSSÍVEL LIQUIDAÇÃO");
    assert.equal(neg.possibleLiquidation, true);
  });
});

/* ==================== 5. Identidade market:symbol ==================== */
describe("Regressão — identidade market:symbol", () => {
  const positions = [
    { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: 110 },
    { market: "STOCKS", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 200, currentPrice: 180 },
  ];

  it("mesma sigla em mercados diferentes não colide", () => {
    const r = Engine.calculate({ referenceBalance: 50, equityBasis: "deposited", positions });
    assert.equal(r.success, true);
    assert.deepEqual(r.positions.map((p) => p.key), ["CRYPTO:BTC", "STOCKS:BTC"]);
    approx(r.positions[0].pnl, 10);
    approx(r.positions[1].pnl, -20);
    approx(r.equity, 40);
    approx(r.exposure, 290);
  });

  it("preço crítico aceita a chave canônica e rejeita a sigla ambígua", () => {
    const c = Engine.criticalPrice({ referenceBalance: 50, equityBasis: "deposited", positions }, "CRYPTO:BTC");
    approx(c.price, 70);
    const s = Engine.criticalPrice({ referenceBalance: 50, equityBasis: "deposited", positions }, "STOCKS:BTC");
    approx(s.price, 140);
    const ambiguous = Engine.criticalPrice({ referenceBalance: 50, equityBasis: "deposited", positions }, "BTC");
    assert.equal(ambiguous.success, false);
    assert.equal(ambiguous.code, "AMBIGUOUS_POSITION");
  });

  it("referências seguem a mesma identidade (CRIPTO legado sem colidir com STOCKS)", () => {
    const r = Engine.calculate({
      referenceBalance: 1000,
      referencePrices: { BTC: 105, "STOCKS:BTC": 190 },
      positions,
    });
    approx(r.positions[0].changeSinceReference, 5);
    approx(r.positions[1].changeSinceReference, -10);
    assert.equal(r.referenceComplete, true);
    const legacy = Engine.calculate({ referenceBalance: 1000, referencePrices: { BTC: 105 }, positions });
    assert.equal(legacy.referenceComplete, false, "STOCKS não herda a referência da sigla pura");
  });

  it("painel consulta cotações pela chave do mercado (sem vazamento CRIPTO)", () => {
    const { panel } = loadPanel({ uid: null });
    const { quoteOf } = panel._test;
    assert.equal(quoteOf({ market: "STOCKS", symbol: "NVDA" }, { NVDA: { price: 10 } }), null);
    assert.equal(quoteOf({ market: "CRYPTO", symbol: "BTC" }, { BTC: { price: 10 } }).price, 10);
    assert.equal(quoteOf({ market: "CRYPTO", symbol: "BTC" }, { "CRYPTO:BTC": { price: 11 } }).price, 11);
    assert.equal(quoteOf({ market: "STOCKS", symbol: "NVDA" }, { "STOCKS:NVDA": { price: 12 } }).price, 12);
  });
});

/* ==================== 6. Cotações parciais e atraso ==================== */
describe("Regressão — cotações parciais e atraso", () => {
  it("mantém P/L por ativo e marca métricas consolidadas como incompletas", () => {
    const r = Engine.calculate({ referenceBalance: 1000, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: 110 },
      { market: "CRYPTO", symbol: "ETH", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: null },
    ] });
    assert.equal(r.success, true);
    approx(r.positions[0].pnl, 10);
    assert.equal(r.positions[1].pnl, null);
    assert.equal(r.positions[1].marketValue, null);
    assert.equal(r.positions[1].quoted, false);
    approx(r.pnlTotal, 10);
    assert.equal(r.quotesComplete, false);
    assert.equal(r.quoteCount, 1);
    assert.equal(r.validQuoteCount, 1);
    assert.equal(r.positionCount, 2);
    assert.deepEqual(r.missingQuoteKeys, ["CRYPTO:ETH"]);
    assert.equal(r.leverage, null);
    assert.equal(r.additionalLossSupported, null);
    assert.equal(r.riskState, "INDETERMINADO");
    assert.match(r.riskNote, /incompletas/i);
  });

  it("com todas as cotações as métricas consolidadas voltam", () => {
    const r = Engine.calculate({ referenceBalance: 1000, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: 110 },
      { market: "CRYPTO", symbol: "ETH", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: 90 },
    ] });
    assert.equal(r.quotesComplete, true);
    assert.equal(r.missingQuoteKeys.length, 0);
    approx(r.pnlTotal, 0);
    approx(r.leverage, 200 / 1000);
  });

  it("markStale reavalia mesmo com preço inalterado", () => {
    Adapter.detach();
    Adapter.configure({ referenceBalance: 1000, equityBasis: "deposited", referencePrices: { BTC: 100 },
      positions: [{ market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100 }] });
    const bus = new EventTarget();
    const previous = { add: globalThis.addEventListener, remove: globalThis.removeEventListener, dispatch: globalThis.dispatchEvent };
    globalThis.addEventListener = bus.addEventListener.bind(bus);
    globalThis.removeEventListener = bus.removeEventListener.bind(bus);
    globalThis.dispatchEvent = (event) => bus.dispatchEvent(event);
    try {
      const seen = [];
      const fn = Adapter.onResult((result) => seen.push(result));
      Adapter.attach();
      const tick = (price) => {
        globalThis.dispatchEvent(new CustomEvent("estudebitcoin:ticker-price", {
          detail: { symbol: "BTC", price, market: "CRYPTO", source: "test" },
        }));
      };
      tick(110);
      const afterTick = seen.length;
      assert.ok(afterTick >= 1);
      assert.equal(Adapter.getQuote("BTC", "CRYPTO").stale, false);
      Adapter.markStale("BTC", "CRYPTO");
      assert.ok(seen.length > afterTick, "markStale deve notificar consumidores");
      assert.equal(Adapter.getQuote("BTC", "CRYPTO").stale, true);
      assert.equal(seen[seen.length - 1].quotes["CRYPTO:BTC"].stale, true);
      Adapter.offResult(fn);
      Adapter.detach();
    } finally {
      globalThis.addEventListener = previous.add;
      globalThis.removeEventListener = previous.remove;
      globalThis.dispatchEvent = previous.dispatch;
    }
  });
});

/* ==================== 7. Simulações inválidas ==================== */
describe("Regressão — validação de simulação", () => {
  const base = { referenceBalance: 1000, equityBasis: "deposited", positions: [
    { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: 100 },
  ] };

  it("rejeita NaN, Infinity, texto, vazio e percentual abaixo de -100%", () => {
    for (const value of [NaN, Infinity, -Infinity, "abc", "", null, true, -101]) {
      const r = Engine.simulate(base, { "CRYPTO:BTC": value });
      assert.equal(r.success, false, String(value) + " deve falhar");
      assert.equal(r.code, "INVALID_SIMULATION");
    }
  });

  it("-100% é aceito e representa perda total do ativo (sem virar 'sem cotação')", () => {
    const r = Engine.simulate(base, { "CRYPTO:BTC": -100 });
    assert.equal(r.success, true);
    assert.equal(r.quotesComplete, true);
    approx(r.positions[0].currentPrice, 0);
    approx(r.pnlTotal, -100);
    approx(r.equity, 900);
    approx(r.additionalPnl, -100);
  });

  it("preserva a matemática LONG/SHORT", () => {
    const long = Engine.simulate(base, { "CRYPTO:BTC": -50 });
    approx(long.equity, 950);
    approx(long.positions[0].currentPrice, 50);
    const short = Engine.simulate({
      referenceBalance: 1000, equityBasis: "deposited",
      positions: [{ market: "CRYPTO", symbol: "ETH", side: "SHORT", quantity: 1, averagePrice: 100, currentPrice: 100 }],
    }, { "CRYPTO:ETH": 50 });
    approx(short.positions[0].currentPrice, 150);
    approx(short.pnlTotal, -50);
    approx(short.equity, 950);
  });

  it("aceita a chave legada (sigla pura) para CRIPTO", () => {
    const r = Engine.simulate(base, { BTC: -10 });
    approx(r.equity, 990);
  });
});

/* ==================== 8. Persistência e PanelSync opcional ==================== */
describe("Regressão — persistência íntegra e PanelSync opcional", () => {
  it("bind funciona sem PanelSync e grava no fallback local (usuário logado)", () => {
    const { panel, dom } = loadPanel({ uid: "user-1" });
    assert.equal(panel.bind(), true);
    assert.equal(panel.getState().positions.length, 5, "demo semeada sem PanelSync");
    const balance = dom.el("#rp-balance");
    balance.value = "3.000,00";
    balance.fire("change");
    const saved = JSON.parse(dom.store.get("eb_panel_risk_portfolio"));
    assert.equal(saved.owner, "user-1");
    assert.equal(saved.params.referenceBalance, 3000, "3.000 parseado como 3000");
    assert.equal(saved.params.positions[1].quantity, 0.25273989, "quantidade fracionária preservada");
    assert.equal(saved.params.positions[3].averagePrice, 65919.21, "preço médio preservado");
  });

  it("visitante não grava nada", () => {
    const { panel, dom } = loadPanel({ uid: null });
    panel.bind();
    const balance = dom.el("#rp-balance");
    balance.value = "1.234,56";
    balance.fire("change");
    assert.equal(dom.store.size, 0);
  });

  it("restaura a carteira salva do mesmo dono", () => {
    const store = new Map();
    const first = loadPanel({ uid: "user-1", store });
    first.panel.bind();
    const balance = first.dom.el("#rp-balance");
    balance.value = "2.500,50";
    balance.fire("change");
    const second = loadPanel({ uid: "user-1", store });
    assert.equal(second.panel.bind(), true);
    assert.equal(second.panel.getState().referenceBalance, 2500.5);
  });

  it("carteira incompatível é preservada e nunca sobrescrita por dados de exemplo", () => {
    const store = new Map();
    const legacy = { params: { schemaVersion: 1, referenceBalance: 999, positions: [] }, owner: "user-1", updatedAt: "t" };
    store.set("eb_panel_risk_portfolio", JSON.stringify(legacy));
    const { panel, dom } = loadPanel({ uid: "user-1", store });
    assert.equal(panel.bind(), true);
    assert.equal(panel.getState().positions.length, 5, "demo exibida, carteira antiga intacta");
    const balance = dom.el("#rp-balance");
    balance.value = "5.000,00";
    balance.fire("change");
    const kept = JSON.parse(store.get("eb_panel_risk_portfolio"));
    assert.equal(kept.params.schemaVersion, 1, "nada foi sobrescrito");
    assert.equal(kept.params.referenceBalance, 999);
  });

  it("applyState rejeita saldo negativo/ inválido e preserva preço médio original", () => {
    const { panel } = loadPanel({ uid: null });
    const base = { schemaVersion: 3, equityBasis: "deposited", referenceBalance: 100, referenceTimestamp: "t",
      referencePrices: { BTC: 1 }, settings: {},
      positions: [{ id: "rp-CRYPTO-BTC", market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 0.03489119, averagePrice: 65919.21 }] };
    assert.equal(panel.applyState({ ...base, referenceBalance: -1 }), false);
    assert.equal(panel.applyState({ ...base, referenceBalance: "abc" }), false);
    assert.equal(panel.applyState({ ...base, referenceBalance: null }), false);
    assert.equal(panel.applyState(base), true);
    assert.equal(panel.getState().positions[0].averagePrice, 65919.21);
    assert.equal(panel.getState().positions[0].quantity, 0.03489119);
    assert.equal(panel.getState().referencePrices.BTC, 65919.21, "referência contábil = preço médio, sem migração");
  });

  it("applyState aceita a mesma sigla em mercados distintos e rejeita duplicata no mesmo mercado", () => {
    const { panel } = loadPanel({ uid: null });
    const mk = (market, id) => ({ id, market, symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100 });
    const base = { schemaVersion: 3, equityBasis: "deposited", referenceBalance: 100, referenceTimestamp: "t",
      referencePrices: {}, settings: {}, positions: [mk("CRYPTO", "rp-CRYPTO-BTC"), mk("STOCKS", "rp-STOCKS-BTC")] };
    assert.equal(panel.applyState(base), true);
    assert.equal(panel.getState().positions.map((p) => p.market + ":" + p.symbol).join(","), "CRYPTO:BTC,STOCKS:BTC");
    const dup = { ...base, positions: [mk("CRYPTO", "a"), mk("CRYPTO", "b")] };
    assert.equal(panel.applyState(dup), false);
  });
});

describe("Regressão — isolamento de sessão no painel", () => {
  function state(balance) {
    return { schemaVersion: 3, equityBasis: "deposited", referenceBalance: balance, referenceTimestamp: "t",
      referencePrices: {}, settings: {}, positions: [{ id: "rp-CRYPTO-BTC", market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100 }] };
  }

  it("aplica apenas pull da sessão/UID atual, na ordem correta", () => {
    const { panel, host } = loadPanel({ uid: "A", sessionGeneration: 9 });
    assert.equal(panel.bind(), true);
    host.dispatchEvent(new host.CustomEvent("estudebitcoin:panel-pull", { detail: { panel: "risk_portfolio", uid: "B", sessionGeneration: 9, requestId: 1, updatedAt: "2026-12-01T00:00:00.000Z", params: state(100) } }));
    assert.equal(panel.getState().referenceBalance, 3000, "UID de outra conta é descartado");
    host.dispatchEvent(new host.CustomEvent("estudebitcoin:panel-pull", { detail: { panel: "risk_portfolio", uid: "A", sessionGeneration: 8, requestId: 2, updatedAt: "2026-12-02T00:00:00.000Z", params: state(200) } }));
    assert.equal(panel.getState().referenceBalance, 3000, "sessão anterior é descartada");
    host.dispatchEvent(new host.CustomEvent("estudebitcoin:panel-pull", { detail: { panel: "risk_portfolio", uid: "A", sessionGeneration: 9, requestId: 3, updatedAt: "2026-12-03T00:00:00.000Z", params: state(300) } }));
    assert.equal(panel.getState().referenceBalance, 300);
    host.dispatchEvent(new host.CustomEvent("estudebitcoin:panel-pull", { detail: { panel: "risk_portfolio", uid: "A", sessionGeneration: 9, requestId: 2, updatedAt: "2026-12-04T00:00:00.000Z", params: state(400) } }));
    assert.equal(panel.getState().referenceBalance, 300, "resposta fora de ordem é descartada");
  });
});
