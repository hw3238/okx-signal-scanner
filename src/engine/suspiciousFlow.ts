/**
 * 🐋 수상한 거래 엔진 — **차트 밖의 근거**(온체인 DEX 수급 · 거래소 내부 세력 · 국내 원화 수급 · 글로벌 관심)를
 * 급등 탐색기 카드에 실제 수치로 붙인다. (COTA OKX v1.3.0 — 비트겟판 v1.7.2 이식)
 *
 * 원칙
 *  1) **실제 공개 API 응답만** 쓴다 — DexScreener · OKX 공개 체결(trades) · 빗썸 ALL_KRW · CoinGecko 트렌딩.
 *     응답이 없거나 모자라면 그 근거는 **쓰지 않는다**(추정·가짜 수치 금지). 점수는 있는 근거만 더한다.
 *  2) 근거마다 `라벨 · 실제 수치 · 상세 · 출처 · 링크`를 남긴다 — 화면에서 눌러 원본을 바로 확인할 수 있다.
 *  3) OKX판은 **참고 점수(0~15점)** 로만 표시한다. 급등 점수(`score`)와 정렬 순서에는 **0점도 더하지 않는다**
 *     (비트겟판은 `score = 차트 + 보너스` 였지만, OKX판은 Muse 합의대로 차트 점수·순위를 그대로 둔다).
 *  4) 모든 판정은 순수 함수 — 화면·검증 스크립트가 같은 임계값을 본다(`scripts/suspicious-check.ts`).
 *
 * 근거 9종
 *  ① DEX 1H/5M 매수 쏠림      dexBuy        — buys/(buys+sells) 우위 + 건수 하한
 *  ② DEX 유동성 대비 거래량   dexLiquidity  — 1H 거래량 / 풀 유동성
 *  ③ DEX 부스트 유입          dexBoost      — dexscreener token-boosts
 *  ④ 고래 테이커 매수 쏠림    whaleTaker    — OKX 최근 체결의 큰 시장가 매수
 *  ⑤ 가격 보합 중 OI 축적     oiAccum       — 24h 변동 ±3% + OI/거래대금 + OI 관측 변화
 *  ⑥ 마이너스 펀딩 심화       fundingDeep   — 숏이 비용을 무는 자리
 *  ⑦ 빗썸 김프·국내 수급      krPremium     — 원화 가격이 해외보다 비쌈
 *  ⑧ 국내 거래대금 집중       krVolume      — 빗썸 24h 거래대금 / 글로벌 거래대금
 *  ⑨ 글로벌 트렌딩            trending      — CoinGecko 실시간 검색 순위
 */

/* ------------------------------------------------------------------ *
 * 입력 자료 (api/onchainRadar 가 실제 응답을 이 모양으로 정리해 넘긴다)
 * ------------------------------------------------------------------ */

/** DexScreener 한 종목의 풀 집계 — 같은 토큰 주소의 풀을 합산한다. */
export interface DexAggregate {
  chainId: string;
  /** 대표(유동성 최대) 풀 링크 */
  url: string;
  /** 집계에 쓴 풀 수 */
  pairs: number;
  liquidityUsd: number;
  vol5m: number;
  vol1h: number;
  vol24h: number;
  buys5m: number;
  sells5m: number;
  buys1h: number;
  sells1h: number;
  /** 1H 가격 변화(%) */
  priceChange1h: number;
  /** 대표 풀의 USD 가격 (거래소 가격과 다를 수 있다) */
  priceUsd: number;
}

/** DEX 부스트(유료 노출) — 심볼 매핑은 토큰 주소 조회로 확인한 것만 */
export interface DexBoostInfo {
  chainId: string;
  url: string;
  totalAmount: number;
  amount1h?: number;
}

/** 국내 원화 시세 (빗썸) */
export interface DomesticQuote {
  krw: number;
  volumeKrw24h: number;
  change24h: number;
}

/** 최근 체결 흐름 (OKX trades 100건) — 순수 계산 입력 */
export interface TradeLike {
  usd: number;
  side: 'buy' | 'sell';
  at: number;
}

export interface WhaleFlow {
  /** 관측 창(ms) — 100건이 몇 분을 덮는지 */
  windowMs: number;
  trades: number;
  buyUsd: number;
  sellUsd: number;
  /** 큰 체결 기준(USD) = max(중간값×6, 500) */
  largeThreshold: number;
  largeBuys: number;
  largeSells: number;
  largeBuyUsd: number;
  largeSellUsd: number;
  /** 같은 방향(매수) 연속 최대 건수 */
  buyStreak: number;
  /** 체결 1건 중간값(USD) */
  medianUsd: number;
}

export interface SuspiciousInput {
  base: string;
  symbol: string;
  price: number;
  change24h: number;
  quoteVolume: number;
  /** 8시간 환산 펀딩비(%) */
  funding8h: number;
  /** 미결제약정(USDT) */
  oiUsd: number;
  /** COTA가 관측한 OI 변화(%) — 기준 스냅숏이 있을 때만 */
  oiChangePct?: number | null;
  dex?: DexAggregate | null;
  boost?: DexBoostInfo | null;
  domestic?: DomesticQuote | null;
  usdKrw?: number | null;
  trendingRank?: number | null;
  whale?: WhaleFlow | null;
}

/* ------------------------------------------------------------------ *
 * 출력
 * ------------------------------------------------------------------ */

export type SuspiciousId =
  | 'dexBuy'
  | 'dexLiquidity'
  | 'dexBoost'
  | 'whaleTaker'
  | 'oiAccum'
  | 'fundingDeep'
  | 'krPremium'
  | 'krVolume'
  | 'trending';

export interface SuspiciousSignal {
  id: SuspiciousId;
  /** 카드 배지 앞에 붙는 이모지 */
  emoji: string;
  /** 짧은 제목 — 예: `DEX 1H 매수 74% 우위` */
  label: string;
  /** 배지 옆 수치 — 예: `74%` */
  value: string;
  /** 실제 수치 상세 한 줄 */
  detail: string;
  /** 출처 이름 */
  source: string;
  /** 원본 확인 링크 */
  url?: string;
  /** 이 근거가 더한 점수 */
  points: number;
}

export interface SuspiciousFlow {
  /** 0~100 */
  score: number;
  /** 카드에 "참고 점수 +N" 으로만 표기하는 값(0~15) — 급등 점수·정렬에는 더하지 않는다 */
  bonus: number;
  signals: SuspiciousSignal[];
  /** 🐋 수상한 거래 필터 통과 여부 */
  hasSuspicious: boolean;
  /** 카드 상단 한 줄 요약 — 점수 높은 근거 2개 */
  headline: string;
}

export const SUSPICIOUS_MAX_BONUS = 15;
/** 🐋 수상한 거래 배지·필터 기준 점수 */
export const SUSPICIOUS_FLAG_SCORE = 30;

export const EMPTY_FLOW: SuspiciousFlow = {
  score: 0,
  bonus: 0,
  signals: [],
  hasSuspicious: false,
  headline: '',
};

/* ------------------------------------------------------------------ *
 * 작은 도구
 * ------------------------------------------------------------------ */

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const finite = (v: number): boolean => Number.isFinite(v);
const round = (v: number, digits = 0): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

function usdCompact(v: number): string {
  if (!finite(v) || v <= 0) return '$0';
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

function krwCompact(v: number): string {
  if (!finite(v) || v <= 0) return '₩0';
  if (v >= 1e8) return `₩${(v / 1e8).toFixed(1)}억`;
  if (v >= 1e4) return `₩${(v / 1e4).toFixed(0)}만`;
  return `₩${v.toFixed(0)}`;
}

/** 코인 가격 — 금액대별 유효 자리(거래소 가격을 $1 처럼 둔갑시키지 않는다) */
function priceStr(v: number): string {
  if (!finite(v) || v <= 0) return '0';
  if (v >= 1000) return v.toFixed(2);
  if (v >= 1) return v.toFixed(3);
  if (v >= 0.01) return v.toFixed(5);
  if (v >= 0.0001) return v.toFixed(7);
  return v.toPrecision(4);
}

/** OKX USDT 무기한 거래 페이지 — BTCUSDT → /trade-swap/btc-usdt-swap */
function okxSwapUrl(symbol: string): string {
  const base = String(symbol || '').replace(/USDT$/i, '').replace(/\s+/g, '').toLowerCase();
  return `https://www.okx.com/trade-swap/${base}-usdt-swap`;
}

/* ------------------------------------------------------------------ *
 * 최근 체결 → 고래 흐름 (순수)
 * ------------------------------------------------------------------ */

/**
 * 최근 체결 100건을 '큰 손이 어느 쪽을 때렸는지'로 요약한다.
 *  · 큰 체결 기준은 **그 종목 체결의 중간값×6**(최소 $500) — 유동성 규모가 다른 종목을 같은 잣대로 보지 않는다.
 *  · 체결이 20건 미만이거나 시간 폭이 너무 짧으면(1분 미만) 판단하지 않는다(null).
 */
export function summarizeWhaleFlow(trades: TradeLike[]): WhaleFlow | null {
  const rows = trades.filter((t) => finite(t.usd) && t.usd > 0 && (t.side === 'buy' || t.side === 'sell'));
  if (rows.length < 20) return null;
  const sorted = [...rows].map((t) => t.usd).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  if (!(median > 0)) return null;
  const threshold = Math.max(median * 6, 500);
  let buyUsd = 0;
  let sellUsd = 0;
  let largeBuys = 0;
  let largeSells = 0;
  let largeBuyUsd = 0;
  let largeSellUsd = 0;
  for (const t of rows) {
    if (t.side === 'buy') buyUsd += t.usd;
    else sellUsd += t.usd;
    if (t.usd >= threshold) {
      if (t.side === 'buy') {
        largeBuys += 1;
        largeBuyUsd += t.usd;
      } else {
        largeSells += 1;
        largeSellUsd += t.usd;
      }
    }
  }
  const times = rows.map((t) => t.at).filter((t) => finite(t) && t > 0);
  const windowMs = times.length >= 2 ? Math.max(...times) - Math.min(...times) : 0;
  if (windowMs < 60_000) return null;
  // 연속 매수 — 시간 오름차순에서 같은 방향이 이어진 최대 길이(큰 체결만 센다)
  const ordered = [...rows].sort((a, b) => a.at - b.at);
  let streak = 0;
  let longest = 0;
  for (const t of ordered) {
    if (t.side === 'buy' && t.usd >= threshold) {
      streak += 1;
      longest = Math.max(longest, streak);
    } else if (t.side === 'sell') {
      streak = 0;
    }
  }
  return {
    windowMs,
    trades: rows.length,
    buyUsd,
    sellUsd,
    largeThreshold: threshold,
    largeBuys,
    largeSells,
    largeBuyUsd,
    largeSellUsd,
    buyStreak: longest,
    medianUsd: median,
  };
}

/** 관측 창을 사람이 읽는 문자열로 — `3분` · `1시간 20분` */
export function windowLabel(ms: number): string {
  if (!finite(ms) || ms <= 0) return '—';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min}분`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `${h}시간 ${rest}분` : `${h}시간`;
}

/* ------------------------------------------------------------------ *
 * 점수 — 근거 9종
 * ------------------------------------------------------------------ */

/**
 * 수상한 거래 점수 — 있는 근거만 더하고 100에서 자른다.
 * 데이터가 하나도 없으면 `EMPTY_FLOW`(점수 0) 를 그대로 돌려준다(거짓 근거 금지).
 */
export function scoreSuspiciousFlow(input: SuspiciousInput): SuspiciousFlow {
  const signals: SuspiciousSignal[] = [];
  const add = (s: Omit<SuspiciousSignal, 'points'> & { points: number }) => {
    if (s.points > 0) signals.push(s);
  };

  const dex = input.dex ?? null;
  const whale = input.whale ?? null;
  const change = finite(input.change24h) ? input.change24h : 0;
  const oiUsd = finite(input.oiUsd) && input.oiUsd > 0 ? input.oiUsd : 0;
  const oiRatio = oiUsd > 0 && input.quoteVolume > 0 ? oiUsd / input.quoteVolume : 0;
  const funding = finite(input.funding8h) ? input.funding8h : 0;

  /* ① DEX 매수 쏠림 — 1H ≥20건 & 매수 ≥62%, 또는 5M ≥8건 & ≥75% (Muse 기준) */
  if (dex) {
    const total1h = dex.buys1h + dex.sells1h;
    const share1h = total1h > 0 ? dex.buys1h / total1h : 0;
    const total5m = dex.buys5m + dex.sells5m;
    const share5m = total5m > 0 ? dex.buys5m / total5m : 0;
    const hot1h = total1h >= 20 && share1h >= 0.62;
    const hot5m = total5m >= 8 && share5m >= 0.75;
    if (hot1h || hot5m) {
      const baseShare = hot1h ? share1h : share5m;
      const pctBuy = Math.round(baseShare * 100);
      add({
        id: 'dexBuy',
        emoji: '🐋',
        label: hot1h ? `DEX 1H 매수 ${pctBuy}% 우위` : `DEX 5M 매수 ${pctBuy}% 쏠림`,
        value: `${pctBuy}%`,
        detail: `DexScreener ${dex.chainId} 풀 ${dex.pairs}개 · 1H 매수 ${dex.buys1h}건 / 매도 ${dex.sells1h}건${
          total5m >= 8 ? ` · 5M ${dex.buys5m}/${dex.sells5m}건` : ''
        } · 1H 거래량 ${usdCompact(dex.vol1h)}`,
        source: 'DexScreener',
        url: dex.url,
        points: round(clamp(16 + (baseShare - 0.62) * 40 + (hot5m ? 4 : 0), 0, 26)),
      });
    }
  }

  /* ② 유동성 대비 거래량 급증 — 1H 거래대금 ≥ 유동성의 30% */
  if (dex && dex.liquidityUsd > 0 && dex.vol1h > 0) {
    const turnover = dex.vol1h / dex.liquidityUsd;
    if (turnover >= 0.3) {
      add({
        id: 'dexLiquidity',
        emoji: '🌊',
        label: `유동성 대비 1H 거래량 ${Math.round(turnover * 100)}%`,
        value: `×${turnover.toFixed(1)}`,
        detail: `1H 거래량 ${usdCompact(dex.vol1h)} / 풀 유동성 ${usdCompact(dex.liquidityUsd)} · 24H ${usdCompact(dex.vol24h)} · 1H 가격 ${
          dex.priceChange1h >= 0 ? '+' : ''
        }${dex.priceChange1h.toFixed(1)}%`,
        source: 'DexScreener',
        url: dex.url,
        points: round(clamp(10 + (turnover - 0.3) * 12, 0, 18)),
      });
    }
  }

  /* ③ DEX 부스트 유입 */
  if (input.boost) {
    const total = input.boost.totalAmount;
    add({
      id: 'dexBoost',
      emoji: '🚀',
      label: 'DEX 부스트 유입',
      value: total > 0 ? `총 ${total}` : '부스트',
      detail: `DexScreener 부스트 상위 목록에 노출(${input.boost.chainId})${total > 0 ? ` · 부스트 총 ${total}${input.boost.amount1h ? ` (1H ${input.boost.amount1h})` : ''}` : ''} — 유료 관심 유입`,
      source: 'DexScreener 부스트',
      url: input.boost.url,
      points: total >= 100 ? 14 : 10,
    });
  }

  /* ④ 고래 테이커 매수 쏠림 — ≥20건·창 ≥1분 · 대형 매수 ≥$1,000 & 비중 ≥60% · 연속 매수 ≥3건 가산 */
  if (whale) {
    const largeTotal = whale.largeBuyUsd + whale.largeSellUsd;
    const share = largeTotal > 0 ? whale.largeBuyUsd / largeTotal : 0;
    if (whale.trades >= 20 && whale.windowMs >= 60_000 && largeTotal > 0 && whale.largeBuyUsd >= 1000 && share >= 0.6) {
      const pct = Math.round(share * 100);
      add({
        id: 'whaleTaker',
        emoji: '🔥',
        label: `고래 테이커 매수 ${pct}% 쏠림`,
        value: usdCompact(whale.largeBuyUsd),
        detail: `최근 ${whale.trades}건(${windowLabel(whale.windowMs)}) 중 ${usdCompact(whale.largeThreshold)} 이상 큰 체결 — 매수 ${whale.largeBuys}건 ${usdCompact(
          whale.largeBuyUsd,
        )} / 매도 ${whale.largeSells}건 ${usdCompact(whale.largeSellUsd)}${whale.buyStreak >= 3 ? ` · 연속 매수 ${whale.buyStreak}건` : ''}`,
        source: 'OKX 공개 체결',
        url: okxSwapUrl(input.symbol),
        points: round(clamp(18 + (share - 0.6) * 30 + (whale.buyStreak >= 3 ? 4 : 0), 0, 28)),
      });
    }
  }

  /* ⑤ 가격 보합 중 OI 축적 */
  const oiChange = input.oiChangePct;
  const hasOiChange = oiChange != null && finite(oiChange);
  if (Math.abs(change) <= 3 && oiRatio >= 0.5) {
    add({
      id: 'oiAccum',
      emoji: '📊',
      label: '가격 보합 중 OI 축적',
      value: `OI/거래대금 ${Math.round(oiRatio * 100)}%`,
      detail: `24h ${change >= 0 ? '+' : ''}${change.toFixed(1)}% 보합 · 미결제약정 ${usdCompact(oiUsd)} = 24h 거래대금의 ${Math.round(
        oiRatio * 100,
      )}%${hasOiChange ? ` · COTA 관측 OI ${oiChange! >= 0 ? '+' : ''}${oiChange!.toFixed(1)}%` : ''}`,
      source: 'OKX 공개 OI·티커',
      url: okxSwapUrl(input.symbol),
      points: round(clamp(12 + (hasOiChange ? clamp(oiChange!, 0, 10) * 0.8 : 0) + (oiRatio - 0.5) * 12, 0, 24)),
    });
  } else if (hasOiChange && oiChange! >= 5 && Math.abs(change) <= 5) {
    add({
      id: 'oiAccum',
      emoji: '📊',
      label: `가격 보합 중 OI +${oiChange!.toFixed(1)}%`,
      value: `OI +${oiChange!.toFixed(1)}%`,
      detail: `COTA 관측 OI ${oiChange!.toFixed(1)}% 증가 · 24h 가격 ${change >= 0 ? '+' : ''}${change.toFixed(1)}% · OI ${usdCompact(oiUsd)}`,
      source: 'OKX 공개 OI(관측)',
      url: okxSwapUrl(input.symbol),
      points: round(clamp(14 + oiChange! * 0.6, 0, 24)),
    });
  }

  /* ⑥ 마이너스 펀딩 심화 */
  if (funding <= -0.02) {
    add({
      id: 'fundingDeep',
      emoji: '🩸',
      label: `펀딩 ${funding.toFixed(3)}% 숏 비용 심화`,
      value: `${funding.toFixed(3)}%`,
      detail: `8시간 환산 펀딩 ${funding.toFixed(3)}% — 숏이 비용을 무는 자리 · OI ${usdCompact(oiUsd)}`,
      source: 'OKX 펀딩비',
      url: okxSwapUrl(input.symbol),
      points: round(clamp(8 + (Math.abs(funding) - 0.02) * 200, 0, 14)),
    });
  }

  /* ⑦⑧ 국내 원화 수급 */
  const domestic = input.domestic ?? null;
  const usdKrw = input.usdKrw && finite(input.usdKrw) && input.usdKrw > 0 ? input.usdKrw : 0;
  if (domestic && usdKrw > 0 && domestic.krw > 0 && input.price > 0) {
    const premium = ((domestic.krw / (input.price * usdKrw)) - 1) * 100;
    if (premium >= 1.2) {
      add({
        id: 'krPremium',
        emoji: '🇰🇷',
        label: `빗썸 김프 +${premium.toFixed(1)}%`,
        value: `+${premium.toFixed(1)}%`,
        detail: `빗썸 ${Math.round(domestic.krw).toLocaleString('ko-KR')}원 vs 해외 $${priceStr(input.price)} × ${Math.round(usdKrw).toLocaleString(
          'ko-KR',
        )}원 → 원화가 ${premium.toFixed(2)}% 비쌈`,
        source: '빗썸 ALL_KRW',
        url: `https://www.bithumb.com/trade/order/${input.base}_KRW`,
        points: round(clamp(8 + (premium - 1.2) * 4, 0, 16)),
      });
    }
    const globalUsd = input.quoteVolume > 0 ? input.quoteVolume * usdKrw : 0;
    if (globalUsd > 0) {
      const share = domestic.volumeKrw24h / globalUsd;
      if (share >= 0.2 && domestic.volumeKrw24h >= 500_000_000) {
        add({
          id: 'krVolume',
          emoji: '🇰🇷',
          label: `빗썸 거래대금 ${krwCompact(domestic.volumeKrw24h)} 집중`,
          value: `${Math.round(share * 100)}%`,
          detail: `빗썸 24h 거래대금 ${krwCompact(domestic.volumeKrw24h)} · OKX 24h ${usdCompact(input.quoteVolume)} → 국내가 글로벌의 ${Math.round(
            share * 100,
          )}%`,
          source: '빗썸 ALL_KRW',
          url: `https://www.bithumb.com/trade/order/${input.base}_KRW`,
          points: round(clamp(8 + (share - 0.2) * 20, 0, 16)),
        });
      }
    }
  }

  /* ⑨ 글로벌 트렌딩 */
  const rank = input.trendingRank;
  if (rank != null && finite(rank) && rank >= 1 && rank <= 15) {
    add({
      id: 'trending',
      emoji: '🌐',
      label: `글로벌 트렌딩 ${Math.round(rank)}위`,
      value: `${Math.round(rank)}위`,
      detail: `CoinGecko 실시간 검색 트렌딩 ${Math.round(rank)}위 — 글로벌 관심이 몰리는 중`,
      source: 'CoinGecko 트렌딩',
      url: 'https://www.coingecko.com/en/highlights/trending-crypto',
      points: rank <= 5 ? 14 : 10,
    });
  }

  if (!signals.length) return EMPTY_FLOW;

  const score = Math.min(100, Math.round(signals.reduce((a, s) => a + s.points, 0)));
  const bonus = clamp(Math.round(score * (SUSPICIOUS_MAX_BONUS / 100)), 0, SUSPICIOUS_MAX_BONUS);
  const top = [...signals].sort((a, b) => b.points - a.points);
  return {
    score,
    bonus,
    signals: top,
    hasSuspicious: score >= SUSPICIOUS_FLAG_SCORE,
    headline: top
      .slice(0, 2)
      .map((s) => `${s.emoji} ${s.label}`)
      .join(' · '),
  };
}

/* ------------------------------------------------------------------ *
 * 1차 후보 선별 (요청 없이 티커·글로벌 목록만으로)
 * ------------------------------------------------------------------ */

export interface ProbeRow {
  symbol: string;
  base: string;
  change24h: number;
  quoteVolume: number;
  funding8h: number;
  oiUsd: number;
  high24h?: number;
  low24h?: number;
}

/**
 * DexScreener 검색·OKX 체결을 **실제로 조회할** 후보를 고른다(전 종목 조회는 요청 한도를 넘는다).
 *
 *  · 글로벌 목록(부스트·트렌딩·국내 수급)에 걸린 종목은 무조건 포함 — 차트가 아니어도 '수상한 거래'로 잡는다.
 *  · 나머지는 거래소 응답만으로 계산한 이상 신호 순위로 채운다(OI/거래대금 · 변동성 · 마이너스 펀딩).
 */
export function probeCandidates(
  rows: ProbeRow[],
  ctx: {
    boosted: Set<string>;
    trending: Map<string, number>;
    domesticHot: Set<string>;
    /** 차트 점수 상위 후보 — 화면 위쪽 카드가 🐋 근거까지 갖추도록 먼저 조회한다. */
    topChart?: string[];
    limit?: number;
  },
): string[] {
  const limit = ctx.limit ?? 36;
  const picked: string[] = [];
  const seen = new Set<string>();
  const push = (symbol: string) => {
    if (seen.has(symbol) || picked.length >= limit) return;
    seen.add(symbol);
    picked.push(symbol);
  };
  for (const row of rows) {
    if (ctx.boosted.has(row.base) || ctx.trending.has(row.base) || ctx.domesticHot.has(row.base)) push(row.symbol);
  }
  // 차트 점수 상위 후보도 포함 — 사용자가 먼저 보는 카드에는 차트 근거와 수급 근거가 함께 있어야 한다.
  for (const symbol of ctx.topChart ?? []) push(symbol);
  const scored = rows
    .filter((row) => !seen.has(row.symbol))
    .map((row) => {
      const oiRatio = row.oiUsd > 0 && row.quoteVolume > 0 ? row.oiUsd / row.quoteVolume : 0;
      const range =
        row.high24h && row.low24h && row.low24h > 0 ? (row.high24h / row.low24h - 1) * 100 : 0;
      // 거래가 살아 있고(거래대금 > 0), OI가 두껍고, 24h 변동이 0이 아닌 종목 — 매집·세력 개입의 최소 조건
      const anomaly =
        clamp(oiRatio, 0, 2) * 18 +
        clamp(range, 0, 40) * 0.35 +
        clamp(-row.funding8h, 0, 0.05) * 400 +
        clamp(Math.abs(row.change24h), 0, 30) * 0.25 +
        (row.quoteVolume > 0 ? 2 : 0);
      return { symbol: row.symbol, anomaly };
    })
    .sort((a, b) => b.anomaly - a.anomaly);
  for (const s of scored) push(s.symbol);
  return picked;
}

/** 🐋 수상한 거래 카드 한 줄 — 근거가 없으면 빈 문자열 */
export function flowLines(flow: SuspiciousFlow): string[] {
  return flow.signals.map((s) => `${s.emoji} ${s.label} — ${s.detail}`);
}
