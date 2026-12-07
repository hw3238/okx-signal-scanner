/**
 * COTA OKX QA — 정적 dist 를 같은 프로세스에서 띄우고 Playwright 로 실제 화면을 확인·캡처한다.
 *   node scripts/qa-okx.mjs
 *   URL=https://hw3238.github.io/okx-signal-scanner/ node scripts/qa-okx.mjs
 */
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const OUT = process.env.OUT || '/workspace/browser/okx';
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

function serve() {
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
  return new Promise((resolve) => server.listen(4173, '127.0.0.1', () => resolve(server)));
}

async function openApp(browser, base) {
  const ctx = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => {
    if (m.type() === 'error') logs.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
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
  return { ctx, page, logs };
}

const shot = async (page, name, fullPage = false) => {
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
  console.log('shot', name);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = process.env.URL ? null : await serve();
  const base = process.env.URL || 'http://127.0.0.1:4173/';
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const { page, logs } = await openApp(browser, base);
  await page.waitForTimeout(1500);
  await shot(page, '01-boot');

  // 스캔 완료까지
  for (let i = 0; i < 45; i++) {
    await page.waitForTimeout(2000);
    const status = await page.locator('.app-status .status-text').innerText().catch(() => '');
    const cards = await page.locator('[data-signal-card]').count();
    if (i % 3 === 0) console.log('scan', i, status, 'cards', cards);
    if (status.includes('갱신') && cards > 0) break;
  }
  await shot(page, '02-scanner');
  await page.screenshot({ path: `${OUT}/02-scanner-full.png`, fullPage: true });

  // 메뉴
  await page.locator('.bottom-nav [data-tab="menu"]').click();
  await page.waitForTimeout(600);
  await shot(page, '03-menu', true);

  const openTool = async (key, name, wait = 6000) => {
    await page.locator(`[data-menu="${key}"]`).first().click();
    await page.waitForTimeout(wait);
    await shot(page, name, true);
  };
  await openTool('bias', '04-bias', 12000);
  await page.locator('.menu-back').click();
  await page.waitForTimeout(400);
  await openTool('funding', '05-funding', 14000);
  await page.locator('.menu-back').click();
  await page.waitForTimeout(400);
  await openTool('walls', '06-walls', 8000);
  await page.locator('.menu-back').click();
  await page.waitForTimeout(400);
  await openTool('whale', '07-whale', 9000);
  await page.locator('.menu-back').click();
  await page.waitForTimeout(400);

  // 시황 / 기록 / 설정
  await page.locator('.bottom-nav [data-tab="market"]').click();
  await page.waitForTimeout(2500);
  await shot(page, '08-market', true);
  await page.locator('.bottom-nav [data-tab="history"]').click();
  await page.waitForTimeout(800);
  await shot(page, '09-history', true);
  await page.locator('.bottom-nav [data-tab="settings"]').click();
  await page.waitForTimeout(800);
  await shot(page, '10-settings', true);

  console.log('LOGS', JSON.stringify(logs.slice(0, 12), null, 1));
  await browser.close();
  server?.close();
}
