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
    let minIdx = 0, maxIdx = 0;
    for (let i = 0; i < candles.length; i++) {
      const candle = candles[i];
      if (candle.low < low) {
        low = candle.low;
        minIdx = i;
      }
      if (candle.high > high) {
        high = candle.high;
        maxIdx = i;
      }
    }
    let direction = 'flat';
    let pct = 0;
    if (high !== low) {
      const isUp = minIdx < maxIdx || (minIdx === maxIdx && candles[maxIdx].close >= candles[maxIdx].open);
      if (isUp) {
        direction = 'up';
        pct = low > 0 ? ((high - low) / low) * 100 : 0;
      } else {
        direction = 'down';
        pct = high > 0 ? ((low - high) / high) * 100 : 0;
      }
    }
    return { low, high, minIdx, maxIdx, direction, pct, topoFundoPct: pct };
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

  function mount(panel, {
    kind, candles, currency, limit, axisWidth, overlay, onWindowStats,
    onRaysChange, onRayCreateModeChange, onDrawingsChange, onDrawModeChange,
    onDrawingSelectionChange, onScaleChange,
    onViewChange, onCrosshairChange, onAxisWidthChange,
    compact = false, navigationEnabled = () => true
  }) {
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
    let zeroSizeRetries = 0;
    const MAX_ZERO_SIZE_RETRIES = 6;
    let nextHapticAt = 0;
    let drawings = [];
    let drawMode = null; // null | 'ray' | 'hline'
    let rayDraft = null;
    let rayPreview = null;
    let hlinePreviewPrice = null;
    let selectedDrawingId = null;
    let hoveredDrawingId = null;
    let drawingDrag = null;
    let drawingSeq = 0;
    const RAY_COLOR = '#2962ff';
    const HLINE_COLOR = RAY_COLOR;
    const RAY_ANCHOR_HIT = 10;
    const RAY_BODY_HIT = 7;
    const HLINE_HIT = 7;
    const mobilePointer = root.matchMedia?.('(hover: none) and (pointer: coarse)');
    function protectAlertPulse() { nextHapticAt = Date.now() + ALERT_PULSE_GUARD_MS; }
    root.addEventListener?.('PriceAlertTriggered', protectAlertPulse);
    let mode = 'candles';
    let scale = 'auto';
    let nonNegative = false;
    let lastStatsKey;
    let dynamicAxisWidth = null;
    let externalCrosshairIndex = null;
    let lastRangeKey = '';
    let lastCrosshairSent = undefined;
    let lastMeasuredAxisWidth = 0;
    function publishStats(stats) {
      if (!onWindowStats) return;
      const key = stats ? [currency, stats.low, stats.high, stats.direction, stats.pct].join('|') : '';
      if (key === lastStatsKey) return;
      lastStatsKey = key;
      onWindowStats(stats, currency);
    }
    function medianBarMs() {
      const arr = view.candles;
      if (arr.length < 2) return 86400000;
      const diffs = [];
      const limitN = Math.min(arr.length - 1, 60);
      for (let i = arr.length - limitN; i < arr.length; i++) {
        const d = arr[i].time - arr[i - 1].time;
        if (d > 0) diffs.push(d);
      }
      if (!diffs.length) return 86400000;
      diffs.sort((a, b) => a - b);
      return diffs[Math.floor(diffs.length / 2)];
    }
    function timeToBarIndex(t) {
      const arr = view.candles;
      const n = arr.length;
      if (!n) return 0;
      if (n === 1) return (t - arr[0].time) / 86400000;
      const barMs = medianBarMs();
      if (t <= arr[0].time) return (t - arr[0].time) / barMs;
      if (t >= arr[n - 1].time) return (n - 1) + (t - arr[n - 1].time) / barMs;
      let lo = 0, hi = n - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (arr[mid].time <= t) lo = mid;
        else hi = mid;
      }
      const span = arr[lo + 1].time - arr[lo].time;
      return span > 0 ? lo + (t - arr[lo].time) / span : lo;
    }
    function barIndexToTime(barIdx) {
      const arr = view.candles;
      const n = arr.length;
      if (!n) return Date.now();
      const barMs = medianBarMs();
      if (n === 1 || barIdx <= 0) return Math.round(arr[0].time + barIdx * barMs);
      if (barIdx >= n - 1) return Math.round(arr[n - 1].time + (barIdx - (n - 1)) * barMs);
      const lo = Math.floor(barIdx);
      const frac = barIdx - lo;
      return Math.round(arr[lo].time + frac * (arr[lo + 1].time - arr[lo].time));
    }
    function currentStep() {
      return view.slots > 0 && dataWidth > 0 ? dataWidth / view.slots : 1;
    }
    function timeToX(t) {
      return (timeToBarIndex(t) - view.start + .5) * currentStep();
    }
    function xToBarIndex(px) {
      return view.start + px / currentStep() - .5;
    }
    function xToTime(px) {
      return barIndexToTime(xToBarIndex(px));
    }
    function priceToY(p) {
      if (!currentRange || !bottom) return NaN;
      const [low, high] = currentRange;
      return bottom - 8 - (p - low) / (high - low) * (bottom - 24);
    }
    function yToPrice(py) {
      if (!currentRange || !bottom) return NaN;
      const [low, high] = currentRange;
      const val = low + (high - low) * ((bottom - 8 - py) / (bottom - 24));
      return nonNegative ? Math.max(0, val) : val;
    }
    function projectRay(ray) {
      if (!ray || !view.candles.length || !currentRange || !plot || !bottom) return null;
      const x1 = timeToX(ray.t1), y1 = priceToY(ray.p1);
      const x2 = timeToX(ray.t2), y2 = priceToY(ray.p2);
      if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
      const dx = x2 - x1, dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) return { x1, y1, x2, y2, endX: x2, endY: y2, degenerate: true };
      const reach = Math.max(plot, bottom, Math.abs(x1), Math.abs(y1)) * 4 + 4000;
      const ux = dx / len, uy = dy / len;
      return { x1, y1, x2, y2, endX: x1 + ux * reach, endY: y1 + uy * reach, ux, uy, degenerate: false };
    }
    function distPointToRay(px, py, x1, y1, ux, uy) {
      const vx = px - x1, vy = py - y1;
      const proj = vx * ux + vy * uy;
      if (proj < 0) return Math.hypot(vx, vy);
      return Math.hypot(vx - proj * ux, vy - proj * uy);
    }
    function isEditableElement(el) {
      if (!el) return false;
      const tag = String(el.tagName || '').toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
    }
    function isDrawingInteractionBlocked() {
      return false;
    }
    function notifySelectionChange() {
      const selectedItem = selectedDrawingId
        ? drawings.find(d => d.id === selectedDrawingId) || null
        : null;
      onDrawingSelectionChange?.(selectedDrawingId, selectedItem ? { ...selectedItem } : null);
    }
    function clearDrawingSelection() {
      if (!selectedDrawingId) return false;
      selectedDrawingId = null;
      notifySelectionChange();
      draw();
      return true;
    }
    function hitTestDrawing(p, isTouch = false) {
      if (!p || !isInPlot(p) || !drawings.length) return null;
      const anchorHit = isTouch ? 18 : RAY_ANCHOR_HIT;
      const rayHit = isTouch ? 14 : RAY_BODY_HIT;
      const hlineHit = isTouch ? 14 : HLINE_HIT;
      // Prioridade: âncoras A/B do raio > corpo do raio > linha horizontal
      for (let i = drawings.length - 1; i >= 0; i--) {
        const d = drawings[i];
        if (d.type !== 'ray') continue;
        const proj = projectRay(d);
        if (!proj) continue;
        if (Math.hypot(p.x - proj.x1, p.y - proj.y1) <= anchorHit) return { id: d.id, index: i, kind: 'ray', part: 'a' };
        if (Math.hypot(p.x - proj.x2, p.y - proj.y2) <= anchorHit) return { id: d.id, index: i, kind: 'ray', part: 'b' };
        if (!proj.degenerate && distPointToRay(p.x, p.y, proj.x1, proj.y1, proj.ux, proj.uy) <= rayHit) {
          return { id: d.id, index: i, kind: 'ray', part: 'body' };
        }
      }
      for (let i = drawings.length - 1; i >= 0; i--) {
        const d = drawings[i];
        if (d.type !== 'hline') continue;
        const py = priceToY(d.price);
        if (Number.isFinite(py) && Math.abs(p.y - py) <= hlineHit) {
          return { id: d.id, index: i, kind: 'hline', part: 'hline' };
        }
      }
      return null;
    }
    function setCursor(value) {
      if (canvas.style) canvas.style.cursor = value;
    }
    function notifyDrawings() {
      const snapshot = drawings.map(d => ({ ...d }));
      onDrawingsChange?.(snapshot);
      onRaysChange?.(snapshot);
    }
    function setDrawMode(modeName) {
      const next = (modeName === 'ray' || modeName === 'hline') && !isDrawingInteractionBlocked() ? modeName : null;
      drawMode = next;
      rayDraft = null;
      rayPreview = null;
      hlinePreviewPrice = null;
      if (next) {
        selectedDrawingId = null;
        selected = null;
        setCursor('crosshair');
        notifySelectionChange();
      } else {
        setCursor('');
      }
      onDrawModeChange?.(drawMode);
      onRayCreateModeChange?.(drawMode === 'ray');
      draw();
    }
    function setRayCreateMode(enabled) {
      setDrawMode(enabled ? 'ray' : null);
    }
    function deleteSelectedDrawing() {
      if (!selectedDrawingId) return false;
      const idx = drawings.findIndex(d => d.id === selectedDrawingId);
      if (idx < 0) { selectedDrawingId = null; notifySelectionChange(); return false; }
      drawings.splice(idx, 1);
      selectedDrawingId = null;
      if (hoveredDrawingId && !drawings.some(d => d.id === hoveredDrawingId)) hoveredDrawingId = null;
      notifySelectionChange();
      notifyDrawings();
      draw();
      return true;
    }
    function draw() {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      if (!width || !height) {
        if (root.requestAnimationFrame && zeroSizeRetries < MAX_ZERO_SIZE_RETRIES) {
          zeroSizeRetries++;
          drawOnFrame();
        }
        return;
      }
      zeroSizeRetries = 0;
      const dpr = root.devicePixelRatio || 1;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const effAxisWidth = dynamicAxisWidth != null ? dynamicAxisWidth : (axisWidth ?? (width < 600 ? 68 : 82));
      plot = Math.max(1, width - effAxisWidth);
      bottom = height - 32;
      const visible = view.visible;
      const stats = summarize(visible);
      publishStats(stats);
      if (onViewChange) {
        const rangeKey = [view.start, view.count, view.slots, view.candles.length, view.candles[0]?.time, view.candles.at(-1)?.time].join('|');
        if (rangeKey !== lastRangeKey) {
          lastRangeKey = rangeKey;
          onViewChange({
            start: view.start,
            count: view.count,
            slots: view.slots,
            candlesLen: view.candles.length,
            candles: view.candles
          });
        }
      }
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
      // Desenhos ancorados em dados (Raio e Linha Horizontal) — após candles/extremos e antes da mira
      const hlineBadges = [];
      if (drawings.length || rayDraft || (drawMode === 'hline' && hlinePreviewPrice != null)) {
        const surfaceColor = color('chart-surface') || '#141e2f';
        const drawAnchor = (ax, ay, strokeColor) => {
          ctx.beginPath();
          ctx.arc(ax, ay, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = surfaceColor;
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = strokeColor;
          ctx.stroke();
        };
        const renderRay = (ray, showAnchors) => {
          const proj = projectRay(ray);
          if (!proj) return;
          const strokeColor = ray.color || RAY_COLOR;
          if (!proj.degenerate) {
            ctx.beginPath();
            ctx.moveTo(proj.x1, proj.y1);
            ctx.lineTo(proj.endX, proj.endY);
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = 2;
            ctx.setLineDash([]);
            ctx.stroke();
          }
          if (showAnchors) {
            drawAnchor(proj.x1, proj.y1, strokeColor);
            if (!proj.degenerate) drawAnchor(proj.x2, proj.y2, strokeColor);
          }
        };
        const renderHline = (price, strokeColor, emphasized, dashed) => {
          const py = priceToY(price);
          if (!Number.isFinite(py) || py < 0 || py > bottom) return;
          ctx.beginPath();
          ctx.setLineDash(dashed ? [5, 4] : []);
          ctx.moveTo(0, py);
          ctx.lineTo(plot, py);
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = emphasized ? 2 : 1.5;
          ctx.stroke();
          ctx.setLineDash([]);
          hlineBadges.push({ py, price, color: strokeColor });
        };
        ctx.save();
        for (const d of drawings) {
          const active = d.id === selectedDrawingId || d.id === hoveredDrawingId;
          if (d.type === 'hline') renderHline(d.price, d.color || HLINE_COLOR, active, false);
          else if (d.type === 'ray') renderRay(d, active);
        }
        if (rayDraft) {
          if (rayPreview) {
            renderRay({ t1: rayDraft.t1, p1: rayDraft.p1, t2: rayPreview.t2, p2: rayPreview.p2, color: RAY_COLOR }, true);
          } else {
            const ax = timeToX(rayDraft.t1), ay = priceToY(rayDraft.p1);
            if (Number.isFinite(ax) && Number.isFinite(ay)) drawAnchor(ax, ay, RAY_COLOR);
          }
        }
        if (drawMode === 'hline' && hlinePreviewPrice != null) {
          renderHline(hlinePreviewPrice, HLINE_COLOR, false, true);
        }
        ctx.restore();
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
      } else if (externalCrosshairIndex != null && visible.length) {
        const extIdx = clamp(externalCrosshairIndex, 0, visible.length - 1);
        ctx.setLineDash([4, 4]);
        line(x(extIdx), 0, x(extIdx), bottom, color('muted'));
        ctx.setLineDash([]);
      }
      if (onCrosshairChange) {
        const nextCrosshair = (usePinned || inside) ? index : null;
        if (nextCrosshair !== lastCrosshairSent) {
          lastCrosshairSent = nextCrosshair;
          onCrosshairChange(nextCrosshair);
        }
      }
      ctx.restore();
      const extraAxisBadges = [];
      const addAxisBadge = badge => {
        if (badge && Number.isFinite(badge.py) && badge.label) {
          extraAxisBadges.push(badge);
        }
      };
      overlay?.({ ctx, width, bottom, plot, low, high, y, addAxisBadge });
      const activeBadges = [];
      for (const b of extraAxisBadges) {
        activeBadges.push({
          py: b.py,
          y: clamp(b.py, 9, bottom - 9),
          label: String(b.label),
          bg: b.bg || color('accent'),
          fg: b.fg || '#ffffff',
          priority: Number.isFinite(b.priority) ? b.priority : 3
        });
      }
      for (const b of hlineBadges) {
        activeBadges.push({
          py: b.py,
          y: clamp(b.py, 9, bottom - 9),
          label: formatPrice(b.price, currency, (high - low) / 5),
          bg: b.color,
          fg: '#ffffff',
          priority: 1
        });
      }
      if (priceY != null) {
        activeBadges.push({
          py: priceY,
          y: clamp(priceY, 9, bottom - 9),
          label: formatPrice(pointerPrice, currency, (high - low) / 5),
          bg: color('accent'),
          fg: color('chart-surface') || color('bg') || '#fff',
          priority: 5
        });
      }
      if (activeBadges.length > 1) {
        const minGap = 18;
        const minY = 9;
        const maxY = Math.max(minY, bottom - 9);
        activeBadges.sort((a, b) => a.y - b.y || b.priority - a.priority);
        for (let i = 1; i < activeBadges.length; i++) {
          if (activeBadges[i].y - activeBadges[i - 1].y < minGap) {
            activeBadges[i].y = activeBadges[i - 1].y + minGap;
          }
        }
        if (activeBadges[activeBadges.length - 1].y > maxY) {
          activeBadges[activeBadges.length - 1].y = maxY;
          for (let i = activeBadges.length - 2; i >= 0; i--) {
            if (activeBadges[i + 1].y - activeBadges[i].y < minGap) {
              activeBadges[i].y = Math.max(minY, activeBadges[i + 1].y - minGap);
            }
          }
        }
        for (let i = 1; i < activeBadges.length; i++) {
          if (activeBadges[i].y - activeBadges[i - 1].y < minGap) {
            activeBadges[i].y = Math.min(maxY, activeBadges[i - 1].y + minGap);
          }
        }
      }
      ctx.save();
      ctx.font = '12.65px system-ui';
      ctx.fillStyle = color('muted');
      let maxLabelW = 0;
      for (let i = 0; i <= 5; i++) {
        const price = low + (high - low) * i / 5;
        const tickY = y(price);
        const label = formatPrice(price, currency, (high - low) / 5);
        if (typeof ctx.measureText === 'function') {
          const wLabel = ctx.measureText(label).width;
          if (Number.isFinite(wLabel) && wLabel > maxLabelW) maxLabelW = wLabel;
        }
        const collidesBadge = activeBadges.some(b => Math.abs(tickY - b.y) < 16);
        if (!collidesBadge) {
          ctx.fillText(label, plot + 5, tickY + 4, width - plot - 6);
        }
      }
      ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const drawOrder = activeBadges.slice().sort((a, b) => a.priority - b.priority);
      for (const b of drawOrder) {
        if (typeof ctx.measureText === 'function') {
          const bw = ctx.measureText(b.label).width;
          if (Number.isFinite(bw) && bw > maxLabelW) maxLabelW = bw;
        }
        ctx.fillStyle = b.bg;
        ctx.fillRect(plot + 1, b.y - 8.5, width - plot - 1, 17);
        ctx.fillStyle = b.fg;
        ctx.fillText(b.label, plot + 4, b.y, width - plot - 6);
      }
      ctx.restore();
      const naturalAxisW = clamp(Math.max(axisWidth ?? 56, Math.ceil(maxLabelW + 14)), 56, 136);
      if (naturalAxisW !== lastMeasuredAxisWidth) {
        lastMeasuredAxisWidth = naturalAxisW;
        onAxisWidthChange?.(naturalAxisW);
        if (dynamicAxisWidth == null && naturalAxisW > effAxisWidth) {
          dynamicAxisWidth = naturalAxisW;
          drawOnFrame();
        }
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
      let firedSync = false;
      const id = root.requestAnimationFrame(() => {
        firedSync = true;
        pendingFrame = null;
        draw();
      });
      if (!firedSync) pendingFrame = id;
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
      if (!currentRange || !view.visible.length || e.button !== 0) return;
      const p = position(e);
      if (p.y < 0 || p.y >= bottom) return;
      if (drawMode && isInPlot(p)) {
        if (e.pointerType !== 'touch') canvas.focus?.({ preventScroll: true });
        if (drawMode === 'hline') {
          const price = yToPrice(p.y);
          const created = { id: 'hline_' + Date.now() + '_' + (++drawingSeq), type: 'hline', price, color: HLINE_COLOR };
          drawings.push(created);
          selectedDrawingId = created.id;
          hlinePreviewPrice = null;
          drawMode = null;
          setCursor('');
          notifySelectionChange();
          onDrawModeChange?.(null);
          onRayCreateModeChange?.(false);
          notifyDrawings();
          draw();
          return;
        }
        const t = xToTime(p.x);
        const price = yToPrice(p.y);
        if (!rayDraft) {
          rayDraft = { t1: t, p1: price };
          rayPreview = e.pointerType === 'touch' ? null : { t2: t, p2: price };
          draw();
        } else {
          const ax = timeToX(rayDraft.t1), ay = priceToY(rayDraft.p1);
          if (Math.hypot(p.x - ax, p.y - ay) < 4) return;
          const created = {
            id: 'ray_' + Date.now() + '_' + (++drawingSeq),
            type: 'ray',
            t1: rayDraft.t1,
            p1: rayDraft.p1,
            t2: t,
            p2: price,
            color: RAY_COLOR
          };
          drawings.push(created);
          selectedDrawingId = created.id;
          rayDraft = null;
          rayPreview = null;
          drawMode = null;
          setCursor('');
          notifySelectionChange();
          onDrawModeChange?.(null);
          onRayCreateModeChange?.(false);
          notifyDrawings();
          draw();
        }
        return;
      }
      if (!navigationEnabled() || points.size >= 2) return;
      if (points.size === 0 && isInPlot(p)) {
        const isTouch = e.pointerType === 'touch';
        const hit = hitTestDrawing(p, isTouch);
        if (hit) {
          const item = drawings[hit.index];
          const prevSelected = selectedDrawingId;
          selectedDrawingId = item.id;
          hoveredDrawingId = isTouch ? null : item.id;
          drawingDrag = hit.kind === 'hline'
            ? { pointerId: e.pointerId, index: hit.index, kind: 'hline', part: 'hline', moved: false, isTouch, startClientX: p.x, startClientY: p.y }
            : {
              pointerId: e.pointerId,
              index: hit.index,
              kind: 'ray',
              part: hit.part,
              startBar: xToBarIndex(p.x),
              startPrice: yToPrice(p.y),
              origBar1: timeToBarIndex(item.t1),
              origP1: item.p1,
              origBar2: timeToBarIndex(item.t2),
              origP2: item.p2,
              moved: false,
              isTouch,
              startClientX: p.x,
              startClientY: p.y
            };
          canvas.setPointerCapture(e.pointerId);
          if (!isTouch) canvas.focus?.({ preventScroll: true });
          setCursor(hit.kind === 'hline' ? 'ns-resize' : 'grabbing');
          if (prevSelected !== selectedDrawingId) notifySelectionChange();
          draw();
          return;
        }
        if (selectedDrawingId) {
          selectedDrawingId = null;
          notifySelectionChange();
          draw();
        }
      }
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
      if (drawMode) {
        hover = null;
        if (e.pointerType !== 'touch') {
          if (drawMode === 'hline') {
            hlinePreviewPrice = isInPlot(p) ? yToPrice(p.y) : null;
          } else if (rayDraft && isInPlot(p)) {
            rayPreview = { t2: xToTime(p.x), p2: yToPrice(p.y) };
          }
          setCursor('crosshair');
          drawOnFrame();
        }
        return;
      }
      if (drawingDrag && e.pointerId === drawingDrag.pointerId) {
        hover = null;
        if (drawingDrag.isTouch && !drawingDrag.moved &&
            Math.hypot(p.x - drawingDrag.startClientX, p.y - drawingDrag.startClientY) < 6) {
          return;
        }
        const item = drawings[drawingDrag.index];
        if (item) {
          const clamped = withinPlot(p);
          const curPrice = yToPrice(clamped.y);
          if (drawingDrag.kind === 'hline') {
            item.price = curPrice;
          } else {
            const curBar = xToBarIndex(clamped.x);
            if (drawingDrag.part === 'a') {
              item.t1 = barIndexToTime(curBar);
              item.p1 = curPrice;
            } else if (drawingDrag.part === 'b') {
              item.t2 = barIndexToTime(curBar);
              item.p2 = curPrice;
            } else {
              const dBar = curBar - drawingDrag.startBar;
              const dPrice = curPrice - drawingDrag.startPrice;
              item.t1 = barIndexToTime(drawingDrag.origBar1 + dBar);
              item.p1 = nonNegative ? Math.max(0, drawingDrag.origP1 + dPrice) : drawingDrag.origP1 + dPrice;
              item.t2 = barIndexToTime(drawingDrag.origBar2 + dBar);
              item.p2 = nonNegative ? Math.max(0, drawingDrag.origP2 + dPrice) : drawingDrag.origP2 + dPrice;
            }
          }
          drawingDrag.moved = true;
          drawOnFrame();
        }
        return;
      }
      hover = e.pointerType === 'touch' ? null : p;
      if (!points.size && e.pointerType !== 'touch' && navigationEnabled()) {
        const hit = hitTestDrawing(p, false);
        const nextHoverId = hit ? hit.id : null;
        if (nextHoverId !== hoveredDrawingId) hoveredDrawingId = nextHoverId;
        setCursor(hit ? (hit.kind === 'hline' ? 'ns-resize' : hit.part === 'body' ? 'grab' : 'pointer') : '');
      }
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
      if (drawingDrag && e.pointerId === drawingDrag.pointerId) {
        const moved = drawingDrag.moved;
        drawingDrag = null;
        setCursor(hoveredDrawingId ? 'grab' : '');
        if (moved) notifyDrawings();
        draw();
        return;
      }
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
    canvas.addEventListener('contextmenu', e => {
      e.preventDefault();
      if (drawMode || rayDraft) setDrawMode(null);
    });
    const select = panel.querySelector('[data-scale]');
    select.value = scale;
    function setScale(value, redraw = draw) {
      if (value === 'manual' && !manual) manual = currentRange;
      const changed = scale !== value;
      scale = value;
      select.value = value;
      if (changed) onScaleChange?.(scale);
      redraw();
    }
    select.addEventListener('change', () => setScale(select.value));
    panel.querySelector('[data-mode]')?.addEventListener('change', e => { mode = e.target.value; draw(); });
    function goToNow() { selected = null; hover = null; lastTap = null; view.now(); }
    panel.querySelector('[data-now]').addEventListener('click', () => { goToNow(); draw(); });
    canvas.addEventListener('keydown', e => {
      canvas.removeAttribute?.('data-pointer-focus');
      if (isEditableElement(e.target) || isEditableElement(root.document?.activeElement)) return;
      if (e.key === 'Escape') {
        if (rayDraft) {
          rayDraft = null;
          rayPreview = null;
        } else if (drawMode) {
          setDrawMode(null);
          e.preventDefault();
          return;
        } else {
          const hadSelected = selectedDrawingId != null;
          selectedDrawingId = null;
          if (hadSelected) notifySelectionChange();
          selected = null;
          hover = null;
          lastTap = null;
        }
      }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedDrawingId) {
        deleteSelectedDrawing();
        e.preventDefault();
        return;
      }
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
    const stageEl = panel.querySelector?.('.preev__v2-stage') || null;
    const observer = typeof root.ResizeObserver === 'function'
      ? new root.ResizeObserver(() => {
        zeroSizeRetries = 0;
        drawOnFrame();
      })
      : null;
    observer?.observe(canvas);
    if (stageEl && stageEl !== canvas) observer?.observe(stageEl);
    if (panel && panel !== canvas && panel !== stageEl) observer?.observe(panel);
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
          const scaleChanged = scale !== 'auto';
          scale = 'auto';
          select.value = scale;
          if (scaleChanged) onScaleChange?.(scale);
        }
        zeroSizeRetries = 0;
        draw();
      },
      draw,
      resize() { zeroSizeRetries = 0; draw(); },
      getLogicalRange() {
        return {
          start: view.start,
          count: view.count,
          slots: view.slots,
          candlesLen: view.candles.length
        };
      },
      getCandles() { return view.candles; },
      applyRangeAction(action) {
        if (!action || !view.candles.length) return;
        if (action.type === 'pan' && Number.isFinite(action.start)) {
          view.pan(action.start);
          drawOnFrame();
        } else if (action.type === 'zoom' && Number.isFinite(action.count) && Number.isFinite(action.anchor) && Number.isFinite(action.ratio)) {
          view.zoom(action.count, action.anchor, action.ratio);
          drawOnFrame();
        }
      },
      setAxisWidth(nextWidth) {
        const normalized = Number.isFinite(nextWidth) && nextWidth > 0 ? Math.round(nextWidth) : null;
        if (normalized === dynamicAxisWidth) return;
        dynamicAxisWidth = normalized;
        draw();
      },
      getAxisWidth() {
        return dynamicAxisWidth != null ? dynamicAxisWidth : (axisWidth ?? (width < 600 ? 63 : 82));
      },
      setExternalCrosshair(relIndex) {
        const normalized = Number.isFinite(relIndex) ? relIndex : null;
        if (normalized === externalCrosshairIndex) return;
        externalCrosshairIndex = normalized;
        drawOnFrame();
      },
      setDrawings(nextList) {
        drawings = Array.isArray(nextList)
          ? nextList.reduce((acc, item) => {
            if (item && item.type === 'ray' && [item.t1, item.p1, item.t2, item.p2].every(Number.isFinite)) {
              acc.push({ id: item.id || ('ray_' + (++drawingSeq)), type: 'ray', t1: item.t1, p1: item.p1, t2: item.t2, p2: item.p2, color: item.color || RAY_COLOR });
            } else if (item && item.type === 'hline' && Number.isFinite(item.price)) {
              acc.push({ id: item.id || ('hline_' + (++drawingSeq)), type: 'hline', price: item.price, color: item.color || HLINE_COLOR });
            }
            return acc;
          }, [])
          : [];
        if (selectedDrawingId && !drawings.some(d => d.id === selectedDrawingId)) {
          selectedDrawingId = null;
          notifySelectionChange();
        }
        if (hoveredDrawingId && !drawings.some(d => d.id === hoveredDrawingId)) hoveredDrawingId = null;
        draw();
      },
      getDrawings() { return drawings.map(d => ({ ...d })); },
      setRays(nextRays) { this.setDrawings(nextRays); },
      getRays() { return this.getDrawings(); },
      setDrawMode,
      getDrawMode() { return drawMode; },
      setRayCreateMode,
      isRayCreateMode() { return drawMode === 'ray'; },
      getSelectedDrawingId() { return selectedDrawingId; },
      getSelectedDrawing() {
        const item = selectedDrawingId ? drawings.find(d => d.id === selectedDrawingId) || null : null;
        return item ? { ...item } : null;
      },
      getSelectedRayId() { return selectedDrawingId; },
      clearDrawingSelection,
      deleteSelectedDrawing,
      deleteSelectedRay: deleteSelectedDrawing,
      clearDrawings() {
        if (!drawings.length) return;
        const hadSelected = selectedDrawingId != null;
        drawings = [];
        selectedDrawingId = null;
        hoveredDrawingId = null;
        if (hadSelected) notifySelectionChange();
        notifyDrawings();
        draw();
      },
      clearRays() { this.clearDrawings(); },
      projectRay,
      destroy() {
        clearInspect();
        if (pendingFrame != null) root.cancelAnimationFrame?.(pendingFrame);
        root.removeEventListener?.('PriceAlertTriggered', protectAlertPulse);
        observer?.disconnect();
      }
    };
  }

  const api = { Viewport, mount, formatPrice };
  if (typeof module === 'object') module.exports = api;
  else root.ConverterChartView = api;
})(globalThis);
