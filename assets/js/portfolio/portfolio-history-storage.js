(function (root) {
  'use strict';

  var E = root.PortfolioHistoryEngine;
  var REMOVE = { __portfolioHistoryRemove: true };
  var BASE = 'panels/portfolio_history_v1';
  var READ_TIMEOUT = 15000;
  var WRITE_TIMEOUT = 20000;
  var state = {
    ctx: null, db: null, connected: false, offset: 0, assetsRef: null, assetsHandler: null,
    connectedRef: null, connectedHandler: null, debounce: null, confirmTimer: null,
    known: {}, suspects: {}, reconcileCount: 0, syncPromise: null, initialLoaded: false,
    statusHandler: null, largeRemovalConfirm: null
  };

  function finite(v) { return typeof v === 'number' && isFinite(v); }
  function user() { return root.EstudeAuth && root.EstudeAuth.getUser ? root.EstudeAuth.getUser() : null; }
  function validUser(u) { return !!(u && u.id && !u.anonymous); }
  function makeCtx() {
    var u = user();
    return validUser(u) ? { uid: u.id, gen: root.EstudeAuth.getSessionGeneration() } : null;
  }
  function isCurrent(ctx) {
    var u = user();
    return !!(ctx && validUser(u) && u.id === ctx.uid && root.EstudeAuth.getSessionGeneration() === ctx.gen);
  }
  function notify(kind, message) { if (state.statusHandler) state.statusHandler({ kind: kind, message: message, reconcileCount: state.reconcileCount }); }
  function withTimeout(promise, ms, message) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = root.setTimeout(function () { if (!done) { done = true; reject(new Error(message)); } }, ms);
      promise.then(function (v) { if (!done) { done = true; root.clearTimeout(timer); resolve(v); } }, function (e) { if (!done) { done = true; root.clearTimeout(timer); reject(e); } });
    });
  }
  function clean(value) {
    if (value == null) return undefined;
    if (typeof value === 'number') { if (!finite(value)) throw new Error('Número não finito.'); return value; }
    if (typeof value !== 'object') return value;
    var out = Array.isArray(value) ? [] : {};
    Object.keys(value).forEach(function (k) {
      var v = clean(value[k]);
      if (v !== undefined && (!(typeof v === 'object') || Object.keys(v).length)) out[k] = v;
    });
    return Object.keys(out).length ? out : undefined;
  }
  function patch(paths) {
    var out = {};
    Object.keys(paths || {}).forEach(function (k) {
      var v = paths[k];
      if (v === undefined) return;
      if (v === REMOVE) { out[k] = null; return; }
      if (typeof v === 'number' && !finite(v)) throw new Error('Número não finito.');
      out[k] = v;
    });
    return out;
  }
  function rootRef(ctx) { return state.db.ref('users/' + ctx.uid + '/' + BASE); }
  function assetsPath(ctx) { return state.db.ref('users/' + ctx.uid + '/carteira/assets'); }
  function serverNow() { return Date.now() + (state.offset || 0); }

  function readUsable(ctx) {
    if (!isCurrent(ctx) || !state.db || !state.connected) return Promise.reject(new Error('Conexão indisponível.'));
    var ref = assetsPath(ctx);
    if (typeof ref.get !== 'function') return Promise.reject(new Error('Leitura confirmada indisponível neste SDK.'));
    return withTimeout(ref.get(), READ_TIMEOUT, 'Leitura remota não confirmada.').then(function (snap) {
      if (!isCurrent(ctx) || !state.connected) throw new Error('Sessão ou conexão mudou durante a leitura.');
      return snap && snap.val ? (snap.val() || {}) : {};
    });
  }
  function querySynced(ctx) {
    return rootRef(ctx).child('movements').orderByKey().startAt('l~').endAt('l~').get().then(function (snap) {
      if (!isCurrent(ctx)) throw new Error('Sessão alterada.');
      var rows = snap.val() || {};
      Object.keys(rows).forEach(function (k) { state.known[k] = rows[k]; });
      state.initialLoaded = true;
    });
  }
  function mapLots(remote) {
    var out = {}, invalid = 0, reconciliations = {};
    Object.keys(remote || {}).forEach(function (rawTicker) {
      var asset = remote[rawTicker] || {}, t = E.ticker(rawTicker), lots = asset.lots || {}, sum = 0, has = false;
      Object.keys(lots).forEach(function (lotId) {
        var l = lots[lotId] || {}, q = +l.quantity, price = +l.price, date = +l.date;
        if (!finite(q) || q === 0 || !finite(price) || price < 0 || !finite(date) || date <= 0) { invalid++; return; }
        has = true; sum += q;
        var key = E.syncedMovementId(t, lotId);
        out[key] = {
          id: key, schemaVersion: 1, kind: 'sync', type: q < 0 ? 'venda' : 'compra', ticker: t,
          name: String(asset.name || t), assetType: asset.type === 'STOCK' ? 'STOCK' : 'CRYPTO',
          quantity: Math.abs(q), price: price, valueUsd: Math.abs(q) * price, date: date,
          dateKey: E.dateKey(date), origin: 'carteira', source: clean({ ticker: t, lotId: lotId, avgPrice: finite(+l.avgPrice) ? +l.avgPrice : undefined }),
          realizedPnl: q < 0 && finite(+l.avgPrice) ? Math.abs(q) * (price - (+l.avgPrice)) : undefined,
          financialOrigin: 'nao_classificada', initialMigration: /^mig_/.test(lotId) || undefined
        };
      });
      var remoteQty = +asset.quantity;
      reconciliations[E.encodeKey(t)] = { remoteQty: finite(remoteQty) ? remoteQty : 0, sumLotsQty: sum, status: !has ? 'no_lots' : (Math.abs(sum - remoteQty) <= 1e-8 ? 'ok' : 'mismatch'), checkedAt: serverNow() };
    });
    return { rows: out, invalid: invalid, reconciliation: reconciliations };
  }
  function sameSource(a, b) {
    return a && b && a.type === b.type && a.quantity === b.quantity && a.price === b.price && a.date === b.date &&
      ((a.source && a.source.avgPrice) == null ? null : a.source.avgPrice) === ((b.source && b.source.avgPrice) == null ? null : b.source.avgPrice);
  }
  function runLimited(tasks, limit) {
    var next = 0;
    function worker() {
      if (next >= tasks.length) return Promise.resolve();
      var task = tasks[next++];
      return task().then(worker);
    }
    var all = [];
    for (var i = 0; i < Math.min(limit, tasks.length); i++) all.push(worker());
    return Promise.all(all);
  }
  function setIfAbsent(ref, record, ctx) {
    return ref.transaction(function (cur) { return cur !== null ? undefined : clean(record); }, undefined, false).then(function (result) {
      if (!isCurrent(ctx)) throw new Error('Sessão alterada.');
      return !!result.committed;
    });
  }
  function reconcile(ctx, mapped) {
    var tasks = Object.keys(mapped.reconciliation).map(function (key) {
      return function () {
        var ref = rootRef(ctx).child('reconciliation/' + key), next = mapped.reconciliation[key];
        return ref.get().then(function (snap) {
          if (!isCurrent(ctx)) throw new Error('Sessão alterada.');
          var old = snap.val();
          if (old && old.status === next.status && old.remoteQty === next.remoteQty && old.sumLotsQty === next.sumLotsQty) return;
          return ref.set(clean(next));
        });
      };
    });
    return runLimited(tasks, 5);
  }
  function confirmRemovals(ctx, mapped, remote) {
    var now = Date.now(), missing = [];
    Object.keys(state.known).forEach(function (key) {
      if (mapped.rows[key] || state.known[key].removedFromSourceAt) { delete state.suspects[key]; return; }
      var suspect = state.suspects[key];
      if (!suspect) state.suspects[key] = { first: now };
      else if (now - suspect.first >= 5000) missing.push(key);
    });
    state.reconcileCount = mapped.invalid + Object.keys(state.suspects).length;
    if (!missing.length || !Object.keys(remote || {}).length) return Promise.resolve();
    if (missing.length > Object.keys(state.known).length * 0.5 && !(state.largeRemovalConfirm && state.largeRemovalConfirm(missing.length))) {
      notify('warning', missing.length + ' exclusões exigem confirmação explícita.');
      return Promise.resolve();
    }
    var updates = {};
    missing.forEach(function (key) {
      var old = state.known[key], t = old && old.ticker;
      updates['movements/' + key + '/removedFromSourceAt'] = serverNow();
      updates['movements/' + key + '/removalScope'] = remote[t] ? 'lot' : 'asset';
    });
    return rootRef(ctx).update(patch(updates)).then(function () {
      missing.forEach(function (key) { state.known[key].removedFromSourceAt = updates['movements/' + key + '/removedFromSourceAt']; delete state.suspects[key]; });
    });
  }
  function syncLots(force) {
    if (state.syncPromise) return state.syncPromise;
    var ctx = state.ctx;
    if (!ctx || !isCurrent(ctx)) return Promise.reject(new Error('Autenticação necessária.'));
    state.syncPromise = (state.initialLoaded ? Promise.resolve() : querySynced(ctx)).then(function () {
      return readUsable(ctx);
    }).then(function (remote) {
      var mapped = mapLots(remote), tasks = [];
      Object.keys(mapped.rows).forEach(function (key) {
        var next = mapped.rows[key], old = state.known[key];
        if (!old) tasks.push(function () {
          return setIfAbsent(rootRef(ctx).child('movements/' + key), next, ctx).then(function () { state.known[key] = next; });
        });
        else if (!sameSource(old, next)) tasks.push(function () {
          return rootRef(ctx).child('movements/' + key).update({ sourceChangedAt: serverNow() }).then(function () { old.sourceChangedAt = serverNow(); });
        });
      });
      return runLimited(tasks, 5).then(function () { return confirmRemovals(ctx, mapped, remote); }).then(function () { return reconcile(ctx, mapped); }).then(function () {
        var settings = { schemaVersion: 1, lastSyncAt: serverNow(), initialImportDone: true };
        return rootRef(ctx).child('settings').update(settings).then(function () { notify('ok', force ? 'Sincronização concluída.' : ''); return remote; });
      });
    }).catch(function (err) { notify('error', err.message || 'Falha de sincronização.'); throw err; }).then(function (v) { state.syncPromise = null; return v; }, function (e) { state.syncPromise = null; throw e; });
    return state.syncPromise;
  }
  function scheduleSync(delay) {
    if (state.debounce) root.clearTimeout(state.debounce);
    state.debounce = root.setTimeout(function () { state.debounce = null; syncLots(false).catch(function () {}); }, delay == null ? 5000 : delay);
  }
  function detach() {
    if (state.debounce) root.clearTimeout(state.debounce);
    if (state.confirmTimer) root.clearTimeout(state.confirmTimer);
    if (state.assetsRef && state.assetsHandler) state.assetsRef.off('value', state.assetsHandler);
    if (state.connectedRef && state.connectedHandler) state.connectedRef.off('value', state.connectedHandler);
    state.ctx = null; state.db = null; state.connected = false; state.offset = 0;
    state.assetsRef = state.assetsHandler = state.connectedRef = state.connectedHandler = null;
    state.known = {}; state.suspects = {}; state.reconcileCount = 0; state.syncPromise = null; state.initialLoaded = false;
    notify('reset', '');
  }
  function attach(ctx, db) {
    detach(); state.ctx = ctx; state.db = db;
    state.connectedRef = db.ref('.info/connected');
    state.connectedHandler = function (snap) { state.connected = snap.val() === true; notify(state.connected ? 'online' : 'offline', state.connected ? '' : 'Offline: gravações desabilitadas.'); };
    state.connectedRef.on('value', state.connectedHandler);
    db.ref('.info/serverTimeOffset').get().then(function (snap) { if (isCurrent(ctx) && finite(snap.val())) state.offset = snap.val(); }).catch(function () {});
    state.assetsRef = assetsPath(ctx);
    state.assetsHandler = function () { if (isCurrent(ctx)) scheduleSync(5000); };
    state.assetsRef.on('value', state.assetsHandler);
    root.setTimeout(function () { if (isCurrent(ctx)) scheduleSync(0); }, 3000);
  }
  function start() {
    var ctx = makeCtx();
    if (!ctx) { detach(); return Promise.resolve(false); }
    return root.EstudeAuth.getDatabase().then(function (db) {
      if (!db || !isCurrent(ctx)) return false;
      attach(ctx, db); return true;
    });
  }
  function list(path) {
    var ctx = state.ctx;
    if (!ctx || !isCurrent(ctx)) return Promise.reject(new Error('Autenticação necessária.'));
    return rootRef(ctx).child(path).get().then(function (snap) { if (!isCurrent(ctx)) throw new Error('Sessão alterada.'); return snap.val() || {}; });
  }
  function loadHistory() {
    return Promise.all([list('snapshots'), list('movements'), list('settings')]).then(function (rows) { return { snapshots: rows[0], movements: rows[1], settings: rows[2] }; });
  }
  function loadSnapshotAssets(id) { return list('snapshotAssets/' + id); }
  function writePaths(paths, timeoutMessage) {
    var ctx = state.ctx;
    if (!ctx || !isCurrent(ctx) || !state.connected) return Promise.reject(new Error('Conexão indisponível.'));
    return withTimeout(rootRef(ctx).update(patch(paths)), WRITE_TIMEOUT, timeoutMessage || 'Gravação não confirmada.').then(function (v) { if (!isCurrent(ctx)) throw new Error('Sessão alterada.'); return v; });
  }
  function saveSnapshot(snapshot, assets, replacedId) {
    var paths = {}, id = snapshot.id;
    paths['snapshots/' + id] = clean(snapshot);
    Object.keys(assets || {}).forEach(function (key) { paths['snapshotAssets/' + id + '/' + key] = clean(assets[key]); });
    paths['settings/lastSnapshotAt'] = snapshot.recordedAt;
    paths['settings/schemaVersion'] = 1;
    if (replacedId) { paths['snapshots/' + replacedId + '/deletedAt'] = serverNow(); paths['snapshots/' + replacedId + '/deleteReason'] = 'replaced'; }
    return writePaths(paths);
  }
  function importSnapshot(snapshot, assets) {
    var ctx = state.ctx, id = snapshot.id, assetPaths = {};
    Object.keys(assets).forEach(function (k) { assetPaths['snapshotAssets/' + id + '/' + k] = clean(assets[k]); });
    return writePaths(assetPaths).then(function () {
      return rootRef(ctx).child('snapshots/' + id).transaction(function (cur) { return cur !== null ? undefined : clean(snapshot); }, undefined, false);
    }).then(function (r) { return { imported: !!r.committed, duplicate: !r.committed }; });
  }
  function saveMovement(m) { var p = {}; p['movements/' + m.id] = clean(m); return writePaths(p); }
  function softDelete(kind, id, reason) { var p = {}; p[kind + '/' + id + '/deletedAt'] = serverNow(); p[kind + '/' + id + '/deleteReason'] = reason || 'user'; return writePaths(p); }
  function restore(kind, id) { var p = {}; p[kind + '/' + id + '/deletedAt'] = REMOVE; p[kind + '/' + id + '/deleteReason'] = REMOVE; return writePaths(p); }
  function setEdit(id, edit) { var p = {}; p['snapshots/' + id + '/edit'] = clean(edit); return writePaths(p); }
  function revertEdit(id) { var p = {}; p['snapshots/' + id + '/edit'] = REMOVE; return writePaths(p); }
  function movementPatch(id, fields) { var p = {}; Object.keys(fields).forEach(function (k) { p['movements/' + id + '/' + k] = fields[k]; }); return writePaths(p); }
  function snapshotPatch(id, fields) { var p = {}; Object.keys(fields).forEach(function (k) { p['snapshots/' + id + '/' + k] = fields[k]; }); return writePaths(p); }

  var api = {
    REMOVE: REMOVE, clean: clean, patch: patch, start: start, detach: detach, isCurrent: isCurrent,
    getContext: function () { return state.ctx; }, isConnected: function () { return state.connected; }, now: serverNow,
    readUsableAssets: function () { return readUsable(state.ctx); }, syncLots: syncLots, loadHistory: loadHistory,
    loadSnapshotAssets: loadSnapshotAssets, saveSnapshot: saveSnapshot, importSnapshot: importSnapshot,
    saveMovement: saveMovement, softDelete: softDelete, restore: restore, setEdit: setEdit,
    revertEdit: revertEdit, movementPatch: movementPatch, snapshotPatch: snapshotPatch,
    setStatusHandler: function (fn) { state.statusHandler = fn; },
    setLargeRemovalConfirm: function (fn) { state.largeRemovalConfirm = fn; }
  };
  root.PortfolioHistoryStorage = api;
}(window));
