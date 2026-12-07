/**
 * 🪙 알트코인 시그널 E2E 검증 (v1.6.8) — 실행: npm run build && npm run alt-e2e
 *
 *  1) 메뉴 허브에 `🪙 알트코인 시그널` CTA(밈·저시총 알트 전용) · 도구 수 17
 *  2) 진입 → 대상 범위 배너(주요 20종 제외 · 24h $1M+ · 상위 50개 · 7대 전략 동일 적용) + `↻ 알트 스캔`
 *  3) 열자마자 스캔 시작 → 진행률 표시 → 완료 후 시그널 카드
 *  4) 카드: 주요 코인(BTC·ETH·SOL·XRP…) 없음 · 섹터/거래대금/24h 변동 배지
 *  5) 필터: 진행중/종료 · 타임프레임 전체/1H/4H · 검색 · 즐겨찾기 (주요 코인 퀵 필터는 숨김)
 *  6) 메인 스캐너 분리: 알트 스캔이 메인 스냅숏을 덮어쓰지 않는다(스냅숏 마켓 수 유지)
 *  7) `↻ 알트 스캔` 재스캔 · 390px 오버플로 0건 · 콘솔 오류 0건 · 스크린샷(241~243)
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import './lib/chromium-env.mjs';
import { installE2EStubs, seedAuthSession } from './lib/auth-seed.mjs';

const PORT = 4188;
const URL = `http://127.0.0.1:${PORT}/`;
const OUT = 'docs/screens';
const MAJOR = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE', 'ADA', 'AVAX', 'LINK', 'TON', 'TRX', 'DOT', 'SUI', 'APT', 'NEAR', 'LTC', 'BCH', 'UNI', 'ARB', 'OP'];

function waitForServer(url, timeoutMs = 40000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const res = await fetch(url);
        if (res.ok) return resolve(true);
      } catch {
        /* not up yet */
      }
      if (Date.now() - start > timeoutMs) return reject(new Error('preview server timed out'));
      setTimeout(tick, 400);
    };
    tick();
  });
}

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  stdio: ['ignore', 'ignore', 'ignore'],
  env: {
    ...process.env,
    PATH: `${process.env.HOME}/.local/node/node-v22.14.0-linux-x64/bin:${process.env.PATH}`,
  },
  detached: true,
});

mkdirSync(OUT, { recursive: true });

const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

let browser;
try {
  await waitForServer(URL);
  browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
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
  // 메인 스캐너가 첫 결과를 낸 뒤 메뉴로 — 두 스캐너가 같은 순간에 거래소 API를 몰리지 않게 한다.
  await page.waitForFunction(
    () => {
      const b = document.querySelector('.scanner-tab .rescan');
      return !!b && !b.classList.contains('busy');
    },
    { timeout: 180000 },
  );
  const mainSnapshotBefore = await page.evaluate(() => localStorage.getItem('cota.scan.snapshot.v2') ?? '');
  const mainMarketsBefore = mainSnapshotBefore ? JSON.parse(mainSnapshotBefore).markets : 0;

  /* ---------- 1) 메뉴 허브 ---------- */
  await page.evaluate(() => document.querySelector('[data-tab="menu"]')?.click());
  await page.waitForSelector('.menu-alt-cta[data-menu="alt"]', { timeout: 30000 });
  const ctaText = await text('.menu-alt-cta');
  check('메뉴에 🪙 알트코인 시그널 CTA', /알트코인 시그널/.test(ctaText), ctaText.slice(0, 70));
  check('CTA 설명 = 밈·저시총 알트 전용 · 주요 20종 제외 · 24h $1M+', /밈·저시총 알트 전용/.test(ctaText) && /주요 20종 제외/.test(ctaText) && /\$1M\+/.test(ctaText), ctaText.slice(0, 90));
  const hero = await text('.menu-hero-count b');
  check('메뉴 도구 수 = 17 (자동매매·알트 포함)', hero === '17', hero);
  await resetScrollX();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/241-alt-v168-menu.png`, fullPage: false });

  /* ---------- 2) 알트 화면 진입 ---------- */
  await page.locator('.menu-alt-cta[data-menu="alt"]').click();
  await page.waitForSelector('[data-alt-banner]', { timeout: 30000 });
  const banner = await text('[data-alt-banner]');
  check('배너: 주요 코인 20종 제외 · 24h 거래대금 $1M+', /주요 코인 20종 제외/.test(banner) && /\$1M\+/.test(banner), banner.slice(0, 90));
  check('배너: 상위 50개 · 7대 전략 동일 적용', /상위\s*50개/.test(banner) && /7대 전략 동일 적용/.test(banner));
  check('알트 스캔 버튼 존재', (await page.locator('[data-alt-scan]').count()) === 1);

  const sawProgress = await page
    .waitForSelector('[data-alt-banner] .alt-progress', { timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  check('진입 즉시 스캔 시작(진행률 표시)', sawProgress);

  // 스캔 완료 — 버튼이 다시 눌리는 상태 + 카드 렌더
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
  check('스캔 완료 — 대상 유니버스 1~50개', universe >= 1 && universe <= 50, stats);

  const cardsNow = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.scanner-tab .signal-card')].map((el) => ({
        sym: el.querySelector('.sym')?.textContent?.trim() ?? '',
        tf: el.querySelector('.tf')?.textContent?.trim() ?? '',
        tags: [...el.querySelectorAll('[data-card-tags] .card-tag')].map((t) => t.textContent?.trim() ?? ''),
      })),
    );
  // 진행중 시그널이 없을 때는 '종료 포함'으로 최근 셋업까지 본다(화면 기본은 진행중만).
  if ((await page.locator('.scanner-tab .signal-card').count()) === 0) {
    await page.evaluate(() => document.querySelector('.scanner-tab .ghost-toggle')?.click());
    await page.waitForTimeout(700);
  }
  const cards = await cardsNow();
  const majorsOnScreen = cards.filter((c) => MAJOR.includes(c.sym.replace(/USDT$/, '')));
  check('카드에 주요 코인이 없다', cards.length > 0 && majorsOnScreen.length === 0, `${cards.length}장 · ${cards.map((c) => c.sym).slice(0, 6).join(',')}`);
  check('카드 배지(섹터 · 24h 거래대금 · 24h 변동)', cards.some((c) => c.tags.length >= 2 && c.tags.some((t) => /24h \$/.test(t))), (cards[0]?.tags ?? []).join(' | '));

  // 타임프레임 필터 — 1H 만 남기고 검색도 함께 확인한 뒤 원래대로 되돌린다.
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('.scanner-tab .segmented.slim button')];
    btns.find((b) => b.textContent?.trim() === '1H')?.click();
  });
  await page.waitForTimeout(600);
  const h1 = await cardsNow();
  check('1H 필터 — 카드가 모두 1H', h1.length > 0 && h1.every((c) => c.tf === '1시간'), `${h1.length}장 · ${[...new Set(h1.map((c) => c.tf))].join(',')}`);
  if (h1.length) {
    const base = h1[0].sym;
    const input = page.locator('.scanner-tab .search-box input');
    await input.fill(base);
    await page.waitForTimeout(600);
    const searched = await cardsNow();
    check(`검색 — '${base}' 결과만`, searched.length > 0 && searched.every((c) => c.sym === base), `${searched.length}장`);
    await input.fill('');
  }
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('.scanner-tab .segmented.slim button')];
    btns.find((b) => b.textContent?.trim() === '전체')?.click();
  });
  await page.waitForTimeout(600);

  const filters = await page.evaluate(() => ({
    tf: [...document.querySelectorAll('.scanner-tab .segmented.slim button')].map((b) => b.textContent?.trim()),
    quick: document.querySelectorAll('.scanner-tab .quick-chip').length,
    onlyOpen: document.querySelector('.scanner-tab .ghost-toggle')?.textContent?.trim() ?? '',
    search: document.querySelector('.scanner-tab .search-box input')?.getAttribute('placeholder') ?? '',
    fav: !!document.querySelector('.scanner-tab .fav-toggle'),
  }));
  check('타임프레임 필터 = 전체 · 1H · 4H', filters.tf.join('/') === '전체/1H/4H', filters.tf.join('/'));
  check('진행중/종료 토글 · 검색 · 즐겨찾기 유지', /진행중|종료 포함/.test(filters.onlyOpen) && /검색/.test(filters.search) && filters.fav, `${filters.onlyOpen} · ${filters.search}`);
  check('주요 코인 퀵 필터는 알트 화면에서 숨김', filters.quick === 0, `${filters.quick}개`);

  const openCount = await page.evaluate(() => Number((document.querySelector('.scanner-tab .summary-title b')?.textContent ?? '0').replace(/\D/g, '')));
  check('진행 중 시그널 수 표시', Number.isFinite(openCount), `${openCount}건`);

  await resetScrollX();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/242-alt-v168-banner.png`, fullPage: false });
  await page.evaluate(() => {
    const el = document.querySelector('.scanner-tab .card-grid');
    if (el) window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - 120));
  });
  await resetScrollX();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/243-alt-v168-cards.png`, fullPage: false });

  /* ---------- 3) 재스캔 ---------- */
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator('[data-alt-scan]').click();
  const rescanStarted = await page
    .waitForSelector('[data-alt-banner] .alt-progress', { timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  check('↻ 알트 스캔 재스캔 시작', rescanStarted);
  await page.waitForFunction(
    () => {
      const b = document.querySelector('[data-alt-scan]');
      return !!b && !b.classList.contains('busy');
    },
    { timeout: 240000 },
  );

  /* ---------- 4) 메인 스캐너 분리 ---------- */
  const mainSnapshotAfter = await page.evaluate(() => localStorage.getItem('cota.scan.snapshot.v2') ?? '');
  const snapAfter = mainSnapshotAfter ? JSON.parse(mainSnapshotAfter) : null;
  check(
    '알트 스캔이 메인 스냅숏을 덮어쓰지 않는다',
    !!snapAfter && snapAfter.markets === mainMarketsBefore && snapAfter.contracts.some((c) => c.symbol === 'BTCUSDT'),
    `메인 ${mainMarketsBefore}개 → ${snapAfter?.markets ?? '-'}개`,
  );
  await page.evaluate(() => document.querySelector('[data-tab="scanner"]')?.click());
  await page.waitForSelector('.scanner-tab', { timeout: 20000 });
  const mainAssets = await page.evaluate(() => [...document.querySelectorAll('.scanner-tab [data-asset-filter] button')].map((b) => b.textContent?.trim()));
  const mainQuick = await page.locator('.scanner-tab .quick-chip').count();
  check('메인 스캐너는 그대로(코인·전체 필터 · 주요 코인 퀵 필터 유지)', mainAssets.join('/') === '코인/전체' && mainQuick === 3, `${mainAssets.join('/')} · quick ${mainQuick}`);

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
  console.log(`알트 시그널 E2E: ${checks.filter((c) => c.ok).length}/${checks.length} 통과`);
  if (checks.some((c) => !c.ok)) process.exitCode = 1;
} finally {
  await browser?.close();
  try {
    process.kill(-server.pid);
  } catch {
    /* already gone */
  }
}
