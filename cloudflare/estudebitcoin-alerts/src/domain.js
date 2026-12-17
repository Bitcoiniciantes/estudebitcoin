export const PRICE_SCALE = 1e8;

const MAX_PRICE_VALUE = 90_000_000;

export function normalizeMarket(market) {
  const m = String(market || "").trim().toLowerCase();
  if (m === "crypto" || m === "stock" || m === "b3") return m;
  return null;
}

export function normalizeTicker(ticker, market) {
  const m = normalizeMarket(market);
  if (!m) return null;

  let t = String(ticker || "").trim().toUpperCase();
  if (!t) return null;

  if (m === "crypto") {
    t = t.replace(/USDT$/, "");
    if (!/^[A-Z0-9]{2,15}$/.test(t)) return null;
    return t;
  }

  if (m === "b3") {
    t = t.replace(/\.SA$/, "");
    if (!/^[A-Z0-9]{4,8}$/.test(t)) return null;
    return t;
  }

  if (m === "stock") {
    if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(t)) return null;
    return t;
  }

  return null;
}

export function resolveProviderSymbol(ticker, market) {
  const m = normalizeMarket(market);
  const t = normalizeTicker(ticker, m);
  if (!m || !t) return null;

  if (m === "crypto") return `${t}USDT`;
  if (m === "b3") return `${t}.SA`;
  return t;
}

/**
 * Converte numero ou string (pt-BR ou en-US) para inteiro em escala fixa 1e8.
 */
export function parsePriceToScaled(input, options = {}) {
  const allowThousandsDot = options?.allowThousandsDot !== false;
  let num;

  if (typeof input === "number") {
    num = input;
  } else if (typeof input === "string") {
    let cleaned = input
      .trim()
      .replace(/R\$|US\$|USDT|USD|\$/gi, "")
      .replace(/\s+/g, "");

    if (!cleaned) return null;

    const hasComma = cleaned.includes(",");
    const hasDot = cleaned.includes(".");

    if (hasComma && hasDot) {
      if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) {
        // Ex: 95.000,50 -> 95000.50
        cleaned = cleaned.replace(/\./g, "").replace(",", ".");
      } else {
        // Ex: 95,000.50 -> 95000.50
        cleaned = cleaned.replace(/,/g, "");
      }
    } else if (hasComma) {
      // Ex: 39,94 -> 39.94
      cleaned = cleaned.replace(",", ".");
    } else if (hasDot && allowThousandsDot) {
      // Ex: 39.940 ou 1.250.000 -> milhar pt-BR (nao 0.123 nem 137.71)
      if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(cleaned)) {
        cleaned = cleaned.replace(/\./g, "");
      }
    }

    if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
    num = Number(cleaned);
  } else {
    return null;
  }

  if (!Number.isFinite(num) || num <= 0 || num > MAX_PRICE_VALUE) {
    return null;
  }

  const scaled = Math.round(num * PRICE_SCALE);
  if (!Number.isSafeInteger(scaled) || scaled <= 0) {
    return null;
  }

  return scaled;
}

export function scaledToPrice(scaled) {
  if (!Number.isFinite(Number(scaled))) return null;
  return Number(scaled) / PRICE_SCALE;
}

function formatPtBrNumber(price) {
  if (price >= 1) {
    return price.toLocaleString("pt-BR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  const fixed = price.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
  const parts = fixed.split(".");
  const intPart = parts[0] || "0";
  const decPart = (parts[1] || "").padEnd(2, "0");
  return `${intPart},${decPart}`;
}

export function formatPriceByMarket(scaled, market) {
  const price = scaledToPrice(scaled);
  if (price === null) return "";

  const m = normalizeMarket(market);
  const formatted = formatPtBrNumber(price);

  if (m === "b3") {
    return `R$ ${formatted}`;
  }

  if (m === "stock") {
    return `US$ ${formatted}`;
  }

  return `${formatted} USDT`;
}

export function resolveAlertDirection(targetPriceScaled, currentPriceScaled) {
  if (
    !Number.isSafeInteger(targetPriceScaled) ||
    !Number.isSafeInteger(currentPriceScaled) ||
    targetPriceScaled <= 0 ||
    currentPriceScaled <= 0
  ) {
    return null;
  }

  if (targetPriceScaled === currentPriceScaled) return null;
  return targetPriceScaled > currentPriceScaled ? "ABOVE" : "BELOW";
}
