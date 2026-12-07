/**
 * ⚡ OKX 급변동 스파이크 엔진 — 5m/15m 캔들 + 거래량 배수 + 미결제약정(OI) 변화를 한 점수로 합친다.
 *
 * 원칙
 *  1) 화면에 쓰는 값은 **OKX 실제 데이터**뿐이다: 5m·15m 캔들(가격·거래량), 전 종목 OI 스냅숏.
 *  2) 점수는 방향(급등/급락)과 세기(0~100)를 분리한다 — 방향은 5m·15m 모멘텀의 부호,
 *     세기는 |5m 변화| · |15m 변화| · 거래량 배수 · |OI 변화| 의 가중 합.
 *  3) 아직 형성 중인 봉의 거래량은 **경과 시간 비율로 환산**한다. 보정 없이 비교하면
 *     막 시작한 5분봉이 항상 거래량 0.2배로 보여 스파이크를 놓친다.
 *  4) OI 변화는 두 스냅숏의 시간 차로 계산한다(측정 전에는 null — 0으로 위장하지 않는다).
 *  · 모든 함수는 입력만 보고 결과를 내므로 단위 검증(`scripts/okx-check.ts`)이 가능하다.
 */
import type { Candle } from './types';
import { BAR_MS, type OkxBar } from '../api/okx';

export type SpikeDirection = 'up' | 'down';

export type SpikeFilter = 'all' | 'up' | 'down' | 'volume';

export const SPIKE_FILTERS: Array<{ key: SpikeFilter; label: string }> = [
  { key: 'all', label: '전체' },
  { key: 'up', label: '급등' },
  { key: 'down', label: '급락' },
  { key: 'volume', label: '거래량 3x+' },
];

export type SpikeSort = 'score' | 'volume' | 'change';

export const SPIKE_SORTS: Array<{ key: SpikeSort; label: string }> = [
  { key: 'score', label: '스파이크' },
  { key: 'volume', label: '거래대금' },
  { key: 'change', label: '5m 변화' },
];

/** 이 점수 미만은 '관찰' — 목록에는 남기되 강조하지 않는다. */
export const SPIKE_MIN_SCORE = 30;
/** 거래량 배수 필터의 기준 */
export const SPIKE_VOLUME_X = 3;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** 변화율(%) — 기준값이 0 이하이면 0 */
export function pctChange(from: number, to: number): number {
  if (!(from > 0) || !Number.isFinite(to)) return 0;
  return ((to - from) / from) * 100;
}

/**
 * 마지막 5m/15m 봉 거래량 배수 — 직전 `window`봉 평균 대비.
 *  · 형성 중인 봉은 `(now - 봉 시작 시각) / 봉 길이` 로 나눠 '완성됐다면'의 거래량으로 환산.
 *  · 경과가 너무 짧으면(1분 미만) 20% 하한으로만 나눠 과대 추정을 막는다.
 */
export function volumeMultiple(candles: Candle[], bar: OkxBar, now: number, window = 12): number {
  if (candles.length < 3) return 1;
  const last = candles[candles.length - 1];
  const prior = candles.slice(Math.max(0, candles.length - 1 - window), candles.length - 1);
  const avg = prior.reduce((sum, c) => sum + c.v, 0) / (prior.length || 1);
  if (!(avg > 0)) return 1;
  const dur = BAR_MS[bar] || 300_000;
  const elapsed = clamp(now - last.t, Math.max(dur * 0.2, 1), dur);
  const projected = last.v * (dur / elapsed);
  return projected / avg;
}

/** OI 변화율(%) — 두 스냅숏 사이. 측정 간격이 10초 미만이면 노이즈라 null. */
export function oiChangePct(
  prev: { at: number; oi: number } | null,
  now: { at: number; oi: number } | null,
): number | null {
  if (!prev || !now) return null;
  if (!(prev.oi > 0) || !(now.oi > 0)) return null;
  if (now.at - prev.at < 10_000) return null;
  return pctChange(prev.oi, now.oi);
}

export interface SpikeMetrics {
  /** 최근 마감/진행 5m 봉의 직전 봉 대비 변화율(%) */
  change5m: number;
  /** 15m 봉 기준 변화율(%) — 15m 캔들이 없으면 5m 3봉 합성값 */
  change15m: number;
  /** 평균 대비 거래량 배수 */
  volMultiple: number;
  /** OI 변화율(%) — 아직 측정 전이면 null */
  oiChangePct: number | null;
}

export interface SpikeScore {
  score: number;
  direction: SpikeDirection;
  label: '폭발' | '강함' | '감지' | '관찰';
  /** 방향 판단에 쓴 모멘텀(5m×2 + 15m, %) */
  momentum: number;
}

/**
 * 스파이크 점수 (0~100).
 *  · 5m 변화 1.5% → 45점, 15m 변화 1.8% → 15점, 거래량 3배 → 24점, OI 2.5% → 15점이 상한급.
 *  · 방향은 `5m×2 + 15m` 의 부호 — 짧은 쪽을 더 무겁게 본다.
 */
export function spikeScore(input: SpikeMetrics): SpikeScore {
  const momentum = input.change5m * 2 + input.change15m;
  const direction: SpikeDirection = momentum >= 0 ? 'up' : 'down';
  const m5 = Math.min(45, Math.abs(input.change5m) * 30);
  const m15 = Math.min(15, Math.abs(input.change15m) * 8);
  const vol = Math.min(25, Math.max(0, (input.volMultiple - 1) * 12));
  const oi = input.oiChangePct == null ? 0 : Math.min(15, Math.abs(input.oiChangePct) * 6);
  const score = Math.round(clamp(m5 + m15 + vol + oi, 0, 100));
  const label = score >= 70 ? '폭발' : score >= 50 ? '강함' : score >= SPIKE_MIN_SCORE ? '감지' : '관찰';
  return { score, direction, label, momentum };
}

/** 현재 봉 시리즈에서 지표를 계산한다(마지막 봉은 진행 중이어도 된다). */
export function spikeMetrics(
  candles5m: Candle[],
  candles15m: Candle[],
  now = Date.now(),
  oi: number | null = null,
): SpikeMetrics {
  const c5 = candles5m;
  const change5m = c5.length >= 2 ? pctChange(c5[c5.length - 2].c, c5[c5.length - 1].c) : 0;
  let change15m = 0;
  if (candles15m.length >= 2) {
    change15m = pctChange(candles15m[candles15m.length - 2].c, candles15m[candles15m.length - 1].c);
  } else if (c5.length >= 4) {
    change15m = pctChange(c5[c5.length - 4].c, c5[c5.length - 1].c);
  }
  return {
    change5m,
    change15m,
    volMultiple: volumeMultiple(c5, '5m', now),
    oiChangePct: oi,
  };
}

/* 필터 판정 — `all` 은 스캔한 전 종목, `up`/`down` 은 감지 점수 이상만, `volume` 은 방향과 무관하게 거래량 배수만 본다. */
export function matchesSpikeFilter(
  filter: SpikeFilter,
  input: { score: number; direction: SpikeDirection; volMultiple: number },
): boolean {
  if (filter === 'volume') return input.volMultiple >= SPIKE_VOLUME_X;
  if (filter === 'all') return true;
  if (input.score < SPIKE_MIN_SCORE) return false;
  if (filter === 'up') return input.direction === 'up';
  if (filter === 'down') return input.direction === 'down';
  return true;
}

/** 화면 한 줄 요약 — 왜 이 종목이 떴는지 (5분 변화는 옆 배지에 이미 있다) */
export function spikeNote(input: SpikeMetrics): string {
  const parts: string[] = [];
  if (input.volMultiple >= 1.8) parts.push(`거래량 ${input.volMultiple.toFixed(1)}배`);
  if (input.oiChangePct != null && Math.abs(input.oiChangePct) >= 0.3) {
    parts.push(`OI ${input.oiChangePct > 0 ? '+' : ''}${input.oiChangePct.toFixed(2)}%`);
  }
  if (parts.length) return parts.join(' · ');
  if (Math.abs(input.change15m) >= 0.3) return `15분 ${input.change15m > 0 ? '+' : ''}${input.change15m.toFixed(2)}%`;
  return '아직 뚜렷한 변동 없음';
}
