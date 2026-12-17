/**
 * 🤖 OKX 자동매매 상태 훅.
 *
 *  - 설정·로그·중복 진입 키는 이 브라우저(localStorage)에 남는다.
 *  - 감시·주문은 두 갈래다(`autoTradePlatform`):
 *      · 앱(안드로이드)  — 네이티브 포그라운드 서비스가 24시간 돌린다.
 *      · 브라우저(웹)    — **탭이 열려 있는 동안** 이 화면이 `browserAutoTrade` 엔진으로 직접 주문한다.
 *                          (OKX 가 이 출처의 CORS 를 허용하고, 키는 localStorage·서명은 Web Crypto)
 *      · 둘 다 아닌 환경 — 같은 규칙으로 모의 시뮬레이션만 돈다.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Contract, Signal } from '../engine/types';
import { lossStreakCooldown, type DnaTrade } from '../engine/tradeDna';
import { accountBaseOf } from '../lib/account';
import { formatOkxErrorKo } from '../lib/okxErrors';
import {
  DEFAULTS,
  IDLE_REFRESH_MS,
  LIVE_REFRESH_MS,
  ENTRY_GATE_MIGRATION_KEY,
  LOG_LIMIT,
  SNAPSHOT_FRESH_MS,
  SYMBOL_MIGRATION_KEY,
  applyDailyReset,
  applyGuardSave,
  buildOrderParams,
  checkDailyLoss,
  clientOidFor,
  dayKeyKst,
  emptyRuntime,
  evaluateEntry,
  fmtUsdt,
  markTraded,
  mergeArmedPlans,
  migrateEntryGateOnce,
  migrateSymbolScopeOnce,
  normalizeConfig,
  normalizePosMode,
  planAutoOrder,
  planDailyReset,
  priceText,
  pushLog,
  resolveTradeMode,
  rollDay,
  signalKeyOf,
  sortPlansByWinRate,
  symbolAllowed,
  leverageCapLabel,
  toArmedPlan,
  type ArmedPlan,
  type AutoLogEntry,
  type AutoRuntime,
  type AutoTradeConfig,
  type EntryDecision,
  type GuardField,
  type PlaceOrderParams,
} from '../lib/autotrade';
import { accountKindLabel } from '../lib/bitgetUta';
import {
  autoTradePlatform,
  autoTradeResetDailyLimit,
  autoTradeStart,
  autoTradeStatus,
  autoTradeStop,
  autoTradeSupported,
  autoTradeSync,
  browserAutoTradeTick,
  okxClearKeys,
  okxBridgeAvailable,
  okxClosePosition,
  okxKeyState,
  okxPlaceOrder,
  okxPositions,
  okxPreflight,
  okxSaveKeys,
  okxTestConnection,
  onAutoTradeEvent,
  type AutoTradeNativeStatus,
  type AutoTradePlatform,
  type OkxAccount,
  type OkxKeyState,
  type OkxPosition,
  type OkxPreflight,
} from '../lib/native';
import { AUTOTRADE_MIN_APK } from '../lib/update';

const CONFIG_KEY = 'cota.autotrade.config.v1';
const RUNTIME_KEY = 'cota.autotrade.runtime.v1';

/** 네이티브가 남긴 자동 보정 기록 → ` (자동 보정: 호가 단위 보정 · …)` */
function recoveryText(recovery?: string[] | null): string {
  if (!recovery || !recovery.length) return '';
  return ` (자동 보정: ${recovery.join(' · ')})`;
}

function readConfig(): AutoTradeConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    let stored = raw ? (JSON.parse(raw) as Partial<AutoTradeConfig>) : null;
    // 허용 종목 기본값이 '메이저 4종' → '전체 코인'으로 바뀌었다. 이미 저장된 'majors'는 한 번만 옮긴다.
    // (한 번 옮긴 뒤 사용자가 직접 고른 '메이저 4종'은 유지 — 마이그레이션 키가 남아 있다)
    const migrated = migrateSymbolScopeOnce(stored, localStorage.getItem(SYMBOL_MIGRATION_KEY) === '1');
    if (migrated.changed && migrated.config) {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(migrated.config));
    }
    localStorage.setItem(SYMBOL_MIGRATION_KEY, '1');
    // v1.5.7 — 진입 게이트 완화: 예전 기본값(승률 55% · 1.5R · 120분 · 10x 상한)만 한 번 새 기본값으로.
    //            매매 스타일 프리셋이 없어졌으므로 stylePresetActive 필드는 버린다(normalizeConfig).
    const gate = migrateEntryGateOnce(migrated.config ?? stored, localStorage.getItem(ENTRY_GATE_MIGRATION_KEY) === '1');
    if (gate.config) stored = gate.config;
    if (gate.changed) localStorage.setItem(CONFIG_KEY, JSON.stringify(gate.config));
    localStorage.setItem(ENTRY_GATE_MIGRATION_KEY, '1');
    return normalizeConfig(stored ?? DEFAULTS);
  } catch {
    return normalizeConfig(DEFAULTS);
  }
}

function readRuntime(): AutoRuntime {
  try {
    const raw = localStorage.getItem(RUNTIME_KEY);
    if (!raw) return emptyRuntime(Date.now());
    const parsed = JSON.parse(raw) as Partial<AutoRuntime>;
    const base = emptyRuntime(Date.now());
    return {
      ...base,
      ...parsed,
      logs: Array.isArray(parsed.logs) ? parsed.logs.slice(0, LOG_LIMIT) : [],
      tradedKeys: Array.isArray(parsed.tradedKeys) ? parsed.tradedKeys.slice(-200) : [],
    };
  } catch {
    return emptyRuntime(Date.now());
  }
}

interface UseAutoTradeInput {
  signals: Signal[];
  contracts: Contract[];
  /**
   * 시그널별 적용 배율 (COTA 추천 / 고정).
   * v1.5.6 — 연결된 계좌의 **실시간 잔고(equity)** 를 함께 받아 잔고 구간별로 유동 계산한다.
   */
  leverageFor: (signal: Signal, equity: number | null) => number;
  /**
   * 주문 정지 — 거래소가 OKX이 아닐 때(바이낸스 모드) true.
   * 화면에 남아 있던 이전 감시 목록까지 네이티브에서 비워, 다른 거래소 시그널로
   * OKX 계좌 주문이 나가는 일을 원천 차단한다.
   */
  paused?: boolean;
  /**
   * 연패 쿨다운의 기준 기록 — 매매 DNA 화면과 **같은 매매일지**를 넘긴다.
   * 설정(`cooldownLosses·cooldownMin`)이 켜져 있을 때만 쓰인다.
   */
  cooldownTrades?: DnaTrade[];
}

export interface QuickOrderResult {
  ok: boolean;
  message: string;
  simulated: boolean;
}

export function useAutoTrade({ signals, contracts, leverageFor, paused = false, cooldownTrades = [] }: UseAutoTradeInput) {
  const [config, setConfig] = useState<AutoTradeConfig>(readConfig);
  const [runtime, setRuntime] = useState<AutoRuntime>(readRuntime);
  const [keys, setKeysState] = useState<OkxKeyState & { supported: boolean }>({
    supported: autoTradeSupported(),
    hasKeys: false,
    demo: true,
  });
  const [account, setAccount] = useState<OkxAccount | null>(null);
  const [positions, setPositions] = useState<OkxPosition[]>([]);
  const [native, setNative] = useState<AutoTradeNativeStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** 설치된 APK가 v1.5.0 미만이라 자동매매 브리지가 없는 상태 */
  const [bridgeMissing, setBridgeMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  /** 마지막으로 잔고를 실제로 받아온 시각 — 화면의 `방금 전 / HH:MM:SS` 표시 */
  const [lastRefreshAt, setLastRefreshAt] = useState(0);
  /** 자동매매 화면이 열려 있는 동안만 실시간 잔고 갱신을 켠다 */
  const [liveRefresh, setLiveRefresh] = useState(false);
  /** 브라우저 감시의 마지막 주기 시각 — 화면 `마지막 확인` */
  const [browserTickAt, setBrowserTickAt] = useState(0);
  /** 브라우저 감시가 이미 반익절을 마친 포지션 키 — 화면 배지 */
  const [browserPartialDone, setBrowserPartialDone] = useState<string[]>([]);
  /** 주문 전 계좌 점검 결과 — 시작 전·문제 발생 시 갱신되는 진단 카드 */
  const [preflight, setPreflight] = useState<OkxPreflight | null>(null);
  /** 중복 요청 방지 — 12초 주기와 포그라운드 복귀가 겹쳐도 한 번만 조회한다 */
  const refreshGuard = useRef({ busy: false, round: 0 });
  /** 브라우저 감시 주기 — 이전 주기가 끝나기 전에 다음 주기를 시작하지 않는다 */
  const browserTickGuard = useRef(false);
  /** 마지막 브라우저 주기 시각 — 시그널 갱신으로 effect 가 다시 걸려도 10초 안에는 다시 돌지 않는다 */
  const browserTickAtRef = useRef(0);
  /** browser tick 이 최신 설정·기록을 보도록 ref 로 넘긴다(주기 재설정 없이) */
  const configRef = useRef(config);
  const runtimeRef = useRef(runtime);
  configRef.current = config;
  runtimeRef.current = runtime;

  const supported = autoTradeSupported();
  /** 지금 자동매매가 실제로 도는 환경 — native / browser / none */
  const platform: AutoTradePlatform = autoTradePlatform();
  /**
   * 실제 거래 모드 — 저장된 키가 기준이다. `config.mode` 는 사용자가 고른 희망값일 뿐이고,
   * 모의투자 키로 실거래를 고르거나 실거래 키로 모의투자를 고르면 라벨과 다른 주문이 나간다.
   */
  const tradeMode = useMemo(() => resolveTradeMode(config, keys), [config, keys]);

  /**
   * 🔻 연패 쿨다운(v1.5.8 웹) — 켜져 있으면 마지막 연속 손실 뒤 N분 동안 새 진입 계획을 만들지 않는다.
   *  · 기준: 매매일지(DNA 화면과 같은 기록). 청산 시각을 모르는 기록은 근거에서 빠진다.
   *  · tick(5초)을 의존성에 넣어 남은 시간이 흐르면 자동으로 풀린다.
   */
  const cooldown = useMemo(() => {
    if (!(config.cooldownLosses > 0)) return null;
    void tick;
    return lossStreakCooldown(
      cooldownTrades,
      { losses: config.cooldownLosses, minutes: config.cooldownMin },
      Date.now(),
    );
  }, [config.cooldownLosses, config.cooldownMin, cooldownTrades, tick]);

  /**
   * 🔗 v1.5.5 — 모든 시그널·주문 계산의 기준이 되는 **실계좌 잔고**.
   *  · 자동매매 화면이 닫혀 있어도(스캐너 탭) 이 훅이 앱 수준에서 돌기 때문에 잔고가 유지된다.
   *  · 키가 없거나 잔고를 못 읽으면 seed 0 = 계산 불가.
   */
  const accountBase = useMemo(
    () =>
      accountBaseOf({
        hasKeys: keys.hasKeys,
        equity: account?.equity ?? native?.equity ?? null,
        available: account?.available ?? native?.available ?? null,
        unrealizedPL: account?.unrealizedPL ?? native?.unrealizedPL ?? null,
        updatedAt: lastRefreshAt || native?.lastTickAt || 0,
        demo: keys.demo,
      }),
    [
      account?.available,
      account?.equity,
      account?.unrealizedPL,
      keys.demo,
      keys.hasKeys,
      lastRefreshAt,
      native?.available,
      native?.equity,
      native?.lastTickAt,
      native?.unrealizedPL,
    ],
  );
  const contractBySymbol = useMemo(() => {
    const map = new Map<string, Contract>();
    for (const c of contracts) map.set(c.symbol, c);
    return map;
  }, [contracts]);

  const specFor = useCallback(
    (symbol: string) => {
      const c = contractBySymbol.get(symbol);
      if (!c) return null;
      return {
        minTradeNum: c.minTradeNum,
        volumePlace: c.volumePlace,
        minTradeUsdt: c.minTradeUsdt,
        sizeMultiplier: c.sizeMultiplier,
        maxLever: c.maxLever,
      };
    },
    [contractBySymbol],
  );

  /** 로그 · 상태 저장 */
  const log = useCallback((entry: AutoLogEntry) => {
    setRuntime((prev) => pushLog(prev, entry));
  }, []);

  useEffect(() => {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  }, [config]);

  useEffect(() => {
    localStorage.setItem(RUNTIME_KEY, JSON.stringify(runtime));
  }, [runtime]);

  /** 감시 주기마다 화면의 '마지막 확인' 시간을 갱신 */
  useEffect(() => {
    const id = window.setInterval(() => setTick((v) => v + 1), 5000);
    return () => window.clearInterval(id);
  }, []);

  /* ---------------- 키 · 계좌 ---------------- */

  const refreshKeys = useCallback(async () => {
    const available = await okxBridgeAvailable();
    setBridgeMissing(!available);
    const state = await okxKeyState();
    setKeysState(state);
    return state;
  }, []);

  const testConnection = useCallback(async () => {
    if (!supported) {
      setError('이 환경에서는 실제 계좌 연결을 시험할 수 없습니다 — https 주소로 열거나 COTA 안드로이드 앱을 사용하세요.');
      return null;
    }
    setBusy('test');
    setError(null);
    const res = await okxTestConnection();
    setBusy(null);
    if (!res) {
      setError('네이티브 연결에 실패했습니다.');
      return null;
    }
    setAccount(res);
    if (res.ok) {
      const equity = res.equity ?? 0;
      // 기준선은 네이티브가 저장한 오늘 값을 따른다 — 웹이 옛 값으로 다시 잠그는 일을 막는다(v1.5.4).
      const baseline = Number(res.dayStartEquity ?? 0);
      setRuntime((prev) => {
        const rolled = rollDay(prev, Date.now(), equity);
        return baseline > 0 ? { ...rolled, dayStartEquity: baseline } : rolled;
      });
      log({
        at: Date.now(),
        level: 'info',
        text: `계좌 연결 확인 — ${res.demo ? '모의투자' : '실거래'} · ${accountKindLabel(res.accountMode)} · USDT ${fmtUsdt(
          equity,
        )} · 포지션 모드 ${normalizePosMode(res.posMode) === 'hedge_mode' ? '헤지' : '단방향'}`,
      });
    } else {
      setError(res.error ?? '키를 확인해 주세요.');
    }
    return res;
  }, [log, supported]);

  /**
   * 🔎 주문 전 계좌 점검 — 화면의 `지금 점검` 버튼과 자동매매 시작이 부른다.
   *  · 읽기 전용(시각·설정·잔고·펀딩)만 보낸다. 주문·이체는 하지 않는다.
   */
  const runPreflight = useCallback(async (): Promise<OkxPreflight | null> => {
    if (!supported || !keys.hasKeys) {
      setError('API 키를 연결하면 계좌를 점검할 수 있습니다.');
      return null;
    }
    setBusy('preflight');
    try {
      const res = await okxPreflight();
      if (!res) {
        setError('이 환경에서는 계좌 점검을 할 수 없습니다.');
        return null;
      }
      setPreflight(res);
      log({ at: Date.now(), level: res.blocking ? 'block' : 'info', text: `계좌 점검 — ${res.summary}` });
      return res;
    } finally {
      setBusy(null);
    }
  }, [keys.hasKeys, log, supported]);

  const saveKeys = useCallback(
    async (input: { apiKey: string; secret: string; passphrase: string; demo: boolean }) => {
      if (!supported) {
        setError('이 환경에서는 키를 저장할 수 없습니다 — https 주소로 열거나 COTA 안드로이드 앱에서 연결하세요.');
        return false;
      }
      if (!input.apiKey.trim() || !input.secret.trim() || !input.passphrase.trim()) {
        setError('API Key · Secret · Passphrase를 모두 입력해 주세요.');
        return false;
      }
      setBusy('save');
      setError(null);
      const res = await okxSaveKeys(input);
      setBusy(null);
      if (res.error) {
        setError(res.error);
        return false;
      }
      // ★ passphraseSet·secretSet·accountMode 를 빠뜨리면 저장 직후 화면이 `Passphrase: —` 로 바뀐다(v1.5.1 수정).
      setKeysState({ ...res, supported: true });
      setConfig((prev) => ({ ...prev, mode: input.demo ? 'demo' : 'live' }));
      log({
        at: Date.now(),
        level: 'info',
        text: `API 키 저장 완료 (${input.demo ? '모의투자' : '실거래'}) — 키는 ${
          platform === 'browser' ? '이 브라우저에만' : '기기 안에만'
        } 저장됩니다.`,
      });
      // 새 키 = 새 계좌 → 옛 계좌의 기준선은 버리고, 연결 확인에서 새 잔고로 다시 잡는다.
      setRuntime((prev) => ({ ...prev, dayStartEquity: null }));
      await testConnection();
      return true;
    },
    [log, supported, testConnection],
  );

  const forgetKeys = useCallback(async () => {
    setBusy('clear');
    const res = await okxClearKeys();
    setBusy(null);
    setKeysState(res);
    setAccount(null);
    setPositions([]);
    if (config.enabled) await autoTradeStop();
    setConfig((prev) => ({ ...prev, enabled: false }));
    setNative(null);
    setRuntime((prev) => ({ ...prev, dayStartEquity: null }));
    log({ at: Date.now(), level: 'info', text: 'API 키를 삭제하고 자동매매를 껐습니다.' });
  }, [config.enabled, log]);

  const refreshPositions = useCallback(async () => {
    if (!keys.hasKeys) return [];
    const res = await okxPositions();
    if (res.ok) {
      setPositions(res.positions);
      setRuntime((prev) => ({ ...prev, openPositions: res.positions.length }));
    }
    return res.positions;
  }, [keys.hasKeys, supported]);

  /* ---------------- 안전장치 상태 ---------------- */

  const daily = useMemo(() => {
    const locked = native?.dailyLocked === true;
    if (locked) {
      return { pnlUsd: native?.dailyPnl ?? 0, pnlPct: 0, limitUsd: 0, locked: true, remainingUsd: 0 };
    }
    // 잔고는 **방금 조회한 계좌**를 먼저 쓴다 — 네이티브 스냅숏은 서비스가 30초 주기로 쓴 값이다.
    return checkDailyLoss({
      dayStartEquity: runtime.dayStartEquity ?? native?.dayStartEquity ?? null,
      equity: account?.equity ?? native?.equity ?? null,
      dailyLossPct: config.dailyLossPct,
    });
  }, [
    account?.equity,
    config.dailyLossPct,
    native?.dailyLocked,
    native?.dailyPnl,
    native?.dayStartEquity,
    native?.equity,
    runtime.dayStartEquity,
  ]);

  const openPositions = native?.openPositions ?? positions.length;
  /** 브라우저는 네이티브 상태가 없다 — 설정이 켜져 있고 키가 있으면 이 탭이 감시 중이다 */
  const running = platform === 'native' ? native?.running === true : platform === 'browser' ? config.enabled && keys.hasKeys : config.enabled;
  /** 보유 중인 종목 — 같은 종목에 또 들어가면 수량이 겹쳐 리스크가 2배가 된다 */
  const openSymbols = useMemo(() => positions.map((p) => p.symbol), [positions]);
  /**
   * 조기 손절 판단용 — 진행 중 시그널의 최소 정보만 네이티브에 넘긴다(v1.5.4).
   * 네이티브는 '포지션을 연 뒤 같은 종목에 반대 방향 시그널'이 생겼을 때 SL 전에 청산한다.
   */
  const exitSignals = useMemo(
    () =>
      signals
        .filter((s) => s.state === 'open' && s.asset !== 'fx')
        .slice(0, 40)
        .map((s) => ({ symbol: s.symbol, side: s.side, tf: s.tf, detectedAt: s.detectedAt })),
    [signals],
  );

  /* ---------------- 웹 → 서비스 감시 목록 ---------------- */

  const buildPlans = useCallback(
    (
      list: Signal[],
      now: number,
      override?: AutoTradeConfig,
    ): { plans: ArmedPlan[]; decisions: Array<{ signal: Signal; decision: EntryDecision }> } => {
      const cfg = override ?? config;
      const seed = accountBase.seed;
      const decisions: Array<{ signal: Signal; decision: EntryDecision }> = [];
      const plans: ArmedPlan[] = [];
      if (!(seed > 0)) return { plans, decisions };
      /**
       * 🏁 승률 우선(v1.6.0) — 한 틱에 여러 시그널이 진입 구간에 들어오면 **매매기법 승률이 가장 높은
       * 시그널이 먼저** 감시 목록·주문 대기열에 들어간다. 최대 포지션·잔고 한도에 걸리면 그 시그널이
       * 자리를 가져가고 나머지는 다음 틱으로 밀린다. (동률은 기대값 → 손익비 → 먼저 감지된 순)
       */
      const ordered = [...list].sort(
        (a, b) =>
          (b.winRate || 0) - (a.winRate || 0) ||
          (b.strategyExp || 0) - (a.strategyExp || 0) ||
          (b.rr || 0) - (a.rr || 0) ||
          (a.detectedAt || 0) - (b.detectedAt || 0),
      );
      for (const signal of ordered) {
        if (signal.asset === 'fx') continue;
        if (signal.state !== 'open') continue;
        if (!symbolAllowed(cfg, signal.symbol)) continue;
        const plan = planAutoOrder({
          signal,
          seed,
          config: cfg,
          leverage: leverageFor(signal, seed),
          spec: specFor(signal.symbol),
          available: accountBase.available,
        });
        const decision = evaluateEntry({
          config: cfg,
          signal,
          tradedKeys: runtime.tradedKeys,
          openPositions,
          openSymbols,
          dailyLocked: daily.locked,
          cooldown,
          plan,
          now,
          hasKeys: keys.hasKeys,
        });
        decisions.push({ signal, decision });
        if (decision.allowed) {
          // 감시 항목에 호가 배수로 맞춘 TP/SL 문자열을 실어 보낸다 — 네이티브가 그대로 주문에 쓴다(45115 방지).
          const contract = contractBySymbol.get(signal.symbol);
          plans.push(
            toArmedPlan({
              signal,
              plan,
              now,
              ttlMin: cfg.entryTtlMin,
              pricePlace: contract?.decimals ?? null,
              priceEndStep: contract?.priceEndStep ?? 1,
            }),
          );
        }
      }
      // 네이티브도 같은 규칙으로 다시 정렬하지만, 웹이 넘기는 순서부터 승률 우선으로 맞춘다.
      return { plans: sortPlansByWinRate(plans), decisions };
    },
    [
      accountBase.available,
      accountBase.seed,
      config,
      contractBySymbol,
      cooldown,
      daily.locked,
      keys.hasKeys,
      leverageFor,
      openPositions,
      openSymbols,
      runtime.tradedKeys,
      specFor,
      supported,
    ],
  );

  /** 브라우저 모의 시뮬레이션 — 같은 게이트를 태우고 통과분을 '체결'로 기록 */
  const simulate = useCallback((override?: AutoTradeConfig): EntryDecision[] => {
    const now = Date.now();
    const seed = accountBase.seed;
    if (!(seed > 0)) {
      log({
        at: now,
        level: 'info',
        text: '실계좌 잔고가 없어 계산할 수 없습니다 — 메뉴 → OKX 자동매매에서 API 키를 연결하면 실시간 잔고 기준으로 시뮬레이션합니다.',
      });
      return [];
    }
    const { plans, decisions } = buildPlans(signals, now, override);
    if (!decisions.length) {
      log({ at: now, level: 'info', text: '시뮬레이션: 평가할 진행 중 시그널이 없습니다.' });
      return [];
    }
    setRuntime((prev) => {
      let next = prev;
      for (const { signal, decision } of decisions.slice(0, 6)) {
        if (!decision.allowed) {
          next = pushLog(next, {
            at: now,
            level: decision.code === 'daily-locked' || decision.code === 'max-positions' ? 'block' : 'reject',
            text: `[모의] ${signal.base} ${signal.side === 'long' ? '롱' : '숏'} 거부 — ${decision.reason}`,
            symbol: signal.symbol,
            side: signal.side,
          });
          continue;
        }
        const plan = plans.find((p) => p.key === signalKeyOf(signal));
        next = pushLog(next, {
          at: now,
          level: 'fill',
          text: `[모의 체결] ${signal.base} ${signal.side === 'long' ? '롱' : '숏'} ${plan?.qty ?? ''} @ ${signal.entry} · TP ${signal.target} / SL ${signal.stop}`,
          symbol: signal.symbol,
          side: signal.side,
        });
        next = markTraded(next, signalKeyOf(signal));
      }
      return next;
    });
    return decisions.map((d) => d.decision);
  }, [accountBase.seed, buildPlans, log, signals]);

  /* ---------------- 시작 · 정지 ---------------- */

  const applyNative = useCallback((status: AutoTradeNativeStatus | null) => {
    setNative(status);
    if (!status) return;
    // 1일 손실 한도로 서비스가 스스로 꺼졌으면 웹 설정도 같이 꺼야 배지·토글이 맞는다.
    if (status.enabled === false) {
      setConfig((prev) => (prev.enabled ? { ...prev, enabled: false } : prev));
    }
    // ★ 서비스가 잡은 오늘 기준선을 웹도 그대로 쓴다.
    //   초기화 후 웹이 옛 기준선을 들고 있으면 켜자마자 다시 '한도 도달'로 꺼지는 버그가 난다(v1.5.4).
    const baseline = Number(status.dayStartEquity ?? 0);
    if (baseline > 0 && (!status.dayKey || status.dayKey === dayKeyKst(Date.now()))) {
      setRuntime((prev) => (prev.dayStartEquity === baseline ? prev : { ...prev, dayStartEquity: baseline }));
    }
    if (typeof status.openPositions === 'number') {
      setRuntime((prev) => ({ ...prev, openPositions: status.openPositions ?? prev.openPositions }));
    }
    const incoming = status.log ?? [];
    if (incoming.length) {
      setRuntime((prev) => {
        let next = prev;
        for (const item of [...incoming].reverse()) {
          const at = Number(item.at) || Date.now();
          const text = String(item.text ?? '');
          if (!text) continue;
          if (next.logs.some((l) => l.at === at && l.text === text)) continue;
          const level = item.level as AutoLogEntry['level'];
          next = pushLog(next, {
            at,
            level: ['fill', 'reject', 'block', 'exit', 'partial', 'info', 'error'].includes(level) ? level : 'info',
            text,
          });
        }
        return next;
      });
    }
  }, []);

  /* ---------------- 실시간 잔고 갱신 (v1.5.4) ---------------- */

  /**
   * 계좌 잔고·가용·미실현 손익을 지금 새로 읽는다.
   *  · 네이티브 status(저장된 스냅숏)는 공짜지만 서비스가 30초 주기로만 쓴다.
   *  · 서비스가 돌고 있고 스냅숏이 신선하면 그것을 쓰고, 아니면 계좌를 직접 조회한다.
   */
  const refreshAccount = useCallback(async (): Promise<OkxAccount | null> => {
    if (!supported || !keys.hasKeys) return null;
    const status = await autoTradeStatus();
    const snapshotFresh =
      status?.running === true &&
      typeof status.lastTickAt === 'number' &&
      Date.now() - status.lastTickAt < SNAPSHOT_FRESH_MS &&
      Number(status.equity ?? 0) > 0;
    if (status) applyNative(status);
    const res = await okxTestConnection();
    if (!res) {
      setError('네이티브 연결에 실패했습니다.');
      return null;
    }
    if (res.ok) {
      setAccount(res);
      setLastRefreshAt(Date.now());
    } else if (!snapshotFresh) {
      // 스냅숏도 없이 조회까지 실패했을 때만 빨간 안내를 띄운다(주기 갱신이 화면을 오류로 덮지 않게).
      setError(res.error ?? '잔고를 불러오지 못했습니다.');
    }
    return res;
  }, [applyNative, keys.hasKeys, supported]);

  /**
   * 1일 손실 한도 초기화 — 지금 계좌 잔고를 오늘의 기준선으로 다시 잡고 잠금을 푼다.
   * 네이티브는 계좌를 새로 조회해 저장하므로, 초기화 직후 켜도 옛 기준선으로 다시 잠기지 않는다.
   */
  const resetDailyLimit = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    const now = Date.now();
    setBusy('reset');
    setError(null);
    try {
      if (platform === 'native' && keys.hasKeys) {
        const res = await autoTradeResetDailyLimit();
        if (res?.ok) {
          const equity = Number(res.dayStartEquity ?? res.equity ?? 0);
          setRuntime((prev) => applyDailyReset(prev, now, equity, 'native'));
          if (Number(res.equity ?? 0) > 0) {
            setAccount((prev) =>
              prev
                ? {
                    ...prev,
                    ok: true,
                    equity: Number(res.equity ?? prev.equity),
                    available: Number(res.available ?? prev.available ?? 0),
                    unrealizedPL: Number(res.unrealizedPL ?? prev.unrealizedPL ?? 0),
                  }
                : prev,
            );
          }
          setLastRefreshAt(now);
          applyNative(res);
          return {
            ok: true,
            message: res.stale
              ? `계좌 조회가 지연돼 마지막 확인 잔고 ${fmtUsdt(equity)} 기준으로 초기화했습니다. 자동매매를 다시 켤 수 있습니다.`
              : `오늘 손실 한도를 지금 잔고 ${fmtUsdt(equity)} 기준으로 초기화했습니다. 자동매매를 다시 켤 수 있습니다.`,
          };
        }
        const message = res?.error ?? '손실 한도를 초기화하지 못했습니다. 연결 상태를 확인해 주세요.';
        setError(message);
        return { ok: false, message };
      }
      // 브라우저·모의 환경 — 지금 화면의 계좌 잔고(없으면 모의 잔고)를 기준으로 맞춘다.
      const equity = account?.equity ?? null;
      const plan = planDailyReset(equity, now);
      if (!plan.ok) {
        const message = plan.reason ?? '잔고를 확인하지 못해 초기화하지 못했습니다.';
        setError(message);
        return { ok: false, message };
      }
      setRuntime((prev) => applyDailyReset(prev, now, equity, 'web'));
      setLastRefreshAt(now);
      return { ok: true, message: `오늘 손실 한도를 지금 잔고 ${fmtUsdt(equity)} 기준으로 초기화했습니다.` };
    } catch (e) {
      const message = e instanceof Error ? e.message : '손실 한도를 초기화하지 못했습니다.';
      setError(message);
      return { ok: false, message };
    } finally {
      setBusy(null);
    }
  }, [account?.equity, applyNative, keys.hasKeys, platform]);

  const start = useCallback(async () => {
    if (!keys.hasKeys && supported) {
      setError('먼저 OKX API 키를 연결해 주세요.');
      return false;
    }
    // 실제 주문이 나가는 모드는 **키**가 정한다 — 실거래 키를 모의투자로 착각한 채 켜지지 않게 한다.
    const mode = tradeMode.mode;
    /*
     * 🔎 시작 전 계좌 점검(브라우저) — 시각 차이·권한·포지션 모드·거래/펀딩 잔고를 먼저 본다.
     *  · 치명적 문제(시각 30초 초과·거래 권한 없음·거래 계좌 USDT 0)면 **주문이 100% 실패**하므로
     *    켜지 않고 이유를 보여 준다. 경고(IP 제한·포트폴리오 마진 등)는 알리고 그대로 진행한다.
     */
    if (supported && keys.hasKeys && platform === 'browser') {
      const pre = await okxPreflight();
      if (pre) {
        setPreflight(pre);
        log({ at: Date.now(), level: pre.blocking ? 'block' : 'info', text: `계좌 점검 — ${pre.summary}` });
        if (pre.blocking) {
          setError(pre.summary);
          return false;
        }
      }
    }
    if (mode === 'live' && supported) {
      // 실거래는 이 한 번의 확인 없이는 시작되지 않는다.
      const ok = window.confirm(
        '실거래 자동매매를 켭니다.\n\n· 실제 USDT로 주문이 나갑니다.\n· 손절가·목표가가 주문에 함께 걸립니다.\n· 1일 손실 한도에 닿으면 오늘 자동 진입이 멈춥니다.\n\n계속할까요?',
      );
      if (!ok) return false;
    }
    const next = { ...config, enabled: true, mode };
    setConfig(next);
    const equity = account?.equity ?? null;
    setRuntime((prev) => rollDay({ ...prev, dayStartEquity: prev.dayStartEquity ?? equity }, Date.now(), equity));
    if (supported) {
      const { plans } = buildPlans(signals, Date.now(), next);
      if (platform === 'native') {
        const status = await autoTradeStart(next, plans, exitSignals);
        applyNative(status);
        if (!status || status.error) {
          setError(status?.error ?? '감시 서비스를 시작하지 못했습니다.');
          return false;
        }
        log({
          at: Date.now(),
          level: 'info',
          text: `자동매매 시작 — ${mode === 'live' ? '실거래' : '모의투자'} · 감시 ${plans.length}건 · ${next.intervalSec}초 주기`,
        });
      } else if (platform === 'browser') {
        // 브라우저 — 이 탭이 감시 엔진을 돌린다(아래 effect). 시작 즉시 한 번 돈다.
        log({
          at: Date.now(),
          level: 'info',
          text: `자동매매 시작 — ${mode === 'live' ? '실거래' : '모의투자'} · 감시 ${plans.length}건 · ${next.intervalSec}초 주기 · 이 브라우저 탭이 열려 있는 동안만 돕니다`,
        });
      } else {
        log({
          at: Date.now(),
          level: 'info',
          text: `모의 시뮬레이션 모드로 켰습니다 — 이 환경에서는 실제 주문을 넣을 수 없습니다. COTA 안드로이드 앱(v${AUTOTRADE_MIN_APK}+)이나 https 주소의 웹에서 키를 연결하세요.`,
        });
        simulate(next);
      }
    } else {
      simulate(next);
    }
    return true;
  }, [account?.equity, applyNative, buildPlans, config, exitSignals, keys.hasKeys, log, platform, signals, simulate, supported, tradeMode]);

  const stop = useCallback(
    async (reason = '사용자가 자동매매를 껐습니다.') => {
      const next = { ...config, enabled: false };
      setConfig(next);
      if (platform === 'native') {
        const status = await autoTradeStop();
        applyNative(status ?? { running: false });
        setNative((prev) => ({ ...(prev ?? {}), running: false }));
      }
      log({ at: Date.now(), level: 'info', text: reason });
    },
    [applyNative, config, log, platform],
  );

  /* ---------------- 원클릭 주문 ---------------- */

  const quickOrder = useCallback(
    async (signal: Signal): Promise<QuickOrderResult> => {
      const seed = accountBase.seed;
      if (!(seed > 0)) {
        return {
          ok: false,
          simulated: false,
          message: '연결된 OKX 계좌 잔고가 없습니다. 메뉴 → OKX 자동매매에서 API 키를 연결하면 실시간 잔고 기준으로 주문합니다.',
        };
      }
      const plan = planAutoOrder({
        signal,
        seed,
        config,
        leverage: leverageFor(signal, seed),
        spec: specFor(signal.symbol),
        available: accountBase.available,
      });
      const decision = evaluateEntry({
        config: { ...config, enabled: true },
        signal,
        tradedKeys: runtime.tradedKeys,
        openPositions,
        openSymbols,
        dailyLocked: daily.locked,
        plan,
        now: Date.now(),
        hasKeys: keys.hasKeys,
        manual: true,
      });
      if (!decision.allowed) {
        log({
          at: Date.now(),
          level: 'reject',
          text: `${signal.base} ${signal.side === 'long' ? '롱' : '숏'} 주문 거부 — ${decision.reason}`,
          symbol: signal.symbol,
          side: signal.side,
        });
        return { ok: false, simulated: false, message: decision.reason };
      }

      if (!supported) {
        const text = `[모의 체결] ${signal.base} ${signal.side === 'long' ? '롱' : '숏'} ${plan.qty} @ ${signal.entry} · 리스크 ${fmtUsdt(plan.riskUsd)}`;
        setRuntime((prev) => markTraded(pushLog(prev, { at: Date.now(), level: 'fill', text, symbol: signal.symbol, side: signal.side }), signalKeyOf(signal)));
        return { ok: true, simulated: true, message: '모의 체결로 기록했습니다. 이 환경에서는 실제 주문을 넣을 수 없습니다.' };
      }

      const params: PlaceOrderParams = buildOrderParams({
        signal,
        plan,
        posMode: normalizePosMode(account?.posMode),
        orderType: 'market',
        clientOid: clientOidFor(signal.symbol),
        pricePlace: contractBySymbol.get(signal.symbol)?.decimals ?? null,
        priceEndStep: contractBySymbol.get(signal.symbol)?.priceEndStep ?? 1,
        // 없으면 0 — '1' 은 "정수 단위" 라는 뜻이라 소수 수량을 0 으로 깎는다.
        sizeMultiplier: contractBySymbol.get(signal.symbol)?.sizeMultiplier ?? 0,
      });
      setBusy(`order:${signal.symbol}`);
      const res = await okxPlaceOrder({ ...params, leverage: plan.leverage, holdMode: account?.posMode });
      setBusy(null);
      if (!res.ok) {
        log({
          at: Date.now(),
          level: 'error',
          text: `${signal.base} 주문 실패 — ${formatOkxErrorKo(res.code, res.raw ?? res.error)}${recoveryText(res.recovery)}`,
          symbol: signal.symbol,
          side: signal.side,
        });
        // 사용자에게는 **한글 사유**로 알린다 — 거래소가 영문만 줘도 이유가 먼저 보이게(v1.5.5).
        return {
          ok: false,
          simulated: false,
          message: formatOkxErrorKo(res.code, res.raw ?? res.error) + recoveryText(res.recovery),
        };
      }
      log({
        at: Date.now(),
        level: 'fill',
        text: `${tradeMode.mode === 'live' ? '[실거래]' : '[모의]'} ${signal.base} ${signal.side === 'long' ? '롱' : '숏'} ${params.size} 주문 접수 · TP ${params.presetStopSurplusPrice} / SL ${params.presetStopLossPrice} · 주문 ${res.orderId ?? res.clientOid ?? ''}${recoveryText(res.recovery)}`,
        symbol: signal.symbol,
        side: signal.side,
      });
      setRuntime((prev) => markTraded(prev, signalKeyOf(signal)));
      void refreshPositions();
      return { ok: true, simulated: false, message: `${tradeMode.mode === 'live' ? '실거래' : '모의투자'} 주문을 넣었습니다.` };
    },
    [account?.posMode, accountBase.available, accountBase.seed, config, contractBySymbol, daily.locked, keys.hasKeys, leverageFor, log, openPositions, openSymbols, refreshPositions, runtime.tradedKeys, specFor, supported, tradeMode.mode],
  );

  /** 보유 포지션 청산 — 방향·축소 규칙은 주문 계층(네이티브·브라우저)이 계좌 모드에 맞춰 만든다. */
  const closePosition = useCallback(
    async (pos: OkxPosition): Promise<QuickOrderResult> => {
      if (!keys.hasKeys) return { ok: false, simulated: false, message: 'API 키가 연결되지 않았습니다.' };
      if (!(pos.total > 0)) return { ok: false, simulated: false, message: '청산할 수량이 없습니다.' };
      const place = contractBySymbol.get(pos.symbol)?.volumePlace;
      const size = priceText(pos.total, place ?? 8);
      if (!size || Number(size) <= 0) return { ok: false, simulated: false, message: '청산 수량을 계산하지 못했습니다.' };
      setBusy(`close:${pos.symbol}`);
      const res = await okxClosePosition({
        symbol: pos.symbol,
        holdSide: String(pos.holdSide ?? 'long'),
        size,
        holdMode: account?.posMode,
        // 청산마다 다른 clientOid — 같으면 거래소가 25212(중복)로 거부한다.
        clientOid: clientOidFor(`close${pos.symbol}`),
      });
      setBusy(null);
      if (!res.ok) {
        log({
          at: Date.now(),
          level: 'error',
          text: `${pos.symbol.replace('USDT', '')} 청산 실패 — ${formatOkxErrorKo(res.code, res.raw ?? res.error)}${recoveryText(res.recovery)}`,
          symbol: pos.symbol,
          side: pos.holdSide === 'long' ? 'long' : 'short',
        });
        return { ok: false, simulated: false, message: res.error ?? '청산에 실패했습니다.' };
      }
      log({
        at: Date.now(),
        level: 'fill',
        text: `${tradeMode.mode === 'live' ? '[실거래]' : '[모의]'} ${pos.symbol.replace('USDT', '')} ${pos.holdSide === 'long' ? '롱' : '숏'} 청산 ${size} · 주문 ${res.orderId ?? res.clientOid ?? ''}`,
        symbol: pos.symbol,
        side: pos.holdSide === 'long' ? 'long' : 'short',
      });
      void refreshPositions();
      return { ok: true, simulated: false, message: '청산 주문을 넣었습니다.' };
    },
    [account?.posMode, contractBySymbol, keys.hasKeys, log, refreshPositions, tradeMode.mode],
  );

  /* ---------------- 부팅 · 주기 동기화 ---------------- */

  useEffect(() => {
    void refreshKeys();
  }, [refreshKeys]);

  // 네이티브 이벤트 구독은 한 번만 건다(키·포지션 상태가 바뀌어도 해제/재등록하지 않는다).
  useEffect(() => {
    if (!supported) return;
    let alive = true;
    let handle: { remove: () => Promise<void> } | null = null;
    void onAutoTradeEvent((data) => {
      if (alive) applyNative(data);
    }).then((h) => {
      if (alive) handle = h;
      else void h?.remove();
    });
    void autoTradeStatus().then((s) => {
      if (alive) applyNative(s);
    });
    return () => {
      alive = false;
      if (handle) void handle.remove();
    };
    // applyNative 는 useCallback([]) 으로 고정되어 있고, supported 는 앱/웹 여부 상수다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyNative, supported]);

  // 서비스 상태·포지션 주기 확인 — 화면이 열려 있을 때 20초마다.
  useEffect(() => {
    if (!supported) return;
    let alive = true;
    const id = window.setInterval(() => {
      void autoTradeStatus().then((s) => {
        if (alive && s) applyNative(s);
      });
      void refreshPositions();
    }, 20_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [applyNative, refreshPositions, supported]);

  /**
   * 🔗 실시간 잔고 자동 갱신(v1.5.5) — **앱이 열려 있는 동안 항상**.
   *  · 자동매매 화면이 열려 있으면 12초, 스캐너 탭 등 다른 화면이면 60초마다 계좌를 읽는다.
   *    (스캐너 시그널 카드의 주문 수량도 항상 최신 잔고 기준으로 떠야 하기 때문)
   *  · 앱 시작·포그라운드 복귀 시 즉시 한 번 맞추고, 그때 키 저장 상태도 다시 읽는다.
   *  · 잔고(총 자산·가용·미실현)는 계좌에서 직접, 포지션은 자동매매 화면에서 2번에 1번만 읽는다.
   *  · 이미 요청이 떠 있으면 건너뛰어 주기 갱신과 복귀가 겹쳐도 거래소에 두 번 쏘지 않는다.
   */
  useEffect(() => {
    if (!supported || !keys.hasKeys) return;
    const run = async () => {
      if (document.visibilityState === 'hidden') return;
      if (refreshGuard.current.busy) return;
      refreshGuard.current.busy = true;
      try {
        await refreshAccount();
        refreshGuard.current.round += 1;
        if (liveRefresh && refreshGuard.current.round % 2 === 0) await refreshPositions();
      } finally {
        refreshGuard.current.busy = false;
      }
    };
    void run();
    const period = liveRefresh ? LIVE_REFRESH_MS : IDLE_REFRESH_MS;
    const id = window.setInterval(() => void run(), period);
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      // 포그라운드 복귀 — 키 저장 상태를 다시 읽고(다른 화면에서 지웠을 수 있다) 잔고를 즉시 맞춘다.
      void refreshKeys();
      void run();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      refreshGuard.current.busy = false;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [keys.hasKeys, liveRefresh, refreshAccount, refreshKeys, refreshPositions, supported]);

  /**
   * ⚙️ 설정 탭의 1회 리스크 저장을 자동매매 설정에도 반영한다(v1.5.6).
   *  · 설정 탭(`bgss.settings.v1`)과 자동매매(`cota.autotrade.config.v1`)가 같은 값이 되어야
   *    카드 콕핏·원클릭·자동매매 주문 수량이 서로 다른 리스크로 계산되지 않는다.
   *  · 켜져 있으면 감시 목록도 새 리스크로 다시 계산된다(네이티브가 주문 직전 잔고로 재계산).
   */
  const setRiskPct = useCallback(
    (riskPct: number) => {
      const next = normalizeConfig({ riskPct }).riskPct;
      if (config.riskPct === next) return;
      setConfig((prev) => normalizeConfig({ ...prev, riskPct: next }));
      log({
        at: Date.now(),
        level: 'info',
        text: `설정 탭 1회 리스크 ${next}% 저장 — 자동매매도 이 리스크로 주문 수량을 계산합니다.`,
      });
    },
    [config.riskPct, log],
  );

  /**
   * 💾 `② 리스크 · 안전장치` 저장 — 초안을 설정에 반영한다(v1.5.6).
   *  · 저장 즉시 `cota.autotrade.config.v1`(effect)과 네이티브 감시(autoTradeSync effect)에 반영된다.
   *  · 매매 스타일 프리셋이 없어졌으므로(v1.5.7) 저장값이 그대로 최종 값이다 — 덮어쓰는 주체가 없다.
   *  · 반환값은 정규화된 저장 결과 — 화면이 초안을 이 값으로 다시 맞춘다(클램프 반영).
   */
  const saveGuards = useCallback(
    (patch: Partial<Pick<AutoTradeConfig, GuardField>>): AutoTradeConfig => {
      const next = applyGuardSave(config, patch);
      setConfig(next);
      log({
        at: Date.now(),
        level: 'info',
        text:
          `리스크·안전장치 저장 — 리스크 ${next.riskPct}% · 1일 손실 ${next.dailyLossPct === 0 ? '끔' : `−${next.dailyLossPct}%`}` +
          ` · 최대 ${next.maxPositions}포지션 · 레버리지 ${leverageCapLabel(next.maxLeverage)}` +
          ` · 최소 승률 ${next.minWinRate}% / ${next.minRR}R · 유효 ${next.entryTtlMin}분`,
      });
      return next;
    },
    [config, log],
  );

  /** 켜져 있는 동안 새 시그널을 감시 목록으로 계속 넘긴다(중복은 키로 병합). */
  const armedRef = useRef<ArmedPlan[]>([]);
  /**
   * 🤖 감시 목록의 **화면용 사본**(v1.6.4) — 스캐너가 '지금 자동매매가 보고 있는 시그널'을
   * 필터와 무관하게 보여주려면 ref 가 아니라 상태로도 있어야 한다(값이 같으면 다시 그리지 않는다).
   */
  const [armedPlans, setArmedPlans] = useState<ArmedPlan[]>([]);
  const armedSigRef = useRef('');
  /** 감시 목록 교체 — ref(엔진)와 상태(화면)를 한 곳에서 맞춘다. */
  const commitArmed = useCallback((next: ArmedPlan[]) => {
    armedRef.current = next;
    const sig = JSON.stringify(next.map((p) => [p.key, p.expiresAt, p.qty, p.entry, p.stop, p.target]));
    if (sig === armedSigRef.current) return;
    armedSigRef.current = sig;
    setArmedPlans(next);
  }, []);
  const lastSyncRef = useRef(0);
  /** 마지막으로 감시 목록에 반영한 설정 — 설정 저장은 15초 제한을 건너뛰고 곧바로 반영한다. */
  const lastConfigSigRef = useRef('');
  /** 감시 목록이 비었을 때의 사유 요약 — 같은 문구를 반복해 로그를 채우지 않는다(v1.5.7) */
  const lastEmptyReasonRef = useRef('');
  useEffect(() => {
    if (!config.enabled || !supported) {
      commitArmed([]);
      lastConfigSigRef.current = '';
      return;
    }
    if (paused) {
      // 바이낸스 모드 — OKX 계좌 주문이 나가지 않도록 감시 목록을 비워 네이티브에 넘긴다.
      commitArmed([]);
      void autoTradeSync({ ...config, mode: tradeMode.mode }, [], exitSignals).then(applyNative);
      return;
    }
    const now = Date.now();
    const sig = JSON.stringify(config);
    const configChanged = sig !== lastConfigSigRef.current;
    // 시그널이 자주 바뀔 때 거래소를 두드리지 않도록 15초에 한 번만 동기화하되,
    // 설정(리스크·허용 종목 등) 저장은 사용자가 누른 결과이므로 바로 반영한다(v1.5.6).
    if (!configChanged && now - lastSyncRef.current < 15_000) return;
    lastSyncRef.current = now;
    lastConfigSigRef.current = sig;
    const { plans, decisions } = buildPlans(signals, now);
    /*
     * 감시 목록이 0건이면 **왜 0건인지**를 로그에 남긴다(v1.5.7).
     *  · 사용자가 보는 것은 '감시 0건'뿐이라 진입이 안 되는 이유를 알 수 없었다.
     *  · 거부 사유 상위 3개만 요약하고, 같은 요약이면 다시 쓰지 않는다.
     */
    if (!plans.length && decisions.length) {
      const counts = new Map<string, number>();
      for (const { decision } of decisions) {
        if (decision.allowed) continue;
        counts.set(decision.reason, (counts.get(decision.reason) ?? 0) + 1);
      }
      const top = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([reason, n]) => `${reason} (${n}건)`)
        .join(' · ');
      const summary = top
        ? `감시 목록 0건 — 진행 중 시그널 ${decisions.length}건을 모두 걸러냈습니다: ${top}`
        : `감시 목록 0건 — 자동 진입 후보가 없습니다(진행 중 시그널 ${decisions.length}건).`;
      if (lastEmptyReasonRef.current !== summary) {
        lastEmptyReasonRef.current = summary;
        log({ at: now, level: 'block', text: summary });
      }
    } else if (plans.length) {
      lastEmptyReasonRef.current = '';
    }
    // 설정(허용 종목·유효시간)이 바뀌면 이미 감시 중인 목록에서도 빠져야 한다 — 만료·제외 종목은 버린다.
    const alive = armedRef.current.filter((p) => p.expiresAt > now && symbolAllowed(config, p.symbol));
    commitArmed(sortPlansByWinRate(mergeArmedPlans(alive, plans)));
    void autoTradeSync({ ...config, mode: tradeMode.mode }, armedRef.current, exitSignals).then(applyNative);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signals, config, config.enabled, config.autoEntry, supported, paused]);

  /* ---------------- 브라우저 감시 엔진 ---------------- */

  /**
   * 🌐 브라우저 자동매매 주기 — 탭이 열려 있는 동안 `intervalSec` 마다 실제 계좌로 한 주기를 돌린다.
   *  · 앱(APK)의 `AutoTradeService` 와 같은 순서(잔고 → 손실 한도 → 조기 손익 → 반익절 → 진입).
   *  · 탭이 숨겨져 있으면 브라우저가 타이머를 끊으므로 주기를 건너뛴다(앱은 24시간 돈다).
   *  · 주기가 겹치지 않게 `browserTickGuard` 로 막는다.
   */
  useEffect(() => {
    if (platform !== 'browser' || !config.enabled || !keys.hasKeys || paused) return;
    let alive = true;
    const run = async () => {
      if (browserTickGuard.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      // 시그널·설정이 자주 바뀌면 effect 가 다시 걸린다 — 거래소를 10초에 한 번만 두드린다.
      if (Date.now() - browserTickAtRef.current < 10_000) return;
      browserTickAtRef.current = Date.now();
      browserTickGuard.current = true;
      try {
        const current = configRef.current;
        const res = await browserAutoTradeTick(
          {
            config: current,
            plans: armedRef.current,
            exitSignals,
            tradedKeys: runtimeRef.current.tradedKeys,
            dayStartEquity: runtimeRef.current.dayStartEquity ?? null,
            demo: keys.demo,
          },
          {
            log: (entry) => log(entry),
            markTraded: (key) => setRuntime((prev) => markTraded(prev, key)),
            onState: (state) => setBrowserPartialDone([...state.partialTpDone]),
          },
        );
        if (!alive || !res) return;
        setBrowserTickAt(Date.now());
        if (res.preflight) setPreflight(res.preflight);
        if (res.accountOk) {
          setAccount({
            ok: true,
            demo: keys.demo,
            equity: res.equity,
            available: res.available,
            unrealizedPL: res.unrealizedPL,
            posMode: res.posMode,
            accountMode: 'okx',
          });
          setLastRefreshAt(Date.now());
        }
        setPositions(res.positions);
        setRuntime((prev) => ({ ...prev, openPositions: res.openPositions }));
        // 1일 손실 한도에 닿으면 앱과 마찬가지로 스스로 끈다(웹 effect 도 같이 멈춘다).
        if (res.daily.locked && res.daily.limitUsd > 0 && configRef.current.dailyLossPct > 0) {
          setConfig((prev) => (prev.enabled ? { ...prev, enabled: false } : prev));
        }
        if (res.error) setError(res.error);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : '브라우저 감시 중 오류');
      } finally {
        browserTickGuard.current = false;
      }
    };
    void run();
    const id = window.setInterval(() => void run(), Math.max(30, config.intervalSec) * 1000);
    return () => {
      alive = false;
      window.clearInterval(id);
      browserTickGuard.current = false;
    };
    // exitSignals 는 40건으로 제한된 요약이라 값이 바뀜에 따라 재구독해도 타이머 비용이 없다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [platform, config.enabled, config.intervalSec, keys.hasKeys, keys.demo, paused, exitSignals]);


  /** 하루 손실 한도에 닿으면 자동으로 잠근다. */
  useEffect(() => {
    if (!config.enabled || !daily.locked || config.dailyLossPct <= 0) return;
    log({
      at: Date.now(),
      level: 'block',
      text: `1일 손실 한도 도달(${fmtUsdt(daily.pnlUsd)} / 한도 −${config.dailyLossPct}%) — 오늘 자동 진입을 멈춥니다.`,
    });
    setConfig((prev) => ({ ...prev, enabled: false }));
    if (supported) void autoTradeStop().then(applyNative);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [daily.locked]);

  return {
    supported,
    /** 지금 자동매매가 실제로 도는 환경 — native(APK) / browser(탭) / none(모의만) */
    platform,
    bridgeMissing,
    config,
    /** 실제 주문이 나가는 모드(키 기준) */
    tradeMode,
    runtime,
    keys,
    /** 🤖 지금 자동매매가 감시 중인 시그널(v1.6.4) — 스캐너가 필터와 무관하게 표시한다 */
    armedPlans,
    /** 네이티브 서비스가 보고 있는 감시 건수 — 웹 목록과 다를 때(앱 재시작 직후) 안내에 쓴다 */
    armedNativeCount: native?.armed ?? 0,
    account,
    /** 🔗 실계좌 잔고(총 자산·가용) — 모든 시그널·주문 계산의 기준(v1.5.5) */
    accountBase,
    positions,
    native,
    running,
    busy,
    error,
    daily,
    openPositions,
    openSymbols,
    /** 🔻 연패 쿨다운 상태 — DNA 화면·자동매매가 같은 값을 본다 */
    cooldown,
    tick,
    /** 마지막 잔고 갱신 시각 · 실시간 갱신 켜짐 여부 (v1.5.4) */
    lastRefreshAt,
    liveRefresh,
    setLiveRefresh,
    /** 브라우저 감시의 마지막 주기 시각·반익절 완료 목록 (네이티브 상태가 없을 때 화면이 읽는다) */
    browserTickAt,
    partialTpDone: browserPartialDone,
    /** 🔎 주문 전 계좌 점검 결과·실행 — 시작 전 문제와 51008 의 원인(펀딩 계좌·시각·권한)을 보여준다 */
    preflight,
    runPreflight,
    patchConfig: (patch: Partial<AutoTradeConfig>) => setConfig((prev) => normalizeConfig({ ...prev, ...patch })),
    /** 설정 탭 1회 리스크 저장 → 자동매매 리스크 동기화 */
    setRiskPct,
    saveKeys,
    forgetKeys,
    testConnection,
    refreshPositions,
    resetDailyLimit,
    refreshAccount,
    start,
    stop,
    quickOrder,
    closePosition,
    simulate,
    /** ② 리스크·안전장치 저장 — 저장 버튼이 부른다 */
    saveGuards,
    setError,
    reloadKeys: refreshKeys,
  };
}

export type AutoTradeApi = ReturnType<typeof useAutoTrade>;
