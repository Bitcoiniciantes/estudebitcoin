import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import worker from '../cloudflare/bitcoiniciantes-ia/src/index.js';

const source = file => readFileSync(new URL('../assets/js/' + file, import.meta.url), 'utf8');
const start = Date.UTC(2025, 0, 1);
const fixture = (n, base = 100) => Array.from({ length: n }, (_, i) => [
  start + i * 86400000,
  base + i,
  base + i + 5,
  base + i - 3,
  base + i + 2,
]);
const settle = () => new Promise(resolve => setImmediate(resolve));
const plain = x => JSON.parse(JSON.stringify(x));

function createMemoryKV() {
  const store = new Map();
  let putCount = 0;
  return {
    store,
    get putCount() { return putCount; },
    async get(key, type) {
      if (!store.has(key)) return null;
      const raw = store.get(key);
      return type === 'json' ? JSON.parse(raw) : raw;
    },
    async put(key, value) {
      putCount += 1;
      store.set(key, String(value));
    },
  };
}

async function callWorker(env, method, asset, body) {
  const url = `https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/public-markers?asset=${encodeURIComponent(asset)}`;
  const init = { method };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const response = await worker.fetch(new Request(url, init), env);
  const data = await response.json();
  return { status: response.status, data };
}

function events() {
  const handlers = new Map();
  return {
    addEventListener(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); },
    removeEventListener(name, fn) { handlers.set(name, (handlers.get(name) ?? []).filter(f => f !== fn)); },
    dispatchEvent(event) { for (const fn of handlers.get(event.type) ?? []) fn(event); },
  };
}

function mountConversorV2({ kv, initialStorage = {}, onMarkersFetch } = {}) {
  const storage = new Map(Object.entries(initialStorage));
  const warnings = [];
  const canvasContext = new Proxy({}, {
    get(target, key) {
      return target[key] ?? (key === 'measureText' ? () => ({ width: 40 })
        : /Gradient$/.test(key) ? () => ({ addColorStop() {} })
          : () => {});
    },
  });
  const element = (dataset = {}) => ({
    ...events(),
    dataset,
    style: {},
    value: '1',
    textContent: '',
    clientWidth: 600,
    clientHeight: 300,
    offsetWidth: 600,
    offsetHeight: 300,
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    appendChild() {},
    insertBefore() {},
    querySelector() { return null; },
    getContext: () => canvasContext,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 300 }),
  });
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const timeframes = ['15M', '1H', '1D', '1W', '1M', '1Y'];
  const buttons = Object.fromEntries(timeframes.map(tf => [tf, element({ tf })]));
  const tools = Object.fromEntries(['line', 'ray', 'text', 'adjust', 'erase'].map(drawTool => [drawTool, element({ drawTool })]));
  const modes = Object.fromEntries(['line', 'candles'].map(chartType => [chartType, element({ chartType })]));
  const canvas = get('preev-canvas');
  canvas.setPointerCapture = () => {};
  const wrap = element();
  wrap.querySelector = selector => (selector === 'canvas' ? canvas : get(selector));
  const document = {
    ...events(),
    hidden: false,
    readyState: 'loading',
    getElementById: get,
    createElement: () => element(),
    querySelector: selector => (selector === '.preev__chart-wrap' ? wrap : null),
    querySelectorAll: selector => (selector === '.preev__tf-btn' ? Object.values(buttons)
      : selector === '[data-draw-tool]' ? Object.values(tools)
        : selector === '[data-chart-type]' ? Object.values(modes) : []),
  };
  class Socket {
    static OPEN = 1;
    static CONNECTING = 0;
    constructor(url) { Object.assign(this, events(), { url, readyState: Socket.OPEN }); }
    close() { this.readyState = 3; }
  }
  const env = kv ? { PUBLIC_MARKERS: kv } : null;
  const context = vm.createContext({
    ...events(),
    document,
    URL,
    URLSearchParams,
    AbortController,
    WebSocket: Socket,
    devicePixelRatio: 1,
    innerWidth: 1280,
    location: { search: '?chart=v2' },
    matchMedia: () => ({ ...events(), matches: false }),
    ResizeObserver: class { observe() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#123' }),
    console: { log() {}, warn: (...args) => warnings.push(args), error: (...args) => warnings.push(args) },
    CustomEvent: class { constructor(type, options) { Object.assign(this, { type }, options); } },
    navigator: { vibrate() {} },
    setTimeout: () => 1,
    setInterval: () => 1,
    clearTimeout() {},
    clearInterval() {},
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
    },
    fetch: async (url, options = {}) => {
      const u = new URL(url);
      if (u.pathname === '/api/public-markers') {
        if (onMarkersFetch) return onMarkersFetch(u, options, env);
        if (env) return worker.fetch(new Request(u.href, options), env);
        return { ok: true, json: async () => ({ schemaVersion: 2, rev: 0, updatedAt: null, drawings: [] }) };
      }
      if (u.pathname.endsWith('/klines')) {
        return { ok: true, json: async () => fixture(Number(u.searchParams.get('limit')) || 60) };
      }
      if (u.pathname.endsWith('/ticker/price')) {
        return { ok: true, json: async () => ({ price: 150 }) };
      }
      if (u.pathname === '/api/candles') {
        return {
          ok: true,
          json: async () => ({
            candles: fixture(60).map(([time, open, high, low, close]) => ({ time, open, high, low, close })),
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    },
  });
  context.window = context;
  vm.runInContext(source('utils.js'), context);
  vm.runInContext(source('services/alertEngine.js'), context);
  vm.runInContext(source('chart/dynamicSR.js'), context);
  vm.runInContext(source('chart/converter-chart-view.js'), context);
  const converter = source('conversor.js');
  const end = converter.lastIndexOf('});');
  vm.runInContext(
    converter.slice(0, end) +
      'window.__test = { markerStorageKey, canonicalMarkerAssetKey, getMarkerLines: () => markerLines, getVisualDrawings: () => visualChart?.getDrawings?.() || [], pullPublicMarkers, pushPublicMarkers, loadMarkers };\n' +
      converter.slice(end),
    context
  );
  document.dispatchEvent({ type: 'DOMContentLoaded' });
  const emit = (target, type, extra = {}) => target.dispatchEvent({ type, target, ...extra });
  return {
    context,
    storage,
    warnings,
    get,
    emit,
    api: context.__test,
    tf: tf => emit(buttons[tf], 'click'),
    asset: detail => emit(context, 'estudebitcoin:load-asset', { detail }),
    drawRayAndHline() {
      emit(get('preev-draw-ray'), 'click');
      emit(canvas, 'pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 136, clientY: 160, button: 0 });
      emit(canvas, 'pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 272, clientY: 100, button: 0 });
      emit(canvas, 'pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 272, clientY: 100, button: 0 });
      emit(get('preev-draw-hline'), 'click');
      emit(canvas, 'pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: 130, button: 0 });
    },
  };
}

test('1. Round-trip real (V2 -> Worker -> V2): salva hline + ray com âncoras data/preço e lê igual em outro dispositivo', async () => {
  const kv = createMemoryKV();
  const desktop = mountConversorV2({ kv });
  await settle();
  await settle();

  desktop.drawRayAndHline();
  await settle();
  await settle();

  const created = plain(desktop.api.getMarkerLines());
  assert.equal(created.length, 2);
  assert.deepEqual(created.map(d => d.type), ['ray', 'hline']);
  assert.ok([created[0].t1, created[0].p1, created[0].t2, created[0].p2].every(Number.isFinite));
  assert.ok(Number.isFinite(created[1].price));

  const key = desktop.api.markerStorageKey();
  assert.equal(key, 'estudebitcoin:markers:BTCUSDT');
  assert.deepEqual(JSON.parse(desktop.storage.get(key)), created);

  // Segundo dispositivo (ex.: iPhone) começa com localStorage vazio e lê da nuvem
  const iphone = mountConversorV2({ kv });
  await settle();
  await settle();

  assert.deepEqual(plain(iphone.api.getMarkerLines()), created);
  assert.deepEqual(plain(iphone.api.getVisualDrawings()), created);
  assert.deepEqual(JSON.parse(iphone.storage.get(key)), created);
  assert.deepEqual(desktop.warnings, []);
  assert.deepEqual(iphone.warnings, []);
});

test('2. Rejeição sem corrupção: payload inválido retorna 4xx e preserva KV intacto; GET em legado não grava no KV', async () => {
  const kv = createMemoryKV();
  const env = { PUBLIC_MARKERS: kv };
  const asset = 'estudebitcoin:markers:BTCUSDT';
  const validDrawings = [
    { id: 'hline_1', type: 'hline', price: 95000, color: '#2962ff' },
    { id: 'ray_1', type: 'ray', t1: 1735689600000, p1: 90000, t2: 1735776000000, p2: 98000, color: '#2962ff' },
  ];

  const saved = await callWorker(env, 'POST', asset, { schemaVersion: 2, drawings: validDrawings });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.schemaVersion, 2);
  assert.equal(saved.data.rev, 1);
  assert.deepEqual(saved.data.drawings, validDrawings);
  const putsAfterValidSave = kv.putCount;

  const invalidCases = [
    { name: 'sem schemaVersion', payload: { markers: [{ type: 'line', price: 95000 }] }, expectedStatus: 400 },
    { name: 'schemaVersion legado', payload: { schemaVersion: 1, drawings: validDrawings }, expectedStatus: 400 },
    { name: 'tipo legado line', payload: { schemaVersion: 2, drawings: [{ type: 'line', price: 95000 }] }, expectedStatus: 422 },
    { name: 'tipo desconhecido', payload: { schemaVersion: 2, drawings: [{ type: 'fib', price: 95000 }] }, expectedStatus: 422 },
    { name: 'ray malformado (sem t2)', payload: { schemaVersion: 2, drawings: [{ type: 'ray', t1: 1000, p1: 90000, p2: 95000 }] }, expectedStatus: 422 },
    { name: 'ray com t1 <= 0', payload: { schemaVersion: 2, drawings: [{ type: 'ray', t1: 0, p1: 90000, t2: 1735776000000, p2: 95000 }] }, expectedStatus: 422 },
    { name: 'ray com t2 <= 0', payload: { schemaVersion: 2, drawings: [{ type: 'ray', t1: 1735689600000, p1: 90000, t2: -10, p2: 95000 }] }, expectedStatus: 422 },
    { name: 'ray degenerado (t1 === t2)', payload: { schemaVersion: 2, drawings: [{ type: 'ray', t1: 1735689600000, p1: 90000, t2: 1735689600000, p2: 95000 }] }, expectedStatus: 422 },
    { name: 'hline com preço inválido', payload: { schemaVersion: 2, drawings: [{ type: 'hline', price: -10 }] }, expectedStatus: 422 },
    { name: 'mix válido + inválido', payload: { schemaVersion: 2, drawings: [validDrawings[0], { type: 'text', price: 100 }] }, expectedStatus: 422 },
    { name: 'excesso de desenhos (>100)', payload: { schemaVersion: 2, drawings: Array.from({ length: 101 }, (_, i) => ({ id: `h_${i}`, type: 'hline', price: 100 + i })) }, expectedStatus: 413 },
  ];

  for (const tc of invalidCases) {
    const res = await callWorker(env, 'POST', asset, tc.payload);
    assert.equal(res.status, tc.expectedStatus, tc.name);
    assert.equal(typeof res.data.error, 'string', tc.name);
  }

  // Body > 64KB retorna 413
  const huge = await callWorker(env, 'POST', asset, '{"schemaVersion":2,"drawings":[],"pad":"' + 'a'.repeat(70 * 1024) + '"}');
  assert.equal(huge.status, 413);

  // Nenhuma rejeição escreveu no KV e o registro anterior permanece intacto
  assert.equal(kv.putCount, putsAfterValidSave);
  const after = await callWorker(env, 'GET', asset);
  assert.equal(after.status, 200);
  assert.equal(after.data.rev, 1);
  assert.deepEqual(after.data.drawings, validDrawings);

  // Registro legado V1 sem schemaVersion: 2 -> GET retorna V2 vazio e NÃO grava no KV
  const legacyAsset = 'estudebitcoin:markers:LEGACY';
  kv.store.set(`public-markers:${legacyAsset}`, JSON.stringify({ markers: [{ type: 'line', price: 50000 }], updatedAt: 1700000000000 }));
  const putsBeforeLegacyGet = kv.putCount;
  const legacyRes = await callWorker(env, 'GET', legacyAsset);
  assert.equal(legacyRes.status, 200);
  assert.deepEqual(legacyRes.data, { schemaVersion: 2, rev: 0, updatedAt: null, drawings: [] });
  assert.equal(kv.putCount, putsBeforeLegacyGet, 'GET nunca pode sobrescrever o KV');
});

test('3. Exclusão explícita: drawings: [] grava lista vazia, incrementa rev e GET seguinte devolve []', async () => {
  const kv = createMemoryKV();
  const env = { PUBLIC_MARKERS: kv };
  const asset = 'estudebitcoin:markers:BTCUSDT';

  const first = await callWorker(env, 'POST', asset, {
    schemaVersion: 2,
    drawings: [{ id: 'hline_1', type: 'hline', price: 95000, color: '#2962ff' }],
  });
  assert.equal(first.status, 200);
  assert.equal(first.data.rev, 1);

  const cleared = await callWorker(env, 'POST', asset, { schemaVersion: 2, drawings: [] });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.data.rev, 2);
  assert.deepEqual(cleared.data.drawings, []);

  const readBack = await callWorker(env, 'GET', asset);
  assert.equal(readBack.status, 200);
  assert.equal(readBack.data.rev, 2);
  assert.deepEqual(readBack.data.drawings, []);
});

test('4. Chave canônica: BTC padrão === BTC ticker; BTCBRL !== BTCUSDT; invertido !== normal; timeframe não altera chave', async () => {
  const h = mountConversorV2();
  await settle();

  const defaultBtcKey = h.api.markerStorageKey();
  assert.equal(defaultBtcKey, 'estudebitcoin:markers:BTCUSDT');

  // Troca de timeframe mantém a mesma chave
  for (const tf of ['15M', '1H', '1D', '1W', '1M', '1Y']) {
    h.tf(tf);
    assert.equal(h.api.markerStorageKey(), defaultBtcKey, `timeframe ${tf} não altera chave`);
  }

  // BTC clicado no ticker resolve para a mesma chave
  h.asset({ kind: 'crypto', symbol: 'BTC', pair: 'BTCUSDT', label: 'Bitcoin' });
  assert.equal(h.api.markerStorageKey(), defaultBtcKey);

  // Função pura: variações de caixa e separadores normalizam igualmente
  assert.equal(h.api.canonicalMarkerAssetKey({ externalAsset: { kind: 'crypto', symbol: 'btc' } }), 'BTCUSDT');
  assert.equal(h.api.canonicalMarkerAssetKey({ externalAsset: { kind: 'crypto', symbol: 'btc/usdt' } }), 'BTCUSDT');
  assert.equal(h.api.canonicalMarkerAssetKey({ externalAsset: { kind: 'crypto', symbol: 'BTC-USD' } }), 'BTCUSDT');
  assert.equal(h.api.canonicalMarkerAssetKey({ from: 'BTC', to: 'USD' }), 'BTCUSDT');

  // BTCBRL e cotação invertida têm chaves distintas
  assert.equal(h.api.canonicalMarkerAssetKey({ from: 'BTC', to: 'BRL' }), 'BTCBRL');
  assert.equal(h.api.canonicalMarkerAssetKey({ from: 'USD', to: 'BTC' }), 'BTCUSDT:inv');
  assert.equal(h.api.canonicalMarkerAssetKey({ from: 'BRL', to: 'BTC' }), 'BTCBRL:inv');
  assert.equal(h.api.canonicalMarkerAssetKey({ from: 'USD', to: 'BRL' }), 'USDTBRL');
  assert.equal(h.api.canonicalMarkerAssetKey({ from: 'BRL', to: 'USD' }), 'USDTBRL:inv');
  assert.notEqual(
    h.api.canonicalMarkerAssetKey({ from: 'BTC', to: 'BRL' }),
    h.api.canonicalMarkerAssetKey({ from: 'BTC', to: 'USD' })
  );
  assert.notEqual(
    h.api.canonicalMarkerAssetKey({ from: 'USD', to: 'BTC' }),
    h.api.canonicalMarkerAssetKey({ from: 'BTC', to: 'USD' })
  );
});

test('5. Race condition: GET atrasado após gravação local não apaga desenho; gravações seguidas são serializadas', async () => {
  const kv = createMemoryKV();
  const env = { PUBLIC_MARKERS: kv };
  const postOrder = [];
  let releaseDelayedGet;
  let delayedGetPromise = null;
  let releaseFirstPost;
  let firstPostSeen = false;

  const h = mountConversorV2({
    kv,
    onMarkersFetch: async (u, options) => {
      if (options.method === 'GET' && !delayedGetPromise) {
        delayedGetPromise = new Promise(resolve => { releaseDelayedGet = resolve; });
        const body = await delayedGetPromise;
        return { ok: true, json: async () => body };
      }
      if (options.method === 'POST') {
        const parsed = JSON.parse(options.body);
        postOrder.push(parsed.drawings.length);
        if (!firstPostSeen) {
          firstPostSeen = true;
          await new Promise(resolve => { releaseFirstPost = resolve; });
        }
      }
      return worker.fetch(new Request(u.href, options), env);
    },
  });
  await settle();

  // Enquanto o GET inicial ainda está em voo, usuário desenha 1 raio e 2 hlines em sequência (3 edições)
  h.drawRayAndHline();
  h.emit(h.get('preev-draw-hline'), 'click');
  h.emit(h.get('preev-canvas'), 'pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 220, clientY: 110, button: 0 });
  await settle();

  const localCreated = plain(h.api.getMarkerLines());
  assert.equal(localCreated.length, 3);
  // Apenas o 1º POST está em voo; os intermediários foram coalescidos para o snapshot mais recente (3 itens)
  assert.deepEqual(postOrder, [1]);

  // Libera o GET atrasado com rev antiga (rev: 1, drawings: []) enquanto a escrita ainda está em voo
  releaseDelayedGet({ schemaVersion: 2, rev: 1, updatedAt: new Date().toISOString(), drawings: [] });
  await settle();

  // Desenhos locais e localStorage permanecem intactos
  assert.deepEqual(plain(h.api.getMarkerLines()), localCreated);
  assert.deepEqual(JSON.parse(h.storage.get('estudebitcoin:markers:BTCUSDT')), localCreated);

  // Libera o 1º POST -> envia apenas o snapshot coalescido mais recente (3 itens), pulando o intermediário (2 itens)
  releaseFirstPost();
  await settle();
  await settle();
  assert.deepEqual(postOrder, [1, 3]);

  const finalKv = await callWorker(env, 'GET', 'estudebitcoin:markers:BTCUSDT');
  assert.equal(finalKv.data.rev, 2);
  assert.deepEqual(finalKv.data.drawings, localCreated);
});

test('6. Falha de rede/Worker no GET preserva localStorage e desenhos em memória', async () => {
  const key = 'estudebitcoin:markers:BTCUSDT';
  const existing = [
    { id: 'hline_saved', type: 'hline', price: 91234.5, color: '#2962ff' },
    { id: 'ray_saved', type: 'ray', t1: 1735689600000, p1: 90000, t2: 1735776000000, p2: 93000, color: '#2962ff' },
  ];

  const failureModes = [
    { name: 'HTTP 500', handler: async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }) },
    { name: 'HTTP 400', handler: async () => ({ ok: false, status: 400, json: async () => ({ error: 'bad' }) }) },
    { name: 'erro de rede', handler: async () => { throw new Error('network down'); } },
    { name: 'JSON inválido', handler: async () => ({ ok: true, json: async () => { throw new SyntaxError('bad json'); } }) },
    { name: 'schemaVersion inesperado', handler: async () => ({ ok: true, json: async () => ({ schemaVersion: 1, rev: 99, drawings: [] }) }) },
  ];

  for (const mode of failureModes) {
    const h = mountConversorV2({
      initialStorage: { [key]: JSON.stringify(existing) },
      onMarkersFetch: mode.handler,
    });
    await settle();
    await settle();

    assert.deepEqual(plain(h.api.getMarkerLines()), existing, `${mode.name}: memória preservada`);
    assert.deepEqual(plain(h.api.getVisualDrawings()), existing, `${mode.name}: visualChart preservado`);
    assert.deepEqual(JSON.parse(h.storage.get(key)), existing, `${mode.name}: localStorage preservado`);
  }
});

test('7. Coalescência de pushPublicMarkers: múltiplas edições em voo viram 1 POST final e falha do 1º POST não impede o queuedSnapshot', async () => {
  const kv = createMemoryKV();
  const env = { PUBLIC_MARKERS: kv };
  const key = 'estudebitcoin:markers:BTCUSDT';

  // Cenário A: 4 edições enquanto o 1º POST está em voo -> apenas 2 POSTs totais (1º + último snapshot)
  const sentPricesA = [];
  let releaseFirstA;
  let firstPostA = true;
  const a = mountConversorV2({
    kv,
    onMarkersFetch: async (u, options) => {
      if (options.method === 'POST') {
        const parsed = JSON.parse(options.body);
        sentPricesA.push(parsed.drawings.map(d => d.price));
        if (firstPostA) {
          firstPostA = false;
          await new Promise(resolve => { releaseFirstA = resolve; });
        }
      }
      return worker.fetch(new Request(u.href, options), env);
    },
  });
  await settle();
  await settle();

  const p1 = a.api.pushPublicMarkers(key, [{ id: 'h1', type: 'hline', price: 100, color: '#2962ff' }]);
  a.api.pushPublicMarkers(key, [{ id: 'h2', type: 'hline', price: 200, color: '#2962ff' }]);
  a.api.pushPublicMarkers(key, [{ id: 'h3', type: 'hline', price: 300, color: '#2962ff' }]);
  a.api.pushPublicMarkers(key, [{ id: 'h4', type: 'hline', price: 400, color: '#2962ff' }]);
  a.api.pushPublicMarkers(key, [{ id: 'h5', type: 'hline', price: 500, color: '#2962ff' }]);
  assert.deepEqual(sentPricesA, [[100]], 'apenas o 1º POST foi disparado enquanto em voo');
  releaseFirstA();
  await p1;
  assert.deepEqual(sentPricesA, [[100], [500]], 'edições intermediárias foram coalescidas para o snapshot mais recente');

  // Cenário B: falha do 1º POST (erro de rede e HTTP 500) não impede envio do queuedSnapshot e libera pendingWrites
  for (const failMode of ['network', 'http500']) {
    const kvB = createMemoryKV();
    const envB = { PUBLIC_MARKERS: kvB };
    const sentPricesB = [];
    let releaseFirstB;
    let firstPostB = true;
    const b = mountConversorV2({
      kv: kvB,
      onMarkersFetch: async (u, options) => {
        if (options.method === 'POST') {
          const parsed = JSON.parse(options.body);
          sentPricesB.push(parsed.drawings.map(d => d.price));
          if (firstPostB) {
            firstPostB = false;
            await new Promise(resolve => { releaseFirstB = resolve; });
            if (failMode === 'network') throw new Error('network down');
            return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
          }
        }
        return worker.fetch(new Request(u.href, options), envB);
      },
    });
    await settle();
    await settle();

    const pFail = b.api.pushPublicMarkers(key, [{ id: 'h1', type: 'hline', price: 111, color: '#2962ff' }]);
    b.api.pushPublicMarkers(key, [{ id: 'h2', type: 'hline', price: 222, color: '#2962ff' }]);
    b.api.pushPublicMarkers(key, [{ id: 'h3', type: 'hline', price: 333, color: '#2962ff' }]);
    releaseFirstB();
    await pFail;

    assert.deepEqual(sentPricesB, [[111], [333]], `${failMode}: queuedSnapshot mais recente foi enviado após falha do 1º POST`);
    const storedB = await callWorker(envB, 'GET', key);
    assert.equal(storedB.data.rev, 1, `${failMode}: rev gravado no KV`);
    assert.deepEqual(storedB.data.drawings.map(d => d.price), [333], `${failMode}: KV contém o último snapshot`);

    // Prova que pendingWrites voltou a 0: um GET seguinte com rev maior (rev: 2) é aplicado normalmente
    await callWorker(envB, 'POST', key, {
      schemaVersion: 2,
      drawings: [{ id: 'h_cloud', type: 'hline', price: 444, color: '#2962ff' }],
    });
    await b.api.pullPublicMarkers();
    assert.deepEqual(plain(b.api.getMarkerLines()).map(d => d.price), [444], `${failMode}: pendingWrites voltou a 0 e GET posterior foi aplicado`);
  }
});
