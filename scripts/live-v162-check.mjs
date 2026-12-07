/**
 * 🛡 라이브(배포본) v1.6.2 확인 — https://hw3238.github.io/bitget-signal-scanner/
 *
 *   node scripts/live-v162-check.mjs
 *
 *  1) 배포본 version.json = 1.6.2 (versionCode 17)
 *  2) 스캐너가 뜨고 카드가 그려진다(회원 세션 게이트 통과)
 *  3) 메뉴 → 자동매매 → `조기 손절 보호` 안내에 수익 중 모멘텀 반전 익절·트레일링이 보인다
 *  스크린샷: docs/screens/211-live-v162-scanner.png · 212-live-v162-early-stop.png (390×844)
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import './lib/chromium-env.mjs';
import { installE2EStubs, seedAuthSession } from './lib/auth-seed.mjs';

const URL = 'https://hw3238.github.io/bitget-signal-scanner/';
const OUT = 'docs/screens';
mkdirSync(OUT, { recursive: true });

const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const meta = await (await fetch(`${URL}version.json?t=${Date.now()}`)).json();
check('배포본 version.json = 1.6.2 / versionCode 17', meta.versionName === '1.6.2' && meta.versionCode === 17, `${meta.versionName} (${meta.versionCode})`);

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: 'ko-KR',
  timezoneId: 'Asia/Seoul',
});
await ctx.addInitScript(seedAuthSession);
await installE2EStubs(ctx);
await ctx.addInitScript(() => {
  localStorage.setItem('cota.exchange.v1', 'bitget');
  if (!localStorage.getItem('bgss.settings.v1')) localStorage.setItem('bgss.settings.v1', JSON.stringify({ refreshSec: 0 }));
});

const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e) => consoleErrors.push(String(e)));

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-exchange-chip]', { timeout: 60000 });
await page.waitForFunction(
  () => {
    const b = document.querySelector('.scanner-tab .rescan');
    return !!b && !b.classList.contains('busy');
  },
  { timeout: 180000 },
);
if ((await page.locator('.scanner-tab .signal-card:not(.skeleton)').count()) === 0) {
  const toggle = page.locator('.scanner-tab .ghost-toggle').first();
  if (((await toggle.textContent()) ?? '').includes('진행중만')) {
    await toggle.click();
    await page.waitForTimeout(700);
  }
  const all = page.locator('.scanner-tab [data-asset-filter] button[data-asset="all"]');
  if (await all.count()) await all.first().click();
  await page.waitForTimeout(700);
}
await page.waitForTimeout(600);
check(
  '스캐너 카드가 그려진다(로그인 게이트 통과)',
  (await page.locator('.scanner-tab .signal-card:not(.skeleton)').count()) > 0,
  `${await page.locator('.scanner-tab .signal-card:not(.skeleton)').count()}건`,
);
await page.screenshot({ path: `${OUT}/211-live-v162-scanner.png` });

/* 메뉴 → 자동매매 */
await page.evaluate(() => document.querySelector('[data-tab="menu"]')?.click());
await page.waitForTimeout(500);
await page.locator('[data-menu="auto"]').click();
await page.waitForSelector('[data-auto-root]', { timeout: 30000 });
await page.waitForTimeout(700);
const guardText = (await page.textContent('[data-auto-guards]')) ?? '';
check('자동매매 안전장치 카드에 수익 중 모멘텀 반전 익절 안내', /수익 중 모멘텀 반전 익절/.test(guardText), guardText.replace(/\s+/g, ' ').slice(0, 140));
check('자동매매 안내에 고점 대비 트레일링 청산 안내', /트레일링 청산/.test(guardText));
check('조기 청산 토글 기본값 = 켜기', (await page.locator('[data-auto-earlystop="on"].on').count()) === 1);
await page.locator('.auto-options').screenshot({ path: `${OUT}/212-live-v162-early-stop.png` }).catch(async () => {
  await page.screenshot({ path: `${OUT}/212-live-v162-early-stop.png` });
});
// 화면 전체(스크롤) 컷 — 잘림 없이 안내 문구가 한눈에 보이는 확인용
await page.locator('[data-auto-earlystop="on"]').scrollIntoViewIfNeeded();
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/213-live-v162-guards.png` });

check('콘솔 에러 0건', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));

await browser.close();

const pass = checks.filter((c) => c.ok).length;
console.log(`\n라이브 v1.6.2 확인: ${pass}/${checks.length} 통과`);
if (pass !== checks.length) process.exit(1);
