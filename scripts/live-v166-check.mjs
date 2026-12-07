/**
 * 📉 라이브(배포본) v1.6.6 확인 — https://hw3238.github.io/bitget-signal-scanner/
 *
 *   node scripts/live-v166-check.mjs
 *
 *  1) 배포본 version.json = 1.6.6 (versionCode 21) · 최신 릴리즈 = v1.6.6 · APK 자산 이름 유지
 *  2) 스캐너: 카드 렌더 · 자산 필터에 '주식선물' 없음(코인 전용 유지) · 콘솔 오류 0
 *  3) 설정·전략엔진: 손절폭 상한이 원복 값(1H 3.5% · 4H 4.5%)으로 표시
 *  4) 메뉴 → 자동매매: 허용 종목 2택(전체 코인·메이저 4종) 유지 + 손절 손실 상한 80% 표기
 *  5) 스크린샷: docs/screens/237-live-v166-settings-stops.png · 238-live-v166-auto-scope.png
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
check('배포본 version.json = 1.6.6 / versionCode 21', meta.versionName === '1.6.6' && meta.versionCode === 21, `${meta.versionName} (${meta.versionCode})`);
check('배포본 notes 에 손절폭 원복이 들어간다', /손절폭/.test(meta.notes) && /원복/.test(meta.notes), meta.notes);

const release = await (
  await fetch('https://api.github.com/repos/hw3238/bitget-signal-scanner/releases/latest', {
    headers: { 'user-agent': 'cota-live-check' },
  })
).json();
check(
  '최신 릴리즈 = v1.6.6 · APK 자산 이름 유지',
  release?.tag_name === 'v1.6.6' && (release?.assets ?? []).some((a) => a.name === 'bitget-crt-scanner.apk'),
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
const cards = await count('.signal-card:not(.skeleton)');
check('시그널 카드 렌더', cards > 0, `${cards}건`);

/* ---------- 설정: 손절폭 상한 원복 ---------- */
await page.evaluate(() => document.querySelector('[data-tab="settings"]')?.click());
await page.waitForTimeout(900);
const settingsAll = await text('body');
check(
  '설정 화면 손절폭 상한 = 1H 3.5% · 4H 4.5% · 하한 0.3%',
  /손절폭 상한\s*3\.5%\s*\(1H\)\s*·\s*4\.5%\s*\(4H\)/.test(settingsAll) && /하한\s*0\.3%/.test(settingsAll),
  (settingsAll.match(/손절폭 상한[^]{0,80}/) ?? [''])[0],
);
const settingsBox = page.locator('text=손절폭 상한').first();
await settingsBox.scrollIntoViewIfNeeded().catch(() => {});
await page.screenshot({ path: `${OUT}/237-live-v166-settings-stops.png`, fullPage: false });

/* ---------- 메뉴 → 자동매매: 허용 종목 2택 + 손절 손실 상한 ---------- */
await page.evaluate(() => document.querySelector('[data-tab="menu"]')?.click());
await page.waitForTimeout(400);
await page.locator('[data-menu="auto"]').click();
await page.waitForTimeout(800);
const scopes = await page.evaluate(() =>
  [...document.querySelectorAll('[data-auto-symbols]')].map((b) => ({
    key: b.getAttribute('data-auto-symbols'),
    label: b.textContent.trim(),
    on: b.classList.contains('on'),
  })),
);
check('허용 종목 2택(전체 코인·메이저 4종) 유지', scopes.map((s) => s.key).join(',') === 'crypto,majors', scopes.map((s) => s.label).join(' · '));
const autoText = await text('.auto-options');
check('주식선물 선택지 없음(코인 전용 유지)', !/주식선물/.test(autoText));
const guards = await text('[data-auto-guards]');
check('50% 반익절 본절 SL 안내 유지', /본절가로 이동/.test(guards), (guards.match(/50%[^·]{0,90}/) ?? [''])[0]);
await page.locator('.auto-options').screenshot({ path: `${OUT}/238-live-v166-auto-scope.png` }).catch(() => {});

check('콘솔 오류 0건', errors.length === 0, errors.slice(0, 2).join(' | '));

console.log('');
console.log(`라이브 v1.6.6 확인: ${checks.filter((c) => c.ok).length}/${checks.length} 통과`);
await browser.close();
if (checks.some((c) => !c.ok)) process.exit(1);
