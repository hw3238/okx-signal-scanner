/**
 * 🪂 고점 숏 탐지기 엔진 — **단기 급등 후 고점에서 꺾이는 자리**를 찾아 숏(Short) 타점을 만든다.
 *
 * 🚀 급등 탐색기(`engine/surge.ts`)와 정확히 반대편이다.
 *   · 급등 탐색기 = 바닥권에서 **롱** 반전을 잡는다(추격 금지).
 *   · 고점 숏 탐지기 = 급등 상단에서 **숏** 꺾임을 잡는다(바닥 추격 금지 · 이미 많이 밀린 자리 감점).
 *
 * 원칙
 *  1) 모든 수치는 OKX 공개 API(티커 · 1H/15m 캔들 · 펀딩비)에서만 나온다. 가짜·추정 값은 쓰지 않는다.
 *  2) 6요건을 각각 **점수(0~1 신용도) + Pass/부분/Fail + 수치 근거**로 남긴다.
 *     총점 = Σ(가중치 × 신용도) = 100점 만점. 화면은 항상 "왜 이 점수인지"를 같이 보여준다.
 *  3) 숏은 **고점이 아직 가까울 때** 쳐야 한다. 고점에서 이미 8% 넘게 밀린 자리는
 *     늦은 진입으로 보고 총점을 깎는다(최대 −50%) — 늦은 숏은 손익비가 무너진다.
 *  4) 진입·손절·TP1·TP2·손익비·레버리지는 화면이 아니라 여기서 한 번만 계산한다
 *     → 카드·복사·원클릭 주문이 같은 숫자를 쓴다(`scripts/okx-check.ts`가 경계값을 검증).
 *
 * 6요건 (가중치 합 100)
 *   ① 급등 이격 과열      surgeStretch   22 — 12/24h 급등률 + EMA20·VWAP 상방 과이격
 *   ② 고점 꺾임·스윕      peakRejection  22 — 직전 고점 스윕(윗꼬리)·슈팅스타·음봉 장악
 *   ③ 모멘텀 과열         rsiExhaustion  18 — RSI 70+ 후 꺾임 · 가격 고점↑ RSI 고점↓ 다이버전스
 *   ④ 거래량 클라이맥스   volumeClimax   18 — 고점 부근 거래량 폭발 후 후속 매수 둔화·음봉 우위
 *   ⑤ 펀딩 롱 과열        fundingHeat    10 — +0.02%/8h 이상 롱 쏠림(청산·조정 압력)
 *   ⑥ 단독 급등 회귀      soloPump       10 — BTC 대비 과도한 아웃퍼폼 후 되돌림 여지
 */
import type { Candle, Contract, Signal, TF, Ticker } from './types';
import { atr, clamp, ema, rsi } from './indicators';
import { recommendLeverage } from '../lib/profile';

/* ------------------------------------------------------------------ *
 * 6요건 정의
 * ------------------------------------------------------------------ */

export type PeakShortReqKey =
  | 'surgeStretch'
  | 'peakRejection'
  | 'rsiExhaustion'
  | 'volumeClimax'
  | 'fundingHeat'
  | 'soloPump';

/** pass = 요건 충족 · partial = 절반쯤(부분 점수) · fail = 미충족 */
export type PeakShortReqState = 'pass' | 'partial' | 'fail';

export interface PeakShortReq {
  key: PeakShortReqKey;
  /** 카드에 붙는 ①~⑥ 순번 */
  no: number;
  label: string;
  /** 100점 만점에서 이 요건이 차지하는 점수 */
  weight: number;
  /** 0~1 신용도 — 총점은 가중치 × 신용도의 합 */
  credit: number;
  state: PeakShortReqState;
  /** 배지에 붙는 짧은 수치 (예: `윗꼬리 62%`) */
  value: string;
  /** 수치 근거 한 줄 */
  detail: string;
  /** 핵심 추천 사유에 들어가는 문장 조각 */
  headline: string;
}

/** 요건 순서·이름·가중치(합 100점) — 화면·테스트가 같은 표를 본다. */
export const PEAK_SHORT_REQ_META: Array<{ key: PeakShortReqKey; no: number; label: string; weight: number }> = [
  { key: 'surgeStretch', no: 1, label: '급등 이격', weight: 22 },
  { key: 'peakRejection', no: 2, label: '고점 꺾임', weight: 22 },
  { key: 'rsiExhaustion', no: 3, label: '모멘텀 과열', weight: 18 },
  { key: 'volumeClimax', no: 4, label: '거래량 소진', weight: 18 },
  { key: 'fundingHeat', no: 5, label: '펀딩 과열', weight: 10 },
  { key: 'soloPump', no: 6, label: '단독 급등', weight: 10 },
];

export const PEAK_SHORT_MAX_SCORE = PEAK_SHORT_REQ_META.reduce((a, r) => a + r.weight, 0);

const PARTIAL_CREDIT = 0.35;

function stateOf(credit: number, pass: boolean): PeakShortReqState {
  if (pass) return 'pass';
  return credit >= PARTIAL_CREDIT ? 'partial' : 'fail';
}

const WEIGHT = Object.fromEntries(PEAK_SHORT_REQ_META.map((r) => [r.key, r.weight])) as Record<PeakShortReqKey, number>;

/* ------------------------------------------------------------------ *
 * 입력·출력
 * ------------------------------------------------------------------ */

export interface PeakShortInput {
  symbol: string;
  base: string;
  /** 1시간봉 — 최소 120봉(24h 급등 + RSI/EMA 워밍업 + 140봉 위치) */
  candles1h: Candle[];
  /** 15분봉 — 있으면 고점 꺾임(윗꼬리·스윕)을 3시간 단위로 정밀 확인한다 */
  candles15m?: Candle[] | null;
  /** 실시간 티커 — 현재가·24h 등락·거래대금 */
  ticker: Ticker;
  /** BTC 1시간봉 — ⑥ 단독 급등(아웃퍼폼) 비교 기준 */
  btc1h?: Candle[] | null;
  /**
   * 펀딩비(8시간 환산 %) — `/api/v5/public/funding-rate` 실값.
   * 조회에 실패했으면 `null` 로 넘긴다: 0% 로 읽어 "롱 과열 없음"이라고 단정하면 거짓 근거가 된다.
   */
  funding8h?: number | null;
  decimals?: number;
  maxLever?: number;
  equity?: number | null;
}

export interface PeakShortPlan {
  /** 숏 진입가(현재가) */
  entry: number;
  /** 숏 손절 — 직전 고점 + ATR 버퍼(과도한 손절폭은 상한으로 자른다) */
  stop: number;
  /** 1차 목표 — EMA20 또는 0.382 되돌림 */
  tp1: number;
  /** 2차 목표 — 0.5~0.618 되돌림 */
  tp2: number;
  /** TP1 손익비 */
  rr1: number;
  /** TP2 손익비 */
  rr2: number;
  /** 손절 폭(%) — 진입가 기준 */
  riskPct: number;
  /** TP1 까지 상승률 표기용(%) — 숏이므로 진입가 아래로 내려가는 폭 */
  tp1Pct: number;
  tp2Pct: number;
  /** 손절가 근거 — 직전 고점 / ATR / 상한 / 하한 */
  stopBasis: 'peak' | 'atr' | 'cap' | 'floor';
  /** TP1 근거 */
  tp1Basis: 'ema20' | 'fib382' | 'fib500' | 'minRR';
  /** TP2 근거 */
  tp2Basis: 'fib618' | 'ext';
  /** 1H ATR14 비율(%) */
  atrPct: number;
  /** 고점(직전 24봉 최고가) 대비 현재가 거리(%) */
  peakPct: number;
  leverage: number;
  safeMax: number;
  levNote: string;
}

export interface PeakShortPick {
  symbol: string;
  base: string;
  price: number;
  change24h: number;
  change12h: number;
  quoteVolume: number;
  /** 8시간 환산 펀딩비(%) — 조회 실패면 null */
  funding8h: number | null;
  /** 0~100 */
  score: number;
  /** Pass 요건 개수(0~6) */
  passed: number;
  reqs: PeakShortReq[];
  /** 핵심 추천 사유 한 줄 */
  headline: string;
  warnings: string[];
  plan: PeakShortPlan;
  /** 고점 숏 유망(요건 4개 이상 + 65점 이상 + 늦지 않음 + 손익비 1.3R 이상) */
  prime: boolean;
  /** 이미 고점에서 많이 밀린 '늦은 숏' — 화면 배지 */
  late: boolean;
  /** 늦은 정도 0~1 (감점 계수 근거) */
  lateHeat: number;
  /** 140봉 범위에서 현재가의 위치(%) — 100 이 고점 */
  rangePosPct: number;
  /** 고점(24봉 최고) */
  peak: number;
  /** 고점 대비 현재가 하락률(%) — 0 이면 아직 고점 */
  pullbackPct: number;
  /** 12h 급등 시작 저점 대비 상승률(%) */
  legPct: number;
  /** 점수를 승률 등가값으로 환산한 품질 지표(실측 승률 아님) */
  qualityWinRate: number;
  /** 필터 태그 */
  tags: string[];
  /** 분석에 쓴 1H 봉 수 */
  bars: number;
  /** 15m 꺾임까지 확인했는가 */
  intradayChecked: boolean;
  decimals?: number;
  analyzedAt: number;
}

/* ------------------------------------------------------------------ *
 * 필터·정렬
 * ------------------------------------------------------------------ */

export type PeakShortFilter = 'all' | 'high' | 'rejection' | 'funding' | 'divergence';

export const PEAK_SHORT_FILTERS: Array<{ key: PeakShortFilter; label: string; req?: PeakShortReqKey }> = [
  { key: 'all', label: '전체' },
  { key: 'high', label: '고득점 70+' },
  { key: 'rejection', label: '윗꼬리·꺾임', req: 'peakRejection' },
  { key: 'funding', label: '펀딩 과열', req: 'fundingHeat' },
  { key: 'divergence', label: '다이버전스', req: 'rsiExhaustion' },
];

/** 고득점 컷 — 필터·badge 가 같은 값을 쓴다 */
export const PEAK_SHORT_HIGH_SCORE = 70;

/** 필터 통과 — '전체'는 전부, '고득점'은 점수 컷, 나머지는 해당 요건이 Pass 인 코인만 */
export function matchPeakShortFilter(pick: PeakShortPick, filter: PeakShortFilter): boolean {
  if (filter === 'high') return pick.score >= PEAK_SHORT_HIGH_SCORE;
  const meta = PEAK_SHORT_FILTERS.find((f) => f.key === filter);
  if (!meta?.req) return true;
  return pick.reqs.find((r) => r.key === meta.req)?.state === 'pass';
}

export type PeakShortSort = 'score' | 'change' | 'rr';

export const PEAK_SHORT_SORTS: Array<{ key: PeakShortSort; label: string }> = [
  { key: 'score', label: '점수순' },
  { key: 'change', label: '24h 급등률순' },
  { key: 'rr', label: '손익비순' },
];

/** 점수(늦은 숏은 뒤로) → 24h 급등률 → 거래대금. 화면·차순위 목록이 같은 순서를 쓴다. */
export function rankPeakShortPicks(picks: PeakShortPick[], sort: PeakShortSort = 'score'): PeakShortPick[] {
  const list = [...picks];
  if (sort === 'change') {
    list.sort(
      (a, b) => Number(a.late) - Number(b.late) || b.change24h - a.change24h || b.score - a.score,
    );
    return list;
  }
  if (sort === 'rr') {
    list.sort((a, b) => Number(a.late) - Number(b.late) || b.plan.rr1 - a.plan.rr1 || b.score - a.score);
    return list;
  }
  list.sort(
    (a, b) =>
      Number(a.late) - Number(b.late) ||
      b.score - a.score ||
      b.passed - a.passed ||
      Number(b.prime) - Number(a.prime) ||
      b.change24h - a.change24h,
  );
  return list;
}

/* ------------------------------------------------------------------ *
 * 유니버스 — 24h 상승 중인 OKX USDT 무기한 코인(토큰화 주식·지수 제외)
 * ------------------------------------------------------------------ */

export interface PeakShortUniverseRow {
  symbol: string;
  base: string;
  decimals?: number;
  maxLever?: number;
  ticker: Ticker;
}

export interface PeakShortUniverse {
  /** 24h 상승률 상위 후보 — 실제 캔들·펀딩을 조회할 종목 */
  rows: PeakShortUniverseRow[];
  /** OKX USDT 무기한 코인 전체 */
  coinCount: number;
  /** 24h 상승 + 거래대금 기준을 넘은 코인 수(조회 상한과 무관) */
  eligible: number;
  minVolume: number;
}

/** 급등 상단 후보 최소 24h 거래대금 — 얇은 종목은 숏 슬리피지가 커서 뺀다. */
export const PEAK_SHORT_MIN_VOLUME = 1_000_000;
/** 실제 캔들·펀딩을 조회할 최대 종목 수(40~60 범위) */
export const PEAK_SHORT_MAX_CANDIDATES = 50;

/**
 * 탐색 대상 — 24h 등락률이 **양수**이고 거래대금이 `minVolume` 이상인 코인을
 * 상승률 순으로. 급등 상위 40~60개만 캔들을 조회한다(OKX 요청 한도 보호).
 */
export function peakShortUniverse(
  contracts: Contract[],
  tickers: Ticker[],
  options: { minVolume?: number; limit?: number } = {},
): PeakShortUniverse {
  const minVolume = options.minVolume ?? PEAK_SHORT_MIN_VOLUME;
  const limit = Math.max(1, options.limit ?? PEAK_SHORT_MAX_CANDIDATES);
  const tickerBySymbol = new Map(tickers.map((t) => [t.symbol, t]));
  const coins = contracts.filter((c) => c.asset === 'crypto');
  const eligible: PeakShortUniverseRow[] = [];
  for (const c of coins) {
    const t = tickerBySymbol.get(c.symbol);
    if (!t || !(t.last > 0)) continue;
    if (!(t.quoteVolume >= minVolume)) continue;
    if (!(t.change24h > 0)) continue;
    eligible.push({ symbol: c.symbol, base: c.base, decimals: c.decimals, maxLever: c.maxLever, ticker: t });
  }
  eligible.sort((a, b) => b.ticker.change24h - a.ticker.change24h || b.ticker.quoteVolume - a.ticker.quoteVolume);
  return {
    rows: eligible.slice(0, limit),
    coinCount: coins.length,
    eligible: eligible.length,
    minVolume,
  };
}

/* ------------------------------------------------------------------ *
 * 작은 수학 도구
 * ------------------------------------------------------------------ */

const mean = (values: number[]): number => {
  const clean = values.filter((v) => Number.isFinite(v));
  return clean.length ? clean.reduce((a, b) => a + b, 0) / clean.length : 0;
};

const pct = (a: number, b: number): number => (b > 0 && Number.isFinite(a) && Number.isFinite(b) ? (a / b - 1) * 100 : 0);

const signed = (v: number, digits = 1): string => `${v > 0 ? '+' : ''}${v.toFixed(digits)}`;

function usdCompact(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '$0';
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

/** 거래량 가중 평균가(VWAP) — 기초자산 거래량 기준 */
export function vwapOf(candles: Candle[]): number {
  let pv = 0;
  let vol = 0;
  for (const b of candles) {
    const typical = (b.h + b.l + b.c) / 3;
    const v = Number.isFinite(b.v) ? b.v : 0;
    if (!(v > 0) || !(typical > 0)) continue;
    pv += typical * v;
    vol += v;
  }
  return vol > 0 ? pv / vol : 0;
}

/** 지역 고점(스윙 하이) 인덱스 — 좌우 `width` 봉 안에서 최고인 봉 */
export function swingHighIndexes(candles: Candle[], lookback: number, width = 2): number[] {
  const n = candles.length;
  const start = Math.max(width, n - lookback);
  const out: number[] = [];
  for (let i = start; i < n - width; i++) {
    const hi = candles[i].h;
    let isMax = true;
    for (let j = i - width; j <= i + width; j++) {
      if (j === i || j < 0 || j >= n) continue;
      if (candles[j].h > hi * (1 + 1e-9)) {
        isMax = false;
        break;
      }
    }
    if (isMax) out.push(i);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 점수 계산
 * ------------------------------------------------------------------ */

/**
 * 고점 숏 6요건을 점수화하고 매매 플랜을 만든다.
 * 데이터가 부족하면(120봉 미만 등) null — 화면은 그 종목을 "데이터 부족"으로 따로 센다.
 */
export function scorePeakShort(input: PeakShortInput): PeakShortPick | null {
  const c = input.candles1h;
  const n = c.length;
  if (n < 120) return null;
  const t = input.ticker;
  const price = t.last > 0 ? t.last : c[n - 1].c;
  if (!(price > 0)) return null;

  const closes = c.map((x) => x.c);
  const highs = c.map((x) => x.h);
  const lows = c.map((x) => x.l);
  const vols = c.map((x) => x.v);
  const decimals = input.decimals;
  const change24h = Number.isFinite(t.change24h) ? t.change24h : 0;
  const change12h = n >= 13 ? pct(price, closes[n - 13]) : change24h;

  /* 고점·이격 기준 */
  const bol = Math.max(0, n - 140);
  const hi140 = Math.max(...highs.slice(bol));
  const lo140 = Math.min(...lows.slice(bol));
  const range = hi140 - lo140;
  const pos = range > 0 ? (price - lo140) / range : 0.5; // 0 = 바닥 · 1 = 고점
  const peak = Math.max(...highs.slice(Math.max(0, n - 24)), price);
  const pullbackPct = peak > 0 ? ((peak - price) / peak) * 100 : 0;
  const legLow = Math.min(...lows.slice(Math.max(0, n - 48)));
  const legPct = legLow > 0 ? pct(peak, legLow) : 0;

  /* ---------- ① 급등 이격 과열 — 12/24h 급등 + EMA20·VWAP 상방 과이격 ---------- */
  const ema20 = ema(closes, 20)[n - 1];
  const emaGap = ema20 > 0 ? pct(price, ema20) : 0;
  const vwap24 = vwapOf(c.slice(Math.max(0, n - 24)));
  const vwapGap = vwap24 > 0 ? pct(price, vwap24) : 0;
  // 24h 와 12h 중 강한 쪽을 쓴다(짧게 급등한 코인도 잡는다) — 6%에서 0, 26%에서 1
  const pumpBasis = Math.max(change24h, change12h * 1.35);
  const pumpCredit = clamp((pumpBasis - 6) / 20, 0, 1);
  const emaCredit = clamp((emaGap - 1.5) / 7.5, 0, 1);
  const vwapCredit = clamp((vwapGap - 0.8) / 6, 0, 1);
  const stretchCredit = clamp(0.5 * pumpCredit + 0.28 * emaCredit + 0.22 * vwapCredit, 0, 1);
  const stretchPass = (change24h >= 8 || change12h >= 7) && (emaGap >= 2 || vwapGap >= 1.5);
  const surgeStretch: PeakShortReq = {
    key: 'surgeStretch',
    no: 1,
    label: '급등 이격',
    weight: WEIGHT.surgeStretch,
    credit: stretchCredit,
    state: stateOf(stretchCredit, stretchPass),
    value: `24h ${signed(change24h, 1)}%`,
    detail: `24h ${signed(change24h, 1)}% · 12h ${signed(change12h, 1)}% · EMA20 대비 ${signed(emaGap, 1)}% · 24h VWAP 대비 ${signed(vwapGap, 1)}%`,
    headline: `24h ${signed(change24h, 0)}% 급등 · EMA20 ${signed(emaGap, 1)}% 과이격`,
  };

  /* ---------- ② 고점 꺾임·스윕 — 윗꼬리(슈팅스타)·직전 고점 스윕·음봉 장악 ---------- */
  //  · 신호는 최근 6봉(6시간) 안의 꺾임만 인정한다 — 오래된 꼬리를 '지금 꺾임'으로 세지 않는다.
  const tailFrom = Math.max(0, n - 6);
  const priorHighFrom = Math.max(0, n - 30);
  const priorHighTo = Math.max(priorHighFrom + 1, n - 6);
  const priorHigh = Math.max(...highs.slice(priorHighFrom, priorHighTo));
  let swept = false;
  let sweepDepth = 0;
  let star = false;
  let starWick = 0;
  let engulf = false;
  let rejectBar = -1;
  for (let i = tailFrom; i < n; i++) {
    const b = c[i];
    const rng = b.h - b.l;
    const upper = b.h - Math.max(b.o, b.c);
    const body = Math.abs(b.c - b.o);
    // 유동성 스윕 — 직전 고점을 0.3% 이상 찌른 뒤 종가로 되돌아 내려옴(유의미한 스윕만)
    if (Number.isFinite(priorHigh) && b.h > priorHigh * 1.003 && b.c < priorHigh * 0.999) {
      swept = true;
      sweepDepth = Math.max(sweepDepth, pct(b.h, priorHigh));
      rejectBar = i;
    }
    // 슈팅스타 — 긴 윗꼬리(가격의 0.5% 이상) + 작은 몸통 + 종가가 봉 하단
    if (rng > 0 && upper >= Math.max(body * 1.8, rng * 0.5) && b.c <= b.o + rng * 0.22 && upper >= b.h * 0.005) {
      if (upper / rng > starWick) {
        starWick = upper / rng;
        star = true;
        rejectBar = i;
      }
    }
  }
  // 음봉 장악 — 직전 양봉을 다음 음봉이 통째로 덮는다.
  //  · 잡음 제거: 두 봉 모두 의미 있는 몸통(0.25% 이상)이어야 한다 — 횡보의 ±0.1% 봉을 '장악'으로 세지 않는다.
  for (let i = Math.max(1, n - 6); i < n; i++) {
    const a = c[i - 1];
    const b = c[i];
    const bodyA = a.c - a.o;
    const bodyB = b.o - b.c;
    if (
      a.c > a.o &&
      b.c < b.o &&
      b.o >= a.c * 0.999 &&
      b.c <= a.o * 1.001 &&
      bodyA >= a.o * 0.004 &&
      bodyB >= b.o * 0.0035
    ) {
      engulf = true;
      rejectBar = i;
    }
  }
  // 15m 꺾임 확인 — 3시간 안의 윗꼬리·스윕이면 신용도를 더한다(정밀 확인)
  const c15 = input.candles15m ?? [];
  let intradayChecked = false;
  let m15Reject = false;
  if (c15.length >= 40) {
    intradayChecked = true;
    const m = c15.length;
    const prior15 = Math.max(...c15.slice(Math.max(0, m - 40), Math.max(1, m - 12)).map((x) => x.h));
    for (let i = Math.max(0, m - 12); i < m; i++) {
      const b = c15[i];
      const rng = b.h - b.l;
      const upper = b.h - Math.max(b.o, b.c);
      const body = Math.abs(b.c - b.o);
      const sweep15 = Number.isFinite(prior15) && b.h > prior15 * 1.001 && b.c < prior15;
      const star15 = rng > 0 && upper >= Math.max(body * 1.6, rng * 0.45) && b.c <= b.o + rng * 0.3;
      if (sweep15 || star15) m15Reject = true;
    }
  }
  const rejectBase = swept
    ? 0.85 + 0.15 * clamp(sweepDepth / 3, 0, 1)
    : star
      ? 0.62 + 0.38 * clamp((starWick - 0.45) / 0.35, 0, 1)
      : engulf
        ? 0.6
        : 0;
  const rejectCredit = clamp(rejectBase + (m15Reject ? 0.12 : 0), 0, 1);
  const rejectPass = swept || star || engulf;
  const peakRejection: PeakShortReq = {
    key: 'peakRejection',
    no: 2,
    label: '고점 꺾임',
    weight: WEIGHT.peakRejection,
    credit: rejectCredit,
    state: stateOf(rejectCredit, rejectPass),
    value: swept
      ? `스윕 +${sweepDepth.toFixed(1)}%`
      : star
        ? `윗꼬리 ${Math.round(starWick * 100)}%`
        : engulf
          ? '음봉 장악'
          : m15Reject
            ? '15m 꺾임'
            : '없음',
    detail: `${swept ? `직전 고점 ${priorHigh.toPrecision(4)} 위로 ${sweepDepth.toFixed(2)}% 찌른 뒤 종가 복귀` : `직전 고점 ${Number.isFinite(priorHigh) ? priorHigh.toPrecision(4) : '—'} 스윕 없음`} · ${
      star ? `슈팅스타(윗꼬리 비중 ${Math.round(starWick * 100)}%)` : '슈팅스타 없음'
    } · ${engulf ? '음봉 장악 출현' : '음봉 장악 없음'} · 15m ${intradayChecked ? (m15Reject ? '꺾임 확인' : '꺾임 없음') : '미확인'}${
      rejectBar >= 0 ? ` · 신호 ${n - 1 - rejectBar}봉 전` : ''
    }`,
    headline: swept ? `직전 고점 스윕 후 복귀` : star ? `윗꼬리 ${Math.round(starWick * 100)}% 슈팅스타` : engulf ? '음봉 장악' : '꺾임 미확인',
  };

  /* ---------- ③ 모멘텀 과열 — RSI 70+ 후 꺾임 · 하락 다이버전스 ---------- */
  const rsiSeries = rsi(closes, 14);
  const rsiNow = rsiSeries[n - 1];
  const rsiWindow = rsiSeries.slice(Math.max(0, n - 15)).filter((v) => Number.isFinite(v));
  const rsiMax15 = rsiWindow.length ? Math.max(...rsiWindow) : Number.NaN;
  const overbought = Number.isFinite(rsiMax15) && rsiMax15 >= 70;
  const cooled = overbought && Number.isFinite(rsiNow) && rsiNow <= rsiMax15 - 2.5;
  const shighs = swingHighIndexes(c, 45, 2);
  let divergence = false;
  let divGap = 0;
  if (shighs.length >= 2) {
    const i2 = shighs[shighs.length - 1];
    const i1 = [...shighs].reverse().find((i) => i2 - i >= 4);
    if (i1 != null && n - 1 - i2 <= 20) {
      const r1 = rsiSeries[i1];
      const r2 = rsiSeries[i2];
      const higherHigh = highs[i2] >= highs[i1] * 1.001;
      const lowerRsi = Number.isFinite(r1) && Number.isFinite(r2) && r2 <= r1 - 1.5;
      divergence = higherHigh && lowerRsi;
      divGap = Number.isFinite(r1) && Number.isFinite(r2) ? r2 - r1 : 0;
    }
  }
  const rsiCredit = divergence
    ? 0.85 + 0.15 * clamp(Math.abs(divGap) / 8, 0, 1)
    : cooled
      ? clamp(0.5 + (rsiMax15 - rsiNow) / 25, 0, 0.85)
      : overbought
        ? 0.35
        : 0.08;
  const rsiExhaustion: PeakShortReq = {
    key: 'rsiExhaustion',
    no: 3,
    label: '모멘텀 과열',
    weight: WEIGHT.rsiExhaustion,
    credit: rsiCredit,
    state: stateOf(rsiCredit, divergence || cooled),
    value: divergence
      ? `다이버전스 -${Math.abs(divGap).toFixed(0)}`
      : `RSI ${Number.isFinite(rsiNow) ? rsiNow.toFixed(0) : '—'} (최고 ${Number.isFinite(rsiMax15) ? rsiMax15.toFixed(0) : '—'})`,
    detail: `1H RSI ${Number.isFinite(rsiNow) ? rsiNow.toFixed(1) : '—'} · 최근 15봉 최고 ${Number.isFinite(rsiMax15) ? rsiMax15.toFixed(1) : '—'} · ${
      divergence
        ? `하락 다이버전스 — 가격 고점은 높아졌는데 RSI 고점은 ${Math.abs(divGap).toFixed(1)}p 낮음`
        : cooled
          ? `과매수(70+) 진입 후 ${(rsiMax15 - rsiNow).toFixed(1)}p 꺾임`
          : overbought
            ? '과매수지만 아직 꺾임 없음'
            : '과매수 아님'
    }`,
    headline: divergence ? `RSI 하락 다이버전스(-${Math.abs(divGap).toFixed(0)}p)` : cooled ? `RSI ${rsiNow.toFixed(0)} 과매수 꺾임` : 'RSI 과열 미확인',
  };

  /* ---------- ④ 거래량 클라이맥스 — 고점 거래량 폭발 후 매수 둔화 · 음봉 우위 ---------- */
  const avgVol20 = mean(vols.slice(Math.max(0, n - 21), Math.max(1, n - 1)));
  let climaxVol = 0;
  let climaxIdx = -1;
  for (let i = Math.max(0, n - 12); i < n; i++) {
    if (vols[i] > climaxVol) {
      climaxVol = vols[i];
      climaxIdx = i;
    }
  }
  const volSpike = avgVol20 > 0 ? climaxVol / avgVol20 : 0;
  const recent6 = c.slice(Math.max(0, n - 6));
  const greenVol6 = recent6.filter((b) => b.c >= b.o).reduce((a, b) => a + b.v, 0);
  const redVol6 = recent6.filter((b) => b.c < b.o).reduce((a, b) => a + b.v, 0);
  const last3Vol = c.slice(Math.max(0, n - 3)).reduce((a, b) => a + b.v, 0);
  // 클라이맥스 봉 이후 3봉 합이 그 1봉의 2.2배 미만이면 후속 거래가 식은 것
  const climaxFaded = climaxIdx >= 0 && climaxIdx < n - 1 && last3Vol < climaxVol * 2.2;
  const redDominant = greenVol6 > 0 && redVol6 >= greenVol6 * 0.9;
  const lastRed = c[n - 1].c < c[n - 1].o;
  const volumeCredit = clamp(
    0.4 * clamp((volSpike - 1.2) / 2.5, 0, 1) +
      0.35 * clamp(redVol6 / Math.max(1, greenVol6), 0, 1) +
      0.25 * (climaxFaded && (redDominant || lastRed) ? 1 : 0),
    0,
    1,
  );
  const volumePass = volSpike >= 1.6 && climaxFaded && (redDominant || lastRed);
  const volumeClimax: PeakShortReq = {
    key: 'volumeClimax',
    no: 4,
    label: '거래량 소진',
    weight: WEIGHT.volumeClimax,
    credit: volumeCredit,
    state: stateOf(volumeCredit, volumePass),
    value: `×${volSpike.toFixed(1)}${climaxFaded ? ' 둔화' : ''}`,
    detail: `최근 12봉 최대 거래량 ${usdCompact(climaxVol)} = 20봉 평균 ×${volSpike.toFixed(2)} · 최근 6봉 양봉 ${usdCompact(greenVol6)} / 음봉 ${usdCompact(redVol6)} · ${
      climaxFaded ? `클라이맥스 후 3봉 거래량 ${usdCompact(last3Vol)}로 둔화` : '후속 거래량 아직 살아 있음'
    }${lastRed ? ' · 마지막 봉 음봉' : ''}`,
    headline: `거래량 ×${volSpike.toFixed(1)} 클라이맥스${climaxFaded ? ' 후 매수 둔화' : ''}`,
  };

  /* ---------- ⑤ 펀딩 롱 과열 — +0.02%/8h 이상 ---------- */
  const funding = input.funding8h;
  const fundingKnown = funding != null && Number.isFinite(funding);
  const fundingCredit = !fundingKnown
    ? 0.3
    : funding >= 0.03
      ? 1
      : funding >= 0.02
        ? 0.85
        : funding >= 0.01
          ? 0.55
          : funding >= 0
            ? 0.3
            : 0.1;
  const fundingHeat: PeakShortReq = fundingKnown
    ? {
        key: 'fundingHeat',
        no: 5,
        label: '펀딩 과열',
        weight: WEIGHT.fundingHeat,
        credit: fundingCredit,
        state: stateOf(fundingCredit, (funding as number) >= 0.02),
        value: `펀딩 ${signed(funding as number, 3)}%`,
        detail: `8시간 환산 펀딩 ${signed(funding as number, 3)}% — ${
          (funding as number) >= 0.02 ? '롱이 비용을 물며 쏠림(청산·조정 압력)' : (funding as number) >= 0 ? '롱 우위지만 과열은 아님' : '숏이 비용 부담(롱 과열 아님)'
        }`,
        headline: (funding as number) >= 0.02 ? `펀딩 +${(funding as number).toFixed(3)}% 롱 과열` : '펀딩 과열 없음',
      }
    : {
        key: 'fundingHeat',
        no: 5,
        label: '펀딩 과열',
        weight: WEIGHT.fundingHeat,
        // 펀딩을 못 받았으면 0% 로 단정하지 않는다 — 중립(부분)으로 두고 통과로 세지 않는다.
        credit: 0.3,
        state: 'partial',
        value: '확인 불가',
        detail: 'OKX 펀딩비를 받지 못해 롱 쏠림을 확인할 수 없습니다(0% 로 간주하지 않음)',
        headline: '펀딩 정보 없음',
      };

  /* ---------- ⑥ 단독 급등 회귀 — BTC 대비 과도한 아웃퍼폼 ---------- */
  const btc = input.btc1h ?? [];
  const btc24 = btc.length >= 25 ? pct(btc[btc.length - 1].c, btc[btc.length - 25].c) : Number.NaN;
  const btcKnown = Number.isFinite(btc24);
  const excess = change24h - (btcKnown ? btc24 : 0);
  const soloCredit = btcKnown ? clamp((excess - 4) / 16, 0, 1) : 0.3;
  const soloPump: PeakShortReq = {
    key: 'soloPump',
    no: 6,
    label: '단독 급등',
    weight: WEIGHT.soloPump,
    credit: soloCredit,
    state: stateOf(soloCredit, btcKnown && excess >= 8),
    value: btcKnown ? `BTC ${signed(excess, 1)}%p` : 'BTC 미확인',
    detail: btcKnown
      ? `24h ${signed(change24h, 1)}% vs BTC ${signed(btc24, 1)}% → 아웃퍼폼 ${signed(excess, 1)}%p`
      : 'BTC 1시간봉을 받지 못해 상대 강도를 확인할 수 없습니다',
    headline: btcKnown ? `BTC 대비 ${signed(excess, 0)}%p 단독 급등` : 'BTC 비교 미확인',
  };

  const reqs = [surgeStretch, peakRejection, rsiExhaustion, volumeClimax, fundingHeat, soloPump];
  const rawScore = reqs.reduce((sum, r) => sum + r.weight * r.credit, 0);
  // 고점에서 이미 밀린 만큼 총점을 깎는다(최대 -50%) — 늦은 숏은 순위에서 밀리고 prime 이 되지 않는다.
  const lateHeat = clamp((pullbackPct - 4) / 8, 0, 1);
  const late = lateHeat >= 0.55;
  const score = Math.round(rawScore * (1 - 0.5 * lateHeat));
  const passed = reqs.filter((r) => r.state === 'pass').length;

  /* ---------- 매매 플랜 (숏) ---------- */
  const atr14 = atr(c, 14)[n - 1];
  const atrValue = Number.isFinite(atr14) && atr14 > 0 ? atr14 : price * 0.012;
  const atrPct = (atrValue / price) * 100;

  // 손절 = 직전 고점 + ATR 버퍼(절반). 너무 좁으면 0.4%, 너무 넓으면(10% 초과) 상한에서 자른다.
  let stop = peak + atrValue * 0.5;
  let stopBasis: PeakShortPlan['stopBasis'] = 'peak';
  if (!(stop > price * 1.004)) {
    stop = price * 1.004;
    stopBasis = 'floor';
  }
  if ((stop - price) / price > 0.1) {
    stop = price * 1.1;
    stopBasis = 'cap';
  }
  const risk = Math.max(1e-12, stop - price);

  // 목표 = 급등 레그(고점 − 48봉 최저)의 되돌림. 가까운 순: EMA20 → 0.382 → 0.5.
  const leg = Math.max(peak - legLow, price * 0.01);
  const fib382 = peak - leg * 0.382;
  const fib500 = peak - leg * 0.5;
  const fib618 = peak - leg * 0.618;
  const emaTarget = ema20 > 0 && ema20 < price * 0.997 ? ema20 : Number.NaN;
  const levels: Array<{ price: number; basis: PeakShortPlan['tp1Basis'] }> = [];
  if (Number.isFinite(emaTarget)) levels.push({ price: emaTarget, basis: 'ema20' });
  if (fib382 < price * 0.995) levels.push({ price: fib382, basis: 'fib382' });
  if (fib500 < price * 0.99) levels.push({ price: fib500, basis: 'fib500' });
  levels.sort((a, b) => b.price - a.price);
  let tp1 = levels[0]?.price ?? price * 0.99;
  let tp1Basis: PeakShortPlan['tp1Basis'] = levels[0]?.basis ?? 'minRR';
  let rr1 = (price - tp1) / risk;
  // 손익비가 1.3R 미만이면 한 단계 더 깊은 목표로 내린다(얕은 목표는 수수료에 잠긴다).
  if (rr1 < 1.3 && levels[1]) {
    tp1 = levels[1].price;
    tp1Basis = levels[1].basis;
    rr1 = (price - tp1) / risk;
  }
  if (rr1 < 1.2) {
    tp1 = price - Math.max(risk * 1.5, price * 0.01);
    tp1Basis = 'minRR';
    rr1 = (price - tp1) / risk;
  }
  // 2차 목표 = 0.618 되돌림. 1차보다 얕아지면 1차 아래로 더 내린다.
  let tp2 = fib618;
  let tp2Basis: PeakShortPlan['tp2Basis'] = 'fib618';
  if (!(tp2 < tp1 * 0.999)) {
    tp2 = tp1 - Math.max((price - tp1) * 0.6, risk);
    tp2Basis = 'ext';
  }
  if (!(tp2 > 0)) tp2 = tp1 * 0.95;
  const rr2 = Math.max(0, (price - tp2) / risk);

  const riskPct = (risk / price) * 100;
  const tp1Pct = ((price - tp1) / price) * 100;
  const tp2Pct = ((price - tp2) / price) * 100;
  const peakPct = ((peak - price) / price) * 100;
  const qualityWinRate = clamp(46 + (score - 70) * 0.4, 46, 68);
  const rec = recommendLeverage(
    { entry: price, stop, target: tp1, winRate: qualityWinRate, rr: rr1 },
    input.equity ?? null,
    input.maxLever ?? null,
  );

  const plan: PeakShortPlan = {
    entry: price,
    stop,
    tp1,
    tp2,
    rr1,
    rr2,
    riskPct,
    tp1Pct,
    tp2Pct,
    stopBasis,
    tp1Basis,
    tp2Basis,
    atrPct,
    peakPct,
    leverage: rec.leverage,
    safeMax: rec.safeMax,
    levNote: rec.note,
  };

  const warnings: string[] = [];
  if (late) warnings.push(`고점에서 이미 ${pullbackPct.toFixed(1)}% 밀렸습니다 — 늦은 숏은 손익비가 급격히 나빠집니다`);
  if (stopBasis === 'cap') warnings.push(`고점이 너무 멀어 손절 폭을 ${riskPct.toFixed(1)}%에서 잘랐습니다(고점 +${peakPct.toFixed(1)}%)`);
  if (rr1 < 1.3) warnings.push(`TP1 손익비 ${rr1.toFixed(1)}R — 목표 여유가 적습니다(분할 익절 권장)`);
  if (atrPct >= 5) warnings.push(`변동성 큼(1H ATR ${atrPct.toFixed(1)}%) — 수량을 줄이세요`);
  if (!fundingKnown) warnings.push('펀딩비를 확인하지 못했습니다 — 롱 쏠림(청산 압력)은 반영되지 않았습니다');
  if (pullbackPct <= 0.2) warnings.push('아직 고점을 갱신 중입니다 — 꺾임 확인 전에는 진입을 서두르지 마세요');
  if (change24h >= 60) warnings.push(`24h +${change24h.toFixed(0)}% 폭등 종목 — 거래소 공지·상장 이슈를 먼저 확인하세요`);

  const tags: string[] = [];
  for (const f of PEAK_SHORT_FILTERS) {
    if (f.req && reqs.find((r) => r.key === f.req)?.state === 'pass') tags.push(f.key);
  }
  if (score >= PEAK_SHORT_HIGH_SCORE) tags.push('high');

  const headline =
    [...reqs]
      .filter((r) => r.credit >= 0.4)
      .sort((a, b) => b.credit * b.weight - a.credit * a.weight)
      .slice(0, 3)
      .map((r) => r.headline)
      .join(' · ') || '고점 꺾임 요건이 적습니다 — 차순위 후보로만 참고하세요';

  return {
    symbol: input.symbol,
    base: input.base,
    price,
    change24h,
    change12h,
    quoteVolume: t.quoteVolume,
    funding8h: fundingKnown ? (funding as number) : null,
    score,
    passed,
    reqs,
    headline,
    warnings,
    plan,
    // '고점 숏' 이라는 이름에 맞게 ② 고점 꺾임을 유망 조건에 포함한다.
    prime: passed >= 4 && !late && score >= 65 && peakRejection.state === 'pass' && plan.rr1 >= 1.3,
    late,
    lateHeat,
    rangePosPct: pos * 100,
    peak,
    pullbackPct,
    legPct,
    qualityWinRate,
    tags,
    bars: n,
    intradayChecked,
    decimals,
    analyzedAt: Date.now(),
  };
}

/* ------------------------------------------------------------------ *
 * 복사·주문 연동
 * ------------------------------------------------------------------ */

/**
 * 복사·주문에 쓰는 가격 문자열 — 천단위 콤마 없이(거래소 입력칸은 콤마를 거절한다),
 * 거래소 자리수(decimals)가 있으면 그대로, 없으면 금액대별 유효 자리로 쓴다.
 */
export function peakShortPrice(v: number, decimals?: number): string {
  if (!Number.isFinite(v)) return '';
  if (decimals != null) return v.toFixed(Math.max(0, Math.min(8, Math.round(decimals))));
  const abs = Math.abs(v);
  if (abs >= 1000) return v.toFixed(1);
  if (abs >= 1) return v.toFixed(2);
  if (abs >= 0.01) return v.toFixed(4);
  if (abs >= 0.0001) return v.toFixed(6);
  return v.toFixed(8);
}

/** 복사·주문용 플랜 문자열 — 카드의 '복사'와 원클릭 숏 주문이 같은 값을 쓴다. */
export function peakShortPlanLines(pick: PeakShortPick): {
  entry: string;
  tp1: string;
  tp2: string;
  stop: string;
  rr: string;
  text: string;
} {
  const entry = peakShortPrice(pick.plan.entry, pick.decimals);
  const tp1 = peakShortPrice(pick.plan.tp1, pick.decimals);
  const tp2 = peakShortPrice(pick.plan.tp2, pick.decimals);
  const stop = peakShortPrice(pick.plan.stop, pick.decimals);
  const rr = `1 : ${pick.plan.rr1.toFixed(1)}`;
  return {
    entry,
    tp1,
    tp2,
    stop,
    rr,
    text: `${pick.base} 고점 숏 ${pick.score}점(${pick.passed}/6)\n숏 진입 ${entry} · TP1 ${tp1} · TP2 ${tp2} · 손절 ${stop} · 손익비 ${rr} · ${pick.plan.leverage}x`,
  };
}

/**
 * 원클릭 주문용 시그널 — 고점 숏 플랜(진입·TP1·손절·손익비)을 그대로 옮긴다.
 * `target` 은 1차 목표(TP1)다. 자동매매 게이트(최소 승률·손익비·중복·포지션 수)는 그대로 적용된다.
 */
export function peakShortSignal(pick: PeakShortPick, extra: { priceEndStep?: number } = {}): Signal {
  const tf: TF = '1H';
  return {
    id: `peak-short-${pick.symbol}-${Math.round(pick.analyzedAt / 60000)}`,
    symbol: pick.symbol,
    base: pick.base,
    asset: 'crypto',
    tf,
    side: 'short',
    strategyId: 'peak-short',
    strategyName: '고점 숏 탐지기 · 고점 꺾임 6요건',
    strategyShort: '고점 숏',
    star: 4,
    entry: pick.plan.entry,
    stop: pick.plan.stop,
    target: pick.plan.tp1,
    eq: pick.plan.entry,
    rr: pick.plan.rr1,
    remainingRR: pick.plan.rr1,
    currentR: 0,
    price: pick.price,
    changePct: 0,
    progress: 0,
    state: 'open',
    detectedAt: pick.analyzedAt,
    barsSince: 0,
    winRate: pick.qualityWinRate,
    // 고점 점수를 승률 등가값으로 환산한 값이다(전수 백테스트 승률 아님).
    winRateBasis: 'market',
    strategyExp: 0,
    strategyRR: pick.plan.rr1,
    leverage: pick.plan.leverage,
    levRoi: 0,
    candles: [],
    detectedIdx: 0,
    tags: ['고점 숏', '고점 꺾임', ...pick.tags],
    fundingRate: pick.funding8h ?? 0,
    quoteVolume: pick.quoteVolume,
    decimals: pick.decimals,
    priceEndStep: extra.priceEndStep,
  };
}
