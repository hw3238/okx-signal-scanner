/**
 * 🔗 상관 노출 경고 — 같은 방향(롱끼리/숏끼리) 종목 쌍의 수익률 상관(피어슨 r).
 *
 *  · 기존 피어슨 상관 함수(`src/lib/calc.ts` 의 `pearson`·`returnsOf`)를 그대로 재사용한다.
 *  · 임계값(Muse 공유 완료): |r| ≥ 0.70 주의(황색) / |r| ≥ 0.85 강한 상관(빨강).
 *  · 같은 방향 시그널·포지션이 2개 이상 묶이면
 *      `🔗 상관 노출 · 같은 방향 r=0.82 (BTC·ETH)` 배지를 표시한다.
 *  · ⚠️ **표시 전용** — 주문·차단·자동매매 모듈은 이 파일을 참조하지 않는다
 *      (단위 테스트 scripts/corr-check.ts 가 정적으로 단언).
 */
import { pearson, returnsOf } from './calc';

/** 주의(황색) 임계값 — |r| ≥ 0.70 */
export const CORR_WARN_THRESHOLD = 0.7;
/** 강한 상관(빨강) 임계값 — |r| ≥ 0.85 */
export const CORR_STRONG_THRESHOLD = 0.85;
/** 상관을 계산하는 데 필요한 최소 종가 개수(수익률 표본 n−1) */
export const CORR_MIN_CLOSES = 12;
/** 최근 몇 봉까지의 종가를 쓸지 */
export const CORR_LOOKBACK = 120;

export type CorrLevel = 'caution' | 'strong';

export interface CorrSeries {
  symbol: string;
  base: string;
  side: 'long' | 'short';
  /** 시간순 종가(오래된 봉 → 최신 봉) */
  closes: number[];
}

export interface CorrWarning {
  key: string;
  symbolA: string;
  symbolB: string;
  baseA: string;
  baseB: string;
  side: 'long' | 'short';
  /** 피어슨 상관계수(−1~1) */
  r: number;
  /** |r| — 임계값 판정·표시에 쓴다 */
  absR: number;
  level: CorrLevel;
  /** `🔗 상관 노출 · 같은 방향 r=0.82 (BTC·ETH)` */
  label: string;
}

/** |r| 이 임계값 이상이면 경고 등급, 아니면 null. 경계값 포함(≥). */
export function correlationLevel(
  r: number,
  warn = CORR_WARN_THRESHOLD,
  strong = CORR_STRONG_THRESHOLD,
): CorrLevel | null {
  if (!Number.isFinite(r)) return null;
  const abs = Math.abs(r);
  if (abs >= strong) return 'strong';
  if (abs >= warn) return 'caution';
  return null;
}

/** 두 종가 시리즈의 수익률 피어슨 상관 — 꼬리부터 같은 길이로 맞춰 lookback 봉만 쓴다. */
export function closeCorrelation(closesA: number[], closesB: number[], lookback = CORR_LOOKBACK): number {
  if (!Array.isArray(closesA) || !Array.isArray(closesB)) return NaN;
  const n = Math.min(closesA.length, closesB.length, lookback);
  if (n < CORR_MIN_CLOSES) return NaN;
  const a = closesA.slice(-n);
  const b = closesB.slice(-n);
  if (a.some((v) => !Number.isFinite(v) || v <= 0) || b.some((v) => !Number.isFinite(v) || v <= 0)) return NaN;
  return pearson(returnsOf(a), returnsOf(b));
}

/** 같은 종목(심볼)이 여러 타임프레임에 있으면 캔들이 가장 긴 시리즈 하나만 남긴다. */
export function dedupeCorrSeries(items: CorrSeries[]): CorrSeries[] {
  const bySymbol = new Map<string, CorrSeries>();
  for (const it of items) {
    if (!it || !it.symbol || !Array.isArray(it.closes) || it.closes.length < CORR_MIN_CLOSES) continue;
    const prev = bySymbol.get(it.symbol);
    if (!prev || it.closes.length > prev.closes.length) bySymbol.set(it.symbol, it);
  }
  return [...bySymbol.values()];
}

/** 배지 문구 — `🔗 상관 노출 · 같은 방향 r=0.82 (BTC·ETH)` */
export function corrWarningLabel(baseA: string, baseB: string, r: number): string {
  return `🔗 상관 노출 · 같은 방향 r=${Math.abs(r).toFixed(2)} (${baseA}·${baseB})`;
}

/**
 * 같은 방향(롱끼리/숏끼리) 종목 쌍 중 |r| ≥ 0.70 인 경고를 찾는다.
 *  · 반대 방향(롱·숏) 쌍은 경고하지 않는다.
 *  · 종목이 2개 미만이면(0·1개) 빈 배열.
 */
export function sameSideCorrelationWarnings(items: CorrSeries[], lookback = CORR_LOOKBACK): CorrWarning[] {
  const list = dedupeCorrSeries(items);
  const out: CorrWarning[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      if (a.side !== b.side) continue;
      if (a.symbol === b.symbol || a.base === b.base) continue;
      const r = closeCorrelation(a.closes, b.closes, lookback);
      const level = correlationLevel(r);
      if (!level) continue;
      // 배지 문구의 종목 순서는 알파벳 순으로 고정 — 감지 순서와 무관하게 `(BTC·ETH)`
      const [first, second] = [a.base, b.base].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
      out.push({
        key: `${a.symbol}|${b.symbol}|${a.side}`,
        symbolA: a.symbol,
        symbolB: b.symbol,
        baseA: a.base,
        baseB: b.base,
        side: a.side,
        r,
        absR: Math.abs(r),
        level,
        label: corrWarningLabel(first, second, r),
      });
    }
  }
  return out.sort((x, y) => y.absR - x.absR);
}

/** 종목별 배지 색인 — 쌍의 양쪽 심볼 모두에 같은 경고를 단다. */
export function correlationBySymbol(warnings: CorrWarning[]): Map<string, CorrWarning[]> {
  const map = new Map<string, CorrWarning[]>();
  const push = (symbol: string, w: CorrWarning) => {
    const arr = map.get(symbol);
    if (arr) arr.push(w);
    else map.set(symbol, [w]);
  };
  for (const w of warnings) {
    push(w.symbolA, w);
    push(w.symbolB, w);
  }
  return map;
}

/** 카드 배지 툴팁 — 표시 전용임을 명시한다. */
export function corrWarningTitle(w: CorrWarning): string {
  const side = w.side === 'long' ? '롱끼리' : '숏끼리';
  const grade = w.level === 'strong' ? '강한 상관(|r| ≥ 0.85)' : '주의(|r| ≥ 0.70)';
  return `${side} 같은 방향 · ${grade} · 최근 수익률 상관 |r|=${w.absR.toFixed(2)} — 표시 전용(주문·차단에 영향 없음)`;
}
