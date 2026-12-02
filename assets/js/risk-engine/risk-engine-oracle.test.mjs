/**
 * Oracle numérico + casos de referência obrigatórios — Risk Engine (BLOCO 1).
 *
 * Regra: o ORÁCULO pertence a este arquivo e NÃO ao motor. Ele resolve
 * numericamente a raiz de `Equity(P) - Q * P * mmr = 0` por busca binária
 * (equity e manutenção são lineares/monotônicas em P). O motor não importa
 * este arquivo nem a forma fechada; apenas consome o contrato.
 *
 * Casos obrigatórios do BLOCO 1 (com resultados esperados):
 *   LONG  MMR 0%   -> Pliq US$ 40.000,00
 *   SHORT MMR 0%   -> Pliq US$ 80.000,00
 *   LONG  MMR 0,5% -> Pliq US$ 40.201,01
 *   SHORT MMR 0,5% -> Pliq US$ 79.601,99
 *   LONG  MMR 2%   -> Pliq US$ 40.816,33
 *   SHORT MMR 2%   -> Pliq US$ 78.431,37
 *
 * Execução: `node --test assets/js/risk-engine/risk-engine-oracle.test.mjs`
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import RiskEngine from "./risk-engine.js";
import PortfolioEngine from "./risk-portfolio-engine.js";

const { calcularRisco } = RiskEngine;
const Engine = PortfolioEngine;

/* ------------------------------------------------------------------ */
/* Orcáculo numérico: raiz de Equity(P) - Q * P * mmr = 0             */
/* ------------------------------------------------------------------ */

function equityAt(Q, Pmedio, S, f, lado, P) {
  const pnl = lado === "LONG" ? (P - Pmedio) * Q : (Pmedio - P) * Q;
  return S + pnl - f;
}

function maintenanceAt(Q, P, mmr) {
  return Q * P * mmr;
}

function residual({ Q, Pmedio, S, f, lado, mmr }, P) {
  return equityAt(Q, Pmedio, S, f, lado, P) - maintenanceAt(Q, P, mmr);
}

/**
 * Busca binária da raiz de F(P) = Equity(P) - Q * P * mmr.
 * LONG:  F crescente em P. SHORT: F decrescente em P.
 * Retorna 0 quando a raiz é <= 0 (posição inatingível).
 */
function oracleRoot({ Q, Pmedio, S, f, lado, mmr }) {
  const c = lado === "LONG" ? S - f - Q * Pmedio : S - f + Q * Pmedio;
  const k = lado === "LONG" ? Q * (1 - mmr) : Q * (1 + mmr);
  const F = (P) => (lado === "LONG" ? c + k * P : c - k * P);
  const F0 = F(0);
  const raizNaoPositiva = lado === "LONG" ? F0 >= 0 : F0 <= 0;
  if (raizNaoPositiva) return 0;
  let lo = 0;
  let hi = Math.max(1, Pmedio * 2, Math.abs(S) + 1, Math.abs(Q * Pmedio) + 1);
  const fhi = F(hi);
  if ((lado === "LONG" && fhi < 0) || (lado === "SHORT" && fhi > 0)) {
    let h = hi;
    while ((lado === "LONG" ? F(h) < 0 : F(h) > 0)) h *= 2;
    hi = h;
  }
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = F(mid);
    const sameSign = lado === "LONG" ? F(lo) < 0 === fm < 0 : F(lo) > 0 === fm > 0;
    if (sameSign) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function approx(a, b, tol = 1e-6) {
  return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
}

function inputBase(over = {}) {
  return {
    moedaConta: "USD",
    saldoCorretora: 3000,
    alavancagem: 5,
    ordens: [{ moeda: "USD", preco: 60000, valor: 9000 }],
    precoAtual: 60000,
    fundingCustoAcumulado: 0,
    mmr: 0,
    lado: "LONG",
    ...over,
  };
}

/* ------------------------------------------------------------------ */
/* 1. Casos de referencia obrigatorios — motor single-asset            */
/* ------------------------------------------------------------------ */

describe("BLOCO 1 — casos de referencia obrigatorios (motor single-asset)", () => {
  it("LONG MMR 0% -> Pliq US$ 40.000,00 (equity 0, SEGURO)", () => {
    const r = calcularRisco(inputBase({ mmr: 0, lado: "LONG" }));
    assert.equal(r.sucesso, true);
    assert.equal(r.precoLiquidacao, 40000);
    assert.equal(r.equityAtual, 3000);
    assert.equal(r.equityLiquidacao, 0);
    assert.equal(r.estadoRisco, "SEGURO");
    assert.ok(approx(r.distanciaLiquidacaoPercentual, (60000 - 40000) / 60000 * 100));
  });

  it("SHORT MMR 0% -> Pliq US$ 80.000,00 (equity 0, SEGURO)", () => {
    const r = calcularRisco(inputBase({ mmr: 0, lado: "SHORT" }));
    assert.equal(r.sucesso, true);
    assert.equal(r.precoLiquidacao, 80000);
    assert.equal(r.equityAtual, 3000);
    assert.equal(r.equityLiquidacao, 0);
    assert.equal(r.estadoRisco, "SEGURO");
  });

  it("LONG MMR 0,5% -> Pliq US$ 40.201,01 (margem de manutencao = Q*precoAtual*mmr)", () => {
    const r = calcularRisco(inputBase({ mmr: 0.005, lado: "LONG" }));
    assert.equal(r.sucesso, true);
    assert.ok(approx(r.precoLiquidacao, 40201.005025125625, 1e-9));
    assert.ok(approx(r.equityLiquidacao, 45)); // 0.15 * 60000 * 0.005
    assert.equal(r.estadoRisco, "SEGURO");
  });

  it("SHORT MMR 0,5% -> Pliq US$ 79.601,99", () => {
    const r = calcularRisco(inputBase({ mmr: 0.005, lado: "SHORT" }));
    assert.equal(r.sucesso, true);
    assert.ok(approx(r.precoLiquidacao, 79601.99004975126, 1e-9));
    assert.ok(approx(r.equityLiquidacao, 45));
    assert.equal(r.estadoRisco, "SEGURO");
  });

  it("LONG MMR 2% -> Pliq US$ 40.816,33", () => {
    const r = calcularRisco(inputBase({ mmr: 0.02, lado: "LONG" }));
    assert.equal(r.sucesso, true);
    assert.ok(approx(r.precoLiquidacao, 40816.32653061225, 1e-9));
    assert.ok(approx(r.equityLiquidacao, 180));
    assert.equal(r.estadoRisco, "SEGURO");
  });

  it("SHORT MMR 2% -> Pliq US$ 78.431,37", () => {
    const r = calcularRisco(inputBase({ mmr: 0.02, lado: "SHORT" }));
    assert.equal(r.sucesso, true);
    assert.ok(approx(r.precoLiquidacao, 78431.3725490196, 1e-9));
    assert.ok(approx(r.equityLiquidacao, 180));
    assert.equal(r.estadoRisco, "SEGURO");
  });

  it("funding desloca Pliq: LONG m=0.5% f=500 -> US$ 43.551,09", () => {
    const r = calcularRisco(inputBase({ mmr: 0.005, lado: "LONG", fundingCustoAcumulado: 500 }));
    assert.equal(r.sucesso, true);
    assert.ok(approx(r.precoLiquidacao, 43551.088777219426, 1e-9));
    assert.ok(approx(r.equityAtual, 2500));
  });
});

/* ------------------------------------------------------------------ */
/* 2. Casos de referencia obrigatorios — motor multiativos            */
/* ------------------------------------------------------------------ */

describe("BLOCO 1 — casos de referencia obrigatorios (motor multiativos)", () => {
  const input = {
    referenceBalance: 3000,
    equityBasis: "deposited",
    positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 0.05, averagePrice: 60000, currentPrice: 60000 },
      { market: "CRYPTO", symbol: "ETH", side: "SHORT", quantity: 1, averagePrice: 2900, currentPrice: 2900 },
    ],
  };

  it("multiativos: equity 3.000 / LONG BTC 3.000 / SHORT ETH 2.900 / uniformo 3.000% / adverso 50,847458%", () => {
    const r = Engine.calculate(input);
    assert.equal(r.success, true);
    assert.ok(approx(r.equity, 3000));
    assert.ok(approx(r.longExposure, 3000));
    assert.ok(approx(r.shortExposure, 2900));
    assert.ok(approx(r.netExposure, 100));
    assert.ok(approx(r.uniformDistanceRaw, 3000, 1e-9));
    assert.ok(approx(r.adverseDistancePercent, 50.8474576, 1e-6));
    assert.equal(r.adverseExceeds100, false);
    assert.equal(r.divergentRisk, true);
  });

  it("multiativos: choque adverso simultaneo de 50% -> equity restante de US$ 50", () => {
    const s = Engine.simulate(input, { BTC: -50, ETH: 50 });
    assert.equal(s.success, true);
    assert.ok(approx(s.equity, 50));
  });

  it("multiativos: criticalPrice retorna null quando equity <= 0", () => {
    const r = Engine.calculate({ referenceBalance: 0, equityBasis: "deposited", positions: [
      { market: "CRIPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: 100 },
    ] });
    assert.equal(r.success, true);
    assert.ok(r.equity <= 0);
    const c = Engine.criticalPrice({ referenceBalance: 0, equityBasis: "deposited", positions: r.positions }, "CRYPTO:BTC");
    assert.equal(c.success, true);
    assert.equal(c.price, null);
  });
});

/* ------------------------------------------------------------------ */
/* 3. Motor multiativos — criterio objetivo de divergentRisk (BLOCO 1) */
/* ------------------------------------------------------------------ */

describe("BLOCO 1 — motor multiativos: criterio objetivo de divergentRisk", () => {
  it("LONG puro => divergentRisk false (sem residual de hedge)", () => {
    const r = Engine.calculate({ referenceBalance: 1000, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: 100 },
    ] });
    assert.equal(r.success, true);
    assert.equal(r.divergentRisk, false);
    assert.equal(r.adverseDistancePercent, 1000); // equity/exposure*100 = 1000/100*100
  });

  it("hedge exato (LONG+SHORT simultaneos) => divergentRisk true", () => {
    const r = Engine.calculate({ referenceBalance: 1000, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: 100 },
      { market: "CRYPTO", symbol: "ETH", side: "SHORT", quantity: 1, averagePrice: 100, currentPrice: 100 },
    ] });
    assert.equal(r.success, true);
    assert.equal(r.divergentRisk, true);
    assert.equal(r.hedge, true);
  });

  it("LONG predominantemente direcional com residual insignificante => false", () => {
    const r = Engine.calculate({ referenceBalance: 1000, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 999, averagePrice: 100, currentPrice: 100 },
      { market: "CRYPTO", symbol: "ETH", side: "SHORT", quantity: 1, averagePrice: 100, currentPrice: 100 },
    ] });
    assert.equal(r.success, true);
    assert.equal(r.exposure, 100000);
    assert.equal(r.netExposure, 99800);
    assert.ok(r.adverseDistancePercent > 0);
    assert.equal(r.divergentRisk, false, "residual de hedge insignificante nao deve ativar risco divergente");
  });

  it("adverseDistance > 100% em hedge: indica perda por divergencia", () => {
    const r = Engine.calculate({ referenceBalance: 1000, equityBasis: "deposited", positions: [
      { market: "CRYPTO", symbol: "BTC", side: "LONG", quantity: 1, averagePrice: 100, currentPrice: 100 },
      { market: "CRYPTO", symbol: "ETH", side: "SHORT", quantity: 1, averagePrice: 100, currentPrice: 100 },
    ] });
    assert.ok(r.adverseDistancePercent > 100);
    assert.equal(r.adverseExceeds100, true);
  });
});

/* ------------------------------------------------------------------ */
/* 3. Propriedades do BLOCO 1                                            */
/* ------------------------------------------------------------------ */

describe("BLOCO 1 — propriedades", () => {
  it("Pliq independe da alavancagem (parametros de risco identicos)", () => {
    const mk = (lev) => ({
      moedaConta: "USD", saldoCorretora: 3000, alavancagem: lev,
      ordens: [{ moeda: "USD", preco: 60000, valor: 9000 }],
      precoAtual: 60000, fundingCustoAcumulado: 0, mmr: 0.005, lado: "LONG",
    });
    const a = calcularRisco(mk(3));
    const b = calcularRisco(mk(20));
    assert.equal(a.sucesso, true);
    assert.equal(b.sucesso, true);
    assert.ok(approx(a.precoLiquidacao, b.precoLiquidacao));
    assert.equal(a.margemRetida, 3000);
    assert.equal(b.margemRetida, 450);
  });

  it("quando MMR = 0 o Pliq coincide com a raiz de insolvencia (equity = 0)", () => {
    const r = calcularRisco(inputBase({ mmr: 0, lado: "LONG" }));
    assert.ok(approx(r.precoLiquidacao, 40000));
  });
});

/* ------------------------------------------------------------------ */
/* 3. Novos campos de manutencao (BLOCO 1 — complementar)             */
/* ------------------------------------------------------------------ */

describe("BLOCO 1 — campos de manutencao (manutencaoAtual / deficitAtual / equityNoPliq)", () => {
  it("user case: manutencaoAtual = Q*P*mmr; deficit = manutencao - equity; equityNoPliq = Q*Pliq*mmr", () => {
    // S=3000, V=9000, Pmedio=60000, Q=0.15, mmr=0.005 -> manutencaoAtual = 45
    const r = calcularRisco(inputBase({ mmr: 0.005, lado: "LONG" }));
    assert.equal(r.sucesso, true);
    assert.ok(approx(r.manutencaoAtual, 45)); // 0.15 * 60000 * 0.005
    assert.ok(approx(r.deficitAtual, 45 - 3000)); // 45 - 3000 = -2955
    // equityNoPliq = Q * Pliq * mmr = 0.15 * 40201.005 * 0.005 ≈ 30.150
    assert.ok(approx(r.equityNoPliq, 30.15, 1e-2));

    // MMR = 0: manutencaoAtual = 0; deficit = -equity; equityNoPliq = 0
    const r0 = calcularRisco(inputBase({ mmr: 0, lado: "LONG" }));
    assert.ok(approx(r0.manutencaoAtual, 0));
    assert.ok(approx(r0.deficitAtual, -3000));
    assert.ok(approx(r0.equityNoPliq, 0));

    // SHORT m=0.005: mesma manutencao, equityNoPliq = Q*Pliq*mmr
    const rs = calcularRisco(inputBase({ mmr: 0.005, lado: "SHORT" }));
    assert.ok(approx(rs.manutencaoAtual, 45));
    assert.ok(approx(rs.equityNoPliq, 0.15 * 79601.99 * 0.005, 1e-2));
  });

  it("LIQUIDACAO_INATINGIVEL: equityNoPliq e null (Pliq ausente)", () => {
    const r = calcularRisco(inputBase({
      mmr: 0.5, lado: "LONG", alavancagem: 1,
      ordens: [{ moeda: "USD", preco: 50000, valor: 2000 }],
      precoAtual: 50000,
    }));
    assert.equal(r.estadoRisco, "LIQUIDACAO_INATINGIVEL");
    assert.equal(r.precoLiquidacao, null);
    assert.equal(r.equityNoPliq, null);
  });
});
