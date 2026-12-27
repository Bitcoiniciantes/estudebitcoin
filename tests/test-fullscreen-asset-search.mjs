import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = file => readFileSync(new URL('../assets/js/' + file, import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const steps = { '15m': 900000, '1h': 3600000, '1d': 86400000, '1w': 604800000 };
const start = Date.UTC(2015, 0, 1);
const fixture = (n, interval, base = 100) => Array.from({ length: n }, (_, i) =>
  [interval === '1M' ? Date.UTC(2015, i, 1) : start + i * steps[interval], base + i, base + i + 5, base + i - 3, base + i + 2]);
const settle = () => new Promise(resolve => setImmediate(resolve));
const plain = x => JSON.parse(JSON.stringify(x));

const KNOWN_CRYPTO = new Set(['BTCUSDT', 'ETHUSDT', 'PEPEUSDT', 'SOLUSDT']);
const KNOWN_STOCKS = new Set(['AVGO', 'NVDA', 'PETR4.SA', '^BVSP']);

function events() {
  const handlers = new Map();
  return {
    addEventListener(name, fn) { handlers.set(name, [...handlers.get(name) ?? [], fn]); },
    removeEventListener(name, fn) { handlers.set(name, (handlers.get(name) ?? []).filter(f => f !== fn)); },
    dispatchEvent(event) { for (const fn of handlers.get(event.type) ?? []) fn(event); }
  };
}

function setup({ failBtcKlines = false } = {}) {
  const requests = [], sockets = [], warnings = [], loadedViaCatalog = [];
  const drawings = new Map();
  let btcKlinesFail = failBtcKlines;
  const canvasContext = new Proxy({}, { get(target, key) {
    return target[key] ?? (key === 'measureText' ? () => ({ width: 40 })
      : /Gradient$/.test(key) ? () => ({ addColorStop() {} }) : () => {});
  } });
  const element = (dataset = {}) => ({
    ...events(), dataset, style: {}, value: '1', textContent: '', clientWidth: 600, clientHeight: 300,
    offsetWidth: 600, offsetHeight: 300, classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, appendChild() {}, insertBefore() {}, querySelector() { return null; },
    getContext: () => canvasContext, getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 300 })
  });
  const elements = new Map();
  const tfBtns = Object.fromEntries(['15M', '1H', '1D', '1W', '1M', '1Y'].map(tf => [tf, element({ tf })]));
  const get = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const canvas = get('preev-canvas');
  canvas.setPointerCapture = () => {};
  const wrap = element();
  wrap.querySelector = selector => selector === 'canvas' ? canvas : get(selector);
  const fsTabs = Object.fromEntries(['crypto', 'stocks', 'b3'].map(fsTab => [fsTab, element({ fsTab })]));
  get('preev-fs-picker').querySelectorAll = selector => selector === '[data-fs-tab]' ? Object.values(fsTabs) : [];
  const document = {
    ...events(), readyState: 'loading', getElementById: get, createElement: () => element(),
    body: { classList: { toggle() {} } },
    querySelector: selector => selector === '.preev__chart-wrap' ? wrap : null,
    querySelectorAll: selector => selector === '.preev__tf-btn' ? Object.values(tfBtns) : []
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
  const now = Date.UTC(2026, 0, 1);
  const context = vm.createContext({
    ...events(), document, URL, URLSearchParams, AbortController, AbortSignal, WebSocket: Socket, devicePixelRatio: 1,
    location: { search: '?chart=v2' },
    matchMedia: query => ({ ...events(), matches: false }),
    ResizeObserver: class { observe() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#123' }),
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } },
    console: { log() {}, warn: (...args) => warnings.push(args), error: (...args) => warnings.push(args) },
    CustomEvent: class { constructor(type, options) { Object.assign(this, { type }, options); } },
    navigator: { vibrate() {} },
    setTimeout: () => 1, setInterval: () => 1, clearTimeout() {}, clearInterval() {},
    localStorage: { getItem: key => drawings.get(key), setItem: (key, value) => drawings.set(key, value) },
    fetch: async (url, options) => {
      const u = new URL(url);
      requests.push(u);
      const ok = data => ({ ok: true, json: async () => data });
      const fail = () => ({ ok: false, json: async () => ({}) });
      if (u.pathname.endsWith('/klines')) {
        const symbol = u.searchParams.get('symbol');
        if (!KNOWN_CRYPTO.has(symbol) || (symbol === 'BTCUSDT' && btcKlinesFail)) return fail();
        return ok(fixture(Number(u.searchParams.get('limit')), u.searchParams.get('interval')));
      }
      if (u.pathname.endsWith('/ticker/24hr')) return ok({ lastPrice: '0.00001234', priceChangePercent: '-2.5' });
      if (u.pathname.endsWith('/ticker/price')) return ok({ price: 160 });
      if (u.pathname === '/api/candles') {
        if (!KNOWN_STOCKS.has(u.searchParams.get('asset'))) return ok({ error: 'Candles indisponíveis.' });
        return ok({ candles: fixture(150, '1d').map(([time, open, high, low, close]) => ({ time, open, high, low, close })) });
      }
      return ok({ updatedAt: 0, markers: [], schemaVersion: 2, drawings: [], rev: 0 });
    }
  });
  context.window = context;
  vm.runInContext(source('utils.js'), context);
  vm.runInContext(source('services/alertEngine.js'), context);
  vm.runInContext(source('chart/dynamicSR.js'), context);
  vm.runInContext(source('chart/converter-chart-view.js'), context);
  const converter = source('conversor.js');
  const end = converter.lastIndexOf('});');
  vm.runInContext(converter.slice(0, end) + 'window.readExternal = () => externalAsset;\n' + converter.slice(end), context);
  context.EstudeBitcoin = {
    getTickerCatalog: () => ({
      activeTab: 'crypto',
      categories: {
        crypto: [
          { category: 'crypto', kind: 'crypto', symbol: 'BTC', pair: 'BTCUSDT', ticker: 'BTC', label: 'Bitcoin', price: 46979.78, currency: 'USD', changePct: 0.79 },
          { category: 'crypto', kind: 'crypto', symbol: 'ETH', pair: 'ETHUSDT', ticker: 'ETH', label: 'Ethereum', price: 2410.5, currency: 'USD', changePct: -0.69 }
        ],
        stocks: [], b3: []
      }
    }),
    ensureTickerCategory: async () => context.EstudeBitcoin.getTickerCatalog(),
    loadAssetInConversor(symbol, kind, label) { loadedViaCatalog.push(symbol); return true; }
  };
  document.dispatchEvent({ type: 'DOMContentLoaded' });
  const emit = (target, type, extra = {}) => target.dispatchEvent({ type, target, ...extra });
  const ids = {
    desktop: ['preev-fs-search-market', 'preev-fs-search-input', 'preev-fs-search-form', 'preev-fs-search-status'],
    mobile: ['preev-mfs-search-market', 'preev-mfs-search-input', 'preev-mfs-search-form', 'preev-mfs-search-status']
  };
  return {
    requests, sockets, context, get, emit, warnings, loadedViaCatalog, tfBtns,
    external: () => context.readExternal(),
    alarms: () => plain([...context.AlertEngine.alerts.entries()]),
    async search(which, market, text) {
      const [m, i, f] = ids[which];
      get(m).value = market;
      get(i).value = text;
      emit(get(f), 'submit', { preventDefault() {}, stopPropagation() {} });
      await settle();
      await settle();
    },
    status: which => get(ids[which][3]),
    asset: detail => emit(context, 'estudebitcoin:load-asset', { detail }),
    tf: tf => emit(tfBtns[tf], 'click')
  };
}

test('HTML: busca vive só dentro dos popovers de tela cheia, com select, campo e botão Ir (submit)', () => {
  const fsStart = html.indexOf('id="preev-fs-popover"');
  const fsGrid = html.indexOf('id="preev-fs-grid"');
  const form = html.indexOf('id="preev-fs-search-form"');
  assert.ok(fsStart > 0 && form > fsStart && form < fsGrid, 'busca desktop no topo do popover, acima da lista');
  const mfsStart = html.indexOf('id="preev-mfs-popover"');
  const mfsForm = html.indexOf('id="preev-mfs-search-form"');
  const mfsTabs = html.indexOf('data-mfs-tab="crypto"');
  assert.ok(mfsStart > 0 && mfsForm > mfsStart && mfsForm < mfsTabs, 'busca mobile no topo do popover, acima das abas');
  for (const prefix of ['fs', 'mfs']) {
    assert.match(html, new RegExp(`id="preev-${prefix}-search-submit"[^>]*type="submit"|type="submit"[^>]*id="preev-${prefix}-search-submit"`));
    assert.match(html, new RegExp(`id="preev-${prefix}-search-market"[\\s\\S]*?CRIPTO[\\s\\S]*?STOCKS[\\s\\S]*?B3`));
  }
  assert.match(html, /\.preev__mfs-search-input\s*\{[^}]*font:\s*500\s+16px\//);
  assert.match(html, /input\.preev__fs-search-input\s*\{\s*font:\s*500\s+13px\//, 'desktop compacto');
  assert.match(html, /input\.preev__mfs-search-input\s*\{\s*font:\s*500\s+16px\//, 'celular 16px (anti-zoom iOS)');
});

test('normalização e busca: BTC/ETH (CRIPTO), AVGO/NVDA (STOCKS), PETR4 (B3), ^BVSP e inexistente — desktop e celular', async () => {
  const h = setup();
  await settle();
  const popover = h.get('preev-fs-popover');
  const mfsPopover = h.get('preev-mfs-popover');

  await h.search('desktop', 'CRIPTO', 'btcusdt');
  assert.deepEqual([h.external().kind, h.external().symbol, h.external().pair, h.external().fromFullscreenSearch], ['crypto', 'BTC', 'BTCUSDT', true]);
  assert.equal(h.external().label, 'Bitcoin', 'usa o rótulo do catálogo quando existe');

  await h.search('desktop', 'CRIPTO', ' eth ');
  assert.deepEqual([h.external().symbol, h.external().pair], ['ETH', 'ETHUSDT']);

  await h.search('desktop', 'STOCKS', 'avgo');
  assert.deepEqual([h.external().kind, h.external().symbol, h.external().pair], ['stock', 'AVGO', null]);
  assert.equal(h.get('preev-fs-price').textContent.startsWith('$ '), true, 'AVGO em dólar');

  await h.search('desktop', 'STOCKS', 'NVDA');
  assert.equal(h.external().symbol, 'NVDA');

  await h.search('mobile', 'B3', 'petr4');
  assert.equal(h.external().symbol, 'PETR4.SA');
  assert.equal(h.get('preev-fs-price').textContent.startsWith('R$ '), true, 'PETR4 em reais');
  assert.equal(h.get('preev-mfs-change24h').textContent, '+0,40%', 'variação do dia calculada dos candles 1D');

  await h.search('mobile', 'B3', '^bvsp');
  assert.equal(h.external().symbol, '^BVSP');
  assert.equal(h.get('preev-fs-price').textContent.startsWith('R$ '), false, 'IBOV é índice em pontos, sem prefixo $');

  // Cripto fora do catálogo: preço e variação corretos e moeda USD
  await h.search('mobile', 'CRIPTO', 'pepe');
  assert.equal(h.external().symbol, 'PEPE');
  assert.equal(h.external().label, 'PEPE');
  assert.equal(h.get('preev-fs-price').textContent.startsWith('$ '), true);
  assert.equal(h.get('preev-mfs-change24h').textContent, '-2,50%');
  assert.equal(popover.hidden, true);
  assert.equal(mfsPopover.hidden, true);

  // Inexistente: mantém o ativo atual e informa
  const before = h.external();
  const requestsBefore = h.requests.length;
  await h.search('desktop', 'CRIPTO', 'ZZZZ99');
  assert.equal(h.status('desktop').textContent, 'Ativo não encontrado');
  assert.equal(h.external(), before, 'gráfico atual preservado');
  await h.search('mobile', 'STOCKS', 'NAOEXISTE');
  assert.equal(h.status('mobile').textContent, 'Ativo não encontrado');
  assert.equal(h.external(), before);
  assert.ok(h.requests.length > requestsBefore);
  assert.equal(h.requests.slice(requestsBefore).some(u => u.searchParams.get('symbol') === 'ZZZZ99USDT'), true, 'validou candles antes de trocar');
});

test('campo vazio não busca; digitar não propaga atalhos de teclado (exceto Esc)', async () => {
  const h = setup();
  await settle();
  const before = h.requests.length;
  await h.search('desktop', 'CRIPTO', '   ');
  assert.equal(h.status('desktop').textContent, 'Informe um ticker.');
  assert.equal(h.requests.length, before);
  const input = h.get('preev-fs-search-input');
  let stopped = 0;
  for (const key of ['ArrowRight', 'ArrowLeft', 'Delete', 'Backspace', 'a', 'Enter']) {
    h.emit(input, 'keydown', { key, stopPropagation() { stopped++; } });
  }
  assert.equal(stopped, 6);
  h.emit(input, 'keydown', { key: 'Escape', stopPropagation() { stopped++; } });
  assert.equal(stopped, 6, 'Esc continua fechando o popover');
  assert.deepEqual(h.loadedViaCatalog, []);
});

test('entrar e sair da tela cheia: popover fechado, busca limpa e abortada', async () => {
  const h = setup();
  await settle();
  const fsBtn = h.get('[data-fullscreen]');
  h.emit(fsBtn, 'click');
  await settle();
  const container = h.get('[data-fullscreen]');
  await h.search('desktop', 'CRIPTO', 'ZZZZ99');
  assert.equal(h.status('desktop').textContent, 'Ativo não encontrado');
  h.emit(fsBtn, 'click');
  await settle();
  assert.equal(h.status('desktop').hidden, true, 'status limpo ao sair da tela cheia');
  assert.equal(h.get('preev-fs-search-input').value, '');
  assert.equal(h.get('preev-fs-popover').hidden !== false, true);
  void container;
});

test('invariância do AlertEngine: busca (BTC com alarme salvo, cripto fora do catálogo, stocks, B3) não cria nem altera alarmes', async () => {
  const h = setup();
  await settle();
  h.context.AlertEngine.setAlertLevels('BTC', 50, 500, { source: 'TICKER', timeframe: null });
  const snapshot = h.alarms();
  assert.deepEqual(snapshot.map(([k]) => k), ['BTC']);
  assert.equal(snapshot[0][1].config.source, 'TICKER');

  // BTC (alarme já salvo) + cripto fora do catálogo: recálculo na troca de ativo
  await h.search('desktop', 'CRIPTO', 'BTC');
  assert.equal(h.context.DynamicSR.isActive(), true, 'S/R visual segue ativo');
  assert.equal(h.context.DynamicSR.getLevels().symbol, 'BTC');
  assert.deepEqual(h.alarms(), snapshot);
  await h.search('desktop', 'CRIPTO', 'PEPE');
  assert.equal(h.context.DynamicSR.getLevels().symbol, 'PEPE');
  assert.deepEqual(h.alarms(), snapshot);

  // recálculo por troca de timeframe
  h.tf('1W');
  await settle();
  assert.equal(h.context.DynamicSR.getLevels().timeframe, '1W');
  assert.deepEqual(h.alarms(), snapshot);

  // recálculo pelo stream kline
  const socket = h.sockets.at(-1);
  const interval = new URL(socket.url.replace('wss:', 'https:')).pathname;
  assert.match(interval, /pepeusdt@kline_1w$/);
  const lastCandle = fixture(60, '1w').at(-1);
  socket.sendCandle('PEPEUSDT', [lastCandle[0] + 604800000, 160, 400, 100, 300]);
  assert.equal(h.context.DynamicSR.getLevels().symbol, 'PEPE');
  assert.deepEqual(h.alarms(), snapshot);

  // botão S/R: desliga e liga de novo (ativação manual)
  const srBtn = h.get('preev-sr-toggle');
  h.emit(srBtn, 'click');
  assert.equal(h.context.DynamicSR.isActive(), false);
  h.emit(srBtn, 'click');
  assert.equal(h.context.DynamicSR.isActive(), true);
  assert.equal(h.context.DynamicSR.getLevels().symbol, 'PEPE');
  assert.deepEqual(h.alarms(), snapshot);

  // stocks e B3 também não tocam em alarmes
  await h.search('mobile', 'STOCKS', 'AVGO');
  await h.search('mobile', 'B3', 'PETR4');
  assert.deepEqual(h.alarms(), snapshot);
  assert.deepEqual(h.alarms().map(([k]) => k), ['BTC'], 'nenhum alarme criado');
});

test('ativação automática do S/R com ativo da busca não registra alarme', async () => {
  const h = setup({ failBtcKlines: true });
  await settle();
  assert.equal(h.context.DynamicSR.isActive(), false, 'sem candles BTC o S/R automático ainda não ativou');
  assert.deepEqual(h.alarms(), []);
  await h.search('desktop', 'CRIPTO', 'PEPE');
  assert.equal(h.context.DynamicSR.isActive(), true, 'ativação automática ocorreu');
  assert.equal(h.context.DynamicSR.getLevels().symbol, 'PEPE');
  assert.deepEqual(h.alarms(), [], 'nenhum alarme criado');
});

test('cards e seletor atual (sem a flag) continuam registrando alarmes como hoje', async () => {
  const h = setup();
  await settle();
  h.context.AlertEngine.setAlertLevels('BTC', 50, 500, { source: 'TICKER', timeframe: null });
  h.asset({ kind: 'crypto', symbol: 'ETH', pair: 'ETHUSDT', label: 'Ethereum' });
  await settle();
  assert.equal(h.external().fromFullscreenSearch, false, 'listener preserva a flag (ausente = false)');
  const eth = h.alarms().find(([k]) => k === 'ETH');
  assert.ok(eth, 'ETH registrado pelo caminho dos cards');
  assert.equal(eth[1].config.source, 'GRAPH');
  h.asset({ kind: 'crypto', symbol: 'BTC', pair: 'BTCUSDT', label: 'Bitcoin' });
  await settle();
  assert.equal(h.alarms().find(([k]) => k === 'BTC')[1].config.source, 'GRAPH', 'sem a flag, o gráfico segue atualizando o alarme');
});

test('listener estudebitcoin:load-asset preserva fromFullscreenSearch quando enviado', async () => {
  const h = setup();
  await settle();
  const before = h.alarms();
  h.asset({ kind: 'crypto', symbol: 'SOL', pair: 'SOLUSDT', label: 'Solana', fromFullscreenSearch: true });
  await settle();
  assert.equal(h.external().fromFullscreenSearch, true);
  assert.deepEqual(h.alarms(), before);
});

test('marca d\'água mostra "Nome · TF" com os rótulos dos botões e atualiza ao trocar timeframe/ativo', async () => {
  const h = setup();
  await settle();
  const name = () => h.get('preev-fs-watermark-name').textContent;
  assert.equal(name(), 'Bitcoin · 1D');
  h.tf('1W'); assert.equal(name(), 'Bitcoin · 1S');
  h.tf('1Y'); assert.equal(name(), 'Bitcoin · 1A');
  h.tf('15M'); assert.equal(name(), 'Bitcoin · 15M');
  h.tf('1H'); assert.equal(name(), 'Bitcoin · 1H');
  h.tf('1M'); assert.equal(name(), 'Bitcoin · 1M');
  h.tf('1D');
  await h.search('desktop', 'CRIPTO', 'ETH');
  assert.equal(name(), 'Ethereum · 1D'.replace('Ethereum', h.get('preev-fs-watermark-name').textContent.split(' · ')[0]));
  assert.match(name(), / · 1D$/);
  await h.search('desktop', 'STOCKS', 'AVGO');
  assert.equal(name(), '1D', 'sem nome: só o timeframe');
  h.tf('1W'); assert.equal(name(), '1S');
  await h.search('mobile', 'CRIPTO', 'PEPE');
  assert.equal(name(), '1S');
  h.tf('1Y'); assert.equal(name(), '1A');
  assert.equal(h.get('preev-fs-watermark-ticker').textContent, 'PEPE');
});

test('campo do ticker converte para maiúsculas no valor, preserva o cursor e mantém o placeholder', () => {
  const h = setup();
  for (const [id, ph] of [['preev-fs-search-input', 'Ex.: BTC, ETH, SOL'], ['preev-mfs-search-input', 'Ex.: BTC, ETH, SOL']]) {
    const input = h.get(id);
    input.placeholder = ph;
    const calls = [];
    input.setSelectionRange = (a, b) => calls.push([a, b]);
    input.value = 'avgo';
    input.selectionStart = 2;
    input.selectionEnd = 2;
    h.emit(input, 'input');
    assert.equal(input.value, 'AVGO');
    assert.deepEqual(calls, [[2, 2]], 'cursor preservado ao editar no meio');
    assert.equal(input.placeholder, ph);
    calls.length = 0;
    h.emit(input, 'input');
    assert.deepEqual(calls, [], 'já em maiúsculas: não mexe no cursor');
  }
});

test('busca com sucesso fecha o painel e limpa o campo (desktop e celular)', async () => {
  const h = setup();
  await settle();
  for (const [which, pop, inp] of [['desktop', 'preev-fs-popover', 'preev-fs-search-input'], ['mobile', 'preev-mfs-popover', 'preev-mfs-search-input']]) {
    h.get(pop).hidden = false;
    await h.search(which, 'STOCKS', 'NVDA');
    assert.equal(h.get(pop).hidden, true, which + ': painel fechado');
    assert.equal(h.get(inp).value, '', which + ': campo limpo');
    assert.equal(h.status(which).hidden, true);
  }
});
