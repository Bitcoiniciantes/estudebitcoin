import test from 'node:test';
import assert from 'node:assert/strict';
import chart from '../assets/js/chart/converter-chart-view.js';

const { Viewport } = chart;
const candle = time => ({ time, open: time + 5, high: time + 10, low: time + 1, close: time + 6 });
const series = Array.from({ length: 350 }, (_, i) => candle(i));

test('F2 mantém duas casas e preserva precisão de preços pequenos', () => {
  assert.equal(chart.formatPrice(1234.5, 'USD'), '1.234,50');
  assert.equal(chart.formatPrice(.00000123, 'USDT'), '0,00000123');
  assert.equal(chart.formatPrice(.00002, 'BTC'), '0,00002');
  assert.equal(chart.formatPrice(.12345, 'USD', .0001), '0,12345');
});

test('F2 encaixa histórico anterior sem mover a janela ancorada', () => {
  const v = new Viewport('crypto', 390, series.slice(290));
  v.pan(7);
  const before = v.visible.map(c => c.time);
  v.replace(series);
  assert.deepEqual(v.visible.map(c => c.time), before);
  assert.equal(v.candles.length, 300);
});

test('limites e janela inicial variam pela largura efetiva do plot', () => {
  for (const [kind, limit] of [['crypto', 300], ['stock', 130]]) {
    for (const [width, count] of [[599, 40], [600, 80]]) {
      const v = new Viewport(kind, width, series);
      assert.equal(v.visible.length, count);
      assert.equal(v.candles.length, limit);
      assert.equal(v.visible.at(-1).time, 349);
    }
  }
  assert.equal(series.length, 350);
});

test('arraste limita os extremos, zoom ancora no cursor e Agora volta ao presente', () => {
  const v = new Viewport('crypto', 700, series);
  v.pan(90);
  v.zoom(40, 110, .25);
  assert.equal(v.start, 100);
  assert.equal(v.visible[10].time, 160);
  v.pan(-10);
  assert.equal(v.start, 0);
  v.zoom(1, 0, 0);
  assert.equal(v.count, 8);
  v.now();
  assert.equal(v.visible.at(-1).time, 349);
});

test('novos candles mantêm a janela por timestamps após descarte do buffer', () => {
  const v = new Viewport('stock', 450, series);
  v.pan(27);
  const previous = v.visible.map(c => c.time);
  for (const i of [350, 351, 352]) v.append(candle(i));
  v.append({ ...candle(352), close: 360 });
  v.append(candle(351));
  assert.equal(v.candles.length, 130);
  assert.deepEqual(v.visible.map(c => c.time), previous);
  assert.equal(v.follow, false);
  v.now();
  assert.equal(v.visible.at(-1).close, 360);
  v.append(candle(353));
  assert.equal(v.visible.at(-1).time, 353);
});

test('arraste passa do último candle e Agora remove a margem extra', () => {
  const v = new Viewport('crypto', 390, series);
  v.pan(v.lastStart + 10);
  assert.equal(v.slots, 40);
  assert.equal(v.visible.length, 30);
  assert.equal(v.visible.at(-1).time, 349);
  v.append(candle(350));
  v.replace(series.slice(1).concat(candle(350)));
  assert.equal(v.start - v.lastStart, 10);
  assert.equal(v.visible.at(-1).time, 350);
  v.pan(v.lastStart + 500);
  assert.ok(v.visible.length > 0, 'a margem não permite perder todos os candles');
  v.now();
  assert.equal(v.visible.length, 40);
});

test('descarte na borda antiga move apenas o mínimo e respeita o modo histórico', () => {
  const v = new Viewport('stock', 450, series);
  v.pan(0);
  v.append(candle(350));
  assert.equal(v.start, 0);
  assert.equal(v.visible[0].time, 221);
  assert.equal(v.follow, false);
});

test('escala Auto usa somente os candles visíveis', () => {
  const v = new Viewport('crypto', 900, series);
  v.pan(30);
  assert.deepEqual(v.range(), [73.96, 176.04]);
  assert.deepEqual(new Viewport('crypto', 900, []).range(), [0, 1]);
});

test('eventos de ponteiro exercitam pinça, arraste, escala manual e atualização histórica', () => {
  const canvasCalls = [];
  const context = new Proxy({}, { get: (_, name) => (...args) => canvasCalls.push([name, ...args]) });
  const control = () => {
    const callbacks = new Map();
    return { textContent: '', value: '', addEventListener: (name, fn) => callbacks.set(name, fn),
      emit: (name, event = {}) => callbacks.get(name)?.({ target: null, preventDefault() {}, ...event }) };
  };
  const canvas = Object.assign(control(), {
    clientWidth: 500, clientHeight: 320, getContext: () => context,
    getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {}
  });
  const controls = Object.fromEntries(['canvas', '[data-ohlc]', '[data-status]', '[data-scale]', '[data-mode]', '[data-now]'].map(key => [key, control()]));
  controls.canvas = canvas;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#123' });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  let axis;
  const mounted = chart.mount({ querySelector: key => controls[key] },
    { kind: 'crypto', candles: series, currency: 'USD', overlay: ({ low, high }) => { axis = [low, high]; } });
  assert.equal(controls['[data-scale]'].value, 'auto');
  const pointer = (event, id, x, y) => canvas.emit(event, { pointerId: id, clientX: x, clientY: y, button: 0 });
  const status = () => controls['[data-status]'].textContent;
  assert.match(status(), /40 de 300/);
  const bodyX = () => canvasCalls.find(([op]) => op === 'fillRect')[1];
  const beforeDrag = bodyX();
  pointer('pointerdown', 1, 100, 150);
  canvasCalls.length = 0;
  pointer('pointermove', 1, 104, 150);
  assert.ok(Math.abs(bodyX() - beforeDrag - 4) < 1e-8, 'o candle acompanha até um arraste menor que meia vela');
  pointer('pointerup', 1, 104, 150);
  controls['[data-now]'].emit('click');
  canvasCalls.length = 0;
  mounted.draw();
  const rightBody = () => canvasCalls.filter(([op, , , width]) => op === 'fillRect' && width <= 10).at(-1)[1];
  const atPresent = rightBody();
  pointer('pointerdown', 1, 470, 150);
  canvasCalls.length = 0;
  pointer('pointermove', 1, 410, 150);
  assert.ok(rightBody() < atPresent - 50, 'o arraste iniciado no eixo abre espaço à direita');
  assert.match(status(), /No presente/);
  assert.equal(controls['[data-scale]'].value, 'auto', 'o gesto horizontal não altera a escala de preços');
  pointer('pointerup', 1, 410, 150);
  pointer('pointerdown', 1, 410, 150);
  canvasCalls.length = 0;
  pointer('pointermove', 1, 470, 150);
  assert.ok(Math.abs(rightBody() - atPresent) < 1e-8, 'é possível trazer as velas de volta ao eixo');
  pointer('pointerup', 1, 470, 150);
  controls['[data-now]'].emit('click');
  pointer('pointerdown', 1, 100, 150);
  pointer('pointerdown', 2, 200, 150);
  pointer('pointermove', 2, 300, 150);
  assert.match(status(), /20 de 300/);
  pointer('pointerup', 2, 300, 150);
  pointer('pointermove', 1, 260, 150);
  pointer('pointerup', 1, 260, 150);
  assert.match(status(), /histórico/);
  canvas.emit('wheel', { clientX: 200, clientY: 150, deltaY: -100 });
  assert.match(status(), /15 de 300/);
  const ohlc = controls['[data-ohlc]'].textContent;
  mounted.append(candle(350));
  assert.equal(controls['[data-ohlc]'].textContent, ohlc);
  pointer('pointerdown', 3, 470, 140);
  pointer('pointermove', 3, 470, 190);
  pointer('pointerup', 3, 470, 190);
  assert.equal(controls['[data-scale]'].value, 'manual');
  const [axisLow, axisHigh] = axis;
  const beforeVertical = status();
  pointer('pointerdown', 5, 200, 120);
  pointer('pointermove', 5, 201, 155);
  pointer('pointerup', 5, 201, 155);
  assert.ok(axis[0] > axisLow, 'arrastar no plot desloca os candles para baixo no modo Manual');
  assert.ok(Math.abs(axis[1] - axis[0] - (axisHigh - axisLow)) < 1e-8, 'arraste vertical preserva o zoom da escala');
  assert.equal(status(), beforeVertical, 'arraste vertical preserva a janela temporal');
  controls['[data-now]'].emit('click');
  assert.match(status(), /presente/);
  canvasCalls.length = 0;
  controls['[data-mode]'].emit('change', { target: { value: 'line' } });
  assert.equal(canvasCalls.some(([op]) => op === 'fillRect'), false);
  assert.ok(canvasCalls.some(([op]) => op === 'fillText'), 'eixos continuam renderizados');
  const first = Date.UTC(2026, 2, 6, 18);
  const intraday = Array.from({ length: 13 }, (_, i) => ({
    time: first + i * 3600000, open: 100, high: 102, low: 99, close: 101
  }));
  canvasCalls.length = 0;
  mounted.update({ candles: intraday, mode: 'candles', currency: 'USDT' }, true);
  assert.ok(canvasCalls.some(([op, label]) => op === 'fillText' && label === '7'),
    'o eixo marca a virada do dia UTC no formato compacto');
  const dailyCrossMonth = Array.from({ length: 14 }, (_, i) => ({
    time: Date.UTC(2026, 10, 27 + i), open: 100, high: 102, low: 99, close: 101
  }));
  canvasCalls.length = 0;
  mounted.update({ candles: dailyCrossMonth, mode: 'candles', currency: 'USDT' }, true);
  const dailyLabels = canvasCalls.filter(([op]) => op === 'fillText').map(([, label]) => label);
  assert.ok(dailyLabels.includes('Dez'), 'o eixo diário destaca a virada de mês (Dez)');
  assert.ok(dailyLabels.some(label => /^\d{1,2}$/.test(label)), 'o eixo diário exibe dias sem zero à esquerda');
  canvasCalls.length = 0;
  mounted.update({ candles: intraday, mode: 'candles', currency: 'USDT' }, true);
  const lastBody = canvasCalls.filter(([op]) => op === 'fillRect').at(-1);
  const plotEnd = canvas.clientWidth - 63;
  assert.ok(lastBody[1] + lastBody[3] < plotEnd - 10, 'o último candle termina antes do eixo');
  const tiny = intraday.map(c => ({ ...c, open: .001, low: .0001, high: .01, close: .002 }));
  mounted.update({ candles: tiny, mode: 'candles', currency: 'USD', nonNegative: true }, true);
  assert.equal(axis[0], 0, 'Auto limita o padding a zero');
  pointer('pointerdown', 4, 470, 60);
  pointer('pointermove', 4, 470, 220);
  pointer('pointerup', 4, 470, 220);
  assert.equal(controls['[data-scale]'].value, 'manual');
  assert.equal(axis[0], 0, 'Manual também respeita o piso');
  mounted.update({ candles: tiny, mode: 'candles', currency: 'USD', nonNegative: false }, true);
  assert.ok(axis[0] < 0, 'séries sem piso mantêm a faixa original');
  mounted.destroy();
});

test('marcadores dinâmicos de máxima e mínima nos pavios (Candles vs Linha, pan e flip à esquerda)', () => {
  const calls = [];
  const state = { font: '', textAlign: 'start', textBaseline: 'alphabetic' };
  const context = new Proxy(state, {
    get(target, name) {
      if (name in target) return target[name];
      if (name === 'measureText') return text => ({ width: String(text).length * 7 });
      if (name === 'save' || name === 'restore') return () => calls.push([name]);
      return (...args) => calls.push([name, ...args, ...(name === 'fillText' ? [{ font: target.font, textAlign: target.textAlign }] : [])]);
    },
    set(target, name, value) { target[name] = value; return true; }
  });
  const control = () => {
    const callbacks = new Map();
    return {
      textContent: '', value: '',
      addEventListener: (name, fn) => callbacks.set(name, fn),
      emit: (name, event = {}) => callbacks.get(name)?.({ target: null, preventDefault() {}, ...event })
    };
  };
  const canvas = Object.assign(control(), {
    clientWidth: 500, clientHeight: 320, getContext: () => context,
    getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {}
  });
  const controls = Object.fromEntries(['canvas', '[data-ohlc]', '[data-status]', '[data-scale]', '[data-mode]', '[data-now]'].map(key => [key, control()]));
  controls.canvas = canvas;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#edf3fc' });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };

  const base = Date.UTC(2026, 0, 1);
  // 80 candles: primeiros 40 têm máxima 99000 e mínima 11000; últimos 40 têm máxima 48766.96 (no meio) e mínima 45552.11 (no início)
  const candles = Array.from({ length: 80 }, (_, i) => {
    let high = 47000, low = 46500;
    if (i === 10) high = 99000;
    if (i === 15) low = 11000;
    if (i === 45) low = 45552.11;
    if (i === 58) high = 48766.96;
    return { time: base + i * 86400000, open: 46700, high, low, close: 46800 };
  });
  const mounted = chart.mount({ querySelector: key => controls[key] }, { kind: 'crypto', candles, currency: 'USDT' });
  const extremeTexts = () => calls.filter(([op, , , , meta]) => op === 'fillText' && meta?.font === '11.5px system-ui');

  // 1. Modo Candles identifica máxima e mínima visíveis (últimos 40 candles)
  const initial = extremeTexts();
  assert.deepEqual(initial.map(([, label]) => label), ['48.766,96', '45.552,11']);
  assert.equal(initial[0][4].textAlign, 'left', 'extremo no meio aponta para a direita');

  // 2. Modo Linha não renderiza marcadores
  calls.length = 0;
  mounted.update({ candles, mode: 'line', currency: 'USDT' });
  assert.deepEqual(extremeTexts(), [], 'modo Linha não desenha rótulos de máxima/mínima');

  // 3. Volta para Candles e faz pan para a esquerda (mostrando candles antigos 0..39)
  mounted.update({ candles, mode: 'candles', currency: 'USDT' });
  const pointer = (event, x) => canvas.emit(event, { pointerId: 1, clientX: x, clientY: 150, button: 0 });
  pointer('pointerdown', 50);
  pointer('pointermove', 470);
  calls.length = 0;
  pointer('pointerup', 470);
  const afterPan = extremeTexts();
  assert.deepEqual(afterPan.map(([, label]) => label), ['99.000,00', '11.000,00'], 'pan migra os rótulos para os novos extremos visíveis');

  // 4. Flip automático para a esquerda quando extremo está junto à borda direita
  const edgeRight = Array.from({ length: 40 }, (_, i) => ({
    time: base + i * 86400000, open: 100, high: i === 39 ? 250 : 105, low: i === 2 ? 50 : 95, close: 100
  }));
  calls.length = 0;
  mounted.update({ candles: edgeRight, mode: 'candles', currency: 'USD' }, true);
  const edgeMarkers = extremeTexts();
  assert.equal(edgeMarkers.length, 2);
  assert.equal(edgeMarkers[0][1], '250,00');
  assert.equal(edgeMarkers[0][4].textAlign, 'right', 'extremo próximo à borda direita inverte para a esquerda');
  assert.equal(edgeMarkers[1][1], '50,00');
  assert.equal(edgeMarkers[1][4].textAlign, 'left', 'extremo à esquerda permanece apontando para a direita');

  // 5. Proteção contra série plana (maxHigh === minLow) ou < 2 candles
  calls.length = 0;
  mounted.update({ candles: [{ time: base, open: 100, high: 100, low: 100, close: 100 }, { time: base + 86400000, open: 100, high: 100, low: 100, close: 100 }], mode: 'candles', currency: 'USD' }, true);
  assert.deepEqual(extremeTexts(), [], 'não desenha rótulos duplicados quando maxHigh === minLow');

  mounted.destroy();
});
