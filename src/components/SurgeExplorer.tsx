import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ScanState } from '../hooks/useScanner';
import type { AutoTradeApi } from '../hooks/useAutoTrade';
import type { AccountBase } from '../lib/account';
import type { Candle, Ticker } from '../engine/types';
import { mapLimit, fetchUsdKrw } from '../api/publicMarket';
import { fetchMarketCandles } from '../api/market';
import { fetchRecentTrades, type OkxTrade } from '../api/okx';
import {
  EMPTY_SOURCES,
  fetchDexAggregate,
  fetchDexBoosts,
  fetchDomesticQuotes,
  fetchTrendingRanks,
  type SuspiciousSources,
} from '../api/onchainRadar';
import { readCandles, writeCandles } from '../lib/scanCache';
import { recordSurgeOi, surgeOiChangePct } from '../lib/surgeOi';
import { EXCHANGES, type Exchange } from '../lib/exchange';
import {
  applySuspiciousFlow,
  matchSurgeFilter,
  rankSurgePicks,
  scoreSurge,
  surgePlanLines,
  surgeSignal,
  surgeUniverse,
  SURGE_FILTERS,
  SURGE_MAX_SCORE,
  SURGE_THIN_VOLUME,
  type SurgeFilter,
  type SurgePick,
} from '../engine/surge';
import {
  probeCandidates,
  scoreSuspiciousFlow,
  summarizeWhaleFlow,
  type DexBoostInfo,
  type DomesticQuote,
  type ProbeRow,
  type SuspiciousFlow,
} from '../engine/suspiciousFlow';
import { fmtPct, fmtPrice, fmtTime, fmtVolume } from '../lib/format';
import { copyToClipboard } from '../lib/clipboard';
import { okxSwapUrl, binanceTradeUrl } from '../lib/coinLogo';
import { openExternalUrl } from '../lib/native';
import { CoinLogo } from './CoinLogo';
import { ArrowUpRightIcon, CheckIcon, CopyIcon, RefreshIcon } from './Icons';

/** 캔들 캐시 유효시간 — 1H는 10분, 4H는 20분이면 같은 봉을 다시 받지 않는다(스캐너 캐시와 공유). */
const SURGE_TTL = { '1H': 10 * 60_000, '4H': 20 * 60_000 } as Record<'1H' | '4H', number>;
/** 4H 추세까지 확인할 상위 후보 수 — 1H 점수 상위만 추가 요청한다. */
const CONFIRM_TOP = 12;
/** 공개 API 동시 요청 수(요청 게이트가 간격을 조절한다) */
const FETCH_WORKERS = 4;
/** 🐋 수상한 거래를 실제로 조회할 후보 수 — 전 종목 검색은 DexScreener·OKX 한도를 넘는다. */
const PROBE_LIMIT = 48;
/** DexScreener 검색 동시 수(모듈 게이트가 120ms 간격을 건다) */
const PROBE_WORKERS = 4;
const BARS_1H = 200;
const BARS_4H = 60;

interface CandleEntry {
  c1: Candle[];
  c4: Candle[] | null;
  base: string;
  decimals?: number;
  maxLever?: number;
}

interface FlowContext {
  boosts: Map<string, DexBoostInfo>;
  trending: Map<string, number>;
  domestic: Map<string, DomesticQuote>;
  usdKrw: number | null;
}

const REQ_MARK = ['①', '②', '③', '④', '⑤', '⑥'];
const STATE_MARK: Record<string, string> = { pass: '✓', partial: '△', fail: '✕' };

interface Props {
  /** 현재 거래소 — 캔들·유니버스를 이 거래소 마켓으로만 탐색한다 */
  exchange: Exchange;
  state: ScanState;
  account: AccountBase;
  autoTrade: AutoTradeApi;
}

export function SurgeExplorer({ exchange, state, account, autoTrade }: Props) {
  const [picks, setPicks] = useState<SurgePick[]>([]);
  const [filter, setFilter] = useState<SurgeFilter>('all');
  const [loading, setLoading] = useState(false);
  const [phase, setPhase] = useState<'1H' | '4H' | 'whale' | 'done'>('1H');
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [meta, setMeta] = useState<{ scanned: number; failed: number; eligible: number; coinCount: number } | null>(null);
  const [flowMeta, setFlowMeta] = useState<{ probed: number; flagged: number } | null>(null);
  const [sources, setSources] = useState<SuspiciousSources>(EMPTY_SOURCES);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const [ordering, setOrdering] = useState<string | null>(null);
  const running = useRef(false);
  const storeRef = useRef(new Map<string, CandleEntry>());
  const btcRef = useRef<Candle[]>([]);
  /** 심볼 → 🐋 수상한 거래 결과(스캔 1회분) — 재계산·잔고 변경 시에도 같은 근거를 쓴다. */
  const flowRef = useRef(new Map<string, SuspiciousFlow>());

  const universe = useMemo(() => surgeUniverse(state.contracts, state.tickers), [state.contracts, state.tickers]);
  const tickerBySymbol = useMemo(() => new Map(state.tickers.map((t) => [t.symbol, t])), [state.tickers]);

  /**
   * 같은 캔들·같은 설정으로 한 종목을 다시 점수화한다(4H 확인·잔고/스타일 변경 반영).
   * 🐋 수상한 거래는 `applySuspiciousFlow` 로 **맥락·참고 점수만** 붙인다 — 급등 점수·정렬은 바뀌지 않는다.
   */
  const build = useCallback(
    (symbol: string, ticker: Ticker, entry: CandleEntry): SurgePick | null => {
      const pick = scoreSurge({
        symbol,
        base: entry.base,
        candles1h: entry.c1,
        candles4h: entry.c4,
        ticker,
        btc1h: btcRef.current,
        decimals: entry.decimals,
        maxLever: entry.maxLever,
        equity: account.equity,
        // 바이낸스 현물 데이터에는 펀딩비·미결제약정이 없다 — ⑤를 '확인 불가'로 정직하게 둔다.
        fundingAvailable: state.source !== 'binance-spot',
      });
      if (!pick) return null;
      return applySuspiciousFlow(pick, flowRef.current.get(symbol) ?? null);
    },
    [account.equity, state.source],
  );

  const loadCandles = useCallback(async (symbol: string, tf: '1H' | '4H', limit: number, force: boolean) => {
    const cached = force ? null : readCandles(exchange, symbol, tf, SURGE_TTL[tf]);
    if (cached && cached.length >= Math.min(limit, 140)) return cached;
    const rows = await fetchMarketCandles(exchange, symbol, tf, limit);
    // 스캐너와 같은 캐시를 쓴다 — 다음 스캔·재진입에서 재요청이 사라진다.
    writeCandles(exchange, symbol, tf, rows);
    return rows;
  }, [exchange]);

  const scan = useCallback(
    async (force = false) => {
      if (running.current) return;
      const rows = universe.rows;
      if (!rows.length) {
        setError(`${EXCHANGES[exchange].universeLabel} 목록을 아직 받지 못했습니다. 잠시 뒤 다시 시도해 주세요.`);
        return;
      }
      running.current = true;
      setLoading(true);
      setError(null);
      setPhase('1H');
      setProgress({ done: 0, total: rows.length });
      flowRef.current = new Map();
      try {
        /* ---------- 기준선: BTC 1시간봉 (시장 방향 참조용 — 후보에는 절대 올리지 않는다) ---------- */
        try {
          btcRef.current = await loadCandles('BTCUSDT', '1H', BARS_1H, force);
        } catch {
          // BTC 기준선을 못 받아도 탐색은 계속한다 — 캐시에 남은 직전 BTC 봉이 있으면 그걸 쓴다.
          btcRef.current = readCandles(exchange, 'BTCUSDT', '1H', SURGE_TTL['1H']) ?? [];
        }

        /* ---------- 차트 밖 소스(글로벌) — 실패한 소스는 빼고 계속한다 ---------- */
        const [boostRes, trendingRes, domesticRes, fxRes] = await Promise.all([
          fetchDexBoosts().catch(() => new Map<string, DexBoostInfo>()),
          fetchTrendingRanks().catch(() => new Map<string, number>()),
          fetchDomesticQuotes().catch(() => new Map<string, DomesticQuote>()),
          fetchUsdKrw().catch(() => null),
        ]);
        const ctx: FlowContext = {
          boosts: boostRes,
          trending: trendingRes,
          domestic: domesticRes,
          usdKrw: fxRes && Number.isFinite(fxRes.usdKrw) && fxRes.usdKrw > 0 ? fxRes.usdKrw : null,
        };
        setSources({
          dex: false, // 종목별 DEX 조회는 아래에서 채운다
          boost: ctx.boosts.size > 0,
          domestic: ctx.domestic.size > 0,
          trending: ctx.trending.size > 0,
          usdKrw: ctx.usdKrw != null,
          whale: exchange === 'okx',
        });

        /* ---------- 미결제약정 관측 스냅숏(직전 방문 대비 변화) ---------- */
        const oiNow = new Map<string, number>();
        for (const t of state.tickers) {
          const base = t.openInterestBase ?? 0;
          if (base > 0 && t.last > 0) oiNow.set(t.symbol, base * t.last);
        }
        let oiBaseline: Record<string, number> | null = null;
        try {
          const snap = recordSurgeOi(Object.fromEntries(oiNow));
          oiBaseline = snap?.oi ?? null;
        } catch {
          oiBaseline = null;
        }

        storeRef.current = new Map();
        const list: SurgePick[] = [];
        let done = 0;
        let failed = 0;

        /* ---------- 1차: 알트 전 종목 1H 캔들 → 6요건 점수 ---------- */
        await mapLimit(rows, FETCH_WORKERS, async (row) => {
          try {
            const c1 = await loadCandles(row.symbol, '1H', BARS_1H, force);
            const entry: CandleEntry = { c1, c4: null, base: row.base, decimals: row.decimals, maxLever: row.maxLever };
            const pick = build(row.symbol, row.ticker, entry);
            if (pick) {
              storeRef.current.set(row.symbol, entry);
              list.push(pick);
            } else {
              failed += 1;
            }
          } catch {
            failed += 1;
          }
          done += 1;
          setProgress({ done, total: rows.length });
        });

        /* ---------- 2차: 상위 후보만 4H 추세 확인 ---------- */
        setPhase('4H');
        const top = rankSurgePicks(list).slice(0, CONFIRM_TOP);
        await mapLimit(top, 2, async (pick) => {
          const entry = storeRef.current.get(pick.symbol);
          const ticker = tickerBySymbol.get(pick.symbol);
          if (!entry || !ticker) return;
          try {
            entry.c4 = await loadCandles(pick.symbol, '4H', BARS_4H, force);
            const next = build(pick.symbol, ticker, entry);
            if (!next) return;
            const i = list.findIndex((p) => p.symbol === pick.symbol);
            if (i >= 0) list[i] = next;
          } catch {
            /* 4H 실패는 추세 '미확인'으로 두고 1H 점수를 그대로 쓴다 */
          }
        });

        /* ---------- 3차: 🐋 수상한 거래 — 후보만 DEX·고래 체결·국내 수급 결합(점수·정렬 불변) ---------- */
        setPhase('whale');
        const chartBySymbol = new Map(list.map((p) => [p.symbol, p]));
        const domesticHot = new Set<string>();
        if (ctx.usdKrw) {
          for (const row of rows) {
            const q = ctx.domestic.get(String(row.base).toUpperCase());
            if (!q || !(q.krw > 0)) continue;
            const premium = ((q.krw / (row.ticker.last * ctx.usdKrw)) - 1) * 100;
            const globalUsd = row.ticker.quoteVolume * ctx.usdKrw;
            const share = globalUsd > 0 ? q.volumeKrw24h / globalUsd : 0;
            if (premium >= 1.2 || (share >= 0.2 && q.volumeKrw24h >= 500_000_000)) domesticHot.add(String(row.base).toUpperCase());
          }
        }
        const probeRows: ProbeRow[] = rows.map((row) => ({
          symbol: row.symbol,
          base: String(row.base).toUpperCase(),
          change24h: row.ticker.change24h,
          quoteVolume: row.ticker.quoteVolume,
          funding8h: row.ticker.fundingRate,
          oiUsd: oiNow.get(row.symbol) ?? 0,
          high24h: row.ticker.high24h,
          low24h: row.ticker.low24h,
        }));
        const probes = probeCandidates(probeRows, {
          boosted: new Set(ctx.boosts.keys()),
          trending: ctx.trending,
          domesticHot,
          // 화면에 먼저 보이는 카드(차트 상위)부터 수급 근거를 채운다.
          topChart: rankSurgePicks(list).slice(0, CONFIRM_TOP).map((p) => p.symbol),
          limit: PROBE_LIMIT,
        });
        setProgress({ done: 0, total: probes.length });
        let dexOk = 0;
        let probed = 0;
        let step = 0;
        await mapLimit(probes, PROBE_WORKERS, async (symbol) => {
          const row = rows.find((r) => r.symbol === symbol);
          const ticker = tickerBySymbol.get(symbol);
          step += 1;
          const mark = (extra?: number) => {
            if (extra) dexOk += extra;
            setProgress({ done: step, total: probes.length });
          };
          if (!row || !ticker) {
            mark();
            return;
          }
          const base = String(row.base).toUpperCase();
          probed += 1;
          const [dex, whale] = await Promise.all([
            fetchDexAggregate(base).catch(() => null),
            exchange === 'okx'
              ? fetchRecentTrades(symbol, 100)
                  .then((trades: OkxTrade[]) => summarizeWhaleFlow(trades.map((t) => ({ usd: t.usd, side: t.side, at: t.at }))))
                  .catch(() => null)
              : Promise.resolve(null),
          ]);
          const oiUsd = oiNow.get(symbol) ?? 0;
          const oiPct = oiBaseline ? surgeOiChangePct(oiUsd, oiBaseline[symbol]) : null;
          const flow = scoreSuspiciousFlow({
            base,
            symbol,
            price: ticker.last,
            change24h: ticker.change24h,
            quoteVolume: ticker.quoteVolume,
            funding8h: ticker.fundingRate,
            oiUsd,
            oiChangePct: oiPct,
            dex,
            boost: ctx.boosts.get(base) ?? null,
            domestic: ctx.domestic.get(base) ?? null,
            usdKrw: ctx.usdKrw,
            trendingRank: ctx.trending.get(base) ?? null,
            whale,
          });
          if (flow.signals.length) flowRef.current.set(symbol, flow);
          const entry = storeRef.current.get(symbol);
          const chart = chartBySymbol.get(symbol);
          if (!entry) {
            mark(dex ? 1 : 0);
            return;
          }
          const merged = build(symbol, ticker, entry);
          if (merged) {
            if (chart) {
              const i = list.findIndex((p) => p.symbol === symbol);
              if (i >= 0) list[i] = merged;
            } else {
              list.push(merged);
            }
          }
          mark(dex ? 1 : 0);
        });
        setSources((prev) => ({ ...prev, dex: dexOk > 0 }));
        setFlowMeta({ probed, flagged: list.filter((p) => p.hasSuspicious).length });

        setPicks(rankSurgePicks(list));
        setMeta({ scanned: list.length, failed, eligible: universe.eligible, coinCount: universe.coinCount });
        setAt(Date.now());
        setPhase('done');
      } catch (e) {
        setError(e instanceof Error ? e.message : '급등 후보를 탐색하지 못했습니다');
      } finally {
        setLoading(false);
        setProgress((p) => ({ ...p, done: p.total }));
        running.current = false;
      }
    },
    [build, exchange, loadCandles, state.tickers, tickerBySymbol, universe.coinCount, universe.eligible, universe.rows],
  );

  /* 거래소를 바꾸면 이전 거래소의 후보를 비우고 새 마켓만 다시 탐색한다. */
  useEffect(() => {
    setPicks([]);
    setMeta(null);
    setFlowMeta(null);
    setError(null);
    storeRef.current = new Map();
    btcRef.current = [];
    flowRef.current = new Map();
  }, [exchange]);

  useEffect(() => {
    if (universe.rows.length > 0 && picks.length === 0 && !loading) void scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [universe.rows.length, exchange]);

  /* 잔고·매매 스타일이 바뀌면(계좌 연결 직후) 캔들을 다시 받지 않고 레버리지·점수만 갱신한다. */
  useEffect(() => {
    if (!picks.length) return;
    const next = picks.map((p) => {
      const entry = storeRef.current.get(p.symbol);
      const ticker = tickerBySymbol.get(p.symbol);
      if (!entry || !ticker) return p;
      return build(p.symbol, ticker, entry) ?? p;
    });
    setPicks(rankSurgePicks(next));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.equity]);

  const filtered = useMemo(() => picks.filter((p) => matchSurgeFilter(p, filter)), [picks, filter]);
  const primePicks = picks.filter((p) => p.prime);
  const nearPicks = picks.filter((p) => !p.prime).slice(0, 6);
  const top = picks[0];
  const shown = filtered.slice(0, 12);
  const flagged = picks.filter((p) => p.hasSuspicious);

  const copyPlan = async (pick: SurgePick) => {
    const ok = await copyToClipboard(surgePlanLines(pick).text);
    if (!ok) return;
    setCopied(pick.symbol);
    window.setTimeout(() => setCopied((cur) => (cur === pick.symbol ? null : cur)), 1600);
  };

  const order = async (pick: SurgePick) => {
    setOrdering(pick.symbol);
    const contract = state.contracts.find((c) => c.symbol === pick.symbol);
    const res = await autoTrade.quickOrder(surgeSignal(pick, { priceEndStep: contract?.priceEndStep }));
    setOrdering(null);
    if (!res.ok) window.alert(res.message);
  };

  const percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  const sourceChips = [
    { key: 'dex', label: 'DEX', on: sources.dex },
    { key: 'whale', label: '고래 체결', on: sources.whale },
    { key: 'domestic', label: '빗썸', on: sources.domestic },
    { key: 'trending', label: '트렌딩', on: sources.trending },
  ];

  return (
    <div className="tab surge-tab" data-surge-root>
      <section className="summary-card">
        <div className="summary-top">
          <div>
            <div className="summary-title">
              🚀 급등 탐색기
              <span className="tool-badge">바닥 반전 6요건 {SURGE_MAX_SCORE}점</span>
              {top && <span className="tool-badge up">TOP {top.base}</span>}
            </div>
            <div className="summary-sub" data-surge-sub>
              {meta
                ? `${EXCHANGES[exchange].universeLabel} 알트 ${meta.eligible}종 전 종목(대형 메이저 제외) · ${fmtTime(at)} 기준`
                : `${EXCHANGES[exchange].universeLabel} 알트 ${universe.eligible}종 전 종목 · 대형 메이저 ${universe.majorExcluded}종 제외`}
            </div>
          </div>
          <button className={`rescan ${loading ? 'busy' : ''}`} onClick={() => void scan(true)} disabled={loading} data-surge-rescan>
            <RefreshIcon size={15} />
            {loading ? `${percent}%` : '다시 탐색'}
          </button>
        </div>

        {loading && (
          <div className="surge-progress" data-surge-progress>
            <div className="surge-progress-bar">
              <span style={{ width: `${percent}%` }} />
            </div>
            <span className="surge-progress-text">
              {phase === '4H'
                ? '4H 추세 확인 중'
                : phase === 'whale'
                  ? '🐋 수상한 거래(DEX·고래 체결·빗썸) 수집 중'
                  : `1H 캔들·6요건 계산 중(알트 ${progress.total}종)`}{' '}
              · {progress.done}/{progress.total}
            </span>
          </div>
        )}

        <div className="surge-kpis">
          <div className="surge-kpi">
            <span>오늘의 바닥 반전 TOP</span>
            <b data-surge-top>{top ? top.base : '—'}</b>
            <em data-surge-top-score>{top ? `${top.score}점 · ${top.passed}/6 · ${top.plan.rr.toFixed(1)}R` : '탐색 중'}</em>
          </div>
          <div className="surge-kpi">
            <span>🐋 수상한 거래 포착</span>
            <b data-surge-whale-count>{loading && phase !== 'whale' ? '…' : `${flagged.length}개`}</b>
            <em data-surge-whale-note>{flowMeta ? `${flowMeta.probed}종 정밀 조회` : '차트 외 수급'}</em>
          </div>
          <div className="surge-kpi">
            <span>요건 4개 이상 충족</span>
            <b data-surge-prime-count>{primePicks.length}개</b>
            <em>{picks.length ? `탐색 ${picks.length}종목` : '탐색 중'}</em>
          </div>
          <div className="surge-kpi">
            <span>데이터 부족·조회 실패</span>
            <b data-surge-failed>{meta?.failed ?? 0}개</b>
            <em>캔들 140봉 미만 제외</em>
          </div>
        </div>

        <div className="surge-sources" data-surge-sources>
          <span className="surge-sources-label">차트 외 근거</span>
          {sourceChips.map((c) => (
            <i key={c.key} className={c.on ? 'on' : ''} data-source={c.key}>
              {c.on ? '●' : '○'} {c.label}
            </i>
          ))}
        </div>

        <div className="segmented surge-filters">
          {SURGE_FILTERS.map((f) => {
            const count = f.key === 'all' ? picks.length : picks.filter((p) => matchSurgeFilter(p, f.key)).length;
            return (
              <button
                key={f.key}
                className={`${filter === f.key ? 'on' : ''}${f.key === 'suspicious' ? ' whale' : ''}`}
                data-filter={f.key}
                onClick={() => setFilter(f.key)}
              >
                {f.label} <i>{count}</i>
              </button>
            );
          })}
        </div>
      </section>

      {error && <div className="notice error">{error}</div>}

      {!loading && !error && picks.length > 0 && primePicks.length === 0 && (
        <div className="notice" data-surge-honest>
          지금은 바닥 반전 요건 4개 이상을 채운 코인이 없습니다 — 점수가 낮은 후보는 아래 차순위에 그대로 두었습니다.
        </div>
      )}
      {!loading && !error && picks.length === 0 && (
        <div className="notice">
          {universe.rows.length
            ? '탐색을 시작합니다…'
            : `${EXCHANGES[exchange].universeLabel} 목록을 기다리는 중입니다.`}
        </div>
      )}

      {shown.map((pick, idx) => {
        const plan = surgePlanLines(pick);
        return (
          <article className={`surge-card ${pick.prime ? 'prime' : ''}`} key={pick.symbol} data-symbol={pick.symbol} data-score={pick.score}>
            <header className="surge-head">
              <span className="surge-rank">{idx + 1}</span>
              <CoinLogo base={pick.base} asset="crypto" side="long" size={38} />
              <div className="surge-name">
                <b>
                  {pick.base}
                  {pick.hasSuspicious && (
                    <i className="surge-whale-badge" data-whale-badge>
                      🐋 수상한 거래
                    </i>
                  )}
                  <i className="surge-sym">{pick.symbol}</i>
                </b>
                <span>
                  {fmtPrice(pick.price, pick.decimals)} · 24h{' '}
                  <i className={pick.change24h >= 0 ? 'up' : 'down'}>{fmtPct(pick.change24h, 1)}</i> · 거래대금{' '}
                  {fmtVolume(pick.quoteVolume)}
                </span>
              </div>
              <div className="surge-score">
                <b>{pick.score}</b>
                <span>
                  점 · {pick.passed}/6 충족
                </span>
                {pick.suspiciousBonus > 0 && (
                  <em data-ref-score title="🐋 수상한 거래 참고 점수 — 급등 점수·정렬 순위에는 반영하지 않습니다">
                    참고 +{pick.suspiciousBonus} · 정렬 미반영
                  </em>
                )}
              </div>
            </header>

            {pick.chase && (
              <div className="surge-chase" data-chase="1">
                🚫 고점권·추격 주의 — 140봉 상위 {pick.rangePosPct.toFixed(0)}% · 바닥 대비 +{pick.reboundPct.toFixed(1)}%
              </div>
            )}

            <p className="surge-why">{pick.headline}</p>

            {pick.suspiciousSignals.length > 0 && (
              <div className={`surge-whale ${pick.hasSuspicious ? 'on' : ''}`} data-whale-block>
                <div className="surge-whale-head">
                  🐋 수상한 거래 <b data-whale-score>{pick.suspiciousScore}</b>점
                  <span title="참고 점수 — 급등 점수·정렬 순위에는 반영하지 않습니다">
                    {pick.suspiciousSignals.length}개 근거 · 참고 점수 +{pick.suspiciousBonus} (정렬 미반영)
                  </span>
                </div>
                <ul>
                  {pick.suspiciousSignals.map((s) => (
                    <li key={s.id} data-sig={s.id}>
                      <div className="surge-whale-line">
                        <span className="surge-whale-emoji">{s.emoji}</span>
                        <b>{s.label}</b>
                        <em title="근거 점수 — 합이 참고 점수이며 급등 점수·정렬에는 반영하지 않습니다">+{s.points}</em>
                      </div>
                      <p>{s.detail}</p>
                      <div className="surge-whale-foot">
                        {s.url && (
                          <button className="link-btn" onClick={() => void openExternalUrl(s.url as string)} data-sig-link={s.id}>
                            {s.source} <ArrowUpRightIcon size={10} />
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <ul className="surge-reqs">
              {pick.reqs.map((req, i) => (
                <li key={req.key} className={`r-${req.state}`} title={req.detail} data-req={req.key} data-state={req.state}>
                  <i>{REQ_MARK[i]}</i>
                  <b>{req.label}</b>
                  <span>{req.value}</span>
                  <em>{STATE_MARK[req.state]}</em>
                </li>
              ))}
            </ul>

            <details className="surge-basis">
              <summary>6요건 수치 근거 보기</summary>
              <ul>
                {pick.reqs.map((req, i) => (
                  <li key={req.key} className={`r-${req.state}`} data-basis={req.key}>
                    <i>{REQ_MARK[i]}</i>
                    <b>{req.label}</b>
                    <span>{req.detail}</span>
                  </li>
                ))}
              </ul>
            </details>

            <div className="surge-plan">
              <div className="surge-cell">
                <span>진입가</span>
                <b>{fmtPrice(pick.plan.entry, pick.decimals)}</b>
              </div>
              <div className="surge-cell up">
                <span>목표가 {pick.plan.rr.toFixed(1)}R</span>
                <b>{fmtPrice(pick.plan.target, pick.decimals)}</b>
                <em>{fmtPct(pick.plan.rewardPct, 1)}</em>
              </div>
              <div className="surge-cell down">
                <span>손절가</span>
                <b>{fmtPrice(pick.plan.stop, pick.decimals)}</b>
                <em>-{pick.plan.riskPct.toFixed(1)}%</em>
              </div>
              <div className="surge-cell">
                <span>추천 레버리지</span>
                <b>{pick.plan.leverage}x</b>
                <em title={pick.plan.levNote}>안전마진 {pick.plan.safeMax}x</em>
              </div>
            </div>

            <div className="surge-detail-line">
              손익비 <b>{plan.rr}</b> · 손절 기준{' '}
              {pick.plan.stopBasis === 'swing' ? '직전 스윙 저점' : pick.plan.stopBasis === 'atr' ? 'ATR 1.5배' : pick.plan.stopBasis === 'floor' ? '최소 0.6%' : '최대 12%'} · 펀딩{' '}
              <b>{state.source === 'binance-spot' ? '—' : `${pick.fundingRate > 0 ? '+' : ''}${pick.fundingRate.toFixed(3)}%`}</b> · {pick.bars}봉 · {pick.htfChecked ? '4H 확인' : '4H 미확인'}
            </div>

            {pick.warnings.map((w) => (
              <div className="surge-warn" key={w}>
                ⚠️ {w}
              </div>
            ))}

            <div className="surge-actions">
              <button className="ghost-btn small" onClick={() => void copyPlan(pick)} data-copy>
                {copied === pick.symbol ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                {copied === pick.symbol ? '복사됨' : '진입·목표·손절 복사'}
              </button>
              {EXCHANGES[exchange].tradable ? (
                account.connected ? (
                  <button className="surge-order" onClick={() => void order(pick)} disabled={ordering === pick.symbol} data-order>
                    {ordering === pick.symbol ? '주문 중…' : `⚡ ${pick.plan.leverage}x 롱 원클릭`}
                  </button>
                ) : (
                  <span className="surge-order-hint" data-order-hint>
                    계좌를 연결하면 원클릭 주문
                  </span>
                )
              ) : (
                <span className="surge-order-hint" data-order-hint>
                  바이낸스 모드 · 주문은 OKX 계좌 전용
                </span>
              )}
              <button
                className="link-btn"
                onClick={() =>
                  void (exchange === 'okx'
                    ? openExternalUrl(okxSwapUrl(pick.symbol))
                    : openExternalUrl(binanceTradeUrl(pick.symbol)))
                }
                aria-label={`${pick.base} ${EXCHANGES[exchange].koName} 열기`}
              >
                {EXCHANGES[exchange].koName} <ArrowUpRightIcon size={11} />
              </button>
            </div>
          </article>
        );
      })}

      {!loading && filtered.length === 0 && picks.length > 0 && (
        <div className="notice" data-surge-empty-filter>
          「{SURGE_FILTERS.find((f) => f.key === filter)?.label}」 조건을 충족한 코인이 없습니다 — 다른 필터로 보세요.
        </div>
      )}

      {nearPicks.length > 0 && (
        <section className="panel">
          <header className="panel-head">
            <h3>차순위 후보</h3>
            <span className="panel-note">요건 4개 미만 · 참고용</span>
          </header>
          <ul className="surge-near">
            {nearPicks.map((p) => (
              <li key={p.symbol} data-near={p.symbol}>
                <div className="surge-near-main">
                  <b>{p.base}</b>
                  <span>{p.headline}</span>
                </div>
                <div className="surge-near-score">
                  <b>{p.score}</b>
                  <span>
                    {p.passed}/6
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="feed-note">
        {EXCHANGES[exchange].universeLabel} 알트 {universe.eligible}종 전 종목을 1시간봉 {BARS_1H}개(상위 후보는 4시간봉 {BARS_4H}개)와 실시간 티커
        {state.source === 'binance-spot'
          ? '만으로 계산합니다 — 현물 데이터에는 펀딩비·미결제약정이 없어 ⑤ 숏 과밀은 확인 불가(부분 점수)로 둡니다. '
          : '· 펀딩비·미결제약정으로 계산합니다. '}
        BTC·ETH·SOL 같은 대형 메이저 {universe.majorExcluded}종과 스테이블은 탐색에서 빼고, 저시총·밈코인까지 포함합니다(24h 거래대금{' '}
        {fmtVolume(SURGE_THIN_VOLUME)} 미만 {universe.thinCount}종은 '호가 얇음' 경고). 점수 = 차트 6요건(①바닥 22 ②스윕 20 ③RSI 20 ④매집 18 ⑤숏
        10 ⑥손익비 10) = {SURGE_MAX_SCORE}점이며, 이미 급등했거나 고점권인 자리는 총점에서 최대 50%를 깎아 추격을 배제합니다. 🐋 수상한 거래는
        카드 맥락 배지와 참고 점수(0~15)로만 보여주며 급등 점수·정렬에는 반영하지 않습니다. 과거 패턴은 미래를 보장하지 않으며 투자 권유가 아닙니다.
      </div>
    </div>
  );
}
