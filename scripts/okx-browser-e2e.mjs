/**
 * 🌐 브라우저 OKX 직접 연결 E2E — 앱(네이티브) 없이 **웹만으로** 키 저장 → 연결 테스트 → 포지션 →
 * 원클릭 주문 → 자동매매 감시까지 도는지 확인한다.
 *
 *  · OKX(`www.okx.com`)는 Playwright route 로 가짜 응답을 준다 — 실 계좌·실 주문 0건.
 *  · 가짜 서버도 **서명을 검증**한다: 브라우저가 보낸 OK-ACCESS-SIGN 이
 *    Node crypto 로 다시 계산한 HMAC-SHA256(secret, timestamp+method+path+body) 와 같은지 매 요청 확인.
 *  · 시나리오
 *      1) 키 없는 브라우저 — 안내 문구 · 저장 시 입력 검증 · 켜기 차단 · 계정 API 호출 0건
 *      2) 키 저장 — 마스킹 표시 · Secret 화면 비노출 · localStorage 저장 · 삭제
 *      3) 연결 테스트 · 포지션 표시(포지션 관제탑 + ③ 지금 포지션)
 *      4) 원클릭 주문 — POST /api/v5/trade/order(TP/SL·계약 수) + 로그
 *      5) 자동매매 켜기 — 이 탭 감시 엔진이 진입 조건을 평가(대기 로그) · 배지 '모의투자 가동 중'
 *      6) 모바일(390px) 가로 넘침 0 · 콘솔 에러 0
 *
 * 실행: npm run build && node scripts/okx-browser-e2e.mjs
 */
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import './lib/chromium-env.mjs';
import { installE2EStubs, seedAuthSession } from './lib/auth-seed.mjs';

const PORT = 4191;
const APP_URL = `http://127.0.0.1:${PORT}/`;
const OUT = 'docs/screens';

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  stdio: ['ignore', 'ignore', 'ignore'],
  env: { ...process.env, PATH: `${process.env.HOME}/.local/node/node-v22.14.0-linux-x64/bin:${process.env.PATH}` },
  detached: true,
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 120; i++) {
  try {
    const r = await fetch(APP_URL);
    if (r.ok) break;
  } catch {
    /* 아직 안 떴다 */
  }
  await sleep(300);
}
mkdirSync(OUT, { recursive: true });
mkdirSync('.tmp', { recursive: true });

const checks = [];
const check = (ok, name, detail) => {
  checks.push({ name, ok: !!ok, detail: detail ?? '' });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const text = (page, sel) =>
  page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, ' ').trim() ?? '', sel);

/* ------------------------------------------------------------------ *
 * 가짜 OKX — 서명까지 검증하는 서버
 * ------------------------------------------------------------------ */
const KEYS = { apiKey: 'ak-browser-1234567890', secret: 'secret-browser-abcdefghij', passphrase: 'pass-browser-1' };

async function installOkxRoutes(ctx, state) {
  state.seen = [];
  await ctx.route('**://www.okx.com/**', async (route, request) => {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'content-type': 'application/json',
    };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors, body: '' });
      return;
    }
    const url = new URL(request.url());
    const path = url.pathname;
    if (path.startsWith('/api/v5/account') || path.startsWith('/api/v5/trade')) {
      if (state.secret) {
        const h = request.headers();
        const timestamp = h['ok-access-timestamp'] ?? '';
        const body = request.postData() ?? '';
        const expected = createHmac('sha256', state.secret)
          .update(`${timestamp}${request.method().toUpperCase()}${path}${url.search}${body}`)
          .digest('base64');
        state.signOk = (state.signOk ?? true) && h['ok-access-sign'] === expected;
        state.signChecked = (state.signChecked ?? 0) + 1;
        state.simulated = h['x-simulated-trading'] ?? '';
      }
      state.seen.push({ method: request.method(), path, search: url.search, body: request.postData() ?? '' });
    }
    const send = (data, code = '0') =>
      route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ code, msg: code === '0' ? '' : 'mock error', data }) });

    if (path === '/api/v5/public/time') return send([{ ts: String(Date.now()) }]);
    if (path === '/api/v5/asset/balances') return send([{ ccy: 'USDT', bal: '0', availBal: '0' }]);
    if (path === '/api/v5/account/config') return send([{ posMode: 'net_mode', acctLv: '2', perm: 'read_only,trade', ip: '' }]);
    if (path === '/api/v5/account/balance')
      return send([{ totalEq: String(state.equity), adjEq: String(state.equity), upl: '4.2', details: [{ ccy: 'USDT', eq: String(state.equity), availEq: String(state.available) }] }]);
    if (path === '/api/v5/account/positions') return send(state.positions);
    if (path === '/api/v5/account/set-leverage') return send([{}]);
    if (path === '/api/v5/trade/orders-algo-pending') {
      const ordType = url.searchParams.get('ordType');
      return send(ordType === 'oco' ? state.algos : []);
    }
    if (path === '/api/v5/trade/order') {
      state.orders.push(JSON.parse(request.postData() ?? '{}'));
      return send([{ sCode: '0', ordId: `ORD-${state.orders.length}`, clOrdId: 'mock' }]);
    }
    if (path === '/api/v5/trade/amend-algos') return send([{ sCode: '0' }]);
    if (path === '/api/v5/trade/cancel-algos') return send([{ sCode: '0' }]);
    if (path === '/api/v5/trade/order-algo') return send([{ sCode: '0', algoId: 'ALGO-1' }]);
    if (path === '/api/v5/public/instruments') {
      const instId = url.searchParams.get('instId') ?? 'BTC-USDT-SWAP';
      return send([
        { instId, ctVal: '0.01', lotSz: '1', minSz: '1', tickSz: '0.1', lever: '100', state: 'live' },
      ]);
    }
    if (path === '/api/v5/market/ticker') return send([{ instId: 'BTC-USDT-SWAP', last: String(state.ticker) }]);
    if (path === '/api/v5/market/candles') return send([]);
    return send([]);
  });
  // 다른 거래소·GitHub 는 끊어 스냅숏 시그널이 유지되게 한다.
  await ctx.route('**://api.bitget.com/**', (route) => route.abort());
  await ctx.route('**://api.upbit.com/**', (route) => route.abort());
  await ctx.route('**://api.github.com/**', (route) => route.abort());
}

/** 스캐너 스냅숏 — 실 API 없이 결정적으로 '진행 중 시그널 카드'를 만든다 */
function snapshotScript() {
  const now = Date.now();
  const signal = {
    id: `BTCUSDT|1H|long|${now}`,
    symbol: 'BTCUSDT',
    base: 'BTC',
    asset: 'crypto',
    tf: '4H',
    side: 'long',
    strategyId: 'sweep-ob',
    strategyName: '유동성 스윕 + 오더블록 리테스트',
    strategyShort: '스윕·OB',
    star: 5,
    entry: 61000,
    stop: 57950,
    target: 67000,
    eq: 60000,
    rr: 2,
    remainingRR: 2,
    currentR: 0,
    price: 61100,
    changePct: 0.1,
    progress: 0.3,
    state: 'open',
    detectedAt: now - 5 * 60_000,
    barsSince: 1,
    winRate: 62,
    strategyRR: 2,
    leverage: 10,
    levRoi: 1,
    candles: [],
    detectedIdx: 0,
    tags: ['유동성 스윕', 'OB 리테스트'],
    fundingRate: 0.0001,
    quoteVolume: 3_000_000_000,
    decimals: 1,
  };
  const contract = {
    symbol: 'BTCUSDT',
    base: 'BTC',
    asset: 'crypto',
    isRwa: false,
    decimals: 1,
    priceEndStep: 1,
    minTradeNum: 0.01,
    volumePlace: 2,
    minTradeUsdt: 5,
    sizeMultiplier: 0,
    maxLever: 100,
  };
  const stats = { n: 12, wins: 8, losses: 4, opens: 0, winRate: 62, avgWinR: 2.4, avgLossR: 0.9, rr: 2, expectancy: 0.95, totalR: 11.4, score: 7, movePct: 12, avgRiskPct: 1.2 };
  const analysis = {
    symbol: 'BTCUSDT',
    base: 'BTC',
    asset: 'crypto',
    tf: '4H',
    activeStrategyId: 'sweep-ob',
    activeWinRate: 62,
    activeRR: 2,
    activeN: 12,
    activeStats: stats,
    candidates: [{ id: 'sweep-ob', stats }],
    signals: [signal],
    replacement: null,
    candlesLoaded: 0,
    candleAt: now,
  };
  localStorage.setItem('cota.exchange.v1', 'okx');
  localStorage.setItem(
    'cota.scan.snapshot.v2',
    JSON.stringify({ v: 2, exchange: 'okx', at: now, contracts: [contract], markets: 1, analyses: [analysis], signals: [signal], tickers: [] }),
  );
  localStorage.setItem('cota.profile.v1', JSON.stringify({ style: 'conservative', updatedAt: now }));
  localStorage.setItem('bgss.settings.v1', JSON.stringify({ leverageMode: 'manual', leverage: 10, minRR: 1.5, refreshSec: 60, notifyEnabled: false }));
}

function newState(over = {}) {
  return {
    equity: 100000,
    available: 80000,
    ticker: 62000,
    positions: [],
    algos: [],
    orders: [],
    seen: [],
    secret: KEYS.secret,
    ...over,
  };
}

const browser = await chromium.launch();

async function openPage(state) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await ctx.addInitScript(seedAuthSession);
  await installE2EStubs(ctx);
  await ctx.addInitScript(`(${snapshotScript.toString()})();`);
  await installOkxRoutes(ctx, state);
  const page = await ctx.newPage();
  const errors = [];
  const dialogs = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.accept();
  });
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1400);
  return { ctx, page, errors, dialogs };
}

const goAuto = async (page) => {
  await page.evaluate(() => document.querySelector('[data-tab="menu"]')?.click());
  await page.waitForTimeout(350);
  await page.locator('[data-menu="auto"]').click();
  await page.waitForTimeout(500);
};

const fillKeys = async (page) => {
  await page.fill('[data-auto-input="key"]', KEYS.apiKey);
  await page.fill('[data-auto-input="secret"]', KEYS.secret);
  await page.fill('[data-auto-input="passphrase"]', KEYS.passphrase);
  await page.locator('[data-auto-save]').click();
  await page.waitForTimeout(1600);
};

const overflow = (page) =>
  page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));

/* ================================================================== *
 * 1) 키 없는 브라우저 — 안내 · 입력 검증 · 켜기 차단
 * ================================================================== */
{
  const state = newState();
  const { ctx, page, errors } = await openPage(state);
  await goAuto(page);

  const note = await text(page, '[data-auto-browser-note]');
  check(/브라우저에서도 실제 계좌로/.test(note), '브라우저 안내 — 실제 계좌로 동작', note.slice(0, 70));
  check(/localStorage/.test(note) && /이 탭이 열려 있는 동안/.test(note), '키 저장 위치·탭 감시 안내', note.slice(-90));
  check(!/모의 시뮬레이션 모드/.test(await text(page, '[data-auto-root]')), '구식 "모의 시뮬레이션 모드" 문구 제거');

  await page.locator('[data-auto-save]').click();
  await page.waitForTimeout(400);
  check(/모두 입력/.test(await text(page, '[data-auto-error]')), '빈 입력 저장 → 입력 검증 안내', await text(page, '[data-auto-error]'));

  await page.locator('[data-auto-toggle]').click();
  await page.waitForTimeout(500);
  check(/API 키를 연결/.test(await text(page, '[data-auto-error]')), '키 없이 켜기 → 연결 안내', await text(page, '[data-auto-error]'));
  check((await text(page, '[data-auto-badge]')) === '꺼짐', '키 없으면 꺼짐 유지', await text(page, '[data-auto-badge]'));

  const privateCalls = state.seen.filter((c) => c.path.startsWith('/api/v5/account') || c.path.startsWith('/api/v5/trade'));
  check(privateCalls.length === 0, '키 없음 — 계정·주문 API 호출 0건', `${privateCalls.length}건`);
  const box = await overflow(page);
  check(box.scroll <= box.client + 1, '키 없는 화면 — 모바일 가로 넘침 0', `${box.scroll}/${box.client}`);
  check(errors.length === 0, '키 없는 시나리오 콘솔 에러 0건', errors.slice(0, 2).join(' | '));
  await page.locator('[data-auto-root]').screenshot({ path: `${OUT}/58-okx-browser-keys.png` }).catch(() => {});
  await ctx.close();
}

/* ================================================================== *
 * 2~3) 키 저장 → 연결 테스트 → 포지션
 * ================================================================== */
{
  const state = newState({
    positions: [
      {
        instId: 'BTC-USDT-SWAP',
        pos: '50',
        posSide: 'long',
        avgPx: '61000',
        markPx: '62500',
        upl: '75',
        margin: '305',
        lever: '10',
        liqPx: '55000',
        cTime: String(Date.now() - 40 * 60_000),
        mgnMode: 'cross',
      },
    ],
    algos: [{ algoId: 'A1', instId: 'BTC-USDT-SWAP', posSide: 'long', slTriggerPx: '57950', tpTriggerPx: '67000', sz: '50' }],
  });
  const { ctx, page, errors } = await openPage(state);
  await goAuto(page);
  await fillKeys(page);

  const tag = await text(page, '[data-auto-keys] .auto-tag');
  check(/연결됨 · 모의투자/.test(tag), '키 저장 → 연결됨 · 모의투자', tag);
  const masked = await page.evaluate(() => document.querySelector('[data-auto-keys] code')?.textContent ?? '');
  check(/••••/.test(masked) && !masked.includes(KEYS.apiKey), 'API Key 마스킹 표시', masked);
  const rootText = await text(page, '[data-auto-root]');
  check(!rootText.includes(KEYS.secret) && !rootText.includes(KEYS.passphrase), 'Secret·Passphrase 화면 비노출');
  const stored = await page.evaluate(() => localStorage.getItem('cota.okx.keys.v1') ?? '');
  check(JSON.parse(stored || '{}').apiKey === KEYS.apiKey, 'localStorage(cota.okx.keys.v1)에 저장');
  check(state.simulated === '1', '모의투자 키 → x-simulated-trading: 1', String(state.simulated));
  check(state.signOk === true && state.signChecked >= 1, '보낸 서명 = Node crypto 재계산 서명', `${state.signChecked}건 검증`);

  const account = await text(page, '[data-auto-account]');
  check(/✓ 모의투자 연결/.test(account) && /100,000|\$100,000/.test(account), '연결 테스트 — 잔고 표시', account.slice(0, 80));
  check(/OKX 통합계정/.test(account), '계정 종류 표기(OKX 통합계정)', account.slice(-24));

  // 🔎 주문 전 계좌 점검 — 시각·권한·포지션 모드·IP·거래/펀딩 잔고를 읽기 전용으로 확인
  await page.locator('[data-auto-preflight-run]').click();
  await page.waitForTimeout(1000);
  const preSummary = await text(page, '[data-auto-preflight-summary]');
  check(/주문 준비 완료/.test(preSummary), '🔎 계좌 점검 — 준비 완료 요약', preSummary.slice(0, 90));
  const checkCount = await page.locator('[data-preflight-check]').count();
  check(checkCount >= 5, '🔎 계좌 점검 — 항목 5개 이상', `${checkCount}개`);
  check((await page.locator('[data-preflight-check="trading"]').count()) === 1, '🔎 계좌 점검 — 거래 계좌 USDT 항목');
  const preText = await text(page, '[data-auto-preflight]');
  check(/거래 계좌/.test(preText) && /펀딩 계좌/.test(preText) && /계정/.test(preText), '🔎 계좌 점검 — 거래/펀딩/등급 표시', preText.slice(-100));
  check(/단방향\(net\)/.test(preText), '🔎 계좌 점검 — 포지션 모드 표기', preText.slice(0, 90));
  await page.locator('[data-auto-preflight]').screenshot({ path: `${OUT}/61-okx-preflight.png` }).catch(() => {});
  check(errors.length === 0, '🔎 계좌 점검 콘솔 에러 0건', errors.slice(0, 2).join(' | '));

  // ③ 지금 포지션 — 새로고침으로 즉시 조회
  await page.locator('[data-auto-positions] .auto-mini').first().click();
  await page.waitForTimeout(900);
  const posText = await text(page, '[data-auto-positions]');
  check(/BTC/.test(posText) && /롱/.test(posText), '③ 지금 포지션 — 실제 계좌 포지션 표시', posText.slice(0, 90));
  check(/TP 67000 \/ SL 57950/.test(posText), '포지션 TP/SL — 대기 알고 주문에서 부착', posText.slice(0, 120));

  await page.locator('[data-auto-root]').screenshot({ path: `${OUT}/59-okx-browser-connected.png` }).catch(() => {});
  check(errors.length === 0, '키 연결 시나리오 콘솔 에러 0건', errors.slice(0, 2).join(' | '));
  await ctx.close();
}

/* ================================================================== *
 * 4) 원클릭 주문 — 브라우저에서 실제 주문 body 가 나가는가
 * ================================================================== */
{
  const state = newState();
  const { ctx, page, errors } = await openPage(state);
  await goAuto(page);
  await fillKeys(page);

  await page.evaluate(() => document.querySelector('[data-tab="scanner"]')?.click());
  await page.waitForTimeout(800);
  const quickLabel = await text(page, '[data-quick-order]');
  check(/원클릭 모의 주문/.test(quickLabel), '시그널 카드 원클릭 주문 라벨(모의)', quickLabel.slice(0, 40));
  await page.locator('[data-quick-order]').first().click();
  await page.waitForTimeout(1400);
  const order = state.orders[0];
  check(!!order, '원클릭 주문 → POST /api/v5/trade/order', JSON.stringify(order ?? {}).slice(0, 110));
  check(order?.instId === 'BTC-USDT-SWAP' && order?.tdMode === 'cross', '주문 — instId·교차(cross)', `${order?.instId} / ${order?.tdMode}`);
  check(order?.side === 'buy' && order?.ordType === 'market', '주문 — 매수·시장가', `${order?.side}/${order?.ordType}`);
  check(Math.abs(Number(order?.sz ?? 0) - 49) <= 1, '주문 수량 = 계약 수(0.4918 코인 → 49)', String(order?.sz));
  check(order?.attachAlgoOrds?.[0]?.tpTriggerPx === '67000' && order?.attachAlgoOrds?.[0]?.slTriggerPx === '57950', '주문에 TP/SL 동시 접수', JSON.stringify(order?.attachAlgoOrds ?? {}));
  check(!!order?.clOrdId && String(order.clOrdId).length <= 32, 'clOrdId 32자 이내', String(order?.clOrdId));

  await goAuto(page);
  const logs = await text(page, '[data-auto-logs]');
  check(/\[모의\] BTC 롱 .* 주문 접수/.test(logs), '체결 로그 — [모의] 주문 접수', logs.slice(0, 130));
  check(/오늘 체결 1건/.test(await text(page, '[data-auto-fillcount]')), '오늘 체결 카운터 1건', await text(page, '[data-auto-fillcount]'));
  check(errors.length === 0, '원클릭 주문 시나리오 콘솔 에러 0건', errors.slice(0, 2).join(' | '));
  await ctx.close();
}

/* ================================================================== *
 * 5) 자동매매 — 이 탭의 감시 엔진이 실제로 한 주기를 도는가
 * ================================================================== */
{
  // 진입가(61000)보다 위(62000) — 감시는 돌지만 '추격 금지'로 대기해야 한다(주문 0건).
  const state = newState();
  const { ctx, page, errors } = await openPage(state);
  await goAuto(page);
  await fillKeys(page);
  const before = state.orders.length;

  await page.locator('[data-auto-toggle]').click();
  await page.waitForTimeout(3000);
  const badge = await text(page, '[data-auto-badge]');
  check(badge === '모의투자 가동 중', '자동매매 켜기 → 모의투자 가동 중', badge);
  const logs = await text(page, '[data-auto-logs]');
  check(/이 브라우저 탭이 열려 있는 동안만/.test(logs), '시작 로그 — 탭 감시 안내', logs.slice(0, 120));
  check(/진입가 대기 중/.test(logs), '감시 엔진이 진입 조건을 실제로 평가(추격 금지 대기)', logs.slice(0, 160));
  check(state.orders.length === before, '조건 미충족 — 주문 없음', `${state.orders.length}건`);
  const balanceCalls = state.seen.filter((c) => c.path === '/api/v5/account/balance');
  check(balanceCalls.length >= 1, '감시 주기가 계좌를 조회(주기 실행)', `${balanceCalls.length}회`);
  check(state.signOk === true && state.signChecked >= 3, '모든 Private 요청 서명 일치', `${state.signChecked}건`);

  // 감시가 실제로 돌고 있는 화면을 남긴다(끄기 전). 긴 페이지 fullPage 캡처는 헤드리스에서
  // 렌더러가 죽을 수 있어(390px·2x) 화면 크기 그대로 한 장만 남긴다.
  const box = await overflow(page);
  check(box.scroll <= box.client + 1, '감시 중 화면 — 모바일 가로 넘침 0', `${box.scroll}/${box.client}`);
  await page.screenshot({ path: `${OUT}/60-okx-browser-autotrade.png` }).catch(() => {});

  await page.locator('[data-auto-toggle]').click();
  await page.waitForTimeout(600);
  check((await text(page, '[data-auto-badge]')) === '꺼짐', '자동매매 끄기 → 꺼짐', await text(page, '[data-auto-badge]'));
  check(errors.length === 0, '감시 시나리오 콘솔 에러 0건', errors.slice(0, 2).join(' | '));
  await ctx.close();
}

/* ================================================================== *
 * 6) 키 삭제
 * ================================================================== */
{
  const state = newState();
  const { ctx, page, errors } = await openPage(state);
  await goAuto(page);
  await fillKeys(page);
  await page.locator('[data-auto-keys] .auto-key-actions .danger').click();
  await page.waitForTimeout(700);
  const left = await page.evaluate(() => localStorage.getItem('cota.okx.keys.v1'));
  check(left === null, '키 삭제 → localStorage 제거', String(left));
  check(await page.locator('[data-auto-input="key"]').count() === 1, '키 삭제 → 입력 폼 복귀');
  const after = await page.locator('[data-auto-keys] .auto-tag').first().textContent();
  check(/미연결/.test(after ?? ''), '키 삭제 → 미연결 표시', (after ?? '').trim());
  check(errors.length === 0, '키 삭제 콘솔 에러 0건', errors.slice(0, 2).join(' | '));
  await ctx.close();
}

console.log(`\n브라우저 OKX E2E: ${checks.filter((c) => c.ok).length}/${checks.length} 통과`);
const failed = checks.filter((c) => !c.ok);
if (failed.length) {
  console.log('실패:', failed.map((c) => c.name).join(' · '));
  process.exit(1);
}
process.exit(0);

// 정리 — 스크린샷/요약은 이미 끝났다. 종료 중 늦게 도착한 라우트 응답이 예외를 던져도 결과를 덮지 않게 감싼다.
try {
  await browser.close();
} catch {
  /* 세션 정리 중 오류는 결과에 영향 없음 */
}
try {
  process.kill(-server.pid, 'SIGTERM');
} catch {
  /* 이미 종료 */
}

