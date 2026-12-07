/**
 * COTA OKX v1.1.1 화면 검증 — 메뉴 19종 + 🪂 고점 숏 탐지기 실제 OKX 급등 스캔을 412×915 로 캡처한다.
 *
 *   npm run build && node scripts/qa-okx-v111.mjs
 *   URL=https://hw3238.github.io/okx-signal-scanner/ node scripts/qa-okx-v111.mjs   (라이브 확인)
 *
 *  · 결과: /workspace/browser/okx/v111/*.png
 *  · 콘솔 오류·실패 요청을 모아 마지막에 출력한다(429 는 거래소 한도라 제외).
 */
import { chromium } from 'playwright';
import './lib/chromium-env.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const OUT = process.env.OUT || '/workspace/browser/okx/v111';
fs.mkdirSync(OUT, { recursive: true });
/** 콘솔 + 파일 동시 기록 — 백그라운드 실행에서도 진행 상황이 남는다. */
const LOG = `${OUT}-qa.log`;
fs.writeFileSync(LOG, '');
const log = (...args) => {
  const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
};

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

function serve(port = 4181) {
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
  try {
    // 전체 페이지 캡처는 카드 12장이면 8000px 를 넘어 오래 걸린다 — 넉넉한 시간을 준다.
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage, timeout: 60000 });
    log('shot', name);
  } catch (e) {
    log('shot-failed', name, String(e).slice(0, 140));
  }
};

const main = async () => {
  const server = process.env.URL ? null : await serve(4181);
  const base = process.env.URL || 'http://127.0.0.1:4181/';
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
  page.setDefaultTimeout(8000);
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
  await page.waitForSelector('.bottom-nav [data-tab="menu"]', { timeout: 40000 });
  await page.waitForTimeout(1200);
  const version = await page.evaluate(async () => (await fetch('./version.json')).json());
  log('VERSION', JSON.stringify(version));

  // 메뉴 허브 — 19개 도구 + 고점 숏 행
  await page.locator('.bottom-nav [data-tab="menu"]').click();
  await page.waitForTimeout(1000);
  const hub = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('.menu-row')].map((r) => r.dataset.menu),
    tools: document.querySelector('.menu-hero-count b')?.textContent?.trim(),
    chips: [...document.querySelectorAll('[data-menu-chip]')].map((c) => c.textContent?.trim()),
    peakRow: !!document.querySelector('[data-menu="peakShort"]'),
    radarOrder: [...document.querySelectorAll('[data-menu-group="radar"] .menu-row')].map((r) => r.dataset.menu),
  }));
  log('MENU', JSON.stringify(hub));
  await shot(page, '01-menu-hub', true);
  await page.locator('[data-menu="peakShort"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, '02-menu-peak-short-row');

  // 🪂 고점 숏 탐지기 — 실제 OKX 급등 코인 스캔
  await page.locator('[data-menu="peakShort"]').click();
  await page.waitForSelector('[data-okx-peak]', { timeout: 20000 });
  await page.waitForTimeout(1500);
  await shot(page, '03-peak-scan-start');
  await page.waitForSelector('[data-peak-card]', { timeout: 180000 });
  await page.waitForTimeout(2500);
  const scan = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-peak-card]')];
    const first = cards[0];
    const num = (sel) => document.querySelector(sel)?.textContent?.trim() ?? '';
    return {
      cards: cards.length,
      top: num('[data-peak-top]'),
      topScore: num('[data-peak-top-score]'),
      high: num('[data-peak-high-count]'),
      failed: num('[data-peak-failed]'),
      sub: num('[data-peak-sub]'),
      firstSymbol: first?.dataset.peakCard,
      firstScore: first?.dataset.peakScore,
      firstText: first?.innerText?.slice(0, 420),
      reqs: [...(first?.querySelectorAll('[data-peak-req]') ?? [])].map(
        (r) => `${r.dataset.peakReq}:${r.dataset.state}:${(r.textContent ?? '').trim()}`,
      ),
      plan: first?.querySelector('.peak-plan')?.textContent?.trim(),
    };
  });
  log('PEAK-SCAN', JSON.stringify(scan, null, 1));
  await shot(page, '04-peak-top');
  await page.locator('[data-peak-card]').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await shot(page, '05-peak-card-1');

  // 근거 펼침 · 복사
  await page.locator('.peak-basis summary').first().click({ timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(500);
  await shot(page, '06-peak-basis');
  const copyBtn = page.locator('[data-peak-copy]').first();
  await copyBtn.scrollIntoViewIfNeeded();
  await copyBtn.click({ timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(600);
  const copyText = await page.evaluate(() => document.querySelector('.tab, [data-okx-peak]')?.textContent?.includes('복사됨'));
  log('COPY', JSON.stringify({ copiedFeedback: !!copyText }));
  await shot(page, '07-peak-actions');

  // 필터·정렬
  for (const key of ['high', 'rejection', 'funding', 'all']) {
    await page.locator(`[data-peak-filter="${key}"]`).click({ timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(500);
    if (key === 'rejection') await shot(page, '08-peak-filter-rejection');
  }
  for (const key of ['change', 'rr', 'score']) {
    await page.locator(`[data-peak-sort="${key}"]`).click({ timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(400);
    if (key === 'rr') await shot(page, '09-peak-sort-rr');
  }

  // 카드 스크롤 · 하단 안내 (같은 화면에서 캡처 — 다시 열면 재스캔이라 시간이 든다)
  await page.locator('[data-peak-card]').nth(2).scrollIntoViewIfNeeded({ timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(500);
  await shot(page, '10-peak-cards-scroll');
  await page.locator('.feed-note').last().scrollIntoViewIfNeeded({ timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(400);
  await shot(page, '11-peak-foot');

  // 오더북 벽 바로가기 — 그 종목의 호가 화면으로 이동
  await page.locator('[data-peak-card]').first().scrollIntoViewIfNeeded({ timeout: 6000 }).catch(() => {});
  const wallsBtn = page.locator('[data-peak-walls]').first();
  await wallsBtn.scrollIntoViewIfNeeded({ timeout: 6000 }).catch(() => {});
  await wallsBtn.click({ timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(3500);
  const wallsOpen = await page.evaluate(() => !!document.querySelector('[data-okx-walls]'));
  log('WALLS', JSON.stringify({ opened: wallsOpen }));
  await shot(page, '12-peak-to-walls');

  log('ERRORS', JSON.stringify(errors.filter((e) => !/429|Failed to load resource/.test(e)).slice(0, 10), null, 1));
  await browser.close();
  server?.close();
};

main().catch((e) => {
  console.error('QA FAILED', e);
  process.exitCode = 1;
});
