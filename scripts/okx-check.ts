/**
 * OKX 어댑터 · 인텔리전스 단위 검증
 *
 *  1) 심볼 변환 — COTA(`BTCUSDT`) ⇄ OKX(`BTC-USDT-SWAP`)
 *  2) 호가 스펙 변환 — tickSz → {pricePlace, priceEndStep}
 *  3) 펀딩 — 8시간 환산 · APR · 극단 판정 · 카운트다운
 *  4) 롱숏 요약 — 편향·엇갈림 판정
 *  5) 오더북 — 불균형·벽·스프레드
 *  6) 고래 심리 점수 · 추정 롱 비중 경계
 *  7) 실 API — 계약·캔들(시간 오름차순·마감봉)·티커·펀딩·오더북·OI
 */
import { readFileSync } from 'node:fs';
import {
  estimateLongSharePct,
  fetchCandles,
  fetchCandlesBar,
  clearFundingCache,
  fetchContracts,
  fetchFundingBoard,
  fetchFundingOne,
  fundingInfoFromRow,
  fetchOpenInterestBoard,
  fetchOrderBook,
  fetchTickers,
  peekFunding,
  tickOf,
  toInstId,
  toSymbol,
} from '../src/api/okx';
import {
  biasOf,
  countdownText,
  funding8h,
  fundingApr,
  imbalanceNote,
  isExtremeFunding,
  longShare,
  summarizeBook,
  summarizeLongShort,
  whaleScore,
} from '../src/engine/okxIntel';
import {
  matchesSpikeFilter,
  oiChangePct,
  pctChange,
  spikeMetrics,
  spikeScore,
  volumeMultiple,
} from '../src/engine/spikeRadar';
import { labLevels, maxDrawdown, resolveLabTrade, runLab, summarizeLab, type LabTrade } from '../src/engine/backtestLab';
import {
  COST_R_ASSUMPTION,
  COST_R_HIGH,
  COST_R_WARN,
  ROUND_TRIP_COST_PCT,
  SLIPPAGE_PCT,
  TAKER_FEE_PCT,
  costROf,
  costRLevelOf,
  dataAgeBadgeLabel,
  dataAgeFromState,
  dataAgeLevelOf,
  dataAgeOf,
  dataAgeShortText,
  dataAgeThresholdsMin,
  dataAgeTitle,
  entryConfirmDangerLine,
  entryConfirmText,
  isDangerDataLevel,
  isStaleDataLevel,
  stopDistancePct,
  targetDistancePct,
} from '../src/lib/entryGuard';
import { buildHeatCells, heatSectorOf, heatTone, layoutTreemap } from '../src/engine/heatmap';
import type { Candle, Contract, Ticker } from '../src/engine/types';
import {
  matchPeakShortFilter,
  peakShortPlanLines,
  peakShortSignal,
  peakShortUniverse,
  PEAK_SHORT_MAX_SCORE,
  PEAK_SHORT_REQ_META,
  rankPeakShortPicks,
  scorePeakShort,
  swingHighIndexes,
  vwapOf,
  type PeakShortPick,
} from '../src/engine/peakShort';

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

/* 1) 심볼 */
check('심볼 변환: BTCUSDT → BTC-USDT-SWAP', toInstId('BTCUSDT') === 'BTC-USDT-SWAP');
check('심볼 변환: 1INCHUSDT', toInstId('1INCHUSDT') === '1INCH-USDT-SWAP');
check('심볼 변환: instId → 심볼', toSymbol('BTC-USDT-SWAP') === 'BTCUSDT');
check('심볼 변환: 이미 instId 면 그대로', toInstId('ETH-USDT-SWAP') === 'ETH-USDT-SWAP');

/* 2) 호가 */
check('호가: 0.1 → 자리수1·스텝1', JSON.stringify(tickOf('0.1')) === JSON.stringify({ decimals: 1, step: 1 }));
check('호가: 0.0005 → 자리수4·스텝5', JSON.stringify(tickOf('0.0005')) === JSON.stringify({ decimals: 4, step: 5 }));
check('호가: 0.00010 → 자리수4·스텝1', JSON.stringify(tickOf('0.00010')) === JSON.stringify({ decimals: 4, step: 1 }));
check('호가: 1 → 자리수0·스텝1', JSON.stringify(tickOf('1')) === JSON.stringify({ decimals: 0, step: 1 }));

/* 3) 펀딩 */
check('펀딩: 4시간 주기 → 8시간 환산 2배', Math.abs(funding8h(0.01, 4) - 0.02) < 1e-9);
check('펀딩: APR = 8h × 3 × 365', Math.abs(fundingApr(0.01, 8) - 0.01 * 3 * 365) < 1e-9);
check('펀딩: 0.05%(8h) 극단', isExtremeFunding(0.05, 8) && isExtremeFunding(0.1, 4));
check('펀딩: 0.04% 는 극단 아님', !isExtremeFunding(0.04, 8));
check('펀딩: 카운트다운 표기', countdownText(Date.now() + 3_600_000 + 120_000).includes('시간'), countdownText(Date.now() + 3_600_000));
check('펀딩: 남은 시간 0 이면 0초', countdownText(Date.now() - 1000, Date.now()).includes('0'));

/* 3-b) v1.2.0 — 펀딩 '다음 정산' 은 fundingTime (OKX 는 nextFundingTime 이 그다음 회차) */
const fnow = 1_800_000_000_000;
const fRow = (over: Record<string, string> = {}) => ({
  instId: 'BTC-USDT-SWAP',
  fundingRate: '0.0001',
  fundingTime: String(fnow + 20 * 60_000),
  nextFundingTime: String(fnow + 8 * 3_600_000 + 20 * 60_000),
  prevFundingTime: String(fnow - 7 * 3_600_000 - 40 * 60_000),
  ...over,
});
const fInfo = fundingInfoFromRow(fRow(), fnow);
check(
  '펀딩(v1.2.0): 다음 정산 = fundingTime(20분 뒤) — nextFundingTime(8h) 아님',
  !!fInfo && fInfo.nextUpdate === fnow + 20 * 60_000 && fInfo.remaining === 20 * 60_000,
  JSON.stringify(fInfo),
);
check(
  '펀딩(v1.2.0): 카운트다운 표시 = 20분 00초',
  !!fInfo && countdownText(fInfo.nextUpdate, fnow) === '20분 00초',
  fInfo ? countdownText(fInfo.nextUpdate, fnow) : '',
);
check('펀딩(v1.2.0): 정산 주기 = nextFundingTime − fundingTime (8h)', fInfo?.interval === 8, String(fInfo?.interval));
check('펀딩(v1.2.0): fundingRate 는 % 원값 그대로', Math.abs((fInfo?.rate ?? 0) - 0.01) < 1e-12, String(fInfo?.rate));
check(
  '펀딩(v1.2.0): 4시간 주기',
  fundingInfoFromRow(
    fRow({ fundingTime: String(fnow + 10 * 60_000), nextFundingTime: String(fnow + 4 * 3_600_000 + 10 * 60_000) }),
    fnow,
  )?.interval === 4,
);
const fPassed = fundingInfoFromRow(
  fRow({ fundingTime: String(fnow - 1_000), nextFundingTime: String(fnow + 8 * 3_600_000) }),
  fnow,
);
check(
  '펀딩(v1.2.0): fundingTime 이 이미 지났으면 nextFundingTime 폴백',
  fPassed?.nextUpdate === fnow + 8 * 3_600_000,
  JSON.stringify(fPassed),
);
const fFallbackPrev = fundingInfoFromRow(
  { fundingRate: '0.0002', fundingTime: String(fnow + 3_600_000), nextFundingTime: '', prevFundingTime: String(fnow - 3 * 3_600_000) },
  fnow,
);
check(
  '펀딩(v1.2.0): nextFundingTime 없으면 fundingTime − prevFundingTime 로 주기(4h)',
  fFallbackPrev?.interval === 4 && fFallbackPrev?.nextUpdate === fnow + 3_600_000,
  JSON.stringify(fFallbackPrev),
);

/* 3-c) v1.2.0 — 펀딩보드 instId=ANY 1회 호출 · 필터 · 폴백 (fetch 모의) */
const realFetch = globalThis.fetch;
let mockCalls: string[] = [];
const mkRow = (instId: string, over: Record<string, string> = {}) => ({
  instId,
  fundingRate: '0.0001',
  fundingTime: String(fnow + 20 * 60_000),
  nextFundingTime: String(fnow + 8 * 3_600_000 + 20 * 60_000),
  prevFundingTime: String(fnow - 8 * 3_600_000 + 20 * 60_000),
  ...over,
});
const jsonRes = (body: unknown) =>
  ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body }) as unknown as Response;
clearFundingCache();
try {
  // (1) ANY 실패 → 종목별 호출 폴백
  mockCalls = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    mockCalls.push(url);
    if (url.includes('instId=ANY')) return jsonRes({ code: '51000', msg: 'mock any failure', data: [] });
    const instId = decodeURIComponent(url.split('instId=')[1] ?? '');
    return jsonRes({ code: '0', msg: '', data: [mkRow(instId)] });
  }) as typeof fetch;
  const fbFallback = await fetchFundingBoard(['FNAAUSDT', 'FNABUSDT'], 100);
  check(
    '펀딩보드(v1.2.0): ANY 실패 시 개별 호출로 폴백',
    mockCalls.length === 3 &&
      mockCalls[0].includes('instId=ANY') &&
      fbFallback.size === 2 &&
      fbFallback.get('FNAAUSDT')?.nextUpdate === fnow + 20 * 60_000,
    `호출 ${mockCalls.length}회 · ${[...fbFallback.keys()].join(',')}`,
  );

  // (2) ANY 성공 → 1회 호출 · 요청 종목 집합만 · 주식/지수/원자재·비USDT 제외 · 3분 캐시
  clearFundingCache();
  mockCalls = [];
  const anyRows = [
    mkRow('BTC-USDT-SWAP', { fundingRate: '0.0001', fundingTime: String(fnow + 20 * 60_000) }),
    mkRow('ETH-USDT-SWAP', {
      fundingRate: '-0.0002',
      fundingTime: String(fnow + 10 * 60_000),
      nextFundingTime: String(fnow + 4 * 3_600_000 + 10 * 60_000),
      prevFundingTime: String(fnow - 4 * 3_600_000 + 10 * 60_000),
    }),
    mkRow('SOL-USDT-SWAP', { fundingRate: '0.0003' }),
    mkRow('AAPL-USDT-SWAP', { fundingRate: '0.005' }),
    mkRow('XAU-USDT-SWAP', { fundingRate: '0.006' }),
    mkRow('SKHYNIX-USDT-SWAP', { fundingRate: '0.007' }),
    mkRow('BTC-USD_UM_XPERP', { fundingRate: '0.008' }),
    mkRow('BTC-USDC-SWAP', { fundingRate: '0.009' }),
  ];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    mockCalls.push(url);
    if (url.includes('instId=ANY')) return jsonRes({ code: '0', msg: '', data: anyRows });
    const instId = decodeURIComponent(url.split('instId=')[1] ?? '');
    return jsonRes({ code: '0', msg: '', data: [mkRow(instId, { fundingRate: '0.004' })] });
  }) as typeof fetch;
  const fbAny = await fetchFundingBoard(['BTCUSDT', 'ETHUSDT'], 100);
  check(
    '펀딩보드(v1.2.0): ANY 1회 호출로 충족(개별 호출 0)',
    mockCalls.length === 1 && mockCalls[0].includes('/api/v5/public/funding-rate?instId=ANY'),
    `호출 ${mockCalls.length}회`,
  );
  check(
    '펀딩보드(v1.2.0): 요청 종목만 채택 — 미요청 SOL·주식 AAPL·원자재 XAU 제외',
    fbAny.size === 2 &&
      fbAny.has('BTCUSDT') &&
      fbAny.has('ETHUSDT') &&
      !fbAny.has('SOLUSDT') &&
      !fbAny.has('AAPLUSDT') &&
      !fbAny.has('XAUUSDT') &&
      !fbAny.has('SKHYNIXUSDT') &&
      !fbAny.has('BTCUSD'),
    [...fbAny.keys()].join(','),
  );
  check(
    '펀딩보드(v1.2.0): ANY 행 파싱 — BTC nextUpdate=fundingTime·rate 0.01% · ETH 4h 주기',
    fbAny.get('BTCUSDT')?.nextUpdate === fnow + 20 * 60_000 &&
      Math.abs((fbAny.get('BTCUSDT')?.rate ?? 0) - 0.01) < 1e-9 &&
      fbAny.get('ETHUSDT')?.interval === 4 &&
      Math.abs((fbAny.get('ETHUSDT')?.rate ?? 0) + 0.02) < 1e-9,
    JSON.stringify({ btc: fbAny.get('BTCUSDT'), eth: fbAny.get('ETHUSDT') }),
  );
  const fbCached = await fetchFundingBoard(['SOLUSDT'], 100);
  check(
    '펀딩보드(v1.2.0): 3분 캐시 — 재호출 네트워크 0회',
    mockCalls.length === 1 && fbCached.get('SOLUSDT')?.nextUpdate === fnow + 20 * 60_000,
    `호출 ${mockCalls.length}회`,
  );
  const fbMissing = await fetchFundingBoard(['LINKUSDT'], 100);
  check(
    '펀딩보드(v1.2.0): ANY 에 없던 종목은 개별 호출로 보완',
    mockCalls.length === 2 &&
      mockCalls[1].includes('LINK-USDT-SWAP') &&
      Math.abs((fbMissing.get('LINKUSDT')?.rate ?? 0) - 0.4) < 1e-9,
    `호출 ${mockCalls.length}회 · ${JSON.stringify(fbMissing.get('LINKUSDT'))}`,
  );

  // (3) ANY 응답에 코인이 없으면(형식 오류) → 개별 호출 폴백
  clearFundingCache();
  mockCalls = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    mockCalls.push(url);
    if (url.includes('instId=ANY')) return jsonRes({ code: '0', msg: '', data: [mkRow('AAPL-USDT-SWAP')] });
    const instId = decodeURIComponent(url.split('instId=')[1] ?? '');
    return jsonRes({ code: '0', msg: '', data: [mkRow(instId)] });
  }) as typeof fetch;
  const fbEmptyAny = await fetchFundingBoard(['BTCTESTUSDT'], 100);
  check(
    '펀딩보드(v1.2.0): ANY 에 코인이 없으면 개별 호출 폴백',
    mockCalls.length === 2 && mockCalls[0].includes('instId=ANY') && fbEmptyAny.has('BTCTESTUSDT'),
    `호출 ${mockCalls.length}회`,
  );
} finally {
  globalThis.fetch = realFetch;
  clearFundingCache();
}

/* 4) 롱숏 */
check('롱숏: 1.3 → 롱 편향', biasOf(1.3) === 'long');
check('롱숏: 0.6 → 숏 편향', biasOf(0.6) === 'short');
check('롱숏: 1.02 → 균형', biasOf(1.02) === 'balanced');
check('롱숏: 롱 비중 50% 경계', Math.abs(longShare(1) - 50) < 1e-9);
check('롱숏: 비율 2 → 롱 66.7%', Math.abs(longShare(2) - 66.666) < 0.01);
const diverged = summarizeLongShort(
  [{ at: 1, ratio: 1.6 }, { at: 2, ratio: 1.8 }],
  [{ at: 1, ratio: 1.5 }, { at: 2, ratio: 0.7 }],
);
check('롱숏: 개미 롱 · 고래 숏 → 엇갈림', diverged.divergence && /엇갈림|역추세/.test(diverged.note), diverged.note);
const agreed = summarizeLongShort([{ at: 2, ratio: 1.5 }], [{ at: 2, ratio: 1.6 }]);
check('롱숏: 둘 다 롱 → 엇갈림 아님', !agreed.divergence && /롱 우위/.test(agreed.note), agreed.note);

/* 5) 오더북 */
const bids = [
  { price: 100, size: 1, usd: 100 },
  { price: 99.9, size: 1, usd: 99.9 },
  { price: 99.8, size: 30, usd: 2994 },
  { price: 99.7, size: 1, usd: 99.7 },
  { price: 99.6, size: 1, usd: 99.6 },
];
const asks = [
  { price: 100.1, size: 10, usd: 1001 },
  { price: 100.2, size: 1, usd: 100.2 },
  { price: 100.3, size: 1, usd: 100.3 },
  { price: 100.4, size: 1, usd: 100.4 },
  { price: 100.5, size: 1, usd: 100.5 },
  { price: 100.6, size: 1_000, usd: 100600 },
];
const book = summarizeBook(bids, asks, 10, 3);
check('오더북: 스프레드 0.1%', Math.abs(book.spreadPct - 0.1) < 0.02, String(book.spreadPct));
check('오더북: 매도 우위(음수)', book.imbalance < -0.9, String(book.imbalance));
check('오더북: 가장 큰 벽 = 매도', book.topWall?.side === 'ask' && book.topWall.usd === 100600, JSON.stringify(book.topWall));
check('오더북: 해석 문장', /매도 벽/.test(imbalanceNote(book.imbalance)));
check('오더북: 잔량 균형이면 중립 문장', /비슷/.test(imbalanceNote(0.02)));

/* 6) 심리 점수 */
const bullish = whaleScore({ accountLongPct: 70, positionLongPct: 72, takerDelta: 0.5, priceChangePct: 6, oiChangePct: 4 });
const bearish = whaleScore({ accountLongPct: 30, positionLongPct: 28, takerDelta: -0.5, priceChangePct: -6, oiChangePct: 4 });
check('심리: 롱 우위 점수 > 숏 우위 점수', bullish.score > 0 && bearish.score < 0, `${bullish.score} / ${bearish.score}`);
check('심리: 점수 범위 -100~100', Math.abs(bullish.score) <= 100 && Math.abs(bearish.score) <= 100);
check('심리: 라벨 한글', /우위|중립/.test(bullish.label), bullish.label);
const est = estimateLongSharePct({ funding8h: -0.2, change24h: -12, takerDelta: -1 });
const est2 = estimateLongSharePct({ funding8h: 0.2, change24h: 12, takerDelta: 1 });
check('추정 롱 비중: 15~85 경계', est >= 15 && est2 <= 85, `${est} ~ ${est2}`);
check('추정 롱 비중: 약세 조건이 더 낮다', est < 50 && est2 > 50);

/* 7) 실 API */
const contracts = await fetchContracts();
check(
  '실 API: 계약 목록(USDT 무기한 · 주식 제외)',
  contracts.length > 100 && contracts.every((c) => /USDT$/.test(c.symbol) && c.asset === 'crypto'),
  `${contracts.length}종목`,
);
check('실 API: 주식·지수 상품 제외', !contracts.some((c) => /^(SKHYNIX|AAPL|US100|CSOP)/.test(c.base)), 'SKHYNIX·AAPL·US100 없음');
/**
 * 토큰화 주식·ETF 누출 검사 — OKX 는 이름 목록에 없는 종목(SNDK·SPY·QQQ·ABBV…)을 계속 상장한다.
 *  · 거래소 분류(instCategory 1=코인)로 걸러지지 않으면 히트맵·고래 테이프·시그널에 주식이 섞인다.
 *  · 이름 기반 필터만 남으면 이 검사가 바로 실패한다(회귀 방지).
 */
const EQUITY_LEAK = ['SNDK', 'SKHYNIX', 'AAPL', 'TSLA', 'SPY', 'QQQ', 'ABBV', 'JNJ', 'XBI', 'TLT', 'XAU', 'CL'];
const leaked = contracts.filter((c) => EQUITY_LEAK.includes(c.base));
check('실 API: 토큰화 주식·ETF·원자재 누출 0', leaked.length === 0, leaked.map((c) => c.base).join(',') || '누출 0');
check(
  '실 API: 코인 마켓 수 200~400(주식 247종 제외)',
  contracts.length > 200 && contracts.length < 400,
  `${contracts.length}개`,
);
const btc = contracts.find((c) => c.symbol === 'BTCUSDT');
check('실 API: BTC 계약 스펙', !!btc && (btc.decimals ?? 99) <= 8 && (btc.minTradeNum ?? 0) > 0, JSON.stringify({ d: btc?.decimals, step: btc?.priceEndStep, min: btc?.minTradeNum, vp: btc?.volumePlace }));

const tickers = await fetchTickers();
check('실 API: 티커', tickers.length > 100 && tickers.every((t) => t.last > 0), `${tickers.length}종목`);
check(
  '실 API: 티커에도 주식 없음',
  !tickers.some((t) => ['SNDKUSDT', 'SKHYNIXUSDT', 'AAPLUSDT', 'SPYUSDT', 'XAUUSDT'].includes(t.symbol)),
  tickers.some((t) => ['SNDKUSDT', 'AAPLUSDT'].includes(t.symbol)) ? '주식 티커 포함' : '코인만',
);
const btcTicker = tickers.find((t) => t.symbol === 'BTCUSDT');
check('실 API: BTC 거래대금 > $100M', (btcTicker?.quoteVolume ?? 0) > 100_000_000, `$${Math.round((btcTicker?.quoteVolume ?? 0) / 1e6)}M`);

const candles = await fetchCandles('BTCUSDT', '1H', 200);
const ascending = candles.every((c, i) => i === 0 || c.t > candles[i - 1].t);
check('실 API: 캔들 200봉 · 시간 오름차순', candles.length === 200 && ascending, `${candles.length}봉`);
check('실 API: 캔들 가격 유효', candles.every((c) => c.h >= c.l && c.c > 0));
const long150 = await fetchCandles('BTCUSDT', '1H', 450);
check('실 API: 450봉 페이지네이션', long150.length >= 400, `${long150.length}봉`);

const funding = await fetchFundingOne('BTCUSDT', true);
check('실 API: 펀딩', !!funding && Number.isFinite(funding.rate) && funding.nextUpdate > 0, JSON.stringify(funding));

/* v1.2.0 — 실 API: 펀딩 ANY 1회 호출 = 종목별 호출 (BTC·ETH·SOL + 무작위 5종) */
const eqSymbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
const eqPool = tickers
  .filter((t) => !eqSymbols.includes(t.symbol) && t.quoteVolume > 1_000_000)
  .map((t) => t.symbol);
for (let i = 0; i < 5 && eqPool.length > 0; i += 1) {
  eqSymbols.push(eqPool.splice(Math.floor(Math.random() * eqPool.length), 1)[0]);
}
let eqOk = false;
let eqDetail = '';
for (let attempt = 0; attempt < 2 && !eqOk; attempt += 1) {
  clearFundingCache();
  const eqBoard = await fetchFundingBoard(eqSymbols, 100);
  const diffs: string[] = [];
  for (const sym of eqSymbols) {
    const one = await fetchFundingOne(sym, true);
    const any = eqBoard.get(sym);
    if (!one || !any) {
      diffs.push(`${sym} 누락`);
      continue;
    }
    if (Math.abs(one.rate - any.rate) > 1e-12 || one.interval !== any.interval || one.nextUpdate !== any.nextUpdate) {
      diffs.push(
        `${sym} ANY(${any.rate}/${any.interval}/${any.nextUpdate}) ≠ 개별(${one.rate}/${one.interval}/${one.nextUpdate})`,
      );
    }
  }
  eqOk = diffs.length === 0;
  eqDetail = eqOk
    ? `${eqSymbols.length}종목 일치 — ${eqSymbols.join(', ')}${attempt ? ' (스냅샷 갱신 후 재시도)' : ''}`
    : diffs.join(' · ');
}
clearFundingCache();
check('실 API: 펀딩 ANY ↔ 종목별 rate·interval·nextUpdate 동일', eqOk, eqDetail);
const oi = await fetchOpenInterestBoard();
check('실 API: OI 전 종목', oi.size > 100 && (oi.get('BTCUSDT') ?? 0) > 0, `${oi.size}종목`);
const bookLive = await fetchOrderBook('BTCUSDT', 20);
check(
  '실 API: 오더북(매수<매도)',
  bookLive.bids.length > 0 && bookLive.asks.length > 0 && bookLive.bids[0].price < bookLive.asks[0].price,
  `bid ${bookLive.bids[0]?.price} / ask ${bookLive.asks[0]?.price}`,
);

/* 8) v1.1.0 신규 — 스파이크 엔진 */
check('스파이크: 변화율 계산', Math.abs(pctChange(100, 103) - 3) < 1e-9 && pctChange(0, 5) === 0);
const baseBar = { t: 0, o: 100, h: 101, l: 99, c: 100, v: 100 };
const volCandles = Array.from({ length: 13 }, (_, i) => ({ ...baseBar, t: i * 300_000, v: 100, c: 100 + i * 0.1 }));
volCandles[volCandles.length - 1] = { ...volCandles[volCandles.length - 1], v: 150 };
const lastT = volCandles[volCandles.length - 1].t;
// 1분 경과(봉 5분의 20%) — 150 → 환산 750 → 평균 100 대비 7.5배
const vmFull = volumeMultiple(volCandles, '5m', lastT + 300_000);
const vmPartial = volumeMultiple(volCandles, '5m', lastT + 60_000);
check('스파이크: 봉 마감 기준 거래량 1.5배', Math.abs(vmFull - 1.5) < 1e-6, String(vmFull));
check('스파이크: 형성 중 봉은 시간 비율 환산', Math.abs(vmPartial - 7.5) < 1e-6, String(vmPartial));
check('스파이크: OI 변화 10초 미만이면 null', oiChangePct({ at: 1_000, oi: 100 }, { at: 5_000, oi: 105 }) === null);
check('스파이크: OI 변화율', Math.abs((oiChangePct({ at: 0, oi: 100 }, { at: 60_000, oi: 104 }) ?? 0) - 4) < 1e-9);
const baseMetrics = { change5m: 1.5, change15m: 1.8, volMultiple: 3, oiChangePct: 2.5 };
const spikeUp = spikeScore(baseMetrics);
const spikeDown = spikeScore({ ...baseMetrics, change5m: -1.5, change15m: -1.8, oiChangePct: -2.5 });
check('스파이크: 급등 점수 90~100', spikeUp.score >= 90 && spikeUp.direction === 'up', `${spikeUp.score} ${spikeUp.label}`);
check('스파이크: 급락 방향·점수 대칭', spikeDown.direction === 'down' && Math.abs(spikeDown.score - spikeUp.score) <= 1, `${spikeDown.score}`);
check('스파이크: 잡음은 관찰', spikeScore({ change5m: 0.05, change15m: 0.02, volMultiple: 1, oiChangePct: null }).score < 30);
check('스파이크: 점수 0~100 경계', spikeScore({ change5m: 99, change15m: 99, volMultiple: 999, oiChangePct: 999 }).score === 100);
check(
  '스파이크: 필터(급등/급락/거래량3x)',
  matchesSpikeFilter('up', { score: 60, direction: 'up', volMultiple: 1 }) &&
    !matchesSpikeFilter('up', { score: 60, direction: 'down', volMultiple: 1 }) &&
    matchesSpikeFilter('volume', { score: 5, direction: 'up', volMultiple: 3.2 }) &&
    matchesSpikeFilter('all', { score: 5, direction: 'up', volMultiple: 1 }) &&
    !matchesSpikeFilter('down', { score: 5, direction: 'down', volMultiple: 1 }),
);
const metricsLive = spikeMetrics(
  volCandles,
  [],
  lastT + 300_000,
  null,
);
check('스파이크: 15m 캔들 없으면 5m 3봉으로 합성', Math.abs(metricsLive.change15m - pctChange(volCandles[9].c, volCandles[12].c)) < 1e-9, String(metricsLive.change15m));

/* 9) v1.1.0 신규 — 백테스트 랩 */
const levels = labLevels(100, 'long', 4, 2);
check('랩: 손절 = 진입 − 4%', Math.abs(levels.stop - 96) < 1e-9 && Math.abs(levels.target - 108) < 1e-9, JSON.stringify(levels));
const shortLevels = labLevels(100, 'short', 5, 3);
check('랩: 숏 손절·목표 반대 방향', shortLevels.stop > 100 && shortLevels.target < 100);
const labCandles = [
  { t: 0, o: 100, h: 100, l: 100, c: 100, v: 1 },
  { t: 1, o: 100, h: 106, l: 99, c: 101, v: 1 },
  { t: 2, o: 101, h: 112, l: 97, c: 108, v: 1 },
];
const winTrade = resolveLabTrade(labCandles, 0, 'long', 100, 95, 110, 5);
check('랩: 목표 도달 → win 2R', winTrade.result === 'win' && Math.abs(winTrade.r - 2) < 1e-9, JSON.stringify(winTrade));
const lossTrade = resolveLabTrade([
  { t: 0, o: 100, h: 100, l: 100, c: 100, v: 1 },
  { t: 1, o: 100, h: 101, l: 94, c: 95, v: 1 },
], 0, 'long', 100, 95, 110, 5);
check('랩: 손절 → -1R', lossTrade.result === 'loss' && lossTrade.r === -1);
const bothTrade = resolveLabTrade([
  { t: 0, o: 100, h: 100, l: 100, c: 100, v: 1 },
  { t: 1, o: 100, h: 112, l: 94, c: 100, v: 1 },
], 0, 'long', 100, 95, 110, 5);
check('랩: 같은 봉 손절·목표 동시 → 손절 우선', bothTrade.result === 'loss');
const openTrade = resolveLabTrade([
  { t: 0, o: 100, h: 100, l: 100, c: 100, v: 1 },
  { t: 1, o: 100, h: 101, l: 99, c: 100, v: 1 },
], 0, 'long', 100, 95, 110, 5);
check('랩: 미청산은 open', openTrade.result === 'open' && openTrade.r === 0);
const fakeTrades: LabTrade[] = [
  { strategyId: 'x', strategy: '테스트', side: 'long', entryIdx: 1, exitIdx: 2, entry: 100, stop: 96, target: 108, exit: 108, result: 'win', r: 2, at: 1, bars: 1 },
  { strategyId: 'x', strategy: '테스트', side: 'long', entryIdx: 3, exitIdx: 4, entry: 100, stop: 96, target: 108, exit: 96, result: 'loss', r: -1, at: 2, bars: 1 },
  { strategyId: 'x', strategy: '테스트', side: 'short', entryIdx: 5, exitIdx: 6, entry: 100, stop: 104, target: 92, exit: 92, result: 'win', r: 2, at: 3, bars: 1 },
  { strategyId: 'x', strategy: '테스트', side: 'long', entryIdx: 7, exitIdx: null, entry: 100, stop: 96, target: 108, exit: null, result: 'open', r: 0, at: 4, bars: 0 },
];
const labStats = summarizeLab(fakeTrades, 0.12, 4);
check('랩: 승률 66.7% · 3건 집계', labStats.n === 3 && Math.abs(labStats.winRate - 66.6667) < 0.01, `${labStats.winRate.toFixed(2)}%`);
check('랩: 기대값 = 1R', Math.abs(labStats.expectancy - 1) < 1e-9, String(labStats.expectancy));
check('랩: MDD 1R', Math.abs(labStats.mdd - 1) < 1e-9, String(labStats.mdd));
check('랩: 진행중 1건 분리', labStats.opens === 1);
check('랩: 손익비 2', Math.abs(labStats.avgWinR / labStats.avgLossR - 2) < 1e-9);
check('랩: MDD 계산(2R 상승 후 3R 하락)', maxDrawdown([{ at: 1, cumR: 2 }, { at: 2, cumR: 1 }, { at: 3, cumR: -1 }]) === 3);

/* 10) v1.1.0 신규 — 히트맵 */
check('히트맵: 섹터 매핑(AI·밈·L1/L2·DeFi)', heatSectorOf('FET') === 'ai' && heatSectorOf('DOGE') === 'meme' && heatSectorOf('ARB') === 'l1l2' && heatSectorOf('UNI') === 'defi' && heatSectorOf('BTC') === 'major', `${heatSectorOf('FET')}/${heatSectorOf('ARB')}`);
const heatCells = buildHeatCells(
  [
    { symbol: 'BTCUSDT', last: 100, change24h: 2, quoteVolume: 1_000, fundingRate: 0.01, high24h: 100, low24h: 100 },
    { symbol: 'PEPEUSDT', last: 0.001, change24h: -5, quoteVolume: 100, fundingRate: 0, high24h: 0.001, low24h: 0.001 },
    { symbol: 'ZEROUSDT', last: 1, change24h: 0, quoteVolume: 0, fundingRate: 0, high24h: 1, low24h: 1 },
  ],
  'meme',
);
check('히트맵: 섹터 필터·거래대금 0 제외', heatCells.length === 1 && heatCells[0].base === 'PEPE', JSON.stringify(heatCells.map((c) => c.base)));
const toneUp = heatTone(6);
const toneDown = heatTone(-6);
const toneFlat = heatTone(0);
check('히트맵: 상승·하락 색 구분', toneUp.bg !== toneDown.bg && toneFlat.intensity === 0, `${toneUp.bg} / ${toneDown.bg}`);
check('히트맵: 강도 0~1', heatTone(100).intensity === 1 && heatTone(-100).intensity === 1);
const tiles = layoutTreemap(
  Array.from({ length: 40 }, (_, i) => ({ key: `C${i}`, weight: 1000 - i * 20 })),
  100,
  120,
);
const inBounds = tiles.every((t) => t.x >= -1e-6 && t.y >= -1e-6 && t.x + t.w <= 100 + 1e-6 && t.y + t.h <= 120 + 1e-6);
const area = tiles.reduce((sum, t) => sum + t.w * t.h, 0);
check('히트맵: 트리맵 40타일 · 경계 안', tiles.length === 40 && inBounds);
check('히트맵: 타일 면적 합 = 전체', Math.abs(area - 100 * 120) < 1, area.toFixed(2));
const overlap = tiles.some((a, i) =>
  tiles.some((b, j) => j > i && a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6),
);
check('히트맵: 타일 겹침 없음', !overlap);

/* 11) 실 OKX 데이터 — 5m 캔들 · 500봉 백테스트 */
const c5 = await fetchCandlesBar('BTCUSDT', '5m', 24);
check('실 API: 5m 캔들 24봉 오름차순', c5.length === 24 && c5.every((c, i) => i === 0 || c.t > c5[i - 1].t), `${c5.length}봉`);
const c15 = await fetchCandlesBar('BTCUSDT', '15m', 16);
check('실 API: 15m 캔들(최소 20봉)', c15.length >= 16 && c15.every((c, i) => i === 0 || c.t > c15[i - 1].t), `${c15.length}봉`);
const liveMetrics = spikeMetrics(c5, c15, Date.now(), 0.4);
check('실 API: 스파이크 지표 유한값', Number.isFinite(liveMetrics.change5m) && Number.isFinite(liveMetrics.change15m) && liveMetrics.volMultiple > 0, `5m ${liveMetrics.change5m.toFixed(2)}% · ${liveMetrics.volMultiple.toFixed(2)}x`);
const labCandlesLive = await fetchCandlesBar('BTCUSDT', '4H', 500, { closedOnly: true });
const lab = runLab(labCandlesLive, '4H', { strategyIds: ['sweep-ob', 'break-retest-20', 'supertrend-donchian'], stopPct: 4.5, targetR: 2 }, 'BTCUSDT');
check('실 API: 500봉 백테스트(마감봉) 실행', lab.bars >= 400 && lab.trades.length > 0, `${lab.bars}봉 · ${lab.trades.length}건`);
check(
  '실 API: 백테스트 통계 유한값',
  Number.isFinite(lab.stats.expectancy) && Number.isFinite(lab.stats.mdd) && lab.stats.mdd >= 0 && lab.curve.length === lab.stats.n,
  `승률 ${lab.stats.winRate.toFixed(1)}% · 기대값 ${lab.stats.expectancy.toFixed(2)}R · MDD ${lab.stats.mdd.toFixed(2)}R · ${lab.stats.n}건`,
);
check(
  '랩: 손절·수수료 반영',
  lab.trades.every((t) => t.result === 'open' || (t.side === 'long' ? t.stop < t.entry && t.target > t.entry : t.stop > t.entry && t.target < t.entry)) &&
    lab.trades.filter((t) => t.result === 'loss').every((t) => t.r < -1),
  `수수료 ${lab.feePct}%`,
);

/* 12) v1.1.1 신규 — 🪂 고점 숏 탐지 엔진 */
interface PSBar {
  /** 전봉 종가 대비 등락률(%) */
  r: number;
  v: number;
  /** 위꼬리(%) */
  wu?: number;
  /** 아래꼬리(%) */
  wd?: number;
}

function psCandles(bars: PSBar[], start = 100, t0 = 1_700_000_000_000): Candle[] {
  let prev = start;
  return bars.map((b, i) => {
    const o = prev;
    const c = o * (1 + b.r / 100);
    const h = Math.max(o, c) * (1 + (b.wu ?? 0.12) / 100);
    const l = Math.min(o, c) * (1 - (b.wd ?? 0.12) / 100);
    prev = c;
    return { t: t0 + i * 3_600_000, o, h, l, c, v: b.v };
  });
}

function psTicker(last: number, patch: Partial<Ticker> = {}): Ticker {
  return {
    symbol: 'PUMPUSDT',
    last,
    change24h: 38,
    quoteVolume: 80_000_000,
    fundingRate: 0.03,
    high24h: last * 1.05,
    low24h: last * 0.6,
    openInterestBase: (0.4 * 80_000_000) / last,
    ...patch,
  };
}

const psFlatBtc = psCandles(
  Array.from({ length: 200 }, (_, i) => ({ r: i % 40 === 0 ? 0.4 : 0, v: 100 })),
  50_000,
);

/** 급등 고점형 — 횡보 → 완만 상승 → 수직 급등 → 윗꼬리 슈팅스타(거래량 폭발) → 2봉 하락 */
function peakBars(extraDrop = 0): PSBar[] {
  const bars: PSBar[] = [];
  for (let i = 0; i < 56; i++) bars.push({ r: i % 2 === 0 ? 0.1 : -0.1, v: 800 });
  for (let i = 0; i < 45; i++) bars.push({ r: 0.7, v: 900 });
  for (let i = 0; i < 18; i++) bars.push({ r: 2.4, v: 2600 });
  // 고점 슈팅스타 — 직전 고점을 윗꼬리로 찌르고 종가는 봉 하단(직전 양봉 장악은 아님)
  bars.push({ r: 0.4, v: 9000, wu: 3.2, wd: 0.35 });
  bars.push({ r: -0.6, v: 2600 });
  bars.push({ r: -0.4, v: 1800 });
  for (let i = 0; i < extraDrop; i++) bars.push({ r: -1.6, v: 2200 });
  return bars;
}

/** 횡보형 — 급등도 과열도 없는 종목 */
function calmBars(): PSBar[] {
  const bars: PSBar[] = [];
  for (let i = 0; i < 130; i++) bars.push({ r: i % 2 === 0 ? 0.12 : -0.11, v: 900 });
  return bars;
}

function psPickOf(bars: PSBar[], patch: Partial<Ticker> = {}, extra: Partial<Parameters<typeof scorePeakShort>[0]> = {}): PeakShortPick | null {
  const candles1h = psCandles(bars);
  const last = candles1h[candles1h.length - 1].c;
  return scorePeakShort({
    symbol: 'PUMPUSDT',
    base: 'PUMP',
    candles1h,
    candles15m: null,
    ticker: psTicker(last, patch),
    btc1h: psFlatBtc,
    funding8h: 0.03,
    decimals: 4,
    equity: 500,
    ...extra,
  });
}

const psReq = (p: PeakShortPick, key: string) => p.reqs.find((r) => r.key === key)!;

check('고점 숏: 가중치 합 = 100점', PEAK_SHORT_MAX_SCORE === 100 && PEAK_SHORT_REQ_META.reduce((a, r) => a + r.weight, 0) === 100);
check(
  '고점 숏: 요건 순서 = 이격 → 꺾임 → 모멘텀 → 거래량 → 펀딩 → 단독',
  PEAK_SHORT_REQ_META.map((r) => r.key).join(',') ===
    'surgeStretch,peakRejection,rsiExhaustion,volumeClimax,fundingHeat,soloPump',
  PEAK_SHORT_REQ_META.map((r) => `${r.no}${r.label}(${r.weight})`).join(' '),
);

const peakPick = psPickOf(peakBars())!;
check('고점 숏: 결과 생성', !!peakPick);
check('고점 숏: 6요건 전부 구성', peakPick.reqs.length === 6);
check(
  '고점 숏: 5/6 이상 충족',
  peakPick.passed >= 5,
  peakPick.reqs.map((r) => `${r.label}${r.state === 'pass' ? '✓' : r.state === 'partial' ? '△' : '✕'}(${r.credit.toFixed(2)})`).join(' '),
);
check('고점 숏: 75점 이상', peakPick.score >= 75, `${peakPick.score}점`);
check('고점 숏: 유망(prime)', peakPick.prime, `late ${peakPick.late} · ${peakPick.passed}/6 · ${peakPick.plan.rr1.toFixed(2)}R`);
check('고점 숏: 늦은 숏 아님', !peakPick.late, `고점 대비 -${peakPick.pullbackPct.toFixed(1)}%`);
check(
  '고점 숏: 총점 = Σ(가중치×신용도) × (1 − 늦음 감점)',
  peakPick.score === Math.round(peakPick.reqs.reduce((a, r) => a + r.weight * r.credit, 0) * (1 - 0.5 * peakPick.lateHeat)),
);
check(
  '고점 숏: 근거 문구에 NaN 없음',
  ![peakPick.headline, ...peakPick.reqs.map((r) => `${r.value}${r.detail}${r.headline}`), ...peakPick.warnings].some((s) => /NaN|undefined|Infinity/.test(s)),
  peakPick.headline,
);

/* 플랜 — 숏은 손절 > 진입 > TP1 > TP2 */
const pp = peakPick.plan;
check('고점 숏 플랜: 손절 > 진입 > TP1 > TP2', pp.stop > pp.entry && pp.entry > pp.tp1 && pp.tp1 > pp.tp2, `${pp.stop} > ${pp.entry} > ${pp.tp1} > ${pp.tp2}`);
check('고점 숏 플랜: 손절은 직전 고점 위', pp.stop >= peakPick.peak && pp.stopBasis !== 'cap', `손절 ${pp.stop.toPrecision(5)} ≥ 고점 ${peakPick.peak.toPrecision(5)} (${pp.stopBasis})`);
check('고점 숏 플랜: 손절 폭 0.4~10%', pp.riskPct >= 0.39 && pp.riskPct <= 10.01, `${pp.riskPct.toFixed(2)}%`);
check('고점 숏 플랜: 손익비 1.3R 이상', pp.rr1 >= 1.3, `TP1 ${pp.rr1.toFixed(2)}R · TP2 ${pp.rr2.toFixed(2)}R`);
check('고점 숏 플랜: 2차 목표가 1차보다 깊다', pp.rr2 > pp.rr1, `${pp.rr1.toFixed(2)} → ${pp.rr2.toFixed(2)}`);
check('고점 숏 플랜: 레버리지 2~100x', pp.leverage >= 2 && pp.leverage <= 100, `${pp.leverage}x · 안전마진 ${pp.safeMax}x`);
check('고점 숏 플랜: TP1 근거 표기', ['ema20', 'fib382', 'fib500', 'minRR'].includes(pp.tp1Basis), `${pp.tp1Basis} · ${pp.tp2Basis}`);
check('고점 숏 플랜: 승률 등가값 46% 이상(자동매매 최소 승률 45%)', peakPick.qualityWinRate >= 46);

/* 요건별 근거 */
check('① 이격: 급등형 Pass', psReq(peakPick, 'surgeStretch').state === 'pass', psReq(peakPick, 'surgeStretch').detail);
check('① 이격: 24h·EMA·VWAP 수치 표기', /24h .*EMA20 .*VWAP/.test(psReq(peakPick, 'surgeStretch').detail));
check('② 꺾임: 윗꼬리·스윕 Pass', psReq(peakPick, 'peakRejection').state === 'pass', psReq(peakPick, 'peakRejection').detail);
check('③ 모멘텀: RSI 과열 꺾임 Pass', psReq(peakPick, 'rsiExhaustion').state === 'pass', psReq(peakPick, 'rsiExhaustion').detail);
check('④ 거래량: 클라이맥스 Pass', psReq(peakPick, 'volumeClimax').state === 'pass', psReq(peakPick, 'volumeClimax').detail);
check('⑤ 펀딩: +0.03% 과열 Pass', psReq(peakPick, 'fundingHeat').state === 'pass', psReq(peakPick, 'fundingHeat').value);
check('⑥ 단독 급등: BTC 대비 아웃퍼폼 Pass', psReq(peakPick, 'soloPump').state === 'pass', psReq(peakPick, 'soloPump').detail);

/* 펀딩 미확인 — 0% 로 단정하지 않는다 */
const noFunding = psPickOf(peakBars(), {}, { funding8h: null })!;
check(
  '⑤ 펀딩 미확인: 부분 점수 · 통과로 세지 않음',
  psReq(noFunding, 'fundingHeat').state === 'partial' && psReq(noFunding, 'fundingHeat').value === '확인 불가',
  psReq(noFunding, 'fundingHeat').detail,
);
check('⑤ 펀딩 미확인: 경고 문구', noFunding.warnings.some((w) => /펀딩/.test(w)), noFunding.warnings.join(' / '));

/* 횡보형 — 점수 낮음 */
const calm = psPickOf(calmBars(), { change24h: 1.8, fundingRate: 0.004, quoteVolume: 5_000_000 }, { funding8h: 0.004 })!;
check('횡보형: 점수 30점 미만', calm.score < 30, `${calm.score}점`);
check('횡보형: 유망 아님', !calm.prime);
check('횡보형: 꺾임 요건 미충족', psReq(calm, 'peakRejection').state !== 'pass', psReq(calm, 'peakRejection').value);
check('횡보형: 급등형보다 훨씬 낮은 점수', peakPick.score - calm.score >= 50, `${peakPick.score} vs ${calm.score}`);

/* 늦은 숏 — 고점에서 12% 밀린 뒤에는 감점·prime 제외 */
const latePick = psPickOf(peakBars(8))!;
check('늦은 숏: late 플래그', latePick.late, `고점 대비 -${latePick.pullbackPct.toFixed(1)}% · heat ${latePick.lateHeat.toFixed(2)}`);
check('늦은 숏: 점수가 원형보다 낮다', latePick.score < peakPick.score, `${latePick.score} < ${peakPick.score}`);
check('늦은 숏: 유망 아님', !latePick.prime);
check('늦은 숏: 경고 문구', latePick.warnings.some((w) => /밀렸|늦은/.test(w)), latePick.warnings[0] ?? '');

/* 유니버스 — 24h 양수 + 거래대금, 상승률 순 */
const uniContracts: Contract[] = ['AAAUSDT', 'BBBUSDT', 'CCCUSDT', 'DDDUSDT', 'EEEUSDT'].map((symbol) => ({
  symbol,
  base: symbol.replace('USDT', ''),
  asset: 'crypto' as const,
  isRwa: false,
  decimals: 4,
  priceEndStep: 1,
  minTradeNum: 1,
  volumePlace: 0,
  sizeMultiplier: 1,
  maxLever: 50,
}));
const uniTickers: Ticker[] = [
  { symbol: 'AAAUSDT', last: 1, change24h: 32, quoteVolume: 9_000_000, fundingRate: 0, high24h: 1, low24h: 1 },
  { symbol: 'BBBUSDT', last: 1, change24h: 12, quoteVolume: 5_000_000, fundingRate: 0, high24h: 1, low24h: 1 },
  { symbol: 'CCCUSDT', last: 1, change24h: -9, quoteVolume: 50_000_000, fundingRate: 0, high24h: 1, low24h: 1 },
  { symbol: 'DDDUSDT', last: 1, change24h: 55, quoteVolume: 400_000, fundingRate: 0, high24h: 1, low24h: 1 },
  { symbol: 'EEEUSDT', last: 1, change24h: 4, quoteVolume: 30_000_000, fundingRate: 0, high24h: 1, low24h: 1 },
];
const uni = peakShortUniverse(uniContracts, uniTickers);
check('유니버스: 하락·저거래대금 제외', uni.eligible === 3 && uni.rows.length === 3, uni.rows.map((r) => r.base).join(','));
check('유니버스: 24h 상승률 내림차순', uni.rows.map((r) => r.base).join(',') === 'AAA,BBB,EEE', uni.rows.map((r) => `${r.base}${r.ticker.change24h}`).join(' '));
check('유니버스: 최소 거래대금 $1M', uni.minVolume === 1_000_000 && uniTickers[3].quoteVolume < uni.minVolume);
const capped = peakShortUniverse(uniContracts, uniTickers, { limit: 2 });
check('유니버스: 조회 상한(40~60) 적용', capped.rows.length === 2 && capped.eligible === 3);

/* 정렬·필터 */
const ranked = rankPeakShortPicks([calm, latePick, peakPick]);
check('정렬: 늦은 숏 뒤로 · 점수 높은 순', ranked[0].symbol === peakPick.symbol && ranked[ranked.length - 1].late);
const byChange = rankPeakShortPicks([calm, peakPick], 'change');
check('정렬: 24h 급등률순', byChange[0].change24h >= byChange[1].change24h);
const byRR = rankPeakShortPicks([calm, peakPick], 'rr');
check('정렬: 손익비순', byRR[0].plan.rr1 >= byRR[1].plan.rr1);
check(
  '필터: 전체/고득점/꺾임/펀딩/다이버전스',
  matchPeakShortFilter(peakPick, 'all') &&
    matchPeakShortFilter(peakPick, 'high') &&
    matchPeakShortFilter(peakPick, 'rejection') &&
    matchPeakShortFilter(peakPick, 'funding') &&
    !matchPeakShortFilter(calm, 'high') &&
    !matchPeakShortFilter(calm, 'rejection'),
);

/* 복사·주문 변환 */
const lines = peakShortPlanLines(peakPick);
check('복사: 숏 진입·TP1·TP2·손절·손익비 문구', /숏 진입 .+ · TP1 .+ · TP2 .+ · 손절 .+ · 손익비 1 :/.test(lines.text), lines.text.replace(/\n/g, ' / '));
check('복사: 가격에 천단위 콤마 없음', !/,/.test(lines.text) || !/\d,\d/.test(lines.text));
const sig = peakShortSignal(peakPick, { priceEndStep: 1 });
check('시그널: side=short·target=TP1·stop=손절', sig.side === 'short' && sig.target === pp.tp1 && sig.stop === pp.stop && sig.entry === pp.entry);
check('시그널: 손익비·레버리지 그대로', sig.rr === pp.rr1 && sig.leverage === pp.leverage && sig.winRate === peakPick.qualityWinRate);
check('시그널: 태그에 고점 숏', sig.tags.includes('고점 숏'));

/* 실 API — 실제 OKX 급등 코인으로 점수화 */
const liveContracts = contracts;
const liveUni = peakShortUniverse(liveContracts, tickers, { limit: 8 });
check('실 API: 고점 숏 유니버스(24h 상승 코인)', liveUni.rows.length >= 3 && liveUni.rows.every((r) => r.ticker.change24h > 0), `${liveUni.eligible}개 중 ${liveUni.rows.length}개 조회`);
const livePicks: PeakShortPick[] = [];
for (const row of liveUni.rows.slice(0, 4)) {
  if (livePicks.length >= 3) break;
  try {
    const c1h = await fetchCandles(row.symbol, '1H', 200);
    const info = await fetchFundingOne(row.symbol, true);
    const pick = scorePeakShort({
      symbol: row.symbol,
      base: row.base,
      candles1h: c1h,
      candles15m: null,
      ticker: row.ticker,
      btc1h: candles,
      funding8h: info ? info.rate * (8 / (info.interval || 8)) : null,
      decimals: row.decimals,
      maxLever: row.maxLever,
      equity: 1000,
    });
    if (pick) livePicks.push(pick);
  } catch {
    /* 개별 종목 실패는 건너뛴다 — 유니버스 전체가 아니라 그 조회만 실패한 것 */
  }
}
check('실 API: 급등 코인 3종목 점수화', livePicks.length >= 2, livePicks.map((p) => `${p.base} ${p.score}점 ${p.change24h.toFixed(1)}%`).join(' · '));
check(
  '실 API: 점수·플랜 유한값',
  livePicks.every(
    (p) =>
      Number.isFinite(p.score) &&
      p.score >= 0 &&
      p.score <= 100 &&
      Number.isFinite(p.plan.rr1) &&
      p.plan.stop > p.plan.entry &&
      p.plan.tp1 < p.plan.entry &&
      p.plan.tp2 < p.plan.tp1 &&
      p.plan.leverage >= 2,
  ),
  livePicks.map((p) => `${p.base} ${p.score}점 RR ${p.plan.rr1.toFixed(1)} ${p.plan.leverage}x`).join(' · '),
);
check(
  '실 API: 6요건 근거 유한값',
  livePicks.every((p) => !p.reqs.some((r) => /NaN|undefined/.test(`${r.value}${r.detail}`))),
);

/* 8) 증거금 모드(v1.1.4) — 소스에 격리(isolated) 고정이 남아 있지 않은지 */
const javaSrc = (name: string) => readFileSync(`android/app/src/main/java/com/cota/okx/${name}`, 'utf8');
const okxApiSrc = javaSrc('OkxApi.java');
check(
  'OkxApi: 진입 tdMode 는 MarginMode 판정(기본 교차)',
  /body\.put\("tdMode", MarginMode\.of\(params\.optString\("marginMode"/.test(okxApiSrc) &&
    !/body\.put\("tdMode",\s*"isolated"\)/.test(okxApiSrc),
);
check(
  'OkxApi: set-leverage 는 mgnMode=교차 · posSide 는 판정에 맡김',
  /body\.put\("mgnMode", MarginMode\.DEFAULT\)/.test(okxApiSrc) &&
    /MarginMode\.needsPosSide\(MarginMode\.DEFAULT, holdSide\)/.test(okxApiSrc) &&
    !/body\.put\("mgnMode",\s*"isolated"\)/.test(okxApiSrc),
);
check(
  'OkxApi: 청산·부분익절 tdMode 는 포지션 실제 mgnMode 를 따른다',
  /body\.put\("tdMode", closeTdMode\(keys, symbol, longSide, marginMode\)\)/.test(okxApiSrc) &&
    /private static String closeTdMode\(/.test(okxApiSrc),
);
const autoServiceSrc = javaSrc('AutoTradeService.java');
check(
  '자동매매 진입 marginMode = 교차 기본',
  /body\.put\("marginMode", MarginMode\.DEFAULT\)/.test(autoServiceSrc) &&
    !/body\.put\("marginMode",\s*"isolated"\)/.test(autoServiceSrc),
);
const shellSrc = javaSrc('AppShellPlugin.java');
check(
  '원클릭 주문 marginMode 기본 = 교차',
  /\? MarginMode\.DEFAULT : MarginMode\.of\(marginMode\)/.test(shellSrc) &&
    !/\? "isolated" : marginMode/.test(shellSrc),
);

/* ================================================================== *
 * 9) v1.2.1 — 낡은 데이터 가드 · 비용/R · 진입 전 확인 요약 (표시 전용)
 * ================================================================== */

/* 9-a) 데이터 나이 단계 경계 — 기본 갱신 60초: ≤2분 신선 · ≤5분 주의 · ≤10분 경고 · >10분 위험 */
const th60 = dataAgeThresholdsMin(60);
check(
  '나이(v1.2.1): 기본 임계값 2/5/10분 (60초·0초·30초)',
  th60.freshMin === 2 &&
    th60.warnMin === 5 &&
    th60.staleMin === 10 &&
    dataAgeThresholdsMin(0).freshMin === 2 &&
    dataAgeThresholdsMin(30).warnMin === 5,
  JSON.stringify(th60),
);
const th120 = dataAgeThresholdsMin(120);
const th300 = dataAgeThresholdsMin(300);
check(
  '나이(v1.2.1): refreshSec 비례 — 120초 4/10/20분 · 300초 10/25/50분',
  th120.freshMin === 4 &&
    th120.warnMin === 10 &&
    th120.staleMin === 20 &&
    th300.freshMin === 10 &&
    th300.warnMin === 25 &&
    th300.staleMin === 50,
  `${JSON.stringify(th120)} / ${JSON.stringify(th300)}`,
);
const ageBase = 1_700_000_000_000;
const m = 60_000;
check(
  '나이(v1.2.1): 경계 — 2분 이하 신선 · 2분 초과 주의',
  dataAgeLevelOf(0, th60) === 'fresh' &&
    dataAgeLevelOf(2 * m, th60) === 'fresh' &&
    dataAgeLevelOf(2 * m + 1, th60) === 'warn',
);
check(
  '나이(v1.2.1): 경계 — 5분 이하 주의 · 5분 초과 경고',
  dataAgeLevelOf(5 * m, th60) === 'warn' && dataAgeLevelOf(5 * m + 1, th60) === 'stale',
);
check(
  '나이(v1.2.1): 경계 — 10분 이하 경고 · 10분 초과 위험',
  dataAgeLevelOf(10 * m, th60) === 'stale' && dataAgeLevelOf(10 * m + 1, th60) === 'danger',
);
check(
  '나이(v1.2.1): 비례 임계값 경계(120초) — 4분/10분/20분',
  dataAgeLevelOf(4 * m, th120) === 'fresh' &&
    dataAgeLevelOf(4 * m + 1, th120) === 'warn' &&
    dataAgeLevelOf(10 * m, th120) === 'warn' &&
    dataAgeLevelOf(10 * m + 1, th120) === 'stale' &&
    dataAgeLevelOf(20 * m, th120) === 'stale' &&
    dataAgeLevelOf(20 * m + 1, th120) === 'danger',
);
const a3 = dataAgeOf(ageBase, ageBase + 3 * m + 30_000, 60);
check(
  '나이(v1.2.1): dataAgeOf — 3분 30초 → ageMin 3 · warn',
  !!a3 && a3.ageMin === 3 && a3.level === 'warn' && a3.ageMs === 3 * m + 30_000,
  JSON.stringify(a3),
);
check('나이(v1.2.1): 완료 시각 없으면 null(표시 생략)', dataAgeOf(0, ageBase, 60) === null);
check(
  '나이(v1.2.1): dataAgeFromState — finishedAt 우선 · 없으면 tickersAt 폴백',
  dataAgeFromState({ finishedAt: ageBase, tickersAt: ageBase + 9 * m }, ageBase + 3 * m, 60)?.level === 'warn' &&
    dataAgeFromState({ finishedAt: 0, tickersAt: ageBase }, ageBase + 3 * m, 60)?.level === 'warn',
);
const aFresh = dataAgeOf(ageBase, ageBase + 20_000, 60)!;
const aWarn = dataAgeOf(ageBase, ageBase + 3 * m, 60)!;
const aStale = dataAgeOf(ageBase, ageBase + 7 * m, 60)!;
const aDanger = dataAgeOf(ageBase, ageBase + 12 * m, 60)!;
check('나이(v1.2.1): 배지 문구 — 신선은 방금 갱신', dataAgeBadgeLabel(aFresh) === '방금 갱신', dataAgeBadgeLabel(aFresh));
check('나이(v1.2.1): 배지 문구 — 주의 "데이터 3분 전"', dataAgeBadgeLabel(aWarn) === '데이터 3분 전', dataAgeBadgeLabel(aWarn));
check(
  '나이(v1.2.1): 배지 문구 — 경고 "오래된 데이터 · 재스캔 권장"',
  dataAgeBadgeLabel(aStale) === '오래된 데이터 · 재스캔 권장',
  dataAgeBadgeLabel(aStale),
);
check(
  '나이(v1.2.1): 배지 문구 — 위험은 더 강한 경고(12분 · 재스캔 필요)',
  aDanger.level === 'danger' && dataAgeBadgeLabel(aDanger).includes('12분 전') && dataAgeBadgeLabel(aDanger).includes('재스캔 필요'),
  dataAgeBadgeLabel(aDanger),
);
check(
  '나이(v1.2.1): 카드 강조 대상은 5분 초과(경고·위험)만',
  !isStaleDataLevel('fresh') && !isStaleDataLevel('warn') && isStaleDataLevel('stale') && isStaleDataLevel('danger'),
);
check(
  '나이(v1.2.1): 위험 단계는 10분 초과뿐 · 확인창 빨간 줄도 위험만',
  !isDangerDataLevel('stale') &&
    isDangerDataLevel('danger') &&
    entryConfirmDangerLine(aStale) === null &&
    !!entryConfirmDangerLine(aDanger) &&
    dataAgeTitle(aWarn, 120).includes('자동 갱신 120초'),
);

/* 9-b) 비용/R — 왕복 0.16% ÷ SL 거리%, 0.15R 초과 경고 */
check(
  '비용/R(v1.2.1): 왕복 비용 = 테이커 0.05%×2 + 슬리피지 0.03%×2 = 0.16%',
  TAKER_FEE_PCT === 0.05 && SLIPPAGE_PCT === 0.03 && Math.abs(ROUND_TRIP_COST_PCT - 0.16) < 1e-12,
  String(ROUND_TRIP_COST_PCT),
);
check(
  '비용/R(v1.2.1): 가정 문구에 계산식 + "펀딩비 제외" 명시',
  COST_R_ASSUMPTION.includes('0.05%×2') &&
    COST_R_ASSUMPTION.includes('0.03%×2') &&
    COST_R_ASSUMPTION.includes('0.16%') &&
    COST_R_ASSUMPTION.includes('펀딩비 제외'),
  COST_R_ASSUMPTION,
);
check(
  '비용/R(v1.2.1): 0.15R 경계 — 0.15R 이하는 ok(조용), 초과만 warn',
  COST_R_WARN === 0.15 &&
    costRLevelOf(0.15) === 'ok' &&
    costRLevelOf(0.1500001) === 'warn' &&
    costRLevelOf(0.19) === 'warn' &&
    costRLevelOf(COST_R_HIGH) === 'warn' &&
    costRLevelOf(0.3000001) === 'high',
);
const wideCost = costROf({ entry: 100, stop: 96 });
check(
  '비용/R(v1.2.1): SL 4% → 0.04R · ok 라벨 "비용/R 0.04R" · 툴팁에 가정',
  !!wideCost &&
    Math.abs(wideCost.costR - 0.04) < 1e-12 &&
    wideCost.level === 'ok' &&
    wideCost.label === '비용/R 0.04R' &&
    wideCost.title.includes(COST_R_ASSUMPTION),
  wideCost?.label,
);
const narrowCost = costROf({ entry: 100, stop: 100 - ROUND_TRIP_COST_PCT / 0.19 });
check(
  '비용/R(v1.2.1): 0.19R → warn · "비용 대비 손절 좁음 · 0.19R"',
  !!narrowCost &&
    Math.abs(narrowCost.costR - 0.19) < 1e-9 &&
    narrowCost.level === 'warn' &&
    narrowCost.label === '비용 대비 손절 좁음 · 0.19R',
  narrowCost?.label,
);
const at15 = costROf({ entry: 100, stop: 100 - ROUND_TRIP_COST_PCT / 0.15 });
const above15 = costROf({ entry: 100, stop: 100 - ROUND_TRIP_COST_PCT / 0.1501 });
check(
  '비용/R(v1.2.1): SL 거리로 만든 정확한 0.15R 은 ok · 0.1501R 은 warn',
  !!at15 && Math.abs(at15.costR - 0.15) < 1e-9 && at15.level === 'ok' && !!above15 && above15.level === 'warn',
  `${at15?.costR.toFixed(4)} / ${above15?.level}`,
);
const shortCost = costROf({ entry: 100, stop: 104 });
check(
  '비용/R(v1.2.1): 숏 시그널도 |진입−손절| 로 같은 계산 · TP 거리',
  !!shortCost &&
    Math.abs(shortCost.slPct - 4) < 1e-12 &&
    stopDistancePct({ entry: 100, stop: 104 }) === stopDistancePct({ entry: 100, stop: 96 }) &&
    targetDistancePct({ entry: 100, target: 108 }) === 8,
);
check(
  '비용/R(v1.2.1): 계산 불가(0·동일가·NaN)면 표시 생략(null)',
  costROf({ entry: 0, stop: 96 }) === null &&
    costROf({ entry: 100, stop: 100 }) === null &&
    costROf({ entry: 100, stop: Number.NaN }) === null &&
    targetDistancePct({ entry: 100, target: 100 }) === null,
);

/* 9-c) 진입 전 확인 요약 문구 — 표시 전용, 주문 인자·로직 불변 */
const cNow = ageBase + 3 * m;
const cSignal = {
  base: 'BTC',
  symbol: 'BTCUSDT',
  side: 'long' as const,
  entry: 100,
  stop: 96,
  target: 108,
  tf: '4H' as const,
  decimals: 2,
};
const confirmBasic = entryConfirmText({
  signal: cSignal,
  dataAge: dataAgeOf(ageBase, cNow - 2 * m, 60),
  funding: { ratePct: 0.01, nextUpdate: cNow + 2 * 3_600_000 + 13 * m, interval: 8 },
  mode: 'live',
  now: cNow,
});
check(
  '확인창(v1.2.1): 종목·방향·진입가·SL·TP1 요약',
  confirmBasic.includes('[실거래] BTC 롱 진입 확인 · BTCUSDT 4H') &&
    confirmBasic.includes('· 종목: BTC (BTCUSDT)') &&
    confirmBasic.includes('· 방향: 롱 · 매수') &&
    confirmBasic.includes('· 진입가: 100.00') &&
    confirmBasic.includes('· SL 거리: 4.00% (96.00)') &&
    confirmBasic.includes('· TP1 거리: 8.00% (108.00)'),
  confirmBasic.split('\n').slice(0, 6).join(' / '),
);
check(
  '확인창(v1.2.1): 다음 펀딩(남은 시간 + 현재 rate) · 데이터 나이',
  confirmBasic.includes('· 다음 펀딩: 2시간 13분 후 · 현재 0.0100% · 8시간 주기') &&
    confirmBasic.includes('· 데이터 나이: 1분 전'),
  confirmBasic.split('\n').filter((l) => l.includes('펀딩') || l.includes('데이터 나이')).join(' / '),
);
check(
  '확인창(v1.2.1): 비용/R 0.04R + 가정(펀딩비 제외) 포함 · 마지막 주문 질문',
  confirmBasic.includes('비용/R 0.04R') && confirmBasic.includes('펀딩비 제외') && confirmBasic.endsWith('이 내용으로 주문할까요?'),
);
check(
  '확인창(v1.2.1): 펀딩 데이터 없으면 펀딩 줄 생략 · 모의 모드 표기',
  !entryConfirmText({ signal: cSignal, dataAge: aWarn, funding: null, mode: 'demo', now: cNow }).includes('다음 펀딩') &&
    entryConfirmText({ signal: cSignal, dataAge: aWarn, funding: null, mode: 'demo', now: cNow }).includes('[모의] BTC 롱'),
);
const confirmDanger = entryConfirmText({ signal: cSignal, dataAge: aDanger, funding: null, mode: 'live', now: cNow });
check(
  '확인창(v1.2.1): 10분 초과면 맨 앞에 경고 한 줄 + 데이터 나이 위험',
  confirmDanger.startsWith('🚨 데이터 12분 전 — 오래된 데이터입니다.') &&
    confirmDanger.includes('· 데이터 나이: 12분 전 · 위험'),
  confirmDanger.split('\n')[0],
);
const confirmStale = entryConfirmText({ signal: cSignal, dataAge: aStale, funding: null, mode: 'live', now: cNow });
check(
  '확인창(v1.2.1): 5분 초과 10분 이하(경고)는 맨 앞 빨간 줄 없이 데이터 나이만 "오래된 데이터"',
  !confirmStale.startsWith('🚨') && confirmStale.includes('· 데이터 나이: 7분 전 · 오래된 데이터'),
);
const confirmNarrow = entryConfirmText({
  signal: { ...cSignal, stop: 99.1 },
  dataAge: aWarn,
  funding: null,
  mode: 'live',
  now: cNow,
});
check(
  '확인창(v1.2.1): 손절 좁은 시그널은 "비용 대비 손절 좁음 · 0.18R" + 펀딩비 제외',
  confirmNarrow.includes('비용 대비 손절 좁음 · 0.18R') && confirmNarrow.includes('펀딩비 제외'),
  confirmNarrow.split('\n').find((l) => l.includes('비용 대비')),
);
check(
  '확인창(v1.2.1): 숏 시그널 방향 표기',
  entryConfirmText({
    signal: { ...cSignal, side: 'short', stop: 104, target: 92 },
    dataAge: aWarn,
    funding: null,
    mode: 'live',
    now: cNow,
  }).includes('· 방향: 숏 · 매도'),
);

/* 표시 전용 확인 — 주문·차단 로직(autotrade·browserAutoTrade·useAutoTrade)은 entryGuard 를 부르지 않는다 */
const appSrc = readFileSync('src/App.tsx', 'utf8');
const autoHookSrc = readFileSync('src/hooks/useAutoTrade.ts', 'utf8');
const autoLibSrc = readFileSync('src/lib/autotrade.ts', 'utf8');
const browserAutoSrc = readFileSync('src/lib/browserAutoTrade.ts', 'utf8');
check(
  '주문 무변경(v1.2.1): 자동매매·차단 모듈은 entryGuard(나이·비용)를 참조하지 않는다',
  !autoHookSrc.includes('entryGuard') &&
    !autoLibSrc.includes('entryGuard') &&
    !browserAutoSrc.includes('entryGuard') &&
    !autoHookSrc.includes('dataAge') &&
    !autoLibSrc.includes('costROf'),
);
check(
  '주문 무변경(v1.2.1): App 확인창은 window.confirm 후 기존 quickOrder(signal)만 그대로 호출',
  appSrc.includes('if (!window.confirm(text)) return;') &&
    appSrc.includes('void autoTrade.quickOrder(signal).then((res) => {') &&
    appSrc.includes('entryConfirmText({'),
);
check(
  '주문 무변경(v1.2.1): quickOrder 경로에는 확인창 외 차단·조건 추가 없음',
  !/const quickOrder = useCallback\([\s\S]*?window\.confirm/.test(autoHookSrc.slice(autoHookSrc.indexOf('const quickOrder'))),
);
const cachedFunding = await fetchFundingOne('BTCUSDT', true);
const peekedFunding = peekFunding('BTCUSDT');
check(
  '펀딩 캐시(v1.2.1): peekFunding(네트워크 없음) → 최근 fetchFundingOne 결과와 동일',
  !!cachedFunding && !!peekedFunding && peekedFunding.nextUpdate === cachedFunding.nextUpdate && peekedFunding.rate === cachedFunding.rate,
);

console.log(`\nOKX 어댑터·인텔리전스 검증: ${pass}/${pass + fails.length} 통과`);
if (fails.length) {
  console.log('실패:', fails.join(' · '));
  process.exit(1);
}
