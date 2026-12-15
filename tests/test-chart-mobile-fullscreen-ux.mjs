import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const chartViewSrc = readFileSync(new URL('../assets/js/chart/converter-chart-view.js', import.meta.url), 'utf8');
const conversorSrc = readFileSync(new URL('../assets/js/conversor.js', import.meta.url), 'utf8');

function createMockElement(tag = 'div', id = '') {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    value: '',
    textContent: '',
    innerHTML: '',
    title: '',
    dataset: {},
    style: {},
    clientWidth: 800,
    clientHeight: 420,
    width: 800,
    height: 420,
    children: [],
    classList: {
      add(...names) { names.forEach(n => classes.add(n)); },
      remove(...names) { names.forEach(n => classes.delete(n)); },
      toggle(name, force) {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
      contains(name) { return classes.has(name); }
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(evt) {
      const e = evt || {};
      e.target = e.target || el;
      e.preventDefault = e.preventDefault || (() => {});
      e.stopPropagation = e.stopPropagation || (() => {});
      for (const fn of (listeners.get(e.type) || []).slice()) fn(e);
      return true;
    },
    click() { el.dispatchEvent({ type: 'click' }); },
    focus() {},
    contains(target) { return target === el || el.children.some(c => c.contains?.(target)); },
    appendChild(child) { el.children.push(child); return child; },
    insertBefore(child) { el.children.push(child); return child; },
    insertAdjacentElement(_pos, child) { el.children.push(child); return child; },
    remove() {},
    setPointerCapture() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: el.clientWidth, height: el.clientHeight }; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getContext() {
      return {
        setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
        stroke() {}, fillRect() {}, fillText() {}, arc() {}, fill() {}, save() {},
        restore() {}, rect() {}, clip() {}, setLineDash() {},
        measureText: t => ({ width: String(t).length * 7 })
      };
    }
  };
  return el;
}

test('HTML e CSS atendem todos os requisitos estruturais e visuais da auditoria', () => {
  assert.match(html, /<meta\s+name="viewport"\s+content="width=device-width,\s*initial-scale=1\.0,\s*viewport-fit=cover"\s*\/>/);
  assert.match(html, /padding:\s*max\(4px,\s*env\(safe-area-inset-top\)\)\s+env\(safe-area-inset-right\)\s+max\(6px,\s*env\(safe-area-inset-bottom\)\)\s+env\(safe-area-inset-left\)/);
  assert.match(html, /\.container\s*\{[^}]*env\(safe-area-inset-left\)[^}]*\}/);
  assert.match(html, /\.container\s*\{[^}]*env\(safe-area-inset-right\)[^}]*\}/);
  assert.match(html, /\.dash-header\s*\{[^}]*padding-top:\s*env\(safe-area-inset-top\)/);
  assert.match(html, /\.preev__mfs-search-input\s*\{[^}]*font:\s*500\s+16px\//);

  // Sino removido totalmente da tela/barra do gráfico e do menu Ajustes
  assert.doesNotMatch(html, /preev-mfs-alerts/);
  assert.doesNotMatch(conversorSrc, /preev-mfs-alerts/);

  // Lixeira removida da barra superior
  assert.doesNotMatch(html, /preev-mfs-delete/);
  assert.doesNotMatch(conversorSrc, /preev-mfs-delete/);

  // Pílula "Outros ativos" e "Janela visível" removidas completamente; percentual com +30% (1.3em)
  assert.doesNotMatch(html, /preev-fs-others|Outros ativos/i);
  assert.doesNotMatch(conversorSrc, /preev-fs-others|fsOthersBtn/);
  assert.doesNotMatch(html, /Janela visível/i);
  assert.match(html, /<button id="preev-fs-hero"[^>]*aria-expanded="false"/);
  assert.match(html, /id="preev-v2-label"[^>]*>Topo-Fundo:</);
  assert.match(html, /\.preev__v2-topofundo-pct\s*\{[^}]*font-size:\s*1\.3em/);

  // Lupa mantida como ícone (sem texto "Buscar")
  const searchBtnMatch = html.match(/<button id="preev-mfs-search"[\s\S]*?<\/button>/);
  assert.ok(searchBtnMatch, 'botão de busca presente');
  assert.match(searchBtnMatch[0], /<svg/);
  assert.doesNotMatch(searchBtnMatch[0], />Buscar</i);

  // Engrenagem substituindo ⋮ e abrindo Ajustes com Tema, Escala, S/R e RSI (sem Sair no dropdown)
  const moreBtnMatch = html.match(/<button id="preev-mfs-more"[\s\S]*?<\/button>/);
  assert.ok(moreBtnMatch, 'botão de ajustes presente');
  assert.match(moreBtnMatch[0], /<svg/);
  assert.doesNotMatch(moreBtnMatch[0], /&#8942;|⋮/);

  const menuMatch = html.match(/<div id="preev-mfs-menu"[\s\S]*?<\/div>\s*<\/div>\s*<button id="preev-mfs-exit"/);
  assert.ok(menuMatch, 'popover Ajustes seguido do botão X direto fora do dropdown');
  assert.match(menuMatch[0], /data-mfs-theme="light"/);
  assert.match(menuMatch[0], /data-mfs-theme="dark"/);
  assert.match(menuMatch[0], /data-mfs-scale="auto"/);
  assert.match(menuMatch[0], /data-mfs-scale="manual"/);
  assert.match(menuMatch[0], /id="preev-mfs-sr"/);
  assert.match(menuMatch[0], /id="preev-mfs-rsi"/);
  assert.doesNotMatch(menuMatch[0], /Sair/);

  // Pílula flutuante na base do gráfico, acima do eixo X e acima do painel de RSI quando ligado
  assert.match(html, /id="preev-draw-selection-pill"/);
  assert.match(html, /\.preev__draw-pill\s*\{[^}]*bottom:\s*38px/);
  assert.match(html, /\.has-fs-rsi\s+\.preev__draw-pill\s*\{[^}]*bottom:\s*calc\(25%\s*\+\s*38px\)/);
  assert.match(html, /\[data-fs-mode="pseudo"\]\.has-fs-rsi\s+\.preev__draw-pill\s*\{[^}]*bottom:\s*calc\(20%\s*\+\s*38px\)/);

  // Variação 24h simples abaixo do H/L e setas inferiores ◀ ▶ somente no fullscreen mobile (data-fs-mode="pseudo")
  assert.match(html, /id="preev-mfs-change24h"/);
  assert.match(html, /\.preev__mfs-change24h\s*\{\s*display:\s*none;\s*\}/);
  assert.match(html, /\[data-fs-mode="pseudo"\]\s+\.preev__mfs-change24h/);
  assert.match(html, /id="preev-mfs-prev"/);
  assert.match(html, /id="preev-mfs-next"/);
  assert.match(html, /\.preev__mfs-asset-nav\s*\{\s*display:\s*none;\s*\}/);
  assert.match(html, /\[data-fs-mode="pseudo"\]\s+\.preev__mfs-asset-nav\s*\{[^}]*bottom:\s*0;[^}]*z-index:\s*25;/);

  // Estado unificado data-fs-mode="off|pseudo|native" e separação desktop/mobile
  assert.match(html, /class="preev__container"\s+data-fs-mode="off"/);
  assert.match(html, /#conversor \.preev__container:is\(:fullscreen,\s*:-webkit-full-screen,\s*\[data-fs-mode="native"\]\)/);
  assert.match(html, /#conversor \.preev__container\[data-fs-mode="pseudo"\]/);
  assert.doesNotMatch(html, /is-mobile-chart-fs/);

  // Setas ‹ › no rodapé somente em tela cheia, ao lado de Fundo-Topo/Topo-Fundo
  assert.match(html, /<div class="preev__footer-fs-nav"[^>]*>[\s\S]*?<button id="preev-fs-footer-prev"[^>]*aria-label="Ativo anterior"[^>]*title="Ativo anterior"[^>]*>&#8249;<\/button>[\s\S]*?<button id="preev-fs-footer-next"[^>]*aria-label="Próximo ativo"[^>]*title="Próximo ativo"[^>]*>&#8250;<\/button>/);
  assert.match(html, /\.preev__footer-fs-nav\s*\{\s*display:\s*none;[^}]*margin-left:\s*16px;/);
  assert.match(html, /\.preev__container:is\([^)]*\[data-fs-mode="pseudo"\]\)\s+\.preev__footer-fs-nav\s*\{\s*display:\s*inline-flex;/);
  assert.match(html, /\.preev__container:is\([^)]*\[data-fs-mode="native"\]\)\s+\.preev__footer-content--visual\s*\{[^}]*font-variant-numeric:\s*tabular-nums;[^}]*white-space:\s*nowrap;[^}]*justify-content:\s*center;[^}]*width:\s*420px;[^}]*flex:\s*0 0 420px;/);
  assert.match(html, /\.preev__container:is\([^)]*\[data-fs-mode="native"\]\)\s+\.preev__tf-btn\s*\{[^}]*font-size:\s*14\.4px;/);
  assert.match(html, /\.preev__container\[data-fs-mode="pseudo"\]\s+\.preev__footer-content--visual\s*\{[^}]*flex-wrap:\s*wrap;[^}]*width:\s*auto;[^}]*max-width:\s*100%;[^}]*font-size:\s*120%;/);
  assert.match(html, /\.preev__fs-footer-btn\s*\{[^}]*min-width:\s*54px;/);
  assert.match(html, /@media \(max-width:\s*768px\)\s*\{[\s\S]*?\.preev__fs-footer-btn\s*\{\s*min-width:\s*44px;\s*\}/);
  assert.match(html, /assets\/js\/conversor\.js\?v=42/);
  assert.match(conversorSrc, /getElementById\('preev-fs-footer-prev'\)/);
  assert.match(conversorSrc, /getElementById\('preev-fs-footer-next'\)/);

  // Regra de paisagem NÃO ativa mfs-header fora do fullscreen
  const landscapeBlocks = html.match(/@media\s*\(orientation:\s*landscape\)[\s\S]*?\}\s*\}/g) || [];
  assert.ok(landscapeBlocks.length >= 1);
  for (const block of landscapeBlocks) {
    assert.doesNotMatch(block, /:not\(\.is-mobile-chart-fs\)/);
    assert.doesNotMatch(block, /\.preev__mfs-header\s*\{\s*display:\s*flex/);
  }
});

test('ConverterChartView dispara onScaleChange ao voltar para Auto e suporta clearDrawingSelection com tipo do desenho', () => {
  const sandbox = {
    globalThis: {},
    ResizeObserver: class { observe() {} disconnect() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '#888' }),
    requestAnimationFrame: fn => { fn(); return 1; },
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false }),
    setTimeout,
    clearTimeout,
    devicePixelRatio: 1
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(chartViewSrc, sandbox);

  const canvas = createMockElement('canvas');
  const ohlc = createMockElement('output');
  const status = createMockElement('span');
  const scaleSelect = createMockElement('select');
  scaleSelect.value = 'auto';
  const nowBtn = createMockElement('button');

  const panel = createMockElement('div');
  panel.querySelector = sel => ({
    'canvas': canvas,
    '[data-ohlc]': ohlc,
    '[data-status]': status,
    '[data-scale]': scaleSelect,
    '[data-now]': nowBtn
  }[sel] || null);

  const scaleEvents = [];
  const selectionEvents = [];
  const candles = Array.from({ length: 20 }, (_, i) => ({
    time: 1700000000000 + i * 86400000,
    open: 100 + i,
    high: 105 + i,
    low: 95 + i,
    close: 102 + i
  }));

  const chart = sandbox.ConverterChartView.mount(panel, {
    kind: 'crypto',
    candles,
    currency: 'USDT',
    onScaleChange(val) { scaleEvents.push(val); },
    onDrawingSelectionChange(id, item) { selectionEvents.push({ id, type: item?.type || null }); }
  });

  // Alterna para manual via select
  scaleSelect.value = 'manual';
  scaleSelect.dispatchEvent({ type: 'change' });
  assert.deepEqual(scaleEvents, ['manual']);

  // Reset no update volta para auto e dispara onScaleChange('auto')
  chart.update({ candles, mode: 'candles', currency: 'USDT' }, true);
  assert.equal(scaleSelect.value, 'auto');
  assert.deepEqual(scaleEvents, ['manual', 'auto']);

  // Cria hline via 1 clique
  chart.setDrawMode('hline');
  canvas.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 200, clientY: 150, pointerId: 1, pointerType: 'touch' });
  const lastSel = selectionEvents.at(-1);
  assert.ok(lastSel?.id, 'hline selecionada ao criar');
  assert.equal(lastSel.type, 'hline');
  assert.equal(chart.getDrawings().length, 1);

  // Desseleciona sem apagar (botão X da pílula)
  assert.equal(chart.clearDrawingSelection(), true);
  assert.equal(selectionEvents.at(-1).id, null);
  assert.equal(chart.getDrawings().length, 1, 'desenho preservado ao desselecionar');

  // Re-seleciona e apaga
  const hlineY = 150;
  canvas.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 200, clientY: hlineY, pointerId: 2, pointerType: 'touch' });
  canvas.dispatchEvent({ type: 'pointerup', button: 0, clientX: 200, clientY: hlineY, pointerId: 2, pointerType: 'touch' });
  assert.equal(selectionEvents.at(-1).type, 'hline');
  assert.equal(chart.deleteSelectedDrawing(), true);
  assert.equal(chart.getDrawings().length, 0);
  assert.equal(selectionEvents.at(-1).id, null);
});

test('conversor.js: data-fs-mode, pushState/popstate, Ajustes (Tema/Escala/S-R/RSI) e pílula de desenho na base', () => {
  const byId = new Map();
  const make = (tag, id) => {
    const el = createMockElement(tag, id);
    if (id) byId.set(id, el);
    return el;
  };

  const container = make('div', '');
  container.classList.add('preev__container');
  const chartWrap = make('div', '');
  chartWrap.classList.add('preev__chart-wrap');
  const canvas = make('canvas', 'preev-canvas');
  const ohlc = make('output', '');
  const status = make('span', '');
  const scaleSelect = make('select', '');
  scaleSelect.value = 'auto';
  const nowBtn = make('button', '');
  const fsBtn = make('button', '');
  const tools = make('div', '');
  const footer = make('div', '');
  const titleEl = make('h2', '');
  const liveBadge = make('span', '');

  const leftInput = make('input', 'preev-left-input'); leftInput.value = '1';
  const rightInput = make('input', 'preev-right-input');
  const leftSelect = make('select', 'preev-left-select'); leftSelect.value = 'BTC';
  const rightSelect = make('select', 'preev-right-select'); rightSelect.value = 'USD';
  make('span', 'preev-change');
  make('span', 'preev-high');
  make('span', 'preev-low');
  make('span', 'preev-v2-change');
  make('span', 'preev-v2-high');
  make('span', 'preev-v2-low');
  make('div', 'preev-v2-ticker');
  const themeToggle = make('button', 'preev-theme-toggle');
  const srToggle = make('button', 'preev-sr-toggle');
  srToggle.setAttribute('aria-pressed', 'false');
  const fsRsiToggle = make('button', 'preev-fs-rsi-toggle');
  make('div', 'preev-fs-picker');
  make('button', 'preev-fs-hero');
  make('span', 'preev-fs-icon');
  make('span', 'preev-fs-ticker');
  make('span', 'preev-fs-caret');
  make('span', 'preev-fs-price');
  make('span', 'preev-fs-change');
  const mfsChange24h = make('span', 'preev-mfs-change24h');
  make('button', 'preev-fs-prev');
  make('button', 'preev-fs-next');
  const fsFooterPrev = make('button', 'preev-fs-footer-prev');
  const fsFooterNext = make('button', 'preev-fs-footer-next');
  const mfsPrev = make('button', 'preev-mfs-prev');
  const mfsNext = make('button', 'preev-mfs-next');
  const fsPopover = make('div', 'preev-fs-popover'); fsPopover.hidden = true;
  make('div', 'preev-fs-grid');

  // MFS controls
  const mfsAsset = make('button', 'preev-mfs-asset');
  const mfsHline = make('button', 'preev-mfs-hline');
  const mfsRay = make('button', 'preev-mfs-ray');
  const mfsSearch = make('button', 'preev-mfs-search');
  const mfsNow = make('button', 'preev-mfs-now');
  const mfsMore = make('button', 'preev-mfs-more');
  const mfsMenu = make('div', 'preev-mfs-menu'); mfsMenu.hidden = true;
  const mfsExit = make('button', 'preev-mfs-exit'); mfsExit.hidden = true;
  const mfsPopover = make('div', 'preev-mfs-popover'); mfsPopover.hidden = true;
  make('input', 'preev-mfs-search-input');
  make('div', 'preev-mfs-grid');

  const themeLightBtn = make('button', ''); themeLightBtn.dataset.mfsTheme = 'light';
  const themeDarkBtn = make('button', ''); themeDarkBtn.dataset.mfsTheme = 'dark';
  const scaleAutoBtn = make('button', ''); scaleAutoBtn.dataset.mfsScale = 'auto';
  const scaleManualBtn = make('button', ''); scaleManualBtn.dataset.mfsScale = 'manual';
  const mfsSrBtn = make('button', 'preev-mfs-sr');
  const mfsSrVal = make('span', ''); mfsSrBtn.appendChild(mfsSrVal);
  mfsSrBtn.querySelector = s => (s === '[data-mfs-sr-val]' ? mfsSrVal : null);
  const mfsRsiBtn = make('button', 'preev-mfs-rsi');
  const mfsRsiVal = make('span', ''); mfsRsiBtn.appendChild(mfsRsiVal);
  mfsRsiBtn.querySelector = s => (s === '[data-mfs-rsi-val]' ? mfsRsiVal : null);

  // Floating drawing selection pill
  const drawPill = make('div', 'preev-draw-selection-pill'); drawPill.hidden = true;
  const drawPillLabel = make('span', 'preev-draw-selection-label');
  const drawPillDelete = make('button', 'preev-draw-selection-delete');
  const drawPillDismiss = make('button', 'preev-draw-selection-dismiss');

  chartWrap.querySelector = sel => ({
    'canvas': canvas,
    '[data-ohlc]': ohlc,
    '[data-status]': status,
    '[data-scale]': scaleSelect,
    '[data-now]': nowBtn,
    '[data-fullscreen]': fsBtn,
    '.preev__v2-tools': tools
  }[sel] || null);
  chartWrap.closest = sel => (sel === '.preev__container' ? container : null);

  const docListeners = new Map();
  const winListeners = new Map();
  const body = createMockElement('body');
  const storage = new Map();
  let historyState = null;
  let pushStateCalls = 0;
  let backCalls = 0;
  let rsiMountCount = 0;
  let rsiDestroyCount = 0;
  let srActive = false;

  const doc = {
    body,
    hidden: false,
    fullscreenElement: null,
    webkitFullscreenElement: null,
    getElementById: id => byId.get(id) || null,
    createElement: tag => createMockElement(tag),
    querySelector: sel => ({
      '.preev__title': titleEl,
      '.preev__chart-wrap': chartWrap,
      '.preev__container': container,
      '.preev__footer': footer,
      '.preev__live-badge': liveBadge
    }[sel] || null),
    querySelectorAll: sel => ({
      '[data-mfs-theme]': [themeLightBtn, themeDarkBtn],
      '[data-mfs-scale]': [scaleAutoBtn, scaleManualBtn],
      '[data-mfs-tf]': [],
      '[data-mfs-tab]': [],
      '.preev__tf-btn': [],
      '.preev__chart-type-btn[data-chart-type]': []
    }[sel] || []),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {}
  };

  let mountedChartOpts = null;
  let selectedId = null;
  let deletedCount = 0;
  let clearedSelectionCount = 0;

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    Event: class { constructor(type) { this.type = type; } },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    Intl,
    URLSearchParams,
    AbortController,
    document: doc,
    location: { search: '' },
    innerWidth: 390,
    devicePixelRatio: 1,
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k)
    },
    history: {
      get state() { return historyState; },
      pushState(s) { historyState = s; pushStateCalls++; },
      back() {
        backCalls++;
        historyState = null;
        for (const fn of winListeners.get('popstate') || []) fn({ type: 'popstate' });
      }
    },
    matchMedia: q => ({
      matches: q.includes('pointer: coarse'),
      addEventListener() {}
    }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener() {},
    dispatchEvent() {},
    requestAnimationFrame: fn => { fn(); return 1; },
    cancelAnimationFrame() {},
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    fetch: () => Promise.resolve({ ok: false, json: async () => ({}) }),
    WebSocket: class { close() {} },
    DynamicSR: {
      isActive: () => srActive,
      toggle: () => { srActive = !srActive; return null; },
      deactivate: () => { srActive = false; },
      getLevels: () => null,
      draw() {}
    },
    FullscreenRsiPane: {
      mount() {
        rsiMountCount++;
        return {
          setCandles() {},
          setLogicalRange() {},
          setExternalCrosshair() {},
          setAxisWidth() {},
          resize() {},
          draw() {},
          destroy() { rsiDestroyCount++; }
        };
      }
    },
    ConverterChartView: {
      formatPrice: p => String(p),
      mount(_panel, opts) {
        mountedChartOpts = opts;
        return {
          update() {},
          draw() {},
          resize() {},
          getCandles: () => [],
          getLogicalRange: () => ({ start: 0, count: 40, slots: 40, candlesLen: 0 }),
          setDrawings() {},
          getDrawings: () => [],
          setDrawMode() {},
          getDrawMode: () => null,
          getSelectedDrawingId: () => selectedId,
          deleteSelectedDrawing() {
            if (!selectedId) return false;
            deletedCount++;
            selectedId = null;
            opts.onDrawingSelectionChange?.(null, null);
            return true;
          },
          clearDrawingSelection() {
            if (!selectedId) return false;
            clearedSelectionCount++;
            selectedId = null;
            opts.onDrawingSelectionChange?.(null, null);
            return true;
          },
          clearDrawings() {}
        };
      }
    }
  };
  let currentSym = 'BTC';
  const loadedAssets = [];
  sandbox.EstudeBitcoin = {
    getTickerCatalog: () => ({
      activeTab: 'crypto',
      categories: {
        crypto: [
          { category: 'crypto', kind: 'crypto', symbol: 'BTC', pair: 'BTCUSDT', ticker: 'BTC', label: 'Bitcoin', price: 89420.5, currency: 'USD', changePct: 3.02 },
          { category: 'crypto', kind: 'crypto', symbol: 'ETH', pair: 'ETHUSDT', ticker: 'ETH', label: 'Ethereum', price: 3120.4, currency: 'USD', changePct: -4.0 },
          { category: 'crypto', kind: 'crypto', symbol: 'SOL', pair: 'SOLUSDT', ticker: 'SOL', label: 'Solana', price: 185.75, currency: 'USD', changePct: 0 }
        ],
        stocks: [],
        b3: []
      }
    }),
    loadAssetInConversor(symbol, kind, label) {
      currentSym = symbol;
      loadedAssets.push(symbol);
      for (const fn of winListeners.get('estudebitcoin:load-asset') || []) {
        fn({ detail: { kind, symbol, pair: symbol + 'USDT', label } });
      }
      return true;
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(conversorSrc, sandbox);
  for (const fn of docListeners.get('DOMContentLoaded') || []) fn();

  // 1. Estado inicial fora do fullscreen
  assert.equal(container.dataset.fsMode, 'off');
  assert.equal(mfsExit.hidden, true, 'botão X oculto fora do fullscreen');
  assert.equal(drawPill.hidden, true, 'pílula de desenho oculta sem seleção');
  assert.equal(mfsChange24h.textContent, '+3,02%');
  assert.equal(mfsChange24h.className, 'preev__mfs-change24h up');

  // 2. Entrar em pseudo-fullscreen mobile -> data-fs-mode="pseudo", botão X visível, pushState feito
  fsBtn.click();
  assert.equal(container.dataset.fsMode, 'pseudo');
  assert.equal(mfsExit.hidden, false, 'botão X visível em tela cheia real');
  assert.equal(pushStateCalls, 1);
  assert.equal(historyState?.preevChartFs, true);

  // 2b. Setas inferiores ◀ ▶ navegam com loop e param propagação; % 24h acompanha imediatamente sem API extra
  let pointerStopped = false;
  mfsNext.dispatchEvent({ type: 'pointerdown', stopPropagation() { pointerStopped = true; } });
  assert.equal(pointerStopped, true, 'pointerdown nas setas não vaza para o canvas');

  mfsNext.click(); // BTC -> ETH (-4,00%)
  assert.equal(currentSym, 'ETH');
  assert.equal(mfsChange24h.textContent, '-4,00%');
  assert.equal(mfsChange24h.className, 'preev__mfs-change24h down');

  mfsNext.click(); // ETH -> SOL (0,00% neutro)
  assert.equal(currentSym, 'SOL');
  assert.equal(mfsChange24h.textContent, '0,00%');
  assert.equal(mfsChange24h.className, 'preev__mfs-change24h');

  mfsNext.click(); // SOL -> loop para BTC (+3,02%)
  assert.equal(currentSym, 'BTC');
  assert.equal(mfsChange24h.textContent, '+3,02%');

  mfsPrev.click(); // BTC -> loop reverso para SOL
  assert.equal(currentSym, 'SOL');

  // Setas do rodapé (somente tela cheia) usam a mesma navegação e não abrem a grade
  const loadedBeforeFooterNav = loadedAssets.length;
  fsFooterNext.click(); // SOL -> loop para BTC
  assert.equal(currentSym, 'BTC');
  assert.equal(loadedAssets.length, loadedBeforeFooterNav + 1);
  fsFooterPrev.click(); // BTC -> loop reverso para SOL
  assert.equal(currentSym, 'SOL');

  // Tick ao vivo atualiza imediatamente o % abaixo do H/L
  for (const fn of winListeners.get('estudebitcoin:ticker-price') || []) {
    fn({ detail: { symbol: 'SOL', price: 190, changePct: 2.35 } });
  }
  assert.equal(mfsChange24h.textContent, '+2,35%');
  assert.equal(mfsChange24h.className, 'preev__mfs-change24h up');

  // Ativo sem variação 24h disponível exibe '--'
  for (const fn of winListeners.get('estudebitcoin:load-asset') || []) {
    fn({ detail: { kind: 'stock', symbol: 'UNKN', pair: null, label: 'Desconhecido' } });
  }
  assert.equal(mfsChange24h.textContent, '--');
  assert.equal(mfsChange24h.className, 'preev__mfs-change24h');

  // 3. Popover Ajustes: alternar Tema, Escala, RSI e sincronizar retorno de Escala para Auto
  mfsMore.click();
  assert.equal(mfsMenu.hidden, false);

  themeLightBtn.click();
  assert.equal(chartWrap.dataset.chartTheme, 'light');
  assert.equal(themeLightBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(themeDarkBtn.getAttribute('aria-pressed'), 'false');

  scaleManualBtn.click();
  assert.equal(scaleSelect.value, 'manual');
  assert.equal(scaleManualBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(scaleAutoBtn.getAttribute('aria-pressed'), 'false');

  // Simula gráfico voltando para Auto (ex: troca de ativo/TF)
  scaleSelect.value = 'auto';
  mountedChartOpts.onScaleChange('auto');
  assert.equal(scaleAutoBtn.getAttribute('aria-pressed'), 'true', 'Escala sincroniza de volta para Auto');
  assert.equal(scaleManualBtn.getAttribute('aria-pressed'), 'false');

  // RSI toggle no mobile (inicia Off no mobile, liga e desliga via Ajustes)
  assert.equal(mfsRsiBtn.getAttribute('aria-checked'), 'false');
  assert.equal(mfsRsiVal.textContent, 'Off');
  mfsRsiBtn.click();
  assert.equal(mfsRsiBtn.getAttribute('aria-checked'), 'true');
  assert.equal(mfsRsiVal.textContent, 'On');
  assert.equal(rsiMountCount, 1);
  mfsRsiBtn.click();
  assert.equal(mfsRsiBtn.getAttribute('aria-checked'), 'false');
  assert.equal(mfsRsiVal.textContent, 'Off');
  assert.equal(rsiDestroyCount, 1);

  // 4. Pílula flutuante de desenho selecionado (Linha H e Raio) + desselecionar sem apagar + apagar
  selectedId = 'hline_1';
  mountedChartOpts.onDrawingSelectionChange('hline_1', { id: 'hline_1', type: 'hline', price: 50000 });
  assert.equal(drawPill.hidden, false);
  assert.equal(drawPillLabel.textContent, 'Linha H selecionada');

  drawPillDismiss.click();
  assert.equal(clearedSelectionCount, 1);
  assert.equal(deletedCount, 0);
  assert.equal(drawPill.hidden, true);

  selectedId = 'ray_1';
  mountedChartOpts.onDrawingSelectionChange('ray_1', { id: 'ray_1', type: 'ray' });
  assert.equal(drawPill.hidden, false);
  assert.equal(drawPillLabel.textContent, 'Raio selecionado');

  drawPillDelete.click();
  assert.equal(deletedCount, 1);
  assert.equal(drawPill.hidden, true);

  // 5. Botão Voltar do Android (popstate) sai do pseudo-fullscreen sem chamar history.back()
  for (const fn of winListeners.get('popstate') || []) fn({ type: 'popstate' });
  assert.equal(container.dataset.fsMode, 'off');
  assert.equal(mfsExit.hidden, true);
  assert.equal(backCalls, 0);

  // 6. Re-entra e sai pelo botão X direto -> limpa history via back()
  fsBtn.click();
  assert.equal(container.dataset.fsMode, 'pseudo');
  assert.equal(pushStateCalls, 2);
  mfsExit.click();
  assert.equal(container.dataset.fsMode, 'off');
  assert.equal(mfsExit.hidden, true);
  assert.equal(backCalls, 1);
});

test('Mobile portrait, fullscreen RSI=Off e Topo-Fundo: isolamento CSS mobile + ResizeObserver + retry rAF', () => {
  // Bug 1 & Bug 2 (CSS mobile <= 768px): .preev__chart-wrap NÃO recebe align-items: center, e .preev__v2-stage estica 100%
  assert.doesNotMatch(
    html,
    /#conversor \.preev__chart-wrap,\s*#conversor \.preev__footer\s*\{\s*order:\s*2;\s*flex-direction:\s*column;\s*align-items:\s*center;/
  );
  assert.match(
    html,
    /#conversor \.preev__chart-wrap\s*\{\s*order:\s*2;\s*width:\s*100%;\s*min-width:\s*0;\s*align-items:\s*stretch;\s*justify-content:\s*flex-start;\s*\}/
  );
  assert.match(
    html,
    /#conversor \.preev__chart-wrap--v2 \.preev__v2-stage\s*\{\s*width:\s*100%;\s*min-width:\s*0;\s*align-self:\s*stretch;\s*\}/
  );

  // Bug 2 (CSS fullscreen mobile pseudo): stretch horizontal independente de .has-fs-rsi (RSI On ou Off)
  assert.match(
    html,
    /#conversor \.preev__container\[data-fs-mode="pseudo"\] \.preev__chart-wrap--v2\s*\{[^}]*width:\s*100%\s*!important;[^}]*align-items:\s*stretch\s*!important;/
  );
  assert.match(
    html,
    /#conversor \.preev__container\[data-fs-mode="pseudo"\] \.preev__v2-stage\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0;[^}]*align-self:\s*stretch;/
  );
  assert.match(
    html,
    /#conversor \.preev__container\[data-fs-mode="pseudo"\] \.preev__v2-stage > canvas\s*\{[^}]*width:\s*100%\s*!important;[^}]*flex:\s*1 1 0;/
  );

  // Bug 3 (Topo-Fundo visível na Tela Cheia mobile sem timeframes duplicados)
  assert.match(
    html,
    /#conversor \.preev__container\[data-fs-mode="pseudo"\] \.preev__footer \.preev__tf-group/
  );
  assert.match(
    html,
    /#conversor \.preev__container\[data-fs-mode="pseudo"\] \.preev__footer\s*\{[^}]*display:\s*flex\s*!important;/
  );
  assert.match(
    html,
    /#conversor \.preev__container\[data-fs-mode="pseudo"\] \.preev__footer-content--visual\s*\{[^}]*display:\s*inline-flex\s*!important;/
  );

  // Bug 1 (JS): quando o canvas nasce com clientWidth === 0 no portrait, ResizeObserver observa stage/panel + rAF desenha assim que ganha dimensão
  const observedTargets = [];
  let resizeCallback = null;
  const rafQueue = [];
  let drawCalls = 0;

  const sandbox = {
    globalThis: {},
    ResizeObserver: class {
      constructor(cb) { resizeCallback = cb; }
      observe(target) { observedTargets.push(target); }
      disconnect() {}
    },
    getComputedStyle: () => ({ getPropertyValue: () => '#888' }),
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: true }),
    setTimeout,
    clearTimeout,
    devicePixelRatio: 2
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(chartViewSrc, sandbox);

  const canvas = createMockElement('canvas');
  canvas.clientWidth = 0;
  canvas.clientHeight = 0;
  const origGetContext = canvas.getContext.bind(canvas);
  canvas.getContext = () => {
    const ctx = origGetContext();
    return {
      ...ctx,
      fillRect(...args) { drawCalls++; return ctx.fillRect(...args); }
    };
  };
  const stage = createMockElement('div');
  const ohlc = createMockElement('output');
  const status = createMockElement('span');
  const scaleSelect = createMockElement('select');
  scaleSelect.value = 'auto';
  const nowBtn = createMockElement('button');
  const panel = createMockElement('div');
  panel.querySelector = sel => ({
    'canvas': canvas,
    '.preev__v2-stage': stage,
    '[data-ohlc]': ohlc,
    '[data-status]': status,
    '[data-scale]': scaleSelect,
    '[data-now]': nowBtn
  }[sel] || null);

  const candles = Array.from({ length: 20 }, (_, i) => ({
    time: 1700000000000 + i * 86400000,
    open: 100 + i,
    high: 105 + i,
    low: 95 + i,
    close: 102 + i
  }));

  const statsEvents = [];
  const chart = sandbox.ConverterChartView.mount(panel, {
    kind: 'crypto',
    candles,
    currency: 'USDT',
    onWindowStats(stats) { statsEvents.push(stats); }
  });

  assert.ok(observedTargets.includes(canvas), 'ResizeObserver observa o canvas');
  assert.ok(observedTargets.includes(stage), 'ResizeObserver observa o contêiner .preev__v2-stage');
  assert.ok(observedTargets.includes(panel), 'ResizeObserver observa o panel do gráfico');
  assert.equal(drawCalls, 0, 'não desenha enquanto clientWidth === 0');
  assert.ok(rafQueue.length > 0, 'agenda retry via requestAnimationFrame quando dimensões iniciais são zero');

  // Simula layout finalizando no portrait (360x200) -> próximo frame desenha imediatamente e publica Topo-Fundo
  canvas.clientWidth = 360;
  canvas.clientHeight = 200;
  const pending = rafQueue.shift();
  pending();

  assert.ok(drawCalls > 0, 'desenha candles imediatamente assim que clientWidth/clientHeight ficam válidos');
  assert.equal(canvas.width, 720, 'canvas.width atualizado com devicePixelRatio');
  assert.equal(canvas.height, 400, 'canvas.height atualizado com devicePixelRatio');
  assert.ok(statsEvents.length >= 1 && Number.isFinite(statsEvents.at(-1)?.high), 'Topo-Fundo publicado no primeiro desenho válido');

  // Simula redimensionamento via ResizeObserver (ex: sair/entrar RSI)
  const beforeResizeDraws = drawCalls;
  canvas.clientWidth = 390;
  canvas.clientHeight = 640;
  resizeCallback();
  while (rafQueue.length) rafQueue.shift()();
  assert.ok(drawCalls > beforeResizeDraws, 'ResizeObserver redesenha via rAF quando o contêiner muda de tamanho');
  assert.equal(canvas.width, 780);
  assert.equal(canvas.height, 1280);

  chart.destroy();
});
