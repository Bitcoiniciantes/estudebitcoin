/* Simulador de Alavancagem 2.0 — motor puro, sem DOM ou rede. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.LeverageSimulatorV2Engine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function finite(v) { return typeof v === 'number' && Number.isFinite(v); }
  function sum(list, fn) { return list.reduce(function (n, item) { return n + fn(item); }, 0); }
  function position(orders) {
    var value = sum(orders, function (o) { return o.value; });
    var quantity = sum(orders, function (o) { return o.value / o.price; });
    return { value: value, quantity: quantity, average: quantity > 0 ? value / quantity : null };
  }
  function liquidation(p, deposit, side, mmr, costs) {
    if (!p.quantity || !p.average) return null;
    var threshold = p.value * mmr;
    var term = (threshold - deposit + costs) / p.quantity;
    var raw = side === 'SHORT' ? p.average - term : p.average + term;
    return raw > 0 && finite(raw) ? raw : null;
  }
  function pnl(p, price, side) {
    if (!p.quantity || !p.average) return 0;
    return (side === 'SHORT' ? p.average - price : price - p.average) * p.quantity;
  }
  function normalize(raw) {
    var errors = [];
    var deposit = Number(raw.deposit), leverage = Number(raw.leverage), currentPrice = Number(raw.currentPrice);
    var side = raw.side === 'SHORT' ? 'SHORT' : 'LONG';
    var mmr = raw.mmr == null ? 0 : Number(raw.mmr), costs = raw.costs == null ? 0 : Number(raw.costs);
    if (!finite(deposit) || deposit <= 0) errors.push('Depósito inválido.');
    if (!finite(leverage) || leverage < 1) errors.push('Alavancagem inválida.');
    if (!finite(currentPrice) || currentPrice <= 0) errors.push('Cotação indisponível.');
    if (!finite(mmr) || mmr < 0 || mmr >= 1) errors.push('MMR inválida.');
    if (!finite(costs) || costs < 0) errors.push('Custos inválidos.');
    var orders = Array.isArray(raw.orders) ? raw.orders.map(function (o, i) {
      var order = { id: String(o.id || i + 1), price: Number(o.price), value: Number(o.value), status: o.status === 'EXECUTED' ? 'EXECUTED' : 'PENDING' };
      if (!finite(order.price) || !finite(order.value) || order.price < 0 || order.value < 0 || (order.status === 'EXECUTED' && (order.price === 0 || order.value === 0))) errors.push('Ordem ' + (i + 1) + ' inválida.');
      return order;
    }) : [];
    return { errors: errors, deposit: deposit, leverage: leverage, currentPrice: currentPrice, side: side, mmr: mmr, costs: costs, orders: orders };
  }
  function calculate(raw) {
    var x = normalize(raw);
    if (x.errors.length) return { ok: false, errors: x.errors };
    var executed = x.orders.filter(function (o) { return o.status === 'EXECUTED'; });
    var drafts = x.orders.filter(function (o) { return o.status === 'PENDING' && (o.price === 0 || o.value === 0); });
    var pending = x.orders.filter(function (o) { return o.status === 'PENDING' && o.price > 0 && o.value > 0; });
    var current = position(executed), projected = position(executed.concat(pending));
    var currentPnl = pnl(current, x.currentPrice, x.side);
    var equity = x.deposit + currentPnl - x.costs;
    var capacity = x.deposit * x.leverage;
    var currentLiq = liquidation(current, x.deposit, x.side, x.mmr, x.costs);
    var projectedLiq = liquidation(projected, x.deposit, x.side, x.mmr, x.costs);
    var ordered = pending.slice().sort(function (a, b) { return x.side === 'SHORT' ? a.price - b.price : b.price - a.price; });
    var running = executed.slice(), issue = null, steps = [], orderLeverages = Object.create(null);
    var currentLeverage = (current.quantity > 0 && equity > 0) ? (current.quantity * x.currentPrice) / equity : null;
    // A grade projetada começa na cotação atual, não em um preço já ultrapassado.
    var crossed = ordered.find(function (o) { return x.side === 'SHORT' ? o.price <= x.currentPrice : o.price >= x.currentPrice; });
    var currentBreach = current.quantity > 0 && (equity <= 0 || (currentLiq !== null && (x.side === 'SHORT' ? x.currentPrice >= currentLiq : x.currentPrice <= currentLiq)));
    if (currentBreach) issue = { orderId: null, reason: 'CURRENT_LIQUIDATION' };
    else if (crossed) issue = { orderId: crossed.id, reason: 'PRICE_REACHED' };
    var blocked = !!issue;
    ordered.forEach(function (order) {
      if (blocked) { orderLeverages[order.id] = { status: 'UNAVAILABLE' }; return; }
      var before = position(running), equityAtOrder = x.deposit + pnl(before, order.price, x.side) - x.costs;
      var liqBefore = liquidation(before, x.deposit, x.side, x.mmr, x.costs);
      var liquidationBeforeOrder = before.quantity > 0 && (x.side === 'SHORT' ? liqBefore !== null && liqBefore <= order.price : liqBefore !== null && liqBefore >= order.price);
      var after = position(running.concat([order]));
      var requiredMargin = after.value / x.leverage;
      var insufficientMargin = after.value > capacity || equityAtOrder < requiredMargin;
      var leverageAfter = equityAtOrder > 0 ? (after.quantity * order.price) / equityAtOrder : null;
      var step = { id: order.id, price: order.price, equity: equityAtOrder, requiredMargin: requiredMargin, liquidation: liqBefore, liquidationBeforeOrder: liquidationBeforeOrder, insufficientMargin: insufficientMargin, leverageAfter: leverageAfter, marketValueAfter: after.quantity * order.price };
      steps.push(step);
      if (liquidationBeforeOrder || insufficientMargin || equityAtOrder <= 0) {
        issue = { orderId: order.id, reason: liquidationBeforeOrder || equityAtOrder <= 0 ? 'LIQUIDATION' : 'MARGIN' };
        orderLeverages[order.id] = { status: 'UNAVAILABLE', leverage: leverageAfter };
        blocked = true;
      } else {
        orderLeverages[order.id] = { status: 'OK', leverage: leverageAfter };
        running.push(order);
      }
    });
    if (!issue && projected.value > capacity) issue = { orderId: null, reason: 'MARGIN' };
    // Se a grade ficou inviável por capacidade após o loop, pendentes viáveis antes precisam ser marcadas? 
    // Mantém coerência: se issue global por MARGIN sem orderId, marca pendentes não executáveis como indisponíveis.
    if (issue && issue.reason === 'MARGIN' && issue.orderId == null) {
      ordered.forEach(function (o) { if (!orderLeverages[o.id]) orderLeverages[o.id] = { status: 'UNAVAILABLE' }; });
    }
    var validProjected = !issue && drafts.length === 0;
    var liqDistance = validProjected && projectedLiq !== null ? (x.side === 'SHORT' ? (projectedLiq - x.currentPrice) / x.currentPrice : (x.currentPrice - projectedLiq) / x.currentPrice) * 100 : null;
    return {
      ok: true, input: x, executed: executed, pending: pending, drafts: drafts, current: current, projected: projected,
      currentPnl: currentPnl, equity: equity, capacity: capacity, currentLiquidation: currentLiq,
      projectedLiquidation: validProjected ? projectedLiq : null, validProjected: validProjected,
      liquidationDistancePct: liqDistance, liquidationDistanceUsd: validProjected && projectedLiq !== null ? Math.abs(x.currentPrice - projectedLiq) : null,
      issue: issue, steps: steps, orderLeverages: orderLeverages, currentLeverage: currentLeverage
    };
  }
  /*
   * fills: ordens PENDENTES que já foram atingidas pela cotação e podem ser
   * convertidas automaticamente, na sequência correta (a mais próxima da
   * cotação primeiro). Usa exatamente as mesmas fórmulas de margem e
   * liquidação validadas em calculate(); a primeira ordem sem margem ou com
   * risco de liquidação interrompe a sequência.
   */
  function fills(raw, price) {
    var x = normalize(raw);
    if (x.errors.length) return { filled: [], blocked: null };
    var now = Number(price);
    if (!finite(now) || now <= 0) now = x.currentPrice;
    var capacity = x.deposit * x.leverage;
    var executed = x.orders.filter(function (o) { return o.status === 'EXECUTED'; });
    var current = position(executed);
    var currentLiq = liquidation(current, x.deposit, x.side, x.mmr, x.costs);
    var equityNow = x.deposit + pnl(current, now, x.side) - x.costs;
    var breached = current.quantity > 0 && (equityNow <= 0 || (currentLiq !== null && (x.side === 'SHORT' ? now >= currentLiq : now <= currentLiq)));
    if (breached) return { filled: [], blocked: { orderId: null, reason: 'CURRENT_LIQUIDATION' } };
    var candidates = x.orders.filter(function (o) {
      return o.status === 'PENDING' && o.price > 0 && o.value > 0 &&
        (x.side === 'SHORT' ? now >= o.price : now <= o.price);
    });
    candidates.sort(function (a, b) { return x.side === 'SHORT' ? a.price - b.price : b.price - a.price; });
    var running = executed.slice(), filled = [], blocked = null;
    candidates.forEach(function (order) {
      if (blocked) return;
      var before = position(running);
      var equityAtOrder = x.deposit + pnl(before, order.price, x.side) - x.costs;
      var liqBefore = liquidation(before, x.deposit, x.side, x.mmr, x.costs);
      var liquidationBeforeOrder = before.quantity > 0 && (x.side === 'SHORT' ? liqBefore !== null && liqBefore <= order.price : liqBefore !== null && liqBefore >= order.price);
      var after = position(running.concat([order]));
      var requiredMargin = after.value / x.leverage;
      if (liquidationBeforeOrder || equityAtOrder <= 0 || after.value > capacity || equityAtOrder < requiredMargin) {
        blocked = { orderId: order.id, reason: liquidationBeforeOrder || equityAtOrder <= 0 ? 'LIQUIDATION' : 'MARGIN' };
        return;
      }
      running.push(order);
      filled.push(order.id);
    });
    return { filled: filled, blocked: blocked };
  }
  return { calculate: calculate, fills: fills };
});
