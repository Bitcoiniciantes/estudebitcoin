import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { calculate } = require('../assets/js/leverage-simulator-v2-engine.js');

const reference = {
  deposit: 3000, leverage: 5, currentPrice: 59609.53, side: 'LONG', mmr: 0, costs: 0,
  orders: [
    { id: '1', price: 65919, value: 2300, status: 'EXECUTED' },
    { id: '2', price: 59000, value: 1000, status: 'PENDING' },
    { id: '3', price: 56000, value: 2000, status: 'PENDING' },
    { id: '4', price: 52000, value: 2000, status: 'PENDING' }
  ]
};
function near(actual, expected, epsilon = 1e-8) { assert.ok(Math.abs(actual - expected) < epsilon, `${actual} != ${expected}`); }

test('cenário aprovado LONG preserva precisão antes da apresentação', () => {
  const r = calculate(reference);
  assert.equal(r.ok, true); assert.equal(r.validProjected, true); assert.equal(r.issue, null);
  near(r.equity, 2779.854351552663); near(r.currentPnl, -220.14564844733692);
  near(r.current.value, 2300); near(r.projected.value, 7300);
  near(r.capacity, 15000); near(r.projected.average, 57929.02189086653);
  near(r.projectedLiquidation, 34122.57453845562); near(r.liquidationDistancePct, 42.75651135236996);
});

test('ordem pendente não entra em P&L ou patrimônio atual', () => {
  const r = calculate({ ...reference, orders: [reference.orders[1]] });
  assert.equal(r.current.value, 0); assert.equal(r.currentPnl, 0); assert.equal(r.equity, 3000);
  assert.equal(r.projected.value, 1000);
});

test('LONG bloqueia grade ao liquidar antes da próxima ordem', () => {
  const r = calculate({ deposit: 1000, leverage: 10, currentPrice: 100, side: 'LONG', mmr: 0, costs: 0,
    orders: [{ id: 'a', price: 100, value: 9000, status: 'EXECUTED' }, { id: 'b', price: 88, value: 100, status: 'PENDING' }] });
  assert.equal(r.validProjected, false); assert.equal(r.issue.orderId, 'b'); assert.equal(r.issue.reason, 'LIQUIDATION');
});

test('SHORT avalia pendências em movimento adverso ascendente', () => {
  const r = calculate({ deposit: 3000, leverage: 5, currentPrice: 60000, side: 'SHORT', mmr: 0, costs: 0,
    orders: [{ id: 'a', price: 59000, value: 1000, status: 'EXECUTED' }, { id: 'b', price: 62000, value: 1000, status: 'PENDING' }, { id: 'c', price: 65000, value: 1000, status: 'PENDING' }] });
  assert.equal(r.ok, true); assert.deepEqual(r.steps.map(s => s.id), ['b', 'c']);
  assert.ok(r.projectedLiquidation > r.input.currentPrice);
});

test('capacidade nominal insuficiente invalida projeção', () => {
  const r = calculate({ ...reference, leverage: 2 });
  assert.equal(r.validProjected, false); assert.equal(r.projectedLiquidation, null);
});

test('rascunho pendente preserva patrimônio/P&L e não valida projeção incompleta', () => {
  const base=calculate(reference);
  const r=calculate({...reference,orders:[...reference.orders,{id:'draft',price:58000,value:0,status:'PENDING'}]});
  assert.equal(r.ok,true); assert.equal(r.drafts.length,1); near(r.equity,base.equity); near(r.currentPnl,base.currentPnl);
  assert.equal(r.projected.value,base.projected.value); assert.equal(r.validProjected,false); assert.equal(r.projectedLiquidation,null);
});
test('LONG bloqueia ordem pendente acima ou igual à cotação sem alterar status', () => {
  for(const price of [60000,59609.53]) {
    const orders=[reference.orders[0],{id:'bad',price,value:1000,status:'PENDING'}];
    const r=calculate({...reference,orders}); assert.equal(r.ok,true); assert.equal(r.issue.reason,'PRICE_REACHED');
    assert.equal(r.validProjected,false); assert.equal(r.projectedLiquidation,null); assert.equal(r.current.value,2300); assert.equal(orders[1].status,'PENDING');
  }
});
test('SHORT bloqueia ordem pendente abaixo ou igual à cotação', () => {
  for(const price of [59000,59609.53]) {
    const r=calculate({...reference,side:'SHORT',orders:[reference.orders[0],{id:'bad',price,value:1000,status:'PENDING'}]});
    assert.equal(r.issue.reason,'PRICE_REACHED'); assert.equal(r.projectedLiquidation,null);
  }
});
test('posição já liquidada não apresenta falsa margem de segurança', () => {
  for(const [side,price] of [['LONG',80],['SHORT',120]]) {
    const r=calculate({deposit:1000,leverage:10,currentPrice:price,side,orders:[{id:'a',price:100,value:9000,status:'EXECUTED'}]});
    assert.equal(r.issue.reason,'CURRENT_LIQUIDATION'); assert.equal(r.validProjected,false); assert.equal(r.liquidationDistancePct,null);
  }
});
test('excluir todas as ordens preserva depósito e capacidade',()=>{
  const r=calculate({...reference,orders:[]}); assert.equal(r.ok,true); assert.equal(r.equity,3000); assert.equal(r.current.value,0); assert.equal(r.projectedLiquidation,null);
});
