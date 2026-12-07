/**
 * COTA OKX v1.1.0 화면 검증 — 메뉴 18종 + 신규 4개 화면을 412×915 실제 브라우저로 캡처한다.
 *
 *   npm run build && node scripts/qa-okx-v110.mjs
 *   URL=https://hw3238.github.io/okx-signal-scanner/ node scripts/qa-okx-v110.mjs   (라이브 확인)
 *
 *  · 결과: /workspace/browser/okx/v110/*.png
 *  · 콘솔 오류·실패 요청을 모아 마지막에 출력한다(429 는 거래소 한도라 제외).
 */
import { chromium } from 'playwright';
import './lib/chromium-env.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const OUT = process.env.OUT || '/workspace/browser/okx/v110';
fs.mkdirSync(OUT, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

function serve(port = 4180) {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    let file = path.join(root, url === '/' ? 'index.html' : url);
    if (!file.startsWith(root)) {
      res.writeHead(403).end();
      return;
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

const shot = async (page, name, fullPage = false) => {
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
  console.log('shot', name);
};

const main = async () => {
  const server = process.env.URL ? null : await serve(4180);
  const base = process.env.URL || 'http://127.0.0.1:4180/';
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const errors = [];
  const ctx = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => {
    localStorage.setItem(
      'cota.auth.session.v1',
      JSON.stringify({
        accessToken: 'qa-preview-token',
        refreshToken: 'qa-preview-refresh',
        expiresAt: Date.now() + 1000 * 60 * 60 * 24 * 30,
        user: { id: '00000000-0000-0000-0000-000000000000', email: 'qa-preview@cota.local' },
      }),
    );
    localStorage.setItem('cota.okx.exchange.v1', 'okx');
  });

  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  await shot(page, '00-boot');

  // 메뉴 허브 — 로그인 세션이 복원되고 거래소가 okx 면 하단 탭이 그려진다.
  await page.waitForSelector('.bottom-nav [data-tab="menu"]', { timeout: 30000 });
  await page.locator('.bottom-nav [data-tab="menu"]').click();
  await page.waitForTimeout(900);
  const hub = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('.menu-row')].map((r) => r.dataset.menu),
    tools: document.querySelector('.menu-hero-count b')?.textContent?.trim(),
    chips: [...document.querySelectorAll('[data-menu-chip]')].map((c) => c.textContent?.trim()),
  }));
  console.log('MENU', JSON.stringify(hub));
  await shot(page, '01-menu-hub', true);

  const back = async () => {
    await page.locator('.menu-back').click();
    await page.waitForTimeout(450);
  };

  // ⚡ 스파이크
  await page.locator('[data-menu="spike"]').click();
  await page.waitForSelector('[data-okx-spike]', { timeout: 20000 });
  await page.waitForTimeout(16000);
  const spike = await page.evaluate(() => ({
    rows: document.querySelectorAll('[data-spike-row]').length,
    top: document.querySelector('[data-spike-row]')?.getAttribute('data-spike-score'),
    text: document.querySelector('[data-okx-spike]')?.innerText?.slice(0, 120),
  }));
  console.log('SPIKE', JSON.stringify(spike));
  await shot(page, '02-spike-top');
  await page.locator('[data-spike-row]').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await shot(page, '03-spike-rows');
  await page.locator('[data-spike-filter="volume"]').click();
  await page.waitForTimeout(700);
  await shot(page, '03b-spike-volume-filter');
  await back();

  // 📊 포지션 관제탑 (브라우저 → 미리보기 자동 ON)
  await page.locator('[data-menu="positions"]').click();
  await page.waitForSelector('[data-okx-positions]', { timeout: 20000 });
  await page.waitForTimeout(1800);
  const pos = await page.evaluate(() => ({
    cards: document.querySelectorAll('[data-position-card]').length,
    preview: !!document.querySelector('[data-position-preview-banner]'),
    actions: [...document.querySelectorAll('[data-position-action]')].map((b) => b.textContent?.trim()),
  }));
  console.log('POSITIONS', JSON.stringify(pos));
  await shot(page, '04-positions-preview');
  await page.locator('[data-position-card]').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await shot(page, '04b-positions-cards');
  await page.locator('[data-position-action="partial"]').first().click();
  await page.waitForTimeout(900);
  await shot(page, '05-positions-partial');
  await page.locator('[data-position-action="breakeven"]').first().click();
  await page.waitForTimeout(900);
  await shot(page, '06-positions-breakeven');
  await back();

  // 🗺️ 히트맵
  await page.locator('[data-menu="heatmap"]').click();
  await page.waitForSelector('[data-okx-heatmap]', { timeout: 20000 });
  await page.waitForTimeout(3500);
  const heat = await page.evaluate(() => ({
    tiles: document.querySelectorAll('[data-heat-tile]').length,
    sectors: [...document.querySelectorAll('[data-heat-sector]')].map((b) => b.textContent?.trim()),
  }));
  console.log('HEATMAP', JSON.stringify(heat));
  await shot(page, '07-heatmap-top');
  await page.locator('[data-heat-map]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await shot(page, '08-heatmap-map');
  await page.locator('[data-heat-tile="BTCUSDT"]').click().catch(async () => {
    await page.locator('[data-heat-tile]').first().click();
  });
  await page.waitForTimeout(700);
  await shot(page, '09-heatmap-detail', true);
  await page.locator('[data-heat-open-walls]').click();
  await page.waitForSelector('[data-okx-walls]', { timeout: 20000 });
  await page.waitForTimeout(3000);
  await shot(page, '09b-walls-from-heatmap');
  await back();

  // 🧪 백테스트 랩
  await page.locator('[data-menu="backtestLab"]').click();
  await page.waitForSelector('[data-okx-backtest]', { timeout: 20000 });
  await page.waitForTimeout(15000);
  const lab = await page.evaluate(() => ({
    panels: document.querySelectorAll('.lab-stats .okx-stat').length,
    trades: document.querySelectorAll('[data-lab-trade]').length,
    meta: document.querySelector('.lab-meta')?.textContent?.trim(),
    text: document.querySelector('[data-okx-backtest]')?.innerText?.slice(0, 160),
  }));
  console.log('BACKTEST', JSON.stringify(lab));
  await shot(page, '10-backtest-lab', true);
  await page.locator('[data-lab-tf="4H"]').click();
  await page.locator('[data-lab-run]').click();
  await page.waitForTimeout(12000);
  await shot(page, '11-backtest-lab-4h', true);

  console.log('ERRORS', JSON.stringify(errors.filter((e) => !/429|Failed to load resource/.test(e)).slice(0, 10), null, 1));
  await browser.close();
  server?.close();
};

main().catch((e) => {
  console.error('QA FAILED', e);
  process.exitCode = 1;
});
