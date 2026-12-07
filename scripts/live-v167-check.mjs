/**
 * 🛡 라이브(배포본) v1.6.7 확인 — https://hw3238.github.io/bitget-signal-scanner/
 *
 *   node scripts/live-v167-check.mjs
 *
 *  1) 배포본 version.json = 1.6.7 (versionCode 22) · 최신 릴리즈 = v1.6.7 · APK 자산 이름 유지
 *  2) 메뉴 → 자동매매: 조기 손절 보호 안내에 기법별 기준(빠른형 −0.25R 전량 · 여유형 −0.45R 50% 분할 · 15분·5분봉 동시)
 *  3) 전략 엔진(메뉴 → 전략 엔진): 기법별 조기 손절 안내 문단 + 손절폭 상한 유지(3.5%/4.5%)
 *  4) 스캐너: 코인 전용 유지(자산 필터 2택) · 콘솔 오류 0
 *  5) 스크린샷: docs/screens/239-live-v167-auto-earlystop.png · 240-live-v167-engine-earlystop.png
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
check('배포본 version.json = 1.6.7 / versionCode 22', meta.versionName === '1.6.7' && meta.versionCode === 22, `${meta.versionName} (${meta.versionCode})`);
check('배포본 notes 에 기법별 조기 손절이 들어간다', /조기 손절/.test(meta.notes) && /0\.25R/.test(meta.notes), meta.notes);

const release = await (
  await fetch('https://api.github.com/repos/hw3238/bitget-signal-scanner/releases/latest', {
    headers: { 'user-agent': 'cota-live-check' },
  })
).json();
check(
  '최신 릴리즈 = v1.6.7 · APK 자산 이름 유지',
  release?.tag_name === 'v1.6.7' && (release?.assets ?? []).some((a) => a.name === 'bitget-crt-scanner.apk'),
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
/** 가로 스크롤을 모두 0으로 — 좌측 라벨이 잘린 채로 찍히지 않게 */
const resetScrollX = () =>
  page.evaluate(() => {
    document.querySelectorAll('*').forEach((el) => {
      if (el.scrollLeft > 0) el.scrollLeft = 0;
    });
    document.documentElement.scrollLeft = 0;
    document.body.scrollLeft = 0;
  });

const assets = await page.evaluate(() => [...document.querySelectorAll('[data-asset-filter] button')].map((b) => b.textContent?.trim()));
check('자산 필터 = 코인·전체 (코인 전용 유지)', assets.length === 2 && assets.includes('코인') && !assets.includes('주식선물'), assets.join('|'));

/* ---------- 메뉴 → 자동매매: 조기 손절 안내 ---------- */
await page.evaluate(() => document.querySelector('[data-tab="menu"]')?.click());
await page.waitForTimeout(400);
await page.locator('[data-menu="auto"]').click();
await page.waitForTimeout(1600);
const autoText = await text('.auto-options');
check(
  '자동매매: 기법별 빠른형 −0.25R 전량 안내',
  /빠른형은\s*−?0\.25R\s*전량/.test(autoText),
  (autoText.match(/빠른형[^·]{0,60}/) ?? [''])[0],
);
check(
  '자동매매: 여유형 −0.45R 50% 분할 안내',
  /여유형은\s*−?0\.45R\s*50%\s*분할/.test(autoText),
  (autoText.match(/여유형[^·]{0,60}/) ?? [''])[0],
);
check('자동매매: 15분·5분봉 동시 꺾임 확인 문구', /15분·5분봉 동시 꺾임/.test(autoText), (autoText.match(/15분·5분봉[^·]{0,30}/) ?? [''])[0]);
await page.evaluate(() => {
  const el = document.querySelector('[data-auto-earlystop="on"]');
  if (el) {
    const top = el.getBoundingClientRect().top + window.scrollY - 200;
    window.scrollTo(0, Math.max(0, top));
  }
});
await resetScrollX();
await page.waitForTimeout(900);
await page.screenshot({ path: `${OUT}/239-live-v167-auto-earlystop.png`, fullPage: false });

/* ---------- 메뉴 → 전략 엔진: 기법별 조기 손절 문단 ---------- */
await page.evaluate(() => document.querySelector('[data-tab="menu"]')?.click());
await page.waitForTimeout(400);
await page.locator('[data-menu="engine"]').click();
await page.waitForTimeout(2000);
const engineNote = await text('[data-engine-earlystop]');
check(
  '전략 엔진: 기법별 조기 손절 문단(−0.25R 전량 · −0.45R 절반)',
  /−0\.25R|0\.25R/.test(engineNote) && /0\.45R/.test(engineNote) && /15분·5분봉/.test(engineNote),
  engineNote.slice(0, 120),
);
const engineAll = await text('.engine-tab');
check('전략 엔진: 손절폭 상한 유지(1H 3.5% · 4H 4.5%)', /3\.5%\(1H\)/.test(engineAll) && /4\.5%\(4H\)/.test(engineAll), (engineAll.match(/손절폭이[^.]{0,60}/) ?? [''])[0]);
const noteBox = page.locator('[data-engine-earlystop]').first();
await noteBox.scrollIntoViewIfNeeded().catch(() => {});
await page.evaluate(() => {
  const el = document.querySelector('[data-engine-earlystop]');
  if (el) {
    const top = el.getBoundingClientRect().top + window.scrollY - 150;
    window.scrollTo(0, Math.max(0, top));
  }
});
await resetScrollX();
await page.waitForTimeout(900);
await page.screenshot({ path: `${OUT}/240-live-v167-engine-earlystop.png`, fullPage: false });

check('콘솔 오류 0건', errors.length === 0, errors.slice(0, 2).join(' | '));

console.log('');
console.log(`라이브 v1.6.7 확인: ${checks.filter((c) => c.ok).length}/${checks.length} 통과`);
await browser.close();
if (checks.some((c) => !c.ok)) process.exit(1);
