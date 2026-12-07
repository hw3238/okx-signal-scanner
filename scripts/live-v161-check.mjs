/**
 * 🧹🎯 라이브(배포본) v1.6.1 확인 — https://hw3238.github.io/bitget-signal-scanner/
 *
 *   node scripts/live-v161-check.mjs
 *
 *  1) 스캐너: 자산 필터 = 코인·전체 (주식선물 없음) · 카드에 STOCK 종목 없음
 *  2) 시황: 주식선물 탭·문구 없음 (코인 시황만)
 *  3) 자동매매: 허용 종목 2택(전체 코인·메이저 4종) · 주식선물 없음
 *  4) 급등 탐색기: 바닥 반전 6요건 배지 · 수치 근거 펼쳐보기 · 주식선물 없음
 *  스크린샷: docs/screens/201~204-live-v161-*.png (390×844)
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
  localStorage.setItem('cota.profile.v1', JSON.stringify({ style: 'conservative', updatedAt: Date.now() }));
  if (!localStorage.getItem('bgss.settings.v1')) localStorage.setItem('bgss.settings.v1', JSON.stringify({ refreshSec: 0 }));
});

const page = await ctx.newPage();
const consoleErrors = [];
const pageErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e) => pageErrors.push(String(e)));

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-exchange-chip]', { timeout: 60000 });
await page.waitForFunction(
  () => {
    const b = document.querySelector('.scanner-tab .rescan');
    return !!b && !b.classList.contains('busy');
  },
  { timeout: 180000 },
);
// 진행중 카드가 없으면 종료 포함 + 전체로 넓혀 카드 자체를 확인한다.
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

/* ---------- 1) 스캐너 ---------- */
const scanner = await page.evaluate(() => ({
  assets: [...document.querySelectorAll('[data-asset-filter] button')].map((b) => b.textContent?.trim()),
  cards: [...document.querySelectorAll('.scanner-tab .signal-card:not(.skeleton)')].map((c) =>
    (c.textContent ?? '').replace(/\s+/g, ' ').slice(0, 160),
  ),
  body: document.body.innerText,
  overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
}));
check('라이브: 스캐너 자산 필터 = 코인·전체', scanner.assets.join('|') === '코인|전체', scanner.assets.join('|'));
check('라이브: 스캐너에 주식선물 문자열 없음', !/주식\s*선물|STOCK/.test(scanner.body), scanner.body.match(/주식\s*선물/g)?.join(',') ?? '');
check('라이브: 시그널 카드 렌더', scanner.cards.length > 0, `${scanner.cards.length}장 · ${scanner.cards[0]?.slice(0, 60)}`);
check('라이브: 스캐너 390px 오버플로 0', !scanner.overflow);
await page.screenshot({ path: `${OUT}/201-live-v161-scanner.png` });

/* ---------- 2) 시황 ---------- */
await page.locator('.bottom-nav [data-tab="market"]').click();
await page.waitForTimeout(2500);
const market = await page.evaluate(() => ({
  text: document.querySelector('.market-tab')?.innerText ?? '',
  stockBtn: document.querySelector('[data-market-stock]')?.textContent ?? null,
  rows: document.querySelectorAll('.mv-list li').length,
  overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
}));
check('라이브: 시황에 주식선물 탭 없음', !market.stockBtn && !/주식\s*선물/.test(market.text), market.stockBtn ?? '버튼 없음');
check('라이브: 시황 코인 종목 표시', market.rows > 0, `${market.rows}행`);
check('라이브: 시황 390px 오버플로 0', !market.overflow);
await page.screenshot({ path: `${OUT}/202-live-v161-market.png` });

/* ---------- 3) 자동매매 ---------- */
await page.locator('.bottom-nav [data-tab="menu"]').click();
await page.waitForTimeout(500);
await page.locator('[data-menu="auto"]').click();
await page.waitForTimeout(1200);
const auto = await page.evaluate(() => {
  const option = [...document.querySelectorAll('.auto-option')].find((o) => o.textContent?.includes('허용 종목'));
  return {
    buttons: [...(option?.querySelectorAll('[data-auto-symbols]') ?? [])].map((b) => b.textContent?.trim()),
    hint: option?.querySelector('em')?.textContent?.trim() ?? '',
    text: document.querySelector('.auto-tab')?.innerText ?? document.body.innerText,
  };
});
check('라이브: 자동매매 허용 종목 2택', auto.buttons.join('|') === '전체 코인|메이저 4종', auto.buttons.join('|'));
check('라이브: 자동매매에 주식선물 문자열 없음', !/주식\s*선물/.test(auto.text), auto.hint);
await page.screenshot({ path: `${OUT}/203-live-v161-autotrade.png` });

/* ---------- 4) 급등 탐색기(바닥 반전) ---------- */
await page.locator('.bottom-nav [data-tab="menu"]').click();
await page.waitForTimeout(500);
await page.locator('[data-menu="surge"]').click();
await page.waitForSelector('.surge-card', { timeout: 180000 });
await page.waitForTimeout(1500);
const surge = await page.evaluate(() => {
  const card = document.querySelector('.surge-card');
  return {
    title: document.querySelector('.surge-tab .summary-title')?.textContent?.replace(/\s+/g, ' ').trim(),
    filters: [...document.querySelectorAll('.surge-filters button[data-filter]')].map((b) => b.dataset.filter),
    reqs: [...(card?.querySelectorAll('.surge-reqs li') ?? [])].map((li) => ({
      label: li.querySelector('b')?.textContent?.trim(),
      value: li.querySelector('span')?.textContent?.trim(),
      state: li.dataset.state,
    })),
    hasBasis: !!card?.querySelector('.surge-basis summary'),
    top: card?.dataset.score,
    body: document.body.innerText,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
});
check('라이브: 바닥 반전 6요건 배지', surge.reqs.length === 6, surge.reqs.map((r) => `${r.label} ${r.value}`).join(' / '));
check(
  '라이브: 6요건 이름 = 바닥 반전',
  surge.reqs.map((r) => r.label).join('|') === '바닥 구간 위치|유동성 스윕|RSI 바닥 반전|투매 소화·매집|숏 과밀 연료|구조적 손익비',
  surge.reqs.map((r) => r.label).join('|'),
);
check('라이브: 수치 근거 펼쳐보기 존재', surge.hasBasis);
check('라이브: 필터 5종', surge.filters.join(',') === 'all,sweep,divergence,absorption,short', surge.filters.join(','));
check('라이브: 급등 탐색기에 주식선물 문자열 없음', !/주식\s*선물/.test(surge.body));
check('라이브: 급등 탐색기 390px 오버플로 0', !surge.overflow);
await page.screenshot({ path: `${OUT}/204-live-v161-surge.png` });
await page.locator('.surge-card .surge-basis summary').first().click();
await page.waitForTimeout(400);
await page.locator('.surge-card').first().screenshot({ path: `${OUT}/205-live-v161-surge-basis.png` });

check('라이브: 콘솔 에러 0', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));
check('라이브: 페이지 예외 0', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));

await browser.close();

const failed = checks.filter((c) => !c.ok);
console.log(`\n${failed.length ? '❌' : '✅'} 라이브 v1.6.1 확인: ${checks.length - failed.length}/${checks.length} 통과`);
if (failed.length) {
  console.log(failed.map((f) => `- ${f.name} — ${f.detail}`).join('\n'));
  process.exitCode = 1;
}
