/**
 * ⚡ OKX 인텔리전스 훅 — 롱숏·펀딩·오더북을 화면에 붙인다.
 *
 *  · 호출 수를 묶기 위해 **화면에 필요한 종목만** · **캐시(2~3분)** · **동시 4~6** 으로 부른다.
 *  · 실패한 종목은 조용히 빠지고, 성공한 종목만 화면에 쓴다(가짜 값 금지).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  estimateLongSharePct,
  fetchFundingBoard,
  fetchFundingOne,
  fetchLongShortAccountRatio,
  fetchLongShortPositionRatio,
  fetchOrderBook,
  fetchTakerVolume,
  fetchOiHistory,
  fetchTickers,
  subscribeOkx,
  takerDeltaFromTrades,
  toInstId,
  contractSpec,
  type FundingInfo,
  type OrderBook,
} from '../api/okx';
import type { Ticker } from '../engine/types';
import {
  summarizeBook,
  summarizeLongShort,
  whaleScore,
  type BookSummary,
  type LongShortSummary,
  type RatioSeriesPoint,
} from '../engine/okxIntel';

/* ------------------------------------------------------------------ *
 * 1) 시그널 카드용 롱/숏 편향 배지
 * ------------------------------------------------------------------ */

export interface BiasBadge {
  longPct: number;
  bias: 'long' | 'short' | 'balanced';
  /** 개미·고래 엇갈림 */
  divergence: boolean;
  note: string;
  /** OKX 원본 통계가 아니라 공개 데이터로 계산한 추정치인가 */
  estimated: boolean;
}

const biasCache = new Map<string, { at: number; badge: BiasBadge }>();
const BIAS_TTL_MS = 3 * 60_000;

/**
 * 종목별 롱숏 편향 — 카드에 배지로 붙는다.
 *  · 한 화면에 카드가 많아도 앞의 `limit`(기본 4) 종목만 부른다(요청 폭주 방지).
 *  · 캐시가 있으면 즉시 그 값을 쓰고 뒤에서 갱신한다.
 */
export function useSignalBias(
  symbols: string[],
  limit = 4,
  tickers: Ticker[] = [],
): Map<string, BiasBadge> {
  const key = symbols.slice(0, limit).join(',');
  const [map, setMap] = useState<Map<string, BiasBadge>>(() => {
    const seed = new Map<string, BiasBadge>();
    for (const s of symbols.slice(0, limit)) {
      const hit = biasCache.get(s);
      if (hit) seed.set(s, hit.badge);
    }
    return seed;
  });
  const busy = useRef(false);

  useEffect(() => {
    const targets = key ? key.split(',') : [];
    if (targets.length === 0) return;
    let alive = true;
    const load = async () => {
      if (busy.current || document.hidden) return;
      busy.current = true;
      try {
        const fresh = new Map<string, BiasBadge>();
        const results = await Promise.all(
          targets.map(async (symbol) => {
            const ccy = symbol.replace(/USDT$/, '');
            const [account, position] = await Promise.all([
              fetchLongShortAccountRatio(ccy, '1H', 24).catch(() => [] as RatioSeriesPoint[]),
              fetchLongShortPositionRatio(ccy, '1H', 24).catch(() => [] as RatioSeriesPoint[]),
            ]);
            if (account.length || position.length) {
              const summary = summarizeLongShort(account, position);
              return [
                symbol,
                {
                  longPct: Math.round(summary.accountLongPct),
                  bias: summary.bias,
                  divergence: summary.divergence,
                  note: summary.note,
                  estimated: false,
                },
              ] as const;
            }
            // 브라우저 CORS 로 rubik 을 못 읽으면 — 펀딩·가격·테이커 체결로 추정한다(화면에 '추정' 표기).
            const ticker = tickers.find((t) => t.symbol === symbol);
            const [funding, takerDelta] = await Promise.all([
              fetchFundingOne(symbol).catch(() => null),
              takerDeltaFromTrades(symbol).catch(() => 0),
            ]);
            const rate8h = funding ? funding.rate * (8 / (funding.interval || 8)) : 0;
            const longPct = estimateLongSharePct({
              funding8h: rate8h,
              change24h: ticker?.change24h ?? 0,
              takerDelta,
            });
            return [
              symbol,
              {
                longPct,
                bias: longPct >= 57 ? 'long' : longPct <= 43 ? 'short' : 'balanced',
                divergence: false,
                note: 'OKX 원본 통계 대신 펀딩·체결·가격으로 계산한 추정치입니다.',
                estimated: true,
              },
            ] as const;
          }),
        );
        for (const row of results) {
          if (!row) continue;
          biasCache.set(row[0], { at: Date.now(), badge: row[1] });
          fresh.set(row[0], row[1]);
        }
        if (alive && fresh.size) {
          setMap((prev) => {
            const next = new Map(prev);
            for (const [k, v] of fresh) next.set(k, v);
            return next;
          });
        }
      } finally {
        busy.current = false;
      }
    };
    // 캐시가 전부 신선하면 네트워크를 아낀다.
    const stale = targets.some((s) => {
      const hit = biasCache.get(s);
      return !hit || Date.now() - hit.at > BIAS_TTL_MS;
    });
    if (stale) void load();
    const timer = setInterval(() => void load(), 90_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [key]);

  return map;
}

/* ------------------------------------------------------------------ *
 * 2) 롱숏 레이더 (메뉴 도구)
 * ------------------------------------------------------------------ */

export interface RadarRow {
  /** OKX 원본 rubik 통계인지, 공개 데이터 기반 추정인지 */
  estimated: boolean;
  symbol: string;
  base: string;
  price: number;
  change24h: number;
  quoteVolume: number;
  funding8h: number;
  fundingInterval: number;
  nextFunding: number;
  oiUsd: number;
  oiChangePct: number | null;
  account: RatioSeriesPoint[];
  position: RatioSeriesPoint[];
  takerDelta: number;
  summary: LongShortSummary;
  score: number;
  scoreLabel: string;
}

/** 레이더 대상 — 거래대금 상위(기본 14종목). 카드 하나가 한 종목이다. */
export function useLongShortRadar(tickers: Ticker[], limit = 14) {
  const [rows, setRows] = useState<RadarRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const busy = useRef(false);

  const targets = useMemo(
    () =>
      [...tickers]
        .filter((t) => t.quoteVolume > 0)
        .sort((a, b) => b.quoteVolume - a.quoteVolume)
        .slice(0, limit),
    [tickers, limit],
  );
  const targetKey = targets.map((t) => t.symbol).join(',');

  const load = useCallback(async () => {
    if (busy.current || targets.length === 0) return;
    busy.current = true;
    setLoading(true);
    setError(null);
    try {
      const funding = await fetchFundingBoard(targets.map((t) => t.symbol), targets.length).catch(
        () => new Map<string, FundingInfo>(),
      );
      const out: RadarRow[] = [];
      for (const t of targets) {
        const ccy = t.symbol.replace(/USDT$/, '');
        const [account, position, taker, oi] = await Promise.all([
          fetchLongShortAccountRatio(ccy, '1H', 24).catch(() => [] as RatioSeriesPoint[]),
          fetchLongShortPositionRatio(ccy, '1H', 24).catch(() => [] as RatioSeriesPoint[]),
          fetchTakerVolume(ccy, '1H', 24).catch(() => []),
          fetchOiHistory(ccy, '1H', 24).catch(() => []),
        ]);
        const info = funding.get(t.symbol);
        const rate8 = info ? info.rate * (8 / (info.interval || 8)) : 0;
        const oiNow = oi.length ? oi[oi.length - 1].oiUsd : 0;
        const oiPrev = oi.length > 1 ? oi[0].oiUsd : 0;
        const oiChangePct = oiPrev > 0 ? ((oiNow - oiPrev) / oiPrev) * 100 : null;
        let takerDelta = taker.length ? taker[taker.length - 1].delta : 0;
        const estimated = !(account.length || position.length);
        let summary: LongShortSummary;
        if (!estimated) {
          summary = summarizeLongShort(account, position);
        } else {
          // CORS 차단 — 펀딩·24h 추세·최근 테이커 체결로 추정한 롱 비중을 쓴다.
          takerDelta = await takerDeltaFromTrades(t.symbol).catch(() => 0);
          const longPct = estimateLongSharePct({ funding8h: rate8, change24h: t.change24h, takerDelta });
          summary = {
            accountLongPct: longPct,
            // 원본 포지션 비율이 없으므로 자금 우위는 모른다(중립 50) — 점수가 이중 계산되지 않게.
            positionLongPct: 50,
            accountChange: 0,
            positionChange: 0,
            bias: longPct >= 57 ? 'long' : longPct <= 43 ? 'short' : 'balanced',
            divergence: false,
            note: 'OKX 원본 롱숏 통계 대신 펀딩·체결·가격으로 계산한 추정치입니다.',
          };
        }
        const { score, label } = whaleScore({
          accountLongPct: summary.accountLongPct,
          positionLongPct: summary.positionLongPct,
          takerDelta,
          priceChangePct: t.change24h,
          oiChangePct,
        });
        out.push({
          estimated,
          symbol: t.symbol,
          base: t.symbol.replace(/USDT$/, ''),
          price: t.last,
          change24h: t.change24h,
          quoteVolume: t.quoteVolume,
          funding8h: rate8,
          fundingInterval: info?.interval ?? 8,
          nextFunding: info?.nextUpdate ?? 0,
          oiUsd: oiNow || (t.openInterestBase ?? 0) * t.last,
          oiChangePct,
          account,
          position,
          takerDelta,
          summary,
          score,
          scoreLabel: label,
        });
      }
      out.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
      setRows(out);
      setAt(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : '롱숏 데이터를 불러오지 못했습니다');
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [targetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void load();
  }, [load]);

  return { rows, loading, error, at, reload: load };
}

/* ------------------------------------------------------------------ *
 * 3) 펀딩 레이더 (메뉴 도구)
 * ------------------------------------------------------------------ */

export interface FundingRow {
  symbol: string;
  base: string;
  price: number;
  change24h: number;
  quoteVolume: number;
  rate: number;
  interval: number;
  rate8h: number;
  apr: number;
  nextUpdate: number;
  history: number[];
}

export function useFundingRadar(tickers: Ticker[], limit = 40) {
  const [rows, setRows] = useState<FundingRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const busy = useRef(false);

  const targets = useMemo(
    () =>
      [...tickers]
        .filter((t) => t.quoteVolume > 1_000_000)
        .sort((a, b) => b.quoteVolume - a.quoteVolume)
        .slice(0, limit),
    [tickers, limit],
  );
  const targetKey = targets.map((t) => t.symbol).join(',');

  const load = useCallback(async () => {
    if (busy.current || targets.length === 0) return;
    busy.current = true;
    setLoading(true);
    setError(null);
    try {
      const board = await fetchFundingBoard(targets.map((t) => t.symbol), targets.length);
      const out: FundingRow[] = [];
      for (const t of targets) {
        const info = board.get(t.symbol);
        if (!info) continue;
        const rate8h = info.rate * (8 / (info.interval || 8));
        out.push({
          symbol: t.symbol,
          base: t.symbol.replace(/USDT$/, ''),
          price: t.last,
          change24h: t.change24h,
          quoteVolume: t.quoteVolume,
          rate: info.rate,
          interval: info.interval,
          rate8h,
          apr: rate8h * 3 * 365,
          nextUpdate: info.nextUpdate,
          history: [],
        });
      }
      out.sort((a, b) => b.rate8h - a.rate8h);
      setRows(out);
      setAt(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : '펀딩 데이터를 불러오지 못했습니다');
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [targetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [load]);

  return { rows, loading, error, at, reload: load };
}

/* ------------------------------------------------------------------ *
 * 4) 오더북 벽 (실시간)
 * ------------------------------------------------------------------ */

export interface OrderBookState {
  symbol: string;
  base: string;
  price: number;
  change24h: number;
  book: OrderBook | null;
  summary: BookSummary | null;
  status: 'idle' | 'loading' | 'ready' | 'live' | 'error';
  error: string | null;
  at: number;
}

const EMPTY_BOOK_SUMMARY: BookSummary = {
  bidUsd: 0,
  askUsd: 0,
  imbalance: 0,
  topWall: null,
  spreadPct: 0,
  mid: 0,
};

export function useOrderBook(symbol: string, tickers: Ticker[], depth = 25) {
  const [state, setState] = useState<OrderBookState>({
    symbol,
    base: symbol.replace(/USDT$/, ''),
    price: tickers.find((t) => t.symbol === symbol)?.last ?? 0,
    change24h: tickers.find((t) => t.symbol === symbol)?.change24h ?? 0,
    book: null,
    summary: null,
    status: 'idle',
    error: null,
    at: 0,
  });
  const tickerRef = useRef(tickers);
  tickerRef.current = tickers;

  useEffect(() => {
    let alive = true;
    let stop: (() => void) | null = null;
    const ticker = tickers.find((t) => t.symbol === symbol);
    setState((prev) => ({
      ...prev,
      symbol,
      base: symbol.replace(/USDT$/, ''),
      price: ticker?.last ?? prev.price,
      change24h: ticker?.change24h ?? 0,
      status: 'loading',
      error: null,
    }));

    const apply = (book: OrderBook, via: 'rest' | 'ws') => {
      if (!alive) return;
      setState((prev) => ({
        ...prev,
        book,
        summary: summarizeBook(book.bids, book.asks, depth),
        status: via === 'ws' ? 'live' : 'ready',
        error: via === 'ws' ? null : prev.error,
        at: Date.now(),
      }));
    };

    // 1) REST 스냅숏 — 화면이 바로 채워진다.
    void fetchOrderBook(symbol, Math.max(50, depth * 2))
      .then((book) => apply(book, 'rest'))
      .catch((e: unknown) => {
        if (!alive) return;
        setState((prev) => ({
          ...prev,
          status: 'error',
          error: e instanceof Error ? e.message : '오더북을 불러오지 못했습니다',
        }));
      });

    // 2) WebSocket books5 — 5호가 스냅숏이 계속 밀려온다(코인 수량은 ctVal 환산).
    let ctVal = 1;
    void contractSpec(symbol)
      .then((spec) => {
        if (!spec || !alive) return;
        ctVal = spec.ctVal;
        const instId = toInstId(symbol);
        const handle = subscribeOkx(
          [{ channel: 'books5', instId }],
          (msg) => {
            if (msg.channel !== 'books5') return;
            const row = msg.data[0] as { bids?: string[][]; asks?: string[][]; ts?: string } | undefined;
            if (!row) return;
            const parse = (levels?: string[][]) =>
              (levels ?? []).map(([px, sz]) => {
                const price = Number(px);
                const size = Number(sz) * ctVal;
                return { price, size, usd: price * size };
              });
            apply({ at: Number(row.ts) || Date.now(), bids: parse(row.bids), asks: parse(row.asks) }, 'ws');
          },
          (status) => {
            if (!alive || status !== 'error') return;
            // REST 스냅숏이 이미 있으면 실시간 오류를 화면에 띄우지 않는다(값은 계속 보여 준다).
            setState((prev) => (prev.book ? prev : { ...prev, status: 'error', error: '실시간 스트림 오류' }));
          },
        );
        stop = handle.stop;
      })
      .catch(() => undefined);

    // 3) 스트림이 막힌 환경(사내망·프록시) — 2초 폴링으로 뎁스를 계속 갱신한다.
    const poll = setInterval(() => {
      if (!alive) return;
      setState((prev) => {
        if (prev.status === 'live') return prev;
        void fetchOrderBook(symbol, Math.max(50, depth * 2))
          .then((book) => apply(book, 'rest'))
          .catch(() => undefined);
        return prev;
      });
    }, 2000);

    return () => {
      alive = false;
      clearInterval(poll);
      stop?.();
    };
  }, [symbol, depth]);

  return state;
}

/* ------------------------------------------------------------------ *
 * 5) 티커 자체 조회 — 메뉴 도구는 스캐너 스냅숏이 없어도 열린다
 * ------------------------------------------------------------------ */

export function useOkxTickers(refreshSec = 60) {
  const [tickers, setTickers] = useState<Ticker[]>([]);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (busy.current) return;
      busy.current = true;
      try {
        const list = await fetchTickers();
        if (alive) {
          setTickers(list);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : '시세를 불러오지 못했습니다');
      } finally {
        busy.current = false;
      }
    };
    void load();
    const timer = refreshSec > 0 ? setInterval(() => void load(), refreshSec * 1000) : null;
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [refreshSec]);

  return { tickers, error };
}

/** 오더북 벽에서 고를 수 있는 종목 — 거래대금 상위 30 + 주력 3종 */
export function useBookSymbols(tickers: Ticker[], limit = 30): Array<{ symbol: string; base: string }> {
  return useMemo(() => {
    const list = [...tickers].sort((a, b) => b.quoteVolume - a.quoteVolume).slice(0, limit);
    const seen = new Set(list.map((t) => t.symbol));
    const extras = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']
      .filter((s) => !seen.has(s))
      .map((symbol) => ({ symbol, base: symbol.replace(/USDT$/, '') }));
    return [...extras, ...list.map((t) => ({ symbol: t.symbol, base: t.symbol.replace(/USDT$/, '') }))];
  }, [tickers, limit]);
}

export { EMPTY_BOOK_SUMMARY };
