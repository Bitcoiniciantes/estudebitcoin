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
  const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const TOUCH_INSPECT_MS = 180;
  const DOUBLE_TAP_MS = 320;
  const DOUBLE_TAP_DIST = 28;
  const CANDLE_PULSE_MS = 10;
  const CANDLE_PULSE_INTERVAL_MS = 55;
  const VISUAL_PULSE_MS = 110;
  const ALERT_PULSE_GUARD_MS = 250;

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
    get slots() { return Math.min(this.count, this.candles.length); }
    get maxStart() {
      const padding = this.slots > 1 ? Math.max(1, Math.floor(this.slots / 3)) : 0;
      return this.lastStart + padding;
    }
    get visible() {
      const start = Math.round(this.start);
      return this.candles.slice(start, start + this.count);
    }
    now() { this.start = this.lastStart; this.follow = true; }
    replace(candles) {
      const rightSpace = Math.max(0, this.start - this.lastStart);
      const start = Math.floor(this.start);
      const anchor = this.candles[start]?.time;
      const offset = this.start - start;
      this.candles = candles.slice(-this.limit);
      if (this.follow || anchor == null) this.pan(this.lastStart + rightSpace);
      else {
        const index = this.candles.findIndex(c => c.time >= anchor);
        this.start = clamp(index < 0 ? this.lastStart : index + offset, 0, this.lastStart);
      }
    }
    pan(start, allowRightSpace = true) {
      this.start = clamp(start, 0, allowRightSpace ? this.maxStart : this.lastStart);
      this.follow = this.start >= this.lastStart;
    }
    zoom(count, anchor, ratio) {
      const hadRightSpace = this.start > this.lastStart;
      this.count = clamp(Math.round(count), 8, Math.max(8, this.candles.length));
      this.pan(anchor - ratio * this.count, hadRightSpace);
    }
    append(candle) {
      const rightSpace = Math.max(0, this.start - this.lastStart);
      const last = this.candles.at(-1);
      if (last && candle.time < last.time) return;
      if (last && candle.time === last.time) this.candles[this.candles.length - 1] = candle;
      else this.candles.push(candle);
      const overflow = Math.max(0, this.candles.length - this.limit);
      if (overflow) this.candles.splice(0, overflow);
      if (this.follow) this.pan(this.lastStart + rightSpace);
      else this.start = clamp(this.start - overflow, 0, this.lastStart);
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
    let width, height, plot, dataWidth, bottom, currentRange, gesture, hover, selected, manual;
    let touchProbe = null;
    let lastTap = null;
    let inspectTimer = null;
    let visualPulseTimer = null;
    let pendingFrame = null;
    let nextHapticAt = 0;
    const mobilePointer = root.matchMedia?.('(hover: none) and (pointer: coarse)');
    function protectAlertPulse() { nextHapticAt = Date.now() + ALERT_PULSE_GUARD_MS; }
    root.addEventListener?.('PriceAlertTriggered', protectAlertPulse);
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
      const avgStep = visible.length > 1 ? span / (visible.length - 1) : day;
      const intraday = avgStep < day;
      const weeklyOrMore = avgStep >= 7 * day;
      const multiYear = span >= 3 * 365 * day;
      const dateFormat = multiYear ? year : date;
      const y = value => bottom - 8 - (value - low) / (high - low) * (bottom - 24);
      dataWidth = plot - Math.min(16, plot * .04);
      const step = dataWidth / view.slots;
      const x = i => (i + .5 + candleOffset()) * step;
      const colors = root.getComputedStyle(panel);
      const color = name => colors.getPropertyValue('--' + name).trim();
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
      const tickLabels = new Map();
      const utcParts = visible.map(c => {
        const d = new Date(c.time);
        return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() };
      });
      const isYearBoundary = i => i > 0 && utcParts[i - 1].y !== utcParts[i].y;
      const isMonthBoundary = i => i > 0 && (utcParts[i - 1].m !== utcParts[i].m || utcParts[i - 1].y !== utcParts[i].y);
      const isDayBoundary = i => i > 0 && (utcParts[i - 1].d !== utcParts[i].d || isMonthBoundary(i));
      const tryAddTick = (index, label, bold = false, minGap = 54) => {
        const px = x(index);
        if (px < 18 || px > dataWidth - 18) return false;
        if ([...tickLabels.keys()].some(tick => Math.abs(x(tick) - px) < minGap)) return false;
        tickLabels.set(index, { label, bold });
        return true;
      };
      for (let i = 1; i < visible.length; i++) {
        if (isYearBoundary(i)) tryAddTick(i, String(utcParts[i].y), true, 48);
      }
      if (!multiYear) {
        for (let i = 1; i < visible.length; i++) {
          if (isMonthBoundary(i)) tryAddTick(i, MONTHS[utcParts[i].m], true, 44);
        }
      }
      if (intraday) {
        for (let i = 1; i < visible.length; i++) {
          if (isDayBoundary(i)) tryAddTick(i, String(utcParts[i].d), true, 52);
        }
      }
      const fillGap = intraday ? 60 : 54;
      const ticks = Math.max(2, Math.floor(visible.length * step / fillGap));
      if (!weeklyOrMore || multiYear || tickLabels.size < 2) {
        for (let i = 0; i < ticks; i++) {
          const index = Math.floor((i + .5) / ticks * visible.length);
          const part = utcParts[index];
          const label = multiYear ? String(part.y)
            : weeklyOrMore ? MONTHS[part.m]
              : intraday ? (isDayBoundary(index) ? String(part.d) : hour.format(visible[index].time))
                : String(part.d);
          tryAddTick(index, label, false, fillGap);
        }
      }
      ctx.textAlign = 'center';
      for (const [index, tick] of tickLabels) {
        ctx.font = tick.bold ? '600 12.65px system-ui' : '12.65px system-ui';
        ctx.fillStyle = tick.bold ? (color('chart-ink') || color('muted')) : color('muted');
        ctx.fillText(tick.label, Math.max(20, Math.min(dataWidth - 20, x(index))), bottom + 20);
      }
      ctx.font = '12.65px system-ui';
      ctx.fillStyle = color('muted');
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
      } else {
        let validCount = 0;
        let highIdx = -1, lowIdx = -1;
        let maxHigh = -Infinity, minLow = Infinity;
        visible.forEach((c, i) => {
          const cx = x(i);
          const ink = color(c.close >= c.open ? 'up' : 'down');
          line(cx, y(c.high), cx, y(c.low), ink);
          const body = Math.max(1, Math.min(10, step * .68));
          ctx.fillStyle = ink;
          ctx.fillRect(cx - body / 2, y(Math.max(c.open, c.close)), body, Math.max(1, Math.abs(y(c.close) - y(c.open))));
          if (cx >= 0 && cx <= plot && Number.isFinite(c.high) && Number.isFinite(c.low)) {
            validCount++;
            if (c.high > maxHigh) { maxHigh = c.high; highIdx = i; }
            if (c.low < minLow) { minLow = c.low; lowIdx = i; }
          }
        });
        if (validCount >= 2 && highIdx >= 0 && lowIdx >= 0 && maxHigh > minLow) {
          const markerColor = color('chart-ink') || color('muted');
          const lineLen = 14;
          const textGap = 3;
          const drawExtreme = (idx, price, elbowOffset) => {
            const tipX = x(idx);
            const tipY = y(price);
            const labelY = clamp(tipY + elbowOffset, 10, bottom - 10);
            const label = formatPrice(price, currency, (high - low) / 5);
            const measured = typeof ctx.measureText === 'function' ? ctx.measureText(label)?.width : NaN;
            const textWidth = Number.isFinite(measured) ? measured : label.length * 6.5;
            const dir = tipX + lineLen + textGap + textWidth > plot - 6 ? -1 : 1;
            ctx.strokeStyle = markerColor;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(tipX, labelY);
            ctx.lineTo(tipX + dir * lineLen, labelY);
            ctx.stroke();
            ctx.fillStyle = markerColor;
            ctx.textAlign = dir === 1 ? 'left' : 'right';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, tipX + dir * (lineLen + textGap), labelY);
          };
          ctx.save();
          ctx.font = '11.5px system-ui';
          drawExtreme(highIdx, maxHigh, -2);
          drawExtreme(lowIdx, minLow, 2);
          ctx.restore();
        }
      }
      const pinnedIndex = selected ? visible.findIndex(candle => candle.time === selected.time) : -1;
      const pointer = touchProbe || hover;
      const inside = isInPlot(pointer);
      const usePinned = !touchProbe && pinnedIndex >= 0;
      const index = usePinned ? pinnedIndex : inside ? candleIndex(pointer.x, visible.length) : visible.length - 1;
      const pointerPrice = usePinned ? selected.price : inside ? priceAt(pointer.y) : null;
      const priceY = pointerPrice != null && pointerPrice >= low && pointerPrice <= high ? y(pointerPrice) : null;
      if (usePinned || inside) {
        ctx.setLineDash([4, 4]);
        if (touchProbe && visualPulseTimer != null) {
          ctx.setLineDash([]);
          ctx.lineWidth = 2;
          line(x(index), 0, x(index), bottom, color('accent'));
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
        } else line(x(index), 0, x(index), bottom, color('muted'));
        if (priceY != null) line(0, priceY, plot, priceY, color('muted'));
        ctx.setLineDash([]);
      }
      ctx.restore();
      overlay?.({ ctx, width, bottom, plot, low, high, y });
      if (priceY != null) {
        ctx.save();
        ctx.font = '600 11px system-ui';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = color('accent');
        ctx.fillRect(plot + 1, priceY - 9, width - plot - 1, 18);
        ctx.fillStyle = color('chart-surface') || color('bg') || '#fff';
        ctx.fillText(formatPrice(pointerPrice, currency, (high - low) / 5), (plot + width) / 2, priceY, width - plot - 5);
        ctx.restore();
      }
      const c = visible[index];
      const timestamp = intraday ? date.format(c.time) + ' ' + hour.format(c.time) : dateFormat.format(c.time);
      const highLabel = formatPrice(c.high, currency);
      const lowPrice = formatPrice(c.low, currency);
      const readoutText = [timestamp, 'H ' + highLabel, 'L ' + lowPrice, currency].join('  ·  ');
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
            timestamp + '  ·  H ', value(highLabel, 'up'),
            '  ·  ', lowLabel, ' ', value(lowPrice, 'down', true), '  ·  ' + currency
          );
        } else {
          readout.textContent = readoutText;
        }
      }
      const count = visible.length + ' de ' + view.candles.length + ' candles';
      status.textContent = compact ? count : (view.follow ? 'No presente' : 'Navegando no histórico') + ' · ' + count;
    }
    function drawOnFrame() {
      if (!root.requestAnimationFrame) { draw(); return; }
      if (pendingFrame != null) return;
      pendingFrame = root.requestAnimationFrame(() => {
        pendingFrame = null;
        draw();
      });
    }
    const position = e => {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const isInPlot = p => p && p.x >= 0 && p.x < plot && p.y >= 0 && p.y < bottom;
    const withinPlot = p => ({ x: clamp(p.x, 0, dataWidth), y: clamp(p.y, 0, bottom - 1) });
    const candleOffset = () => Math.round(view.start) - view.start;
    const candleIndex = (x, count) => clamp(Math.floor(x / dataWidth * view.slots - candleOffset()), 0, count - 1);
    function priceAt(y) {
      const [low, high] = currentRange;
      return low + (high - low) * clamp((bottom - 8 - y) / (bottom - 24), 0, 1);
    }
    function pinPoint(p) {
      const visible = view.visible;
      if (!visible.length || !isInPlot(p)) return;
      const candle = visible[candleIndex(p.x, visible.length)];
      selected = { time: candle.time, price: priceAt(p.y) };
    }
    function clearInspect() {
      if (inspectTimer != null) root.clearTimeout(inspectTimer);
      if (visualPulseTimer != null) root.clearTimeout(visualPulseTimer);
      inspectTimer = null;
      visualPulseTimer = null;
      touchProbe = null;
    }
    function inspectAt(p) {
      clearInspect();
      gesture.inspecting = true;
      touchProbe = withinPlot(p);
      gesture.inspectedTime = probeCandleTime();
    }
    function probeCandleTime() {
      const visible = view.visible;
      return visible[candleIndex(touchProbe.x, visible.length)]?.time;
    }
    function pulseAtCandleChange() {
      const time = probeCandleTime();
      if (time == null || time === gesture.inspectedTime) return;
      gesture.inspectedTime = time;
      const now = Date.now();
      if (!mobilePointer?.matches || now < nextHapticAt) return;
      nextHapticAt = now + CANDLE_PULSE_INTERVAL_MS;
      if (root.navigator?.userActivation?.hasBeenActive !== false && root.navigator?.vibrate?.(CANDLE_PULSE_MS)) return;
      if (visualPulseTimer != null) root.clearTimeout(visualPulseTimer);
      visualPulseTimer = root.setTimeout(() => {
        visualPulseTimer = null;
        drawOnFrame();
      }, VISUAL_PULSE_MS);
    }
    const geometry = () => {
      const [a, b] = points.values();
      return { center: (a.x + b.x) / 2, distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
    };
    canvas.addEventListener('wheel', e => {
      if (!navigationEnabled() || !plot || !view.visible.length) return;
      const factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? dataWidth : 1;
      const dx = (e.deltaX || 0) * factor;
      const dy = (e.deltaY || 0) * factor;
      if (!dx && !dy) return;
      e.preventDefault();
      if (!e.ctrlKey && Math.abs(dx) > Math.abs(dy)) {
        view.pan(view.start + dx / dataWidth * view.slots);
      } else {
        const ratio = clamp(position(e).x / dataWidth, 0, 1);
        const zoom = Math.exp(clamp(dy, -250, 250) * .003);
        view.zoom(view.count * zoom, view.start + ratio * view.count, ratio);
      }
      drawOnFrame();
    }, { passive: false });
    function beginGesture(afterPinch = false) {
      clearInspect();
      if (points.size === 2) {
        const { center, distance } = geometry();
        gesture = { distance, count: view.count, anchor: view.start + clamp(center / dataWidth, 0, 1) * view.count };
      } else if (points.size === 1) {
        const p = points.values().next().value;
        gesture = { p, start: view.start, range: currentRange, axis: p.x >= plot, direction: null, afterPinch };
      } else gesture = null;
    }
    canvas.addEventListener('pointerdown', e => {
      canvas.setAttribute?.('data-pointer-focus', '');
      if (!navigationEnabled() || !currentRange || !view.visible.length || points.size >= 2 || e.button !== 0) return;
      const p = position(e);
      if (p.y < 0 || p.y >= bottom) return;
      points.set(e.pointerId, p);
      canvas.setPointerCapture(e.pointerId);
      if (e.pointerType !== 'touch') {
        canvas.focus?.({ preventScroll: true });
        if (isInPlot(p)) hover = p;
      }
      beginGesture();
      if (points.size === 1 && e.pointerType === 'touch' && isInPlot(p)) {
        const pointerId = e.pointerId;
        const started = gesture;
        touchProbe = p;
        inspectTimer = root.setTimeout(() => {
          inspectTimer = null;
          if (gesture !== started || started.direction || !navigationEnabled()) return;
          inspectAt(points.get(pointerId));
          drawOnFrame();
        }, TOUCH_INSPECT_MS);
      }
      draw();
    });
    canvas.addEventListener('pointermove', e => {
      const p = position(e);
      hover = e.pointerType === 'touch' ? null : p;
      if (points.has(e.pointerId) && navigationEnabled()) {
        points.set(e.pointerId, p);
        if (points.size === 2) {
          const { center, distance } = geometry();
          view.zoom(gesture.count * gesture.distance / distance, gesture.anchor, clamp(center / dataWidth, 0, 1));
        } else if (gesture.inspecting) {
          touchProbe = withinPlot(p);
          if (e.pointerType === 'touch') pulseAtCandleChange();
        } else {
          const dx = p.x - gesture.p.x;
          const dy = p.y - gesture.p.y;
          const threshold = e.pointerType === 'touch' ? 10 : gesture.axis ? 2 : 3;
          const vertical = Math.abs(dy) > Math.abs(dx);
          if (touchProbe && scale === 'auto' && Math.abs(dy) >= threshold && vertical) {
            inspectAt(p);
            drawOnFrame();
            return;
          }
          if (touchProbe) touchProbe = withinPlot({ x: gesture.p.x, y: p.y });
          if (!gesture.direction) {
            if (gesture.axis && vertical && Math.abs(dy) >= threshold) gesture.direction = 'axis';
            else if (!gesture.axis && scale === 'manual' && vertical && Math.abs(dy) >= threshold) gesture.direction = 'vertical';
            else if (Math.abs(dx) >= threshold) gesture.direction = 'horizontal';
            if (gesture.direction) clearInspect();
          }
          if (gesture.direction === 'axis') {
            const [low, high] = gesture.range;
            const center = (low + high) / 2;
            const radius = (high - low) / 2 * Math.exp(clamp(dy / bottom * 3, -5, 5));
            manual = [center - radius, center + radius];
            setScale('manual', drawOnFrame);
            return;
          }
          if (gesture.direction === 'vertical') {
            const [low, high] = gesture.range;
            const delta = dy * (high - low) / (bottom - 24);
            const shift = nonNegative ? Math.max(-low, delta) : delta;
            manual = [low + shift, high + shift];
          } else if (gesture.direction === 'horizontal') {
            view.pan(gesture.start - dx / dataWidth * view.slots);
          }
        }
      }
      drawOnFrame();
    });
    function endGesture(e) {
      if (!points.has(e.pointerId)) return;
      const wasPinching = points.size === 2;
      if (e.type === 'pointerup' && !wasPinching && !gesture.afterPinch && !gesture.direction && !gesture.axis && navigationEnabled()) {
        const p = position(e);
        const tolerance = e.pointerType === 'touch' ? 10 : 3;
        if (gesture.inspecting) {
          lastTap = null;
        } else if (isInPlot(p) && Math.hypot(p.x - gesture.p.x, p.y - gesture.p.y) < tolerance) {
          const target = touchProbe || gesture.p;
          if (selected) {
            selected = null;
            hover = null;
            lastTap = null;
          } else {
            const now = Date.now();
            const isDoubleTap = lastTap && now - lastTap.time <= DOUBLE_TAP_MS &&
              Math.hypot(target.x - lastTap.x, target.y - lastTap.y) <= DOUBLE_TAP_DIST;
            if (isDoubleTap) {
              pinPoint(target);
              lastTap = null;
            } else {
              hover = null;
              lastTap = { time: now, x: target.x, y: target.y };
            }
          }
        } else {
          lastTap = null;
        }
      } else if (e.type === 'pointerup' && (wasPinching || gesture.direction || gesture.axis)) {
        lastTap = null;
      }
      points.delete(e.pointerId);
      beginGesture(wasPinching);
      draw();
    }
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, endGesture);
    canvas.addEventListener('pointerleave', () => { hover = null; draw(); });
    canvas.addEventListener('blur', () => canvas.removeAttribute?.('data-pointer-focus'));
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    const select = panel.querySelector('[data-scale]');
    select.value = scale;
    function setScale(value, redraw = draw) {
      if (value === 'manual' && !manual) manual = currentRange;
      scale = value;
      select.value = value;
      redraw();
    }
    select.addEventListener('change', () => setScale(select.value));
    panel.querySelector('[data-mode]')?.addEventListener('change', e => { mode = e.target.value; draw(); });
    function goToNow() { selected = null; hover = null; lastTap = null; view.now(); }
    panel.querySelector('[data-now]').addEventListener('click', () => { goToNow(); draw(); });
    canvas.addEventListener('keydown', e => {
      canvas.removeAttribute?.('data-pointer-focus');
      if (e.key === 'Escape') { selected = null; hover = null; lastTap = null; }
      else if (!navigationEnabled() || !view.visible.length) return;
      else if (e.key === 'Home') goToNow();
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const visible = view.visible;
        const start = Math.round(view.start);
        const pinned = selected ? visible.findIndex(candle => candle.time === selected.time) : -1;
        const current = pinned >= 0 ? pinned : isInPlot(hover) ? candleIndex(hover.x, visible.length) : visible.length - 1;
        const next = clamp(start + current + (e.key === 'ArrowLeft' ? -1 : 1), 0, view.candles.length - 1);
        const candle = view.candles[next];
        if (next < start) view.pan(next);
        else if (next >= start + visible.length) view.pan(next - visible.length + 1);
        selected = { time: candle.time, price: candle.close };
      }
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
          clearInspect();
          hover = null;
          selected = null;
          lastTap = null;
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
      destroy() {
        clearInspect();
        if (pendingFrame != null) root.cancelAnimationFrame?.(pendingFrame);
        root.removeEventListener?.('PriceAlertTriggered', protectAlertPulse);
        observer.disconnect();
      }
    };
  }

  const api = { Viewport, mount, formatPrice };
  if (typeof module === 'object') module.exports = api;
  else root.ConverterChartView = api;
})(globalThis);
