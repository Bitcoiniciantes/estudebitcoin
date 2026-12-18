/* =====================================================================
   EstudeBitcoin — Alertas Telegram 24/7 (Frontend Vanilla)
   Totalmente isolado do AlertEngine/alerta-worker (Web Push).
   Zero gravacao em localStorage.
   ===================================================================== */
(function (global) {
  'use strict';

  var cfg = global.BI_CONFIG || {};
  if (!cfg.features || cfg.features.telegramAlerts !== true) {
    return;
  }

  var POLL_MODAL_MS = 30000;
  var POLL_LINK_MS = 5000;
  var FOCUS_DEBOUNCE_MS = 2000;
  var TRIGGERED_COLLAPSED_LIMIT = 3;
  var TRIGGERED_VISIBLE_LIMIT = 10;

  var state = {
    open: false,
    market: 'crypto',
    loading: false,
    link: null,
    alerts: [],
    triggered: [],
    editingId: null,
    triggeredExpanded: false,
    showAllTriggered: false,
    viewMode: null, // 'unconfigured' | 'ineligible' | 'disconnected' | 'connected'
    deepLink: null,
    message: null, // { type: 'error'|'ok', text }
    pollTimer: null,
    linkPollTimer: null,
    lastFocusSyncAt: 0
  };

  function getApiBase() {
    var raw = (global.BI_CONFIG && global.BI_CONFIG.alertsApiUrl) || '';
    return String(raw).trim().replace(/\/$/, '');
  }

  function $(id) {
    return global.document ? global.document.getElementById(id) : null;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function parsePriceNumber(input) {
    var raw = String(input || '')
      .trim()
      .replace(/R\$|US\$|USDT|USD|\$/gi, '')
      .replace(/\s+/g, '');
    if (!raw) return null;

    var hasComma = raw.indexOf(',') !== -1;
    var hasDot = raw.indexOf('.') !== -1;
    if (hasComma && hasDot) {
      if (raw.lastIndexOf(',') > raw.lastIndexOf('.')) {
        raw = raw.replace(/\./g, '').replace(',', '.');
      } else {
        raw = raw.replace(/,/g, '');
      }
    } else if (hasComma) {
      raw = raw.replace(',', '.');
    } else if (hasDot) {
      if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(raw)) {
        raw = raw.replace(/\./g, '');
      }
    }

    if (!/^\d+(\.\d+)?$/.test(raw)) return null;
    var num = Number(raw);
    if (!Number.isFinite(num) || num <= 0 || num > 90000000) return null;
    return num;
  }

  function formatPtBrNumber(num) {
    if (num >= 1) {
      return num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    var fixed = num.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
    var parts = fixed.split('.');
    var intPart = parts[0] || '0';
    var decPart = (parts[1] || '');
    while (decPart.length < 2) decPart += '0';
    return intPart + ',' + decPart;
  }

  function formatPriceByMarket(num, market) {
    if (num === null || num === undefined || !Number.isFinite(Number(num))) return '';
    var val = Number(num);
    var formatted = formatPtBrNumber(val);
    if (market === 'b3') return 'R$ ' + formatted;
    if (market === 'stock') return 'US$ ' + formatted;
    return formatted + ' USDT';
  }

  function formatPriceInputValue(num) {
    if (num === null || num === undefined || !Number.isFinite(Number(num))) return '';
    var val = Number(num);
    if (val >= 1) {
      return val.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 8 });
    }
    return formatPtBrNumber(val);
  }

  function parsePricePreview(input, market) {
    var num = parsePriceNumber(input);
    if (num === null) return null;
    return formatPriceByMarket(num, market);
  }

  function isEligibleUser(user) {
    if (!user || !user.id || user.anonymous) return false;
    if (user.passwordOnly && !user.verified) return false;
    return true;
  }

  function getAuthToken() {
    if (!global.EstudeAuth || typeof global.EstudeAuth.getIdToken !== 'function') {
      return Promise.resolve(null);
    }
    return global.EstudeAuth.getIdToken(false).catch(function () { return null; });
  }

  function apiFetch(path, opts) {
    var base = getApiBase();
    if (!base) {
      return Promise.reject(new Error('API de alertas ainda não configurada.'));
    }
    opts = opts || {};
    return getAuthToken().then(function (token) {
      if (!token) {
        var authErr = new Error('Sessão não autenticada.');
        authErr.status = 401;
        throw authErr;
      }
      var headers = Object.assign({}, opts.headers || {}, {
        Authorization: 'Bearer ' + token
      });
      if (opts.body !== undefined && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
      return global.fetch(base + path, {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
      });
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error(data.error || 'Erro na requisição.');
          err.status = res.status;
          err.code = data.code || '';
          throw err;
        }
        return data;
      });
    });
  }

  function friendlyApiError(err) {
    var status = err && err.status;
    var code = (err && err.code) || '';
    if (status === 409 || code === 'ALERT_DUPLICATE') {
      return 'Já existe um alerta idêntico para este ativo e preço-alvo.';
    }
    if (status === 412 || code === 'TELEGRAM_NOT_LINKED') {
      return 'Conecte seu Telegram antes de criar ou reativar alertas.';
    }
    if (status === 422 || code === 'TARGET_EQUALS_CURRENT') {
      return 'O preço-alvo deve ser diferente do preço atual do ativo.';
    }
    if (code === 'TOO_MANY_PENDING_LINK_TOKENS') {
      return 'Muitos links de vínculo pendentes. Use um link já gerado ou aguarde alguns minutos.';
    }
    if (code === 'RATE_LIMITED') {
      return 'Muitas alterações em sequência. Aguarde alguns segundos e tente novamente.';
    }
    if (status === 429 || code === 'MAX_ACTIVE_ALERTS_REACHED') {
      return 'Limite de 30 alertas ativos atingido. Exclua ou aguarde algum disparar.';
    }
    return (err && err.message) || 'Não foi possível concluir a operação.';
  }

  function formatLastError(code) {
    if (!code) return '';
    var c = String(code);
    if (c === 'bot_blocked') {
      return 'Bot bloqueado no Telegram. Desbloqueie e reconecte para reativar.';
    }
    if (c === 'stale_quote') {
      return 'Cotação desatualizada no último ciclo de verificação.';
    }
    if (c === 'lease_expired_max_attempts') {
      return 'Falha após múltiplas tentativas de envio ao Telegram.';
    }
    if (c === 'lease_expired_retry') {
      return 'Tentativa anterior expirou; reagendado automaticamente.';
    }
    if (c === 'telegram_rate_limited') {
      return 'Limite temporário do Telegram atingido; aguardando reenvio.';
    }
    if (c.indexOf('telegram_http_') === 0) {
      var httpCode = c.replace('telegram_http_', '');
      return 'Erro de entrega no Telegram (HTTP ' + httpCode + ').';
    }
    return c;
  }

  function updateBellIndicator() {
    var btn = $('eb-tga-bell-btn');
    if (!btn) return;
    var badge = btn.querySelector('.eb-tga-badge');
    var dot = btn.querySelector('.eb-tga-dot');
    var activeCount = 0;
    var hasPaused = false;
    state.alerts.forEach(function (a) {
      if (a.status === 'active' || a.status === 'sending') activeCount += 1;
      if (a.status === 'paused_no_telegram') hasPaused = true;
    });

    if (badge) {
      if (activeCount > 0) {
        badge.textContent = activeCount > 99 ? '99+' : String(activeCount);
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    }

    if (dot) {
      var user = global.EstudeAuth && global.EstudeAuth.getUser ? global.EstudeAuth.getUser() : null;
      var blockedOrDisconnected =
        isEligibleUser(user) &&
        state.link &&
        (state.link.status === 'blocked' || (!state.link.linked && hasPaused));
      if (blockedOrDisconnected || hasPaused) {
        dot.classList.toggle('eb-tga-dot--warn', !state.link || state.link.status !== 'blocked');
        dot.hidden = false;
      } else {
        dot.hidden = true;
      }
    }
  }

  function computeViewMode() {
    if (!getApiBase()) return 'unconfigured';
    var user = global.EstudeAuth && global.EstudeAuth.getUser ? global.EstudeAuth.getUser() : null;
    if (!isEligibleUser(user)) return 'ineligible';
    if (!state.link || !state.link.linked) return 'disconnected';
    return 'connected';
  }

  function syncData() {
    var user = global.EstudeAuth && global.EstudeAuth.getUser ? global.EstudeAuth.getUser() : null;
    if (!getApiBase() || !isEligibleUser(user)) {
      state.link = null;
      state.alerts = [];
      state.triggered = [];
      state.editingId = null;
      updateBellIndicator();
      if (state.open) renderModalBody(true);
      return Promise.resolve();
    }

    state.loading = true;

    return Promise.all([
      apiFetch('/api/telegram/link'),
      apiFetch('/api/alerts')
    ]).then(function (results) {
      state.link = results[0];
      state.alerts = results[1].alerts || [];
      state.triggered = results[1].triggered || [];
      if (state.link && state.link.linked) {
        state.deepLink = null;
        stopLinkPoll();
      }
      state.loading = false;
      updateBellIndicator();
      if (state.open) {
        var nextMode = computeViewMode();
        if (nextMode !== state.viewMode) {
          renderModalBody(true);
        } else {
          renderDynamicSections();
        }
      }
    }).catch(function (err) {
      state.loading = false;
      if (state.open) {
        state.message = { type: 'error', text: friendlyApiError(err) };
        renderMessageSlot();
      }
    });
  }

  function startModalPoll() {
    stopModalPoll();
    state.pollTimer = global.setInterval(function () {
      if (state.open && (!global.document || !global.document.hidden)) {
        syncData();
      }
    }, POLL_MODAL_MS);
  }

  function stopModalPoll() {
    if (state.pollTimer) {
      global.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function startLinkPoll() {
    stopLinkPoll();
    state.linkPollTimer = global.setInterval(function () {
      if (!state.open) {
        stopLinkPoll();
        return;
      }
      if (global.document && global.document.hidden) return;
      apiFetch('/api/telegram/link').then(function (linkData) {
        if (linkData && linkData.linked) {
          state.link = linkData;
          state.deepLink = null;
          state.message = { type: 'ok', text: 'Telegram conectado com sucesso!' };
          stopLinkPoll();
          syncData();
        }
      }).catch(function () { /* aguarda proximo ciclo */ });
    }, POLL_LINK_MS);
  }

  function stopLinkPoll() {
    if (state.linkPollTimer) {
      global.clearInterval(state.linkPollTimer);
      state.linkPollTimer = null;
    }
  }

  var TELEGRAM_PLANE_SVG =
    '<svg class="eb-tga-pill-ico" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
      '<path d="M21.8 4.3a1.1 1.1 0 0 0-1.15-.17L3.1 11.35a1 1 0 0 0 .07 1.88l4.53 1.48 10.52-6.64-8.28 7.57v3.78a.85.85 0 0 0 1.47.58l2.35-2.42 4.46 3.3a1.05 1.05 0 0 0 1.65-.64l2.35-14.88a1.1 1.1 0 0 0-.42-1.06z"/>' +
    '</svg>';

  var STATUS_CHECK_SVG =
    '<span class="eb-tga-status-check" aria-hidden="true">' +
      '<svg viewBox="0 0 16 16" fill="none" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">' +
        '<polyline points="3.5 8.3 6.6 11.4 12.5 5.2"/>' +
      '</svg>' +
    '</span>';

  var UNLINK_BAN_SVG =
    '<svg class="eb-tga-pill-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<circle cx="12" cy="12" r="9"/>' +
      '<line x1="5.64" y1="5.64" x2="18.36" y2="18.36"/>' +
    '</svg>';

  function closeInfoPopover() {
    var infoPop = $('eb-tga-info-pop');
    var infoBtn = $('eb-tga-info-btn');
    if (infoPop) infoPop.hidden = true;
    if (infoBtn) infoBtn.setAttribute('aria-expanded', 'false');
  }

  function ensureModalDom() {
    if ($('eb-tga-overlay')) return;
    var overlay = global.document.createElement('div');
    overlay.id = 'eb-tga-overlay';
    overlay.className = 'eb-tga-overlay';
    overlay.hidden = true;
    overlay.innerHTML =
      '<div class="eb-tga-modal" role="dialog" aria-modal="true" aria-labelledby="eb-tga-title">' +
        '<button type="button" class="eb-tga-close" id="eb-tga-close" aria-label="Fechar">&times;</button>' +
        '<div class="eb-tga-head">' +
          '<h2 class="eb-tga-title" id="eb-tga-title">Alertas <span class="eb-tga-accent">Telegram</span> 24/7</h2>' +
          '<div class="eb-tga-sub-row">' +
            '<p class="eb-tga-sub">Receba alertas em tempo real.</p>' +
            '<button type="button" class="eb-tga-info-btn" id="eb-tga-info-btn" aria-label="Horários de monitoramento" aria-expanded="false" aria-controls="eb-tga-info-pop" title="Horários de monitoramento">' +
              '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                '<circle cx="10" cy="10" r="8"/>' +
                '<line x1="10" y1="9" x2="10" y2="14"/>' +
                '<circle cx="10" cy="6.2" r="0.7" fill="currentColor" stroke="none"/>' +
              '</svg>' +
            '</button>' +
          '</div>' +
          '<div class="eb-tga-info-pop" id="eb-tga-info-pop" role="note" hidden>' +
            'Cripto 24/7 (inclusive fins de semana e feriados) · EUA e B3 no horário do pregão (B3 com delay de ~15 min nas cotações gratuitas), mesmo com o site fechado.' +
          '</div>' +
        '</div>' +
        '<div id="eb-tga-body"></div>' +
      '</div>';
    global.document.body.appendChild(overlay);

    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) {
        closeModal();
        return;
      }
      var infoPop = $('eb-tga-info-pop');
      var infoBtn = $('eb-tga-info-btn');
      if (infoPop && !infoPop.hidden && !infoPop.contains(ev.target) && (!infoBtn || !infoBtn.contains(ev.target))) {
        closeInfoPopover();
      }
    });
    var closeBtn = $('eb-tga-close');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    var infoBtn = $('eb-tga-info-btn');
    if (infoBtn) {
      infoBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var infoPop = $('eb-tga-info-pop');
        if (!infoPop) return;
        infoPop.hidden = !infoPop.hidden;
        infoBtn.setAttribute('aria-expanded', String(!infoPop.hidden));
      });
    }
  }

  function openModal() {
    ensureModalDom();
    state.open = true;
    state.message = null;
    state.editingId = null;
    state.triggeredExpanded = false;
    state.showAllTriggered = false;
    state.viewMode = null;
    var overlay = $('eb-tga-overlay');
    if (overlay) overlay.hidden = false;
    renderModalBody(true);
    syncData();
    startModalPoll();
  }

  function closeModal() {
    state.open = false;
    state.editingId = null;
    state.triggeredExpanded = false;
    state.showAllTriggered = false;
    state.viewMode = null;
    closeInfoPopover();
    stopModalPoll();
    stopLinkPoll();
    var overlay = $('eb-tga-overlay');
    if (overlay) overlay.hidden = true;
  }

  function statusLabel(status) {
    if (status === 'active') return '<span class="eb-tga-pill eb-tga-pill--active">Ativo</span>';
    if (status === 'sending') return '<span class="eb-tga-pill eb-tga-pill--active">Enviando</span>';
    if (status === 'paused_no_telegram') return '<span class="eb-tga-pill eb-tga-pill--paused">Pausado</span>';
    if (status === 'failed') return '<span class="eb-tga-pill eb-tga-pill--failed">Falhou</span>';
    if (status === 'triggered') return '<span class="eb-tga-pill eb-tga-pill--triggered">Disparado</span>';
    return '';
  }

  function renderMessageSlot() {
    var msgSlot = $('eb-tga-msg-slot');
    if (!msgSlot) return;
    if (!state.message) {
      msgSlot.innerHTML = '';
      return;
    }
    var cls = state.message.type === 'ok' ? 'eb-tga-msg--ok' : 'eb-tga-msg--error';
    msgSlot.innerHTML = '<div class="eb-tga-msg ' + cls + '">' + escapeHtml(state.message.text) + '</div>';
  }

  function renderStatusSlot() {
    var statusSlot = $('eb-tga-status-slot');
    if (!statusSlot) return;
    var link = state.link;
    if (state.viewMode === 'connected' && link && link.linked) {
      var statusTitleAttr = link.username ? ' title="Conectado como @' + escapeHtml(link.username) + '"' : '';
      statusSlot.innerHTML =
        '<div class="eb-tga-status-row">' +
          '<div class="eb-tga-status-pill"' + statusTitleAttr + '>' +
            TELEGRAM_PLANE_SVG +
            '<span class="eb-tga-pill-label">Telegram conectado</span>' +
            STATUS_CHECK_SVG +
          '</div>' +
          '<button type="button" class="eb-tga-pill-btn eb-tga-pill-btn--orange" id="eb-tga-unlink">' +
            UNLINK_BAN_SVG +
            '<span class="eb-tga-pill-label">Desvincular Telegram</span>' +
          '</button>' +
        '</div>';
      var unlinkBtn = $('eb-tga-unlink');
      if (unlinkBtn) {
        unlinkBtn.addEventListener('click', function () {
          if (!global.confirm('Desvincular Telegram? Seus alertas ativos serão pausados.')) return;
          unlinkBtn.disabled = true;
          apiFetch('/api/telegram/link', { method: 'DELETE' }).then(function () {
            state.message = { type: 'ok', text: 'Telegram desvinculado e alertas pausados.' };
            return syncData();
          }).catch(function (err) {
            unlinkBtn.disabled = false;
            state.message = { type: 'error', text: friendlyApiError(err) };
            renderMessageSlot();
          });
        });
      }
      return;
    }

    if (state.viewMode === 'disconnected') {
      var blockedText = link && link.status === 'blocked'
        ? 'O bot foi bloqueado ou interrompido no Telegram. Desbloqueie o bot e clique abaixo para reconectar.'
        : 'Conecte seu Telegram em 1 clique para receber alertas de preço mesmo com o navegador fechado.';
      var deepHtml = state.deepLink
        ? '<p style="margin-top:10px;font-size:13px;">Se o Telegram não abriu automaticamente, <a href="' + escapeHtml(state.deepLink) + '" target="_blank" rel="noopener" style="color:#f7931a;">clique aqui para abrir o bot</a> e toque em <strong>Iniciar</strong>.</p>'
        : '';
      statusSlot.innerHTML =
        '<div class="eb-tga-box">' +
          '<p>' + escapeHtml(blockedText) + '</p>' +
          '<button type="button" class="eb-tga-pill-btn eb-tga-pill-btn--orange eb-tga-connect-pill" id="eb-tga-connect">' +
            TELEGRAM_PLANE_SVG +
            '<span class="eb-tga-pill-label">Conectar Telegram</span>' +
          '</button>' +
          deepHtml +
        '</div>';
      var connBtn = $('eb-tga-connect');
      if (connBtn) {
        connBtn.addEventListener('click', function () {
          connBtn.disabled = true;
          state.message = null;
          renderMessageSlot();
          apiFetch('/api/telegram/link-start', { method: 'POST' }).then(function (data) {
            state.deepLink = data.deepLink;
            if (data.deepLink) {
              global.open(data.deepLink, '_blank', 'noopener');
            }
            startLinkPoll();
            renderStatusSlot();
          }).catch(function (err) {
            connBtn.disabled = false;
            state.message = { type: 'error', text: friendlyApiError(err) };
            renderMessageSlot();
          });
        });
      }
    }
  }

  function renderFormSlot() {
    var formSlot = $('eb-tga-form-slot');
    if (!formSlot) return;

    var tickerPlaceholder = state.market === 'crypto' ? 'Ex: BTC, ETH, SOL' : (state.market === 'b3' ? 'Ex: PETR4, QBTC11' : 'Ex: NVDA, AAPL, MSTR');
    var pricePlaceholder = state.market === 'b3' ? 'Ex: 42,50' : 'Ex: 95000';
    var marketNote = '';
    if (state.market === 'crypto') {
      marketNote = '<p class="eb-tga-note">Cripto: monitoramento 24/7 (inclusive fins de semana e feriados).</p>';
    } else if (state.market === 'stock') {
      marketNote = '<p class="eb-tga-note">Stock (EUA): monitoramento ativo apenas durante o horário do pregão regular dos EUA.</p>';
    } else if (state.market === 'b3') {
      marketNote = '<p class="eb-tga-note">B3: funciona apenas durante o pregão e possui atraso aproximado de 15 minutos nas cotações gratuitas — o alerta só começa a valer para cotações posteriores à criação (~15 min).</p>';
    }

    formSlot.innerHTML =
      '<div class="eb-tga-tabs">' +
        '<button type="button" class="eb-tga-tab' + (state.market === 'crypto' ? ' is-active' : '') + '" data-market="crypto">Cripto</button>' +
        '<button type="button" class="eb-tga-tab' + (state.market === 'stock' ? ' is-active' : '') + '" data-market="stock">Stock (EUA)</button>' +
        '<button type="button" class="eb-tga-tab' + (state.market === 'b3' ? ' is-active' : '') + '" data-market="b3">B3</button>' +
      '</div>' +
      marketNote +
      '<form class="eb-tga-form" id="eb-tga-form">' +
        '<div class="eb-tga-field">' +
          '<label for="eb-tga-ticker">Ativo</label>' +
          '<input type="text" id="eb-tga-ticker" placeholder="' + tickerPlaceholder + '" required autocomplete="off" autocapitalize="characters" spellcheck="false" />' +
        '</div>' +
        '<div class="eb-tga-field">' +
          '<label for="eb-tga-price">Preço-alvo</label>' +
          '<input type="text" id="eb-tga-price" placeholder="' + pricePlaceholder + '" required inputmode="decimal" autocomplete="off" />' +
        '</div>' +
        '<button type="submit" class="eb-tga-btn eb-tga-btn-primary" id="eb-tga-submit">Criar alerta</button>' +
      '</form>' +
      '<div class="eb-tga-preview" id="eb-tga-preview"></div>';

    bindFormHandlers();
  }

  function renderListsSlot() {
    var listsSlot = $('eb-tga-lists-slot');
    if (!listsSlot) return;
    var telegramActive = state.viewMode === 'connected';
    listsSlot.innerHTML = renderAlertsListsHtml(telegramActive);
    bindListActions();
  }

  function renderDynamicSections() {
    renderMessageSlot();
    renderStatusSlot();

    // Preserva edicao em andamento durante polling em background
    if (state.editingId) {
      var stillEditing = state.alerts.some(function (a) {
        return a.id === state.editingId && a.status === 'active';
      });
      if (stillEditing) return;
      state.editingId = null;
    }

    renderListsSlot();
  }

  function renderModalBody(forceRebuild) {
    var body = $('eb-tga-body');
    if (!body) return;

    var mode = computeViewMode();
    if (!forceRebuild && mode === state.viewMode) {
      renderDynamicSections();
      return;
    }
    state.viewMode = mode;

    if (mode === 'unconfigured') {
      body.innerHTML =
        '<div class="eb-tga-box">' +
          '<p>O servidor de alertas Telegram 24/7 ainda não foi configurado neste ambiente (<code>BI_CONFIG.alertsApiUrl</code>).</p>' +
        '</div>';
      return;
    }

    if (mode === 'ineligible') {
      body.innerHTML =
        '<div class="eb-tga-box">' +
          '<p>Para criar alertas pessoais 24/7 via Telegram e sincronizar entre seus aparelhos, entre com sua conta <strong>Google</strong> ou <strong>e-mail verificado</strong>.</p>' +
          '<p style="font-size:12px;color:#9ca3af;">Sessões anônimas da carteira continuam funcionando normalmente, mas alertas pessoais exigem conta verificada.</p>' +
          '<button type="button" class="eb-tga-btn eb-tga-btn-primary" id="eb-tga-go-login">Entrar ou criar conta</button>' +
        '</div>';
      var goLogin = $('eb-tga-go-login');
      if (goLogin) {
        goLogin.addEventListener('click', function () {
          closeModal();
          if (global.EstudeAuth && typeof global.EstudeAuth.openModal === 'function') {
            global.EstudeAuth.openModal('login');
          }
        });
      }
      return;
    }

    if (mode === 'disconnected') {
      body.innerHTML =
        '<div id="eb-tga-msg-slot"></div>' +
        '<div id="eb-tga-status-slot"></div>' +
        '<div id="eb-tga-lists-slot"></div>';
      renderMessageSlot();
      renderStatusSlot();
      renderListsSlot();
      return;
    }

    body.innerHTML =
      '<div id="eb-tga-msg-slot"></div>' +
      '<div id="eb-tga-status-slot"></div>' +
      '<div id="eb-tga-form-slot"></div>' +
      '<div id="eb-tga-lists-slot"></div>';

    renderMessageSlot();
    renderStatusSlot();
    renderFormSlot();
    renderListsSlot();
  }

  function renderAlertsListsHtml(telegramActive) {
    var pausedAlerts = state.alerts.filter(function (a) {
      return a.status === 'paused_no_telegram';
    });

    var reactivateAllHtml = (telegramActive && pausedAlerts.length > 0)
      ? '<button type="button" class="eb-tga-btn eb-tga-btn-primary eb-tga-btn-sm" id="eb-tga-reactivate-all">Reativar todos (' + pausedAlerts.length + ')</button>'
      : '';

    var activeHtml = '';
    if (!state.alerts.length) {
      activeHtml = '<div class="eb-tga-empty">Nenhum alerta configurado ainda.</div>';
    } else {
      activeHtml = '<div class="eb-tga-list">' + state.alerts.map(function (a) {
        var dirText = a.direction === 'ABOVE' ? 'Acima de' : 'Abaixo de';
        var targetFormatted = formatPriceByMarket(a.targetPrice, a.market) || a.targetPriceFormatted;
        var isEditing = state.editingId === a.id;
        var controls = '';
        var editPreviewHtml = '';
        if (isEditing) {
          var editVal = formatPriceInputValue(a.targetPrice);
          var initialEditPreview = parsePricePreview(editVal, a.market);
          controls =
            '<input type="text" class="eb-tga-edit-input" data-edit-input="' + escapeHtml(a.id) + '" data-edit-market="' + escapeHtml(a.market) + '" value="' + escapeHtml(editVal) + '" inputmode="decimal" />' +
            '<button type="button" class="eb-tga-btn eb-tga-btn-primary eb-tga-btn-sm" data-save-edit="' + escapeHtml(a.id) + '">Salvar</button>' +
            '<button type="button" class="eb-tga-btn eb-tga-btn-secondary eb-tga-btn-sm" data-cancel-edit="1">Cancelar</button>';
          editPreviewHtml =
            '<div class="eb-tga-edit-preview" data-edit-preview="' + escapeHtml(a.id) + '">' +
              (initialEditPreview ? 'Valor interpretado: ' + escapeHtml(initialEditPreview) : '') +
            '</div>';
        } else {
          if (a.status === 'active') {
            controls += '<button type="button" class="eb-tga-btn eb-tga-btn-secondary eb-tga-btn-sm" data-start-edit="' + escapeHtml(a.id) + '">Editar</button>';
          }
          if (a.status === 'paused_no_telegram' && telegramActive) {
            controls += '<button type="button" class="eb-tga-btn eb-tga-btn-primary eb-tga-btn-sm" data-reactivate="' + escapeHtml(a.id) + '">Reativar</button>';
          }
          controls += '<button type="button" class="eb-tga-btn eb-tga-btn-danger eb-tga-btn-sm" data-delete="' + escapeHtml(a.id) + '">Excluir</button>';
        }

        var friendlyErr = a.lastError ? formatLastError(a.lastError) : '';
        return (
          '<div class="eb-tga-item">' +
            '<div class="eb-tga-item-main">' +
              '<div class="eb-tga-item-title">' + escapeHtml(a.ticker) + ' · ' + dirText + ' ' + escapeHtml(targetFormatted) + statusLabel(a.status) + '</div>' +
              '<div class="eb-tga-item-meta">Mercado: ' + escapeHtml(a.market.toUpperCase()) + (friendlyErr ? ' · ' + escapeHtml(friendlyErr) : '') + '</div>' +
              editPreviewHtml +
            '</div>' +
            '<div class="eb-tga-item-actions">' + controls + '</div>' +
          '</div>'
        );
      }).join('') + '</div>';
    }

    var trigHtml = '';
    if (state.triggered.length) {
      var hasExtraTriggered = state.triggered.length > TRIGGERED_COLLAPSED_LIMIT;
      var expandBtnHtml = hasExtraTriggered
        ? '<button type="button" class="eb-tga-btn eb-tga-btn-secondary eb-tga-btn-sm" data-toggle-triggered="1">' +
            (state.triggeredExpanded
              ? 'Recolher'
              : 'Expandir (+' + (state.triggered.length - TRIGGERED_COLLAPSED_LIMIT) + ')') +
          '</button>'
        : '';

      var trigHeader =
        '<div class="eb-tga-section-head">' +
          '<div class="eb-tga-section-title">Últimos disparados (' + state.triggered.length + ')</div>' +
          expandBtnHtml +
        '</div>';

      var visibleTriggered = !state.triggeredExpanded
        ? state.triggered.slice(0, TRIGGERED_COLLAPSED_LIMIT)
        : (state.showAllTriggered
            ? state.triggered
            : state.triggered.slice(0, TRIGGERED_VISIBLE_LIMIT));

      var toggleHistoryHtml = (state.triggeredExpanded && state.triggered.length > TRIGGERED_VISIBLE_LIMIT)
        ? '<button type="button" class="eb-tga-history-toggle" data-toggle-history="1">' +
            (state.showAllTriggered ? 'Mostrar menos' : 'Ver histórico completo (' + state.triggered.length + ')') +
          '</button>'
        : '';

      trigHtml =
        trigHeader +
        '<div class="eb-tga-list">' + visibleTriggered.map(function (t) {
          var dirText = t.direction === 'ABOVE' ? 'Acima de' : 'Abaixo de';
          var targetFormatted = formatPriceByMarket(t.targetPrice, t.market) || t.targetPriceFormatted;
          var trigPriceNum = t.triggeredPrice != null ? t.triggeredPrice : t.targetPrice;
          var trigFormatted = formatPriceByMarket(trigPriceNum, t.market) || t.triggeredPriceFormatted || targetFormatted;
          var when = t.triggeredAt ? new Date(t.triggeredAt).toLocaleString('pt-BR') : '';
          var metaText = 'Preço no disparo: ' + trigFormatted + (when ? ' · ' + when : '');
          return (
            '<div class="eb-tga-item">' +
              '<div class="eb-tga-item-main">' +
                '<div class="eb-tga-item-title">' + escapeHtml(t.ticker) + ' · ' + dirText + ' ' + escapeHtml(targetFormatted) + statusLabel('triggered') + '</div>' +
                '<div class="eb-tga-item-meta">' + escapeHtml(metaText) + '</div>' +
              '</div>' +
            '</div>'
          );
        }).join('') + '</div>' +
        toggleHistoryHtml;
    }

    return (
      '<div class="eb-tga-section-head">' +
        '<div class="eb-tga-section-title">Seus alertas</div>' +
        reactivateAllHtml +
      '</div>' +
      activeHtml +
      trigHtml
    );
  }

  function bindFormHandlers() {
    var formSlot = $('eb-tga-form-slot');
    if (!formSlot) return;

    var tabs = formSlot.querySelectorAll('.eb-tga-tab');
    for (var i = 0; i < tabs.length; i += 1) {
      tabs[i].addEventListener('click', function (ev) {
        state.market = ev.currentTarget.getAttribute('data-market') || 'crypto';
        state.message = null;
        renderMessageSlot();
        renderFormSlot();
      });
    }

    var tickerInput = $('eb-tga-ticker');
    if (tickerInput) {
      tickerInput.addEventListener('input', function () {
        var upper = tickerInput.value.toUpperCase();
        if (tickerInput.value !== upper) {
          var start = tickerInput.selectionStart;
          var end = tickerInput.selectionEnd;
          tickerInput.value = upper;
          if (typeof start === 'number' && typeof end === 'number') {
            tickerInput.setSelectionRange(start, end);
          }
        }
      });
    }

    var priceInput = $('eb-tga-price');
    var previewEl = $('eb-tga-preview');
    if (priceInput && previewEl) {
      priceInput.addEventListener('input', function () {
        var formatted = parsePricePreview(priceInput.value, state.market);
        previewEl.textContent = formatted ? 'Valor interpretado: ' + formatted : '';
      });
    }

    var form = $('eb-tga-form');
    if (form) {
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var tickerEl = $('eb-tga-ticker');
        var priceEl = $('eb-tga-price');
        var ticker = (tickerEl && tickerEl.value) || '';
        var price = (priceEl && priceEl.value) || '';
        var submitBtn = $('eb-tga-submit');
        if (submitBtn) submitBtn.disabled = true;
        state.message = null;
        renderMessageSlot();

        apiFetch('/api/alerts', {
          method: 'POST',
          body: { market: state.market, ticker: ticker, targetPrice: price }
        }).then(function () {
          if (tickerEl) tickerEl.value = '';
          if (priceEl) priceEl.value = '';
          if (previewEl) previewEl.textContent = '';
          if (submitBtn) submitBtn.disabled = false;
          state.message = { type: 'ok', text: 'Alerta criado com sucesso!' };
          renderMessageSlot();
          return syncData();
        }).catch(function (err) {
          if (submitBtn) submitBtn.disabled = false;
          state.message = { type: 'error', text: friendlyApiError(err) };
          renderMessageSlot();
        });
      });
    }
  }

  function bindListActions() {
    var listsSlot = $('eb-tga-lists-slot');
    if (!listsSlot) return;

    var startEdits = listsSlot.querySelectorAll('[data-start-edit]');
    for (var i = 0; i < startEdits.length; i += 1) {
      startEdits[i].addEventListener('click', function (ev) {
        state.editingId = ev.currentTarget.getAttribute('data-start-edit');
        state.message = null;
        renderMessageSlot();
        renderListsSlot();
      });
    }

    var cancelEdits = listsSlot.querySelectorAll('[data-cancel-edit]');
    for (var c = 0; c < cancelEdits.length; c += 1) {
      cancelEdits[c].addEventListener('click', function () {
        state.editingId = null;
        renderListsSlot();
      });
    }

    var editInputs = listsSlot.querySelectorAll('[data-edit-input]');
    for (var e = 0; e < editInputs.length; e += 1) {
      editInputs[e].addEventListener('input', function (ev) {
        var id = ev.currentTarget.getAttribute('data-edit-input');
        var market = ev.currentTarget.getAttribute('data-edit-market') || 'crypto';
        var previewNode = listsSlot.querySelector('[data-edit-preview="' + id + '"]');
        if (!previewNode) return;
        var formatted = parsePricePreview(ev.currentTarget.value, market);
        previewNode.textContent = formatted ? 'Valor interpretado: ' + formatted : '';
      });
    }

    var saveEdits = listsSlot.querySelectorAll('[data-save-edit]');
    for (var s = 0; s < saveEdits.length; s += 1) {
      saveEdits[s].addEventListener('click', function (ev) {
        var btn = ev.currentTarget;
        var id = btn.getAttribute('data-save-edit');
        var inp = listsSlot.querySelector('[data-edit-input="' + id + '"]');
        var newPrice = inp ? inp.value : '';
        btn.disabled = true;
        apiFetch('/api/alerts/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: { targetPrice: newPrice }
        }).then(function () {
          state.editingId = null;
          state.message = { type: 'ok', text: 'Alerta atualizado!' };
          renderMessageSlot();
          return syncData();
        }).catch(function (err) {
          btn.disabled = false;
          state.message = { type: 'error', text: friendlyApiError(err) };
          renderMessageSlot();
        });
      });
    }

    var reactivates = listsSlot.querySelectorAll('[data-reactivate]');
    for (var r = 0; r < reactivates.length; r += 1) {
      reactivates[r].addEventListener('click', function (ev) {
        var btn = ev.currentTarget;
        var id = btn.getAttribute('data-reactivate');
        btn.disabled = true;
        apiFetch('/api/alerts/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: { reactivate: true }
        }).then(function () {
          state.message = { type: 'ok', text: 'Alerta reativado!' };
          renderMessageSlot();
          return syncData();
        }).catch(function (err) {
          btn.disabled = false;
          state.message = { type: 'error', text: friendlyApiError(err) };
          renderMessageSlot();
        });
      });
    }

    var reactivateAllBtn = $('eb-tga-reactivate-all');
    if (reactivateAllBtn) {
      reactivateAllBtn.addEventListener('click', function () {
        var paused = state.alerts.filter(function (a) {
          return a.status === 'paused_no_telegram';
        });
        if (!paused.length) return;
        reactivateAllBtn.disabled = true;
        state.message = null;
        renderMessageSlot();

        Promise.all(paused.map(function (a) {
          return apiFetch('/api/alerts/' + encodeURIComponent(a.id), {
            method: 'PATCH',
            body: { reactivate: true }
          }).then(function () { return { ok: true }; })
            .catch(function (err) { return { ok: false, err: err }; });
        })).then(function (outcomes) {
          var okCount = outcomes.filter(function (o) { return o.ok; }).length;
          var failItem = outcomes.find(function (o) { return !o.ok; });
          if (failItem && okCount === 0) {
            state.message = { type: 'error', text: friendlyApiError(failItem.err) };
          } else if (failItem) {
            state.message = {
              type: 'ok',
              text: okCount + ' alerta(s) reativado(s); alguns não puderam ser reativados (' + friendlyApiError(failItem.err) + ').'
            };
          } else {
            state.message = { type: 'ok', text: okCount + ' alerta(s) reativado(s)!' };
          }
          renderMessageSlot();
          return syncData();
        });
      });
    }

    var deletes = listsSlot.querySelectorAll('[data-delete]');
    for (var d = 0; d < deletes.length; d += 1) {
      deletes[d].addEventListener('click', function (ev) {
        var btn = ev.currentTarget;
        var id = btn.getAttribute('data-delete');
        if (!global.confirm('Excluir este alerta?')) return;
        btn.disabled = true;
        apiFetch('/api/alerts/' + encodeURIComponent(id), {
          method: 'DELETE'
        }).then(function () {
          state.message = { type: 'ok', text: 'Alerta excluído.' };
          renderMessageSlot();
          return syncData();
        }).catch(function (err) {
          btn.disabled = false;
          state.message = { type: 'error', text: friendlyApiError(err) };
          renderMessageSlot();
        });
      });
    }

    var toggleTriggered = listsSlot.querySelector('[data-toggle-triggered]');
    if (toggleTriggered) {
      toggleTriggered.addEventListener('click', function () {
        state.triggeredExpanded = !state.triggeredExpanded;
        if (!state.triggeredExpanded) {
          state.showAllTriggered = false;
        }
        renderListsSlot();
      });
    }

    var toggleHist = listsSlot.querySelector('[data-toggle-history]');
    if (toggleHist) {
      toggleHist.addEventListener('click', function () {
        state.showAllTriggered = !state.showAllTriggered;
        renderListsSlot();
      });
    }
  }

  function handleFocusSync() {
    if (global.document && global.document.hidden) return;
    var now = Date.now();
    if (now - state.lastFocusSyncAt < FOCUS_DEBOUNCE_MS) return;
    state.lastFocusSyncAt = now;
    syncData();
  }

  function boot() {
    var btn = $('eb-tga-bell-btn');
    if (btn) {
      btn.hidden = false;
      btn.addEventListener('click', openModal);
    }

    if (global.EstudeAuth && typeof global.EstudeAuth.onAuthChange === 'function') {
      global.EstudeAuth.onAuthChange(function () {
        syncData();
      });
    } else {
      global.addEventListener('estudebitcoin:auth-change', function () {
        syncData();
      });
    }

    global.addEventListener('focus', handleFocusSync);
    if (global.document) {
      global.document.addEventListener('visibilitychange', function () {
        if (!global.document.hidden) handleFocusSync();
      });
      global.document.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape' && state.open) {
          closeModal();
        }
      });
    }

    syncData();
  }

  global.EstudeTelegramAlerts = {
    openModal: openModal,
    closeModal: closeModal,
    refresh: syncData
  };

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', boot);
    } else {
      boot();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
