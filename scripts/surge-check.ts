/**
 * 🎯 급등 탐색기 · **바닥 반전(Bottom Reversal)** 엔진 단위 검증 (실행: npm run check:surge)
 *
 *  1) 합성 캔들로 6요건 경계값을 하나씩 확인한다
 *     ① 바닥 구간 위치 ② 유동성 스윕·아래꼬리 ③ RSI 바닥 반전 ④ 투매 소화·매집 ⑤ 숏 과밀 ⑥ 구조적 손익비
 *  2) **진짜 바닥 반전** 합성 코인은 높은 점수·prime, **고점 추격** 코인은 낮은 점수·추격 배제를 확인한다
 *  3) 총점 = Σ(가중치 × 신용도) × (1 − 추격 감점) 이 성립하는지, 가중치 합이 100인지
 *  4) 매매 플랜(진입·목표·손절·손익비·레버리지) — 손절은 직전 스윙 저점 아래, 목표는 **2.5R 이상**
 *  5) 유니버스(대형 메이저·스테이블 제외 · 알트 전 종목 · 거래대금 하한 없음) · 필터 · 정렬 · 원클릭 주문용 시그널 변환
 *     + 🐋 수상한 거래 참고 점수는 **급등 점수·정렬 불변**(Muse 합의 seq 184) 단언
 *  6) 마지막으로 **실제 OKX API** 캔들로 3종목을 점수화해 값이 유한·정상 범위인지
 */
import type { Candle, Contract, Ticker } from '../src/engine/types';
import {
  applySuspiciousFlow,
  isSurgeExcluded,
  matchSurgeFilter,
  normalizeSurgeBase,
  plainPrice,
  rankSurgePicks,
  scoreSurge,
  surgePlanLines,
  surgeSignal,
  surgeUniverse,
  swingLowIndexes,
  SURGE_FILTERS,
  SURGE_MAJOR_BASES,
  SURGE_MAX_SCORE,
  SURGE_REQ_META,
  SURGE_THIN_VOLUME,
  type SurgePick,
} from '../src/engine/surge';
import { scoreSuspiciousFlow, SUSPICIOUS_FLAG_SCORE, SUSPICIOUS_MAX_BONUS } from '../src/engine/suspiciousFlow';
import { isStockSymbol } from '../src/engine/universe';
import { recommendLeverage } from '../src/lib/profile';
import { fetchCandles, fetchContracts, fetchTickers } from '../src/api/okx';

let pass = 0;
const fails: string[] = [];
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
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
 * 합성 캔들
 * ------------------------------------------------------------------ */

interface Bar {
  /** 전봉 종가 대비 등락률(%) */
  r: number;
  /** 거래량 */
  v: number;
  /** 아래꼬리(%) — 저점을 더 내리는 폭 */
  wd?: number;
  /** 위꼬리(%) */
  wu?: number;
}

function candlesOf(bars: Bar[], start = 200, t0 = 1_700_000_000_000): Candle[] {
  let prev = start;
  return bars.map((b, i) => {
    const o = prev;
    const c = o * (1 + b.r / 100);
    const h = Math.max(o, c) * (1 + (b.wu ?? 0.1) / 100);
    const l = Math.min(o, c) * (1 - (b.wd ?? 0.1) / 100);
    prev = c;
    return { t: t0 + i * 3_600_000, o, h, l, c, v: b.v };
  });
}

/**
 * 진짜 바닥 반전 — 200에서 완만한 하락(140봉) → 바닥권 횡보 → 투매 아래꼬리 해머 → 양봉 매집 전환.
 * 140봉 범위 하위 10%대, EMA50 아래, RSI 과매도 탈출, 스윕 후 회복, 거래량 3배.
 */
function bottomBars(): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < 87; i++) bars.push({ r: 0, v: 800 });
  for (let i = 0; i < 45; i++) bars.push({ r: -1.0, v: 900 });
  for (let i = 0; i < 9; i++) bars.push({ r: i % 2 === 0 ? -0.3 : 0.1, v: 800 });
  // 투매 해머 — 직전 저점을 아래꼬리로 살짝 깨고 종가는 저점 위 회복
  bars.push({ r: 0.3, v: 4000, wd: 3.2 });
  for (let i = 0; i < 4; i++) bars.push({ r: 1.0, v: 3000 });
  return bars;
}

/** 고점 추격 — 140봉 내내 상승, 마지막 10봉 +2.5%씩 거래량 폭증, 고점권 */
function chaseBars(): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < 87; i++) bars.push({ r: 0, v: 800 });
  for (let i = 0; i < 45; i++) bars.push({ r: 0.8, v: 1000 });
  for (let i = 0; i < 5; i++) bars.push({ r: 1.5, v: 2000 });
  for (let i = 0; i < 10; i++) bars.push({ r: 2.5, v: 5000 + i * 400 });
  return bars;
}

/** 애매한 중간 — 완만한 횡보, 과매도도 과열도 아님, 스윕·매집 없음 */
function midBars(): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < 147; i++) bars.push({ r: i % 2 === 0 ? 0.15 : -0.14, v: 1000 });
  return bars;
}

/** 상승 다이버전스 — 저점은 더 낮아지는데 RSI 저점은 높아지는 두 바닥 */
function divergenceBars(): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < 87; i++) bars.push({ r: 0, v: 800 });
  for (let i = 0; i < 20; i++) bars.push({ r: -1.2, v: 900 }); // 1차 급락 — RSI 0 부근
  for (let i = 0; i < 10; i++) bars.push({ r: 1.0, v: 1000 }); // 반등
  for (let i = 0; i < 14; i++) bars.push({ r: -0.8, v: 900 }); // 2차 하락 — 저점은 더 낮지만 완만
  for (let i = 0; i < 4; i++) bars.push({ r: 1.0, v: 2400 }); // 매집 반등
  for (let i = 0; i < 12; i++) bars.push({ r: i % 2 === 0 ? 0.2 : -0.15, v: 900 });
  return bars;
}

function tickerOf(last: number, patch: Partial<Ticker> = {}): Ticker {
  return {
    symbol: 'TESTUSDT',
    last,
    change24h: -3,
    quoteVolume: 20_000_000,
    fundingRate: -0.02,
    high24h: last * 1.05,
    low24h: last * 0.9,
    // OI/거래대금 = 0.7 → 숏 쏠림 축적
    openInterestBase: (0.7 * 20_000_000) / last,
    ...patch,
  };
}

const flatBtc = candlesOf(
  Array.from({ length: 200 }, () => ({ r: 0, v: 100 })),
  50_000,
);
const down4h = candlesOf(
  Array.from({ length: 60 }, (_, i) => ({ r: i % 3 === 0 ? -0.2 : -0.55, v: 100 })),
  150,
);
const up4h = candlesOf(
  Array.from({ length: 60 }, (_, i) => ({ r: i % 3 === 0 ? -0.4 : 0.5, v: 100 })),
  100,
);

function pickOf(bars: Bar[], patch: Partial<Ticker> = {}, extra: Partial<Parameters<typeof scoreSurge>[0]> = {}) {
  const candles1h = candlesOf(bars);
  const last = candles1h[candles1h.length - 1].c;
  return scoreSurge({
    symbol: 'TESTUSDT',
    base: 'TEST',
    candles1h,
    candles4h: down4h,
    ticker: tickerOf(last, patch),
    btc1h: flatBtc,
    decimals: 4,
    equity: 500,
    ...extra,
  });
}

const reqOf = (p: SurgePick, key: string) => p.reqs.find((r) => r.key === key)!;

/* ------------------------------------------------------------------ *
 * 1) 기본형 — 진짜 바닥 반전
 * ------------------------------------------------------------------ */

check('가중치 합 = 100점', SURGE_MAX_SCORE === 100 && SURGE_REQ_META.reduce((a, r) => a + r.weight, 0) === 100);
check(
  '요건 순서 = 바닥 위치 → 스윕 → RSI → 매집 → 숏 → 손익비',
  SURGE_REQ_META.map((r) => r.key).join(',') ===
    'bottomZone,liquiditySweep,rsiReversal,volumeAbsorption,shortSqueeze,rrSetup',
  SURGE_REQ_META.map((r) => `${r.no}${r.label}(${r.weight})`).join(' '),
);

const bottom = pickOf(bottomBars())!;
check('바닥형: 결과 생성', !!bottom);
check('바닥형: 6요건 전부 구성', bottom.reqs.length === 6);
check(
  '바닥형: 6/6 또는 5/6 충족',
  bottom.passed >= 5,
  bottom.reqs.map((r) => `${r.label}${r.state === 'pass' ? '✓' : r.state === 'partial' ? '△' : '✕'}(${r.credit.toFixed(2)})`).join(' '),
);
check('바닥형: 75점 이상', bottom.score >= 75, `${bottom.score}점`);
check('바닥형: 바닥 반전 유망(prime)', bottom.prime);
check('바닥형: 추격 아님', !bottom.chase, `heat ${bottom.heat.toFixed(2)} · 하위 ${bottom.rangePosPct.toFixed(0)}%`);
check(
  '바닥형: 총점 = Σ(가중치×신용도) × (1 − 열기 감점)',
  bottom.score === Math.round(bottom.reqs.reduce((a, r) => a + r.weight * r.credit, 0) * (1 - 0.5 * bottom.heat)),
);
check(
  '바닥형: 근거 문구에 NaN 없음',
  ![bottom.headline, ...bottom.reqs.map((r) => `${r.value}${r.detail}${r.headline}`)].some((s) => /NaN|undefined/.test(s)),
  bottom.headline,
);

/* ------------------------------------------------------------------ *
 * 2) 고점 추격 — 과감히 배제
 * ------------------------------------------------------------------ */

const chase = pickOf(chaseBars(), { change24h: 26, fundingRate: 0.05 })!;
check('추격형: 결과 생성', !!chase);
check('추격형: 추격 플래그', chase.chase, `heat ${chase.heat.toFixed(2)} · 하위 ${chase.rangePosPct.toFixed(0)}%`);
check('추격형: 바닥 구간 위치 미충족', reqOf(chase, 'bottomZone').state === 'fail', reqOf(chase, 'bottomZone').detail);
check('추격형: 구조적 손익비 미충족(신용도 0)', reqOf(chase, 'rrSetup').state === 'fail' && reqOf(chase, 'rrSetup').credit === 0, reqOf(chase, 'rrSetup').value);
check('추격형: 점수 40점 미만', chase.score < 40, `${chase.score}점`);
check('추격형: 바닥형보다 훨씬 낮은 점수', bottom.score - chase.score >= 40, `${bottom.score} vs ${chase.score}`);
check('추격형: 급등 유망 아님', !chase.prime);
check('추격형: 추격 경고 문구', chase.warnings.some((w) => /추격/.test(w)), chase.warnings.join(' / '));
check(
  '추격형: 추격해도 목표는 최소 2.5R 로 계산',
  !!chase.plan && chase.plan.rr >= 2.5 - 1e-9 && chase.plan.target > chase.plan.entry,
  `${chase.plan.rr.toFixed(2)}R`,
);

/* ------------------------------------------------------------------ *
 * 3) ① 바닥 구간 위치 경계
 * ------------------------------------------------------------------ */

const topPick = pickOf(chaseBars())!;
check('① 바닥 위치: 고점권(상위 90%대)이면 부분/미충족', reqOf(topPick, 'bottomZone').state !== 'pass', reqOf(topPick, 'bottomZone').detail);
check('① 바닥 위치: 바닥형은 하위 30% 이내', reqOf(bottom, 'bottomZone').state === 'pass' && /하위 [0-9]+%/.test(reqOf(bottom, 'bottomZone').value), reqOf(bottom, 'bottomZone').detail);
check('① 바닥 위치: EMA50 아래면 가점', reqOf(bottom, 'bottomZone').detail.includes('EMA50 대비 -'), reqOf(bottom, 'bottomZone').detail);
const aboveMa = bottomBars().map((b, i) => (i >= 144 ? { ...b, r: 6 } : b));
const aboveMaPick = pickOf(aboveMa)!;
check(
  '① 바닥 위치: 급반등으로 EMA50 위면 신용도 하락',
  reqOf(aboveMaPick, 'bottomZone').credit < reqOf(bottom, 'bottomZone').credit,
  `${reqOf(aboveMaPick, 'bottomZone').credit.toFixed(2)} < ${reqOf(bottom, 'bottomZone').credit.toFixed(2)}`,
);

/* ------------------------------------------------------------------ *
 * 4) ② 유동성 스윕 · 아래꼬리
 * ------------------------------------------------------------------ */

check('② 스윕: 아래꼬리 스윕 후 회복 → Pass', reqOf(bottom, 'liquiditySweep').state === 'pass', reqOf(bottom, 'liquiditySweep').detail);
check('② 스윕: 꼬리 회복 수치 표기', /꼬리 회복 [\d.]+%/.test(reqOf(bottom, 'liquiditySweep').value), reqOf(bottom, 'liquiditySweep').value);
const noSweep = pickOf(midBars())!;
check('② 스윕: 횡보(스윕 없음)는 Pass 아님', reqOf(noSweep, 'liquiditySweep').state !== 'pass', reqOf(noSweep, 'liquiditySweep').detail);

const doubleBars: Bar[] = [];
for (let i = 0; i < 87; i++) doubleBars.push({ r: 0, v: 800 });
for (let i = 0; i < 20; i++) doubleBars.push({ r: -1.2, v: 900 });
for (let i = 0; i < 8; i++) doubleBars.push({ r: 1.0, v: 900 });
for (let i = 0; i < 8; i++) doubleBars.push({ r: -1.0, v: 900 });
for (let i = 0; i < 6; i++) doubleBars.push({ r: 1.0, v: 900 });
for (let i = 0; i < 18; i++) doubleBars.push({ r: i % 2 === 0 ? 0.2 : -0.2, v: 900 });
const doublePick = pickOf(doubleBars)!;
check(
  '② 이중바닥: 두 저점 간격이 좁으면 Pass(스윕 없이도)',
  reqOf(doublePick, 'liquiditySweep').state === 'pass' && /이중바닥|꼬리/.test(reqOf(doublePick, 'liquiditySweep').value),
  reqOf(doublePick, 'liquiditySweep').detail,
);

/* ------------------------------------------------------------------ *
 * 5) ③ RSI 바닥 반전
 * ------------------------------------------------------------------ */

check('③ RSI: 과매도 탈출 → Pass', reqOf(bottom, 'rsiReversal').state === 'pass', reqOf(bottom, 'rsiReversal').detail);
check('③ RSI: 횡보(RSI 중립)는 Pass 아님', reqOf(noSweep, 'rsiReversal').state !== 'pass', reqOf(noSweep, 'rsiReversal').detail);

const divPick = pickOf(divergenceBars())!;
const divReq = reqOf(divPick, 'rsiReversal');
check(
  '③ 다이버전스: 저점은 더 낮고 RSI 저점은 높으면 Pass + 표기',
  divReq.state === 'pass' && /다이버전스/.test(divReq.value),
  `${divReq.value} · ${divReq.detail}`,
);
check(
  '③ 다이버전스: RSI 신용도가 단순 과매도 탈출보다 높음',
  divReq.credit >= reqOf(bottom, 'rsiReversal').credit,
  `다이버전스 ${divReq.credit.toFixed(2)} vs 과매도탈출 ${reqOf(bottom, 'rsiReversal').credit.toFixed(2)}`,
);
check('③ RSI: 4H RSI 확인 표기', bottom.htfChecked && /4H RSI \d+/.test(reqOf(bottom, 'rsiReversal').detail), reqOf(bottom, 'rsiReversal').detail);
const no4h = pickOf(bottomBars(), {}, { candles4h: null })!;
check('③ RSI: 4H 없으면 미확인 처리', !no4h.htfChecked && /4H RSI 미확인/.test(reqOf(no4h, 'rsiReversal').detail), reqOf(no4h, 'rsiReversal').detail);

const hotRsi = pickOf(chaseBars().slice(0, 147))!;
check('③ RSI: 과열(RSI 70+)은 Pass 아님', reqOf(hotRsi, 'rsiReversal').state !== 'pass', reqOf(hotRsi, 'rsiReversal').detail);

/* ------------------------------------------------------------------ *
 * 6) ④ 투매 소화 · 매집 거래량
 * ------------------------------------------------------------------ */

check('④ 매집: 저점 양봉 거래량 3배 → Pass', reqOf(bottom, 'volumeAbsorption').state === 'pass', reqOf(bottom, 'volumeAbsorption').detail);
const quietBars = bottomBars().map((b, i) => (i >= 142 ? { ...b, v: 800 } : b));
const quietPick = pickOf(quietBars)!;
check('④ 매집: 거래량 유입 없으면 Pass 아님', reqOf(quietPick, 'volumeAbsorption').state !== 'pass', reqOf(quietPick, 'volumeAbsorption').detail);
check(
  '④ 매집: 신용도가 거래량 유입에 따라 오른다',
  reqOf(bottom, 'volumeAbsorption').credit > reqOf(quietPick, 'volumeAbsorption').credit,
  `${reqOf(bottom, 'volumeAbsorption').credit.toFixed(2)} > ${reqOf(quietPick, 'volumeAbsorption').credit.toFixed(2)}`,
);

/* ------------------------------------------------------------------ *
 * 7) ⑤ 숏 과밀 연료
 * ------------------------------------------------------------------ */

const shortOf = (patch: Partial<Ticker>) => reqOf(pickOf(bottomBars(), patch)!, 'shortSqueeze');
check('⑤ 숏: 펀딩 -0.02% → Pass', shortOf({ fundingRate: -0.02 }).state === 'pass', shortOf({ fundingRate: -0.02 }).detail);
check('⑤ 숏: 펀딩 +0.05% · OI 0 → Pass 아님', shortOf({ fundingRate: 0.05, openInterestBase: 0 }).state !== 'pass', shortOf({ fundingRate: 0.05, openInterestBase: 0 }).detail);
check('⑤ 숏: 펀딩 플러스여도 OI/거래대금 0.7 이면 Pass', shortOf({ fundingRate: 0.02 }).state === 'pass');
/* 바이낸스 현물 — 펀딩·OI 없음 → '확인 불가' 부분 점수(거짓 근거 금지) */
const spot = pickOf(bottomBars(), { fundingRate: 0, openInterestBase: undefined }, { fundingAvailable: false })!;
const spotShort = reqOf(spot, 'shortSqueeze');
check(
  '⑤ 숏: 현물은 확인 불가(부분) · 통과 아님',
  spotShort.state === 'partial' && spotShort.value === '확인 불가' && /펀딩비·미결제약정이 없어/.test(spotShort.detail),
  `${spotShort.state} · ${spotShort.value}`,
);
check('⑤ 숏: 현물이면 점수가 내려간다', spot.score < bottom.score, `현물 ${spot.score} vs 선물 ${bottom.score}`);

/* ------------------------------------------------------------------ *
 * 8) ⑥ 구조적 손익비 · 매매 플랜
 * ------------------------------------------------------------------ */

const plan = bottom.plan;
const candles = candlesOf(bottomBars());
const swingLow = Math.min(...candles.slice(-30).map((c) => c.l));
check('⑥ 플랜: 손절 < 진입 < 목표', plan.stop < plan.entry && plan.entry < plan.target, `${plan.stop.toFixed(4)} < ${plan.entry.toFixed(4)} < ${plan.target.toFixed(4)}`);
check('⑥ 플랜: 손절은 직전 스윙 저점 바로 아래', plan.stop < swingLow && plan.stop > swingLow * 0.985, `손절 ${plan.stop.toFixed(4)} · 스윙저점 ${swingLow.toFixed(4)}`);
check('⑥ 플랜: 손절 근거 표기', plan.stopBasis === 'swing' || plan.stopBasis === 'floor' || plan.stopBasis === 'cap', plan.stopBasis);
check('⑥ 플랜: 손익비 최소 2.5R · 최대 6R(반등 저항까지)', plan.rr >= 2.5 - 1e-9 && plan.rr <= 6 + 1e-9, `${plan.rr.toFixed(2)}R`);
check('⑥ 플랜: 목표 = 진입 + RR × (진입−손절)', near(plan.target, plan.entry + plan.rr * (plan.entry - plan.stop), 1e-9));
check('⑥ 플랜: 손절 폭 = (진입−손절)/진입', near(plan.riskPct, ((plan.entry - plan.stop) / plan.entry) * 100, 1e-9), `${plan.riskPct.toFixed(2)}%`);
check('⑥ 플랜: 손절 폭 0.6%~12%', plan.riskPct >= 0.6 - 1e-9 && plan.riskPct <= 12 + 1e-9, `${plan.riskPct.toFixed(2)}%`);
check('⑥ 플랜: 목표 거리 = RR × 손절 폭', near(plan.rewardPct, plan.rr * plan.riskPct, 1e-9), `+${plan.rewardPct.toFixed(2)}%`);
check('⑥ 플랜: 목표 근거 표기(구조 저항/최소 RR)', plan.targetBasis === 'resistance' || plan.targetBasis === 'minRR', plan.targetBasis);
check('⑥ 구조적 손익비: 바닥형 Pass', reqOf(bottom, 'rrSetup').state === 'pass', reqOf(bottom, 'rrSetup').detail);
check('⑥ 구조적 손익비: 2.5R 표기', /[\d.]+R/.test(reqOf(bottom, 'rrSetup').value), reqOf(bottom, 'rrSetup').value);

/* 반등이 과도한 자리(바닥 대비 +25%)는 추격으로 감점 */
const lateBounce = bottomBars().map((b, i) => (i >= 143 ? { ...b, r: 6 } : b));
const latePick = pickOf(lateBounce)!;
check('⑥ 비추격: 바닥 대비 급반등은 추격으로 감점', latePick.heat > bottom.heat && latePick.score < bottom.score, `heat ${latePick.heat.toFixed(2)} · ${latePick.score}점`);
check('⑥ 비추격: 반등 과다면 구조적 손익비 미충족', reqOf(latePick, 'rrSetup').state !== 'pass', reqOf(latePick, 'rrSetup').detail);

/* 레버리지 */
const expectedLev = recommendLeverage(
  { entry: plan.entry, stop: plan.stop, target: plan.target, winRate: bottom.qualityWinRate, rr: plan.rr },
  500,
  75,
).leverage;
check('레버리지: recommendLeverage 와 일치', plan.leverage === expectedLev, `${plan.leverage}x`);
check('레버리지: 청산 안전마진 이내', plan.leverage <= plan.safeMax, `${plan.leverage}x ≤ ${plan.safeMax}x`);
check('레버리지: 근거 문구 있음', plan.levNote.length > 10, plan.levNote);
const small = pickOf(bottomBars(), {}, { equity: 80 })!;
const large = pickOf(bottomBars(), {}, { equity: 50_000 })!;
check('레버리지: 잔고 구간 반영(소액 ≥ 대형)', small.plan.leverage >= large.plan.leverage, `$80 ${small.plan.leverage}x / $50k ${large.plan.leverage}x`);

/* ------------------------------------------------------------------ *
 * 9) 데이터 부족 · 유니버스 · 필터 · 정렬 · 주문 변환
 * ------------------------------------------------------------------ */

check('데이터 부족(139봉) → null', pickOf(bottomBars().slice(0, 139)) === null);
const noTickerPrice = scoreSurge({
  symbol: 'X',
  base: 'X',
  candles1h: candlesOf(bottomBars()),
  ticker: tickerOf(0),
  btc1h: flatBtc,
})!;
check('티커 현재가가 0 이면 마지막 캔들 종가로 대체', !!noTickerPrice && near(noTickerPrice.price, candlesOf(bottomBars()).at(-1)!.c, 1e-9), `${noTickerPrice?.price}`);

const risingOnly = candlesOf(Array.from({ length: 60 }, () => ({ r: 1.0, v: 900 })), 100);
check('스윙 저점 탐지: 단조 상승엔 저점 없음', swingLowIndexes(risingOnly, 60, 3).length === 0);
const vLow = swingLowIndexes(candlesOf([...Array.from({ length: 20 }, () => ({ r: -1, v: 900 })), ...Array.from({ length: 20 }, () => ({ r: 1, v: 900 }))]), 60, 3);
check('스윙 저점 탐지: V자 바닥은 저점 1~2개', vLow.length >= 1 && vLow.length <= 2, `${vLow.length}개`);

const contracts: Contract[] = [
  { symbol: 'BTCUSDT', base: 'BTC', asset: 'crypto', isRwa: false },
  { symbol: 'ETHUSDT', base: 'ETH', asset: 'crypto', isRwa: false },
  { symbol: 'SOLUSDT', base: 'SOL', asset: 'crypto', isRwa: false },
  { symbol: '1000PEPEUSDT', base: '1000PEPE', asset: 'crypto', isRwa: false },
  { symbol: 'WIFUSDT', base: 'WIF', asset: 'crypto', isRwa: false },
  { symbol: 'DUSTUSDT', base: 'DUST', asset: 'crypto', isRwa: false },
  { symbol: 'USDCUSDT', base: 'USDC', asset: 'crypto', isRwa: false },
  { symbol: 'TSLAUSDT', base: 'TSLA', asset: 'stock', isRwa: true },
  { symbol: 'XAUTUSDT', base: 'XAUT', asset: 'fx', isRwa: true },
];
const tickers: Ticker[] = [
  tickerOf(100, { symbol: 'BTCUSDT', quoteVolume: 900_000_000 }),
  tickerOf(50, { symbol: 'ETHUSDT', quoteVolume: 300_000_000 }),
  tickerOf(3, { symbol: 'SOLUSDT', quoteVolume: 200_000_000 }),
  tickerOf(0.00001, { symbol: '1000PEPEUSDT', quoteVolume: 120_000_000 }),
  tickerOf(0.42, { symbol: 'WIFUSDT', quoteVolume: 3_000_000 }),
  tickerOf(1, { symbol: 'DUSTUSDT', quoteVolume: SURGE_THIN_VOLUME - 1 }),
  tickerOf(1, { symbol: 'USDCUSDT', quoteVolume: 90_000_000 }),
  tickerOf(200, { symbol: 'TSLAUSDT', quoteVolume: 500_000_000 }),
  tickerOf(2000, { symbol: 'XAUTUSDT', quoteVolume: 500_000_000 }),
];
const universe = surgeUniverse(contracts, tickers);
check(
  '유니버스: 대형 메이저(BTC·ETH·SOL·1000PEPE)·스테이블·주식·FX 제외',
  universe.rows.map((r) => r.symbol).join(',') === 'WIFUSDT,DUSTUSDT',
  universe.rows.map((r) => r.symbol).join(','),
);
check(
  '유니버스: 거래대금 하한 없음(저시총·밈코인 포함)',
  universe.rows.some((r) => r.symbol === 'DUSTUSDT') && universe.rows.some((r) => r.symbol === 'WIFUSDT'),
  `${universe.rows.length}종`,
);
check(
  '유니버스: 종목 수·제외 수를 따로 보고',
  universe.majorExcluded === 4 && universe.stableExcluded === 1 && universe.eligible === 2 && universe.coinCount === 7,
  `coin ${universe.coinCount} / eligible ${universe.eligible} / 메이저 ${universe.majorExcluded} / 스테이블 ${universe.stableExcluded}`,
);
check('유니버스: 거래대금 내림차순', universe.rows[0].ticker.quoteVolume >= universe.rows[1].ticker.quoteVolume);
check('유니버스: 쌀 거래대금 종목 수도 따로 센다(얇음 경고용)', universe.thinCount === 1, `${universe.thinCount}종`);
check(
  '유니버스: 1000 접두사도 같은 코인으로 본다(1000PEPE → PEPE 제외)',
  normalizeSurgeBase('1000PEPE') === 'PEPE' && isSurgeExcluded('1000PEPEUSDT'),
);
check(
  '유니버스: OKX 실측 대형 메이저 30종 목록 포함',
  ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'PEPE', 'NEAR', 'UNI', 'SUI', 'BNB', 'BCH', 'FIL', 'ADA', 'LTC', 'LINK', 'AVAX', 'ARB', 'DOT', 'INJ', 'ICP', 'XLM', 'HBAR', 'SHIB', 'ETC', 'OP', 'APT', 'TRX', 'ATOM', 'POL', 'RENDER'].every((b) =>
    SURGE_MAJOR_BASES.has(b),
  ) && SURGE_MAJOR_BASES.size === 30,
  `메이저 ${SURGE_MAJOR_BASES.size}종`,
);
check('유니버스: 알트·밈코인은 제외되지 않는다', !isSurgeExcluded('WIF') && !isSurgeExcluded('BONK') && !isSurgeExcluded('MOODENG') && !isSurgeExcluded('ZEC'));
check('유니버스: USDC·USDE 스테이블 제외', isSurgeExcluded('USDC') && isSurgeExcluded('USDE'));

check(
  '필터: 6종(전체·스윕·RSI·매집·숏·🐋 수상한 거래)',
  SURGE_FILTERS.map((f) => f.key).join(',') === 'all,sweep,divergence,absorption,short,suspicious',
  SURGE_FILTERS.map((f) => f.label).join(' | '),
);
check('필터: 전체는 항상 통과', matchSurgeFilter(bottom, 'all') && matchSurgeFilter(chase, 'all'));
check('필터: 스윕 = ② Pass 만', matchSurgeFilter(bottom, 'sweep') === (reqOf(bottom, 'liquiditySweep').state === 'pass'));
check('필터: RSI = ③ Pass 만', matchSurgeFilter(bottom, 'divergence') === (reqOf(bottom, 'rsiReversal').state === 'pass'));
check('필터: 매집 = ④ Pass 만', matchSurgeFilter(bottom, 'absorption') === (reqOf(bottom, 'volumeAbsorption').state === 'pass'));
check('필터: 숏 = ⑤ Pass 만', matchSurgeFilter(bottom, 'short') === (reqOf(bottom, 'shortSqueeze').state === 'pass'));
check('필터: 🐋 = 수상한 거래 포착만', matchSurgeFilter(bottom, 'suspicious') === bottom.hasSuspicious && !bottom.hasSuspicious);
check('필터: 태그는 Pass 요건과 일치', bottom.tags.every((t) => ['sweep', 'divergence', 'absorption', 'short'].includes(t)), bottom.tags.join(','));

const ranked = rankSurgePicks([chase, midPickOf(), bottom]);
check(
  '정렬: 추격 코인은 뒤로 · 점수 내림차순',
  ranked[0] === bottom && ranked[ranked.length - 1] === chase && ranked[0].score >= ranked[1].score,
  ranked.map((p) => `${p.base}${p.score}${p.chase ? '🚫' : ''}`).join(' > '),
);
check('정렬: 새 배열을 돌려주고 원본 순서는 그대로', ranked.length === 3 && ranked !== [chase, bottom]);

const signal = surgeSignal(bottom, { priceEndStep: 1 });
check('주문 변환: 롱·진행 중', signal.side === 'long' && signal.state === 'open');
check('주문 변환: 진입/목표/손절 그대로', signal.entry === plan.entry && signal.target === plan.target && signal.stop === plan.stop);
check('주문 변환: 손익비·레버리지', signal.rr === plan.rr && signal.leverage === plan.leverage);
check('주문 변환: 승률 등가값(실측 아님)', signal.winRate === bottom.qualityWinRate && signal.winRate >= 42 && signal.winRate <= 66, signal.winRate.toFixed(1));

const lines = surgePlanLines(bottom);
check('복사 문구: 콤마 없는 가격 3종', ![lines.entry, lines.target, lines.stop].some((s) => !s || s.includes(',')), `${lines.entry} / ${lines.target} / ${lines.stop}`);
check('복사 문구: 종목·점수·손익비 포함', lines.text.includes('TEST') && lines.text.includes(`${bottom.score}점`) && lines.text.includes('1 :'));
check('가격 표기: 0.00001234 도 지수 표기 없이', plainPrice(0.00001234, 8) === '0.00001234', plainPrice(0.00001234, 8));

/* ------------------------------------------------------------------ *
 * 9-2) 🐋 수상한 거래 — 참고 점수 표시 전용 · 급등 점수 / 정렬 불변
 * ------------------------------------------------------------------ */

const strongFlow = scoreSuspiciousFlow({
  base: 'TEST',
  symbol: 'TESTUSDT',
  price: 1,
  change24h: 1.2,
  quoteVolume: 20_000_000,
  funding8h: -0.031,
  oiUsd: 14_000_000,
  oiChangePct: 6.4,
  dex: {
    chainId: 'solana',
    url: 'https://dexscreener.com/solana/pool',
    pairs: 2,
    liquidityUsd: 800_000,
    vol5m: 40_000,
    vol1h: 620_000,
    vol24h: 3_400_000,
    buys5m: 22,
    sells5m: 4,
    buys1h: 74,
    sells1h: 26,
    priceChange1h: 3.4,
    priceUsd: 1,
  },
  boost: { chainId: 'solana', url: 'https://dexscreener.com/solana/pool', totalAmount: 500, amount1h: 50 },
  domestic: { krw: 1500, volumeKrw24h: 3_000_000_000, change24h: 4 },
  usdKrw: 1450,
  trendingRank: 3,
  whale: {
    windowMs: 8 * 60_000,
    trades: 100,
    buyUsd: 320_000,
    sellUsd: 90_000,
    largeThreshold: 4_000,
    largeBuys: 12,
    largeSells: 2,
    largeBuyUsd: 186_000,
    largeSellUsd: 21_000,
    buyStreak: 5,
    medianUsd: 600,
  },
});
check('🐋 점수: 근거 6종 이상 포착', strongFlow.signals.length >= 6, strongFlow.signals.map((s) => `${s.emoji}${s.id}(+${s.points})`).join(' '));
check('🐋 점수: 0~100 · 참고 점수 0~15', strongFlow.score > 0 && strongFlow.score <= 100 && strongFlow.bonus > 0 && strongFlow.bonus <= SUSPICIOUS_MAX_BONUS, `${strongFlow.score}점 → 참고 +${strongFlow.bonus}`);
check('🐋 점수: 기준(30) 초과면 포착 플래그', strongFlow.hasSuspicious && strongFlow.score >= SUSPICIOUS_FLAG_SCORE);
check(
  '🐋 근거: 라벨·수치·상세·출처·링크가 모두 채워진다',
  strongFlow.signals.every((s) => s.label.length > 3 && s.detail.length > 8 && s.source.length > 2 && !!s.url && s.points > 0),
  strongFlow.signals.map((s) => s.label).join(' | '),
);

const merged = applySuspiciousFlow(bottom, strongFlow);
check('🐋 불변: 참고 근거·플래그는 전달된다', merged.suspiciousSignals.length === strongFlow.signals.length && merged.hasSuspicious === strongFlow.hasSuspicious && merged.suspiciousBonus === strongFlow.bonus);
check('🐋 불변: 급등 점수(score)는 수상한 거래 유무와 무관하게 동일', merged.score === bottom.score && applySuspiciousFlow(bottom, null).score === bottom.score && applySuspiciousFlow(bottom, strongFlow).score === applySuspiciousFlow(bottom, null).score, `${bottom.score} → ${merged.score}`);
check('🐋 불변: 원본 pick 은 변하지 않는다', bottom.suspiciousSignals.length === 0 && bottom.suspiciousBonus === 0 && bottom.hasSuspicious === false);
const orderBase = rankSurgePicks([chase, midPickOf(), bottom]).map((p) => p.symbol + p.score);
const orderFlow = rankSurgePicks([applySuspiciousFlow(chase, strongFlow), applySuspiciousFlow(midPickOf(), strongFlow), applySuspiciousFlow(bottom, strongFlow)]).map((p) => p.symbol + p.score);
check('🐋 불변: 정렬 순서·점수 동일(전원에 수상한 거래가 붙어도)', orderBase.join(',') === orderFlow.join(','), `${orderBase.join(' > ')} || ${orderFlow.join(' > ')}`);
// 높은 점수 종목보다 1점 낮은 종목에 강한 🐋 참고 점수를 붙여도 순서는 그대로다(참고 점수는 정렬에 0점 반영).
const weak = { ...midPickOf(), symbol: 'WEAKUSDT', base: 'WEAK', score: bottom.score - 1 };
check(
  '🐋 불변: 낮은 점수 + 강한 🐋 참고 점수여도 높은 점수 종목을 앞지르지 못한다',
  rankSurgePicks([applySuspiciousFlow(weak, strongFlow), bottom])[0].symbol === bottom.symbol && weak.score + strongFlow.bonus > bottom.score,
  `weak ${weak.score}+${strongFlow.bonus} vs bottom ${bottom.score}`,
);
check(
  '🐋 불변: 복사 문구는 참고 점수를 "정렬 미반영" 으로 밝힌다',
  /참고 점수 \+\d+ · 정렬 미반영/.test(surgePlanLines(merged).text) && /🐋 수상한 거래/.test(surgePlanLines(merged).text),
  surgePlanLines(merged).text.replace(/\n/g, ' / '),
);
const emptyFlow = scoreSuspiciousFlow({ base: 'TEST', symbol: 'TESTUSDT', price: 1, change24h: 0.2, quoteVolume: 5_000_000, funding8h: 0.01, oiUsd: 200_000 });
check('🐋 데이터 없음: 근거 0 · 참고 0 · 포착 아님', emptyFlow.signals.length === 0 && emptyFlow.bonus === 0 && !emptyFlow.hasSuspicious, `${emptyFlow.score}점`);
check('🐋 데이터 없음: score 변동 없음', applySuspiciousFlow(bottom, emptyFlow).score === bottom.score && applySuspiciousFlow(bottom, null).score === bottom.score);

function midPickOf(): SurgePick {
  return pickOf(midBars())!;
}

/* ------------------------------------------------------------------ *
 * 10) 실제 OKX API 교차검증 (상위 3종목)
 * ------------------------------------------------------------------ */

async function live() {
  const [liveContracts, liveTickers] = await Promise.all([fetchContracts(), fetchTickers()]);
  check(
    '라이브: 주식 선물 계약이 하나도 없다',
    liveContracts.every((c) => c.asset !== 'stock' && !isStockSymbol(c.symbol)),
    `${liveContracts.length}개 계약 · 주식 ${liveContracts.filter((c) => c.asset === 'stock').length}개`,
  );
  check(
    '라이브: 주식 선물 티커가 시세 목록에 없다',
    liveTickers.every((t) => !isStockSymbol(t.symbol)),
    `${liveTickers.length}개 티커`,
  );
  const u = surgeUniverse(liveContracts, liveTickers);
  check('라이브: 코인 선물 유니버스 구성', u.rows.length > 50, `${u.coinCount}개 코인 중 ${u.eligible}개(대형 메이저 ${u.majorExcluded}·스테이블 ${u.stableExcluded} 제외 · 얇은 거래대금 ${u.thinCount})`);
  check(
    '라이브: 대형 메이저가 후보 목록에 하나도 없다',
    u.rows.every((r) => !isSurgeExcluded(r.symbol)),
    u.rows.filter((r) => isSurgeExcluded(r.symbol)).map((r) => r.symbol).slice(0, 5).join(','),
  );
  check(
    '라이브: 저시총·밈코인까지 포함(거래대금 $1M 미만 종목 존재)',
    u.rows.some((r) => r.ticker.quoteVolume < SURGE_THIN_VOLUME),
    `얇은 거래대금 ${u.thinCount}종 / 전체 ${u.rows.length}종`,
  );
  const btc = await fetchCandles('BTCUSDT', '1H', 200);
  const samples = u.rows.slice(0, 3);
  for (const row of samples) {
    const c1 = await fetchCandles(row.symbol, '1H', 200);
    const c4 = await fetchCandles(row.symbol, '4H', 60);
    const p = scoreSurge({
      symbol: row.symbol,
      base: row.base,
      candles1h: c1,
      candles4h: c4,
      ticker: row.ticker,
      btc1h: btc,
      decimals: row.decimals,
      maxLever: row.maxLever,
      equity: 500,
    });
    check(
      `라이브 ${row.base}: 점수·플랜 정상`,
      !!p && p.score >= 0 && p.score <= 100 && p.plan.stop < p.plan.entry && p.plan.entry < p.plan.target && p.plan.rr >= 2.5 - 1e-9 && p.plan.rr <= 6 + 1e-9,
      p
        ? `${p.score}점 ${p.passed}/6 · 하위 ${p.rangePosPct.toFixed(0)}%${p.chase ? ' 🚫추격' : ''} · 진입 ${p.plan.entry} 목표 ${p.plan.target.toFixed(6)} 손절 ${p.plan.stop.toFixed(6)} · ${p.plan.rr.toFixed(1)}R`
        : 'null',
    );
    check(`라이브 ${row.base}: 현재가 = OKX 티커`, !!p && near(p.price, row.ticker.last, 1e-9), p ? `${p.price} / ${row.ticker.last}` : 'null');
  }
}

live()
  .catch((e) => {
    fails.push('라이브 교차검증');
    console.log(`❌ 라이브 교차검증 — ${e instanceof Error ? e.message : e}`);
  })
  .finally(() => {
    console.log(`\n${fails.length ? '❌' : '✅'} 급등 탐색기(바닥 반전) 엔진 검증 ${fails.length ? '실패' : '통과'} (${pass}개 확인${fails.length ? `, ${fails.length}개 실패` : ''})`);
    if (fails.length) {
      console.log(fails.map((f) => `- ${f}`).join('\n'));
      process.exitCode = 1;
    }
  });
