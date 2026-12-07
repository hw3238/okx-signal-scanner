import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ScanState } from '../hooks/useScanner';
import type { AutoTradeApi } from '../hooks/useAutoTrade';
import type { AccountBase } from '../lib/account';
import type { Candle, Ticker } from '../engine/types';
import { mapLimit } from '../api/publicMarket';
import { fetchMarketCandles } from '../api/market';
import { fetchCandlesBar, fetchFundingBoard } from '../api/okx';
import { readCandles, writeCandles } from '../lib/scanCache';
import { EXCHANGES, type Exchange } from '../lib/exchange';
import {
  matchPeakShortFilter,
  peakShortPlanLines,
  peakShortSignal,
  peakShortUniverse,
  PEAK_SHORT_FILTERS,
  PEAK_SHORT_HIGH_SCORE,
  PEAK_SHORT_MAX_SCORE,
  PEAK_SHORT_SORTS,
  rankPeakShortPicks,
  scorePeakShort,
  type PeakShortPick,
  type PeakShortSort,
} from '../engine/peakShort';
import { fmtPct, fmtPrice, fmtTime, fmtVolume } from '../lib/format';
import { copyToClipboard } from '../lib/clipboard';
import { okxSwapUrl, binanceTradeUrl } from '../lib/coinLogo';
import { openExternalUrl } from '../lib/native';
import { CoinLogo } from './CoinLogo';
import { ArrowUpRightIcon, CheckIcon, CopyIcon, RefreshIcon } from './Icons';

/** 캔들 캐시 유효시간 — 1H는 10분(스캐너 캐시와 공유), 15m는 5분(이 화면 전용 캐시). */
const TTL_1H = 10 * 60_000;
const TTL_15M = 5 * 60_000;
/** 15m 캔들 캐시 — 스캐너 캐시(TF 는 1H/4H)에는 담을 수 없어 화면 안에서만 재사용한다. */
const m15Cache = new Map<string, { at: number; candles: Candle[] }>();
/** 15m 꺾임까지 정밀 확인할 상위 후보 수 — 1H 점수 상위만 추가 요청한다. */
const CONFIRM_TOP = 12;
/** 공개 API 동시 요청 수(요청 게이트가 간격을 조절한다) */
const FETCH_WORKERS = 4;
const BARS_1H = 200;
const BARS_15M = 100;

interface CandleEntry {
  c1: Candle[];
  c15: Candle[] | null;
  base: string;
  decimals?: number;
  maxLever?: number;
  funding8h: number | null;
}

const REQ_MARK = ['①', '②', '③', '④', '⑤', '⑥'];
const STATE_MARK: Record<string, string> = { pass: '✓', partial: '△', fail: '✕' };

interface Props {
  /** 현재 거래소 — 캔들·펀딩을 이 거래소 마켓으로만 조회한다 */
  exchange: Exchange;
  state: ScanState;
  account: AccountBase;
  autoTrade: AutoTradeApi;
  /** 오더북 벽 화면으로 그 종목을 바로 연다 */
  onOpenWalls?: (symbol: string) => void;
}

export function PeakShortRadar({ exchange, state, account, autoTrade, onOpenWalls }: Props) {
  const [picks, setPicks] = useState<PeakShortPick[]>([]);
  const [filter, setFilter] = useState<(typeof PEAK_SHORT_FILTERS)[number]['key']>('all');
  const [sort, setSort] = useState<PeakShortSort>('score');
  const [loading, setLoading] = useState(false);
  const [phase, setPhase] = useState<'1H' | '15m' | 'done'>('1H');
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [meta, setMeta] = useState<{ scanned: number; failed: number; eligible: number; coinCount: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [copied, setCopied] = useState<string | null>(null);
  const [ordering, setOrdering] = useState<string | null>(null);
  const running = useRef(false);
  const storeRef = useRef(new Map<string, CandleEntry>());
  const btcRef = useRef<Candle[]>([]);

  const universe = useMemo(() => peakShortUniverse(state.contracts, state.tickers), [state.contracts, state.tickers]);
  const tickerBySymbol = useMemo(() => new Map(state.tickers.map((t) => [t.symbol, t])), [state.tickers]);

  /** 같은 캔들·같은 설정으로 한 종목을 다시 점수화한다(15m 확인·잔고 변경 반영). */
  const build = useCallback(
    (symbol: string, ticker: Ticker, entry: CandleEntry): PeakShortPick | null =>
      scorePeakShort({
        symbol,
        base: entry.base,
        candles1h: entry.c1,
        candles15m: entry.c15,
        ticker,
        btc1h: btcRef.current,
        funding8h: entry.funding8h,
        decimals: entry.decimals,
        maxLever: entry.maxLever,
        equity: account.equity,
      }),
    [account.equity],
  );

  const loadCandles = useCallback(
    async (symbol: string, limit: number, force: boolean) => {
      const cached = force ? null : readCandles(exchange, symbol, '1H', TTL_1H);
      if (cached && cached.length >= Math.min(limit, 120)) return cached;
      const rows = await fetchMarketCandles(exchange, symbol, '1H', limit);
      // 스캐너와 같은 캐시를 쓴다 — 다음 스캔·재진입에서 재요청이 사라진다.
      writeCandles(exchange, symbol, '1H', rows);
      return rows;
    },
    [exchange],
  );

  /** 15m 캔들 — OKX bar `15m`(이 화면은 OKX 전용). 5분 캐시로 상위 후보만 다시 받는다. */
  const load15m = useCallback(async (symbol: string, limit: number, force: boolean) => {
    const key = `${exchange}|${symbol}`;
    const cached = m15Cache.get(key);
    if (!force && cached && Date.now() - cached.at < TTL_15M) return cached.candles;
    const rows = await fetchCandlesBar(symbol, '15m', limit);
    m15Cache.set(key, { at: Date.now(), candles: rows });
    return rows;
  }, [exchange]);

  /** 고점 숏 탐색 — ① 1H 캔들로 6요건 점수 ② 상위 후보만 15m 꺾임 확인 */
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
      try {
        /* ---------- 기준선: BTC 1시간봉 ---------- */
        try {
          btcRef.current = await loadCandles('BTCUSDT', BARS_1H, force);
        } catch {
          // BTC 기준선을 못 받아도 탐색은 계속한다 — ⑥은 '미확인(부분)'으로 남는다.
          btcRef.current = readCandles(exchange, 'BTCUSDT', '1H', TTL_1H) ?? [];
        }

        /* ---------- 펀딩비: 후보의 8시간 환산 실값(조회 실패는 null) ---------- */
        const funding = new Map<string, number>();
        try {
          const board = await fetchFundingBoard(rows.map((r) => r.symbol), rows.length);
          for (const [symbol, info] of board) {
            if (!info || !Number.isFinite(info.rate)) continue;
            funding.set(symbol, info.rate * (8 / (info.interval || 8)));
          }
        } catch {
          /* 펀딩을 못 받으면 ⑤를 '확인 불가'로 두고 계속한다 — 0% 로 단정하지 않는다 */
        }

        storeRef.current = new Map();
        const list: PeakShortPick[] = [];
        let done = 0;
        let failed = 0;

        /* ---------- 1차: 후보 1H 캔들 → 6요건 점수 ---------- */
        await mapLimit(rows, FETCH_WORKERS, async (row) => {
          try {
            const c1 = await loadCandles(row.symbol, BARS_1H, force);
            const entry: CandleEntry = {
              c1,
              c15: null,
              base: row.base,
              decimals: row.decimals,
              maxLever: row.maxLever,
              funding8h: funding.has(row.symbol) ? (funding.get(row.symbol) as number) : null,
            };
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

        /* ---------- 2차: 상위 후보만 15m 꺾임 정밀 확인 ---------- */
        setPhase('15m');
        const top = rankPeakShortPicks(list).slice(0, CONFIRM_TOP);
        await mapLimit(top, 2, async (pick) => {
          const entry = storeRef.current.get(pick.symbol);
          const ticker = tickerBySymbol.get(pick.symbol);
          if (!entry || !ticker) return;
          try {
            entry.c15 = await load15m(pick.symbol, BARS_15M, force);
            const next = build(pick.symbol, ticker, entry);
            if (!next) return;
            const i = list.findIndex((p) => p.symbol === pick.symbol);
            if (i >= 0) list[i] = next;
          } catch {
            /* 15m 실패는 '미확인'으로 두고 1H 점수를 그대로 쓴다 */
          }
        });

        setPicks(rankPeakShortPicks(list, sort));
        setMeta({ scanned: list.length, failed, eligible: universe.eligible, coinCount: universe.coinCount });
        setAt(Date.now());
        setPhase('done');
      } catch (e) {
        setError(e instanceof Error ? e.message : '고점 숏 후보를 탐색하지 못했습니다');
      } finally {
        setLoading(false);
        setProgress((p) => ({ ...p, done: p.total }));
        running.current = false;
      }
    },
    [build, exchange, load15m, loadCandles, sort, tickerBySymbol, universe.coinCount, universe.eligible, universe.rows],
  );

  /* 거래소를 바꾸면 이전 거래소의 후보를 비우고 새 마켓만 다시 탐색한다. */
  useEffect(() => {
    setPicks([]);
    setMeta(null);
    setError(null);
    storeRef.current = new Map();
    btcRef.current = [];
  }, [exchange]);

  useEffect(() => {
    if (universe.rows.length > 0 && picks.length === 0 && !loading) void scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [universe.rows.length, exchange]);

  /* 잔고·설정이 바뀌면(계좌 연결 직후) 캔들을 다시 받지 않고 레버리지·점수만 갱신한다. */
  useEffect(() => {
    if (!picks.length) return;
    const next = picks.map((p) => {
      const entry = storeRef.current.get(p.symbol);
      const ticker = tickerBySymbol.get(p.symbol);
      if (!entry || !ticker) return p;
      return build(p.symbol, ticker, entry) ?? p;
    });
    setPicks(rankPeakShortPicks(next, sort));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.equity]);

  const view = useMemo(
    () => rankPeakShortPicks(picks.filter((p) => matchPeakShortFilter(p, filter)), sort),
    [picks, filter, sort],
  );
  const primePicks = picks.filter((p) => p.prime);
  const nearPicks = view.filter((p) => !p.prime).slice(0, 6);
  const top = picks[0];
  const shown = view.slice(0, 12);
  const highCount = picks.filter((p) => p.score >= PEAK_SHORT_HIGH_SCORE).length;
  const overflow = universe.eligible > universe.rows.length;

  const copyPlan = async (pick: PeakShortPick) => {
    const ok = await copyToClipboard(peakShortPlanLines(pick).text);
    if (!ok) return;
    setCopied(pick.symbol);
    window.setTimeout(() => setCopied((cur) => (cur === pick.symbol ? null : cur)), 1600);
  };

  const order = async (pick: PeakShortPick) => {
    setOrdering(pick.symbol);
    const contract = state.contracts.find((c) => c.symbol === pick.symbol);
    const res = await autoTrade.quickOrder(peakShortSignal(pick, { priceEndStep: contract?.priceEndStep }));
    setOrdering(null);
    if (!res.ok) window.alert(res.message);
  };

  const percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div className="peak-radar" data-okx-peak>
      <section className="peak-hero">
        <div className="peak-hero-top">
          <div>
            <span className="peak-eyebrow">OKX PEAK SHORT RADAR</span>
            <h2>🪂 고점 숏 탐지기</h2>
            <p>
              24시간 상승 상위 급등 코인의 고점 과열·꺾임을 6요건 {PEAK_SHORT_MAX_SCORE}점으로 채점해 숏 타점과
              TP1·TP2·손절을 계산합니다. 늦은 숏(이미 밀린 자리)은 총점을 깎아 순위에서 밉니다.
            </p>
          </div>
          <div className="peak-hero-metric">
            <b>{top ? top.score : '—'}</b>
            <span>{top ? `${top.base} SHORT` : 'SHORT INDEX'}</span>
          </div>
        </div>

        <div className="peak-kpis">
          <div className="peak-kpi">
            <span>오늘의 고점 숏 TOP</span>
            <b data-peak-top>{top ? top.base : '—'}</b>
            <em data-peak-top-score>{top ? `${top.score}점 · ${top.passed}/6 · ${top.plan.rr1.toFixed(1)}R` : '탐색 중'}</em>
          </div>
          <div className="peak-kpi">
            <span>고득점 {PEAK_SHORT_HIGH_SCORE}+</span>
            <b data-peak-high-count>{highCount}개</b>
            <em>{picks.length ? `탐색 ${picks.length}종목` : '탐색 중'}</em>
          </div>
          <div className="peak-kpi">
            <span>데이터 부족·실패</span>
            <b data-peak-failed>{meta?.failed ?? 0}개</b>
            <em>캔들 120봉 미만 제외</em>
          </div>
        </div>

        {loading && (
          <div className="peak-progress" data-peak-progress>
            <div className="peak-progress-bar">
              <span style={{ width: `${percent}%` }} />
            </div>
            <span className="peak-progress-text">
              {phase === '15m' ? '15m 꺾임 정밀 확인 중' : '1H 캔들·펀딩·6요건 계산 중'} · {progress.done}/{progress.total}
            </span>
          </div>
        )}

        <div className="peak-hero-foot">
          <span data-peak-sub>
            {meta
              ? `${EXCHANGES[exchange].universeLabel} ${meta.coinCount}개 중 24h 상승·거래대금 ${fmtVolume(universe.minVolume)}+ ${meta.eligible}개 · 상위 ${universe.rows.length}개 탐색 · ${fmtTime(at)} 기준`
              : `${EXCHANGES[exchange].universeLabel} ${universe.coinCount}개 · 24h 상승·거래대금 ${fmtVolume(universe.minVolume)}+ ${universe.eligible}개`}
          </span>
          <button className={`peak-refresh ${loading ? 'busy' : ''}`} onClick={() => void scan(true)} disabled={loading} data-peak-rescan>
            <RefreshIcon size={14} />
            {loading ? `${percent}%` : '다시 탐색'}
          </button>
        </div>
      </section>

      <div className="peak-filters">
        {PEAK_SHORT_FILTERS.map((f) => {
          const count = picks.filter((p) => matchPeakShortFilter(p, f.key)).length;
          return (
            <button
              key={f.key}
              className={filter === f.key ? 'on' : ''}
              data-peak-filter={f.key}
              onClick={() => setFilter(f.key)}
            >
              {f.label} <i>{count}</i>
            </button>
          );
        })}
      </div>

      <div className="peak-sorts">
        <span>정렬</span>
        {PEAK_SHORT_SORTS.map((s) => (
          <button
            key={s.key}
            className={sort === s.key ? 'on' : ''}
            data-peak-sort={s.key}
            onClick={() => {
              setSort(s.key);
              setPicks((prev) => rankPeakShortPicks(prev, s.key));
            }}
          >
            {s.label}
          </button>
        ))}
      </div>

      {error && <div className="notice error">{error}</div>}

      {!loading && !error && picks.length > 0 && primePicks.length === 0 && (
        <div className="notice" data-peak-honest>
          지금은 고점 꺾임 요건 4개 이상을 채운 코인이 없습니다 — 점수가 낮은 후보는 아래 차순위에 그대로 두었습니다.
        </div>
      )}
      {!loading && !error && picks.length === 0 && (
        <div className="notice">
          {universe.rows.length ? '탐색을 시작합니다…' : `${EXCHANGES[exchange].universeLabel} 목록을 기다리는 중입니다.`}
        </div>
      )}
      {overflow && (
        <div className="feed-note" data-peak-overflow>
          거래대금 기준을 넘는 상승 코인이 {universe.eligible}개라 상승률 상위 {universe.rows.length}개만 탐색했습니다.
        </div>
      )}

      {shown.map((pick, idx) => {
        const plan = peakShortPlanLines(pick);
        return (
          <article
            className={`peak-card ${pick.prime ? 'prime' : ''} ${pick.late ? 'late' : ''}`}
            key={pick.symbol}
            data-peak-card={pick.symbol}
            data-peak-score={pick.score}
          >
            <header className="peak-head">
              <span className="peak-rank">{idx + 1}</span>
              <CoinLogo base={pick.base} asset="crypto" side="short" size={38} />
              <div className="peak-name">
                <b>
                  {pick.base}
                  <i className="peak-sym">{pick.symbol}</i>
                  {pick.prime && <i className="peak-prime-chip">숏 유망</i>}
                  {pick.late && <i className="peak-late-chip">늦은 숏</i>}
                </b>
                <span>
                  {fmtPrice(pick.price, pick.decimals)} · 24h{' '}
                  <i className={pick.change24h >= 0 ? 'up' : 'down'}>{fmtPct(pick.change24h, 1)}</i> · 거래대금{' '}
                  {fmtVolume(pick.quoteVolume)} · 고점 대비 -{pick.pullbackPct.toFixed(1)}%
                </span>
              </div>
              <div className="peak-score">
                <b>{pick.score}</b>
                <span>점 · {pick.passed}/6</span>
              </div>
            </header>

            {pick.late && (
              <div className="peak-late" data-peak-late="1">
                ⏳ 고점에서 이미 -{pick.pullbackPct.toFixed(1)}% 밀림 — 추격 숏 대신 다른 후보를 보세요
              </div>
            )}

            <p className="peak-why">{pick.headline}</p>

            <ul className="peak-reqs">
              {pick.reqs.map((req, i) => (
                <li key={req.key} className={`r-${req.state}`} title={req.detail} data-peak-req={req.key} data-state={req.state}>
                  <i>{REQ_MARK[i]}</i>
                  <b>{req.label}</b>
                  <span>{req.value}</span>
                  <em>{STATE_MARK[req.state]}</em>
                </li>
              ))}
            </ul>

            <details className="peak-basis">
              <summary>6요건 수치 근거 보기</summary>
              <ul>
                {pick.reqs.map((req, i) => (
                  <li key={req.key} className={`r-${req.state}`} data-peak-basis={req.key}>
                    <i>{REQ_MARK[i]}</i>
                    <b>{req.label}</b>
                    <span>{req.detail}</span>
                  </li>
                ))}
              </ul>
            </details>

            <div className="peak-plan">
              <div className="peak-cell">
                <span>숏 진입</span>
                <b>{fmtPrice(pick.plan.entry, pick.decimals)}</b>
                <em>현재가</em>
              </div>
              <div className="peak-cell short">
                <span>TP1 {pick.plan.rr1.toFixed(1)}R</span>
                <b>{fmtPrice(pick.plan.tp1, pick.decimals)}</b>
                <em>-{pick.plan.tp1Pct.toFixed(1)}%</em>
              </div>
              <div className="peak-cell short deep">
                <span>TP2 {pick.plan.rr2.toFixed(1)}R</span>
                <b>{fmtPrice(pick.plan.tp2, pick.decimals)}</b>
                <em>-{pick.plan.tp2Pct.toFixed(1)}%</em>
              </div>
              <div className="peak-cell risk">
                <span>손절</span>
                <b>{fmtPrice(pick.plan.stop, pick.decimals)}</b>
                <em>+{pick.plan.riskPct.toFixed(1)}%</em>
              </div>
            </div>

            <div className="peak-detail-line">
              손익비 <b>{plan.rr}</b> · 손절 기준{' '}
              {pick.plan.stopBasis === 'peak'
                ? '직전 고점 + ATR'
                : pick.plan.stopBasis === 'cap'
                  ? '상한 10%'
                  : pick.plan.stopBasis === 'floor'
                    ? '최소 0.4%'
                    : 'ATR'}{' '}
              · TP1 기준{' '}
              {pick.plan.tp1Basis === 'ema20'
                ? 'EMA20'
                : pick.plan.tp1Basis === 'fib382'
                  ? '0.382 되돌림'
                  : pick.plan.tp1Basis === 'fib500'
                    ? '0.5 되돌림'
                    : '최소 1.5R'}{' '}
              · 추천 <b>{pick.plan.leverage}x</b> · 펀딩{' '}
              <b>{pick.funding8h == null ? '—' : `${pick.funding8h > 0 ? '+' : ''}${pick.funding8h.toFixed(3)}%`}</b> ·{' '}
              {pick.bars}봉 · {pick.intradayChecked ? '15m 확인' : '15m 미확인'}
            </div>

            {pick.warnings.map((w) => (
              <div className="peak-warn" key={w}>
                ⚠️ {w}
              </div>
            ))}

            <div className="peak-actions">
              <button className="ghost-btn small" onClick={() => void copyPlan(pick)} data-peak-copy>
                {copied === pick.symbol ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                {copied === pick.symbol ? '복사됨' : '숏 타점 복사'}
              </button>
              {account.connected ? (
                <button className="peak-order" onClick={() => void order(pick)} disabled={ordering === pick.symbol} data-peak-order>
                  {ordering === pick.symbol ? '주문 중…' : `⚡ ${pick.plan.leverage}x 숏 원클릭`}
                </button>
              ) : (
                <span className="peak-order-hint" data-peak-order-hint>
                  계좌를 연결하면 숏 원클릭 주문
                </span>
              )}
              {onOpenWalls && (
                <button className="link-btn" onClick={() => onOpenWalls(pick.symbol)} data-peak-walls>
                  오더북 벽
                </button>
              )}
              <button
                className="link-btn"
                onClick={() =>
                  void (exchange === 'okx' ? openExternalUrl(okxSwapUrl(pick.symbol)) : openExternalUrl(binanceTradeUrl(pick.symbol)))
                }
                aria-label={`${pick.base} ${EXCHANGES[exchange].koName} 열기`}
              >
                {EXCHANGES[exchange].koName} <ArrowUpRightIcon size={11} />
              </button>
            </div>
          </article>
        );
      })}

      {!loading && view.length === 0 && picks.length > 0 && (
        <div className="notice" data-peak-empty-filter>
          「{PEAK_SHORT_FILTERS.find((f) => f.key === filter)?.label}」 조건을 충족한 코인이 없습니다 — 다른 필터로 보세요.
        </div>
      )}

      {nearPicks.length > 0 && (
        <section className="panel peak-near-panel">
          <header className="panel-head">
            <h3>차순위 후보</h3>
            <span className="panel-note">숏 유망 미달 · 참고용</span>
          </header>
          <ul className="peak-near">
            {nearPicks.map((p) => (
              <li key={p.symbol} data-peak-near={p.symbol}>
                <div className="peak-near-main">
                  <b>{p.base}</b>
                  <span>{p.headline}</span>
                </div>
                <div className="peak-near-score">
                  <b>{p.score}</b>
                  <span>{p.passed}/6</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="feed-note">
        {EXCHANGES[exchange].universeLabel} 1시간봉 {BARS_1H}개(상위 후보는 15분봉 {BARS_15M}개)와 실시간 티커·OKX 펀딩비로
        계산합니다. 점수는 ①급등 이격 과열 22 ②고점 꺾임·스윕 22 ③모멘텀 과열 18 ④거래량 클라이맥스 18 ⑤펀딩 롱 과열 10
        ⑥단독 급등 회귀 10 = {PEAK_SHORT_MAX_SCORE}점이며, 고점에서 이미 많이 밀린 자리는 총점에서 최대 50%를 깎습니다.
        과거 패턴은 미래를 보장하지 않으며 투자 권유가 아닙니다.
      </div>
    </div>
  );
}
