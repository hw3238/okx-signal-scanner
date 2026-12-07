/**
 * ⚡ 급변동 스파이크 레이더 훅 — 거래대금 상위 종목의 5m·15m 캔들 + OI 스냅숏을 60초마다 모은다.
 *
 *  · 요청을 묶기 위해 **거래대금 상위 40종목**(기본)만 본다 — 448종목 전부의 캔들을 1분마다 부르면
 *    거래소 한도에 걸려 다른 화면(스캐너·오더북)까지 느려진다.
 *  · 캔들은 45초 캐시 — 탭을 오가도 같은 요청을 다시 보내지 않는다.
 *  · OI 는 전 종목 스냅숏 1회 호출로 받고, 직전 스냅숏(10초 이상 전)과 비교해 변화율을 낸다.
 *    측정 전에는 null 로 두어 화면이 '측정 중'을 표시한다(0%로 위장하지 않는다).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchCandlesBar, fetchOpenInterestBoard, type OkxBar } from '../api/okx';
import type { Candle, Ticker } from '../engine/types';
import {
  oiChangePct,
  spikeMetrics,
  spikeScore,
  type SpikeDirection,
  type SpikeMetrics,
} from '../engine/spikeRadar';

export interface SpikeRow {
  symbol: string;
  base: string;
  price: number;
  change24h: number;
  quoteVolume: number;
  metrics: SpikeMetrics;
  score: number;
  direction: SpikeDirection;
  label: string;
  momentum: number;
  at: number;
}

interface CandleCacheEntry {
  at: number;
  candles: Candle[];
}
const candleCache = new Map<string, CandleCacheEntry>();
const CANDLE_TTL_MS = 45_000;

async function cachedCandles(symbol: string, bar: OkxBar, limit: number): Promise<Candle[]> {
  const key = `${symbol}:${bar}:${limit}`;
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < CANDLE_TTL_MS) return hit.candles;
  const candles = await fetchCandlesBar(symbol, bar, limit);
  candleCache.set(key, { at: Date.now(), candles });
  return candles;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

interface OiSnapshot {
  at: number;
  bySymbol: Map<string, number>;
}
/** 세션 안의 최근 OI 스냅숏 (최대 6개 · 20분) */
let oiHistory: OiSnapshot[] = [];

export function useSpikeRadar(tickers: Ticker[], limit = 40) {
  const [rows, setRows] = useState<SpikeRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const busy = useRef(false);
  const tickerRef = useRef(tickers);
  tickerRef.current = tickers;

  const targets = useMemo(
    () =>
      [...tickers]
        .filter((t) => t.quoteVolume >= 2_000_000)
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
    setProgress({ done: 0, total: targets.length });
    try {
      const now = Date.now();
      // 1) 전 종목 OI — 캐시를 건너뛰어야 직전 스냅숏과의 차이가 0으로 보이지 않는다.
      const oiNow = await fetchOpenInterestBoard(true).catch(() => new Map<string, number>());
      const previous = [...oiHistory].reverse().find((s) => now - s.at >= 10_000) ?? null;

      let done = 0;
      const out = await mapLimit<(typeof targets)[number], SpikeRow | null>(targets, 5, async (ticker) => {
        try {
          const [c5, c15] = await Promise.all([
            cachedCandles(ticker.symbol, '5m', 24),
            cachedCandles(ticker.symbol, '15m', 16).catch(() => [] as Candle[]),
          ]);
          const oi = oiChangePct(
            previous ? { at: previous.at, oi: previous.bySymbol.get(ticker.symbol) ?? 0 } : null,
            { at: now, oi: oiNow.get(ticker.symbol) ?? 0 },
          );
          const metrics = spikeMetrics(c5, c15, now, oi);
          const score = spikeScore(metrics);
          const row: SpikeRow = {
            symbol: ticker.symbol,
            base: ticker.symbol.replace(/USDT$/, ''),
            price: ticker.last,
            change24h: ticker.change24h,
            quoteVolume: ticker.quoteVolume,
            metrics,
            score: score.score,
            direction: score.direction,
            label: score.label,
            momentum: score.momentum,
            at: now,
          };
          return row;
        } catch {
          return null;
        } finally {
          done += 1;
          setProgress({ done, total: targets.length });
        }
      });

      oiHistory = [...oiHistory.filter((s) => now - s.at < 20 * 60_000), { at: now, bySymbol: oiNow }].slice(-6);

      const list = out.filter((r): r is SpikeRow => !!r).sort((a, b) => b.score - a.score);
      if (list.length) {
        setRows(list);
        setAt(now);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '스파이크 데이터를 불러오지 못했습니다');
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [targetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  return { rows, loading, error, at, progress, reload: load, targets: targets.length };
}
