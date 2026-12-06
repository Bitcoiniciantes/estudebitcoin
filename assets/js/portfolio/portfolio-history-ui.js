(function (root, document) {
  'use strict';

  var E = root.PortfolioHistoryEngine, S = root.PortfolioHistoryStorage;
  var XLSX_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  var ui = { open: false, tab: 'wealth', horizon: 'TUDO', granularity: 'daily', history: null, assets: {}, busy: false, xlsxPromise: null, importPreview: [], authHandler: null };
  var seriesVisible = {}, assetRequest = 0;
  var assetFilters = {}, moveFilters = {}, movePage = 0;
  var graphFilters = {}, graphRequest = 0;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function byId(id) { return document.getElementById(id); }
  function clear(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }
  function money(v) { return typeof v === 'number' && isFinite(v) ? v.toLocaleString('pt-BR', { style: 'currency', currency: 'USD' }) : '—'; }
  function number(v, digits) { return typeof v === 'number' && isFinite(v) ? v.toLocaleString('pt-BR', { maximumFractionDigits: digits == null ? 8 : digits }) : '—'; }
  function pct(v) { return typeof v === 'number' && isFinite(v) ? number(v, 2) + '%' : '—'; }
  function dt(v) { return v ? new Date(v).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—'; }
  function minute(v) { return v ? new Date(v).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : '—'; }
  function interval(perf) { return minute(perf.start) + ' → ' + minute(perf.end); }
  function quality(v) { return { imported: 'Importado', stale: 'Possivelmente desatualizada', stored: 'Armazenada', live_likely: 'Provavelmente ao vivo', invalid: 'Inválida' }[v] || '—'; }
  function tone(v, invert) { return v == null || v === 0 ? 'ph-muted' : (invert ? v < 0 : v > 0) ? 'ph-positive' : 'ph-negative'; }
  function picker(label, options, value, change) {
    var wrap = el('label', 'ph-picker', label), select = el('select');
    options.forEach(function (item) { var option = el('option', '', item[1]); option.value = item[0]; select.appendChild(option); });
    select.value = value;
    select.addEventListener('change', function () { change(select.value); });
    wrap.appendChild(select); return wrap;
  }
  function setStatus(message, kind) { var n = byId('ph-status'); if (n) { n.textContent = message || ''; n.className = 'ph-status ' + (kind || ''); } }
  function setBusy(value) {
    ui.busy = !!value;
    var buttons = document.querySelectorAll('#portfolio-history button, #portfolio-history input');
    for (var i = 0; i < buttons.length; i++) buttons[i].disabled = ui.busy;
  }
  function asArray(obj) { return Object.keys(obj || {}).map(function (k) { var v = obj[k]; if (v && !v.id) v.id = k; return v; }); }
  function activeSnapshots() { return E.effectiveSnapshots(asArray(ui.history && ui.history.snapshots)); }
  function movements() { return asArray(ui.history && ui.history.movements).sort(function (a, b) { return (b.date || 0) - (a.date || 0); }); }

  function createShell() {
    var host = byId('portfolio-history');
    if (!host || host.getAttribute('data-ph-ready')) return;
    host.setAttribute('data-ph-ready', '1');
    var shell = el('div', 'ph-shell');
    var head = el('div', 'ph-head');
    var titleWrap = el('div');
    titleWrap.appendChild(el('p', 'ph-kicker', 'HISTÓRICO PESSOAL'));
    var title = el('h2', '', 'EVOLUÇÃO DA CARTEIRA'); title.id = 'ph-title'; titleWrap.appendChild(title);
    var last = el('p', 'ph-last', 'Última gravação: —'); last.id = 'ph-last'; titleWrap.appendChild(last);
    head.appendChild(titleWrap);
    var toggle = el('button', 'ph-btn ph-secondary', 'Expandir'); toggle.type = 'button'; toggle.id = 'ph-toggle'; toggle.setAttribute('aria-expanded', 'false'); head.appendChild(toggle);
    shell.appendChild(head);
    var fixed = el('div', 'ph-warning', 'Apagar dados da conta remove também este histórico. Exporte o XLSX antes.');
    var status = el('div', 'ph-status'); status.id = 'ph-status'; status.setAttribute('aria-live', 'polite'); titleWrap.appendChild(status);
    var body = el('div', 'ph-body'); body.id = 'ph-body'; body.hidden = true;
    var toolbar = el('div', 'ph-toolbar');
    [['ph-save', 'Gravar histórico'], ['ph-move-add', '+ Movimentação'], ['ph-import', 'Importar XLSX'], ['ph-export', 'Exportar XLSX'], ['ph-sync', 'Sincronizar agora']].forEach(function (x) { var b = el('button', 'ph-btn', x[1]); b.type = 'button'; b.id = x[0]; toolbar.appendChild(b); });
    var input = el('input'); input.type = 'file'; input.accept = '.xlsx,.xls'; input.multiple = true; input.id = 'ph-file'; input.hidden = true; toolbar.appendChild(input);
    body.appendChild(toolbar);
    var cards = el('div', 'ph-cards'); cards.id = 'ph-cards'; body.appendChild(cards);
    var tabs = el('div', 'ph-tabs'); tabs.setAttribute('role', 'tablist');
    [['wealth', 'Patrimônio'], ['assets', 'Por ativo'], ['moves', 'Movimentações'], ['records', 'Registros'], ['graphs', 'Gráficos']].forEach(function (x) { var b = el('button', 'ph-tab', x[1]); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('data-ph-tab', x[0]); b.setAttribute('aria-selected', x[0] === ui.tab ? 'true' : 'false'); tabs.appendChild(b); });
    body.appendChild(tabs);
    var panel = el('div', 'ph-panel'); panel.id = 'ph-panel'; panel.setAttribute('role', 'tabpanel'); body.appendChild(panel);
    var note = el('p', 'ph-footnote', 'A exportação XLSX é para análise e NÃO é backup restaurável na V1. Use o importador apenas com arquivos próprios.'); body.appendChild(note);
    shell.appendChild(body); shell.appendChild(fixed); host.appendChild(shell);
    bind();
  }

  function bind() {
    byId('ph-toggle').addEventListener('click', togglePanel);
    byId('ph-save').addEventListener('click', saveSnapshot);
    byId('ph-move-add').addEventListener('click', addMovement);
    byId('ph-import').addEventListener('click', function () { byId('ph-file').click(); });
    byId('ph-file').addEventListener('change', importFiles);
    byId('ph-export').addEventListener('click', exportXlsx);
    byId('ph-sync').addEventListener('click', function () { setBusy(true); S.syncLots(true).then(load).catch(showError).then(function () { setBusy(false); }); });
    byId('ph-body').addEventListener('click', actionClick);
    byId('ph-body').addEventListener('keydown', function (ev) {
      if (!ev.target.hasAttribute('data-ph-tab') || (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight')) return;
      var tabs = Array.prototype.slice.call(document.querySelectorAll('[data-ph-tab]')), at = tabs.indexOf(ev.target);
      tabs[(at + (ev.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].focus();
    });
    S.setStatusHandler(function (s) { if (s.message) setStatus(s.message, s.kind); var badge = byId('ph-reconcile'); if (badge) badge.textContent = s.reconcileCount ? s.reconcileCount + ' a reconciliar' : ''; });
    S.setLargeRemovalConfirm(function (count) { return root.confirm(count + ' lotes desapareceram de uma vez. Confirmar exclusões cadastrais?'); });
  }
  function actionClick(ev) {
    var tab = ev.target.getAttribute('data-ph-tab');
    if (tab) { ui.tab = tab; render(); return; }
    var action = ev.target.getAttribute('data-ph-action'), id = ev.target.getAttribute('data-ph-id');
    if (!action) return;
    if (action === 'horizon') { ui.horizon = id; render(); }
    else if (action === 'granularity') { ui.granularity = id; renderWealth(); }
    else if (action === 'delete-move' && root.confirm('Excluir esta movimentação do histórico?')) mutate(function () { return S.softDelete('movements', id, 'user'); });
    else if (action === 'restore-move') mutate(function () { return S.restore('movements', id); });
    else if (action === 'delete-snapshot' && root.confirm('Excluir logicamente este registro?')) mutate(function () { return S.softDelete('snapshots', id, 'user'); });
    else if (action === 'restore-snapshot') mutate(function () { return S.restore('snapshots', id); });
    else if (action === 'edit-snapshot') editSnapshot(id);
    else if (action === 'revert-edit' && root.confirm('Reverter a edição deste registro?')) mutate(function () { return S.revertEdit(id); });
    else if (action === 'edit-move') editMovement(id);
    else if (action === 'toggle-counts') toggleCounts(id);
    else if (action === 'reset-counts') mutate(function () { return S.movementPatch(id, { metricsOverride: S.REMOVE }); });
    else if (action === 'confirm-flows') confirmFlows(id);
    else if (action === 'view-record') viewRecord(id);
  }
  function mutate(fn) { setBusy(true); fn().then(load).catch(showError).then(function () { setBusy(false); }); }
  function showError(err) { setStatus(err && err.message ? err.message : 'Operação não concluída.', 'error'); }

  function togglePanel() {
    ui.open = !ui.open;
    byId('ph-body').hidden = !ui.open;
    byId('ph-toggle').textContent = ui.open ? 'Recolher' : 'Expandir';
    byId('ph-toggle').setAttribute('aria-expanded', ui.open ? 'true' : 'false');
    if (ui.open && !ui.history) { setBusy(true); S.syncLots(true).catch(function () {}).then(load).catch(showError).then(function () { setBusy(false); }); }
  }
  function load() {
    return S.loadHistory().then(function (h) { ui.history = h; render(); return h; });
  }
  function render() {
    if (!ui.history) return;
    var snapshots = activeSnapshots(), last = snapshots[snapshots.length - 1];
    byId('ph-last').textContent = 'Última gravação: ' + (last ? dt(last.recordedAt) : '—');
    var tabs = document.querySelectorAll('[data-ph-tab]');
    for (var i = 0; i < tabs.length; i++) tabs[i].setAttribute('aria-selected', tabs[i].getAttribute('data-ph-tab') === ui.tab ? 'true' : 'false');
    renderCards(last);
    if (ui.tab === 'wealth') renderWealth();
    if (ui.tab === 'assets') renderAssets();
    if (ui.tab === 'moves') renderMoves();
    if (ui.tab === 'records') renderRecords();
    if (ui.tab === 'graphs') renderGraphs();
  }
  function renderCards(last) {
    var host = byId('ph-cards'); clear(host);
    var totals = last && (last.edit && last.edit.totals || last.totals) || {};
    var ms = movements(), realized = E.realizedSummary(ms, last && last.recordedAt);
    var external = 0;
    ms.forEach(function (m) { if (E.countsMovement(m) && last && m.date <= last.recordedAt) { if (m.type === 'aporte_externo') external += m.valueUsd; if (m.type === 'retirada_externa') external -= m.valueUsd; } });
    var snaps = activeSnapshots(), now = Date.now();
    var perf = E.periodPerformance(snaps, ms, ui.horizon, now);
    var flowsConfirmed = E.periodPerformance(snaps, ms, 'TUDO', now).confirmed;
    [['Patrimônio registrado', totals.current, money, 'ph-cyan'], ['Custo das posições' + (totals.costPartial ? ' (parcial)' : ''), totals.invested, money, 'ph-yellow'], ['Aportes líquidos externos', last ? external : null, money, '', last ? (flowsConfirmed ? 'Valor registrado' : 'Dados parciais · fluxos sem confirmação completa') : ''], ['P/L em aberto' + (totals.costPartial ? ' (parcial)' : ''), totals.profit, money, tone(totals.profit), pct(totals.profitability)], ['P/L realizado' + (realized.partial ? ' (parcial)' : ''), realized.value, money, tone(realized.value)]].forEach(function (c) {
      var card = el('article', 'ph-card'); card.appendChild(el('span', '', c[0])); card.appendChild(el('strong', c[3], c[2](c[1]))); if (c[4]) card.appendChild(el('small', '', c[4])); host.appendChild(card);
    });
    host.appendChild(periodCard(perf, snaps));
  }

  function periodCard(perf, snaps) {
    var card = el('article', 'ph-card ph-period-card');
    card.appendChild(el('span', '', 'Desempenho do período'));
    if (!perf.ok) {
      card.appendChild(el('strong', 'ph-muted', '—'));
      card.appendChild(el('small', '', 'Histórico insuficiente'));
      return card;
    }

    var start = snaps.find(function (s) { return s.recordedAt === perf.start; });
    var opening = start && (start.edit && start.edit.totals || start.totals);
    var gross = opening && opening.current > 0 ? perf.variation / opening.current * 100 : null;
    var adjusted = Number.isFinite(perf.returnPct);
    var value = adjusted ? perf.returnPct : gross == null ? perf.variation : gross;
    var display = adjusted || gross != null ? pct(value) : money(value);
    var arrow = value > 0 ? '↑ ' : value < 0 ? '↓ ' : '';
    card.title = interval(perf);
    card.appendChild(el('strong', tone(value), arrow + display));
    if (!adjusted && gross != null) card.appendChild(el('small', '', money(perf.variation)));
    card.appendChild(el('small', '', adjusted ? 'Retorno ajustado' : 'Variação patrimonial bruta'));
    if (!adjusted) {
      var note = !perf.confirmed ? 'Retorno ajustado: a confirmar' : 'Retorno ajustado: indisponível';
      card.appendChild(el('small', 'ph-period-pending', note));
    }
    return card;
  }

  function buttonGroup(items, active, action) {
    var wrap = el('div', 'ph-filter');
    items.forEach(function (x) { var b = el('button', x === active ? 'is-active' : '', { daily: 'Diário', weekly: 'Semanal', monthly: 'Mensal' }[x] || x); b.type = 'button'; b.setAttribute('aria-pressed', String(x === active)); b.setAttribute('data-ph-action', action); b.setAttribute('data-ph-id', x); wrap.appendChild(b); });
    return wrap;
  }
  function renderWealth() {
    var host = byId('ph-panel'), now = Date.now(), snaps = activeSnapshots(), moves = movements();
    clear(host);
    host.appendChild(buttonGroup(['1D', '7D', '30D', '90D', '1A', 'TUDO'], ui.horizon, 'horizon'));
    host.appendChild(buttonGroup(['daily', 'weekly', 'monthly'], ui.granularity, 'granularity'));
    var cards = el('div', 'ph-mini-grid');
    [['1D','Diário'], ['7D','Semanal'], ['30D','Mensal']].forEach(function (item) {
      var p = E.periodPerformance(snaps, moves, item[0], now), card = el('article', 'ph-card');
      card.appendChild(el('span', '', item[1]));
      card.appendChild(el('strong', tone(p.returnPct == null ? p.variation : p.returnPct), p.returnPct == null ? money(p.variation) : pct(p.returnPct)));
      card.appendChild(el('small', '', p.returnPct != null ? 'Retorno ajustado' : p.ok ? 'Variação bruta · sem retorno ajustado' : 'Histórico insuficiente'));
      if (p.ok) {
        if (item[0] === '30D') {
          var start = snaps.find(function (s) { return s.recordedAt === p.start; });
          var opening = start && (start.edit && start.edit.totals || start.totals);
          var gross = opening && opening.current > 0 ? p.variation / opening.current * 100 : null;
          card.appendChild(el('small', tone(gross), 'Variação percentual bruta · ' + pct(gross)));
        }
        card.appendChild(el('small', '', interval(p)));
      }
      cards.appendChild(card);
    });
    host.appendChild(cards);
    var capital = null, confirmed = true;
    var rows = snaps.filter(function (s) { return s.recordedAt <= now; }).map(function (s, i, all) {
      var totals = s.edit && s.edit.totals || s.totals || {};
      if (!i) capital = totals.current;
      else {
        var prev = all[i - 1], perf = E.periodPerformance([prev, s], moves, 'TUDO', now);
        confirmed = confirmed && perf.confirmed;
        if (perf.confirmed && capital != null) capital += perf.netFlows;
      }
      return { snapshot: s, date: s.recordedAt, values: [totals.current, totals.invested, capital] };
    });
    var visible = E.bucketSnapshots(snaps.filter(function (s) {
      return s.recordedAt <= now && (ui.horizon === 'TUDO' || s.recordedAt >= now - E.HORIZONS[ui.horizon]);
    }), ui.granularity);
    var ids = new Set(visible.map(function (s) { return s.id; }));
    var details = el('details', 'ph-details'); details.appendChild(el('summary', '', 'Desempenho detalhado')); details.appendChild(performanceTable());
    host.appendChild(chart(rows.filter(function (r) { return ids.has(r.snapshot.id); }), [
      ['Patrimônio', 'ph-cyan'], ['Custo', 'ph-yellow'], [confirmed ? 'Capital + aportes líquidos' : 'Capital · fluxos sem confirmação completa', 'ph-positive', !confirmed]
    ], money, 'Patrimônio', { daily: 2, weekly: 14, monthly: 62 }[ui.granularity] * E.DAY));
    var reference = E.periodPerformance(snaps, moves, ui.horizon, now);
    var grouping = { daily: 'diário', weekly: 'semanal', monthly: 'mensal' }[ui.granularity];
    host.appendChild(el('p', 'ph-footnote', 'Gráfico com agrupamento ' + grouping + ' · intervalo das métricas (' + ui.horizon + ') ' + (reference.ok ? interval(reference) : 'indisponível')));
    host.appendChild(details);
  }

  function svgNode(tag, attrs, label) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (label != null) node.textContent = label;
    return node;
  }

  function chart(rows, series, format, caption, gap, compact) {
    var wrap = el('div', 'ph-chart-wrap'), legend = el('div', 'ph-chart-legend'), plot = el('div', 'ph-plot');
    if (rows.length < 2) { wrap.appendChild(el('p', 'ph-empty', 'Histórico insuficiente para este gráfico.')); return wrap; }
    var tip = el('p', 'ph-chart-tip', 'Selecione um marcador para consultar o registro.');
    tip.setAttribute('aria-live', 'polite');
    wrap.appendChild(legend); wrap.appendChild(plot); wrap.appendChild(tip);

    function draw() {
      clear(plot); clear(legend);
      var active = series.map(function (s, i) {
        var key = caption + i;
        var enabled = key in seriesVisible ? seriesVisible[key] : !s[2];
        var b = el('button', s[1], s[0]); b.type = 'button'; b.setAttribute('aria-pressed', String(enabled));
        b.addEventListener('click', function () { seriesVisible[key] = !enabled; draw(); legend.children[i].focus(); });
        legend.appendChild(b); return enabled;
      });
      var vals = [];
      rows.forEach(function (r) { r.values.forEach(function (v, i) { if (active[i] && Number.isFinite(v)) vals.push(v); }); });
      if (!vals.length) { plot.appendChild(el('p', 'ph-empty', 'Selecione uma série com dados.')); return; }
      var min = vals.reduce(function (a,b) { return Math.min(a,b); }), max = vals.reduce(function (a,b) { return Math.max(a,b); });
      var margin = (max - min || Math.abs(max) || 1) * .06;
      var targetStep = (max - min + 2 * margin) / 5;
      var magnitude = Math.pow(10, Math.floor(Math.log10(targetStep)));
      var step = [1, 2, 2.5, 5, 10].find(function (size) { return size * magnitude >= targetStep; }) * magnitude;
      min = Math.floor((min - margin) / step) * step;
      max = Math.ceil((max + margin) / step) * step;
      var left = compact ? 35 : 22, right = compact ? 525 : 858;
      var top = compact ? 16 : 40, bottom = compact ? 93 : 243;
      var first = rows[0].date, last = rows[rows.length - 1].date;
      function x(ms) { return left + (right - left) * (ms - first) / (last - first || 1); }
      function y(v) { return bottom - (bottom - top) * (v - min) / (max - min); }
      var svg = svgNode('svg', { viewBox: compact ? '0 0 560 117' : '0 0 880 280', role: 'group', 'aria-label': caption });
      var gradientId = compact ? 'ph-position-gradient' : caption === 'Patrimônio' ? 'ph-wealth-gradient' : '';
      if (gradientId) {
        var g = svgNode('linearGradient', { id: gradientId, gradientUnits: 'userSpaceOnUse', x1: 0, x2: 0, y1: top, y2: bottom });
        g.appendChild(svgNode('stop', { offset: '0%', 'stop-color': '#22d3ee', 'stop-opacity': '.20' }));
        g.appendChild(svgNode('stop', { offset: '100%', 'stop-color': '#22d3ee', 'stop-opacity': '0' }));
        var defs = svgNode('defs', {}); defs.appendChild(g); svg.appendChild(defs);
      }
      for (var tick = 0; tick <= Math.round((max - min) / step); tick++) {
        var value = min + step * tick, py = y(value);
        if (Math.abs(value) < step * 1e-8) value = 0;
        var digits = compact ? Math.max(2, Math.min(8, Math.ceil(-Math.log10(step)))) : 0;
        var axisLabel = compact ? value.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : format === money && Math.abs(value) >= 1000
          ? 'US$ ' + number(value / (Math.abs(value) >= 1000000 ? 1000000 : 1000), 2) + (Math.abs(value) >= 1000000 ? 'M' : 'k') : format(value);
        svg.appendChild(svgNode('line', { x1: left, x2: right, y1: py, y2: py, class: 'ph-gridline' }));
        svg.appendChild(svgNode('text', { x: left + 4, y: py - 4, class: compact ? 'ph-axis-label ph-position-y-label' : 'ph-axis-label' }, axisLabel));
      }
      for (var t = 0; t <= 4; t++) {
        var ms = first + (last - first) * t / 4;
        var date = new Date(ms).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: '2-digit' });
        svg.appendChild(svgNode('text', { x: x(ms), y: compact ? 110 : 269, 'text-anchor': 'middle' }, date));
      }
      series.forEach(function (s, i) {
        if (!active[i]) return;
        rows.forEach(function (r, k) {
          var v = r.values[i], prev = rows[k - 1], pv = prev && prev.values[i];
          if (!Number.isFinite(v) || !Number.isFinite(pv)) return;
          var dashed = r.date - prev.date > gap;
          if (gradientId && i === 0 && !dashed) svg.appendChild(svgNode('polygon', { points: [x(prev.date)+','+bottom, x(prev.date)+','+y(pv), x(r.date)+','+y(v), x(r.date)+','+bottom].join(' '), fill: 'url(#' + gradientId + ')' }));
          svg.appendChild(svgNode('line', { x1: x(prev.date), x2: x(r.date), y1: y(pv), y2: y(v), class: 'ph-series ' + s[1], 'stroke-dasharray': dashed || s[2] ? '6 5' : 'none' }));
        });
      });
      rows.forEach(function (r) {
        var description = dt(r.date) + ' · ' + series.map(function (s, i) { return s[0] + ': ' + format(r.values[i]); }).join(' · ');
        r.values.forEach(function (v, i) {
          if (!active[i] || !Number.isFinite(v)) return;
          var mark = svgNode('circle', { cx: x(r.date), cy: y(v), r: 4, class: 'ph-marker ' + series[i][1], tabindex: 0, 'aria-label': description });
          mark.appendChild(svgNode('title', {}, description));
          ['focus', 'pointerenter', 'click'].forEach(function (event) { mark.addEventListener(event, function () { tip.textContent = description; }); });
          svg.appendChild(mark);
        });
      });
      if (active[0] && !compact) [rows[0], rows[rows.length - 1]].forEach(function (r, i) {
        if (!Number.isFinite(r.values[0])) return;
        var px = x(r.date);
        svg.appendChild(svgNode('text', { x: px, y: y(r.values[0]) - 15, 'text-anchor': i ? 'end' : 'start', class: 'ph-chart-end ' + series[0][1] }, (i ? 'Final · ' : 'Inicial · ') + format(r.values[0])));
      });
      plot.appendChild(svg);
    }
    draw(); return wrap;
  }
  function table(headers, rows, numeric) {
    numeric = numeric || [];
    var wrap = el('div', 'ph-table-wrap'), t = el('table', 'ph-table'), th = el('thead'), tr = el('tr');
    headers.forEach(function (h, i) { tr.appendChild(el('th', numeric.indexOf(i) >= 0 ? 'ph-num' : '', h)); }); th.appendChild(tr); t.appendChild(th);
    var tb = el('tbody'); rows.forEach(function (cells) { var r = el('tr'); cells.forEach(function (c, i) { var d = el('td', numeric.indexOf(i) >= 0 ? 'ph-num' : ''); d.setAttribute('data-ph-label', headers[i]); if (c && c.nodeType) d.appendChild(c); else d.textContent = c == null ? '—' : String(c); r.appendChild(d); }); tb.appendChild(r); }); t.appendChild(tb); wrap.appendChild(t); return wrap;
  }
  function performanceTable() {
    var rows = E.performanceTable(activeSnapshots(), movements(), Date.now()).map(function (p) {
      if (!p.ok) return [p.period, '—', '—', '—', '—', '— (' + p.reason + ')'];
      return [p.period, dt(p.start) + ' → ' + dt(p.end), money(p.variation), money(p.netFlows), money(p.result), pct(p.returnPct)];
    });
    var wrap = el('div'); wrap.appendChild(el('h3', '', 'Desempenho por período')); wrap.appendChild(table(['Período', 'Início → Fim', 'Variação USD', 'Aportes líquidos', 'Resultado financeiro', 'Retorno*'], rows)); wrap.appendChild(el('p', 'ph-footnote', '* Retorno ajustado por aportes (Modified Dietz, estimativa), apenas com fluxos confirmados.')); return wrap;
  }

  function renderAssets() {
    var host = byId('ph-panel'), snaps = activeSnapshots(), history = ui.history, request = ++assetRequest;
    clear(host);
    if (snaps.length < 2) { host.appendChild(el('p', 'ph-empty', 'Grave ao menos 2 registros para comparar ativos.')); return; }
    var options = snaps.map(function (s) { return [s.id, minute(s.recordedAt)]; });
    var range = E.selectHorizon(snaps, ui.horizon, Date.now());
    var start = snaps.find(function (s) { return s.id === assetFilters.start; }) || (range.ok ? range.start : snaps[0]);
    var end = snaps.find(function (s) { return s.id === assetFilters.end; }) || snaps[snaps.length - 1];
    var bar = el('div', 'ph-controls'); host.appendChild(bar);
    function filter(label, items, value, key) {
      bar.appendChild(picker(label, items, value, function (v) { assetFilters[key] = v; renderAssets(); }));
    }
    filter('Registro inicial', options, start.id, 'start');
    filter('Registro final', options, end.id, 'end');
    var scope = assetFilters.scope || 'changed';
    filter('Exibir', [['all','Todos'], ['changed','Somente movimentados']], scope, 'scope');
    filter('Ordenar', [['changed','Alterações primeiro'], ['acc','Acumulação'], ['avg','Variação do preço médio']], assetFilters.sort || 'changed', 'sort');
    if (start.recordedAt >= end.recordedAt) { host.appendChild(el('p', 'ph-empty', 'Escolha um registro inicial anterior ao final.')); return; }
    var selected = snaps.filter(function (s) { return s.recordedAt >= start.recordedAt && s.recordedAt <= end.recordedAt; });
    var compositions = ui.assets;
    function composition(s) {
      if (!compositions[s.id]) compositions[s.id] = S.loadSnapshotAssets(s.id).catch(function (e) { delete compositions[s.id]; throw e; });
      return compositions[s.id].then(function (assets) {
        return { recordedAt: s.recordedAt, assets: Object.keys(assets).map(function (key) {
          return Object.assign({}, assets[key], s.edit && s.edit.assets && s.edit.assets[key]);
        }) };
      });
    }
    Promise.all(selected.map(composition)).then(function (sets) {
      if (request !== assetRequest || history !== ui.history || ui.tab !== 'assets') return;
      var all = new Set();
      sets.forEach(function (s) { s.assets.forEach(function (a) { all.add(a.ticker); }); });
      var choices = [['','Todos os ativos']].concat(Array.from(all).sort().map(function (t) { return [t,t]; }));
      var ticker = all.has(assetFilters.ticker) ? assetFilters.ticker : '';
      bar.insertBefore(picker('Ativo', choices, ticker, function (v) { assetFilters.ticker = v; renderAssets(); }), bar.firstChild);
      var a = sets[0], b = sets[sets.length - 1];
      var rows = E.accumulationTable(a, b, movements());
      function changed(r) { return r.previousQuantity !== r.currentQuantity || r.previousAveragePrice !== r.currentAveragePrice; }
      if (ticker) {
        var row = rows.find(function (r) { return r.ticker === ticker; });
        if (row) {
          var cards = el('div','ph-mini-grid');
          [['Quantidade anterior',number(row.previousQuantity)], ['Quantidade atual',number(row.currentQuantity)], ['Acumulação',pct(row.accumulationPct),tone(row.accumulationPct)], ['PM anterior',money(row.isNew ? null : row.previousAveragePrice)], ['PM atual',money(row.currentAveragePrice)], ['Variação do PM',pct(row.averagePriceChangePct),tone(row.averagePriceChangePct,true)]].forEach(function (c) {
            var card = el('article','ph-card'); card.appendChild(el('span','',c[0])); card.appendChild(el('strong',c[2],c[1])); cards.appendChild(card);
          });
          host.appendChild(cards);
        }
        var positions = sets.map(function (s) { return { date:s.recordedAt, asset:s.assets.find(function (item) { return item.ticker === ticker; }) }; });
        host.appendChild(el('h3','','Quantidade acumulada'));
        host.appendChild(chart(positions.map(function (p) { return { date:p.date, values:[p.asset ? p.asset.quantity : 0] }; }), [['Quantidade','ph-positive']], number, 'Quantidade', 2 * E.DAY));
        host.appendChild(el('h3','','Preço médio × cotação'));
        host.appendChild(chart(positions.map(function (p) { return { date:p.date, values:p.asset ? [p.asset.averagePrice,p.asset.currentPrice] : [null,null] }; }), [['Preço médio','ph-yellow'],['Cotação','ph-cyan']], money, 'Preço médio e cotação', 2 * E.DAY));
        rows = rows.filter(function (r) { return r.ticker === ticker; });
      } else if (scope === 'changed') rows = rows.filter(function (r) { return changed(r) || r.bought || r.sold; });
      rows.sort(function (x,y) {
        var key = { acc:'accumulationPct', avg:'averagePriceChangePct' }[assetFilters.sort];
        return (key ? (y[key] == null ? -Infinity : y[key]) - (x[key] == null ? -Infinity : x[key]) : Number(changed(y)) - Number(changed(x))) || x.ticker.localeCompare(y.ticker);
      });
      host.appendChild(table(['Ativo','Qtd anterior','Qtd atual','Acumulação','PM anterior','PM atual','Var. PM','Comprada','Vendida'], rows.map(function (r) {
        return [r.ticker + (r.isNew ? ' · novo' : '') + (r.closed ? ' · encerrado' : ''), number(r.previousQuantity), number(r.currentQuantity), el('span',tone(r.accumulationPct),pct(r.accumulationPct)), money(r.isNew ? null : r.previousAveragePrice), money(r.currentAveragePrice), el('span',tone(r.averagePriceChangePct,true),pct(r.averagePriceChangePct)), number(r.bought), number(r.sold)];
      }), [1,2,3,4,5,6,7,8]));
      host.appendChild(el('p','ph-footnote','PM = preço médio de aquisição. A rentabilidade depende também da cotação e das operações.'));
    }).catch(function (err) { if (history === ui.history && request === assetRequest) showError(err); });
  }

  function graphCard(grid, title, full) {
    var card = el('section', 'ph-graph-card' + (full ? ' ph-graph-full' : ''));
    card.appendChild(el('h3', '', title)); grid.appendChild(card); return card;
  }

  function graphEmpty(card) {
    card.appendChild(el('p', 'ph-empty', 'Dados insuficientes neste intervalo.'));
  }

  function graphStats(card, values) {
    var list = el('dl', 'ph-graph-stats');
    values.forEach(function (v) {
      var item = el('div');
      item.appendChild(el('dt', '', v[0]));
      item.appendChild(el('dd', v[2], v[1]));
      list.appendChild(item);
    });
    card.appendChild(list);
  }

  function graphHero(card, value, change, color, context) {
    var hero = el('div', 'ph-graph-hero');
    hero.appendChild(el('strong', color, value));
    hero.appendChild(el('span', 'ph-graph-change ' + color, change));
    hero.appendChild(el('small', '', context));
    card.appendChild(hero);
  }

  function effectiveGraphMoves() {
    var all = movements(), fields = ['type', 'ticker', 'date', 'valueUsd', 'quantity', 'price'];
    var edits = new Map();
    all.slice().reverse().forEach(function (m) {
      if (m.type !== 'correcao' || m.deletedAt || !m.targetKey || !m.patch || typeof m.patch !== 'object') return;
      var patch = edits.get(m.targetKey) || {};
      fields.forEach(function (key) {
        if (Object.prototype.hasOwnProperty.call(m.patch, key)) patch[key] = m.patch[key];
      });
      edits.set(m.targetKey, patch);
    });
    return all.filter(function (m) {
      return m.type !== 'correcao' && !m.deletedAt && !m.initialMigration && E.countsMovement(m);
    }).map(function (m) { return Object.assign({}, m, edits.get(m.id)); });
  }

  function graphPositions(s) {
    if (!ui.assets[s.id]) {
      var cache = ui.assets;
      cache[s.id] = S.loadSnapshotAssets(s.id).catch(function (err) { delete cache[s.id]; throw err; });
    }
    return Promise.resolve(ui.assets[s.id]).then(function (assets) {
      return { recordedAt: s.recordedAt, assets: Object.keys(assets).map(function (key) {
        return Object.assign({}, assets[key], s.edit && s.edit.assets && s.edit.assets[key]);
      }) };
    });
  }

  function renderGraphs() {
    var host = byId('ph-panel'), history = ui.history, request = ++graphRequest;
    var filters = graphFilters, period = filters.period || 'TUDO', now = Date.now();
    var snaps = activeSnapshots().filter(function (s) {
      return s.recordedAt <= now && (period === 'TUDO' || s.recordedAt >= now - E.HORIZONS[period]);
    });
    clear(host);
    var choices = el('div', 'ph-filter');
    ['7D','30D','90D','1A','TUDO'].forEach(function (p) {
      var b = el('button', p === period ? 'is-active' : '', p);
      b.type = 'button'; b.setAttribute('aria-pressed', String(p === period));
      b.addEventListener('click', function () { filters.period = p; renderGraphs(); });
      choices.appendChild(b);
    });
    host.appendChild(choices);
    if (!snaps.length) { graphEmpty(host); return; }
    var start = snaps[0].recordedAt, end = snaps[snaps.length - 1].recordedAt;
    host.appendChild(el('p', 'ph-footnote', 'Intervalo dos registros · ' + minute(start) + ' → ' + minute(end)));
    var grid = el('div', 'ph-graph-grid'); host.appendChild(grid);
    var accumulation = graphCard(grid, 'Acumulação por ativo');
    var averages = graphCard(grid, 'Variação do preço médio');
    var position = graphCard(grid, 'Evolução da posição individual');
    var volume = graphCard(grid, 'Volume de compras e vendas');
    var profit = graphCard(grid, 'Evolução do lucro e prejuízo', true);
    var moves = effectiveGraphMoves().filter(function (m) { return m.date > start && m.date <= end; });
    renderGraphProfit(profit, snaps);
    renderGraphVolume(volume, moves, filters);
    var loading = el('p', 'ph-footnote', 'Carregando posições históricas…'); position.appendChild(loading);
    var historical = activeSnapshots().filter(function (s) { return s.recordedAt <= now; });
    Promise.all(historical.map(graphPositions)).then(function (all) {
      if (request !== graphRequest || history !== ui.history || ui.tab !== 'graphs') return;
      loading.remove();
      var selected = all.filter(function (s) { return s.recordedAt >= start && s.recordedAt <= end; });
      var rows = E.accumulationTable(selected[0], selected[selected.length - 1], moves);
      if (selected.length > 1) {
        renderGraphAccumulation(accumulation, rows);
        renderGraphAverages(averages, rows);
      } else { graphEmpty(accumulation); graphEmpty(averages); }
      var tickers = Array.from(new Set(all.flatMap(function (s) { return s.assets.map(function (a) { return a.ticker; }); }))).sort();
      if (!tickers.length) { graphEmpty(position); return; }
      var ticker = tickers.indexOf(filters.ticker) >= 0 ? filters.ticker : tickers.indexOf('BTC') >= 0 ? 'BTC' : tickers[0];
      position.appendChild(picker('Ativo', tickers.map(function (t) { return [t,t]; }), ticker, function (v) {
        filters.ticker = v; renderGraphs();
      }));
      renderGraphPosition(position, selected, ticker, rows);
    }).catch(function () {
      if (request === graphRequest && ui.history === history && ui.tab === 'graphs') loading.textContent = 'Não foi possível carregar as posições históricas.';
    });
  }

  function graphRow(card, ticker, label, cls, detail) {
    var row = el('div', 'ph-graph-row'), head = el('div', 'ph-graph-row-head');
    row.tabIndex = 0; row.setAttribute('aria-label', detail);
    head.appendChild(el('strong', '', ticker)); head.appendChild(el('span', cls, label));
    row.appendChild(head); row.appendChild(el('span', 'ph-graph-row-tip', detail));
    card.appendChild(row); return row;
  }

  function renderGraphAccumulation(card, rows) {
    var changed = rows.filter(function (r) { return r.previousQuantity !== r.currentQuantity; });
    var comparable = changed.filter(function (r) { return r.accumulationPct != null; }).sort(function (a,b) {
      return Math.abs(b.accumulationPct) - Math.abs(a.accumulationPct);
    });
    var limit = comparable.reduce(function (max,r) { return Math.max(max, Math.abs(r.accumulationPct)); }, 1);
    if (!changed.length) { graphEmpty(card); return; }
    if (comparable.length) card.appendChild(el('p', 'ph-footnote', 'Redução ← 0% → Aumento'));
    comparable.forEach(function (r) {
      var detail = r.ticker + ' · Inicial ' + number(r.previousQuantity) + ' · Final ' + number(r.currentQuantity) + ' · Diferença ' + number(r.currentQuantity - r.previousQuantity);
      var row = graphRow(card, r.ticker, pct(r.accumulationPct), tone(r.accumulationPct), detail);
      var track = el('div', 'ph-diverging'), bar = el('span', r.accumulationPct > 0 ? 'ph-bar-gain' : 'ph-bar-loss');
      var width = 50 * Math.abs(r.accumulationPct) / limit;
      bar.style.width = width + '%'; bar.style.left = (r.accumulationPct > 0 ? 50 : 50 - width) + '%';
      track.appendChild(bar); row.appendChild(track);
    });
    changed.filter(function (r) { return r.isNew; }).forEach(function (r) {
      graphRow(card, r.ticker, 'NOVO', 'ph-cyan', r.ticker + ' · Inicial 0 · Final ' + number(r.currentQuantity) + ' · Diferença ' + number(r.currentQuantity));
    });
  }

  function renderGraphAverages(card, rows) {
    var changed = rows.filter(function (r) { return r.previousAveragePrice !== r.currentAveragePrice; });
    if (!changed.length) { graphEmpty(card); return; }
    changed.forEach(function (r) {
      var initial = r.previousAveragePrice > 0 ? r.previousAveragePrice : null;
      var final = r.closed || r.currentAveragePrice > 0 ? r.currentAveragePrice : null;
      var delta = initial != null && final != null ? r.averagePriceChangePct : null;
      var comparison = money(initial) + ' → ' + money(final);
      var row = graphRow(card, r.ticker, pct(delta), tone(delta, true), r.ticker + ' · ' + comparison + ' · ' + pct(delta));
      row.firstChild.insertBefore(el('span', 'ph-graph-comparison', comparison), row.firstChild.lastChild);
      var max = Math.max(initial || 0, final || 0);
      if (!max) return;
      var track = el('div','ph-average-track'), bar = el('span','ph-bar-current');
      if (final != null) { bar.style.width = (100 * final / max) + '%'; track.appendChild(bar); }
      if (initial != null) {
        var marker = el('i', 'ph-average-marker');
        marker.style.left = (100 * initial / max) + '%'; track.appendChild(marker);
      }
      row.appendChild(track);
    });
  }

  function renderGraphPosition(card, sets, ticker, rows) {
    var row = rows.find(function (r) { return r.ticker === ticker; });
    if (row) {
      graphHero(card, number(row.currentQuantity) + ' ' + ticker, pct(row.accumulationPct), tone(row.accumulationPct), 'Quantidade acumulada');
      graphStats(card, [
      ['Quantidade inicial', number(row.previousQuantity)],
      ['PM inicial', money(row.isNew || row.previousAveragePrice <= 0 ? null : row.previousAveragePrice)],
      ['PM final', money(row.closed || row.currentAveragePrice > 0 ? row.currentAveragePrice : null)],
      ['Variação do PM', pct(row.currentAveragePrice <= 0 && !row.closed ? null : row.averagePriceChangePct), tone(row.averagePriceChangePct,true)]
      ]);
    }
    var points = sets.map(function (s) {
      var a = s.assets.find(function (p) { return p.ticker === ticker; });
      return { date: s.recordedAt, values: [a ? a.quantity : null] };
    });
    if (!points.some(function (p) { return Number.isFinite(p.values[0]); })) { graphEmpty(card); return; }
    if (points.length === 1) { graphEmpty(card); return; }
    card.appendChild(chart(points, [['Quantidade · ' + ticker, 'ph-cyan']], number, 'Quantidade de ' + ticker, 2 * E.DAY, true));
  }

  function renderGraphVolume(card, moves, filters) {
    var trades = moves.filter(function (m) {
      return (m.type === 'compra' || m.type === 'venda') && Number.isFinite(m.date) && Number.isFinite(m.valueUsd) && m.valueUsd >= 0;
    });
    var granularity = filters.volumeBucket || 'daily';
    var tickers = Array.from(new Set(trades.map(function (m) { return m.ticker; }).filter(Boolean))).sort();
    var ticker = tickers.indexOf(filters.volumeTicker) >= 0 ? filters.volumeTicker : '';
    var controls = el('div','ph-controls');
    controls.appendChild(picker('Agrupamento', [['daily','Diário'],['weekly','Semanal'],['monthly','Mensal']], granularity, function (v) { filters.volumeBucket = v; renderGraphs(); }));
    controls.appendChild(picker('Ativo', [['','Todos os ativos']].concat(tickers.map(function (t) { return [t,t]; })), ticker, function (v) { filters.volumeTicker = v; renderGraphs(); }));
    card.appendChild(controls);
    var groups = new Map(), bought = 0, sold = 0, count = 0;
    trades.slice().sort(function (a,b) { return a.date - b.date; }).forEach(function (m) {
      if (ticker && m.ticker !== ticker) return;
      var key = E.bucketKey(m.date, granularity);
      var group = groups.get(key) || { label: key, values: [0,0] };
      var purchase = m.type === 'compra';
      group.values[purchase ? 0 : 1] += m.valueUsd; groups.set(key, group);
      if (purchase) bought += m.valueUsd; else sold += m.valueUsd;
      count++;
    });
    if (!count) { graphEmpty(card); return; }
    graphStats(card, [['Comprado',money(bought),'ph-positive'],['Vendido',money(sold),'ph-negative'],['Saldo líquido',money(bought - sold),tone(bought - sold)],['Operações',number(count,0)]]);
    if (bought + sold > 0) {
      var share = el('div', 'ph-volume-share');
      share.setAttribute('role', 'img');
      share.setAttribute('aria-label', 'Proporção financeira: compras ' + money(bought) + ', vendas ' + money(sold));
      [[bought, 'ph-bar-gain'], [sold, 'ph-bar-loss']].forEach(function (item) {
        var segment = el('span', item[1]);
        segment.style.width = (100 * item[0] / (bought + sold)) + '%'; share.appendChild(segment);
      });
      card.appendChild(share);
    }
    var legend = el('p','ph-footnote');
    legend.appendChild(el('span','ph-positive','● Compras'));
    legend.appendChild(document.createTextNode(' · '));
    legend.appendChild(el('span','ph-negative','● Vendas'));
    card.appendChild(legend);
    plotGraphBars(card, Array.from(groups.values()), false);
  }

  function renderGraphProfit(card, snaps) {
    var rows = snaps.map(function (s) {
      var t = s.edit && s.edit.totals || s.totals || {};
      return {
        date: s.recordedAt, label: E.dateKey(s.recordedAt), values: [t.profit], totals: t,
        detail: minute(s.recordedAt) + ' · Patrimônio ' + money(t.current) + ' · Custo ' + money(t.invested) +
          ' · P/L ' + money(t.profit) + ' · Rentabilidade em aberto ' + pct(t.profitability) + (t.costPartial ? ' · Custo parcial' : '')
      };
    }).filter(function (r) { return Number.isFinite(r.values[0]); });
    if (!rows.length) { graphEmpty(card); return; }
    var latest = rows[rows.length - 1], t = latest.totals;
    graphHero(card, money(t.profit), pct(t.profitability), tone(t.profit), 'Último P/L em aberto' + (t.costPartial ? ' · parcial' : '') + ' · ' + minute(latest.date));
    plotGraphBars(card, rows, true);
  }

  function plotGraphBars(card, rows, signed) {
    var width = signed ? Math.max(320, card.clientWidth - 14) : Math.max(320, card.clientWidth - 14, 78 + rows.length * 52);
    var left = signed ? width * .07 : 64, right = signed ? width * .97 : width - 14;
    var max = 0, min = 0, top = 12, bottom = 112;
    rows.forEach(function (r) { r.values.forEach(function (v) { max = Math.max(max,v); min = Math.min(min,v); }); });
    var approx = (max - min || 1) / 4;
    var magnitude = Math.pow(10, Math.floor(Math.log10(approx)));
    var step = magnitude * [1,2,2.5,5,10].find(function (n) { return n * magnitude >= approx; });
    min = Math.floor(min / step) * step; max = Math.ceil(max / step) * step || (min === 0 ? step : 0);
    function y(v) { return bottom - (bottom - top) * (v - min) / (max - min); }
    var svg = svgNode('svg', { viewBox: '0 0 ' + width + ' 137', role: 'group', 'aria-label': signed ? 'P/L em aberto em USD' : 'Compras e vendas em USD' });
    for (var tick = 0; tick <= Math.round((max - min) / step); tick++) {
      var value = min + tick * step, py = y(value);
      svg.appendChild(svgNode('line', { x1:left,x2:right,y1:py,y2:py,class:Math.abs(value) < step * 1e-8 ? 'ph-graph-zero' : 'ph-gridline' }));
      svg.appendChild(svgNode('text', { x:signed ? left + 3 : left - 5,y:py + (signed ? -2 : 4),'text-anchor':signed ? 'start' : 'end' }, Math.abs(value) >= 1000 ? 'US$ ' + number(value / 1000, 1) + 'k' : money(value)));
    }
    var area = (right - left) / rows.length, zero = y(0);
    var span = signed && rows[rows.length - 1].date - rows[0].date;
    var previousLabel = -Infinity;
    var tip = el('p','ph-chart-tip',signed ? 'Selecione um marcador para ver o registro.' : 'Selecione uma barra para ver os valores.'); tip.setAttribute('aria-live','polite');
    function x(r,i) {
      return span ? left + 14 + (r.date - rows[0].date) / span * (right - left - 28) : left + (i + .5) * area;
    }
    if (signed) {
      var defs = svgNode('defs', {});
      [['gain', '#34d399', top], ['loss', '#f87171', bottom]].forEach(function (item) {
        var gradient = svgNode('linearGradient', { id:'ph-pl-' + item[0], gradientUnits:'userSpaceOnUse', x1:0, x2:0, y1:zero, y2:item[2] });
        gradient.appendChild(svgNode('stop', { offset:'0%', 'stop-color':item[1], 'stop-opacity':'.04' }));
        gradient.appendChild(svgNode('stop', { offset:'100%', 'stop-color':item[1], 'stop-opacity':'.36' }));
        defs.appendChild(gradient);
      });
      svg.appendChild(defs);
      function segment(x0,v0,x1,v1,gap) {
        var color = v0 < 0 || v1 < 0 ? 'loss' : 'gain';
        if (!gap) svg.appendChild(svgNode('polygon', {
          points:[x0+','+zero,x0+','+y(v0),x1+','+y(v1),x1+','+zero].join(' '), fill:'url(#ph-pl-' + color + ')'
        }));
        svg.appendChild(svgNode('line', {
          x1:x0,y1:y(v0),x2:x1,y2:y(v1),class:'ph-series ' + (color === 'gain' ? 'ph-positive' : 'ph-negative'),
          'stroke-dasharray':gap ? '5 4' : 'none'
        }));
      }
      rows.forEach(function (r,i) {
        if (!i) return;
        var prev = rows[i-1], a = prev.values[0], b = r.values[0], x0 = x(prev,i-1), x1 = x(r,i);
        var gap = r.date - prev.date > 2 * E.DAY;
        if ((a < 0 && b > 0) || (a > 0 && b < 0)) {
          var crossing = x0 + (x1 - x0) * a / (a - b);
          segment(x0,a,crossing,0,gap); segment(crossing,0,x1,b,gap);
        } else segment(x0,a,x1,b,gap);
      });
    }
    rows.forEach(function (r,i) {
      var cx = x(r,i);
      var detail = r.detail || r.label + ' · Compras ' + money(r.values[0]) + ' · Vendas ' + money(r.values[1]);
      r.values.forEach(function (v,j) {
        var bar = Math.max(.5, Math.min(24, area * .34));
        var mark = signed ? svgNode('circle', {
          cx:cx,cy:y(v),r:i === rows.length - 1 ? 5 : 3.5,
          class:'ph-marker ' + tone(v), tabindex:0, 'aria-label':detail
        }) : svgNode('rect', {
          x: cx + (j === 0 ? -bar : 0), y: Math.min(y(v),zero),
          width: bar, height: Math.max(1, Math.abs(y(v)-zero)), rx: Math.min(2,bar/3),
          class: j === 0 ? 'ph-bar-gain' : 'ph-bar-loss',
          tabindex: 0, 'aria-label': detail
        });
        mark.appendChild(svgNode('title', {}, detail));
        ['focus','pointerenter','click'].forEach(function (event) { mark.addEventListener(event, function () { tip.textContent = detail; }); });
        svg.appendChild(mark);
      });
      if (!signed || i === rows.length - 1 || cx - previousLabel >= 75 && (span ? right - 14 - cx : area * (rows.length - 1 - i)) >= 75) {
        var label = /^\d{4}-\d{2}-\d{2}$/.test(r.label) ? r.label.slice(5).split('-').reverse().join('/') : r.label.replace(/^(\d{4})-(W?\d{2})$/, '$2/$1');
        svg.appendChild(svgNode('text', { x:cx,y:129,'text-anchor':'middle' }, label));
        previousLabel = cx;
      }
    });
    var plot = el('div', signed ? 'ph-graph-bars' : 'ph-graph-bars ph-volume-scroll');
    if (!signed) {
      plot.tabIndex = 0; plot.setAttribute('role', 'region'); plot.setAttribute('aria-label', 'Agrupamentos do volume de compras e vendas');
      svg.style.width = width + 'px';
    }
    plot.appendChild(svg); card.appendChild(plot); card.appendChild(tip);
  }

  function badge(text) { return el('span', 'ph-badge', text); }
  function actionButton(text, action, id) { var b = el('button', 'ph-link', text); b.type = 'button'; b.setAttribute('data-ph-action', action); b.setAttribute('data-ph-id', id); return b; }
  var moveLabels = { compra:'Compra', venda:'Venda', aporte_externo:'Aporte', retirada_externa:'Retirada', correcao:'Correção' };
  var moveColors = { compra:'ph-positive', venda:'ph-negative', aporte_externo:'ph-cyan', retirada_externa:'ph-yellow' };
  function actionMenu(label) {
    var menu = el('details','ph-action-menu'), trigger = el('summary','','⋯');
    trigger.setAttribute('aria-label', label); trigger.title = label;
    menu.appendChild(trigger);
    menu.addEventListener('click', function (event) { if (event.target.tagName === 'BUTTON') menu.open = false; });
    return menu;
  }
  function renderMoves() {
    var host = byId('ph-panel'), all = movements(), bar = el('div','ph-controls');
    clear(host); host.appendChild(bar);
    function filter(label, choices, key) {
      bar.appendChild(picker(label, choices, moveFilters[key] || '', function (v) { moveFilters[key] = v; movePage = 0; renderMoves(); }));
    }
    filter('Ativo', [['','Todos']].concat(Array.from(new Set(all.map(function (m) { return m.ticker; }).filter(Boolean))).sort().map(function (t) { return [t,t]; })), 'ticker');
    filter('Período', [['','Todo o histórico'],['1D','Último dia'],['7D','Últimos 7 dias'],['30D','Últimos 30 dias'],['90D','Últimos 90 dias'],['1A','Último ano']], 'period');
    filter('Tipo', [['','Todos'],['excluded','Exclusão cadastral']].concat(Object.keys(moveLabels).map(function (key) { return [key,moveLabels[key]]; })), 'type');
    var now = Date.now();
    var filtered = all.filter(function (m) {
      return (!moveFilters.ticker || m.ticker === moveFilters.ticker) &&
        (!moveFilters.period || m.date > now - E.HORIZONS[moveFilters.period] && m.date <= now) &&
        (!moveFilters.type || (moveFilters.type === 'excluded' ? m.removedFromSourceAt : m.type === moveFilters.type));
    });
    var size = 15, pages = Math.max(1, Math.ceil(filtered.length / size));
    movePage = Math.min(movePage, pages - 1);
    var rows = filtered.slice(movePage * size, (movePage + 1) * size).map(function (m) {
      var labels = el('div'); labels.appendChild(el('strong', moveColors[m.type], moveLabels[m.type] || m.type));
      if (m.initialMigration) labels.appendChild(badge('Migração inicial'));
      if (m.removedFromSourceAt) labels.appendChild(badge('Excluída na origem'));
      if (m.deletedAt) labels.appendChild(badge('Excluída'));
      var actions = actionMenu('Ações da movimentação');
      if (m.kind === 'manual' && !m.deletedAt) actions.appendChild(actionButton('Editar', 'edit-move', m.id));
      actions.appendChild(actionButton(m.deletedAt ? 'Restaurar' : 'Excluir', m.deletedAt ? 'restore-move' : 'delete-move', m.id));
      var counts = E.countsMovement(m);
      actions.appendChild(actionButton(counts ? 'Desconsiderar' : 'Considerar', 'toggle-counts', m.id));
      if (typeof m.metricsOverride === 'boolean') actions.appendChild(actionButton('Voltar ao padrão', 'reset-counts', m.id));
      var origin = { nao_classificada:'Não classificada', saldo_interno:'Saldo interno', externo:'Externo' }[m.financialOrigin] || '—';
      var pnl = Number.isFinite(m.realizedPnl) ? m.realizedPnl : E.realizedPnl(m);
      return [minute(m.date), labels, m.ticker || '—', number(m.quantity), money(m.price), money(m.valueUsd), el('span',tone(pnl),money(pnl)), origin, counts ? 'Incluída' : 'Fora dos indicadores', actions];
    });
    host.appendChild(table(['Data','Tipo','Ativo','Qtd','Preço unitário','Total','P/L realizado','Origem','Indicadores','Ações'], rows, [3,4,5,6]));
    if (!filtered.length) host.appendChild(el('p','ph-empty','Nenhuma movimentação para estes filtros.'));
    if (pages > 1) {
      var nav = el('div','ph-pagination');
      [['Anterior',-1],['Próxima',1]].forEach(function (item) {
        var button = el('button','ph-btn',item[0]); button.type = 'button'; button.disabled = movePage + item[1] < 0 || movePage + item[1] >= pages;
        button.addEventListener('click',function () { movePage += item[1]; renderMoves(); }); nav.appendChild(button);
      });
      nav.insertBefore(el('span','ph-muted','Página ' + (movePage + 1) + ' de ' + pages + ' · ' + filtered.length + ' registros'), nav.lastChild);
      host.appendChild(nav);
    }
  }
  function renderRecords() {
    var host = byId('ph-panel'), primary = activeSnapshots(), moves = movements();
    var index = new Map(primary.map(function (s,i) { return [s.id,i]; }));
    clear(host);
    var rows = asArray(ui.history.snapshots).sort(function (a,b) { return b.recordedAt - a.recordedAt; }).map(function (s) {
      var t = s.edit && s.edit.totals || s.totals || {}, actions = actionMenu('Ações do registro');
      var i = index.get(s.id), hasInterval = i > 0;
      var confirmed = hasInterval && s.flowsConfirmation && s.flowsConfirmation.signature === E.flowSignature(primary[i - 1], s, moves);
      actions.appendChild(actionButton('Ver composição','view-record',s.id));
      if (!s.deletedAt) actions.appendChild(actionButton('Editar','edit-snapshot',s.id));
      actions.appendChild(actionButton(s.deletedAt ? 'Restaurar' : 'Excluir', s.deletedAt ? 'restore-snapshot' : 'delete-snapshot', s.id));
      if (s.edit) actions.appendChild(actionButton('Reverter edição','revert-edit',s.id));
      if (hasInterval) actions.appendChild(actionButton('Confirmar fluxos','confirm-flows',s.id));
      var status = s.deletedAt ? 'Excluído' : index.has(s.id) ? 'Registro principal' : 'Registro adicional';
      var flow = hasInterval ? confirmed ? el('span','ph-positive','Confirmados') : el('span','ph-yellow','A confirmar') : '—';
      return [minute(s.recordedAt), el('span',s.source === 'xlsx' ? 'ph-cyan' : 'ph-muted',s.source === 'xlsx' ? 'Excel' : 'Manual'), money(t.current), money(t.invested), el('span',tone(t.profit),money(t.profit)), number(s.assetCount,0), quality(s.priceQuality), status, flow, actions];
    });
    host.appendChild(table(['Data','Fonte','Patrimônio','Custo','P/L','Ativos','Cotação','Estado','Fluxos','Ações'], rows, [2,3,4,5]));
  }
  function viewRecord(id) {
    S.loadSnapshotAssets(id).then(function (obj) {
      var host = byId('ph-panel'), rows = asArray(obj).map(function (a) { return [a.ticker, a.name, a.type, number(a.quantity), money(a.averagePrice), money(a.currentPrice), money(a.current), a.costKnown ? 'Sim' : 'Não']; });
      clear(host); host.appendChild(actionButton('← Registros', 'tab-records', '')); host.appendChild(table(['Ativo', 'Nome', 'Tipo', 'Qtd', 'PM', 'Cotação', 'Valor', 'Custo conhecido'], rows));
      host.firstChild.addEventListener('click', function () { ui.tab = 'records'; render(); });
    }).catch(showError);
  }
  function editSnapshot(id) {
    S.loadSnapshotAssets(id).then(function (obj) {
      var list = asArray(obj), wanted = E.ticker(root.prompt('Ticker a corrigir neste registro histórico', '') || ''), target = null;
      list.forEach(function (a) { if (a.ticker === wanted) target = a; });
      if (!target) throw new Error('Ativo não encontrado no registro.');
      var quantity = +(root.prompt('Quantidade corrigida', String(target.quantity)) || target.quantity);
      var average = +(root.prompt('Preço médio corrigido', String(target.averagePrice)) || target.averagePrice);
      var price = +(root.prompt('Cotação corrigida', String(target.currentPrice)) || target.currentPrice);
      if (!isFinite(quantity) || quantity < 0 || !isFinite(average) || average < 0 || !isFinite(price) || price <= 0) throw new Error('Valores inválidos.');
      target.quantity = quantity; target.averagePrice = average; target.currentPrice = price;
      var calc = E.calculatePositions(list, true), changes = {}, encoded = E.encodeKey(wanted);
      calc.assets.forEach(function (a) { if (a.ticker === wanted) changes[encoded] = a; });
      var note = root.prompt('Motivo da correção', 'Correção manual do histórico') || 'Correção manual do histórico';
      return S.setEdit(id, { assets: changes, totals: calc.totals, editedAt: S.now(), note: note });
    }).then(load).catch(showError);
  }
  function toggleCounts(id) {
    var m = ui.history.movements[id], next = !E.countsMovement(m);
    mutate(function () { return S.movementPatch(id, { metricsOverride: next }); });
  }
  function editMovement(id) {
    var m = ui.history.movements[id]; if (!m || m.kind !== 'manual') return;
    var when = root.prompt('Data e hora (inclua o fuso horário)', new Date(m.date).toISOString());
    if (when === null) return;
    var value = root.prompt('Valor total em USD', String(m.valueUsd));
    if (value === null) return;
    var date = Date.parse(when), fields = { valueUsd: Number(value), date: date };
    if (!Number.isFinite(fields.valueUsd) || fields.valueUsd <= 0 || !Number.isFinite(date)) { setStatus('Valor ou data inválidos.', 'error'); return; }
    fields.dateKey = E.dateKey(date);
    if (m.type === 'compra' || m.type === 'venda') {
      var quantity = root.prompt('Quantidade', String(m.quantity));
      if (quantity === null) return;
      var price = root.prompt('Preço unitário em USD', String(m.price));
      if (price === null) return;
      if (!Number.isFinite(Number(quantity)) || Number(quantity) <= 0 || !price.trim() || !Number.isFinite(Number(price)) || Number(price) < 0) {
        setStatus('Quantidade ou preço inválidos.', 'error'); return;
      }
      fields.quantity = Number(quantity); fields.price = Number(price);
    }
    var note = root.prompt('Observação do histórico', m.note || '');
    if (note === null) return;
    fields.note = note;
    mutate(function () { return S.movementPatch(id, fields); });
  }
  function confirmFlows(id) {
    var snaps = activeSnapshots(), at = -1;
    snaps.forEach(function (s, i) { if (s.id === id) at = i; });
    if (at < 1) { setStatus('O primeiro registro não possui intervalo anterior.', 'warning'); return; }
    var sig = E.flowSignature(snaps[at - 1], snaps[at], movements());
    if (!root.confirm('Confirmar que os aportes e retiradas lançados representam todo o intervalo?')) return;
    var confirmation = { signature: sig, confirmedAt: S.now() };
    mutate(function () { return S.snapshotPatch(id, { flowsConfirmation: confirmation }); });
  }

  function addMovement() {
    var type = root.prompt('Tipo: compra, venda, aporte_externo, retirada_externa ou correcao');
    if (!type || ['compra', 'venda', 'aporte_externo', 'retirada_externa', 'correcao'].indexOf(type) < 0) return;
    var when = root.prompt('Data e hora (AAAA-MM-DDTHH:mm)', new Date().toISOString().slice(0, 16));
    var date = Date.parse(when); if (!isFinite(date)) { setStatus('Data inválida.', 'error'); return; }
    var value = +(root.prompt('Valor em USD (> 0)', '') || 0); if (!(value > 0)) { setStatus('Valor em USD deve ser maior que zero.', 'error'); return; }
    var t = type === 'aporte_externo' || type === 'retirada_externa' ? '' : E.ticker(root.prompt('Ticker', '') || '');
    var q = t ? +(root.prompt('Quantidade absoluta', '') || 0) : undefined;
    var price = t ? +(root.prompt('Preço unitário USD', '') || 0) : undefined;
    var origin = root.prompt('Origem financeira: nao_classificada, saldo_interno ou externo', 'nao_classificada') || 'nao_classificada';
    var id = E.manualMovementId(date), m = { id: id, schemaVersion: 1, kind: 'manual', type: type, ticker: t || undefined, quantity: q, price: price, valueUsd: value, date: date, dateKey: E.dateKey(date), origin: 'manual', financialOrigin: origin, note: 'Esta movimentação altera apenas o histórico.' };
    mutate(function () { return S.saveMovement(m); });
  }

  function cloneExportView() {
    if (!root.PainelAtivos || typeof root.PainelAtivos.getExportView !== 'function') throw new Error('Carteira indisponível.');
    var raw = root.PainelAtivos.getExportView(); if (!raw) throw new Error('Carteira carregando ou indisponível.');
    return E.clone(raw);
  }
  function mapRemote(remote) { var out = {}; Object.keys(remote || {}).forEach(function (k) { out[E.ticker(k)] = remote[k]; }); return out; }
  function capture(view, remote, costConfirmed) {
    var checked = E.validateView(view, mapRemote(remote), S.now()); if (!checked.ok) throw new Error(checked.errors.join(' '));
    var zero = checked.warnings.filter(function (w) { return w.type === 'zero_cost'; }).map(function (w) { return w.ticker; });
    var stale = checked.warnings.filter(function (w) { return w.type === 'stale'; }).map(function (w) { return w.ticker; });
    if (zero.length && !costConfirmed) throw { confirmZero: zero };
    if (stale.length && !root.confirm('Cotações possivelmente desatualizadas: ' + stale.join(', ') + '. Gravar mesmo assim?')) throw new Error('Gravação cancelada.');
    var calc = E.calculatePositions(view.assets, costConfirmed), qualities = [];
    calc.assets.forEach(function (a) { var r = mapRemote(remote)[a.ticker]; a.priceQuality = E.priceQuality(a.currentPrice, r, S.now()); qualities.push(a.priceQuality); });
    var original = view.totals || {};
    ['current', 'invested', 'profit'].forEach(function (key) {
      if (typeof original[key] === 'number' && Math.abs(original[key] - calc.totals[key]) > 1e-6 * Math.max(1, Math.abs(original[key]))) throw new Error('Totais da carteira divergentes: ' + key + '.');
    });
    return { calc: calc, quality: E.worstPriceQuality(qualities) };
  }
  function saveSnapshot() {
    var pendingId = E.manualSnapshotId(S.now()), costConfirmed = false;
    setBusy(true); setStatus('Validando carteira e sincronizando lotes…');
    S.syncLots(true).then(function (remote) {
      var first = cloneExportView();
      if (first.filter !== 'ALL') throw new Error('Selecione o filtro Todos na carteira original.');
      if (!first.assets.length && Object.keys(remote || {}).length) capture(first, remote, costConfirmed);
      if (!first.assets.length && !root.confirm('Gravar patrimônio US$ 0,00?')) throw new Error('Gravação cancelada.');
      try { capture(first, remote, costConfirmed); } catch (e) { if (e.confirmZero) { costConfirmed = root.confirm('Custo zero confirmado para: ' + e.confirmZero.join(', ') + '?'); if (!costConfirmed) throw new Error('Gravação cancelada.'); capture(first, remote, true); } else throw e; }
      var sameDay = activeSnapshots().filter(function (s) { return s.dateKey === E.dateKey(S.now()); }).pop(), replaced = null;
      if (sameDay && root.confirm('Já existe registro hoje. OK substitui logicamente; Cancelar preserva ambos.')) replaced = sameDay.id;
      var finalView = cloneExportView(), final = capture(finalView, remote, costConfirmed);
      var recordedAt = Date.parse(finalView.generatedAt) + (S.now() - Date.now()); if (!isFinite(recordedAt)) recordedAt = S.now();
      var signature = null, points = activeSnapshots(), previous = points[points.length - 1];
      if (previous && root.confirm('Confirmar que não houve outros aportes/retiradas além dos lançados desde o último registro?')) signature = { signature: E.flowSignature(previous, { id: pendingId, recordedAt: recordedAt }, movements()), confirmedAt: S.now() };
      var snap = { id: pendingId, schemaVersion: 1, recordedAt: recordedAt, dateKey: E.dateKey(recordedAt), currency: 'USD', source: 'manual', priceQuality: final.quality, totals: final.calc.totals, assetCount: final.calc.assets.length, flowsConfirmation: signature };
      var assets = {}; final.calc.assets.forEach(function (a) { assets[E.encodeKey(a.ticker)] = a; });
      return S.saveSnapshot(snap, assets, replaced);
    }).then(function () { setStatus('Histórico gravado e confirmado pelo Firebase.', 'ok'); return load(); }).catch(showError).then(function () { setBusy(false); });
  }

  function loadXlsx() {
    if (root.XLSX && root.XLSX.utils) return Promise.resolve(root.XLSX);
    if (ui.xlsxPromise) return ui.xlsxPromise;
    ui.xlsxPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script'); s.src = XLSX_CDN; s.onload = function () { root.XLSX && root.XLSX.utils ? resolve(root.XLSX) : reject(new Error('SheetJS indisponível.')); }; s.onerror = function () { reject(new Error('Falha ao carregar SheetJS 0.18.5.')); }; document.head.appendChild(s);
    });
    return ui.xlsxPromise;
  }
  function readFile(file) { return file.arrayBuffer().then(function (buf) { return { file: file, buf: buf }; }); }
  function hashContent(text) {
    if (root.crypto && root.crypto.subtle && root.TextEncoder) return root.crypto.subtle.digest('SHA-256', new root.TextEncoder().encode(text)).then(function (b) { return Array.prototype.map.call(new Uint8Array(b), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); });
    return Promise.resolve(E.fnv1a(text));
  }
  function importFiles(ev) {
    var ctx = S.getContext();
    var files = Array.prototype.slice.call(ev.target.files || []); ev.target.value = '';
    if (!files.length) return; if (files.length > 50) { setStatus('Máximo de 50 arquivos.', 'error'); return; }
    setBusy(true);
    loadXlsx().then(function (X) {
      return Promise.all(files.map(function (file) {
        if (file.size > 5 * 1024 * 1024) return { file: file.name, error: 'Arquivo maior que 5 MB.' };
        return readFile(file).then(function (item) {
          var wb = X.read(item.buf, { type: 'array', cellStyles: false, cellHTML: false, cellFormula: false });
          if (!wb.Sheets.Carteira) throw new Error('Aba Carteira obrigatória.');
          var aoa = X.utils.sheet_to_json(wb.Sheets.Carteira, { header: 1, raw: true, defval: '' });
          var parsed = E.parseExportAOA(aoa), canonical = parsed.assets.slice().sort(function (a, b) { return a.ticker.localeCompare(b.ticker); }).map(function (a) { return [a.ticker, a.quantity, a.averagePrice, a.currentPrice].join('|'); }).join(';');
          return hashContent(canonical).then(function (hash) { return { file: file.name, parsed: parsed, hash: hash }; });
        }).catch(function (e) { return { file: file.name, error: e.message }; });
      }));
    }).then(function (preview) {
      if (!S.isCurrent(ctx)) return;
      var msg = preview.map(function (p) { return p.file + ': ' + (p.error || (p.parsed.assets.length + ' ativos, ' + dt(p.parsed.exportedAt))); }).join('\n');
      if (!root.confirm('Pré-visualização:\n' + msg + '\n\nImportar arquivos válidos?')) return;
      var chain = Promise.resolve(), imported = 0, duplicates = [], rejected = [];
      preview.forEach(function (p) {
        if (p.error) { rejected.push(p.file + ' — ' + p.error); return; }
        chain = chain.then(function () {
          if (!S.isCurrent(ctx)) throw new Error('Sessão alterada.');
          return importOne(p).then(function (result) {
            if (result.imported) imported++;
            else duplicates.push(p.file + ' — registro já existente');
          }, function (err) { rejected.push(p.file + ' — ' + err.message); });
        });
      });
      return chain.then(load).then(function () {
        setStatus(imported + ' importados · ' + duplicates.length + ' duplicados · ' + rejected.length + ' rejeitados. ' +
          duplicates.concat(rejected).join(' | '), rejected.length ? 'warning' : 'ok');
      });
    }).catch(showError).then(function () { setBusy(false); });
  }
  function importOne(item) {
    var calculated = E.calculatePositions(item.parsed.assets, false), id = E.importedSnapshotId(item.parsed.exportedAt, item.hash), assets = {};
    calculated.assets.forEach(function (a) { a.priceQuality = 'imported'; assets[E.encodeKey(a.ticker)] = a; });
    var snap = { id: id, schemaVersion: 1, recordedAt: item.parsed.exportedAt, dateKey: E.dateKey(item.parsed.exportedAt), currency: 'USD', source: 'xlsx', priceQuality: 'imported', totals: calculated.totals, assetCount: calculated.assets.length, flowsConfirmation: null, import: { fileName: item.file, contentHash: item.hash, exportedAtLocal: item.parsed.exportedAtLocal } };
    return S.importSnapshot(snap, assets);
  }

  function exportXlsx() {
    if (!ui.history) return; setBusy(true);
    loadXlsx().then(function (X) {
      var snaps = asArray(ui.history.snapshots).sort(function (a, b) { return a.recordedAt - b.recordedAt; }), moves = movements(), perf = E.performanceTable(snaps, moves, Date.now());
      return Promise.all(snaps.map(function (s) { return S.loadSnapshotAssets(s.id).then(function (a) { return { snapshot: s, assets: asArray(a) }; }); })).then(function (all) {
        var wb = X.utils.book_new();
        var summary = [['Evolução da Carteira — análise, não backup restaurável'], ['Exportado em', new Date()], ['Snapshots', snaps.length], ['Movimentações', moves.length]];
        var snapRows = [['ID', 'Data', 'Epoch', 'Fonte', 'Patrimônio USD', 'Custo USD', 'P/L USD', 'Rentabilidade (%)', 'Qualidade do preço (estimada)', 'Excluído']];
        snaps.forEach(function (s) { var t = s.edit && s.edit.totals || s.totals || {}; snapRows.push([s.id, new Date(s.recordedAt), s.recordedAt, s.source, t.current, t.invested, t.profit, t.profitability, s.priceQuality, !!s.deletedAt]); });
        var pos = [['Snapshot', 'Data', 'Ativo', 'Nome', 'Tipo', 'Quantidade', 'PM USD', 'Cotação USD', 'Valor USD', 'P/L USD', 'Rentabilidade (%)', 'Alocação (%)', 'Fonte', 'Qualidade do preço (estimada)', 'Custo conhecido']];
        all.forEach(function (x) { x.assets.forEach(function (a) { pos.push([x.snapshot.id, new Date(x.snapshot.recordedAt), a.ticker, a.name, a.type, a.quantity, a.averagePrice, a.currentPrice, a.current, a.profit, a.profitability, a.allocation, x.snapshot.source, a.priceQuality, !!a.costKnown]); }); });
        var mov = [['ID', 'Data', 'Epoch', 'Tipo', 'Ativo', 'Quantidade', 'Preço USD', 'Valor USD', 'P/L realizado', 'Origem financeira', 'Excluído', 'Excluída na origem', 'Conta nos indicadores']];
        moves.forEach(function (m) { mov.push([m.id, new Date(m.date), m.date, m.type, m.ticker || '', m.quantity, m.price, m.valueUsd, m.realizedPnl, m.financialOrigin, !!m.deletedAt, !!m.removedFromSourceAt, E.countsMovement(m)]); });
        var performance = [['Período', 'Início', 'Fim', 'Variação USD', 'Aportes líquidos', 'Resultado', 'Retorno (%)', 'Status']];
        perf.forEach(function (p) { performance.push([p.period, p.start ? new Date(p.start) : '', p.end ? new Date(p.end) : '', p.variation, p.netFlows, p.result, p.returnPct, p.ok ? (p.confirmed ? 'confirmado' : 'fluxos não confirmados') : p.reason]); });
        [['Resumo', summary], ['Snapshots', snapRows], ['Posições históricas', pos], ['Movimentações', mov], ['Desempenho', performance]].forEach(function (x) { X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(x[1], { cellDates: true }), x[0]); });
        X.writeFile(wb, 'evolucao-carteira-' + E.dateKey(Date.now()) + '.xlsx', { cellDates: true });
      });
    }).catch(showError).then(function () { setBusy(false); });
  }

  function authChanged() {
    ui.history = null; ui.assets = {}; ui.importPreview = []; ui.open = false;
    assetFilters = {}; moveFilters = {}; graphFilters = {}; movePage = 0; seriesVisible = {};
    clear(byId('ph-panel')); clear(byId('ph-cards'));
    byId('ph-last').textContent = 'Última gravação: —';
    var body = byId('ph-body'); if (body) body.hidden = true;
    var toggle = byId('ph-toggle'); if (toggle) { toggle.textContent = 'Expandir'; toggle.setAttribute('aria-expanded', 'false'); }
    S.detach();
    S.start().then(function (ok) { setStatus(ok ? '' : 'Entre com uma conta não anônima para usar o histórico.', ok ? '' : 'warning'); }).catch(showError);
  }
  function init() {
    createShell();
    ui.authHandler = authChanged;
    root.addEventListener('estudebitcoin:auth-change', ui.authHandler);
    if (root.EstudeAuth && root.EstudeAuth.whenReady) root.EstudeAuth.whenReady().then(authChanged).catch(showError);
  }

  root.PortfolioHistoryUI = { init: init, destroy: function () { if (ui.authHandler) root.removeEventListener('estudebitcoin:auth-change', ui.authHandler); S.detach(); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
}(window, document));
