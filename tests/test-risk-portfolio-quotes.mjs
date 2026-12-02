/**
 * QA do painel Multiativos — cotações de STOCKS vindas do Worker:
 *  - payload sem `updatedAt` é rejeitado (não vira cotação "atual");
 *  - payload antigo é marcado como atrasado;
 *  - falha posterior preserva a última cotação e sinaliza atraso (markStale);
 *  - P/L por ativo é mantido mesmo com carteira parcialmente cotada;
 *  - métricas consolidadas incompletas não são apresentadas como definitivas.
 *
 * Run: node --test tests/test-risk-portfolio-quotes.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const PAGE = new URL('../index.html', import.meta.url).href;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

test('Risk Engine Multiativos: updatedAt do Worker, atraso e métricas parciais', async () => {
  const browser = await chromium.launch({ headless: true, executablePath: CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    let mode = 'missing';
    const payload = (updatedAt, marketTimestamp, marketState = 'REGULAR') => JSON.stringify({
      window: '24h',
      ...(updatedAt ? { updatedAt } : {}),
      quotes: [{ symbol: 'NVDA', price: 263.37, currency: 'USD', marketTimestamp, marketState }],
    });

    await page.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith('file:')) return route.continue();
      // Só a requisição do painel (assets=NVDA) é respondida; os demais
      // broadcasts do ticker ficam bloqueados para isolar o cenário.
      if (url.includes('/api/quotes') && url.includes('assets=NVDA&')) {
        if (mode === 'fail') return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
        if (mode === 'missing') return route.fulfill({ contentType: 'application/json', body: payload(null) });
        if (mode === 'stale') return route.fulfill({ contentType: 'application/json', body: payload(new Date().toISOString(), new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()) });
        return route.fulfill({ contentType: 'application/json', body: payload(new Date().toISOString(), new Date().toISOString()) });
      }
      return route.abort();
    });
    await page.routeWebSocket('**/*', ws => ws.close());

    await page.goto(PAGE, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => { document.getElementById('rp-painel').open = true; });
    await page.click('#rp-add-toggle');
    await page.click('#rp-tab-stocks');
    await page.fill('#rp-stock-symbol', 'NVDA');
    await page.fill('#rp-quantity', '2.5');
    await page.fill('#rp-average', '240');
    await page.click('#rp-add');

    const rowText = () => page.locator('#rp-positions .rp-row').filter({ hasText: 'NVDA' }).textContent();
    const text = (id) => page.locator('#' + id).textContent();
    const refresh = async () => { await page.click('#rp-refresh'); await page.waitForTimeout(200); };

    // 1) Payload sem updatedAt: rejeitado, nenhuma cotação é exibida.
    mode = 'missing';
    await refresh();
    assert.match((await text('rp-valid-quotes')).trim(), /^0 de 6/, 'payload sem updatedAt não fornece cotação');
    assert.match(await rowText(), /Cotação indisponível/);
    assert.match(await text('rp-status'), /Falha ao atualizar STOCKS/i);

    // 2) Payload válido: cotação exibida, carteira parcialmente cotada (1/6).
    mode = 'fresh';
    await refresh();
    assert.match(await rowText(), /263,37/);
    assert.match(await text('rp-updated'), /Atualizado parcialmente \(1\/6\)/);
    assert.match((await text('rp-valid-quotes')).trim(), /^1 de 6/);
    assert.match(await rowText(), /58,43/, 'P/L do ativo cotado: (263,37 − 240) × 2,5 = 58,43');
    assert.match(await text('rp-equity'), /parcial/i, 'patrimônio consolidado sinalizado como parcial');
    assert.equal((await text('rp-leverage')).trim(), 'Indisponível', 'alavancagem não é calculada com dados incompletos');
    assert.match(await page.locator('#rp-leverage').getAttribute('title'), /incompletas/i);
    assert.equal((await text('rp-risk')).trim(), 'INDETERMINADO');
    assert.equal(await page.locator('#rp-risk-card').getAttribute('data-tone'), 'neutral');

    // 3) Payload antigo (2h): mesma cotação, marcada como atrasada.
    mode = 'stale';
    await refresh();
    assert.match(await rowText(), /263,37/);
    assert.match(await rowText(), /atrasada/i);
    assert.match(await text('rp-updated'), /atrasada/i);

    // 4) Falha: preço não muda, mas markStale força a reavaliação visual.
    mode = 'fail';
    await refresh();
    assert.match(await rowText(), /263,37/, 'última cotação válida preservada');
    assert.match(await rowText(), /atrasada/i);
    assert.match(await text('rp-updated'), /atrasada/i);
    assert.match((await text('rp-valid-quotes')).trim(), /^1 de 6/);

    // 5) Recuperação: volta a atualizar sem atraso.
    mode = 'fresh';
    await refresh();
    assert.match(await rowText(), /263,37/);
    assert.doesNotMatch(await rowText(), /atrasada/i);
    assert.match(await text('rp-updated'), /Atualizado parcialmente \(1\/6\)/);

    assert.deepEqual(errors, [], 'sem erros JS: ' + errors.join('; '));
  } finally {
    await browser.close();
  }
});
