/**
 * ⚡ OKX 인텔리전스 — 롱숏 심리·펀딩·오더북 벽 계산 (화면과 분리된 순수 함수)
 *
 *  · 롱/숏 계좌 비율은 **개미 심리**, 롱/숏 포지션 비율은 **자금 규모(고래)** 로 읽는다.
 *    둘이 엇갈리면(개미 롱 · 고래 숏) 역추세 신호로 표시한다.
 *  · 펀딩비는 정산 주기가 4·8시간으로 섞여 있어 **8시간 환산**과 **연환산(APR)** 을 함께 준다.
 *  · 오더북은 상위 호가의 USDT 잔량으로 매수/매도 벽과 불균형을 계산한다.
 *  · 모든 함수는 입력만 보고 결과를 내므로 단위 체크(`scripts/okx-intel-check.ts`)가 가능하다.
 */
import type { BookLevel } from '../api/okx';

export type Bias = 'long' | 'short' | 'balanced';

export interface RatioSeriesPoint {
  at: number;
  ratio: number;
}

/** 롱/숏 비율(1.0 균형) → 편향 라벨. 1.15배 이상 차이날 때만 방향을 준다(노이즈 억제). */
export function biasOf(ratio: number | null | undefined): Bias {
  if (!ratio || !Number.isFinite(ratio) || ratio <= 0) return 'balanced';
  if (ratio >= 1.15) return 'long';
  if (ratio <= 1 / 1.15) return 'short';
  return 'balanced';
}

/** 비율 → 롱 비중(0~100%). 화면의 좌우 바에 그대로 쓴다. */
export function longShare(ratio: number | null | undefined): number {
  if (!ratio || !Number.isFinite(ratio) || ratio <= 0) return 50;
  return Math.max(1, Math.min(99, (ratio / (1 + ratio)) * 100));
}

export interface LongShortSummary {
  /** 롱 비중(%) — 계좌 기준 */
  accountLongPct: number;
  /** 롱 비중(%) — 포지션 규모 기준 */
  positionLongPct: number;
  /** 최근 24시간 계좌 비율 변화(비율 값의 차) */
  accountChange: number;
  /** 최근 24시간 포지션 비율 변화 */
  positionChange: number;
  bias: Bias;
  /** 개미와 고래가 반대로 움직이는가 */
  divergence: boolean;
  /** 화면에 그대로 쓰는 한 줄 해석 */
  note: string;
}

/**
 * 롱숏 시계열 → 요약. 배열은 시간 오름차순.
 *  · 개미(계좌) 롱 + 고래(포지션) 숏이면 `divergence` — 단기 역추세 경계 신호.
 */
export function summarizeLongShort(
  account: RatioSeriesPoint[],
  position: RatioSeriesPoint[],
): LongShortSummary {
  const lastAccount = account.length ? account[account.length - 1].ratio : null;
  const firstAccount = account.length > 1 ? account[0].ratio : lastAccount;
  const lastPosition = position.length ? position[position.length - 1].ratio : null;
  const firstPosition = position.length > 1 ? position[0].ratio : lastPosition;

  const accountBias = biasOf(lastAccount);
  const positionBias = biasOf(lastPosition);
  const divergence =
    (accountBias === 'long' && positionBias === 'short') || (accountBias === 'short' && positionBias === 'long');

  let note = '롱·숏 균형 — 방향 우위가 뚜렷하지 않습니다.';
  if (divergence && accountBias === 'long') note = '개미는 롱 · 고래 자금은 숏 — 역추세 경계 구간.';
  else if (divergence && accountBias === 'short') note = '개미는 숏 · 고래 자금은 롱 — 역추세 경계 구간.';
  else if (accountBias === 'long' && positionBias === 'long') note = '개미·고래 모두 롱 우위 — 추세 지속 쪽.';
  else if (accountBias === 'short' && positionBias === 'short') note = '개미·고래 모두 숏 우위 — 하락 지속 쪽.';
  else if (accountBias === 'long') note = '개미 롱 우위 — 숏 스퀴즈 여지.';
  else if (accountBias === 'short') note = '개미 숏 우위 — 롱 스퀴즈 여지.';

  return {
    accountLongPct: longShare(lastAccount),
    positionLongPct: longShare(lastPosition),
    accountChange:
      lastAccount != null && firstAccount != null ? Math.round((lastAccount - firstAccount) * 1000) / 1000 : 0,
    positionChange:
      lastPosition != null && firstPosition != null ? Math.round((lastPosition - firstPosition) * 1000) / 1000 : 0,
    bias: accountBias,
    divergence,
    note,
  };
}

/* ------------------------------------------------------------------ *
 * 고래 심리 점수 (-100 ~ +100)
 * ------------------------------------------------------------------ */

export interface SentimentInput {
  /** 계좌 롱 비중(%) */
  accountLongPct: number;
  /** 포지션 롱 비중(%) */
  positionLongPct: number;
  /** 테이커 매수 우위(-1~1) */
  takerDelta: number;
  /** 24시간 가격 변화(%) */
  priceChangePct: number;
  /** OI 변화(%) */
  oiChangePct: number | null;
}

/**
 * 고래 심리 종합 점수.
 *  · 포지션(자금) 우위 > 테이커 공격 방향 > 계좌(개미) 순으로 가중한다.
 *  · 가격과 OI 가 함께 늘면 추세 신뢰도를 올리고, 가격 횡보 + OI 급증은 포지션 축적으로 본다.
 */
export function whaleScore(input: SentimentInput): { score: number; label: string } {
  const clamp = (v: number) => Math.max(-100, Math.min(100, v));
  const fund = (input.positionLongPct - 50) * 2.2; // -110 ~ +110
  const crowd = (input.accountLongPct - 50) * 0.8; // 개미는 역지표 성격이라 낮은 가중
  const taker = input.takerDelta * 45;
  const trend = Math.max(-18, Math.min(18, input.priceChangePct * 2.4));
  const oiBoost =
    input.oiChangePct == null ? 0 : Math.max(-10, Math.min(10, input.oiChangePct * 0.6)) * (input.priceChangePct >= 0 ? 1 : -1);
  const raw = fund + crowd + taker + trend + oiBoost;
  const score = Math.round(clamp(raw));
  const label =
    score >= 55 ? '강한 매수 우위' : score >= 22 ? '매수 우위' : score <= -55 ? '강한 매도 우위' : score <= -22 ? '매도 우위' : '중립';
  return { score, label };
}

/* ------------------------------------------------------------------ *
 * 펀딩비
 * ------------------------------------------------------------------ */

export interface FundingLike {
  rate: number;
  interval: number;
  nextUpdate: number;
}

/** 8시간 환산 펀딩비(%) */
export function funding8h(rate: number, interval: number): number {
  const hours = interval > 0 ? interval : 8;
  return rate * (8 / hours);
}

/** 연환산 APR(%) — 8시간 환산 × 하루 3회 × 365 */
export function fundingApr(rate: number, interval: number): number {
  return funding8h(rate, interval) * 3 * 365;
}

/** 극단 펀딩 기준 — 8시간 0.05%(연 54.75%) 이상이면 과열 경보 */
export const EXTREME_FUNDING_8H = 0.05;

export function isExtremeFunding(rate: number, interval: number): boolean {
  return Math.abs(funding8h(rate, interval)) >= EXTREME_FUNDING_8H;
}

/** 다음 정산까지 남은 시간을 `3시간 12분` 형태로 */
export function countdownText(nextUpdate: number, now = Date.now()): string {
  const remain = Math.max(0, nextUpdate - now);
  const h = Math.floor(remain / 3_600_000);
  const m = Math.floor((remain % 3_600_000) / 60_000);
  const s = Math.floor((remain % 60_000) / 1000);
  if (h > 0) return `${h}시간 ${String(m).padStart(2, '0')}분`;
  if (m > 0) return `${m}분 ${String(s).padStart(2, '0')}초`;
  return `${s}초`;
}

/**
 * 펀딩 차익 관점 — 롱이 펀딩을 받는지(음수), 내는지(양수).
 *  · |8h| 0.05%↑ 이고 거래대금이 받쳐 주면 "펀딩 수취 우위" 로 표시한다.
 */
export function fundingCarryLabel(rate8h: number): { tone: 'receive' | 'pay' | 'flat'; label: string } {
  if (rate8h <= -EXTREME_FUNDING_8H) return { tone: 'receive', label: '숏이 펀딩 수취' };
  if (rate8h >= EXTREME_FUNDING_8H) return { tone: 'pay', label: '롱이 펀딩 지불' };
  if (rate8h > 0.01) return { tone: 'pay', label: '롱 소액 지불' };
  if (rate8h < -0.01) return { tone: 'receive', label: '숏 소액 수취' };
  return { tone: 'flat', label: '중립' };
}

/* ------------------------------------------------------------------ *
 * 오더북
 * ------------------------------------------------------------------ */

export interface BookSummary {
  /** 상위 N호가 매수 잔량(USDT) */
  bidUsd: number;
  /** 상위 N호가 매도 잔량(USDT) */
  askUsd: number;
  /** (bid-ask)/(bid+ask) — +면 매수 벽이 두껍다 */
  imbalance: number;
  /** 가장 큰 벽 — 가격·금액·방향 */
  topWall: { side: 'bid' | 'ask'; price: number; usd: number; ratio: number } | null;
  /** 스프레드(%) */
  spreadPct: number;
  mid: number;
}

/**
 * 오더북 요약 — 호가 잔량 불균형과 벽을 찾는다.
 *  · `wallRatio`(기본 3) : 같은 방향 평균 잔량의 몇 배를 벽으로 볼지.
 *  · 하위 호가(멀리 있는 잔량)는 체결 가능성이 낮으므로 상위 `depth` 개만 본다.
 */
export function summarizeBook(
  bids: BookLevel[],
  asks: BookLevel[],
  depth = 20,
  wallRatio = 3,
): BookSummary {
  const topBids = bids.slice(0, depth);
  const topAsks = asks.slice(0, depth);
  const bidUsd = topBids.reduce((sum, l) => sum + l.usd, 0);
  const askUsd = topAsks.reduce((sum, l) => sum + l.usd, 0);
  const total = bidUsd + askUsd;
  const bestBid = topBids[0]?.price ?? 0;
  const bestAsk = topAsks[0]?.price ?? 0;
  const mid = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : bestBid || bestAsk;

  let topWall: BookSummary['topWall'] = null;
  const scan = (levels: BookLevel[], side: 'bid' | 'ask') => {
    if (!levels.length) return;
    const avg = levels.reduce((sum, l) => sum + l.usd, 0) / levels.length;
    for (const level of levels) {
      if (avg <= 0) continue;
      const ratio = level.usd / avg;
      if (ratio < wallRatio) continue;
      if (!topWall || level.usd > topWall.usd) {
        topWall = { side, price: level.price, usd: level.usd, ratio: Math.round(ratio * 10) / 10 };
      }
    }
  };
  scan(topBids, 'bid');
  scan(topAsks, 'ask');

  return {
    bidUsd,
    askUsd,
    imbalance: total > 0 ? (bidUsd - askUsd) / total : 0,
    topWall,
    spreadPct: mid > 0 && bestAsk > 0 && bestBid > 0 ? ((bestAsk - bestBid) / mid) * 100 : 0,
    mid,
  };
}

/** 불균형 → 한 줄 해석 */
export function imbalanceNote(imbalance: number): string {
  if (imbalance >= 0.35) return '매수 벽이 매도보다 두껍습니다 — 하방 방어 우위.';
  if (imbalance <= -0.35) return '매도 벽이 매수보다 두껍습니다 — 상방 저항 우위.';
  if (imbalance >= 0.15) return '매수 잔량이 조금 더 많습니다.';
  if (imbalance <= -0.15) return '매도 잔량이 조금 더 많습니다.';
  return '양방향 잔량이 비슷합니다.';
}

/** 오더북 한 줄을 그릴 최대 잔량(USDT) — 뎁스 바 스케일 */
export function bookScale(book: BookLevel[]): number {
  return book.reduce((max, l) => Math.max(max, l.usd), 0);
}
