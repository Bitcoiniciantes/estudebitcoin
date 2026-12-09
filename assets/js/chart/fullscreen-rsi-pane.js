(function (root) {
  'use strict';

  const RSI_PERIOD = 14;
  const MIN_CANDLES = RSI_PERIOD + 1; // 15 fechamentos = 14 variações
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));

  function computeRsiFromAvgs(avgGain, avgLoss) {
    if (!Number.isFinite(avgGain) || !Number.isFinite(avgLoss)) return null;
    if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
    return 100 - 100 / (1 + avgGain / avgLoss);
  }

  /**
   * Fórmula obrigatória no candle aberto (a cada tick), sem mutar o estado fechado.
   */
  function applyOpenCandleTick(prevAvgGain, prevAvgLoss, prevClose, ultimoPreco) {
    if (![prevAvgGain, prevAvgLoss, prevClose, ultimoPreco].every(Number.isFinite)) {
      return { avgGain: null, avgLoss: null, rsi: null };
    }
    const delta = ultimoPreco - prevClose;
    const ganho = Math.max(delta, 0);
    const perda = Math.max(-delta, 0);
    const avgGain = (prevAvgGain * (RSI_PERIOD - 1) + ganho) / RSI_PERIOD;
    const avgLoss = (prevAvgLoss * (RSI_PERIOD - 1) + perda) / RSI_PERIOD;
    return {
      avgGain,
      avgLoss,
      rsi: computeRsiFromAvgs(avgGain, avgLoss)
    };
  }

  /**
   * Calcula série completa de RSI 14 (Wilder) para um array de fechamentos fechados.
   * Requer >= 15 fechamentos (14 variações). Retorna valores alinhados ao índice.
   */
  function computeWilderRsiSeries(closes) {
    const n = Array.isArray(closes) ? closes.length : 0;
    const values = new Array(n).fill(null);
    if (n < MIN_CANDLES) {
      return {
        ready: false,
        values,
        current: null,
        avgGain: null,
        avgLoss: null,
        lastClose: n > 0 && Number.isFinite(closes[n - 1]) ? closes[n - 1] : null
      };
    }
    for (let i = 0; i < n; i++) {
      if (typeof closes[i] !== 'number' || !Number.isFinite(closes[i])) {
        return { ready: false, values: new Array(n).fill(null), current: null, avgGain: null, avgLoss: null, lastClose: null };
      }
    }
    let gainSum = 0;
    let lossSum = 0;
    for (let i = 1; i <= RSI_PERIOD; i++) {
      const delta = closes[i] - closes[i - 1];
      if (delta > 0) gainSum += delta;
      else if (delta < 0) lossSum += -delta;
    }
    let avgGain = gainSum / RSI_PERIOD;
    let avgLoss = lossSum / RSI_PERIOD;
    values[RSI_PERIOD] = computeRsiFromAvgs(avgGain, avgLoss);

    for (let i = RSI_PERIOD + 1; i < n; i++) {
      const delta = closes[i] - closes[i - 1];
      const ganho = Math.max(delta, 0);
      const perda = Math.max(-delta, 0);
      avgGain = (avgGain * (RSI_PERIOD - 1) + ganho) / RSI_PERIOD;
      avgLoss = (avgLoss * (RSI_PERIOD - 1) + perda) / RSI_PERIOD;
      values[i] = computeRsiFromAvgs(avgGain, avgLoss);
    }

    return {
      ready: true,
      values,
      current: values[n - 1],
      avgGain,
      avgLoss,
      lastClose: closes[n - 1]
    };
  }

  /**
   * Motor incremental com estado fechado congelado (prevAvgGain, prevAvgLoss, prevClose)
   * para garantir zero deriva em múltiplos ticks do mesmo candle aberto.
   */
  class WilderRsiEngine {
    constructor() {
      this.reset();
    }

    reset() {
      this._closedState = null;
      this._values = [];
      this._valueByTime = new Map();
      this._ready = false;
      this._current = null;
    }

    getClosedState() {
      if (!this._closedState) return null;
      return {
        prevAvgGain: this._closedState.prevAvgGain,
        prevAvgLoss: this._closedState.prevAvgLoss,
        prevClose: this._closedState.prevClose,
        closedCount: this._closedState.closedCount,
        lastClosedTime: this._closedState.lastClosedTime
      };
    }

    update(candles) {
      const list = Array.isArray(candles) ? candles : [];
      const n = list.length;
      if (n < MIN_CANDLES) {
        this.reset();
        return {
          ready: false,
          values: new Array(n).fill(null),
          valueByTime: new Map(),
          current: null
        };
      }

      const firstTime = list[0]?.time;
      const lastClosed = list[n - 2];
      const openCandle = list[n - 1];
      if (!Number.isFinite(lastClosed?.close) || !Number.isFinite(openCandle?.close)) {
        this.reset();
        return {
          ready: false,
          values: new Array(n).fill(null),
          valueByTime: new Map(),
          current: null
        };
      }

      const st = this._closedState;
      const sameOpenCandle = Boolean(
        st &&
        st.totalLen === n &&
        st.firstTime === firstTime &&
        st.lastClosedTime === lastClosed.time &&
        st.prevClose === lastClosed.close &&
        st.openTime === openCandle.time
      );

      if (!sameOpenCandle) {
        // Recomputa estado fechado de 0 .. n-2 e congela prevAvgGain, prevAvgLoss, prevClose
        const values = new Array(n).fill(null);
        const valueByTime = new Map();

        if (n === MIN_CANDLES) {
          // 14 candles fechados (13 variações) + 1 candle aberto completando a 14ª variação
          let sumGain13 = 0;
          let sumLoss13 = 0;
          for (let i = 1; i < n - 1; i++) {
            const cCurr = list[i]?.close;
            const cPrev = list[i - 1]?.close;
            if (!Number.isFinite(cCurr) || !Number.isFinite(cPrev)) {
              this.reset();
              return { ready: false, values: new Array(n).fill(null), valueByTime: new Map(), current: null };
            }
            const d = cCurr - cPrev;
            if (d > 0) sumGain13 += d;
            else if (d < 0) sumLoss13 += -d;
          }
          this._closedState = {
            mode: 'initial14',
            totalLen: n,
            closedCount: n - 1,
            firstTime,
            lastClosedTime: lastClosed.time,
            openTime: openCandle.time,
            prevClose: lastClosed.close,
            sumGain13,
            sumLoss13,
            prevAvgGain: null,
            prevAvgLoss: null
          };
          this._values = values;
          this._valueByTime = valueByTime;
        } else {
          // >= 15 candles fechados (0 .. n-2) + 1 candle aberto (n-1)
          let gainSum = 0;
          let lossSum = 0;
          for (let i = 1; i <= RSI_PERIOD; i++) {
            const cCurr = list[i]?.close;
            const cPrev = list[i - 1]?.close;
            if (!Number.isFinite(cCurr) || !Number.isFinite(cPrev)) {
              this.reset();
              return { ready: false, values: new Array(n).fill(null), valueByTime: new Map(), current: null };
            }
            const d = cCurr - cPrev;
            if (d > 0) gainSum += d;
            else if (d < 0) lossSum += -d;
          }
          let avgGain = gainSum / RSI_PERIOD;
          let avgLoss = lossSum / RSI_PERIOD;
          const firstRsi = computeRsiFromAvgs(avgGain, avgLoss);
          values[RSI_PERIOD] = firstRsi;
          if (list[RSI_PERIOD]?.time != null && firstRsi != null) {
            valueByTime.set(list[RSI_PERIOD].time, firstRsi);
          }

          for (let i = RSI_PERIOD + 1; i <= n - 2; i++) {
            const cCurr = list[i]?.close;
            const cPrev = list[i - 1]?.close;
            if (!Number.isFinite(cCurr) || !Number.isFinite(cPrev)) {
              this.reset();
              return { ready: false, values: new Array(n).fill(null), valueByTime: new Map(), current: null };
            }
            const d = cCurr - cPrev;
            const g = Math.max(d, 0);
            const l = Math.max(-d, 0);
            avgGain = (avgGain * (RSI_PERIOD - 1) + g) / RSI_PERIOD;
            avgLoss = (avgLoss * (RSI_PERIOD - 1) + l) / RSI_PERIOD;
            const r = computeRsiFromAvgs(avgGain, avgLoss);
            values[i] = r;
            if (list[i]?.time != null && r != null) {
              valueByTime.set(list[i].time, r);
            }
          }

          this._closedState = {
            mode: 'wilder',
            totalLen: n,
            closedCount: n - 1,
            firstTime,
            lastClosedTime: lastClosed.time,
            openTime: openCandle.time,
            prevAvgGain: avgGain,
            prevAvgLoss: avgLoss,
            prevClose: lastClosed.close
          };
          this._values = values;
          this._valueByTime = valueByTime;
        }
      }

      // Avalia o candle aberto (n-1) a partir do estado fechado congelado — NUNCA persiste o tick
      const frozen = this._closedState;
      let openRsi = null;
      if (frozen.mode === 'initial14') {
        const delta = openCandle.close - frozen.prevClose;
        const ganho = Math.max(delta, 0);
        const perda = Math.max(-delta, 0);
        const avgGain = (frozen.sumGain13 + ganho) / RSI_PERIOD;
        const avgLoss = (frozen.sumLoss13 + perda) / RSI_PERIOD;
        openRsi = computeRsiFromAvgs(avgGain, avgLoss);
      } else {
        openRsi = applyOpenCandleTick(
          frozen.prevAvgGain,
          frozen.prevAvgLoss,
          frozen.prevClose,
          openCandle.close
        ).rsi;
      }

      this._values[n - 1] = openRsi;
      if (openCandle.time != null && openRsi != null) {
        this._valueByTime.set(openCandle.time, openRsi);
      }
      this._ready = Number.isFinite(openRsi);
      this._current = this._ready ? openRsi : null;

      return {
        ready: this._ready,
        values: this._values,
        valueByTime: this._valueByTime,
        current: this._current
      };
    }
  }

  function formatRsiValue(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '';
    return val.toFixed(2).replace('.', ',');
  }

  function mount(hostEl, {
    themeEl,
    axisWidth = 56,
    onRangeChange,
    onCrosshairChange,
    onAxisWidthChange
  } = {}) {
    if (!hostEl) return null;
    const doc = hostEl.ownerDocument || root.document;
    const canvas = doc.createElement('canvas');
    canvas.className = 'preev__fs-rsi-canvas';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Indicador RSI 14 em tela cheia');
    hostEl.replaceChildren(canvas);

    const ctx = canvas.getContext('2d');
    const engine = new WilderRsiEngine();

    let destroyed = false;
    let pendingFrame = null;
    let syncedAxisWidth = axisWidth;
    let lastMeasuredAxisWidth = 0;

    let allCandles = [];
    let viewCandles = [];
    let isLoading = false;
    let rsiResult = { ready: false, values: [], valueByTime: new Map(), current: null };
    let logicalRange = { start: 0, count: 80, slots: 80, candlesLen: 0 };

    let externalCrosshairIndex = null; // índice dentro da janela visível (0..visible.length-1)
    let localHover = null; // { x, y }
    let dragState = null;

    function isLightTheme() {
      const el = themeEl || hostEl;
      return el?.dataset?.chartTheme === 'light';
    }

    function cssVar(name, fallback) {
      const el = themeEl || hostEl;
      const val = root.getComputedStyle?.(el)?.getPropertyValue('--' + name)?.trim();
      return val || fallback;
    }

    function measureRequiredAxisWidth() {
      ctx.save();
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Consolas, monospace';
      const sample = rsiResult.ready && Number.isFinite(rsiResult.current)
        ? formatRsiValue(rsiResult.current)
        : '100,00';
      const wSample = typeof ctx.measureText === 'function' ? ctx.measureText(sample).width : 40;
      const wMax = typeof ctx.measureText === 'function' ? ctx.measureText('100,00').width : 42;
      ctx.restore();
      return Math.ceil(Math.max(wSample, wMax) + 14);
    }

    function notifyAxisWidthIfChanged() {
      if (destroyed || !onAxisWidthChange) return;
      const measured = measureRequiredAxisWidth();
      if (measured !== lastMeasuredAxisWidth) {
        lastMeasuredAxisWidth = measured;
        onAxisWidthChange(measured);
      }
    }

    function visibleSlice() {
      const startInt = Math.round(logicalRange.start);
      const count = Math.max(1, Math.round(logicalRange.count));
      return {
        startInt,
        visible: viewCandles.slice(Math.max(0, startInt), Math.max(0, startInt) + count)
      };
    }

    function geometryMetrics() {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return null;
      const effAxis = Math.max(40, Number.isFinite(syncedAxisWidth) ? syncedAxisWidth : (width < 600 ? 63 : 82));
      const plot = Math.max(1, width - effAxis);
      const dataWidth = plot - Math.min(16, plot * 0.04);
      const slots = Math.max(1, logicalRange.slots || Math.min(logicalRange.count || 1, viewCandles.length || 1));
      const step = dataWidth / slots;
      const candleOffset = Math.round(logicalRange.start) - logicalRange.start;
      return { width, height, plot, dataWidth, slots, step, candleOffset };
    }

    function draw() {
      if (destroyed) return;
      const metrics = geometryMetrics();
      if (!metrics) return;
      const { width, height, plot, dataWidth, step, candleOffset } = metrics;

      const dpr = root.devicePixelRatio || 1;
      const targetW = Math.round(width * dpr);
      const targetH = Math.round(height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const light = isLightTheme();
      const gridColor = cssVar('grid', light ? '#dce5ef' : '#2b374a');
      const mutedColor = cssVar('muted', light ? '#465b74' : '#a5b4ca');
      const inkColor = cssVar('chart-ink', light ? '#172338' : '#edf3fc');
      const surfaceColor = cssVar('chart-surface', light ? '#ffffff' : '#141e2f');
      const rsiLineColor = light ? '#7c3aed' : '#a855f7';
      const badgeNeutralBg = light ? '#7c3aed' : '#9333ea';
      const badgeOverboughtBg = light ? '#dc2626' : '#ef4444';
      const badgeOversoldBg = light ? '#059669' : '#10b981';

      const padTop = 12;
      const padBottom = 10;
      const innerH = Math.max(1, height - padTop - padBottom);
      const yOf = val => padTop + ((100 - val) / 100) * innerH;
      const xOf = idx => (idx + 0.5 + candleOffset) * step;

      // Separador da escala direita (alinhado ao pixel com o gráfico principal)
      ctx.save();
      ctx.globalAlpha = 0.6;
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plot, 0);
      ctx.lineTo(plot, height);
      ctx.stroke();
      ctx.restore();

      // Linhas horizontais de referência (70, 50, 30)
      const drawRefLine = (level, dash, alpha) => {
        const y = Math.round(yOf(level)) + 0.5;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = mutedColor;
        ctx.lineWidth = 1;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plot, y);
        ctx.stroke();
        ctx.restore();
      };
      drawRefLine(70, [4, 4], light ? 0.45 : 0.42);
      drawRefLine(50, [2, 4], light ? 0.24 : 0.22);
      drawRefLine(30, [4, 4], light ? 0.45 : 0.42);

      // Rótulos fixos na escala direita (0–100), ocultando o que colidiria com a etiqueta atual
      const currentBadgeY = rsiResult.ready && Number.isFinite(rsiResult.current)
        ? clamp(yOf(rsiResult.current), 10, height - 10)
        : null;
      ctx.save();
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillStyle = mutedColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const axisLabels = height >= 145 ? [100, 70, 50, 30, 0] : [70, 50, 30];
      for (const lvl of axisLabels) {
        const ly = clamp(yOf(lvl), 8, height - 8);
        if (currentBadgeY != null && Math.abs(ly - currentBadgeY) < 15) continue;
        ctx.fillText(String(lvl), plot + 6, ly, width - plot - 8);
      }
      ctx.restore();

      // Estado insuficiente (< 15 candles): aviso centralizado, sem linha e sem etiqueta
      if (!rsiResult.ready) {
        ctx.save();
        ctx.font = '600 11px system-ui, sans-serif';
        ctx.fillStyle = mutedColor;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText('RSI 14', 8, 5);
        if (!isLoading) {
          ctx.font = '600 13px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('Dados insuficientes', plot / 2, height / 2);
        }
        ctx.restore();
        notifyAxisWidthIfChanged();
        return;
      }

      // Mapeia valores do RSI para a janela visível (com 1 ponto extra nas bordas para continuidade)
      const { startInt, visible } = visibleSlice();
      const mapRsiAt = viewIdx => {
        if (viewIdx < 0 || viewIdx >= viewCandles.length) return null;
        const c = viewCandles[viewIdx];
        if (!c) return null;
        const val = rsiResult.valueByTime.get(c.time);
        return typeof val === 'number' && Number.isFinite(val) ? val : null;
      };

      // Curva do RSI (roxa)
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, plot, height);
      ctx.clip();

      ctx.strokeStyle = rsiLineColor;
      ctx.lineWidth = 1.8;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      let drawing = false;
      const fromRel = startInt > 0 ? -1 : 0;
      const toRel = Math.min(visible.length, viewCandles.length - startInt);
      for (let rel = fromRel; rel <= toRel; rel++) {
        const val = mapRsiAt(startInt + rel);
        if (val == null) {
          drawing = false;
          continue;
        }
        const px = xOf(rel);
        const py = yOf(val);
        if (!drawing) {
          ctx.moveTo(px, py);
          drawing = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();

      // Crosshair sincronizado (do gráfico principal ou do próprio painel RSI)
      let activeRel = null;
      if (localHover && localHover.x >= 0 && localHover.x < plot && visible.length) {
        activeRel = clamp(Math.floor((localHover.x / dataWidth) * metrics.slots - candleOffset), 0, visible.length - 1);
      } else if (externalCrosshairIndex != null && visible.length) {
        activeRel = clamp(externalCrosshairIndex, 0, visible.length - 1);
      }

      let hoveredRsi = null;
      if (activeRel != null && visible.length) {
        const cx = xOf(activeRel);
        hoveredRsi = mapRsiAt(startInt + activeRel);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = mutedColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, height);
        ctx.stroke();
        if (localHover && localHover.y >= 0 && localHover.y <= height) {
          ctx.beginPath();
          ctx.moveTo(0, localHover.y);
          ctx.lineTo(plot, localHover.y);
          ctx.stroke();
        }
        ctx.setLineDash([]);
        if (hoveredRsi != null) {
          ctx.beginPath();
          ctx.arc(cx, yOf(hoveredRsi), 3.5, 0, Math.PI * 2);
          ctx.fillStyle = rsiLineColor;
          ctx.fill();
          ctx.strokeStyle = surfaceColor;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.restore();
      }
      ctx.restore();

      // Cabeçalho discreto no canto superior esquerdo
      ctx.save();
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = mutedColor;
      ctx.fillText('RSI 14', 8, 5);
      const displayVal = hoveredRsi != null ? hoveredRsi : rsiResult.current;
      if (displayVal != null) {
        ctx.fillStyle = displayVal > 70 ? badgeOverboughtBg : displayVal < 30 ? badgeOversoldBg : rsiLineColor;
        ctx.font = '700 11px ui-monospace, SFMono-Regular, Consolas, monospace';
        ctx.fillText(formatRsiValue(displayVal), 48, 5);
      }
      ctx.restore();

      // Etiqueta de valor atual à direita (roxo 30–70, vermelho > 70, verde < 30)
      if (rsiResult.current != null && Number.isFinite(rsiResult.current)) {
        const val = rsiResult.current;
        const bg = val > 70 ? badgeOverboughtBg : val < 30 ? badgeOversoldBg : badgeNeutralBg;
        const text = formatRsiValue(val);
        const by = clamp(yOf(val), 10, height - 10);
        ctx.save();
        ctx.fillStyle = bg;
        ctx.fillRect(plot + 1, by - 9, width - plot - 2, 18);
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 11px ui-monospace, SFMono-Regular, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, (plot + width) / 2, by, width - plot - 6);
        ctx.restore();
      }

      // Etiqueta do crosshair Y local (quando o cursor está sobre o painel RSI)
      if (localHover && localHover.y >= padTop && localHover.y <= height - padBottom && localHover.x < plot) {
        const levelVal = clamp(100 - ((localHover.y - padTop) / innerH) * 100, 0, 100);
        const by = clamp(localHover.y, 10, height - 10);
        ctx.save();
        ctx.fillStyle = inkColor;
        ctx.fillRect(plot + 1, by - 8.5, width - plot - 2, 17);
        ctx.fillStyle = surfaceColor;
        ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(formatRsiValue(levelVal), (plot + width) / 2, by, width - plot - 6);
        ctx.restore();
      }

      notifyAxisWidthIfChanged();
    }

    function drawOnFrame() {
      if (destroyed) return;
      if (!root.requestAnimationFrame) { draw(); return; }
      if (pendingFrame != null) return;
      pendingFrame = root.requestAnimationFrame(() => {
        pendingFrame = null;
        draw();
      });
    }

    function pointerPos(e) {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    function onWheel(e) {
      const metrics = geometryMetrics();
      if (!metrics || !viewCandles.length || !onRangeChange) return;
      const factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? metrics.dataWidth : 1;
      const dx = (e.deltaX || 0) * factor;
      const dy = (e.deltaY || 0) * factor;
      if (!dx && !dy) return;
      e.preventDefault();
      if (!e.ctrlKey && Math.abs(dx) > Math.abs(dy)) {
        onRangeChange({
          type: 'pan',
          start: logicalRange.start + (dx / metrics.dataWidth) * metrics.slots
        });
      } else {
        const p = pointerPos(e);
        const ratio = clamp(p.x / metrics.dataWidth, 0, 1);
        const zoom = Math.exp(clamp(dy, -250, 250) * 0.003);
        onRangeChange({
          type: 'zoom',
          count: logicalRange.count * zoom,
          anchor: logicalRange.start + ratio * logicalRange.count,
          ratio
        });
      }
    }

    function onPointerDown(e) {
      if (e.button !== 0 || !viewCandles.length) return;
      const p = pointerPos(e);
      const metrics = geometryMetrics();
      if (!metrics || p.x < 0 || p.x >= metrics.plot) return;
      dragState = { pointerId: e.pointerId, startX: p.x, origStart: logicalRange.start };
      try { canvas.setPointerCapture(e.pointerId); } catch {}
    }

    function onPointerMove(e) {
      const p = pointerPos(e);
      const metrics = geometryMetrics();
      if (!metrics) return;
      if (dragState && e.pointerId === dragState.pointerId && onRangeChange) {
        const dx = p.x - dragState.startX;
        onRangeChange({
          type: 'pan',
          start: dragState.origStart - (dx / metrics.dataWidth) * metrics.slots
        });
      }
      if (e.pointerType !== 'touch' && p.x >= 0 && p.x < metrics.plot && p.y >= 0 && p.y <= metrics.height) {
        localHover = p;
        const { visible } = visibleSlice();
        const rel = visible.length
          ? clamp(Math.floor((p.x / metrics.dataWidth) * metrics.slots - metrics.candleOffset), 0, visible.length - 1)
          : null;
        onCrosshairChange?.(rel);
      } else {
        localHover = null;
        onCrosshairChange?.(null);
      }
      drawOnFrame();
    }

    function endDrag(e) {
      if (dragState && e.pointerId === dragState.pointerId) {
        dragState = null;
      }
    }

    function onPointerLeave() {
      localHover = null;
      onCrosshairChange?.(null);
      drawOnFrame();
    }

    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('lostpointercapture', endDrag);
    canvas.addEventListener('pointerleave', onPointerLeave);

    const observer = typeof root.ResizeObserver === 'function'
      ? new root.ResizeObserver(() => drawOnFrame())
      : null;
    observer?.observe(hostEl);

    return {
      setCandles(fullCandles, chartViewCandles, { loading = false } = {}) {
        if (destroyed) return;
        allCandles = Array.isArray(fullCandles) ? fullCandles : [];
        viewCandles = Array.isArray(chartViewCandles) ? chartViewCandles : allCandles;
        isLoading = Boolean(loading) && allCandles.length === 0;
        rsiResult = engine.update(allCandles);
        drawOnFrame();
      },
      setLogicalRange(range) {
        if (destroyed || !range) return;
        logicalRange = {
          start: range.start,
          count: range.count,
          slots: range.slots,
          candlesLen: range.candlesLen
        };
        drawOnFrame();
      },
      setExternalCrosshair(relIndex) {
        if (destroyed) return;
        externalCrosshairIndex = relIndex;
        drawOnFrame();
      },
      setAxisWidth(w) {
        if (destroyed) return;
        if (Number.isFinite(w) && w > 0 && w !== syncedAxisWidth) {
          syncedAxisWidth = w;
          drawOnFrame();
        }
      },
      measureAxisWidth: measureRequiredAxisWidth,
      getResult() {
        return rsiResult;
      },
      resize() {
        if (destroyed) return;
        draw();
      },
      draw,
      destroy() {
        if (destroyed) return;
        destroyed = true;
        if (pendingFrame != null) {
          root.cancelAnimationFrame?.(pendingFrame);
          pendingFrame = null;
        }
        observer?.disconnect();
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', endDrag);
        canvas.removeEventListener('pointercancel', endDrag);
        canvas.removeEventListener('lostpointercapture', endDrag);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        engine.reset();
        allCandles = [];
        viewCandles = [];
        hostEl.replaceChildren();
      }
    };
  }

  const api = {
    RSI_PERIOD,
    MIN_CANDLES,
    computeRsiFromAvgs,
    applyOpenCandleTick,
    computeWilderRsiSeries,
    WilderRsiEngine,
    formatRsiValue,
    mount
  };

  if (typeof module === 'object') module.exports = api;
  else root.FullscreenRsiPane = api;
})(globalThis);
