(function (root, document) {
  'use strict';

  var E = root.PortfolioHistoryEngine, S = root.PortfolioHistoryStorage;
  var XLSX_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  var ui = { open: false, tab: 'wealth', horizon: '30D', granularity: 'daily', history: null, assets: {}, busy: false, xlsxPromise: null, importPreview: [], authHandler: null };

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
    var fixed = el('div', 'ph-warning', 'Apagar dados da conta remove também este histórico. Exporte o XLSX antes.'); shell.appendChild(fixed);
    var status = el('div', 'ph-status'); status.id = 'ph-status'; status.setAttribute('aria-live', 'polite'); shell.appendChild(status);
    var body = el('div', 'ph-body'); body.id = 'ph-body'; body.hidden = true;
    var toolbar = el('div', 'ph-toolbar');
    [['ph-save', 'Gravar histórico'], ['ph-move-add', '+ Movimentação'], ['ph-import', 'Importar XLSX'], ['ph-export', 'Exportar XLSX'], ['ph-sync', 'Sincronizar agora']].forEach(function (x) { var b = el('button', 'ph-btn', x[1]); b.type = 'button'; b.id = x[0]; toolbar.appendChild(b); });
    var input = el('input'); input.type = 'file'; input.accept = '.xlsx,.xls'; input.multiple = true; input.id = 'ph-file'; input.hidden = true; toolbar.appendChild(input);
    body.appendChild(toolbar);
    var cards = el('div', 'ph-cards'); cards.id = 'ph-cards'; body.appendChild(cards);
    var tabs = el('div', 'ph-tabs'); tabs.setAttribute('role', 'tablist');
    [['wealth', 'Patrimônio'], ['assets', 'Por ativo'], ['moves', 'Movimentações'], ['records', 'Registros']].forEach(function (x) { var b = el('button', 'ph-tab', x[1]); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('data-ph-tab', x[0]); b.setAttribute('aria-selected', x[0] === ui.tab ? 'true' : 'false'); tabs.appendChild(b); });
    body.appendChild(tabs);
    var panel = el('div', 'ph-panel'); panel.id = 'ph-panel'; panel.setAttribute('role', 'tabpanel'); body.appendChild(panel);
    var note = el('p', 'ph-footnote', 'A exportação XLSX é para análise e NÃO é backup restaurável na V1. Use o importador apenas com arquivos próprios.'); body.appendChild(note);
    shell.appendChild(body); host.appendChild(shell);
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
    if (action === 'horizon') { ui.horizon = id; renderWealth(); }
    else if (action === 'granularity') { ui.granularity = id; renderWealth(); }
    else if (action === 'delete-move') mutate(function () { return S.softDelete('movements', id, 'user'); });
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
  }
  function renderCards(last) {
    var host = byId('ph-cards'); clear(host);
    var totals = last && (last.edit && last.edit.totals || last.totals) || {};
    var ms = movements(), realized = E.realizedSummary(ms, last && last.recordedAt);
    var external = 0;
    ms.forEach(function (m) { if (E.countsMovement(m) && last && m.date <= last.recordedAt) { if (m.type === 'aporte_externo') external += m.valueUsd; if (m.type === 'retirada_externa') external -= m.valueUsd; } });
    var perf = E.periodPerformance(activeSnapshots(), ms, ui.horizon, Date.now());
    [['Patrimônio registrado', totals.current, money], ['Custo das posições' + (totals.costPartial ? ' (parcial)' : ''), totals.invested, money], ['Aportes líquidos externos', last ? external : null, money], ['P/L em aberto' + (totals.costPartial ? ' (parcial)' : ''), totals.profit, money], ['P/L realizado' + (realized.partial ? ' (parcial)' : ''), realized.value, money], ['Retorno do período', perf.returnPct, pct]].forEach(function (c) {
      var card = el('article', 'ph-card'); card.appendChild(el('span', '', c[0])); card.appendChild(el('strong', '', c[2](c[1]))); if (last) card.appendChild(el('small', '', 'em ' + dt(last.recordedAt))); host.appendChild(card);
    });
  }

  function buttonGroup(items, active, action) {
    var wrap = el('div', 'ph-filter');
    items.forEach(function (x) { var b = el('button', x === active ? 'is-active' : '', x); b.type = 'button'; b.setAttribute('data-ph-action', action); b.setAttribute('data-ph-id', x); wrap.appendChild(b); });
    return wrap;
  }
  function renderWealth() {
    var host = byId('ph-panel'); clear(host);
    host.appendChild(buttonGroup(['1D', '7D', '30D', '90D', '1A', 'TUDO'], ui.horizon, 'horizon'));
    host.appendChild(buttonGroup(['daily', 'weekly', 'monthly'], ui.granularity, 'granularity'));
    var range = E.selectHorizon(activeSnapshots(), ui.horizon, Date.now());
    var points = range.ok ? E.bucketSnapshots(range.points, ui.granularity) : [];
    host.appendChild(chart(points));
    host.appendChild(performanceTable());
  }
  function chart(points) {
    var wrap = el('div', 'ph-chart-wrap');
    if (points.length < 2) { wrap.appendChild(el('p', 'ph-empty', 'Histórico insuficiente: grave ao menos 2 registros no período.')); return wrap; }
    var w = 900, h = 280, pad = 35, vals = [];
    var firstTotals = points[0].edit && points[0].edit.totals || points[0].totals || {}, capital = firstTotals.current || 0, capitals = [capital];
    for (var ci = 1; ci < points.length; ci++) {
      var confirmation = points[ci].flowsConfirmation, valid = confirmation && confirmation.signature === E.flowSignature(points[ci - 1], points[ci], movements());
      if (valid) movements().forEach(function (m) { if (E.countsMovement(m) && m.date > points[ci - 1].recordedAt && m.date <= points[ci].recordedAt) { if (m.type === 'aporte_externo') capital += m.valueUsd; if (m.type === 'retirada_externa') capital -= m.valueUsd; } });
      capitals.push(capital);
    }
    points.forEach(function (s, i) { var t = s.edit && s.edit.totals || s.totals || {}; vals.push(t.current, t.invested, capitals[i]); });
    var min = Math.min.apply(Math, vals), max = Math.max.apply(Math, vals); if (max === min) max = min + 1;
    var t0 = points[0].recordedAt, t1 = points[points.length - 1].recordedAt;
    function xy(s, key) { var t = s.edit && s.edit.totals || s.totals || {}, x = pad + ((s.recordedAt - t0) / (t1 - t0 || 1)) * (w - pad * 2), y = h - pad - ((t[key] - min) / (max - min)) * (h - pad * 2); return x + ',' + y; }
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Evolução real do patrimônio e do custo, sem interpolação de registros ausentes.');
    [['current', 'ph-line-current'], ['invested', 'ph-line-cost']].forEach(function (series) { var p = document.createElementNS('http://www.w3.org/2000/svg', 'polyline'); p.setAttribute('points', points.map(function (s) { return xy(s, series[0]); }).join(' ')); p.setAttribute('class', series[1]); svg.appendChild(p); });
    var capitalLine = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    capitalLine.setAttribute('points', points.map(function (s, i) { var x = pad + ((s.recordedAt - t0) / (t1 - t0 || 1)) * (w - pad * 2), y = h - pad - ((capitals[i] - min) / (max - min)) * (h - pad * 2); return x + ',' + y; }).join(' '));
    capitalLine.setAttribute('class', 'ph-line-capital'); svg.appendChild(capitalLine);
    points.forEach(function (s) { var t = s.edit && s.edit.totals || s.totals || {}, c = document.createElementNS('http://www.w3.org/2000/svg', 'circle'), pair = xy(s, 'current').split(','); c.setAttribute('cx', pair[0]); c.setAttribute('cy', pair[1]); c.setAttribute('r', '4'); c.setAttribute('class', 'ph-point'); var title = document.createElementNS('http://www.w3.org/2000/svg', 'title'); title.textContent = dt(s.recordedAt) + ' — ' + money(t.current) + ' — qualidade estimada: ' + (s.priceQuality || '—'); c.appendChild(title); svg.appendChild(c); });
    wrap.appendChild(svg); wrap.appendChild(el('p', 'ph-legend', 'Patrimônio (ciano) · Custo (amarelo) · Capital de partida + aportes líquidos (verde) · pontos em datas reais'));
    return wrap;
  }
  function table(headers, rows) {
    var wrap = el('div', 'ph-table-wrap'), t = el('table', 'ph-table'), th = el('thead'), tr = el('tr');
    headers.forEach(function (h) { tr.appendChild(el('th', '', h)); }); th.appendChild(tr); t.appendChild(th);
    var tb = el('tbody'); rows.forEach(function (cells) { var r = el('tr'); cells.forEach(function (c) { var d = el('td'); if (c && c.nodeType) d.appendChild(c); else d.textContent = c == null ? '—' : String(c); r.appendChild(d); }); tb.appendChild(r); }); t.appendChild(tb); wrap.appendChild(t); return wrap;
  }
  function performanceTable() {
    var rows = E.performanceTable(activeSnapshots(), movements(), Date.now()).map(function (p) {
      if (!p.ok) return [p.period, '—', '—', '—', '—', '— (' + p.reason + ')'];
      return [p.period, dt(p.start) + ' → ' + dt(p.end), money(p.variation), money(p.netFlows), money(p.result), pct(p.returnPct)];
    });
    var wrap = el('div'); wrap.appendChild(el('h3', '', 'Desempenho por período')); wrap.appendChild(table(['Período', 'Início → Fim', 'Variação USD', 'Aportes líquidos', 'Resultado financeiro', 'Retorno*'], rows)); wrap.appendChild(el('p', 'ph-footnote', '* Retorno ajustado por aportes (Modified Dietz, estimativa), apenas com fluxos confirmados.')); return wrap;
  }

  function renderAssets() {
    var host = byId('ph-panel'); clear(host); var snaps = activeSnapshots();
    if (snaps.length < 2) { host.appendChild(el('p', 'ph-empty', 'Grave ao menos 2 registros para comparar ativos.')); return; }
    Promise.all([S.loadSnapshotAssets(snaps[0].id), S.loadSnapshotAssets(snaps[snaps.length - 1].id)]).then(function (sets) {
      if (ui.tab !== 'assets') return;
      var a = { id: snaps[0].id, recordedAt: snaps[0].recordedAt, assets: asArray(sets[0]) }, b = { id: snaps[snaps.length - 1].id, recordedAt: snaps[snaps.length - 1].recordedAt, assets: asArray(sets[1]) };
      var rows = E.accumulationTable(a, b, movements()).map(function (r) { return [r.ticker + (r.isNew ? ' · novo' : '') + (r.closed ? ' · encerrado' : ''), number(r.previousQuantity), number(r.currentQuantity), pct(r.accumulationPct), money(r.previousAveragePrice), money(r.currentAveragePrice), pct(r.averagePriceChangePct), number(r.bought), number(r.sold)]; });
      clear(host); host.appendChild(el('h3', '', 'Evolução da acumulação por ativo')); host.appendChild(table(['Ativo', 'Qtd anterior', 'Qtd atual', 'Acumulação %', 'PM anterior', 'PM atual', 'Var. PM %', 'Comprada', 'Vendida'], rows)); host.appendChild(el('p', 'ph-footnote', 'PM = preço médio de aquisição; redução do PM não implica lucro; a variação de quantidade pode incluir correções manuais.'));
    }).catch(showError);
  }

  function badge(text) { return el('span', 'ph-badge', text); }
  function actionButton(text, action, id) { var b = el('button', 'ph-link', text); b.type = 'button'; b.setAttribute('data-ph-action', action); b.setAttribute('data-ph-id', id); return b; }
  function renderMoves() {
    var host = byId('ph-panel'); clear(host);
    var rows = movements().map(function (m) {
      var labels = el('div'); labels.appendChild(el('span', '', m.type));
      if (m.initialMigration) labels.appendChild(badge('Migração inicial'));
      if (m.removedFromSourceAt) labels.appendChild(badge('Excluída na origem'));
      if (!E.countsMovement(m)) labels.appendChild(badge('Fora dos indicadores'));
      if (m.deletedAt) labels.appendChild(badge('Excluída'));
      var actions = el('div', 'ph-actions');
      if (m.kind === 'manual' && !m.deletedAt) actions.appendChild(actionButton('Editar', 'edit-move', m.id));
      actions.appendChild(actionButton(m.deletedAt ? 'Restaurar' : 'Excluir', m.deletedAt ? 'restore-move' : 'delete-move', m.id));
      actions.appendChild(actionButton('Considerar/Desconsiderar', 'toggle-counts', m.id));
      if (typeof m.metricsOverride === 'boolean') actions.appendChild(actionButton('Padrão', 'reset-counts', m.id));
      return [dt(m.date), labels, m.ticker || '—', number(m.quantity), money(m.valueUsd), m.financialOrigin || '—', actions];
    });
    host.appendChild(table(['Data', 'Tipo/estado', 'Ativo', 'Quantidade', 'Valor USD', 'Origem financeira', 'Ações'], rows));
  }
  function renderRecords() {
    var host = byId('ph-panel'); clear(host);
    var rows = asArray(ui.history.snapshots).sort(function (a, b) { return b.recordedAt - a.recordedAt; }).map(function (s) {
      var t = s.edit && s.edit.totals || s.totals || {}, actions = el('div', 'ph-actions');
      actions.appendChild(actionButton('Ver composição', 'view-record', s.id));
      if (!s.deletedAt) actions.appendChild(actionButton('Editar', 'edit-snapshot', s.id));
      actions.appendChild(actionButton(s.deletedAt ? 'Restaurar' : 'Excluir', s.deletedAt ? 'restore-snapshot' : 'delete-snapshot', s.id));
      if (s.edit) actions.appendChild(actionButton('Reverter edição', 'revert-edit', s.id));
      actions.appendChild(actionButton('Confirmar fluxos', 'confirm-flows', s.id));
      return [dt(s.recordedAt), s.source, money(t.current), s.priceQuality || '—', s.deletedAt ? 'Excluído' : 'Principal derivado por dia', actions];
    });
    host.appendChild(table(['Data', 'Fonte', 'Patrimônio', 'Qualidade estimada', 'Estado', 'Ações'], rows));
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
    var value = +(root.prompt('Novo valor em USD', String(m.valueUsd || '')) || 0);
    var when = root.prompt('Nova data e hora (AAAA-MM-DDTHH:mm)', new Date(m.date).toISOString().slice(0, 16));
    var date = Date.parse(when);
    if (!(value > 0) || !isFinite(date)) { setStatus('Valor ou data inválidos.', 'error'); return; }
    mutate(function () { return S.movementPatch(id, { valueUsd: value, date: date, dateKey: E.dateKey(date), note: 'Editada apenas no histórico.' }); });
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
      if (!first.assets.length && Object.keys(remote || {}).length) throw new Error('Carteira ainda sincronizando.');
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
      var msg = preview.map(function (p) { return p.file + ': ' + (p.error || (p.parsed.assets.length + ' ativos, ' + dt(p.parsed.exportedAt))); }).join('\n');
      if (!root.confirm('Pré-visualização:\n' + msg + '\n\nImportar arquivos válidos?')) return;
      var chain = Promise.resolve();
      preview.forEach(function (p) { if (!p.error) chain = chain.then(function () { return importOne(p); }); });
      return chain.then(function () { setStatus('Importação concluída.', 'ok'); return load(); });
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
