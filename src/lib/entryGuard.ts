/**
 * 🛡️ v1.2.1 — 진입 전 **표시 계층** (낡은 데이터 가드 · 비용/R · 확인창 요약)
 *
 * 여기 있는 것은 **글자와 숫자만** 만든다.
 *  · 데이터 나이·비용/R·확인 요약은 화면에 보여 주기 위한 계산이며,
 *    시그널 생성·주문 차단 조건(`autotrade.ts`·`browserAutoTrade.ts`·`useAutoTrade.ts` 의
 *    `evaluateEntry`/`planAutoOrder`/`quickOrder`)은 이 모듈을 부르지 않는다.
 *  · 순수 함수만 두어 `scripts/okx-check.ts` 가 경계값을 그대로 검증한다.
 */
import type { Signal } from '../engine/types';
import { countdownText } from '../engine/okxIntel';
import { fmtPrice } from './format';

/* ------------------------------------------------------------------ *
 * 1) 낡은 데이터 가드 — now − 마지막 스캔 완료 시각
 * ------------------------------------------------------------------ */

/** 데이터 나이 단계 — 신선 / 주의 / 경고 / 위험 */
export type DataAgeLevel = 'fresh' | 'warn' | 'stale' | 'danger';

/** 기본 자동 갱신 주기(초) — 이보다 길면 임계값을 주기에 비례해 늘린다 */
export const DATA_AGE_BASE_REFRESH_SEC = 60;
/** 기본 임계값(분) — 신선 ≤2 · 주의 ≤5 · 경고 ≤10 · 위험 >10 */
export const DATA_AGE_BASE_MIN = { fresh: 2, warn: 5, stale: 10 } as const;

export interface DataAgeThresholds {
  /** 이하이면 신선(0~2분) */
  freshMin: number;
  /** 이하이면 주의(2분 초과~5분 이하) */
  warnMin: number;
  /** 이하이면 경고(5분 초과~10분 이하), 초과는 위험 */
  staleMin: number;
}

/**
 * 자동 갱신 주기(초)에 따른 나이 임계값(분).
 *  · refreshSec ≤ 60(또는 0 = 꺼짐)이면 기본 2/5/10분.
 *  · 60초보다 길면 그 주기의 2·5·10배로 비례하되 최소 2/5/10분은 유지한다.
 *    예) 120초 → 4/10/20분 · 300초 → 10/25/50분
 */
export function dataAgeThresholdsMin(refreshSec: number): DataAgeThresholds {
  const sec = Number.isFinite(refreshSec) && refreshSec > 0 ? refreshSec : DATA_AGE_BASE_REFRESH_SEC;
  const factor = sec > DATA_AGE_BASE_REFRESH_SEC ? sec / DATA_AGE_BASE_REFRESH_SEC : 1;
  return {
    freshMin: Math.max(DATA_AGE_BASE_MIN.fresh, DATA_AGE_BASE_MIN.fresh * factor),
    warnMin: Math.max(DATA_AGE_BASE_MIN.warn, DATA_AGE_BASE_MIN.warn * factor),
    staleMin: Math.max(DATA_AGE_BASE_MIN.stale, DATA_AGE_BASE_MIN.stale * factor),
  };
}

export interface DataAgeInfo {
  /** 나이(ms) — 0 이상으로 자른다 */
  ageMs: number;
  /** 표시용 분 — 내림 */
  ageMin: number;
  /** 마지막 스캔 완료 시각(ms) */
  at: number;
  level: DataAgeLevel;
  thresholds: DataAgeThresholds;
}

const MIN_MS = 60_000;

/** 나이(ms) → 단계. 경계는 **이하** 포함: ≤2분 신선 · ≤5분 주의 · ≤10분 경고 · >10분 위험 */
export function dataAgeLevelOf(ageMs: number, thresholds: DataAgeThresholds): DataAgeLevel {
  const age = Math.max(0, Number.isFinite(ageMs) ? ageMs : 0);
  if (age <= thresholds.freshMin * MIN_MS) return 'fresh';
  if (age <= thresholds.warnMin * MIN_MS) return 'warn';
  if (age <= thresholds.staleMin * MIN_MS) return 'stale';
  return 'danger';
}

/** 마지막 스캔 완료 시각 → 데이터 나이. 시각이 없으면 null(표시 생략) */
export function dataAgeOf(at: number, now: number, refreshSec = DATA_AGE_BASE_REFRESH_SEC): DataAgeInfo | null {
  if (!Number.isFinite(at) || at <= 0) return null;
  const ageMs = Math.max(0, (Number.isFinite(now) ? now : Date.now()) - at);
  const thresholds = dataAgeThresholdsMin(refreshSec);
  return {
    ageMs,
    ageMin: Math.floor(ageMs / MIN_MS),
    at,
    level: dataAgeLevelOf(ageMs, thresholds),
    thresholds,
  };
}

/** 스캔 상태(구조만 받는다) → 데이터 나이. 완료 시각이 없으면 티커 수신 시각을 쓴다. */
export function dataAgeFromState(
  state: { finishedAt?: number; tickersAt?: number },
  now: number,
  refreshSec = DATA_AGE_BASE_REFRESH_SEC,
): DataAgeInfo | null {
  const at = state.finishedAt && state.finishedAt > 0 ? state.finishedAt : state.tickersAt ?? 0;
  return dataAgeOf(at, now, refreshSec);
}

/** 상태 바 배지 문구 — 단계별로 다르게 */
export function dataAgeBadgeLabel(age: DataAgeInfo): string {
  switch (age.level) {
    case 'fresh':
      return age.ageMin < 1 ? '방금 갱신' : `최신 · ${age.ageMin}분 전`;
    case 'warn':
      return `데이터 ${age.ageMin}분 전`;
    case 'stale':
      return '오래된 데이터 · 재스캔 권장';
    case 'danger':
      return `⛔ 데이터 ${age.ageMin}분 전 · 재스캔 필요`;
  }
}

/** 확인창에 쓰는 나이 한 줄 */
export function dataAgeShortText(age: DataAgeInfo): string {
  if (age.level === 'stale') return `${age.ageMin}분 전 · 오래된 데이터`;
  if (age.level === 'danger') return `${age.ageMin}분 전 · 위험`;
  return `${age.ageMin}분 전`;
}

/** 툴팁 — 기준 임계값까지 함께 보여 준다 */
export function dataAgeTitle(age: DataAgeInfo, refreshSec = DATA_AGE_BASE_REFRESH_SEC): string {
  const t = age.thresholds;
  const f = (m: number) => (Number.isInteger(m) ? String(m) : m.toFixed(1));
  return `마지막 스캔 완료 기준 ${age.ageMin}분 지남 · 기준 신선 ≤${f(t.freshMin)}분 / 주의 ≤${f(t.warnMin)}분 / 경고 ≤${f(t.staleMin)}분 (자동 갱신 ${
    refreshSec > 0 ? `${refreshSec}초` : '꺼짐'
  })`;
}

/** 카드 강조 대상 — 5분 임계값(경고)을 넘은 단계 */
export function isStaleDataLevel(level: DataAgeLevel | null | undefined): level is 'stale' | 'danger' {
  return level === 'stale' || level === 'danger';
}

/** 10분 임계값(위험)을 넘었나 — 확인창 맨 앞 경고 줄 */
export function isDangerDataLevel(level: DataAgeLevel | null | undefined): boolean {
  return level === 'danger';
}

/* ------------------------------------------------------------------ *
 * 2) 비용/R — 왕복 비용% ÷ SL 거리%
 * ------------------------------------------------------------------ */

/** 테이커 수수료 한쪽(%) — ALPHA 검증 가정 */
export const TAKER_FEE_PCT = 0.05;
/** 슬리피지 한쪽(%) — ALPHA 검증 가정 */
export const SLIPPAGE_PCT = 0.03;
/** 왕복 비용(%) = 테이커 0.05%×2 + 슬리피지 0.03%×2 = 0.16% (펀딩비 제외) */
export const ROUND_TRIP_COST_PCT = TAKER_FEE_PCT * 2 + SLIPPAGE_PCT * 2;
/** 계산식·가정 문구 — 툴팁·작은 글씨·확인창에 그대로 쓴다 (펀딩비 제외 명시) */
export const COST_R_ASSUMPTION = '테이커 0.05%×2 + 슬리피지 0.03%×2 = 0.16%, 펀딩비 제외';
/** 이 값을 **초과**하면 경고 배지 */
export const COST_R_WARN = 0.15;
/** 이 값을 초과하면 황색 대신 빨강 강조 */
export const COST_R_HIGH = 0.3;

export type CostRLevel = 'ok' | 'warn' | 'high';

export interface CostRInfo {
  /** 왕복 비용(%) — 0.16 */
  costPct: number;
  /** SL 거리(%) — |진입가 − 손절가| ÷ 진입가 × 100 */
  slPct: number;
  /** 비용/R = 왕복 비용% ÷ SL 거리% */
  costR: number;
  level: CostRLevel;
  /** 카드·확인창에 보여 줄 문구 */
  label: string;
  /** 계산식·가정 툴팁 (펀딩비 제외 포함) */
  title: string;
}

/** 비용/R 수치 → 단계. 0.15R **초과**면 경고, 0.30R 초과면 빨강 강조 */
export function costRLevelOf(costR: number): CostRLevel {
  if (!Number.isFinite(costR)) return 'ok';
  if (costR > COST_R_HIGH + 1e-9) return 'high';
  if (costR > COST_R_WARN + 1e-9) return 'warn';
  return 'ok';
}

/** SL 거리(%) — 계산할 수 없으면 null */
export function stopDistancePct(signal: Pick<Signal, 'entry' | 'stop'>): number | null {
  const { entry, stop } = signal;
  if (!(entry > 0) || !(stop > 0) || entry === stop) return null;
  const pct = (Math.abs(entry - stop) / entry) * 100;
  return pct > 0 && Number.isFinite(pct) ? pct : null;
}

/** TP1 거리(%) — 시그널의 목표가(target) 기준 */
export function targetDistancePct(signal: Pick<Signal, 'entry' | 'target'>): number | null {
  const { entry, target } = signal;
  if (!(entry > 0) || !(target > 0) || entry === target) return null;
  const pct = (Math.abs(target - entry) / entry) * 100;
  return pct > 0 && Number.isFinite(pct) ? pct : null;
}

/** 시그널 → 비용/R. 계산 불가(0 등)면 null(표시 생략) */
export function costROf(signal: Pick<Signal, 'entry' | 'stop'>): CostRInfo | null {
  const slPct = stopDistancePct(signal);
  if (slPct == null) return null;
  const costPct = ROUND_TRIP_COST_PCT;
  const costR = costPct / slPct;
  if (!Number.isFinite(costR)) return null;
  const level = costRLevelOf(costR);
  const fixed = costR.toFixed(2);
  const label = level === 'ok' ? `비용/R ${fixed}R` : `비용 대비 손절 좁음 · ${fixed}R`;
  const title = `비용/R ${fixed}R = 왕복 비용 ${costPct.toFixed(2)}% ÷ SL 거리 ${slPct.toFixed(
    2,
  )}% · 가정: ${COST_R_ASSUMPTION}`;
  return { costPct, slPct, costR, level, label, title };
}

/* ------------------------------------------------------------------ *
 * 3) 진입 전 확인 요약 — 퀵오더 window.confirm 문구
 * ------------------------------------------------------------------ */

export interface EntryFunding {
  /** 현재 정산 주기 펀딩비(% · OKX 원값) */
  ratePct: number;
  /** 다음 정산 시각(ms) */
  nextUpdate: number;
  /** 정산 주기(시간) */
  interval?: number;
}

export interface EntryConfirmInput {
  signal: Pick<Signal, 'base' | 'symbol' | 'side' | 'entry' | 'stop' | 'target' | 'tf' | 'decimals'>;
  dataAge: DataAgeInfo | null;
  funding?: EntryFunding | null;
  /** 'live' 실거래 / 'demo' 모의 */
  mode?: 'live' | 'demo';
  now?: number;
}

/** 확인창 맨 앞에 붙는 위험 한 줄 — 10분(위험 단계) 초과일 때만 */
export function entryConfirmDangerLine(age: DataAgeInfo | null): string | null {
  if (!age || !isDangerDataLevel(age.level)) return null;
  return `🚨 데이터 ${age.ageMin}분 전 — 오래된 데이터입니다. 재스캔 후 진입을 권장합니다.`;
}

/**
 * 진입 전 확인 요약 문구(줄바꿈 텍스트).
 *  · 종목 · 방향 · 진입가 · SL 거리(%) · TP1 거리(%) · 다음 펀딩(남은 시간 + 현재 rate) · 데이터 나이 · 비용/R.
 *  · 주문 인자·금액·레버리지 계산에는 관여하지 않는다 — 문구만 만든다.
 */
export function entryConfirmText(input: EntryConfirmInput): string {
  const now = input.now ?? Date.now();
  const s = input.signal;
  const dec = s.decimals;
  const side = s.side === 'long' ? '롱' : '숏';
  const sl = stopDistancePct(s);
  const tp = targetDistancePct(s);
  const cost = costROf(s);
  const lines: string[] = [];

  const danger = entryConfirmDangerLine(input.dataAge);
  if (danger) {
    lines.push(danger);
    lines.push('');
  }

  lines.push(
    `${input.mode === 'live' ? '[실거래]' : '[모의]'} ${s.base} ${side} 진입 확인 · ${s.symbol} ${s.tf}`,
  );
  lines.push(`· 종목: ${s.base} (${s.symbol})`);
  lines.push(`· 방향: ${side}${s.side === 'long' ? ' · 매수' : ' · 매도'}`);
  lines.push(`· 진입가: ${fmtPrice(s.entry, dec)}`);
  lines.push(
    `· SL 거리: ${sl != null ? `${sl.toFixed(2)}% (${fmtPrice(s.stop, dec)})` : '계산 불가'}`,
  );
  lines.push(
    `· TP1 거리: ${tp != null ? `${tp.toFixed(2)}% (${fmtPrice(s.target, dec)})` : '계산 불가'}`,
  );
  if (input.funding && Number.isFinite(input.funding.ratePct) && input.funding.nextUpdate > 0) {
    const remain = Math.max(0, input.funding.nextUpdate - now);
    const when = remain > 0 ? `${countdownText(input.funding.nextUpdate, now)} 후` : '정산 시각 경과';
    const cycle = input.funding.interval && input.funding.interval > 0 ? ` · ${input.funding.interval}시간 주기` : '';
    lines.push(`· 다음 펀딩: ${when} · 현재 ${input.funding.ratePct.toFixed(4)}%${cycle}`);
  }
  lines.push(`· 데이터 나이: ${input.dataAge ? dataAgeShortText(input.dataAge) : '확인 불가'}`);
  if (cost) {
    lines.push(
      `· ${cost.label} — 왕복 ${cost.costPct.toFixed(2)}% ÷ SL ${cost.slPct.toFixed(2)}% (${COST_R_ASSUMPTION})`,
    );
  }
  lines.push('');
  lines.push('이 내용으로 주문할까요?');
  return lines.join('\n');
}
