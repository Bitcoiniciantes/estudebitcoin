import test from "node:test";
import assert from "node:assert/strict";
import { computeQuote } from "../src/index.js";

const cfg = { windowMs: 24 * 60 * 60 * 1000 };
function raw(meta, timestamp = [1_700_000_000, 1_700_000_060]) {
  return { chart: { result: [{ meta, timestamp,
    indicators: { quote: [{ close: [100, 101], volume: [1, 2] }] } }] } };
}

test("contrato: updatedAt do payload não substitui o timestamp individual de mercado", () => {
  const quote = computeQuote(raw({ symbol: "NVDA", marketState: "REGULAR", regularMarketTime: 1_700_000_060 }), "NVDA", cfg, 1_700_000_100_000);
  assert.equal(quote.marketState, "REGULAR");
  assert.equal(quote.marketTimestamp, "2023-11-14T22:14:20.000Z");
});

test("mercado fechado preserva o fechamento com timestamp da fonte", () => {
  const quote = computeQuote(raw({ symbol: "NVDA", marketState: "CLOSED", regularMarketTime: 1_700_000_060 }), "NVDA", cfg, 1_700_172_800_000);
  assert.equal(quote.marketState, "CLOSED");
  assert.equal(quote.marketTimestamp, "2023-11-14T22:14:20.000Z");
});

test("pré e pós-mercado usam o timestamp da sessão correspondente", () => {
  const pre = computeQuote(raw({ symbol: "NVDA", marketState: "PRE", preMarketTime: 1_700_000_061 }), "NVDA", cfg, 1_700_000_100_000);
  const post = computeQuote(raw({ symbol: "NVDA", marketState: "POST", postMarketTime: 1_700_000_062 }), "NVDA", cfg, 1_700_000_100_000);
  assert.equal(pre.marketTimestamp, "2023-11-14T22:14:21.000Z");
  assert.equal(post.marketTimestamp, "2023-11-14T22:14:22.000Z");
});

test("feriado ou fonte sem horário permanece desconhecido, sem Date.now implícito", () => {
  const quote = computeQuote(raw({ symbol: "NVDA", marketState: "CLOSED" }), "NVDA", cfg, 1_700_000_100_000);
  assert.equal(quote.marketState, "CLOSED");
  assert.equal(quote.marketTimestamp, null);
  const unknown = computeQuote(raw({ symbol: "NVDA" }), "NVDA", cfg, 1_700_000_100_000);
  assert.equal(unknown.marketState, "UNKNOWN");
  assert.equal(unknown.marketTimestamp, null);
});
