import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Contract, Signal } from '../engine/types';
import type { ScanState } from '../hooks/useScanner';
import { BENCH_GATE, MIN_WINRATE } from '../engine/backtest';
import { favoriteKey, type FavoriteEntry } from '../lib/favorites';
import { fmtPct, fmtTime, tfLabel } from '../lib/format';
import {
  dataAgeBadgeLabel,
  dataAgeFromState,
  dataAgeTitle,
  isStaleDataLevel,
} from '../lib/entryGuard';
import type { Settings } from '../lib/storage';
import { signalKey, type MyTrade } from '../lib/storage';
import { recommendLeverage } from '../lib/profile';
import {
  CORR_MIN_CLOSES,
  correlationBySymbol,
  sameSideCorrelationWarnings,
} from '../lib/correlation';
import type { AccountBase } from '../lib/account';
import { EXCHANGES, marketSourceLabel, type Exchange } from '../lib/exchange';
import { readCandles } from '../lib/scanCache';
import type { ArmedPlan } from '../lib/autotrade';
import {
  ARMED_BADGE,
  buildArmedDisplays,
  buildScannerRows,
  matchesQuery,
  queryTerms,
  type ScannerFilter,
  type ScannerRow,
} from '../lib/scannerView';
import { SignalCard } from './SignalCard';
import { useSignalBias } from '../hooks/useOkxIntel';
import { MarketStrip } from './MarketStrip';
import { CloseIcon, RefreshIcon, SearchIcon, StarIcon } from './Icons';

interface Props {
  /** 현재 선택된 거래소 — 스캔 유니버스·시세 출처가 거래소를 따른다 */
  exchange: Exchange;
  state: ScanState;
  settings: Settings;
  favorites: FavoriteEntry[];
  isFavorite: (signal: Signal) => boolean;
  onToggleFavorite: (signal: Signal) => void;
  onSettings: (patch: Partial<Settings>) => void;
  onOpen: (s: Signal) => void;
  onRescan: () => void;
  /** 매매 성향 — COTA 추천 레버리지 계산에 쓴다 */
  /** 연결된 계좌의 실시간 잔고 — 주문 수량·손익 기준(v1.5.5) */
  account: AccountBase;
  /** 계좌 미연결 시 자동매매 연결 화면 열기 */
  onConnectAccount: () => void;
  /** 내 진입으로 표시한 시그널 */
  myTrades: MyTrade[];
  onToggleMyTrade: (key: string) => void;
  /** ⚡ 원클릭 주문 (자동매매) */
  onQuickOrder?: (signal: Signal) => void;
  quickOrderMode?: 'demo' | 'live';
  /** 주문 요청 중인 심볼 */
  quickOrderSymbol?: string | null;
  /** 🤖 자동매매가 지금 감시 중인 시그널(v1.6.4) — 필터와 무관하게 항상 표시한다 */
  armedPlans?: ArmedPlan[];
  /** 네이티브 서비스가 보고 있는 감시 건수 — 웹 목록과 다를 때 참고 표시 */
  armedNativeCount?: number;
  /** 요약 카드 위에 얹는 안내 배너(알트 화면의 대상 범위·알트 스캔 버튼) */
  banner?: ReactNode;
  /** 주력 코인(BTC·ETH·SOL) 퀵 필터 숨김 — 알트 화면은 주요 코인을 다루지 않는다 */
  hideQuickFilters?: boolean;
  /** 카드별 보조 배지(밈 태그·거래대금·24h 변동) — 알트 화면에서만 넘긴다 */
  signalBadges?: (signal: Signal) => string[];
  /** 검색 입력 안내문 — 알트 화면은 주요 코인 대신 알트 예시를 보여준다 */
  searchPlaceholder?: string;
}

type AssetFilter = 'crypto' | 'all';

/** 주력 종목 원클릭 퀵 필터 */
const QUICK_FILTERS: { key: string; label: string; query: string; asset: AssetFilter; hint: string }[] = [
  { key: 'btc', label: '₿ 비트', query: 'BTC', asset: 'crypto', hint: 'BTCUSDT' },
  { key: 'eth', label: 'Ξ 이더', query: 'ETH', asset: 'crypto', hint: 'ETHUSDT' },
  { key: 'sol', label: '◎ 솔', query: 'SOL', asset: 'crypto', hint: 'SOLUSDT' },
];

const PAGE_SIZE = 12;
/** 감시 목록 복원에 쓰는 캔들 캐시 허용 나이 — 이번 세션에서 받아 둔 캔들이면 충분하다 */
const ARMED_CANDLE_KEEP_MS = 24 * 60 * 60 * 1000;
type TfFilter = 'all' | '1H' | '4H';

export function ScannerTab({
  exchange,
  state,
  settings,
  favorites,
  isFavorite,
  onToggleFavorite,
  onSettings,
  onOpen,
  onRescan,
  account,
  onConnectAccount,
  myTrades,
  onToggleMyTrade,
  onQuickOrder,
  quickOrderMode,
  quickOrderSymbol,
  armedPlans = [],
  armedNativeCount = 0,
  banner,
  hideQuickFilters = false,
  signalBadges,
  searchPlaceholder = '코인·심볼·전략 검색 (예: BTC, ETH, EMA)',
}: Props) {
  const [asset, setAsset] = useState<AssetFilter>('crypto');
  const [tf, setTf] = useState<TfFilter>('all');
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [favOnly, setFavOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(PAGE_SIZE);
  /** 1분마다 다시 재는 시계 — 데이터 나이 배지(v1.2.1). 스캔이 끝날 때도 즉시 맞춘다. */
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    setNowMs(Date.now());
  }, [state.finishedAt, state.tickersAt, state.status]);

  const terms = useMemo(() => queryTerms(query), [query]);

  /** 내 진입으로 표시한 시그널 키 — 카드 버튼 표시에 쓴다 */
  const mineKeys = useMemo(() => new Set(myTrades.map((t) => t.key)), [myTrades]);

  // 필터·검색이 바뀌면 목록을 다시 첫 페이지부터 보여준다.
  useEffect(() => {
    setVisible(PAGE_SIZE);
  }, [query, asset, tf, onlyOpen, favOnly, settings.minRR, settings.leverage]);

  /** 코인 시그널만 — FX·금·지수와 주식 선물은 스캔 대상에서 빠졌다. */
  const baseSignals = useMemo(() => state.signals.filter((s) => s.asset === 'crypto'), [state.signals]);
  const openSignals = useMemo(
    () => baseSignals.filter((s) => s.state === 'open'),
    [baseSignals],
  );
  const scanFavorites = useMemo(() => favorites.filter((f) => f.signal.asset === 'crypto'), [favorites]);

  const counts = useMemo(
    () => ({
      long: openSignals.filter((s) => s.side === 'long').length,
      short: openSignals.filter((s) => s.side === 'short').length,
      h1: openSignals.filter((s) => s.tf === '1H').length,
      h4: openSignals.filter((s) => s.tf === '4H').length,
      crypto: openSignals.filter((s) => s.asset === 'crypto').length,
    }),
    [openSignals],
  );

  /** 현재 스캔 결과를 즐겨찾기 키로 색인 — 살아있는 시그널은 최신 현재가·수익률·진행도로 표시된다. */
  const liveByKey = useMemo(() => {
    const map = new Map<string, Signal>();
    for (const s of state.signals) map.set(favoriteKey(s), s);
    return map;
  }, [state.signals]);

  /** 종목별 거래소 계약 정보 — 주문 수량을 OKX 주문 단위(volumePlace)에 맞춘다. */
  const contractBySymbol = useMemo(() => {
    const map = new Map<string, Contract>();
    for (const c of state.contracts) map.set(c.symbol, c);
    return map;
  }, [state.contracts]);

  const favoriteSignals = useMemo(() => {
    return scanFavorites
      .filter((f) => matchesQuery(liveByKey.get(f.key) ?? f.signal, terms))
      .map((f) => ({ entry: f, signal: liveByKey.get(f.key) ?? null }))
      .map(({ entry, signal }) => ({ signal: signal ?? entry.signal, stale: !signal }))
      .sort((a, b) => {
        const rank = (x: { signal: Signal }) => (x.signal.state === 'open' ? 0 : 1);
        if (rank(a) !== rank(b)) return rank(a) - rank(b);
        return b.signal.detectedAt - a.signal.detectedAt;
      });
  }, [scanFavorites, liveByKey, terms]);

  const favoriteLiveCount = favoriteSignals.filter((f) => !f.stale).length;

  /**
   * 🤖 지금 자동매매가 감시 중인 시그널(v1.6.4)
   *  · 스캔 결과에 있으면 그 카드를, 유니버스에서 빠졌으면 감시 목록 + 실시간 시세로 복원한 카드를 쓴다.
   */
  const priceBySymbol = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of state.tickers) map.set(t.symbol, t.last);
    return map;
  }, [state.tickers]);

  const armedDisplays = useMemo(
    () =>
      buildArmedDisplays({
        plans: armedPlans,
        signals: state.signals,
        priceOf: (symbol) => priceBySymbol.get(symbol),
        assetOf: (symbol) => contractBySymbol.get(symbol)?.asset,
        candlesOf: (symbol, tf) => readCandles(exchange, symbol, tf, ARMED_CANDLE_KEEP_MS),
      }),
    [armedPlans, state.signals, priceBySymbol, contractBySymbol, exchange],
  );

  const viewFilter: ScannerFilter = useMemo(
    () => ({
      onlyOpen,
      asset,
      tf,
      minRR: settings.minRR,
      terms,
    }),
    [onlyOpen, asset, tf, settings.minRR, terms],
  );

  const favoriteRows: ScannerRow[] = useMemo(
    () => favoriteSignals.map((f) => ({ signal: f.signal, armed: false, reconstructed: false, stale: f.stale })),
    [favoriteSignals],
  );

  const filtered: ScannerRow[] = useMemo(
    () =>
      buildScannerRows({
        signals: baseSignals,
        armed: armedDisplays,
        filter: viewFilter,
        // 즐겨찾기 모드: 자산·타임프레임·진행중·최소 손익비와 무관하게 찜한 시그널을 모두 보여준다.
        favorites: favOnly ? favoriteRows : undefined,
      }),
    [baseSignals, armedDisplays, viewFilter, favOnly, favoriteRows],
  );

  /**
   * 🔗 상관 노출 경고 — 진행 중 시그널 중 같은 방향(롱끼리/숏끼리) 종목 쌍 |r| ≥ 0.70.
   *  · `lib/calc.ts` 피어슨 상관 재사용 · **표시 전용**(주문·차단·자동매매 경로와 무관).
   */
  const corrWarnings = useMemo(
    () =>
      sameSideCorrelationWarnings(
        openSignals
          .filter((s) => s.asset === 'crypto' && s.candles.length >= CORR_MIN_CLOSES)
          .map((s) => ({
            symbol: s.symbol,
            base: s.base,
            side: s.side,
            closes: s.candles.map((c) => c.c),
          })),
      ),
    [openSignals],
  );
  const corrBySymbol = useMemo(() => correlationBySymbol(corrWarnings), [corrWarnings]);

  /** 감시 중인 시그널 — 화면 범위(자산·타임프레임·검색) 안에서 몇 장이 보이는지 */
  const armedShown = filtered.filter((r) => r.armed).length;
  const armedCount = armedDisplays.length;

  const shown = filtered.slice(0, visible);
  /** ⚖️ 화면에 뜬 카드 앞 4개의 OKX 롱숏 편향 — 카드마다 배지로 붙는다(요청은 4종목까지만) */
  const biasSymbols = useMemo(
    () => shown.filter((r) => r.signal.state === 'open').map((r) => r.signal.symbol),
    [shown],
  );
  const biasMap = useSignalBias(biasSymbols, 4, state.tickers);
  const remaining = filtered.length - shown.length;
  const activeQuick = QUICK_FILTERS.find((q) => q.query.toLowerCase() === query.trim().toLowerCase());

  // 시그널이 실린 마켓 수 — 마켓 실측·전수 검증 어느 근거로 채택됐든 신호가 있는 마켓을 센다
  // 분석은 마켓×타임프레임 단위라, 화면의 '마켓 수'는 종목(심볼) 기준으로 센다.
  const isCoin = (a: { asset: string }) => a.asset === 'crypto';
  const qualified = new Set(state.analyses.filter((a) => isCoin(a) && a.signals.length > 0).map((a) => a.symbol)).size;
  const marketCount = new Set(state.analyses.filter(isCoin).map((a) => a.symbol)).size;
  const scanning = state.status === 'scanning';
  const pct = state.progress.total ? Math.round((state.progress.done / state.progress.total) * 100) : 0;
  /** 마지막 스캔 소요 — 캐시만 반영했는지 새로 받았는지 함께 보여준다. */
  const speedLabel = (() => {
    if (state.status === 'error' || !state.elapsedMs) return null;
    // 새로 받는 중에는 진행률을 보여주고, 캐시로 끝난 경우엔 바로 캐시 표시
    if (state.status === 'scanning' && state.candleFetches > 0) return null;
    const sec = state.elapsedMs >= 1000 ? (state.elapsedMs / 1000).toFixed(1) : (state.elapsedMs / 1000).toFixed(2);
    if (!state.candleFetches) return `⚡ 캐시 ${sec}초`;
    return `⚡ ${sec}초 완료`;
  })();

  /* ---------- v1.2.1 낡은 데이터 가드 — 표시 전용(시그널·주문 조건 불변) ---------- */
  const dataAge = dataAgeFromState(state, nowMs, settings.refreshSec);
  const ageLevel = scanning ? 'scanning' : dataAge?.level ?? null;
  const ageLabel = scanning ? `갱신 중 ${pct}%` : dataAge ? dataAgeBadgeLabel(dataAge) : null;
  const lastScanAt = state.finishedAt > 0 ? state.finishedAt : state.tickersAt;
  /** 5분 임계값(경고·위험)을 넘은 데이터 — 카드에 경고 배지를 붙인다. 스캔 중에는 진행 표시 유지 */
  const cardDataAge =
    !scanning && dataAge && isStaleDataLevel(dataAge.level)
      ? { level: dataAge.level, ageMin: dataAge.ageMin }
      : null;

  const leverageFor = (signal: Signal): number =>
    settings.leverageMode === 'auto'
      ? recommendLeverage(signal, account.equity, contractBySymbol.get(signal.symbol)?.maxLever).leverage
      : settings.leverage;
  const avgRoi = filtered.length
    ? filtered.reduce((acc, f) => acc + f.signal.changePct * leverageFor(f.signal), 0) / filtered.length
    : 0;

  return (
    <div className="tab scanner-tab">
      <MarketStrip state={state} onPick={(base) => setQuery(base)} />
      {banner}
      <section className="summary-card">
        <div className="summary-top">
          <div>
            <div className="summary-title">
              진행 중 시그널 <span className="dot-live" /> <b>{openSignals.length}</b>
            </div>
            <div className="summary-sub">
              {EXCHANGES[exchange].marketLine} · {marketCount}개 마켓 · {qualified}개 마켓 신호
            </div>
          </div>
          <div className="scan-actions">
            <span className="source-chip" data-scan-source title="지금 시세를 받고 있는 실제 데이터 출처">
              {marketSourceLabel(state.source)}
            </span>
            {ageLabel && ageLevel && (
              <span
                className={`age-chip ${ageLevel}`}
                data-age-badge={ageLevel}
                data-age-min={dataAge ? dataAge.ageMin : undefined}
                data-scan-finished-at={lastScanAt || undefined}
                title={
                  scanning
                    ? '새 스캔 진행 중 — 끝나면 마지막 갱신 시각이 바뀝니다'
                    : dataAge
                      ? dataAgeTitle(dataAge, settings.refreshSec)
                      : undefined
                }
              >
                {!scanning && lastScanAt > 0 && (
                  <span className="age-when">{fmtTime(lastScanAt)} 갱신</span>
                )}
                <b>{ageLabel}</b>
              </span>
            )}
            <button className={`rescan ${scanning ? 'busy' : ''}`} onClick={onRescan} disabled={scanning}>
              <RefreshIcon size={16} />
              {scanning ? `${pct}%` : '실시간 갱신'}
            </button>
            {speedLabel && (
              <span className="speed-chip" data-scan-speed title={`캔들 ${state.candleFetches}건 새로 받음 · 캐시 ${state.cacheHits}건 재사용 · 실패 ${state.progress.failed}건`}>
                {speedLabel}
              </span>
            )}
          </div>
        </div>

        <div className="counter-row">
          <span className="counter long">롱 {counts.long}</span>
          <span className="counter short">숏 {counts.short}</span>
          <span className="counter">
            {tfLabel('1H')} {counts.h1}
          </span>
          <span className="counter">
            {tfLabel('4H')} {counts.h4}
          </span>
          <span className="counter alt">평균 {fmtPct(avgRoi)}</span>
          {mineKeys.size > 0 && <span className="counter mine">📌 내 진입 {mineKeys.size}</span>}
          {corrWarnings.length > 0 && (
            <span
              className={`counter corr${corrWarnings[0].level === 'strong' ? ' strong' : ''}`}
              data-corr-count={corrWarnings.length}
              title="같은 방향 진행 중 종목 쌍의 수익률 상관 |r| ≥ 0.70 — 표시 전용(주문·차단에 영향 없음)"
            >
              🔗 상관 노출 {corrWarnings.length}
            </span>
          )}
          {armedCount > 0 && (
            <span
              className="counter armed"
              data-armed-count={armedCount}
              title={
                armedNativeCount > armedCount
                  ? `앱 서비스가 보는 감시 ${armedNativeCount}건 · 화면 목록 ${armedCount}건(스캔·재시작으로 목록이 다시 맞춰집니다)`
                  : '자동매매가 지금 감시 중인 시그널 — 손익비·진행중 필터와 무관하게 항상 표시됩니다'
              }
            >
              {ARMED_BADGE} {armedCount}
            </span>
          )}
        </div>

        <div className="search-row">
          <div className="search-box">
            <SearchIcon size={15} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder.replace(/\s*\(.*$/, '')}
              enterKeyHint="search"
            />
            {query && (
              <button
                type="button"
                className="search-clear"
                onClick={() => setQuery('')}
                aria-label="검색어 지우기"
              >
                <CloseIcon size={13} />
              </button>
            )}
          </div>
          {query && (
            <span className="search-count">
              <b>{filtered.length}</b>건
            </span>
          )}
        </div>

        <div className="filter-grid">
          {!hideQuickFilters && (
          <div className="quick-row" role="group" aria-label="주력 코인 퀵 필터">
            {QUICK_FILTERS.map((q) => {
              const active = query.trim().toLowerCase() === q.query.toLowerCase();
              return (
                <button
                  key={q.key}
                  type="button"
                  className={`quick-chip ${q.key} ${active ? 'on' : ''}`}
                  aria-pressed={active}
                  title={active ? `${q.hint} 필터 해제` : `${q.hint} 만 보기`}
                  onClick={() => {
                    if (active) {
                      setQuery('');
                      return;
                    }
                    setFavOnly(false);
                    setAsset(q.asset);
                    // 진행중 시그널이 없어도 해당 종목의 최근 셋업을 바로 볼 수 있게 종료 시그널까지 포함한다.
                    setOnlyOpen(false);
                    setQuery(q.query);
                  }}
                >
                  {q.label}
                </button>
              );
            })}
          </div>
          )}
          <div className="segmented" role="group" aria-label="자산 구분" data-asset-filter>
            {(
              ([
                ['crypto', '코인'],
                ['all', '전체'],
              ] as [AssetFilter, string][])
            ).map(([key, label]) => (
              <button
                key={key}
                className={asset === key ? 'on' : ''}
                data-asset={key}
                onClick={() => setAsset(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="segmented slim" role="group" aria-label="타임프레임">
            {(
              [
                ['all', '전체'],
                ['1H', '1H'],
                ['4H', '4H'],
              ] as [TfFilter, string][]
            ).map(([key, label]) => (
              <button key={key} className={tf === key ? 'on' : ''} onClick={() => setTf(key)}>
                {label}
              </button>
            ))}
          </div>
          <label className="select-pill">
            <span>레버리지</span>
            <select
              value={settings.leverageMode === 'auto' ? 'auto' : String(settings.leverage)}
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'auto') onSettings({ leverageMode: 'auto' });
                else onSettings({ leverageMode: 'manual', leverage: Number(v) });
              }}
            >
              <option value="auto">COTA 추천</option>
              {[5, 10, 20, 50].map((l) => (
                <option key={l} value={l}>
                  {l}x 고정
                </option>
              ))}
            </select>
          </label>
          <label className="select-pill">
            <span>최소 손익비</span>
            <select value={settings.minRR} onChange={(e) => onSettings({ minRR: Number(e.target.value) })}>
              {[1.2, 1.5, 1.8, 2, 2.5].map((r) => (
                <option key={r} value={r}>
                  {r.toFixed(1)}R
                </option>
              ))}
            </select>
          </label>
          <button className={`ghost-toggle ${onlyOpen ? 'on' : ''}`} onClick={() => setOnlyOpen((v) => !v)}>
            {onlyOpen ? '진행중만' : '종료 포함'}
          </button>
          <button
            className={`fav-toggle ${favOnly ? 'on' : ''}`}
            aria-pressed={favOnly}
            aria-label="즐겨찾기한 시그널만 보기"
            onClick={() => setFavOnly((v) => !v)}
          >
            <StarIcon size={14} filled={favOnly} />
            즐겨찾기
            <b>{scanFavorites.length}</b>
          </button>
        </div>

        {scanning && (
          <div className="scan-bar">
            <div className="scan-bar-fill" style={{ width: `${pct}%` }} />
          </div>
        )}
      </section>

      {state.status === 'error' && (
        <div className="notice error">
          {EXCHANGES[exchange].name} 마켓 데이터 호출 실패: {state.error}
          <button onClick={onRescan}>다시 시도</button>
        </div>
      )}

      <div className="list-head">
        {favOnly ? (
          <span>
            ⭐ 즐겨찾기 <b>{filtered.length}</b>건 · 진행 중 {favoriteLiveCount} · 보관{' '}
            {favoriteSignals.length - favoriteLiveCount}
          </span>
        ) : (
          <span>
            필터 적용 <b>{Math.min(visible, filtered.length)}</b> / {filtered.length}건
          </span>
        )}
        <span className="muted">
          {favOnly
            ? `찜한 시그널은 진행중/종료·필터와 무관하게 모두 표시됩니다${
                armedShown > 0 ? ` · ${ARMED_BADGE} ${armedShown}건도 함께 표시` : ''
              }`
            : `최근 승률 ${MIN_WINRATE}% 또는 전수 검증(승률 ${BENCH_GATE.minWinRate}%·기대 ${BENCH_GATE.minExp}R) 채택 · 손익비 ${settings.minRR.toFixed(1)}R 이상 · ${
                settings.leverageMode === 'auto'
                  ? 'COTA 추천 배율(잔고·손절폭 기준)'
                  : `레버리지 ${settings.leverage}x 고정`
              } · 코인 ${counts.crypto}건${
                armedShown > 0
                  ? ` · ${ARMED_BADGE} ${armedShown}건은 손익비·진행중 필터와 무관하게 표시`
                  : armedCount > 0
                    ? ` · 자동매매 감시 ${armedCount}건은 현재 범위(자산·타임프레임·검색) 밖`
                    : ''
              }`}
        </span>
      </div>

      <div className="card-grid">
        {shown.map((row) => (
          <SignalCard
            key={favoriteKey(row.signal)}
            signal={row.signal}
            exchange={exchange}
            leverage={settings.leverage}
            leverageMode={settings.leverageMode}
            account={account}
            onConnectAccount={onConnectAccount}
            riskPct={settings.riskPct}
            contract={contractBySymbol.get(row.signal.symbol) ?? null}
            onOpen={onOpen}
            isFavorite={isFavorite(row.signal)}
            onToggleFavorite={onToggleFavorite}
            isMyTrade={mineKeys.has(signalKey(row.signal))}
            onToggleMyTrade={() => onToggleMyTrade(signalKey(row.signal))}
            stale={row.stale}
            autoArmed={row.armed}
            armedRestored={row.reconstructed}
            dataAge={cardDataAge}
            onQuickOrder={onQuickOrder}
            quickOrderMode={quickOrderMode}
            quickOrderBusy={!!quickOrderSymbol && quickOrderSymbol === row.signal.symbol}
            badges={signalBadges?.(row.signal)}
            bias={biasMap.get(row.signal.symbol) ?? null}
            correlation={row.signal.state === 'open' ? corrBySymbol.get(row.signal.symbol) ?? [] : []}
          />
        ))}

        {scanning &&
          filtered.length === 0 &&
          !favOnly &&
          Array.from({ length: 3 }).map((_, i) => (
            <div className="signal-card skeleton" key={`sk-${i}`}>
              <div className="sk-line w40" />
              <div className="sk-line w70" />
              <div className="sk-chart" />
              <div className="sk-line w100" />
            </div>
          ))}

        {filtered.length === 0 && query && (favOnly || !scanning) && (
          <div className="empty search-empty">
            <div className="empty-title">
              {activeQuick
                ? `${activeQuick.hint} — 지금은 고승률 셋업이 없습니다`
                : favOnly
                  ? `즐겨찾기 안에 '${query.trim()}' 검색 결과가 없습니다`
                  : `'${query.trim()}' 검색 결과가 없습니다`}
            </div>
            <p>
              {activeQuick
                ? `${activeQuick.hint}는 현재 승률 55%·손익비 1.5R 기준을 통과한 전략이 없어 시그널을 만들지 않았습니다. 기준을 잠시 낮춰 최근 셋업을 보거나, 다른 종목으로 돌아가세요.`
                : '심볼 전체(BTCUSDT)나 전략명(EMA, CRT, SuperTrend) 일부로 다시 검색해 보세요. 진행중만 토글을 끄면 종료된 이전 시그널도 검색됩니다.'}
            </p>
            <div className="empty-actions">
              {activeQuick ? (
                <button
                  onClick={() => {
                    setQuery('');
                    setOnlyOpen(true);
                  }}
                  className="primary"
                >
                  퀵 필터 해제
                </button>
              ) : (
                <button onClick={() => setQuery('')} className="primary">
                  검색어 지우기
                </button>
              )}
            </div>
          </div>
        )}

        {filtered.length === 0 && !query && favOnly && (
          <div className="empty favorite-empty">
            <div className="empty-title">⭐ 즐겨찾기한 시그널이 없어요</div>
            <p>카드 우측 상단의 ⭐ 버튼을 눌러 관심 시그널을 추가해 보세요. 즐겨찾기는 이 브라우저에 저장되어 새로고침해도 그대로 남습니다.</p>
            <div className="empty-actions">
              <button onClick={() => setFavOnly(false)} className="primary">
                전체 시그널 보기
              </button>
            </div>
          </div>
        )}

        {!scanning && filtered.length === 0 && !query && !favOnly && (
          <div className="empty">
            <div className="empty-title">조건을 통과한 시그널이 없습니다</div>
            <p>
              현재 {marketCount}개 마켓을 200봉 기준으로 다시 계산했지만, 고승률 기준(승률 {MIN_WINRATE}% ·
              손익비 {settings.minRR.toFixed(1)}R)을 만족하는 진행중 시그널이 없습니다.
            </p>
            <div className="empty-actions">
              <button
                onClick={() => {
                  setAsset('all');
                  setTf('all');
                  onSettings({ minRR: 1.2 });
                  setOnlyOpen(false);
                }}
              >
                기준 완화해서 보기
              </button>
              <button onClick={onRescan} className="primary">
                지금 다시 스캔
              </button>
            </div>
          </div>
        )}
        {remaining > 0 && (
          <button className="more-btn" type="button" onClick={() => setVisible((v) => v + PAGE_SIZE)}>
            <span className="more-label">
              {favOnly ? '즐겨찾기 더보기' : '이전 시그널 더보기'}
            </span>
            <b>+{remaining}건</b>
            <span className="more-sub">표시 {Math.min(visible, filtered.length)} / {filtered.length}</span>
          </button>
        )}
      </div>

      <div className="feed-note">
        {EXCHANGES[exchange].marketLine} 캔들(1H/4H, 200봉) 기반 · 데이터 {marketSourceLabel(state.source)} · 마지막 스캔{' '}
        {state.finishedAt ? new Date(state.finishedAt).toLocaleTimeString('ko-KR', { hour12: false }) : '-'} ·
        자동 갱신 {settings.refreshSec ? `${settings.refreshSec}초` : '꺼짐'} · 즐겨찾기 {scanFavorites.length}개 저장됨
      </div>
    </div>
  );
}
