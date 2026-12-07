(function (root) {
  'use strict';
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));
  const number = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const precise = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 8 });
  const formatPrice = (price, currency, step = Infinity) =>
    (currency === 'BTC' || Math.abs(price) < .1 || step < .01 ? precise : number).format(price);
  const date = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', timeZone: 'UTC' });
  const year = new Intl.DateTimeFormat('pt-BR', { year: 'numeric', timeZone: 'UTC' });
  const hour = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });

  function summarize(candles) {
    if (!candles.length) return null;
    let low = Infinity, high = -Infinity;
    for (const candle of candles) {
      low = Math.min(low, candle.low);
      high = Math.max(high, candle.high);
    }
    const open = candles[0].open;
    const close = candles.at(-1).close;
    return { low, high, change: open !== 0 ? (close - open) / open * 100 : null };
  }

  class Viewport {
    constructor(kind, width, candles, limit = kind === 'stock' ? 130 : 300) {
      this.limit = limit;
      this.candles = candles.slice(-this.limit);
      this.count = width < 600 ? 40 : 80;
      this.now();
    }
    get lastStart() { return Math.max(0, this.candles.length - this.count); }
    get visible() {
      const start = Math.round(this.start);
      return this.candles.slice(start, start + this.count);
    }
    now() { this.start = this.lastStart; this.follow = true; }
    replace(candles) {
      const start = Math.floor(this.start);
      const anchor = this.candles[start]?.time;
      const offset = this.start - start;
      this.candles = candles.slice(-this.limit);
      if (this.follow || anchor == null) this.now();
      else {
        const index = this.candles.findIndex(c => c.time >= anchor);
        this.start = clamp(index < 0 ? this.lastStart : index + offset, 0, this.lastStart);
      }
    }
    pan(start) {
      this.start = clamp(start, 0, this.lastStart);
      this.follow = this.start === this.lastStart;
    }
    zoom(count, anchor, ratio) {
      this.count = clamp(Math.round(count), 8, Math.max(8, this.candles.length));
      this.pan(anchor - ratio * this.count);
    }
    append(candle) {
      const last = this.candles.at(-1);
      if (last && candle.time < last.time) return;
      if (last && candle.time === last.time) this.candles[this.candles.length - 1] = candle;
      else this.candles.push(candle);
      const overflow = Math.max(0, this.candles.length - this.limit);
      if (overflow) this.candles.splice(0, overflow);
      this.start = this.follow ? this.lastStart : clamp(this.start - overflow, 0, this.lastStart);
    }
    range(stats = summarize(this.visible)) {
      if (!stats) return [0, 1];
      const { low, high } = stats;
      const padding = (high - low || Math.abs(high) * .01 || 1) * .08;
      return [low - padding, high + padding];
    }
  }

  function mount(panel, { kind, candles, currency, limit, axisWidth, overlay, onWindowStats, compact = false, navigationEnabled = () => true }) {
    const canvas = panel.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    const readout = panel.querySelector('[data-ohlc]');
    const readoutDocument = readout.ownerDocument;
    let lastReadout = '';
    const status = panel.querySelector('[data-status]');
    const view = new Viewport(kind, canvas.clientWidth, candles, limit);
    const points = new Map();
    let width, height, plot, dataWidth, bottom, currentRange, gesture, hover, manual;
    let mode = 'candles';
    let scale = 'auto';
    let nonNegative = false;
    let lastStatsKey;
    function publishStats(stats) {
      if (!onWindowStats) return;
      const key = stats ? [currency, stats.low, stats.high, stats.change].join('|') : '';
      if (key === lastStatsKey) return;
      lastStatsKey = key;
      onWindowStats(stats, currency);
    }
    function draw() {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      if (!width || !height) return;
      const dpr = root.devicePixelRatio || 1;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      plot = Math.max(1, width - (axisWidth ?? (width < 600 ? 63 : 82)));
      bottom = height - 32;
      const visible = view.visible;
      const stats = summarize(visible);
      publishStats(stats);
      if (!visible.length) {
        readout.textContent = '';
        lastReadout = '';
        status.textContent = '';
        return;
      }
      const range = scale === 'manual' && manual ? manual : view.range(stats);
      currentRange = nonNegative ? [Math.max(0, range[0]), Math.max(Number.EPSILON, range[1])] : range;
      const [low, high] = currentRange;
      const span = visible.at(-1).time - visible[0].time;
      const day = 86400000;
      const intraday = visible.length > 1 && span / (visible.length - 1) < day;
      const dateFormat = span >= 3 * 365 * day ? year : date;
      const y = value => bottom - 8 - (value - low) / (high - low) * (bottom - 24);
      dataWidth = plot - Math.min(16, plot * .04);
      const step = dataWidth / visible.length;
      const x = i => (i + .5) * step;
      const color = name => root.getComputedStyle(panel).getPropertyValue('--' + name).trim();
      function line(x1, y1, x2, y2, stroke) {
        ctx.strokeStyle = stroke;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }
      function grid(x1, y1, x2, y2) {
        ctx.globalAlpha = .6;
        line(x1, y1, x2, y2, color('grid'));
        ctx.globalAlpha = 1;
      }
      ctx.font = '12.65px system-ui';
      ctx.fillStyle = color('muted');
      for (let i = 0; i <= 5; i++) {
        const price = low + (high - low) * i / 5;
        const label = formatPrice(price, currency, (high - low) / 5);
        ctx.fillText(label, plot + 5, y(price) + 4, width - plot - 6);
      }
      grid(plot, 0, plot, bottom);
      grid(0, bottom, width, bottom);
      const ticks = Math.max(2, Math.floor(dataWidth / 96));
      const tickLabels = new Map();
      const isDayBoundary = i => i === 0 || Math.floor(visible[i - 1].time / day) !== Math.floor(visible[i].time / day);
      if (intraday) {
        let lastX = -Infinity;
        for (let i = 1; i < visible.length; i++) {
          if (!isDayBoundary(i) || x(i) < 30 || x(i) > dataWidth - 30 || x(i) - lastX < 70) continue;
          tickLabels.set(i, date.format(visible[i].time));
          lastX = x(i);
        }
      }
      for (let i = 0; i < ticks; i++) {
        const index = Math.floor((i + .5) / ticks * visible.length);
        if ([...tickLabels.keys()].some(tick => Math.abs(x(tick) - x(index)) < 62)) continue;
        tickLabels.set(index, (intraday && !isDayBoundary(index) ? hour : dateFormat).format(visible[index].time));
      }
      ctx.textAlign = 'center';
      for (const [index, label] of tickLabels) {
        ctx.fillText(label, Math.max(26, Math.min(dataWidth - 26, x(index))), bottom + 20);
      }
      ctx.textAlign = 'start';
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, plot, bottom); ctx.clip();
      if (mode === 'line') {
        ctx.strokeStyle = color('accent');
        ctx.lineWidth = 2;
        ctx.beginPath();
        visible.forEach((c, i) => i ? ctx.lineTo(x(i), y(c.close)) : ctx.moveTo(x(i), y(c.close)));
        ctx.stroke();
        ctx.lineWidth = 1;
      } else visible.forEach((c, i) => {
        const ink = color(c.close >= c.open ? 'up' : 'down');
        line(x(i), y(c.high), x(i), y(c.low), ink);
        const body = Math.max(1, Math.min(10, step * .68));
        ctx.fillStyle = ink;
        ctx.fillRect(x(i) - body / 2, y(Math.max(c.open, c.close)), body, Math.max(1, Math.abs(y(c.close) - y(c.open))));
      });
      const inside = hover && hover.x >= 0 && hover.x < plot && hover.y >= 0 && hover.y < bottom;
      const index = inside ? Math.min(visible.length - 1, Math.floor(hover.x / step)) : visible.length - 1;
      if (inside) {
        ctx.setLineDash([4, 4]);
        line(x(index), 0, x(index), bottom, color('muted'));
        line(0, hover.y, plot, hover.y, color('muted'));
        ctx.setLineDash([]);
      }
      ctx.restore();
      overlay?.({ ctx, width, bottom, plot, low, high, y });
      const c = visible[index];
      const timestamp = intraday ? date.format(c.time) + ' ' + hour.format(c.time) : dateFormat.format(c.time);
      const prices = ['open', 'high', 'low', 'close'].map(key => formatPrice(c[key], currency));
      const readoutText = [timestamp, ...prices.map((price, i) => 'OHLC'[i] + ' ' + price), currency].join('  ·  ');
      if (readoutText !== lastReadout) {
        lastReadout = readoutText;
        if (readoutDocument) {
          const value = (price, ink, bold = false) => {
            const span = readoutDocument.createElement('span');
            span.style.color = 'var(--' + ink + ')';
            if (bold) span.style.fontWeight = '700';
            span.textContent = price;
            return span;
          };
          const lowLabel = readoutDocument.createElement('strong');
          lowLabel.textContent = 'L';
          readout.replaceChildren(
            timestamp + '  ·  O ' + prices[0] + '  ·  H ', value(prices[1], 'up'),
            '  ·  ', lowLabel, ' ', value(prices[2], 'down', true), '  ·  C ' + prices[3] + '  ·  ' + currency
          );
        } else {
          readout.textContent = readoutText;
        }
      }
      const count = visible.length + ' de ' + view.candles.length + ' candles';
      status.textContent = compact ? count : (view.follow ? 'No presente' : 'Navegando no histórico') + ' · ' + count;
    }
    const position = e => {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const geometry = () => {
      const [a, b] = points.values();
      return { center: (a.x + b.x) / 2, distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
    };
    canvas.addEventListener('wheel', e => {
      if (!navigationEnabled() || !plot || !view.visible.length) return;
      e.preventDefault();
      const ratio = clamp(position(e).x / dataWidth, 0, 1);
      const factor = Math.exp(clamp(e.deltaY, -250, 250) * .003);
      view.zoom(view.count * factor, view.start + ratio * view.count, ratio);
      draw();
    }, { passive: false });
    function beginGesture() {
      if (points.size === 2) {
        const { center, distance } = geometry();
        gesture = { distance, count: view.count, anchor: view.start + clamp(center / dataWidth, 0, 1) * view.count };
      } else if (points.size === 1) {
        const p = points.values().next().value;
        gesture = { p, start: view.start, range: currentRange, axis: p.x >= plot };
      } else gesture = null;
    }
    canvas.addEventListener('pointerdown', e => {
      if (!navigationEnabled() || !currentRange || !view.visible.length || points.size >= 2 || e.button !== 0) return;
      points.set(e.pointerId, position(e));
      canvas.setPointerCapture(e.pointerId);
      beginGesture();
    });
    canvas.addEventListener('pointermove', e => {
      const p = position(e);
      hover = p;
      if (points.has(e.pointerId)) {
        points.set(e.pointerId, p);
        if (points.size === 2) {
          const { center, distance } = geometry();
          view.zoom(gesture.count * gesture.distance / distance, gesture.anchor, clamp(center / dataWidth, 0, 1));
        } else if (gesture.axis && Math.abs(p.y - gesture.p.y) > 2) {
          const [low, high] = gesture.range;
          const center = (low + high) / 2;
          const radius = (high - low) / 2 * Math.exp(clamp((p.y - gesture.p.y) / bottom * 3, -5, 5));
          manual = [center - radius, center + radius];
          setScale('manual');
        } else if (!gesture.axis) view.pan(gesture.start - (p.x - gesture.p.x) / dataWidth * view.count);
      }
      draw();
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      canvas.addEventListener(name, e => { if (points.delete(e.pointerId)) beginGesture(); });
    }
    canvas.addEventListener('pointerleave', () => { hover = null; draw(); });
    const select = panel.querySelector('[data-scale]');
    select.value = scale;
    function setScale(value) {
      if (value === 'manual' && !manual) manual = currentRange;
      scale = value;
      select.value = value;
      draw();
    }
    select.addEventListener('change', () => setScale(select.value));
    panel.querySelector('[data-mode]')?.addEventListener('change', e => { mode = e.target.value; draw(); });
    panel.querySelector('[data-now]').addEventListener('click', () => { view.now(); draw(); });
    canvas.addEventListener('keydown', e => {
      if (!navigationEnabled()) return;
      if (e.key === 'Home') view.now();
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') view.pan(view.start + (e.key === 'ArrowLeft' ? -5 : 5));
      else if (e.key === '+' || e.key === '-') view.zoom(view.count * (e.key === '+' ? .8 : 1.25), view.start + view.count / 2, .5);
      else return;
      e.preventDefault(); draw();
    });
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return {
      append(candle) { view.append(candle); draw(); },
      update(next, reset = false) {
        mode = next.mode;
        currency = next.currency;
        nonNegative = next.nonNegative === true;
        view.replace(next.candles);
        if (reset) {
          hover = null;
          points.clear();
          gesture = null;
          manual = null;
          view.count = canvas.clientWidth < 600 ? 40 : 80;
          view.now();
          scale = 'auto';
          select.value = scale;
        }
        draw();
      },
      draw,
      destroy() { observer.disconnect(); }
    };
  }

  const api = { Viewport, mount, formatPrice };
  if (typeof module === 'object') module.exports = api;
  else root.ConverterChartView = api;
})(globalThis);
