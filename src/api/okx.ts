/**
 * ⚡ OKX v5 공개 API 어댑터 (COTA OKX 전용)
 *
 *  · OKX USDT-SWAP 만 쓴다. 계약·티커·캔들·펀딩·OI·롱숏·테이커·오더북·체결을 한 곳에서 다룬다.
 *  · **심볼 규칙**: OKX instId 는 `BTC-USDT-SWAP` 이지만 COTA 내부(전략·일지·알림·주문)는
 *    비트겟과 같은 `BTCUSDT` 표기를 그대로 쓴다. 변환은 이 파일의 `toInstId`/`toSymbol` 만 한다.
 *    → 전략 엔진·손절폭·카드·자동매매 코드를 한 줄도 바꾸지 않기 위한 결정.
 *  · 캔들 응답은 **최신 봉이 0번**이라 반드시 시간 오름차순으로 뒤집는다. `limit` 상한 300 이라
 *    300봉이 넘으면 `after`(그 시각보다 과거)로 이어 받아 합친다.
 *  · 계약 스펙(ctVal·lotSz·minSz·tickSz)은 10분 캐시 — 주문 수량·호가 변환의 기준이다.
 *  · 모든 요청은 전역 요청 게이트(`requestGate`)를 지나 OKX 한도(엔드포인트별 2초당 20회)를 지킨다.
 */
import type { Candle, Contract, TF, Ticker } from '../engine/types';
import { isFxSymbol, isOkxEquity, isStockSymbol } from '../engine/universe';
import { okxRubik as nativeRubik } from '../lib/native';
import { requestGate, sleep } from './rateLimiter';

const BASE = 'https://www.okx.com';
const TF_BAR: Record<TF, OkxBar> = { '1H': '1H', '4H': '4H' };

/** OKX 캔들 bar 값 — 대소문자를 구분한다(`5m`, `15m`, `1H`, `4H`). */
export type OkxBar = '1m' | '5m' | '15m' | '1H' | '4H' | '1D';

/** bar 길이(ms) — 부분 봉 거래량을 시간 비율로 보정할 때 쓴다. */
export const BAR_MS: Record<OkxBar, number> = {
  '1m': 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '1H': 3_600_000,
  '4H': 4 * 3_600_000,
  '1D': 24 * 3_600_000,
};

/** OKX v5 응답 봉투 */
interface OkxEnvelope<T> {
  code: string;
  msg: string;
  data: T;
}

/* ------------------------------------------------------------------ *
 * 심볼 변환
 * ------------------------------------------------------------------ */

/** COTA 심볼(`BTCUSDT`) → OKX instId(`BTC-USDT-SWAP`) */
export function toInstId(symbol: string): string {
  const raw = String(symbol || '').trim().toUpperCase();
  if (raw.includes('-')) return raw;
  const base = raw.replace(/USDT$/, '');
  return `${base}-USDT-SWAP`;
}

/** OKX instId(`BTC-USDT-SWAP`) → COTA 심볼(`BTCUSDT`) */
export function toSymbol(instId: string): string {
  const raw = String(instId || '').trim().toUpperCase();
  if (!raw.includes('-')) return raw;
  return `${raw.split('-')[0]}USDT`;
}

/** OKX 기반자산(`BTC`·`1INCH`) — 롱숏·테이커 통계(ccy) 키 */
export function ccyOf(symbol: string): string {
  return String(symbol || '').toUpperCase().replace(/-USDT-SWAP$/, '').replace(/USDT$/, '');
}

/* ------------------------------------------------------------------ *
 * 요청
 * ------------------------------------------------------------------ */

const isRateLimit = (code: string, msg: string): boolean =>
  code === '50011' || code === '50013' || /too many requests|rate limit/i.test(msg || '');

async function getJson<T>(path: string, attempt = 0): Promise<T> {
  await requestGate.acquire();
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { headers: { accept: 'application/json' } });
  } catch (err) {
    requestGate.release();
    if (attempt < 2) {
      await sleep(320 * (attempt + 1));
      return getJson<T>(path, attempt + 1);
    }
    throw err;
  }
  requestGate.release();

  if (res.status === 429) {
    const retryAfter = Number(res.headers.get('retry-after'));
    requestGate.onThrottle(Number.isFinite(retryAfter) ? retryAfter * 1000 : 0);
    if (attempt < 4) {
      await sleep(Math.min(2600, 320 * (attempt + 1)) + Math.random() * 160);
      return getJson<T>(path, attempt + 1);
    }
    throw new Error('요청 한도 초과(429)');
  }
  if (!res.ok) {
    if (attempt < 2 && res.status >= 500) {
      await sleep(300 * (attempt + 1));
      return getJson<T>(path, attempt + 1);
    }
    throw new Error(`HTTP ${res.status}`);
  }

  const body = (await res.json()) as OkxEnvelope<T>;
  if (body.code !== '0') {
    if (isRateLimit(String(body.code), String(body.msg ?? ''))) {
      requestGate.onThrottle();
      if (attempt < 4) {
        await sleep(Math.min(2600, 320 * (attempt + 1)) + Math.random() * 160);
        return getJson<T>(path, attempt + 1);
      }
    }
    throw new Error(body.msg || `code ${body.code}`);
  }
  requestGate.onSuccess();
  return body.data;
}

/** 여러 비동기 작업을 동시 수 제한으로 실행한다(거래소 요청 한도 보호). */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/* ------------------------------------------------------------------ *
 * 계약 스펙 (10분 캐시)
 * ------------------------------------------------------------------ */

export interface OkxSpec {
  instId: string;
  symbol: string;
  ctVal: number;
  lotSz: number;
  minSz: number;
  tickSz: number;
  /** 최대 레버리지 */
  maxLever: number;
  /** 소수 자리수 — tickSz 기준(최대 8) */
  priceDecimals: number;
  /** 10^-priceDecimals 단위의 호가 배수 (Bitget priceEndStep 과 같은 의미) */
  priceStep: number;
  /** 계약 1개의 코인 수량 = ctVal — 수량 변환 기준 */
  ctValRaw: string;
}

interface InstrumentsCache {
  at: number;
  list: OkxSpec[];
  bySymbol: Map<string, OkxSpec>;
  byInstId: Map<string, OkxSpec>;
}

let instrumentsCache: InstrumentsCache | null = null;
const INSTRUMENTS_TTL_MS = 10 * 60_000;

/** tickSz(`0.00010`) → {decimals, step} — step 은 10^-decimals 기준 정수 배수 */
export function tickOf(tickSz: string): { decimals: number; step: number } {
  const text = String(tickSz || '').trim();
  const decimals = text.includes('.') ? text.split('.')[1].replace(/0+$/, '').length : 0;
  const capped = Math.max(0, Math.min(8, decimals));
  const tick = Number(text);
  if (!(tick > 0)) return { decimals: capped, step: 1 };
  const step = Math.round(tick * 10 ** capped);
  return { decimals: capped, step: step > 0 ? step : 1 };
}

/** 수량 소수 자리 — 계약 1개의 코인 수량(ctVal)·lotSz 로 만든 실제 코인 단위 스텝 */
function qtyPlacesOf(lotSz: number, ctVal: number): number {
  const step = lotSz * ctVal;
  if (!(step > 0)) return 0;
  for (let d = 0; d <= 8; d += 1) {
    const scaled = step * 10 ** d;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-9) return d;
  }
  return 8;
}

async function loadInstruments(): Promise<InstrumentsCache> {
  const now = Date.now();
  if (instrumentsCache && now - instrumentsCache.at < INSTRUMENTS_TTL_MS) return instrumentsCache;
  const raw = await getJson<Array<Record<string, string>>>('/api/v5/public/instruments?instType=SWAP');
  const list: OkxSpec[] = [];
  for (const row of raw) {
    const instId = String(row.instId ?? '');
    if (!instId.endsWith('-USDT-SWAP')) continue;
    if (String(row.state ?? 'live') !== 'live') continue;
    const base = instId.split('-')[0];
    /**
     * OKX `instCategory` — 1 = 코인, 3 = 토큰화 주식·지수, 4 = 원자재(금·은·유가스).
     *  · 이름 목록(OKX_EQUITY_BASES)만 보면 AAPL·TSLA 처럼 목록에 없는 종목이 계속 늘어나
     *    코인 화면(히트맵·고래 테이프·시그널)에 주식이 섞인다. 거래소가 주는 분류를 1순위로 쓴다.
     *  · 이 필드가 없는 옛 응답이면 아래 이름 기반 필터가 그대로 막아 준다.
     */
    const instCategory = String(row.instCategory ?? '').trim();
    if (instCategory && instCategory !== '1') continue;
    // 토큰화 주식·지수·원자재 상품은 코인 스캐너 대상이 아니다(계약·티커·OI·펀딩 전부에서 제외).
    if (isOkxEquity(base)) continue;
    if (isFxSymbol(`${base}USDT`) || isStockSymbol(`${base}USDT`)) continue;
    const ctVal = Number(row.ctVal);
    const lotSz = Number(row.lotSz);
    const minSz = Number(row.minSz);
    const tickSz = Number(row.tickSz);
    if (!(ctVal > 0) || !(lotSz > 0) || !(tickSz > 0)) continue;
    const symbol = toSymbol(instId);
    const { decimals, step } = tickOf(String(row.tickSz ?? ''));
    list.push({
      instId,
      symbol,
      ctVal,
      lotSz,
      minSz: minSz > 0 ? minSz : lotSz,
      tickSz,
      maxLever: Number(row.lever) > 0 ? Math.round(Number(row.lever)) : 0,
      priceDecimals: decimals,
      priceStep: step,
      ctValRaw: String(row.ctVal ?? ''),
    });
  }
  const bySymbol = new Map(list.map((s) => [s.symbol, s]));
  const byInstId = new Map(list.map((s) => [s.instId, s]));
  instrumentsCache = { at: now, list, bySymbol, byInstId };
  return instrumentsCache;
}

/** 계약 스펙 — 캐시된 목록에서 찾는다(없으면 null). */
export async function contractSpec(symbol: string): Promise<OkxSpec | null> {
  const cache = await loadInstruments();
  return cache.bySymbol.get(toSymbol(symbol)) ?? null;
}

/* ------------------------------------------------------------------ *
 * 계약 목록
 * ------------------------------------------------------------------ */

export async function fetchContracts(): Promise<Contract[]> {
  const cache = await loadInstruments();
  return cache.list
    .filter((s) => !isFxSymbol(s.symbol))
    .filter((s) => !isStockSymbol(s.symbol))
    .map((s) => {
      const volumePlace = qtyPlacesOf(s.lotSz, s.ctVal);
      const minTradeNum = s.minSz * s.ctVal;
      return {
        symbol: s.symbol,
        base: s.instId.split('-')[0],
        asset: 'crypto' as const,
        isRwa: false,
        decimals: s.priceDecimals,
        priceEndStep: s.priceStep,
        minTradeNum,
        volumePlace,
        // 코인 수량(ctVal 환산) 단위 그대로 쓰므로 배수는 1
        sizeMultiplier: 1,
        minTradeUsdt: undefined,
        maxLever: s.maxLever,
      } satisfies Contract;
    })
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/* ------------------------------------------------------------------ *
 * 펀딩비 (심볼 단위 · 3분 캐시)
 * ------------------------------------------------------------------ */

export interface FundingInfo {
  /** 해당 정산 주기의 펀딩비(%) — 8시간 기준으로 환산하지 않은 원값 */
  rate: number;
  /** 정산 주기(시간) — OKX 는 4·8시간이 섞여 있다 */
  interval: number;
  /** 다음 정산 시각(ms) */
  nextUpdate: number;
  /** 다음 정산까지 남은 ms */
  remaining: number;
}

const fundingCache = new Map<string, { at: number; info: FundingInfo }>();
const FUNDING_TTL_MS = 3 * 60_000;

/**
 * 펀딩 응답 한 행 → FundingInfo.
 *  · OKX 는 **`fundingTime` 이 다음 정산 시각**, `nextFundingTime` 은 그다음 회차다
 *    (2026-12-27 실측 — prevFundingTime ≤ ts ≤ fundingTime ≤ nextFundingTime, USDT 스왑 558/558).
 *    바이낸스·바이비트의 `nextFundingTime` 과 이름 뜻이 달라 그대로 쓰면 카운트다운이 4·8시간 길어진다.
 *    → nextUpdate 는 fundingTime 이 아직 미래면 fundingTime, 이미 지났으면 nextFundingTime 으로 폴백.
 *  · 정산 주기(interval)는 기존 식 `nextFundingTime − fundingTime`(실측 8h 일치), 없으면 직전 간격
 *    `fundingTime − prevFundingTime`, 둘 다 없으면 8시간.
 *  · `rate` 는 OKX 원값(%) 그대로 — 8시간 환산은 호출부가 interval 로 한다.
 */
export function fundingInfoFromRow(row: Record<string, string>, now = Date.now()): FundingInfo | null {
  const raw = Number(row.fundingRate);
  if (!Number.isFinite(raw)) return null;
  const fundingTime = Number(row.fundingTime) || 0;
  const nextFundingTime = Number(row.nextFundingTime) || 0;
  const prevFundingTime = Number(row.prevFundingTime) || 0;
  const gap =
    fundingTime > 0 && nextFundingTime > fundingTime
      ? (nextFundingTime - fundingTime) / 3_600_000
      : fundingTime > prevFundingTime
        ? (fundingTime - prevFundingTime) / 3_600_000
        : 0;
  const interval = gap >= 1 && gap <= 12 ? Math.round(gap * 10) / 10 : 8;
  const nextUpdate = fundingTime > now ? fundingTime : nextFundingTime > 0 ? nextFundingTime : fundingTime;
  return {
    rate: raw * 100,
    interval,
    nextUpdate,
    remaining: nextUpdate > 0 ? Math.max(0, nextUpdate - now) : 0,
  };
}

export async function fetchFundingOne(symbol: string, force = false): Promise<FundingInfo | null> {
  const key = toSymbol(symbol);
  const cached = fundingCache.get(key);
  if (!force && cached && Date.now() - cached.at < FUNDING_TTL_MS) return cached.info;
  try {
    const rows = await getJson<Array<Record<string, string>>>(
      `/api/v5/public/funding-rate?instId=${encodeURIComponent(toInstId(key))}`,
    );
    const row = rows[0];
    if (!row) return cached?.info ?? null;
    const info = fundingInfoFromRow(row);
    if (!info) return cached?.info ?? null;
    fundingCache.set(key, { at: Date.now(), info });
    return info;
  } catch {
    return cached?.info ?? null;
  }
}

/**
 * OKX 전체 펀딩(`instId=ANY`) 1회 응답 — 3분 캐시(실측 847행·416KB·0.17초, CORS 허용).
 *  · 응답에는 USDT 스왑 외에 USD·USD_UM_XPERP 상품과 토큰화 주식·지수·원자재가 섞여 있다
 *    (`instCategory` 필드가 없으므로 이름 기반 `isOkxEquity`·`isFxSymbol`·`isStockSymbol` 로 코인만 남긴다).
 *  · 코인이 한 종목도 없으면 형식 오류로 보고 throw — 호출부가 종목별 호출로 폴백한다.
 */
let fundingAllCache: { at: number; bySymbol: Map<string, FundingInfo> } | null = null;

/** 테스트용 — 펀딩 캐시(개별·전체)를 비운다. 앱 코드에서는 부르지 않는다. */
export function clearFundingCache(): void {
  fundingCache.clear();
  fundingAllCache = null;
}

/**
 * 캐시된 펀딩 정보를 **네트워크 호출 없이** 읽는다(v1.2.1 — 진입 전 확인 요약용).
 *  · 스캔의 `enrichFunding` 이 채운 3분 캐시(개별·전체)만 본다. 없으면 null → 확인창에서 펀딩 줄을 생략한다.
 *  · 주문·차단 로직은 이 함수를 쓰지 않는다(표시 전용).
 */
export function peekFunding(symbol: string): FundingInfo | null {
  const key = toSymbol(symbol);
  const one = fundingCache.get(key);
  if (one) return one.info;
  return fundingAllCache?.bySymbol.get(key) ?? null;
}

async function fetchFundingAll(): Promise<Map<string, FundingInfo>> {
  if (fundingAllCache && Date.now() - fundingAllCache.at < FUNDING_TTL_MS) return fundingAllCache.bySymbol;
  const rows = await getJson<Array<Record<string, string>>>('/api/v5/public/funding-rate?instId=ANY');
  if (!Array.isArray(rows)) throw new Error('펀딩 전체 응답 형식 오류');
  const now = Date.now();
  const bySymbol = new Map<string, FundingInfo>();
  for (const row of rows) {
    const instId = String(row.instId ?? '');
    if (!instId.endsWith('-USDT-SWAP')) continue;
    const base = instId.split('-')[0];
    if (isOkxEquity(base)) continue;
    if (isFxSymbol(`${base}USDT`) || isStockSymbol(`${base}USDT`)) continue;
    const info = fundingInfoFromRow(row, now);
    if (info) bySymbol.set(toSymbol(instId), info);
  }
  if (bySymbol.size === 0) throw new Error('펀딩 전체 응답에 코인 없음');
  fundingAllCache = { at: now, bySymbol };
  return bySymbol;
}

/**
 * 여러 종목 펀딩 한꺼번에.
 *  · ① `instId=ANY` 1회 호출(3분 캐시)에서 **요청한 종목 집합만** 채택한다 — 종목별 최대 100~150회 호출 대체.
 *  · ② ANY 가 실패하거나 응답에 없던 종목은 기존 종목별 `fetchFundingOne`(동시 6 · 3분 캐시)으로 채운다.
 *  · 표·레이더는 유동성 상위만 보므로 대상 수는 기존처럼 `limit`(기본 100)으로 묶는다.
 */
export async function fetchFundingBoard(symbols: string[], limit = 100): Promise<Map<string, FundingInfo>> {
  const targets = [...new Set(symbols.map(toSymbol))].slice(0, limit);
  const map = new Map<string, FundingInfo>();
  if (targets.length === 0) return map;

  let missing: string[] = targets;
  try {
    const all = await fetchFundingAll();
    const at = fundingAllCache?.at ?? Date.now();
    missing = [];
    for (const symbol of targets) {
      const info = all.get(symbol);
      if (info) {
        map.set(symbol, info);
        fundingCache.set(symbol, { at, info });
      } else {
        missing.push(symbol);
      }
    }
  } catch {
    /* ANY 실패 — 아래 종목별 호출로 폴백 */
  }

  if (missing.length > 0) {
    const rows = await mapLimit(missing, 6, async (symbol) => [symbol, await fetchFundingOne(symbol)] as const);
    for (const [symbol, info] of rows) if (info) map.set(symbol, info);
  }
  return map;
}

/* ------------------------------------------------------------------ *
 * 티커 · 미결제약정
 * ------------------------------------------------------------------ */

interface OiCache {
  at: number;
  bySymbol: Map<string, number>;
}
let oiCache: OiCache | null = null;
const OI_TTL_MS = 45_000;

/**
 * 전체 SWAP 미결제약정 — OKX 는 instId 없이 instType 만 주면 전 종목을 한 번에 준다.
 *  · `force` 면 캐시를 건너뛴다(스파이크 레이더의 OI 변화 측정용 — 45초 캐시면 변화가 0으로 보인다).
 */
export async function fetchOpenInterestBoard(force = false): Promise<Map<string, number>> {
  if (!force && oiCache && Date.now() - oiCache.at < OI_TTL_MS) return oiCache.bySymbol;
  const rows = await getJson<Array<Record<string, string>>>('/api/v5/public/open-interest?instType=SWAP');
  const bySymbol = new Map<string, number>();
  for (const row of rows) {
    const instId = String(row.instId ?? '');
    if (!instId.endsWith('-USDT-SWAP')) continue;
    const oiCcy = Number(row.oiCcy);
    const oiUsd = Number(row.oiUsd);
    const value = oiCcy > 0 ? oiCcy : oiUsd > 0 ? oiUsd : 0;
    if (value > 0) bySymbol.set(toSymbol(instId), value);
  }
  oiCache = { at: Date.now(), bySymbol };
  return bySymbol;
}

export async function fetchOpenInterest(symbol: string): Promise<number> {
  const board = await fetchOpenInterestBoard();
  return board.get(toSymbol(symbol)) ?? 0;
}

export async function fetchTickers(): Promise<Ticker[]> {
  const [raw, specs, oi] = await Promise.all([
    getJson<Array<Record<string, string>>>('/api/v5/market/tickers?instType=SWAP'),
    loadInstruments(),
    fetchOpenInterestBoard().catch(() => new Map<string, number>()),
  ]);
  const tickers: Ticker[] = [];
  for (const t of raw) {
    const instId = String(t.instId ?? '');
    if (!instId.endsWith('-USDT-SWAP')) continue;
    const spec = specs.byInstId.get(instId);
    if (!spec) continue;
    const last = Number(t.last);
    if (!(last > 0)) continue;
    const open = Number(t.open24h);
    // volCcy24h = 기초자산 수량 → USDT 환산은 ×last. 없으면 계약 수 × ctVal × last.
    const volCcy = Number(t.volCcy24h);
    const contracts = Number(t.vol24h);
    const quoteVolume =
      volCcy > 0 ? volCcy * last : contracts > 0 ? contracts * spec.ctVal * last : 0;
    tickers.push({
      symbol: spec.symbol,
      last,
      change24h: open > 0 ? ((last - open) / open) * 100 : 0,
      quoteVolume,
      fundingRate: 0,
      high24h: Number(t.high24h) || last,
      low24h: Number(t.low24h) || last,
      openInterestBase: oi.get(spec.symbol),
    });
  }
  return tickers;
}

/**
 * 티커에 펀딩비를 채운다(8시간 환산 %).
 *  · 표·시그널·생존 성적표가 모두 `Ticker.fundingRate` 를 8시간 기준으로 읽는다.
 *  · 거래대금 상위만 채워 호출 수를 묶는다(기본 100종목).
 */
export async function enrichFunding(tickers: Ticker[], limit = 100): Promise<Ticker[]> {
  const ranked = [...tickers].sort((a, b) => b.quoteVolume - a.quoteVolume).slice(0, limit);
  if (ranked.length === 0) return tickers;
  const board = await fetchFundingBoard(ranked.map((t) => t.symbol), limit);
  if (board.size === 0) return tickers;
  return tickers.map((t) => {
    const info = board.get(t.symbol);
    if (!info) return t;
    return { ...t, fundingRate: info.rate * (8 / (info.interval || 8)) };
  });
}

/* ------------------------------------------------------------------ *
 * 캔들
 * ------------------------------------------------------------------ */

const CANDLE_MAX = 300;

/**
 * 캔들 — OKX 는 최신 봉이 0번이므로 뒤집어 오름차순으로 돌려준다.
 *  · limit 이 300을 넘으면 `after`(해당 시각 **이전**)로 과거 봉을 이어 받아 합친다.
 *  · `bar` 는 대소문자를 구분한다(`1H`, `4H`) — 소문자로 보내면 51000 오류.
 */
export async function fetchCandles(symbol: string, tf: TF, limit = 200): Promise<Candle[]> {
  return fetchCandlesBar(symbol, TF_BAR[tf] ?? '1H', limit);
}

/**
 * bar 지정 캔들 — 5m/15m 스파이크 · 1H/4H 백테스트가 같은 페이지네이션·정렬 규칙을 쓴다.
 *  · OKX 는 최신 봉이 0번이고 `after` 는 "그 시각 이전" — 300봉 상한을 넘으면 이어 받는다.
 *  · `closedOnly` 면 마지막 미완성 봉(row[8]='0')을 버린다(전략 탐지·백테스트용).
 */
export async function fetchCandlesBar(
  symbol: string,
  bar: OkxBar,
  limit = 200,
  options: { closedOnly?: boolean } = {},
): Promise<Candle[]> {
  const want = Math.max(20, Math.min(1000, Math.round(limit)));
  const instId = toInstId(symbol);
  const out: Candle[] = [];
  let after: number | null = null;
  for (let page = 0; page < 4 && out.length < want; page += 1) {
    const take = Math.min(CANDLE_MAX, want - out.length);
    const query =
      `/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${bar}&limit=${take}` +
      (after ? `&after=${after}` : '');
    const rows = await getJson<string[][]>(query);
    if (!rows.length) break;
    const parsed = rows
      .filter((row) => !options.closedOnly || row[8] === '1')
      .map((row) => ({
        t: Number(row[0]),
        o: Number(row[1]),
        h: Number(row[2]),
        l: Number(row[3]),
        c: Number(row[4]),
        // 계약 수량(vol)은 종목마다 단위가 달라 거래량 비율 지표가 왜곡된다 → 기초자산 수량(volCcy).
        v: Number(row[6] ?? row[5]),
      }));
    if (!parsed.length) break;
    // 이번 페이지는 최신→과거. 다음 페이지 기준(after)은 이번 페이지의 가장 오래된 봉 시각.
    const oldest = Math.min(...parsed.map((c) => c.t));
    out.push(...parsed);
    after = oldest;
    if (rows.length < take) break;
  }
  // 시간 오름차순 정렬 + 중복 제거(페이지 경계).
  const byTime = new Map<number, Candle>();
  for (const c of out) {
    if (!(c.t > 0) || !(c.c > 0)) continue;
    byTime.set(c.t, c);
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t).slice(-want);
}

/* ------------------------------------------------------------------ *
 * rubik 통계 — 롱/숏 비율 · 테이커 매수/매도 · OI 추이
 * ------------------------------------------------------------------ */

export type StatPeriod = '5m' | '15m' | '1H' | '4H' | '1D';

/**
 * OKX rubik 통계는 **응답에 CORS 헤더가 없다** — 브라우저(fetch)에서는 원칙적으로 읽을 수 없고,
 * 앱(안드로이드 네이티브 브리지)이나 서버에서만 원본을 받을 수 있다.
 *  · 첫 시도가 CORS 로 막히면 `rubikBlocked` 를 세워 이후 호출을 건너뛴다(콘솔 오류·지연 방지).
 *  · 화면은 `estimateCrowdBias` 로 공개 데이터(펀딩·가격·테이커 체결)에서 심리를 **추정**해 대신 보여 준다.
 */
let rubikBlocked = false;
let rubikChecked = false;
/** 네이티브 프록시 사용 가능 여부 — 앱(APK)에서만 true */
let rubikNative = false;

/**
 * rubik 통계 GET — 1) 앱이면 네이티브 프록시, 2) 아니면 직접 fetch(CORS 허용 환경), 3) 실패 시 차단 기억.
 */
async function rubikGet(path: string): Promise<string[][]> {
  if (!rubikBlocked) {
    const viaNative = await nativeRubik(path);
    if (viaNative) {
      rubikNative = true;
      return viaNative as string[][];
    }
    if (!rubikNative) {
      try {
        return await getJson<string[][]>(path);
      } catch (e) {
        if (!rubikChecked) {
          rubikChecked = true;
          rubikBlocked = true;
        }
        throw e;
      }
    }
  }
  throw new Error('rubik-unavailable');
}

export function rubikAvailable(): boolean {
  return !rubikBlocked;
}

export interface RatioPoint {
  /** epoch ms */
  at: number;
  /** 롱/숏 비율 (1.0 = 균형, 2.0 = 롱이 2배) */
  ratio: number;
}

/** 롱/숏 계좌수 비율 — 계정 기준(개인 심리). CORS 차단 시 빈 배열 */
export async function fetchLongShortAccountRatio(ccy: string, period: StatPeriod = '1H', limit = 24): Promise<RatioPoint[]> {
  if (rubikBlocked) return [];
  const rows = await rubikGet(
    `/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${encodeURIComponent(ccy)}&period=${period}`,
  );
  return rows
    .map((row) => ({ at: Number(row[0]), ratio: Number(row[1]) }))
    .filter((p) => Number.isFinite(p.at) && Number.isFinite(p.ratio) && p.ratio > 0)
    .sort((a, b) => a.at - b.at)
    .slice(-limit);
}

/** 롱/숏 포지션 비율 — 포지션 규모 기준(고래 심리). CORS 차단 시 빈 배열 */
export async function fetchLongShortPositionRatio(ccy: string, period: StatPeriod = '1H', limit = 24): Promise<RatioPoint[]> {
  if (rubikBlocked) return [];
  const rows = await rubikGet(
    `/api/v5/rubik/stat/contracts/long-short-position-ratio?ccy=${encodeURIComponent(ccy)}&period=${period}`,
  );
  return rows
    .map((row) => ({ at: Number(row[0]), ratio: Number(row[1]) }))
    .filter((p) => Number.isFinite(p.at) && Number.isFinite(p.ratio) && p.ratio > 0)
    .sort((a, b) => a.at - b.at)
    .slice(-limit);
}

export interface TakerPoint {
  at: number;
  /** 테이커 매도대금(USDT) */
  sell: number;
  /** 테이커 매수대금(USDT) */
  buy: number;
  /** (buy-sell)/(buy+sell) — +면 매수 우위 */
  delta: number;
}

/** 테이커 매수/매도 대금 — 고래·개미의 실제 공격 방향. CORS 차단 시 빈 배열 */
export async function fetchTakerVolume(ccy: string, period: StatPeriod = '1H', limit = 24): Promise<TakerPoint[]> {
  if (rubikBlocked) return [];
  const rows = await rubikGet(
    `/api/v5/rubik/stat/taker-volume?ccy=${encodeURIComponent(ccy)}&instType=CONTRACTS&period=${period}`,
  );
  return rows
    .map((row) => {
      const at = Number(row[0]);
      const sell = Number(row[1]);
      const buy = Number(row[2]);
      const total = sell + buy;
      return { at, sell, buy, delta: total > 0 ? (buy - sell) / total : 0 };
    })
    .filter((p) => Number.isFinite(p.at) && p.buy >= 0)
    .sort((a, b) => a.at - b.at)
    .slice(-limit);
}

export interface OiPoint {
  at: number;
  /** 계약(USDT) 기준 미결제약정 */
  oiUsd: number;
  /** 거래량(USDT) */
  volUsd: number;
}

/** OI·거래량 추이 — 가격은 횡보인데 OI 가 늘면 포지션 축적. CORS 차단 시 빈 배열 */
export async function fetchOiHistory(ccy: string, period: StatPeriod = '1H', limit = 24): Promise<OiPoint[]> {
  if (rubikBlocked) return [];
  const rows = await rubikGet(
    `/api/v5/rubik/stat/contracts/open-interest-volume?ccy=${encodeURIComponent(ccy)}&period=${period}`,
  );
  return rows
    .map((row) => ({ at: Number(row[0]), oiUsd: Number(row[1]), volUsd: Number(row[2]) }))
    .filter((p) => Number.isFinite(p.at) && Number.isFinite(p.oiUsd))
    .sort((a, b) => a.at - b.at)
    .slice(-limit);
}

/* ------------------------------------------------------------------ *
 * 오더북 · 최근 체결
 * ------------------------------------------------------------------ */

export interface BookLevel {
  price: number;
  /** 기초자산 수량(코인) */
  size: number;
  /** USDT 금액 */
  usd: number;
}

export interface OrderBook {
  at: number;
  bids: BookLevel[];
  asks: BookLevel[];
}

/** 오더북 — OKX 계약 수량을 코인 수량으로 환산해 돌려준다. */
export async function fetchOrderBook(symbol: string, depth = 50): Promise<OrderBook> {
  const spec = await contractSpec(symbol);
  const ctVal = spec?.ctVal ?? 1;
  const rows = await getJson<Array<Record<string, string[][] | string>>>(
    `/api/v5/market/books?instId=${encodeURIComponent(toInstId(symbol))}&sz=${Math.max(1, Math.min(400, depth))}`,
  );
  const row = rows[0];
  const parse = (levels: string[][] | undefined): BookLevel[] =>
    (levels ?? []).map(([px, sz]) => {
      const price = Number(px);
      const size = Number(sz) * ctVal;
      return { price, size, usd: price * size };
    });
  const book = row as { bids?: string[][]; asks?: string[][]; ts?: string } | undefined;
  return {
    at: Number(book?.ts) || Date.now(),
    bids: parse(book?.bids),
    asks: parse(book?.asks),
  };
}

export interface OkxTrade {
  id: string;
  symbol: string;
  price: number;
  /** 기초자산 수량(코인) */
  size: number;
  usd: number;
  at: number;
  side: 'buy' | 'sell';
}

/** 최근 체결 — 계약 수량을 코인 수량으로 환산(최대 500건) */
export async function fetchRecentTrades(symbol: string, limit = 100): Promise<OkxTrade[]> {
  const spec = await contractSpec(symbol);
  const ctVal = spec?.ctVal ?? 1;
  const sym = toSymbol(symbol);
  const rows = await getJson<Array<Record<string, string>>>(
    `/api/v5/market/trades?instId=${encodeURIComponent(toInstId(sym))}&limit=${Math.max(1, Math.min(500, limit))}`,
  );
  return rows
    .map((row) => {
      const price = Number(row.px);
      const size = Number(row.sz) * ctVal;
      return {
        id: `okx:${row.tradeId ?? `${sym}:${row.ts}:${row.px}`}`,
        symbol: sym,
        price,
        size,
        usd: price * size,
        at: Number(row.ts),
        side: row.side === 'sell' ? ('sell' as const) : ('buy' as const),
      };
    })
    .filter((t) => t.price > 0 && t.size > 0)
    .sort((a, b) => a.at - b.at);
}

/* ------------------------------------------------------------------ *
 * WebSocket — 실시간 체결·호가·티커
 * ------------------------------------------------------------------ */

export const OKX_WS_PUBLIC = 'wss://ws.okx.com:8443/ws/v5/public';
/** 공식 공개 스트림 두 경로 — 8443 이 막히면 443 으로 재시도한다. */
export const WS_ENDPOINTS = [OKX_WS_PUBLIC, 'wss://ws.okx.com/ws/v5/public'];

export type OkxWsChannel = 'trades' | 'books5' | 'tickers';

export interface OkxWsMessage {
  channel: OkxWsChannel;
  instId: string;
  data: Array<Record<string, unknown>>;
}

export interface OkxWsHandle {
  stop: () => void;
}

/** 구독은 한 연결에 최대 64개 채널 — 초당 1회 subscribe 요청 제한을 지킨다. */
export function subscribeOkx(
  channels: Array<{ channel: OkxWsChannel; instId: string }>,
  onMessage: (msg: OkxWsMessage) => void,
  onStatus?: (state: 'open' | 'closed' | 'error') => void,
): OkxWsHandle {
  let socket: WebSocket | null = null;
  let stopped = false;
  let ping: ReturnType<typeof setInterval> | null = null;
  let retry = 0;

  /** 8443 이 막힌 망(일부 사내·통신사 프록시)을 위해 443 경로도 시도한다. */
  let endpoint = 0;
  const connect = () => {
    if (stopped) return;
    try {
      socket = new WebSocket(WS_ENDPOINTS[endpoint % WS_ENDPOINTS.length]);
    } catch {
      return;
    }
    socket.onopen = () => {
      retry = 0;
      onStatus?.('open');
      socket?.send(JSON.stringify({ op: 'subscribe', args: channels }));
      ping = setInterval(() => {
        try {
          socket?.send('ping');
        } catch {
          /* 닫히는 중 */
        }
      }, 20000);
    };
    socket.onmessage = (event) => {
      let msg: {
        arg?: { channel?: string; instId?: string };
        data?: Array<Record<string, unknown>>;
        event?: string;
      };
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return; // 'pong'
      }
      const channel = msg.arg?.channel;
      if (!channel || !msg.data) return;
      if (channel !== 'trades' && channel !== 'books5' && channel !== 'tickers') return;
      onMessage({ channel, instId: msg.arg?.instId ?? '', data: msg.data });
    };
    socket.onerror = () => onStatus?.('error');
    socket.onclose = () => {
      if (ping) clearInterval(ping);
      ping = null;
      if (stopped) return;
      onStatus?.('closed');
      // 열리지 못한 채 닫혔으면 다음 경로(443)로 한 번 넘어간다.
      if (retry === 0) endpoint += 1;
      retry += 1;
      setTimeout(connect, Math.min(15000, 1000 * 2 ** Math.min(4, retry)));
    };
  };

  connect();
  return {
    stop: () => {
      stopped = true;
      if (ping) clearInterval(ping);
      ping = null;
      try {
        socket?.close();
      } catch {
        /* 이미 닫힘 */
      }
      socket = null;
    },
  };
}


/* ------------------------------------------------------------------ *
 * 브라우저 CORS 우회 대체 지표 — 공개 데이터로 심리를 **추정**
 * ------------------------------------------------------------------ */

/**
 * 최근 체결에서 테이커 매수/매도 델타(-1~1)를 계산한다. (CORS 가 열린 /market/trades 사용)
 *  · 500건 한도라 **단기(수 분) 공격 방향**만 반영한다 — 24시간 통계가 아니다.
 */
export async function takerDeltaFromTrades(symbol: string): Promise<number> {
  const trades = await fetchRecentTrades(symbol, 500);
  let buy = 0;
  let sell = 0;
  for (const t of trades) {
    if (t.side === 'buy') buy += t.usd;
    else sell += t.usd;
  }
  const total = buy + sell;
  return total > 0 ? (buy - sell) / total : 0;
}

/**
 * 롱 비중(%) 추정 — OKX rubik(롱숏 계좌 비율)을 브라우저에서 못 읽을 때 쓰는 대체값.
 *  · 펀딩(양수 = 롱 과열) · 24h 가격 추세 · 테이커 공격 방향을 가중 합산한다.
 *  · 결과는 15~85% 로 제한해 '확정 통계'처럼 보이지 않게 한다.
 *  · 화면에서는 반드시 **추정** 라벨과 함께 표시한다.
 */
export function estimateLongSharePct(input: { funding8h: number; change24h: number; takerDelta: number }): number {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const funding = clamp(input.funding8h / 0.05, -1, 1) * 16;
  const trend = clamp(input.change24h / 8, -1, 1) * 18;
  const taker = clamp(input.takerDelta, -1, 1) * 10;
  return Math.round(clamp(50 + funding + trend + taker, 15, 85));
}
