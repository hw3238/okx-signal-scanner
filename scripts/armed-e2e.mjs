/**
 * 🤖 자동매매 감시 시그널 — 스캐너 무조건 노출 E2E (v1.6.4)
 *
 *   실행: npm run build && node scripts/armed-e2e.mjs
 *
 * 시나리오
 *  1) 자동매매를 켜면 감시 목록에만 있는 1.2R 시그널(WLD)이 스캐너(최소 1.5R)에 **배지와 함께** 뜬다.
 *  2) 감시 카드는 목록 **맨 위**에 온다(페이지 나눔에 가려지지 않는다).
 *  3) 자동매매를 끄면 그 카드는 사라진다 — 감시 상태가 표시를 결정한다.
 *  4) 사용자가 좁힌 범위(자산 '전체' 밖·검색어)에서는 감시 카드도 빠진다.
 *  5) 스캐너 필터를 낮추지 않아도(=1.5R 그대로) 감시 시그널이 보인다.
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import './lib/chromium-env.mjs';
import { installE2EStubs, seedAuthSession } from './lib/auth-seed.mjs';

const PORT = 4191;
const URL = `http://127.0.0.1:${PORT}/`;
const OUT = 'docs/screens';

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  stdio: ['ignore', 'ignore', 'ignore'],
  env: { ...process.env, PATH: `${process.env.HOME}/.local/node/node-v22.14.0-linux-x64/bin:${process.env.PATH}` },
  detached: true,
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 120; i++) {
  try {
    const r = await fetch(URL);
    if (r.ok) break;
  } catch {
    /* 아직 안 떴다 */
  }
  await sleep(300);
}
mkdirSync(OUT, { recursive: true });
mkdirSync('.tmp', { recursive: true });

const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

/** 스캔 스냅숏 — 손익비 1.2R(WLD, 감시 대상) · 2.0R(BTC) · 종료된 SOL */
function snapshotScript() {
  const now = Date.now();
  const mk = (o) => ({
    id: `${o.symbol}|${o.tf}|${o.side}|${o.detectedAt}`,
    symbol: o.symbol,
    base: o.symbol.replace('USDT', ''),
    asset: 'crypto',
    tf: o.tf,
    side: o.side,
    strategyId: 'sweep-ob',
    strategyName: '유동성 스윕 + 오더블록 리테스트',
    strategyShort: '스윕·OB',
    star: 5,
    entry: o.entry,
    stop: o.stop,
    target: o.target,
    eq: o.entry,
    rr: o.rr,
    remainingRR: o.rr,
    currentR: 0,
    price: o.price,
    changePct: 0,
    progress: 0,
    state: o.state ?? 'open',
    detectedAt: o.detectedAt,
    barsSince: 1,
    winRate: 62,
    winRateBasis: 'bench',
    strategyExp: 0.44,
    strategyRR: o.rr,
    leverage: 10,
    levRoi: 0,
    candles: o.candles ?? [],
    detectedIdx: 0,
    tags: ['유동성 스윕', 'OB 리테스트'],
    fundingRate: 0.0001,
    quoteVolume: 3_000_000_000,
    decimals: o.decimals,
  });
  const wld = mk({
    symbol: 'WLDUSDT',
    side: 'long',
    tf: '1H',
    entry: 0.25,
    stop: 0.24,
    target: 0.2875,
    rr: 1.2,
    price: 0.252,
    decimals: 4,
    detectedAt: now - 30 * 60_000,
  });
  const btc = mk({
    symbol: 'BTCUSDT',
    side: 'long',
    tf: '4H',
    entry: 61000,
    stop: 57950,
    target: 67000,
    rr: 2,
    price: 61200,
    decimals: 1,
    detectedAt: now - 60 * 60_000,
  });
  const sol = mk({
    symbol: 'SOLUSDT',
    side: 'short',
    tf: '1H',
    entry: 200,
    stop: 206,
    target: 188,
    rr: 2,
    price: 188,
    state: 'win',
    decimals: 2,
    detectedAt: now - 20 * 60 * 60_000,
  });
  const contract = (symbol, base, decimals, volumePlace) => ({
    symbol,
    base,
    asset: 'crypto',
    isRwa: false,
    decimals,
    minTradeNum: 1,
    volumePlace,
    minTradeUsdt: 5,
  });
  const stats = {
    n: 12,
    wins: 8,
    losses: 4,
    opens: 0,
    winRate: 62,
    avgWinR: 2.4,
    avgLossR: 0.9,
    rr: 2,
    expectancy: 0.95,
    totalR: 11.4,
    score: 7,
    movePct: 12,
    avgRiskPct: 1.2,
  };
  const analysis = (s) => ({
    symbol: s.symbol,
    base: s.base,
    asset: 'crypto',
    tf: s.tf,
    activeStrategyId: 'sweep-ob',
    activeStrategyBasis: 'bench',
    activeWinRate: s.winRate,
    activeRR: s.rr,
    activeN: 12,
    activeStats: stats,
    candidates: [{ id: 'sweep-ob', stats }],
    signals: [s],
    replacement: null,
    candlesLoaded: 0,
    candleAt: now,
  });
  localStorage.setItem('cota.exchange.v1', 'bitget');
  localStorage.setItem(
    'cota.scan.snapshot.v2',
    JSON.stringify({
      v: 2,
      exchange: 'bitget',
      at: now,
      contracts: [
        contract('WLDUSDT', 'WLD', 4, 0),
        contract('BTCUSDT', 'BTC', 1, 3),
        contract('SOLUSDT', 'SOL', 2, 0),
      ],
      markets: 3,
      analyses: [analysis(wld), analysis(btc), analysis(sol)],
      signals: [wld, btc, sol],
      tickers: [],
    }),
  );
  // 스캐너 최소 손익비는 기본 1.5R 그대로 — 사용자가 낮추지 않아도 감시 시그널이 보여야 한다.
  localStorage.setItem(
    'bgss.settings.v1',
    JSON.stringify({ leverageMode: 'manual', leverage: 10, minRR: 1.5, refreshSec: 0, notifyEnabled: false }),
  );
}

const NATIVE_MOCK = () => {
  window.androidBridge = { postMessage: () => {} };
  window.__auto = { keys: { apiKey: 'bg_armed_e2e_key' }, demo: true, running: false, plans: [], config: null, equity: 5000, available: 4000 };
  const listeners = {};
  const statusOf = () => ({
    running: window.__auto.running,
    service: window.__auto.running,
    enabled: window.__auto.config ? window.__auto.config.enabled === true : false,
    mode: 'demo',
    armed: window.__auto.plans.length,
    openPositions: 0,
    equity: window.__auto.equity,
    available: window.__auto.available,
    unrealizedPL: 0,
    dayStartEquity: window.__auto.equity,
    dailyPnl: 0,
    dailyLocked: false,
    lastTickAt: Date.now(),
    log: [],
  });
  const methods = [
    'appInfo:promise',
    'notificationPermission:promise',
    'bitgetHasKeys:promise',
    'bitgetTestConnection:promise',
    'bitgetGetPositions:promise',
    'autoTradeStart:promise',
    'autoTradeStop:promise',
    'autoTradeSync:promise',
    'autoTradeStatus:promise',
  ].map((s) => ({ name: s.split(':')[0], rtype: 'promise' }));
  methods.push({ name: 'addListener', rtype: 'callback' }, { name: 'removeListener', rtype: 'callback' });
  const handlers = {
    appInfo: async () => ({ versionName: '1.6.5', versionCode: 20, packageName: 'com.cota.okx' }),
    notificationPermission: async () => ({ granted: true, supported: true }),
    bitgetHasKeys: async () => ({ hasKeys: true, demo: true, apiKeyMasked: 'bg_arm••••', passphraseSet: true, savedAt: Date.now() }),
    bitgetTestConnection: async () => ({
      ok: true,
      demo: true,
      equity: window.__auto.equity,
      available: window.__auto.available,
      unrealizedPL: 0,
      posMode: 'one_way_mode',
      accountMode: 'uta',
    }),
    bitgetGetPositions: async () => ({ ok: true, positions: [] }),
    autoTradeStart: async (o) => {
      window.__auto.plans = JSON.parse(o.plans);
      window.__auto.config = JSON.parse(o.config);
      window.__auto.running = true;
      return statusOf();
    },
    autoTradeSync: async (o) => {
      window.__auto.plans = JSON.parse(o.plans);
      window.__auto.config = JSON.parse(o.config);
      return statusOf();
    },
    autoTradeStop: async () => {
      window.__auto.running = false;
      if (window.__auto.config) window.__auto.config.enabled = false;
      return statusOf();
    },
    autoTradeStatus: async () => statusOf(),
  };
  window.Capacitor = {
    getPlatform: () => 'android',
    isNativePlatform: () => true,
    PluginHeaders: [{ name: 'AppShell', methods }],
    nativePromise: (_p, method, options) => Promise.resolve(handlers[method] ? handlers[method](options) : {}),
    nativeCallback: (_p, method, options, cb) => {
      if (method === 'addListener') {
        listeners[options?.eventName] = cb;
        cb('cb-1');
        return Promise.resolve('cb-1');
      }
      if (method === 'removeListener') {
        delete listeners[options?.eventName];
        return Promise.resolve();
      }
      return Promise.resolve();
    },
  };
  window.__emitAuto = (patch) => {
    Object.assign(window.__auto, patch);
    const cb = listeners.autoTradeEvent;
    if (cb) cb(statusOf());
  };
};

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
await ctx.addInitScript(seedAuthSession);
await installE2EStubs(ctx);
await ctx.addInitScript(`(${snapshotScript.toString()})();`);
await ctx.addInitScript(`(${NATIVE_MOCK.toString()})();`);
// 실 API 는 끊어 복원한 스냅숏 시그널이 그대로 유지되게 한다(결정적 검증).
await ctx.route('**://api.bitget.com/**', (route) => route.abort());
await ctx.route('**://api.github.com/**', (route) => route.abort());

const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED/.test(m.text())) errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));
page.on('dialog', (d) => void d.accept());

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.scanner-tab', { timeout: 45000 });
await page.waitForTimeout(1200);

const text = (sel) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, ' ').trim() ?? '', sel);
const count = (sel) => page.evaluate((s) => document.querySelectorAll(s).length, sel);
/** 카드에서 심볼만 모은다 */
const cardSymbols = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('.card-grid .signal-card:not(.skeleton)')].map(
      (c) => c.querySelector('.sym')?.textContent?.trim() ?? '',
    ),
  );
const armedCards = () => page.evaluate(() => document.querySelectorAll('.card-grid .signal-card [data-auto-armed]').length);

/* ---------------- 1) 켜기 전 — 1.2R 은 필터에서 빠진다 ---------------- */
check((await count('.scanner-tab')) === 1, '스캐너 렌더');
const minRR = await page.evaluate(() => {
  const sels = [...document.querySelectorAll('.filter-grid select')];
  const sel = sels.find((s) => [...s.options].some((o) => o.value === '1.5'));
  return sel ? sel.value : null;
});
check('스캐너 최소 손익비 = 1.5R(기본값 그대로)', minRR === '1.5', `minRR=${minRR}`);
let symbols = await cardSymbols();
check('자동매매를 켜기 전 — 1.2R WLD 는 목록에 없다', !symbols.includes('WLD'), symbols.join(','));

/* ---------------- 2) 자동매매 켜기 → 감시 카드 ---------------- */
await page.evaluate(() => document.querySelector('[data-tab="menu"]')?.click());
await page.waitForTimeout(400);
await page.locator('[data-menu="auto"]').click();
await page.waitForTimeout(600);
await page.locator('[data-auto-toggle]').click();
await page.waitForTimeout(1200);
const plans = await page.evaluate(() => window.__auto.plans ?? []);
check('자동매매 시작 — 감시 목록에 1.2R WLD 포함', plans.some((p) => p.symbol === 'WLDUSDT'), `${plans.length}건: ${plans.map((p) => p.symbol).join(',')}`);
check(
  '감시 목록에 스캐너 복원용 정보(tf·전략)가 실린다',
  plans.every((p) => p.tf === '1H' || p.tf === '4H') && plans.some((p) => p.strategyShort === '스윕·OB'),
  JSON.stringify(plans.map((p) => `${p.symbol}:${p.tf}:${p.strategyShort}`)),
);

await page.evaluate(() => document.querySelector('[data-tab="scanner"]')?.click());
await page.waitForTimeout(900);
symbols = await cardSymbols();
const firstSymbol = symbols[0];
check('감시 중인 WLD 가 스캐너 목록에 나타난다', symbols.includes('WLD'), symbols.join(','));
check('감시 카드는 목록 맨 위에 온다', firstSymbol === 'WLD', `첫 카드 ${firstSymbol}`);
check((await count('[data-armed-count]')) === 1, '요약 카운터에 감시 건수 표시');
const counter = await text('[data-armed-count]');
check(/자동매매 감시중 1/.test(counter), '카운터 문구', counter);
check((await armedCards()) === 1, '감시 카드에 배지·리본');
const ribbon = await text('.signal-card [data-auto-armed]');
check(/🤖 자동매매 감시중/.test(ribbon), '배지 문구 = 🤖 자동매매 감시중', ribbon);
check(/필터와 무관하게/.test(ribbon), '필터와 무관하게 표시된다는 안내', ribbon);
const wldCard = page.locator('.card-grid .signal-card').filter({ has: page.locator('.sym', { hasText: 'WLD' }) }).first();
check(await wldCard.locator('.armed').count() >= 1, '감시 카드 클래스(테두리 강조)');
check((await wldCard.locator('.rr-pill').first().textContent()).includes('1.2'), '감시 카드 손익비 1.2R 표시');
const btcArmed = await page.evaluate(() => {
  const card = [...document.querySelectorAll('.card-grid .signal-card')].find((c) => c.querySelector('.sym')?.textContent?.trim() === 'BTC');
  return !!card?.querySelector('[data-auto-armed]');
});
check('감시 중이 아닌 BTC 카드에는 배지가 없다', !btcArmed);
await page.screenshot({ path: `${OUT}/231-v164-scanner-armed.png`, fullPage: false });

/* ---------------- 3) 사용자가 좁힌 범위 ---------------- */
check(
  '자산 필터는 코인·전체 두 가지(주식선물 없음)',
  (await page.evaluate(() => [...document.querySelectorAll('[data-asset-filter] button')].map((b) => b.getAttribute('data-asset')).join(','))) ===
    'crypto,all',
);
await page.locator('[data-asset-filter] button[data-asset="all"]').click();
await page.waitForTimeout(400);
check('자산 [전체] — 감시 카드가 다시 보인다', (await cardSymbols()).includes('WLD'));

const search = page.locator('.search-box input');
await search.fill('BTC');
await page.waitForTimeout(400);
check('검색어 BTC — 감시 카드는 끼어들지 않는다', !(await cardSymbols()).includes('WLD'), (await cardSymbols()).join(','));
await search.fill('WLD');
await page.waitForTimeout(400);
check('검색어 WLD — 감시 카드가 나온다', (await cardSymbols()).includes('WLD'));
await search.fill('');
await page.waitForTimeout(400);

/* ---------------- 4) 끄면 사라진다 ---------------- */
await page.evaluate(() => document.querySelector('[data-tab="menu"]')?.click());
await page.waitForTimeout(300);
await page.locator('[data-menu="auto"]').click();
await page.waitForTimeout(500);
await page.locator('[data-auto-toggle]').click();
await page.waitForTimeout(1200);
await page.evaluate(() => document.querySelector('[data-tab="scanner"]')?.click());
await page.waitForTimeout(700);
symbols = await cardSymbols();
check('자동매매를 끄면 감시 카드도 사라진다', !symbols.includes('WLD') && (await count('[data-armed-count]')) === 0, symbols.join(','));

check('콘솔 오류 없음', errors.length === 0, errors.slice(0, 2).join(' | '));

console.log('');
console.log(`감시 시그널 노출 E2E: ${checks.filter((c) => c.ok).length}/${checks.length} 통과`);
await browser.close();
try {
  process.kill(-server.pid);
} catch {
  /* 이미 종료 */
}
if (checks.some((c) => !c.ok)) process.exit(1);
