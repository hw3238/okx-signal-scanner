/**
 * 🐋 수상한 거래 원천 데이터 (COTA OKX v1.3.0 — 비트겟판 이식) — 차트 밖 4개 소스를 CORS·한도·실패를 견디게 감싼다.
 *
 *  · DexScreener  : token-boosts/top/v1 · latest/dex/search?q=심볼 (access-control-allow-origin: *)
 *  · 빗썸         : public/ticker/ALL_KRW (원화 시세·24h 거래대금, Origin 요청 시 CORS *)
 *  · CoinGecko    : api/v3/search/trending (CORS *)
 *  · OKX 체결     : /api/v5/market/trades (전역 요청 게이트를 지난다 — api/okx fetchRecentTrades 경유)
 *
 * 원칙
 *  1) 한 소스가 죽어도 전체 스캔을 깨지 않는다 — 실패는 `null`/빈 Map 으로 돌려주고 화면은 그 근거를 빼고 보여준다.
 *  2) 응답은 **가짜로 채우지 않는다** — 파싱 실패·빈 응답은 그대로 '없음'이다.
 *  3) 종목별 DexScreener 검색은 비싸다(1종목 = 1요청) → 5분 캐시 + 동시 3개 + 간격 120ms 로만 부른다.
 *  4) 부스트 목록은 심볼을 주지 않는다(토큰 주소만) → 주소로 심볼을 확인한 항목만 심볼 맵에 넣는다(5분 캐시).
 */
import type { DexAggregate, DexBoostInfo, DomesticQuote } from '../engine/suspiciousFlow';

const DEX = 'https://api.dexscreener.com';
const BITHUMB = 'https://api.bithumb.com';

/* ------------------------------------------------------------------ *
 * 공통 요청 (타임아웃 · 1회 재시도 · 실패는 null)
 * ------------------------------------------------------------------ */

async function getJson<T>(url: string, timeoutMs = 9000, attempt = 0): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { accept: 'application/json' }, signal: ctrl.signal });
    if (res.status === 429) {
      if (attempt < 1) {
        await sleep(900);
        return getJson<T>(url, timeoutMs, attempt + 1);
      }
      return null;
    }
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    if (attempt < 1) {
      await sleep(350);
      return getJson<T>(url, timeoutMs, attempt + 1);
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ *
 * DexScreener 검색 게이트 — 동시 3 · 간격 120ms
 * ------------------------------------------------------------------ */

const DEX_GAP_MS = 120;
const DEX_CONCURRENCY = 3;
let dexActive = 0;
let dexNextSlot = 0;

async function dexGate(): Promise<void> {
  if (dexActive >= DEX_CONCURRENCY) {
    while (dexActive >= DEX_CONCURRENCY) await sleep(40);
  }
  dexActive += 1;
  const now = Date.now();
  const slot = Math.max(now, dexNextSlot);
  dexNextSlot = slot + DEX_GAP_MS;
  if (slot > now) await sleep(slot - now);
}

function dexRelease(): void {
  dexActive = Math.max(0, dexActive - 1);
}

/* ------------------------------------------------------------------ *
 * DexScreener — 한 종목 풀 집계
 * ------------------------------------------------------------------ */

interface DexPair {
  chainId?: string;
  url?: string;
  pairAddress?: string;
  baseToken?: { address?: string; symbol?: string; name?: string };
  priceUsd?: string;
  txns?: Record<string, { buys?: number; sells?: number }>;
  volume?: Record<string, number>;
  priceChange?: Record<string, number>;
  liquidity?: { usd?: number; base?: number; quote?: number };
  boosts?: { active?: number };
  fdv?: number;
  marketCap?: number;
}

/** 심볼 → DexScreener 검색어 후보 (비트겟의 1000PEPE·1MBABYDOGE 같은 계약 단위 표기 대응) */
export function dexQueryVariants(base: string): string[] {
  const up = String(base || '').trim().toUpperCase();
  if (!up) return [];
  const out = new Set<string>([up]);
  for (const prefix of ['1000000', '10000', '1000', '1M', '10M', '1B']) {
    if (up.startsWith(prefix) && up.length > prefix.length + 1) out.add(up.slice(prefix.length));
  }
  return [...out];
}

/** 응답 풀 중 이 심볼의 토큰인 것만 — 같은 토큰 주소의 풀은 하나로 합산한다. */
export function aggregateDexPairs(base: string, pairs: DexPair[]): DexAggregate | null {
  const variants = new Set(dexQueryVariants(base));
  const matched = (pairs ?? []).filter((p) => {
    const sym = String(p.baseToken?.symbol ?? '').toUpperCase();
    if (!sym) return false;
    if (variants.has(sym)) return true;
    // 1000XXX 풀과 XXX 풀을 서로 인정한다(계약 단위만 다르고 같은 토큰).
    for (const v of variants) {
      if (sym === `1000${v}` || sym === `10000${v}` || sym === `1000000${v}`) return true;
    }
    return false;
  });
  if (!matched.length) return null;
  const liquidityOf = (p: DexPair) => (Number(p.liquidity?.usd) > 0 ? Number(p.liquidity?.usd) : 0);
  const sorted = [...matched].sort((a, b) => liquidityOf(b) - liquidityOf(a));
  const top = sorted[0];
  const address = String(top.baseToken?.address ?? '').toLowerCase();
  // 대표 풀과 같은 토큰 주소의 풀만 합산(동명이인 토큰의 거래량을 섞지 않는다)
  const same = sorted.filter((p) => String(p.baseToken?.address ?? '').toLowerCase() === address);
  let liquidityUsd = 0;
  let vol5m = 0;
  let vol1h = 0;
  let vol24h = 0;
  let buys5m = 0;
  let sells5m = 0;
  let buys1h = 0;
  let sells1h = 0;
  for (const p of same) {
    liquidityUsd += liquidityOf(p);
    vol5m += Number(p.volume?.m5) || 0;
    vol1h += Number(p.volume?.h1) || 0;
    vol24h += Number(p.volume?.h24) || 0;
    buys5m += Number(p.txns?.m5?.buys) || 0;
    sells5m += Number(p.txns?.m5?.sells) || 0;
    buys1h += Number(p.txns?.h1?.buys) || 0;
    sells1h += Number(p.txns?.h1?.sells) || 0;
  }
  const priceUsd = Number(top.priceUsd);
  if (!(priceUsd > 0) && !(vol24h > 0) && !(liquidityUsd > 0)) return null;
  return {
    chainId: String(top.chainId ?? ''),
    url: String(top.url ?? `https://dexscreener.com/search?q=${encodeURIComponent(base)}`),
    pairs: same.length,
    liquidityUsd,
    vol5m,
    vol1h,
    vol24h,
    buys5m,
    sells5m,
    buys1h,
    sells1h,
    priceChange1h: Number(top.priceChange?.h1) || 0,
    priceUsd: Number.isFinite(priceUsd) ? priceUsd : 0,
  };
}

const dexCache = new Map<string, { at: number; value: DexAggregate | null }>();
const DEX_TTL_MS = 5 * 60_000;

/** 한 종목의 DEX 수급 — 5분 캐시. 실패는 캐시하지 않는다(다음 스캔에서 재시도). */
export async function fetchDexAggregate(base: string): Promise<DexAggregate | null> {
  const key = String(base || '').toUpperCase();
  // DexScreener 검색은 1글자 심볼(OKX 의 `O`·`A` 등)을 400 Bad Request 로 거절한다 — 호출하지 않고 없다로 둔다.
  if (key.length < 2) return null;
  const hit = dexCache.get(key);
  if (hit && Date.now() - hit.at < DEX_TTL_MS) return hit.value;
  const variants = dexQueryVariants(key);
  if (!variants.length) return null;
  await dexGate();
  try {
    const body = await getJson<{ pairs?: DexPair[] }>(`${DEX}/latest/dex/search?q=${encodeURIComponent(variants[0])}`);
    const agg = body?.pairs ? aggregateDexPairs(key, body.pairs) : null;
    // 검색어를 못 찾으면(계약 단위 표기 차이) 숫자 접두사를 뗀 심볼로 한 번 더
    if (!agg && variants[1]) {
      const retry = await getJson<{ pairs?: DexPair[] }>(`${DEX}/latest/dex/search?q=${encodeURIComponent(variants[1])}`);
      const agg2 = retry?.pairs ? aggregateDexPairs(key, retry.pairs) : null;
      if (agg2) {
        dexCache.set(key, { at: Date.now(), value: agg2 });
        return agg2;
      }
    }
    dexCache.set(key, { at: Date.now(), value: agg });
    return agg;
  } finally {
    dexRelease();
  }
}

/* ------------------------------------------------------------------ *
 * DexScreener — 부스트 상위 목록
 * ------------------------------------------------------------------ */

interface DexBoostRow {
  url?: string;
  chainId?: string;
  tokenAddress?: string;
  totalAmount?: number;
  amount?: number;
}

let boostState: { at: number; value: Map<string, DexBoostInfo> } | null = null;
const BOOST_TTL_MS = 5 * 60_000;
/** 부스트 목록 심볼 확인은 앞쪽 항목만(주소 조회 1건 = 1요청) */
const BOOST_LOOKUPS = 16;

/** 부스트 목록 → 심볼 맵. 심볼을 확인하지 못한 항목은 넣지 않는다(추측 금지). */
export async function fetchDexBoosts(): Promise<Map<string, DexBoostInfo>> {
  if (boostState && Date.now() - boostState.at < BOOST_TTL_MS) return boostState.value;
  const rows = await getJson<DexBoostRow[]>(`${DEX}/token-boosts/top/v1`);
  const map = new Map<string, DexBoostInfo>();
  if (!Array.isArray(rows)) {
    boostState = { at: Date.now(), value: map };
    return map;
  }
  const targets = rows.slice(0, BOOST_LOOKUPS).filter((r) => r.tokenAddress);
  await Promise.all(
    targets.map(async (row) => {
      const address = String(row.tokenAddress);
      await dexGate();
      try {
        const body = await getJson<{ pairs?: DexPair[] }>(`${DEX}/latest/dex/tokens/${encodeURIComponent(address)}`, 8000);
        const pair = (body?.pairs ?? []).find((p) => String(p.baseToken?.address ?? '').toLowerCase() === address.toLowerCase());
        const symbol = String(pair?.baseToken?.symbol ?? '').toUpperCase();
        if (!symbol) return;
        const url = String(row.url ?? pair?.url ?? `https://dexscreener.com/search?q=${encodeURIComponent(symbol)}`);
        const info: DexBoostInfo = {
          chainId: String(row.chainId ?? pair?.chainId ?? ''),
          url,
          totalAmount: Number(row.totalAmount) || 0,
          amount1h: Number(row.amount) || 0,
        };
        const prev = map.get(symbol);
        if (!prev || (info.totalAmount || 0) > (prev.totalAmount || 0)) map.set(symbol, info);
      } finally {
        dexRelease();
      }
    }),
  );
  boostState = { at: Date.now(), value: map };
  return map;
}

/* ------------------------------------------------------------------ *
 * 빗썸 — 원화 전 종목
 * ------------------------------------------------------------------ */

interface RawBithumb {
  status?: string;
  data?: Record<string, Record<string, string>> | null;
}

const domesticState: { at: number; value: Map<string, DomesticQuote> } = { at: 0, value: new Map() };
const DOMESTIC_TTL_MS = 90_000;

export async function fetchDomesticQuotes(): Promise<Map<string, DomesticQuote>> {
  if (domesticState.value.size && Date.now() - domesticState.at < DOMESTIC_TTL_MS) return domesticState.value;
  const body = await getJson<RawBithumb>(`${BITHUMB}/public/ticker/ALL_KRW`);
  const map = new Map<string, DomesticQuote>();
  const data = body?.data ?? {};
  for (const [base, row] of Object.entries(data)) {
    if (!row || base === 'date') continue;
    const krw = Number(row.closing_price);
    const open = Number(row.opening_price);
    const volumeKrw24h = Number(row.acc_trade_value_24H) || 0;
    if (!(krw > 0) || !(volumeKrw24h > 0)) continue;
    map.set(base.toUpperCase(), {
      krw,
      volumeKrw24h,
      change24h: open > 0 ? ((krw - open) / open) * 100 : 0,
    });
  }
  if (map.size) {
    domesticState.at = Date.now();
    domesticState.value = map;
  }
  return map.size ? map : domesticState.value;
}

/* ------------------------------------------------------------------ *
 * CoinGecko — 실시간 트렌딩
 * ------------------------------------------------------------------ */

const trendingState: { at: number; value: Map<string, number> } = { at: 0, value: new Map() };
const TRENDING_TTL_MS = 5 * 60_000;

export async function fetchTrendingRanks(): Promise<Map<string, number>> {
  if (trendingState.value.size && Date.now() - trendingState.at < TRENDING_TTL_MS) return trendingState.value;
  const body = await getJson<{ coins?: Array<{ item?: { symbol?: string } }> }>(
    'https://api.coingecko.com/api/v3/search/trending',
  );
  const map = new Map<string, number>();
  (body?.coins ?? []).forEach((row, i) => {
    const symbol = String(row.item?.symbol ?? '').toUpperCase();
    if (symbol) map.set(symbol, i + 1);
  });
  if (map.size) {
    trendingState.at = Date.now();
    trendingState.value = map;
  }
  return map.size ? map : trendingState.value;
}

/* ------------------------------------------------------------------ *
 * 소스 상태 (화면에 '몇 개 소스가 응답했는지' 정직하게 표시)
 * ------------------------------------------------------------------ */

export interface SuspiciousSources {
  dex: boolean;
  boost: boolean;
  domestic: boolean;
  trending: boolean;
  usdKrw: boolean;
  whale: boolean;
}

export const EMPTY_SOURCES: SuspiciousSources = {
  dex: false,
  boost: false,
  domestic: false,
  trending: false,
  usdKrw: false,
  whale: false,
};
