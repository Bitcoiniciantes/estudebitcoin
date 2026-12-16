/* =====================================================================
   CARD: PSICOLOGIA DE CICLO × MERCADO REAL (NUPL OVERLAY)
   ---------------------------------------------------------------------
   Duas camadas em <canvas>:
     1) referência (fundo)  — curva estilizada do ciclo psicológico
     2) mercado (frente)    — preço real do BTC com eixo X em 2 segmentos
   Dados: dados/nupl.json (NUPL + preço diário) e Binance klines 1d.
   ===================================================================== */
window.BIWidgets = window.BIWidgets || {};

window.BIWidgets.cyclePsychology = async function () {
  'use strict';

  var root = document.getElementById('cycle-psychology-root');
  if (!root) return;

  /* ------------------------------------------------------------------ */
  /* Constantes de calibração                                            */
  /* ------------------------------------------------------------------ */
  var DAY = 86400000;
  var STALE_WARN_DAYS = 3;   // > 72h: badge de aviso
  var STALE_HIDE_DAYS = 7;   // > 7 dias: sem marcador / sem fase
  var CACHE_KEY = 'eb_cp_klines_v1';
  var CACHE_TTL = 6 * 3600000;
  var KLINE_LIMIT = 1000;
  var ATH_CONFIRM_RATIO = 1.005;
  var ATH_CONFIRM_DAYS = 3;
  var DEBUG_BOUNDS = false;
  // Fundo deste ciclo: 21/11/2022 (mínima de fechamento do bear de 2022).
  var CYCLE_BOTTOM_DATE = '2022-11-21';

  // Área útil da curva de referência, normalizada (0..1) dentro do plot.
  var PLOT = { xStart: 0.055, xPeak: 0.660, xEnd: 0.958, yTop: 0.955, yBottom: 0.045 };

  // Fases na ordem do ciclo (subida → topo → queda → recomeço).
  var PHASES = [
    { key: 'disbelief',    en: 'Disbelief',    pt: 'Descrença',   x: 0.055, y: 0.100, side: 'rise' },
    { key: 'hope',         en: 'Hope',         pt: 'Esperança',   x: 0.135, y: 0.260, side: 'rise' },
    { key: 'optimism',     en: 'Optimism',     pt: 'Otimismo',    x: 0.255, y: 0.470, side: 'rise' },
    { key: 'belief',       en: 'Belief',       pt: 'Crença',      x: 0.400, y: 0.670, side: 'rise' },
    { key: 'thrill',       en: 'Thrill',       pt: 'Entusiasmo',  x: 0.540, y: 0.840, side: 'rise' },
    { key: 'euphoria',     en: 'Euphoria',     pt: 'Euforia',     x: 0.660, y: 0.960, side: 'rise' },
    { key: 'complacency',  en: 'Complacency',  pt: 'Complacência',x: 0.712, y: 0.900, side: 'fall' },
    { key: 'anxiety',      en: 'Anxiety',      pt: 'Ansiedade',   x: 0.752, y: 0.755, side: 'fall' },
    { key: 'denial',       en: 'Denial',       pt: 'Negação',     x: 0.792, y: 0.600, side: 'fall' },
    { key: 'panic',        en: 'Panic',        pt: 'Pânico',      x: 0.828, y: 0.450, side: 'fall' },
    { key: 'capitulation', en: 'Capitulation', pt: 'Capitulação', x: 0.862, y: 0.315, side: 'fall' },
    { key: 'anger',        en: 'Anger',        pt: 'Raiva',       x: 0.892, y: 0.190, side: 'fall' },
    { key: 'depression',   en: 'Depression',   pt: 'Depressão',   x: 0.925, y: 0.075, side: 'fall' },
    { key: 'disbeliefNext',en: 'Disbelief',    pt: 'Descrença',   x: 0.958, y: 0.330, side: 'rise' }
  ];

  // Faixas de NUPL: tabela única em assets/js/nupl-zones.js (mesma do gráfico
  // NUPL do site). Fallback defensivo caso o módulo não carregue.
  function zonesApi() {
    return window.BI_NUPL_ZONES || null;
  }

  function bandFor(nupl) {
    var api = zonesApi();
    if (api) return api.zoneForValue(nupl);
    if (nupl >= 0.75) return { key: 'euphoria', label: 'Euforia/Ganância', color: '#45a9f3' };
    if (nupl >= 0.50) return { key: 'belief', label: 'Crença/Negação', color: '#48d7aa' };
    if (nupl >= 0.25) return { key: 'optimism', label: 'Otimismo', color: '#f2a33b' };
    if (nupl >= 0.075) return { key: 'hopeFear', label: 'Esperança/Medo', color: '#e8c14c' };
    return { key: 'capitulation', label: 'Capitulação/Desespero', color: '#f05b78' };
  }

  // Subfase (ponto da curva) por NUPL — lado de queda (contração confirmada).
  // Neste ciclo: NUPL -6,41% → Anger/Raiva.
  var FALL_STEPS = [
    { key: 'complacency',  min: 0.75 },
    { key: 'anxiety',      min: 0.50 },
    { key: 'denial',       min: 0.30 },
    { key: 'panic',        min: 0.15 },
    { key: 'capitulation', min: 0.00 },
    { key: 'anger',        min: -0.20 },
    { key: 'depression',   min: -Infinity }
  ];

  // Lado de subida (expansão / início de ciclo).
  var RISE_STEPS = [
    { key: 'euphoria',   min: 0.85 },
    { key: 'thrill',     min: 0.75 },
    { key: 'belief',     min: 0.50 },
    { key: 'optimism',   min: 0.25 },
    { key: 'hope',       min: 0.00 },
    { key: 'disbelief',  min: -Infinity }
  ];

  // NUPL → X na curva. Âncoras no meio de cada subfaixa, apontando para o
  // ponto da fase correspondente em PHASES (interpolação linear contínua).
  // (Na queda o marcador usa o próprio ponto da subfase — ver resolvePhase.)
  var RISE_X = [
    { v: 0.92,  x: 0.660 }, { v: 0.80,  x: 0.540 }, { v: 0.625, x: 0.400 },
    { v: 0.375, x: 0.255 }, { v: 0.125, x: 0.135 }, { v: -0.20, x: 0.055 }
  ];

  /* ------------------------------------------------------------------ */
  /* Estado do módulo                                                    */
  /* ------------------------------------------------------------------ */
  var els = {};
  var payload = null;
  var series = [];
  var cycle = null;
  var priceRows = [];
  var priceFallback = false;
  var range = 'auto';
  var livePrice = null;
  var lastTickAt = 0;
  var liveState = 'offline';
  var ws = null;
  var wsTries = 0;
  var hoverIndex = -1;
  var plot = { x: 0, y: 0, w: 0, h: 0, compact: false };   // painel do preço
  var plotRef = { x: 0, y: 0, w: 0, h: 0 };                // painel da curva
  var refSize = { w: 0, h: 0 };
  var priceSize = { w: 0, h: 0 };
  var stageW = 0;
  var stageH = 0;
  var screenXs = [];
  var windowRows = [];
  var windowPeaks = [];
  var xCurrent = PLOT.xPeak;
  var phaseNow = null;
  var labelBoxes = [];
  var staleDays = 99;
  var hasPosition = false;
  var reduceMotion = window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var rafId = 0;
  var lastFrame = 0;
  var visible = true;
  var dpr = 1;

  var money = new Intl.NumberFormat('pt-BR', {
    style: 'currency', currency: 'USD',
    minimumFractionDigits: 2, maximumFractionDigits: 2
  });
  var pct1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  var pct2 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  /* ------------------------------------------------------------------ */
  /* DOM                                                                 */
  /* ------------------------------------------------------------------ */
  buildDom();
  bindControls();
  measure();
  setStageNote('Carregando NUPL…', true);

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */
  payload = await loadNupl();
  var nuplOk = !!(payload && Array.isArray(payload.dates) && payload.dates.length);
  series = nuplOk ? buildSeries(payload) : [];
  cycle = series.length ? deriveCycle(series) : null;

  var histStart = cycle ? cycle.startDate : yearsAgo(4);
  try {
    priceRows = await loadKlines(histStart, todayKey());
  } catch (e) {
    priceRows = [];
  }
  if (!priceRows.length && series.length) {
    priceRows = series.map(function (r) { return { date: r.date, close: r.close }; });
    priceFallback = true;
  }

  phaseNow = resolvePhase();
  xCurrent = phaseNow ? phaseNow.x : PLOT.xPeak;
  updateSummary();
  rebuildWindow();
  drawReference();
  drawMarket(performance.now());
  startLive();

  /* ------------------------------------------------------------------ */
  /* DOM                                                                 */
  /* ------------------------------------------------------------------ */
  function buildDom() {
    root.innerHTML =
      '<div class="cp-card">' +
        '<div class="cp-head">' +
          '<div class="cp-head-left">' +
            '<span class="cp-kicker">Ciclo de mercado</span>' +
            '<h3 class="cp-title">Psicologia de Ciclo <span aria-hidden="true">×</span> Mercado Real</h3>' +
          '</div>' +
        '</div>' +
        '<div class="cp-controls">' +
          '<div class="cp-segment" role="group" aria-label="Recorte do gráfico">' +
            '<button type="button" data-range="auto" class="is-active">Ciclo atual</button>' +
            '<button type="button" data-range="2">2 anos</button>' +
            '<button type="button" data-range="3">3 anos</button>' +
            '<button type="button" data-range="4">4 anos</button>' +
          '</div>' +
          '<div class="cp-legend">' +
            '<span class="cp-legend-ref"><i class="is-ref"></i>Curva de referência</span>' +
            '<span><i class="is-market"></i>BTC real</span>' +
          '</div>' +
        '</div>' +
        '<div class="cp-callout"></div>' +
        '<div class="cp-stage-note"></div>' +
        '<div class="cp-stage">' +
          '<div class="cp-panel cp-panel--curve">' +
            '<canvas class="cp-canvas cp-canvas--ref" aria-hidden="true"></canvas>' +
          '</div>' +
          '<div class="cp-panel cp-panel--price">' +
            '<canvas class="cp-canvas cp-canvas--market" role="img" ' +
              'aria-label="Preço histórico do Bitcoin alinhado à curva psicológica do ciclo"></canvas>' +
            '<div class="cp-tooltip"></div>' +
          '</div>' +
        '</div>' +
        '<div class="cp-footer">' +
          '<p class="cp-footer-line">' +
            '<span class="cp-disclaimer"><strong>Modelo ilustrativo.</strong> Curva conceitual, não é recomendação de investimento.</span> ·' +
            ' <span class="cp-note"></span> ·' +
            ' <span class="cp-sources"></span>' +
          '</p>' +
        '</div>' +
      '</div>';

    els.stage = root.querySelector('.cp-stage');
    els.curvePanel = root.querySelector('.cp-panel--curve');
    els.pricePanel = root.querySelector('.cp-panel--price');
    els.refCanvas = root.querySelector('.cp-canvas--ref');
    els.marketCanvas = root.querySelector('.cp-canvas--market');
    els.callout = root.querySelector('.cp-callout');
    els.stageNote = root.querySelector('.cp-stage-note');
    els.tooltip = root.querySelector('.cp-tooltip');
    els.segment = root.querySelector('.cp-segment');
    els.note = root.querySelector('.cp-note');
    els.sources = root.querySelector('.cp-sources');
    els.refCtx = els.refCanvas.getContext('2d');
    els.marketCtx = els.marketCanvas.getContext('2d');
  }

  // Recortes de 2/3/4 anos: escondem o painel da curva de referência (o preço
  // ocupa o palco inteiro) e o item correspondente na legenda.
  function applyRangeLayout() {
    var card = root.querySelector('.cp-card');
    if (card) card.classList.toggle('is-range-window', range !== 'auto');
  }

  function bindControls() {
    applyRangeLayout();
    Array.prototype.forEach.call(els.segment.querySelectorAll('button'), function (btn) {
      btn.addEventListener('click', function () {
        range = btn.dataset.range;
        Array.prototype.forEach.call(els.segment.querySelectorAll('button'), function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        applyRangeLayout();
        rebuildWindow();
        measure();
        drawReference();
        drawMarket(performance.now());
        hideTooltip();
      });
    });

    if (window.ResizeObserver) {
      new ResizeObserver(function () { onResize(); }).observe(els.stage);
    } else {
      window.addEventListener('resize', onResize);
    }

    els.marketCanvas.addEventListener('pointermove', onPointerMove);
    els.marketCanvas.addEventListener('pointerdown', onPointerMove);
    els.marketCanvas.addEventListener('pointerleave', onPointerLeave);
    els.marketCanvas.addEventListener('pointercancel', onPointerLeave);

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        visible = !!entries[0].isIntersecting;
        if (visible) kick();
      }, { threshold: 0.04 }).observe(els.stage);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Utilidades                                                          */
  /* ------------------------------------------------------------------ */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function todayKey() { return new Date().toISOString().slice(0, 10); }
  function dateToUtc(key) { return Date.parse(key + 'T00:00:00Z'); }
  function yearsAgo(n) {
    var d = new Date();
    d.setUTCFullYear(d.getUTCFullYear() - n);
    return d.toISOString().slice(0, 10);
  }
  function fmtDate(key) {
    if (!key) return '—';
    var p = key.split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }
  function fmtDateShort(key) {
    if (!key) return '—';
    var p = key.split('-');
    return p[2] + '/' + p[1] + '/' + p[0].slice(2);
  }
  function fmtUsd(v) { return money.format(v); }
  function fmtPct1(v) { return pct1.format(v * 100) + '%'; }
  function fmtPct2(v) { return pct2.format(v * 100) + '%'; }
  function signPct(v) { return (v > 0 ? '+' : '') + fmtPct1(v); }

  function fmtCompactUsd(v) {
    if (v >= 1000) return 'US$ ' + Math.round(v / 1000) + 'k';
    return 'US$ ' + Math.round(v);
  }

  /* ------------------------------------------------------------------ */
  /* Dados NUPL                                                          */
  /* ------------------------------------------------------------------ */
  async function loadNupl() {
    if (location.protocol !== 'file:') {
      try {
        var res = await fetch(window.BI_CONFIG.data.nupl, { cache: 'no-cache' });
        if (res.ok) return await res.json();
      } catch (e) { /* fallback abaixo */ }
    }
    try {
      await BI.loadScript(window.BI_CONFIG.data.nuplScript);
      return window.BI_NUPL_HISTORY || null;
    } catch (e) {
      return null;
    }
  }

  function nuplAt(data, i) {
    var keys = ['capitulation', 'hopeFear', 'optimism', 'belief', 'euphoria'];
    for (var k = keys.length - 1; k >= 0; k -= 1) {
      var value = data[keys[k]] && data[keys[k]][i];
      if (Number.isFinite(value)) return value;
    }
    return null;
  }

  function buildSeries(data) {
    var rows = [];
    for (var i = 0; i < data.dates.length; i += 1) {
      var close = Number(data.price[i]);
      var nupl = nuplAt(data, i);
      if (!isFinite(close) || close <= 0 || nupl === null) continue;
      rows.push({ date: data.dates[i], close: close, nupl: nupl });
    }
    return rows;
  }

  /* ------------------------------------------------------------------ */
  /* Máquina de estados (determinística, sem localStorage de estado)      */
  /* ------------------------------------------------------------------ */
  function deriveCycle(rows) {
    var n = rows.length;
    var i;
    var athIdx = 0;
    for (i = 1; i < n; i += 1) {
      if (rows[i].close > rows[athIdx].close) athIdx = i;
    }
    var ath = rows[athIdx].close;
    var athDate = rows[athIdx].date;

    // Fundo do ciclo fixado em 21/11/2022 — vale para o eixo e para todos os
    // cálculos (drawdown, distância do fundo, etc.).
    var bottomIdx = -1;
    for (i = 0; i < n; i += 1) {
      if (rows[i].date === CYCLE_BOTTOM_DATE) { bottomIdx = i; break; }
    }
    if (bottomIdx < 0) {
      // Fallback: mínima de NUPL nos 4 anos que antecedem o ATH.
      var lookStart = Math.max(0, athIdx - 1460);
      bottomIdx = lookStart;
      for (i = lookStart; i <= athIdx; i += 1) {
        if (rows[i].nupl < rows[bottomIdx].nupl) bottomIdx = i;
      }
    }

    // MM30 do NUPL.
    var ma30 = new Array(n);
    var sum = 0;
    for (i = 0; i < n; i += 1) {
      sum += rows[i].nupl;
      if (i >= 30) sum -= rows[i - 30].nupl;
      ma30[i] = sum / Math.min(i + 1, 30);
    }

    // Drawdown em relação ao topo corrente.
    var runMax = -Infinity;
    var dd = new Array(n);
    for (i = 0; i < n; i += 1) {
      runMax = Math.max(runMax, rows[i].close);
      dd[i] = rows[i].close / runMax - 1;
    }

    // Entrada em contração (histerese). Banda morta 5%–15% fica implícita:
    // nada dispara nessa faixa, o estado anterior é mantido.
    var confirmedIdx = -1;
    var r15 = 0;
    var r10 = 0;
    var rneg = 0;
    for (i = athIdx; i < n; i += 1) {
      r15 = dd[i] <= -0.15 ? r15 + 1 : 0;
      r10 = (dd[i] <= -0.10 && rows[i].nupl < ma30[i]) ? r10 + 1 : 0;
      rneg = rows[i].nupl < 0 ? rneg + 1 : 0;
      if (r15 >= 3 || r10 >= 5 || rneg >= 3) { confirmedIdx = i; break; }
    }

    // Saída só com novo ATH confirmado (3 fechamentos > ATH × 1,005).
    var newAth = false;
    if (confirmedIdx >= 0) {
      var run = 0;
      for (i = confirmedIdx; i < n; i += 1) {
        run = rows[i].close > ath * ATH_CONFIRM_RATIO ? run + 1 : 0;
        if (run >= ATH_CONFIRM_DAYS) { newAth = true; break; }
      }
    }
    var active = confirmedIdx >= 0 && !newAth;

    // Mínimo de NUPL pós-ATH e dias consecutivos positivos no fim da série.
    var minIdx = athIdx;
    var minNupl = rows[athIdx].nupl;
    for (i = athIdx; i < n; i += 1) {
      if (rows[i].nupl < minNupl) { minNupl = rows[i].nupl; minIdx = i; }
    }
    var posRun = 0;
    for (i = n - 1; i > minIdx; i -= 1) {
      if (rows[i].nupl > 0) posRun += 1;
      else break;
    }

    // Recuperação pós-capitulação (não volta para trás).
    var recovery = null;
    if (active && minNupl < 0 && rows[n - 1].nupl > 0) {
      recovery = posRun >= 30 ? 'disbelief' : 'transition';
    }

    // Novo ciclo: NUPL > 0,25 por 14 dias consecutivos após Disbelief.
    if (recovery === 'disbelief') {
      var run25 = 0;
      for (i = n - 1; i >= 0; i -= 1) {
        run25 = rows[i].nupl > 0.25 ? run25 + 1 : 0;
        if (run25 >= 14) { active = false; recovery = null; break; }
      }
    }

    // Máximo de NUPL do ciclo.
    var maxNupl = { v: -Infinity, date: null, price: null };
    for (i = bottomIdx; i < n; i += 1) {
      if (rows[i].nupl > maxNupl.v) {
        maxNupl = { v: rows[i].nupl, date: rows[i].date, price: rows[i].close };
      }
    }

    var last = rows[n - 1];
    return {
      startDate: rows[bottomIdx].date,
      startPrice: rows[bottomIdx].close,
      ath: ath,
      athDate: athDate,
      athNupl: rows[athIdx].nupl,
      maxNupl: maxNupl,
      minNupl: { v: minNupl, date: rows[minIdx].date },
      lastDate: last.date,
      lastPrice: last.close,
      lastNupl: last.nupl,
      contractionActive: active,
      confirmedAt: confirmedIdx >= 0 ? rows[confirmedIdx].date : null,
      recovery: recovery,
      positiveRun: posRun,
      daysSinceAth: Math.round((dateToUtc(last.date) - dateToUtc(athDate)) / DAY),
      drawdown: last.close / ath - 1
    };
  }

  /* ------------------------------------------------------------------ */
  /* Fase atual e posição na curva                                       */
  /* ------------------------------------------------------------------ */
  function phaseByKey(key) {
    for (var i = 0; i < PHASES.length; i += 1) {
      if (PHASES[i].key === key) return PHASES[i];
    }
    return null;
  }

  function firstStep(steps, nupl) {
    for (var i = 0; i < steps.length; i += 1) {
      if (nupl >= steps[i].min) return steps[i];
    }
    return steps[steps.length - 1];
  }

  function mapX(points, value) {
    if (value >= points[0].v) return points[0].x;
    var lastPoint = points[points.length - 1];
    if (value <= lastPoint.v) return lastPoint.x;
    for (var i = 0; i < points.length - 1; i += 1) {
      var a = points[i];
      var b = points[i + 1];
      if (value <= a.v && value >= b.v) {
        var t = (a.v - value) / (a.v - b.v);
        return a.x + t * (b.x - a.x);
      }
    }
    return lastPoint.x;
  }

  function curveYAtX(x) {
    if (x <= PHASES[0].x) return PHASES[0].y;
    var lastPhase = PHASES[PHASES.length - 1];
    if (x >= lastPhase.x) return lastPhase.y;
    for (var i = 0; i < PHASES.length - 1; i += 1) {
      var a = PHASES[i];
      var b = PHASES[i + 1];
      if (x >= a.x && x <= b.x) {
        var t = (x - a.x) / (b.x - a.x);
        return a.y + t * (b.y - a.y);
      }
    }
    return lastPhase.y;
  }

  function resolvePhase() {
    if (!cycle) return null;
    var nupl = cycle.lastNupl;
    var phase;
    var x;
    var special = null;

    if (cycle.contractionActive) {
      if (cycle.recovery === 'transition') {
        phase = { key: 'transition', en: 'Transition', pt: 'Transição pós-fundo' };
        x = 0.906;
      } else if (cycle.recovery === 'disbelief') {
        phase = phaseByKey('disbelief');
        x = PLOT.xEnd;
      } else if (nupl > 0.75) {
        // NUPL > 0,75 depois do topo: distribuição, não nova Euforia.
        phase = phaseByKey('complacency');
        x = PLOT.xPeak + 0.015;
        special = 'distribution';
      } else {
        phase = phaseByKey(firstStep(FALL_STEPS, nupl).key);
        // Coerência marcador × ponto: na contração o marcador fica no ponto
        // da subfase (ex.: Anger), sem derivar para o ponto seguinte.
        x = phase.x;
      }
      x = clamp(x, PLOT.xPeak + 0.02, PLOT.xEnd);
    } else {
      phase = phaseByKey(firstStep(RISE_STEPS, nupl).key);
      x = clamp(mapX(RISE_X, nupl), PLOT.xStart, PLOT.xPeak - 0.01);
    }

    return {
      phase: phase,
      x: x,
      special: special,
      band: bandFor(nupl),
      nupl: nupl
    };
  }

  /* ------------------------------------------------------------------ */
  /* Klines (Binance) + cache localStorage (somente dados brutos)        */
  /* ------------------------------------------------------------------ */
  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.rows) || !parsed.rows.length) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function writeCache(rows) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        savedAt: Date.now(),
        rows: rows.slice(-2200)
      }));
    } catch (e) { /* quota / modo privado: cache é opcional */ }
  }

  function dedupe(rows) {
    var map = {};
    for (var i = 0; i < rows.length; i += 1) map[rows[i].date] = rows[i];
    return Object.keys(map).sort().map(function (key) { return map[key]; });
  }

  function fetchKlines(startKey, endKey) {
    var base = (window.BI_CONFIG && window.BI_CONFIG.api &&
      window.BI_CONFIG.api.binanceVisionKlinesBase) ||
      'https://data-api.binance.vision/api/v3/klines';
    var start = dateToUtc(startKey);
    var end = dateToUtc(endKey) + DAY;
    var rows = [];
    var cursor = start;
    var pages = 0;

    function next() {
      if (cursor >= end || pages >= 8) return Promise.resolve(rows);
      pages += 1;
      var url = base + '?symbol=BTCUSDT&interval=1d&limit=' + KLINE_LIMIT +
        '&startTime=' + cursor + '&endTime=' + (end - 1);
      return fetch(url, { cache: 'no-store' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        })
        .then(function (data) {
          if (!Array.isArray(data) || !data.length) return rows;
          for (var i = 0; i < data.length; i += 1) {
            var close = Number(data[i][4]);
            if (isFinite(close) && close > 0) {
              rows.push({
                date: new Date(Number(data[i][0])).toISOString().slice(0, 10),
                close: close
              });
            }
          }
          var nextCursor = Number(data[data.length - 1][0]) + DAY;
          if (nextCursor <= cursor) return rows;
          cursor = nextCursor;
          if (data.length < KLINE_LIMIT) return rows;
          return next();
        });
    }

    return next().then(function () { return dedupe(rows); });
  }

  function loadKlines(startKey, endKey) {
    var cached = readCache();
    if (cached && (Date.now() - cached.savedAt) < CACHE_TTL &&
        cached.rows[0].date <= startKey) {
      return Promise.resolve(cached.rows);
    }
    return fetchKlines(startKey, endKey).then(function (rows) {
      writeCache(rows);
      return rows;
    }).catch(function (err) {
      if (cached && cached.rows.length) return cached.rows;
      throw err;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Resumo, avisos e rodapé                                             */
  /* ------------------------------------------------------------------ */
  function computeStaleness() {
    if (!cycle) {
      staleDays = 99;
      hasPosition = false;
      return;
    }
    staleDays = Math.max(0, Math.round((dateToUtc(todayKey()) - dateToUtc(cycle.lastDate)) / DAY));
    hasPosition = staleDays <= STALE_HIDE_DAYS;
  }

  function setStageNote(text, show) {
    els.stageNote.textContent = text || '';
    els.stageNote.classList.toggle('is-visible', !!show);
  }

  function liveLabelText(state) {
    return state === 'live' ? 'ao vivo' : (state === 'poll' ? 'polling 15s' : 'offline');
  }

  function setLiveBadge(state) {
    liveState = state;
    // Indicador fica na faixa "Você está aqui", junto do preço.
    var chip = els.callout ? els.callout.querySelector('.cp-live-chip') : null;
    if (!chip) return;
    chip.dataset.state = state;
    var label = chip.querySelector('.cp-live-label');
    if (label) label.textContent = liveLabelText(state);
  }

  function renderCallout() {
    if (!phaseNow) {
      els.callout.classList.remove('is-visible');
      return;
    }
    var price = livePrice !== null ? livePrice : cycle.lastPrice;
    var drawdown = cycle ? price / cycle.ath - 1 : 0;
    // Título = faixa NUPL (mesma do gráfico NUPL do site); abaixo, a subfase
    // emocional do modelo (ex.: Capitulação/Desespero → Anger).
    var bandTitle = phaseNow.band.label;
    var subphase = phaseNow.phase.en + ' · ' + phaseNow.phase.pt;
    var warn = staleDays > STALE_WARN_DAYS
      ? '<div class="cp-callout-warn is-visible">NUPL desatualizado há ' + staleDays + ' dias.</div>'
      : '';

    els.callout.style.setProperty('--cp-accent', phaseNow.band.color);
    els.callout.innerHTML =
      '<div class="cp-callout-main">' +
        '<span class="cp-callout-eyebrow">Você está aqui</span>' +
        '<strong class="cp-callout-band">' + bandTitle + '</strong>' +
        '<span class="cp-callout-sub">' + subphase + '</span>' +
        '<span class="cp-callout-date">NUPL até ' + fmtDate(cycle.lastDate) + '</span>' +
      '</div>' +
      '<div class="cp-callout-grid">' +
        '<div><small>NUPL</small><b' + (cycle.lastNupl < 0 ? ' class="is-neg"' : '') + '>' + fmtPct2(cycle.lastNupl) + '</b></div>' +
        '<div><small>BTC</small><b class="cp-val-btc">' + fmtUsd(price) + '</b>' +
          '<span class="cp-live-chip" data-state="' + liveState + '">' +
            '<i class="cp-live-dot"></i>' +
            '<span class="cp-live-label">' + liveLabelText(liveState) + '</span>' +
          '</span></div>' +
        '<div><small>Drawdown ATH</small><b' + (drawdown < 0 ? ' class="is-neg"' : '') + '>' + fmtPct1(drawdown) + '</b></div>' +
      '</div>' + warn;
    els.callout.classList.add('is-visible');
  }

  function renderFooter() {
    if (cycle) {
      var note = 'Pico de NUPL deste ciclo: <b>' + fmtPct2(cycle.maxNupl.v) + '</b> em ' +
        fmtDate(cycle.maxNupl.date);
      if (cycle.maxNupl.v < 0.75) {
        note += ' — abaixo de 0,75; a faixa Euphoria não foi atingida neste ciclo.';
      }
      if (cycle.contractionActive && cycle.confirmedAt) {
        note += ' Contração confirmada em ' + fmtDate(cycle.confirmedAt) + '.';
      }
      els.note.innerHTML = note;
    } else {
      els.note.textContent = 'NUPL indisponível — o painel de preço continua ativo.';
    }

    var source = 'NUPL: <a href="https://charts.checkonchain.com/btconchain/unrealised/nupl/nupl_light.html"' +
      ' target="_blank" rel="noopener noreferrer">Checkonchain</a>';
    if (cycle) source += ' (dados até ' + fmtDate(cycle.lastDate) + ')';
    source += ' · Preço: Binance klines 1d' + (priceFallback ? ' (fallback: série do NUPL)' : '') + '.';
    els.sources.innerHTML = source;
  }

  function updateSummary() {
    computeStaleness();

    if (!hasPosition) {
      els.callout.classList.remove('is-visible');
      setStageNote(cycle
        ? 'Sem posição — NUPL desatualizado (' + fmtDate(cycle.lastDate) + ').'
        : 'Sem posição — NUPL indisponível/desatualizado.', true);
    } else {
      setStageNote('', false);
      renderCallout();
    }

    renderFooter();
    measure();
  }

  /* ------------------------------------------------------------------ */
  /* Janela exibida + posição X (2 segmentos)                            */
  /* ------------------------------------------------------------------ */
  function rebuildWindow() {
    if (!priceRows.length) {
      windowRows = [];
      screenXs = [];
      return;
    }
    var start = cycle ? cycle.startDate : yearsAgo(4);
    if (range !== 'auto' && cycle) {
      var d = new Date(dateToUtc(cycle.lastDate));
      d.setUTCFullYear(d.getUTCFullYear() - Number(range));
      start = d.toISOString().slice(0, 10);
    }
    var rows = priceRows.filter(function (row) { return row.date >= start; });
    if (rows.length < 2) rows = priceRows.slice(-30);

    if (livePrice !== null) {
      var today = todayKey();
      var copy = rows.slice();
      var last = copy[copy.length - 1];
      if (last && last.date === today) {
        copy[copy.length - 1] = { date: last.date, close: livePrice, live: true };
      } else {
        copy.push({ date: today, close: livePrice, live: true });
      }
      rows = copy;
    }

    windowRows = rows;

    // Maior preço ATÉ cada data (base do "Desde o topo" no tooltip).
    windowPeaks = new Array(rows.length);
    var peak = -Infinity;
    for (var i = 0; i < rows.length; i += 1) {
      peak = Math.max(peak, rows[i].close);
      windowPeaks[i] = peak;
    }

    buildScreenXs();
  }

  function buildScreenXs() {
    screenXs = new Array(windowRows.length);
    if (!windowRows.length) return;
    var startD = dateToUtc(windowRows[0].date);
    var athD = cycle ? dateToUtc(cycle.athDate) : startD;
    var lastD = dateToUtc(windowRows[windowRows.length - 1].date);
    var contracting = cycle && cycle.contractionActive;

    for (var i = 0; i < windowRows.length; i += 1) {
      var d = dateToUtc(windowRows[i].date);
      var nx;
      if (range !== 'auto') {
        // Recortes de 2/3/4 anos: escala temporal linear de ponta a ponta
        // (o ATH não é fixado em xPeak; marcador, rótulo e tooltip seguem
        // a mesma escala).
        var tl = (d - startD) / Math.max(1, lastD - startD);
        nx = clamp(tl, 0, 1);
      } else if (!contracting) {
        var t = (d - startD) / Math.max(1, lastD - startD);
        nx = PLOT.xStart + clamp(t, 0, 1) * (xCurrent - PLOT.xStart);
      } else if (d <= athD) {
        var t1 = (d - startD) / Math.max(1, athD - startD);
        nx = PLOT.xStart + clamp(t1, 0, 1) * (PLOT.xPeak - PLOT.xStart);
      } else {
        var t2 = (d - athD) / Math.max(1, lastD - athD);
        nx = PLOT.xPeak + clamp(t2, 0, 1) * (xCurrent - PLOT.xPeak);
      }
      screenXs[i] = plot.x + nx * plot.w;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Layout / DPI                                                        */
  /* ------------------------------------------------------------------ */
  function measure() {
    if (!els.stage || !els.curvePanel || !els.pricePanel) return;
    var rect = els.stage.getBoundingClientRect();
    var curveRect = els.curvePanel.getBoundingClientRect();
    var priceRect = els.pricePanel.getBoundingClientRect();
    stageW = Math.max(240, Math.round(rect.width));
    stageH = Math.max(240, Math.round(rect.height));
    dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    var compact = stageW < 720;
    var padLeft = compact ? 44 : 54;
    // Recortes não têm a curva de referência ao lado: menos margem à direita.
    var padRight = range !== 'auto' ? (compact ? 22 : 28) : (compact ? 22 : 92);
    // Largura base: com a curva visível, o painel dela; escondida (recortes),
    // o painel do preço ocupa a largura toda do palco.
    var curveW = curveRect.width > 0 ? curveRect.width : 0;
    var baseW = Math.max(240, Math.round(curveW > 0 ? curveW : priceRect.width));

    // Painel da curva (cima): 55% da altura, área de desenho própria.
    refSize.w = curveW > 0 ? Math.max(240, Math.round(curveW)) : baseW;
    refSize.h = curveRect.height > 0 ? Math.max(140, Math.round(curveRect.height)) : 140;
    plotRef.x = padLeft;
    plotRef.w = Math.max(120, baseW - padLeft - padRight);
    plotRef.y = compact ? 18 : 20;
    plotRef.h = Math.max(80, refSize.h - plotRef.y - (compact ? 14 : 10));

    // Painel do preço (baixo): mesmo X, eixo Y próprio.
    priceSize.w = Math.max(240, Math.round(priceRect.width || baseW));
    priceSize.h = Math.max(90, Math.round(priceRect.height));
    plot.x = padLeft;
    plot.w = plotRef.w;
    plot.y = compact ? 20 : 16;
    plot.h = Math.max(70, priceSize.h - plot.y - (compact ? 24 : 22));
    plot.compact = compact;

    fitCanvas(els.refCanvas, refSize.w, refSize.h);
    fitCanvas(els.marketCanvas, priceSize.w, priceSize.h);
    if (windowRows.length) buildScreenXs();
  }

  function fitCanvas(canvas, width, height) {
    var w = Math.round(width * dpr);
    var h = Math.round(height * dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    canvas.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function onResize() {
    measure();
    drawReference();
    drawMarket(performance.now());
  }

  /* ------------------------------------------------------------------ */
  /* Camada 1 — curva de referência                                      */
  /* ------------------------------------------------------------------ */
  function traceSmooth(ctx, pts) {
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 0; i < pts.length - 1; i += 1) {
      var p0 = pts[i - 1] || pts[i];
      var p1 = pts[i];
      var p2 = pts[i + 1];
      var p3 = pts[i + 2] || p2;
      // Catmull-Rom com Y limitado ao intervalo do segmento: sem overshoot,
      // o topo da curva fica exatamente no ponto de Euphoria (= ATH).
      var lo = Math.min(p1.y, p2.y);
      var hi = Math.max(p1.y, p2.y);
      var c1y = Math.min(hi, Math.max(lo, p1.y + (p2.y - p0.y) / 6));
      var c2y = Math.min(hi, Math.max(lo, p2.y - (p3.y - p1.y) / 6));
      ctx.bezierCurveTo(
        p1.x + (p2.x - p0.x) / 6, c1y,
        p2.x - (p3.x - p1.x) / 6, c2y,
        p2.x, p2.y
      );
    }
  }

  function curveScreenPoints() {
    return PHASES.map(function (p) {
      return {
        x: plotRef.x + p.x * plotRef.w,
        y: plotRef.y + (1 - p.y) * plotRef.h,
        phase: p
      };
    });
  }

  // X do marcador na curva. Null sem posição válida ou nos recortes
  // (2/3/4 anos): nesses casos o marcador e os rótulos de fase são omitidos.
  function curveMarkerX() {
    if (!phaseNow || !hasPosition || range !== 'auto') return null;
    return plotRef.x + xCurrent * plotRef.w;
  }

  function drawReference() {
    var ctx = els.refCtx;
    if (!ctx) return;
    ctx.clearRect(0, 0, refSize.w, refSize.h);
    // Recortes de 2/3/4 anos: painel da curva fica oculto.
    if (range !== 'auto') return;
    if (!plotRef.w) return;

    // Grade horizontal sutil.
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,.035)';
    ctx.lineWidth = 1;
    for (var g = 1; g <= 3; g += 1) {
      var gy = Math.round(plotRef.y + (plotRef.h * g) / 4) + 0.5;
      ctx.beginPath();
      ctx.moveTo(plotRef.x, gy);
      ctx.lineTo(plotRef.x + plotRef.w, gy);
      ctx.stroke();
    }
    ctx.restore();

    var pts = curveScreenPoints();
    var markerX = curveMarkerX();
    var hasFuture = markerX !== null &&
      markerX > plotRef.x + 1 && markerX < plotRef.x + plotRef.w - 1;

    // Área sob a curva.
    ctx.save();
    ctx.beginPath();
    traceSmooth(ctx, pts);
    ctx.lineTo(pts[pts.length - 1].x, plotRef.y + plotRef.h);
    ctx.lineTo(pts[0].x, plotRef.y + plotRef.h);
    ctx.closePath();
    var fill = ctx.createLinearGradient(0, plotRef.y, 0, plotRef.y + plotRef.h);
    fill.addColorStop(0, 'rgba(148,163,184,.09)');
    fill.addColorStop(1, 'rgba(148,163,184,0)');
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.restore();

    // Curva com gradiente e baixa opacidade. O trecho depois do marcador
    // ("futuro" do ciclo) é tracejado e apagado.
    var grad = ctx.createLinearGradient(pts[0].x, 0, pts[pts.length - 1].x, 0);
    grad.addColorStop(0, '#5b8fb9');
    grad.addColorStop(0.24, '#3f9a86');
    grad.addColorStop(0.44, '#95a54f');
    grad.addColorStop(0.58, '#e0a83c');
    grad.addColorStop(0.66, '#f2683f');
    grad.addColorStop(0.78, '#b06a8e');
    grad.addColorStop(1, '#7b6ba8');

    function strokeCurve(dashed) {
      ctx.save();
      ctx.beginPath();
      traceSmooth(ctx, pts);
      ctx.strokeStyle = grad;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (dashed) {
        ctx.globalAlpha = 0.22;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([3, 5]);
      } else {
        ctx.globalAlpha = 0.46;
        ctx.lineWidth = 2;
        ctx.shadowColor = 'rgba(148,163,184,.28)';
        ctx.shadowBlur = 14;
      }
      ctx.stroke();
      ctx.restore();
    }

    function clippedStroke(x0, x1, dashed) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, plotRef.y - 24, Math.max(0, x1 - x0), plotRef.h + 48);
      ctx.clip();
      strokeCurve(dashed);
      ctx.restore();
    }

    if (hasFuture) {
      clippedStroke(plotRef.x - 4, markerX, false);
      clippedStroke(markerX, plotRef.x + plotRef.w + 4, true);
    } else {
      strokeCurve(false);
    }

    // Pontos das fases (o futuro fica apagado).
    for (var i = 0; i < pts.length; i += 1) {
      var future = hasFuture && pts[i].x > markerX + 0.5;
      ctx.save();
      ctx.fillStyle = future ? 'rgba(226,232,240,.12)' : 'rgba(226,232,240,.30)';
      ctx.beginPath();
      ctx.arc(pts[i].x, pts[i].y, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    drawPhaseLabels(ctx);
    drawCurveMarker(ctx);

    if (DEBUG_BOUNDS) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(34,211,238,.85)';
      ctx.lineWidth = 1;
      ctx.strokeRect(plotRef.x + 0.5, plotRef.y + 0.5, plotRef.w - 1, plotRef.h - 1);
      var peakX = plotRef.x + PLOT.xPeak * plotRef.w;
      ctx.beginPath();
      ctx.moveTo(peakX + 0.5, plotRef.y);
      ctx.lineTo(peakX + 0.5, plotRef.y + plotRef.h);
      ctx.stroke();
      ctx.fillStyle = 'rgba(34,211,238,.9)';
      ctx.font = '10px "DM Mono", monospace';
      ctx.fillText('xPeak', peakX + 4, plotRef.y + 12);
      ctx.restore();
    }
  }

  // Marcador "VOCÊ ESTÁ AQUI" — exclusivo da curva psicológica.
  function drawCurveMarker(ctx) {
    if (!phaseNow || !hasPosition || range !== 'auto') return;
    var mx = plotRef.x + xCurrent * plotRef.w;
    var my = plotRef.y + (1 - curveYAtX(xCurrent)) * plotRef.h;
    var accent = phaseNow.band.color;
    var pulse = reduceMotion ? 0.35 : (0.5 + 0.5 * Math.sin(performance.now() / 620));
    var label = 'VOCÊ ESTÁ AQUI';

    // Halo.
    ctx.save();
    ctx.fillStyle = hexA(accent, 0.10 + 0.12 * pulse);
    ctx.beginPath();
    ctx.arc(mx, my, 11 + 7 * pulse, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Anel + centro.
    ctx.save();
    ctx.strokeStyle = hexA(accent, 0.95);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(mx, my, 6.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(mx, my, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Etiqueta — escolhe uma posição que não cubra nenhum rótulo de fase.
    ctx.save();
    ctx.font = '800 8px "Instrument Sans", system-ui, sans-serif';
    setLetterSpacing(ctx, '0.1em');
    var width = ctx.measureText(label).width + 12;
    var pillH = 15;
    var pad = 3;
    var minX = plotRef.x + 2;
    var maxX = plotRef.x + plotRef.w - 2;
    var minY = plotRef.y + 2;
    var maxY = plotRef.y + plotRef.h - 2;
    var candidates = [
      { left: mx - width / 2, cy: my - 38 },
      { left: mx - width / 2, cy: my + 40 },
      { left: mx + 26, cy: my },
      { left: mx - width - 26, cy: my },
      { left: mx - width / 2, cy: my - 60 },
      { left: mx - width / 2, cy: my + 62 },
      { left: mx + 26, cy: my - 30 },
      { left: mx - width - 26, cy: my - 30 },
      { left: mx + 26, cy: my + 30 },
      { left: mx - width - 26, cy: my + 30 },
      { left: mx - width - 70, cy: my - 38 },
      { left: mx + 70, cy: my - 38 },
      { left: mx - width - 70, cy: my + 40 },
      { left: mx + 70, cy: my + 40 }
    ];
    var chosen = null;
    for (var c = 0; c < candidates.length; c += 1) {
      var left = clamp(candidates[c].left, minX, maxX - width);
      var cy = candidates[c].cy;
      var box = {
        left: left, right: left + width,
        top: cy - pillH / 2, bottom: cy + pillH / 2
      };
      if (box.top < minY || box.bottom > maxY) continue;
      // O balão nunca cobre o ponto nem o halo (raio máx. ~18px + margem).
      var nearX = clamp(mx, box.left, box.right);
      var nearY = clamp(my, box.top, box.bottom);
      var distToPoint = Math.hypot(mx - nearX, my - nearY);
      if (distToPoint < 24) continue;
      var hit = false;
      for (var b = 0; b < labelBoxes.length; b += 1) {
        var other = labelBoxes[b];
        if (box.left < other.right + pad && box.right > other.left - pad &&
            box.top < other.bottom + pad && box.bottom > other.top - pad) {
          hit = true;
          break;
        }
        // A linha de ligação também não pode atravessar um rótulo.
        for (var sStep = 1; sStep <= 20 && !hit; sStep += 1) {
          var tPos = sStep / 20;
          var lx = mx + (nearX - mx) * tPos;
          var ly = my + (nearY - my) * tPos;
          if (lx > other.left - pad && lx < other.right + pad &&
              ly > other.top - pad && ly < other.bottom + pad) hit = true;
        }
        if (hit) break;
      }
      if (!hit) { chosen = { left: left, cy: cy }; break; }
    }
    if (!chosen) {
      chosen = {
        left: clamp(mx - width / 2, minX, maxX - width),
        cy: clamp(my + 40, minY + pillH / 2, maxY - pillH / 2)
      };
    }

    // Linha fina ligando o anel ao balão (começa fora do anel, termina na borda).
    var pillTop = chosen.cy - pillH / 2;
    var pillBottom = chosen.cy + pillH / 2;
    var edgeX = clamp(mx, chosen.left, chosen.left + width);
    var edgeY = clamp(my, pillTop, pillBottom);
    var vx = edgeX - mx;
    var vy = edgeY - my;
    var vLen = Math.hypot(vx, vy) || 1;
    var ux = vx / vLen;
    var uy = vy / vLen;
    ctx.save();
    ctx.strokeStyle = hexA(accent, 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(mx + ux * 8.5, my + uy * 8.5);
    ctx.lineTo(edgeX - ux * 2, edgeY - uy * 2);
    ctx.stroke();
    ctx.restore();

    drawPill(ctx, label, chosen.left, chosen.cy, accent);
    ctx.restore();
  }

  /* ------------------------------------------------------------------ */
  /* Camada 2 — mercado real                                            */
  /* ------------------------------------------------------------------ */
  function setLetterSpacing(ctx, value) {
    try { if ('letterSpacing' in ctx) ctx.letterSpacing = value; } catch (e) { /* opcional */ }
  }

  function hexA(hex, alpha) {
    var h = hex.replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var num = parseInt(h, 16);
    return 'rgba(' + ((num >> 16) & 255) + ',' + ((num >> 8) & 255) + ',' + (num & 255) + ',' + alpha + ')';
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    var radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function drawPill(ctx, text, left, centerY, color) {
    ctx.save();
    ctx.font = '800 8px "Instrument Sans", system-ui, sans-serif';
    setLetterSpacing(ctx, '0.08em');
    var textWidth = ctx.measureText(text).width;
    var padX = 6;
    var height = 15;
    var width = textWidth + padX * 2;
    roundRectPath(ctx, left, centerY - height / 2, width, height, 7);
    ctx.fillStyle = 'rgba(6,10,15,.9)';
    ctx.fill();
    ctx.strokeStyle = hexA(color, 0.55);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + padX, centerY + 0.5);
    ctx.restore();
    return width;
  }

  function priceBounds(rows) {
    var min = Infinity;
    var max = -Infinity;
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i].close < min) min = rows[i].close;
      if (rows[i].close > max) max = rows[i].close;
    }
    return { min: min, max: max };
  }

  function plotTopNorm() {
    if (cycle && cycle.contractionActive) return PLOT.yTop;
    var nupl = cycle ? clamp(cycle.lastNupl / 0.75, 0, 1) : 0;
    return 0.45 + 0.48 * nupl;
  }

  function priceMapper(bounds) {
    var lo = Math.log(Math.max(bounds.min, 1));
    var hi = Math.log(Math.max(bounds.max, bounds.min * 1.01));
    var top = plotTopNorm();
    return function (price) {
      var t = (Math.log(Math.max(price, 1)) - lo) / (hi - lo);
      var yNorm = PLOT.yBottom + clamp(t, 0, 1) * (top - PLOT.yBottom);
      return plot.y + (1 - yNorm) * plot.h;
    };
  }

  function drawPriceAxis(ctx, bounds, yFor) {
    ctx.save();
    ctx.font = '500 9px "DM Mono", ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (var i = 0; i <= 3; i += 1) {
      var t = i / 3;
      var price = Math.exp(Math.log(Math.max(bounds.min, 1)) +
        t * (Math.log(Math.max(bounds.max, bounds.min * 1.01)) - Math.log(Math.max(bounds.min, 1))));
      var y = yFor(price);
      ctx.strokeStyle = 'rgba(255,255,255,.03)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plot.x, Math.round(y) + 0.5);
      ctx.lineTo(plot.x + plot.w, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.fillStyle = 'rgba(142,154,171,.62)';
      ctx.fillText(fmtCompactUsd(price), plot.x - 8, y);
    }
    ctx.restore();
  }

  function drawPriceLine(ctx, yFor) {
    var lineGrad = ctx.createLinearGradient(plot.x, 0, plot.x + plot.w, 0);
    lineGrad.addColorStop(0, '#67e8f9');
    lineGrad.addColorStop(0.45, '#a5f3fc');
    lineGrad.addColorStop(0.7, '#ffd166');
    lineGrad.addColorStop(1, '#ff9f1a');

    // Área.
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(screenXs[0], plot.y + plot.h);
    for (var i = 0; i < windowRows.length; i += 1) {
      ctx.lineTo(screenXs[i], yFor(windowRows[i].close));
    }
    ctx.lineTo(screenXs[screenXs.length - 1], plot.y + plot.h);
    ctx.closePath();
    var fill = ctx.createLinearGradient(0, plot.y, 0, plot.y + plot.h);
    fill.addColorStop(0, 'rgba(34,211,238,.16)');
    fill.addColorStop(0.55, 'rgba(255,159,26,.05)');
    fill.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.restore();

    // Linha.
    ctx.save();
    ctx.beginPath();
    for (var j = 0; j < windowRows.length; j += 1) {
      var x = screenXs[j];
      var y = yFor(windowRows[j].close);
      if (j === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = lineGrad;
    ctx.lineWidth = 2.4;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(255,159,26,.38)';
    ctx.shadowBlur = 10;
    ctx.stroke();
    ctx.restore();

    // Marca do ATH real.
    if (cycle) {
      for (var k = 0; k < windowRows.length; k += 1) {
        if (windowRows[k].date === cycle.athDate) {
          var ax = screenXs[k];
          var ay = yFor(windowRows[k].close);
          ctx.save();
          ctx.fillStyle = 'rgba(255,209,102,.95)';
          ctx.beginPath();
          ctx.moveTo(ax, ay - 5);
          ctx.lineTo(ax + 4.5, ay);
          ctx.lineTo(ax, ay + 5);
          ctx.lineTo(ax - 4.5, ay);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
          break;
        }
      }
    }
  }

  function drawPhaseLabels(ctx) {
    labelBoxes = [];
    // Recortes de 2/3/4 anos: o eixo de fases não corresponde ao tempo do
    // preço, então os rótulos de fase são omitidos (curva, faixa e preço ficam).
    if (range !== 'auto') return;

    ctx.save();
    ctx.textBaseline = 'middle';
    setLetterSpacing(ctx, '0.09em');
    ctx.shadowColor = 'rgba(0,0,0,.92)';
    ctx.shadowBlur = 4;
    var compact = plot.compact;
    var visibleKeys = compact
      ? { disbelief: 1, euphoria: 1, capitulation: 1, depression: 1, disbeliefNext: 1 }
      : null;
    var activeKey = phaseNow ? phaseNow.phase.key : null;
    var markerX = curveMarkerX();
    // Ciclo que não atingiu a faixa Euphoria (> 0,75): o topo vira "TOPO (ATH)".
    var peakText = (cycle && cycle.maxNupl.v < 0.75) ? 'TOPO (ATH)' : 'EUFORIA';

    function chip(text, x, y, align, color, dim) {
      var width = ctx.measureText(text).width;
      var left = align === 'center' ? x - width / 2 : (align === 'right' ? x - width : x);
      left = clamp(left, plotRef.x + 2, plotRef.x + plotRef.w - width - 2);
      ctx.save();
      ctx.fillStyle = dim ? 'rgba(4,7,11,.34)' : 'rgba(4,7,11,.66)';
      roundRectPath(ctx, left - 4, y - 7, width + 8, 14, 7);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = color;
      ctx.textAlign = 'left';
      ctx.fillText(text, left, y);
      labelBoxes.push({ left: left - 4, top: y - 7, right: left + width + 4, bottom: y + 7 });
    }

    for (var i = 0; i < PHASES.length; i += 1) {
      var p = PHASES[i];
      if (visibleKeys && !visibleKeys[p.key] && p.key !== activeKey) continue;
      // No mobile, Capitulação e Depressão ficam no mesmo canto: mostra só uma.
      if (compact && p.key === 'depression' && activeKey === 'capitulation') continue;
      var px = plotRef.x + p.x * plotRef.w;
      var py = plotRef.y + (1 - p.y) * plotRef.h;
      var future = markerX !== null && px > markerX + 0.5;
      var tone = future ? 'rgba(203,213,225,.26)' : 'rgba(203,213,225,.62)';
      ctx.font = '700 8.5px "Instrument Sans", system-ui, sans-serif';
      var text = p.key === 'euphoria' ? peakText : p.en.toUpperCase();

      if (p.key === activeKey) {
        // Fase atual: rótulo ao lado/abaixo do ponto, fora do halo do marcador.
        // No compacto vai abaixo do ponto para liberar o espaço do balão.
        if (compact) {
          var below = py + 22 <= plotRef.y + plotRef.h - 4;
          chip(text, px, below ? py + 22 : py - 22, 'center', tone, future);
        } else if (p.side === 'fall') chip(text, px + 24, py + 1, 'left', tone, future);
        else chip(text, px, py + 24, 'center', tone, future);
      } else if (compact) {
        if (p.key === 'disbelief') {
          chip(text, Math.max(plotRef.x + 4, px - 2), py + 14, 'left', tone, future);
        } else if (p.key === 'euphoria') {
          chip(text, px, py - 16, 'center', tone, future);
        } else if (p.key === 'capitulation') {
          chip(text, px - 10, py + 1, 'right', tone, future);
        } else if (p.key === 'disbeliefNext') {
          chip(text, plotRef.x + plotRef.w, py - 16, 'right', tone, future);
        } else {
          chip(text, plotRef.x + plotRef.w, py + 15, 'right', tone, future);
        }
      } else if (p.key === 'disbeliefNext') {
        // Final da curva: acima do ponto, alinhado à direita do painel.
        chip(text, plotRef.x + plotRef.w - 2, py - 16, 'right', tone, future);
      } else if (p.key === 'depression') {
        // Abaixo do ponto (não colide com ANGER, que fica à direita).
        chip(text, px, py + 13, 'center', tone, future);
      } else if (p.side === 'rise') {
        // Acima da curva no pico; nas demais, abaixo, onde o espaço é maior.
        chip(text, p.key === 'disbelief' ? Math.max(plotRef.x + 4, px - 2) : px,
          p.key === 'euphoria' ? py - 16 : py + 15,
          p.key === 'disbelief' ? 'left' : 'center', tone, future);
      } else {
        chip(text, px + 12, py + 1, 'left', tone, future);
      }
    }

    ctx.restore();
  }

  // Painel do preço: apenas o ponto do último valor (sem rótulo).
  function drawNowMarker(ctx, yFor, now) {
    var last = windowRows[windowRows.length - 1];
    // No Ciclo atual o X do marcador é xCurrent; nos recortes (escala linear)
    // é o X do último ponto da série.
    var markerX = range === 'auto'
      ? plot.x + xCurrent * plot.w
      : (screenXs.length ? screenXs[screenXs.length - 1] : plot.x + plot.w);
    var markerY = yFor(last.close);
    var accent = phaseNow ? phaseNow.band.color : '#c084fc';
    var pulse = reduceMotion ? 0.35 : (0.5 + 0.5 * Math.sin(now / 620));

    // Halo pulsante.
    ctx.save();
    ctx.fillStyle = hexA(accent, 0.10 + 0.14 * pulse);
    ctx.beginPath();
    ctx.arc(markerX, markerY, 9 + 6 * pulse, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Ponto do preço.
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = accent;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.arc(markerX, markerY, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(markerX, markerY, 6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function drawHover(ctx, yFor) {
    if (hoverIndex < 0 || hoverIndex >= windowRows.length) return;
    var x = screenXs[hoverIndex];
    var y = yFor(windowRows[hoverIndex].close);
    ctx.save();
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = 'rgba(255,255,255,.3)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, plot.y);
    ctx.lineTo(x + 0.5, plot.y + plot.h);
    ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawTimeAxis(ctx) {
    if (!windowRows.length || plot.compact) return;
    ctx.save();
    ctx.font = '500 8.5px "DM Mono", ui-monospace, monospace';
    ctx.fillStyle = 'rgba(142,154,171,.6)';
    ctx.textBaseline = 'top';
    var y = plot.y + plot.h + 9;
    // Os rótulos do eixo seguem a mesma escala X da linha (primeiro/último
    // ponto e data do ATH), em vez da borda do painel.
    var firstX = screenXs.length ? screenXs[0] : plot.x;
    var lastX = screenXs.length ? screenXs[screenXs.length - 1] : plot.x + plot.w;
    ctx.textAlign = 'left';
    ctx.fillText(fmtDateShort(windowRows[0].date), firstX, y);
    if (cycle) {
      var athX = plot.x + PLOT.xPeak * plot.w;
      for (var k = 0; k < windowRows.length; k += 1) {
        if (windowRows[k].date === cycle.athDate) {
          athX = screenXs[k];
          break;
        }
      }
      ctx.textAlign = 'center';
      ctx.fillText('ATH ' + fmtDateShort(cycle.athDate), athX, y);
    }
    ctx.textAlign = 'right';
    ctx.fillText('hoje', lastX, y);
    ctx.restore();
  }

  function drawMarket(now) {
    var ctx = els.marketCtx;
    if (!ctx) return;
    ctx.clearRect(0, 0, priceSize.w, priceSize.h);
    if (!plot.w) return;

    var hasSeries = windowRows.length >= 2;
    var bounds = hasSeries ? priceBounds(windowRows) : { min: 1, max: 1 };
    var yFor = priceMapper(bounds);

    if (hasSeries) {
      drawPriceAxis(ctx, bounds, yFor);
      drawPriceLine(ctx, yFor);
      drawTimeAxis(ctx);
      drawNowMarker(ctx, yFor, now);
    }
    if (hasSeries) drawHover(ctx, yFor);
  }

  /* ------------------------------------------------------------------ */
  /* Hover / tooltip                                                     */
  /* ------------------------------------------------------------------ */
  function nearestIndex(x) {
    if (!screenXs.length) return -1;
    var lo = 0;
    var hi = screenXs.length - 1;
    if (x <= screenXs[0]) return 0;
    if (x >= screenXs[hi]) return hi;
    while (hi - lo > 1) {
      var mid = (lo + hi) >> 1;
      if (screenXs[mid] < x) lo = mid;
      else hi = mid;
    }
    return (x - screenXs[lo] <= screenXs[hi] - x) ? lo : hi;
  }

  function onPointerMove(ev) {
    if (!windowRows.length) return;
    var rect = els.marketCanvas.getBoundingClientRect();
    var x = ev.clientX - rect.left;
    var y = ev.clientY - rect.top;
    var index = nearestIndex(x);
    if (index < 0) return;
    hoverIndex = index;
    drawMarket(performance.now());
    showTooltip(index, x, y);
  }

  function onPointerLeave() {
    hoverIndex = -1;
    hideTooltip();
    if (visible) drawMarket(performance.now());
  }

  function showTooltip(index, x, y) {
    var row = windowRows[index];
    if (!row) return;
    var base = windowRows[0].close;
    var vsStart = base ? row.close / base - 1 : 0;
    // Distância do maior preço registrado ATÉ esta data (pico do recorte).
    var peakHere = windowPeaks[index] || row.close;
    var vsPeak = peakHere ? row.close / peakHere - 1 : 0;
    // "Desde o fundo" só no Ciclo atual (o início da janela é o fundo do ciclo);
    // nos recortes de 2/3/4 anos o mesmo cálculo é do início do recorte.
    var startLabel = range === 'auto' ? 'Desde o fundo' : 'Desde o início do recorte';
    var tags = function (value) {
      return '<b class="' + (value >= 0 ? 'is-up' : 'is-down') + '">' + signPct(value) + '</b>';
    };

    els.tooltip.innerHTML =
      '<div class="cp-tooltip-date">' + (row.live ? 'Agora (ao vivo)' : fmtDate(row.date)) + '</div>' +
      '<div class="cp-tooltip-row"><span>' + (row.live ? 'Preço atual' : 'Fechamento') + '</span><b>' + fmtUsd(row.close) + '</b></div>' +
      '<div class="cp-tooltip-row"><span>' + startLabel + '</span>' + tags(vsStart) + '</div>' +
      '<div class="cp-tooltip-row"><span>Do pico até a data</span>' + tags(vsPeak) + '</div>';

    var width = 204;
    var left = x + 14;
    if (left + width > priceSize.w - 8) left = x - width - 14;
    left = clamp(left, 8, priceSize.w - width - 8);
    var top = clamp(y - 68, 8, priceSize.h - 92);
    els.tooltip.style.left = Math.round(left) + 'px';
    els.tooltip.style.top = Math.round(top) + 'px';
    els.tooltip.classList.add('is-visible');
  }

  function hideTooltip() {
    els.tooltip.classList.remove('is-visible');
  }

  /* ------------------------------------------------------------------ */
  /* Tempo real                                                          */
  /* ------------------------------------------------------------------ */
  function startLive() {
    window.addEventListener('estudebitcoin:ticker-price', function (ev) {
      var detail = ev.detail || {};
      var symbol = String(detail.symbol || '').toUpperCase().replace(/USDT$/, '');
      if (symbol !== 'BTC') return;
      if (!isFinite(detail.price) || detail.price <= 0) return;
      onLivePrice(detail.price, 'live');
    });

    connectWs();
    pollRest();
    window.setInterval(function () {
      if (Date.now() - lastTickAt > 30000) pollRest();
    }, 15000);

    setLiveBadge('offline');
    kick();
  }

  function onLivePrice(price, source) {
    if (!isFinite(price) || price <= 0) return;
    livePrice = price;
    lastTickAt = Date.now();
    setLiveBadge(source);
    rebuildWindow();
    if (hasPosition && phaseNow) renderCallout();
    drawMarket(performance.now());
    kick();
  }

  function connectWs() {
    if (!('WebSocket' in window)) return;
    try {
      ws = new WebSocket('wss://stream.binance.com:9443/ws/btcusdt@miniTicker');
    } catch (e) {
      return;
    }
    ws.onopen = function () { wsTries = 0; };
    ws.onmessage = function (ev) {
      try {
        var data = JSON.parse(ev.data);
        var price = Number(data.c);
        if (isFinite(price) && price > 0) onLivePrice(price, 'live');
      } catch (e) { /* payload inesperado */ }
    };
    ws.onerror = function () { setLiveBadge('poll'); };
    ws.onclose = function () {
      ws = null;
      setLiveBadge('poll');
      if (visible && wsTries < 5) {
        wsTries += 1;
        window.setTimeout(connectWs, 3000 * wsTries);
      }
    };
  }

  function pollRest() {
    fetch('https://data-api.binance.vision/api/v3/ticker/price?symbol=BTCUSDT', { cache: 'no-store' })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        var price = Number(data.price);
        if (isFinite(price) && price > 0) {
          onLivePrice(price, ws && ws.readyState === 1 ? 'live' : 'poll');
        }
      })
      .catch(function () {
        if (!lastTickAt && !livePrice) setLiveBadge('offline');
      });
  }

  /* ------------------------------------------------------------------ */
  /* Loop de animação                                                    */
  /* ------------------------------------------------------------------ */
  function kick() {
    if (reduceMotion) {
      drawReference();
      drawMarket(performance.now());
      return;
    }
    if (!rafId) rafId = window.requestAnimationFrame(frame);
  }

  function frame(now) {
    rafId = 0;
    if (!visible || document.hidden) return;
    if (now - lastFrame >= 33) {
      lastFrame = now;
      drawReference();
      drawMarket(now);
    }
    rafId = window.requestAnimationFrame(frame);
  }
};
