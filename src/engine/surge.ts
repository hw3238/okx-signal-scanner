/**
 * 🎯 급등 탐색기 엔진 — **진짜 바닥권 반전(Bottom Reversal)** 을 찾는다.
 *
 * 원칙
 *  1) 모든 수치는 OKX 공개 API(티커 · 펀딩비 · 미결제약정 · 1H/4H 캔들)에서만 나온다.
 *     (v1.3.0 — 유니버스: 메이저·스테이블 제외 알트 전 종목. 차트 밖 수급은 `suspiciousFlow.ts` 가 붙이며 점수·정렬에는 더하지 않는다.)
 *     가짜·추정 데이터는 쓰지 않고, 데이터가 모자라면 그 코인은 결과에서 뺀다.
 *  2) 6가지 바닥 요건을 각각 **점수(0~1 신용도) + Pass/부분/Fail + 수치 근거**로 남긴다.
 *     총점 = Σ(요건 가중치 × 신용도) = 100점 만점. 화면은 항상 "왜 이 점수인지"를 같이 보여준다.
 *  3) 이미 급등했거나 고점권에 있는 자리는 **과감히 감점·배제**한다(추격 금지).
 *     사용자가 원한 것은 추격이 아니라 **바닥에서의 선제 진입**이다.
 *  4) 매매 플랜(진입·목표·손절·손익비·레버리지)은 화면이 아니라 여기서 한 번만 계산한다
 *     → 카드·복사·원클릭 주문이 같은 숫자를 쓴다(`scripts/surge-check.ts`가 경계값을 검증).
 *
 * 6요건 (가중치 합 100)
 *   ① 바닥 구간 위치      bottomZone       22 — 최근 140봉 하위 25~30% + 이동평균 하단 이격
 *   ② 유동성 스윕·아래꼬리 liquiditySweep  20 — 직전 저점 스윕 후 회복 · 이중바닥 · 지지 방어
 *   ③ RSI 바닥 반전       rsiReversal      20 — 과매도(≤35) 탈출 · 상승 다이버전스
 *   ④ 투매 소화·매집 거래량 volumeAbsorption 18 — 저점 부근 음봉 소화 + 양봉 전환 + 거래량 유입
 *   ⑤ 숏 과밀·숏스퀴즈 연료 shortSqueeze    10 — 음수 펀딩비 · OI 축적(현물은 확인 불가 처리)
 *   ⑥ 구조적 손익비        rrSetup          10 — 비추격 + 직전 스윙 저점 손절 + 2.5R 이상 목표
 */
import type { Candle, Contract, Signal, TF, Ticker } from './types';
import { atr, clamp, ema, rsi } from './indicators';
import { recommendLeverage } from '../lib/profile';
import {
  EMPTY_FLOW,
  SUSPICIOUS_MAX_BONUS,
  type SuspiciousFlow,
  type SuspiciousSignal,
} from './suspiciousFlow';

/* ------------------------------------------------------------------ *
 * 6요건 정의
 * ------------------------------------------------------------------ */

export type SurgeReqKey =
  | 'bottomZone'
  | 'liquiditySweep'
  | 'rsiReversal'
  | 'volumeAbsorption'
  | 'shortSqueeze'
  | 'rrSetup';
/** pass = 요건 충족 · partial = 절반쯤(부분 점수) · fail = 미충족 */
export type SurgeReqState = 'pass' | 'partial' | 'fail';

export interface SurgeReq {
  key: SurgeReqKey;
  /** 카드에 붙는 ①~⑥ 순번 */
  no: number;
  label: string;
  /** 100점 만점에서 이 요건이 차지하는 점수 */
  weight: number;
  /** 0~1 신용도 — 총점은 가중치 × 신용도의 합 */
  credit: number;
  state: SurgeReqState;
  /** 배지에 붙는 짧은 수치 (예: `하위 8%`) */
  value: string;
  /** 수치 근거 한 줄 */
  detail: string;
  /** 핵심 추천 사유에 들어가는 문장 조각 */
  headline: string;
}

/** 요건 순서·이름·가중치(합 100점) — 화면·테스트가 같은 표를 본다. */
export const SURGE_REQ_META: Array<{ key: SurgeReqKey; no: number; label: string; weight: number }> = [
  { key: 'bottomZone', no: 1, label: '바닥 구간 위치', weight: 22 },
  { key: 'liquiditySweep', no: 2, label: '유동성 스윕', weight: 20 },
  { key: 'rsiReversal', no: 3, label: 'RSI 바닥 반전', weight: 20 },
  { key: 'volumeAbsorption', no: 4, label: '투매 소화·매집', weight: 18 },
  { key: 'shortSqueeze', no: 5, label: '숏 과밀 연료', weight: 10 },
  { key: 'rrSetup', no: 6, label: '구조적 손익비', weight: 10 },
];

export const SURGE_MAX_SCORE = SURGE_REQ_META.reduce((a, r) => a + r.weight, 0);

/**
 * 요건 상태 — pass 는 **각 요건의 규칙**(예: 140봉 하위 30% 이내)을 충족했다는 뜻이고,
 * 신용도(credit)는 그 충족이 얼마나 강한지를 0~1로 담아 점수에 반영한다.
 */
const PARTIAL_CREDIT = 0.35;

function stateOf(credit: number, pass: boolean): SurgeReqState {
  if (pass) return 'pass';
  return credit >= PARTIAL_CREDIT ? 'partial' : 'fail';
}

const WEIGHT = Object.fromEntries(SURGE_REQ_META.map((r) => [r.key, r.weight])) as Record<SurgeReqKey, number>;

/* ------------------------------------------------------------------ *
 * 입력·출력
 * ------------------------------------------------------------------ */

export interface SurgeInput {
  symbol: string;
  base: string;
  /** 1시간봉 — 최소 140봉(140봉 바닥 구간 + RSI/EMA 워밍업) */
  candles1h: Candle[];
  /** 4시간봉 — 있으면 RSI 확인에 쓴다. 없으면 '미확인' 중립 처리 */
  candles4h?: Candle[] | null;
  /** 실시간 티커 — 현재가·24h 등락·거래대금·펀딩비·미결제약정 */
  ticker: Ticker;
  btc1h?: Candle[] | null;
  decimals?: number;
  maxLever?: number;
  equity?: number | null;
  /**
   * 펀딩비·미결제약정을 실제로 받을 수 있는 출처인가(선물).
   * 바이낸스 **현물** 데이터에는 둘 다 없으므로 ⑤ 숏 과밀을 '확인 불가'로 두고 점수를 주지 않는다
   * (없는 값을 0 으로 읽어 "펀딩 0% → 숏이 비용 부담"으로 통과시키면 거짓 근거가 된다).
   */
  fundingAvailable?: boolean;
}

export interface SurgePlan {
  entry: number;
  stop: number;
  target: number;
  /** 목표가 손익비 — **최소 2.5R**, 반등 저항이 더 멀면 그 저항까지(최대 6R) */
  rr: number;
  /** 손절 폭(%) */
  riskPct: number;
  /** 목표까지 거리(%) */
  rewardPct: number;
  /** 손절가를 무엇으로 잡았는지 — 직전 스윙 저점/바닥 하한/ATR/상한 */
  stopBasis: 'swing' | 'floor' | 'atr' | 'cap';
  /** 목표가의 근거 — 구조 저항 / 최소 2.5R */
  targetBasis: 'resistance' | 'minRR';
  /** 1H ATR14 비율(%) */
  atrPct: number;
  /** 직전 10봉 스윙 저점 거리(%) */
  swingPct: number;
  leverage: number;
  /** 청산 안전마진 상한 */
  safeMax: number;
  /** 레버리지 근거 문구 */
  levNote: string;
}

export interface SurgePick {
  symbol: string;
  base: string;
  /** 현재가(티커) */
  price: number;
  change24h: number;
  quoteVolume: number;
  fundingRate: number;
  /** 0~100 — 6요건 점수(추격 감점 반영). 🐋 수상한 거래 참고 점수를 **더하지 않은** 급등 점수 */
  score: number;
  /** 🐋 수상한 거래 점수 0~100 (표시용) */
  suspiciousScore: number;
  /** 🐋 수상한 거래 **참고 점수** 0~15 — 카드에만 "참고 점수 +N (정렬 미반영)" 으로 표기. score·정렬에는 더하지 않는다 */
  suspiciousBonus: number;
  /** 🐋 근거 목록(라벨·실제 수치·출처·링크) — 근거가 없으면 빈 배열 */
  suspiciousSignals: SuspiciousSignal[];
  /** 🐋 수상한 거래 필터 통과 여부 */
  hasSuspicious: boolean;
  /** Pass 요건 개수(0~6) */
  passed: number;
  reqs: SurgeReq[];
  /** 핵심 추천 사유 한 줄 */
  headline: string;
  /** 추격 금지 같은 경고 */
  warnings: string[];
  plan: SurgePlan;
  /** 바닥 반전 유망(요건 4개 이상 + 추격 아님 + 55점 이상) */
  prime: boolean;
  /** 추격 위험(고점권·급등·반등 과다) — 화면 배지 */
  chase: boolean;
  /** 추격 열기 0~1 (감점 계수 근거) */
  heat: number;
  /** 140봉 범위에서 현재가의 위치(%) — 0 이 바닥, 100 이 고점 */
  rangePosPct: number;
  /** 바닥에서 반등한 거리(%) */
  reboundPct: number;
  /** 점수를 승률 등가값으로 환산한 품질 지표(실측 승률 아님) */
  qualityWinRate: number;
  /** 필터 태그 */
  tags: string[];
  /** 분석에 쓴 1H 봉 수 */
  bars: number;
  /** 4H RSI까지 확인했는가 */
  htfChecked: boolean;
  decimals?: number;
  analyzedAt: number;
}

/** 급등 탐색기(바닥 반전) 화면 필터 — 마지막 `suspicious` 는 차트가 아니라 수급 근거로 거른다. */
export type SurgeFilter = 'all' | 'sweep' | 'divergence' | 'absorption' | 'short' | 'suspicious';

export const SURGE_FILTERS: Array<{ key: SurgeFilter; label: string; req?: SurgeReqKey }> = [
  { key: 'all', label: '전체' },
  { key: 'sweep', label: '스윕·꼬리', req: 'liquiditySweep' },
  { key: 'divergence', label: 'RSI 반전', req: 'rsiReversal' },
  { key: 'absorption', label: '매집', req: 'volumeAbsorption' },
  { key: 'short', label: '숏 과밀', req: 'shortSqueeze' },
  { key: 'suspicious', label: '🐋 수상한 거래' },
];

/** 필터 통과 — '전체'는 전부, 요건 필터는 해당 요건 Pass, `🐋` 는 수상한 거래 포착만 */
export function matchSurgeFilter(pick: SurgePick, filter: SurgeFilter): boolean {
  if (filter === 'suspicious') return pick.hasSuspicious;
  const meta = SURGE_FILTERS.find((f) => f.key === filter);
  if (!meta?.req) return true;
  return pick.reqs.find((r) => r.key === meta.req)?.state === 'pass';
}

/* ------------------------------------------------------------------ *
 * 유니버스
 * ------------------------------------------------------------------ */

export interface SurgeUniverseRow {
  symbol: string;
  base: string;
  decimals?: number;
  maxLever?: number;
  ticker: Ticker;
}

export interface SurgeUniverse {
  rows: SurgeUniverseRow[];
  /** OKX USDT 무기한 **코인** 선물 전체(토큰화 주식·지수·원자재 제외) */
  coinCount: number;
  /** 대형 메이저·스테이블을 뺀 **실제 추적 종목 수**(= rows.length, limit 없음) */
  eligible: number;
  /** 제외된 대형 메이저 수 (BTC·ETH·SOL …) */
  majorExcluded: number;
  /** 제외된 스테이블·법정화폐 페어 수 */
  stableExcluded: number;
  /** 24h 거래대금이 얇은 종목 수 — 제외하지 않고 카드에 '호가 얇음' 경고만 붙인다 */
  thinCount: number;
}

/**
 * 🚫 급등 탐색기 제외 대상 — **대형 메이저 30종** (COTA OKX v1.3.0 — 비트겟판 v1.7.2 규칙).
 *
 *  · 2026-12-27 OKX 실측: USDT 스왑 코인 288종(instCategory=1) 중 이 30종 + 스테이블 1종(USDC) = 31종을 빼면 알트 257종.
 *  · `1000PEPE` · `1MBABYDOGE` 처럼 계약 단위가 붙은 심볼도 `normalizeSurgeBase` 로 같은 코인으로 본다.
 *  · BTC 1시간봉은 **기준선(시장 방향)으로만** 내부 참조하고 후보 목록에는 올리지 않는다.
 */
export const SURGE_MAJOR_BASES = new Set([
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'DOGE',
  'PEPE',
  'NEAR',
  'UNI',
  'SUI',
  'BNB',
  'BCH',
  'FIL',
  'ADA',
  'LTC',
  'LINK',
  'AVAX',
  'ARB',
  'DOT',
  'INJ',
  'ICP',
  'XLM',
  'HBAR',
  'SHIB',
  'ETC',
  'OP',
  'APT',
  'TRX',
  'ATOM',
  'POL',
  'RENDER',
]);

/** 스테이블·법정화폐 — 가격이 붙박이라 바닥 반전도 급등도 성립하지 않는다. */
export const SURGE_STABLE_BASES = new Set([
  'USDC',
  'USDE',
  'USD1',
  'FDUSD',
  'TUSD',
  'DAI',
  'PYUSD',
  'USDP',
  'USDD',
  'EUR',
  'TRY',
  'BRL',
  'USDT',
]);

/** `1000PEPE` → `PEPE` · `1MBABYDOGE` → `BABYDOGE` — 계약 단위 접두사를 뗀 기초 코인 */
export function normalizeSurgeBase(baseOrSymbol: string): string {
  const up = String(baseOrSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/USDT$/, '');
  const match = /^(1000000|100000|10000|1000|10M|1M|100M|1B)(.+)$/.exec(up);
  return match ? match[2] : up;
}

/** 대형 메이저(또는 스테이블) — 급등 탐색 대상에서 제외 */
export function isSurgeExcluded(baseOrSymbol: string): boolean {
  const base = normalizeSurgeBase(baseOrSymbol);
  return SURGE_MAJOR_BASES.has(base) || SURGE_STABLE_BASES.has(base);
}

/** 24h 거래대금이 이보다 얇으면 카드에 '호가 얇음' 경고 — **탐색에서 빼지는 않는다**(저시총·밈코인 전 종목 추적). */
export const SURGE_THIN_VOLUME = 1_000_000;

/**
 * 탐색 대상 — OKX USDT 무기한 **코인 선물 알트 전 종목**.
 *
 *  · 제외: 대형 메이저(`SURGE_MAJOR_BASES`) · 스테이블(`SURGE_STABLE_BASES`) · 토큰화 주식·지수·원자재·비USDT(계약 목록 단계에서 이미 제거).
 *  · 거래대금 하한($500K)·상위 200컷은 **없다** — 저시총·밈코인까지 전부 rows 에 들어간다(1H 캔들 스캔은 화면이 게이트로 조절).
 *  · 정렬만 거래대금 내림차순 — 굵은 종목부터 스캔해 체감 속도를 높인다.
 */
export function surgeUniverse(
  contracts: Contract[],
  tickers: Ticker[],
  options: { limit?: number } = {},
): SurgeUniverse {
  const limit = options.limit ?? 0;
  const tickerBySymbol = new Map(tickers.map((t) => [t.symbol, t]));
  const coins = contracts.filter((c) => c.asset === 'crypto');
  const rows: SurgeUniverseRow[] = [];
  let majorExcluded = 0;
  let stableExcluded = 0;
  let thinCount = 0;
  for (const c of coins) {
    const base = c.base || c.symbol.replace(/USDT$/, '');
    if (SURGE_MAJOR_BASES.has(normalizeSurgeBase(base))) {
      majorExcluded += 1;
      continue;
    }
    if (SURGE_STABLE_BASES.has(normalizeSurgeBase(base))) {
      stableExcluded += 1;
      continue;
    }
    const t = tickerBySymbol.get(c.symbol);
    if (!t || !(t.last > 0)) continue;
    if ((t.quoteVolume ?? 0) < SURGE_THIN_VOLUME) thinCount += 1;
    rows.push({ symbol: c.symbol, base, decimals: c.decimals, maxLever: c.maxLever, ticker: t });
  }
  rows.sort((a, b) => b.ticker.quoteVolume - a.ticker.quoteVolume);
  return {
    rows: limit > 0 ? rows.slice(0, limit) : rows,
    coinCount: coins.length,
    eligible: rows.length,
    majorExcluded,
    stableExcluded,
    thinCount,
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

/** 지역 저점(스윙 로우) 인덱스 — 좌우 `width` 봉 안에서 최저인 봉 */
export function swingLowIndexes(candles: Candle[], lookback: number, width = 3): number[] {
  const n = candles.length;
  const start = Math.max(width, n - lookback);
  const out: number[] = [];
  for (let i = start; i < n - width; i++) {
    const lo = candles[i].l;
    let isMin = true;
    for (let j = i - width; j <= i + width; j++) {
      if (j === i || j < 0 || j >= n) continue;
      // 같거나 낮은 저점은 무효, 다만 **완전히 같은 저점**(연속 하락의 경계 봉)은 허용한다.
      if (candles[j].l < lo * (1 - 1e-9)) {
        isMin = false;
        break;
      }
    }
    if (isMin) out.push(i);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 점수 계산
 * ------------------------------------------------------------------ */

/**
 * 바닥 반전 6요건을 점수화하고 매매 플랜을 만든다.
 * 데이터가 부족하면(140봉 미만 등) null — 화면은 그 종목을 "데이터 부족"으로 따로 센다.
 */
export function scoreSurge(input: SurgeInput): SurgePick | null {
  const c = input.candles1h;
  const n = c.length;
  if (n < 140) return null;
  const t = input.ticker;
  const price = t.last > 0 ? t.last : c[n - 1].c;
  if (!(price > 0)) return null;

  const closes = c.map((x) => x.c);
  const lows = c.map((x) => x.l);
  const highs = c.map((x) => x.h);
  const vols = c.map((x) => x.v);
  const decimals = input.decimals;
  const change24h = Number.isFinite(t.change24h) ? t.change24h : 0;

  /* ---------- ① 바닥 구간 위치 — 140봉 하위 30% + EMA50 하단 이격 ---------- */
  const bol = Math.max(0, n - 140);
  const hi140 = Math.max(...highs.slice(bol));
  const lo140 = Math.min(...lows.slice(bol));
  const range = hi140 - lo140;
  const pos = range > 0 ? (price - lo140) / range : 0.5; // 0 = 바닥 · 1 = 고점
  const ema50 = ema(closes, 50)[n - 1];
  const ema50Gap = ema50 > 0 ? pct(price, ema50) : 0; // 음수 = 이동평균 아래
  const posPass = pos <= 0.3;
  const posCredit = clamp((0.32 - pos) / 0.27, 0, 1);
  // 이동평균 아래(이격)일수록 바닥 신뢰 — 위로 6% 벗어나면 0
  const maCredit = clamp(1 - ema50Gap / 6, 0, 1);
  const bottomCredit = clamp(0.65 * posCredit + 0.35 * maCredit, 0, 1);
  const bottomZone: SurgeReq = {
    key: 'bottomZone',
    no: 1,
    label: '바닥 구간 위치',
    weight: WEIGHT.bottomZone,
    credit: bottomCredit,
    state: stateOf(bottomCredit, posPass && ema50Gap <= 0.5),
    value: `하위 ${Math.round(pos * 100)}%`,
    detail: `140봉 범위 하위 ${Math.round(pos * 100)}%(저점 ${lo140.toPrecision(4)} ~ 고점 ${hi140.toPrecision(4)}) · EMA50 대비 ${signed(ema50Gap, 1)}%`,
    headline: `140봉 하위 ${Math.round(pos * 100)}% 바닥권`,
  };

  /* ---------- ② 유동성 스윕 · 아래꼬리 · 이중바닥 ---------- */
  const priorStart = Math.max(0, n - 46);
  const priorEnd = Math.max(priorStart + 1, n - 6);
  const priorLow = Math.min(...lows.slice(priorStart, priorEnd));
  let sweepRecovery = 0;
  let sweepLow = Number.NaN;
  for (let i = Math.max(0, n - 6); i < n; i++) {
    const bar = c[i];
    if (!(bar.l < priorLow * 1.0015)) continue; // 직전 저점을 살짝 깬 봉만
    const rec = pct(bar.c, priorLow); // 종가가 저점 위로 얼마나 회복했는지
    if (bar.c > priorLow && rec > sweepRecovery) {
      sweepRecovery = rec;
      sweepLow = bar.l;
    }
  }
  const swept = sweepRecovery > 0;
  // 이중바닥 — 최근 60봉 스윙 저점 두 개가 1.5% 이내이고 현재가가 그 위
  const swings = swingLowIndexes(c, 60, 3);
  let doubleBottom = false;
  let doubleGapPct = 0;
  if (swings.length >= 2) {
    const i2 = swings[swings.length - 1];
    const i1 = [...swings].reverse().find((i) => i2 - i >= 5);
    if (i1 != null && n - 1 - i2 <= 25) {
      const p1 = lows[i1];
      const p2 = lows[i2];
      doubleGapPct = Math.abs(pct(p2, p1));
      doubleBottom = doubleGapPct <= 1.5 && price > Math.min(p1, p2) * 1.01;
    }
  }
  // 지지선 방어 — 최근 20봉이 140봉 저점 근처(3% 이내)에서 2회 이상 지지
  const supportTouches = c
    .slice(Math.max(0, n - 20))
    .filter((b) => b.l <= lo140 * 1.03 && b.c >= lo140 * 0.98).length;
  const supportHold = supportTouches >= 2;
  const sweepCredit = clamp(
    Math.max(
      swept ? 0.62 + 0.38 * clamp(sweepRecovery / 2, 0, 1) : 0,
      doubleBottom ? 0.78 : 0,
      supportHold ? 0.55 : 0,
    ),
    0,
    1,
  );
  const liquiditySweep: SurgeReq = {
    key: 'liquiditySweep',
    no: 2,
    label: '유동성 스윕',
    weight: WEIGHT.liquiditySweep,
    credit: sweepCredit,
    state: stateOf(sweepCredit, swept || doubleBottom),
    value: swept ? `꼬리 회복 ${sweepRecovery.toFixed(1)}%` : doubleBottom ? '이중바닥' : supportHold ? `지지 ${supportTouches}회` : '없음',
    detail: swept
      ? `직전 저점 ${priorLow.toPrecision(4)} 스윕(저점 ${Number.isFinite(sweepLow) ? sweepLow.toPrecision(4) : '—'}) 후 ${sweepRecovery.toFixed(2)}% 회복${doubleBottom ? ` · 이중바닥 간격 ${doubleGapPct.toFixed(1)}%` : ''}`
      : doubleBottom
        ? `스윕 없음 · 이중바닥(저점 간격 ${doubleGapPct.toFixed(2)}%)`
        : `직전 저점 ${priorLow.toPrecision(4)} 스윕 없음 · 지지 접촉 ${supportTouches}회`,
    headline: swept ? `직전 저점 스윕 후 ${sweepRecovery.toFixed(1)}% 회복` : doubleBottom ? '이중바닥 지지' : '스윕 미확인',
  };

  /* ---------- ③ RSI 바닥 반전 — 과매도 탈출 · 상승 다이버전스 ---------- */
  const rsiSeries = rsi(closes, 14);
  const rsiNow = rsiSeries[n - 1];
  const rsiMin = Math.min(...rsiSeries.slice(Math.max(0, n - 15)).filter((v) => Number.isFinite(v)));
  const oversold = Number.isFinite(rsiMin) && rsiMin <= 35;
  const oversoldExit = oversold && rsiNow >= 30 && rsiNow <= 62;
  let divergence = false;
  let divGap = 0;
  if (swings.length >= 2) {
    const i2 = swings[swings.length - 1];
    const i1 = [...swings].reverse().find((i) => i2 - i >= 5);
    if (i1 != null && n - 1 - i2 <= 22) {
      const r1 = rsiSeries[i1];
      const r2 = rsiSeries[i2];
      const lowerLow = lows[i2] <= lows[i1] * 1.002;
      const higherRsi = Number.isFinite(r1) && Number.isFinite(r2) && r2 >= r1 + 2;
      divergence = lowerLow && higherRsi;
      divGap = Number.isFinite(r1) && Number.isFinite(r2) ? r2 - r1 : 0;
    }
  }
  // 4H RSI 확인 — 과매도(≤35) 탈출이면 가점, 이미 65 이상이면 반등 과열로 감점
  const c4 = input.candles4h ?? [];
  const rsi4h = c4.length >= 20 ? rsi(c4.map((x) => x.c), 14)[c4.length - 1] : Number.NaN;
  const htfChecked = Number.isFinite(rsi4h);
  const htfBonus = htfChecked && rsi4h <= 45 ? 0.12 : 0;
  let rsiCredit = divergence
    ? 0.72 + 0.28 * clamp(divGap / 8, 0, 1)
    : oversoldExit
      ? clamp(0.45 + (rsiNow - 30) / 60, 0, 0.8)
      : rsiNow <= 42
        ? 0.35
        : 0.1;
  rsiCredit = clamp((rsiCredit + htfBonus) * (rsiNow >= 65 ? 0.6 : 1), 0, 1);
  const rsiReversal: SurgeReq = {
    key: 'rsiReversal',
    no: 3,
    label: 'RSI 바닥 반전',
    weight: WEIGHT.rsiReversal,
    credit: rsiCredit,
    state: stateOf(rsiCredit, (divergence || oversoldExit) && rsiNow <= 62),
    value: divergence ? `다이버전스 +${divGap.toFixed(0)}` : `RSI ${Number.isFinite(rsiNow) ? rsiNow.toFixed(0) : '—'}`,
    detail: `1H RSI ${Number.isFinite(rsiNow) ? rsiNow.toFixed(1) : '—'} (15봉 최저 ${Number.isFinite(rsiMin) ? rsiMin.toFixed(0) : '—'}) · ${
      divergence
        ? `상승 다이버전스 — 저점은 더 낮고 RSI 저점은 +${divGap.toFixed(1)}p 높음`
        : oversoldExit
          ? '과매도 탈출'
          : oversold
            ? '과매도지만 반등 신호 없음'
            : '과매도 아님'
    } · 4H RSI ${htfChecked ? rsi4h.toFixed(0) : '미확인'}`,
    headline: divergence ? `RSI 상승 다이버전스(+${divGap.toFixed(0)}p)` : `RSI ${Number.isFinite(rsiNow) ? rsiNow.toFixed(0) : '—'} 바닥 반전`,
  };

  /* ---------- ④ 투매 소화 · 바닥 매집 거래량 ---------- */
  const avgVol20 = mean(vols.slice(Math.max(0, n - 21), Math.max(1, n - 1)));
  const tail = c.slice(Math.max(0, n - 8));
  const redVol = tail.filter((b) => b.c < b.o).reduce((a, b) => a + b.v, 0);
  const greenVol = tail.filter((b) => b.c >= b.o).reduce((a, b) => a + b.v, 0);
  const last4 = c.slice(Math.max(0, n - 4));
  const greenCount = last4.filter((b) => b.c >= b.o).length;
  const volRatio = avgVol20 > 0 ? Math.max(...last4.map((b) => b.v)) / avgVol20 : 0;
  // 투매 클라이맥스 — 최근 20봉 최대 거래량이 음봉이고 바닥권에서 나온 뒤 양봉 전환
  let climaxIdx = -1;
  let climaxVol = 0;
  for (let i = Math.max(0, n - 20); i < n; i++) {
    if (vols[i] > climaxVol) {
      climaxVol = vols[i];
      climaxIdx = i;
    }
  }
  const climax =
    climaxIdx >= 0 &&
    climaxIdx <= n - 3 &&
    c[climaxIdx].c < c[climaxIdx].o &&
    c[climaxIdx].l <= lo140 * 1.05 &&
    c[n - 1].c >= c[climaxIdx].o;
  const absorbPass = (volRatio >= 1.2 && greenCount >= 2 && greenVol >= redVol * 0.8) || (climax && greenCount >= 2);
  const absorbCredit = clamp(
    0.42 * clamp(volRatio / 2, 0, 1) + 0.33 * clamp(greenVol / Math.max(1, redVol), 0, 1) + 0.25 * (climax ? 1 : 0),
    0,
    1,
  );
  const volumeAbsorption: SurgeReq = {
    key: 'volumeAbsorption',
    no: 4,
    label: '투매 소화·매집',
    weight: WEIGHT.volumeAbsorption,
    credit: absorbCredit,
    state: stateOf(absorbCredit, absorbPass),
    value: `×${volRatio.toFixed(1)}`,
    detail: `최근 4봉 최대 거래량 20봉 평균 ×${volRatio.toFixed(2)} · 최근 8봉 양봉 거래량 ${usdCompact(greenVol)} / 음봉 ${usdCompact(redVol)} · ${
      climax ? '투매 클라이맥스 후 양봉 전환' : '투매 클라이맥스 없음'
    }`,
    headline: `양봉 거래량 ${(greenVol / Math.max(1, redVol)).toFixed(1)}배 매집`,
  };

  /* ---------- ⑤ 숏 과밀 · 숏스퀴즈 연료 ---------- */
  const funding = Number.isFinite(t.fundingRate) ? t.fundingRate : 0;
  const oiBase = Number(t.openInterestBase ?? 0);
  const oiUsd = oiBase > 0 ? oiBase * price : 0;
  const oiRatio = t.quoteVolume > 0 && oiUsd > 0 ? oiUsd / t.quoteVolume : 0;
  const fundingCredit = funding <= -0.01 ? 1 : funding <= 0 ? 0.75 : funding <= 0.01 ? 0.3 : 0.1;
  const oiCredit = oiRatio >= 0.6 ? 1 : oiRatio >= 0.35 ? 0.7 : oiRatio >= 0.15 ? 0.4 : 0.1;
  const shortPass = funding <= 0 || oiRatio >= 0.6;
  const shortCredit = clamp(Math.max(fundingCredit, oiCredit), 0, 1);
  const fundingAvailable = input.fundingAvailable !== false;
  const shortSqueeze: SurgeReq = fundingAvailable
    ? {
        key: 'shortSqueeze',
        no: 5,
        label: '숏 과밀 연료',
        weight: WEIGHT.shortSqueeze,
        credit: shortCredit,
        state: stateOf(shortCredit, shortPass),
        value: `펀딩 ${signed(funding, 3)}%`,
        detail: `펀딩 ${signed(funding, 3)}%/8h · 미결제약정 ${usdCompact(oiUsd)} (24h 거래대금의 ${(oiRatio * 100).toFixed(0)}%)`,
        headline: funding <= 0 ? `펀딩 ${signed(funding, 3)}%로 숏이 비용 부담` : `OI/거래대금 ${(oiRatio * 100).toFixed(0)}% 축적`,
      }
    : {
        key: 'shortSqueeze',
        no: 5,
        label: '숏 과밀 연료',
        weight: WEIGHT.shortSqueeze,
        // 현물 데이터에는 펀딩비·미결제약정이 없다 — 중립(부분)으로만 두고 통과로 세지 않는다.
        credit: 0.3,
        state: 'partial',
        value: '확인 불가',
        detail: '현물 데이터에는 펀딩비·미결제약정이 없어 숏 쏠림을 확인할 수 없습니다',
        headline: '펀딩·미결제약정 정보 없음',
      };

  /* ---------- ⑥ 구조적 손익비 — 비추격 + 스윙 저점 손절 + 2.5R 목표 ---------- */
  const recentSwingLow = Math.min(...lows.slice(Math.max(0, n - 30)));
  const reboundPct = recentSwingLow > 0 ? pct(price, recentSwingLow) : 0;
  const atr14 = atr(c, 14)[n - 1];
  const atrValue = Number.isFinite(atr14) && atr14 > 0 ? atr14 : price * 0.01;

  // 손절 — 직전 스윙 저점 **바로 아래**. 최소 0.6% / 최대 12%로 자른다.
  let stop = Math.min(recentSwingLow, Math.min(...lows.slice(Math.max(0, n - 10)))) * 0.9955;
  let stopBasis: SurgePlan['stopBasis'] = 'swing';
  if (!(stop < price * 0.994)) {
    stop = price * 0.994;
    stopBasis = 'floor';
  }
  if ((price - stop) / price > 0.12) {
    stop = price * 0.88;
    stopBasis = 'cap';
  }
  const riskPrice = Math.max(1e-12, price - stop);

  // 목표 — 위쪽 구조 저항(최근 40봉 고점 = 직전 하락 레그의 시작, 140봉 범위 중간값) 중 가까운 것
  const hi40 = Math.max(...highs.slice(Math.max(0, n - 40)));
  const rangeMid = lo140 + range * 0.5;
  const resistances = [hi40, rangeMid].filter((v) => Number.isFinite(v) && v > price * 1.01);
  const resistance = resistances.length ? Math.min(...resistances) : price * 1.06;
  const rrStructural = (resistance - price) / riskPrice;
  // 목표는 **반등 저항**이다 — 저항이 2.5R 보다 가까우면 최소 2.5R 까지 늘리고,
  // 아주 먼 저항(6R 초과)은 과욕이므로 6R 에서 자른다.
  const desiredRR = clamp(rrStructural, 2.5, 6);
  const target = price + desiredRR * riskPrice;
  const targetBasis: SurgePlan['targetBasis'] = rrStructural >= 2.5 && rrStructural <= 6 ? 'resistance' : 'minRR';
  const rr = desiredRR;

  // 추격 판정 — 이미 오른 자리(급등·고점권·반등 과다·RSI 과열)는 감점·배제
  const heat24h = clamp((change24h - 8) / 12, 0, 1);
  const heatPos = clamp((pos - 0.35) / 0.3, 0, 1);
  const heatRebound = clamp((reboundPct - 8) / 12, 0, 1);
  const heatRsi = clamp((rsiNow - 60) / 15, 0, 1);
  const heat = Math.max(heat24h, heatPos, heatRebound, heatRsi);
  const chase = heat >= 0.7 || change24h >= 18 || pos >= 0.62;

  const rrPass = !chase && rrStructural >= 2.5 && change24h < 15;
  const rrCredit = chase
    ? 0
    : rrPass
      ? clamp(0.7 + (rrStructural - 2.5) / 3, 0, 1)
      : clamp((rrStructural / 2.5) * 0.55, 0, 0.55);
  const rrSetup: SurgeReq = {
    key: 'rrSetup',
    no: 6,
    label: '구조적 손익비',
    weight: WEIGHT.rrSetup,
    credit: rrCredit,
    state: stateOf(rrCredit, rrPass),
    value: chase ? '추격 위험' : `${rr.toFixed(1)}R`,
    detail: chase
      ? `140봉 상위 ${Math.round(pos * 100)}% · 24h ${signed(change24h, 1)}% · 바닥 대비 ${signed(reboundPct, 1)}% 반등 — 추격 자리`
      : `직전 스윙 저점 ${recentSwingLow.toPrecision(4)} 손절 · 구조 저항 ${resistance.toPrecision(4)}까지 ${rrStructural.toFixed(2)}R · 바닥 대비 ${signed(reboundPct, 1)}% 반등`,
    headline: chase ? `추격 위험(바닥 대비 ${signed(reboundPct, 1)}%)` : `구조 저항까지 ${rr.toFixed(1)}R`,
  };

  const reqs = [bottomZone, liquiditySweep, rsiReversal, volumeAbsorption, shortSqueeze, rrSetup];
  const rawScore = reqs.reduce((sum, r) => sum + r.weight * r.credit, 0);
  // 추격 열기만큼 총점을 깎는다(최대 -50%) — 고점권 후보는 순위에서 밀리고 prime 이 되지 않는다.
  const score = Math.round(rawScore * (1 - 0.5 * heat));
  const passed = reqs.filter((r) => r.state === 'pass').length;

  /* ---------- 매매 플랜 ---------- */
  const riskPct = (riskPrice / price) * 100;
  const atrPct = (atrValue / price) * 100;
  const rewardPct = ((target - price) / price) * 100;
  const qualityWinRate = clamp(50 + (score - 55) * 0.4, 42, 66);
  const rec = recommendLeverage(
    { entry: price, stop, target, winRate: qualityWinRate, rr },
    input.equity ?? null,
    input.maxLever ?? null,
  );

  const plan: SurgePlan = {
    entry: price,
    stop,
    target,
    rr,
    riskPct,
    rewardPct,
    stopBasis,
    targetBasis,
    atrPct,
    swingPct: ((price - recentSwingLow) / price) * 100,
    leverage: rec.leverage,
    safeMax: rec.safeMax,
    levNote: rec.note,
  };

  const warnings: string[] = [];
  if (chase) warnings.push(`이미 급등·고점권(하위 ${Math.round(pos * 100)}% · 24h ${signed(change24h, 1)}%) — 추격 대신 다른 코인을 보세요`);
  if (!chase && !rrPass) warnings.push(`구조 저항까지 ${rrStructural.toFixed(1)}R — 2.5R 목표 여유가 부족합니다`);
  if (rsiNow >= 65) warnings.push(`RSI ${rsiNow.toFixed(0)} — 반등이 이미 진행됐습니다(분할 진입)`);
  if (atrPct >= 4) warnings.push(`변동성 큼(1H ATR ${atrPct.toFixed(1)}%) — 수량을 줄이세요`);
  if (riskPct >= 8) warnings.push(`손절 폭 ${riskPct.toFixed(1)}% — 레버리지가 청산 안전마진에 묶입니다`);
  // 저시총·밈코인도 스캔한다 — 거래대금이 얇으면 호가 공백으로 미끄러질 수 있어 경고만 남긴다(제외하지 않는다).
  if (!(t.quoteVolume >= SURGE_THIN_VOLUME)) warnings.push(`24h 거래대금 ${usdCompact(t.quoteVolume)} — 호가가 얇아 수량을 작게 잡으세요`);

  const tags: string[] = [];
  for (const f of SURGE_FILTERS) {
    if (f.req && reqs.find((r) => r.key === f.req)?.state === 'pass') tags.push(f.key);
  }

  const headline =
    [...reqs]
      .filter((r) => r.credit >= 0.4)
      .sort((a, b) => b.credit * b.weight - a.credit * a.weight)
      .slice(0, 3)
      .map((r) => r.headline)
      .join(' · ') || '바닥 요건 충족이 적습니다 — 차순위 후보로만 참고하세요';

  return {
    symbol: input.symbol,
    base: input.base,
    price,
    change24h,
    quoteVolume: t.quoteVolume,
    fundingRate: funding,
    score,
    suspiciousScore: 0,
    suspiciousBonus: 0,
    suspiciousSignals: [],
    hasSuspicious: false,
    passed,
    reqs,
    headline,
    warnings,
    plan,
    // '진짜 바닥' 이라는 이름에 맞게 ① 바닥 구간 통과를 유망 조건에 포함한다.
    prime: passed >= 4 && !chase && score >= 55 && bottomZone.state === 'pass',
    chase,
    heat,
    rangePosPct: pos * 100,
    reboundPct,
    qualityWinRate,
    tags,
    bars: n,
    htfChecked,
    decimals,
    analyzedAt: Date.now(),
  };
}

/* ------------------------------------------------------------------ *
 * 🐋 수상한 거래 결합 — **참고 점수만 표시, 급등 점수·정렬 불변**
 * ------------------------------------------------------------------ */

/** 참고 점수 상한(0~15) — 카드에만 쓰고 `score`·정렬에는 더하지 않는다. */
export const SURGE_REF_MAX = SUSPICIOUS_MAX_BONUS;

/**
 * 차트 점수(`score`)에 🐋 수상한 거래 근거를 **맥락으로만** 붙인다 — 원본 pick 은 바꾸지 않는다.
 *  · Muse 합의(seq 184): 수상한 거래 보너스는 **급등 점수·정렬에 절대 더하지 않는다**.
 *    → `score` 는 그대로 차트 점수, `suspiciousBonus` 는 카드에 "참고 점수 +N (정렬 미반영)" 으로만 표시.
 *  · 근거가 없으면(`flow` null 또는 빈 근거) 참고 점수 0 · 근거 빈 배열.
 */
export function applySuspiciousFlow(pick: SurgePick, flow: SuspiciousFlow | null | undefined): SurgePick {
  const safe = flow && flow.signals.length ? flow : EMPTY_FLOW;
  return {
    ...pick,
    suspiciousScore: safe.score,
    suspiciousBonus: safe.bonus,
    suspiciousSignals: safe.signals,
    hasSuspicious: safe.hasSuspicious,
    // score(급등 점수)는 절대 바꾸지 않는다 — 정렬 순서도 그대로다.
    score: pick.score,
  };
}

/* ------------------------------------------------------------------ *
 * 정렬·주문 연동
 * ------------------------------------------------------------------ */

/** 급등 점수(차트 6요건) → 요건 수 → 거래대금 순. 화면·차순위 목록이 같은 순서를 쓴다. 🐋 참고 점수는 정렬에 쓰지 않는다. */
export function rankSurgePicks(picks: SurgePick[]): SurgePick[] {
  return [...picks].sort(
    (a, b) =>
      Number(a.chase) - Number(b.chase) ||
      b.score - a.score ||
      b.passed - a.passed ||
      Number(b.prime) - Number(a.prime) ||
      b.quoteVolume - a.quoteVolume,
  );
}

/**
 * 복사·주문에 쓰는 가격 문자열 — **천단위 콤마 없이**(거래소 입력칸은 콤마를 거절한다),
 * 거래소 자리수(decimals)가 있으면 그대로, 없으면 금액대별 유효 자리로 쓴다.
 */
export function plainPrice(v: number, decimals?: number): string {
  if (!Number.isFinite(v)) return '';
  if (decimals != null) return v.toFixed(Math.max(0, Math.min(8, Math.round(decimals))));
  const abs = Math.abs(v);
  if (abs >= 1000) return v.toFixed(1);
  if (abs >= 1) return v.toFixed(2);
  if (abs >= 0.01) return v.toFixed(4);
  if (abs >= 0.0001) return v.toFixed(6);
  return v.toFixed(8);
}

/** 복사·주문용 플랜 문자열 — 카드의 '복사'와 원클릭 주문이 같은 값을 쓴다. */
export function surgePlanLines(pick: SurgePick): { entry: string; target: string; stop: string; rr: string; text: string } {
  const entry = plainPrice(pick.plan.entry, pick.decimals);
  const target = plainPrice(pick.plan.target, pick.decimals);
  const stop = plainPrice(pick.plan.stop, pick.decimals);
  const rr = `1 : ${pick.plan.rr.toFixed(1)}`;
  const whale =
    pick.suspiciousSignals.length > 0
      ? `\n🐋 수상한 거래 ${pick.suspiciousSignals.slice(0, 3).map((s) => `${s.emoji} ${s.label}`).join(' · ')} (참고 점수 +${pick.suspiciousBonus} · 정렬 미반영)`
      : '';
  return {
    entry,
    target,
    stop,
    rr,
    text: `${pick.base} 바닥 반전 ${pick.score}점(${pick.passed}/6)\n진입 ${entry} · 목표 ${target} · 손절 ${stop} · 손익비 ${rr} · ${pick.plan.leverage}x${whale}`,
  };
}

/**
 * 원클릭 주문용 시그널 — 급등 탐색기의 플랜(진입·목표·손절·손익비)을 그대로 옮긴다.
 * 자동매매 게이트(최소 승률·손익비·중복·포지션 수)는 그대로 적용된다.
 * `winRate` 는 실측 승률이 아니라 **바닥 점수의 승률 등가값**(qualityWinRate)이다.
 */
export function surgeSignal(pick: SurgePick, extra: { priceEndStep?: number } = {}): Signal {
  const tf: TF = '1H';
  return {
    id: `surge-${pick.symbol}-${Math.round(pick.analyzedAt / 60000)}`,
    symbol: pick.symbol,
    base: pick.base,
    asset: 'crypto',
    tf,
    side: 'long',
    strategyId: 'surge-explorer',
    strategyName: '급등 탐색기 · 바닥 반전 6요건',
    strategyShort: '바닥 반전',
    star: 4,
    entry: pick.plan.entry,
    stop: pick.plan.stop,
    target: pick.plan.target,
    eq: pick.plan.entry,
    rr: pick.plan.rr,
    remainingRR: pick.plan.rr,
    currentR: 0,
    price: pick.price,
    changePct: 0,
    progress: 0,
    state: 'open',
    detectedAt: pick.analyzedAt,
    barsSince: 0,
    winRate: pick.qualityWinRate,
    // 바닥 점수를 승률 등가값으로 환산한 값이다(전수 백테스트 승률 아님).
    // 자동매매 게이트가 이 값을 최소 승률과 비교해 "품질이 기준보다 낮다"고 막을 수 있다.
    winRateBasis: 'market',
    strategyExp: 0,
    strategyRR: pick.plan.rr,
    leverage: pick.plan.leverage,
    levRoi: 0,
    candles: [],
    detectedIdx: 0,
    tags: ['급등 탐색기', '바닥 반전', ...pick.tags],
    fundingRate: pick.fundingRate,
    quoteVolume: pick.quoteVolume,
    decimals: pick.decimals,
    priceEndStep: extra.priceEndStep,
  };
}
