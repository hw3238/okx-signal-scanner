/**
 * 거래소 마켓 어댑터 — 스캐너·급등 탐색기·레이더가 같은 함수로 마켓 데이터를 부른다.
 *
 *  · OKX: api/okx (USDT 무기한 선물 v5) — 이 앱의 주 데이터 소스
 *  · 비트겟·바이낸스 경로는 옛 코드 호환용으로 남겨 두었다(이 앱에서는 선택지에 없다).
 *
 * 거래소별 시그널·캐시는 서로 섞이지 않는다(scanCache 키에 거래소가 들어간다).
 */
import type { Candle, Contract, TF, Ticker } from '../engine/types';
import type { Exchange, MarketSource } from '../lib/exchange';
import { fetchBinanceCandles, fetchBinanceContracts, fetchBinanceTickers, resetBinanceCache } from './binance';
import { fetchCandles as fetchBitgetCandles, fetchContracts as fetchBitgetContracts, fetchTickers as fetchBitgetTickers } from './bitget';
import { enrichFunding, fetchCandles as fetchOkxCandles, fetchContracts as fetchOkxContracts, fetchTickers as fetchOkxTickers } from './okx';

/**
 * 거래소 전환 — 캐시만 비운다. OKX 는 계약 스펙·펀딩 캐시를 그대로 두어도
 * 10분 이내 값이라 전환 비용이 없다(손절폭·수량 변환의 기준이 흔들리지 않게).
 */
export function resetMarket(): void {
  resetBinanceCache();
}

/** 24h 티커. `symbols` 를 주면 그 종목만(바이낸스) — OKX 는 항상 전체. */
export async function fetchMarketTickers(
  exchange: Exchange,
  symbols?: string[],
): Promise<{ tickers: Ticker[]; source: MarketSource }> {
  if (exchange === 'okx') {
    // 거래대금 상위 100종목의 펀딩비까지 채워 돌려준다 — 시황·시그널 카드가 바로 쓴다.
    const tickers = await fetchOkxTickers();
    return { tickers: await enrichFunding(tickers, 100), source: 'okx-futures' };
  }
  if (exchange === 'bitget') {
    return { tickers: await fetchBitgetTickers(), source: 'bitget-futures' };
  }
  const { tickers, source } = await fetchBinanceTickers(symbols);
  return { tickers, source: source === 'futures' ? 'binance-futures' : 'binance-spot' };
}

/** 계약 목록 — 바이낸스는 티커(거래대금 순위)를 함께 넘겨 스펙 요청 범위를 좁힌다. */
export async function fetchMarketContracts(
  exchange: Exchange,
  tickers: Ticker[],
  source: MarketSource,
): Promise<Contract[]> {
  if (exchange === 'okx') return fetchOkxContracts();
  if (exchange === 'bitget') return fetchBitgetContracts();
  const binance = source === 'binance-futures' ? 'futures' : 'spot';
  return fetchBinanceContracts(tickers, binance);
}

export async function fetchMarketCandles(
  exchange: Exchange,
  symbol: string,
  tf: TF,
  limit = 200,
): Promise<Candle[]> {
  if (exchange === 'okx') return fetchOkxCandles(symbol, tf, limit);
  return exchange === 'bitget' ? fetchBitgetCandles(symbol, tf, limit) : fetchBinanceCandles(symbol, tf, limit);
}
