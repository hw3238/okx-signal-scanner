/**
 * 🐋 고래 체결 테이프 E2E 검증
 *   실행: npm run build && npm run realtime-e2e
 *
 *  1) 메뉴 허브: 도구 18개(행 16 + 자동매매·알트) · 🐋 고래 체결 테이프(실전 레이더 그룹)
 *  2) 🐋 고래 체결 테이프 — **WebSocket 을 가짜로 물려** 정해진 체결을 흘려보내고
 *     · 2초 창 분할 체결이 한 줄로 합쳐지는지(120K + 72K = 192K)
 *     · 초대형(50만달러) 강조·매수/매도 색·시각(HH:MM:SS) 표기
 *     · 금액·방향·검색 필터, 순매수 비율(86%)과 TOP3 코인
 *     · 일시정지 → 새 체결이 안 보이고, 재개하면 그동안의 체결이 나오는지
 *  3) 390px 오버플로 0 · 콘솔/페이지 에러 0 · 스크린샷 166~168
 *
 *  ⚠️ DB 무접촉: 세션 시드 + 가짜 Supabase 로만 돈다(실제 cota_profiles/cota_connections 에 행을 만들지 않는다).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import './lib/chromium-env.mjs';
import { installE2EStubs, seedAuthSession } from './lib/auth-seed.mjs';

const PORT = 4182;
const SITE = `http://127.0.0.1:${PORT}/`;
const OUT = 'docs/screens';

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
mkdirSync('.tmp', { recursive: true });

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

/* ---------- 비트겟 체결 REST 초기 병합 픽스처 ---------- */
const SEED_AT = Date.now() - 10_000;

const run = async () => {
  await waitForServer(SITE);
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  const consoleErrors = [];
  const pageErrors = [];

  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  });
  await context.addInitScript(seedAuthSession);
  await installE2EStubs(context);
  await context.addInitScript(() => {
    localStorage.setItem('cota.exchange.v1', 'bitget');
    localStorage.setItem('cota.profile.v1', JSON.stringify({ style: 'conservative', updatedAt: Date.now() }));
    if (!localStorage.getItem('bgss.settings.v1')) localStorage.setItem('bgss.settings.v1', JSON.stringify({ refreshSec: 0 }));
  });

  /* --- 가짜 체결 REST/WS --- */
  const sockets = [];
  await context.route('**://api.bitget.com/api/v2/mix/market/fills?**', async (route) => {
    const symbol = new URL(route.request().url()).searchParams.get('symbol') ?? '';
    const data =
      symbol === 'XRPUSDT'
        ? [{ tradeId: 'seed-xrp-1', price: '2', size: '30000', side: 'buy', ts: String(SEED_AT), symbol: 'XRPUSDT' }]
        : [];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: '00000', data }) });
  });
  await context.routeWebSocket('wss://ws.bitget.com/**', (ws) => {
    sockets.push(ws);
    ws.onMessage((message) => {
      let msg;
      try {
        msg = JSON.parse(String(message));
      } catch {
        return;
      }
      if (msg.op !== 'subscribe') return;
      // 구독 응답
      ws.send(JSON.stringify({ event: 'subscribe', arg: { instType: 'USDT-FUTURES', channel: 'trade', instId: 'BTCUSDT' } }));
      const push = (delay, instId, side, price, size, tradeId) =>
        setTimeout(() => {
          ws.send(
            JSON.stringify({
              action: 'update',
              arg: { instType: 'USDT-FUTURES', channel: 'trade', instId },
              data: [{ ts: String(Date.now()), price, size, side, tradeId }],
            }),
          );
        }, delay);
      // 2초 창 안의 분할 체결 → 한 줄로 합쳐진다(120K + 72K = 192K)
      push(200, 'BTCUSDT', 'buy', '60000', '2', 'ws-btc-1');
      push(500, 'BTCUSDT', 'buy', '60000', '1.2', 'ws-btc-2');
      push(1100, 'ETHUSDT', 'sell', '2500', '60', 'ws-eth-1');
      push(1600, 'SOLUSDT', 'buy', '150', '400', 'ws-sol-1');
      push(2900, 'BTCUSDT', 'buy', '60000', '10', 'ws-btc-3');
    });
  });

  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const shot = async (name, fullPage = false) => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(220);
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
  };
  const sendTrade = (instId, side, price, size, tradeId) => {
    for (const ws of sockets) {
      ws.send(
        JSON.stringify({
          action: 'update',
          arg: { instType: 'USDT-FUTURES', channel: 'trade', instId },
          data: [{ ts: String(Date.now()), price, size, side, tradeId }],
        }),
      );
    }
  };
  const readRows = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[data-whale-row]')].map((row) => ({
        base: row.dataset.base,
        side: row.dataset.side,
        usd: Number(row.dataset.usd),
        text: row.textContent.replace(/\s+/g, ' ').trim(),
        huge: row.classList.contains('huge'),
      })),
    );

  await page.goto(SITE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.bottom-nav button[data-tab="menu"]', { timeout: 30000 });

  /* ---------- 1) 메뉴 허브 ---------- */
  await page.locator('.bottom-nav button[data-tab="menu"]').click();
  await page.waitForTimeout(700);
  const hub = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('.menu-row')].map((r) => r.dataset.menu),
    hero: document.querySelector('.menu-hero-count b')?.textContent?.trim(),
    note: document.querySelector('.menu-hero p')?.textContent?.trim(),
    whale: document.querySelector('.menu-row[data-menu="whale"] .menu-emoji')?.textContent?.trim(),
    whaleTag: document.querySelector('.menu-row[data-menu="whale"] .menu-tag')?.textContent?.trim(),
    hasNewsRow: !!document.querySelector('.menu-row[data-menu="news"]'),
    auto: document.querySelectorAll('.menu-auto').length,
    groups: [...document.querySelectorAll('.menu-group-title')].map((g) => g.textContent?.trim()),
  }));
  check(
    '메뉴: 행 16개 + 자동매매 1개',
    hub.rows.length === 16 && hub.auto === 1,
    `${hub.rows.length}개: ${hub.rows.join(',')}`,
  );
  check('메뉴: 도구 수 18 · 문구', hub.hero === '18' && /18가지 도구/.test(hub.note ?? ''), `${hub.hero} · ${hub.note}`);
  check(
    '메뉴: 🐋 고래 체결 테이프 카드',
    hub.whale === '🐋' && /실시간 체결/.test(hub.whaleTag ?? ''),
    `${hub.whale} ${hub.whaleTag}`,
  );
  check('메뉴: 제거된 뉴스 화면 항목 없음(v1.4.1)', !hub.hasNewsRow && !hub.rows.includes('news'), hub.rows.join(','));
  check('메뉴: 알림 · 시황 그룹', hub.groups.includes('알림 · 시황'), hub.groups.join(' · '));
  check('메뉴 허브 390px 오버플로 0건', !(await overflow()));
  await shot('166-menu-realtime');

  /* ---------- 2) 🐋 고래 체결 테이프 ---------- */
  await page.locator('.menu-row[data-menu="whale"]').click();
  await page.waitForSelector('[data-whale-tape]', { timeout: 20000 });
  await page.waitForTimeout(4200); // WS 체결 5건 + 0.4초 플러시
  const tape = await page.evaluate(() => ({
    status: document.querySelector('[data-whale-status]')?.textContent?.replace(/\s+/g, ' ').trim(),
    phase: document.querySelector('[data-whale-phase]')?.getAttribute('data-whale-phase'),
    top: [...document.querySelectorAll('[data-whale-top-coin]')].map((r) => r.getAttribute('data-whale-top-coin')),
    ratio: document.querySelector('.whale-ratio-pct')?.textContent?.trim(),
    barWidth: document.querySelector('.whale-ratio-fill')?.getAttribute('style'),
    ratioText: document.querySelector('[data-whale-ratio]')?.textContent?.replace(/\s+/g, ' ').trim(),
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
  const rows1 = await readRows();
  check('고래: 실시간 연결 표시', tape.phase === 'live' && /실시간/.test(tape.status ?? ''), `${tape.phase} · ${tape.status}`);
  check('고래: 15종목 구독', /유동성 상위 15종목/.test(tape.status ?? ''), tape.status);
  check(
    '고래: 초기 REST 병합(XRP $60K) + 실시간 체결',
    rows1.length === 5,
    rows1.map((r) => `${r.base}/${r.side}/$${r.usd}`).join(' · '),
  );
  check(
    '고래: 2초 창 분할 체결 합침(120K+72K=192K)',
    rows1.filter((r) => r.base === 'BTC' && r.side === 'buy' && r.usd < 500_000).map((r) => r.usd).join() === '192000',
    rows1.filter((r) => r.base === 'BTC').map((r) => r.usd).join(' / '),
  );
  check(
    '고래: 초대형($500K+) 강조',
    rows1.some((r) => r.usd === 600_000 && r.huge && /초대형/.test(r.text)),
    rows1.find((r) => r.usd === 600_000)?.text ?? '-',
  );
  check(
    '고래: 매수/매도 표기',
    rows1.find((r) => r.base === 'ETH')?.text.includes('매도') && rows1.find((r) => r.base === 'SOL')?.text.includes('매수'),
    rows1.map((r) => r.text.split(' ').slice(0, 4).join(' ')).join(' | '),
  );
  check('고래: 시각 HH:MM:SS', rows1.every((r) => /\d{2}:\d{2}:\d{2}/.test(r.text)), rows1[0]?.text);
  check('고래: 순매수 비율 86% (매수 912K / 매도 150K)', tape.ratio === '86%', `${tape.ratio} · ${tape.barWidth}`);
  check('고래: 순매수 바 폭 = 비율', /86%/.test(tape.barWidth ?? ''), String(tape.barWidth));
  check('고래: TOP3 코인(BTC → ETH)', tape.top[0] === 'BTC' && tape.top[1] === 'ETH' && tape.top.length === 3, tape.top.join(','));
  check('고래: 390px 오버플로 0건', !tape.overflow);
  await shot('167-whale-tape');

  /* 금액 필터 */
  await page.locator('[data-whale-threshold="250000"]').click();
  await page.waitForTimeout(300);
  const bigOnly = await readRows();
  check('고래: $250K 필터', bigOnly.length === 1 && bigOnly[0].usd === 600_000, bigOnly.map((r) => r.usd).join(','));
  await page.locator('[data-whale-threshold="50000"]').click();
  await page.waitForTimeout(250);

  /* 방향 필터 */
  await page.locator('[data-whale-side="sell"]').click();
  await page.waitForTimeout(300);
  const sells = await readRows();
  check('고래: 매도 필터', sells.length === 1 && sells[0].base === 'ETH', sells.map((r) => r.base).join(','));
  await page.locator('[data-whale-side="all"]').click();
  await page.waitForTimeout(250);

  /* 검색 */
  await page.locator('[data-whale-search]').fill('sol');
  await page.waitForTimeout(300);
  const searched = await readRows();
  check('고래: 코인 검색', searched.length === 1 && searched[0].base === 'SOL', searched.map((r) => r.base).join(','));
  await page.locator('[data-whale-search]').fill('');
  await page.waitForTimeout(250);
  await page.locator('[data-whale-threshold="250000"]').click();
  await page.waitForTimeout(250);
  await shot('168-whale-tape-filters');
  await page.locator('[data-whale-threshold="50000"]').click();
  await page.waitForTimeout(250);

  /* 일시정지 → 재개 */
  await page.locator('[data-whale-pause]').click();
  await page.waitForTimeout(300);
  sendTrade('XRPUSDT', 'buy', '2', '150000', 'ws-xrp-pause');
  await page.waitForTimeout(1200);
  const pausedRows = await readRows();
  check('고래: 일시정지 중 새 체결은 안 보임', pausedRows.length === 5, `${pausedRows.length}줄`);
  await page.locator('[data-whale-pause]').click();
  await page.waitForTimeout(700);
  const resumedRows = await readRows();
  check(
    '고래: 재개하면 그동안의 체결이 나옴',
    resumedRows.length === 6 && resumedRows.some((r) => r.base === 'XRP' && r.usd === 300_000),
    resumedRows.map((r) => `${r.base}/$${r.usd}`).join(' · '),
  );

  await context.close();
  await browser.close();

  const realErrors = consoleErrors.filter(
    (e) => !/429|500 \(Internal Server Error\)|Failed to load resource|net::ERR/.test(e),
  );
  check(
    '콘솔/페이지 에러 0건 (모의 실패 응답 제외)',
    realErrors.length === 0 && pageErrors.length === 0,
    JSON.stringify({ consoleErrors: realErrors.slice(0, 3), pageErrors: pageErrors.slice(0, 3) }),
  );

  const report = { hub, tape, rows1, checks };
  writeFileSync('.tmp/realtime-report.json', JSON.stringify(report, null, 2));
  const failedChecks = checks.filter((c) => !c.ok);
  console.log(
    `\n${failedChecks.length ? '❌' : '✅'} 고래 체결 테이프 E2E: ${checks.length - failedChecks.length}/${checks.length} 통과${
      failedChecks.length ? ` · 실패: ${failedChecks.map((f) => f.name).join(' / ')}` : ''
    }`,
  );
  if (failedChecks.length) process.exitCode = 1;
};

run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  });
