/**
 * 🪙 라이브(배포본) v1.6.8 확인 — https://hw3238.github.io/bitget-signal-scanner/
 *
 *   node scripts/live-v168-check.mjs
 *
 *  1) 배포본 version.json = 1.6.8 (versionCode 22) · 최신 릴리즈는 v1.6.7 APK 그대로(웹 전용 배포)
 *  2) 메뉴: `🪙 알트코인 시그널` CTA · 도구 수 17 · 자동매매 CTA 유지
 *  3) 메뉴 → 알트코인 시그널: 배너(주요 20종 제외 · 24h $1M+ · 상위 50개 · 7대 전략 동일 적용) + `↻ 알트 스캔`
 *  4) 진입 즉시 스캔 → 완료 후 대상 50개 · 주요 코인 없는 카드 · 섹터/거래대금/24h 배지
 *  5) 메인 스캐너 분리(스냅숏 유지) · 콘솔 오류 0건
 *  6) 스크린샷: docs/screens/241-live-v168-menu-alt.png · 242-live-v168-alt-banner.png · 243-live-v168-alt-cards.png
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import './lib/chromium-env.mjs';
import { installE2EStubs, seedAuthSession } from './lib/auth-seed.mjs';

const URL = 'https://hw3238.github.io/bitget-signal-scanner/';
const OUT = 'docs/screens';
const MAJOR = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE', 'ADA', 'AVAX', 'LINK', 'TON', 'TRX', 'DOT', 'SUI', 'APT', 'NEAR', 'LTC', 'BCH', 'UNI', 'ARB', 'OP'];
mkdirSync(OUT, { recursive: true });

const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const meta = await (await fetch(`${URL}version.json?t=${Date.now()}`)).json();
check('배포본 version.json = 1.6.8 / versionCode 22', meta.versionName === '1.6.8' && meta.versionCode === 22, `${meta.versionName} (${meta.versionCode})`);
check('배포 notes 에 알트코인 시그널', /알트코인 시그널/.test(meta.notes ?? ''), meta.notes);

const release = await (
  await fetch('https://api.github.com/repos/hw3238/bitget-signal-scanner/releases/latest', {
    headers: { 'user-agent': 'cota-live-check' },
  })
).json();
check(
  '웹 전용 배포 — APK 릴리즈(v1.6.7)·자산 이름 유지',
  release?.tag_name === 'v1.6.7' && (release?.assets ?? []).some((a) => a.name === 'bitget-crt-scanner.apk'),
  `${release?.tag_name} · ${(release?.assets ?? []).map((a) => a.name).join(',')}`,
);

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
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
    if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED|403|429/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));

  const text = (sel) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, ' ').trim() ?? '', sel);
  const resetScrollX = () =>
    page.evaluate(() => {
      document.querySelectorAll('*').forEach((el) => {
        if (el.scrollLeft > 0) el.scrollLeft = 0;
      });
      document.documentElement.scrollLeft = 0;
      document.body.scrollLeft = 0;
    });

  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.scanner-tab', { timeout: 60000 });
  await page.waitForFunction(
    () => {
      const b = document.querySelector('.scanner-tab .rescan');
      return !!b && !b.classList.contains('busy');
    },
    { timeout: 180000 },
  );
  const snapBefore = await page.evaluate(() => localStorage.getItem('cota.scan.snapshot.v2') ?? '');
  const mainMarkets = snapBefore ? JSON.parse(snapBefore).markets : 0;

  /* ---------- 메뉴 ---------- */
  await page.evaluate(() => document.querySelector('[data-tab="menu"]')?.click());
  await page.waitForSelector('.menu-alt-cta[data-menu="alt"]', { timeout: 30000 });
  const cta = await text('.menu-alt-cta');
  check('메뉴에 🪙 알트코인 시그널 CTA', /알트코인 시그널/.test(cta) && /밈·저시총 알트 전용/.test(cta), cta.slice(0, 70));
  const hero = await text('.menu-hero-count b');
  check('메뉴 도구 수 17 · 자동매매 CTA 유지', hero === '17' && (await page.locator('.menu-auto').count()) === 1, `${hero} · auto ${await page.locator('.menu-auto').count()}`);
  await resetScrollX();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/241-live-v168-menu-alt.png`, fullPage: false });

  /* ---------- 알트 화면 ---------- */
  await page.locator('.menu-alt-cta[data-menu="alt"]').click();
  await page.waitForSelector('[data-alt-banner]', { timeout: 30000 });
  const banner = await text('[data-alt-banner]');
  check('배너: 주요 코인 20종 제외 · 24h 거래대금 $1M+', /주요 코인 20종 제외/.test(banner) && /\$1M\+/.test(banner), banner.slice(0, 90));
  check('배너: 상위 50개 · 7대 전략 동일 적용', /상위\s*50개/.test(banner) && /7대 전략 동일 적용/.test(banner));
  check('↻ 알트 스캔 버튼', (await page.locator('[data-alt-scan]').count()) === 1);
  const sawProgress = await page
    .waitForSelector('[data-alt-banner] .alt-progress', { timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  check('진입 즉시 스캔 시작(진행률)', sawProgress);

  await page.waitForFunction(
    () => {
      const b = document.querySelector('[data-alt-scan]');
      return !!b && !b.classList.contains('busy');
    },
    { timeout: 240000 },
  );
  await page.waitForTimeout(1200);
  const stats = await text('[data-alt-banner] .alt-banner-stats');
  const universe = Number((stats.match(/대상\s*(\d+)개/) ?? [0, '0'])[1]);
  check('스캔 완료 — 대상 50개(주요 20종 제외 알트)', universe === 50, stats);

  const cardsNow = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.scanner-tab .signal-card')].map((el) => ({
        sym: el.querySelector('.sym')?.textContent?.trim() ?? '',
        tf: el.querySelector('.tf')?.textContent?.trim() ?? '',
        tags: [...el.querySelectorAll('[data-card-tags] .card-tag')].map((t) => t.textContent?.trim() ?? ''),
      })),
    );
  const openCards = await page.locator('.scanner-tab .signal-card').count();
  if (openCards === 0) {
    await page.evaluate(() => document.querySelector('.scanner-tab .ghost-toggle')?.click());
    await page.waitForTimeout(700);
  }
  const cards = await cardsNow();
  check('시그널 카드에 주요 코인이 없다', cards.length > 0 && !cards.some((c) => MAJOR.includes(c.sym.replace(/USDT$/, ''))), `${cards.length}장 · ${cards.map((c) => c.sym).slice(0, 6).join(',')}`);
  check('카드 배지(섹터 · 24h 거래대금)', cards.some((c) => c.tags.length >= 2 && c.tags.some((t) => /24h \$/.test(t))), (cards[0]?.tags ?? []).join(' | '));

  await resetScrollX();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/242-live-v168-alt-banner.png`, fullPage: false });
  await page.evaluate(() => {
    const el = document.querySelector('.scanner-tab .card-grid');
    if (el) window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - 120));
  });
  await resetScrollX();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/243-live-v168-alt-cards.png`, fullPage: false });

  /* ---------- 메인 분리 ---------- */
  const snapAfterRaw = await page.evaluate(() => localStorage.getItem('cota.scan.snapshot.v2') ?? '');
  const snapAfter = snapAfterRaw ? JSON.parse(snapAfterRaw) : null;
  check('알트 스캔이 메인 스냅숏을 덮어쓰지 않는다', !!snapAfter && snapAfter.markets === mainMarkets, `메인 ${mainMarkets}개 → ${snapAfter?.markets ?? '-'}개`);
  await page.evaluate(() => document.querySelector('[data-tab="scanner"]')?.click());
  await page.waitForSelector('.scanner-tab', { timeout: 20000 });
  const quick = await page.locator('.scanner-tab .quick-chip').count();
  check('메인 스캐너 그대로(주요 코인 퀵 필터 3)', quick === 3, `quick ${quick}`);

  const overflow = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    return [...document.querySelectorAll('.app *')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > w + 1 || r.left < -1);
    }).length;
  });
  check('390px 가로 오버플로 0건', overflow === 0, `${overflow}건`);
  check('콘솔 오류 0건', errors.length === 0, errors.slice(0, 2).join(' | '));

  console.log('');
  console.log(`라이브 v1.6.8 확인: ${checks.filter((c) => c.ok).length}/${checks.length} 통과`);
  if (checks.some((c) => !c.ok)) process.exitCode = 1;
} finally {
  await browser.close();
}
