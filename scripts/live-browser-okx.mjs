/**
 * 🌐 라이브(https://hw3238.github.io/okx-signal-scanner/) 브라우저 OKX 연결 스모크
 *
 *  배포본에서 **실제로** 브라우저가 키를 저장하고 계좌를 읽는지 확인한다.
 *  · Supabase(로그인·프로필·연결)와 OKX 는 가짜 응답으로 끝낸다 — 실 계좌·실 주문 0건.
 *  · 확인: 브라우저 안내 문구 · 키 저장(마스킹) · 연결 테스트(잔고) · localStorage 저장
 *
 *  실행: node scripts/live-browser-okx.mjs
 */
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import './lib/chromium-env.mjs';
import { installE2EStubs, seedAuthSession } from './lib/auth-seed.mjs';

const APP = 'https://hw3238.github.io/okx-signal-scanner/';
const OUT = 'docs/screens';
const KEYS = { apiKey: 'ak-live-smoke-1234567890', secret: 'secret-live-smoke-abcdefgh', passphrase: 'pass-live-1' };

const checks = [];
const check = (ok, name, detail = '') => {
  checks.push({ name, ok: !!ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await ctx.addInitScript(seedAuthSession);
await installE2EStubs(ctx);

const state = { orders: 0, signed: 0 };
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'content-type': 'application/json',
};
await ctx.route('**://www.okx.com/**', async (route, request) => {
  if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors, body: '' });
  const url = new URL(request.url());
  const send = (data) => route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ code: '0', msg: '', data }) });
  if (url.pathname.startsWith('/api/v5/account') || url.pathname.startsWith('/api/v5/trade')) {
    if (request.headers()['ok-access-sign']) state.signed += 1;
  }
  if (url.pathname === '/api/v5/account/config') return send([{ posMode: 'net_mode', acctLv: '2' }]);
  if (url.pathname === '/api/v5/account/balance')
    return send([{ totalEq: '4321.5', details: [{ ccy: 'USDT', eq: '4321.5', availEq: '4000' }] }]);
  if (url.pathname === '/api/v5/account/positions') return send([]);
  if (url.pathname === '/api/v5/trade/orders-algo-pending') return send([]);
  if (url.pathname === '/api/v5/public/instruments')
    return send([{ instId: 'BTC-USDT-SWAP', ctVal: '0.01', lotSz: '1', minSz: '1', tickSz: '0.1', lever: '100', state: 'live' }]);
  if (url.pathname === '/api/v5/market/ticker') return send([{ last: '62000' }]);
  if (url.pathname === '/api/v5/market/candles') return send([]);
  if (url.pathname === '/api/v5/trade/order') {
    state.orders += 1;
    return send([{ sCode: '0', ordId: 'LIVE-1' }]);
  }
  return send([]);
});
await ctx.route('**://api.bitget.com/**', (route) => route.abort());
await ctx.route('**://api.upbit.com/**', (route) => route.abort());
await ctx.route('**://api.github.com/**', (route) => route.abort());

const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED|CORS policy/.test(m.text())) errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));
page.on('dialog', (d) => void d.accept());

await page.goto(APP, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);

// 회원 전용 게이트를 통과한 뒤 메뉴 → 자동매매
await page.evaluate(() => document.querySelector('[data-tab="menu"]')?.click());
await page.waitForTimeout(500);
await page.locator('[data-menu="auto"]').click();
await page.waitForTimeout(900);

const note = await page.evaluate(
  () => document.querySelector('[data-auto-browser-note]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
);
check(/브라우저에서도 실제 계좌로/.test(note), '라이브 — 브라우저 실계좌 안내', note.slice(0, 60));

await page.fill('[data-auto-input="key"]', KEYS.apiKey);
await page.fill('[data-auto-input="secret"]', KEYS.secret);
await page.fill('[data-auto-input="passphrase"]', KEYS.passphrase);
await page.locator('[data-auto-save]').click();
await page.waitForTimeout(2200);

const masked = await page.evaluate(() => document.querySelector('[data-auto-keys] code')?.textContent ?? '');
check(/••••/.test(masked), '라이브 — 키 저장 후 마스킹 표시', masked);
const account = await page.evaluate(
  () => document.querySelector('[data-auto-account]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
);
check(/모의투자 연결/.test(account) && /\$4,32\d/.test(account), '라이브 — 연결 테스트 잔고 표시', account.slice(0, 70));
check(state.signed >= 1, '라이브 — Private 요청에 서명 헤더', `${state.signed}건`);
const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('cota.okx.keys.v1') || '{}').apiKey ?? '');
check(stored === KEYS.apiKey, '라이브 — localStorage 저장', stored.slice(0, 10) + '…');
const rootText = await page.evaluate(() => document.querySelector('[data-auto-root]')?.textContent ?? '');
check(!rootText.includes(KEYS.secret), '라이브 — Secret 화면 비노출');
check(errors.length === 0, '라이브 — 콘솔 에러 0건', errors.slice(0, 2).join(' | '));
await page.locator('[data-auto-root]').screenshot({ path: `${OUT}/61-live-browser-okx.png` }).catch(() => {});

console.log(`\n라이브 브라우저 OKX 검증: ${checks.filter((c) => c.ok).length}/${checks.length} 통과`);
const failed = checks.filter((c) => !c.ok);
if (failed.length) console.log('실패:', failed.map((c) => c.name).join(' · '));

try {
  await browser.close();
} catch {
  /* 정리 오류는 결과에 영향 없음 */
}
process.exit(failed.length ? 1 : 0);
