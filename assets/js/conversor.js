/**
 * BITCOIN INICIANTES — Conversor Bidirecional Profissional
 * Limitação dinâmica: 8 casas p/ BTC, 2 casas p/ Moedas Fiduciárias (USD/BRL).
 * Título dinâmico conforme ativos selecionados.
 */

document.addEventListener('DOMContentLoaded', () => {
  const inputLeft = document.getElementById('preev-left-input');
  const selectLeft = document.getElementById('preev-left-select');
  const inputRight = document.getElementById('preev-right-input');
  const selectRight = document.getElementById('preev-right-select');
  const canvas = document.getElementById('preev-canvas');
  const tfBtns = document.querySelectorAll('.preev__tf-btn');
  const chartTypeBtns = document.querySelectorAll('[data-chart-type]');
  const drawToggleBtn = document.getElementById('preev-draw-toggle');
  const drawOptionsEl = document.getElementById('preev-draw-options');
  const drawToolBtns = document.querySelectorAll('[data-draw-tool]');
  const changeEl = document.getElementById('preev-change');
  const highEl = document.getElementById('preev-high');
  const lowEl = document.getElementById('preev-low');
  const titleEl = document.querySelector('.preev__title'); // Seleciona o título
  const PUBLIC_MARKERS_URL = 'https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/public-markers';

  let activeTimeframe = '1D';
  let externalAsset = null;       // { kind:'crypto'|'stock', symbol, pair, label }
  let stockPollTimer = null;
  let markerMode = false;
  let drawingTool = 'line';
  let markerLines = [];      // [{ y }] linhas horizontais (fração da altura do canvas)
  let markerDraft = null;    // reservado
  let exchangeRate = 0; 
  let pricesHistory = [];
  let candlesHistory = [];
  let openPriceReference = 0;
  let chartMode = 'candles';
  let chartState = null; // guarda coords/preços do último desenho p/ o hover
  let tickerAbortController = null;
  let historyAbortController = null;
  let selectionGeneration = 0;
  let visualChart = null;
  let syncFsHeroDisplay = null;
  let syncFsRsiData = null;
  let syncMfsHeaderDisplay = null;
  let syncSearchedQuote = null;
  let visualGeneration = -1;
  let visualHistoryRequest = null;
  let visualCandles = [];
  const CRYPTO_VISUAL_LIMIT = 300;
  let klineSocket = null;
  let klineSocketKey = '';
  let klineReconnectTimer = null;
  let tooltipHideTimer = null;
  let resizeTimeout = null;
  let lastTouchMarkerAt = 0;
  let lastPublicMarkerUpdate = 0;
  let publicMarkerPollTimer = null;
  let publicMarkerWasHidden = document.hidden;
  let pendingPublicMarkerPull = null;
  let queuedPublicMarkerPull = false;
  let publicMarkerRequestId = 0;
  let publicMarkerAbortController = null;
  const publicMarkerSyncState = new Map();
  const EXTERNAL_SELECT_VALUE = '__EXTERNAL_ASSET__';

  // --- Escala Y manual (drag no eixo de preços) ---
  let yScaleManual = null; // { min, max } ou null (auto)
  let yScaleDrag = null;   // { startY, startMin, startMax } durante drag
  let srAutoActivate = true; // ativa S/R automaticamente no primeiro load

  // Largura (em px) reservada para o eixo de preços à esquerda do gráfico
  const AXIS_W = 56;

  function formatAxisValue(val) {
    const abs = Math.abs(val);
    if (abs >= 1e12) return (val / 1e12).toFixed(1) + " T";
    if (abs >= 1e9) return (val / 1e9).toFixed(1) + " B";
    if (abs >= 1e6) return (val / 1e6).toFixed(1) + " M";
    if (abs >= 1e4) return val.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
    if (abs >= 100) return val.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
    return val.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // Elemento de tooltip (criado dinamicamente e inserido no wrapper do gráfico)
  const chartWrap = document.querySelector('.preev__chart-wrap');
  const tooltipEl = document.createElement('div');
  tooltipEl.className = 'preev__chart-tooltip';
  const chartDateEl = document.createElement('div');
  chartDateEl.className = 'preev__chart-date';
  if (chartWrap) {
    chartWrap.appendChild(tooltipEl);
    chartWrap.appendChild(chartDateEl);
  }

  // Badge "AO VIVO" (criado dinamicamente e inserido no card do conversor)
  const previewContainer = document.querySelector('.preev__container');
  const liveBadge = document.createElement('div');
  liveBadge.className = 'preev__live-badge';
  liveBadge.innerHTML = '<span class="preev__live-dot live"></span><span class="preev__live-text">AO VIVO</span>';
  if (previewContainer) previewContainer.appendChild(liveBadge);
  const liveDotEl = liveBadge.querySelector('.preev__live-dot');
  const liveTextEl = liveBadge.querySelector('.preev__live-text');
  const restoreBtcBtn = document.createElement('button');
  restoreBtcBtn.type = 'button';
  restoreBtcBtn.className = 'preev__restore-btc';
  restoreBtcBtn.textContent = 'Voltar para BTC/USD';
  restoreBtcBtn.hidden = true;
  restoreBtcBtn.style.cssText = 'align-self:flex-start;margin:2px 0 6px;padding:4px 8px;border:1px solid rgba(0,0,0,.2);border-radius:6px;background:#fff;color:#333;font-size:11px;cursor:pointer;';
  if (previewContainer) previewContainer.insertBefore(restoreBtcBtn, chartWrap || previewContainer.firstChild);

  /**
   * Atualiza o indicador visual de conexão (verde pulsando / vermelho parado)
   */
  function setLiveStatus(isLive) {
    if (!liveDotEl) return;
    liveDotEl.classList.toggle('live', isLive);
    liveDotEl.classList.toggle('offline', !isLive);
    if (liveTextEl) liveTextEl.textContent = isLive ? 'AO VIVO' : 'OFFLINE';
  }

  /**
   * Ativa/desativa o modo "ativo carregado pelo ticker" (cripto ou stock).
   */
  function setExternalAsset(asset, options = {}) {
    const previousIdentity = externalAsset
      ? `${externalAsset.kind}:${externalAsset.symbol}:${externalAsset.pair || ''}`
      : `pair:${selectLeft.value}:${selectRight.value}`;
    const nextIdentity = asset
      ? `${asset.kind}:${asset.symbol}:${asset.pair || ''}`
      : options.restoreBtc
        ? 'pair:BTC:USD'
        : `pair:${selectLeft.value}:${selectRight.value}`;
    externalAsset = asset || null;
    invalidateSelection();
    syncExternalConverterUi(Boolean(options.restoreBtc));
    if (previousIdentity !== nextIdentity) {
      // Nunca deixe candles de um ativo aparecerem sob o título de outro.
      candlesHistory = [];
      pricesHistory = [];
      openPriceReference = 0;
      chartState = null;
      const ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
      if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
      drawActiveChart();
    }
    yScaleManual = null;
    yScaleDrag = null;
    // Desativar S/R ao trocar para stock (S/R só existe para criptos)
    if (externalAsset && externalAsset.kind === 'stock' && window.DynamicSR && window.DynamicSR.isActive()) {
      window.DynamicSR.deactivate();
      if (srToggleBtn) srToggleBtn.setAttribute('aria-pressed', 'false');
      syncMfsHeaderDisplay?.();
    }
    clearTimeout(stockPollTimer);
    stockPollTimer = null;
    if (externalAsset && externalAsset.kind === 'stock') setLiveStatus(false);
    updateChartTitle();
    hideTooltip();
    fetchCurrentTicker();
    fetchHistoricalTrends();
    if (externalAsset && externalAsset.kind === 'stock') {
      stockPollTimer = setInterval(fetchHistoricalTrends, 20000);
    }
    loadMarkers();
  }

  function isExternal() {
    return !!(externalAsset);
  }

  // B3 (.SA) e Ibovespa cotam em reais.
  function isB3Symbol(sym) {
    return /\.SA$|^\^BVSP$/i.test(String(sym || '').trim());
  }

  function invalidateSelection({ ticker = true } = {}) {
    selectionGeneration++;
    visualHistoryRequest?.abort();
    visualHistoryRequest = null;
    visualCandles = [];
    if (ticker) tickerAbortController?.abort();
    historyAbortController?.abort();
    clearTimeout(klineReconnectTimer);
    const socket = klineSocket;
    klineSocket = null;
    klineSocketKey = '';
    if (socket) socket.close();
  }

  function normalizeCanonicalCryptoSymbol(raw) {
    const cleaned = String(raw || '').trim().toUpperCase().replace(/[\s/_-]+/g, '');
    if (!cleaned) return '';
    if (cleaned.endsWith('USDT') || cleaned.endsWith('BRL')) return cleaned;
    if (cleaned.endsWith('USD') && cleaned.length > 3) return `${cleaned.slice(0, -3)}USDT`;
    return `${cleaned}USDT`;
  }

  function canonicalMarkerAssetKey({ externalAsset: ext = null, from = '', to = '' } = {}) {
    if (ext) {
      if (ext.kind === 'stock') {
        const sym = String(ext.symbol || '').trim().toUpperCase().replace(/\s+/g, '');
        return sym || 'UNKNOWN';
      }
      const rawPair = ext.pair || ext.symbol || '';
      return normalizeCanonicalCryptoSymbol(rawPair) || 'BTCUSDT';
    }
    const left = String(from || '').trim().toUpperCase();
    const right = String(to || '').trim().toUpperCase();
    if (left === 'BTC' && right === 'USD') return 'BTCUSDT';
    if (left === 'USD' && right === 'BTC') return 'BTCUSDT:inv';
    if (left === 'BTC' && right === 'BRL') return 'BTCBRL';
    if (left === 'BRL' && right === 'BTC') return 'BTCBRL:inv';
    if (left === 'USD' && right === 'BRL') return 'USDTBRL';
    if (left === 'BRL' && right === 'USD') return 'USDTBRL:inv';
    if (left && right) return `${left}${right}`;
    return 'BTCUSDT';
  }

  /**
   * Chave canônica do localStorage e do Worker para desenhos por ativo/par exibido.
   */
  function markerStorageKey() {
    const key = canonicalMarkerAssetKey({
      externalAsset,
      from: selectLeft?.value,
      to: selectRight?.value,
    });
    return `estudebitcoin:markers:${key}`;
  }

  function getMarkerSyncState(assetKey) {
    let state = publicMarkerSyncState.get(assetKey);
    if (!state) {
      state = { rev: 0, pendingWrites: 0, inFlight: false, queuedSnapshot: null, writePromise: Promise.resolve() };
      publicMarkerSyncState.set(assetKey, state);
    }
    return state;
  }

  function isDataRay(marker) {
    return (
      (marker?.type === 'ray' &&
        [marker.t1, marker.p1, marker.t2, marker.p2].every(Number.isFinite) &&
        marker.p1 > 0 && marker.p2 > 0) ||
      (marker?.type === 'hline' && Number.isFinite(marker.price) && marker.price > 0)
    );
  }
  function isValidMarker(marker) {
    if (isDataRay(marker)) return true;
    if (!Number.isFinite(marker?.price) || marker.price <= 0) return false;
    if (marker?.type === 'text') return typeof marker.text === 'string' && marker.text.trim().length > 0 && Number.isFinite(marker.x) && marker.x >= 0 && marker.x <= 1;
    if (marker?.type === 'ray') return Number.isFinite(marker.x) && Number.isFinite(marker.endX) && Number.isFinite(marker.endPrice) && marker.x >= 0 && marker.x <= 1 && marker.endX >= 0 && marker.endX <= 1 && marker.endPrice > 0 && Math.abs(marker.endX - marker.x) >= 0.01;
    return !marker?.type || marker.type === 'line';
  }
  function syncRaysToVisualChart() {
    visualChart?.setRays?.(markerLines.filter(isDataRay));
  }
  function saveMarkers(assetKey = markerStorageKey()) {
    try {
      localStorage.setItem(assetKey, JSON.stringify(markerLines));
    } catch (err) { /* localStorage indisponível */ }
  }

  function loadMarkers() {
    lastPublicMarkerUpdate = 0;
    publicMarkerRequestId += 1;
    publicMarkerAbortController?.abort();
    publicMarkerAbortController = null;
    pendingPublicMarkerPull = null;
    queuedPublicMarkerPull = false;
    markerLines = [];
    try {
      const raw = localStorage.getItem(markerStorageKey());
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) markerLines = parsed.filter(visualChart ? isDataRay : isValidMarker);
      }
    } catch (err) { /* localStorage indisponível */ }
    syncRaysToVisualChart();
    renderBaseChart();
    void pullPublicMarkers(true);
  }

  async function publicMarkersRequest(method, bodyPayload, assetKey = markerStorageKey(), signal) {
    const url = new URL(PUBLIC_MARKERS_URL);
    url.searchParams.set('asset', assetKey);
    const response = await fetch(url, {
      method,
      cache: 'no-store',
      signal,
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
      body: method === 'POST' ? JSON.stringify(bodyPayload) : undefined,
    });
    if (!response.ok) throw new Error(`public-markers-${response.status}`);
    return response.json();
  }

  function pushPublicMarkers(assetKey = markerStorageKey(), snapshot = markerLines.map(d => ({ ...d }))) {
    const state = getMarkerSyncState(assetKey);
    const cloned = snapshot.map(d => ({ ...d }));
    if (state.inFlight) {
      state.queuedSnapshot = cloned;
      return state.writePromise;
    }
    state.inFlight = true;
    state.pendingWrites = 1;
    const drain = (async () => {
      let current = cloned;
      try {
        while (current) {
          const payload = visualChart
            ? { schemaVersion: 2, drawings: current }
            : { markers: current };
          try {
            const data = await publicMarkersRequest('POST', payload, assetKey);
            if (visualChart) {
              if (data && data.schemaVersion === 2 && Number.isInteger(data.rev) && data.rev > state.rev) {
                state.rev = data.rev;
              }
            } else {
              lastPublicMarkerUpdate = Number(data?.updatedAt) || lastPublicMarkerUpdate;
            }
          } catch (err) {
            console.warn('Public marker sync error', err);
          }
          current = state.queuedSnapshot;
          state.queuedSnapshot = null;
        }
      } finally {
        state.inFlight = false;
        state.pendingWrites = 0;
      }
    })();
    state.writePromise = drain;
    return drain;
  }

  function pullPublicMarkers(queueIfBusy = false) {
    if (pendingPublicMarkerPull) {
      if (queueIfBusy) queuedPublicMarkerPull = true;
      return pendingPublicMarkerPull;
    }
    const assetKey = markerStorageKey();
    const reqId = ++publicMarkerRequestId;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    publicMarkerAbortController = controller;
    const request = (async () => {
      try {
        const data = await publicMarkersRequest('GET', undefined, assetKey, controller?.signal);
        if (controller?.signal?.aborted) return;
        if (reqId !== publicMarkerRequestId || assetKey !== markerStorageKey()) return;
        if (visualChart) {
          if (!data || typeof data !== 'object' || data.schemaVersion !== 2 || !Array.isArray(data.drawings)) {
            return;
          }
          const state = getMarkerSyncState(assetKey);
          if (state.pendingWrites > 0) return;
          const rev = Number.isInteger(data.rev) && data.rev >= 0 ? data.rev : 0;
          if (rev === 0 || rev <= state.rev) return;
          if (!data.drawings.every(isDataRay)) return;
          markerLines = data.drawings.map(d => ({ ...d }));
          state.rev = rev;
          saveMarkers(assetKey);
          syncRaysToVisualChart();
          renderBaseChart();
          return;
        }
        const updatedAt = Number(data?.updatedAt) || 0;
        if (!updatedAt || updatedAt <= lastPublicMarkerUpdate) return;
        markerLines = Array.isArray(data.markers) ? data.markers.filter(isValidMarker) : [];
        lastPublicMarkerUpdate = updatedAt;
        saveMarkers(assetKey);
        syncRaysToVisualChart();
        renderBaseChart();
      } catch (err) {
        if (controller?.signal?.aborted || err?.name === 'AbortError') return;
        console.warn('Public marker sync error', err);
      }
    })();
    pendingPublicMarkerPull = request;
    void request.finally(() => {
      if (pendingPublicMarkerPull === request) pendingPublicMarkerPull = null;
      if (publicMarkerAbortController === controller) publicMarkerAbortController = null;
      if (queuedPublicMarkerPull && !pendingPublicMarkerPull) {
        queuedPublicMarkerPull = false;
        void pullPublicMarkers();
      }
    });
    return request;
  }

  function startPublicMarkerPolling() {
    if (publicMarkerPollTimer) clearInterval(publicMarkerPollTimer);
    publicMarkerPollTimer = null;
    if (!document.hidden) publicMarkerPollTimer = setInterval(() => void pullPublicMarkers(), 30000);
  }

  function isExternalStock() {
    return !!externalAsset && externalAsset.kind === 'stock';
  }

  /**
   * Título do cartão: nome do ativo carregado, ou o par normal do conversor.
   */
  function updateChartTitle() {
    updateFullscreenWatermark();
    if (!titleEl) return;
    if (externalAsset) {
      const label = externalAsset.label || externalAsset.symbol;
      titleEl.textContent = `${label} para ${externalAsset.kind === 'stock' && isB3Symbol(externalAsset.symbol) ? 'Real Brasileiro' : 'US Dólar'}`;
      return;
    }
    const fromName = assetNames[selectLeft.value] || selectLeft.value;
    const toName = assetNames[selectRight.value] || selectRight.value;
    titleEl.textContent = `${fromName} para ${toName}`;
  }

  /**
   * Moeda usada no rodapé/tooltips: no modo externo usamos USD (stocks) ou USDT (cripto).
   */
  function displayCurrency() {
    if (isExternal()) {
      if (externalAsset.kind === 'stock') return isB3Symbol(externalAsset.symbol) ? 'BRL' : 'USD';
      return 'USDT';
    }
    return selectRight.value;
  }

  function displayDecimals() {
    if (isExternal()) return 2;
    return displayCurrency() === 'BTC' ? 8 : 2;
  }

  function visualCurrency() {
    if (isExternalStock()) {
      return /\.SA$|^\^BVSP$/i.test(externalAsset.symbol) ? 'BRL' : 'USD';
    }
    const config = getChartConfig();
    return !config?.invert && config?.symbol.endsWith('USDT') ? 'USDT' : displayCurrency();
  }

  function visualTicker() {
    if (externalAsset) {
      const symbol = externalAsset.symbol.toUpperCase();
      return symbol === '^BVSP' ? 'IBOV' : symbol.replace(/\.SA$/, '');
    }
    const symbol = getChartConfig()?.symbol;
    if (symbol === 'BTCBRL' || symbol === 'BTCUSDT') return 'BTC';
    if (symbol === 'USDTBRL') return 'USDT';
    return selectLeft.value;
  }

  // Only the visual buffer receives the additional history. Recent operational
  // candles take precedence on overlap, including live updates during the fetch.
  function mergeVisualCandles(older, recent) {
    const byTime = new Map();
    for (const candle of older) byTime.set(candle.time, candle);
    for (const candle of recent) byTime.set(candle.time, { ...candle });
    return [...byTime.values()].sort((a, b) => a.time - b.time).slice(-CRYPTO_VISUAL_LIMIT);
  }

  // Market-data host (api.binance.com hangs on some networks) with a 6s
  // timeout combined with the caller's AbortController (supersede). Uses
  // AbortSignal.any when available; otherwise links a manual controller.
  // A timeout rejects without aborting the caller's signal, so callers can
  // tell "timed out/failed" (show OFFLINE) from "superseded" (stay silent).
  const BINANCE_VISION_BASE = 'https://data-api.binance.vision/api/v3';
  const CONVERTER_FETCH_TIMEOUT_MS = 6000;
  function converterFetch(url, controller) {
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout && typeof AbortSignal.any === 'function') {
      return fetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(CONVERTER_FETCH_TIMEOUT_MS)]) });
    }
    const linked = new AbortController();
    const timer = setTimeout(() => linked.abort(), CONVERTER_FETCH_TIMEOUT_MS);
    const onExternalAbort = () => linked.abort();
    if (controller.signal.aborted) linked.abort();
    else controller.signal.addEventListener('abort', onExternalAbort, { once: true });
    return fetch(url, { signal: linked.signal }).finally(() => {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', onExternalAbort);
    });
  }

  async function extendVisualHistory(config, tf) {
    if (!visualChart || visualHistoryRequest) return;
    const request = visualHistoryRequest = new AbortController();
    const generation = selectionGeneration;
    let loaded = false;
    try {
      const response = await converterFetch(`${BINANCE_VISION_BASE}/klines?symbol=${config.symbol}&interval=${tf.interval}&limit=${CRYPTO_VISUAL_LIMIT}`, request);
      if (!response.ok) return;
      const data = await response.json();
      if (request.signal.aborted || generation !== selectionGeneration || !Array.isArray(data)) return;
      const normalized = data.map(row => Array.isArray(row) ? normalizeKline(row, config.invert) : null).filter(Boolean);
      if (!normalized.length) return;
      const history = tf.aggregate === 'year' ? aggregateAnnualCandles(normalized) : normalized;
      const first = visualCandles[0]?.time;
      visualCandles = mergeVisualCandles(history.filter(candle => first == null || candle.time < first), visualCandles);
      loaded = true;
      drawActiveChart();
    } catch {
      // The operational chart data remain available if the visual fetch fails.
    } finally {
      if (visualHistoryRequest === request) visualHistoryRequest = null;
    }
  }

  const timeframeParams = {
    '1H': { interval: '1h', limit: 60 },
    '15M': { interval: '15m', limit: 60 },
    '1D': { interval: '1d', limit: 60 },
    '1W': { interval: '1w', limit: 60 },
    '1M': { interval: '1M', limit: 60 },
    // A Binance não oferece candle anual; agregamos os candles mensais por ano civil.
    '1Y': { interval: '1M', limit: 120, aggregate: 'year' }
  };

  /**
   * Mapeia os nomes amigáveis para o título
   */
  const assetNames = {
    'BTC': 'Bitcoin',
    'USD': 'US Dólar',
    'BRL': 'Real Brasileiro'
  };

  /**
   * Atualiza o título dinamicamente
   */
  function updateTitle() {
    if (titleEl) {
      if (externalAsset) {
        const label = externalAsset.label || externalAsset.symbol;
        titleEl.textContent = `${label} para ${externalAsset.kind === 'stock' && isB3Symbol(externalAsset.symbol) ? 'Real Brasileiro' : 'US Dólar'}`;
        return;
      }
      const fromName = assetNames[selectLeft.value] || selectLeft.value;
      const toName = assetNames[selectRight.value] || selectRight.value;
      titleEl.textContent = `${fromName} para ${toName}`;
    }
  }

  /**
   * Configuração inicial padrão: BTC para USD
   */
  function setInitialDefaults() {
    selectLeft.value = 'BTC';
    selectRight.value = 'USD';
    updateTitle();

    // Acessibilidade básica
    inputLeft.setAttribute('aria-label', 'Valor a converter, moeda de origem');
    selectLeft.setAttribute('aria-label', 'Moeda de origem');
    inputRight.setAttribute('aria-label', 'Valor convertido, moeda de destino');
    selectRight.setAttribute('aria-label', 'Moeda de destino');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Gráfico de tendência de preço no período selecionado');
  }

  const FS_FRIENDLY_MAP = {
    '^BVSP': 'IBOV', '^GSPC': 'S&P 500', '^NDX': 'NASDAQ 100',
    'GC=F': 'OURO', 'SI=F': 'PRATA', 'HG=F': 'COBRE', 'BZ=F': 'BRENT'
  };
  function friendlyFullscreenTicker() {
    const sym = externalAsset ? String(externalAsset.symbol || '').trim().toUpperCase() : visualTicker();
    const catalog = window.EstudeBitcoin?.getTickerCatalog?.();
    if (catalog?.categories) {
      for (const tab of ['crypto', 'stocks', 'b3']) {
        const match = (catalog.categories[tab] || []).find(item => String(item.symbol || '').toUpperCase() === sym);
        if (match?.ticker) return match.ticker;
      }
    }
    return FS_FRIENDLY_MAP[sym] || visualTicker();
  }
  function fullscreenWatermarkData() {
    if (externalAsset) {
      const sym = String(externalAsset.symbol || '').trim().toUpperCase();
      const ticker = friendlyFullscreenTicker();
      let name = typeof externalAsset.label === 'string' ? externalAsset.label.trim() : '';
      const catalog = window.EstudeBitcoin?.getTickerCatalog?.();
      if (catalog?.categories) {
        for (const tab of ['crypto', 'stocks', 'b3']) {
          const match = (catalog.categories[tab] || []).find(item => String(item.symbol || '').toUpperCase() === sym);
          if (match?.label && String(match.label).trim()) {
            name = String(match.label).trim();
            break;
          }
        }
      }
      if (!name || name.toUpperCase() === ticker.toUpperCase() || name.toUpperCase() === sym) {
        name = '';
      }
      return { ticker, name };
    }
    const left = String(selectLeft?.value || 'BTC').trim().toUpperCase();
    const right = String(selectRight?.value || 'USD').trim().toUpperCase();
    const ticker = left === right ? left : `${left}/${right}`;
    const name = assetNames[left] || '';
    return { ticker, name };
  }
  // Mesmos rótulos dos botões de timeframe (1W/1Y são valores internos).
  const FS_TIMEFRAME_LABELS = { '15M': '15M', '1H': '1H', '1D': '1D', '1W': '1S', '1M': '1M', '1Y': '1A' };
  function updateFullscreenWatermark() {
    const tickerEl = document.getElementById('preev-fs-watermark-ticker');
    const nameEl = document.getElementById('preev-fs-watermark-name');
    if (!tickerEl && !nameEl) return;
    const { ticker, name } = fullscreenWatermarkData();
    const tfLabel = FS_TIMEFRAME_LABELS[activeTimeframe] || activeTimeframe;
    if (tickerEl) tickerEl.textContent = ticker;
    if (nameEl) nameEl.textContent = name ? `${name} · ${tfLabel}` : tfLabel;
  }
  function pillTicker() {
    if (!externalAsset) return selectLeft.value;
    const sym = String(externalAsset.symbol || '').trim().toUpperCase();
    const PILL_SHORT_MAP = {
      '^BVSP': 'IBOV', '^GSPC': 'S&P', '^NDX': 'NDX',
      'GC=F': 'OURO', 'SI=F': 'PRATA', 'HG=F': 'COBRE', 'BZ=F': 'BRENT'
    };
    return PILL_SHORT_MAP[sym] || sym.replace(/\.SA$/, '').replace(/USDT$/, '');
  }

  function syncExternalConverterUi(restoreBtc = false) {
    if (!selectLeft || !selectRight) return;
    const existing = selectLeft.querySelector(`option[value="${EXTERNAL_SELECT_VALUE}"]`);
    if (externalAsset) {
      const option = existing || document.createElement('option');
      option.value = EXTERNAL_SELECT_VALUE;
      option.textContent = pillTicker();
      if (!existing) selectLeft.appendChild(option);
      selectLeft.value = EXTERNAL_SELECT_VALUE;
      selectRight.value = 'USD';
      selectLeft.setAttribute('aria-label', `Ativo carregado: ${externalAsset.label || option.textContent}`);
      selectRight.setAttribute('aria-label', 'Moeda de cotação');
      restoreBtcBtn.hidden = false;
      return;
    }
    if (existing) existing.remove();
    if (restoreBtc) {
      selectLeft.value = 'BTC';
      selectRight.value = 'USD';
    }
    selectLeft.setAttribute('aria-label', 'Moeda de origem');
    selectRight.setAttribute('aria-label', 'Moeda de destino');
    restoreBtcBtn.hidden = true;
  }

  /**
   * Limita as casas decimais dinamicamente conforme o ativo
   */
  function limitarCasas(input, ativo) {
    const maxCasas = ativo === 'BTC' ? 8 : 2;
    let valor = input.value.replace(',', '.');
    valor = valor.replace(/[^0-9.]/g, '');

    const partes = valor.split('.');
    if (partes.length > 2) {
        valor = partes[0] + '.' + partes.slice(1).join('');
    }

    if (valor.includes('.')) {
        const [inteiro, decimal] = valor.split('.');
        valor = inteiro + '.' + decimal.slice(0, maxCasas);
    }
    input.value = valor.replace('.', ',');
  }

  /** Configura o par usado pelo conversor e pelo gráfico ativo. */
  function getConverterConfig() {
    if (externalAsset) {
      if (externalAsset.kind === 'stock') return { symbol: externalAsset.symbol, invert: false, external: true, stock: true };
      return { symbol: externalAsset.pair || `${externalAsset.symbol}USDT`, invert: false, external: true };
    }
    const from = selectLeft.value;
    const to = selectRight.value;
    if (from === to) return null;

    if (from === 'BTC' && to === 'USD') return { symbol: 'BTCUSDT', invert: false };
    if (from === 'USD' && to === 'BTC') return { symbol: 'BTCUSDT', invert: true };
    if (from === 'BTC' && to === 'BRL') return { symbol: 'BTCBRL', invert: false };
    if (from === 'BRL' && to === 'BTC') return { symbol: 'BTCBRL', invert: true };
    if (from === 'USD' && to === 'BRL') return { symbol: 'USDTBRL', invert: false };
    if (from === 'BRL' && to === 'USD') return { symbol: 'USDTBRL', invert: true };
    return null;
  }

  /**
   * Config do GRÁFICO (ativo exibido): ativo externo (crypto/stock) se houver,
   * senão o par do conversor. É o que alimenta candles/stats/histórico.
   */
  function getChartConfig() {
    if (externalAsset && externalAsset.kind === 'crypto') {
      return { symbol: externalAsset.pair, invert: false };
    }
    if (externalAsset && externalAsset.kind === 'stock') {
      return null; // stocks usam fetchStockCandles separado
    }
    return getConverterConfig();
  }

  function parseCleanFloat(val) {
    let raw = val.toString().replace(/\s/g, '').replace(/\./g, '').replace(',', '.');
    return parseFloat(raw) || 0;
  }

  function normalizeCandle(candle) {
    if (!candle) return null;
    const time = Number(candle.time);
    let open = Number(candle.open);
    let high = Number(candle.high);
    let low = Number(candle.low);
    let close = Number(candle.close);
    if (![time, open, high, low, close].every(Number.isFinite) || time <= 0 || close <= 0) return null;
    if (open === 0 && high === 0 && low === 0) open = high = low = close;
    if (open <= 0 || high <= 0 || low <= 0) return null;
    if (high < low || high < Math.max(open, close) || low > Math.min(open, close)) return null;
    return { time, open, high, low, close };
  }

  function validCandleArray(candles) {
    return (Array.isArray(candles) ? candles : []).map(normalizeCandle).filter(Boolean);
  }

  function formatNumber(val, asset) {
    if (isNaN(val) || val === null) return '—';
    const isCrypto = asset === 'BTC';
    return val.toLocaleString('pt-BR', {
      minimumFractionDigits: isCrypto ? 0 : 2,
      maximumFractionDigits: isCrypto ? 8 : 2
    });
  }

  function calculateConversion(triggerBox) {
    if (selectLeft.value === selectRight.value) {
        if (triggerBox === 'left') inputRight.value = inputLeft.value;
        else inputLeft.value = inputRight.value;
        return;
    }

    const config = getConverterConfig();
    if (!config || exchangeRate <= 0) return;

    const rate = config.invert ? (1 / exchangeRate) : exchangeRate;

    if (triggerBox === 'left') {
        const val = parseCleanFloat(inputLeft.value);
        inputRight.value = formatNumber(val * rate, selectRight.value);
    } else {
        const val = parseCleanFloat(inputRight.value);
        inputLeft.value = formatNumber(val * (1 / rate), selectLeft.value);
    }
  }

  async function fetchCurrentTicker() {
    const config = getConverterConfig();

    if (isExternalStock()) {
      const last = normalizeCandle(candlesHistory[candlesHistory.length - 1]);
      if (last) {
        exchangeRate = last.close;
        if (document.activeElement !== inputLeft && document.activeElement !== inputRight) calculateConversion('left');
      }
      return;
    }

    // Sem par de conversão (selects iguais): apenas atualiza stats do gráfico via candles.
    if (!config) {
        const candles = candlesHistory;
        if (candles.length) {
          const highs = candles.map(c => c.high);
          const lows = candles.map(c => c.low);
          const lastClose = candles[candles.length - 1].close;
          renderStats(Math.max(...highs), Math.min(...lows), ((lastClose - openPriceReference) / openPriceReference) * 100);
        }
        return;
    }

    // Cancela uma requisição anterior ainda pendente (ex: usuário trocou de par rápido)
    if (tickerAbortController) tickerAbortController.abort();
    const request = tickerAbortController = new AbortController();

    try {
      const res = await converterFetch(`${BINANCE_VISION_BASE}/ticker/price?symbol=${config.symbol}`, request);
      if (!res.ok) throw new Error(`Binance ticker HTTP ${res.status}`);
      const data = await res.json();
      if (request.signal.aborted) return;
      const price = Number(data?.price);
      if (Number.isFinite(price) && price > 0) {
        exchangeRate = price;
        if (document.activeElement !== inputLeft && document.activeElement !== inputRight) {
          calculateConversion('left');
        }
      }
      setLiveStatus(true);
    } catch (err) {
      if (request.signal.aborted) return; // superseded by a newer ticker request
      console.warn("Binance API error", err);
      setLiveStatus(false);
    }
  }

  async function fetchHistoricalTrends() {
    if (isExternalStock()) {
      await fetchStockCandles();
      return;
    }
    const config = getChartConfig();
    if (!config) return;

    // Cancela uma requisição de histórico anterior ainda pendente
    if (historyAbortController) historyAbortController.abort();
    const request = historyAbortController = new AbortController();

    const tf = timeframeParams[activeTimeframe];
    try {
      const res = await converterFetch(`${BINANCE_VISION_BASE}/klines?symbol=${config.symbol}&interval=${tf.interval}&limit=${tf.limit}`, request);
      const data = await res.json();
      if (request.signal.aborted) return;
      if (res.ok && Array.isArray(data) && data.length > 0) {
        const normalizedCandles = data.map(kline => normalizeKline(kline, config.invert)).filter(Boolean);
        const nextCandles = tf.aggregate === 'year' ? aggregateAnnualCandles(normalizedCandles) : normalizedCandles;
        if (!nextCandles.length) {
          console.warn('Klines response rejected: no valid candles', { symbol: config.symbol, timeframe: activeTimeframe });
          return;
        }
        candlesHistory = nextCandles;
        updateChartFromCandles();
        connectKlineStream();
        void extendVisualHistory(config, tf);
      }
      else { console.warn('Klines response empty or invalid', { symbol: config.symbol, timeframe: activeTimeframe }); setLiveStatus(false); }
    } catch (err) {
      if (request.signal.aborted) return; // superseded by a newer chart request
      console.error("Klines error", err);
      setLiveStatus(false);
    }
  }

  /**
   * Carrega velas de uma ação/índice via worker Yahoo Finance (sem WebSocket).
   */
  const exportPeriodMap = {
    '15M': '15M',
    '1H': '1H',
    '1D': '1D',
    '1W': '1S',
    '1M': '1M',
    '1Y': '1M'
  }
  async function fetchStockCandles() {
    const asset = externalAsset ? externalAsset.symbol : '';
    if (!asset) return;
    if (historyAbortController) historyAbortController.abort();
    const request = historyAbortController = new AbortController();
    const period = exportPeriodMap[activeTimeframe] || '1D';
    try {
      const res = await fetch(`https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=${encodeURIComponent(asset)}&period=${period}`, { signal: request.signal });
      const data = await res.json();
      if (request.signal.aborted) return;
      if (!res.ok || !data || !Array.isArray(data.candles) || !data.candles.length) {
        console.warn('Stock candles response empty or invalid', { asset, period });
        return;
      }
      let candles = validCandleArray(data.candles);
      if (!candles.length) {
        console.warn('Stock candles rejected: no valid candles', { asset, period });
        return;
      }
      if (activeTimeframe === '1Y') {
        candles = aggregateAnnualCandles(candles);
      }
      candlesHistory = candles.slice(-130);
      updateChartFromCandles();
      const last = candlesHistory[candlesHistory.length - 1];
      exchangeRate = last.close;
      if (document.activeElement !== inputLeft && document.activeElement !== inputRight) calculateConversion('left');
      setLiveStatus(true);
    } catch (err) {
      if (request.signal.aborted || err.name === 'AbortError') return;
      console.warn('Stock candles error', err);
      setLiveStatus(false);
    }
  }

  function normalizeKline(kline, invert) {
    const base = normalizeCandle({
      time: Number(kline[0]),
      open: parseFloat(kline[1]),
      high: parseFloat(kline[2]),
      low: parseFloat(kline[3]),
      close: parseFloat(kline[4])
    });
    if (!base) return null;
    if (!invert) return base;
    return normalizeCandle({ time: base.time, open: 1 / base.open, high: 1 / base.low, low: 1 / base.high, close: 1 / base.close });
  }

  function aggregateAnnualCandles(monthlyCandles) {
    return monthlyCandles.reduce((annual, candle) => {
      const yearStart = Date.UTC(new Date(candle.time).getUTCFullYear(), 0, 1);
      const current = annual[annual.length - 1];
      if (!current || current.time !== yearStart) {
        annual.push({ ...candle, time: yearStart });
      } else {
        current.high = Math.max(current.high, candle.high);
        current.low = Math.min(current.low, candle.low);
        current.close = candle.close;
      }
      return annual;
    }, []);
  }

  function updateAnnualCandle(monthlyCandle) {
    const yearStart = Date.UTC(new Date(monthlyCandle.time).getUTCFullYear(), 0, 1);
    const current = candlesHistory[candlesHistory.length - 1];
    if (!current || current.time !== yearStart) {
      candlesHistory.push({ ...monthlyCandle, time: yearStart });
      candlesHistory = candlesHistory.slice(-12);
      return;
    }
    current.high = Math.max(current.high, monthlyCandle.high);
    current.low = Math.min(current.low, monthlyCandle.low);
    current.close = monthlyCandle.close;
  }

  function updateChartFromCandles() {
    const validCandles = validCandleArray(candlesHistory);
    if (!validCandles.length) {
      console.warn('Chart update skipped: no valid candles');
      return;
    }
    candlesHistory = validCandles;
    if (visualChart) {
      visualCandles = isExternalStock()
        ? candlesHistory.slice(-130).map(candle => ({ ...candle }))
        : mergeVisualCandles(visualCandles, candlesHistory);
    }
    pricesHistory = candlesHistory.map(candle => candle.close);
    openPriceReference = candlesHistory[0].open;
    const highs = candlesHistory.map(candle => candle.high);
    const lows = candlesHistory.map(candle => candle.low);
    const lastClose = candlesHistory[candlesHistory.length - 1].close;
    renderStats(Math.max(...highs), Math.min(...lows), ((lastClose - openPriceReference) / openPriceReference) * 100);
    // Auto-ativar S/R no primeiro load
    if (srAutoActivate && window.DynamicSR && window.AlertEngine && candlesHistory.length >= 2) {
      srAutoActivate = false;
      const symbol = getSRSymbol();
      if (symbol) {
        window.DynamicSR.activate(symbol, candlesHistory, activeTimeframe, { registerAlert: shouldRegisterSRAlert() });
        if (srToggleBtn) {
          srToggleBtn.setAttribute('aria-pressed', 'true');
          srToggleBtn.title = 'Desligar S/R Dinâmico';
        }
        syncMfsHeaderDisplay?.();
      }
    }
    // Recalcular S/R ao trocar timeframe/ativo (mantém ativo)
    else if (window.DynamicSR && window.DynamicSR.isActive()) {
      var sym = getSRSymbol();
      if (sym) {
        window.DynamicSR.recalculate(sym, candlesHistory, activeTimeframe, { registerAlert: shouldRegisterSRAlert() });
      } else {
        window.DynamicSR.deactivate();
      }
      if (!window.DynamicSR.isActive()) {
        if (srToggleBtn) {
          srToggleBtn.setAttribute('aria-pressed', 'false');
          srToggleBtn.title = 'S/R Dinâmico — Suporte e Resistência da última vela fechada';
        }
        syncMfsHeaderDisplay?.();
      }
    }
    syncSearchedQuote?.();
    drawActiveChart();
  }

  function drawActiveChart() {
    if (visualChart) {
      const reset = visualGeneration !== selectionGeneration;
      visualGeneration = selectionGeneration;
      if (!visualCandles.length) chartState = null;
      const v2TickerEl = document.getElementById('preev-v2-ticker');
      if (v2TickerEl) v2TickerEl.textContent = visualTicker();
      const fsTickerEl = document.getElementById('preev-fs-ticker');
      if (fsTickerEl) fsTickerEl.textContent = friendlyFullscreenTicker();
      if (syncFsHeroDisplay) syncFsHeroDisplay();
      updateFullscreenWatermark();
      visualChart.update({
        candles: visualCandles, mode: chartMode, currency: visualCurrency(),
        // Futures can trade below zero. No price constraint is added to their axis.
        nonNegative: !isExternalStock() || !/=F$/i.test(externalAsset.symbol)
      }, reset);
      if (syncFsRsiData) syncFsRsiData();
      return;
    }
    if (!candlesHistory.length) return;
    if (chartMode === 'candles') drawCandlestickChart(candlesHistory);
    else drawTrendChart(pricesHistory, pricesHistory[pricesHistory.length - 1] >= openPriceReference);
  }

  function connectKlineStream() {
    const config = getChartConfig();
    const tf = timeframeParams[activeTimeframe];
    if (!config || !tf) return;
    const nextKey = `${config.symbol.toLowerCase()}@kline_${tf.interval}`;
    if (klineSocketKey === nextKey && klineSocket &&
        (klineSocket.readyState === WebSocket.OPEN || klineSocket.readyState === WebSocket.CONNECTING)) return;

    clearTimeout(klineReconnectTimer);
    const previousSocket = klineSocket;
    klineSocketKey = nextKey;
    klineSocket = new WebSocket(`wss://stream.binance.com:9443/ws/${nextKey}`);
    if (previousSocket) previousSocket.close();
    const socket = klineSocket;

    socket.addEventListener('open', () => {
      if (socket === klineSocket) setLiveStatus(true);
    });
    socket.addEventListener('message', event => {
      if (socket !== klineSocket) return;
      try {
        const payload = JSON.parse(event.data);
        const kline = payload.k;
        const currentConfig = getChartConfig();
        if (!kline || !currentConfig || payload.s !== currentConfig.symbol) return;
        const candle = normalizeKline([kline.t, kline.o, kline.h, kline.l, kline.c], currentConfig.invert);
        if (!candle) return;
        // A conversão usa o par do CONVERSOR; o stream reflete o ativo do GRÁFICO.
        if (!isExternal() && document.activeElement !== inputLeft && document.activeElement !== inputRight) {
          exchangeRate = parseFloat(kline.c);
          calculateConversion('left');
        }
        const activeParams = timeframeParams[activeTimeframe];
        if (activeParams.aggregate === 'year') updateAnnualCandle(candle);
        else {
          const lastIndex = candlesHistory.length - 1;
          if (lastIndex >= 0 && candlesHistory[lastIndex].time === candle.time) candlesHistory[lastIndex] = candle;
          else {
            candlesHistory.push(candle);
            candlesHistory = candlesHistory.slice(-activeParams.limit);
          }
        }
        updateChartFromCandles();
      } catch (err) {
        console.warn('Kline stream error', err);
      }
    });
    socket.addEventListener('close', () => {
      if (socket !== klineSocket) return;
      setLiveStatus(false);
      klineReconnectTimer = setTimeout(connectKlineStream, 3000);
    });
    socket.addEventListener('error', () => {
      if (socket === klineSocket) setLiveStatus(false);
    });
  }
  function renderStats(high, low, pct) {
    const ccy = displayCurrency();
    const prefix = ccy === 'BRL' ? 'R$ ' : ccy === 'BTC' ? '₿ ' : '$ ';
    highEl.textContent = `↑ ${prefix}${formatNumber(high, ccy)}`;
    lowEl.textContent = `↓ ${prefix}${formatNumber(low, ccy)}`;
    changeEl.textContent = `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(2)}%`;
    changeEl.className = `preev__stat-item change-indicator ${pct >= 0 ? 'up' : 'down'}`;
  }

  function drawAxis(yOf) {
    const ctx = canvas.getContext('2d');
    const { min, range, w, h } = chartState;
    const ccy = displayCurrency();
    const prefix = ccy === 'BRL' ? 'R$ ' : ccy === 'BTC' ? '₿ ' : '$ ';
    const ticks = 5;
    const axisX = w - AXIS_W;
    ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= ticks; t++) {
      const v = min + (range * t) / ticks;
      const y = yOf(v);
      ctx.beginPath();
      ctx.moveTo(0, y); ctx.lineTo(axisX, y);
      ctx.strokeStyle = 'rgba(0,0,0,0.08)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#111111';
      ctx.fillText(prefix + formatAxisValue(v), axisX + 6, y);
    }
    ctx.beginPath(); ctx.moveTo(axisX, 0); ctx.lineTo(axisX, h);
    ctx.strokeStyle = 'rgba(0,0,0,0.28)'; ctx.lineWidth = 1.5; ctx.stroke();
  }

  /**
   * Desenha o nome do ativo no centro do corpo do gráfico.
   */
  function drawChartLabel() {
    if (!chartState) return;
    const { w, h } = chartState;
    const ctx = canvas.getContext('2d');
    let label;
    if (externalAsset) {
      label = externalAsset.label ? `${externalAsset.label} (${externalAsset.symbol})` : externalAsset.symbol;
    } else {
      const fromName = assetNames[selectLeft.value] || selectLeft.value;
      const toName = assetNames[selectRight.value] || selectRight.value;
      label = `${fromName}/${toName}`;
    }
    ctx.save();
    ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Consolas, monospace';
    const tw = ctx.measureText(label).width;
    const cx = (w - AXIS_W) / 2;
    const x = cx - tw / 2;
    ctx.fillStyle = 'rgba(0,0,0,0.06)';
    ctx.fillRect(x - 4, 6, tw + 8, 18);
    ctx.fillStyle = '#222222';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, 16);
    ctx.restore();
  }

  /**
   * Desenha o preço atual (último close) como uma linha + rótulo no eixo direito.
   */
  function drawLivePrice(addAxisBadge) {
    if (!chartState || !candlesHistory.length) return;
    const { w, h } = chartState;
    const axisX = chartState.plot != null ? chartState.plot : (w - AXIS_W);
    const yFn = chartState.priceY || chartState.yOf;
    if (!yFn) return;
    const last = candlesHistory[candlesHistory.length - 1].close;
    const y = yFn(last);
    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.setLineDash([8, 4]);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(axisX, y);
    const accent = visualChart ? getComputedStyle(chartWrap).getPropertyValue('--accent').trim() : '';
    ctx.strokeStyle = accent || 'rgba(21, 101, 192, 0.5)'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.setLineDash([]);
    const ccy = visualChart ? visualCurrency() : displayCurrency();
    const prefix = ccy === 'BRL' ? 'R$ ' : ccy === 'BTC' ? '₿ ' : ccy === 'USDT' ? '' : '$ ';
    const label = visualChart
      ? prefix + window.ConverterChartView.formatPrice(last, ccy)
      : prefix + formatAxisValue(last);
    if (typeof addAxisBadge === 'function') {
      const surface = accent ? getComputedStyle(chartWrap).getPropertyValue('--chart-surface').trim() : '';
      addAxisBadge({
        py: y,
        label,
        bg: accent || '#16a56a',
        fg: surface || '#0B2D5C',
        priority: 4
      });
      ctx.restore();
      return;
    }
    ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Consolas, monospace';
    const tw = ctx.measureText(label).width;
    const yClamped = Math.max(9, Math.min(h - 9, y));
    ctx.fillStyle = accent || 'rgba(74, 222, 128, 0.30)';
    ctx.fillRect(axisX, yClamped - 9, Math.max(w - axisX, tw + 8), 18);
    ctx.fillStyle = accent ? getComputedStyle(chartWrap).getPropertyValue('--chart-surface').trim() : '#0B2D5C';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, axisX + 4, yClamped);
    ctx.restore();
  }

  function drawingPoint(evt) {
    if (!chartState) return null;
    const rect = canvas.getBoundingClientRect();
    const touch = evt.touches?.[0] || evt.changedTouches?.[0];
    const clientX = touch ? touch.clientX : evt.clientX;
    const clientY = touch ? touch.clientY : evt.clientY;
    const plotW = Math.max(1, chartState.w - AXIS_W);
    const x = clientX - rect.left, y = clientY - rect.top;
    if (x < 0 || x > plotW || y < 0 || y > chartState.h) return null;
    const top = visualChart ? 16 : chartState.mode === 'candles' ? 18 : 15;
    const bottom = visualChart ? 8 : 15;
    const py = Math.max(top, Math.min(chartState.h - bottom, y));
    const price = chartState.min + ((chartState.h - bottom - py) / (chartState.h - top - bottom)) * chartState.range;
    return { x, y: py, price, normalX: Math.max(0, Math.min(1, x / plotW)) };
  }

  function rayGeometry(marker) {
    if (!chartState) return null;
    const plotW = chartState.w - AXIS_W, yFn = chartState.priceY || chartState.yOf;
    const startX = Math.max(0, Math.min(plotW, Number(marker.x) * plotW));
    const controlX = Math.max(0, Math.min(plotW, Number(marker.endX) * plotW));
    const startY = yFn(marker.price), controlY = yFn(marker.endPrice);
    if (![startX, controlX, startY, controlY].every(Number.isFinite) || Math.abs(controlX - startX) < 4) return null;
    const edgeX = controlX > startX ? plotW : 0;
    return { startX, startY, controlX, controlY, edgeX, edgeY: startY + ((controlY - startY) * (edgeX - startX)) / (controlX - startX) };
  }

  function distanceToSegment(x, y, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1, length = dx * dx + dy * dy;
    if (!length) return Math.hypot(x - x1, y - y1);
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / length));
    return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
  }

  function markerHit(point) {
    if (!chartState || !point) return null;
    const plotW = chartState.w - AXIS_W, yFn = chartState.priceY || chartState.yOf, ctx = canvas.getContext('2d');
    for (let index = markerLines.length - 1; index >= 0; index -= 1) {
      const marker = markerLines[index], y = yFn(marker.price);
      if (!Number.isFinite(y)) continue;
      if (marker.type === 'text') {
        ctx.font = 'bold 11px ui-monospace, SFMono-Regular, Consolas, monospace';
        const width = Math.min(plotW - 8, ctx.measureText(marker.text.trim().slice(0, 80)).width + 10);
        const left = Math.max(4, Math.min(plotW - width - 4, Number(marker.x) * plotW));
        if (point.x >= left - 6 && point.x <= left + width + 6 && Math.abs(point.y - y) <= 16) return { index, handle: 'point' };
      } else if (marker.type === 'ray') {
        const ray = rayGeometry(marker); if (!ray) continue;
        if (Math.hypot(point.x - ray.startX, point.y - ray.startY) <= 15) return { index, handle: 'start' };
        if (Math.hypot(point.x - ray.controlX, point.y - ray.controlY) <= 15 || distanceToSegment(point.x, point.y, ray.startX, ray.startY, ray.edgeX, ray.edgeY) <= 9) return { index, handle: 'end' };
      } else if (Math.abs(point.y - y) <= 10) return { index, handle: 'line' };
    }
    return null;
  }

  function saveAndShareMarkers() { saveMarkers(); renderBaseChart(); void pushPublicMarkers(); }

  function drawMarkers() {
    if (!chartState || (!markerLines.length && !markerDraft)) return;
    const { w, h } = chartState, plotW = w - AXIS_W, yFn = chartState.priceY || chartState.yOf, ctx = canvas.getContext('2d');
    const ccy = displayCurrency(), prefix = ccy === 'BRL' ? 'R$ ' : ccy === 'BTC' ? '₿ ' : '$ ';
    ctx.save();
    markerLines.forEach(marker => {
      const y = yFn(marker.price); if (!Number.isFinite(y)) return;
      const yClamped = Math.max(10, Math.min(h - 10, y));
      if (marker.type === 'text') {
        const text = marker.text.trim().slice(0, 80); ctx.setLineDash([]); ctx.font = 'bold 11px ui-monospace, SFMono-Regular, Consolas, monospace';
        const width = Math.min(plotW - 8, ctx.measureText(text).width + 10), x = Math.max(4, Math.min(plotW - width - 4, Number(marker.x) * plotW));
        ctx.fillStyle = 'rgba(255,255,255,0.96)'; ctx.fillRect(x, yClamped - 10, width, 20); ctx.strokeStyle = 'rgba(0,0,0,0.45)'; ctx.lineWidth = 1; ctx.strokeRect(x + .5, yClamped - 9.5, width - 1, 19);
        ctx.fillStyle = '#111111'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(text, x + 5, yClamped); return;
      }
      if (marker.type === 'ray') {
        if (isDataRay(marker)) return;
        const ray = rayGeometry(marker); if (!ray) return;
        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, plotW, h); ctx.clip(); ctx.strokeStyle = '#f7931a'; ctx.lineWidth = 2; ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(ray.startX, ray.startY); ctx.lineTo(ray.edgeX, ray.edgeY); ctx.stroke();
        const angle = Math.atan2(ray.edgeY - ray.startY, ray.edgeX - ray.startX); ctx.fillStyle = '#f7931a'; ctx.beginPath(); ctx.moveTo(ray.edgeX, ray.edgeY); ctx.lineTo(ray.edgeX - 10 * Math.cos(angle - Math.PI / 6), ray.edgeY - 10 * Math.sin(angle - Math.PI / 6)); ctx.lineTo(ray.edgeX - 10 * Math.cos(angle + Math.PI / 6), ray.edgeY - 10 * Math.sin(angle + Math.PI / 6)); ctx.closePath(); ctx.fill();
        if (markerMode && drawingTool === 'adjust') { ctx.fillStyle = '#fff'; ctx.strokeStyle = '#f7931a'; ctx.lineWidth = 2; [[ray.startX, ray.startY], [ray.controlX, ray.controlY]].forEach(([x, pointY]) => { ctx.beginPath(); ctx.arc(x, pointY, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }); }
        ctx.restore(); return;
      }
      const markerInk = visualChart ? getComputedStyle(chartWrap).getPropertyValue('--muted').trim() : '';
      ctx.lineWidth = 1.5; ctx.strokeStyle = markerInk || 'rgba(0,0,0,0.55)'; ctx.setLineDash([6, 5]); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      const label = prefix + formatAxisValue(marker.price); ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Consolas, monospace'; const tw = ctx.measureText(label).width;
      ctx.setLineDash([]); ctx.fillStyle = '#222222'; ctx.fillRect(w - AXIS_W, yClamped - 9, tw + 8, 18); ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(label, w - AXIS_W + 4, yClamped);
    });
    if (markerDraft?.type === 'ray') { const y = yFn(markerDraft.price); if (Number.isFinite(y)) { ctx.fillStyle = '#f7931a'; ctx.beginPath(); ctx.arc(markerDraft.x * plotW, y, 5, 0, Math.PI * 2); ctx.fill(); } }
    ctx.restore();
  }
  function drawTrendChart(prices, isBullish) {
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr; canvas.height = rect.height * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0); // reseta a matriz antes de reaplicar a escala
    ctx.scale(dpr, dpr);
    const w = rect.width, h = rect.height;
    const plotW = w - AXIS_W;
    const min = Math.min(...prices), range = Math.max(...prices) - min || 1;
    const yOf = p => h - 15 - ((p - min) / range) * (h - 30);
    const coords = prices.map((p, i) => ({ x: (i / (prices.length - 1)) * plotW, y: yOf(p) }));

    // Guarda o estado atual do gráfico para o hover reaproveitar sem redimensionar o canvas
    chartState = { mode: 'line', prices, coords, isBullish, min, range, w, h, yOf };

    renderBaseChart();
  }

  /**
   * Redesenha apenas as camadas base (linha, área e referência de abertura),
   * sem tocar em canvas.width/height — usado tanto no desenho inicial quanto
   * para "limpar" o hover a cada movimento do mouse.
   */
  function drawCandlestickChart(candles) {
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr; canvas.height = rect.height * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(dpr, dpr);
    const w = rect.width, h = rect.height;
    const top = 18, bottom = 15;
    const plotW = w - AXIS_W;
    const rawMin = Math.min(...candles.map(c => c.low));
    const rawMax = Math.max(...candles.map(c => c.high));
    const rawRange = rawMax - rawMin || 1;
    const pad = rawRange * 0.07;
    let min, max, range;
    if (yScaleManual) {
      min = yScaleManual.min;
      max = yScaleManual.max;
      range = max - min || 1;
    } else {
      min = rawMin - pad;
      max = rawMax + pad;
      range = max - min;
    }
    const spacing = plotW / candles.length;
    const candleWidth = Math.max(2, Math.min(10, spacing * 0.62));
    const priceY = price => h - bottom - ((price - min) / range) * (h - top - bottom);
    const coords = candles.map((candle, index) => ({ x: index * spacing + spacing / 2, y: priceY(candle.close) }));
    chartState = { mode: 'candles', candles, coords, min, range, w, h, spacing, candleWidth, priceY, rawMin, rawMax };
    renderBaseChart();
  }
  function renderBaseChart() {
    if (visualChart) { visualChart.draw(); return; }
    if (!chartState) return;
    if (chartState.mode === 'candles') {
      renderCandles();
      return;
    }
    const { coords, isBullish, min, range, w, h, yOf } = chartState;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    drawAxis(yOf);

    const openY = h-15-((openPriceReference-min)/range)*(h-30);
    ctx.beginPath(); ctx.setLineDash([6,6]); ctx.moveTo(0, openY); ctx.lineTo(w - AXIS_W, openY); ctx.strokeStyle = '#d5d7dc'; ctx.stroke(); ctx.setLineDash([]);

    ctx.beginPath(); ctx.moveTo(coords[0].x, h);
    coords.forEach(c => ctx.lineTo(c.x, c.y));
    ctx.lineTo(coords[coords.length-1].x, h); ctx.closePath();
    const grad = ctx.createLinearGradient(0,0,0,h);
    grad.addColorStop(0, isBullish ? 'rgba(52, 211, 153, 0.24)' : 'rgba(248, 113, 113, 0.24)');
    grad.addColorStop(0.65, isBullish ? 'rgba(52, 211, 153, 0.10)' : 'rgba(248, 113, 113, 0.10)');
    grad.addColorStop(1, isBullish ? 'rgba(52, 211, 153, 0.04)' : 'rgba(248, 113, 113, 0.04)');
    ctx.fillStyle = grad; ctx.fill();

    ctx.beginPath(); coords.forEach((c, i) => i === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y));
    ctx.strokeStyle = isBullish ? '#34d399' : '#f87171'; ctx.lineWidth = 2.5; ctx.stroke();
    drawMarkers();
    drawChartLabel();
    drawLivePrice();
    if (window.DynamicSR) window.DynamicSR.draw(ctx, chartState, displayCurrency());
  }

  /**
   * Encontra o ponto mais próximo do mouse/toque, desenha a linha-guia + o
   * ponto destacado, e mostra o tooltip com o valor formatado.
   */
  function renderCandles() {
    const { candles, w, h, spacing, candleWidth, priceY } = chartState;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    drawAxis(priceY);
    const openY = priceY(openPriceReference);
    ctx.beginPath(); ctx.setLineDash([6, 6]);
    ctx.moveTo(0, openY); ctx.lineTo(w, openY);
    ctx.strokeStyle = '#d5d7dc'; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
    candles.forEach((candle, index) => {
      const x = index * spacing + spacing / 2;
      const yOpen = priceY(candle.open);
      const yHigh = priceY(candle.high);
      const yLow = priceY(candle.low);
      const yClose = priceY(candle.close);
      const color = candle.close >= candle.open ? '#16a56a' : '#ef5b62';
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, yHigh); ctx.lineTo(x, yLow); ctx.stroke();
      const bodyY = Math.min(yOpen, yClose);
      const bodyHeight = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillRect(x - candleWidth / 2, bodyY, candleWidth, bodyHeight);
    });
    drawMarkers();
    drawChartLabel();
    drawLivePrice();
    if (window.DynamicSR) window.DynamicSR.draw(ctx, chartState, displayCurrency());
  }
  function handleChartHover(evt) {
    if (visualChart) return;
    if (!chartState || !chartState.coords.length) return;
    const rect = canvas.getBoundingClientRect();
    const clientX = evt.touches && evt.touches.length ? evt.touches[0].clientX : evt.clientX;
    const clientY = evt.touches && evt.touches.length ? evt.touches[0].clientY : evt.clientY;
    const x = clientX - rect.left;
    const mouseY = clientY - rect.top;
    const { coords, w, h, min, range } = chartState;
    const plotW = w - AXIS_W;
    let idx = 0;
    if (x <= 0) idx = 0;
    else if (x >= plotW) idx = coords.length - 1;
    else idx = Math.round((x / plotW) * (coords.length - 1));
    idx = Math.max(0, Math.min(coords.length - 1, idx));
    const point = coords[idx];
    renderBaseChart();

    // Preço correspondente ao Y do mouse (permite selecionar pavios high/low)
    const top = chartState.mode === 'candles' ? 18 : 15;
    const bottom = 15;
    const hoverY = Math.max(top, Math.min(h - bottom, mouseY));
    const hoverPrice = min + ((h - bottom - hoverY) / (h - top - bottom)) * range;
    const ctx = canvas.getContext('2d');
    // Guia vertical roam
    ctx.save(); ctx.beginPath(); ctx.setLineDash([4, 4]);
    ctx.moveTo(point.x, 0); ctx.lineTo(point.x, h);
    ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.lineWidth = 1; ctx.stroke();
    // Linha horizontal pontilhada até o eixo de preços à direita
    ctx.beginPath(); ctx.setLineDash([4, 4]);
    ctx.moveTo(0, hoverY); ctx.lineTo(w - AXIS_W, hoverY);
    ctx.strokeStyle = 'rgba(0,0,0,0.45)'; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
    if (chartState.mode === 'line') {
      ctx.beginPath(); ctx.arc(point.x, point.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = chartState.isBullish ? '#34d399' : '#f87171'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = '#ffffff'; ctx.stroke();
    }
    ctx.restore();

    // Rótulo do preço no eixo direito
    ctx.save();
    ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Consolas, monospace';
    const ccy = displayCurrency();
    const prefix = ccy === 'BRL' ? 'R$ ' : ccy === 'BTC' ? '₿ ' : '$ ';
    const label = prefix + formatAxisValue(hoverPrice);
    const tw = ctx.measureText(label).width;
    const yClamped = Math.max(9, Math.min(h - 9, hoverY));
    ctx.fillStyle = '#222222'; ctx.fillRect(w - AXIS_W, yClamped - 9, tw + 8, 18);
    ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(label, w - AXIS_W + 4, yClamped);
    ctx.restore();

    if (chartState.mode === 'candles') {
      const candle = chartState.candles[idx];
      showCandleTooltip(candle);
      showCandleDate(point.x, candle.time, idx === chartState.candles.length - 1);
    } else {
      hideCandleDate();
      showPriceTooltip(chartState.prices[idx], chartState.isBullish);
    }
  }

  function handleChartLeave() {
    hideCandleDate();
    renderBaseChart();
  }

  function handleChartClick(evt) {
    if (visualChart || !markerMode || !chartState) return;
    const now = Date.now();
    if (evt.type === 'mouseup' && now - lastTouchMarkerAt < 750) return;
    if (evt.type === 'touchend') lastTouchMarkerAt = now;
    const point = drawingPoint(evt);
    if (!point) return;
    if (drawingTool === 'erase') {
      const hit = markerHit(point);
      if (hit) { markerLines.splice(hit.index, 1); saveAndShareMarkers(); }
      return;
    }
    if (drawingTool === 'adjust') {
      if (markerDraft?.type === 'adjust') {
        const marker = markerLines[markerDraft.index];
        if (!marker) { markerDraft = null; return; }
        if (marker.type === 'ray') {
          if (markerDraft.handle === 'start') { marker.x = point.normalX; marker.price = point.price; }
          else { marker.endX = point.normalX; marker.endPrice = point.price; }
        } else if (marker.type === 'text') { marker.x = point.normalX; marker.price = point.price; }
        else marker.price = point.price;
        markerDraft = null; saveAndShareMarkers();
      } else {
        const hit = markerHit(point);
        if (hit) { markerDraft = { type: 'adjust', ...hit }; renderBaseChart(); }
      }
      return;
    }
    if (drawingTool === 'ray') {
      if (markerDraft?.type === 'ray') {
        if (Math.abs(point.normalX - markerDraft.x) < 0.01) return;
        markerLines.push({ type: 'ray', price: markerDraft.price, x: markerDraft.x, endPrice: point.price, endX: point.normalX });
        markerDraft = null; saveAndShareMarkers();
      } else { markerDraft = { type: 'ray', price: point.price, x: point.normalX }; renderBaseChart(); }
      return;
    }
    if (drawingTool === 'text') {
      const text = window.prompt('Texto para o gráfico:', '');
      if (!text || !text.trim()) return;
      markerLines.push({ type: 'text', price: point.price, x: point.normalX, text: text.trim().slice(0, 80) });
    } else {
      const existing = markerLines.findIndex(marker => marker.type === 'line' && Math.abs(marker.price - point.price) < chartState.range * 0.01);
      if (existing >= 0) markerLines.splice(existing, 1);
      else markerLines.push({ type: 'line', price: point.price });
    }
    saveAndShareMarkers();
  }
  function keepTooltipVisible() {
    tooltipEl.classList.add('visible');
    clearTimeout(tooltipHideTimer);
    tooltipHideTimer = setTimeout(hideTooltip, 15000);
  }

  function showPriceTooltip(price, isUp) {
    if (!tooltipEl) return;
    const ccy = displayCurrency();
    const prefix = ccy === 'BRL' ? 'R$ ' : ccy === 'BTC' ? '₿ ' : '$ ';
    tooltipEl.innerHTML = `<span class="ohlc-value ${isUp ? 'up' : 'down'}">${prefix}${formatNumber(price, ccy)}</span>`;
    keepTooltipVisible();
  }

  function showCandleTooltip(candle) {
    if (!tooltipEl) return;
    const tone = candle.close >= candle.open ? 'up' : 'down';
    const ccy = displayCurrency();
    tooltipEl.innerHTML = [
      ['A', candle.open], ['MÁX', candle.high], ['MÍN', candle.low], ['F', candle.close]
    ].map(([label, value]) => `<span class="ohlc-label">${label}</span><span class="ohlc-value ${tone}">${formatNumber(value, ccy)}</span>`).join('');
    keepTooltipVisible();
  }

  function showCandleDate(x, time, isCurrent = false) {
    if (!chartDateEl || !chartWrap) return;
    const candleDate = new Date(time);
    let candleLabel;

    if (activeTimeframe === '1H' || activeTimeframe === '15M') {
      const date = candleDate.toLocaleDateString('pt-BR', {
        timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric'
      });
      const timeLabel = candleDate.toLocaleTimeString('pt-BR', {
        timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit'
      });
      candleLabel = `${date} • ${timeLabel} Brasília`;
    } else if (activeTimeframe === '1M') {
      candleLabel = candleDate.toLocaleDateString('pt-BR', {
        timeZone: 'UTC', month: '2-digit', year: 'numeric'
      });
    } else if (activeTimeframe === '1Y') {
      candleLabel = candleDate.toLocaleDateString('pt-BR', {
        timeZone: 'UTC', year: 'numeric'
      });
    } else {
      candleLabel = candleDate.toLocaleDateString('pt-BR', {
        timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric'
      });
    }

    chartDateEl.textContent = isCurrent ? `${candleLabel} • EM FORMAÇÃO` : candleLabel;
    const left = Math.max(55, Math.min(canvas.offsetLeft + x, chartWrap.clientWidth - 55));
    chartDateEl.style.left = `${left}px`;
    chartDateEl.classList.add('visible');
  }

  function hideCandleDate() {
    if (chartDateEl) chartDateEl.classList.remove('visible');
  }
  function hideTooltip() {
    clearTimeout(tooltipHideTimer);
    if (tooltipEl) tooltipEl.classList.remove('visible');
    hideCandleDate();
  }

  document.addEventListener('pointerdown', event => {
    if (chartWrap && !chartWrap.contains(event.target)) hideTooltip();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      publicMarkerWasHidden = true;
      if (publicMarkerPollTimer) clearInterval(publicMarkerPollTimer);
      publicMarkerPollTimer = null;
      return;
    }
    if (!publicMarkerWasHidden) return;
    publicMarkerWasHidden = false;
    void pullPublicMarkers(true);
    startPublicMarkerPolling();
  });
  startPublicMarkerPolling();
  // --- EVENTOS FINAIS ---
  inputLeft.addEventListener('input', () => {
      limitarCasas(inputLeft, selectLeft.value);
      calculateConversion('left');
  });
  inputRight.addEventListener('input', () => {
      limitarCasas(inputRight, selectRight.value);
      calculateConversion('right');
  });
  
  [selectLeft, selectRight].forEach(s => s.addEventListener('change', () => {
    const requestedLeft = selectLeft.value;
    const requestedRight = selectRight.value;
    hideTooltip();
    yScaleManual = null;
    yScaleDrag = null;
    if (externalAsset) {
      setExternalAsset(null, { restoreBtc: true });
      const prevKey = markerStorageKey();
      if (s === selectLeft && requestedLeft !== EXTERNAL_SELECT_VALUE) selectLeft.value = requestedLeft;
      if (s === selectRight) selectRight.value = requestedRight;
      if (markerStorageKey() !== prevKey) loadMarkers();
    } else {
      setExternalAsset(null); // manter o modo normal BTC/fiat ao mexer nos selects
    }
    updateTitle(); // Atualiza o título ao mudar o ativo
    updateAll(); 
  }));

  restoreBtcBtn.addEventListener('click', () => {
    setExternalAsset(null, { restoreBtc: true });
    updateTitle();
    updateAll();
  });

  // --- CARREGAR ATIVO CLICADO NO TICKER ---
  window.addEventListener('estudebitcoin:load-asset', (event) => {
    const detail = event && event.detail;
    if (!detail || !detail.symbol) return;
    const asset = {
      kind: detail.kind === 'stock' ? 'stock' : 'crypto',
      symbol: detail.kind === 'stock' ? detail.symbol : detail.symbol,
      pair: detail.pair || (detail.symbol + 'USDT'),
      label: detail.label || detail.symbol,
      fromFullscreenSearch: Boolean(detail.fromFullscreenSearch)
    };
    setExternalAsset(asset);
  });

  // --- HOVER / TOOLTIP NO GRÁFICO ---
  canvas.addEventListener('mousemove', handleChartHover);
  canvas.addEventListener('mouseleave', handleChartLeave);
  canvas.addEventListener('mouseup', handleChartClick);
  canvas.addEventListener('touchstart', handleChartHover, { passive: true });
  canvas.addEventListener('touchmove', handleChartHover, { passive: true });
  canvas.addEventListener('touchend', handleChartLeave);
  canvas.addEventListener('touchend', handleChartClick);

  // --- ESCALA Y MANUAL: drag no eixo de preços + reset duplo clique ---
  function isOnYAxis(evt) {
    if (visualChart || !chartState) return false;
    const rect = canvas.getBoundingClientRect();
    const x = (evt.touches ? evt.touches[0].clientX : evt.clientX) - rect.left;
    return x > chartState.w - AXIS_W;
  }

  canvas.addEventListener('mousedown', function (evt) {
    if (!isOnYAxis(evt) || !chartState || chartState.mode !== 'candles') return;
    evt.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const startY = (evt.clientY || evt.clientY) - rect.top;
    yScaleDrag = { startY: startY, startMin: chartState.min, startMax: chartState.min + chartState.range };
    document.body.style.cursor = 'ns-resize';
    document.body.style.userSelect = 'none';
  });

  canvas.addEventListener('touchstart', function (evt) {
    if (!isOnYAxis(evt) || !chartState || chartState.mode !== 'candles') return;
    const rect = canvas.getBoundingClientRect();
    const startY = evt.touches[0].clientY - rect.top;
    yScaleDrag = { startY: startY, startMin: chartState.min, startMax: chartState.min + chartState.range };
  }, { passive: true });

  document.addEventListener('mousemove', function (evt) {
    if (!yScaleDrag || !chartState) return;
    const rect = canvas.getBoundingClientRect();
    const currentY = evt.clientY - rect.top;
    const deltaY = currentY - yScaleDrag.startY;
    const h = chartState.h;
    const top = 18, bottom = 15;
    const plotH = h - top - bottom;
    if (plotH <= 0) return;
    const startRange = yScaleDrag.startMax - yScaleDrag.startMin;
    const factor = 1 + (deltaY / plotH) * 1.5;
    const center = (yScaleDrag.startMin + yScaleDrag.startMax) / 2;
    const newRange = Math.max(startRange * 0.15, Math.min(startRange * 5, startRange * factor));
    yScaleManual = {
      min: center - newRange / 2,
      max: center + newRange / 2
    };
    drawCandlestickChart(chartState.candles);
  });

  document.addEventListener('mouseup', function () {
    if (yScaleDrag) {
      yScaleDrag = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    }
  });

  document.addEventListener('touchmove', function (evt) {
    if (!yScaleDrag || !chartState) return;
    const rect = canvas.getBoundingClientRect();
    const currentY = evt.touches[0].clientY - rect.top;
    const deltaY = currentY - yScaleDrag.startY;
    const h = chartState.h;
    const top = 18, bottom = 15;
    const plotH = h - top - bottom;
    if (plotH <= 0) return;
    const startRange = yScaleDrag.startMax - yScaleDrag.startMin;
    const factor = 1 + (deltaY / plotH) * 1.5;
    const center = (yScaleDrag.startMin + yScaleDrag.startMax) / 2;
    const newRange = Math.max(startRange * 0.15, Math.min(startRange * 5, startRange * factor));
    yScaleManual = {
      min: center - newRange / 2,
      max: center + newRange / 2
    };
    drawCandlestickChart(chartState.candles);
  }, { passive: true });

  document.addEventListener('touchend', function () {
    if (yScaleDrag) {
      yScaleDrag = null;
    }
  });

  canvas.addEventListener('dblclick', function (evt) {
    if (!isOnYAxis(evt) || !chartState) return;
    yScaleManual = null;
    drawCandlestickChart(chartState.candles);
  });

  // Redesenha o gráfico (com o mesmo histórico) quando a janela é redimensionada,
  // evitando que fique desalinhado até a próxima atualização de dados
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => {
      if (pricesHistory.length > 0) {
        drawActiveChart();
      }
    }, 150);
  });

  tfBtns.forEach(b => b.addEventListener('click', (e) => {
      tfBtns.forEach(btn => btn.classList.remove('active'));
      e.target.classList.add('active');
      activeTimeframe = e.target.dataset.tf;
      updateFullscreenWatermark();
      invalidateSelection({ ticker: false });
      if (visualChart) drawActiveChart();
      yScaleManual = null;
      yScaleDrag = null;
      hideTooltip();
      fetchHistoricalTrends();
  }));
  
  chartTypeBtns.forEach(button => button.addEventListener('click', () => {
    hideTooltip();
    chartMode = button.dataset.chartType;
    chartTypeBtns.forEach(item => {
      const active = item === button;
      item.classList.toggle('active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    drawActiveChart();
  }));

  function setDrawMenu(open) {
    if (!drawOptionsEl || !drawToggleBtn) return;
    drawOptionsEl.hidden = !open;
    drawToggleBtn.setAttribute('aria-expanded', String(open));
  }

  function setDrawingTool(tool) {
    drawingTool = tool;
    const labels = { line: 'Linha', ray: 'Raio', text: 'Texto', adjust: 'Ajustar', erase: 'Apagar' };
    drawToolBtns.forEach(button => button.setAttribute('aria-checked', String(button.dataset.drawTool === tool)));
    if (drawToggleBtn) {
      drawToggleBtn.textContent = `Desenho · ${labels[tool] || 'Linha'}`;
      drawToggleBtn.title = labels[tool] === 'Raio' ? 'Raio: clique no início e no ponto de direção' : labels[tool] === 'Ajustar' ? 'Ajustar: clique no desenho e depois no novo ponto' : labels[tool] === 'Apagar' ? 'Apagar: clique no desenho' : 'Desenhos públicos compartilhados';
    }
  }

  if (drawToggleBtn) drawToggleBtn.addEventListener('click', () => {
    hideTooltip();
    if (visualChart) {
      markerMode = false;
      markerDraft = null;
      setDrawMenu(false);
      visualChart.setRayCreateMode(!visualChart.isRayCreateMode());
      return;
    }
    if (markerMode) {
      markerMode = false;
      markerDraft = null;
      drawToggleBtn.classList.remove('active');
      drawToggleBtn.setAttribute('aria-pressed', 'false');
      setDrawMenu(false);
      renderBaseChart();
      return;
    }
    setDrawMenu(drawOptionsEl?.hidden);
  });

  drawToolBtns.forEach(button => button.addEventListener('click', () => {
    const tool = button.dataset.drawTool || 'line';
    if (visualChart) {
      setDrawMenu(false);
      if (tool === 'erase') {
        visualChart.setRayCreateMode(false);
        if (!visualChart.deleteSelectedRay?.()) visualChart.clearRays?.();
      } else if (tool === 'ray') {
        visualChart.setRayCreateMode(true);
      }
      return;
    }
    setDrawingTool(tool);
    markerMode = true;
    markerDraft = null;
    drawToggleBtn?.classList.add('active');
    drawToggleBtn?.setAttribute('aria-pressed', 'true');
    setDrawMenu(false);
    renderBaseChart();
  }));

  /* ── S/R Dinâmico ── */
  const srToggleBtn = document.getElementById('preev-sr-toggle');
  function getSRSymbol() {
    var rawSymbol;
    if (externalAsset && externalAsset.kind === 'crypto') rawSymbol = externalAsset.symbol;
    else if (externalAsset && externalAsset.kind === 'stock') return null;
    else rawSymbol = selectLeft.value;
    
    // CORREÇÃO: Normalizar símbolo para garantir consistência
    return window.BI && window.BI.normalizeSymbol ? window.BI.normalizeSymbol(rawSymbol) : rawSymbol;
  }
  function shouldRegisterSRAlert() {
    // Ativos abertos pela busca em tela cheia nunca criam/alteram alarmes.
    if (externalAsset && externalAsset.fromFullscreenSearch) return false;
    const cfg = getChartConfig();
    if (!cfg || cfg.invert) return false;
    if (/USDT$/i.test(cfg.symbol)) return true;
    return Boolean(
      externalAsset &&
      externalAsset.kind === 'crypto' &&
      String(externalAsset.symbol || '').toUpperCase() === 'USDT-BRL' &&
      String(cfg.symbol || '').toUpperCase() === 'USDTBRL'
    );
  }
  if (srToggleBtn) srToggleBtn.addEventListener('click', () => {
    hideTooltip();
    const symbol = getSRSymbol();
    if (!symbol) { alert('Alarme Suporte e Resistência somente para cripto.'); return; }
    if (!candlesHistory || candlesHistory.length < 2) { alert('Aguardando dados do gráfico...'); return; }
    const levels = window.DynamicSR.toggle(symbol, candlesHistory, activeTimeframe, { registerAlert: shouldRegisterSRAlert() });
    const isActive = window.DynamicSR.isActive();
    srToggleBtn.setAttribute('aria-pressed', String(isActive));
    srToggleBtn.title = isActive ? 'Desligar S/R Dinâmico' : 'S/R Dinâmico — Suporte e Resistência da última vela fechada';
    syncMfsHeaderDisplay?.();
    drawActiveChart();
  });
  window.addEventListener('beforeunload', () => {
    visualHistoryRequest?.abort();
    clearTimeout(klineReconnectTimer);
    clearTimeout(stockPollTimer);
    klineSocketKey = '';
    const socket = klineSocket;
    klineSocket = null;
    if (socket) socket.close();
  });
  async function updateAll() {
    const generation = selectionGeneration;
    await fetchCurrentTicker();
    if (generation === selectionGeneration) await fetchHistoricalTrends();
  }
  
  // Inicialização
  if (window.location && new URLSearchParams(window.location.search).get('chart') !== 'v1' &&
      window.ConverterChartView && chartWrap) {
    chartWrap.classList.add('preev__chart-wrap--v2');
    chartWrap.querySelector('.preev__v2-tools').hidden = false;
    canvas.tabIndex = 0;
    const v2Label = document.getElementById('preev-v2-label');
    const v2High = document.getElementById('preev-v2-high');
    const v2Low = document.getElementById('preev-v2-low');
    const v2Change = document.getElementById('preev-v2-change');
    const topoFundoFormatter = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const formatWindowExtremePct = (pct, direction) => {
      if (typeof pct !== 'number' || !Number.isFinite(pct)) return { text: '—', cls: '' };
      const rounded = Math.round(pct * 100) / 100;
      const safe = rounded === 0 ? 0 : rounded;
      if (safe === 0 || direction === 'flat') {
        return { text: `${topoFundoFormatter.format(0)}%`, cls: '' };
      }
      if (safe > 0) {
        return { text: `+${topoFundoFormatter.format(safe)}%`, cls: ' up' };
      }
      return { text: `${topoFundoFormatter.format(safe)}%`, cls: ' down' };
    };
    // Ajuste visual exclusivo dos rótulos S/R no V2.
    const mobilePointer = window.matchMedia?.('(hover: none) and (pointer: coarse)');
    const darkSchemeQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
    const CHART_THEME_KEY = 'estudebitcoin:chart-theme';
    const MOON_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
    const SUN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
    const themeToggle = document.getElementById('preev-theme-toggle');
    const readSavedChartTheme = () => {
      try {
        const saved = localStorage.getItem(CHART_THEME_KEY);
        return saved === 'dark' || saved === 'light' ? saved : null;
      } catch {
        return null;
      }
    };
    const applyChartTheme = (theme, { persist = false, redraw = true } = {}) => {
      const normalized = theme === 'dark' ? 'dark' : 'light';
      const isDark = normalized === 'dark';
      chartWrap.dataset.chartTheme = normalized;
      if (previewContainer) previewContainer.dataset.chartTheme = normalized;
      if (themeToggle) {
        themeToggle.hidden = false;
        themeToggle.dataset.theme = normalized;
        themeToggle.setAttribute('aria-pressed', String(isDark));
        themeToggle.setAttribute('aria-label', isDark ? 'Ativar modo claro no gráfico' : 'Ativar modo escuro no gráfico');
        themeToggle.title = isDark ? 'Modo claro (Dia)' : 'Modo escuro (Noite)';
        themeToggle.innerHTML = isDark ? SUN_ICON : MOON_ICON;
      }
      if (persist) {
        try { localStorage.setItem(CHART_THEME_KEY, normalized); } catch {}
      }
      if (redraw && visualChart) {
        visualChart.draw();
        if (fsRsiPane) fsRsiPane.draw();
      }
      syncMfsHeaderDisplay?.();
    };
    let fsRsiPane = null;
    let fsRsiHost = null;
    let syncingRsiRange = false;
    let syncingRsiCrosshair = false;
    let mainNaturalAxisWidth = AXIS_W;
    let rsiNaturalAxisWidth = AXIS_W;
    let axisSyncRaf = null;
    let emptyRsiTimer = null;
    function scheduleAxisWidthSync() {
      if (!fsRsiPane || !visualChart) return;
      if (axisSyncRaf != null) return;
      const apply = () => {
        axisSyncRaf = null;
        if (!fsRsiPane || !visualChart) return;
        const target = Math.max(AXIS_W, mainNaturalAxisWidth, rsiNaturalAxisWidth);
        visualChart.setAxisWidth?.(target);
        fsRsiPane.setAxisWidth?.(target);
      };
      if (typeof window.requestAnimationFrame === 'function') {
        axisSyncRaf = window.requestAnimationFrame(apply);
      } else {
        apply();
      }
    }
    applyChartTheme(readSavedChartTheme() || 'dark', { redraw: false });
    const srContext = new Proxy(canvas.getContext('2d'), {
      get(target, key) {
        const value = target[key];
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set(target, key, value) {
        if (key === 'font') {
          target[key] = value.replace(/\b10px\b/, mobilePointer?.matches ? '12.6px' : '14px');
        } else if (key === 'fillStyle' && chartWrap.dataset.chartTheme === 'dark') {
          target[key] = value === 'rgba(255,255,255,0.85)' ? 'rgba(20,30,47,0.88)' : value === '#111' ? '#edf3fc' : value;
        } else {
          target[key] = value;
        }
        return true;
      }
    });
    visualChart = window.ConverterChartView.mount(chartWrap, {
      kind: 'crypto', candles: [], currency: '', limit: CRYPTO_VISUAL_LIMIT, axisWidth: AXIS_W, compact: true,
      navigationEnabled: () => !markerMode,
      onDrawingsChange(nextDrawings) {
        const assetKey = markerStorageKey();
        markerLines = nextDrawings;
        saveMarkers(assetKey);
        void pushPublicMarkers(assetKey, nextDrawings.map(d => ({ ...d })));
      },
      onDrawModeChange(activeMode) {
        const rayBtn = document.getElementById('preev-draw-ray');
        const hlineBtn = document.getElementById('preev-draw-hline');
        const mfsRayBtn = document.getElementById('preev-mfs-ray');
        const mfsHlineBtn = document.getElementById('preev-mfs-hline');
        const isRay = activeMode === 'ray';
        const isHline = activeMode === 'hline';
        if (rayBtn) {
          rayBtn.classList.toggle('active', isRay);
          rayBtn.setAttribute('aria-pressed', String(isRay));
        }
        if (hlineBtn) {
          hlineBtn.classList.toggle('active', isHline);
          hlineBtn.setAttribute('aria-pressed', String(isHline));
        }
        if (mfsRayBtn) {
          mfsRayBtn.classList.toggle('active', isRay);
          mfsRayBtn.setAttribute('aria-pressed', String(isRay));
        }
        if (mfsHlineBtn) {
          mfsHlineBtn.classList.toggle('active', isHline);
          mfsHlineBtn.setAttribute('aria-pressed', String(isHline));
        }
        if (drawToggleBtn) {
          drawToggleBtn.classList.toggle('active', Boolean(activeMode));
          drawToggleBtn.setAttribute('aria-pressed', String(Boolean(activeMode)));
        }
        setDrawMenu(false);
      },
      onDrawingSelectionChange(selectedId, selectedDrawing) {
        const pill = document.getElementById('preev-draw-selection-pill');
        const labelEl = document.getElementById('preev-draw-selection-label');
        if (!pill) return;
        if (!selectedId) {
          pill.hidden = true;
          return;
        }
        if (labelEl) {
          labelEl.textContent = selectedDrawing?.type === 'hline'
            ? 'Linha H selecionada'
            : 'Raio selecionado';
        }
        pill.hidden = false;
      },
      onScaleChange() {
        syncMfsHeaderDisplay?.();
      },
      onWindowStats(stats, currency) {
        const hasStats = Boolean(stats && Number.isFinite(stats.high) && Number.isFinite(stats.low));
        const direction = hasStats
          ? (stats.direction === 'up' || stats.direction === 'down' || stats.direction === 'flat'
              ? stats.direction
              : (stats.high === stats.low ? 'flat' : 'down'))
          : 'flat';
        const pct = hasStats
          ? (typeof stats.pct === 'number' && Number.isFinite(stats.pct)
              ? stats.pct
              : (typeof stats.topoFundoPct === 'number' && Number.isFinite(stats.topoFundoPct)
                  ? stats.topoFundoPct
                  : (direction === 'up'
                      ? (stats.low > 0 ? ((stats.high - stats.low) / stats.low) * 100 : 0)
                      : direction === 'down'
                        ? (stats.high > 0 ? ((stats.low - stats.high) / stats.high) * 100 : 0)
                        : 0)))
          : null;
        const formattedPct = formatWindowExtremePct(pct, direction);
        const labelText = hasStats && direction === 'up' ? 'Fundo-Topo:' : 'Topo-Fundo:';
        const priceLabel = price => window.ConverterChartView.formatPrice(price, currency);
        if (v2Label) v2Label.textContent = labelText;
        if (v2High) v2High.textContent = '↑ ' + (hasStats ? priceLabel(stats.high) : '—');
        if (v2Low) v2Low.textContent = '↓ ' + (hasStats ? priceLabel(stats.low) : '—');
        if (v2Change) {
          v2Change.textContent = formattedPct.text;
          v2Change.className = 'preev__stat-item preev__v2-topofundo-pct' + formattedPct.cls;
        }
      },
      overlay({ width, bottom, plot, low, high, y, addAxisBadge }) {
        chartState = { w: width, h: bottom, plot, mode: chartMode, min: low, range: high - low, priceY: y, addAxisBadge };
        drawLivePrice(addAxisBadge);
        const sr = window.DynamicSR?.getLevels();
        if (sr?.symbol === getSRSymbol() && sr?.timeframe === activeTimeframe) {
          window.DynamicSR.draw(srContext, chartState, visualCurrency());
        }
      },
      onViewChange(range) {
        if (!fsRsiPane || syncingRsiRange) return;
        syncingRsiRange = true;
        try {
          fsRsiPane.setLogicalRange(range);
        } finally {
          syncingRsiRange = false;
        }
      },
      onCrosshairChange(relIndex) {
        if (!fsRsiPane || syncingRsiCrosshair) return;
        syncingRsiCrosshair = true;
        try {
          fsRsiPane.setExternalCrosshair(relIndex);
        } finally {
          syncingRsiCrosshair = false;
        }
      },
      onAxisWidthChange(naturalW) {
        if (Number.isFinite(naturalW) && naturalW > 0) {
          mainNaturalAxisWidth = naturalW;
          if (fsRsiPane) scheduleAxisWidthSync();
        }
      }
    });
    const fullscreenTarget = previewContainer || chartWrap;
    const fullscreenButton = chartWrap.querySelector('[data-fullscreen]');
    const requestFs = () => fullscreenTarget.requestFullscreen?.() || fullscreenTarget.webkitRequestFullscreen?.();
    const exitFs = () => document.exitFullscreen?.() || document.webkitExitFullscreen?.();
    let pseudoFullscreenActive = false;
    let fsHistoryPushed = false;
    const isNativeFullscreen = () =>
      (document.fullscreenElement || document.webkitFullscreenElement) === fullscreenTarget;
    const getFsMode = () => (isNativeFullscreen() ? 'native' : pseudoFullscreenActive ? 'pseudo' : 'off');
    const isPseudoFullscreen = () => getFsMode() === 'pseudo';
    const isTargetFullscreen = () => getFsMode() !== 'off';
    const prefersPseudoFullscreen = () =>
      Boolean(mobilePointer?.matches || window.innerWidth <= 900 || (!fullscreenTarget.requestFullscreen && !fullscreenTarget.webkitRequestFullscreen));
    if (fullscreenTarget.dataset) fullscreenTarget.dataset.fsMode = 'off';
    fullscreenTarget.setAttribute?.('data-fs-mode', 'off');

    const fsPicker = document.getElementById('preev-fs-picker');
    const fsHero = document.getElementById('preev-fs-hero');
    const fsIconEl = document.getElementById('preev-fs-icon');
    const fsTickerEl = document.getElementById('preev-fs-ticker');
    const fsCaretEl = document.getElementById('preev-fs-caret');
    const fsPriceEl = document.getElementById('preev-fs-price');
    const fsChangeEl = document.getElementById('preev-fs-change');
    const mfsChange24hEl = document.getElementById('preev-mfs-change24h');
    const fsPrevBtn = document.getElementById('preev-fs-prev');
    const fsNextBtn = document.getElementById('preev-fs-next');
    const fsFooterPrevBtn = document.getElementById('preev-fs-footer-prev');
    const fsFooterNextBtn = document.getElementById('preev-fs-footer-next');
    const mfsPrevBtn = document.getElementById('preev-mfs-prev');
    const mfsNextBtn = document.getElementById('preev-mfs-next');
    const fsPopover = document.getElementById('preev-fs-popover');
    const fsGrid = document.getElementById('preev-fs-grid');
    const fsTabBtns = fsPicker ? fsPicker.querySelectorAll?.('[data-fs-tab]') || [] : [];
    let fsActiveTab = 'crypto';
    let lastFsHeroSymbol = '';
    const fsLiveQuotes = new Map();
    let fsSearchAbort = null;
    let fsSearchSeq = 0;

    function getCatalog() {
      return window.EstudeBitcoin?.getTickerCatalog?.() || null;
    }
    function currentCatalogSymbol() {
      if (externalAsset) return String(externalAsset.symbol || '').trim().toUpperCase();
      const cfg = getChartConfig();
      if (cfg?.symbol === 'USDTBRL') return 'USDT-BRL';
      if (cfg?.symbol === 'BTCBRL' || cfg?.symbol === 'BTCUSDT') return 'BTC';
      return String(selectLeft.value || 'BTC').trim().toUpperCase();
    }
    function inferAssetCategory(sym) {
      if (externalAsset?.kind === 'stock') {
        return /\.SA$|^\^BVSP$/i.test(String(sym || '')) ? 'b3' : 'stocks';
      }
      return 'crypto';
    }
    function findCurrentAssetPosition(catalog) {
      const targetSym = currentCatalogSymbol();
      const cats = catalog?.categories || {};
      for (const tab of ['crypto', 'stocks', 'b3']) {
        const list = cats[tab] || [];
        const idx = list.findIndex(item => String(item.symbol || '').toUpperCase() === targetSym);
        if (idx >= 0) return { tab, index: idx, list };
      }
      const inferred = inferAssetCategory(targetSym);
      const fallbackTab = cats[inferred]?.length ? inferred : (cats[fsActiveTab]?.length ? fsActiveTab : (catalog?.activeTab || 'crypto'));
      return { tab: fallbackTab, index: -1, list: cats[fallbackTab] || [] };
    }
    function resolveFsQuote(item) {
      if (!item) return null;
      const sym = String(item.symbol || '').trim().toUpperCase();
      const live = fsLiveQuotes.get(sym);
      if (!live) return item;
      const price = typeof live.price === 'number' && Number.isFinite(live.price) && live.price > 0
        ? live.price
        : item.price;
      const changePct = typeof live.changePct === 'number' && Number.isFinite(live.changePct)
        ? live.changePct
        : item.changePct;
      const currency = live.currency && (!item.currency || item.currency === 'USDT') ? live.currency : item.currency;
      return { ...item, price, changePct, currency };
    }
    function fsPeriodLabel(tab) {
      return tab === 'crypto' ? '24h' : 'Dia';
    }
    function applyFsIcon(el, item, tab) {
      if (!el) return;
      const sym = String(item?.symbol || '').trim().toUpperCase();
      const ticker = String(item?.ticker || sym || '?').trim();
      const isBtc = sym === 'BTC' || sym === 'BTCUSDT' || sym === 'BTCBRL';
      const baseClass = el.classList?.contains?.('preev__fs-chip-icon')
        ? 'preev__fs-icon preev__fs-chip-icon'
        : 'preev__fs-icon';
      if (isBtc) {
        el.className = `${baseClass} preev__fs-icon--btc`;
        el.textContent = '\u20BF';
        return;
      }
      const catMod = tab === 'stocks' ? ' preev__fs-icon--stocks' : tab === 'b3' ? ' preev__fs-icon--b3' : '';
      el.className = baseClass + catMod;
      if (sym === 'USDT-BRL') {
        el.textContent = '$';
        return;
      }
      const clean = ticker.replace(/^[^A-Za-z0-9]+/, '');
      el.textContent = (clean[0] || ticker[0] || '?').toUpperCase();
    }
    function formatChipChange(ch) {
      if (typeof ch !== 'number' || !Number.isFinite(ch)) return { cls: '', text: '—', rounded: null };
      const rounded = Math.round(ch * 100) / 100;
      if (rounded === 0) return { cls: '', text: '0,00%', rounded: 0 };
      const cls = rounded > 0 ? ' up' : ' down';
      const prefix = rounded > 0 ? '+' : '';
      return { cls, text: `${prefix}${rounded.toFixed(2).replace('.', ',')}%`, rounded };
    }
    function renderFsHeroChange(el, ch, period) {
      if (!el) return;
      const info = formatChipChange(ch);
      el.textContent = '';
      el.className = 'preev__fs-hero-change' + info.cls;
      if (info.rounded === null) {
        el.textContent = '—';
        return;
      }
      if (info.rounded !== 0) {
        const arrow = document.createElement('span');
        arrow.className = 'preev__fs-hero-arrow';
        arrow.setAttribute('aria-hidden', 'true');
        arrow.textContent = info.rounded > 0 ? '\u25B2' : '\u25BC';
        el.appendChild(arrow);
      }
      const val = document.createElement('span');
      val.textContent = info.text;
      el.appendChild(val);
      const per = document.createElement('span');
      per.className = 'preev__fs-hero-period';
      per.textContent = period;
      el.appendChild(per);
    }
    function renderMfsChange24h(el, ch) {
      if (!el) return;
      const info = formatChipChange(ch);
      el.className = 'preev__mfs-change24h' + info.cls;
      el.textContent = info.rounded === null ? '--' : info.text;
    }
    function syncFsTabButtons() {
      const isOpen = Boolean(fsPopover && !fsPopover.hidden);
      fsTabBtns.forEach(btn => {
        const active = btn.dataset.fsTab === fsActiveTab;
        btn.classList?.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
        btn.setAttribute('aria-expanded', String(isOpen && active));
      });
      if (fsHero) {
        fsHero.setAttribute('aria-expanded', String(isOpen));
      }
      if (fsCaretEl) {
        fsCaretEl.textContent = isOpen ? '\u25B4' : '\u25BE';
      }
    }
    function renderFsHero() {
      if (!fsHero && !mfsChange24hEl) return;
      const catalog = getCatalog();
      const targetSym = currentCatalogSymbol();
      const pos = findCurrentAssetPosition(catalog);
      const rawItem = pos.index >= 0
        ? pos.list[pos.index]
        : {
            symbol: targetSym,
            ticker: friendlyFullscreenTicker(),
            currency: visualCurrency(),
            price: null,
            changePct: null
          };
      const item = resolveFsQuote(rawItem);
      const tab = pos.index >= 0 ? pos.tab : inferAssetCategory(targetSym);
      applyFsIcon(fsIconEl, item, tab);
      if (fsTickerEl) fsTickerEl.textContent = item.ticker || friendlyFullscreenTicker();
      const mfsAssetEl = document.getElementById('preev-mfs-asset');
      if (mfsAssetEl) mfsAssetEl.textContent = `${item.ticker || friendlyFullscreenTicker()} ▾`;
      if (fsPriceEl) fsPriceEl.textContent = formatChipPrice(item);
      renderFsHeroChange(fsChangeEl, item.changePct, fsPeriodLabel(tab));
      renderMfsChange24h(mfsChange24hEl, item.changePct);
      if (!fsPopover || fsPopover.hidden) {
        fsActiveTab = tab;
        syncFsTabButtons();
      }
      if (fsHero && lastFsHeroSymbol && lastFsHeroSymbol !== targetSym) {
        fsHero.classList.remove('is-switching');
        void fsHero.offsetWidth;
        fsHero.classList.add('is-switching');
      }
      lastFsHeroSymbol = targetSym;
    }
    syncFsHeroDisplay = renderFsHero;
    function closeFsPopover() {
      if (!fsPopover) return;
      fsPopover.hidden = true;
      resetFsSearch();
      const catalog = getCatalog();
      if (catalog) {
        fsActiveTab = findCurrentAssetPosition(catalog).tab;
      }
      syncFsTabButtons();
    }
    function formatChipPrice(item) {
      const p = item?.price;
      if (typeof p !== 'number' || !Number.isFinite(p) || p <= 0) return '—';
      if (String(item.symbol || '').toUpperCase() === '^BVSP') {
        return p.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
      }
      const prefix = item.currency === 'BRL' ? 'R$ ' : item.currency === 'USD' ? '$ ' : '';
      const formatted = window.ConverterChartView?.formatPrice
        ? window.ConverterChartView.formatPrice(p, item.currency || 'USD')
        : p.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return prefix + formatted;
    }
    function selectFullscreenAsset(item) {
      if (!item || !item.symbol) return;
      closeFsPopover();
      if (window.EstudeBitcoin?.loadAssetInConversor) {
        window.EstudeBitcoin.loadAssetInConversor(item.symbol, item.kind, item.label);
      } else {
        window.dispatchEvent(new CustomEvent('estudebitcoin:load-asset', {
          detail: { kind: item.kind, symbol: item.symbol, pair: item.pair || null, label: item.label || item.symbol }
        }));
      }
    }
    function patchFsChipInPlace(sym) {
      if (!fsGrid || !fsPopover || fsPopover.hidden) return;
      const catalog = getCatalog();
      const list = catalog?.categories?.[fsActiveTab] || [];
      const found = list.find(item => String(item.symbol || '').toUpperCase() === sym);
      if (!found) return;
      const resolved = resolveFsQuote(found);
      const chips = fsGrid.querySelectorAll('.preev__fs-chip');
      for (const chip of chips) {
        if (String(chip.dataset.fsSymbol || '').toUpperCase() === sym) {
          const priceEl = chip.querySelector('.preev__fs-chip-price');
          const pctEl = chip.querySelector('.preev__fs-chip-pct');
          if (priceEl) priceEl.textContent = formatChipPrice(resolved);
          if (pctEl) {
            const chInfo = formatChipChange(resolved.changePct);
            pctEl.className = 'preev__fs-chip-pct' + chInfo.cls;
            pctEl.textContent = chInfo.text;
          }
          break;
        }
      }
    }
    function renderFsPopover() {
      if (!fsGrid) return;
      const catalog = getCatalog();
      const list = catalog?.categories?.[fsActiveTab] || [];
      const activeSym = currentCatalogSymbol();
      syncFsTabButtons();
      fsGrid.innerHTML = '';
      list.forEach(rawItem => {
        const item = resolveFsQuote(rawItem);
        const isCurrent = String(item.symbol || '').toUpperCase() === activeSym;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'preev__fs-chip' + (isCurrent ? ' active' : '');
        chip.dataset.fsSymbol = item.symbol;
        if (isCurrent) chip.setAttribute('aria-current', 'true');
        const headEl = document.createElement('span');
        headEl.className = 'preev__fs-chip-head';
        const iconEl = document.createElement('span');
        iconEl.className = 'preev__fs-icon preev__fs-chip-icon';
        iconEl.setAttribute('aria-hidden', 'true');
        applyFsIcon(iconEl, item, fsActiveTab);
        const symEl = document.createElement('span');
        symEl.className = 'preev__fs-chip-sym';
        symEl.textContent = item.ticker || item.symbol;
        headEl.appendChild(iconEl);
        headEl.appendChild(symEl);
        const priceEl = document.createElement('span');
        priceEl.className = 'preev__fs-chip-price';
        priceEl.textContent = formatChipPrice(item);
        const pctEl = document.createElement('span');
        const chInfo = formatChipChange(item.changePct);
        pctEl.className = 'preev__fs-chip-pct' + chInfo.cls;
        pctEl.textContent = chInfo.text;
        chip.appendChild(headEl);
        chip.appendChild(priceEl);
        chip.appendChild(pctEl);
        chip.addEventListener('click', e => {
          e.stopPropagation();
          selectFullscreenAsset(item);
        });
        fsGrid.appendChild(chip);
      });
    }
    function openFsPopoverForTab(tab) {
      if (!fsPopover) return;
      const targetTab = tab || fsActiveTab || 'crypto';
      fsActiveTab = targetTab;
      fsPopover.hidden = false;
      syncSearchMarket('desktop', targetTab);
      renderFsPopover();
      const loader = window.EstudeBitcoin?.ensureTickerCategory?.(targetTab);
      if (loader && typeof loader.then === 'function') {
        loader.then(() => {
          renderFsHero();
          if (fsPopover && !fsPopover.hidden && fsActiveTab === targetTab) renderFsPopover();
        });
      }
    }
    function openOrToggleFsCategory(tab) {
      if (!fsPopover) return;
      const targetTab = tab || 'crypto';
      if (!fsPopover.hidden && fsActiveTab === targetTab) {
        closeFsPopover();
        return;
      }
      openFsPopoverForTab(targetTab);
    }
    function toggleFsGrid() {
      if (!fsPopover) return;
      if (!fsPopover.hidden) {
        closeFsPopover();
        return;
      }
      openFsPopoverForTab(fsActiveTab);
    }
    function stepFullscreenAsset(delta) {
      const catalog = getCatalog();
      if (!catalog) return;
      const pos = findCurrentAssetPosition(catalog);
      if (!pos.list.length) return;
      fsActiveTab = pos.tab;
      const nextIndex = pos.index < 0
        ? (delta > 0 ? 0 : pos.list.length - 1)
        : (pos.index + delta + pos.list.length) % pos.list.length;
      selectFullscreenAsset(pos.list[nextIndex]);
    }
    if (fsPicker) {
      ['pointerdown', 'mousedown', 'click'].forEach(evt =>
        fsPicker.addEventListener(evt, e => e.stopPropagation())
      );
    }
    fsPrevBtn?.addEventListener('click', () => stepFullscreenAsset(-1));
    fsNextBtn?.addEventListener('click', () => stepFullscreenAsset(1));
    [fsFooterPrevBtn, fsFooterNextBtn].forEach(btn => {
      if (!btn) return;
      ['pointerdown', 'mousedown', 'touchstart'].forEach(evt =>
        btn.addEventListener(evt, e => e.stopPropagation())
      );
    });
    fsFooterPrevBtn?.addEventListener('click', e => {
      e.stopPropagation();
      stepFullscreenAsset(-1);
    });
    fsFooterNextBtn?.addEventListener('click', e => {
      e.stopPropagation();
      stepFullscreenAsset(1);
    });
    [mfsPrevBtn, mfsNextBtn].forEach(btn => {
      if (!btn) return;
      ['pointerdown', 'mousedown', 'touchstart'].forEach(evt =>
        btn.addEventListener(evt, e => e.stopPropagation())
      );
    });
    mfsPrevBtn?.addEventListener('click', e => {
      e.stopPropagation();
      stepFullscreenAsset(-1);
    });
    mfsNextBtn?.addEventListener('click', e => {
      e.stopPropagation();
      stepFullscreenAsset(1);
    });
    fsHero?.addEventListener('click', () => toggleFsGrid());
    fsTabBtns.forEach(btn => btn.addEventListener('click', () => {
      openOrToggleFsCategory(btn.dataset.fsTab || 'crypto');
    }));
    window.addEventListener('estudebitcoin:ticker-catalog-updated', () => {
      renderFsHero();
      if (fsPopover && !fsPopover.hidden) renderFsPopover();
    });
    window.addEventListener('estudebitcoin:ticker-price', e => {
      const d = e?.detail;
      if (!d || !d.symbol) return;
      const sym = String(d.symbol).trim().toUpperCase();
      const prev = fsLiveQuotes.get(sym) || {};
      const nextPrice = typeof d.price === 'number' && Number.isFinite(d.price) && d.price > 0 ? d.price : prev.price;
      const nextPct = typeof d.changePct === 'number' && Number.isFinite(d.changePct) ? d.changePct : prev.changePct;
      fsLiveQuotes.set(sym, { price: nextPrice, changePct: nextPct, currency: prev.currency });
      if (sym === currentCatalogSymbol()) renderFsHero();
      if (fsPopover && !fsPopover.hidden) patchFsChipInPlace(sym);
    });
    const closeFsPopoverOnOutside = e => {
      if (fsPopover && !fsPopover.hidden && fsPicker && !fsPicker.contains?.(e.target)) {
        closeFsPopover();
      }
    };
    document.addEventListener('pointerdown', closeFsPopoverOnOutside);
    document.addEventListener('click', closeFsPopoverOnOutside);
    renderFsHero();

    const FS_RSI_STORAGE_KEY = 'estudebitcoin:fs-rsi-enabled';
    const fsRsiToggleBtn = document.getElementById('preev-fs-rsi-toggle');
    function readFsRsiPreference() {
      try {
        const saved = localStorage.getItem(FS_RSI_STORAGE_KEY);
        if (saved === '1' || saved === 'true') return true;
        if (saved === '0' || saved === 'false') return false;
      } catch {}
      const isMobile = (typeof window.innerWidth === 'number' && window.innerWidth <= 768) || Boolean(mobilePointer?.matches);
      return !isMobile;
    }
    function saveFsRsiPreference(enabled) {
      try { localStorage.setItem(FS_RSI_STORAGE_KEY, enabled ? '1' : '0'); } catch {}
    }
    let fsRsiEnabled = readFsRsiPreference();
    function syncFsRsiButton() {
      if (!fsRsiToggleBtn) return;
      fsRsiToggleBtn.setAttribute('aria-pressed', String(fsRsiEnabled));
      fsRsiToggleBtn.title = fsRsiEnabled ? 'Desligar painel RSI 14' : 'Ligar painel RSI 14';
    }
    function pushCandlesToFsRsi({ forceFinal = false } = {}) {
      if (!fsRsiPane) return;
      if (emptyRsiTimer != null) {
        clearTimeout(emptyRsiTimer);
        emptyRsiTimer = null;
      }
      const viewCandles = visualChart?.getCandles?.() || visualCandles;
      const isWaitingFetch = !forceFinal && visualCandles.length === 0;
      fsRsiPane.setCandles(visualCandles, viewCandles, { loading: isWaitingFetch });
      const range = visualChart?.getLogicalRange?.();
      if (range) fsRsiPane.setLogicalRange(range);
      if (isWaitingFetch) {
        emptyRsiTimer = setTimeout(() => {
          emptyRsiTimer = null;
          if (fsRsiPane && visualCandles.length === 0) {
            fsRsiPane.setCandles([], [], { loading: false });
          }
        }, 1200);
      }
    }
    syncFsRsiData = () => {
      if (fsRsiPane) pushCandlesToFsRsi();
    };
    function mountFsRsiPane() {
      if (!isTargetFullscreen() || !fsRsiEnabled || !window.FullscreenRsiPane) return;
      if (fsRsiPane) {
        pushCandlesToFsRsi();
        fsRsiPane.resize();
        scheduleAxisWidthSync();
        return;
      }
      fsRsiHost = document.createElement('div');
      fsRsiHost.id = 'preev-fs-rsi-pane';
      fsRsiHost.className = 'preev__fs-rsi-pane';
      canvas.insertAdjacentElement('afterend', fsRsiHost);
      fullscreenTarget.classList?.add('has-fs-rsi');
      rsiNaturalAxisWidth = AXIS_W;
      fsRsiPane = window.FullscreenRsiPane.mount(fsRsiHost, {
        themeEl: chartWrap,
        axisWidth: Math.max(AXIS_W, mainNaturalAxisWidth),
        onRangeChange(action) {
          if (syncingRsiRange || !visualChart) return;
          syncingRsiRange = true;
          try {
            visualChart.applyRangeAction?.(action);
            const updatedRange = visualChart.getLogicalRange?.();
            if (updatedRange && fsRsiPane) fsRsiPane.setLogicalRange(updatedRange);
          } finally {
            syncingRsiRange = false;
          }
        },
        onCrosshairChange(relIndex) {
          if (syncingRsiCrosshair || !visualChart) return;
          syncingRsiCrosshair = true;
          try {
            visualChart.setExternalCrosshair?.(relIndex);
          } finally {
            syncingRsiCrosshair = false;
          }
        },
        onAxisWidthChange(naturalW) {
          if (Number.isFinite(naturalW) && naturalW > 0) {
            rsiNaturalAxisWidth = naturalW;
            scheduleAxisWidthSync();
          }
        }
      });
      pushCandlesToFsRsi();
      visualChart.resize?.();
      fsRsiPane?.resize?.();
      scheduleAxisWidthSync();
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          visualChart.resize?.();
          fsRsiPane?.resize?.();
          scheduleAxisWidthSync();
        });
      }
    }
    function destroyFsRsiPane() {
      if (axisSyncRaf != null) {
        window.cancelAnimationFrame?.(axisSyncRaf);
        axisSyncRaf = null;
      }
      if (emptyRsiTimer != null) {
        clearTimeout(emptyRsiTimer);
        emptyRsiTimer = null;
      }
      if (fsRsiPane) {
        fsRsiPane.destroy();
        fsRsiPane = null;
      }
      if (fsRsiHost) {
        fsRsiHost.remove();
        fsRsiHost = null;
      }
      fullscreenTarget.classList?.remove('has-fs-rsi');
      visualChart?.setExternalCrosshair?.(null);
      visualChart?.setAxisWidth?.(null);
      visualChart?.resize?.();
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => visualChart?.resize?.());
      }
    }
    syncFsRsiButton();
    function toggleFsRsi() {
      if (!isTargetFullscreen()) return;
      fsRsiEnabled = !fsRsiEnabled;
      saveFsRsiPreference(fsRsiEnabled);
      syncFsRsiButton();
      if (fsRsiEnabled) mountFsRsiPane();
      else destroyFsRsiPane();
      syncMfsHeaderState();
    }
    fsRsiToggleBtn?.addEventListener('click', toggleFsRsi);

    const drawPill = document.getElementById('preev-draw-selection-pill');
    const drawPillDeleteBtn = document.getElementById('preev-draw-selection-delete');
    const drawPillDismissBtn = document.getElementById('preev-draw-selection-dismiss');
    if (drawPill) {
      ['pointerdown', 'mousedown', 'click'].forEach(evt =>
        drawPill.addEventListener(evt, e => e.stopPropagation())
      );
    }
    drawPillDeleteBtn?.addEventListener('click', () => {
      visualChart.deleteSelectedDrawing();
    });
    drawPillDismissBtn?.addEventListener('click', () => {
      visualChart.clearDrawingSelection?.();
    });

    const mfsAssetBtn = document.getElementById('preev-mfs-asset');
    const mfsTfBtns = document.querySelectorAll?.('[data-mfs-tf]') || [];
    const mfsHlineBtn = document.getElementById('preev-mfs-hline');
    const mfsRayBtn = document.getElementById('preev-mfs-ray');
    const mfsSearchBtn = document.getElementById('preev-mfs-search');
    const mfsNowBtn = document.getElementById('preev-mfs-now');
    const mfsMoreBtn = document.getElementById('preev-mfs-more');
    const mfsMenu = document.getElementById('preev-mfs-menu');
    const mfsThemeOpts = document.querySelectorAll?.('[data-mfs-theme]') || [];
    const mfsScaleOpts = document.querySelectorAll?.('[data-mfs-scale]') || [];
    const mfsSrBtn = document.getElementById('preev-mfs-sr');
    const mfsRsiBtn = document.getElementById('preev-mfs-rsi');
    const mfsExitBtn = document.getElementById('preev-mfs-exit');
    const mfsPopover = document.getElementById('preev-mfs-popover');
    const mfsSearchInput = document.getElementById('preev-mfs-search-input');
    const mfsTabBtns = document.querySelectorAll?.('[data-mfs-tab]') || [];
    const mfsGrid = document.getElementById('preev-mfs-grid');
    let mfsActiveTab = 'crypto';

    function syncMfsHeaderState() {
      if (mfsAssetBtn) mfsAssetBtn.textContent = `${friendlyFullscreenTicker()} ▾`;
      mfsTfBtns.forEach(btn => {
        btn.classList?.toggle('active', btn.dataset.mfsTf === activeTimeframe);
      });
      const currentTheme = chartWrap.dataset.chartTheme === 'light' ? 'light' : 'dark';
      mfsThemeOpts.forEach(btn => {
        const active = btn.dataset.mfsTheme === currentTheme;
        btn.classList?.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      const scaleEl = chartWrap.querySelector('[data-scale]');
      const currentScale = scaleEl?.value === 'manual' ? 'manual' : 'auto';
      mfsScaleOpts.forEach(btn => {
        const active = btn.dataset.mfsScale === currentScale;
        btn.classList?.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      const srToggle = document.getElementById('preev-sr-toggle');
      const srActive = typeof srToggle?.getAttribute === 'function'
        ? srToggle.getAttribute('aria-pressed') === 'true'
        : Boolean(window.DynamicSR?.isActive?.());
      if (mfsSrBtn) {
        mfsSrBtn.setAttribute('aria-checked', String(srActive));
        const srVal = mfsSrBtn.querySelector?.('[data-mfs-sr-val]');
        if (srVal) srVal.textContent = srActive ? 'On' : 'Off';
      }
      if (mfsRsiBtn) {
        mfsRsiBtn.setAttribute('aria-checked', String(Boolean(fsRsiEnabled)));
        const rsiVal = mfsRsiBtn.querySelector?.('[data-mfs-rsi-val]');
        if (rsiVal) rsiVal.textContent = fsRsiEnabled ? 'On' : 'Off';
      }
      if (mfsExitBtn) mfsExitBtn.hidden = !isTargetFullscreen();
    }
    syncMfsHeaderDisplay = syncMfsHeaderState;

    function closeMfsMenu() {
      if (!mfsMenu) return;
      mfsMenu.hidden = true;
      mfsMoreBtn?.setAttribute('aria-expanded', 'false');
    }

    function closeMfsPopover() {
      if (!mfsPopover) return;
      mfsPopover.hidden = true;
      mfsAssetBtn?.setAttribute('aria-expanded', 'false');
      resetFsSearch();
    }

    function renderMfsGrid() {
      if (!mfsGrid) return;
      const catalog = getCatalog();
      const query = String(mfsSearchInput?.value || '').trim().toLowerCase();
      const cats = catalog?.categories || {};
      let list = [];
      if (query) {
        const seen = new Set();
        for (const tab of ['crypto', 'stocks', 'b3']) {
          for (const item of cats[tab] || []) {
            const sym = String(item.symbol || '').toUpperCase();
            if (seen.has(sym)) continue;
            const hay = `${item.symbol || ''} ${item.ticker || ''} ${item.label || ''}`.toLowerCase();
            if (hay.includes(query)) {
              seen.add(sym);
              list.push({ item, tab });
            }
          }
        }
      } else {
        list = (cats[mfsActiveTab] || []).map(item => ({ item, tab: mfsActiveTab }));
      }
      mfsTabBtns.forEach(btn => {
        const active = !query && btn.dataset.mfsTab === mfsActiveTab;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      });
      const activeSym = currentCatalogSymbol();
      mfsGrid.innerHTML = '';
      list.forEach(({ item: rawItem, tab }) => {
        const item = resolveFsQuote(rawItem);
        const isCurrent = String(item.symbol || '').toUpperCase() === activeSym;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'preev__fs-chip' + (isCurrent ? ' active' : '');
        chip.dataset.fsSymbol = item.symbol;
        const headEl = document.createElement('span');
        headEl.className = 'preev__fs-chip-head';
        const iconEl = document.createElement('span');
        iconEl.className = 'preev__fs-icon preev__fs-chip-icon';
        iconEl.setAttribute('aria-hidden', 'true');
        applyFsIcon(iconEl, item, tab);
        const symEl = document.createElement('span');
        symEl.className = 'preev__fs-chip-sym';
        symEl.textContent = item.ticker || item.symbol;
        headEl.appendChild(iconEl);
        headEl.appendChild(symEl);
        const priceEl = document.createElement('span');
        priceEl.className = 'preev__fs-chip-price';
        priceEl.textContent = formatChipPrice(item);
        const pctEl = document.createElement('span');
        const chInfo = formatChipChange(item.changePct);
        pctEl.className = 'preev__fs-chip-pct' + chInfo.cls;
        pctEl.textContent = chInfo.text;
        chip.appendChild(headEl);
        chip.appendChild(priceEl);
        chip.appendChild(pctEl);
        chip.addEventListener('click', e => {
          e.stopPropagation();
          closeMfsPopover();
          selectFullscreenAsset(item);
        });
        mfsGrid.appendChild(chip);
      });
    }

    function patchMfsChipInPlace(sym) {
      if (!mfsGrid || !mfsPopover || mfsPopover.hidden || !sym) return;
      const chips = mfsGrid.querySelectorAll('.preev__fs-chip');
      let targetChip = null;
      for (const chip of chips) {
        if (String(chip.dataset.fsSymbol || '').toUpperCase() === sym) {
          targetChip = chip;
          break;
        }
      }
      if (!targetChip) return;
      const catalog = getCatalog();
      const cats = catalog?.categories || {};
      let found = null;
      for (const tab of ['crypto', 'stocks', 'b3']) {
        found = (cats[tab] || []).find(item => String(item.symbol || '').toUpperCase() === sym);
        if (found) break;
      }
      if (!found) return;
      const resolved = resolveFsQuote(found);
      const priceEl = targetChip.querySelector('.preev__fs-chip-price');
      const pctEl = targetChip.querySelector('.preev__fs-chip-pct');
      if (priceEl) priceEl.textContent = formatChipPrice(resolved);
      if (pctEl) {
        const chInfo = formatChipChange(resolved.changePct);
        pctEl.className = 'preev__fs-chip-pct' + chInfo.cls;
        pctEl.textContent = chInfo.text;
      }
    }

    function openMfsPopover(focusSearch = false) {
      if (!mfsPopover) return;
      closeMfsMenu();
      const catalog = getCatalog();
      if (catalog) mfsActiveTab = findCurrentAssetPosition(catalog).tab;
      if (mfsSearchInput && !focusSearch) mfsSearchInput.value = '';
      mfsPopover.hidden = false;
      syncSearchMarket('mobile', mfsActiveTab);
      mfsAssetBtn?.setAttribute('aria-expanded', 'true');
      renderMfsGrid();
      const loader = window.EstudeBitcoin?.ensureTickerCategory?.(mfsActiveTab);
      if (loader && typeof loader.then === 'function') {
        loader.then(() => {
          if (mfsPopover && !mfsPopover.hidden) renderMfsGrid();
        });
      }
      if (focusSearch && mfsSearchInput) {
        mfsSearchInput.focus();
      }
    }

    mfsAssetBtn?.addEventListener('click', e => {
      e.stopPropagation();
      if (mfsPopover && !mfsPopover.hidden) closeMfsPopover();
      else openMfsPopover(false);
    });
    mfsSearchBtn?.addEventListener('click', e => {
      e.stopPropagation();
      if (mfsPopover && !mfsPopover.hidden && document.activeElement === mfsSearchInput) closeMfsPopover();
      else openMfsPopover(true);
    });
    mfsSearchInput?.addEventListener('input', renderMfsGrid);
    mfsTabBtns.forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      mfsActiveTab = btn.dataset.mfsTab || 'crypto';
      syncSearchMarket('mobile', mfsActiveTab);
      if (mfsSearchInput) mfsSearchInput.value = '';
      renderMfsGrid();
      const loader = window.EstudeBitcoin?.ensureTickerCategory?.(mfsActiveTab);
      if (loader && typeof loader.then === 'function') {
        loader.then(() => {
          if (mfsPopover && !mfsPopover.hidden) renderMfsGrid();
        });
      }
    }));
    mfsTfBtns.forEach(btn => btn.addEventListener('click', () => {
      const targetTf = btn.dataset.mfsTf;
      const desktopTf = Array.from(tfBtns).find(b => b.dataset.tf === targetTf);
      desktopTf?.click();
      syncMfsHeaderState();
    }));
    tfBtns.forEach(btn => btn.addEventListener('click', () => syncMfsHeaderState()));
    chartWrap.querySelector('[data-scale]')?.addEventListener('change', () => syncMfsHeaderState());
    mfsHlineBtn?.addEventListener('click', () => {
      hideTooltip();
      visualChart.setDrawMode(visualChart.getDrawMode() === 'hline' ? null : 'hline');
    });
    mfsRayBtn?.addEventListener('click', () => {
      hideTooltip();
      visualChart.setDrawMode(visualChart.getDrawMode() === 'ray' ? null : 'ray');
    });
    mfsNowBtn?.addEventListener('click', () => {
      chartWrap.querySelector('[data-now]')?.click();
    });
    mfsMoreBtn?.addEventListener('click', e => {
      e.stopPropagation();
      closeMfsPopover();
      if (!mfsMenu) return;
      const nextHidden = !mfsMenu.hidden;
      mfsMenu.hidden = nextHidden;
      mfsMoreBtn.setAttribute('aria-expanded', String(!nextHidden));
      if (!nextHidden) syncMfsHeaderState();
    });
    mfsMenu?.addEventListener('click', e => e.stopPropagation());
    mfsThemeOpts.forEach(btn => btn.addEventListener('click', () => {
      const nextTheme = btn.dataset.mfsTheme === 'light' ? 'light' : 'dark';
      if (chartWrap.dataset.chartTheme !== nextTheme) {
        applyChartTheme(nextTheme, { persist: true, redraw: true });
      }
      syncMfsHeaderState();
    }));
    mfsScaleOpts.forEach(btn => btn.addEventListener('click', () => {
      const nextScale = btn.dataset.mfsScale === 'manual' ? 'manual' : 'auto';
      const scaleEl = chartWrap.querySelector('[data-scale]');
      if (scaleEl && scaleEl.value !== nextScale) {
        scaleEl.value = nextScale;
        scaleEl.dispatchEvent(new Event('change'));
      }
      syncMfsHeaderState();
    }));
    mfsSrBtn?.addEventListener('click', () => {
      document.getElementById('preev-sr-toggle')?.click();
      syncMfsHeaderState();
    });
    mfsRsiBtn?.addEventListener('click', toggleFsRsi);
    mfsExitBtn?.addEventListener('click', async () => {
      closeMfsMenu();
      closeMfsPopover();
      if (isNativeFullscreen()) {
        try { await exitFs(); } catch {}
      } else {
        exitPseudoFullscreen();
      }
    });
    document.addEventListener('click', e => {
      if (mfsPopover && !mfsPopover.hidden && !mfsPopover.contains?.(e.target) && !mfsAssetBtn?.contains?.(e.target) && !mfsSearchBtn?.contains?.(e.target)) {
        closeMfsPopover();
      }
      if (mfsMenu && !mfsMenu.hidden && !mfsMenu.contains?.(e.target) && !mfsMoreBtn?.contains?.(e.target)) {
        closeMfsMenu();
      }
    });
    window.addEventListener('estudebitcoin:ticker-catalog-updated', () => {
      syncMfsHeaderState();
      if (mfsPopover && !mfsPopover.hidden) renderMfsGrid();
    });
    window.addEventListener('estudebitcoin:ticker-price', e => {
      if (!mfsPopover || mfsPopover.hidden) return;
      const sym = String(e?.detail?.symbol || '').trim().toUpperCase();
      if (!sym) return;
      patchMfsChipInPlace(sym);
    });

    // ── Busca de ativos (somente tela cheia: vive dentro dos popovers) ──
    const CANDLES_API = 'https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles';
    const SEARCH_PLACEHOLDERS = { CRIPTO: 'Ex.: BTC, ETH, SOL', STOCKS: 'Ex.: AVGO, NVDA, AAPL', B3: 'Ex.: PETR4, VALE3, ^BVSP' };
    const TAB_TO_MARKET = { crypto: 'CRIPTO', stocks: 'STOCKS', b3: 'B3' };
    const searchUis = {
      desktop: {
        form: document.getElementById('preev-fs-search-form'),
        market: document.getElementById('preev-fs-search-market'),
        input: document.getElementById('preev-fs-search-input'),
        submit: document.getElementById('preev-fs-search-submit'),
        status: document.getElementById('preev-fs-search-status'),
        close: () => closeFsPopover()
      },
      mobile: {
        form: document.getElementById('preev-mfs-search-form'),
        market: document.getElementById('preev-mfs-search-market'),
        input: mfsSearchInput,
        submit: document.getElementById('preev-mfs-search-submit'),
        status: document.getElementById('preev-mfs-search-status'),
        close: () => closeMfsPopover()
      }
    };
    // Modelo do Termômetro 3.0 (lib/market-search.ts: normalizeMarketAsset).
    function normalizeMarketAsset(raw, market) {
      const cleaned = String(raw || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toUpperCase().replace(/\s+/g, '').replace(/[^A-Z0-9.\-^=]/g, '');
      if (!cleaned) return '';
      if (market === 'CRIPTO') return cleaned.length > 4 && cleaned.endsWith('USDT') ? cleaned.slice(0, -4) : cleaned;
      if (market === 'B3') return cleaned === '^BVSP' || cleaned.endsWith('.SA') ? cleaned : `${cleaned}.SA`;
      return cleaned;
    }
    function setSearchStatus(ui, message, isError) {
      if (!ui.status) return;
      ui.status.textContent = message || '';
      ui.status.hidden = !message;
      ui.status.classList?.toggle('is-error', Boolean(isError));
    }
    function syncSearchMarket(which, tab) {
      const ui = searchUis[which];
      if (!ui || !ui.market) return;
      const market = TAB_TO_MARKET[tab] || 'CRIPTO';
      ui.market.value = market;
      if (ui.input) ui.input.placeholder = SEARCH_PLACEHOLDERS[market];
    }
    function resetFsSearch() {
      fsSearchSeq++;
      fsSearchAbort?.abort();
      fsSearchAbort = null;
      for (const ui of Object.values(searchUis)) {
        setSearchStatus(ui, '', false);
        if (ui.submit) ui.submit.disabled = false;
        if (ui.input) ui.input.value = '';
      }
    }
    function findCatalogAsset(symbol, kind) {
      const cats = getCatalog()?.categories || {};
      for (const tab of ['crypto', 'stocks', 'b3']) {
        const match = (cats[tab] || []).find(item => item.kind === kind && String(item.symbol || '').toUpperCase() === symbol);
        if (match) return match;
      }
      return null;
    }
    async function validateCryptoAsset(symbol, controller) {
      const pair = symbol === 'USDT-BRL' ? 'USDTBRL' : `${symbol}USDT`;
      if (!/^[A-Z0-9]{2,20}$/.test(pair)) return { ok: false };
      const tf = timeframeParams[activeTimeframe] || timeframeParams['1D'];
      const res = await converterFetch(`${BINANCE_VISION_BASE}/klines?symbol=${encodeURIComponent(pair)}&interval=${tf.interval}&limit=${tf.limit}`, controller);
      if (!res.ok) return { ok: false };
      const data = await res.json();
      const candles = Array.isArray(data) ? data.map(row => (Array.isArray(row) ? normalizeKline(row, false) : null)).filter(Boolean) : [];
      if (!candles.length) return { ok: false };
      let price = candles[candles.length - 1].close;
      let changePct = null;
      try {
        const t = await converterFetch(`${BINANCE_VISION_BASE}/ticker/24hr?symbol=${encodeURIComponent(pair)}`, controller);
        if (t.ok) {
          const d = await t.json();
          const last = Number(d?.lastPrice);
          const pct = Number(d?.priceChangePercent);
          if (Number.isFinite(last) && last > 0) price = last;
          if (Number.isFinite(pct)) changePct = pct;
        }
      } catch (err) {
        if (controller.signal.aborted) throw err;
      }
      return { ok: true, symbol, pair, quote: { price, changePct, currency: pair === 'USDTBRL' ? 'BRL' : 'USD' } };
    }
    async function validateStockAsset(symbol, controller) {
      if (!/^[A-Z0-9.\-^=]{1,20}$/.test(symbol)) return { ok: false };
      const getCandles = async period => {
        const res = await fetch(`${CANDLES_API}?asset=${encodeURIComponent(symbol)}&period=${period}`, { signal: controller.signal });
        if (!res.ok) return null;
        const data = await res.json();
        const candles = validCandleArray(data?.candles);
        return candles.length ? candles : null;
      };
      const period = exportPeriodMap[activeTimeframe] || '1D';
      const main = await getCandles(period);
      if (!main) return { ok: false };
      let daily = period === '1D' ? main : null;
      if (!daily) {
        try { daily = await getCandles('1D'); } catch (err) { if (controller.signal.aborted) throw err; }
      }
      let changePct = null;
      if (daily && daily.length >= 2) {
        const prev = daily[daily.length - 2].close;
        changePct = prev > 0 ? ((daily[daily.length - 1].close - prev) / prev) * 100 : null;
      }
      return { ok: true, symbol, pair: null, quote: { price: main[main.length - 1].close, changePct, currency: isB3Symbol(symbol) ? 'BRL' : 'USD' } };
    }
    async function runFullscreenSearch(ui) {
      if (!ui || !ui.input || !ui.market) return false;
      const seq = ++fsSearchSeq;
      fsSearchAbort?.abort();
      const controller = fsSearchAbort = new AbortController();
      const market = ui.market.value;
      const kind = market === 'CRIPTO' ? 'crypto' : 'stock';
      const symbol = normalizeMarketAsset(ui.input.value, market);
      if (!symbol) {
        setSearchStatus(ui, 'Informe um ticker.', true);
        return false;
      }
      setSearchStatus(ui, 'Buscando…', false);
      if (ui.submit) ui.submit.disabled = true;
      try {
        const result = kind === 'crypto' ? await validateCryptoAsset(symbol, controller) : await validateStockAsset(symbol, controller);
        if (seq !== fsSearchSeq || controller.signal.aborted) return false;
        if (!result.ok) {
          setSearchStatus(ui, 'Ativo não encontrado', true);
          return false;
        }
        fsLiveQuotes.set(result.symbol, result.quote);
        const known = findCatalogAsset(result.symbol, kind);
        const label = known?.label || (result.symbol === '^BVSP' ? 'IBOV' : result.symbol.replace(/\.SA$/, ''));
        setExternalAsset({ kind, symbol: result.symbol, pair: result.pair, label, fromFullscreenSearch: true });
        ui.close();
        renderFsHero();
        return true;
      } catch (err) {
        if (seq !== fsSearchSeq || controller.signal.aborted) return false;
        console.warn('Busca em tela cheia falhou', err);
        setSearchStatus(ui, 'Não foi possível buscar agora. Tente novamente.', true);
        return false;
      } finally {
        if (seq === fsSearchSeq && ui.submit) ui.submit.disabled = false;
      }
    }
    syncSearchedQuote = () => {
      if (!externalAsset || !externalAsset.fromFullscreenSearch) return;
      const sym = String(externalAsset.symbol || '').trim().toUpperCase();
      const prev = fsLiveQuotes.get(sym);
      const last = candlesHistory[candlesHistory.length - 1];
      if (!prev || !last || !(last.close > 0)) return;
      fsLiveQuotes.set(sym, { ...prev, price: last.close });
    };
    for (const ui of Object.values(searchUis)) {
      if (!ui.form) continue;
      ui.form.addEventListener('submit', e => {
        e.preventDefault();
        e.stopPropagation?.();
        void runFullscreenSearch(ui);
      });
      ui.market?.addEventListener('change', () => {
        if (ui.input) ui.input.placeholder = SEARCH_PLACEHOLDERS[ui.market.value] || SEARCH_PLACEHOLDERS.CRIPTO;
        setSearchStatus(ui, '', false);
      });
      // Maiúsculas no valor real do campo, preservando a posição do cursor.
      ui.input?.addEventListener('input', () => {
        const raw = String(ui.input.value || '');
        const upper = raw.toUpperCase();
        if (upper !== raw) {
          const start = ui.input.selectionStart;
          const end = ui.input.selectionEnd;
          ui.input.value = upper;
          if (typeof ui.input.setSelectionRange === 'function' && start != null && end != null) {
            try { ui.input.setSelectionRange(start, end); } catch {}
          }
        }
        setSearchStatus(ui, '', false);
      });
      // Digitar nunca aciona atalhos do gráfico nem troca de ativo por teclado.
      [ui.input, ui.market].forEach(el => {
        ['keydown', 'keyup', 'keypress'].forEach(type => el?.addEventListener(type, e => {
          if (e.key !== 'Escape') e.stopPropagation?.();
        }));
      });
    }

    const enterPseudoFullscreen = () => {
      if (pseudoFullscreenActive) return;
      pseudoFullscreenActive = true;
      if (!fsHistoryPushed && window.history?.pushState) {
        try {
          const currentState = (window.history.state && typeof window.history.state === 'object') ? window.history.state : {};
          window.history.pushState({ ...currentState, preevChartFs: true }, '');
          fsHistoryPushed = true;
        } catch {}
      }
      syncFullscreenUi();
    };
    const exitPseudoFullscreen = ({ fromPopstate = false } = {}) => {
      const wasPseudo = pseudoFullscreenActive;
      pseudoFullscreenActive = false;
      if (wasPseudo) syncFullscreenUi();
      if (!fromPopstate && fsHistoryPushed) {
        fsHistoryPushed = false;
        if (window.history?.state?.preevChartFs && window.history?.back) {
          try { window.history.back(); } catch {}
        }
      }
    };
    window.addEventListener('popstate', () => {
      if (!fsHistoryPushed && !pseudoFullscreenActive) return;
      fsHistoryPushed = false;
      if (pseudoFullscreenActive) {
        exitPseudoFullscreen({ fromPopstate: true });
      } else if (isNativeFullscreen()) {
        void exitFs();
      }
    });

    fullscreenButton.addEventListener('click', async () => {
      try {
        if (isTargetFullscreen()) {
          if (isNativeFullscreen()) await exitFs();
          else exitPseudoFullscreen();
        } else if (prefersPseudoFullscreen()) {
          enterPseudoFullscreen();
        } else {
          try {
            await requestFs();
          } catch {
            enterPseudoFullscreen();
          }
        }
      } catch (error) {
        console.warn('Tela cheia do gráfico indisponível', error);
      }
    });
    const syncFullscreenUi = () => {
      const nativeActive = isNativeFullscreen();
      if (nativeActive && pseudoFullscreenActive) pseudoFullscreenActive = false;
      const mode = getFsMode();
      const active = mode !== 'off';
      const pseudoActive = mode === 'pseudo';
      if (fullscreenTarget.dataset) fullscreenTarget.dataset.fsMode = mode;
      fullscreenTarget.setAttribute?.('data-fs-mode', mode);
      fullscreenTarget.classList?.toggle('is-chart-fullscreen', active);
      document.body.classList?.toggle('is-chart-fullscreen-active', pseudoActive);
      fullscreenButton.textContent = active ? 'Sair da tela cheia' : 'Tela cheia';
      if (active) {
        renderFsHero();
        fsRsiEnabled = readFsRsiPreference();
        syncFsRsiButton();
        if (fsRsiEnabled) mountFsRsiPane();
        else destroyFsRsiPane();
      } else {
        closeFsPopover();
        closeMfsPopover();
        closeMfsMenu();
        destroyFsRsiPane();
      }
      syncMfsHeaderState();
      visualChart.resize?.();
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          visualChart.resize?.();
          fsRsiPane?.resize?.();
        });
      }
    };
    document.addEventListener('fullscreenchange', syncFullscreenUi);
    document.addEventListener('webkitfullscreenchange', syncFullscreenUi);
    const handleViewportResize = () => {
      syncMfsHeaderState();
      visualChart?.resize?.();
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          visualChart?.resize?.();
          fsRsiPane?.resize?.();
        });
      }
    };
    window.addEventListener('orientationchange', handleViewportResize);
    window.addEventListener('resize', handleViewportResize);
    window.visualViewport?.addEventListener?.('resize', handleViewportResize);
    syncMfsHeaderState();
    themeToggle?.addEventListener('click', () => {
      const next = chartWrap.dataset.chartTheme === 'dark' ? 'light' : 'dark';
      applyChartTheme(next, { persist: true, redraw: true });
    });
    const drawRayBtn = document.getElementById('preev-draw-ray');
    const drawHlineBtn = document.getElementById('preev-draw-hline');
    const drawClearBtn = document.getElementById('preev-draw-clear');
    drawRayBtn?.addEventListener('click', () => {
      hideTooltip();
      visualChart.setDrawMode(visualChart.getDrawMode() === 'ray' ? null : 'ray');
    });
    drawHlineBtn?.addEventListener('click', () => {
      hideTooltip();
      visualChart.setDrawMode(visualChart.getDrawMode() === 'hline' ? null : 'hline');
    });
    drawClearBtn?.addEventListener('click', () => {
      hideTooltip();
      visualChart.setDrawMode(null);
      if (!visualChart.deleteSelectedDrawing()) visualChart.clearDrawings();
    });
    const isEditableField = el => {
      if (!el) return false;
      const tag = String(el.tagName || '').toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
    };
    canvas.addEventListener('pointerdown', () => {
      if (visualChart?.getDrawMode?.()) setDrawMenu(false);
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && mfsPopover && !mfsPopover.hidden) {
        closeMfsPopover();
        e.preventDefault();
        return;
      }
      if (e.key === 'Escape' && mfsMenu && !mfsMenu.hidden) {
        closeMfsMenu();
        e.preventDefault();
        return;
      }
      if (e.key === 'Escape' && fsPopover && !fsPopover.hidden) {
        closeFsPopover();
        e.preventDefault();
        fsHero?.focus?.();
        return;
      }
      if (isEditableField(e.target) || isEditableField(document.activeElement)) return;
      if (e.key === 'Escape' && visualChart?.getDrawMode?.()) {
        visualChart.setDrawMode(null);
      } else if (e.key === 'Escape' && isPseudoFullscreen() && !isNativeFullscreen()) {
        exitPseudoFullscreen();
        e.preventDefault();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && visualChart?.getSelectedDrawingId?.()) {
        if (visualChart.deleteSelectedDrawing()) e.preventDefault();
      }
    });
    darkSchemeQuery?.addEventListener('change', () => { visualChart.draw(); fsRsiPane?.draw?.(); });
    mobilePointer?.addEventListener('change', () => { visualChart.draw(); fsRsiPane?.draw?.(); });
  }
  setInitialDefaults(); // Força Bitcoin para US Dólar no carregamento
  if (visualChart) drawActiveChart();
  loadMarkers();
  updateAll();
  setInterval(fetchCurrentTicker, 10000);     // preço ao vivo a cada 10s
  setInterval(fetchHistoricalTrends, 60000);  // gráfico/histórico a cada 60s
});
