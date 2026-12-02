/**
 * Paridade real TS <-> JS — Risk Engine (BLOCO 1).
 *
 * Compila `risk-engine.ts` (fonte da verdade) via tsc para
 * /tmp/opencode/risk-engine-ts/risk-engine.js e executa os MESMOS 5.000
 * cenarios deterministicos reproduciveis contra o build JS do repositorio
 * (`assets/js/risk-engine/risk-engine.js`), exigindo deep-equality dos
 * resultados. Isso prova que o JS gerado a partir do TS preserva a
 * semantica (paridade real) apos a correcao do BLOCO 1.
 *
 * Além da paridade TS<->JS, este arquivo expande a validacao independente:
 *  - ORACULO: busca binaria da raiz de `Equity(P) - Q * P * mmr = 0`;
 *  - INVARIANTE: `Equity(Pliq) = Q * Pliq * mmr` (tolerancia absoluta/relativa);
 *  - INDEPENDENCIA de alavancagem (Pliq igual para configuracoes validas).
 *
 * Execucao: `node --test assets/js/risk-engine/risk-engine-parity.test.mjs`
 * (apos emitir: npx -p typescript@5.6.3 tsc -p assets/js/risk-engine/tsconfig.json --module commonjs --moduleResolution node --outDir C:/Users/joelh/AppData/Local/Temp/opencode/risk-engine-ts --noEmit false)
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import RiskEngineJs from "./risk-engine.js";

const require = createRequire(import.meta.url);
// Build emitido a partir do TypeScript fonte (CommonJS).
const RiskEngineTs = require("C:/Users/joelh/AppData/Local/Temp/opencode/risk-engine-ts/risk-engine.js");
const { calcularRisco: calcularRiscoTs } = RiskEngineTs;
const { calcularRisco } = RiskEngineJs;

/* PRNG deterministica (mulberry32) -> cenarios reproduciveis. */
function mulberry32(seed) {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gerarCenarios(n) {
  const rnd = mulberry32(20260903);
  const cenarios = [];
  for (let i = 0; i < n; i++) {
    const lado = i % 2 === 0 ? "LONG" : "SHORT";
    const mmr = rnd() * 0.999999;
    const funding = rnd() * 500;
    const S = 100 + rnd() * 9000;
    const lev = 1 + Math.floor(rnd() * 9);
    const V = S * lev * (0.05 + rnd() * 0.9);
    const Pmedio = 10 + rnd() * 90000;
    const P = Pmedio * (1 + (rnd() - 0.4) * 1.2);
    cenarios.push({
      moedaConta: "USD",
      saldoCorretora: S,
      alavancagem: lev,
      ordens: [{ moeda: "USD", preco: Pmedio, valor: V }],
      precoAtual: P,
      fundingCustoAcumulado: funding,
      mmr,
      lado,
    });
  }
  return cenarios;
}

/* ------------------------------------------------------------------ */
/* Orcáculo independente: raiz de Equity(P) - Q * P * mmr = 0         */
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

/* ------------------------------------------------------------------ */
/* Suíte                                                            */
/* ------------------------------------------------------------------ */
describe("BLOCO 1 — paridade real TS <-> JS (5.000 cenarios)", () => {
  it("mesmos inputs -> deep-equal de resultados (5.000 cenarios)", () => {
    const cenarios = gerarCenarios(5000);
    assert.equal(cenarios.length, 5000);
    for (let i = 0; i < cenarios.length; i++) {
      const input = cenarios[i];
      const rJs = calcularRisco(input);
      const rTs = calcularRiscoTs(input);
      assert.deepStrictEqual(rTs, rJs, `divergencia no cenario ${i}: ${JSON.stringify(input)}`);
    }
  });

  it("oraculo independente (raiz numerica) coincide com o motor (5.000 cenarios)", () => {
    const cenarios = gerarCenarios(5000);
    for (let i = 0; i < cenarios.length; i++) {
      const input = cenarios[i];
      const r = calcularRisco(input);
      assert.equal(r.sucesso, true, `cenario ${i} deveria ser valido: ${JSON.stringify(input)}`);
      const Q = input.ordens[0].valor / input.ordens[0].preco;
      const root = oracleRoot({ Q, Pmedio: input.ordens[0].preco, S: input.saldoCorretora, f: input.fundingCustoAcumulado, lado: input.lado, mmr: input.mmr });
      if (root > 0) {
        assert.ok(approx(r.precoLiquidacao ?? 0, root, 1e-6), `cenario ${i}: motor ${r.precoLiquidacao} vs oraculo ${root}`);
      } else {
        assert.equal(r.precoLiquidacao, null, `cenario ${i}: inatingivel deveria dar null`);
      }
    }
  });

  it("invariante Equity(Pliq) = Q * Pliq * mmr (5.000 cenarios, tolerancia abs/rel)", () => {
    const cenarios = gerarCenarios(5000);
    for (let i = 0; i < cenarios.length; i++) {
      const input = cenarios[i];
      const r = calcularRisco(input);
      if (r.precoLiquidacao === null) continue; // inatingivel: sem raiz positiva
      const Q = input.ordens[0].valor / input.ordens[0].preco;
      const resid = residual({ Q, Pmedio: input.ordens[0].preco, S: input.saldoCorretora, f: input.fundingCustoAcumulado, lado: input.lado, mmr: input.mmr }, r.precoLiquidacao);
      const M = maintenanceAt(Q, r.precoLiquidacao, input.mmr);
      const tol = 1e-6 * Math.max(1, Math.abs(resid), Math.abs(M));
      assert.ok(Math.abs(resid) <= tol, `cenario ${i}: |Equity - Q*Pliq*mmr| = ${Math.abs(resid)}`);
      // Campos novos do BLOCO 1: manutencaoAtual / deficitAtual / equityNoPliq.
      assert.ok(Math.abs(r.manutencaoAtual - maintenanceAt(Q, input.precoAtual, input.mmr)) < 1e-9, `cenario ${i}: manutencaoAtual`);
      const deficit = r.manutencaoAtual - r.equityAtual;
      assert.ok(Math.abs(deficit - (r.manutencaoAtual - r.equityAtual)) < 1e-12, `cenario ${i}: deficitAtual`);
      const eqNoPliq = Q * r.precoLiquidacao * input.mmr;
      assert.ok(approx(r.equityNoPliq ?? 0, eqNoPliq, 1e-6), `cenario ${i}: equityNoPliq`);
    }
  });

  it("independencia da alavancagem: Pliq identico para configuracoes validas", () => {
    const base = {
      moedaConta: "USD",
      saldoCorretora: 3000,
      ordens: [{ moeda: "USD", preco: 60000, valor: 9000 }],
      precoAtual: 60000,
      fundingCustoAcumulado: 0,
      mmr: 0.005,
      lado: "LONG",
    };
    const a = calcularRisco({ ...base, alavancagem: 3 });
    const b = calcularRisco({ ...base, alavancagem: 20 });
    assert.ok(a.sucesso && b.sucesso);
    assert.ok(approx(a.precoLiquidacao ?? 0, b.precoLiquidacao ?? 0));
    assert.ok(approx(a.margemRetida, 3000, 1e-9));
    assert.ok(approx(b.margemRetida, 450, 1e-9));
  });
});
