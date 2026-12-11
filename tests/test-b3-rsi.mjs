import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { computeQuote, rsiWilder, QUOTE_WINDOWS, quotesCacheExpiredByWeek } from '../cloudflare/bitcoiniciantes-ia/src/index.js';

const TICKER_SRC = fs.readFileSync(new URL('../assets/js/ticker-widget.js', import.meta.url), 'utf8');
const WORKER_SRC = fs.readFileSync(new URL('../cloudflare/bitcoiniciantes-ia/src/index.js', import.meta.url), 'utf8');
const HTML_SRC = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

const B3_SYMBOLS = ['^BVSP', 'VALE3.SA', 'PETR4.SA', 'ITUB4.SA', 'BBDC4.SA', 'BBAS3.SA', 'QBTC11.SA', 'USIM5.SA'];
const TZ_B3 = 'America/Sao_Paulo';
const NOW = Date.parse('2026-11-02T20:00:00Z');
const CRYPTO_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const CRYPTO_WEEKLY_ROWS = Array.from({ length: 20 }, (_, index) => {
  const open = NOW - (20 - index) * CRYPTO_WEEK_MS;
  const close = 100 + ((index % 5) * 3) + (index % 2 ? 1 : -1);
  return [open, String(close - 1), String(close + 2), String(close - 2), String(close), '1000', open + CRYPTO_WEEK_MS - 1, '1000', 100, '500', '500', '0'];
});

// Série clássica de Wilder (33 fechamentos) — referência de cálculo do RSI.
const WILDER_CLOSES = [
  44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89,
  46.03, 45.61, 46.28, 46.28, 46.00, 46.03, 46.41, 46.22, 45.64, 46.21, 46.25,
  45.71, 46.45, 45.78, 45.35, 44.03, 44.18, 44.22, 44.57, 43.42, 42.66, 43.13,
];

// Série fechada usada nos testes dinâmicos de STOCKS/B3. Oscila para que a
// cotação provisória realmente altere o Wilder (uma série monótona daria 100).
const DYNAMIC_SERIES = Array.from({ length: 20 }, (_, index) =>
  100 + Math.sin(index / 2.3) * 7 + Math.cos(index / 1.7) * 3 + (index % 2 ? 0.8 : -0.8));

// Semana corrente do NOW (segunda 2026-11-02 00:00 BRT = 03:00Z).
const LIVE_WEEK = {
  weekStart: Date.parse('2026-11-02T03:00:00Z'),
  weekEnd: Date.parse('2026-11-09T03:00:00Z'),
};

function liveSeries(overrides = {}) {
  return { closes: DYNAMIC_SERIES.slice(), ...LIVE_WEEK, ...overrides };
}

// 262 velas + DUAS velas na semana em curso, como o Yahoo devolve hoje para
// vários papéis (a parcial até o último dia fechado + o pregão de hoje).
function weeklyPointsWithCurrentWeek(count = 262) {
  const points = weeklyPoints(count);
  points.push({ time: ts('2026-11-02T03:00:00Z'), close: 130 });
  points.push({ time: ts('2026-11-03T21:00:00Z'), close: 131 });
  return points;
}

function ts(iso) {
  return Math.floor(Date.parse(iso) / 1000);
}

function weeklyPoints(count, lastIso = '2026-10-30T13:30:00Z') {
  const last = Date.parse(lastIso);
  return Array.from({ length: count }, (_, index) => {
    const time = new Date(last - (count - 1 - index) * 7 * 24 * 60 * 60 * 1000).toISOString();
    return { time: ts(time), close: 100 + index * 0.5 };
  });
}

function makeRaw(points, meta = {}) {
  return {
    chart: {
      result: [
        {
          meta: { exchangeTimezoneName: TZ_B3, currency: 'BRL', ...meta },
          timestamp: points.map((item) => item.time),
          indicators: {
            quote: [
              {
                close: points.map((item) => item.close),
                volume: points.map(() => 1000),
              },
            ],
          },
        },
      ],
    },
  };
}

function settle() {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

function widgetButton(attrs) {
  const set = new Set();
  return {
    attrs,
    hidden: false,
    listeners: {},
    classList: {
      toggle(cls, on) { if (on) set.add(cls); else set.delete(cls); },
      contains(cls) { return set.has(cls); },
      add(cls) { set.add(cls); },
      remove(cls) { set.delete(cls); },
    },
    getAttribute(name) { return name in attrs ? attrs[name] : null; },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    click() { (this.listeners.click || []).forEach((fn) => fn({ target: this })); },
  };
}

// Monta o ticker-widget REAL num contexto vm com DOM mínimo, com os três
// painéis (CRIPTO/STOCKS/B3) e a legenda do RSI. O payload do Worker é criado
// DENTRO do contexto para que o objeto observado seja o mesmo que o widget usa.
function mountTicker(options = {}) {
  const requests = [];
  const events = [];
  const intervals = [];
  const documentListeners = {};
  const binanceRequests = [];
  const sockets = [];
  const pendingRsi = { resolve: null };
  const pendingCryptoTime = { resolve: null };
  const buttons = {
    '1h': widgetButton({ 'data-window': '1h' }),
    '24h': widgetButton({ 'data-window': '24h' }),
    '7d': widgetButton({ 'data-window': '7d' }),
    '30d': widgetButton({ 'data-window': '30d' }),
    '90d': widgetButton({ 'data-window': '90d', 'data-only-tab': 'stocks,b3' }),
    '1y': widgetButton({ 'data-window': '1y', 'data-only-tab': 'stocks,b3' }),
    '3y': widgetButton({ 'data-window': '3y', 'data-only-tab': 'stocks,b3' }),
  };
  const windowButtons = Object.values(buttons);
  const tabs = {
    crypto: widgetButton({ 'data-tab': 'crypto' }),
    stocks: widgetButton({ 'data-tab': 'stocks' }),
    b3: widgetButton({ 'data-tab': 'b3' }),
  };
  const tabButtons = Object.values(tabs);
  tabs.crypto.classList.add('active');
  buttons['24h'].classList.add('active');

  const grid = {
    innerHTML: '',
    style: {},
    parentNode: { insertBefore() {} },
    nextSibling: null,
    addEventListener() {},
    querySelector() { return null; },
    getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0 }; },
  };
  const status = { textContent: '' };
  const legend = { hidden: true, id: 'tq-rsi-legend' };
  const generic = () => ({
    value: '', textContent: '', title: '', style: {}, hidden: false, innerHTML: '',
    addEventListener() {}, querySelectorAll: () => [], setAttribute() {}, appendChild() {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  });
  const els = { 'ticker-grid': grid, 'ticker-status': status, 'tq-rsi-legend': legend };

  const sandbox = {
    console,
    navigator: {},
    CustomEvent: class {
      constructor(type, init) { this.type = type; this.detail = init && init.detail; }
    },
    WebSocket: class { constructor() { sockets.push(this); } close() {} },
    fetch: (url) => {
      const target = String(url);
      if (target.includes('api.binance.com')) {
        binanceRequests.push(target);
        if (target.includes('/api/v3/time')) {
          if (sandbox.__cryptoTimePending) {
            return new Promise((resolve) => { pendingCryptoTime.resolve = () => resolve({ ok: true, json: () => Promise.resolve({ serverTime: sandbox.__cryptoServerTime }) }); });
          }
          if (sandbox.__cryptoTimeFail) return Promise.resolve({ ok: false, json: () => Promise.resolve(null) });
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ serverTime: sandbox.__cryptoServerTime }) });
        }
        const pairMatch = /[?&]symbol=([^&]+)/.exec(target);
        const pair = pairMatch ? pairMatch[1] : '';
        if (sandbox.__cryptoRsiMode && target.includes('interval=1w')) {
          if (pair === sandbox.__cryptoFailPair) return Promise.resolve({ ok: false, json: () => Promise.resolve(null) });
          if (pair === sandbox.__cryptoInvalidPair) return Promise.resolve({ ok: true, json: () => Promise.resolve([CRYPTO_WEEKLY_ROWS[0], CRYPTO_WEEKLY_ROWS[0]]) });
          if (pair === sandbox.__cryptoFormingPair) {
            const rows = CRYPTO_WEEKLY_ROWS.slice(0, 15).map((row) => row.slice());
            rows[rows.length - 1][6] = sandbox.__cryptoServerTime + 1;
            return Promise.resolve({ ok: true, json: () => Promise.resolve(rows) });
          }
          return Promise.resolve({ ok: true, json: () => Promise.resolve(CRYPTO_WEEKLY_ROWS) });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve([
            [1, '100', '110', '90', '100', '1000'],
            [2, '110', '115', '100', '110', '1000'],
            [3, '121', '122', '115', '121', '1000'],
          ]),
        });
      }
      if (!target.includes('/api/quotes')) return Promise.resolve({ ok: false, json: () => Promise.resolve(null) });
      const assets = decodeURIComponent((/[?&]assets=([^&]+)/.exec(target) || [])[1] || '');
      const win = (/[?&]window=([^&]+)/.exec(target) || [])[1] || '24h';
      requests.push({ url: target, assets, window: win });
      if (win === '1wk' && sandbox.__pendingRsi) {
        return new Promise((resolve) => { pendingRsi.resolve = () => resolve({ ok: true, json: () => Promise.resolve(sandbox.__payload(assets, win)) }); });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve(sandbox.__payload(assets, win)) });
    },
    document: {
      hidden: false,
      readyState: 'complete',
      body: { appendChild() {}, removeChild() {} },
      getElementById: (id) => els[id] || (els[id] = generic()),
      querySelector: (sel) => {
        const m = /data-window="([^"]+)"/.exec(sel);
        return m ? buttons[m[1]] || null : null;
      },
      querySelectorAll: (sel) => {
        if (sel === '.ticker-window button') return windowButtons;
        if (sel === '.ticker-tabs button') return tabButtons;
        return [];
      },
      addEventListener(type, fn) { (documentListeners[type] ||= []).push(fn); },
      createElement: () => generic(),
    },
    window: {
      innerHeight: 800,
      addEventListener() {},
      dispatchEvent(event) { events.push({ type: event.type, detail: event.detail }); },
      setInterval: (fn, ms) => { intervals.push({ fn, ms, active: true }); return intervals.length; },
      clearInterval: (id) => { if (intervals[id - 1]) intervals[id - 1].active = false; },
      setTimeout: () => 0,
      clearTimeout: () => {},
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.__now = NOW;
  sandbox.__payloadMode = 'ok';
  sandbox.__cryptoServerTime = NOW;
  sandbox.__cryptoRsiMode = options.cryptoRsi === true;
  sandbox.__cryptoFailPair = options.cryptoFailPair || '';
  sandbox.__cryptoInvalidPair = options.cryptoInvalidPair || '';
  sandbox.__cryptoFormingPair = options.cryptoFormingPair || '';
  sandbox.__cryptoTimeFail = options.cryptoTimeFail === true;
  sandbox.__cryptoTimePending = options.cryptoTimePending === true;
  vm.createContext(sandbox);
  vm.runInContext('Date.now = function () { return __now; };', sandbox);

  // Dados do Worker: 8 papéis da B3, 24 STOCKS e RSI semanal por segmento.
  vm.runInContext(`
    globalThis.__B3 = [
      ["^BVSP", 167563.47, 1.23],
      ["VALE3.SA", 60.00, 1.5],
      ["PETR4.SA", 38.42, 2.0],
      ["ITUB4.SA", 35.10, 3.2],
      ["BBDC4.SA", 15.20, -1.4],
      ["BBAS3.SA", 27.30, -2.2],
      ["QBTC11.SA", 52.00, 5.0],
      ["USIM5.SA", 6.10, 0]
    ];
    globalThis.__RSI = {
      "^BVSP": 50,
      "VALE3.SA": 39.9,
      "PETR4.SA": 40,
      "ITUB4.SA": 44,
      "BBDC4.SA": 46,
      "BBAS3.SA": 71,
      "QBTC11.SA": 70,
      "USIM5.SA": null
    };
    // Série semanal FECHADA injetada pelo teste (opcional). Quando presente,
    // os cards recalculam o Wilder com a cotação regular do próprio card.
    globalThis.__applySeries = function (q) {
      var s = globalThis.__series && globalThis.__series[q.symbol];
      if (s && Array.isArray(s.closes)) {
        q.rsiCloses = s.closes.slice();
        q.rsiWeekStart = s.weekStart || 0;
        q.rsiWeekEnd = s.weekEnd || 0;
      }
      return q;
    };
    globalThis.__stockPrices = { NVDA: 204.64, "^GSPC": 5000 };
    globalThis.__b3Quotes = function (withRsi) {
      return __B3.map(function (item) {
        var q = {
          symbol: item[0],
          name: "NOME SUJO DA FONTE",
          price: item[1],
          changePct: item[2],
          volume: 1000,
          closes: [1, 2, 3],
          baseClose: item[1] / (1 + item[2] / 100),
          baseTime: 1700000000,
          currency: "BRL"
        };
        if (__payloadMode === "missingBase") delete q.baseClose;
        if (__payloadMode === "badBase") q.baseClose = 1;
        if (withRsi && __RSI[item[0]] !== null) q.rsi = __RSI[item[0]];
        return __applySeries(q);
      });
    };
    globalThis.__stockQuotes = function () {
      return [
        { symbol: "NVDA", name: "NVIDIA", price: __stockPrices.NVDA, changePct: 55.3, volume: 1000, closes: [1, 2, 3], currency: "USD", rsi: 68.5 },
        { symbol: "^GSPC", name: "S&P 500", price: __stockPrices["^GSPC"], changePct: 0.5, volume: 1000, closes: [1, 2, 3], currency: "USD" },
      ].map(__applySeries);
    };
    globalThis.__payload = function (assets, win) {
      if (win === "1wk") {
        if (__payloadMode === "wrongWindow") return { window: "24h", quotes: __b3Quotes(false) };
        var list = assets.split(",");
        if (__payloadMode === "lowStocks" && list.indexOf("VALE3.SA") !== -1) {
          var lowB3 = __b3Quotes(true);
          lowB3.find(function (quote) { return quote.symbol === "VALE3.SA"; }).rsi = 24.5;
          return { window: "1wk", quotes: lowB3 };
        }
        if (list.indexOf("VALE3.SA") !== -1) return { window: "1wk", quotes: __b3Quotes(true) };
        if (__payloadMode === "lowStocks") return { window: "1wk", quotes: [
          { symbol: "NVDA", name: "NVIDIA", price: __stockPrices.NVDA, changePct: 55.3, volume: 1000, closes: [1, 2, 3], currency: "USD", rsi: 30.5 },
        ] };
        return { window: "1wk", quotes: __stockQuotes() };
      }
      var list = assets.split(",");
      if (__payloadMode === "missingIbov" && list.indexOf("VALE3.SA") !== -1) {
        return { window: win, quotes: __b3Quotes(false).filter(function (quote) { return quote.symbol !== "^BVSP"; }) };
      }
      if (list.indexOf("VALE3.SA") !== -1) return { window: win, quotes: __b3Quotes(false) };
      return {
        window: win,
        quotes: __stockQuotes(),
        preMarketEstimates: globalThis.__preMarket || undefined
      };
    };
  `, sandbox);

  const source = fs.readFileSync(new URL('../assets/js/ticker-widget.js', import.meta.url), 'utf8');
  vm.runInContext(source, sandbox, { filename: 'ticker-widget.js' });

  return {
    grid,
    legend,
    events,
    requests,
    intervals,
    binanceRequests,
    sockets,
    buttons,
    sandbox,
    clickTab: (name) => tabs[name].click(),
    clickWindow: (name) => buttons[name].click(),
    tick5s: () => intervals[0].fn(),
    tick15s: () => intervals.find((interval) => interval.active && interval.ms === 15000)?.fn(),
    visibility(hidden) { sandbox.document.hidden = hidden; for (const fn of documentListeners.visibilitychange || []) fn(); },
    activeIntervals: (ms) => intervals.filter((interval) => interval.active && interval.ms === ms),
    pendingRsi,
    pendingCryptoTime,
  };
}

// Cotações da B3 (preço/variação). O request de `1wk` é só do RSI e nunca
// alimenta card, então fica de fora.
function b3Requests(requests) {
  return requests.filter((item) => item.window !== '1wk' && item.assets.includes('VALE3.SA'));
}

function rsiRequests(requests) {
  return requests.filter((item) => item.window === '1wk');
}

function cardSegment(html, symbol) {
  const start = html.indexOf('data-tq="' + symbol + '"');
  assert.ok(start >= 0, 'card de ' + symbol + ' existe no grid');
  const cardStart = html.lastIndexOf('<div', start);
  const next = html.indexOf('data-tq="', start + 10);
  return html.slice(cardStart, next === -1 ? html.length : next);
}

// Selo mínimo para o patch por tick (o harness não monta DOM real).
function fakeRsiBadge() {
  const classes = new Set(['tq-rsi', 'tq-rsi-compra']);
  return {
    textContent: '',
    title: '',
    attrs: {},
    classes,
    classList: {
      contains: (name) => classes.has(name),
      add: (name) => classes.add(name),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
    },
    setAttribute(name, value) { this.attrs[name] = value; },
  };
}

function sendCryptoTick(sockets, pair, price) {
  const socket = sockets[0];
  assert.ok(socket && typeof socket.onmessage === 'function', 'WebSocket conectado');
  socket.onmessage({ data: JSON.stringify({ stream: pair + '@ticker', data: { c: String(price), q: '1', P: '1' } }) });
}

describe('RSI semanal no Worker', () => {
  it('1. 1wk é janela interna: 5y de velas semanais e período 14', () => {
    const cfg = QUOTE_WINDOWS['1wk'];
    assert.ok(cfg, 'janela 1wk registrada');
    assert.equal(cfg.range, '5y');
    assert.equal(cfg.interval, '1wk');
    assert.equal(cfg.rsi, 14);
    assert.equal(cfg.windowMs, 7 * 24 * 60 * 60 * 1000);
    assert.equal(QUOTE_WINDOWS['1wk'].fallbacks, undefined, 'sem fallback silencioso para diário');
  });

  it('2. rsiWilder reproduz a série clássica de Wilder', () => {
    assert.equal(Number(rsiWilder(WILDER_CLOSES.slice(0, 15), 14).toFixed(2)), 70.46);
    assert.equal(Number(rsiWilder(WILDER_CLOSES, 14).toFixed(2)), 37.79);
  });

  it('3. rsiWilder exige period + 1 fechamentos', () => {
    assert.equal(rsiWilder(WILDER_CLOSES.slice(0, 14), 14), null);
    assert.equal(rsiWilder([], 14), null);
    assert.equal(rsiWilder(null, 14), null);
  });

  it('4. rsiWilder trata alta pura, série plana e buracos na série', () => {
    const ramp = Array.from({ length: 20 }, (_, i) => 10 + i);
    assert.equal(rsiWilder(ramp, 14), 100, 'sem perdas = 100');
    assert.equal(rsiWilder(new Array(20).fill(10), 14), null, 'sem ganho nem perda = null');
    const withNull = WILDER_CLOSES.slice();
    withNull[4] = null;
    assert.equal(rsiWilder(withNull, 14), null, 'null na série invalida');
    const withNaN = WILDER_CLOSES.slice();
    withNaN[4] = NaN;
    assert.equal(rsiWilder(withNaN, 14), null, 'NaN na série invalida');
  });

  it('5. rsiWilder cai em 14 quando o período é inválido', () => {
    assert.equal(Number(rsiWilder(WILDER_CLOSES, 0).toFixed(2)), 37.79);
    assert.equal(Number(rsiWilder(WILDER_CLOSES, 'x').toFixed(2)), 37.79);
  });

  it('6. computeQuote anexa rsi só quando a janela pede', () => {
    const raw = makeRaw(weeklyPoints(262));
    const withRsi = computeQuote(raw, 'VALE3.SA', QUOTE_WINDOWS['1wk'], NOW);
    assert.equal(typeof withRsi.rsi, 'number');
    assert.ok(Number.isFinite(withRsi.rsi));

    const withoutRsi = computeQuote(raw, 'VALE3.SA', QUOTE_WINDOWS['24h'], NOW);
    assert.equal('rsi' in withoutRsi, false, 'janelas de preço não carregam rsi');
    assert.equal(withoutRsi.baseClose, 230, 'envia o fechamento-base usado no changePct');
    assert.ok(weeklyPoints(262).some((point) => point.time === withoutRsi.baseTime), 'envia o timestamp-base');
  });

  it('6a. resposta sem série não inventa preço-base', () => {
    assert.equal(computeQuote({}, 'VALE3.SA', QUOTE_WINDOWS['24h'], NOW), null);
  });

  it('6b. RSI fechado remove TODAS as velas da semana em curso (duplicadas)', () => {
    const points = weeklyPointsWithCurrentWeek();
    const quote = computeQuote(makeRaw(points, { gmtoffset: -3 * 60 * 60 }), 'VALE3.SA', QUOTE_WINDOWS['1wk'], NOW);
    // As duas velas da semana corrente (02/11 e 03/11) ficam de fora.
    assert.equal(quote.rsiCloses.length, points.length - 2, 'semana em curso inteira fora');
    assert.equal(quote.rsiWeekStart, Date.parse('2026-11-02T03:00:00Z'), 'segunda 00:00 BRT');
    assert.equal(quote.rsiWeekEnd, Date.parse('2026-11-09T03:00:00Z'), 'próxima segunda 00:00 BRT');
    assert.deepEqual(
      quote.rsiCloses,
      points.slice(0, -2).map((item) => item.close),
      'remove exatamente as duas velas correntes sem alterar o histórico',
    );
    assert.equal(quote.rsiCloses.at(-1), points[points.length - 3].close, 'última semana fechada preservada');
    assert.equal(quote.price, 131, 'cotação regular segue sendo o preço do card');
    assert.equal(
      rsiWilder(quote.rsiCloses.concat([quote.price]), 14),
      rsiWilder(points.slice(0, -2).map((item) => item.close).concat([131]), 14),
      'fechadas + cotação viva = RSI dinâmico esperado',
    );
    // A série CRUA do Worker ainda conta a semana em curso: é o valor legado
    // (não usado pelo card), preservado só para compatibilidade.
    assert.equal(quote.rsi, rsiWilder(points.map((item) => item.close), 14));
  });

  it('6c. semana em curso usa o fuso da bolsa (horário de verão)', () => {
    const points = weeklyPoints(20, '2026-07-10T13:30:00Z');
    const meta = { exchangeTimezoneName: 'America/New_York', gmtoffset: -4 * 60 * 60, currency: 'USD' };
    const nowSummer = Date.parse('2026-07-15T20:00:00Z');
    const quote = computeQuote(makeRaw(points, meta), 'NVDA', QUOTE_WINDOWS['1wk'], nowSummer);
    assert.equal(quote.rsiWeekStart, Date.parse('2026-07-13T04:00:00Z'), 'segunda 00:00 EDT');
    assert.equal(quote.rsiWeekEnd, Date.parse('2026-07-20T04:00:00Z'));
    assert.equal(quote.rsiCloses.length, points.length, 'nenhuma vela na semana em curso');
  });

  it('6d. fim da semana respeita a virada de horário de verão', () => {
    const points = weeklyPoints(20, '2026-02-27T14:30:00Z');
    const meta = { exchangeTimezoneName: 'America/New_York', gmtoffset: -5 * 60 * 60, currency: 'USD' };
    const nowBeforeDst = Date.parse('2026-03-04T20:00:00Z');
    const quote = computeQuote(makeRaw(points, meta), 'NVDA', QUOTE_WINDOWS['1wk'], nowBeforeDst);
    assert.equal(quote.rsiWeekStart, Date.parse('2026-03-02T05:00:00Z'), 'segunda 00:00 EST');
    assert.equal(quote.rsiWeekEnd, Date.parse('2026-03-09T04:00:00Z'), 'próxima segunda 00:00 EDT');
    assert.equal(quote.rsiWeekEnd - quote.rsiWeekStart, 167 * 60 * 60 * 1000, 'semana civil tem 167h na entrada do DST');
  });

  it('7. RSI sai da série crua (262 velas), não do downsample de 40', () => {
    // Série semanal oscilante: o downsample espaça as amostras e desloca o RSI.
    const points = weeklyPoints(262).map((item, index) => ({
      ...item,
      close: 100 + Math.sin(index / 3) * 8 + Math.cos(index / 7) * 4 + index * 0.1,
    }));
    const quote = computeQuote(makeRaw(points), 'VALE3.SA', QUOTE_WINDOWS['1wk'], NOW);
    assert.equal(quote.closes.length, 40, 'closes do gráfico continuam reduzidos');
    assert.equal(
      quote.rsi,
      rsiWilder(points.map((item) => item.close), 14),
      'rsi usa a série completa',
    );
    // O RSI da série reduzida é diferente: é exatamente o erro que a janela evita.
    assert.notEqual(Number(rsiWilder(quote.closes.slice(), 14).toFixed(2)), Number(quote.rsi.toFixed(2)));
  });

  it('8. RSI é calculado antes do fillLastCandle', () => {
    const points = weeklyPoints(60);
    const withHole = points.map((item, index) => (index === points.length - 1 ? { ...item, close: null } : item));
    const meta = {
      regularMarketPrice: 999.99,
      regularMarketTime: ts('2026-10-30T18:00:00Z'),
    };
    const quote = computeQuote(makeRaw(withHole, meta), 'VALE3.SA', QUOTE_WINDOWS['1wk'], NOW);
    assert.equal(quote.price, 999.99, 'preço vivo preenche a última vela');
    assert.equal(
      quote.rsi,
      rsiWilder(points.slice(0, -1).map((item) => item.close), 14),
      'o ponto preenchido não entra no RSI',
    );
    assert.equal(quote.rsiCloses.length, points.length - 1, 'buraco não entra na série fechada');
    assert.equal(quote.rsiCloses.includes(999.99), false, 'cotação viva nunca entra na série fechada');
  });

  it('9. 1wk tem TTL próprio de 1h (não rebaixa tudo a cada minuto)', () => {
    assert.ok(WORKER_SRC.includes('const QUOTE_CACHE_TTL_1WK_MS = 60 * 60 * 1000;'));
    assert.ok(WORKER_SRC.includes('windowKey === "1wk"'));
  });

  it('9a. cache 1wk é ignorado quando a semana do payload já virou', () => {
    const body = { window: '1wk', entries: { 'VALE3.SA': { rsiWeekEnd: NOW } } };
    assert.equal(quotesCacheExpiredByWeek(body, NOW - 1), false, 'ainda dentro da semana');
    assert.equal(quotesCacheExpiredByWeek(body, NOW), true, 'limite atingido invalida o cache');
    assert.equal(quotesCacheExpiredByWeek(body, NOW + 1), true);
    assert.equal(quotesCacheExpiredByWeek({ window: '24h', entries: {} }, NOW), false, 'só a janela 1wk');
    assert.equal(quotesCacheExpiredByWeek({ window: '1wk', entries: {} }, NOW), false);
    assert.equal(quotesCacheExpiredByWeek(null, NOW), false);
  });

  it('10. 1wk nunca vira botão de janela na UI', () => {
    assert.equal(HTML_SRC.includes('data-window="1wk"'), false);
    assert.equal(HTML_SRC.includes('data-window=\\"1wk\\"'), false);
  });
});

describe('aba B3 no ticker', () => {
  it('11. lista fixa dos 8 ativos começa no Ibov e mantém ações .SA', () => {
    assert.ok(TICKER_SRC.includes('var B3 = ['));
    for (const symbol of B3_SYMBOLS) assert.ok(TICKER_SRC.includes('"' + symbol + '"'), 'lista contém ' + symbol);
    assert.ok(TICKER_SRC.indexOf('{ sym: "^BVSP"') < TICKER_SRC.indexOf('{ sym: "VALE3.SA"'), 'Ibov é o primeiro fixo');
    assert.equal(TICKER_SRC.includes('BPAC11.SA'), false, 'BPAC11 não é fixo');
    const declared = TICKER_SRC.match(/var B3 = \[([\s\S]*?)\n  \];/);
    assert.ok(declared, 'bloco B3 declarado');
    assert.equal((declared[1].match(/sym: "/g) || []).length, 8, 'exatamente 8 papéis');
  });

  it('12. B3 busca os 8 ativos numa chamada própria', async () => {
    const { requests, clickTab } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    const calls = b3Requests(requests);
    assert.equal(calls.length, 1, 'uma chamada para a aba B3');
    assert.equal(calls[0].assets.split(',').length, 8);
    assert.equal(calls[0].assets.split(',')[0], '^BVSP');
    assert.ok(calls[0].assets.split(',').slice(1).every((s) => s.endsWith('.SA')));
  });

  it('13. B3 não usa a lista de STOCKS nem depende do teto de 26', async () => {
    const { requests, clickTab } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    const calls = b3Requests(requests);
    assert.ok(calls.every((call) => !call.assets.includes('NVDA')), 'sem ativos de STOCKS');
    assert.ok(TICKER_SRC.includes('B3_ASSETS.join(",")'), 'usa a lista própria');
  });

  it('14. cards da B3 usam BRL, rótulo sem .SA e markup exato', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    const expected = '<div class="tq up1 has-rsi tq--b3" data-tq="VALE3.SA"><b class="tqSym">VALE3</b>' +
      '<span class="tq-rsi tq-rsi-compra" role="img" title="RSI 14 semanal: 39 — Compra"' +
      ' aria-label="RSI 39 — Compra">39</span>' +
      '<span class="tqPct tq-b3-pct tq-b3-pct--up">+1,50%<span class="tq-b3-pct-arrow" aria-hidden="true">↑</span></span><strong class="tqPrice">R$ 60,00</strong>' +
      '<div class="tq-b3-reference" aria-label="Agora 60,00. 24H 59,11"><div class="tq-b3-reference-col"><span class="tq-b3-reference-label">Agora</span><strong class="tq-b3-reference-price">60,00</strong></div><div class="tq-b3-reference-col"><span class="tq-b3-reference-label">24H</span><strong class="tq-b3-reference-price">59,11</strong></div></div></div>';
    assert.ok(grid.innerHTML.includes(expected), 'card VALE3 idêntico ao esperado');
    assert.equal(grid.innerHTML.includes('VALE3.SA</b>'), false, 'rótulo sem o sufixo .SA');
    assert.equal(grid.innerHTML.includes('NOME SUJO DA FONTE'), false, 'nome fixo do front, não o da fonte');
    assert.ok(grid.innerHTML.includes('R$ 38,42'), 'preço em reais');
    assert.ok(grid.innerHTML.indexOf('data-tq="^BVSP"') < grid.innerHTML.indexOf('data-tq="VALE3.SA"'), 'Ibov é o primeiro card');
    assert.ok(grid.innerHTML.includes('<b class="tqSym">IBOV</b>'), 'rótulo IBOV');
    assert.ok(cardSegment(grid.innerHTML, '^BVSP').includes('<strong class="tqPrice">167.563</strong>'), 'Ibov sem R$ nem pts');
    assert.ok(cardSegment(grid.innerHTML, '^BVSP').includes('class="tq-b3-reference" aria-label="Agora 167.563. 24H 165.527"'), 'Ibov usa o mesmo bloco Agora / 24H sem R$');
  });

  it('15. cards da B3 não têm sino nem botão Graham e mantêm selo acessível', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    for (const symbol of B3_SYMBOLS) {
      const segment = cardSegment(grid.innerHTML, symbol);
      assert.equal(segment.includes('tq-bell'), false, symbol + ' sem sino');
      assert.equal(segment.includes('tq-graham'), false, symbol + ' sem Graham');
    }
    assert.ok(cardSegment(grid.innerHTML, 'VALE3.SA').includes('role="img"'), 'selo com role=img');
  });

  it('15a. preço-base ausente ou incoerente vira travessão', async () => {
    for (const mode of ['missingBase', 'badBase']) {
      const { grid, sandbox, clickTab } = mountTicker();
      sandbox.__payloadMode = mode;
      await settle();
      clickTab('b3');
      await settle();
      const segment = cardSegment(grid.innerHTML, 'VALE3.SA');
      assert.ok(segment.includes('<strong class="tq-b3-reference-price">—</strong>'), mode + ' não exibe referência inválida');
    }
  });

  it('16. CRIPTO mantém o markup e STOCKS exibe RSI quando disponível', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    const btc = '<div class="tq up5" data-tq="BTC"><b class="tqSym">BTC</b>' +
      '<button class="tq-bell" data-bell="BTC" aria-label="Dispensar alerta" title="Dispensar alerta">&#128276;</button>' +
      '<span class="tqPct">+21,00%</span><strong class="tqPrice tq-sm">$ 121,00</strong></div>';
    assert.ok(grid.innerHTML.includes(btc), 'card CRIPTO inalterado');

    clickTab('stocks');
    await settle();
    const nvda = '<div class="tq up5 has-rsi" data-tq="NVDA"><b class="tqSym">NVDA</b>' +
      '<button class="tq-graham" data-graham="NVDA" aria-label="Ver preço justo de NVDA"' +
      ' title="Preço justo (Graham)">&#9878;</button>' +
      '<span class="tq-rsi tq-rsi-neutro" role="img" title="RSI 14 semanal: 68 — Neutro"' +
      ' aria-label="RSI 68 — Neutro">68</span>' +
      '<span class="tqPct">+55,30%</span><strong class="tqPrice">204,64</strong></div>';
    assert.ok(grid.innerHTML.includes(nvda), 'card STOCKS com RSI quando disponível');
    assert.equal(cardSegment(grid.innerHTML, '^GSPC').includes('tq-rsi-empty'), true, 'sem série suficiente mostra travessão no selo');
  });

  it('17. selo usa o inteiro exibido para classificar as três faixas', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    const cases = [
      ['VALE3.SA', 'compra', 39],
      ['PETR4.SA', 'neutro', 40],
      ['^BVSP', 'neutro', 50],
      ['ITUB4.SA', 'neutro', 44],
      ['BBDC4.SA', 'neutro', 46],
      ['BBAS3.SA', 'venda', 71],
      ['QBTC11.SA', 'neutro', 70],
    ];
    for (const [symbol, band, shown] of cases) {
      const segment = cardSegment(grid.innerHTML, symbol);
      assert.ok(segment.includes('tq-rsi-' + band), symbol + ' na faixa ' + band);
      assert.ok(segment.includes('>' + shown + '</span>'), symbol + ' exibe ' + shown);
    }
  });

  it('18. selo ausente quando o RSI é null', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    const segment = cardSegment(grid.innerHTML, 'USIM5.SA');
    assert.equal(segment.includes('tq-rsi'), false, 'USIM5 sem selo');
    assert.equal(segment.includes('has-rsi'), false, 'USIM5 sem a classe has-rsi');
    assert.equal(grid.innerHTML.includes('>undefined<'), false);
  });

  it('18a. falha isolada do Ibov mostra -- e preserva os demais cards', async () => {
    const { grid, sandbox, clickTab } = mountTicker();
    sandbox.__payloadMode = 'missingIbov';
    await settle();
    clickTab('b3');
    await settle();
    assert.ok(cardSegment(grid.innerHTML, '^BVSP').includes('<strong class="tqPrice">--</strong>'));
    assert.ok(cardSegment(grid.innerHTML, 'VALE3.SA').includes('R$ 60,00'));
  });

  it('19. selo tem role=img e aria-label com o inteiro e a faixa', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    const segment = cardSegment(grid.innerHTML, 'BBAS3.SA');
    assert.ok(segment.includes('role="img"'));
    assert.ok(segment.includes('aria-label="RSI 71 — Venda"'));
    assert.ok(segment.includes('title="RSI 14 semanal: 71 — Venda"'));
  });

  it('20. legenda aparece em CRIPTO, B3 e STOCKS', async () => {
    const { legend, clickTab } = mountTicker();
    await settle();
    assert.equal(legend.hidden, false, 'CRIPTO mostra a legenda');
    clickTab('stocks');
    await settle();
    assert.equal(legend.hidden, false, 'STOCKS mostra a legenda');
    clickTab('b3');
    await settle();
    assert.equal(legend.hidden, false, 'B3 mostra a legenda');
    clickTab('crypto');
    await settle();
    assert.equal(legend.hidden, false, 'volta a mostrar em CRIPTO');
    clickTab('stocks');
    await settle();
    assert.equal(legend.hidden, false, 'STOCKS volta a mostrar');
  });

  it('21. legenda é irmã do grid no HTML (não filha)', () => {
    const gridTag = HTML_SRC.indexOf('<div class="ticker-grid"');
    const legendTag = HTML_SRC.indexOf('<div class="tq-rsi-legend"');
    assert.ok(gridTag > 0, 'grid existe');
    assert.ok(legendTag > gridTag, 'legenda vem depois do grid');
    const between = HTML_SRC.slice(gridTag, legendTag);
    const opens = (between.match(/<div\b/g) || []).length;
    const closes = (between.match(/<\/div>/g) || []).length;
    assert.ok(opens > 0 && opens === closes, 'todas as divs do grid fecham antes da legenda');
  });

  it('21a. legenda usa três rótulos e remove a faixa amarela', () => {
    const legend = HTML_SRC.slice(HTML_SRC.indexOf('<div class="tq-rsi-legend"'), HTML_SRC.indexOf('</div>', HTML_SRC.indexOf('<div class="tq-rsi-legend"')) + 6);
    assert.ok(legend.includes('&lt;40 Compra'));
    assert.ok(legend.includes('>Neutro</span>'));
    assert.ok(legend.includes('&gt;70 Venda (RSI-Sem.)'));
    assert.equal(legend.includes('Atenção'), false);
    assert.equal(HTML_SRC.includes('tq-rsi-amarelo'), false);
    assert.equal(TICKER_SRC.includes('return "amarelo"'), false);
    assert.equal(HTML_SRC.includes('sobrevendido'), false);
    assert.equal(HTML_SRC.includes('sobrecomprado'), false);
  });

  it('21b. selo e bolinha RSI têm dimensões e estilo computados', async () => {
    const browser = await chromium.launch({
      headless: true,
      executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    });
    try {
      const page = await browser.newPage();
      await page.goto(new URL('../index.html', import.meta.url).href, { waitUntil: 'domcontentloaded' });
      const style = await page.evaluate(() => {
        const badge = document.createElement('span');
        badge.className = 'tq-rsi tq-rsi-compra';
        badge.textContent = '39';
        document.body.appendChild(badge);
        const card = document.createElement('div');
        card.className = 'tq has-rsi';
        const symbol = document.createElement('b');
        symbol.className = 'tqSym';
        card.appendChild(symbol);
        document.body.appendChild(card);
        const dot = document.createElement('i');
        dot.className = 'tq-rsi-dot tq-rsi-compra';
        document.body.appendChild(dot);
        const computed = getComputedStyle(badge);
        const symbolComputed = getComputedStyle(symbol);
        const dotComputed = getComputedStyle(dot);
        return {
          backgroundColor: computed.backgroundColor,
          color: computed.color,
          borderTopWidth: computed.borderTopWidth,
          borderRightWidth: computed.borderRightWidth,
          borderBottomWidth: computed.borderBottomWidth,
          borderLeftWidth: computed.borderLeftWidth,
          width: computed.width,
          height: computed.height,
          fontSize: computed.fontSize,
          fontWeight: computed.fontWeight,
          symbolPaddingRight: symbolComputed.paddingRight,
          dotWidth: dotComputed.width,
          dotHeight: dotComputed.height,
          dotBorderWidth: dotComputed.borderTopWidth,
          dotBackgroundColor: dotComputed.backgroundColor,
        };
      });
      assert.equal(style.backgroundColor, 'rgb(255, 255, 255)');
      assert.equal(style.color, 'rgb(0, 0, 0)');
      assert.deepEqual([
        style.borderTopWidth,
        style.borderRightWidth,
        style.borderBottomWidth,
        style.borderLeftWidth,
      ], ['4px', '4px', '4px', '4px']);
      assert.equal(style.width, '28px');
      assert.equal(style.height, '28px');
      assert.equal(style.fontSize, '10px');
      assert.equal(style.fontWeight, '800');
      assert.equal(style.symbolPaddingRight, '16px');
      assert.equal(style.dotWidth, '14px');
      assert.equal(style.dotHeight, '14px');
      assert.equal(style.dotBorderWidth, '3px');
      assert.equal(style.dotBackgroundColor, 'rgb(255, 255, 255)');
    } finally {
      await browser.close();
    }
  });

  it('22. 90D/1Y/3Y continuam disponíveis na B3', async () => {
    const { buttons, requests, clickTab, clickWindow } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    for (const win of ['90d', '1y', '3y']) {
      assert.equal(buttons[win].hidden, false, win + ' visível na B3');
    }
    clickWindow('3y');
    await settle();
    const last = b3Requests(requests).at(-1);
    assert.equal(last.window, '3y', 'B3 pede a janela de 3 anos');
    assert.equal(buttons['24h'].classList.contains('active'), false);
    assert.equal(buttons['3y'].classList.contains('active'), true);
  });

  it('23. RSI é buscado uma vez e sobrevive ao refresh de 15s', async () => {
    const { requests, clickTab, clickWindow, tick15s } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    assert.equal(rsiRequests(requests).length, 1, 'um request de 1wk');

    const before = b3Requests(requests).length;
    tick15s();
    await settle();
    tick15s();
    await settle();
    assert.equal(rsiRequests(requests).length, 1, 'refresh de 15s não rebate no 1wk');
    assert.ok(b3Requests(requests).length > before, 'mas as cotações foram atualizadas');

    clickWindow('7d');
    await settle();
    assert.equal(rsiRequests(requests).length, 1, 'trocar de janela não rebate no 1wk');
  });

  it('24. RSI é rebuscado depois de 1h', async () => {
    const { requests, sandbox, clickTab, tick15s } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    assert.equal(rsiRequests(requests).length, 1);

    sandbox.__now += 61 * 60 * 1000;
    tick15s();
    await settle();
    assert.equal(rsiRequests(requests).length, 2, 'memo vencido rebusca');
  });

  it('25. payload de janela errada não apaga o RSI anterior', async () => {
    const { grid, requests, sandbox, clickTab, tick15s } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    assert.ok(grid.innerHTML.includes('tq-rsi-compra'));

    sandbox.__payloadMode = 'wrongWindow';
    sandbox.__now += 61 * 60 * 1000;
    tick15s();
    await settle();
    assert.ok(rsiRequests(requests).length >= 2, 'tentou rebuscar');
    assert.ok(grid.innerHTML.includes('tq-rsi-compra'), 'selo anterior preservado');
  });

  it('26. B3 não emite estudebitcoin:ticker-price', async () => {
    const { events, clickTab } = mountTicker();
    await settle();
    events.length = 0;
    clickTab('b3');
    await settle();
    const leaked = events.filter((event) => event.type === 'estudebitcoin:ticker-price' &&
      String(event.detail && event.detail.symbol).endsWith('.SA'));
    assert.equal(leaked.length, 0, 'nenhum preço em BRL vaza para o portfólio');
  });

  it('27. STOCKS continua emitindo ticker-price', async () => {
    const { events, clickTab } = mountTicker();
    await settle();
    events.length = 0;
    clickTab('stocks');
    await settle();
    const nvda = events.filter((event) => event.type === 'estudebitcoin:ticker-price' &&
      event.detail && event.detail.symbol === 'NVDA');
    assert.ok(nvda.length >= 1, 'STOCKS segue transmitindo');
    assert.equal(nvda[0].detail.price, 204.64);
  });

  it('28. trocar de aba não mistura RSI com STOCKS', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    assert.ok(grid.innerHTML.includes('tq-rsi'));
    clickTab('stocks');
    await settle();
    assert.ok(grid.innerHTML.includes('tq-rsi'), 'STOCKS com seu próprio RSI');
    assert.ok(grid.innerHTML.includes('data-tq="NVDA"'), 'cards de STOCKS renderizados');
    assert.ok(cardSegment(grid.innerHTML, 'NVDA').includes('tq-rsi-neutro'), 'RSI próprio de STOCKS');
    assert.equal(cardSegment(grid.innerHTML, 'NVDA').includes('tq-rsi-compra'), false, 'não usa RSI da B3');
  });

  it('29. janela ativa é preservada ao entrar na B3', async () => {
    const { requests, clickTab, clickWindow } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    clickWindow('1y');
    await settle();
    clickTab('b3');
    await settle();
    const last = b3Requests(requests).at(-1);
    assert.equal(last.window, '1y', 'B3 herda a janela permitida');
  });

  it('30. voltar para CRIPTO reseta janela longa', async () => {
    const { buttons, clickTab, clickWindow } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    clickWindow('3y');
    await settle();
    clickTab('crypto');
    await settle();
    assert.equal(buttons['3y'].hidden, true, '3Y oculto em CRIPTO');
    assert.equal(buttons['24h'].classList.contains('active'), true, 'volta para 24h');
  });

  it('31. STOCKS faz chamada semanal window=1wk ao ser ativada', async () => {
    const { requests, clickTab } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    assert.equal(rsiRequests(requests).length, 1);
  });

  it('32. chamada semanal de STOCKS contém os 24 símbolos atuais', async () => {
    const { requests, clickTab } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    const rsiReq = rsiRequests(requests)[0];
    assert.ok(rsiReq);
    const symbols = rsiReq.assets.split(',');
    assert.equal(symbols.length, 24);
    assert.ok(symbols.includes('NVDA'));
    assert.ok(symbols.includes('^GSPC'));
    assert.equal(symbols.includes('VALE3.SA'), false);
  });

  it('33. nenhuma chamada semanal excede 26 ativos', async () => {
    const { requests, clickTab } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    clickTab('stocks');
    await settle();
    for (const request of rsiRequests(requests)) assert.ok(request.assets.split(',').length <= 26);
  });

  it('34. cards STOCKS com RSI numérico exibem selo', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    const segment = cardSegment(grid.innerHTML, 'NVDA');
    assert.ok(segment.includes('tq-rsi'));
    assert.ok(segment.includes('has-rsi'));
  });

  it('35. cards STOCKS sem RSI mostram travessão no selo', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    const segment = cardSegment(grid.innerHTML, '^GSPC');
    assert.ok(segment.includes('tq-rsi-empty'), 'selo com travessão');
    assert.ok(segment.includes('>—</span>'), 'texto do selo é —');
    assert.equal(segment.includes('>NaN'), false);
    assert.equal(segment.includes('>undefined'), false);
  });

  it('36. STOCKS usa seus próprios valores de RSI', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    const segment = cardSegment(grid.innerHTML, 'NVDA');
    assert.ok(segment.includes('>68</span>'));
    assert.ok(segment.includes('tq-rsi-neutro'));
  });

  it('37. RSI de B3 não aparece em STOCKS', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    clickTab('stocks');
    await settle();
    assert.equal(cardSegment(grid.innerHTML, 'NVDA').includes('>39</span>'), false);
    assert.equal(cardSegment(grid.innerHTML, 'NVDA').includes('>71</span>'), false);
  });

  it('38. RSI de STOCKS não aparece em B3', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    clickTab('b3');
    await settle();
    assert.equal(grid.innerHTML.includes('data-tq="NVDA"'), false);
    assert.equal(cardSegment(grid.innerHTML, 'VALE3.SA').includes('>68</span>'), false);
  });

  it('39. memo de B3 e STOCKS é independente', async () => {
    const { requests, clickTab, tick15s } = mountTicker();
    await settle();
    clickTab('b3');
    await settle();
    assert.equal(rsiRequests(requests).length, 1);
    clickTab('stocks');
    await settle();
    assert.equal(rsiRequests(requests).length, 2);
    tick15s();
    await settle();
    assert.equal(rsiRequests(requests).length, 2);
  });

  it('40. refresh de 15s não repete chamada semanal válida de STOCKS', async () => {
    const { requests, clickTab, tick15s } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    tick15s();
    tick15s();
    await settle();
    assert.equal(rsiRequests(requests).length, 1);
  });

  it('41. após expirar TTL, nova chamada semanal de STOCKS é permitida', async () => {
    const { requests, sandbox, clickTab, tick15s } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    sandbox.__now += 61 * 60 * 1000;
    tick15s();
    await settle();
    assert.equal(rsiRequests(requests).length, 2);
  });

  it('42. legenda aparece em STOCKS', async () => {
    const { legend, clickTab } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    assert.equal(legend.hidden, false);
  });

  it('43. legenda permanece visível em CRIPTO', async () => {
    const { legend, clickTab } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    clickTab('crypto');
    await settle();
    assert.equal(legend.hidden, false);
  });

  it('44. CRIPTO continua sem selo', async () => {
    const { grid } = mountTicker();
    await settle();
    assert.equal(grid.innerHTML.includes('tq-rsi'), false);
  });

  it('45. STOCKS continua emitindo estudebitcoin:ticker-price', async () => {
    const { events, clickTab } = mountTicker();
    await settle();
    events.length = 0;
    clickTab('stocks');
    await settle();
    assert.ok(events.some((event) => event.type === 'estudebitcoin:ticker-price' && event.detail?.symbol === 'NVDA'));
  });

  it('46. STOCKS continua exibindo o botão Graham', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    assert.ok(grid.innerHTML.includes('tq-graham'));
    assert.ok(grid.innerHTML.includes('data-graham="NVDA"'));
  });

  it('47. chamadas semanais simultâneas de STOCKS são deduplicadas enquanto pendentes', async () => {
    const { requests, sandbox, clickTab, tick15s, pendingRsi } = mountTicker();
    sandbox.__pendingRsi = true;
    await settle();
    clickTab('stocks');
    tick15s();
    tick15s();
    await settle();
    assert.equal(rsiRequests(requests).length, 1);
    assert.equal(typeof pendingRsi.resolve, 'function');
    pendingRsi.resolve();
    await settle();
    assert.ok(rsiRequests(requests).length === 1);
  });

  it('48. B3 continua sem botão Graham após visitar STOCKS', async () => {
    const { grid, clickTab } = mountTicker();
    await settle();
    clickTab('stocks');
    await settle();
    clickTab('b3');
    await settle();
    assert.equal(grid.innerHTML.includes('tq-graham'), false);
  });

  it('49. B3 pulsa cards com RSI semanal abaixo de 29', async () => {
    const { grid, sandbox, clickTab } = mountTicker();
    sandbox.__payloadMode = 'lowStocks';
    await settle();
    clickTab('b3');
    await settle();
    assert.ok(cardSegment(grid.innerHTML, 'VALE3.SA').includes('rsi-low-pulse'), 'pulso exclusivo da B3');
  });

  it('50. STOCKS pulsa cards com RSI semanal abaixo de 31', async () => {
    const { grid, sandbox, clickTab } = mountTicker();
    sandbox.__payloadMode = 'lowStocks';
    await settle();
    clickTab('stocks');
    await settle();
    assert.ok(cardSegment(grid.innerHTML, 'NVDA').includes('rsi-low-pulse'), 'STOCKS com pulso');
  });

  it('51. pulso RSI é limitado a 20 ciclos e não reinicia indefinidamente', () => {
    assert.ok(TICKER_SRC.includes('RSI_LOW_PULSE_LIMIT = 20'));
    assert.ok(TICKER_SRC.includes('b3: 29, stocks: 31'));
    assert.ok(HTML_SRC.includes('tq-rsi-low-pulse 1.4s ease-in-out 20'));
    assert.ok(HTML_SRC.includes('box-shadow: 0 0 0 5px #000'), 'pulso de B3 e STOCKS usa preto puro');
    assert.equal(HTML_SRC.includes('rgba(255,0,0,.5)'), false, 'pulso RSI não usa vermelho');
    assert.equal(HTML_SRC.includes('rgba(239,68,68,.5)'), false, 'pulso RSI não usa vermelho antigo');
    assert.ok(TICKER_SRC.includes('animationiteration'));
    assert.ok(TICKER_SRC.includes('animationend'));
  });

  it('51a. limites do RSI são centralizados em 40 e 70', () => {
    assert.match(TICKER_SRC, /var RSI_COMPRA_LIMITE = 40;/);
    assert.match(TICKER_SRC, /var RSI_VENDA_LIMITE = 70;/);
    assert.equal(TICKER_SRC.includes('<= 45'), false);
  });

  it('51b. cores do RSI são amarelo, cinza e azul elétrico', () => {
    assert.ok(HTML_SRC.includes('--rsi-compra-color:#FFD400'));
    assert.ok(HTML_SRC.includes('--rsi-neutro-color:#9ca3af'));
    assert.ok(HTML_SRC.includes('--rsi-venda-color:#1E6BFF'));
    assert.equal(HTML_SRC.includes('.tq-rsi-verde'), false);
    assert.equal(HTML_SRC.includes('.tq-rsi-vermelho'), false);
    assert.equal(HTML_SRC.includes('.tq-rsi-dot.tq-rsi-verde'), false);
    assert.equal(HTML_SRC.includes('.tq-rsi-dot.tq-rsi-vermelho'), false);
  });

  it('52. CRIPTO usa o mapeamento explícito dos oito pares Binance', () => {
    for (const [symbol, pair] of [
      ['BTC', 'BTCUSDT'], ['ETH', 'ETHUSDT'], ['SOL', 'SOLUSDT'], ['LINK', 'LINKUSDT'],
      ['AVAX', 'AVAXUSDT'], ['RENDER', 'RENDERUSDT'], ['PAXG', 'PAXGUSDT'], ['USDT-BRL', 'USDTBRL'],
    ]) {
      assert.ok(TICKER_SRC.includes('["' + symbol + '", "' + pair + '",'), symbol + ' mapeado');
    }
    assert.equal(TICKER_SRC.includes('RNDRUSDT'), false, 'não usa RNDRUSDT');
  });

  it('53. CRIPTO busca RSI semanal para os oito pares e exibe os selos', async () => {
    const { grid, binanceRequests } = mountTicker({ cryptoRsi: true });
    await settle();
    const weekly = binanceRequests.filter((url) => url.includes('interval=1w'));
    assert.equal(weekly.length, 8);
    assert.ok(weekly.some((url) => url.includes('symbol=BTCUSDT')));
    assert.ok(weekly.some((url) => url.includes('symbol=USDTBRL')));
    assert.ok(cardSegment(grid.innerHTML, 'BTC').includes('tq-rsi'));
    assert.ok(cardSegment(grid.innerHTML, 'USDT-BRL').includes('RSI 14 semanal do par USDT/BRL'));
  });

  it('54. candle semanal em formação entra no RSI como fechamento provisório', async () => {
    const { grid } = mountTicker({ cryptoRsi: true, cryptoFormingPair: 'BTCUSDT' });
    await settle();
    const segment = cardSegment(grid.innerHTML, 'BTC');
    assert.ok(segment.includes('tq-rsi'), 'BTC usa a vela em formação');
    const closed = CRYPTO_WEEKLY_ROWS.slice(0, 14).map((row) => Number(row[4]));
    const expected = Math.floor(rsiWilder(closed.concat([121]), 14));
    assert.ok(
      segment.includes('title="RSI 14 semanal: ' + expected + ' — '),
      'valor = série fechada + cotação viva, exibido no inteiro',
    );
    assert.ok(cardSegment(grid.innerHTML, 'ETH').includes('tq-rsi'), 'os demais pares seguem com selo');
  });

  it('54a. selo cripto exibe inteiro no mesmo formato de B3 e STOCKS', async () => {
    const { grid, clickTab } = mountTicker({ cryptoRsi: true });
    await settle();
    assert.match(
      cardSegment(grid.innerHTML, 'BTC'),
      /class="tq-rsi tq-rsi-(compra|neutro|venda)"[^>]*>\d{1,3}<\/span>/,
    );
    assert.equal(grid.innerHTML.includes('tq-rsi--decimal'), false, 'sem classe de decimal em CRIPTO');
    clickTab('b3');
    await settle();
    assert.equal(grid.innerHTML.includes('tq-rsi--decimal'), false, 'B3 continua inteiro');
    assert.ok(cardSegment(grid.innerHTML, 'BBAS3.SA').includes('title="RSI 14 semanal: 71 — Venda"'));
  });

  it('54b. tick ao vivo recalcula o selo sem nova requisição à Binance', async () => {
    const { grid, sockets, binanceRequests } = mountTicker({ cryptoRsi: true });
    await settle();
    const badge = fakeRsiBadge();
    grid.querySelector = (sel) => (sel.includes('data-tq="BTC"') && sel.includes('.tq-rsi') ? badge : null);
    const weeklyBefore = binanceRequests.filter((url) => url.includes('interval=1w')).length;
    sendCryptoTick(sockets, 'btcusdt', 200);
    await settle();
    const expected = String(Math.floor(rsiWilder(CRYPTO_WEEKLY_ROWS.map((row) => Number(row[4])).concat([200]), 14)));
    assert.equal(badge.textContent, expected);
    assert.ok(badge.classes.has('tq-rsi-venda'), 'faixa acompanha o novo valor');
    assert.equal(binanceRequests.filter((url) => url.includes('interval=1w')).length, weeklyBefore, 'sem novas requisições');
  });

  it('54c. atualizações repetidas não acumulam nem duplicam a vela em formação', async () => {
    const { grid, sockets } = mountTicker({ cryptoRsi: true });
    await settle();
    const badge = fakeRsiBadge();
    grid.querySelector = (sel) => (sel.includes('data-tq="BTC"') && sel.includes('.tq-rsi') ? badge : null);
    const closed = CRYPTO_WEEKLY_ROWS.map((row) => Number(row[4]));
    for (let i = 0; i < 5; i += 1) sendCryptoTick(sockets, 'btcusdt', 200);
    await settle();
    const expected = String(Math.floor(rsiWilder(closed.concat([200]), 14)));
    assert.equal(badge.textContent, expected, 'mesmo preço = mesmo RSI (idempotente)');
    sendCryptoTick(sockets, 'btcusdt', 150);
    sendCryptoTick(sockets, 'btcusdt', 250);
    sendCryptoTick(sockets, 'btcusdt', 200);
    await settle();
    assert.equal(badge.textContent, expected, 'volta ao mesmo valor: nada foi acumulado');
  });

  it('54d. preço inválido não altera o selo nem quebra o ticker', async () => {
    const { grid, sockets } = mountTicker({ cryptoRsi: true });
    await settle();
    const badge = fakeRsiBadge();
    grid.querySelector = (sel) => (sel.includes('data-tq="BTC"') && sel.includes('.tq-rsi') ? badge : null);
    sendCryptoTick(sockets, 'btcusdt', 200);
    await settle();
    const before = badge.textContent;
    sendCryptoTick(sockets, 'btcusdt', 0);
    sendCryptoTick(sockets, 'btcusdt', 'abc');
    await settle();
    assert.equal(badge.textContent, before);
  });

  it('54e. virada de semana invalida a série antiga mesmo com TTL válido', async () => {
    const { binanceRequests, sandbox, tick5s } = mountTicker({ cryptoRsi: true });
    await settle();
    // Domingo 23:55 UTC: TTL vencido, nova série da semana que está fechando.
    sandbox.__now = Date.parse('2026-11-08T23:55:00Z');
    sandbox.__cryptoServerTime = sandbox.__now;
    tick5s();
    await settle();
    const afterSunday = binanceRequests.filter((url) => url.includes('interval=1w')).length;
    assert.equal(afterSunday, 16, 'TTL vencido refaz os oito pares');
    // Segunda 00:05 UTC: 10 min depois (TTL válido), mas a semana virou.
    sandbox.__now = Date.parse('2026-11-09T00:05:00Z');
    sandbox.__cryptoServerTime = sandbox.__now;
    tick5s();
    await settle();
    assert.equal(
      binanceRequests.filter((url) => url.includes('interval=1w')).length,
      afterSunday + 8,
      'virada de semana força nova busca',
    );
  });

  it('55. RSI cripto respeita TTL individual de uma hora', async () => {
    const { binanceRequests, sandbox, tick5s } = mountTicker({ cryptoRsi: true });
    await settle();
    const before = binanceRequests.filter((url) => url.includes('interval=1w')).length;
    tick5s();
    await settle();
    assert.equal(binanceRequests.filter((url) => url.includes('interval=1w')).length, before);
    sandbox.__now += 60 * 60 * 1000 + 1;
    tick5s();
    await settle();
    assert.equal(binanceRequests.filter((url) => url.includes('interval=1w')).length, before + 8);
  });

  it('56. falha de um par não invalida os demais e reintenta após cinco minutos', async () => {
    const { grid, binanceRequests, sandbox, tick5s } = mountTicker({ cryptoRsi: true, cryptoFailPair: 'RENDERUSDT' });
    await settle();
    assert.ok(cardSegment(grid.innerHTML, 'BTC').includes('tq-rsi'));
    assert.equal(cardSegment(grid.innerHTML, 'RENDER').includes('tq-rsi'), false);
    const initial = binanceRequests.filter((url) => url.includes('interval=1w')).length;
    sandbox.__now += 4 * 60 * 1000;
    tick5s();
    await settle();
    assert.equal(binanceRequests.filter((url) => url.includes('interval=1w')).length, initial);
    sandbox.__now += 60 * 1000 + 1;
    sandbox.__cryptoFailPair = '';
    tick5s();
    await settle();
    assert.equal(binanceRequests.filter((url) => url.includes('interval=1w')).length, initial + 1);
  });

  it('57. resposta inválida de um par não afeta os outros', async () => {
    const { grid } = mountTicker({ cryptoRsi: true, cryptoInvalidPair: 'PAXGUSDT' });
    await settle();
    assert.equal(cardSegment(grid.innerHTML, 'PAXG').includes('tq-rsi'), false);
    assert.ok(cardSegment(grid.innerHTML, 'ETH').includes('tq-rsi'));
  });

  it('58. falha global de /time usa cooldown global sem marcar oito falhas individuais', async () => {
    const { grid, binanceRequests, sandbox, tick5s } = mountTicker({ cryptoRsi: true, cryptoTimeFail: true });
    await settle();
    assert.equal(binanceRequests.filter((url) => url.includes('/api/v3/time')).length, 1);
    assert.equal(binanceRequests.filter((url) => url.includes('interval=1w')).length, 0);
    assert.equal(cardSegment(grid.innerHTML, 'BTC').includes('tq-rsi'), false);
    sandbox.__cryptoTimeFail = false;
    sandbox.__now += 5 * 60 * 1000 + 1;
    tick5s();
    await settle();
    assert.equal(binanceRequests.filter((url) => url.includes('interval=1w')).length, 8);
  });

  it('59. requisições RSI cripto simultâneas compartilham a mesma pendência', async () => {
    const { binanceRequests, pendingCryptoTime, sandbox, tick5s } = mountTicker({ cryptoRsi: true, cryptoTimePending: true });
    await settle();
    tick5s();
    tick5s();
    await settle();
    assert.equal(binanceRequests.filter((url) => url.includes('/api/v3/time')).length, 1);
    assert.equal(binanceRequests.filter((url) => url.includes('interval=1w')).length, 0);
    assert.equal(typeof pendingCryptoTime.resolve, 'function');
    sandbox.__cryptoTimePending = false;
    pendingCryptoTime.resolve();
    await settle();
    assert.equal(binanceRequests.filter((url) => url.includes('interval=1w')).length, 8);
  });

  it('60. RSI vencido deixa de ser exibido durante falha de atualização', async () => {
    const { grid, sandbox, tick5s } = mountTicker({ cryptoRsi: true });
    await settle();
    assert.ok(cardSegment(grid.innerHTML, 'BTC').includes('tq-rsi'));
    sandbox.__now += 60 * 60 * 1000 + 1;
    sandbox.__cryptoTimeFail = true;
    tick5s();
    await settle();
    assert.equal(cardSegment(grid.innerHTML, 'BTC').includes('tq-rsi'), false);
  });

  it('61. selo RSI cripto não substitui alertFlash nem cria pulso RSI', () => {
    assert.ok(HTML_SRC.includes('.tq.alert-triggered'));
    assert.ok(HTML_SRC.includes('animation: alertFlash 0.8s infinite'));
    assert.ok(TICKER_SRC.includes('(activeTab === "b3" || activeTab === "stocks") && typeof activeRsi'));
    assert.equal(TICKER_SRC.includes('activeTab === "crypto" && typeof activeRsi'), false);
  });

  it('62. B3 e STOCKS usam 15 s visíveis, param ocultos e retomam uma vez', async () => {
    const h = mountTicker();
    await settle();
    assert.equal(h.activeIntervals(5000).length, 1, 'CRIPTO mantém o ciclo de 5 s');
    assert.equal(h.activeIntervals(15000).length, 0);
    assert.equal(h.activeIntervals(60000).length, 1, 'broadcast mantém 60 s');

    h.clickTab('b3');
    await settle();
    assert.equal(h.activeIntervals(15000).length, 1);
    const beforeFive = h.requests.length;
    h.tick5s();
    await settle();
    assert.equal(h.requests.length, beforeFive, 'o ciclo CRIPTO não consulta a B3');
    h.activeIntervals(15000)[0].fn();
    await settle();
    assert.equal(h.requests.length, beforeFive + 1, 'um lote B3 após 15 s');

    h.visibility(true);
    assert.equal(h.activeIntervals(15000).length, 0);
    assert.equal(h.activeIntervals(60000).length, 0);
    const beforeHidden = h.requests.length;
    h.tick5s();
    await settle();
    assert.equal(h.requests.length, beforeHidden, 'sem cotação B3 enquanto oculta');
    h.visibility(false);
    await settle();
    assert.equal(h.requests.length, beforeHidden + 2, 'uma B3 e um broadcast ao retornar');
    h.visibility(false);
    assert.equal(h.requests.length, beforeHidden + 2, 'evento visível repetido não duplica');
    assert.equal(h.activeIntervals(15000).length, 1);
    assert.equal(h.activeIntervals(60000).length, 1);

    h.clickTab('stocks');
    await settle();
    assert.equal(h.activeIntervals(15000).length, 1, 'somente um timer de ações');
    h.visibility(true);
    const beforeStocksReturn = h.requests.length;
    h.visibility(false);
    await settle();
    assert.equal(h.requests.length, beforeStocksReturn + 1, 'STOCKS retoma sem duplicar seu lote');

    h.clickTab('crypto');
    await settle();
    assert.equal(h.activeIntervals(15000).length, 0);
    const beforeCrypto = h.binanceRequests.length;
    h.tick5s();
    await settle();
    assert.ok(h.binanceRequests.length > beforeCrypto, 'Binance continua no ciclo de 5 s');
  });

  it('63. B3 recalcula o RSI a cada cotação de 15s sem novo request 1wk', async () => {
    const h = mountTicker();
    h.sandbox.__series = { 'VALE3.SA': liveSeries() };
    await settle();
    h.clickTab('b3');
    await settle();
    const first = Math.floor(rsiWilder(DYNAMIC_SERIES.concat([60]), 14));
    assert.ok(cardSegment(h.grid.innerHTML, 'VALE3.SA').includes('>' + first + '</span>'), 'série fechada + cotação');
    const before = rsiRequests(h.requests).length;
    assert.equal(before, 1);

    h.sandbox.__B3.find((row) => row[0] === 'VALE3.SA')[1] = 70;
    h.tick15s();
    await settle();
    const second = Math.floor(rsiWilder(DYNAMIC_SERIES.concat([70]), 14));
    assert.notEqual(first, second, 'cotação diferente muda o RSI');
    assert.ok(cardSegment(h.grid.innerHTML, 'VALE3.SA').includes('>' + second + '</span>'), 'selo acompanha o tick');
    assert.equal(rsiRequests(h.requests).length, before, 'não rebate no 1wk');
  });

  it('64. STOCKS recalcula o RSI a cada cotação de 15s', async () => {
    const h = mountTicker();
    h.sandbox.__series = { NVDA: liveSeries() };
    await settle();
    h.clickTab('stocks');
    await settle();
    const first = Math.floor(rsiWilder(DYNAMIC_SERIES.concat([204.64]), 14));
    assert.ok(cardSegment(h.grid.innerHTML, 'NVDA').includes('>' + first + '</span>'));
    const before = rsiRequests(h.requests).length;

    h.sandbox.__stockPrices.NVDA = 300;
    h.tick15s();
    await settle();
    const second = Math.floor(rsiWilder(DYNAMIC_SERIES.concat([300]), 14));
    assert.notEqual(first, second);
    assert.ok(cardSegment(h.grid.innerHTML, 'NVDA').includes('>' + second + '</span>'));
    assert.equal(rsiRequests(h.requests).length, before, 'série de 1h continua válida');
  });

  it('65. STOCKS não usa a estimativa de pré-mercado no RSI', async () => {
    const h = mountTicker();
    h.sandbox.__series = { '^GSPC': liveSeries() };
    h.sandbox.__stockPrices['^GSPC'] = 100;
    h.sandbox.__preMarket = { '^GSPC': { price: 120, changePct: 2, delayMinutes: 3 } };
    await settle();
    h.clickTab('stocks');
    await settle();
    const regular = Math.floor(rsiWilder(DYNAMIC_SERIES.concat([100]), 14));
    const estimated = Math.floor(rsiWilder(DYNAMIC_SERIES.concat([120]), 14));
    const segment = cardSegment(h.grid.innerHTML, '^GSPC');
    assert.ok(segment.includes('tq-pre-market'), 'preço exibido é a estimativa');
    assert.notEqual(regular, estimated, 'as duas séries dão RSI diferentes');
    assert.ok(segment.includes('>' + regular + '</span>'), 'RSI usa a cotação regular');
    assert.equal(segment.includes('>' + estimated + '</span>'), false, 'estimativa não entra no RSI');
  });

  it('66. virada de semana invalida a série e rebusca o 1wk', async () => {
    const h = mountTicker();
    h.sandbox.__series = { 'VALE3.SA': liveSeries() };
    await settle();
    h.clickTab('b3');
    await settle();
    assert.equal(rsiRequests(h.requests).length, 1);
    assert.ok(cardSegment(h.grid.innerHTML, 'VALE3.SA').includes('tq-rsi'));

    h.sandbox.__now = LIVE_WEEK.weekEnd + 60 * 1000;
    h.tick15s();
    await settle();
    assert.equal(rsiRequests(h.requests).length, 2, 'virada força nova série');
    assert.equal(cardSegment(h.grid.innerHTML, 'VALE3.SA').includes('tq-rsi'), false, 'série vencida não é exibida');

    // Na segunda, o Worker devolve a semana recém-fechada + a nova em curso.
    const nextWeek = {
      weekStart: LIVE_WEEK.weekEnd,
      weekEnd: LIVE_WEEK.weekEnd + 7 * 24 * 60 * 60 * 1000,
    };
    const nextCloses = DYNAMIC_SERIES.concat([60]);
    h.sandbox.__series = { 'VALE3.SA': { closes: nextCloses, ...nextWeek } };
    h.sandbox.__now += 61 * 60 * 1000;
    h.tick15s();
    await settle();
    assert.equal(rsiRequests(h.requests).length, 3);
    const expected = Math.floor(rsiWilder(nextCloses.concat([60]), 14));
    assert.ok(cardSegment(h.grid.innerHTML, 'VALE3.SA').includes('>' + expected + '</span>'), 'nova semana reancorada');
  });

  it('67. atualizações repetidas não acumulam a semana em curso', async () => {
    const h = mountTicker();
    h.sandbox.__series = { 'VALE3.SA': liveSeries() };
    await settle();
    h.clickTab('b3');
    await settle();
    const priceOf = () => h.sandbox.__B3.find((row) => row[0] === 'VALE3.SA')[1];
    h.sandbox.__B3.find((row) => row[0] === 'VALE3.SA')[1] = 70;
    const expected = Math.floor(rsiWilder(DYNAMIC_SERIES.concat([70]), 14));
    for (let i = 0; i < 3; i += 1) {
      h.tick15s();
      await settle();
    }
    assert.equal(priceOf(), 70);
    assert.ok(cardSegment(h.grid.innerHTML, 'VALE3.SA').includes('>' + expected + '</span>'), 'idempotente');
    h.sandbox.__B3.find((row) => row[0] === 'VALE3.SA')[1] = 50;
    h.tick15s();
    await settle();
    h.sandbox.__B3.find((row) => row[0] === 'VALE3.SA')[1] = 70;
    h.tick15s();
    await settle();
    assert.ok(cardSegment(h.grid.innerHTML, 'VALE3.SA').includes('>' + expected + '</span>'), 'volta ao mesmo valor sem acumular');
    assert.equal(rsiRequests(h.requests).length, 1, 'uma única série durante todo o teste');
  });
});
