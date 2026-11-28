import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const pageUrl = pathToFileURL(resolve('ferramentas.html')).href;

async function withPage(width, fn) {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width, height: 1000 } });
  try {
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('estudebitcoin:ticker-price', {
      detail: { symbol: 'BTC', price: 59609.53, source: 'ui-test' }
    })));
    await page.waitForTimeout(50);
    return await fn(page);
  } finally { await browser.close(); }
}

test('layout mantém quatro colunas no desktop e duas no mobile', async () => {
  await withPage(1440, async page => {
    const ys = await page.locator('.lv2-cards .lv2-card').evaluateAll(cards => cards.map(x => Math.round(x.getBoundingClientRect().top)));
    assert.equal(new Set(ys.slice(0, 4)).size, 1); assert.equal(new Set(ys.slice(4)).size, 1);
  });
  await withPage(390, async page => {
    const cards = await page.locator('.lv2-cards .lv2-card').count();
    assert.equal(cards, 8);
  });
});

test('sessão limpa inicia com as quatro ordens de demonstração e permite adicionar novas ordens', async () => {
  await withPage(1440, async page => {
    assert.equal(await page.locator('tr[data-status="EXECUTED"]').count(), 2);
    assert.equal(await page.locator('tr[data-status="PENDING"]').count(), 2);
    assert.equal(await page.locator('tbody tr').nth(0).locator('[data-f="price"]').inputValue(), '65.919,00');
    assert.equal(await page.locator('tbody tr').nth(1).locator('[data-f="price"]').inputValue(), '62.000,00');
    assert.equal(await page.locator('tbody tr').nth(2).locator('[data-f="price"]').inputValue(), '56.000,00');
    assert.equal(await page.locator('tbody tr').nth(3).locator('[data-f="price"]').inputValue(), '52.000,00');
    await page.locator('.lv2-add').click();
    assert.equal(await page.locator('.lv2-orders tbody tr').count(), 5);
    const added = page.locator('.lv2-orders tbody tr').last().locator('[data-f="value"]');
    await added.fill('750,00');
    assert.equal(await added.inputValue(), '750,00');
  });
});

test('marcadores do termômetro não se sobrepõem nas larguras aprovadas', async () => {
  for (const width of [1920, 1440, 1366, 850, 390]) {
    await withPage(width, async page => {
      const boxes = await page.locator('.lv2-marker').evaluateAll(items => items.map(x => {
        const r = x.getBoundingClientRect(); return { left:r.left, right:r.right, top:r.top, bottom:r.bottom };
      }));
      for (let i=0;i<boxes.length;i++) for (let j=i+1;j<boxes.length;j++) {
        const a=boxes[i], b=boxes[j];
        const overlap = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        assert.equal(overlap, false, `sobreposição em ${width}px: ${i}/${j}`);
      }
    });
  }
});
