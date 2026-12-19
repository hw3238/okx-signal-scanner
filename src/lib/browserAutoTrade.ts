/**
 * 🤖 브라우저 자동매매 감시 엔진 — **탭이 열려 있는 동안** 실제 OKX 계좌로 한 주기를 돈다.
 *
 *  네이티브(`AutoTradeService.java`)가 앱에서 하던 일을 웹이 그대로 한다:
 *    ① 잔고·포지션 조회 → ② 1일 손실 한도 → ③ 조기 손절/익절(15분·5분봉) → ④ 50% 반익절 → ⑤ 본절 SL 이동
 *    → ⑥ 감시 목록(진입 조건) 확인 → ⑦ 레버리지 설정 → 시장가 주문(+TP/SL)
 *
 *  · 판단 규칙은 새로 쓰지 않는다 — 웹 엔진의 `planTrigger`·`partialTpState`·`evaluateEarlyExit`·
 *    `checkDailyLoss` 를 그대로 쓴다(앱과 같은 문구·같은 기준).
 *  · 실제 주문·포지션·알고 주문은 `src/api/okxPrivate.ts`(브라우저 직접 서명)가 맡는다.
 *  · 앱과 달리 **탭이 닫히면 멈춘다** — 24시간 감시가 필요하면 안드로이드 APK 를 쓴다.
 *  · 반익절 완료·본절 대기·분할 손절·최고 R 같은 진행 상태는 localStorage 에 남겨
 *    새로고침해도 같은 포지션에 두 번 반익절하지 않는다.
 */
import {
  checkDailyLoss,
  partialTpState,
  planTrigger,
  type ArmedPlan,
  type AutoLogEntry,
  type AutoTradeConfig,
  type DailyGuardResult,
} from './autotrade';
import {
  EARLY_STOP_COOLDOWN_MS,
  PARTIAL_SL_SPLIT,
  earlyExitLogText,
  evaluateEarlyExit,
  rMultiple,
  type EarlyExitCandle,
} from './earlyStop';
import { AVAILABLE_MARGIN_RATIO } from './account';
import type { OkxPosition } from './native';
import {
  accountConfig,
  accountPreflight,
  candlesClosed,
  closePosition,
  contractLimits,
  contractsText,
  lastPrice,
  moveStopToBreakeven,
  placeOrder,
  positions,
  testConnection,
  type OkxContractLimits,
  type OkxKeySetInput,
  type OkxPreflight,
} from '../api/okxPrivate';

export const BROWSER_AUTOTRADE_STATE_KEY = 'cota.okx.autotrade.state.v1';

/** 감시 목록에 실어 보내는 진행 중 시그널(웹이 이미 쓰는 형태) */
export interface BrowserExitSignal {
  symbol: string;
  side: string;
  tf?: string;
  detectedAt: number;
}

interface SavedPositionTarget {
  entry: number;
  target: number;
  stop: number;
  strategyId?: string;
}

/** 브라우저가 기억하는 포지션 진행 상태 — 새로고침·탭 전환에도 중복 실행을 막는다 */
export interface BrowserAgentState {
  partialTpDone: string[];
  breakevenPending: string[];
  partialSlDone: string[];
  positionTargets: Record<string, SavedPositionTarget>;
  peakR: Record<string, number>;
  lastExitAt: Record<string, number>;
  /** 오늘(거래소·OKX 규칙으로) 쓸 수 없는 종목 — 상장폐지·거래 제한. `SYMBOL|YYYY-MM-DD` */
  skippedSymbols: Record<string, string>;
  /** 진입 대기 로그 — 같은 문구를 매 주기 다시 쓰지 않는다 */
  waitNote: Record<string, { text: string; at: number }>;
  /** 반익절 보류 사유 — 포지션·문구당 한 번만 */
  partialSkip: string[];
}

function emptyState(): BrowserAgentState {
  return {
    partialTpDone: [],
    breakevenPending: [],
    partialSlDone: [],
    positionTargets: {},
    peakR: {},
    lastExitAt: {},
    skippedSymbols: {},
    waitNote: {},
    partialSkip: [],
  };
}

export function loadAgentState(): BrowserAgentState {
  try {
    const raw = localStorage.getItem(BROWSER_AUTOTRADE_STATE_KEY);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw) as Partial<BrowserAgentState>;
    const base = emptyState();
    return {
      ...base,
      ...parsed,
      partialTpDone: Array.isArray(parsed.partialTpDone) ? parsed.partialTpDone.slice(-200) : [],
      breakevenPending: Array.isArray(parsed.breakevenPending) ? parsed.breakevenPending.slice(-200) : [],
      partialSlDone: Array.isArray(parsed.partialSlDone) ? parsed.partialSlDone.slice(-200) : [],
      partialSkip: Array.isArray(parsed.partialSkip) ? parsed.partialSkip.slice(-200) : [],
      positionTargets: parsed.positionTargets && typeof parsed.positionTargets === 'object' ? parsed.positionTargets : {},
      peakR: parsed.peakR && typeof parsed.peakR === 'object' ? parsed.peakR : {},
      lastExitAt: parsed.lastExitAt && typeof parsed.lastExitAt === 'object' ? parsed.lastExitAt : {},
      skippedSymbols: parsed.skippedSymbols && typeof parsed.skippedSymbols === 'object' ? parsed.skippedSymbols : {},
      waitNote: parsed.waitNote && typeof parsed.waitNote === 'object' ? parsed.waitNote : {},
    };
  } catch {
    return emptyState();
  }
}

export function saveAgentState(state: BrowserAgentState): void {
  try {
    localStorage.setItem(BROWSER_AUTOTRADE_STATE_KEY, JSON.stringify(state));
  } catch {
    /* 저장소를 쓸 수 없는 환경 — 이번 세션에서만 유지된다 */
  }
}

/** 키를 새로 넣거나 지우면 진행 상태도 새 계좌 기준으로 비운다 */
export function resetAgentState(): void {
  try {
    localStorage.removeItem(BROWSER_AUTOTRADE_STATE_KEY);
  } catch {
    /* 무시 */
  }
}

/** 시그널 키 → 고정 clientOid(재시도해도 거래소가 중복으로 거절) */
export function browserClientOid(plan: Pick<ArmedPlan, 'key' | 'detectedAt'>): string {
  const key = String(plan.key ?? 'cota');
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (Math.imul(hash, 31) + key.charCodeAt(i)) | 0;
  const oid = `c${(hash >>> 0).toString(16)}${Number(plan.detectedAt ?? 0).toString(36)}`;
  return oid.slice(0, 32);
}

export interface BrowserTickInput {
  config: AutoTradeConfig;
  /** 감시 목록 — `useAutoTrade` 가 매 동기화마다 넘긴다 */
  plans: ArmedPlan[];
  /** 조기 청산 판단용 진행 중 시그널 */
  exitSignals: BrowserExitSignal[];
  /** 이미 진입한 시그널 키(중복 진입 방지) */
  tradedKeys: string[];
  /** 오늘의 손실 기준 equity(KST) — 모르면 null */
  dayStartEquity: number | null;
  demo: boolean;
  /** 지금 시각 — 테스트 고정용 */
  now?: number;
}

export interface BrowserTickIo {
  log(entry: AutoLogEntry): void;
  markTraded(key: string): void;
  /** 포지션 진행 상태가 바뀌면 화면 배지(반익절 완료)를 맞춘다 */
  onState?(state: BrowserAgentState): void;
}

export interface BrowserTickResult {
  ok: boolean;
  /** 계좌 조회에 성공했는가 — 실패하면 잔고·포지션은 이전 값을 쓴다 */
  accountOk: boolean;
  equity: number;
  available: number;
  unrealizedPL: number;
  /** 계좌 포지션 모드 — 주문·청산의 posSide 판단 기준 */
  posMode: 'hedge_mode' | 'one_way_mode';
  positions: OkxPosition[];
  openPositions: number;
  daily: DailyGuardResult;
  entered: number;
  closed: string[];
  partialDone: string[];
  /** 계좌에 문제가 보였을 때(잔고 0·조회 실패) 한 번 돌린 주문 전 점검 결과 */
  preflight?: OkxPreflight;
  error?: string;
}

const zeroDaily: DailyGuardResult = { pnlUsd: 0, pnlPct: 0, limitUsd: 0, locked: false, remainingUsd: 0 };

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** 소수 꼬리 없이 — 로그·주문 문자열용 */
const trimNum = (v: number): string => {
  if (!Number.isFinite(v)) return '0';
  const fixed = v.toFixed(8).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return fixed === '-0' || fixed === '' ? '0' : fixed;
};

/** `SYMBOL|side` 키 — 앱(AutoTradeStore.positionTarget)과 같은 표기 */
const posKey = (symbol: string, holdSide: string): string => `${symbol.toUpperCase()}|${holdSide.toLowerCase()}`;

/** KST 날짜 키 — 하루 단위 제외 목록 */
function dayKeyKst(now: number): string {
  const kst = new Date(now + 9 * 3600_000);
  return `${kst.getUTCFullYear()}-${String(kst.getUTCMonth() + 1).padStart(2, '0')}-${String(kst.getUTCDate()).padStart(2, '0')}`;
}

/**
 * 이번 주기 수량 — `qty = equity × risk% ÷ |진입가 − 손절가|`,
 * 가용 잔고의 95% 를 넘으면 그만큼 줄인다(앱 `sizeForBalance` 와 같은 규칙).
 */
export function sizeForBalance(
  plan: Pick<ArmedPlan, 'entry' | 'stop' | 'riskPct' | 'leverage'>,
  input: { equity: number; available: number; riskPct: number; limits: OkxContractLimits | null },
): { coins: number; contracts: string } {
  const entry = num(plan.entry);
  const stop = num(plan.stop);
  const dist = Math.abs(entry - stop);
  const riskPct = num(plan.riskPct) > 0 ? num(plan.riskPct) : num(input.riskPct);
  const equity = num(input.equity);
  if (!(equity > 0) || !(entry > 0) || !(dist > 0) || !(riskPct > 0)) return { coins: 0, contracts: '' };
  const leverage = Math.max(1, Math.round(num(plan.leverage)) || 1);
  let qty = (equity * riskPct) / 100 / dist;
  const avail = input.available > 0 ? Math.min(input.available, equity) : equity;
  const maxQty = (avail * AVAILABLE_MARGIN_RATIO * leverage) / entry;
  if (qty > maxQty) qty = maxQty;
  const contracts = contractsText(qty, input.limits);
  const ctVal = input.limits && input.limits.ctVal > 0 ? input.limits.ctVal : 1;
  return { coins: num(contracts) * ctVal, contracts };
}

/** 캔들 → 조기 청산 입력(`EarlyExitCandle`) */
const toExitCandles = (rows: Array<{ ts: number; open: number; high: number; low: number; close: number }>): EarlyExitCandle[] =>
  rows.map((c) => ({ ts: c.ts, open: c.open, high: c.high, low: c.low, close: c.close }));

/**
 * 한 주기 실행 — 예외는 삼키지 않고 결과의 `error` 로 돌려준다(화면이 로그로 남긴다).
 * `keys` 는 `okxKeys.loadOkxKeys()` 값 — 서명에만 쓰이고 로그에 남기지 않는다.
 */
export async function runBrowserTick(
  keys: OkxKeySetInput,
  input: BrowserTickInput,
  io: BrowserTickIo,
): Promise<BrowserTickResult> {
  const now = input.now ?? Date.now();
  const demo = input.demo;
  const modeLabel = demo ? '[모의]' : '[실거래]';
  const state = loadAgentState();
  const { config } = input;
  const result: BrowserTickResult = {
    ok: true,
    accountOk: false,
    equity: 0,
    available: 0,
    unrealizedPL: 0,
    posMode: 'one_way_mode',
    positions: [],
    openPositions: 0,
    daily: zeroDaily,
    entered: 0,
    closed: [],
    partialDone: state.partialTpDone,
  };
  const commit = () => {
    saveAgentState(state);
    io.onState?.(state);
    result.partialDone = state.partialTpDone;
    return result;
  };
  const log = (level: AutoLogEntry['level'], text: string, extra: Partial<AutoLogEntry> = {}) =>
    io.log({ at: now, level, text, ...extra });
  /** 같은 사유를 매 주기 반복하지 않는다 — 포지션·문구당 한 번 */
  const logOnce = (key: string, text: string) => {
    const id = `${key}|${text}`;
    if (state.partialSkip.includes(id)) return;
    state.partialSkip = [...state.partialSkip, id].slice(-200);
    log('info', text);
  };
  /** 진입 대기 로그 — 문구가 바뀌었거나 10분이 지났을 때만 */
  const logWait = (key: string, text: string) => {
    const prev = state.waitNote[key];
    if (prev && prev.text === text && now - prev.at < 10 * 60_000) return;
    state.waitNote[key] = { text, at: now };
    log('info', text);
  };

  /* ---------- ① 계좌 ---------- */
  let equity = 0;
  let available = 0;
  let unrealizedPL = 0;
  try {
    const account = await testConnection(keys);
    if (account.ok) {
      equity = num(account.equity);
      available = num(account.available);
      unrealizedPL = num(account.unrealizedPL);
      result.accountOk = true;
    } else {
      log('error', `계좌 조회 실패 — ${account.error ?? '연결을 확인해 주세요.'}`);
    }
  } catch (e) {
    log('error', `계좌 조회 실패 — ${e instanceof Error ? e.message : String(e)}`);
  }
  result.equity = equity;
  result.available = available;
  result.unrealizedPL = unrealizedPL;

  let posMode: 'hedge_mode' | 'one_way_mode' = 'one_way_mode';
  try {
    posMode = (await accountConfig(keys)).holdMode;
  } catch {
    /* 포지션 모드를 못 읽으면 단방향으로 시도 */
  }
  result.posMode = posMode;

  /*
   * 주문이 안 되는 이유를 **한 번** 구체적으로 알려 준다 — 51008 의 가장 흔한 원인은
   * "자금이 펀딩 계좌에 있음"이고, 사파리에서 모든 주문이 실패하는 흔한 원인은 기기 시각(50102)이다.
   *  · 잔고 조회가 실패했거나 가용 USDT 가 0 일 때만 4회 읽기 점검을 돌린다(평상시 비용 없음).
   */
  if (!result.accountOk || available <= 0) {
    try {
      const pre = await accountPreflight(keys);
      result.preflight = pre;
      logOnce('preflight', `계좌 점검 — ${pre.summary}`);
    } catch {
      /* 점검 자체가 실패해도 감시는 계속한다 */
    }
  }

  let held: OkxPosition[] = [];
  let positionsOk = false;
  try {
    held = await positions(keys);
    result.openPositions = held.length;
    positionsOk = true;
  } catch (e) {
    log('error', `포지션 조회 실패 — ${e instanceof Error ? e.message : String(e)}`);
  }
  result.positions = held;

  /* ---------- ② 1일 손실 한도 ---------- */
  const daily = checkDailyLoss({
    dayStartEquity: input.dayStartEquity,
    equity: equity > 0 ? equity : input.dayStartEquity,
    dailyLossPct: config.dailyLossPct,
  });
  result.daily = daily;
  if (daily.locked && config.dailyLossPct > 0) {
    log(
      'block',
      `1일 손실 한도 도달(−${config.dailyLossPct}%) — 오늘 자동 진입을 멈춥니다. 손익 $${trimNum(
        daily.pnlUsd,
      )} / 한도 $${trimNum(daily.limitUsd)}`,
    );
    return commit();
  }

  /* ---------- ③ 조기 손절·익절 ---------- */
  const closedSet = new Set<string>();
  if (positionsOk && config.earlyStop) {
    const oppositeAt = new Map<string, number>();
    for (const s of input.exitSignals) {
      const sym = String(s.symbol ?? '').toUpperCase();
      oppositeAt.set(sym, Math.max(oppositeAt.get(sym) ?? 0, num(s.detectedAt)));
    }
    for (const pos of held) {
      const symbol = pos.symbol;
      const holdSide = pos.holdSide === 'short' ? 'short' : 'long';
      const key = posKey(symbol, holdSide);
      const entry = num(pos.openPriceAvg);
      const stop = num(pos.presetStopLossPrice) || num(state.positionTargets[key]?.stop);
      const mark = num(pos.markPrice);
      const price = mark > 0 ? mark : await lastPrice(symbol);
      if (!(entry > 0) || !(stop > 0) || !(price > 0)) continue;
      const openedAt = num(pos.ctime);
      if (!(openedAt > 0) || openedAt > now) continue; // 진입 시각을 모르면 '진입 직후 보호' 판단 불가
      const lastExit = num(state.lastExitAt[key]);
      if (lastExit > 0 && now - lastExit < EARLY_STOP_COOLDOWN_MS) continue;

      const r = rMultiple(holdSide, entry, stop, price);
      const peak = Math.max(num(state.peakR[key]), r);
      state.peakR[key] = peak;

      const [candles15, candles5] = await Promise.all([
        candlesClosed(symbol, '15m', 40).catch(() => []),
        candlesClosed(symbol, '5m', 40).catch(() => []),
      ]);
      const strategyId = state.positionTargets[key]?.strategyId ?? '';
      const decision = evaluateEarlyExit({
        enabled: true,
        side: holdSide,
        entry,
        stop,
        price,
        openedAt,
        now,
        peakR: peak,
        // 반대 방향 시그널만 — 포지션을 연 뒤에 나온 것
        oppositeSignalAt: (() => {
          const at = oppositeAt.get(symbol.toUpperCase()) ?? 0;
          if (!at) return 0;
          const signal = input.exitSignals.find(
            (s) =>
              String(s.symbol ?? '').toUpperCase() === symbol.toUpperCase() &&
              String(s.side ?? '').toLowerCase() !== holdSide,
          );
          if (!signal) return 0;
          return at > openedAt ? at : 0;
        })(),
        partialTpDone: state.partialTpDone.includes(key),
        candles: toExitCandles(candles15),
        candles5m: toExitCandles(candles5),
        strategyId,
        partialSlDone: state.partialSlDone.includes(key),
      });
      if (!decision.exit) continue;

      const partial = decision.action === 'partial-50';
      const limits = await contractLimits(symbol);
      const total = num(pos.total);
      let sizeCoins = partial ? num(contractsText(total * PARTIAL_SL_SPLIT, limits)) * (limits?.ctVal ?? 1) : total;
      if (partial) {
        if (!(sizeCoins > 0) || !limits || sizeCoins < limits.minTradeNum - 1e-12) {
          logOnce(`${key}|sl`, `${symbol.replace('USDT', '')} 분할 손절 보류 — 50% 수량이 거래소 최소 주문 단위보다 작아 건너뜁니다(원래 손절가 유지).`);
          continue;
        }
        const remain = total - sizeCoins;
        if (remain > 1e-12 && remain < limits.minTradeNum - 1e-12) {
          logOnce(`${key}|sl`, `${symbol.replace('USDT', '')} 분할 손절 보류 — 남는 수량이 최소 주문 단위보다 작아 건너뜁니다.`);
          continue;
        }
      }
      if (!(sizeCoins > 0)) continue;

      const oid = browserClientOid({ key: `ce${key}`, detectedAt: now % 10_000_000 });
      const res = await closePosition(keys, {
        symbol,
        holdSide,
        size: trimNum(sizeCoins),
        holdMode: posMode,
        clientOid: oid,
      });
      state.lastExitAt[key] = now;
      if (!res.ok) {
        log('error', `${symbol.replace('USDT', '')} ${partial ? '분할 손절' : '조기 손절'} 실패 — ${res.error ?? '주문을 넣지 못했습니다.'}`);
        continue;
      }
      if (partial) {
        state.partialSlDone = [...new Set([...state.partialSlDone, key])];
      } else {
        closedSet.add(key);
      }
      log(
        partial ? 'partial' : 'exit',
        earlyExitLogText({
          demo,
          base: symbol.replace('USDT', ''),
          side: holdSide,
          qty: trimNum(sizeCoins),
          reason: decision.reason,
          currentR: decision.currentR,
          entry,
          code: decision.code,
        }),
        { symbol, side: holdSide },
      );
    }
    // 살아 있는 포지션의 최고 R 만 남긴다
    const alive = new Set(held.map((p) => posKey(p.symbol, p.holdSide === 'short' ? 'short' : 'long')));
    for (const key of Object.keys(state.peakR)) if (!alive.has(key)) delete state.peakR[key];
  }

  /* ---------- ④ 50% 반익절 + ⑤ 본절 SL ---------- */
  if (positionsOk) {
    for (const pos of held) {
      const symbol = pos.symbol;
      const holdSide = pos.holdSide === 'short' ? 'short' : 'long';
      const key = posKey(symbol, holdSide);
      if (closedSet.has(key)) continue;
      const saved = state.positionTargets[key];
      const entry = num(pos.openPriceAvg) || num(saved?.entry);
      const stop = num(pos.presetStopLossPrice) || num(saved?.stop);
      const target = num(pos.presetStopSurplusPrice) || num(saved?.target);
      const done = state.partialTpDone.includes(key);

      // 반익절은 끝났는데 본절 SL 만 남은 포지션은 살아 있는 동안 계속 재시도한다(위험을 줄이는 쪽).
      if (done) {
        if (state.breakevenPending.includes(key) && entry > 0) {
          await applyBreakeven(key, symbol, holdSide, entry, target, posMode, true);
        }
        continue;
      }
      if (!config.partialTp) continue;
      const price = num(pos.markPrice) || (await lastPrice(symbol));
      const status = partialTpState(
        {
          symbol,
          holdSide,
          total: num(pos.total),
          openPriceAvg: entry,
          markPrice: price,
          presetStopSurplusPrice: target,
          presetStopLossPrice: stop,
        },
        { enabled: true, done: false },
      );
      if (!status.reached) continue;
      const total = num(pos.total);
      const limits = await contractLimits(symbol);
      if (!limits) {
        logOnce(key, `${symbol.replace('USDT', '')} 계약 단위를 확인하지 못해 이번 주기 반익절을 건너뜁니다.`);
        continue;
      }
      const halfCoins = num(contractsText(total * 0.5, limits)) * limits.ctVal;
      if (!(halfCoins > 0)) {
        logOnce(key, `${symbol.replace('USDT', '')} 반익절 보류 — 분할 수량이 거래소 단위보다 작습니다.`);
        continue;
      }
      if (limits.minTradeNum > 0 && halfCoins < limits.minTradeNum - 1e-12) {
        logOnce(key, `${symbol.replace('USDT', '')} 반익절 보류 — 수량이 거래소 최소 수량보다 작아 건너뜁니다.`);
        continue;
      }
      if (limits.minTradeUSDT > 0 && price > 0 && halfCoins * price < limits.minTradeUSDT - 1e-9) {
        logOnce(key, `${symbol.replace('USDT', '')} 반익절 보류 — 금액이 거래소 최소 금액($${limits.minTradeUSDT})보다 작아 건너뜁니다.`);
        continue;
      }
      // 앱(AutoTradeService.checkPartialTp)과 같이 **계산한 수량만큼 시장가 축소**한다.
      const res = await closePosition(keys, {
        symbol,
        holdSide,
        size: trimNum(halfCoins),
        holdMode: posMode,
        clientOid: browserClientOid({ key: `pt${key}`, detectedAt: now % 10_000_000 }),
      });
      if (!res.ok) {
        log('error', `${symbol.replace('USDT', '')} 반익절 실패 — ${res.error ?? '주문을 넣지 못했습니다.'}`);
        continue;
      }
      state.partialTpDone = [...new Set([...state.partialTpDone, key])];
      state.breakevenPending = [...new Set([...state.breakevenPending, key])];
      log(
        'partial',
        `💰 반익절 50% ${modeLabel} ${symbol.replace('USDT', '')} ${holdSide === 'long' ? '롱' : '숏'} ${trimNum(
          halfCoins,
        )} @ ${trimNum(entry)} — ${status.progress >= 0 ? `${Math.round(status.progress * 100)}% 진행` : `${status.r.toFixed(2)}R`} · 최대 ${status.r.toFixed(2)}R`,
        { symbol, side: holdSide },
      );
      await applyBreakeven(key, symbol, holdSide, entry, target, posMode, false);
    }

    // 살아 있는 포지션의 기록만 남긴다 — 청산된 포지션의 표시를 같은 종목 재진입이 물려받지 않게.
    const aliveKeys = new Set(
      held.filter((p) => !closedSet.has(posKey(p.symbol, p.holdSide === 'short' ? 'short' : 'long'))).map((p) => posKey(p.symbol, p.holdSide === 'short' ? 'short' : 'long')),
    );
    for (const key of Object.keys(state.positionTargets)) if (!aliveKeys.has(key)) delete state.positionTargets[key];
    state.partialTpDone = state.partialTpDone.filter((k) => aliveKeys.has(k));
    state.breakevenPending = state.breakevenPending.filter((k) => aliveKeys.has(k));
    state.partialSlDone = state.partialSlDone.filter((k) => aliveKeys.has(k));
  }

  async function applyBreakeven(
    key: string,
    symbol: string,
    holdSide: 'long' | 'short',
    entry: number,
    target: number,
    mode: 'hedge_mode' | 'one_way_mode',
    retry: boolean,
  ): Promise<void> {
    const base = symbol.replace('USDT', '');
    const be = await moveStopToBreakeven(keys, { symbol, holdSide, entry, holdMode: mode });
    const shown = be.trigger && be.trigger.trim() ? be.trigger : '진입가';
    if (be.ok) {
      state.breakevenPending = state.breakevenPending.filter((v) => v !== key);
      if (be.via === 'already') {
        logOnce(`${key}|be-already`, `${base} 본절 스탑로스 이미 설정됨(${shown}) — 그대로 둡니다`);
        return;
      }
      const beStop = num(be.trigger) > 0 ? num(be.trigger) : entry;
      state.positionTargets[key] = {
        entry,
        target: target > 0 ? target : num(state.positionTargets[key]?.target),
        stop: beStop,
        strategyId: state.positionTargets[key]?.strategyId,
      };
      log('partial', `🛡 본절 스탑로스 설정 @ ${shown}`, { symbol, side: holdSide });
      if (retry) log('info', `${base} ${holdSide === 'long' ? '롱' : '숏'} — 재시도 끝에 거래소 손절을 본절 @ ${shown} 로 옮겼습니다.`);
      return;
    }
    logOnce(
      `${key}|be`,
      `${base} 본절 스탑로스 재설정 실패 — ${be.error ?? '알고 주문을 수정하지 못했습니다.'} · 반익절은 완료, 다음 주기에 다시 시도합니다(기존 손절가 유지)`,
    );
  }

  /* ---------- ⑥ 감시 목록 — 진입 ---------- */
  if (!config.autoEntry) {
    // 원클릭 주문만 쓰는 설정 — 감시 목록은 화면 표시용으로 남긴다.
    return commit();
  }
  const heldSymbols = new Set<string>();
  const heldSides = new Set<string>();
  for (const p of held) {
    const side = p.holdSide === 'short' ? 'short' : 'long';
    const key = posKey(p.symbol, side);
    if (closedSet.has(key)) continue;
    heldSymbols.add(p.symbol.toUpperCase());
    heldSides.add(key);
  }
  let openPositions = Math.max(0, held.length - closedSet.size);
  const traded = new Set(input.tradedKeys);
  const today = dayKeyKst(now);
  const hedge = posMode === 'hedge_mode';
  let quoteFailed = false;

  for (const plan of input.plans) {
    const symbol = String(plan.symbol ?? '').toUpperCase();
    const base = plan.base || symbol.replace('USDT', '');
    const longSide = plan.side !== 'short';
    if (!symbol) continue;
    if (now >= plan.expiresAt) {
      log('info', `${base} 진입 대기 만료 — 감시에서 제외했습니다.`);
      continue;
    }
    if (traded.has(plan.key)) continue;
    if (state.skippedSymbols[symbol] === today) continue;
    // 같은 종목 중복 진입 — 기본 허용(v1.1.6). 설정 토글을 끈 경우(allowSameSymbol=false)에만 막는다.
    if (
      config.allowSameSymbol === false &&
      (hedge ? heldSides.has(posKey(symbol, longSide ? 'long' : 'short')) : heldSymbols.has(symbol))
    ) {
      logWait(
        `${plan.key}|held`,
        `${base} ${longSide ? '롱' : '숏'} — 같은 종목 중복 진입 허용이 꺼져 있어 막았습니다(설정에서 켤 수 있습니다).`,
      );
      continue;
    }

    let price = 0;
    try {
      price = await lastPrice(symbol);
    } catch {
      if (!quoteFailed) {
        quoteFailed = true;
        log('info', '시세 조회 실패 — 다음 주기에 다시 확인합니다.');
      }
      continue;
    }
    if (!(price > 0)) {
      if (!quoteFailed) {
        quoteFailed = true;
        log('info', '시세를 받지 못했습니다 — 다음 주기에 다시 확인합니다.');
      }
      continue;
    }

    const trigger = planTrigger(plan, price, now, config.minRR);
    if (trigger === 'expired' || trigger === 'invalidated' || trigger === 'target-passed' || trigger === 'near-stop') {
      log('info', `${base} ${longSide ? '롱' : '숏'} — ${triggerText(trigger, plan, price, now)}`);
      continue;
    }
    if (trigger !== 'enter') {
      logWait(`${plan.key}`, `${base} ${longSide ? '롱' : '숏'} — ${waitText(plan, price)}`);
      continue;
    }
    if (openPositions >= config.maxPositions) {
      logWait(
        `${plan.key}|max`,
        `${base} 진입 보류 — 동시 포지션 ${openPositions}/${config.maxPositions} (포지션이 닫히면 다시 진입합니다)`,
      );
      continue;
    }

    const limits = await contractLimits(symbol);
    if (!limits) {
      logOnce(`${symbol}|limits`, `${base} 계약 단위를 확인하지 못해 이번 주기 진입을 건너뜁니다.`);
      continue;
    }
    const sized = sizeForBalance(plan, {
      equity,
      available,
      riskPct: config.riskPct,
      limits,
    });
    if (!(sized.coins > 0)) {
      logWait(`${plan.key}|size`, `${base} 주문 수량이 0으로 계산돼 진입하지 않았습니다(잔고·수량 단위 확인).`);
      continue;
    }
    if (limits.minTradeNum > 0 && sized.coins < limits.minTradeNum - 1e-12) {
      logWait(
        `${plan.key}|size`,
        `${base} 주문 수량 ${trimNum(sized.coins)} 이 최소 ${trimNum(limits.minTradeNum)} 보다 작아 진입하지 않았습니다(리스크 % 또는 잔고를 키워야 합니다).`,
      );
      continue;
    }

    const res = await placeOrder(keys, {
      symbol,
      productType: 'USDT-FUTURES',
      marginMode: 'cross',
      marginCoin: 'USDT',
      size: trimNum(sized.coins),
      side: longSide ? 'buy' : 'sell',
      orderType: 'market',
      clientOid: browserClientOid(plan),
      presetStopSurplusPrice: plan.tpStr || trimNum(plan.target),
      presetStopLossPrice: plan.slStr || trimNum(plan.stop),
      leverage: plan.leverage,
      holdMode: posMode,
    });
    if (!res.ok) {
      if (res.code && /^51001$|does not exist|delisted|instrument id/i.test(`${res.code} ${res.raw ?? ''}`)) {
        state.skippedSymbols[symbol] = today;
        log('block', `${base} 오늘 감시 제외 — ${res.error ?? 'OKX에 없는 종목입니다.'}`);
        continue;
      }
      if (res.code && res.code.startsWith('guard:')) {
        log('info', `${base} 진입 취소 — ${res.error ?? '주문 조건을 만족하지 못했습니다.'}`);
        continue;
      }
      log('error', `${base} 주문 실패 — ${res.error ?? '주문을 넣지 못했습니다.'}`);
      continue;
    }

    io.markTraded(plan.key);
    traded.add(plan.key);
    state.positionTargets[posKey(symbol, longSide ? 'long' : 'short')] = {
      entry: num(plan.entry),
      target: num(plan.target),
      stop: num(plan.stop),
      strategyId: plan.strategyId,
    };
    openPositions += 1;
    heldSymbols.add(symbol);
    heldSides.add(posKey(symbol, longSide ? 'long' : 'short'));
    result.entered += 1;
    log(
      'fill',
      `${modeLabel} ${base} ${longSide ? '롱' : '숏'} ${trimNum(sized.coins)} @ ${trimNum(price)} · TP ${
        plan.tpStr || trimNum(plan.target)
      } / SL ${plan.slStr || trimNum(plan.stop)} · 주문 ${res.orderId || res.clientOid || ''}`,
      { symbol, side: longSide ? 'long' : 'short' },
    );
  }

  result.openPositions = openPositions;
  result.closed = [...closedSet];
  return commit();
}

/** 감시 제외 사유 문구 */
function triggerText(
  trigger: 'expired' | 'invalidated' | 'target-passed' | 'near-stop',
  plan: ArmedPlan,
  price: number,
  now: number,
): string {
  switch (trigger) {
    case 'expired':
      return `진입 대기 만료 — 유효시간이 지나 감시에서 제외합니다 (현재가 ${trimNum(price)})`;
    case 'invalidated':
      return `셋업 무효 — 현재가 ${trimNum(price)} 가 손절가 ${trimNum(plan.stop)} 를 먼저 깼습니다`;
    case 'target-passed':
      return `진입 건너뜀 — 현재가 ${trimNum(price)} 가 이미 목표가 ${trimNum(plan.target)} 에 닿았습니다`;
    case 'near-stop':
      return `진입 건너뜀 — 현재가 ${trimNum(price)} 가 손절가 ${trimNum(plan.stop)} 에 0.1% 이내로 붙었습니다`;
    default:
      return `진입 대기 (${Math.round(now / 1000)})`;
  }
}

/** 진입가 대기 문구 — 웹 `planTriggerReason` 과 같은 취지의 한 줄 */
function waitText(plan: ArmedPlan, price: number): string {
  const entry = num(plan.entry) || 1;
  const zoneLow = plan.side === 'long' ? entry * 0.992 : entry * 0.995;
  const zoneHigh = plan.side === 'long' ? entry * 1.005 : entry * 1.008;
  if (plan.side === 'long') {
    if (price > zoneHigh) {
      return `진입가 대기 중 — 현재가 ${trimNum(price)} 가 진입 상단 ${trimNum(zoneHigh)} 보다 ${(
        ((price - zoneHigh) / entry) * 100
      ).toFixed(2)}% 위(추격 금지). 구간 ${trimNum(zoneLow)}~${trimNum(zoneHigh)}`;
    }
    return `진입가 대기 중 — 현재가 ${trimNum(price)} 는 유리한 자리지만 손익비 기준에 못 미칩니다. 구간 ${trimNum(zoneLow)}~${trimNum(zoneHigh)}`;
  }
  if (price < zoneLow) {
    return `진입가 대기 중 — 현재가 ${trimNum(price)} 가 진입 하단 ${trimNum(zoneLow)} 보다 ${(
      ((zoneLow - price) / entry) * 100
    ).toFixed(2)}% 아래(추격 금지). 구간 ${trimNum(zoneLow)}~${trimNum(zoneHigh)}`;
  }
  return `진입가 대기 중 — 현재가 ${trimNum(price)} 는 유리한 자리지만 손익비 기준에 못 미칩니다. 구간 ${trimNum(zoneLow)}~${trimNum(zoneHigh)}`;
}
