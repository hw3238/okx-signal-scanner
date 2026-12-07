/**
 * 🛡 SL 도달 전 선제 청산 + 수익 중 모멘텀 익절·트레일링 — v1.6.2
 *
 *  사용자 요청(1): "자동매매 때 SL에 닿기 전 손절을 해야 된다고 판단이 되는 경우 손절해도 돼" (v1.5.4)
 *  사용자 요청(2): "수익을 보고 있을 때 모멘텀이 꺾이거나 SL 이전에 정리해야 되는 상황이면 포지션을 정리" (v1.6.2)
 *
 *  손절가까지 기다리지 않고 청산하는 **객관적인 규칙**만 다룬다.
 *   · 반대 시그널 — 포지션을 연 뒤 같은 종목에 반대 방향의 유효 시그널이 새로 포착됨
 *     (v1.6.2 — 손실 구간은 물론 **수익 구간(+0.3R 이상)에서도** 수익을 확정하고 정리)
 *   · 구조 붕괴 — 마지막으로 **마감된** 캔들이 진입 반대쪽으로 강한 장대봉으로 마감하며
 *     단기 EMA(9)와 진입가를 함께 이탈(추세 훼손)
 *   · 본절 보호 — +0.8R 이상 갔던 포지션이 본절 부근까지 되돌아옴
 *   · 모멘텀 꺾임 익절(v1.6.2) — +0.35R 이상 수익 중, 마감 캔들이 강한 반전봉으로 EMA9을 이탈하거나
 *     RSI(14) 과열·과매도에서 반대로 돌아서면 수익을 확정
 *   · 수익 트레일링(v1.6.2) — +1.2R 이상 갔던 포지션이 고점 대비 40%(최소 0.5R)를 되돌리고
 *     반대 방향으로 마감하면 남은 수익을 지키고 청산
 *
 *  기법별 조기 손절(v1.6.7):
 *   · 빠른 손절형 — `스윕·OB`·`트랩바·HTF`·`B&R 20`·`모멘텀·클라이맥스`
 *     손실 −0.25R 이하 + **15분봉·5분봉이 동시에** 진입 반대 방향으로 꺾이면 즉시 전량 컷
 *   · 여유·분할형 — `CRT·FVG·CISD`·`EMA 눌림·반등`·`ST·돈치안`
 *     손실 −0.45R 이하 + 15분·5분 동시 꺾임이면 **50% 분할 손절 1회**, 나머지 절반은 원래 SL·구조 붕괴까지 유지
 *   · 전략 ID를 모르는 포지션(수동 진입 등)은 보수적으로 여유·분할형으로 본다
 *
 *  휩쏘 방지 원칙:
 *   · 진입 후 최소 2분은 건드리지 않는다(첫 흔들림 보호)
 *   · 마감된 캔들만 본다(진행 중 캔들의 꼬리로 판단하지 않음)
 *   · 작은 몸통·EMA 근처 노이즈는 무시(장대봉 + 0.15% 이상 이탈 요구)
 *   · 손절가 −0.95R 이내로 이미 붙었으면 거래소 SL에 맡긴다
 *   · 같은 종목은 5분에 한 번만 시도한다(서비스 쪽 쿨다운)
 *
 *  네이티브(`AutoTradeService` + `EarlyStopRule.java`)가 같은 규칙으로 실제 청산을 하고,
 *  이 파일은 웹에서 같은 판단을 보여 주고 검증하기 위한 순수 함수다.
 */
import { STRATEGY_BY_ID } from '../engine/types';
import type { Side } from '../engine/types';

export interface EarlyExitCandle {
  /** 마감 시각(ms) — 진행 중인 봉은 넣지 않는다 */
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface EarlyExitInput {
  /** 설정의 `조기 손절 보호` 토글 */
  enabled: boolean;
  side: Side;
  entry: number;
  /** 거래소에 걸어 둔 손절가 */
  stop: number;
  /** 현재가(마크/체결가) */
  price: number;
  /** 포지션 진입 시각(ms) */
  openedAt: number;
  now: number;
  /** 진입 후 도달한 최대 유리 R (모르면 0) */
  peakR?: number;
  /** 포지션을 연 뒤 같은 종목에 새로 포착된 **반대 방향** 시그널 시각(없으면 0) */
  oppositeSignalAt?: number;
  /** 50% 반익절을 이미 마쳤는가 — 본절 보호 기준을 +0.05R 로 강화(v1.5.6, 네이티브와 동일) */
  partialTpDone?: boolean;
  /** 마감된 캔들 — 오래된 → 최신 순 (15분봉) */
  candles: EarlyExitCandle[];
  /**
   * v1.6.7 — 마감된 5분봉(오래된 → 최신 순).
   * 15분봉과 **동시에** 꺾였을 때만 기법별 조기 손절을 발동한다. 없으면 기법별 조기 손절을 건너뛴다.
   */
  candles5m?: EarlyExitCandle[];
  /** 포지션을 연 매매기법 ID(`sweep-ob` 등) — 모르면 여유·분할형으로 본다 */
  strategyId?: string | null;
  /** 이 포지션에서 50% 분할 조기 손절을 이미 했는가 — 여유형은 1회만 */
  partialSlDone?: boolean;
}

export type EarlyExitCode =
  | 'off'
  | 'none'
  | 'too-early'
  | 'near-stop'
  | 'opposite-signal'
  | 'structure-break'
  | 'breakeven'
  | 'partial-breakeven'
  | 'momentum-reversal'
  | 'profit-trailing'
  | 'strategy-early-full'
  | 'strategy-early-partial';

/** 청산 실행 방식 — 네이티브가 수량을 정할 때 쓴다 */
export type EarlyStopAction = 'none' | 'full' | 'partial-50';

/** 매매기법 성격 — 빠른 손절형 / 여유·분할형 */
export type StrategyStopProfile = 'fast' | 'loose';

export interface EarlyExitDecision {
  exit: boolean;
  code: EarlyExitCode;
  /** 로그·알림에 그대로 쓰는 사람 말 사유 */
  reason: string;
  /** 현재 손익 R */
  currentR: number;
  /** 전량 청산(full) · 50% 분할(partial-50) · 없음(none) */
  action: EarlyStopAction;
  /** 로그 앞에 붙는 태그 — 기법별 손절은 사유가 한눈에 보이게 */
  tag: string;
}

/** 진입 직후 휩쏘 보호 — 이 시간 동안은 조기 청산하지 않는다 */
export const EARLY_STOP_MIN_AGE_MS = 120_000;
/** 반대 시그널로 청산할 때 인정하는 최대 시그널 경과 시간 */
export const EARLY_STOP_SIGNAL_MAX_AGE_MS = 6 * 3_600_000;
/** 같은 종목 조기 청산 재시도 간격 */
export const EARLY_STOP_COOLDOWN_MS = 5 * 60_000;
/** 장대봉 기준(구조 붕괴) — 직전 10봉 평균 몸통의 배수 */
export const EARLY_STOP_BODY_MULT = 1.3;
/** 강한 반전봉 기준(모멘텀 꺾임) — 직전 10봉 평균 몸통의 배수 */
export const EARLY_EXIT_MOMENTUM_BODY_MULT = 1.25;
/** 모멘텀 꺾임 익절은 이만큼 수익 중일 때만 */
export const EARLY_EXIT_MOMENTUM_MIN_R = 0.35;
/** 수익 트레일링은 이만큼(peakR) 벌었던 포지션만 */
export const EARLY_EXIT_TRAIL_MIN_PEAK_R = 1.2;
/** 트레일링 최소 되돌림 R — peakR 이 작을 때 바닥선 */
export const EARLY_EXIT_TRAIL_MIN_GIVEBACK_R = 0.5;
/** 트레일링 되돌림 비율 — 고점의 40% */
export const EARLY_EXIT_TRAIL_GIVEBACK_RATIO = 0.4;
/** RSI 기간·과열/과매도 기준·반전 폭 */
export const RSI_PERIOD = 14;
export const RSI_HOT = 68;
export const RSI_COLD = 32;
export const RSI_TURN_DELTA = 2;
/** 장대봉 최소 몸통 비율(가격 대비 0.15%) — 저가 코인의 잔물결 제외 */
const MIN_BODY_PCT = 0.0015;
/** EMA9 이탈 판정 여유(0.05%) */
const EMA_BREAK_MARGIN = 0.0005;
/** 수익 구간 판단이 필요한 지표 계산 최소 봉 수 */
export const EARLY_EXIT_MIN_CANDLES = 16;

/* ------------------------------------------------------------------ *
 * 기법별 조기 손절 (v1.6.7)
 * ------------------------------------------------------------------ */

/** 빠른 손절형 — 스윕형·돌파형은 자리가 틀리면 바로 빠져야 손실이 작다 */
export const FAST_STOP_STRATEGY_IDS = ['sweep-ob', 'trap-bar-fade', 'break-retest-20', 'momentum-climax'] as const;
/** 여유·분할형 — 추세 지속형은 되돌림을 견디고 절반만 덜어낸다 */
export const LOOSE_STOP_STRATEGY_IDS = ['crt-fvg-cisd', 'ema-pullback-rsi', 'supertrend-donchian'] as const;
/** 빠른형 조기 손절 손실 기준 */
export const STRATEGY_STOP_FAST_R = -0.25;
/** 여유형(50% 분할) 조기 손절 손실 기준 */
export const STRATEGY_STOP_LOOSE_R = -0.45;
/** 분할 손절 비중 — 보유의 절반 */
export const PARTIAL_SL_SPLIT = 0.5;
/** 꺾임 판단에 필요한 최소 마감 봉 수(EMA9) */
export const TURN_MIN_CANDLES = 10;

/** 전략 ID → 손절 성격. 모르는 ID·미지정은 보수적으로 여유·분할형 */
export function strategyStopProfileOf(strategyId?: string | null): StrategyStopProfile {
  const id = (strategyId ?? '').trim();
  if ((FAST_STOP_STRATEGY_IDS as readonly string[]).includes(id)) return 'fast';
  return 'loose';
}

/** 사유 문구에 쓰는 기법 이름 — 모르면 '전략 미상' */
export function strategyLabelOf(strategyId?: string | null): string {
  const id = (strategyId ?? '').trim();
  const meta = id ? STRATEGY_BY_ID[id] : undefined;
  return meta ? meta.short : '전략 미상';
}

export interface TurnSignal {
  /** 마지막 마감 봉이 진입 반대 방향 */
  against: boolean;
  /** 종가가 EMA9을 이탈 */
  emaBreak: boolean;
  /** RSI(14)가 반대 방향으로 전환(롱: 하락 · 숏: 상승) */
  rsiTurn: boolean;
  /** 꺾임 = 반대 마감 + (EMA9 이탈 또는 RSI 전환) */
  turned: boolean;
  ema: number;
  rsiNow: number;
  rsiPrev: number;
}

/**
 * 한 타임프레임이 진입 반대 방향으로 **꺾였는지** 본다.
 *  · 마감 봉만 사용하고, 롱은 음봉·숏은 양봉 마감을 요구한다.
 *  · 그 위에 EMA9 이탈(0.05% 여유) 또는 RSI(14) 반전(2 이상) 중 하나를 요구해 잔물결을 거른다.
 */
export function turnSignalOf(candles: EarlyExitCandle[] | undefined, side: Side): TurnSignal {
  const rows = candles ?? [];
  const out: TurnSignal = { against: false, emaBreak: false, rsiTurn: false, turned: false, ema: 0, rsiNow: Number.NaN, rsiPrev: Number.NaN };
  if (rows.length < TURN_MIN_CANDLES) return out;
  const last = rows[rows.length - 1];
  out.against = side === 'long' ? last.close < last.open : last.close > last.open;
  out.ema = emaLast(rows.slice(-30).map((x) => x.close), 9);
  out.emaBreak = out.ema > 0
    ? side === 'long'
      ? last.close < out.ema * (1 - EMA_BREAK_MARGIN)
      : last.close > out.ema * (1 + EMA_BREAK_MARGIN)
    : false;
  if (rows.length >= RSI_PERIOD + 2) {
    const rsi = rsiSeries(rows.map((x) => x.close), RSI_PERIOD);
    out.rsiNow = rsi[rsi.length - 1];
    out.rsiPrev = rsi[rsi.length - 2];
    if (Number.isFinite(out.rsiNow) && Number.isFinite(out.rsiPrev)) {
      out.rsiTurn = side === 'long'
        ? out.rsiPrev - out.rsiNow >= RSI_TURN_DELTA
        : out.rsiNow - out.rsiPrev >= RSI_TURN_DELTA;
    }
  }
  out.turned = out.against && (out.emaBreak || out.rsiTurn);
  return out;
}

/** 손익 R — 진입가·손절가로 정규화한 현재 손익(롱: +가 이익) */
export function rMultiple(side: Side, entry: number, stop: number, price: number): number {
  if (!(entry > 0) || !(stop > 0) || !(price > 0)) return 0;
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return 0;
  return ((side === 'long' ? price - entry : entry - price) / risk);
}

/** 지수이동평균의 마지막 값 */
export function emaLast(values: number[], period = 9): number {
  if (!values.length) return 0;
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i += 1) ema = values[i] * k + ema * (1 - k);
  return ema;
}

/**
 * Wilder RSI 계열 — 값이 모자란 앞 구간은 NaN.
 * 네이티브 `EarlyStopRule.rsi` 와 같은 계산(첫 period 개 변화의 단순평균 → 이후 지수평활).
 */
export function rsiSeries(values: number[], period = RSI_PERIOD): number[] {
  const out = new Array<number>(values.length).fill(Number.NaN);
  if (!values.length || values.length < period + 1) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  const at = (g: number, l: number): number => {
    if (l === 0) return g === 0 ? 50 : 100;
    if (g === 0) return 0;
    return 100 - 100 / (1 + g / l);
  };
  out[period] = at(avgGain, avgLoss);
  for (let i = period + 1; i < values.length; i += 1) {
    const diff = values[i] - values[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = at(avgGain, avgLoss);
  }
  return out;
}

export function evaluateEarlyExit(input: EarlyExitInput): EarlyExitDecision {
  const { side, entry, stop, price, openedAt, now } = input;
  const currentR = rMultiple(side, entry, stop, price);
  /** 전량 청산 결정 — 태그는 손익 부호에 맞춘다 */
  const fire = (code: EarlyExitCode, reason: string, action: EarlyStopAction = 'full', tag?: string): EarlyExitDecision => ({
    exit: true,
    code,
    reason,
    currentR,
    action,
    tag: tag ?? (currentR > 0 ? '🛡 조기 익절' : '🛡 조기 손절'),
  });
  const no = (code: EarlyExitCode, reason: string): EarlyExitDecision => ({
    exit: false,
    code,
    reason,
    currentR,
    action: 'none',
    tag: '',
  });

  if (!input.enabled) return no('off', '조기 손절 보호가 꺼져 있습니다.');
  if (!(entry > 0) || !(stop > 0) || !(price > 0)) return no('none', '진입가·손절가·현재가를 확인하지 못했습니다.');
  // 손절가를 이미 지났거나 −0.95R 이내로 붙었으면 거래소 SL 이 처리한다.
  if (side === 'long' ? price <= stop : price >= stop) return no('near-stop', '손절가에 이미 닿아 SL 처리에 맡깁니다.');
  if (currentR <= -0.95) return no('near-stop', '손절가 −0.95R 이내 — SL 처리에 맡깁니다.');
  if (now - openedAt < EARLY_STOP_MIN_AGE_MS) return no('too-early', '진입 직후 2분 보호 구간입니다.');

  /* 0) 반익절 후 본절 보호 — 남은 절반이 손실로 뒤집히기 전에 본절에서 지킨다(v1.5.6) */
  const peak = Number(input.peakR ?? 0);
  if (input.partialTpDone === true && currentR <= 0.05 && currentR > -0.4) {
    return fire(
      'partial-breakeven',
      `반익절 후 본절 보호 — 최대 +${peak.toFixed(2)}R → ${currentR.toFixed(2)}R`,
    );
  }

  /* 1) 반대 방향 시그널 — 진입 뒤에 포착된 것만. v1.6.2 부터 수익 구간도 수익 확정 */
  const signalAt = Number(input.oppositeSignalAt ?? 0);
  if (signalAt > openedAt && now - signalAt <= EARLY_STOP_SIGNAL_MAX_AGE_MS) {
    const inProfit = currentR > 0;
    return fire(
      'opposite-signal',
      inProfit
        ? `수익 중 반대 방향 시그널 — +${currentR.toFixed(2)}R 확정`
        : '반대 방향 시그널 감지',
    );
  }

  const candles = input.candles ?? [];
  const last = candles.length ? candles[candles.length - 1] : null;
  /** 마지막 마감 캔들이 진입 반대 방향으로 마감했는가 */
  const lastAgainst = last ? (side === 'long' ? last.close < last.open : last.close > last.open) : false;

  /* 2) 구조 붕괴 — 마감된 캔들 기준 */
  if (candles.length >= 12) {
    const c = candles[candles.length - 1];
    const prev = candles.slice(-11, -1);
    const avgBody = prev.reduce((sum, x) => sum + Math.abs(x.close - x.open), 0) / prev.length;
    const body = Math.abs(c.close - c.open);
    const ema = emaLast(candles.slice(-30).map((x) => x.close), 9);
    const against = side === 'long' ? c.close < c.open : c.close > c.open;
    const strong = avgBody > 0 && body >= avgBody * EARLY_STOP_BODY_MULT && body / c.close >= MIN_BODY_PCT;
    const beyondEma = side === 'long' ? c.close < ema * (1 - EMA_BREAK_MARGIN) : c.close > ema * (1 + EMA_BREAK_MARGIN);
    const inLoss = side === 'long' ? c.close < entry : c.close > entry;
    if (against && strong && beyondEma && inLoss && currentR <= -0.1) {
      return fire(
        'structure-break',
        `추세 구조 이탈 — ${side === 'long' ? '음봉' : '양봉'} 마감이 진입가·EMA9을 함께 이탈`,
      );
    }
  }

  /* 3) 본절 보호 — +0.8R 이상 갔던 포지션이 본절 부근으로 되돌아옴 */
  if (peak >= 0.8 && currentR <= 0.05 && currentR > -0.4) {
    return fire('breakeven', `본절 보호 — 최대 +${peak.toFixed(2)}R → ${currentR.toFixed(2)}R`);
  }

  /*
   * 3-b) 기법별 조기 손절 (v1.6.7)
   *   빠른 손절형 — −0.25R 이하 + 15분·5분봉 동시 꺾임 → 전량 컷
   *   여유·분할형 — −0.45R 이하 + 15분·5분봉 동시 꺾임 → 50% 분할 손절 1회(나머지는 원래 SL·구조 붕괴까지)
   *   · 5분봉을 못 받았으면 동시 확인이 불가능하므로 건너뛴다(기존 규칙만 적용).
   */
  const profile = strategyStopProfileOf(input.strategyId);
  const stopLine = profile === 'fast' ? STRATEGY_STOP_FAST_R : STRATEGY_STOP_LOOSE_R;
  if (currentR <= stopLine) {
    const turn15 = turnSignalOf(candles, side);
    const turn5 = turnSignalOf(input.candles5m, side);
    if (turn15.turned && turn5.turned) {
      const label = strategyLabelOf(input.strategyId);
      const how = `15분·5분봉 동시 모멘텀 꺾임 · ${label}`;
      if (profile === 'fast') {
        return fire('strategy-early-full', `조기 손절(빠른형) — ${how}`, 'full', '🛡 조기 손절(빠른형)');
      }
      if (input.partialSlDone !== true) {
        return fire('strategy-early-partial', `분할 손절 50% — ${how}`, 'partial-50', '🛡 분할 손절(50%)');
      }
    }
  }

  /* 4) 수익 트레일링 — +1.2R 이상 갔던 포지션이 고점 대비 40%(최소 0.5R)를 반납하고 반대로 마감 */
  if (
    peak >= EARLY_EXIT_TRAIL_MIN_PEAK_R &&
    currentR > 0 &&
    lastAgainst &&
    peak - currentR >= Math.max(EARLY_EXIT_TRAIL_MIN_GIVEBACK_R, peak * EARLY_EXIT_TRAIL_GIVEBACK_RATIO)
  ) {
    return fire(
      'profit-trailing',
      `수익 트레일링 — 최대 +${peak.toFixed(2)}R → +${currentR.toFixed(2)}R 되돌림`,
    );
  }

  /* 5) 모멘텀 꺾임 익절 — +0.35R 이상 수익 중 반전봉·RSI 반전 */
  if (currentR >= EARLY_EXIT_MOMENTUM_MIN_R && candles.length >= 15) {
    const c = candles[candles.length - 1];
    const prev = candles.slice(-11, -1);
    const avgBody = prev.reduce((sum, x) => sum + Math.abs(x.close - x.open), 0) / prev.length;
    const body = Math.abs(c.close - c.open);
    const strong = avgBody > 0 && body >= avgBody * EARLY_EXIT_MOMENTUM_BODY_MULT && body / c.close >= MIN_BODY_PCT;
    const ema = emaLast(candles.slice(-30).map((x) => x.close), 9);
    const beyondEma = side === 'long' ? c.close < ema * (1 - EMA_BREAK_MARGIN) : c.close > ema * (1 + EMA_BREAK_MARGIN);
    if (lastAgainst && strong && beyondEma) {
      return fire(
        'momentum-reversal',
        `모멘텀 꺾임 — 강한 ${side === 'long' ? '음봉' : '양봉'}이 EMA9을 이탈`,
      );
    }

    if (candles.length >= RSI_PERIOD + 2) {
      const rsi = rsiSeries(candles.map((x) => x.close), RSI_PERIOD);
      const rsiNow = rsi[rsi.length - 1];
      const rsiPrev = rsi[rsi.length - 2];
      if (Number.isFinite(rsiNow) && Number.isFinite(rsiPrev)) {
        if (side === 'long' && rsiPrev >= RSI_HOT && lastAgainst && rsiNow <= rsiPrev - RSI_TURN_DELTA) {
          return fire(
            'momentum-reversal',
            `모멘텀 꺾임 — RSI ${rsiPrev.toFixed(0)} 과열 뒤 음봉 마감 · RSI 하락`,
          );
        }
        if (side === 'short' && rsiPrev <= RSI_COLD && lastAgainst && rsiNow >= rsiPrev + RSI_TURN_DELTA) {
          return fire(
            'momentum-reversal',
            `모멘텀 꺾임 — RSI ${rsiPrev.toFixed(0)} 과매도 뒤 양봉 마감 · RSI 상승`,
          );
        }
      }
    }
  }

  return no('none', '조기 청산 조건에 해당하지 않습니다.');
}

/**
 * 조기 청산 로그 문구 — 네이티브와 같은 형식.
 * 수익 구간이면 `🛡 조기 익절`, 손실 구간이면 `🛡 조기 손절` 로 사유가 한눈에 보이게 한다.
 */
export function earlyExitLogText(args: {
  demo: boolean;
  base: string;
  side: Side;
  qty: string;
  reason: string;
  currentR: number;
  entry: number;
  /** 결정 코드 — 기법별 손절이면 태그를 '(빠른형)'·'분할 손절(50%)' 로 구분한다(v1.6.7) */
  code?: EarlyExitCode;
}): string {
  const label = args.demo ? '[모의]' : '[실거래]';
  const r = Number.isFinite(args.currentR) ? args.currentR.toFixed(2) : '0.00';
  const tag =
    args.code === 'strategy-early-full'
      ? '🛡 조기 손절(빠른형)'
      : args.code === 'strategy-early-partial'
        ? '🛡 분할 손절(50%)'
        : args.currentR > 0
          ? '🛡 조기 익절'
          : '🛡 조기 손절';
  const rText = args.currentR > 0 ? `+${r}R` : `${r}R`;
  return `${tag} ${label} ${args.base} ${args.side === 'long' ? '롱' : '숏'} ${args.qty} @ ${args.entry} — ${args.reason} · ${rText}`;
}
