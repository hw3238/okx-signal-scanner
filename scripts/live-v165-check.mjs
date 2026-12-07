/**
 * 🧹 라이브(배포본) v1.6.5 확인 — https://hw3238.github.io/bitget-signal-scanner/
 *
 *   node scripts/live-v165-check.mjs
 *
 *  1) 배포본 version.json = 1.6.5 (versionCode 20) · 최신 릴리즈 = v1.6.5 · APK 자산 이름 유지
 *  2) 스캐너: 자산 필터에 '주식선물' 없음(코인·전체) · 카드에 주식선물 배지 없음 · 카드 렌더 · 콘솔 오류 0
 *  3) 메뉴 → 자동매매: 허용 종목 2택(전체 코인·메이저 4종) · 50% 반익절 본절 SL 안내
 *  4) 스크린샷: docs/screens/235-live-v165-scanner.png · 236-live-v165-auto-scope.png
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
check('배포본 version.json = 1.6.5 / versionCode 20', meta.versionName === '1.6.5' && meta.versionCode === 20, `${meta.versionName} (${meta.versionCode})`);
check('배포본 notes 에 주식 선물 제거가 들어간다', /주식 선물 제거/.test(meta.notes), meta.notes);

const release = await (
  await fetch('https://api.github.com/repos/hw3238/bitget-signal-scanner/releases/latest', {
    headers: { 'user-agent': 'cota-live-check' },
  })
).json();
check(
  '최신 릴리즈 = v1.6.5 · APK 자산 이름 유지',
  release?.tag_name === 'v1.6.5' && (release?.assets ?? []).some((a) => a.name === 'bitget-crt-scanner.apk'),
  `${release?.tag_name} · ${(release?.assets ?? []).map((a) => a.name).join(',')}`,
);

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
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED|403/.test(m.text())) errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.scanner-tab', { timeout: 60000 });
await page.waitForFunction(
  () => {
    const b = document.querySelector('.scanner-tab .rescan');
    return !!b && !b.classList.contains('busy');
  },
  { timeout: 180000 },
);
await page.waitForTimeout(1200);

const text = (sel) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, ' ').trim() ?? '', sel);
const count = (sel) => page.evaluate((s) => document.querySelectorAll(s).length, sel);

const assets = await page.evaluate(() => [...document.querySelectorAll('[data-asset-filter] button')].map((b) => b.textContent?.trim()));
check('자산 필터 = 코인·전체 (주식선물 없음)', assets.length === 2 && assets.includes('코인') && !assets.includes('주식선물'), assets.join('|'));
check((await count('[data-asset-filter] button[data-asset="stock"]')) === 0, '주식선물 자산 버튼 0건');
const cards = await count('.signal-card:not(.skeleton)');
check(cards > 0, '시그널 카드 렌더', `${cards}건`);
const stockBadges = await page.evaluate(
  () => [...document.querySelectorAll('.signal-card .asset')].filter((e) => e.textContent?.trim() === '주식선물').length,
);
check('주식선물 카드 0건', stockBadges === 0, `${stockBadges}건`);
check(!/주식선물/.test(await text('.list-head')), '필터 요약 문구에 주식선물 없음', (await text('.list-head')).slice(0, 90));
await page.screenshot({ path: `${OUT}/235-live-v165-scanner.png`, fullPage: false });

/* ---------- 메뉴 → 자동매매: 허용 종목 2택 ---------- */
await page.evaluate(() => document.querySelector('[data-tab="menu"]')?.click());
await page.waitForTimeout(500);
await page.locator('[data-menu="auto"]').click();
await page.waitForTimeout(800);
const scopes = await page.evaluate(() =>
  [...document.querySelectorAll('[data-auto-symbols]')].map((b) => ({
    key: b.getAttribute('data-auto-symbols'),
    label: b.textContent.trim(),
    on: b.classList.contains('on'),
  })),
);
check(
  '허용 종목 2택(전체 코인·메이저 4종)',
  scopes.map((s) => s.key).join(',') === 'crypto,majors',
  scopes.map((s) => s.label).join(' · '),
);
check('기본 허용 종목 = 전체 코인', scopes.some((s) => s.key === 'crypto' && s.on));
const autoText = await text('.auto-options');
check(!/주식선물/.test(autoText) && !/코인\+주식/.test(autoText), '주식선물 허용 선택지 없음');
const guards = await text('[data-auto-guards]');
check(/본절가로 이동/.test(guards), '50% 반익절 문구에 본절 SL 안내', (guards.match(/50%[^·]{0,90}/) ?? [''])[0]);
await page.locator('.auto-options').screenshot({ path: `${OUT}/236-live-v165-auto-scope.png` }).catch(() => {});

check('콘솔 오류 0건', errors.length === 0, errors.slice(0, 2).join(' | '));

console.log('');
console.log(`라이브 v1.6.5 확인: ${checks.filter((c) => c.ok).length}/${checks.length} 통과`);
await browser.close();
if (checks.some((c) => !c.ok)) process.exit(1);
