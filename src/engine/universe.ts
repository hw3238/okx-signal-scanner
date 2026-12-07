import type { Contract, Ticker } from './types';

/** 금·은·원유·지수·FX 같은 RWA 계약 base — 코인 스캐너에서는 제외한다. */
export const FX_BASES = new Set([
  'XAU',
  'XAG',
  'XPT',
  'XPD',
  'PAXG',
  'XAUT',
  'COPPER',
  'CL',
  'BZ',
  'NATGAS',
  'DXY',
  'EURUSD',
  'USDJPY',
  'GBPUSD',
  'USDBRL',
  'NDX100',
  'SP500',
  'JP225',
  'HSI',
  'US100',
  'US500',
  'SPX',
  'NDX',
  'KR200',
  'TMF',
]);

/** 비트겟 RWA 계약이 FX·금·지수 상품인지 */
export function isFxSymbol(symbol: string): boolean {
  const base = symbol.replace(/USDT$/, '').replace(/STOCK$/, '');
  return FX_BASES.has(base);
}

/** 코인 주력 3종목 — 스캔 큐 맨 앞에 고정 */
export const PRIORITY_COINS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'] as const;

/** 주요 코인 — 알림 '주요 코인' 대상·시황 상단에 쓰는 대표 종목 */
export const MAJOR_COINS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'XRPUSDT',
  'BNBUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'AVAXUSDT',
  'LINKUSDT',
  'TONUSDT',
  'TRXUSDT',
  'DOTUSDT',
  'SUIUSDT',
  'APTUSDT',
  'NEARUSDT',
  'LTCUSDT',
  'BCHUSDT',
  'UNIUSDT',
  'ARBUSDT',
  'OPUSDT',
] as const;

/**
 * 구 주식/ETF 선물 워치리스트 — **스캔 대상이 아니다**.
 * v1.6.1에서 COTA는 코인·FX/금 시그널만 다룬다. 거래소 응답에 주식 선물 티커가 섞여 들어와도
 * `isStockSymbol` 로 걸러내는 안전 필터로만 남긴다(시그널·자동매매·알림 어디에도 노출하지 않는다).
 */
export const STOCK_WATCHLIST = [
  'TSLA',
  'NVDA',
  'MSTR',
  'COIN',
  'AAPL',
  'AMD',
  'META',
  'MSFT',
  'GOOGL',
  'AMZN',
  'PLTR',
  'HOOD',
  'SOXL',
  'TQQQ',
  'QQQ',
  'SPY',
  'MU',
  'AVGO',
  'SMCI',
  'NFLX',
  'UBER',
  'IONQ',
  'BABA',
  'SQQQ',
  'SOXS',
  'MARA',
  'QCOM',
  'INTC',
  'ARM',
  'TSM',
  'ORCL',
  'WDC',
  'CRWV',
  'NBIS',
  'OKLO',
  'SOFI',
  'RIOT',
  'CLSK',
  'HUT',
  'CORZ',
  'RDDT',
  'APP',
  'DKNG',
  'SPCX',
];

export const CRYPTO_TOP_N = 36;

/** 알트 전용 유니버스 — 24h 거래대금 하한(USDT). 이보다 얇으면 원클릭 주문·슬리피지가 위험하다. */
export const ALT_MIN_QUOTE_VOLUME = 1_000_000;
/** 알트 전용 유니버스 — 거래대금 상위 몇 개까지 스캔할지 */
export const ALT_TOP_N = 50;

/** 스테이블·법정화폐 페어 베이스 — 가격이 붙박이라 시그널이 성립하지 않는다(알트 유니버스에서 제외). */
export const STABLE_BASES = new Set([
  'USDC',
  'USDE',
  'USD1',
  'FDUSD',
  'TUSD',
  'DAI',
  'PYUSD',
  'USDP',
  'USDD',
  'EUR',
  'TRY',
  'BRL',
]);

/** 1차 우선 스캔 대상 시장 수 — 즐겨찾기 + 주력 3종 + 거래대금 상위 */
export const PRIORITY_MARKET_COUNT = 25;

/**
 * OKX 에는 토큰화 주식·지수 무기한 선물이 함께 상장돼 있다(SKHYNIX · AAPL · US500 …).
 * COTA OKX 는 **코인 전용**이므로 계약 목록 단계에서 이들을 뺀다 —
 * 스캐너·알트 유니버스·시황·고래 테이프·자동매매 어디에도 들어오지 않는다.
 */
export const OKX_EQUITY_BASES = new Set([
  // 한국·아시아 주식
  'SKHYNIX', 'SAMSUNG', 'LGELECTRONICS', 'HYUNDAI', 'HANMI', 'NAVER', 'KAKAO', 'KUAISHOU',
  'TENCENT', 'MEITUAN', 'XIAOMI', 'BYD', 'POPMART', 'SHEIN', 'MURATA', 'KIOXIA', 'SOFTBANK',
  'WUXIBIO', 'ZHONGJI', 'ZHIPU', 'UNITREE', 'MINIMAX', 'ANTHROPIC', 'OPENAI',
  // 미국 주식
  'AAPL', 'MSFT', 'NVDA', 'META', 'AMZN', 'GOOGL', 'TSLA', 'NFLX', 'AMD', 'INTC', 'COIN',
  'MSTR', 'PLTR', 'BABA', 'TSM', 'ORCL', 'QCOM', 'AVGO', 'MU', 'SMCI', 'UBER', 'ARM', 'RDDT',
  'APP', 'DKNG', 'HOOD', 'RIOT', 'MARA', 'CLSK', 'SOFI', 'LCID', 'RIVN', 'NIO', 'PDD', 'JD',
  'BIDU', 'DIS', 'BA', 'CAT', 'XOM', 'CVX', 'WMT', 'COST', 'PFE', 'MRNA', 'LLY', 'UNH', 'SBUX',
  'MCD', 'NKE', 'JPM', 'GS', 'V', 'MA', 'KO', 'PEP',
]);

/** OKX 주식·지수 상품인지 — 레버리지 ETF(CSOP·2L/2S·3L/3S) 패턴까지 함께 거른다. */
export function isOkxEquity(base: string): boolean {
  const name = String(base || '').toUpperCase();
  if (!name) return false;
  if (OKX_EQUITY_BASES.has(name)) return true;
  if (name.startsWith('CSOP')) return true;
  if (/(2L|2S|3L|3S|5L|5S)$/.test(name)) return true;
  return false;
}

export function isStockSymbol(symbol: string): boolean {
  const base = symbol.replace(/USDT$/, '');
  if (base.endsWith('STOCK')) return true;
  return STOCK_WATCHLIST.includes(base);
}

export function displayBase(symbol: string, base: string): string {
  return (base || symbol.replace(/USDT$/, '')).replace(/STOCK$/, '');
}

/** 코인 주력 3종목 + 거래대금 상위 코인.
 *  주력 코인(비트·이더·솔)은 거래대금·목록 순서와 무관하게 항상 맨 앞에 둔다.
 *  주식 선물은 스캔 대상에서 빠졌다 — 계약 목록 단계(`api/bitget.fetchContracts`)에서 제외된다. */
export function pickUniverse(contracts: Contract[], tickers: Ticker[]): Contract[] {
  const bySymbol = new Map(contracts.map((c) => [c.symbol, c]));
  const vol = new Map(tickers.map((t) => [t.symbol, t.quoteVolume]));
  const picked: Contract[] = [];
  const seen = new Set<string>();
  const add = (c: Contract | undefined) => {
    if (!c || seen.has(c.symbol)) return;
    seen.add(c.symbol);
    picked.push(c);
  };

  // 1) 비트·이더·솔 최우선
  for (const symbol of PRIORITY_COINS) add(bySymbol.get(symbol));

  // 2) 거래대금 상위 코인
  const cryptos = contracts
    .filter((c) => c.asset === 'crypto' && !seen.has(c.symbol))
    .sort((a, b) => (vol.get(b.symbol) ?? 0) - (vol.get(a.symbol) ?? 0))
    .slice(0, CRYPTO_TOP_N);

  return [...picked, ...cryptos];
}

/**
 * 🪙 알트 전용 유니버스 (v1.6.8) — 메인 스캐너(`pickUniverse`)와 **완전히 분리**한다.
 *
 *  · 주요 코인 20종(`MAJOR_COINS`)과 주력 3종(`PRIORITY_COINS`)은 뺀다 — 이미 메인 스캐너가 본다.
 *  · 주식 선물·FX/RWA 는 물론 스테이블 페어도 제외한다.
 *  · 24h 거래대금 $1M 이상만 통과시키고, 거래대금 상위 `limit`(기본 50)개를 고른다.
 *    $1M 을 넘는 종목이 limit 보다 적으면 통과한 전부를 반환한다.
 *
 * 이 목록은 알트 화면·원클릭 주문에만 쓰인다. 자동매매·알림은 메인 `pickUniverse` 결과만 본다
 * (저시총 알트가 백그라운드에서 저절로 체결되는 일을 막기 위해서다).
 */
export function pickAltUniverse(contracts: Contract[], tickers: Ticker[], limit = ALT_TOP_N): Contract[] {
  const vol = new Map(tickers.map((t) => [t.symbol, t.quoteVolume]));
  const majors = new Set<string>([...MAJOR_COINS, ...PRIORITY_COINS]);
  const picked: Contract[] = [];
  const seen = new Set<string>();
  for (const c of contracts) {
    if (seen.has(c.symbol)) continue;
    if (c.asset !== 'crypto') continue;
    if (isStockSymbol(c.symbol) || isFxSymbol(c.symbol)) continue;
    if (majors.has(c.symbol)) continue;
    if (STABLE_BASES.has(c.base || c.symbol.replace(/USDT$/, ''))) continue;
    if ((vol.get(c.symbol) ?? 0) < ALT_MIN_QUOTE_VOLUME) continue;
    seen.add(c.symbol);
    picked.push(c);
  }
  picked.sort((a, b) => (vol.get(b.symbol) ?? 0) - (vol.get(a.symbol) ?? 0));
  return limit > 0 ? picked.slice(0, limit) : picked;
}

/**
 * 2단계 스캔의 1차 큐.
 *  - tier0: 즐겨찾기 종목 + 비트·이더·솔 (가장 먼저 → 0.5~1초 안에 핵심 시그널)
 *  - tier1: 주요 코인 · 거래대금 상위 25개 마켓 (2~3초 안에 화면에 표시)
 *  - 나머지 마켓은 2차 큐로 이어서 스캔한다.
 */
export function pickPrioritySymbols(
  contracts: Contract[],
  tickers: Ticker[],
  favorites: string[] = [],
): { tier0: string[]; tier1: string[] } {
  const known = new Set(contracts.map((c) => c.symbol));
  const vol = new Map(tickers.map((t) => [t.symbol, t.quoteVolume]));
  const tier0: string[] = [];
  const seen = new Set<string>();
  const push = (list: string[], symbol: string | undefined) => {
    if (!symbol || seen.has(symbol) || !known.has(symbol)) return;
    seen.add(symbol);
    list.push(symbol);
  };

  for (const symbol of favorites) push(tier0, symbol.endsWith('USDT') ? symbol : `${symbol}USDT`);
  for (const symbol of PRIORITY_COINS) push(tier0, symbol);

  const tier1: string[] = [];
  for (const symbol of MAJOR_COINS) push(tier1, symbol);
  const byVolume = contracts
    .filter((c) => c.asset === 'crypto')
    .sort((a, b) => (vol.get(b.symbol) ?? 0) - (vol.get(a.symbol) ?? 0));
  for (const c of byVolume) {
    if (tier1.length + tier0.length >= PRIORITY_MARKET_COUNT) break;
    push(tier1, c.symbol);
  }
  return { tier0, tier1 };
}
