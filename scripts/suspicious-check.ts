/**
 * 🐋 수상한 거래 엔진 검증 (실행: npm run check:suspicious) — COTA OKX v1.3.0 (비트겟판 v1.7.2 이식)
 *
 *  1) 고래 체결 요약(`summarizeWhaleFlow`) — 큰 체결 기준·연속 매수·표본/창 부족 시 null
 *  2) 근거 9종(`scoreSuspiciousFlow`) — Muse 기준 임계값 아래에서는 **점수를 주지 않는지**, 위에서는 실제 수치를 남기는지
 *       ① DEX 매수 쏠림(1H ≥20건 & ≥62%, 또는 5M ≥8건 & ≥75%)  ② DEX 회전율(1H 거래대금 ≥ 유동성 30%)
 *       ④ 고래 체결(≥20건·창 ≥1분, 대형 매수 ≥$1,000 & ≥60%, 연속 매수 ≥3건 가산)
 *  3) 참고 점수 규칙 — 0~15점 상한 · 포착 기준(30점) · 근거가 없으면 0
 *  4) 1차 후보 선별(`probeCandidates`) — 글로벌 목록 우선 포함 · limit 준수 · 이상 신호 순위
 *  5) DexScreener 파싱(`aggregateDexPairs`) — 같은 토큰 주소 풀 합산 · 다른 토큰 분리 · 1000 접두사 대응
 *  6) 마지막으로 **실제 공개 API** — 부스트·빗썸·트렌딩·DEX(실제 종목)·OKX 공개 체결을 한 번씩 호출해 값이 실데이터인지 확인
 */
import {
  probeCandidates,
  scoreSuspiciousFlow,
  summarizeWhaleFlow,
  SUSPICIOUS_FLAG_SCORE,
  SUSPICIOUS_MAX_BONUS,
  type DexAggregate,
  type TradeLike,
} from '../src/engine/suspiciousFlow';
import {
  aggregateDexPairs,
  dexQueryVariants,
  fetchDexAggregate,
  fetchDexBoosts,
  fetchDomesticQuotes,
  fetchTrendingRanks,
} from '../src/api/onchainRadar';
import { fetchRecentTrades } from '../src/api/okx';

let pass = 0;
const fails: string[] = [];
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`✅ ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    fails.push(name);
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

/* ------------------------------------------------------------------ *
 * 1) 고래 체결 요약
 * ------------------------------------------------------------------ */

function tradesOf(spec: Array<{ usd: number; side: 'buy' | 'sell'; everyMs?: number }>, startAt = 1_700_000_000_000): TradeLike[] {
  let at = startAt;
  return spec.map((s) => {
    at += s.everyMs ?? 20_000;
    return { usd: s.usd, side: s.side, at };
  });
}

const whale = summarizeWhaleFlow(
  tradesOf([
    ...Array.from({ length: 60 }, () => ({ usd: 600, side: 'sell' as const })),
    { usd: 40_000, side: 'buy' },
    { usd: 32_000, side: 'buy' },
    { usd: 18_000, side: 'buy' },
    { usd: 3_000, side: 'sell' },
    { usd: 2_000, side: 'buy' },
  ]),
)!;
check('고래: 요약 생성', !!whale, `${whale?.trades}건 · ${whale?.windowMs}ms`);
check('고래: 큰 체결 기준 = max(중간값×6, $500)', whale.largeThreshold >= 500, `$${whale.largeThreshold}`);
check('고래: 큰 매수 3건 · 큰 매도 0~1건', whale.largeBuys === 3, `매수 ${whale.largeBuys} / 매도 ${whale.largeSells}`);
check('고래: 연속 매수 3건', whale.buyStreak === 3, `${whale.buyStreak}건`);
check('고래: 표본 20건 미만이면 판단하지 않는다', summarizeWhaleFlow(tradesOf([{ usd: 1000, side: 'buy' }])) === null);
check(
  '고래: 관측 시간 1분 미만이면 판단하지 않는다',
  summarizeWhaleFlow(tradesOf(Array.from({ length: 30 }, () => ({ usd: 500, side: 'buy' as const })), 0).map((t, i) => ({ ...t, at: 1_700_000_000_000 + i * 1_000 }))) === null,
);

/* ------------------------------------------------------------------ *
 * 2) 근거 9종 — 임계값 경계
 * ------------------------------------------------------------------ */

const dex = (patch: Partial<DexAggregate> = {}): DexAggregate => ({
  chainId: 'solana',
  url: 'https://dexscreener.com/solana/test',
  pairs: 1,
  liquidityUsd: 1_000_000,
  vol5m: 10_000,
  vol1h: 100_000,
  vol24h: 1_000_000,
  buys5m: 10,
  sells5m: 10,
  buys1h: 50,
  sells1h: 50,
  priceChange1h: 0,
  priceUsd: 1,
  ...patch,
});

const base = {
  base: 'TEST',
  symbol: 'TESTUSDT',
  price: 1,
  change24h: 0,
  quoteVolume: 10_000_000,
  funding8h: 0,
  oiUsd: 1_000_000,
};
const ids = (input: Parameters<typeof scoreSuspiciousFlow>[0]) => scoreSuspiciousFlow(input).signals.map((s) => s.id);

check('① DEX 매수: 50%면 근거 없음', !ids({ ...base, dex: dex() }).includes('dexBuy'));
check('① DEX 매수: 1H 20건·74%면 근거 있음', ids({ ...base, dex: dex({ buys1h: 74, sells1h: 26 }) }).includes('dexBuy'));
check('① DEX 매수: 1H 건수 20건 미만이면 무시', !ids({ ...base, dex: dex({ buys1h: 8, sells1h: 1, buys5m: 1, sells5m: 1 }) }).includes('dexBuy'));
check('① DEX 매수: 5분봉 75%+ · 8건 이상도 포착', ids({ ...base, dex: dex({ buys1h: 30, sells1h: 30, buys5m: 20, sells5m: 3 }) }).includes('dexBuy'));
check(
  '① DEX 매수: 5M 8건·75%+ 단독(1H 20건 미만)도 Muse 기준대로 포착',
  ids({ ...base, dex: dex({ buys1h: 7, sells1h: 3, buys5m: 6, sells5m: 2 }) }).includes('dexBuy'),
);
check('① DEX 매수: 5M 7건이면 75%라도 무시', !ids({ ...base, dex: dex({ buys1h: 7, sells1h: 3, buys5m: 6, sells5m: 1 }) }).includes('dexBuy'));
const dexSignal = scoreSuspiciousFlow({ ...base, dex: dex({ buys1h: 74, sells1h: 26 }) }).signals.find((s) => s.id === 'dexBuy')!;
check('① DEX 매수: 라벨에 74% 실수치', /매수 74%/.test(dexSignal.label) && /1H 매수 74건/.test(dexSignal.detail), dexSignal.label);
check('① DEX 매수: DexScreener 링크', /dexscreener\.com/.test(dexSignal.url ?? '') && dexSignal.source === 'DexScreener');

check('② 유동성 대비: 10%면 근거 없음', !ids({ ...base, dex: dex({ vol1h: 100_000, liquidityUsd: 1_000_000 }) }).includes('dexLiquidity'));
check('② 유동성 대비: 30%면 근거 있음', ids({ ...base, dex: dex({ vol1h: 300_000, liquidityUsd: 1_000_000 }) }).includes('dexLiquidity'));

check(
  '③ 부스트: 총 500이면 근거 있음',
  !!scoreSuspiciousFlow({ ...base, boost: { chainId: 'solana', url: 'https://dexscreener.com/x', totalAmount: 500 } }).signals.find(
    (s) => s.id === 'dexBoost',
  ),
);

const whaleFlow = {
  windowMs: 10 * 60_000,
  trades: 100,
  buyUsd: 200_000,
  sellUsd: 50_000,
  largeThreshold: 4_000,
  largeBuys: 10,
  largeSells: 1,
  largeBuyUsd: 120_000,
  largeSellUsd: 4_000,
  buyStreak: 4,
  medianUsd: 400,
};
check('④ 고래: 60% 미만이면 근거 없음', !ids({ ...base, whale: { ...whaleFlow, largeBuyUsd: 5_000, largeSellUsd: 5_000 } }).includes('whaleTaker'));
check('④ 고래: 큰 매수 $1,000 미만이면 근거 없음', !ids({ ...base, whale: { ...whaleFlow, largeBuyUsd: 900, largeSellUsd: 100 } }).includes('whaleTaker'));
check('④ 고래: 70%·$120K면 근거 있음', ids({ ...base, whale: whaleFlow }).includes('whaleTaker'));
const whaleSignal = scoreSuspiciousFlow({ ...base, whale: whaleFlow }).signals.find((s) => s.id === 'whaleTaker')!;
check(
  '④ 고래: OKX 출처·거래 링크·연속 매수 가산',
  whaleSignal.source === 'OKX 공개 체결' && /okx\.com\/trade-swap\/test-usdt-swap/.test(whaleSignal.url ?? '') && /연속 매수 4건/.test(whaleSignal.detail),
  `${whaleSignal.source} · ${whaleSignal.url}`,
);
const whaleNoStreak = scoreSuspiciousFlow({ ...base, whale: { ...whaleFlow, largeBuyUsd: 80_000, largeSellUsd: 20_000, buyStreak: 2 } }).signals.find((s) => s.id === 'whaleTaker')!;
const whaleStreak = scoreSuspiciousFlow({ ...base, whale: { ...whaleFlow, largeBuyUsd: 80_000, largeSellUsd: 20_000, buyStreak: 4 } }).signals.find((s) => s.id === 'whaleTaker')!;
check('④ 고래: 연속 매수 3건 이상이면 가산(점수 높음)', whaleNoStreak.points < whaleStreak.points, `${whaleNoStreak.points} < ${whaleStreak.points}`);

check('⑤ OI: 가격 -8%면 보합 아님', !ids({ ...base, change24h: -8, oiUsd: 8_000_000 }).includes('oiAccum'));
check('⑤ OI: 보합 + OI/거래대금 70%면 근거 있음', ids({ ...base, change24h: 1.2, oiUsd: 7_000_000 }).includes('oiAccum'));
check('⑤ OI: OI/거래대금 30%면 근거 없음', !ids({ ...base, change24h: 1.2, oiUsd: 3_000_000 }).includes('oiAccum'));
const oiDetail = scoreSuspiciousFlow({ ...base, change24h: 1.2, oiUsd: 7_000_000, oiChangePct: 6.4 }).signals.find(
  (s) => s.id === 'oiAccum',
)?.detail;
check('⑤ OI: COTA 관측 +6.4% 표기', /OI \+6\.4%/.test(oiDetail ?? ''), oiDetail ?? '');

check('⑥ 펀딩: -0.015%면 근거 없음', !ids({ ...base, funding8h: -0.015 }).includes('fundingDeep'));
check('⑥ 펀딩: -0.031%면 근거 있음', ids({ ...base, funding8h: -0.031 }).includes('fundingDeep'));

const domestic = { krw: 1_500, volumeKrw24h: 3_000_000_000, change24h: 3 };
check('⑦ 김프: 0.5%면 근거 없음', !ids({ ...base, price: 1, domestic: { ...domestic, krw: 14.5 * 100 }, usdKrw: 1450 }).includes('krPremium'));
check('⑦ 김프: 3.4%면 근거 있음', ids({ ...base, price: 1, domestic, usdKrw: 1450 }).includes('krPremium'));
check('⑧ 빗썸 거래대금: 글로벌 대비 20% 미만이면 근거 없음', !ids({ ...base, domestic: { ...domestic, volumeKrw24h: 500_000_000 }, usdKrw: 1450 }).includes('krVolume'));
check('⑧ 빗썸 거래대금: 20%·5억원 이상이면 근거 있음', ids({ ...base, domestic, usdKrw: 1450 }).includes('krVolume'));
check('⑦⑧ 환율 없으면 국내 근거를 만들지 않는다', !ids({ ...base, domestic, usdKrw: null }).some((id) => id === 'krPremium' || id === 'krVolume'));

check('⑨ 트렌딩: 20위면 근거 없음', !ids({ ...base, trendingRank: 20 }).includes('trending'));
check('⑨ 트렌딩: 3위면 근거 있음', ids({ ...base, trendingRank: 3 }).includes('trending'));

/* ------------------------------------------------------------------ *
 * 3) 참고 점수·포착 규칙
 * ------------------------------------------------------------------ */

const strong = scoreSuspiciousFlow({ ...base, change24h: 1, oiUsd: 7_000_000, funding8h: -0.03, dex: dex({ buys1h: 80, sells1h: 20 }) });
check('참고 점수: 0~15 범위', strong.bonus >= 0 && strong.bonus <= SUSPICIOUS_MAX_BONUS, `+${strong.bonus}`);
check('참고 점수: 점수에 비례(score × 0.15)', strong.bonus === Math.min(15, Math.round(strong.score * 0.15)), `${strong.score}점 → +${strong.bonus}`);
check('포착: 기준 미만이면 플래그 없음', scoreSuspiciousFlow({ ...base }).hasSuspicious === false);
const weak = scoreSuspiciousFlow({ ...base, funding8h: -0.025 });
check('포착: 약한 근거 1개는 기준 미만', !weak.hasSuspicious && weak.signals.length === 1, `${weak.score}점(<${SUSPICIOUS_FLAG_SCORE})`);
check('포착: 근거가 겹치면 기준 초과', strong.hasSuspicious && strong.score >= SUSPICIOUS_FLAG_SCORE, `${strong.score}점`);
check('임계값 상수: 포착 30점 · 참고 점수 상한 15점', SUSPICIOUS_FLAG_SCORE === 30 && SUSPICIOUS_MAX_BONUS === 15);

/* ------------------------------------------------------------------ *
 * 4) 1차 후보 선별
 * ------------------------------------------------------------------ */

const rows = [
  { symbol: 'AUSDT', base: 'A', change24h: 1, quoteVolume: 5_000_000, funding8h: 0, oiUsd: 100_000, high24h: 1.02, low24h: 1 },
  { symbol: 'BUSDT', base: 'B', change24h: 9, quoteVolume: 5_000_000, funding8h: -0.04, oiUsd: 4_000_000, high24h: 1.3, low24h: 0.9 },
  { symbol: 'CUSDT', base: 'C', change24h: 0.2, quoteVolume: 5_000_000, funding8h: 0.01, oiUsd: 300_000, high24h: 1.01, low24h: 1 },
  { symbol: 'DUSDT', base: 'D', change24h: 2, quoteVolume: 5_000_000, funding8h: 0, oiUsd: 50_000, high24h: 1.05, low24h: 1 },
];
const probes = probeCandidates(rows, {
  boosted: new Set(['C']),
  trending: new Map([['D', 4]]),
  domesticHot: new Set(['A']),
  limit: 4,
});
check('후보: 글로벌 목록 종목은 무조건 포함', ['AUSDT', 'CUSDT', 'DUSDT'].every((s) => probes.includes(s)), probes.join(','));
check('후보: limit 준수', probeCandidates(rows, { boosted: new Set(), trending: new Map(), domesticHot: new Set(), limit: 2 }).length === 2);
check(
  '후보: 차트 상위 후보도 포함(카드 위쪽부터 수급 근거를 채운다)',
  probeCandidates(rows, { boosted: new Set(), trending: new Map(), domesticHot: new Set(), topChart: ['DUSDT'], limit: 4 })[0] === 'DUSDT',
);
check(
  '후보: 이상 신호 큰 종목이 남은 자리를 채운다',
  probeCandidates(rows, { boosted: new Set(), trending: new Map(), domesticHot: new Set(), limit: 2 })[0] === 'BUSDT',
  probeCandidates(rows, { boosted: new Set(), trending: new Map(), domesticHot: new Set(), limit: 2 }).join(','),
);

/* ------------------------------------------------------------------ *
 * 5) DexScreener 파싱
 * ------------------------------------------------------------------ */

const pairOf = (address: string, liquidity: number, extra: Record<string, unknown> = {}) => ({
  chainId: 'solana',
  url: `https://dexscreener.com/solana/${address}`,
  baseToken: { address, symbol: 'TEST' },
  priceUsd: '1.5',
  txns: { m5: { buys: 5, sells: 1 }, h1: { buys: 30, sells: 10 } },
  volume: { m5: 1_000, h1: 20_000, h24: 100_000 },
  priceChange: { h1: 2.5 },
  liquidity: { usd: liquidity },
});
const agg = aggregateDexPairs('TEST', [pairOf('ADDR1', 100_000), pairOf('ADDR1', 50_000), pairOf('ADDR2', 9_000_000)])!;
check('DEX 파싱: 유동성 최대 토큰을 대표로', agg.url.endsWith('ADDR2'), agg.url);
check('DEX 파싱: 같은 주소 풀만 합산', agg.pairs === 1, `${agg.pairs}개 풀`);
const agg2 = aggregateDexPairs('TEST', [pairOf('ADDR1', 100_000), pairOf('ADDR1', 50_000)])!;
check('DEX 파싱: 같은 주소 2풀 합산', agg2.pairs === 2 && near(agg2.vol1h, 40_000) && agg2.buys1h === 60, `${agg2.pairs}풀 · 1H $${agg2.vol1h} · 매수 ${agg2.buys1h}`);
check('DEX 파싱: 심볼 다르면 null', aggregateDexPairs('NOPE', [pairOf('ADDR1', 100_000)]) === null);
check('DEX 파싱: 1000 접두사 검색어 후보', dexQueryVariants('1000PEPE').join(',') === '1000PEPE,PEPE', dexQueryVariants('1000PEPE').join(','));
check(
  'DEX 파싱: 1000PEPE 는 PEPE 풀도 인정',
  !!aggregateDexPairs('1000PEPE', [{ ...pairOf('ADDR9', 100_000), baseToken: { address: 'ADDR9', symbol: 'PEPE' } }]),
);

/* ------------------------------------------------------------------ *
 * 6) 실제 공개 API
 * ------------------------------------------------------------------ */

async function live() {
  const [boosts, domestic, trending] = await Promise.all([fetchDexBoosts(), fetchDomesticQuotes(), fetchTrendingRanks()]);
  check('라이브: DexScreener 부스트 심볼 확인', boosts.size >= 1, `${boosts.size}종 · ${[...boosts.keys()].slice(0, 6).join(',')}`);
  check(
    '라이브: 부스트 항목에 체인·링크·수량',
    [...boosts.values()].every((b) => b.url.startsWith('https://dexscreener.com/') && b.chainId.length > 0 && b.totalAmount >= 0),
  );
  check('라이브: 빗썸 원화 전 종목', domestic.size > 100, `${domestic.size}종 · BTC ${domestic.get('BTC')?.krw?.toLocaleString('ko-KR')}원`);
  check('라이브: CoinGecko 트렌딩', trending.size >= 5, [...trending.entries()].slice(0, 5).map(([s, r]) => `${s}#${r}`).join(' '));

  const target = [...boosts.keys()][0] ?? 'MOODENG';
  check('라이브: 1글자 심볼(OKX O·A)은 DexScreener 를 부르지 않는다', (await fetchDexAggregate('O')) === null && (await fetchDexAggregate('A')) === null);
  const dexLive = await fetchDexAggregate(target);
  check(
    `라이브: DEX 수급(${target})`,
    !!dexLive && dexLive.liquidityUsd > 0 && dexLive.buys1h >= 0,
    dexLive
      ? `${dexLive.chainId} 풀 ${dexLive.pairs}개 · 1H 매수 ${dexLive.buys1h}/매도 ${dexLive.sells1h} · 1H 거래량 $${dexLive.vol1h.toFixed(
          0,
        )} · 유동성 $${dexLive.liquidityUsd.toFixed(0)}`
      : 'null',
  );

  const liveFlow = scoreSuspiciousFlow({
    base: target,
    symbol: `${target}USDT`,
    price: 1,
    change24h: 1,
    quoteVolume: 1_000_000,
    funding8h: 0,
    oiUsd: 0,
    dex: dexLive,
    boost: boosts.get(target) ?? null,
    domestic: domestic.get(target) ?? null,
    usdKrw: 1450,
    trendingRank: trending.get(target) ?? null,
  });
  check(
    '라이브: 실제 응답으로 근거가 만들어진다',
    liveFlow.signals.length >= 1 && liveFlow.score > 0,
    liveFlow.signals.map((s) => `${s.emoji}${s.label}`).join(' · ') || '근거 없음(그럴 수 있음)',
  );

  /* OKX 공개 체결 — api/okx fetchRecentTrades 가 WhaleFlow 입력 모양(usd·side·at)으로 바로 꽂힌다 */
  const trades = await fetchRecentTrades('BTCUSDT', 100);
  check('라이브: OKX 공개 체결(trades) 수신', trades.length >= 20 && trades.every((t) => t.usd > 0 && (t.side === 'buy' || t.side === 'sell')), `${trades.length}건`);
  // 초유동 종목(BTC)은 100건이 몇 초 만에 체결돼 '창 ≥1분' 조건에 걸리지 않는다 — 중소형 종목에서 1분 이상 창을 확인한다.
  let okxWhale = null as ReturnType<typeof summarizeWhaleFlow>;
  let okxWhaleSymbol = '';
  for (const sym of ['BONKUSDT', 'WIFUSDT', 'PUMPUSDT', 'BOMEUSDT']) {
    const t = await fetchRecentTrades(sym, 100);
    const w = summarizeWhaleFlow(t.map((x) => ({ usd: x.usd, side: x.side, at: x.at })));
    if (w) {
      okxWhale = w;
      okxWhaleSymbol = sym;
      break;
    }
  }
  check(
    '라이브: OKX 체결 → 고래 흐름 요약',
    !!okxWhale && okxWhale.trades >= 20 && okxWhale.windowMs >= 60_000,
    okxWhale
      ? `${okxWhaleSymbol} ${okxWhale.trades}건 · ${Math.round(okxWhale.windowMs / 1000)}초 · 큰 체결 기준 $${Math.round(okxWhale.largeThreshold)} · 큰 매수 ${okxWhale.largeBuys}건 / 매도 ${okxWhale.largeSells}건`
      : 'null',
  );
}

live()
  .catch((e) => {
    fails.push('라이브 교차검증');
    console.log(`❌ 라이브 교차검증 — ${e instanceof Error ? e.message : e}`);
  })
  .finally(() => {
    console.log(`\n${fails.length ? '❌' : '✅'} 수상한 거래 엔진 검증 ${fails.length ? '실패' : '통과'} (${pass}개 확인${fails.length ? `, ${fails.length}개 실패` : ''})`);
    if (fails.length) {
      console.log(fails.map((f) => `- ${f}`).join('\n'));
      process.exitCode = 1;
    }
  });
