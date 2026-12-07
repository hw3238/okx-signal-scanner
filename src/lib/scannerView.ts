/**
 * 📋 스캐너 화면 목록 규칙 (v1.6.4)
 *
 * 스캐너 필터(진행중만 · 최소 손익비 · 자산 · 타임프레임 · 검색)는 '볼 만한 시그널'을
 * 골라내는 장치다. 그런데 **자동매매가 지금 감시 중인 시그널**까지 숨기면
 * 화면에는 없는데 자동매매는 체결되는 상황이 생긴다.
 *
 *   · 실제 사례 — `WLDUSDT`: 스캐너 기본 손익비 1.5R vs 자동매매 1.2R, 거래대금 36위 밖(58위)으로
 *     유니버스에서 밀렸지만 감시 목록(`ArmedPlan`)에는 유효시간 동안 남아 체결됐다.
 *
 * 그래서:
 *   1) 감시 중인 시그널은 **진행중/최소 손익비 필터를 통과**시킨다.
 *   2) 스캔 목록에 없으면(유니버스 밖) 감시 목록 + 실시간 시세 + 캔들 캐시로 카드를 **복원**한다.
 *   3) 감시 카드는 목록 **맨 위**에 둔다 — 페이지 나눔(12건)에 가려지지 않게.
 *   4) 사용자가 직접 좁힌 범위(자산 필터 · 타임프레임 · 검색어)는 감시 시그널에도 그대로 적용한다.
 *
 * 순수 함수만 두어 `scripts/scanner-armed-check.ts` 가 그대로 검증한다.
 */
import type { AssetClass, Candle, Signal, TF } from '../engine/types';
import { favoriteKey } from './favorites';
import { repriceSignal } from './scanCache';
import type { ArmedPlan } from './autotrade';

/** 감시 카드에 붙는 배지 문구 — 화면·검증이 같은 문자열을 쓴다 */
export const ARMED_BADGE = '🤖 자동매매 감시중';
/** 복원 카드에 덧붙이는 설명 */
export const ARMED_RESTORED_NOTE = '스캔 유니버스 밖 — 감시 목록과 실시간 시세로 복원';

const TF_MS: Record<TF, number> = { '1H': 3_600_000, '4H': 14_400_000 };

/** 감시 카드 한 장 — 어느 시그널을, 어디서 가져왔는지 */
export interface ArmedDisplay {
  plan: ArmedPlan;
  signal: Signal;
  /** 스캔 결과에 없어 감시 목록으로 되살린 카드 */
  reconstructed: boolean;
}

/** 목록 한 줄 — 필터를 통과한 카드 */
export interface ScannerRow {
  signal: Signal;
  /** 자동매매가 감시 중 — 필터를 우회해 항상 표시된다 */
  armed: boolean;
  /** 감시 목록으로 복원한 카드 */
  reconstructed: boolean;
  /** 즐겨찾기 스냅숏(현재 스캔 결과에 없음) */
  stale?: boolean;
}

export interface ScannerFilter {
  /** 진행중 시그널만 */
  onlyOpen: boolean;
  asset: AssetClass | 'all';
  tf: TF | 'all';
  /** 최소 손익비 */
  minRR: number;
  /** 검색어 — 소문자, 공백 분리(AND) */
  terms: string[];
}

/** 종목명·심볼·전략명 키워드 매칭(대소문자 무시, 공백 구분 AND) */
export function matchesQuery(signal: Signal, terms: string[]): boolean {
  if (!terms.length) return true;
  const hay = `${signal.base} ${signal.symbol} ${signal.strategyName} ${signal.strategyShort} ${signal.tags.join(' ')}`.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

/** 감시 목록의 타임프레임 — 예전 저장본(tf 없음)은 키(`SYMBOL|TF|SIDE|시각`)에서 읽는다 */
export function planTf(plan: ArmedPlan): TF {
  if (plan.tf === '1H' || plan.tf === '4H') return plan.tf;
  const fromKey = String(plan.key ?? '').split('|')[1];
  return fromKey === '1H' || fromKey === '4H' ? fromKey : '1H';
}

/** 감시 목록 → 스캐너 `Signal` 복원 — 스캔에 없던 심볼도 카드로 그릴 수 있게 한다 */
function reconstructSignal(
  plan: ArmedPlan,
  price: number | undefined,
  candles: Candle[],
  asset: AssetClass,
  now: number,
): Signal {
  const tf = planTf(plan);
  const px = Number.isFinite(price) && (price as number) > 0 ? (price as number) : plan.entry;
  const base: Signal = {
    id: `armed:${plan.key}`,
    symbol: plan.symbol,
    base: plan.base || plan.symbol.replace(/USDT$/, ''),
    asset,
    tf,
    side: plan.side,
    strategyId: plan.strategyId ?? 'autotrade-armed',
    strategyName: plan.strategyName ?? '자동매매 감시',
    strategyShort: plan.strategyShort ?? '감시',
    star: 0,
    entry: plan.entry,
    stop: plan.stop,
    target: plan.target,
    // 본전(EQ)은 감시 목록에 없으므로 진입가로 둔다 — 절반 익절 기준을 새로 지어내지 않는다.
    eq: plan.entry,
    rr: plan.rr,
    remainingRR: 0,
    currentR: 0,
    price: px,
    changePct: 0,
    progress: 0,
    state: 'open',
    detectedAt: plan.detectedAt,
    barsSince: Math.max(0, Math.floor((now - plan.detectedAt) / TF_MS[tf])),
    winRate: plan.winRate,
    winRateBasis: 'bench',
    strategyExp: plan.exp,
    strategyRR: plan.rr,
    leverage: plan.leverage,
    levRoi: 0,
    candles,
    detectedIdx: Math.max(0, candles.length - 1),
    tags: plan.tags ?? [],
    fundingRate: 0,
    quoteVolume: 0,
    decimals: plan.decimals ?? undefined,
    priceEndStep: plan.priceEndStep,
  };
  // 현재가·진행도·잔여 R은 시세로 다시 계산한다(스캔 시그널과 같은 함수).
  return repriceSignal(base, px);
}

/**
 * 감시 목록을 화면 카드로 만든다.
 *  · 감시 중인 시그널이 스캔 결과에 있으면 **그 시그널을 그대로** 쓴다(현재가·진행도가 이미 반영됨).
 *  · 없으면 감시 목록 + 실시간 시세 + 캔들 캐시로 복원한다.
 *  · 유효시간이 지난 감시 항목은 네이티브도 더 이상 보지 않으므로 화면에서도 뺀다.
 */
export function buildArmedDisplays(input: {
  plans: ArmedPlan[];
  signals: Signal[];
  /** 실시간 티커 현재가 */
  priceOf?: (symbol: string) => number | undefined;
  /** 종목 자산 구분(계약 목록 기준) */
  assetOf?: (symbol: string) => AssetClass | undefined;
  /** 캔들 캐시 — 유니버스 밖 심볼의 차트 복원용 */
  candlesOf?: (symbol: string, tf: TF) => Candle[] | null;
  now?: number;
}): ArmedDisplay[] {
  const now = input.now ?? Date.now();
  const liveByKey = new Map<string, Signal>();
  for (const s of input.signals) liveByKey.set(favoriteKey(s), s);

  const out: ArmedDisplay[] = [];
  const seen = new Set<string>();
  for (const plan of input.plans ?? []) {
    if (!plan || typeof plan.symbol !== 'string' || !plan.key) continue;
    if (typeof plan.expiresAt === 'number' && plan.expiresAt > 0 && plan.expiresAt <= now) continue;
    if (seen.has(plan.key)) continue;
    seen.add(plan.key);

    const matched = liveByKey.get(plan.key);
    if (matched) {
      out.push({ plan, signal: matched, reconstructed: false });
      continue;
    }
    const asset = plan.asset ?? input.assetOf?.(plan.symbol) ?? 'crypto';
    const candles = input.candlesOf?.(plan.symbol, planTf(plan)) ?? [];
    out.push({
      plan,
      signal: reconstructSignal(plan, input.priceOf?.(plan.symbol), candles, asset, now),
      reconstructed: true,
    });
  }
  return out;
}

/** 감시 시그널 키 집합 — 스캔 목록에서 같은 시그널을 두 번 그리지 않기 위한 기준 */
export function armedKeySet(displays: ArmedDisplay[]): Set<string> {
  return new Set(displays.map((d) => favoriteKey(d.signal)));
}

/** 자산·타임프레임·검색 범위 */
function scopeOk(signal: Signal, filter: ScannerFilter): boolean {
  if (!matchesQuery(signal, filter.terms)) return false;
  if (filter.asset !== 'all' && signal.asset !== filter.asset) return false;
  if (filter.tf !== 'all' && signal.tf !== filter.tf) return false;
  return true;
}

/** 스캔 시그널 → 카드 목록. 감시 중인 시그널은 진행중·손익비 필터를 통과한다. */
export function scanRowsOf(
  signals: Signal[],
  armedKeys: Set<string>,
  filter: ScannerFilter,
): ScannerRow[] {
  const rows: ScannerRow[] = [];
  for (const signal of signals) {
    if (!scopeOk(signal, filter)) continue;
    const armed = armedKeys.has(favoriteKey(signal));
    if (!armed) {
      if (filter.onlyOpen && signal.state !== 'open') continue;
      if (signal.rr < filter.minRR - 1e-9) continue;
    }
    rows.push({ signal, armed, reconstructed: false });
  }
  return rows;
}

/** 감시 카드 — 범위(자산·타임프레임·검색)만 적용하고 손익비·진행중은 보지 않는다. */
export function armedRowsOf(displays: ArmedDisplay[], filter: ScannerFilter): ScannerRow[] {
  const byKey = new Map<string, ScannerRow>();
  for (const d of displays) {
    if (!scopeOk(d.signal, filter)) continue;
    const key = favoriteKey(d.signal);
    if (byKey.has(key)) continue;
    byKey.set(key, { signal: d.signal, armed: true, reconstructed: d.reconstructed });
  }
  return [...byKey.values()];
}

/** 감시 카드를 맨 위로 — 진행중 우선, 그다음 최근 감지 순(기존 목록 규칙과 같다) */
export function sortRows(rows: ScannerRow[]): ScannerRow[] {
  return [...rows].sort((a, b) => {
    if (a.armed !== b.armed) return a.armed ? -1 : 1;
    const rank = (r: ScannerRow) => (r.signal.state === 'open' ? 0 : 1);
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    return b.signal.detectedAt - a.signal.detectedAt;
  });
}

/**
 * 최종 목록 — 감시 카드 + 스캔(또는 즐겨찾기) 카드.
 *  · `favorites` 를 넘기면 즐겨찾기 모드 — 찜한 시그널만 보되 감시 카드는 더한다.
 *  · 두 목록에 같은 시그널이 있으면 감시 카드(배지 있음) 쪽만 남긴다.
 */
export function buildScannerRows(input: {
  signals: Signal[];
  armed: ArmedDisplay[];
  filter: ScannerFilter;
  /** 즐겨찾기 모드에서 이미 검색·정렬된 카드 */
  favorites?: ScannerRow[];
}): ScannerRow[] {
  const armedRows = armedRowsOf(input.armed, input.filter);
  const armedKeys = new Set(armedRows.map((r) => favoriteKey(r.signal)));
  const base = (input.favorites ?? scanRowsOf(input.signals, armedKeys, input.filter)).filter(
    (r) => !armedKeys.has(favoriteKey(r.signal)),
  );
  return sortRows([...armedRows, ...base]);
}

/** 검색어 문자열 → 비교용 토큰 */
export function queryTerms(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}
