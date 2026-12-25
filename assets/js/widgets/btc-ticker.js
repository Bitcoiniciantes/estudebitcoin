/* =====================================================================
   Widget: Cotação BTC ao vivo (hero)
   - mini gráfico de velas (canvas) com histórico Binance
   - WebSocket Binance para BTC/USD, BTC/BRL, USD/BRL em tempo real
   - MSTR via Yahoo Finance (com proxy CORS, falha silenciosa)
   ===================================================================== */
window.BIWidgets = window.BIWidgets || {};
window.BIWidgets.btcTicker = function initBtcTicker() {
  'use strict';
  var CFG = window.BI_CONFIG;

  // Topo de referência travado (ATH) em USD — usado para calcular a variação do rodapé
  var TOP_REFERENCE = 126200;

  var candles = [];
  var lastPrice = null;

  var canvas = document.getElementById('btcMiniChart');
  var ctx = canvas ? canvas.getContext('2d') : null;
  if (!canvas) return;

  var priceEl = document.getElementById('btcPrice');
  var change24hEl = document.getElementById('btcChange24h');
  var brlEl = document.getElementById('btcPriceBrl');
  var brlChangeEl = document.getElementById('btcChangeBrl');
  var usdBrlEl = document.getElementById('btcPriceUsdBrl');
  var usdChangeEl = document.getElementById('usdChange');
  var mstrEl = document.getElementById('btcPriceMstr');
  var mstrChangeEl = document.getElementById('mstrChange');
  var dotEl = document.getElementById('btcDot');
  var statusEl = document.getElementById('btcStatusTxt');
  var topVariationEl = document.getElementById('btcTopVariation');

  var flashTimer = null;
  var lastChartW = 0;
  var lastChartH = 0;

  function updateTopVariation(currentPrice) {
    if (!topVariationEl || !currentPrice) return;
    var pct = ((currentPrice - TOP_REFERENCE) / TOP_REFERENCE) * 100;
    var arrow = pct >= 0 ? '\u25B2 +' : '\u25BC ';
    var color = pct >= 0 ? '#00ffae' : '#ff4d6d';
    topVariationEl.innerHTML = 'Topo/Hoje: ' +
      '<span style="color:' + color + '">' + arrow + pct.toFixed(2) + '%</span>';
    topVariationEl.className = 'btc-top-variation ' + (pct >= 0 ? 'up' : 'down');
  }

  function drawChart() {
    if (!ctx || candles.length < 2) return;
    var rect = canvas.getBoundingClientRect();
    var w = Math.round(rect.width);
    var h = Math.round(rect.height);
    if (!w || !h) return;

    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    lastChartW = w;
    lastChartH = h;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var padY = Math.max(6, Math.round(h * 0.08));
    var padX = 6;
    var plotW = Math.max(1, w - padX * 2);
    var plotH = Math.max(1, h - padY * 2);

    ctx.save();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    for (var g = 1; g <= 4; g++) {
      var gy = Math.round(padY + (plotH * g) / 5) + 0.5;
      ctx.beginPath();
      ctx.moveTo(padX, gy);
      ctx.lineTo(w - padX, gy);
      ctx.stroke();
    }
    ctx.restore();

    var min = Math.min.apply(null, candles.map(function (c) { return c.l; }));
    var max = Math.max.apply(null, candles.map(function (c) { return c.h; }));
    var range = max - min || 1;
    var spacing = plotW / candles.length;
    var candleWidth = spacing * 0.52;

    for (var i = 0; i < candles.length; i++) {
      var c = candles[i];
      var x = padX + i * spacing + spacing / 2;
      var yOpen = padY + plotH - ((c.o - min) / range) * plotH;
      var yClose = padY + plotH - ((c.c - min) / range) * plotH;
      var yHigh = padY + plotH - ((c.h - min) / range) * plotH;
      var yLow = padY + plotH - ((c.l - min) / range) * plotH;
      var color = c.c >= c.o ? '#00ffae' : '#ff4d6d';

      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = 10;

      ctx.beginPath();
      ctx.lineWidth = 1.2;
      ctx.moveTo(x, yHigh);
      ctx.lineTo(x, yLow);
      ctx.stroke();

      var bodyY = Math.min(yOpen, yClose);
      var bodyH = Math.max(Math.abs(yClose - yOpen), 2);
      ctx.fillRect(x - candleWidth / 2, bodyY, candleWidth, bodyH);
    }
  }

  async function fetchChartData() {
    try {
      var data = await BI.fetchJSON(CFG.api.binanceKlines, { timeout: 8000, retries: 1 });
      candles = data.map(function (k) {
        return { o: parseFloat(k[1]), h: parseFloat(k[2]), l: parseFloat(k[3]), c: parseFloat(k[4]) };
      });
      drawChart();
    } catch (e) { /* falha silenciosa */ }
  }

 async function fetchMSTR() {
  if (!mstrEl) return;

  try {
    var url = CFG.api.corsProxy + encodeURIComponent(CFG.api.mstrYahoo);

    var response = await BI.fetchJSON(url, {
      timeout: 9000,
      retries: 1
    });

    // Compatível com vários proxies
    var json = response.contents
      ? JSON.parse(response.contents)
      : response;

    if (
      !json ||
      !json.chart ||
      !json.chart.result ||
      !json.chart.result.length
    ) {
      throw new Error("Resposta inválida do Yahoo.");
    }

    var meta = json.chart.result[0].meta;

    if (!meta) {
      throw new Error("Meta inexistente.");
    }

    var price = Number(meta.regularMarketPrice);

    var prevClose =
      Number(meta.chartPreviousClose) ||
      Number(meta.previousClose);

    if (!Number.isFinite(price)) {
      throw new Error("Preço inválido.");
    }

    // Atualiza somente quando recebeu um valor válido
    mstrEl.textContent = BI.formatUSD(price);

    if (
      Number.isFinite(prevClose) &&
      prevClose > 0 &&
      mstrChangeEl
    ) {
      var pct = ((price - prevClose) / prevClose) * 100;

      mstrChangeEl.textContent = BI.formatPct(pct);
      mstrChangeEl.className =
        "bci-change " + (pct >= 0 ? "up" : "down");
    }

  } catch (e) {

    // NÃO limpa a tela.
    // Mantém o último preço válido.
    console.warn("Yahoo MSTR indisponível:", e);

  }
}

  function connect() {
    var ws;
    try { ws = new WebSocket(CFG.api.binanceWs); }
    catch (e) { return; }

    ws.onopen = function () {
      if (dotEl) dotEl.className = 'btc-live-dot live';
      if (statusEl) statusEl.textContent = 'AO VIVO';
    };

    ws.onmessage = function (e) {
      var payload = JSON.parse(e.data);
      var stream = payload.stream;
      var data = payload.data;

      if (stream === 'btcusdt@ticker') {
        var p = parseFloat(data.c);
        var pct = parseFloat(data.P);
        if (candles.length > 0) {
          var last = candles[candles.length - 1];
          last.c = p;
          if (p > last.h) last.h = p;
          if (p < last.l) last.l = p;
          drawChart();
        }
        var dir = lastPrice === null ? 0 : (p > lastPrice ? 1 : (p < lastPrice ? -1 : 0));
        lastPrice = p;
        if (priceEl) {
          priceEl.textContent = BI.formatUSD(p);
          priceEl.className = 'btc-price ' + (dir === 1 ? 'up' : dir === -1 ? 'down' : '');
        }
        if (change24hEl) {
          change24hEl.textContent = (pct >= 0 ? '\u25B2 +' : '\u25BC ') + pct.toFixed(2) + '% 24h';
          change24hEl.className = 'btc-change-badge ' + (pct >= 0 ? 'up' : 'down');
        }
        updateTopVariation(p);
        if (flashTimer) clearTimeout(flashTimer);
        flashTimer = setTimeout(function () { if (priceEl) priceEl.className = 'btc-price'; }, 700);
      }
      else if (stream === 'btcbrl@ticker') {
        if (brlEl) brlEl.textContent = BI.formatBRL(parseFloat(data.c));
        var brlPct = parseFloat(data.P);
        if (brlChangeEl) {
          brlChangeEl.textContent = (brlPct >= 0 ? '\u25B2 +' : '\u25BC ') + brlPct.toFixed(2) + '%';
          brlChangeEl.className = 'bci-change ' + (brlPct >= 0 ? 'up' : 'down');
        }
      }
      else if (stream === 'usdtbrl@ticker') {
        var usdVal = parseFloat(data.c);
        if (usdBrlEl) usdBrlEl.textContent = BI.formatBRL(usdVal);
        var usdPct = parseFloat(data.P);
        if (usdChangeEl) {
          usdChangeEl.textContent = (usdPct >= 0 ? '\u25B2 +' : '\u25BC ') + usdPct.toFixed(2) + '%';
          usdChangeEl.className = 'bci-change ' + (usdPct >= 0 ? 'up' : 'down');
        }
      }
    };

    ws.onclose = function () {
      if (dotEl) dotEl.className = 'btc-live-dot';
      if (statusEl) statusEl.textContent = 'RECONECTANDO';
      setTimeout(connect, 3000);
    };
    ws.onerror = function () { ws.close(); };
  }

  // WS (preços ao vivo) e klines (mini-gráfico) em paralelo: um klines lento
  // ou travado não pode mais atrasar os preços.
  connect();
  fetchChartData();
  fetchMSTR();
  setInterval(fetchMSTR, 60000);
  if (typeof ResizeObserver === 'function') {
    var chartResizeObserver = new ResizeObserver(function () {
      var rect = canvas.getBoundingClientRect();
      var w = Math.round(rect.width);
      var h = Math.round(rect.height);
      if (w > 0 && h > 0 && (w !== lastChartW || h !== lastChartH)) {
        drawChart();
      }
    });
    chartResizeObserver.observe(canvas.parentElement || canvas);
  }
  window.addEventListener('resize', drawChart);
};
