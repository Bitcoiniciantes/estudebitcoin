import test from "node:test";
import assert from "node:assert/strict";
import {
  formatPriceByMarket,
  normalizeMarket,
  normalizeTicker,
  parsePriceToScaled,
  PRICE_SCALE,
  resolveAlertDirection,
  resolveProviderSymbol,
  scaledToPrice,
} from "../src/domain.js";
import { fetchAssetQuote } from "../src/quotes.js";

test("normalizeMarket, normalizeTicker e resolveProviderSymbol padronizam ativos", () => {
  assert.equal(normalizeMarket("CRYPTO"), "crypto");
  assert.equal(normalizeMarket("b3"), "b3");
  assert.equal(normalizeMarket("stock"), "stock");
  assert.equal(normalizeMarket("forex"), null);

  assert.equal(normalizeTicker("btcusdt", "crypto"), "BTC");
  assert.equal(resolveProviderSymbol("btcusdt", "crypto"), "BTCUSDT");

  assert.equal(normalizeTicker("petr4.sa", "b3"), "PETR4");
  assert.equal(resolveProviderSymbol("petr4", "b3"), "PETR4.SA");
  assert.equal(resolveProviderSymbol("qbtc11", "b3"), "QBTC11.SA");

  assert.equal(normalizeTicker("nvda", "stock"), "NVDA");
  assert.equal(resolveProviderSymbol("nvda", "stock"), "NVDA");
});

test("parsePriceToScaled converte formatos pt-BR e US para inteiro 1e8 exato", () => {
  assert.equal(parsePriceToScaled(46224.25), 4622425000000);
  assert.equal(parsePriceToScaled("39,94"), 3994000000);
  assert.equal(parsePriceToScaled("R$ 95.000,50"), 9500050000000);
  assert.equal(parsePriceToScaled("USD 137.71"), 13771000000);
  assert.equal(parsePriceToScaled("0"), null);
  assert.equal(parsePriceToScaled("-10"), null);
  assert.equal(parsePriceToScaled("abc"), null);
  assert.equal(scaledToPrice(PRICE_SCALE), 1);
});

test("formatPriceByMarket formata por moeda e resolveAlertDirection calcula direcao", () => {
  assert.equal(formatPriceByMarket(3994000000, "b3"), "R$ 39,94");
  assert.equal(formatPriceByMarket(13771000000, "stock"), "USD 137.71");
  assert.equal(formatPriceByMarket(4622425000000, "crypto"), "46,224.25 USDT");

  assert.equal(resolveAlertDirection(5000000000000, 4600000000000), "ABOVE");
  assert.equal(resolveAlertDirection(4000000000000, 4600000000000), "BELOW");
  assert.equal(resolveAlertDirection(4600000000000, 4600000000000), null);
});

test("fetchAssetQuote busca crypto na Binance Vision e b3/stock via Service Binding QUOTES_SERVICE com period=15M", async () => {
  const calledUrls = [];
  const mockFetch = async (url) => {
    calledUrls.push(String(url));
    if (String(url).includes("/ticker/price")) {
      return new Response(JSON.stringify({ symbol: "BTCUSDT", price: "46224.25000000" }), { status: 200 });
    }
    if (String(url).includes("/klines")) {
      return new Response(
        JSON.stringify([
          [1700000000000, "46100", "46300", "46050", "46224.25", "10", 1700000059999],
        ]),
        { status: 200 }
      );
    }
    return new Response("not found", { status: 404 });
  };

  const cryptoQuote = await fetchAssetQuote("crypto", "BTCUSDT", {}, {
    fetch: mockFetch,
    includeCandles: true,
    now: () => 1700000060000,
  });
  assert.equal(cryptoQuote.priceScaled, 4622425000000);
  assert.equal(cryptoQuote.provider, "binance_vision");
  assert.equal(cryptoQuote.candles.length, 1);
  assert.equal(cryptoQuote.candles[0].highScaled, 4630000000000);
  assert.ok(calledUrls[0].startsWith("https://data-api.binance.vision/"));

  const serviceUrls = [];
  const envWithBinding = {
    QUOTES_SERVICE: {
      async fetch(req) {
        serviceUrls.push(req.url);
        if (req.url.includes("/api/quotes")) {
          return new Response(
            JSON.stringify({
              updatedAt: "2026-12-17T18:26:28.490Z",
              quotes: [
                {
                  symbol: "PETR4.SA",
                  price: 39.94,
                  marketTimestamp: "2026-12-17T18:11:27.000Z",
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (req.url.includes("/api/candles")) {
          return new Response(
            JSON.stringify({
              candles: [
                { time: 1797531113000, open: 39.8, high: 40.0, low: 39.7, close: 39.94 },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      },
    },
  };

  const b3Quote = await fetchAssetQuote("b3", "PETR4.SA", envWithBinding, {
    includeCandles: true,
  });
  assert.equal(b3Quote.priceScaled, 3994000000);
  assert.equal(b3Quote.provider, "bitcoiniciantes-ia");
  assert.equal(b3Quote.candles.length, 1);
  assert.ok(serviceUrls.some((u) => u.includes("period=15M")));
});
