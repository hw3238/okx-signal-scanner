/**
 * 🧪 나만의 전략 백테스트 랩 엔진 — 사용자가 고른 기법·손절폭·목표 R로 과거 봉을 즉시 시뮬레이션한다.
 *
 * 원칙
 *  1) 시그널 탐지는 앱이 실제로 쓰는 `DETECTORS`(7대 매매기법)를 **그대로** 재사용한다.
 *     백테스트 랩만의 다른 규칙을 만들면 "랩에서는 되는데 실전에서는 안 되는" 착시가 생긴다.
 *  2) 사용자가 정하는 것은 두 가지뿐: **손절폭(%)** 과 **목표 R 배수**. 진입가는 탐지기가 준 가격,
 *     손절·목표는 진입가 기준으로 다시 계산한다.
 *  3) 수수료는 기본 왕복 0.12% — R로 환산해 모든 체결에서 뺀다(승리도 손실도 실제보다 좋게 보이지 않게).
 *  4) 아직 청산되지 않은 마지막 체결은 `open` 으로 남기고 통계에서 뺀다(미래 정보를 쓰지 않는다).
 *  · 순수 함수라 단위 검증(`scripts/okx-check.ts`)이 가능하다.
 */
import type { Candle, Side, TF } from './types';
import { STRATEGY_BY_ID } from './types';
import { buildSeries, type Series } from './indicators';
import { DETECTORS } from './strategies';

export const LAB_MAX_BARS = 500;
export const LAB_HORIZON = 42;
/** 왕복 수수료(%) — OKX 무기한 테이커 기준 */
export const LAB_FEE_PCT = 0.12;

export interface LabConfig {
  /** 돌릴 기법 id 목록 */
  strategyIds: string[];
  /** 손절폭(%) — 진입가 대비 */
  stopPct: number;
  /** 목표 R 배수 */
  targetR: number;
  /** 왕복 수수료(%) */
  feePct?: number;
  /** 청산을 기다리는 최대 봉 수 */
  horizon?: number;
}

export type LabResultKind = 'win' | 'loss' | 'open';

export interface LabTrade {
  strategyId: string;
  /** 화면 표기용 기법 이름 */
  strategy: string;
  side: Side;
  entryIdx: number;
  exitIdx: number | null;
  entry: number;
  stop: number;
  target: number;
  exit: number | null;
  result: LabResultKind;
  /** 수수료 차감 후 R */
  r: number;
  /** 봉 시작 시각(ms) */
  at: number;
  bars: number;
}

export interface LabStats {
  n: number;
  wins: number;
  losses: number;
  opens: number;
  winRate: number;
  /** 1건 기대값(R) */
  expectancy: number;
  totalR: number;
  avgWinR: number;
  avgLossR: number;
  /** 손익비 = 평균 이익 R / 평균 손실 R */
  rr: number;
  /** 이익 합 / 손실 합 */
  profitFactor: number;
  /** 누적 R 최대 낙폭(양수) */
  mdd: number;
  /** 수수료로 깎인 누적 R */
  feeR: number;
}

export interface LabEquityPoint {
  at: number;
  /** 누적 R */
  cumR: number;
}

export interface LabOutcome {
  instrument: string;
  tf: TF;
  bars: number;
  from: number;
  to: number;
  trades: LabTrade[];
  stats: LabStats;
  curve: LabEquityPoint[];
  feePct: number;
  stopPct: number;
  targetR: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** 손절폭·목표 R로 진입가 기준 손절·목표 가격을 만든다. */
export function labLevels(entry: number, side: Side, stopPct: number, targetR: number) {
  const risk = (entry * Math.max(0.01, stopPct)) / 100;
  const stop = side === 'long' ? entry - risk : entry + risk;
  const target = side === 'long' ? entry + risk * targetR : entry - risk * targetR;
  return { stop, target, risk };
}

/**
 * 진입 1건의 청산을 봉 고·저로 판정한다.
 *  · 같은 봉에서 손절과 목표가 모두 닿으면 **손절 우선**(보수적 판정).
 *  · `horizon` 봉 안에 아무것도 닿지 않으면 open.
 */
export function resolveLabTrade(
  candles: Candle[],
  entryIdx: number,
  side: Side,
  entry: number,
  stop: number,
  target: number,
  horizon = LAB_HORIZON,
): { exitIdx: number | null; exit: number | null; result: LabResultKind; bars: number; r: number } {
  const risk = Math.abs(entry - stop);
  const last = candles.length - 1;
  const end = Math.min(entryIdx + horizon, last);
  for (let j = entryIdx + 1; j <= end; j += 1) {
    const c = candles[j];
    if (side === 'long') {
      if (c.l <= stop) return { exitIdx: j, exit: stop, result: 'loss', bars: j - entryIdx, r: -1 };
      if (c.h >= target) {
        const r = risk > 0 ? (target - entry) / risk : 0;
        return { exitIdx: j, exit: target, result: 'win', bars: j - entryIdx, r };
      }
    } else {
      if (c.h >= stop) return { exitIdx: j, exit: stop, result: 'loss', bars: j - entryIdx, r: -1 };
      if (c.l <= target) {
        const r = risk > 0 ? (entry - target) / risk : 0;
        return { exitIdx: j, exit: target, result: 'win', bars: j - entryIdx, r };
      }
    }
  }
  return { exitIdx: null, exit: null, result: 'open', bars: last - entryIdx, r: 0 };
}

/**
 * 기법 하나를 시뮬레이션한다.
 *  · 같은 기법이 포지션을 들고 있는 동안은 새 진입을 잡지 않는다(실전 자동매매와 같은 중복 방지).
 *  · 탐지기 워밍업(`meta.warmup`) 전 봉은 건너뛴다.
 */
export function simulateStrategy(
  candles: Candle[],
  series: Series,
  tf: TF,
  strategyId: string,
  config: LabConfig,
): LabTrade[] {
  const detect = DETECTORS[strategyId];
  const meta = STRATEGY_BY_ID[strategyId];
  if (!detect || !meta || candles.length < meta.warmup + 5) return [];
  const stopPct = clamp(config.stopPct, 0.2, 30);
  const targetR = clamp(config.targetR, 0.5, 10);
  const feePct = config.feePct ?? LAB_FEE_PCT;
  const horizon = config.horizon ?? LAB_HORIZON;
  const feeR = stopPct > 0 ? feePct / stopPct : 0;
  const trades: LabTrade[] = [];
  let blockedUntil = -1;
  const lastIdx = candles.length - 1;
  for (let i = Math.max(meta.warmup, 1); i <= lastIdx; i += 1) {
    if (i <= blockedUntil) continue;
    const setup = detect(candles, series, i, tf);
    if (!setup || !(setup.entry > 0)) continue;
    const { stop, target } = labLevels(setup.entry, setup.side, stopPct, targetR);
    const res = resolveLabTrade(candles, i, setup.side, setup.entry, stop, target, horizon);
    const r = res.result === 'open' ? 0 : res.result === 'win' ? res.r - feeR : -1 - feeR;
    trades.push({
      strategyId,
      strategy: meta.short,
      side: setup.side,
      entryIdx: i,
      exitIdx: res.exitIdx,
      entry: setup.entry,
      stop,
      target,
      exit: res.exit,
      result: res.result,
      r,
      at: candles[i].t,
      bars: res.bars,
    });
    blockedUntil = res.exitIdx ?? Math.min(lastIdx, i + horizon);
  }
  return trades;
}

/** 여러 기법을 한 번에 — 기법별로 따로 돌린 뒤 시간순으로 합친다. */
export function runLab(
  candles: Candle[],
  tf: TF,
  config: LabConfig,
  instrument = '',
): LabOutcome {
  const series = buildSeries(candles);
  const trades: LabTrade[] = [];
  for (const id of config.strategyIds) {
    // 전체(All)일 때 같은 봉에서 두 기법이 겹치면 서로 다른 가상 포지션이 된다 —
    // 랩은 "기법별 성과 합산"이 목적이므로 겹침을 허용하되 화면에 기법 이름을 남긴다.
    trades.push(...simulateStrategy(candles, series, tf, id, config));
  }
  trades.sort((a, b) => a.at - b.at || a.entryIdx - b.entryIdx);
  return {
    instrument,
    tf,
    bars: candles.length,
    from: candles.length ? candles[0].t : 0,
    to: candles.length ? candles[candles.length - 1].t : 0,
    trades,
    stats: summarizeLab(trades, config.feePct ?? LAB_FEE_PCT, config.stopPct),
    curve: equityCurve(trades),
    feePct: config.feePct ?? LAB_FEE_PCT,
    stopPct: config.stopPct,
    targetR: config.targetR,
  };
}

/** 누적 R 곡선 — 종료된 체결만 시간순 */
export function equityCurve(trades: LabTrade[]): LabEquityPoint[] {
  let cum = 0;
  const points: LabEquityPoint[] = [];
  for (const t of trades) {
    if (t.result === 'open') continue;
    cum += t.r;
    points.push({ at: t.at, cumR: Math.round(cum * 1000) / 1000 });
  }
  return points;
}

/** 최대 낙폭(peak → trough, R) */
export function maxDrawdown(curve: LabEquityPoint[]): number {
  let peak = 0;
  let mdd = 0;
  let cum = 0;
  for (const p of curve) {
    cum = p.cumR;
    peak = Math.max(peak, cum);
    mdd = Math.max(mdd, peak - cum);
  }
  return Math.round(mdd * 1000) / 1000;
}

export function summarizeLab(trades: LabTrade[], feePct = LAB_FEE_PCT, stopPct = 3.5): LabStats {
  const closed = trades.filter((t) => t.result !== 'open');
  const wins = closed.filter((t) => t.result === 'win');
  const losses = closed.filter((t) => t.result === 'loss');
  const n = closed.length;
  const totalR = closed.reduce((sum, t) => sum + t.r, 0);
  const winSum = wins.reduce((sum, t) => sum + t.r, 0);
  const lossSum = Math.abs(losses.reduce((sum, t) => sum + t.r, 0));
  const avgWinR = wins.length ? winSum / wins.length : 0;
  const avgLossR = losses.length ? lossSum / losses.length : 0;
  const feeR = n * (stopPct > 0 ? feePct / stopPct : 0);
  return {
    n,
    wins: wins.length,
    losses: losses.length,
    opens: trades.length - n,
    winRate: n ? (wins.length / n) * 100 : 0,
    expectancy: n ? totalR / n : 0,
    totalR,
    avgWinR,
    avgLossR,
    rr: avgLossR > 0 ? avgWinR / avgLossR : 0,
    profitFactor: lossSum > 0 ? winSum / lossSum : winSum > 0 ? Infinity : 0,
    mdd: maxDrawdown(equityCurve(trades)),
    feeR,
  };
}
