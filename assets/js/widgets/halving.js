(function () {
  'use strict';

  const DAY = 86400000;
  const BLOCK_INTERVAL = 210000;
  const BLOCK_TIME = 600000;
  const BINANCE = 'https://data-api.binance.vision/api/v3';
  const utc = date => Date.parse(date + 'T00:00:00Z');
  const today = () => Math.floor(Date.now() / DAY) * DAY;
  const days = (start, end) => Math.floor((end - start) / DAY);
  const change = (base, price) => (price / base - 1) * 100;
  const num = (value, digits = 0) => value.toLocaleString('pt-BR', { maximumFractionDigits: digits });
  const usd = value => value == null ? '—' : 'US$ ' + num(value, value < 1000 ? 2 : 0);
  const pct = value => value == null ? '—' : num(value, 2) + '%';
  const signedPct = value => value == null ? '—' : (value < 0 ? '−' : '+') +
    Math.abs(value).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
  const fixedDepth = value => '−' + num(value) + '%';
  const scenarioReached = (low, price) => low == null ? null : low.price <= price;
  const historicalNote = '<p class="halv__historical-note">Referências históricas, não previsões nem recomendações de investimento.</p>';
  const dateBR = value => new Date(value).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const point = (date, price) => ({ date: utc(date), price });
  const cycles = [
    { halving: point('2012-11-28', 12.35), top: point('2013-11-30', 1163), bottom: point('2015-01-14', 152) },
    { halving: point('2016-07-09', 650), top: point('2017-12-17', 19891), bottom: point('2018-12-15', 3128) },
    { halving: point('2020-05-11', 8821), top: point('2021-11-10', 69000), bottom: point('2022-11-21', 15476) },
    { halving: point('2024-04-20', 64258), top: point('2025-10-06', 126200), bottom: null }
  ];
  const current = cycles[cycles.length - 1];
  const completed = cycles.filter(cycle => cycle.bottom);
  const preHalvingDays = cycles.slice(0, -1).flatMap((cycle, index) =>
    cycle.bottom ? [days(cycle.bottom.date, cycles[index + 1].halving.date)] : []);
  const preHalvingMin = Math.min(...preHalvingDays);
  const preHalvingMax = Math.max(...preHalvingDays);
  const preHalvingAverage = Math.round(mean(preHalvingDays));
  const durations = completed.map(cycle => days(cycle.top.date, cycle.bottom.date));
  const depths = completed.map(cycle => -change(cycle.top.price, cycle.bottom.price));
  const avgDepth = mean(depths);
  const minDays = Math.min(...durations);
  const avgDays = Math.round(mean(durations));
  const maxDays = Math.max(...durations);
  const targetBlock = (cycles.length + 1) * BLOCK_INTERVAL;
  const subsidy = height => Math.floor(5e9 / 2 ** Math.floor(height / BLOCK_INTERVAL)) / 1e8;
  const paths = {
    stack: 'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
    chart: 'M2 19l7-8 5 4 8-11',
    ruler: 'M2 17L17 2l5 5L7 22z M7 12l3 3 M11 8l3 3 M15 4l3 3',
    clock: 'M12 6v6l4 3 M22 12a10 10 0 1 0-20 0 10 10 0 0 0 20 0Z',
    target: 'M22 12a10 10 0 1 0-20 0 10 10 0 0 0 20 0Z M17 12a5 5 0 1 0-10 0 5 5 0 0 0 10 0Z',
    calendar: 'M3 5h18v16H3z M3 10h18 M7 2v5 M17 2v5',
    down: 'M4 4l15 15 M19 8v11H8',
    bars: 'M4 21v-6 M12 21V9 M20 21V3',
    bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 10h18c0-3-3-3-3-10z M10 21a2 2 0 0 0 4 0'
  };
  const icon = name => `<svg class="halv__glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`;

  async function request(url, format = 'json') {
    const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response[format]();
  }

  async function candles(start, end, legacy) {
    const series = [];
    for (let from = start; from <= end; from += 1000 * DAY) {
      const to = Math.min(end, from + 999 * DAY);
      const limit = days(from, to) + 1;
      const page = legacy
        ? (await request(`https://www.bitstamp.net/api/v2/ohlc/btcusd/?step=86400&limit=${limit}&start=${from / 1000}&end=${(to + DAY) / 1000 - 1}`)).data.ohlc
          .map(row => ({ date: Number(row.timestamp) * 1000, close: Number(row.close), low: Number(row.low), high: Number(row.high) }))
        : (await request(`${BINANCE}/klines?symbol=BTCUSDT&interval=1d&startTime=${from}&endTime=${to + DAY - 1}&limit=${limit}`))
          .map(row => ({ date: row[0], close: Number(row[4]), low: Number(row[3]), high: Number(row[2]) }));
      series.push(...page.filter(row => row.date >= from && row.date <= to &&
        [row.close, row.low, row.high].every(value => Number.isFinite(value) && value > 0)));
    }
    return [...new Map(series.map(row => [row.date, row])).values()].sort((a, b) => a.date - b.date);
  }

  function init() {
    const root = document.getElementById('halving-root');
    if (!root || root.dataset.radarReady) return;
    root.dataset.radarReady = 'true';
    let tab = 0;
    let selectedCycle = cycles.length - 1;
    let tip = null;
    let quote = null;
    let recent = [];
    let recentStatus = 'Carregando candles…';
    let series = null;
    let seriesLoading = false;
    let mode = 'next';
    let scale = 'log';
    let simulated = avgDepth;
    const hidden = new Set();
    const tabs = [
      ['stack', 'Ciclo atual', ''],
      ['chart', 'Comparador', 'Ciclos normalizados em 100'],
      ['ruler', 'Radar de fundos', 'Cenários de queda']
    ];
    root.innerHTML = `
      <section class="halv__radar" aria-labelledby="halv-title">
        <div class="halv__heading"><span class="halv__bitcoin">₿</span><div>
          <h2 id="halv-title">Halving do Bitcoin</h2><p>Contador + inteligência histórica dos ciclos</p>
        </div><span class="halv__dot" aria-hidden="true"></span></div>
        <div class="halv__nav" role="tablist" aria-label="Visões do Halving">${tabs.map(([glyph, title, subtitle], index) =>
          `<button type="button" id="halv-nav-${index}" role="tab" aria-controls="halv-panel-${index}" data-tab="${index}">
            ${icon(glyph)}<span><strong>${title}</strong>${subtitle ? `<small>${subtitle}</small>` : ''}</span></button>`).join('')}</div>
        ${tabs.map((_, index) => `<div role="tabpanel" id="halv-panel-${index}" aria-labelledby="halv-nav-${index}" tabindex="0"></div>`).join('')}
      </section>`;
    const find = selector => root.querySelector(selector);
    const panel = index => find('#halv-panel-' + index);
    const info = (title, body, glyph, extra = '') =>
      `<section class="halv__tile ${extra}"><h3>${icon(glyph)}${title}</h3>${body}</section>`;
    const marketPrice = () => quote && Date.now() - quote.at < 120000 ? quote.price : null;

    function market() {
      const price = marketPrice();
      let top = current.top;
      for (const row of recent) {
        if (row.high > top.price) top = { date: row.date, price: row.high };
      }
      if (price > top.price) top = { date: today(), price };
      // Sem hora do topo na base histórica, a mínima começa no dia UTC seguinte.
      const afterTop = recent.filter(row => row.date > top.date);
      const complete = afterTop.length === days(top.date, today());
      const low = complete ? afterTop.reduce((min, row) => !min || row.low < min.price
        ? { date: row.date, price: row.low } : min, null) : null;
      return { price, top, low, drawdown: price == null ? null : change(top.price, price),
        partial: low ? change(top.price, low.price) : null };
    }

    const rulerPosition = depth => 100 * (clamp(depth, 30, 90) - 30) / 60;

    function ruler(data, simulation = false) {
      const position = rulerPosition;
      const format = simulation ? signedPct : pct;
      const markers = [
        ['Atual', data.drawdown, 'green'],
        ['Mínima', data.partial, 'red'],
        ['Média', -avgDepth, 'amber']
      ].filter(([, value]) => value != null);
      return `<div class="halv__ticks">${[30, 40, 50, 60, 70, 80, 90].map(v => `<span>${fixedDepth(v)}</span>`).join('')}</div>
        <div class="halv__track">
          <span class="halv__band" style="left:${position(Math.min(...depths))}%;width:${position(Math.max(...depths)) - position(Math.min(...depths))}%"></span>
          ${markers.map(([label, value, tone], index) => `<i class="halv__pin halv__${tone}" style="left:${position(-value)}%;--pin-row:${index}" title="${label}: ${format(value)}"></i>`).join('')}
          ${simulation ? '<i id="halv-simulation-pin" class="halv__pin halv__simulation-pin" aria-hidden="true"></i>' : ''}
        </div>
        <div class="halv__chips">${markers.map(([label, value, tone]) => `<span class="halv__${tone}">${label}: <b>${format(value)}</b></span>`).join('')}
          ${simulation ? '<span id="halv-simulation-chip" class="halv__violet"></span>' : ''}</div>
        <small>Faixa histórica: ${format(-Math.min(...depths))} a ${format(-Math.max(...depths))}.</small>`;
    }

    function history(data) {
      const chosen = cycles[selectedCycle];
      const isCurrent = chosen === current;
      const top = isCurrent ? data.top : chosen.top;
      const bottom = chosen.bottom || (isCurrent ? data.low : null);
      const rows = [
        ['Dias até o topo', cycles.map(cycle => days(cycle.halving.date, (cycle === current ? data.top : cycle.top).date) + 'd')],
        ['Queda máxima', cycles.map(cycle => cycle.bottom ? pct(change(cycle.top.price, cycle.bottom.price)) :
          data.partial == null ? '—' : pct(data.partial) + ' parcial')],
        ['Topo → fundo', cycles.map(cycle => cycle.bottom ? days(cycle.top.date, cycle.bottom.date) + 'd' : 'Em aberto')],
        ['Fundo → próximo Halving', cycles.map((cycle, i) => cycle.bottom ? days(cycle.bottom.date, cycles[i + 1].halving.date) + 'd' : 'Em aberto')]
      ];
      return info('Histórico dos ciclos', `<div class="halv__table-scroll"><table><thead><tr><th scope="col">Indicador</th>
        ${cycles.map((_, i) => `<th scope="col"><button type="button" data-cycle="${i}" aria-pressed="${i === selectedCycle}" aria-label="Detalhes do ${i + 1}º ciclo">${i + 1}º</button></th>`).join('')}</tr></thead>
        <tbody>${rows.map(([label, values], i) => `<tr><th scope="row">${label}</th>${values.map(value => `<td class="${i === 1 ? 'halv__red' : ''}">${value}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        <div class="halv__details"><strong>${selectedCycle + 1}º Halving · ${dateBR(chosen.halving.date)}</strong>
          <span>Bloco ${num((selectedCycle + 1) * BLOCK_INTERVAL)} · ${num(subsidy(selectedCycle * BLOCK_INTERVAL), 8)} → ${num(subsidy((selectedCycle + 1) * BLOCK_INTERVAL), 8)} ₿ · Preço no dia: ${usd(chosen.halving.price)}</span>
          <span>Topo: ${usd(top.price)} em ${dateBR(top.date)} · ${num(top.price / chosen.halving.price, 2)}× o preço do Halving</span>
          ${selectedCycle > 0 ? `<span>Fundo anterior → topo: ${days(cycles[selectedCycle - 1].bottom.date, top.date)}d · ${num(top.price / cycles[selectedCycle - 1].bottom.price, 2)}×</span>` : ''}
          <span>${bottom ? `${isCurrent ? 'Mínima observada' : 'Fundo histórico'}: ${usd(bottom.price)} em ${dateBR(bottom.date)}` : 'Fundo em aberto'}</span></div>`, 'bars');
    }

    function renderCurrent() {
      const data = market();
      const elapsed = days(data.top.date, today());
      const phase = current.bottom ? 'PRÉ-HALVING' : elapsed <= 0 ? 'EXPANSÃO' : data.drawdown == null ? '—' :
        data.drawdown <= -20 ? 'BEAR' : 'TRANSIÇÃO';
      const stage = ['EXPANSÃO', 'TRANSIÇÃO', 'BEAR', 'PRÉ-HALVING'].indexOf(phase);
      const temporalEnd = elapsed > maxDays
        ? elapsed + Math.ceil((elapsed - minDays) * 0.1)
        : maxDays;
      const temporalPosition = day => 100 * clamp((day - minDays) / (temporalEnd - minDays), 0, 1);
      panel(0).innerHTML = `<section class="halv__hero">
        <div class="halv__hero-head"><strong>5º Halving — bloco <em>${num(targetBlock)}</em></strong><span id="halv-estimate"></span></div>
        <div class="halv__count" id="halv-count"></div>
        <div class="halv__metrics" id="halv-metrics"></div>
        <div class="halv__reference">
          ${icon('bell')}
          <div><strong>Janela histórica de formação do fundo</strong>
            <span>Nos três ciclos anteriores, o fundo do Bitcoin ocorreu entre ${preHalvingMin} e ${preHalvingMax} dias antes do Halving, com média de ${preHalvingAverage} dias.</span>
            <b id="halv-reference"></b>
            <small>${current.bottom ? 'Fundo do ciclo atual confirmado.' : 'Fundo do ciclo atual ainda não confirmado.'}</small>
          </div>
        </div>
      </section>
      <div class="halv__overview">
        ${info('Radar do ciclo', `<div class="halv__phase"><b>${phase}</b><small>Classificação heurística</small></div>
          <div class="halv__phase-labels"><span>Expansão</span><span>Transição</span><span>Bear</span><span>Pré-Halving</span></div>
        <div class="halv__track halv__track--phase">${stage < 0 ? '' : `<i class="halv__pin" style="left:${stage * 25 + 12.5}%"><span>Hoje</span></i>`}</div>`, 'target')}
        ${info('Preço atual', `<strong class="halv__large halv__green">${usd(data.price)}</strong>
          <p>Topo: ${usd(data.top.price)} · Variação: <b class="${data.drawdown < 0 ? 'halv__red' : ''}">${pct(data.drawdown)}</b></p>
          <small>${data.price == null ? 'Cotação indisponível ou desatualizada' : quote.source + ' · referência BTC/USDT'}</small>`, 'chart')}
        ${info('Radar temporal do fundo', `<p>Mín. <b>${minDays}d</b> · Média <b>${avgDays}d</b> · Máx. <b>${maxDays}d</b></p>
          <div class="halv__time-label">Hoje: <b>${Math.max(0, elapsed)} dias desde o topo</b></div>
          <div class="halv__track halv__track--temporal"><i class="halv__pin halv__amber" style="left:${temporalPosition(elapsed)}%"></i></div>
          <div class="halv__temporal-ticks">${[minDays, avgDays, maxDays].map(day =>
            `<span style="left:${temporalPosition(day)}%">${day}d</span>`).join('')}</div>
          <small>${num(Math.max(0, elapsed - avgDays))}d além da média · ${num(Math.max(0, elapsed - maxDays))}d além do máximo</small>`, 'clock')}
        ${info('Régua de fundos <small>(sobre o topo)</small>', ruler(data) + `<div class="halv__metrics halv__scenarios">${[50, 70, avgDepth].map((depth, i) => {
          const label = i === 2 ? signedPct(-depth) + ' <small>· Média histórica</small>' : fixedDepth(depth);
          const price = data.top.price * (1 - depth / 100);
          const reached = scenarioReached(data.low, price);
          return `<div><span>${label}<small class="halv__scenario-status ${reached ? 'halv__red' : 'halv__scenario-open'}">${reached == null ? 'Sem dados' : reached ? 'Já atingido' : 'Não atingido'}</small></span>
            <strong class="halv__${['green', 'amber', 'red'][i]}">${usd(price)}</strong></div>`;
        }).join('')}</div>`, 'bars', 'halv__depth')}
        ${info('Mínima desde o topo', data.low ? `<p><strong class="halv__large halv__green">${usd(data.low.price)}</strong> · ${dateBR(data.low.date)}</p>
          <p>Queda parcial: <b class="halv__red">${pct(data.partial)}</b> · Recuperação: <b class="halv__green">${pct(data.price == null ? null : change(data.low.price, data.price))}</b></p>
          <small>${recentStatus || 'Binance · desde o dia UTC seguinte ao topo'}</small>` : `<p>${recentStatus || 'Período após o topo sem cobertura diária completa.'}</p>`, 'down')}
      </div><div class="halv__history">${history(data)}</div>${historicalNote}`;
      updateClock();
    }

    function updateClock() {
      if (tab !== 0) return;
      const available = tip && Date.now() - tip.checked < 300000;
      const left = tip ? Math.max(0, targetBlock - tip.height) : null;
      const eta = available && left > 0 ? tip.eta : null;
      const seconds = eta ? Math.max(0, Math.floor((eta - Date.now()) / 1000)) : 0;
      const d = Math.floor(seconds / 86400);
      find('#halv-estimate').textContent = eta ? new Date(eta).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric', timeZone: 'UTC' }) +
        ' · Estimativa: ' + num(BLOCK_TIME / 60000) + ' min/bloco'
        : left === 0 ? 'Confirmado pela altura do bloco' : 'Estimativa indisponível';
      const clock = find('#halv-count');
      const message = left === 0 ? '5º Halving confirmado' : !eta ? 'Aguardando altura atualizada' : !seconds ? 'Aguardando confirmação pela rede' : '';
      clock.innerHTML = message ? `<strong>${message}</strong>` : `${icon('calendar')}<strong class="halv__days">${num(d)} <small>dias</small></strong>
        <div class="halv__clock-units">${[[Math.floor(seconds / 3600) % 24, 'hrs'], [Math.floor(seconds / 60) % 60, 'min'], [seconds % 60, 'seg']].map(([value, label]) =>
          `<span><b>${String(value).padStart(2, '0')}</b><small>${label}</small></span>`).join('')}</div>`;
      find('#halv-metrics').innerHTML = [
        ['Blocos faltando', left == null ? '—' : num(left)],
        ['Bloco atual', tip ? num(tip.height) + (available ? '' : ' (defasado)') : '—'],
        ['Recompensa por bloco', tip ? num(subsidy(tip.height), 8) + ' ₿' : '—']
      ].map(([label, value]) => `<div>${label}<strong>${value}</strong></div>`).join('');
      let status = 'Aguardando uma estimativa atualizada do próximo Halving.';
      if (left === 0) status = 'O Halving foi confirmado pela altura do bloco.';
      else if (eta && seconds > 0) {
        const averageDelta = d - preHalvingAverage;
        if (d > preHalvingMax) status = `Faltam ${num(d)} dias — ${num(d - preHalvingMax)} d até o início da faixa histórica.`;
        else if (averageDelta > 0) status = `Faltam ${num(d)} dias — dentro da faixa histórica, a ${num(averageDelta)} d da referência média.`;
        else if (averageDelta === 0) status = `Faltam ${num(d)} dias — chegamos à referência média histórica.`;
        else status = `Faltam ${num(d)} dias — já ultrapassamos a referência média em ${num(-averageDelta)} dias${d >= preHalvingMin ? ', ainda dentro da faixa histórica' : ''}.`;
      }
      find('#halv-reference').textContent = status;
    }

    function renderFunds() {
      const data = market();
      const scenarios = [
        { label: fixedDepth(50), price: data.top.price * (1 - 50 / 100) },
        { label: 'Mínima observada: ' + signedPct(data.partial), price: data.low?.price ?? null },
        ...[70, 75, 80, avgDepth, 85, 90].sort((a, b) => a - b).map(depth => ({
          label: depth === avgDepth ? 'Média: ' + signedPct(-depth) : fixedDepth(depth),
          price: data.top.price * (1 - depth / 100)
        }))
      ];
      panel(2).innerHTML = info('Radar de fundos', ruler(data, true) + `
        <div class="halv__table-scroll"><table><thead><tr><th>Queda</th><th>Preço hipotético</th><th>Variação a partir do preço atual</th><th>Mínima observada</th></tr></thead>
        <tbody>${scenarios.map(({ label, price }) => {
          const reached = price == null ? null : scenarioReached(data.low, price);
          return `<tr><th scope="row">${label}</th><td>${usd(price)}</td>
            <td>${signedPct(data.price == null || price == null ? null : change(data.price, price))}</td>
            <td class="${reached ? 'halv__red' : 'halv__scenario-open'}">${reached == null ? 'Sem dados' : reached ? 'Atingido' : 'Ainda em aberto'}</td></tr>`;
        }).join('')}</tbody></table></div>
        <div class="halv__slider"><label for="halv-simulate">Simular queda desde o topo</label>
          <input type="range" id="halv-simulate" min="30" max="90" step="any" value="${simulated}">
          <div class="halv__slider-limits" aria-hidden="true"><span>${fixedDepth(30)}</span><span>${fixedDepth(90)}</span></div>
        </div>
        <output id="halv-result" for="halv-simulate"></output>
        <p><small>Cenários matemáticos · amostra de três ciclos concluídos.</small></p>${historicalNote}`, 'ruler');
      updateSimulation();
    }

    function updateSimulation() {
      const data = market();
      const hypothetical = data.top.price * (1 - simulated / 100);
      const depth = signedPct(-simulated);
      find('#halv-simulation-pin').style.left = rulerPosition(simulated) + '%';
      find('#halv-simulation-chip').textContent = 'Simulação: ' + depth;
      find('#halv-simulate').setAttribute('aria-valuetext', depth);
      find('#halv-result').textContent = `${depth} → ${usd(hypothetical)} · Variação a partir do preço atual: ${signedPct(data.price == null ? null : change(data.price, hypothetical))}`;
    }

    function plot() {
      const baseLabel = find('#halv-bases');
      if (!series) {
        baseLabel.textContent = '—';
        return seriesLoading ? '<p>Carregando candles históricos…</p>' : '<p>Séries indisponíveis.</p>';
      }
      const colors = ['#69b9ff', '#5de98e', '#c899ff', '#f7931a'];
      const missing = [];
      const incomplete = [];
      const currentDay = today();
      const livePrice = marketPrice();
      const lines = cycles.map((cycle, i) => {
        const next = cycles[i + 1]?.halving.date ?? (tip && Date.now() - tip.checked < 300000 && tip.height < targetBlock
          ? Math.floor(tip.eta / DAY) * DAY : null);
        const start = mode === 'halving' ? cycle.halving.date : mode === 'top' ? cycle.top.date : next == null ? null : next - 600 * DAY;
        const end = Math.min(next ?? currentDay, currentDay - DAY);
        if (i === 3 && mode === 'next' && start > currentDay) return null;
        const rows = i === 3
          ? [...new Map([...(series[i] || []), ...recent].map(row => [row.date, row])).values()]
          : series[i] || [];
        const daily = rows.filter(row => start != null && row.date >= start && row.date <= end).sort((a, b) => a.date - b.date);
        const live = i === 3 && livePrice != null && (next == null || currentDay <= next) && daily[0]?.date === start;
        if (live) daily.push({ date: currentDay, close: livePrice, live: true });
        const base = daily[0];
        if (!base || base.date !== start) {
          if (!hidden.has(i)) missing.push(i + 1);
          return null;
        }

        const origin = mode === 'next' ? next : start;
        const values = daily.map(row => ({ day: days(origin, row.date), index: 100 * row.close / base.close, date: row.date, live: row.live }));
        const segments = [];
        for (const point of values) {
          const segment = segments.at(-1);
          if (!segment || point.day !== segment.at(-1).day + 1) segments.push([point]);
          else segment.push(point);
        }
        if ((segments.length > 1 || daily.at(-1).date < end) && !hidden.has(i)) incomplete.push(i + 1);
        const weekly = segments.map(segment => segment.filter((_, index) => index % 7 === 0 || index === segment.length - 1));
        return { i, values, weekly, base, color: colors[i] };
      }).filter(Boolean);
      const visible = lines.filter(line => !hidden.has(line.i));
      const basePrices = visible.map(({ i, base }) =>
        `${i + 1}º: ${num(base.close, 8)} ${i === 3 ? 'USDT' : 'USD'} (${dateBR(base.date)})`).join(' · ') || '—';
      if (baseLabel.textContent !== basePrices) baseLabel.textContent = basePrices;
      const waiting = mode === 'next' && !hidden.has(3) && tip && tip.eta - 600 * DAY >= currentDay + DAY
        ? '<p><small>O 4º ciclo ainda está fora da janela estimada de 600 dias.</small></p>' : '';
      const notice = waiting + (missing.length ? `<p><small>Sem dados para a data-base: ${missing.map(i => i + 'º').join(', ')}.</small></p>` : '') +
        (incomplete.length ? `<p><small>Séries com lacunas: ${incomplete.map(i => i + 'º').join(', ')}.</small></p>` : '');
      if (!visible.length) return notice + '<p>Nenhuma série disponível na seleção atual.</p>';

      const all = visible.flatMap(line => line.weekly.flat());
      const xMin = mode === 'next' ? -600 : 0;
      const xMax = mode === 'next' ? 0 : Math.max(1, ...all.map(p => p.day));
      const log = scale === 'log';
      const transform = log ? Math.log10 : value => value;
      const values = all.map(point => transform(point.index)).concat(transform(100));
      const min = Math.min(...values);
      const max = Math.max(...values);
      const margin = Math.max((max - min) * 0.08, log ? 0.06 : 4);
      const yMin = min - margin;
      const yMax = max + margin;
      const yTicks = [];
      if (log) {
        for (let power = Math.floor(yMin); power <= Math.ceil(yMax); power++) {
          yTicks.push(10 ** power, 3 * 10 ** power);
        }
      } else {
        const raw = (yMax - yMin) / 5;
        const unit = 10 ** Math.floor(Math.log10(raw));
        const step = [1, 2, 5, 10].find(factor => factor * unit >= raw) * unit;
        for (let value = Math.ceil(yMin / step) * step; value <= yMax; value += step) {
          if (Math.abs(value - 100) > step * 0.2) yTicks.push(value);
        }
        yTicks.push(100);
      }
      const x = day => 67 + (day - xMin) * 633 / (xMax - xMin);
      const y = value => 242 - (transform(value) - yMin) * 215 / (yMax - yMin);
      const yGuides = [...new Set([...yTicks, 50])].filter(value => transform(value) >= yMin && transform(value) <= yMax).map(value =>
        `<path class="${value === 100 ? 'halv__index-base' : ''}" d="M67 ${y(value)}H700"/>
          <text class="halv__axis-y" x="60" y="${y(value) + 4}" text-anchor="end">${num(value, 3)}</text>`).join('');
      const xGuides = [...new Set(Array.from({ length: 5 }, (_, i) => Math.round(xMin + (xMax - xMin) * i / 4)))].map(day =>
        `<path d="M${x(day)} 27V242"/><text class="halv__axis-x" x="${x(day)}" y="263" text-anchor="middle">${num(day)}d</text>`).join('');

      const active = visible.find(line => line.i === 3);
      const last = active?.values.at(-1);
      const fromTop = mode === 'top';
      const lastX = last ? x(last.day) : null;
      const dateGuide = last ? `<path class="halv__date-guide" d="M${lastX} 27V242"/>` : '';
      const relativeGuideLabel = fromTop && last ? visible.map(line => {
        const point = line.values.find(value => value.day === last.day);
        const date = cycles[line.i].top.date + last.day * DAY;
        const todayLabel = point?.live && line.i === 3 ? ' · Hoje' : '';
        return `${line.i + 1}º ciclo${todayLabel} · dia ${num(last.day)} pós-topo · ${dateBR(date)} · ${point ? 'Índice ' + num(point.index, 2) : 'índice indisponível'}`;
      }) : [];
      const relativeGuideHit = relativeGuideLabel.length ? `<path class="halv__guide-hit" d="M${lastX} 27V242" tabindex="0"
        aria-label="${relativeGuideLabel.join('. ')}" data-point="${relativeGuideLabel.join('&#10;')}"/>` : '';
      const pointLabel = p => p.live ? 'Hoje · ' + dateBR(p.date) : dateBR(p.date);
      const labelHalfWidth = last?.live ? 112 : 96;
      const labelX = last ? clamp(lastX, labelHalfWidth + 7, 713 - labelHalfWidth) : 0;
      const movement = last && (last.live || fromTop) ? change(100, last.index) : 0;
      const direction = movement < 0 ? 'down' : movement > 0 ? 'up' : 'flat';
      const movementLabel = (movement < 0 ? '▼ ' : movement > 0 ? '▲ ' : '') +
        Math.abs(movement).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
      const endLabel = last && fromTop ? `<g class="halv__last-label" aria-hidden="true">
        <path d="M${labelX} 24V25H${lastX}V27"/>
        <rect x="${labelX - labelHalfWidth}" y="1" width="${labelHalfWidth * 2}" height="23" rx="4"/>
        <text class="halv__relative-title" x="${labelX}" y="10" text-anchor="middle">4º ciclo${last.live ? ' hoje' : ''} · dia ${num(last.day)} pós-topo</text>
        <text x="${labelX}" y="21" text-anchor="middle">Índice ${num(last.index, 2)} · <tspan class="halv__today-${direction}">variação ${signedPct(movement)}</tspan></text>
      </g>` : last ? `<g class="halv__last-label" aria-hidden="true">
        <path d="M${labelX} 22V25H${lastX}V27"/>
        <rect x="${labelX - labelHalfWidth}" y="3" width="${labelHalfWidth * 2}" height="19" rx="4"/>
        <text x="${labelX}" y="16" text-anchor="middle">${last.live
          ? `<tspan class="halv__today-caption">HOJE · </tspan><tspan>Índice ${last.index.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</tspan><tspan class="halv__today-caption"> · </tspan><tspan class="halv__today-${direction}">${movementLabel}</tspan>`
          : `${num(last.index, 2)} · ${dateBR(last.date)}`}</text>
      </g>` : '';
      const previous = active?.values.at(-2);
      const liveGap = last?.live && previous && last.day - previous.day > 1;
      const gapLink = liveGap
        ? `<path class="halv__live-gap" d="M${x(previous.day)} ${y(previous.index)}L${x(last.day)} ${y(last.index)}"><title>Lacuna de ${last.day - previous.day - 1} dias entre o último fechamento e a cotação atual</title></path>`
        : '';
      const points = visible.map(line => line.weekly.flat().map((p, index) => {
        const endpoint = p === last;
        const relativeDay = fromTop ? ' · dia ' + num(p.day) + ' pós-topo' : '';
        const description = `${line.i + 1}º ciclo · ${pointLabel(p)}${relativeDay} · índice ${num(p.index, 2)}${endpoint && p.live ? ' · ' + movementLabel : ''}`;
        return `<circle class="${endpoint ? 'halv__last-point' : ''}" cx="${x(p.day)}" cy="${y(p.index)}" r="${endpoint ? 6 : 5}" fill="transparent"
          data-point="${description}" aria-label="${description}" tabindex="${endpoint || index === 0 ? 0 : -1}"/>`;
      }).join('')).join('');
      return `<div class="halv__chart-frame">
        <svg class="halv__chart" viewBox="0 0 720 282" role="group" aria-label="Índice de preço semanal por ciclo">
          <g class="halv__guides">${xGuides}${yGuides}${dateGuide}</g>
          ${visible.map(line => line.weekly.map(segment => segment.length === 1
            ? `<circle cx="${x(segment[0].day)}" cy="${y(segment[0].index)}" r="2.5" fill="${line.color}"/>`
            : `<polyline fill="none" stroke="${line.color}" stroke-width="${line.i === 3 ? 3 : 1.7}"
              points="${segment.map(p => `${x(p.day)},${y(p.index)}`).join(' ')}"/>`).join('')).join('')}
          ${gapLink}${endLabel}${relativeGuideHit}${points}
          ${fromTop ? '<text class="halv__axis-x halv__relative-title" x="384" y="278" text-anchor="middle">Dias após o topo</text>' : ''}
        </svg><output class="halv__tooltip" role="tooltip" hidden></output></div>
        ${comparisonStats(active, lines)}
        ${fromTop && last ? '<p class="halv__compare-note">A linha vertical compara o mesmo dia relativo após o topo em cada ciclo; as datas reais diferem entre os ciclos.</p>' : ''}
        ${liveGap ? '<p class="halv__compare-note">O trecho tracejado liga a cotação atual ao último fechamento disponível e indica uma lacuna.</p>' : ''}
        ${notice}`;
    }

    function comparisonStats(active, lines) {
      let peak = 0;
      let drawdown = 0;
      const closes = active?.values.filter(point => !point.live) || [];
      if (closes.length) {
        for (const point of closes) {
          peak = Math.max(peak, point.index);
          drawdown = Math.min(drawdown, change(peak, point.index));
        }
      }
      const last = active?.values.at(-1);
      const peers = last ? lines.filter(line => line.i !== 3).map(line =>
        line.values.find(point => point.day === last.day)).filter(Boolean) : [];
      const rank = peers.length ? 1 + peers.filter(point => point.index > last.index).length : null;
      return `<div class="halv__compare-stats" aria-label="Indicadores do quarto ciclo no recorte selecionado">
        <div>Múltiplo máximo <strong>${closes.length ? num(peak / 100, 2) + '×' : '—'}</strong></div>
        <div>Queda máxima <strong>${closes.length ? signedPct(drawdown) : '—'}</strong></div>
        <div>Posição no mesmo dia <strong>${rank ? `${rank}º de ${peers.length + 1}` : '—'}</strong></div>
      </div>`;
    }

    function renderCompare() {
      panel(1).innerHTML = info('Comparador de ciclos', `
        <div class="halv__controls"><label>Referência <select id="halv-mode">
          <option value="halving">Desde o Halving</option><option value="top">Desde o topo</option><option value="next">Até o próximo Halving · 600 dias</option>
        </select></label><label>Escala <select id="halv-scale"><option value="log">Logarítmica</option><option value="linear">Linear</option></select></label></div>
        <div class="halv__chips">${['blue', 'green', 'violet', 'amber'].map((color, i) =>
          `<button type="button" class="halv__${color}" aria-pressed="${!hidden.has(i)}" data-series="${i}">● ${i + 1}º ciclo</button>`).join('')}</div>
        <div id="halv-plot"></div>
        <details class="halv__methodology">
          <summary>Metodologia dos cálculos</summary>
          <p class="halv__compare-note"><strong>Preços-base (índice 100):</strong> <span id="halv-bases">—</span></p>
          <p class="halv__compare-note">Gráfico amostrado semanalmente. Múltiplo máximo compara o maior fechamento diário disponível ao preço-base. Queda máxima mede a maior queda de um pico de fechamento diário a um fechamento posterior. Os dois indicadores usam os fechamentos disponíveis, sem extremos intradiários ou cotação em aberto.</p>
          <p class="halv__compare-note">Fechamentos em UTC · ciclos 1–3: Bitstamp BTC/USD · ciclo 4: Binance BTC/USDT, com cotação atual do site quando disponível. O marcador Hoje usa o dia UTC da cotação, sem interpolação ou arredondamento para a semana.</p>
        </details>${historicalNote}`, 'chart');
      find('#halv-mode').value = mode;
      find('#halv-scale').value = scale;
      find('#halv-plot').innerHTML = plot();
    }

    async function loadSeries() {
      if (series || seriesLoading) return;
      seriesLoading = true;
      renderCompare();
      series = await Promise.all(cycles.map((cycle, i) =>
        candles(cycle.halving.date, cycles[i + 1]?.halving.date ?? today() - DAY, cycle !== current).catch(() => null)));
      seriesLoading = false;
      if (tab === 1) find('#halv-plot').innerHTML = plot();
    }

    function selectTab(index, focus = false) {
      tab = index;
      tabs.forEach((_, i) => {
        const button = find('#halv-nav-' + i);
        button.setAttribute('aria-selected', String(i === tab));
        button.tabIndex = i === tab ? 0 : -1;
        panel(i).hidden = i !== tab;
      });
      if (focus) find('#halv-nav-' + tab).focus();
      if (tab === 0) renderCurrent();
      if (tab === 1) { renderCompare(); loadSeries(); }
      if (tab === 2) renderFunds();
    }

    function paintMarket() {
      // Atualiza a cotação sem desfazer a interação com um controle em foco.
      if (tab === 0 && !panel(0).contains(document.activeElement)) renderCurrent();
      if (tab === 1 && series) {
        const chart = find('#halv-plot');
        if (!chart.matches(':hover, :focus-within')) chart.innerHTML = plot();
      }
      if (tab === 2) {
        if (panel(2).contains(document.activeElement)) updateSimulation();
        else renderFunds();
      }
    }

    async function refreshHeight() {
      try {
        const height = Number(await request('https://mempool.space/api/blocks/tip/height', 'text'));
        if (!Number.isSafeInteger(height) || height <= 0) return;
        const now = Date.now();
        tip = { height, checked: now, eta: tip?.height === height && tip.eta > now ? tip.eta : now + (targetBlock - height) * BLOCK_TIME };
        if (tab === 1 && mode === 'next' && !find('#halv-plot').matches(':hover, :focus-within')) {
          find('#halv-plot').innerHTML = plot();
        }
      } catch { /* mantém a última leitura com prazo de validade */ }
      updateClock();
    }

    async function refreshCandles() {
      try {
        const start = recent.length ? recent[recent.length - 1].date : current.top.date;
        const fresh = await candles(start, today(), false);
        if (!fresh.length || fresh[fresh.length - 1].date !== today()) throw new Error('Candles sem atualização');
        recent = [...new Map([...recent, ...fresh].map(row => [row.date, row])).values()];
        recentStatus = '';
      } catch {
        recentStatus = recent.length ? 'Candles desatualizados' : 'Candles indisponíveis';
      }
      paintMarket();
    }

    async function refreshPrice() {
      if (marketPrice() != null && quote.source === 'Ticker do site') return;
      try {
        const { price } = await request(BINANCE + '/ticker/price?symbol=BTCUSDT');
        const value = Number(price);
        if (Number.isFinite(value) && value > 0 && !(marketPrice() != null && quote.source === 'Ticker do site')) {
          quote = { price: value, at: Date.now(), source: 'Binance' };
        }
      } catch { /* a cotação expira quando não há fonte atualizada */ }
      paintMarket();
    }

    window.addEventListener('estudebitcoin:ticker-price', event => {
      const detail = event.detail;
      if (!detail || detail.market !== 'CRYPTO' || !/^BTC(?:USDT)?$/i.test(detail.symbol) ||
        !Number.isFinite(detail.price) || detail.price <= 0 || detail.stale) return;
      quote = { price: detail.price, at: Date.now(), source: 'Ticker do site' };
    });
    root.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (button?.dataset.tab != null) selectTab(Number(button.dataset.tab));
      if (button?.dataset.cycle != null) {
        selectedCycle = Number(button.dataset.cycle);
        find('.halv__history').innerHTML = history(market());
        find(`[data-cycle="${selectedCycle}"]`).focus({ preventScroll: true });
      }
      if (button?.dataset.series != null) {
        const index = Number(button.dataset.series);
        if (hidden.has(index)) hidden.delete(index);
        else hidden.add(index);
        button.setAttribute('aria-pressed', String(!hidden.has(index)));
        find('#halv-plot').innerHTML = plot();
      }
    });
    root.addEventListener('keydown', event => {
      if (event.target.dataset.tab == null) return;
      const next = { ArrowLeft: (tab + 2) % 3, ArrowRight: (tab + 1) % 3, Home: 0, End: 2 }[event.key];
      if (next == null) return;
      event.preventDefault();
      selectTab(next, true);
    });
    root.addEventListener('change', event => {
      if (event.target.id === 'halv-mode') mode = event.target.value;
      else if (event.target.id === 'halv-scale') scale = event.target.value;
      else return;
      find('#halv-plot').innerHTML = plot();
    });
    root.addEventListener('input', event => {
      if (event.target.id !== 'halv-simulate') return;
      simulated = Number(event.target.value);
      updateSimulation();
    });
    function chartTooltip(event) {
      const frame = find('.halv__chart-frame');
      const tooltip = frame?.querySelector('.halv__tooltip');
      if (!tooltip) return;
      const point = event.target.closest('[data-point]');
      if (!point || !frame.contains(point)) {
        tooltip.hidden = true;
        return;
      }
      const bounds = frame.getBoundingClientRect();
      const marker = point.getBoundingClientRect();
      const x = marker.left + marker.width / 2 - bounds.left;
      const guidePointer = point.classList.contains('halv__guide-hit') && event.type === 'pointermove';
      const y = (guidePointer ? event.clientY : marker.top + marker.height / 2) - bounds.top;
      tooltip.textContent = point.dataset.point;
      tooltip.hidden = false;
      tooltip.style.left = clamp(x + 12, 0, Math.max(0, bounds.width - tooltip.offsetWidth)) + 'px';
      const above = y - tooltip.offsetHeight - 8;
      tooltip.style.top = (above >= 0 ? above : y + 12) + 'px';
    }
    for (const eventName of ['focusin', 'pointermove', 'click']) {
      panel(1).addEventListener(eventName, chartTooltip);
    }
    function hideChartTooltip() {
      const tooltip = find('.halv__tooltip');
      if (tooltip) tooltip.hidden = true;
    }
    panel(1).addEventListener('pointerleave', hideChartTooltip);
    panel(1).addEventListener('focusout', hideChartTooltip);
    panel(1).addEventListener('keydown', event => {
      if (event.key === 'Escape') hideChartTooltip();
    });
    selectTab(0);
    refreshHeight();
    refreshCandles();
    refreshPrice();
    setInterval(updateClock, 1000);
    setInterval(paintMarket, 5000);
    setInterval(refreshHeight, 60000);
    setInterval(refreshPrice, 60000);
    setInterval(refreshCandles, 300000);
  }

  window.BIWidgets = window.BIWidgets || {};
  window.BIWidgets.halving = init;
})();
