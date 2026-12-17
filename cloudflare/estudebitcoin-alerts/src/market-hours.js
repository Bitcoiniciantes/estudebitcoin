// Feriados nacionais / B3 (2026 e 2027)
export const B3_HOLIDAYS = new Set([
  // 2026
  "2026-01-01", // Confraternizacao Universal
  "2026-02-16", // Carnaval
  "2026-02-17", // Carnaval
  "2026-04-03", // Sexta-feira Santa
  "2026-04-21", // Tiradentes
  "2026-05-01", // Dia do Trabalho
  "2026-06-04", // Corpus Christi
  "2026-09-07", // Independencia
  "2026-10-12", // Nossa Senhora Aparecida
  "2026-11-02", // Finados
  "2026-11-15", // Proclamacao da Republica
  "2026-11-20", // Consciencia Negra
  "2026-12-24", // Vespera de Natal (sem pregao)
  "2026-12-25", // Natal
  "2026-12-31", // Ultimo dia util do ano (sem pregao)
  // 2027
  "2027-01-01", // Confraternizacao Universal
  "2027-02-08", // Carnaval
  "2027-02-09", // Carnaval
  "2027-03-26", // Sexta-feira Santa
  "2027-04-21", // Tiradentes
  "2027-05-01", // Dia do Trabalho
  "2027-05-27", // Corpus Christi
  "2027-09-07", // Independencia
  "2027-10-12", // Nossa Senhora Aparecida
  "2027-11-02", // Finados
  "2027-11-15", // Proclamacao da Republica
  "2027-11-20", // Consciencia Negra
  "2027-12-24", // Vespera de Natal
  "2027-12-25", // Natal
  "2027-12-31", // Ultimo dia util do ano
]);

// Feriados NYSE (2026 e 2027)
export const NYSE_HOLIDAYS = new Set([
  // 2026
  "2026-01-01", // New Year's Day
  "2026-01-19", // MLK Jr. Day
  "2026-02-16", // Presidents' Day
  "2026-04-03", // Good Friday
  "2026-05-25", // Memorial Day
  "2026-06-19", // Juneteenth
  "2026-07-03", // Independence Day (observed)
  "2026-09-07", // Labor Day
  "2026-11-26", // Thanksgiving
  "2026-12-25", // Christmas
  // 2027
  "2027-01-01", // New Year's Day
  "2027-01-18", // MLK Jr. Day
  "2027-02-15", // Presidents' Day
  "2027-03-26", // Good Friday
  "2027-05-31", // Memorial Day
  "2027-06-18", // Juneteenth (observed)
  "2027-07-05", // Independence Day (observed)
  "2027-09-06", // Labor Day
  "2027-11-25", // Thanksgiving
  "2027-12-24", // Christmas (observed)
]);

const WEEKEND_DAYS = new Set(["Sat", "Sun"]);

export function getZonedParts(nowMs, timeZone) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });

  const parts = {};
  for (const part of formatter.formatToParts(new Date(nowMs))) {
    if (part.type !== "literal") {
      parts[part.type] = part.value;
    }
  }

  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);

  return {
    dateStr,
    weekday: parts.weekday,
    totalMinutes: hour * 60 + minute,
  };
}

/**
 * Verifica se o mercado esta aberto para avaliacao de pregao.
 * crypto: 24/7
 * b3: seg-sex 10:00-17:55 (America/Sao_Paulo)
 * stock: seg-sex 09:30-16:00 (America/New_York)
 */
export function isMarketOpen(market, nowMs = Date.now()) {
  if (market === "crypto") return true;

  if (market === "b3") {
    const { dateStr, weekday, totalMinutes } = getZonedParts(
      nowMs,
      "America/Sao_Paulo"
    );
    if (WEEKEND_DAYS.has(weekday)) return false;
    if (B3_HOLIDAYS.has(dateStr)) return false;
    return totalMinutes >= 10 * 60 && totalMinutes <= 17 * 60 + 55;
  }

  if (market === "stock") {
    const { dateStr, weekday, totalMinutes } = getZonedParts(
      nowMs,
      "America/New_York"
    );
    if (WEEKEND_DAYS.has(weekday)) return false;
    if (NYSE_HOLIDAYS.has(dateStr)) return false;
    return totalMinutes >= 9 * 60 + 30 && totalMinutes <= 16 * 60;
  }

  return false;
}
