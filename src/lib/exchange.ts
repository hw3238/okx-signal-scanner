/**
 * 거래소 — 이 앱은 **OKX USDT-SWAP 전용**이다 (v1.0.0).
 *
 *  · COTA 의 모든 전략·주문·알림 로직은 비트겟판과 **완전히 같고**, 마켓 데이터만 OKX v5 로 바뀌었다.
 *  · 선택값은 localStorage(`cota.okx.exchange.v1`)에 저장되지만, 고를 것이 하나뿐이라
 *    첫 실행부터 바로 `okx` 로 시작한다(선택 화면 없음).
 *  · 타입에 `'bitget' | 'binance'` 가 남아 있는 이유: 저장된 옛 값·Supabase 연결 행이 오더라도
 *    앱이 깨지지 않게 읽기만 허용하기 위해서다(새로 쓰지는 않는다).
 *
 * 로고는 `public/exchanges/*.svg` 에 내장한 벡터를 쓴다(외부 요청·CORS 없음).
 */
export type Exchange = 'okx' | 'bitget' | 'binance';

export interface ExchangeMeta {
  key: Exchange;
  /** 영문 브랜드명 */
  name: string;
  /** 한글 이름 */
  koName: string;
  /** 선택 카드 제목 — 예: `OKX (오케이엑스)` */
  title: string;
  /** 선택 카드 설명 */
  desc: string;
  /** 내장 로고 경로(vite base './' 기준 상대 경로) */
  logo: string;
  /** 로고 뒤 배경(브랜드 컬러) */
  tint: string;
  /** 스캐너 요약 줄에 쓰는 마켓 이름 */
  marketLine: string;
  /** 급등 탐색기 등에서 쓰는 유니버스 이름 */
  universeLabel: string;
  /** 이 거래소에서 주문(자동매매·원클릭)이 가능한지 */
  tradable: boolean;
  /** 거래소별 UI 테마 이름 — `document.documentElement[data-exchange]` 값과 같다 */
  theme: Exchange;
}

export const EXCHANGES: Record<Exchange, ExchangeMeta> = {
  okx: {
    key: 'okx',
    name: 'OKX',
    koName: 'OKX',
    title: 'OKX (오케이엑스)',
    desc: 'OKX USDT 무기한 선물 · 24시간 자동매매 · 롱숏/펀딩 인텔리전스',
    logo: './exchanges/okx.svg',
    tint: '#B8FF00',
    marketLine: 'OKX USDT 무기한',
    universeLabel: 'OKX USDT 선물',
    tradable: true,
    theme: 'okx',
  },
  bitget: {
    key: 'bitget',
    name: 'Bitget',
    koName: '비트겟',
    title: 'Bitget (비트겟)',
    desc: '비트겟 USDT-M 코인 선물 · 24시간 자동매매',
    logo: './exchanges/bitget.svg',
    tint: '#00F0FF',
    marketLine: '비트겟 USDT-M 선물',
    universeLabel: '비트겟 코인 선물',
    tradable: true,
    theme: 'bitget',
  },
  binance: {
    key: 'binance',
    name: 'Binance',
    koName: '바이낸스',
    title: 'Binance (바이낸스)',
    desc: '바이낸스 USDT 마켓 실시간 시그널 · 급등 코인 탐지',
    logo: './exchanges/binance.svg',
    tint: '#F3BA2F',
    marketLine: '바이낸스 USDT 마켓',
    universeLabel: '바이낸스 USDT 마켓',
    tradable: false,
    theme: 'binance',
  },
};

/** 선택 화면·전환 시트의 표시 순서 — OKX 전용 앱이라 하나뿐이다. */
export const EXCHANGE_ORDER: Exchange[] = ['okx'];

export const EXCHANGE_STORAGE_KEY = 'cota.okx.exchange.v1';

/** 이 앱이 실제로 지원하는 거래소 */
export const HOME_EXCHANGE: Exchange = 'okx';

export function isExchange(value: unknown): value is Exchange {
  return value === 'okx';
}

/** 저장된 거래소 — OKX 전용 앱이므로 항상 `okx` 로 연다(옛 저장값은 무시). */
export function loadExchange(): Exchange {
  try {
    const raw = localStorage.getItem(EXCHANGE_STORAGE_KEY);
    if (raw && raw.startsWith('"')) {
      const parsed = JSON.parse(raw);
      if (isExchange(parsed)) return parsed;
    }
  } catch {
    /* 저장소를 쓸 수 없는 환경 */
  }
  return HOME_EXCHANGE;
}

export function saveExchange(exchange: Exchange): void {
  try {
    localStorage.setItem(EXCHANGE_STORAGE_KEY, exchange);
  } catch {
    /* 저장소를 쓸 수 없는 환경 */
  }
}

/** 실제로 연결된 마켓 데이터 출처 — 화면 배지에 솔직하게 표시한다. */
export type MarketSource = 'okx-futures' | 'bitget-futures' | 'binance-futures' | 'binance-spot';

export const MARKET_SOURCE_LABEL: Record<MarketSource, string> = {
  'okx-futures': 'OKX USDT 무기한',
  'bitget-futures': '비트겟 선물',
  'binance-futures': '바이낸스 선물',
  'binance-spot': '바이낸스 현물 데이터',
};

export function exchangeOfSource(source: MarketSource): Exchange {
  if (source === 'okx-futures') return 'okx';
  return source === 'bitget-futures' ? 'bitget' : 'binance';
}

export const marketSourceLabel = (source: MarketSource | null): string =>
  source ? MARKET_SOURCE_LABEL[source] : '연결 확인 중';
