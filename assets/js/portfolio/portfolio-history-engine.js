(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PortfolioHistoryEngine = api;
}(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  var DAY = 86400000;
  var STALE_PRICE_MS = DAY;
  var HORIZONS = { '1D': DAY, '7D': 7 * DAY, '30D': 30 * DAY, '90D': 90 * DAY, '1A': 365 * DAY };

  function finite(v) { return typeof v === 'number' && isFinite(v); }
  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function ticker(v) { return String(v || '').trim().toUpperCase().replace(/\//g, '-'); }
  function encodeKey(v) {
    return String(v == null ? '' : v).replace(/[.%$#\[\]\/\~]/g, function (c) {
      var h = c.charCodeAt(0).toString(16).toUpperCase();
      return '%' + (h.length < 2 ? '0' : '') + h;
    });
  }
  function pad(n, size) { var s = String(n); while (s.length < size) s = '0' + s; return s; }
  function utcStamp(ms) {
    var d = new Date(ms);
    return d.getUTCFullYear() + pad(d.getUTCMonth() + 1, 2) + pad(d.getUTCDate(), 2) +
      pad(d.getUTCHours(), 2) + pad(d.getUTCMinutes(), 2) + pad(d.getUTCSeconds(), 2) + pad(d.getUTCMilliseconds(), 3);
  }
  function randomId(n) {
    var out = '';
    while (out.length < n) out += Math.random().toString(36).slice(2);
    return out.slice(0, n);
  }
  function manualSnapshotId(ms) { return 's_' + utcStamp(ms) + '_' + randomId(4); }
  function importedSnapshotId(ms, hash) { return 's_' + utcStamp(ms) + '_x' + String(hash || '').slice(0, 8); }
  function manualMovementId(ms) { return 'm_' + utcStamp(ms) + '_' + randomId(6); }
  function syncedMovementId(t, lotId) { return 'l~' + encodeKey(ticker(t)) + '~' + encodeKey(lotId); }

  function saoParts(ms) {
    var parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date(ms));
    var o = {};
    parts.forEach(function (p) { if (p.type !== 'literal') o[p.type] = p.value; });
    return o;
  }
  function dateKey(ms) { var p = saoParts(ms); return p.year + '-' + p.month + '-' + p.day; }
  function isoWeekKey(ms) {
    var p = saoParts(ms);
    var d = new Date(Date.UTC(+p.year, +p.month - 1, +p.day));
    var day = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - day);
    var y0 = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return d.getUTCFullYear() + '-W' + pad(Math.ceil((((d - y0) / DAY) + 1) / 7), 2);
  }
  function bucketKey(ms, granularity) {
    var p = saoParts(ms);
    if (granularity === 'monthly') return p.year + '-' + p.month;
    if (granularity === 'weekly') return isoWeekKey(ms);
    return p.year + '-' + p.month + '-' + p.day;
  }
  function bucketSnapshots(rows, granularity) {
    var map = {}, order = [];
    effectiveSnapshots(rows).forEach(function (s) {
      var k = bucketKey(s.recordedAt, granularity);
      if (!map[k]) order.push(k);
      map[k] = s;
    });
    return order.map(function (k) { return map[k]; });
  }

  function fnv1a(input) {
    var h = 2166136261;
    for (var i = 0; i < String(input).length; i++) {
      h ^= String(input).charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ('00000000' + (h >>> 0).toString(16)).slice(-8);
  }
  function countsMovement(m) {
    if (typeof m.metricsOverride === 'boolean') return m.metricsOverride;
    return !m.removedFromSourceAt && !m.deletedAt && !m.initialMigration;
  }
  function externalFlows(flows, ti, tf) {
    return (flows || []).filter(function (f) {
      return countsMovement(f) && (f.type === 'aporte_externo' || f.type === 'retirada_externa') &&
        finite(f.date) && f.date > ti && f.date <= tf && finite(f.valueUsd) && f.valueUsd > 0;
    });
  }
  function signedFlow(f) { return f.type === 'retirada_externa' ? -f.valueUsd : f.valueUsd; }
  function flowSignature(prev, cur, flows) {
    var list = externalFlows(flows, prev.recordedAt, cur.recordedAt).map(function (f) {
      return [f.id, f.type, f.valueUsd, f.date].join(',');
    }).sort();
    return fnv1a(prev.id + '|' + list.join(';'));
  }
  function confirmationsValid(points, flows) {
    for (var i = 1; i < points.length; i++) {
      var c = points[i].flowsConfirmation;
      if (!c || c.signature !== flowSignature(points[i - 1], points[i], flows)) return false;
    }
    return points.length > 1;
  }
  function modifiedDietz(vi, vf, ti, tf, flows) {
    if (!finite(vi) || !finite(vf) || !finite(ti) || !finite(tf) || tf <= ti) return null;
    var T = tf - ti, net = 0, weighted = 0;
    externalFlows(flows, ti, tf).forEach(function (f) {
      var amount = signedFlow(f);
      net += amount;
      weighted += ((tf - f.date) / T) * amount;
    });
    var denominator = vi + weighted;
    return denominator > 0 ? (vf - vi - net) / denominator : null;
  }
  function realizedPnl(m) {
    if (!m || m.type !== 'venda' || !finite(m.quantity) || !finite(m.price)) return null;
    var avg = m.source && m.source.avgPrice;
    return finite(avg) ? Math.abs(m.quantity) * (m.price - avg) : null;
  }
  function realizedSummary(movements, until) {
    var value = 0, known = 0, unknown = 0;
    (movements || []).forEach(function (m) {
      if (!countsMovement(m) || m.type !== 'venda' || (finite(until) && m.date > until)) return;
      var p = finite(m.realizedPnl) ? m.realizedPnl : realizedPnl(m);
      if (finite(p)) { value += p; known++; } else unknown++;
    });
    return { value: known ? value : null, known: known, unknown: unknown, partial: known > 0 && unknown > 0 };
  }

  function effectiveSnapshots(rows) {
    var days = {};
    (rows || []).forEach(function (s) {
      if (!s || s.deletedAt || !finite(s.recordedAt)) return;
      var key = s.dateKey || dateKey(s.recordedAt);
      if (!days[key] || days[key].recordedAt < s.recordedAt) days[key] = s;
    });
    return Object.keys(days).map(function (k) { return days[k]; }).sort(function (a, b) { return a.recordedAt - b.recordedAt; });
  }
  function effectiveTotals(s) { return s && s.edit && s.edit.totals ? s.edit.totals : (s ? s.totals : null); }
  function snapshotValue(s) { var t = effectiveTotals(s); return t && finite(t.current) ? t.current : null; }
  function selectHorizon(rows, label, now) {
    var points = effectiveSnapshots(rows).filter(function (s) { return s.recordedAt <= now; });
    if (points.length < 2) return { ok: false, reason: 'dados insuficientes' };
    var end = points[points.length - 1], start, windowMs = HORIZONS[label];
    if (label === 'TUDO') start = points[0];
    else {
      var target = now - windowMs, best = null;
      points.forEach(function (s) { if (!best || Math.abs(s.recordedAt - target) < Math.abs(best.recordedAt - target)) best = s; });
      var tolerance = Math.max(12 * 3600000, windowMs * 0.25);
      if (!best || Math.abs(best.recordedAt - target) > tolerance) return { ok: false, reason: 'histórico insuficiente para este horizonte' };
      start = best;
      var real = end.recordedAt - start.recordedAt;
      if (real < windowMs * 0.5 || real > windowMs * 1.5) return { ok: false, reason: 'histórico insuficiente para este horizonte', realMs: real };
    }
    if (start.id === end.id) return { ok: false, reason: 'dados insuficientes' };
    var selected = points.filter(function (s) { return s.recordedAt >= start.recordedAt && s.recordedAt <= end.recordedAt; });
    return { ok: true, start: start, end: end, points: selected, realMs: end.recordedAt - start.recordedAt };
  }
  function periodPerformance(rows, flows, label, now) {
    var range = selectHorizon(rows, label, now);
    if (!range.ok) return { period: label, ok: false, reason: range.reason, realMs: range.realMs || null };
    var vi = snapshotValue(range.start), vf = snapshotValue(range.end);
    if (!finite(vi) || !finite(vf)) return { period: label, ok: false, reason: 'dados insuficientes' };
    var variation = vf - vi;
    var confirmed = confirmationsValid(range.points, flows);
    var flowRows = externalFlows(flows, range.start.recordedAt, range.end.recordedAt);
    var net = flowRows.reduce(function (n, f) { return n + signedFlow(f); }, 0);
    return {
      period: label, ok: true, start: range.start.recordedAt, end: range.end.recordedAt,
      realMs: range.realMs, variation: variation, confirmed: confirmed,
      netFlows: confirmed ? net : null, result: confirmed ? variation - net : null,
      returnPct: confirmed ? (function () { var r = modifiedDietz(vi, vf, range.start.recordedAt, range.end.recordedAt, flowRows); return r == null ? null : r * 100; }()) : null
    };
  }
  function performanceTable(rows, flows, now) {
    return ['1D', '7D', '30D', '90D', '1A', 'TUDO'].map(function (h) { return periodPerformance(rows, flows, h, now); });
  }

  function position(t, name, type, quantity, averagePrice, currentPrice, opts) {
    opts = opts || {};
    var known = opts.costKnown !== false;
    var current = quantity * currentPrice;
    var invested = known ? quantity * averagePrice : null;
    return {
      ticker: ticker(t), name: String(name || t || ''), type: type, quantity: quantity,
      averagePrice: averagePrice, currentPrice: currentPrice, invested: invested, current: current,
      profit: known ? current - invested : null,
      profitability: known && invested > 0 ? ((current - invested) / invested) * 100 : null,
      allocation: 0, costKnown: known, priceQuality: opts.priceQuality || 'stored', closedAt: opts.closedAt || undefined
    };
  }
  function calculatePositions(assets, costConfirmed) {
    var out = [], totalCurrent = 0, totalInvested = 0, partial = false;
    (assets || []).forEach(function (a) {
      var q = +a.quantity, avg = +a.averagePrice, price = +a.currentPrice;
      var known = q <= 0 || avg > 0 || !!costConfirmed;
      var p = position(a.ticker, a.name, a.type, q, avg, price, { costKnown: known, priceQuality: a.priceQuality, closedAt: a.closedAt });
      out.push(p); totalCurrent += p.current;
      if (known) totalInvested += p.invested; else partial = true;
    });
    out.forEach(function (p) { p.allocation = totalCurrent ? (p.current / totalCurrent) * 100 : 0; });
    return { assets: out, totals: { invested: totalInvested, current: totalCurrent, profit: totalCurrent - totalInvested, profitability: totalInvested > 0 ? ((totalCurrent - totalInvested) / totalInvested) * 100 : null, count: out.length, costPartial: partial } };
  }
  function priceQuality(viewPrice, remote, now) {
    if (!finite(viewPrice) || viewPrice <= 0 || !remote || !finite(remote.currentPrice) || remote.currentPrice <= 0) return 'invalid';
    if (viewPrice !== remote.currentPrice) return 'live_likely';
    return finite(remote.updatedAt) && now - remote.updatedAt > STALE_PRICE_MS ? 'stale' : 'stored';
  }
  function worstPriceQuality(list) {
    var rank = { live_likely: 0, stored: 1, stale: 2, imported: 1, invalid: 3 }, worst = 'live_likely';
    (list || []).forEach(function (q) { if ((rank[q] || 0) > (rank[worst] || 0)) worst = q; });
    return worst;
  }
  function closeEnough(a, b) { return finite(a) && finite(b) && Math.abs(a - b) <= 1e-9 + 1e-9 * Math.max(Math.abs(a), Math.abs(b)); }
  function validateView(view, remoteAssets, now) {
    var errors = [], warnings = [], differences = [], seen = Object.create(null), remote = remoteAssets || {};
    if (!view || view.filter !== 'ALL') errors.push('Selecione o filtro Todos.');
    var rows = view && Array.isArray(view.assets) ? view.assets : [];
    rows.forEach(function (a) {
      var t = ticker(a.ticker), r = remote[t] || remote[a.ticker];
      if (!t || seen[t]) errors.push('Ticker vazio ou duplicado.'); seen[t] = true;
      if (a.type !== 'CRYPTO' && a.type !== 'STOCK') errors.push('Tipo inválido: ' + t);
      if (!finite(a.quantity) || a.quantity < 0) errors.push('Quantidade inválida: ' + t);
      var fields = [];
      if (!r) fields.push('ausente no Firebase');
      else {
        if (!closeEnough(a.quantity, r.quantity)) fields.push('quantity');
        if (!closeEnough(a.averagePrice, r.avgPrice)) fields.push('averagePrice/avgPrice');
        if (a.type !== String(r.type || '').toUpperCase()) fields.push('type');
        if (!!a.closedAt !== !!r.closedAt) fields.push('closedAt');
      }
      if (fields.length) differences.push(t + ' (' + fields.join(', ') + ')');
      var q = priceQuality(+a.currentPrice, r, now);
      a.priceQuality = q;
      if (a.quantity > 0 && q === 'invalid') errors.push('Preço inválido: ' + t);
      if (a.quantity > 0 && +a.averagePrice <= 0) warnings.push({ type: 'zero_cost', ticker: t });
      if (q === 'stale') warnings.push({ type: 'stale', ticker: t });
    });
    Object.keys(remote).forEach(function (k) { if (!seen[ticker(k)]) differences.push(ticker(k) + ' (ausente na visão exportada)'); });
    if (differences.length) errors.unshift('Carteira divergente do Firebase: ' + differences.join(' · ') + '.');
    return { ok: !errors.length, errors: errors, warnings: warnings, view: view };
  }
  function movementTotals(movements, ti, tf) {
    var bought = {}, sold = {};
    (movements || []).forEach(function (m) {
      if (!countsMovement(m) || !finite(m.date) || m.date <= ti || m.date > tf || !m.ticker) return;
      var t = ticker(m.ticker), q = Math.abs(+m.quantity || 0);
      if (m.type === 'compra') bought[t] = (bought[t] || 0) + q;
      if (m.type === 'venda') sold[t] = (sold[t] || 0) + q;
    });
    return { bought: bought, sold: sold };
  }
  function accumulationTable(a0, a1, movements) {
    var first = {}, last = {}, all = {}, totals = movementTotals(movements, a0.recordedAt, a1.recordedAt);
    (a0.assets || []).forEach(function (a) { first[ticker(a.ticker)] = a; all[ticker(a.ticker)] = true; });
    (a1.assets || []).forEach(function (a) { last[ticker(a.ticker)] = a; all[ticker(a.ticker)] = true; });
    return Object.keys(all).sort().map(function (t) {
      var x = first[t] || {}, y = last[t] || {}, q0 = +x.quantity || 0, q1 = +y.quantity || 0, p0 = +x.averagePrice || 0, p1 = +y.averagePrice || 0;
      return { ticker: t, previousQuantity: q0, currentQuantity: q1, accumulationPct: q0 ? (q1 / q0 - 1) * 100 : null, previousAveragePrice: p0, currentAveragePrice: p1, averagePriceChangePct: p0 > 0 ? (p1 / p0 - 1) * 100 : null, bought: totals.bought[t] || 0, sold: totals.sold[t] || 0, isNew: !q0, closed: q1 === 0 };
    });
  }
  function parseExportAOA(aoa) {
    if (!Array.isArray(aoa)) throw new Error('Planilha inválida.');
    var meta = String(aoa[1] && aoa[1][0] || '');
    var m = /Exportado em (\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})/.exec(meta);
    var f = /Filtro:\s*([^•]+)/.exec(meta);
    if (!m || !f || f[1].trim().toLowerCase() !== 'todos') throw new Error('Arquivo completo com filtro Todos obrigatório.');
    var exportedAt = Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4] + 3, +m[5]);
    var headerIndex = -1;
    aoa.forEach(function (r, i) { if (headerIndex < 0 && r && r.indexOf('Ativo') >= 0 && r.indexOf('Qtd') >= 0) headerIndex = i; });
    if (headerIndex < 0) throw new Error('Cabeçalho Carteira não localizado.');
    var h = aoa[headerIndex], col = {};
    h.forEach(function (v, i) { col[String(v).trim()] = i; });
    var required = ['Ativo', 'Nome', 'Tipo', 'Preço atual (USD)', 'Qtd', 'Preço médio (USD)'];
    required.forEach(function (k) { if (col[k] == null) throw new Error('Coluna ausente: ' + k); });
    var summary = {};
    aoa.forEach(function (r) { if (r && r.length > 1) summary[String(r[0]).trim()] = r[1]; });
    var assets = [];
    for (var i = headerIndex + 1; i < aoa.length; i++) {
      var r = aoa[i] || [];
      if (String(r[0] || '').trim().toUpperCase() === 'TOTAL') break;
      if (!String(r[col.Ativo] || '').trim()) continue;
      var name = String(r[col.Nome] || ''), closed = / \(encerrada\)$/.test(name);
      if (closed) name = name.replace(/ \(encerrada\)$/, '');
      var type = String(r[col.Tipo] || '').toUpperCase();
      if (type !== 'CRYPTO' && type !== 'STOCK') throw new Error('Tipo inválido.');
      var currentPrice = +r[col['Preço atual (USD)']], quantity = +r[col.Qtd], averagePrice = +r[col['Preço médio (USD)']];
      if (!finite(currentPrice) || !finite(quantity) || quantity < 0 || !finite(averagePrice) || averagePrice < 0) throw new Error('Valores numéricos inválidos.');
      assets.push({ ticker: ticker(r[col.Ativo]), name: name, type: type, currentPrice: currentPrice, quantity: quantity, averagePrice: averagePrice, closedAt: closed ? exportedAt : undefined });
    }
    var totalCurrent = assets.reduce(function (n, a) { return n + a.quantity * a.currentPrice; }, 0);
    var totalInvested = assets.reduce(function (n, a) { return n + a.quantity * a.averagePrice; }, 0);
    function closeSummary(label, actual) { var expected = +summary[label], tolerance = 0.01 + 1e-6 * Math.max(Math.abs(actual), Math.abs(expected)); return finite(expected) && Math.abs(expected - actual) <= tolerance; }
    if (+summary['Nº de ativos'] !== assets.length) throw new Error('Número de ativos diverge do resumo.');
    if (!closeSummary('Valor atual (USD)', totalCurrent)) throw new Error('Valor atual diverge do resumo.');
    if (!closeSummary('Valor investido (USD)', totalInvested)) throw new Error('Valor investido diverge do resumo.');
    return { exportedAt: exportedAt, exportedAtLocal: m.slice(1).join(':'), assets: assets, filter: 'Todos' };
  }

  return {
    DAY: DAY, STALE_PRICE_MS: STALE_PRICE_MS, HORIZONS: HORIZONS, clone: clone, ticker: ticker,
    encodeKey: encodeKey, dateKey: dateKey, bucketKey: bucketKey, bucketSnapshots: bucketSnapshots,
    fnv1a: fnv1a, countsMovement: countsMovement, flowSignature: flowSignature,
    modifiedDietz: modifiedDietz, realizedPnl: realizedPnl, realizedSummary: realizedSummary,
    effectiveSnapshots: effectiveSnapshots, selectHorizon: selectHorizon, periodPerformance: periodPerformance,
    performanceTable: performanceTable, calculatePositions: calculatePositions, priceQuality: priceQuality,
    worstPriceQuality: worstPriceQuality, validateView: validateView, accumulationTable: accumulationTable,
    parseExportAOA: parseExportAOA, manualSnapshotId: manualSnapshotId,
    importedSnapshotId: importedSnapshotId, manualMovementId: manualMovementId,
    syncedMovementId: syncedMovementId, utcStamp: utcStamp
  };
}));
