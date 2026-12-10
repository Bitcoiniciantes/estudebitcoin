import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = file => readFileSync(new URL('../assets/js/' + file, import.meta.url), 'utf8');
const timeframes = { '15M': '15m', '1H': '1h', '1D': '1d', '1W': '1w', '1M': '1M', '1Y': '1M' };
const steps = { '15m': 900000, '1h': 3600000, '1d': 86400000, '1w': 604800000 };
const start = Date.UTC(2015, 0, 1);
const fixture = (n, interval, base = 100) => Array.from({ length: n }, (_, i) =>
  [interval === '1M' ? Date.UTC(2015, i, 1) : start + i * steps[interval],
    base + i, base + i + 5, base + i - 3, base + i + 2]);
const settle = () => new Promise(resolve => setImmediate(resolve));
const plain = x => JSON.parse(JSON.stringify(x));

function events() {
  const handlers = new Map();
  return {
    addEventListener(name, fn) { handlers.set(name, [...handlers.get(name) ?? [], fn]); },
    removeEventListener(name, fn) { handlers.set(name, (handlers.get(name) ?? []).filter(f => f !== fn)); },
    dispatchEvent(event) { for (const fn of handlers.get(event.type) ?? []) fn(event); }
  };
}

function setup({ chart = 'v1', intercept, markers = [], width = 600, mobile = false } = {}) {
  const requests = [], sockets = [], vibration = [], alerts = [], drawingCalls = [], warnings = [];
  const drawings = new Map();
  if (markers.length) drawings.set('estudebitcoin:markers:BTCUSDT', JSON.stringify(markers));
  const canvasContext = new Proxy({}, { get(target, key) {
    return target[key] ?? (key === 'measureText' ? () => ({ width: 40 })
      : /Gradient$/.test(key) ? () => ({ addColorStop() {} })
        : (...args) => drawingCalls.push([key, ...args, ...(key === 'fillText' ? [target.font] : [])]));
  } });
  const element = (dataset = {}) => ({
    ...events(), dataset, style: {}, value: '1', textContent: '', clientWidth: 600, clientHeight: 300,
    offsetWidth: 600, offsetHeight: 300, classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, appendChild() {}, insertBefore() {}, querySelector() { return null; },
    getContext: () => canvasContext, getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 300 })
  });
  const elements = new Map();
  const buttons = Object.fromEntries(Object.keys(timeframes).map(tf => [tf, element({ tf })]));
  const tools = Object.fromEntries(['line', 'ray', 'text', 'adjust', 'erase'].map(drawTool => [drawTool, element({ drawTool })]));
  const get = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const canvas = get('preev-canvas');
  canvas.clientWidth = width;
  canvas.setPointerCapture = () => {};
  const wrap = element();
  wrap.querySelector = selector => selector === 'canvas' ? canvas : get(selector);
  const fsTabs = Object.fromEntries(['crypto', 'stocks', 'b3'].map(fsTab => [fsTab, element({ fsTab })]));
  get('preev-fs-picker').querySelectorAll = selector => selector === '[data-fs-tab]' ? Object.values(fsTabs) : [];
  const modes = Object.fromEntries(['line', 'candles'].map(chartType => [chartType, element({ chartType })]));
  const document = {
    ...events(), readyState: 'loading', getElementById: get, createElement: () => element(),
    querySelector: selector => selector === '.preev__chart-wrap' ? wrap : null,
    querySelectorAll: selector => selector === '.preev__tf-btn' ? Object.values(buttons)
      : selector === '[data-draw-tool]' ? Object.values(tools)
        : selector === '[data-chart-type]' ? Object.values(modes) : []
  };
  class Socket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor(url) { Object.assign(this, events(), { url, readyState: Socket.OPEN }); sockets.push(this); }
    close() { this.readyState = 3; this.dispatchEvent({ type: 'close' }); }
    sendCandle(symbol, [t, o, h, l, c]) {
      this.dispatchEvent({ type: 'message', data: JSON.stringify({ s: symbol, k: { t, o, h, l, c } }) });
    }
  }
  let now = Date.UTC(2026, 0, 1);
  let nextTimeout = 0;
  const timeouts = new Map();
  const context = vm.createContext({
    ...events(), document, URL, URLSearchParams, AbortController, WebSocket: Socket, devicePixelRatio: 1,
    location: { search: chart ? '?chart=' + chart : '' },
    matchMedia: query => ({ ...events(), matches: mobile && query === '(hover: none) and (pointer: coarse)' }),
    ResizeObserver: class { observe() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#123' }),
    prompt: () => '  nível de teste  ',
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } },
    console: { log() {}, warn: (...args) => warnings.push(args), error: (...args) => warnings.push(args) },
    CustomEvent: class { constructor(type, options) { Object.assign(this, { type }, options); } },
    navigator: { vibrate: duration => vibration.push(duration) },
    setTimeout: (fn, delay) => { const id = ++nextTimeout; timeouts.set(id, { fn, delay }); return id; },
    setInterval: () => 1, clearTimeout: id => timeouts.delete(id), clearInterval() {},
    localStorage: { getItem: key => drawings.get(key), setItem: (key, value) => drawings.set(key, value) },
    fetch: async (url, options) => {
      const u = new URL(url);
      requests.push(u);
      const data = u.pathname.endsWith('/klines')
        ? fixture(Number(u.searchParams.get('limit')), u.searchParams.get('interval'), u.searchParams.get('symbol') === 'ETHUSDT' ? 200 : 100)
        : u.pathname.endsWith('/ticker/price') ? { price: 160 }
          : u.pathname === '/api/candles' ? { candles: fixture(150, u.searchParams.get('period') === '1M' ? '1M' : '1d')
            .map(([time, open, high, low, close]) => ({ time, open, high, low, close })) }
            : { updatedAt: 0, markers: [] };
      return intercept?.(u, options, data) ?? { ok: true, json: async () => data };
    }
  });
  context.window = context;
  vm.runInContext(source('utils.js'), context);
  vm.runInContext(source('services/alertEngine.js'), context);
  vm.runInContext(source('chart/dynamicSR.js'), context);
  vm.runInContext(source('chart/converter-chart-view.js'), context);
  // Observe closure state in the VM only. The production source on disk is untouched.
  const converter = source('conversor.js');
  const end = converter.lastIndexOf('});');
  vm.runInContext(converter.slice(0, end) + 'window.readBaseline = () => ({ candlesHistory, markerLines }); window.isV2 = () => !!visualChart; window.readVisual = () => visualCandles;\n' + converter.slice(end), context);
  context.addEventListener('PriceAlertTriggered', e => alerts.push(plain(e.detail)));
  document.dispatchEvent({ type: 'DOMContentLoaded' });
  const emit = (target, type, extra = {}) => target.dispatchEvent({ type, target, ...extra });
  return {
    requests, sockets, context, get, alerts, vibration, drawings, drawingCalls, warnings,
    advance: ms => { now += ms; },
    fireTimeouts(delay) {
      for (const [id, timer] of [...timeouts]) {
        if (timer.delay === delay && timeouts.delete(id)) timer.fn();
      }
    },
    tf: tf => emit(buttons[tf], 'click'),
    mode: mode => emit(modes[mode], 'click'),
    asset: detail => emit(context, 'estudebitcoin:load-asset', { detail }),
    tool: tool => emit(tools[tool], 'click'),
    click: (x, y, type = 'mouseup') => emit(get('preev-canvas'), type, { clientX: x, clientY: y }),
    emit,
    fsTab: tab => emit(fsTabs[tab], 'click'),
    state: () => plain(context.readBaseline()),
    stats: () => ['high', 'low', 'change'].map(name => get('preev-' + name).textContent)
  };
}

for (const [tf, interval] of Object.entries(timeframes)) test('consulta, S/R e estatísticas de ' + tf, async () => {
  const h = setup();
  await settle();
  h.tf(tf);
  await settle();
  const request = h.requests.filter(u => u.pathname.endsWith('/klines')).at(-1);
  assert.equal(request.searchParams.get('interval'), interval);
  assert.equal(request.searchParams.get('limit'), tf === '1Y' ? '120' : '60');
  const levels = h.context.DynamicSR.getLevels();
  assert.equal(levels.timeframe, tf);
  assert.deepEqual([levels.support, levels.resistance], tf === '1Y' ? [97, 212] : [136, 163]);
  assert.equal(h.state().candlesHistory.length, tf === '1Y' ? 10 : 60);
  assert.deepEqual(h.stats(), tf === '1Y'
    ? ['↑ $ 224,00', '↓ $ 97,00', '▲ 121.00%']
    : ['↑ $ 164,00', '↓ $ 97,00', '▲ 61.00%']);
  assert.deepEqual(h.warnings, []);
});

test('WebSocket troca ativo e timeframe, descarta mensagens antigas e mantém a janela operacional', async () => {
  const h = setup();
  await settle();
  const old = h.sockets.at(-1);
  h.asset({ symbol: 'ETH', pair: 'ETHUSDT' });
  await settle();
  h.tf('15M');
  await settle();
  const socket = h.sockets.at(-1);
  assert.match(socket.url, /ethusdt@kline_15m$/);
  assert.equal(old.readyState, 3);
  const before = h.state();
  old.sendCandle('BTCUSDT', [start, 200, 300, 190, 290]);
  socket.sendCandle('BTCUSDT', [start, 200, 300, 190, 290]);
  assert.deepEqual(h.state(), before);
  const last = before.candlesHistory.at(-1);
  socket.sendCandle('ETHUSDT', [last.time, 260, 300, 250, 280]);
  assert.equal(h.state().candlesHistory.at(-1).close, 280);
  assert.equal(h.state().candlesHistory[0].open, 200);
  socket.sendCandle('ETHUSDT', [last.time + 900000, 280, 302, 270, 300]);
  assert.equal(h.state().candlesHistory.length, 60);
  assert.equal(h.state().candlesHistory[0].open, 201);
  assert.deepEqual(h.stats(), ['↑ $ 302,00', '↓ $ 198,00', '▲ 49.25%']);
});

test('anual agrega abertura, extremos e fechamento e atualiza por ano UTC', async () => {
  const h = setup();
  await settle();
  h.tf('1Y');
  await settle();
  const socket = h.sockets.at(-1);
  assert.match(socket.url, /@kline_1M$/);
  const symbol = h.requests.filter(u => u.pathname.endsWith('/klines')).at(-1).searchParams.get('symbol');
  assert.deepEqual(h.state().candlesHistory[0], { time: start, open: 100, high: 116, low: 97, close: 113 });
  socket.sendCandle(symbol, [Date.UTC(2024, 11, 1), 219, 240, 200, 232]);
  assert.deepEqual(h.state().candlesHistory.at(-1), { time: Date.UTC(2024, 0, 1), open: 208, high: 240, low: 200, close: 232 });
  for (const year of [2025, 2026, 2027]) socket.sendCandle(symbol, [Date.UTC(year, 1, 1), 232, 245, 220, 240]);
  assert.equal(h.state().candlesHistory.length, 12);
  assert.equal(h.state().candlesHistory[0].time, Date.UTC(2016, 0, 1));
});

test('B3 conserva 130 candles, desativa S/R e consulta meses no anual', async () => {
  const h = setup();
  await settle();
  h.asset({ kind: 'stock', symbol: 'PETR4' });
  await settle();
  assert.equal(h.context.DynamicSR.isActive(), false);
  assert.equal(h.state().candlesHistory.length, 130);
  assert.equal(h.state().candlesHistory[0].open, 120);
  h.tf('1Y');
  await settle();
  assert.equal(h.requests.at(-1).searchParams.get('period'), '1M');
  assert.equal(h.state().candlesHistory.length, 13);
  assert.deepEqual(h.state().candlesHistory.at(-1), {
    time: Date.UTC(2027, 0, 1), open: 244, high: 254, low: 241, close: 251
  });
  // The current operational converter formats the stock stats with a dollar prefix.
  assert.deepEqual(h.stats(), ['↑ $ 254,00', '↓ $ 97,00', '▲ 151.00%']);
});

test('autoridade GRAPH, dedup, crossover, cooldown e rearme têm sequência exata', async () => {
  const h = setup();
  await settle();
  const engine = h.context.AlertEngine;
  engine.setAlertLevels(' solusdt ', 90, 110, { source: 'TICKER' });
  assert.equal(engine.hasUserDefinedLevels('SOL'), false);
  engine.setAlertLevels('SOL', 90, 110, { source: 'GRAPH' });
  assert.equal(engine.hasUserDefinedLevels('SOLUSDT'), true);
  const tick = price => engine.onPriceUpdate('SOL', price);
  tick(100);
  engine.setAlertLevels('SOL', 90.001, 110.001, { source: 'GRAPH' });
  for (const price of [110, 110, 109.99, 110, 90, 90, 100]) tick(price);
  h.advance(119999);
  tick(110); tick(100);
  h.advance(1);
  tick(110); tick(90);
  assert.deepEqual(h.alerts, [
    { symbol: 'SOL', direction: 'resistance', price: 110, level: 110 },
    { symbol: 'SOL', direction: 'support', price: 90, level: 90 },
    { symbol: 'SOL', direction: 'resistance', price: 110, level: 110 },
    { symbol: 'SOL', direction: 'support', price: 90, level: 90 }
  ]);
  assert.deepEqual(h.vibration, [200, 200, 200, 200]);
});

test('desenhos legados preservam schema, duas coordenadas do raio e isolamento por ativo', async () => {
  const h = setup();
  await settle();
  h.tool('line'); h.click(130, 150, 'touchend'); h.click(130, 150);
  assert.equal(h.state().markerLines.length, 1, 'mouseup sintético é deduplicado');
  h.advance(750);
  h.tool('ray'); h.click(136, 160); h.click(272, 120);
  h.tool('text'); h.click(340, 100);
  const saved = h.state().markerLines;
  assert.deepEqual(saved.map(m => m.type), ['line', 'ray', 'text']);
  assert.deepEqual([saved[1].x, saved[1].endX, saved[2].text], [.25, .5, 'nível de teste']);
  assert.ok(h.drawingCalls.some(([op, text]) => op === 'fillText' && text === 'nível de teste'));
  h.tf('1H');
  await settle();
  assert.deepEqual(h.state().markerLines, saved);
  h.asset({ symbol: 'ETH' });
  await settle();
  assert.deepEqual(h.state().markerLines, []);
  assert.deepEqual(JSON.parse(h.drawings.get('estudebitcoin:markers:BTCUSDT')), saved);
});

test('atualização real do Ticker respeita GRAPH e configura ativos sem níveis do gráfico', async () => {
  const h = setup();
  await settle();
  const engine = h.context.AlertEngine;
  const btc = plain(engine.getLevels('BTC'));
  assert.equal(btc.source, 'GRAPH');
  const ticker = source('ticker-widget.js');
  const first = ticker.indexOf('  function fetchCrypto()');
  const last = ticker.indexOf('  function cryptoRsiWilder(', first);
  assert.ok(first >= 0 && last > first);
  Object.assign(h.context, {
    activeWindow: '24h', KLINE_CFG: { '24h': { interval: '1h', limit: 25 } },
    CRYPTO: [['BTC', 'BTCUSDT', 'USD'], ['ETH', 'ETHUSDT', 'USD']],
    CRYPTO_NAMES: {}, quoteData: {}, liveVolume: {}
  });
  await vm.runInContext(ticker.slice(first, last) + '\nfetchCrypto()', h.context);
  assert.deepEqual(plain(engine.getLevels('BTC')), btc);
  const eth = engine.getLevels('ETH');
  assert.deepEqual([eth.source, eth.timeframe, eth.support, eth.resistance], ['TICKER', '1h', 201, 228]);
});

const legacyMarkers = [
  { type: 'line', price: 142 },
  { type: 'ray', price: 142, x: .24, endX: .49, endPrice: 150 },
  { type: 'text', price: 144, x: .3, text: 'Marcador legado' }
];

function operational(h) {
  const snapshot = {
    ...h.state(),
    stats: h.stats(),
    levels: h.context.DynamicSR.getLevels(),
    alerts: h.alerts,
    persisted: [...h.drawings],
    conversion: ['left', 'right'].map(side => h.get('preev-' + side + '-input').value),
    vibration: h.vibration,
    requests: h.requests.filter(url => url.searchParams.get('limit') !== '300').map(url => url.href),
    sockets: h.sockets.map(socket => [socket.url, socket.readyState])
  };
  return plain(snapshot);
}

test('V2 é o padrão e chart=v1 seleciona o gráfico legado', async () => {
  for (const chart of [null, 'v1', 'v3', 'v2']) {
    const h = setup({ chart });
    await settle();
    assert.equal(h.context.isV2(), chart !== 'v1');
    assert.deepEqual(h.warnings, []);
  }
});

test('V1 e V2 são equivalentes nos seis timeframes, mercados, conversão e sequência de alertas', async () => {
  const v1 = setup({ chart: 'v1', markers: legacyMarkers });
  const v2 = setup({ chart: 'v2', markers: legacyMarkers });
  const both = [v1, v2];
  const coreOperational = h => {
    const snap = operational(h);
    delete snap.markerLines;
    return snap;
  };
  await settle();
  assert.deepEqual(coreOperational(v2), coreOperational(v1));
  assert.deepEqual(v1.state().markerLines, legacyMarkers);
  assert.deepEqual(v2.state().markerLines, [], 'V2 ignora marcadores legados incompatíveis');
  for (const tf of Object.keys(timeframes)) {
    for (const h of both) h.tf(tf);
    await settle();
    assert.deepEqual(coreOperational(v2), coreOperational(v1), tf);
    for (const h of both) {
      const last = h.state().candlesHistory.at(-1);
      const time = tf === '1Y' ? Date.UTC(2024, 11, 1) : last.time;
      h.sockets.at(-1).sendCandle('BTCUSDT', [time, last.open, last.high + 2, last.low, last.close + 1]);
      assert.equal(h.state().candlesHistory.at(-1).close, last.close + 1);
    }
    assert.deepEqual(coreOperational(v2), coreOperational(v1), tf + ' após WebSocket');
  }
  for (const h of both) {
    h.mode('line'); h.mode('candles');
    const sr = h.context.DynamicSR.getLevels();
    for (const price of [sr.support + 1, sr.resistance, sr.support, sr.support + 1, sr.support]) {
      h.context.AlertEngine.onPriceUpdate('BTC', price);
    }
    assert.equal(h.alerts.length, 2);
    assert.equal(h.drawings.get('estudebitcoin:markers:BTCUSDT'), JSON.stringify(legacyMarkers));
    const hasLegacyText = h.drawingCalls.some(([op, text]) => op === 'fillText' && text === 'Marcador legado');
    assert.equal(hasLegacyText, h === v1);
    const input = h.get('preev-right-input');
    input.value = '320';
    h.emit(input, 'input');
  }
  assert.deepEqual(coreOperational(v2), coreOperational(v1));
  for (const asset of [
    { symbol: 'ETH', pair: 'ETHUSDT', kind: 'crypto' },
    { symbol: 'AAPL', kind: 'stock' },
    { symbol: 'PETR4.SA', kind: 'stock' }
  ]) {
    for (const h of both) { h.asset(asset); h.tf('1D'); }
    await settle();
    assert.deepEqual(operational(v2), operational(v1), asset.symbol);
  }
  for (const h of both) assert.deepEqual(h.warnings, []);
});

test('gestos de V2 redesenham sem alterar S/R, conversão, desenhos ou alarmes', async () => {
  const h = setup({ chart: 'v2', markers: legacyMarkers });
  await settle();
  const before = operational(h);
  const engine = h.context.AlertEngine;
  const dynamic = h.context.DynamicSR;
  const calls = [];
  for (const [target, method] of [[dynamic, 'recalculate'], [dynamic, 'activate'],
    [engine, 'onPriceUpdate'], [engine, 'setAlertLevels'], [engine, 'trigger']]) {
    const original = target[method];
    target[method] = function (...args) { calls.push(method); return original.apply(this, args); };
  }
  const canvas = h.get('preev-canvas');
  h.emit(canvas, 'pointerdown', { pointerId: 5, pointerType: 'touch', clientX: 160, clientY: 90, button: 0 });
  h.emit(canvas, 'pointerup', { pointerId: 5, pointerType: 'touch', clientX: 160, clientY: 90, button: 0 });
  h.emit(canvas, 'keydown', { key: 'ArrowLeft', preventDefault() {} });
  h.emit(canvas, 'keydown', { key: 'Escape', preventDefault() {} });
  h.emit(canvas, 'wheel', { clientX: 180, clientY: 100, deltaX: -100, deltaY: 0, preventDefault() {} });
  h.emit(h.get('[data-now]'), 'click');
  const pointer = (name, id, x, y) => h.emit(canvas, name, { pointerId: id, clientX: x, clientY: y, button: 0 });
  pointer('pointermove', 1, 150, 100);
  const initialReadout = h.get('[data-ohlc]').textContent;
  h.emit(canvas, 'wheel', { clientX: 180, clientY: 100, deltaY: -150, preventDefault() {} });
  pointer('pointerdown', 1, 120, 100);
  pointer('pointerdown', 2, 220, 100);
  pointer('pointermove', 2, 300, 100);
  pointer('pointerup', 2, 300, 100);
  pointer('pointermove', 1, 250, 100);
  pointer('pointerup', 1, 250, 100);
  assert.notEqual(h.get('[data-ohlc]').textContent, initialReadout);
  pointer('pointerdown', 3, 580, 110);
  pointer('pointermove', 3, 580, 165);
  pointer('pointerup', 3, 580, 165);
  assert.equal(h.get('[data-scale]').value, 'manual');
  h.get('[data-scale]').value = 'auto';
  h.emit(h.get('[data-scale]'), 'change');
  h.emit(h.get('[data-now]'), 'click');
  h.mode('line');
  assert.deepEqual(calls, []);
  assert.deepEqual(operational(h), before);
});

test('toque simples mostra e some ao soltar; toque duplo fixa o alvo e outro toque desativa', async () => {
  const h = setup({ chart: 'v2', width: 390 });
  await settle();
  const canvas = h.get('preev-canvas');
  const pointer = (type, x, y = 100) =>
    h.emit(canvas, type, { pointerId: 1, pointerType: 'touch', clientX: x, clientY: y, button: 0 });
  const readout = () => h.get('[data-ohlc]').textContent;
  const latest = readout();
  const visible = h.context.readVisual().slice(-40);
  const selectedCandle = visible[12];
  const visibleHigh = Math.max(...visible.map(c => c.high));
  const visibleLow = Math.min(...visible.map(c => c.low));
  const padding = (visibleHigh - visibleLow) * .08;
  const price = visibleLow - padding + (visibleHigh - visibleLow + 2 * padding) * 160 / 244;
  const label = price.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const stats = h.get('preev-v2-change').textContent;
  pointer('pointerdown', 100);
  assert.notEqual(readout(), latest, 'o candle já aparece antes de soltar o dedo');
  assert.ok(h.drawingCalls.some(([op, text, , , , font]) => op === 'fillText' && text === label && /^600 10\.5px ui-monospace/.test(String(font))));
  pointer('pointermove', 107);
  pointer('pointerup', 107);
  pointer('pointerleave', 107);
  assert.equal(readout(), latest, 'ao soltar um único toque a mira some');
  h.advance(120);
  pointer('pointerdown', 100);
  pointer('pointerup', 100);
  pointer('pointerleave', 100);
  assert.notEqual(readout(), latest, 'toque duplo fixa a mira no alvo');
  assert.ok(readout().includes('H ' + selectedCandle.high.toFixed(2).replace('.', ',')));
  assert.ok(readout().includes('L ' + selectedCandle.low.toFixed(2).replace('.', ',')));
  assert.doesNotMatch(readout(), / · [OC] /);
  assert.equal(h.get('preev-v2-change').textContent, stats);
  h.advance(400);
  pointer('pointerdown', 100);
  pointer('pointerup', 100);
  assert.equal(readout(), latest, 'outro toque desativa a mira fixa');
  pointer('pointerdown', 100);
  pointer('pointermove', 132);
  pointer('pointerup', 132);
  assert.notEqual(h.get('preev-v2-change').textContent, stats);
  h.emit(h.get('[data-now]'), 'click');
  assert.equal(readout(), latest);
});

test('toque mantido percorre candles sem deslocar a janela e some ao soltar', async () => {
  const h = setup({ chart: 'v2', width: 390 });
  await settle();
  const canvas = h.get('preev-canvas');
  const pointer = (type, x, y = 100, id = 1) =>
    h.emit(canvas, type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, button: 0 });
  const readout = () => h.get('[data-ohlc]').textContent;
  const latest = readout();
  const baseline = operational(h);
  const windowBefore = h.get('preev-v2-high').textContent;
  pointer('pointerdown', 90);
  const first = readout();
  h.fireTimeouts(180);
  pointer('pointermove', 165, 140);
  const inspected = readout();
  assert.notEqual(inspected, first);
  pointer('pointerup', 165, 140);
  pointer('pointerleave', 165, 140);
  assert.equal(readout(), latest, 'ao soltar a inspeção a mira desaparece');
  assert.equal(h.get('preev-v2-high').textContent, windowBefore);
  assert.deepEqual(operational(h), baseline);

  pointer('pointerdown', 90);
  pointer('pointerdown', 190, 100, 2);
  h.fireTimeouts(180);
  pointer('pointermove', 245, 100, 2);
  assert.notEqual(h.get('[data-status]').textContent, '40 de 60 candles');
  pointer('pointerup', 245, 100, 2);
  pointer('pointerup', 90);
  assert.deepEqual(operational(h), baseline);
});

test('duplo clique fixa o OHLC, outro clique desativa, setas percorrem candles, Esc libera e trackpad desloca a janela', async () => {
  const h = setup({ chart: 'v2', intercept: url => url.searchParams.get('limit') === '300'
    ? { ok: true, json: async () => extendedFixture(url.searchParams.get('interval')) } : undefined });
  await settle();
  const canvas = h.get('preev-canvas');
  const readout = () => h.get('[data-ohlc]').textContent;
  const key = key => h.emit(canvas, 'keydown', { key, preventDefault() {} });
  const pointer = (type, x) =>
    h.emit(canvas, type, { pointerId: 1, pointerType: 'mouse', clientX: x, clientY: 100, button: 0 });
  const latest = readout();
  pointer('pointermove', 200);
  const hovered = readout();
  assert.notEqual(hovered, latest);
  pointer('pointerdown', 200);
  assert.equal(readout(), hovered);
  pointer('pointerup', 200);
  assert.equal(readout(), latest, 'clique único some ao soltar');
  h.advance(120);
  pointer('pointerdown', 200);
  pointer('pointerup', 200);
  pointer('pointermove', 450);
  assert.equal(readout(), hovered, 'mover o mouse não apaga a seleção fixa após duplo clique');
  key('ArrowLeft');
  assert.notEqual(readout(), hovered);
  key('ArrowRight');
  assert.equal(readout(), hovered, 'volta exatamente um candle');
  pointer('pointerdown', 300);
  pointer('pointerup', 300);
  assert.equal(readout(), latest, 'outro clique desativa a mira fixa');
  h.advance(400);
  pointer('pointerdown', 200);
  pointer('pointerup', 200);
  h.advance(100);
  pointer('pointerdown', 200);
  pointer('pointerup', 200);
  assert.equal(readout(), hovered);
  key('Escape');
  assert.equal(readout(), latest);
  const stats = h.get('preev-v2-change').textContent;
  const count = h.get('[data-status]').textContent;
  h.emit(canvas, 'wheel', { clientX: 200, clientY: 100, deltaX: -480, deltaY: 0, preventDefault() {} });
  assert.notEqual(h.get('preev-v2-change').textContent, stats);
  assert.equal(h.get('[data-status]').textContent, count, 'gesto horizontal não faz zoom');
});

test('vibração curta só na troca de candle por toque e dá prioridade ao alarme', async () => {
  const h = setup({ chart: 'v2', width: 390, mobile: true });
  await settle();
  const canvas = h.get('preev-canvas');
  const emit = (type, x, pointerType = 'touch') =>
    h.emit(canvas, type, { pointerId: 1, pointerType, clientX: x, clientY: 100, button: 0 });

  emit('pointermove', 150, 'mouse');
  emit('pointerdown', 100);
  emit('pointerup', 100);
  assert.deepEqual(h.vibration, []);
  emit('pointerdown', 100);
  h.fireTimeouts(180);
  emit('pointermove', 125);
  assert.deepEqual(h.vibration, [10]);
  h.advance(60);
  emit('pointermove', 126);
  assert.deepEqual(h.vibration, [10], 'continua no mesmo candle');
  emit('pointermove', 150);
  emit('pointermove', 175);
  assert.deepEqual(h.vibration, [10, 10], 'limita toques seguidos muito rápidos');
  assert.deepEqual(h.alerts, []);

  const engine = h.context.AlertEngine;
  const { resistance } = h.context.DynamicSR.getLevels();
  engine.onPriceUpdate('BTC', resistance - 1);
  engine.onPriceUpdate('BTC', resistance + 1);
  h.advance(60);
  emit('pointermove', 200);
  assert.deepEqual(h.vibration, [10, 10, 200], 'a interação não interrompe o alarme');
  assert.equal(h.alerts.length, 1);
  h.advance(200);
  emit('pointermove', 226);
  emit('pointerup', 226);
  assert.deepEqual(h.vibration, [10, 10, 200, 10]);
});

test('mobile sem vibração recebe pulso de 110 ms só na mira ao trocar de candle', async () => {
  const h = setup({ chart: 'v2', width: 390, mobile: true });
  delete h.context.navigator.vibrate;
  await settle();
  const canvas = h.get('preev-canvas');
  const pointer = (type, x) => h.emit(canvas, type, {
    pointerId: 1, pointerType: 'touch', clientX: x, clientY: 100, button: 0
  });
  const solidCrosshair = () => h.drawingCalls.some(([op, dash], i, calls) =>
    op === 'setLineDash' && dash.length === 0 && calls[i - 1]?.[0] === 'setLineDash' &&
    calls[i - 1][1].join() === '4,4');
  const before = operational(h);
  pointer('pointerdown', 100);
  h.fireTimeouts(180);
  h.drawingCalls.length = 0;
  pointer('pointermove', 125);
  assert.equal(solidCrosshair(), true);
  h.drawingCalls.length = 0;
  h.fireTimeouts(110);
  assert.equal(solidCrosshair(), false);
  pointer('pointerup', 125);
  assert.deepEqual(operational(h), before);
});

test('o botão S/R do V2 alterna os níveis originais sem mudar a escala Auto', async () => {
  const h = setup({ chart: 'v2' });
  await settle();
  const dynamic = h.context.DynamicSR;
  const levels = plain(dynamic.getLevels());
  const button = h.get('preev-sr-toggle');
  h.emit(button, 'click');
  assert.equal(dynamic.isActive(), false);
  h.emit(button, 'click');
  assert.equal(dynamic.isActive(), true);
  assert.deepEqual(plain(dynamic.getLevels()), levels);
  assert.equal(h.get('[data-scale]').value, 'auto');
  assert.deepEqual(h.alerts, []);
});

test('rótulos de S/R no V2 usam badge unificado no eixo Y (10,5 px), sem mudar os níveis', async () => {
  const v1 = setup({ chart: 'v1' });
  const v2 = setup({ chart: 'v2' });
  const mobile = setup({ chart: 'v2', width: 390, mobile: true });
  await settle();
  for (const [h, size] of [[v1, '10px'], [v2, '10.5px'], [mobile, '10.5px']]) {
    for (const direction of ['S ', 'R ']) {
      const label = h.drawingCalls.find(([op, text]) => op === 'fillText' && String(text).startsWith(direction));
      assert.ok(label, 'rótulo ' + direction);
      assert.equal(label.at(-1).split(' ')[1], size);
    }
  }
  assert.deepEqual(plain(v2.context.DynamicSR.getLevels()), plain(v1.context.DynamicSR.getLevels()));
  assert.deepEqual(plain(mobile.context.DynamicSR.getLevels()), plain(v1.context.DynamicSR.getLevels()));
});

test('V2 usa exclusivamente o Raio de Tendência azul (2 cliques), sem submenu legado nem desenhos laranjas', async () => {
  const legacyMarkers = [
    { type: 'ray', price: 110, x: .2, endPrice: 140, endX: .6 },
    { type: 'text', price: 120, x: .4, text: 'Legado laranja' },
    { type: 'line', price: 130 }
  ];
  const h = setup({ chart: 'v2', markers: legacyMarkers });
  await settle();
  // Registros legados no localStorage são ignorados e nunca renderizados em V2
  assert.deepEqual(h.state().markerLines, []);
  assert.equal(h.drawingCalls.some(([op, text]) => op === 'fillText' && text === 'Legado laranja'), false);

  // 1 clique em Raio ativa criação direta sem abrir submenu legado
  const rayBtn = h.get('preev-draw-ray');
  const hlineBtn = h.get('preev-draw-hline');
  const clearBtn = h.get('preev-draw-clear');
  const drawMenu = h.get('preev-draw-options');
  const canvas = h.get('preev-canvas');
  h.emit(rayBtn, 'click');
  assert.equal(drawMenu.hidden, true, 'submenu legado não abre em V2');

  // 2 cliques no canvas criam exatamente 1 raio azul em (t1, p1, t2, p2), mesmo disparando mouseup junto
  h.emit(canvas, 'pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 136, clientY: 160, button: 0 });
  h.click(136, 160);
  h.emit(canvas, 'pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 272, clientY: 100, button: 0 });
  h.emit(canvas, 'pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 272, clientY: 100, button: 0 });
  h.click(272, 100);
  // 1 clique em Linha + 1 clique no canvas cria hline e persiste junto com o raio
  h.emit(hlineBtn, 'click');
  h.emit(canvas, 'pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: 130, button: 0 });
  const saved = h.state().markerLines;
  assert.deepEqual(saved.map(d => d.type), ['ray', 'hline']);
  assert.equal(saved[0].color, '#2962ff');
  assert.ok([saved[0].t1, saved[0].p1, saved[0].t2, saved[0].p2].every(Number.isFinite));
  assert.ok(Number.isFinite(saved[1].price));
  assert.deepEqual(JSON.parse(h.drawings.get('estudebitcoin:markers:BTCUSDT')), saved);
  // Apagar remove primeiro o selecionado (hline) e depois limpa o restante
  h.emit(clearBtn, 'click');
  assert.deepEqual(h.state().markerLines.map(d => d.type), ['ray']);
  h.emit(clearBtn, 'click');
  assert.deepEqual(h.state().markerLines, []);
});

for (const chart of ['v1', 'v2']) test(chart + ' rejeita HTTP atrasado e sockets anteriores em A → B → A', async () => {
  let delay = false;
  const pending = [];
  const h = setup({ chart, intercept(url, options) {
    if (!delay || !/\/klines$|\/ticker\/price$|\/api\/candles$/.test(url.pathname)) return;
    return { ok: true, json: () => new Promise(resolve => pending.push({ url, resolve, signal: options.signal })) };
  } });
  await settle();
  const old = h.sockets.at(-1);
  delay = true;
  h.asset({ symbol: 'BTC', pair: 'BTCUSDT' });
  await settle();
  h.asset({ symbol: 'PETR4.SA', kind: 'stock' });
  await settle();
  h.asset({ symbol: 'BTC', pair: 'BTCUSDT' });
  await settle();
  const [oldPrice, oldHistory, stockHistory, activePrice, activeHistory] = pending;
  assert.equal(pending.length, 5);
  assert.ok([oldPrice, oldHistory, stockHistory].every(r => r.signal.aborted));
  assert.ok([activePrice, activeHistory].every(r => !r.signal.aborted));
  activePrice.resolve({ price: 175 });
  activeHistory.resolve(fixture(60, '1d'));
  await settle();
  const snapshot = operational(h);
  assert.equal(old.readyState, 3);
  old.sendCandle('BTCUSDT', [start, 1000, 1200, 999, 1100]);
  const current = h.sockets.at(-1);
  current.sendCandle('ETHUSDT', [start, 1000, 1200, 999, 1100]);
  stockHistory.resolve({ candles: [{ time: start, open: 500, high: 510, low: 450, close: 480 }] });
  oldHistory.resolve(fixture(60, '1d', 999));
  oldPrice.resolve({ price: 999 });
  await settle();
  assert.deepEqual(operational(h), snapshot);
  assert.deepEqual(h.warnings, []);
});

function extendedFixture(interval, base = 1000) {
  const previous = interval === '1M' ? 180 : 240;
  return fixture(300, interval, base).map(([time, ...prices], i) => [
    interval === '1M' ? Date.UTC(2015, i - previous, 1) : time - previous * steps[interval], ...prices
  ]);
}

test('F2 amplia apenas CRIPTO V2, com 80/40 iniciais e cotação visual USDT', async () => {
  const intercept = url => url.searchParams.get('limit') === '300'
    ? { ok: true, json: async () => extendedFixture(url.searchParams.get('interval')) } : undefined;
  const v1 = setup({ chart: 'v1', intercept });
  const desktop = setup({ chart: 'v2', intercept });
  const mobile = setup({ chart: 'v2', intercept, width: 390 });
  await settle();
  assert.equal(v1.requests.some(url => url.searchParams.get('limit') === '300'), false);
  for (const [h, count] of [[desktop, 80], [mobile, 40]]) {
    assert.equal(h.context.readVisual().length, 300);
    assert.equal(h.get('[data-status]').textContent, count + ' de 300 candles');
    assert.match(h.get('[data-ohlc]').textContent, /USDT$/);
    assert.deepEqual(operational(h), operational(v1));
    assert.equal(h.context.readVisual().at(-1).close, 161, 'histórico extra não substitui sobreposição');
    assert.equal(h.context.readVisual()[0].open, 1000);
    h.sockets.at(-1).sendCandle('BTCUSDT', [start + 60 * steps['1d'], 161, 164, 160, 162]);
    assert.equal(h.context.readVisual().length, 300);
    assert.equal(h.context.readVisual().at(-1).close, 162);
    assert.equal(h.state().candlesHistory.length, 60);
  }
});

test('F2 preserva agregação operacional anual e os limites STOCKS/B3', async () => {
  const h = setup({ chart: 'v2', intercept: url => url.searchParams.get('limit') === '300'
    ? { ok: true, json: async () => extendedFixture(url.searchParams.get('interval')) } : undefined });
  await settle();
  h.tf('1Y');
  await settle();
  assert.equal(h.state().candlesHistory.length, 10);
  assert.equal(h.context.readVisual().length, 25);
  assert.equal(h.context.readVisual().at(-1).close, 221);
  assert.deepEqual(h.stats(), ['↑ $ 224,00', '↓ $ 97,00', '▲ 121.00%']);
  for (const [symbol, currency] of [['AAPL', 'USD'], ['PETR4.SA', 'BRL']]) {
    h.asset({ kind: 'stock', symbol });
    h.tf('1D');
    await settle();
    assert.equal(h.state().candlesHistory.length, 130);
    assert.equal(h.context.readVisual().length, 130);
    assert.equal(h.get('[data-status]').textContent, '80 de 130 candles');
    assert.ok(h.get('[data-ohlc]').textContent.endsWith(currency));
  }
  assert.equal(h.requests.filter(url => url.searchParams.get('limit') === '300').length, 2);
});

test('F2 descarta expansão atrasada em A → B → A e mantém fallback operacional', async () => {
  const pending = [];
  const h = setup({ chart: 'v2', intercept(url, options) {
    if (url.searchParams.get('limit') !== '300') return;
    return { ok: true, json: () => new Promise(resolve => pending.push({ resolve, signal: options.signal })) };
  } });
  await settle();
  h.asset({ symbol: 'ETH' });
  await settle();
  h.asset({ symbol: 'BTC' });
  await settle();
  assert.equal(pending.length, 3);
  assert.ok(pending[0].signal.aborted && pending[1].signal.aborted && !pending[2].signal.aborted);
  const baseline = operational(h);
  const fallback = plain(h.context.readVisual());
  pending[0].resolve(extendedFixture('1d', 8000));
  pending[1].resolve(extendedFixture('1d', 9000));
  await settle();
  assert.deepEqual(plain(h.context.readVisual()), fallback);
  assert.equal(h.get('[data-status]').textContent, '60 de 60 candles');
  pending[2].resolve(extendedFixture('1d', 7000));
  await settle();
  assert.deepEqual(operational(h), baseline);
  assert.equal(h.context.readVisual()[0].open, 7000);
});

test('rodapé V2 mede Fundo-Topo/Topo-Fundo cronológico da janela desenhada e atualiza com zoom, arraste, candle ao vivo, série plana e desempate', async () => {
  const h = setup({ chart: 'v2', intercept: url => url.searchParams.get('limit') === '300'
    ? { ok: true, json: async () => extendedFixture(url.searchParams.get('interval')) } : undefined });
  await settle();
  const canvas = h.get('preev-canvas');
  const key = key => h.emit(canvas, 'keydown', { key, preventDefault() {} });
  const stats = () => ['label', 'high', 'low', 'change'].map(name => h.get('preev-v2-' + name).textContent);
  const f = n => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const verify = (start, count) => {
    const visible = h.context.readVisual().slice(start, start + count);
    let maxHigh = -Infinity, minLow = Infinity, maxIdx = 0, minIdx = 0;
    visible.forEach((c, i) => {
      if (c.low < minLow) { minLow = c.low; minIdx = i; }
      if (c.high > maxHigh) { maxHigh = c.high; maxIdx = i; }
    });
    const isUp = maxHigh !== minLow && (minIdx < maxIdx || (minIdx === maxIdx && visible[maxIdx].close >= visible[maxIdx].open));
    const pct = maxHigh === minLow
      ? 0
      : isUp
        ? (minLow > 0 ? ((maxHigh - minLow) / minLow) * 100 : 0)
        : (maxHigh > 0 ? ((minLow - maxHigh) / maxHigh) * 100 : 0);
    const rounded = Math.round(pct * 100) / 100;
    const pctStr = rounded === 0 ? '0,00%' : `${rounded > 0 ? '+' : ''}${f(rounded)}%`;
    assert.deepEqual(stats(), [
      isUp ? 'Fundo-Topo:' : 'Topo-Fundo:',
      '↑ ' + f(maxHigh),
      '↓ ' + f(minLow),
      pctStr
    ]);
  };
  const operationalBefore = operational(h);
  // Na janela inicial, topo (1244, idx 19) ocorre antes do fundo (97, idx 20) -> Topo-Fundo negativo
  assert.deepEqual(stats(), ['Topo-Fundo:', '↑ 1.244,00', '↓ 97,00', '-92,20%']);
  assert.match(h.get('preev-v2-change').className, /\bdown\b/);
  key('+');
  verify(228, 64);
  const drag = (type, x) => h.emit(canvas, type, { pointerId: 1, clientX: x, clientY: 100, button: 0 });
  drag('pointerdown', 100); drag('pointermove', 166); drag('pointerup', 166);
  verify(220, 64);
  assert.deepEqual(operational(h), operationalBefore);
  const socket = h.sockets.at(-1);
  const before = stats();
  const time = h.context.readVisual().at(-1).time;
  socket.sendCandle('BTCUSDT', [time, 159, 200, 155, 180]);
  assert.deepEqual(stats(), before, 'candle atualizado fora da janela não altera os números');
  key('Home');
  verify(236, 64);
  // Candle ao vivo rompe para 2000 no último candle -> fundo (97) agora ocorre ANTES do topo (2000) -> Fundo-Topo positivo!
  socket.sendCandle('BTCUSDT', [time, 159, 2000, 155, 190]);
  verify(236, 64);
  assert.equal(stats()[0], 'Fundo-Topo:');
  assert.equal(stats()[1], '↑ 2.000,00');
  assert.equal(stats()[3], '+1.961,86%');
  assert.match(h.get('preev-v2-change').className, /\bup\b/);

  // 1. Alta (minIdx < maxIdx): 62535.24 -> 87395.67 = +39,75% (Fundo-Topo:)
  const upCandles = [
    [start, 65000, 68000, 62535.24, 67000],
    [start + 86400000, 67000, 87395.67, 66500, 85000]
  ];
  const upHost = setup({
    chart: 'v2',
    intercept: url => url.pathname.endsWith('/klines')
      ? { ok: true, json: async () => upCandles }
      : undefined
  });
  await settle();
  assert.deepEqual(
    ['label', 'high', 'low', 'change'].map(name => upHost.get('preev-v2-' + name).textContent),
    ['Fundo-Topo:', '↑ 87.395,67', '↓ 62.535,24', '+39,75%']
  );
  assert.match(upHost.get('preev-v2-change').className, /\bup\b/);

  // 2. Queda (maxIdx < minIdx): 446.50 -> 404.10 = -9,50% (Topo-Fundo:)
  const downCandles = [
    [start, 420, 446.50, 410, 430],
    [start + 86400000, 430, 440, 404.10, 415]
  ];
  const downHost = setup({
    chart: 'v2',
    intercept: url => url.pathname.endsWith('/klines')
      ? { ok: true, json: async () => downCandles }
      : undefined
  });
  await settle();
  assert.deepEqual(
    ['label', 'high', 'low', 'change'].map(name => downHost.get('preev-v2-' + name).textContent),
    ['Topo-Fundo:', '↑ 446,50', '↓ 404,10', '-9,50%']
  );
  assert.match(downHost.get('preev-v2-change').className, /\bdown\b/);

  // 3. Série plana (maxHigh === minLow): 0,00% neutro (Topo-Fundo:)
  const flatHost = setup({
    chart: 'v2',
    intercept: url => url.pathname.endsWith('/klines')
      ? { ok: true, json: async () => [[start, 100, 100, 100, 100], [start + 86400000, 100, 100, 100, 100]] }
      : undefined
  });
  await settle();
  assert.deepEqual(
    ['label', 'high', 'low', 'change'].map(name => flatHost.get('preev-v2-' + name).textContent),
    ['Topo-Fundo:', '↑ 100,00', '↓ 100,00', '0,00%']
  );
  assert.doesNotMatch(flatHost.get('preev-v2-change').className || '', /\b(up|down)\b/);

  // 4. Desempate (minIdx === maxIdx, 1 único candle): close >= open -> up; close < open -> down
  const tieUpHost = setup({
    chart: 'v2',
    intercept: url => url.pathname.endsWith('/klines')
      ? { ok: true, json: async () => [[start, 100, 120, 100, 115]] }
      : undefined
  });
  await settle();
  assert.deepEqual(
    ['label', 'high', 'low', 'change'].map(name => tieUpHost.get('preev-v2-' + name).textContent),
    ['Fundo-Topo:', '↑ 120,00', '↓ 100,00', '+20,00%']
  );
  assert.match(tieUpHost.get('preev-v2-change').className, /\bup\b/);

  const tieDownHost = setup({
    chart: 'v2',
    intercept: url => url.pathname.endsWith('/klines')
      ? { ok: true, json: async () => [[start, 115, 120, 100, 105]] }
      : undefined
  });
  await settle();
  assert.deepEqual(
    ['label', 'high', 'low', 'change'].map(name => tieDownHost.get('preev-v2-' + name).textContent),
    ['Topo-Fundo:', '↑ 120,00', '↓ 100,00', '-16,67%']
  );
  assert.match(tieDownHost.get('preev-v2-change').className, /\bdown\b/);
});

test('ticker interno do V2 acompanha BTC, NVDA e PETR4', async () => {
  const v1 = setup({ chart: 'v1' });
  const v2 = setup({ chart: 'v2' });
  const ticker = () => v2.get('preev-v2-ticker').textContent;
  await settle();
  assert.equal(ticker(), 'BTC');
  assert.equal(v1.get('preev-v2-ticker').textContent, '');
  v2.asset({ symbol: 'NVDA', kind: 'stock', label: 'NVIDIA' });
  assert.equal(ticker(), 'NVDA');
  v2.asset({ symbol: 'PETR4.SA', kind: 'stock', label: 'Petrobras PN' });
  assert.equal(ticker(), 'PETR4');
  await settle();
  assert.equal(ticker(), 'PETR4');
});

test('alternador dia/noite do Conversor V2 inicia escuro, alterna tema/ícone e persiste no localStorage', async () => {
  const h = setup({ chart: 'v2' });
  await settle();
  const wrap = h.context.document.querySelector('.preev__chart-wrap');
  const toggle = h.get('preev-theme-toggle');
  assert.equal(wrap.dataset.chartTheme, 'dark');
  assert.equal(toggle.hidden, false);
  assert.equal(toggle.dataset.theme, 'dark');
  assert.match(toggle.innerHTML, /<circle cx="12" cy="12" r="4"/);
  const callsBefore = h.drawingCalls.length;
  h.emit(toggle, 'click');
  assert.equal(wrap.dataset.chartTheme, 'light');
  assert.equal(toggle.dataset.theme, 'light');
  assert.match(toggle.innerHTML, /<path d="M21 12\.79/);
  assert.equal(h.drawings.get('estudebitcoin:chart-theme'), 'light');
  assert.ok(h.drawingCalls.length > callsBefore, 'alternar tema redesenha o canvas');
  h.emit(toggle, 'click');
  assert.equal(wrap.dataset.chartTheme, 'dark');
  assert.equal(toggle.dataset.theme, 'dark');
  assert.equal(h.drawings.get('estudebitcoin:chart-theme'), 'dark');
});

test('pílula do ativo usa ticker curto (META) mantendo título completo e valor interno', async () => {
  const h = setup({ chart: 'v2' });
  await settle();
  const selectLeft = h.get('preev-left-select');
  let appendedOption = null;
  selectLeft.appendChild = opt => { appendedOption = opt; };
  selectLeft.querySelector = () => appendedOption;
  h.asset({ kind: 'stock', symbol: 'META', label: 'META PLATFORMS' });
  await settle();
  assert.equal(appendedOption?.value, '__EXTERNAL_ASSET__');
  assert.equal(appendedOption?.textContent, 'META');
  h.asset({ kind: 'stock', symbol: 'PETR4.SA', label: 'Petrobras PN' });
  await settle();
  assert.equal(appendedOption?.textContent, 'PETR4');
  h.asset({ kind: 'stock', symbol: '^BVSP', label: 'Ibovespa' });
  await settle();
  assert.equal(appendedOption?.textContent, 'IBOV');
});

test('tela cheia usa .preev__container, card do ativo abre grade sem "Outros ativos", categorias diretas, cotação+% e OURO', async () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const convSrc = source('conversor.js');
  assert.match(html, /\.preev__fs-picker\s*\{\s*display:\s*none;\s*\}/, 'seletor oculto fora da tela cheia');
  assert.match(html, /#conversor \.preev__container:is\(:fullscreen,[^)]+\) \.preev__fs-picker/, 'seletor visível só em tela cheia');
  assert.match(html, /grid-template-columns:repeat\(6,\s*minmax\(0,\s*1fr\)\)/, 'popover em 6 colunas sem scroll');
  assert.doesNotMatch(html, /preev-fs-others|Outros ativos/i, 'pílula Outros ativos removida do HTML');
  assert.doesNotMatch(convSrc, /preev-fs-others|fsOthersBtn/, 'pílula Outros ativos removida do JS');
  assert.match(html, /<button id="preev-fs-hero" class="preev__fs-hero" type="button"[^>]*aria-expanded="false"/, 'card do ativo é botão com aria-expanded');
  assert.doesNotMatch(html, /Janela visível/i, 'texto Janela visível removido do HTML');
  assert.match(html, /Topo-Fundo:/, 'rótulo Topo-Fundo presente no rodapé');

  const h = setup({ chart: 'v2' });
  await settle();
  const fsPicker = h.get('preev-fs-picker');
  const fsHero = h.get('preev-fs-hero');
  const fsCaret = h.get('preev-fs-caret');
  const fsPopover = h.get('preev-fs-popover');
  const fsGrid = h.get('preev-fs-grid');
  const fsTicker = h.get('preev-fs-ticker');
  const fsPrev = h.get('preev-fs-prev');
  const fsNext = h.get('preev-fs-next');
  const heroAttrs = new Map();
  fsHero.setAttribute = (k, v) => heroAttrs.set(k, String(v));
  fsHero.getAttribute = k => heroAttrs.get(k) ?? null;
  let heroFocused = 0;
  fsHero.focus = () => { heroFocused++; };
  fsPicker.contains = target => target === fsPicker || target === fsHero || target === fsPopover;
  fsPopover.hidden = true;
  h.get('preev-mfs-popover').hidden = true;
  h.get('preev-mfs-menu').hidden = true;
  const chips = [];
  const makeNode = orig => () => {
    const el = orig();
    el.children = [];
    el.appendChild = child => { el.children.push(child); return child; };
    return el;
  };
  h.context.document.createElement = makeNode(h.context.document.createElement);
  fsGrid.appendChild = node => chips.push(node);
  Object.defineProperty(fsGrid, 'innerHTML', {
    get: () => '',
    set: () => { chips.length = 0; }
  });
  const loaded = [];
  const ensured = [];
  let stocksReady = false;
  h.context.EstudeBitcoin = {
    getTickerCatalog: () => ({
      activeTab: 'crypto',
      categories: {
        crypto: [
          { category: 'crypto', kind: 'crypto', symbol: 'BTC', pair: 'BTCUSDT', ticker: 'BTC', label: 'Bitcoin', price: 46979.78, currency: 'USD', changePct: 0.79 },
          { category: 'crypto', kind: 'crypto', symbol: 'ETH', pair: 'ETHUSDT', ticker: 'ETH', label: 'Ethereum', price: 2410.5, currency: 'USD', changePct: -0.69 }
        ],
        stocks: [
          { category: 'stocks', kind: 'stock', symbol: 'GC=F', pair: null, ticker: 'OURO', label: 'OURO', price: stocksReady ? 2650.4 : null, currency: 'USD', changePct: stocksReady ? 1.25 : null }
        ],
        b3: [
          { category: 'b3', kind: 'stock', symbol: 'PETR4.SA', pair: null, ticker: 'PETR4', label: 'Petrobras PN', price: 38.4, currency: 'BRL', changePct: -1.1 }
        ]
      }
    }),
    async ensureTickerCategory(tab) {
      ensured.push(tab);
      if (tab === 'stocks') stocksReady = true;
      return this.getTickerCatalog();
    },
    loadAssetInConversor(symbol, kind, label) {
      loaded.push({ symbol, kind, label });
      h.asset({ kind, symbol, pair: kind === 'crypto' ? symbol + 'USDT' : null, label });
      return true;
    }
  };

  assert.equal(fsTicker.textContent, 'BTC');
  // Navegação > vai para ETH e < volta para BTC SEM abrir a grade
  h.emit(fsNext, 'click');
  await settle();
  assert.deepEqual(loaded.at(-1), { symbol: 'ETH', kind: 'crypto', label: 'Ethereum' });
  assert.equal(fsTicker.textContent, 'ETH');
  assert.equal(fsPopover.hidden, true, 'seta > não abre a grade');
  h.emit(fsPrev, 'click');
  await settle();
  assert.equal(fsTicker.textContent, 'BTC');
  assert.equal(fsPopover.hidden, true, 'seta < não abre a grade');

  // Clicar no card do ativo abre/fecha a grade da aba ativa e alterna chevron + aria-expanded
  h.emit(fsHero, 'click');
  await settle();
  assert.equal(fsPopover.hidden, false, 'clicar no card do ativo abre a grade');
  assert.equal(fsHero.getAttribute('aria-expanded'), 'true');
  assert.equal(fsCaret.textContent, '▴');
  assert.equal(chips.length, 2, 'exibe ativos da aba CRIPTO');
  h.emit(fsHero, 'click');
  assert.equal(fsPopover.hidden, true, 'clicar novamente no card fecha a grade');
  assert.equal(fsHero.getAttribute('aria-expanded'), 'false');
  assert.equal(fsCaret.textContent, '▾');

  // Esc fecha a grade e devolve foco ao card do ativo
  h.emit(fsHero, 'click');
  assert.equal(fsPopover.hidden, false);
  h.emit(h.context.document, 'keydown', { key: 'Escape', preventDefault() {} });
  assert.equal(fsPopover.hidden, true, 'Esc fecha a grade');
  assert.equal(fsHero.getAttribute('aria-expanded'), 'false');
  assert.equal(fsCaret.textContent, '▾');
  assert.equal(heroFocused, 1, 'Esc devolve foco ao card do ativo');

  // Clique fora fecha a grade
  h.emit(fsHero, 'click');
  assert.equal(fsPopover.hidden, false);
  h.emit(h.context.document, 'click', { target: h.get('preev-canvas') });
  assert.equal(fsPopover.hidden, true, 'clique fora fecha a grade');

  // Clicar diretamente em STOCKS abre popover, dispara ensureTickerCategory e atualiza preço + %
  h.fsTab('stocks');
  assert.equal(fsPopover.hidden, false);
  assert.equal(fsHero.getAttribute('aria-expanded'), 'true');
  assert.equal(fsCaret.textContent, '▴');
  await settle();
  assert.ok(ensured.includes('stocks'));
  assert.equal(chips.length, 1);
  assert.equal(chips[0].dataset.fsSymbol, 'GC=F');
  const chipSummary = chip => [
    chip.children[0].children[1]?.textContent ?? chip.children[0].textContent,
    chip.children[1].textContent,
    chip.children[2].textContent
  ];
  assert.deepEqual(chipSummary(chips[0]), ['OURO', '$ 2.650,40', '+1,25%']);

  // Selecionar OURO fecha popover e exibe OURO (não GC=F) no topo
  h.emit(chips[0], 'click', { stopPropagation() {} });
  await settle();
  assert.equal(fsPopover.hidden, true);
  assert.equal(fsHero.getAttribute('aria-expanded'), 'false');
  assert.equal(fsCaret.textContent, '▾');
  assert.equal(fsTicker.textContent, 'OURO');

  // Clicar em B3-R$ abre com R$ e clicar novamente em B3-R$ fecha
  h.fsTab('b3');
  assert.equal(fsPopover.hidden, false);
  await settle();
  assert.deepEqual(chipSummary(chips[0]), ['PETR4', 'R$ 38,40', '-1,10%']);
  h.fsTab('b3');
  assert.equal(fsPopover.hidden, true, 'clicar novamente na mesma categoria fecha o painel');
});
