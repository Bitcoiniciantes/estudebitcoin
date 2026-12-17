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

  var state = {
    open: false,
    market: 'crypto',
    loading: false,
    link: null,
    alerts: [],
    triggered: [],
    editingId: null,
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

  function parsePricePreview(input, market) {
    var raw = String(input || '').trim().replace(/R\$|US\$|USDT|USD|\$/gi, '').replace(/\s+/g, '');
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
    }
    if (!/^\d+(\.\d+)?$/.test(raw)) return null;
    var num = Number(raw);
    if (!Number.isFinite(num) || num <= 0 || num > 90000000) return null;

    if (market === 'b3') {
      return 'R$ ' + num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    if (market === 'stock') {
      return 'USD ' + num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    if (num >= 1) {
      return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' USDT';
    }
    return num.toFixed(8).replace(/0+$/, '').replace(/\.$/, '') + ' USDT';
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
    if (status === 429 || code === 'MAX_ACTIVE_ALERTS_REACHED') {
      return 'Limite de 30 alertas ativos atingido. Exclua ou aguarde algum disparar.';
    }
    return (err && err.message) || 'Não foi possível concluir a operação.';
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

  function syncData() {
    var user = global.EstudeAuth && global.EstudeAuth.getUser ? global.EstudeAuth.getUser() : null;
    if (!getApiBase() || !isEligibleUser(user)) {
      state.link = null;
      state.alerts = [];
      state.triggered = [];
      updateBellIndicator();
      if (state.open) renderModalBody();
      return Promise.resolve();
    }

    state.loading = true;
    if (state.open) renderModalBody();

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
      if (state.open) renderModalBody();
    }).catch(function (err) {
      state.loading = false;
      if (state.open) {
        state.message = { type: 'error', text: friendlyApiError(err) };
        renderModalBody();
      }
    });
  }

  function startModalPoll() {
    stopModalPoll();
    state.pollTimer = global.setInterval(function () {
      if (state.open) syncData();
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

  function ensureModalDom() {
    if ($('eb-tga-overlay')) return;
    var overlay = global.document.createElement('div');
    overlay.id = 'eb-tga-overlay';
    overlay.className = 'eb-tga-overlay';
    overlay.hidden = true;
    overlay.innerHTML =
      '<div class="eb-tga-modal" role="dialog" aria-modal="true" aria-labelledby="eb-tga-title">' +
        '<div class="eb-tga-head">' +
          '<div>' +
            '<h2 class="eb-tga-title" id="eb-tga-title">Alertas Telegram 24/7</h2>' +
            '<p class="eb-tga-sub">Preço-alvo pessoal na nuvem, mesmo com o site fechado.</p>' +
          '</div>' +
          '<button type="button" class="eb-tga-close" id="eb-tga-close" aria-label="Fechar">&times;</button>' +
        '</div>' +
        '<div id="eb-tga-body"></div>' +
      '</div>';
    global.document.body.appendChild(overlay);

    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) closeModal();
    });
    var closeBtn = $('eb-tga-close');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
  }

  function openModal() {
    ensureModalDom();
    state.open = true;
    state.message = null;
    state.editingId = null;
    var overlay = $('eb-tga-overlay');
    if (overlay) overlay.hidden = false;
    renderModalBody();
    syncData();
    startModalPoll();
  }

  function closeModal() {
    state.open = false;
    state.editingId = null;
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

  function renderModalBody() {
    var body = $('eb-tga-body');
    if (!body) return;

    var base = getApiBase();
    if (!base) {
      body.innerHTML =
        '<div class="eb-tga-box">' +
          '<p>O servidor de alertas Telegram 24/7 ainda não foi configurado neste ambiente (<code>BI_CONFIG.alertsApiUrl</code>).</p>' +
        '</div>';
      return;
    }

    var user = global.EstudeAuth && global.EstudeAuth.getUser ? global.EstudeAuth.getUser() : null;
    if (!isEligibleUser(user)) {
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

    var msgHtml = '';
    if (state.message) {
      var cls = state.message.type === 'ok' ? 'eb-tga-msg--ok' : 'eb-tga-msg--error';
      msgHtml = '<div class="eb-tga-msg ' + cls + '">' + escapeHtml(state.message.text) + '</div>';
    }

    var link = state.link;
    if (!link || !link.linked) {
      var blockedText = link && link.status === 'blocked'
        ? 'O bot foi bloqueado ou interrompido no Telegram. Desbloqueie o bot e clique abaixo para reconectar.'
        : 'Conecte seu Telegram em 1 clique para receber alertas de preço mesmo com o navegador fechado.';
      var deepHtml = state.deepLink
        ? '<p style="margin-top:10px;font-size:13px;">Se o Telegram não abriu automaticamente, <a href="' + escapeHtml(state.deepLink) + '" target="_blank" rel="noopener" style="color:#f7931a;">clique aqui para abrir o bot</a> e toque em <strong>Iniciar</strong>.</p>'
        : '';
      body.innerHTML =
        msgHtml +
        '<div class="eb-tga-box">' +
          '<p>' + escapeHtml(blockedText) + '</p>' +
          '<button type="button" class="eb-tga-btn eb-tga-btn-primary" id="eb-tga-connect">Conectar Telegram</button>' +
          deepHtml +
        '</div>' +
        renderAlertsListsHtml(false);
      bindListActions();
      var connBtn = $('eb-tga-connect');
      if (connBtn) {
        connBtn.addEventListener('click', function () {
          connBtn.disabled = true;
          state.message = null;
          apiFetch('/api/telegram/link-start', { method: 'POST' }).then(function (data) {
            state.deepLink = data.deepLink;
            if (data.deepLink) {
              global.open(data.deepLink, '_blank', 'noopener');
            }
            startLinkPoll();
            renderModalBody();
          }).catch(function (err) {
            state.message = { type: 'error', text: friendlyApiError(err) };
            renderModalBody();
          });
        });
      }
      return;
    }

    var tickerPlaceholder = state.market === 'crypto' ? 'Ex: BTC, ETH, SOL' : (state.market === 'b3' ? 'Ex: PETR4, QBTC11' : 'Ex: NVDA, AAPL, MSTR');
    var pricePlaceholder = state.market === 'b3' ? 'Ex: 42,50' : 'Ex: 95000';
    var b3Note = state.market === 'b3'
      ? '<p class="eb-tga-note">B3: as cotações gratuitas possuem atraso aproximado de 15 minutos em relação ao pregão.</p>'
      : '';

    body.innerHTML =
      msgHtml +
      '<div class="eb-tga-status-bar">' +
        '<span>Telegram conectado' + (link.username ? ' (<strong>@' + escapeHtml(link.username) + '</strong>)' : '') + '</span>' +
        '<button type="button" class="eb-tga-btn eb-tga-btn-danger eb-tga-btn-sm" id="eb-tga-unlink">Desvincular Telegram</button>' +
      '</div>' +
      '<div class="eb-tga-tabs">' +
        '<button type="button" class="eb-tga-tab' + (state.market === 'crypto' ? ' is-active' : '') + '" data-market="crypto">Cripto</button>' +
        '<button type="button" class="eb-tga-tab' + (state.market === 'stock' ? ' is-active' : '') + '" data-market="stock">Stock (EUA)</button>' +
        '<button type="button" class="eb-tga-tab' + (state.market === 'b3' ? ' is-active' : '') + '" data-market="b3">B3</button>' +
      '</div>' +
      b3Note +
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
      '<div class="eb-tga-preview" id="eb-tga-preview"></div>' +
      renderAlertsListsHtml(true);

    bindConnectedHandlers();
    bindListActions();
  }

  function renderAlertsListsHtml(telegramActive) {
    var activeHtml = '';
    if (!state.alerts.length) {
      activeHtml = '<div class="eb-tga-empty">Nenhum alerta configurado ainda.</div>';
    } else {
      activeHtml = '<div class="eb-tga-list">' + state.alerts.map(function (a) {
        var dirText = a.direction === 'ABOVE' ? 'Acima de' : 'Abaixo de';
        var isEditing = state.editingId === a.id;
        var controls = '';
        if (isEditing) {
          controls =
            '<input type="text" class="eb-tga-edit-input" data-edit-input="' + escapeHtml(a.id) + '" value="' + escapeHtml(String(a.targetPrice)) + '" inputmode="decimal" />' +
            '<button type="button" class="eb-tga-btn eb-tga-btn-primary eb-tga-btn-sm" data-save-edit="' + escapeHtml(a.id) + '">Salvar</button>' +
            '<button type="button" class="eb-tga-btn eb-tga-btn-secondary eb-tga-btn-sm" data-cancel-edit="1">Cancelar</button>';
        } else {
          if (a.status === 'active') {
            controls += '<button type="button" class="eb-tga-btn eb-tga-btn-secondary eb-tga-btn-sm" data-start-edit="' + escapeHtml(a.id) + '">Editar</button>';
          }
          if (a.status === 'paused_no_telegram' && telegramActive) {
            controls += '<button type="button" class="eb-tga-btn eb-tga-btn-primary eb-tga-btn-sm" data-reactivate="' + escapeHtml(a.id) + '">Reativar</button>';
          }
          controls += '<button type="button" class="eb-tga-btn eb-tga-btn-danger eb-tga-btn-sm" data-delete="' + escapeHtml(a.id) + '">Excluir</button>';
        }

        return (
          '<div class="eb-tga-item">' +
            '<div class="eb-tga-item-main">' +
              '<div class="eb-tga-item-title">' + escapeHtml(a.ticker) + ' · ' + dirText + ' ' + escapeHtml(a.targetPriceFormatted) + statusLabel(a.status) + '</div>' +
              '<div class="eb-tga-item-meta">Mercado: ' + escapeHtml(a.market.toUpperCase()) + (a.lastError ? ' · ' + escapeHtml(a.lastError) : '') + '</div>' +
            '</div>' +
            '<div class="eb-tga-item-actions">' + controls + '</div>' +
          '</div>'
        );
      }).join('') + '</div>';
    }

    var trigHtml = '';
    if (state.triggered.length) {
      trigHtml =
        '<div class="eb-tga-section-title">Últimos disparados</div>' +
        '<div class="eb-tga-list">' + state.triggered.map(function (t) {
          var when = t.triggeredAt ? new Date(t.triggeredAt).toLocaleString('pt-BR') : '';
          return (
            '<div class="eb-tga-item">' +
              '<div class="eb-tga-item-main">' +
                '<div class="eb-tga-item-title">' + escapeHtml(t.ticker) + ' · ' + escapeHtml(t.targetPriceFormatted) + statusLabel('triggered') + '</div>' +
                '<div class="eb-tga-item-meta">' + escapeHtml(when) + '</div>' +
              '</div>' +
            '</div>'
          );
        }).join('') + '</div>';
    }

    return '<div class="eb-tga-section-title">Seus alertas</div>' + activeHtml + trigHtml;
  }

  function bindConnectedHandlers() {
    var unlinkBtn = $('eb-tga-unlink');
    if (unlinkBtn) {
      unlinkBtn.addEventListener('click', function () {
        if (!global.confirm('Desvincular Telegram? Seus alertas ativos serão pausados.')) return;
        unlinkBtn.disabled = true;
        apiFetch('/api/telegram/link', { method: 'DELETE' }).then(function () {
          state.message = { type: 'ok', text: 'Telegram desvinculado e alertas pausados.' };
          return syncData();
        }).catch(function (err) {
          state.message = { type: 'error', text: friendlyApiError(err) };
          renderModalBody();
        });
      });
    }

    var tabs = global.document.querySelectorAll('.eb-tga-tab');
    for (var i = 0; i < tabs.length; i += 1) {
      tabs[i].addEventListener('click', function (ev) {
        state.market = ev.currentTarget.getAttribute('data-market') || 'crypto';
        state.message = null;
        renderModalBody();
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
        var ticker = ($('eb-tga-ticker') && $('eb-tga-ticker').value) || '';
        var price = ($('eb-tga-price') && $('eb-tga-price').value) || '';
        var submitBtn = $('eb-tga-submit');
        if (submitBtn) submitBtn.disabled = true;
        state.message = null;

        apiFetch('/api/alerts', {
          method: 'POST',
          body: { market: state.market, ticker: ticker, targetPrice: price }
        }).then(function () {
          state.message = { type: 'ok', text: 'Alerta criado com sucesso!' };
          return syncData();
        }).catch(function (err) {
          if (submitBtn) submitBtn.disabled = false;
          state.message = { type: 'error', text: friendlyApiError(err) };
          renderModalBody();
        });
      });
    }
  }

  function bindListActions() {
    var body = $('eb-tga-body');
    if (!body) return;

    var startEdits = body.querySelectorAll('[data-start-edit]');
    for (var i = 0; i < startEdits.length; i += 1) {
      startEdits[i].addEventListener('click', function (ev) {
        state.editingId = ev.currentTarget.getAttribute('data-start-edit');
        state.message = null;
        renderModalBody();
      });
    }

    var cancelEdits = body.querySelectorAll('[data-cancel-edit]');
    for (var c = 0; c < cancelEdits.length; c += 1) {
      cancelEdits[c].addEventListener('click', function () {
        state.editingId = null;
        renderModalBody();
      });
    }

    var saveEdits = body.querySelectorAll('[data-save-edit]');
    for (var s = 0; s < saveEdits.length; s += 1) {
      saveEdits[s].addEventListener('click', function (ev) {
        var id = ev.currentTarget.getAttribute('data-save-edit');
        var inp = body.querySelector('[data-edit-input="' + id + '"]');
        var newPrice = inp ? inp.value : '';
        ev.currentTarget.disabled = true;
        apiFetch('/api/alerts/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: { targetPrice: newPrice }
        }).then(function () {
          state.editingId = null;
          state.message = { type: 'ok', text: 'Alerta atualizado!' };
          return syncData();
        }).catch(function (err) {
          state.message = { type: 'error', text: friendlyApiError(err) };
          renderModalBody();
        });
      });
    }

    var reactivates = body.querySelectorAll('[data-reactivate]');
    for (var r = 0; r < reactivates.length; r += 1) {
      reactivates[r].addEventListener('click', function (ev) {
        var id = ev.currentTarget.getAttribute('data-reactivate');
        ev.currentTarget.disabled = true;
        apiFetch('/api/alerts/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: { reactivate: true }
        }).then(function () {
          state.message = { type: 'ok', text: 'Alerta reativado!' };
          return syncData();
        }).catch(function (err) {
          state.message = { type: 'error', text: friendlyApiError(err) };
          renderModalBody();
        });
      });
    }

    var deletes = body.querySelectorAll('[data-delete]');
    for (var d = 0; d < deletes.length; d += 1) {
      deletes[d].addEventListener('click', function (ev) {
        var id = ev.currentTarget.getAttribute('data-delete');
        ev.currentTarget.disabled = true;
        apiFetch('/api/alerts/' + encodeURIComponent(id), {
          method: 'DELETE'
        }).then(function () {
          state.message = { type: 'ok', text: 'Alerta excluído.' };
          return syncData();
        }).catch(function (err) {
          state.message = { type: 'error', text: friendlyApiError(err) };
          renderModalBody();
        });
      });
    }
  }

  function handleFocusSync() {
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
