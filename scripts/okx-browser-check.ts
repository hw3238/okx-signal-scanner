/**
 * 🔏 브라우저 OKX 직접 연결 단위 검증 (npm run check:okx-browser)
 *
 *  1) 서명 — 타임스탬프/프리해시 규격과 HMAC-SHA256(Base64) 값이 Node crypto 와 같은가
 *  2) 키 저장소 — localStorage 저장·마스킹·삭제. **원문(secret)이 상태에 절대 없는가**
 *  3) Private 요청 — 실제로 보낸 헤더(OK-ACCESS-*)와 body 로 서명을 다시 계산해 일치하는가
 *  4) 계좌·포지션 — 잔고 필드 선택(totalEq→USDT eq→adjEq), ctVal 환산, 대기 알고 주문의 SL/TP 부착
 *  5) 주문 — 코인 수량 → 계약 수(sz) 내림, tdMode=교차, 헤지일 때만 posSide, attachAlgoOrds(TP/SL)
 *  6) 오류 — OKX 코드(51008·51001)가 한글 사유로 바뀌는가 · TP 방향 가드(guard:tp)
 *  7) 청산 — 단방향 reduceOnly · 헤지 posSide
 *  8) 알고 주문 — conditional+oco 병합(algoId 중복 제거) · amend 성공/sCode 실패 시 새 SL 등록 폴백
 *  9) 감시 엔진 한 주기 — 진입/1일 손실 한도/조기 손절/50% 반익절+본절 이동
 *
 * 모든 요청은 가짜 fetch 로 끝난다(실 계좌·실 주문 0건).
 */
import { createHmac } from 'node:crypto';
import {
  OkxApiError,
  accountPreflight,
  breakevenTrigger,
  candlesClosed,
  closePosition,
  contractLimits,
  contractsText,
  fundingUsdt,
  lastPrice,
  moveStopToBreakeven,
  pendingTpslOrders,
  placeOrder,
  positions,
  resetOkxPrivateCache,
  testConnection,
  tickOf,
  worthMoving,
} from '../src/api/okxPrivate';
import {
  BROWSER_AUTOTRADE_STATE_KEY,
  loadAgentState,
  resetAgentState,
  runBrowserTick,
  sizeForBalance,
} from '../src/lib/browserAutoTrade';
import {
  OKX_KEYS_KEY,
  clearOkxKeys,
  loadOkxKeys,
  maskOkxKey,
  okxKeySnapshot,
  saveOkxKeys,
} from '../src/lib/okxKeys';
import {
  base64FromBytes,
  okxClOrdId,
  okxHmacBase64,
  okxInstId,
  okxPrehash,
  okxSignature,
  okxSymbolOf,
  okxTimestamp,
} from '../src/lib/okxSign';
import { formatOkxErrorKo } from '../src/lib/okxErrors';
import type { ArmedPlan } from '../src/lib/autotrade';

let pass = 0;
const fails: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`✅ ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    fails.push(name);
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

/* ------------------------------------------------------------------ *
 * localStorage 가짜 구현 (Node 에는 없다)
 * ------------------------------------------------------------------ */
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  get length() {
    return store.size;
  },
  clear: () => store.clear(),
  getItem: (k: string) => (store.has(k) ? (store.get(k) as string) : null),
  key: (i: number) => [...store.keys()][i] ?? null,
  removeItem: (k: string) => void store.delete(k),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
} as Storage;

/* ------------------------------------------------------------------ *
 * 가짜 OKX — 경로별 응답을 돌려주고 모든 요청을 기록한다
 * ------------------------------------------------------------------ */
interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}
const calls: Call[] = [];
interface OkxState {
  balance: Record<string, unknown>;
  accountConfig: Record<string, unknown>;
  positions: Array<Record<string, unknown>>;
  rows: Record<string, Array<Record<string, unknown>>>;
  order: { sCode?: string; sMsg?: string; ordId?: string };
  amend: { sCode?: string; sMsg?: string };
  algoOrder: { sCode?: string; algoId?: string };
  instruments: Record<string, unknown>;
  ticker: string;
  candles: string[][];
  /** 펀딩 계좌 잔고(/api/v5/asset/balances) */
  funding: Array<Record<string, unknown>>;
  /** OKX 서버 시각에 더할 오차(ms). +면 기기 시계가 그만큼 빠르다 */
  serverSkewMs: number;
  failCodes: Record<string, string>;
  /** 경로 접두사 → 응답 JSON 원문(최상위 code="1" 안에 data[0].sCode 가 오는 실제 OKX 응답 모사) */
  failBodies: Record<string, unknown>;
}

function defaultState(): OkxState {
  return {
    balance: {
      totalEq: '1234.56',
      adjEq: '1200',
      upl: '12.34',
      details: [{ ccy: 'USDT', eq: '1000', availEq: '900.5', availBal: '890' }],
    },
    accountConfig: { posMode: 'net_mode', acctLv: '2' },
    positions: [],
    rows: {
      'orders-algo-pending': [],
    },
    order: { sCode: '0', ordId: 'ORD-1' },
    amend: { sCode: '0' },
    algoOrder: { sCode: '0', algoId: 'ALGO-NEW' },
    instruments: {
      instId: 'BTC-USDT-SWAP',
      ctVal: '0.01',
      lotSz: '1',
      minSz: '1',
      tickSz: '0.1',
      lever: '100',
      maxMktSz: '1000',
      state: 'live',
    },
    ticker: '61100',
    candles: [],
    funding: [],
    serverSkewMs: 0,
    failCodes: {},
    failBodies: {},
  };
}

let okx = defaultState();

function envelope(data: unknown) {
  return JSON.stringify({ code: '0', msg: '', data });
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const parsed = new URL(url);
  const path = `${parsed.pathname}${parsed.search}`;
  const method = String(init?.method ?? 'GET');
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const body = typeof init?.body === 'string' ? init.body : '';
  calls.push({ method, path, headers, body });

  const failBody = Object.entries(okx.failBodies).find(([prefix]) => path.startsWith(prefix))?.[1];
  if (failBody !== undefined) {
    return {
      status: 200,
      ok: true,
      text: async () => JSON.stringify(failBody),
    } as unknown as Response;
  }

  const failCode = Object.entries(okx.failCodes).find(([prefix]) => path.startsWith(prefix))?.[1];
  if (failCode) {
    return {
      status: 200,
      ok: true,
      text: async () => JSON.stringify({ code: failCode, msg: 'Mock failure', data: [] }),
    } as unknown as Response;
  }

  const reply = (data: unknown) =>
    ({ status: 200, ok: true, text: async () => envelope(data) }) as unknown as Response;

  if (parsed.pathname === '/api/v5/public/instruments') return reply([okx.instruments]);
  if (parsed.pathname === '/api/v5/public/time') return reply([{ ts: String(Date.now() - okx.serverSkewMs) }]);
  if (parsed.pathname === '/api/v5/asset/balances') return reply(okx.funding);
  if (parsed.pathname === '/api/v5/market/ticker') return reply([{ last: okx.ticker }]);
  if (parsed.pathname === '/api/v5/market/candles') return reply(okx.candles);
  if (parsed.pathname === '/api/v5/account/config') return reply([okx.accountConfig]);
  if (parsed.pathname === '/api/v5/account/balance') return reply([okx.balance]);
  if (parsed.pathname === '/api/v5/account/positions') return reply(okx.positions);
  if (parsed.pathname === '/api/v5/account/set-leverage') return reply([{}]);
  if (parsed.pathname === '/api/v5/trade/orders-algo-pending') {
    const ordType = parsed.searchParams.get('ordType') ?? '';
    return reply(okx.rows[`algo-${ordType}`] ?? []);
  }
  if (parsed.pathname === '/api/v5/trade/order-algo') return reply([okx.algoOrder]);
  if (parsed.pathname === '/api/v5/trade/amend-algos') return reply([okx.amend]);
  if (parsed.pathname === '/api/v5/trade/cancel-algos') return reply([{ sCode: '0' }]);
  if (parsed.pathname === '/api/v5/trade/order') return reply([{ ...okx.order, clOrdId: 'x' }]);
  if (parsed.pathname === '/api/v5/account/positions-history') return reply([]);
  return reply([]);
}) as typeof fetch;

function resetMock(next: Partial<OkxState> = {}): void {
  okx = { ...defaultState(), ...next };
  calls.length = 0;
  resetOkxPrivateCache();
}

const KEYS = { apiKey: 'ak-test-1234', secret: 'secret-abcdef', passphrase: 'pass-1234', demo: false };
const demoKeys = { ...KEYS, demo: true };
const referenceSign = (secret: string, prehash: string) =>
  createHmac('sha256', secret).update(prehash).digest('base64');

/* ================================================================== *
 * 1) 서명 규격
 * ================================================================== */
console.log('\n— 1) OKX v5 서명');
{
  const ts = okxTimestamp(Date.UTC(2026, 11, 15, 12, 34, 56, 789));
  check('타임스탬프 = ISO-8601 UTC(ms)', ts === '2026-12-15T12:34:56.789Z', ts);

  const pre = okxPrehash(ts, 'post', '/api/v5/trade/order?x=1', '{"a":1}');
  check('프리해시 = ts + METHOD(대문자) + path + body', pre === `${ts}POST/api/v5/trade/order?x=1{"a":1}`, pre.slice(-30));

  const sig = await okxSignature(KEYS.secret, ts, 'POST', '/api/v5/trade/order?x=1', '{"a":1}');
  check('서명 = Base64(HMAC-SHA256(secret, prehash))', sig === referenceSign(KEYS.secret, pre), sig.slice(0, 16) + '…');

  const raw = await okxHmacBase64('k', 'hello');
  check('HMAC Base64 — Node crypto 와 동일', raw === referenceSign('k', 'hello'), raw);

  check('Base64 인코더 — 패딩 처리', base64FromBytes(new Uint8Array([102, 111, 111])) === 'Zm9v');
  check('clOrdId — 영숫자만 32자', /^[A-Za-z0-9]{1,32}$/.test(okxClOrdId('cota-BTC USDT|1H-long!')), okxClOrdId('cota-BTC USDT|1H-long!'));
  check('심볼 변환 COTA→OKX', okxInstId('BTCUSDT') === 'BTC-USDT-SWAP', okxInstId('BTCUSDT'));
  check('심볼 변환 OKX→COTA', okxSymbolOf('ETH-USDT-SWAP') === 'ETHUSDT', okxSymbolOf('ETH-USDT-SWAP'));
}

/* ================================================================== *
 * 2) 키 저장소(localStorage) — 원문은 밖으로 나오지 않는다
 * ================================================================== */
console.log('\n— 2) 브라우저 키 저장소');
{
  clearOkxKeys();
  check('키 없음 → hasKeys false', okxKeySnapshot().hasKeys === false);
  check('키 없음 → loadOkxKeys null', loadOkxKeys() === null);

  const saved = saveOkxKeys({ apiKey: 'ak-1234567890abcdef', secret: 'sec-should-not-leak', passphrase: 'pp', demo: true });
  check('저장 → hasKeys · demo', saved.hasKeys === true && saved.demo === true);
  check('마스킹 표기', saved.apiKeyMasked === 'ak-123••••••cdef', saved.apiKeyMasked);
  check('Secret·Passphrase 저장 여부만 노출', saved.secretSet === true && saved.passphraseSet === true);
  const flat = JSON.stringify(saved);
  check('상태 객체에 Secret 원문 없음', !flat.includes('sec-should-not-leak'), flat);

  const keys = loadOkxKeys();
  check('loadOkxKeys 는 서명용 원문을 돌려준다', keys?.secret === 'sec-should-not-leak' && keys.demo === true);
  check('localStorage 키 이름', store.has(OKX_KEYS_KEY) === true, OKX_KEYS_KEY);

  const cleared = clearOkxKeys();
  check('삭제 → hasKeys false · 저장소에서 제거', cleared.hasKeys === false && !store.has(OKX_KEYS_KEY));
  check('maskOkxKey 짧은 키', maskOkxKey('abcd') === 'ab••••', maskOkxKey('abcd'));

  // 상태 파일(감시 진행 상태) 초기화
  store.set(BROWSER_AUTOTRADE_STATE_KEY, JSON.stringify({ partialTpDone: ['BTCUSDT|long'] }));
  resetAgentState();
  check('키 교체 시 감시 진행 상태 초기화', loadAgentState().partialTpDone.length === 0 && !store.has(BROWSER_AUTOTRADE_STATE_KEY));
}

/* ================================================================== *
 * 3) Private 요청 — 보낸 그대로 서명됐는가
 * ================================================================== */
console.log('\n— 3) Private 요청 서명·헤더');
{
  resetMock();
  const account = await testConnection(KEYS);
  const balanceCall = calls.find((c) => c.path.split('?')[0] === ('/api/v5/account/balance'));
  const configCall = calls.find((c) => c.path.split('?')[0] === ('/api/v5/account/config'));
  check('연결 테스트 — 잔고·계정설정 두 번 호출', !!balanceCall && !!configCall, `${calls.length}건`);
  const sign = balanceCall?.headers['OK-ACCESS-SIGN'] ?? '';
  const expected = referenceSign(KEYS.secret, okxPrehash(balanceCall?.headers['OK-ACCESS-TIMESTAMP'] ?? '', 'GET', '/api/v5/account/balance', ''));
  check('보낸 서명 = 재계산 서명', sign === expected, sign.slice(0, 14) + '…');
  check('헤더 4종 + Accept', !!balanceCall?.headers['OK-ACCESS-KEY'] && !!balanceCall?.headers['OK-ACCESS-PASSPHRASE'] && !!balanceCall?.headers['OK-ACCESS-TIMESTAMP']);
  check('실거래 — x-simulated-trading 없음', balanceCall?.headers['x-simulated-trading'] === undefined);
  check('계좌 파싱 — equity=totalEq(1234.56)', account.ok && account.equity === 1234.56, JSON.stringify({ equity: account.equity }));
  check('가용 = USDT availEq', account.available === 900.5, String(account.available));
  check('미실현 = upl', account.unrealizedPL === 12.34);
  check('포지션 모드 표기 = one_way_mode', account.posMode === 'one_way_mode', String(account.posMode));
  check('계정 종류 = okx', account.accountMode === 'okx');

  resetMock({ accountConfig: { posMode: 'long_short_mode', acctLv: '3' } });
  const hedgeAccount = await testConnection(KEYS);
  check('헤지 계좌 → hedge_mode', hedgeAccount.posMode === 'hedge_mode', String(hedgeAccount.posMode));

  resetMock();
  await testConnection(demoKeys);
  const demoCall = calls.find((c) => c.path.split('?')[0] === ('/api/v5/account/balance'));
  check('모의투자 — x-simulated-trading: 1', demoCall?.headers['x-simulated-trading'] === '1');
}

/* ================================================================== *
 * 4) 계좌 오류 · 포지션
 * ================================================================== */
console.log('\n— 4) 오류 · 포지션');
{
  resetMock({ failCodes: { '/api/v5/account/config': '50113' } });
  const bad = await testConnection(KEYS);
  check('서명 오류(50113) → 한글 사유', bad.ok === false && /서명이 맞지 않습니다/.test(bad.error ?? ''), bad.error ?? '');
  check('오류 코드 보존', bad.code === '50113', String(bad.code));

  resetMock({
    positions: [
      { instId: 'BTC-USDT-SWAP', pos: '-5', posSide: 'net', avgPx: '61000', markPx: '60000', upl: '5', margin: '30', lever: '10', liqPx: '66000', cTime: '1000', mgnMode: 'cross' },
      { instId: 'ETH-USDT-SWAP', pos: '0', posSide: 'net' },
    ],
    rows: {
      'algo-oco': [{ algoId: 'A1', instId: 'BTC-USDT-SWAP', posSide: 'net', slTriggerPx: '62000', tpTriggerPx: '58000', sz: '5' }],
      'algo-conditional': [],
    },
  });
  const held = await positions(KEYS);
  check('포지션 0건(수량 0) 제외', held.length === 1, `${held.length}건`);
  check('숏 판정(net + 음수 pos)', held[0]?.holdSide === 'short', String(held[0]?.holdSide));
  check('total = |pos| × ctVal(0.01)', Math.abs((held[0]?.total ?? 0) - 0.05) < 1e-12, String(held[0]?.total));
  check('SL/TP = 대기 알고 주문(OCO)에서 부착', held[0]?.presetStopLossPrice === 62000 && held[0]?.presetStopSurplusPrice === 58000);
}

/* ================================================================== *
 * 5) 주문 — 수량·모드·TP/SL
 * ================================================================== */
console.log('\n— 5) 진입 주문');
{
  resetMock({ ticker: '61100' });
  const res = await placeOrder(KEYS, {
    symbol: 'BTCUSDT',
    productType: 'USDT-FUTURES',
    marginMode: 'cross',
    marginCoin: 'USDT',
    size: '0.4918',
    side: 'buy',
    orderType: 'market',
    clientOid: 'cotaBTCUSDT1',
    presetStopSurplusPrice: '67000',
    presetStopLossPrice: '57950',
    leverage: 10,
  });
  const orderCall = calls.find((c) => c.path.split('?')[0] === ('/api/v5/trade/order'));
  const body = orderCall ? JSON.parse(orderCall.body) : {};
  const levCall = calls.find((c) => c.path.split('?')[0] === ('/api/v5/account/set-leverage'));
  const levBody = levCall ? JSON.parse(levCall.body) : {};

  check('주문 접수', res.ok === true && res.orderId === 'ORD-1', JSON.stringify(res));
  check('레버리지를 주문 전에 설정', !!levCall, `${calls.findIndex((c) => c === levCall)} < ${calls.findIndex((c) => c === orderCall)}`);
  check('set-leverage — 교차 · posSide 없음', levBody.mgnMode === 'cross' && levBody.posSide === undefined, JSON.stringify(levBody));
  check('수량 = 코인 0.4918 → 계약 49', body.sz === '49', String(body.sz));
  check('tdMode = cross', body.tdMode === 'cross');
  check('단방향 — posSide 없음', body.posSide === undefined);
  check('TP/SL = attachAlgoOrds(last 트리거·시장가)', body.attachAlgoOrds?.[0]?.tpTriggerPx === '67000' && body.attachAlgoOrds?.[0]?.slOrdPx === '-1', JSON.stringify(body.attachAlgoOrds));
  check('clOrdId 32자 이내', String(body.clOrdId).length <= 32, String(body.clOrdId));
  check('주문 body 로 서명됨', orderCall?.headers['OK-ACCESS-SIGN'] === referenceSign(KEYS.secret, okxPrehash(orderCall?.headers['OK-ACCESS-TIMESTAMP'] ?? '', 'POST', '/api/v5/trade/order', orderCall?.body ?? '')));

  resetMock({ ticker: '61100', accountConfig: { posMode: 'long_short_mode', acctLv: '2' } });
  await placeOrder(KEYS, {
    symbol: 'BTCUSDT',
    productType: 'USDT-FUTURES',
    marginMode: 'cross',
    marginCoin: 'USDT',
    size: '0.5',
    side: 'sell',
    orderType: 'market',
    clientOid: 'cota2',
    presetStopSurplusPrice: '55000',
    presetStopLossPrice: '63000',
    leverage: 5,
    holdMode: 'hedge_mode',
  });
  const hedgeBody = JSON.parse(calls.find((c) => c.path.split('?')[0] === ('/api/v5/trade/order'))?.body ?? '{}');
  check('헤지 — posSide=short · 알고 주문에도 posSide', hedgeBody.posSide === 'short' && hedgeBody.attachAlgoOrds?.[0]?.posSide === 'short', JSON.stringify(hedgeBody.posSide));

  resetMock({ ticker: '61100', failCodes: { '/api/v5/trade/order': '51008' } });
  const insufficient = await placeOrder(KEYS, {
    symbol: 'BTCUSDT',
    productType: 'USDT-FUTURES',
    marginMode: 'cross',
    marginCoin: 'USDT',
    size: '0.5',
    side: 'buy',
    orderType: 'market',
    clientOid: 'cota3',
    leverage: 5,
  });
  check('증거금 부족(51008) → 한글 사유', insufficient.ok === false && /가용 증거금이 부족합니다/.test(insufficient.error ?? ''), insufficient.error ?? '');

  // OKX v5 실제 응답 — 최상위 code="1"·msg="All operations failed", 진짜 사유는 data[0].sCode·sMsg
  resetMock({
    ticker: '61100',
    failBodies: {
      '/api/v5/trade/order': {
        code: '1',
        msg: 'All operations failed',
        data: [{ sCode: '51008', sMsg: 'Insufficient USDT margin in account' }],
      },
    },
  });
  const nestedInsufficient = await placeOrder(KEYS, {
    symbol: 'BTCUSDT',
    productType: 'USDT-FUTURES',
    marginMode: 'cross',
    marginCoin: 'USDT',
    size: '0.5',
    side: 'buy',
    orderType: 'market',
    clientOid: 'cotaNested1',
    leverage: 5,
  });
  check(
    'code=1 · data[0].sCode=51008 → 실제 사유(증거금 부족)를 코드·원문과 함께 표시',
    nestedInsufficient.ok === false &&
      nestedInsufficient.code === '51008' &&
      /가용 증거금이 부족합니다/.test(nestedInsufficient.error ?? '') &&
      /Insufficient USDT margin in account/.test(nestedInsufficient.error ?? '') &&
      !/All operations failed/.test(nestedInsufficient.error ?? ''),
    nestedInsufficient.error ?? '',
  );

  resetMock({
    ticker: '61100',
    failBodies: {
      '/api/v5/trade/order': {
        code: '1',
        msg: 'All operations failed',
        data: [{ sCode: '51016', sMsg: 'Client order ID already exists' }],
      },
    },
  });
  const nestedDuplicate = await placeOrder(KEYS, {
    symbol: 'BTCUSDT',
    productType: 'USDT-FUTURES',
    marginMode: 'cross',
    marginCoin: 'USDT',
    size: '0.5',
    side: 'buy',
    orderType: 'market',
    clientOid: 'cotaDup1',
    leverage: 5,
  });
  check(
    'code=1 · data[0].sCode=51016(공식: clOrdId 중복) → 이미 접수된 주문으로 성공 처리',
    nestedDuplicate.ok === true && nestedDuplicate.orderId === '',
    JSON.stringify(nestedDuplicate),
  );
  check(
    '51016 은 주문 POST 를 한 번만 보낸다(재시도 없음)',
    calls.filter((c) => c.path.split('?')[0] === ('/api/v5/trade/order')).length === 1,
    `${calls.filter((c) => c.path.split('?')[0] === ('/api/v5/trade/order')).length}건`,
  );

  // 51603 은 공식 표에서 "Order does not exist" — 접수가 확인되지 않은 상태다.
  // 이전 판은 이 코드를 중복 접수로 보고 성공 처리해 **실제로는 안 들어간 주문을 성공으로 표시**했다.
  resetMock({
    ticker: '61100',
    failBodies: {
      '/api/v5/trade/order': {
        code: '1',
        msg: 'All operations failed',
        data: [{ sCode: '51603', sMsg: 'Order does not exist' }],
      },
    },
  });
  const notFound = await placeOrder(KEYS, {
    symbol: 'BTCUSDT',
    productType: 'USDT-FUTURES',
    marginMode: 'cross',
    marginCoin: 'USDT',
    size: '0.5',
    side: 'buy',
    orderType: 'market',
    clientOid: 'cotaNotFound1',
    leverage: 5,
  });
  check(
    '51603(공식: 주문 없음) → 성공으로 둔갑하지 않고 실패 + 확인 안내',
    notFound.ok === false && /찾지 못했습니다/.test(notFound.error ?? ''),
    notFound.error ?? '',
  );

  resetMock({
    ticker: '61100',
    failBodies: {
      '/api/v5/trade/order': { code: '1', msg: 'All operations failed', data: [{ sCode: '0' }] },
    },
  });
  const nestedNoSCode = await placeOrder(KEYS, {
    symbol: 'BTCUSDT',
    productType: 'USDT-FUTURES',
    marginMode: 'cross',
    marginCoin: 'USDT',
    size: '0.5',
    side: 'buy',
    orderType: 'market',
    clientOid: 'cotaNoSCode1',
    leverage: 5,
  });
  check(
    'code=1 · data[0].sCode 가 0/없음 → 종전처럼 최상위 code·msg 유지',
    nestedNoSCode.ok === false &&
      nestedNoSCode.code === '1' &&
      /All operations failed/.test(nestedNoSCode.error ?? ''),
    nestedNoSCode.error ?? '',
  );

  resetMock({ ticker: '61100' });
  const badTp = await placeOrder(KEYS, {
    symbol: 'BTCUSDT',
    productType: 'USDT-FUTURES',
    marginMode: 'cross',
    marginCoin: 'USDT',
    size: '0.5',
    side: 'buy',
    orderType: 'market',
    clientOid: 'cota4',
    presetStopSurplusPrice: '60000',
    presetStopLossPrice: '57950',
    leverage: 5,
  });
  check('목표가가 현재가 아래(롱) → guard:tp 로 미리 차단', badTp.ok === false && badTp.code === 'guard:tp', String(badTp.code));

  resetMock({ ticker: '61100' });
  const tooSmall = await placeOrder(KEYS, {
    symbol: 'BTCUSDT',
    productType: 'USDT-FUTURES',
    marginMode: 'cross',
    marginCoin: 'USDT',
    size: '0.001',
    side: 'buy',
    orderType: 'market',
    clientOid: 'cota5',
    leverage: 5,
  });
  check('최소 계약 수 미만 → guard:size', tooSmall.ok === false && tooSmall.code === 'guard:size', String(tooSmall.code));
}

/* ================================================================== *
 * 6) 청산
 * ================================================================== */
console.log('\n— 6) 청산');
{
  resetMock({ positions: [{ instId: 'BTC-USDT-SWAP', pos: '5', posSide: 'net', mgnMode: 'isolated' }] });
  const res = await closePosition(KEYS, { symbol: 'BTCUSDT', holdSide: 'long', size: '0.05', clientOid: 'close1' });
  const body = JSON.parse(calls.find((c) => c.path.split('?')[0] === ('/api/v5/trade/order'))?.body ?? '{}');
  check('단방향 청산 — reduceOnly · side=sell', body.reduceOnly === true && body.side === 'sell', JSON.stringify(body));
  check('tdMode = 포지션의 실제 mgnMode(격리)', body.tdMode === 'isolated', String(body.tdMode));
  check('청산 수량 = 계약 5', body.sz === '5', String(body.sz));
  check('청산 접수', res.ok === true, JSON.stringify(res));

  resetMock({ positions: [{ instId: 'BTC-USDT-SWAP', pos: '5', posSide: 'long', mgnMode: 'cross' }], accountConfig: { posMode: 'long_short_mode' } });
  await closePosition(KEYS, { symbol: 'BTCUSDT', holdSide: 'long', size: '0.05', holdMode: 'hedge_mode' });
  const hedge = JSON.parse(calls.find((c) => c.path.split('?')[0] === ('/api/v5/trade/order'))?.body ?? '{}');
  check('헤지 청산 — posSide=long · reduceOnly 없음', hedge.posSide === 'long' && hedge.reduceOnly === undefined, JSON.stringify(hedge));
}

/* ================================================================== *
 * 7) 알고 주문 병합 · 본절 SL
 * ================================================================== */
console.log('\n— 7) TP/SL 알고 주문 · 본절 이동');
{
  resetMock({
    rows: {
      'algo-conditional': [{ algoId: 'A2', instId: 'BTC-USDT-SWAP', posSide: 'net', slTriggerPx: '58000', sz: '5' }],
      'algo-oco': [
        { algoId: 'A2', instId: 'BTC-USDT-SWAP', posSide: 'net', slTriggerPx: '58000', sz: '5' },
        { algoId: 'A3', instId: 'BTC-USDT-SWAP', posSide: 'net', slTriggerPx: '57000', tpTriggerPx: '65000', sz: '5' },
      ],
    },
  });
  const pend = await pendingTpslOrders(KEYS, 'BTCUSDT');
  check('conditional + oco 병합 · algoId 중복 제거', pend.length === 3 && pend.filter((p) => p.algoId === 'A2').length === 1, `${pend.length}행`);
  check('SL/TP 를 pos_loss·pos_profit 로 분리', pend.some((p) => p.planType === 'pos_loss' && p.triggerPrice === '57000') && pend.some((p) => p.planType === 'pos_profit' && p.triggerPrice === '65000'));

  resetMock({
    rows: {
      'algo-oco': [{ algoId: 'A9', instId: 'BTC-USDT-SWAP', posSide: 'net', slTriggerPx: '57950', sz: '5' }],
      'algo-conditional': [],
    },
    amend: { sCode: '0' },
  });
  const be = await moveStopToBreakeven(KEYS, { symbol: 'BTCUSDT', holdSide: 'long', entry: 61000 });
  const amendCall = calls.find((c) => c.path.split('?')[0] === ('/api/v5/trade/amend-algos'));
  const amendBody = amendCall ? JSON.parse(amendCall.body) : {};
  check('기존 SL 수정(amend) 경로', be.ok === true && be.via === 'modify', JSON.stringify(be));
  check('본절 트리거 = 진입가(롱 내림)', be.trigger === '61000', String(be.trigger));
  check('새 SL 트리거 기준 = last', amendBody.newSlTriggerPxType === 'last' && amendBody.newSlTriggerPx === '61000', JSON.stringify(amendBody));

  resetMock({
    rows: {
      'algo-oco': [{ algoId: 'A9', instId: 'BTC-USDT-SWAP', posSide: 'net', slTriggerPx: '57950', sz: '5' }],
      'algo-conditional': [],
    },
    amend: { sCode: '51000', sMsg: 'amend rejected' },
    positions: [{ instId: 'BTC-USDT-SWAP', pos: '5', posSide: 'net', mgnMode: 'cross' }],
  });
  const fallback = await moveStopToBreakeven(KEYS, { symbol: 'BTCUSDT', holdSide: 'long', entry: 61000 });
  const newAlgo = calls.find((c) => c.path.split('?')[0] === ('/api/v5/trade/order-algo'));
  const newAlgoBody = newAlgo ? JSON.parse(newAlgo.body) : {};
  check('개별 sCode 실패 → 새 SL 등록 폴백', fallback.ok === true && fallback.via === 'place', JSON.stringify(fallback));
  check('폴백 주문 — conditional · reduceOnly · 실제 mgnMode', newAlgoBody.ordType === 'conditional' && newAlgoBody.reduceOnly === true && newAlgoBody.tdMode === 'cross', JSON.stringify(newAlgoBody));
  check('폴백 뒤 옛 주문 취소 호출', calls.some((c) => c.path.split('?')[0] === ('/api/v5/trade/cancel-algos')));

  resetMock({
    rows: {
      'algo-oco': [{ algoId: 'A9', instId: 'BTC-USDT-SWAP', posSide: 'net', slTriggerPx: '61100', sz: '5' }],
      'algo-conditional': [],
    },
  });
  const already = await moveStopToBreakeven(KEYS, { symbol: 'BTCUSDT', holdSide: 'long', entry: 61000 });
  check('이미 본절보다 유리한 SL → already(그대로 둠)', already.ok === true && already.via === 'already', JSON.stringify(already));

  check('본절가 — 롱 내림(61000.19 → 61000.1)', breakevenTrigger(true, 61000.19, 1, 1) === '61000.1', breakevenTrigger(true, 61000.19, 1, 1));
  check('본절가 — 숏 올림', breakevenTrigger(false, 61000.11, 1, 1) === '61000.2', breakevenTrigger(false, 61000.11, 1, 1));
  check('worthMoving — 롱 손절이 진입가 위면 그대로', worthMoving(true, 62000, 61000) === false);
}

/* ================================================================== *
 * 8) 공개 데이터 변환
 * ================================================================== */
console.log('\n— 8) 계약 스펙·캔들');
{
  resetMock();
  const limits = await contractLimits('BTCUSDT');
  check('계약 스펙 — ctVal/lotSz/minSz', limits?.ctVal === 0.01 && limits.lotSz === 1 && limits.minSz === 1, JSON.stringify(limits));
  check('호가 — tickSz 0.1 → {place 1, step 1}', limits?.pricePlace === 1 && limits?.priceEndStep === 1);
  check('최소 주문 코인 = minSz × ctVal', limits?.minTradeNum === 0.01, String(limits?.minTradeNum));
  check('코인 수량 → 계약 수 내림', contractsText(0.4918, limits ?? null) === '49', contractsText(0.4918, limits ?? null));
  check('tickOf 0.00010 → {4,1}', tickOf('0.00010').decimals === 4 && tickOf('0.00010').step === 1, JSON.stringify(tickOf('0.00010')));
  check('tickOf 0.00050 → {4,5}', tickOf('0.00050').decimals === 4 && tickOf('0.00050').step === 5, JSON.stringify(tickOf('0.00050')));

  const price1 = await lastPrice('BTCUSDT');
  const price2 = await lastPrice('BTCUSDT');
  check('마지막 체결가(캐시)', price1 === 61100 && price2 === 61100 && calls.filter((c) => c.path.split('?')[0] === ('/api/v5/market/ticker')).length === 1);

  resetMock({
    candles: [
      ['1700000900000', '1', '2', '0.5', '1.5', '10', '100', '0', '0'],
      ['1700000600000', '1', '2', '0.5', '1.4', '10', '100', '0', '1'],
      ['1700000300000', '1', '2', '0.5', '1.3', '10', '100', '0', '1'],
    ],
  });
  const closed = await candlesClosed('BTCUSDT', '15m', 10);
  check('마감 봉만(confirm=1)·시간 오름차순', closed.length === 2 && closed[0].ts === 1700000300000 && closed[1].ts === 1700000600000, JSON.stringify(closed.map((c) => c.ts)));
}

/* ================================================================== *
 * 9) 감시 엔진 한 주기
 * ================================================================== */
console.log('\n— 9) 브라우저 감시 엔진');
{
  const now = Date.UTC(2026, 11, 15, 12, 0, 0);
  const plan = (over: Partial<ArmedPlan> = {}): ArmedPlan => ({
    key: 'BTCUSDT|1H|long|100',
    symbol: 'BTCUSDT',
    base: 'BTC',
    side: 'long',
    entry: 61000,
    stop: 57950,
    target: 67000,
    qty: 0.49,
    qtyDecimals: 2,
    leverage: 10,
    riskPct: 1.5,
    decimals: 1,
    pricePlace: 1,
    priceEndStep: 1,
    tpStr: '67000',
    slStr: '57950',
    winRate: 62,
    exp: 0.5,
    rr: 2,
    detectedAt: now - 30 * 60_000,
    expiresAt: now + 2 * 3_600_000,
    ...over,
  });
  const config = {
    enabled: true,
    mode: 'demo' as const,
    autoEntry: true,
    riskPct: 1.5,
    maxPositions: 2,
    dailyLossPct: 4.5,
    symbols: 'crypto' as const,
    minWinRate: 45,
    minRR: 1.2,
    maxLeverage: 0,
    intervalSec: 60,
    entryTtlMin: 240,
    earlyStop: true,
    partialTp: true,
    allowSameSymbol: true,
    cooldownLosses: 0,
    cooldownMin: 60,
  };
  const logs: Array<{ level: string; text: string }> = [];
  const io = {
    log: (e: { level: string; text: string }) => logs.push({ level: e.level, text: e.text }),
    markTraded: () => {},
  };

  // (a) 진입
  resetMock({ ticker: '61100', balance: { totalEq: '100000', adjEq: '100000', upl: '0', details: [{ ccy: 'USDT', eq: '100000', availEq: '80000' }] } });
  resetAgentState();
  store.delete(BROWSER_AUTOTRADE_STATE_KEY);
  const traded: string[] = [];
  const entryTick = await runBrowserTick(
    KEYS,
    { config, plans: [plan()], exitSignals: [], tradedKeys: [], dayStartEquity: 100000, demo: true, now },
    { ...io, markTraded: (k: string) => traded.push(k) },
  );
  const entryOrder = calls.find((c) => c.path.split('?')[0] === ('/api/v5/trade/order'));
  const entryBody = entryOrder ? JSON.parse(entryOrder.body) : {};
  check('조건 충족 시장가 진입', entryTick.entered === 1 && entryOrder?.method === 'POST', `entered=${entryTick.entered}`);
  check('수량 = equity×risk%÷손절거리 → 계약 수', entryBody.sz === '49', String(entryBody.sz));
  check('TP/SL 함께 접수', entryBody.attachAlgoOrds?.[0]?.tpTriggerPx === '67000');
  check('중복 진입 방지 키 기록', traded.includes(plan().key));
  check('진입 로그에 [모의] 표기', logs.some((l) => l.level === 'fill' && l.text.includes('[모의] BTC 롱')), logs.find((l) => l.level === 'fill')?.text ?? '');
  check('포지션 목표 저장(반익절·조기 손절용)', loadAgentState().positionTargets['BTCUSDT|long']?.target === 67000);

  // (b) 1일 손실 한도
  resetMock({ balance: { totalEq: '90000', details: [{ ccy: 'USDT', eq: '90000', availEq: '90000' }] } });
  logs.length = 0;
  store.delete(BROWSER_AUTOTRADE_STATE_KEY);
  const locked = await runBrowserTick(
    KEYS,
    { config, plans: [plan()], exitSignals: [], tradedKeys: [], dayStartEquity: 100000, demo: true, now },
    io,
  );
  check('1일 손실 한도(−4.5% 초과) → 잠금', locked.daily.locked === true && locked.entered === 0, JSON.stringify(locked.daily));
  check('한도 도달 로그', logs.some((l) => l.level === 'block' && l.text.includes('1일 손실 한도 도달')), logs[0]?.text ?? '');
  check('잠금 상태에서는 주문 없음', !calls.some((c) => c.path.split('?')[0] === ('/api/v5/trade/order')));

  // (c) 조기 손절 — 반대 방향 시그널
  resetMock({
    balance: { totalEq: '100000', details: [{ ccy: 'USDT', eq: '100000', availEq: '80000' }] },
    ticker: '59000',
    positions: [
      { instId: 'BTC-USDT-SWAP', pos: '50', posSide: 'long', avgPx: '61000', markPx: '59000', upl: '-10', margin: '30', lever: '10', liqPx: '55000', cTime: String(now - 10 * 60_000), mgnMode: 'cross' },
    ],
    rows: { 'algo-oco': [{ algoId: 'A1', instId: 'BTC-USDT-SWAP', posSide: 'long', slTriggerPx: '57950', tpTriggerPx: '67000', sz: '50' }], 'algo-conditional': [] },
  });
  logs.length = 0;
  store.delete(BROWSER_AUTOTRADE_STATE_KEY);
  const early = await runBrowserTick(
    KEYS,
    {
      config,
      plans: [],
      exitSignals: [{ symbol: 'BTCUSDT', side: 'short', detectedAt: now - 5 * 60_000 }],
      tradedKeys: [],
      dayStartEquity: 100000,
      demo: true,
      now,
    },
    io,
  );
  const exitOrder = calls.find((c) => c.path.split('?')[0] === ('/api/v5/trade/order'));
  const exitBody = exitOrder ? JSON.parse(exitOrder.body) : {};
  check('반대 시그널 → 조기 청산 주문', !!exitOrder && exitBody.side === 'sell' && exitBody.reduceOnly === true, JSON.stringify(exitBody));
  check('청산 수량 = 보유 전량(계약 50)', exitBody.sz === '50', String(exitBody.sz));
  check('조기 청산 로그', logs.some((l) => l.level === 'exit' && /반대 방향 시그널/.test(l.text)), logs.find((l) => l.level === 'exit')?.text ?? '');
  check('청산 수 기록', early.closed.includes('BTCUSDT|long'));

  // (d) 50% 반익절 + 본절 SL 이동
  resetMock({
    balance: { totalEq: '100000', details: [{ ccy: 'USDT', eq: '100000', availEq: '80000' }] },
    ticker: '67500',
    positions: [
      { instId: 'BTC-USDT-SWAP', pos: '50', posSide: 'long', avgPx: '61000', markPx: '67500', upl: '300', margin: '300', lever: '10', liqPx: '55000', cTime: String(now - 60 * 60_000), mgnMode: 'cross' },
    ],
    rows: { 'algo-oco': [{ algoId: 'A2', instId: 'BTC-USDT-SWAP', posSide: 'long', slTriggerPx: '57950', tpTriggerPx: '67000', sz: '50' }], 'algo-conditional': [] },
  });
  logs.length = 0;
  store.delete(BROWSER_AUTOTRADE_STATE_KEY);
  const partial = await runBrowserTick(
    KEYS,
    { config, plans: [], exitSignals: [], tradedKeys: [], dayStartEquity: 100000, demo: true, now },
    io,
  );
  const partialOrder = calls.find((c) => c.path.split('?')[0] === ('/api/v5/trade/order'));
  const partialBody = partialOrder ? JSON.parse(partialOrder.body) : {};
  const amend = calls.find((c) => c.path.split('?')[0] === ('/api/v5/trade/amend-algos'));
  check('목표가 50% 진행 → 50% 분할 익절', partialBody.side === 'sell' && partialBody.sz === '25', JSON.stringify(partialBody));
  check('반익절 로그', logs.some((l) => l.level === 'partial' && l.text.includes('반익절 50%')), logs.find((l) => l.level === 'partial')?.text ?? '');
  check('반익절 완료 기록', partial.partialDone.includes('BTCUSDT|long'), JSON.stringify(partial.partialDone));
  check('남은 절반 SL → 본절 이동(amend)', !!amend && JSON.parse(amend.body).newSlTriggerPx === '61000', amend ? amend.body : 'amend 없음');

  // (e) 같은 포지션은 두 번 반익절하지 않는다
  calls.length = 0;
  await runBrowserTick(
    KEYS,
    { config, plans: [], exitSignals: [], tradedKeys: [], dayStartEquity: 100000, demo: true, now: now + 60_000 },
    io,
  );
  check('두 번째 주기 — 반익절 재실행 없음', !calls.some((c) => c.path.split('?')[0] === ('/api/v5/trade/order')), `${calls.length}건 호출`);

  // (f) 원클릭만 설정이면 감시 목록에서 진입하지 않는다
  resetMock({ ticker: '61100', balance: { totalEq: '100000', details: [{ ccy: 'USDT', eq: '100000', availEq: '80000' }] } });
  store.delete(BROWSER_AUTOTRADE_STATE_KEY);
  const noEntry = await runBrowserTick(
    KEYS,
    { config: { ...config, autoEntry: false }, plans: [plan()], exitSignals: [], tradedKeys: [], dayStartEquity: 100000, demo: true, now },
    io,
  );
  check('자동 진입 꺼짐 → 주문 없음', noEntry.entered === 0 && !calls.some((c) => c.path.split('?')[0] === ('/api/v5/trade/order')));

  // (g) 수량 계산 — 잔고 0 이면 주문 불가
  const sized = sizeForBalance(plan(), { equity: 0, available: 0, riskPct: 1.5, limits: null });
  check('잔고 0 → 수량 0(주문 안 함)', sized.coins === 0 && sized.contracts === '');

  // (h) 같은 종목 중복 진입 — v1.1.6 기본 허용, 토글을 끈 경우에만 막는다
  const heldBtc = [
    { instId: 'BTC-USDT-SWAP', pos: '50', posSide: 'long', avgPx: '61000', markPx: '61100', upl: '5', margin: '30', lever: '10', liqPx: '55000', cTime: String(now - 10 * 60_000), mgnMode: 'cross' },
  ];
  const quietConfig = { ...config, earlyStop: false, partialTp: false };
  const heldPlan = plan({ key: 'BTCUSDT|4H|long|200', detectedAt: now - 10 * 60_000 });

  resetMock({ ticker: '61100', balance: { totalEq: '100000', details: [{ ccy: 'USDT', eq: '100000', availEq: '80000' }] }, positions: heldBtc });
  logs.length = 0;
  store.delete(BROWSER_AUTOTRADE_STATE_KEY);
  const sameOn = await runBrowserTick(
    KEYS,
    { config: { ...quietConfig, allowSameSymbol: true }, plans: [heldPlan], exitSignals: [], tradedKeys: [], dayStartEquity: 100000, demo: true, now },
    io,
  );
  check('같은 종목 보유 중 + 허용 → 추가 진입', sameOn.entered === 1 && calls.some((c) => c.path.split('?')[0] === '/api/v5/trade/order'), `entered=${sameOn.entered}`);

  resetMock({ ticker: '61100', balance: { totalEq: '100000', details: [{ ccy: 'USDT', eq: '100000', availEq: '80000' }] }, positions: heldBtc });
  logs.length = 0;
  store.delete(BROWSER_AUTOTRADE_STATE_KEY);
  const sameOff = await runBrowserTick(
    KEYS,
    { config: { ...quietConfig, allowSameSymbol: false }, plans: [heldPlan], exitSignals: [], tradedKeys: [], dayStartEquity: 100000, demo: true, now },
    io,
  );
  check('같은 종목 보유 중 + 허용 꺼짐 → 막힘', sameOff.entered === 0 && !calls.some((c) => c.path.split('?')[0] === '/api/v5/trade/order'));
  check('막힘 사유 로그', logs.some((l) => l.level === 'info' && /같은 종목 중복 진입 허용이 꺼져/.test(l.text)), logs.find((l) => /같은 종목 중복 진입/.test(l.text))?.text ?? '');

  // 허용이어도 같은 시그널 키(이미 진입)는 다시 주문하지 않는다
  resetMock({ ticker: '61100', balance: { totalEq: '100000', details: [{ ccy: 'USDT', eq: '100000', availEq: '80000' }] }, positions: heldBtc });
  store.delete(BROWSER_AUTOTRADE_STATE_KEY);
  const sameDup = await runBrowserTick(
    KEYS,
    { config: quietConfig, plans: [heldPlan], exitSignals: [], tradedKeys: [heldPlan.key], dayStartEquity: 100000, demo: true, now },
    io,
  );
  check('허용이어도 같은 시그널은 재주문 없음', sameDup.entered === 0 && !calls.some((c) => c.path.split('?')[0] === '/api/v5/trade/order'));
}

/* ================================================================== *
 * 10) 한글 오류 표
 * ================================================================== */
console.log('\n— 10) 오류 문구');
{
  check('no-keys', /API 키가 연결되지 않았습니다/.test(formatOkxErrorKo('no-keys', '')));
  check('51001 → 종목 없음', /OKX에 없는 종목/.test(formatOkxErrorKo('51001', '')));
  check('50103 → OK-ACCESS-KEY 헤더 없음(공식 표)', /OK-ACCESS-KEY/.test(formatOkxErrorKo('50103', '')));
  check('50110 → IP 화이트리스트(공식 표)', /IP 화이트리스트/.test(formatOkxErrorKo('50110', 'Your IP is not in whitelist')));
  check('50105 → Passphrase 불일치(공식 표)', /Passphrase/.test(formatOkxErrorKo('50105', 'Invalid OK-ACCESS-PASSPHRASE')));
  check('50101 → 모의/실거래 환경 불일치', /모의투자/.test(formatOkxErrorKo('50101', 'APIKey does not match current environment')));
  check('50102 → 기기 시각', /시각/.test(formatOkxErrorKo('50102', 'Timestamp request expired')));
  check('50120 → 키 권한', /권한/.test(formatOkxErrorKo('50120', 'This API key does not have permission')));
  check('51039 → PM 교차 레버리지 조정 불가', /포트폴리오/.test(formatOkxErrorKo('51039', '')));
  const err = new OkxApiError('51001', 'Instrument ID does not exist');
  check('OkxApiError.symbolGone', err.symbolGone() === true);
  check('OkxApiError.friendly 는 한글', /OKX에 없는 종목/.test(err.friendly()), err.friendly());
  check('51004 → 최대 포지션 한도', /최대 포지션 수량/.test(formatOkxErrorKo('51004_1101', '')));
  check('51006 → 허용 가격 범위', /허용 가격 범위/.test(formatOkxErrorKo('51006', '')));
  check('51015 → instId·instType 불일치', /상품 유형/.test(formatOkxErrorKo('51015', '')));
  check('51024 → 거래 계정 동결·제한', /동결·제한/.test(formatOkxErrorKo('51024', '')));
  check('51116 → 가격 허용 상한 초과', /허용 상한/.test(formatOkxErrorKo('51116', '')));
  check('51155 → 지역 규제 제한', /규제 제한/.test(formatOkxErrorKo('51155', '')));
  check('51277 → TP 트리거 가격 범위', /TP\(익절\) 트리거/.test(formatOkxErrorKo('51277', '')));
  const subCode = formatOkxErrorKo('51008_1000', 'Insufficient margin');
  check(
    '51008_1000 하위 코드 → 상위 코드 한글 안내 + 원래 하위 코드 표기',
    /^가용 증거금이 부족합니다/.test(subCode) && /51008_1000/.test(subCode),
    subCode,
  );
}

/* ================================================================== *
 * 11) 주문 전 계좌 점검 — OKX 공식 항목(시각·권한·모드·IP·거래/펀딩·등급)
 * ================================================================== */
console.log('\n— 11) 주문 전 계좌 점검(pre-flight)');
{
  const cfgOk = { posMode: 'net_mode', acctLv: '3', perm: 'read_only,trade', ip: '' };

  resetMock({ accountConfig: cfgOk, funding: [{ ccy: 'USDT', bal: '0', availBal: '0' }] });
  const pre = await accountPreflight(KEYS);
  check('점검 — 거래 계좌 USDT = USDT availEq', Math.abs(pre.tradingUsdt - 900.5) < 1e-9, String(pre.tradingUsdt));
  check(
    '점검 — 포지션 모드·계정 등급·키 권한 파싱',
    pre.posMode === 'one_way_mode' && pre.acctLvLabel === '다통화 증거금' && pre.canTrade === true,
    `${pre.posMode}/${pre.acctLvLabel}/${pre.perm}`,
  );
  check('점검 — 차단 없음 · 요약이 준비 완료', pre.blocking === false && /주문 준비 완료/.test(pre.summary), pre.summary);
  check(
    '점검 — 시각·권한·모드·잔고 항목이 ok',
    ['time', 'perm', 'mode', 'trading'].every((id) => pre.checks.some((c) => c.id === id && c.level === 'ok')),
    pre.checks.map((c) => `${c.id}:${c.level}`).join(' '),
  );
  check('점검 — 읽기 전용(주문·이체 POST 없음)', !calls.some((c) => c.method === 'POST'), `${calls.length}건`);
  check('점검 — 펀딩 계좌 조회는 /api/v5/asset/balances', calls.some((c) => c.path.startsWith('/api/v5/asset/balances')));

  resetMock({
    balance: { totalEq: '0', adjEq: '0', upl: '0', details: [] },
    funding: [{ ccy: 'USDT', bal: '52.1' }],
    accountConfig: cfgOk,
  });
  const preFunding = await accountPreflight(KEYS);
  check(
    '거래 계좌 0 · 펀딩 $52.1 → 차단 + 이체 안내',
    preFunding.blocking === true && /펀딩 계좌 USDT \$52.1/.test(preFunding.summary) && /이체/.test(preFunding.summary),
    preFunding.summary,
  );
  check('펀딩 잔고 파싱(bal)', Math.abs(preFunding.fundingUsdt - 52.1) < 1e-9, String(preFunding.fundingUsdt));

  // USDT 는 0 이지만 다른 자산이 담보로 있는 다통화 계좌 — 차단하지 않는다(false block 방지)
  resetMock({
    balance: { totalEq: '2500', adjEq: '2500', upl: '0', details: [{ ccy: 'BTC', eq: '0.02' }] },
    accountConfig: { ...cfgOk },
  });
  const preOther = await accountPreflight(KEYS);
  check(
    'USDT 0 · 총자산 $2,500(다른 자산) → 경고만, 차단 없음',
    preOther.blocking === false && preOther.checks.some((c) => c.id === 'trading' && c.level === 'warn'),
    preOther.summary,
  );

  resetMock({ accountConfig: { ...cfgOk, perm: 'read_only' } });
  const preRead = await accountPreflight(KEYS);
  check(
    'read_only 키 → 차단(거래 권한 없음)',
    preRead.blocking === true && preRead.checks.some((c) => c.id === 'perm' && c.level === 'fail'),
    preRead.summary,
  );

  resetMock({ serverSkewMs: 45_000 });
  const preSkew = await accountPreflight(KEYS);
  check(
    '기기 시각 45초 빠름 → 50102 예방 차단',
    preSkew.blocking === true && /45초/.test(preSkew.summary) && /50102/.test(preSkew.summary),
    preSkew.summary,
  );

  resetMock({ accountConfig: { ...cfgOk, ip: '1.2.3.4' } });
  const preIp = await accountPreflight(KEYS);
  check(
    'IP 제한 → 경고(차단 아님)',
    preIp.blocking === false && preIp.checks.some((c) => c.id === 'ip' && c.level === 'warn'),
    preIp.summary,
  );

  resetMock({ accountConfig: { ...cfgOk, acctLv: '4' } });
  const prePm = await accountPreflight(KEYS);
  check('포트폴리오 마진 계좌 → 경고', prePm.checks.some((c) => c.id === 'acct' && c.level === 'warn'), prePm.summary);

  resetMock({ failCodes: { '/api/v5/account/config': '50113' } });
  const preBad = await accountPreflight(KEYS);
  check('키 오류 → 차단 · 한글 사유', preBad.blocking === true && /서명/.test(preBad.summary), preBad.summary);
}

/* ================================================================== *
 * 12) 주문 규격 대조 — tdMode · posSide · lotSz/minSz · maxMktSz · reduceOnly
 * ================================================================== */
console.log('\n— 12) 주문 규격 대조(OKX 공식)');
{
  const bodyOf = (p: string): Record<string, any> => {
    const c = calls.find((x) => x.path.split('?')[0] === p);
    return c ? JSON.parse(c.body) : {};
  };
  const base = {
    symbol: 'BTCUSDT',
    productType: 'USDT-FUTURES' as const,
    marginMode: 'cross' as const,
    marginCoin: 'USDT' as const,
    size: '0.5',
    orderType: 'market' as const,
    leverage: 5,
  };
  const cfgHedge = { posMode: 'long_short_mode', acctLv: '3', perm: 'trade', ip: '' };

  // ① 호출부가 모드를 모르는 헤지 계좌 — 설정을 읽어 posSide(long/short)를 붙인다(51000 예방)
  resetMock({ ticker: '61100', accountConfig: cfgHedge });
  await placeOrder(KEYS, { ...base, side: 'buy', clientOid: 'cotaHedgeAuto' });
  const autoHedge = bodyOf('/api/v5/trade/order');
  check('모드 미지정 + 헤지 계좌 → posSide=long 자동 부착', autoHedge.posSide === 'long' && autoHedge.reduceOnly === undefined, JSON.stringify({ posSide: autoHedge.posSide, reduceOnly: autoHedge.reduceOnly }));

  // ①-b 헤지 + TP/SL → attachAlgoOrds 안에도 posSide
  resetMock({ ticker: '61100', accountConfig: cfgHedge });
  await placeOrder(KEYS, {
    ...base,
    side: 'buy',
    clientOid: 'cotaHedgeTpsl',
    presetStopSurplusPrice: '67000',
    presetStopLossPrice: '57950',
  });
  const hedgeTpsl = bodyOf('/api/v5/trade/order');
  check(
    '헤지 TP/SL → attachAlgoOrds[0].posSide=long',
    hedgeTpsl.attachAlgoOrds?.[0]?.posSide === 'long',
    JSON.stringify(hedgeTpsl.attachAlgoOrds),
  );

  // ② 단방향 계좌 — posSide 를 보내지 않는다
  resetMock({ ticker: '61100', accountConfig: { posMode: 'net_mode', acctLv: '2', perm: 'trade', ip: '' } });
  await placeOrder(KEYS, { ...base, side: 'sell', clientOid: 'cotaNet1' });
  const netBody = bodyOf('/api/v5/trade/order');
  check('단방향 계좌 → posSide 없음 · tdMode=cross', netBody.posSide === undefined && netBody.tdMode === 'cross', JSON.stringify({ posSide: netBody.posSide, tdMode: netBody.tdMode }));

  // ③ 거래 정지 종목 — POST 전에 막는다
  resetMock({ instruments: { ...defaultState().instruments, state: 'suspend' } });
  const suspended = await placeOrder(KEYS, { ...base, side: 'buy', clientOid: 'cotaSusp1' });
  check(
    'state=suspend → guard:state · 주문 POST 없음',
    suspended.ok === false && suspended.code === 'guard:state' && !calls.some((c) => c.path.split('?')[0] === '/api/v5/trade/order'),
    suspended.error ?? '',
  );

  // ④ maxMktSz(시장가 최대 계약 수) 초과 — 51005 를 미리 막는다
  resetMock({ instruments: { ...defaultState().instruments, maxMktSz: '10' } });
  const tooBig = await placeOrder(KEYS, { ...base, side: 'buy', clientOid: 'cotaMax1' });
  check('maxMktSz(10계약) 초과 → guard:max', tooBig.ok === false && tooBig.code === 'guard:max', tooBig.error ?? '');

  // ⑤ 51008 — 자금이 펀딩 계좌에 있으면 이체 안내를 붙인다
  resetMock({ failCodes: { '/api/v5/trade/order': '51008' }, funding: [{ ccy: 'USDT', bal: '30' }] });
  const insufFunding = await placeOrder(KEYS, { ...base, side: 'buy', clientOid: 'cotaFund1' });
  check(
    '51008 + 펀딩 잔고 → "펀딩 계좌 USDT $30 · 이체" 안내',
    insufFunding.ok === false && /펀딩 계좌에 USDT \$30/.test(insufFunding.error ?? '') && /이체/.test(insufFunding.error ?? ''),
    insufFunding.error ?? '',
  );

  // ⑥ 51008 이지만 펀딩도 0 — 엉뚱한 이체 안내를 붙이지 않는다
  resetMock({ failCodes: { '/api/v5/trade/order': '51008' }, funding: [{ ccy: 'USDT', bal: '0' }] });
  const insufEmpty = await placeOrder(KEYS, { ...base, side: 'buy', clientOid: 'cotaFund2' });
  check('51008 + 펀딩 0 → 금액 이체 안내 없음', insufEmpty.ok === false && !/펀딩 계좌에 USDT \$/.test(insufEmpty.error ?? ''), insufEmpty.error ?? '');

  // ⑦ 청산도 모드를 모르면 계좌 설정을 읽어 posSide 로 닫는다
  resetMock({ positions: [{ instId: 'BTC-USDT-SWAP', pos: '5', posSide: 'long', mgnMode: 'cross' }], accountConfig: cfgHedge });
  await closePosition(KEYS, { symbol: 'BTCUSDT', holdSide: 'long', size: '0.05', clientOid: 'closeHedge' });
  const closeBody = bodyOf('/api/v5/trade/order');
  check(
    '청산 — 모드 미지정이어도 헤지면 posSide=long · reduceOnly 없음',
    closeBody.posSide === 'long' && closeBody.reduceOnly === undefined,
    JSON.stringify({ posSide: closeBody.posSide, reduceOnly: closeBody.reduceOnly }),
  );

  // ⑧ 본절 SL 폴백(헤지) — reduceOnly 를 붙이면 51000/51333 이다
  resetMock({
    rows: {
      'algo-oco': [{ algoId: 'H1', instId: 'BTC-USDT-SWAP', posSide: 'long', slTriggerPx: '57950', sz: '5' }],
      'algo-conditional': [],
    },
    amend: { sCode: '51000', sMsg: 'amend rejected' },
    positions: [{ instId: 'BTC-USDT-SWAP', pos: '5', posSide: 'long', mgnMode: 'cross' }],
    accountConfig: cfgHedge,
  });
  await moveStopToBreakeven(KEYS, { symbol: 'BTCUSDT', holdSide: 'long', entry: 61000, holdMode: 'hedge_mode' });
  const hedgeAlgo = bodyOf('/api/v5/trade/order-algo');
  check(
    '헤지 본절 SL 폴백 → posSide=long · reduceOnly 금지',
    hedgeAlgo.posSide === 'long' && hedgeAlgo.reduceOnly === undefined,
    JSON.stringify({ posSide: hedgeAlgo.posSide, reduceOnly: hedgeAlgo.reduceOnly }),
  );

  // ⑨ 포트폴리오 마진 — 교차 레버리지 조정은 51039. 아예 보내지 않는다
  resetMock({ ticker: '61100', accountConfig: { posMode: 'net_mode', acctLv: '4', perm: 'trade', ip: '' } });
  await placeOrder(KEYS, { ...base, side: 'buy', clientOid: 'cotaPm1' });
  check(
    '포트폴리오 마진 → set-leverage 생략(51039 예방)',
    !calls.some((c) => c.path.split('?')[0] === '/api/v5/account/set-leverage'),
    calls.map((c) => c.path.split('?')[0]).join(' '),
  );

  // ⑩ 네트워크 실패(사파리 "Load failed") — 영문 예외 대신 한글 안내
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new TypeError('Load failed');
  }) as typeof fetch;
  const netFail = await testConnection(KEYS);
  globalThis.fetch = realFetch;
  check(
    'fetch 실패 → 한글 네트워크 안내(network)',
    netFail.ok === false && netFail.code === 'network' && /연결하지 못했습니다/.test(netFail.error ?? ''),
    netFail.error ?? '',
  );
  resetMock();
}

console.log(`\n브라우저 OKX 연결 검증: ${pass}/${pass + fails.length} 통과`);
if (fails.length) {
  console.log('실패:', fails.join(' · '));
  process.exit(1);
}
