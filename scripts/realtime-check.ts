/**
 * 🐋 고래 체결 테이프 단위 검증 (실행: npm run check:realtime)
 *
 *  1) 고래 테이프: 분할 체결 묶기(2초 창) · 금액/방향/검색 필터 · 순매수 집계 · 금액 표기 · 시각(KST)
 *  2) 거래소 파서: 비트겟 fills(REST·WS 공통) / 바이낸스 aggTrade(메이커 방향 반전) → 달러 금액
 *  3) 종목 선정: 코인만 · 거래대금 상위 15 · 스캔 전에는 기본 목록
 *  4) **실제 API 스모크**: 비트겟 체결 REST · 바이낸스 체결 REST(선물→현물 폴백)
 */
import type { Contract, Ticker } from '../src/engine/types';
import {
  absorbTrade,
  filterWhaleRows,
  fmtTapeTime,
  fmtUsdShort,
  HUGE_WHALE_USD,
  summarizeWhales,
  sweepKey,
  thresholdLabel,
  DEFAULT_WHALE_THRESHOLD,
  type WhaleTrade,
} from '../src/engine/whaleTape';
import {
  BINANCE_WHALE_STREAMS,
  binanceStreamOffset,
  STABLE_BASES,
  baseOf,
  fetchBinanceRecentAggTrades,
  fetchBitgetRecentFills,
  FALLBACK_WHALE_SYMBOLS,
  parseBinanceAggTrade,
  parseBitgetFill,
  pickWhaleSymbols,
} from '../src/api/whaleTape';

let pass = 0;
const fails: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`✅ ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    fails.push(name);
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ *
 * 1) 고래 테이프 계산
 * ------------------------------------------------------------------ */
const trade = (patch: Partial<WhaleTrade>): WhaleTrade => ({
  id: patch.id ?? 't1',
  symbol: patch.symbol ?? 'BTCUSDT',
  base: patch.base ?? 'BTC',
  side: patch.side ?? 'buy',
  price: patch.price ?? 60_000,
  usd: patch.usd ?? 100_000,
  at: patch.at ?? 1_700_000_000_000,
  fills: patch.fills ?? 1,
});

check('금액 표기 — $142K', fmtUsdShort(142_000) === '$142K', fmtUsdShort(142_000));
check('금액 표기 — $1.2M', fmtUsdShort(1_200_000) === '$1.2M', fmtUsdShort(1_200_000));
check('금액 표기 — $2.5B', fmtUsdShort(2_500_000_000) === '$2.5B', fmtUsdShort(2_500_000_000));
check('금액 표기 — 소액', fmtUsdShort(999) === '$999' && fmtUsdShort(0) === '$0', `${fmtUsdShort(999)} / ${fmtUsdShort(0)}`);
check('기준 라벨', thresholdLabel(50_000) === '$50K+' && thresholdLabel(500_000) === '$500K+');
check('기본 기준은 $50K(실측 밀도 근거)', DEFAULT_WHALE_THRESHOLD === 50_000);

const t0 = Date.UTC(2026, 10, 27, 8, 4, 39);
check('테이프 시각 = KST HH:MM:SS', fmtTapeTime(t0) === '17:04:39', fmtTapeTime(t0));
check('잘못된 시각 표기', fmtTapeTime(0) === '--:--:--', fmtTapeTime(0));

check('묶음 키 = 심볼|방향', sweepKey({ symbol: 'ETHUSDT', side: 'sell' }) === 'ETHUSDT|sell');

// 분할 체결 묶기 — 같은 코인·같은 방향 2초 창
const a1 = trade({ id: 'a1', usd: 80_000, at: 1_000, price: 60_000 });
const a2 = trade({ id: 'a2', usd: 70_000, at: 2_200, price: 60_050 });
const merged = absorbTrade(a1, a2);
check('2초 안 같은 방향 → 한 줄로 합침', merged.fresh === false && merged.sweep.usd === 150_000, `${merged.sweep.usd}`);
check('묶음은 첫 id 유지(행이 새로 생기지 않음)', merged.sweep.id === 'a1', merged.sweep.id);
check('묶음 가격·시각·건수는 최신', merged.sweep.price === 60_050 && merged.sweep.at === 2_200 && merged.sweep.fills === 2);
const a3 = trade({ id: 'a3', usd: 10_000, at: 4_500 });
check('2초를 넘으면 새 줄', absorbTrade(merged.sweep, a3).fresh === true);
check('방향이 다르면 새 줄', absorbTrade(a1, trade({ side: 'sell', at: 1_200 })).fresh === true);
check('코인이 다르면 새 줄', absorbTrade(a1, trade({ symbol: 'ETHUSDT', base: 'ETH', at: 1_200 })).fresh === true);
check('경계(정확히 2초)는 합침', absorbTrade(trade({ at: 1_000 }), trade({ at: 3_000 })).fresh === false);

// 필터
const rows = [
  trade({ id: '1', base: 'BTC', usd: 600_000, at: 5_000, side: 'buy' }),
  trade({ id: '2', base: 'ETH', symbol: 'ETHUSDT', usd: 120_000, at: 4_000, side: 'sell' }),
  trade({ id: '3', base: 'SOL', symbol: 'SOLUSDT', usd: 55_000, at: 3_000, side: 'buy' }),
  trade({ id: '4', base: 'XRP', symbol: 'XRPUSDT', usd: 49_999, at: 2_000, side: 'sell' }),
];
check('금액 필터(이상)', filterWhaleRows(rows, { minUsd: 50_000, side: 'all', query: '' }).length === 3);
check('$100K 필터', filterWhaleRows(rows, { minUsd: 100_000, side: 'all', query: '' }).length === 2);
check('방향 필터', filterWhaleRows(rows, { minUsd: 50_000, side: 'sell', query: '' }).map((r) => r.base).join() === 'ETH');
check('검색(소문자)', filterWhaleRows(rows, { minUsd: 50_000, side: 'all', query: 'btc' }).map((r) => r.base).join() === 'BTC');
check('검색(공백)', filterWhaleRows(rows, { minUsd: 50_000, side: 'all', query: '   ' }).length === 3);

// 순매수 집계
const summary = summarizeWhales(rows);
check('매수/매도 합계', summary.buyUsd === 655_000 && summary.sellUsd === 169_999, `${summary.buyUsd}/${summary.sellUsd}`);
check('매수 비중', Math.abs(summary.buyRatio - 655_000 / 824_999) < 1e-9, summary.buyRatio.toFixed(4));
check('TOP3 = 총액 순', summary.top.map((c) => c.base).join() === 'BTC,ETH,SOL', summary.top.map((c) => c.base).join());
check('코인별 순매수 방향', summary.top[1].netUsd === -120_000 && summary.top[0].netUsd === 600_000);
check('초대형(50만달러) 건수', summary.huge === 1 && HUGE_WHALE_USD === 500_000, `${summary.huge}`);
check('관측 시작 시각', summary.since === 2_000, String(summary.since));
check('빈 입력은 중립 비율', summarizeWhales([]).buyRatio === 0.5 && summarizeWhales([]).top.length === 0);

/* ------------------------------------------------------------------ *
 * 2) 거래소 파서
 * ------------------------------------------------------------------ */
const bgFill = parseBitgetFill(
  { tradeId: '1510', price: '60100.5', size: '2', side: 'sell', ts: '1795767552083' },
  'BTCUSDT',
);
check(
  '비트겟 체결 파싱',
  !!bgFill && bgFill.side === 'sell' && bgFill.usd === 120_201 && bgFill.base === 'BTC' && bgFill.id === 'bg:1510',
  bgFill ? `${bgFill.side} $${bgFill.usd}` : 'null',
);
check('비트겟 잘못된 값은 버림', parseBitgetFill({ price: '0', size: '1', ts: '1' }, 'BTCUSDT') === null);
check('비트겟 side 누락은 매수', parseBitgetFill({ price: '10', size: '1', ts: '1' }, 'SUIUSDT')?.side === 'buy');

const bnBuy = parseBinanceAggTrade({ a: 11, p: '2500', q: '60', T: 1_700_000_000_000, m: false }, 'ETHUSDT');
const bnSell = parseBinanceAggTrade({ a: 12, p: '2500', q: '60', T: 1_700_000_000_000, m: true }, 'ETHUSDT');
check('바이낸스 매수 체결(m=false)', bnBuy?.side === 'buy' && bnBuy?.usd === 150_000, `${bnBuy?.side} $${bnBuy?.usd}`);
check('바이낸스 메이커 매수 → 공격자는 매도(m=true)', bnSell?.side === 'sell', String(bnSell?.side));
check('바이낸스 체결 id 고유', bnBuy?.id === 'bn:ETHUSDT:11', String(bnBuy?.id));
check('심볼 → 코인 이름', baseOf('BTCUSDT') === 'BTC' && baseOf('DOGEUSDT') === 'DOGE');

/* ------------------------------------------------------------------ *
 * 3) 종목 선정
 * ------------------------------------------------------------------ */
const mkContract = (symbol: string, asset: Contract['asset']): Contract => ({
  symbol,
  base: baseOf(symbol),
  asset,
  isRwa: asset === 'stock',
});
const contracts: Contract[] = [
  mkContract('BTCUSDT', 'crypto'),
  mkContract('ETHUSDT', 'crypto'),
  mkContract('SOLUSDT', 'crypto'),
  mkContract('SUIUSDT', 'crypto'),
  mkContract('NVDAUSDT', 'stock'),
  mkContract('XAUUSDT', 'metal'),
];
const tickers: Ticker[] = [
  { symbol: 'BTCUSDT', last: 60_000, change24h: 1, quoteVolume: 2_000_000_000, fundingRate: 0, high24h: 0, low24h: 0 },
  { symbol: 'ETHUSDT', last: 2_500, change24h: 1, quoteVolume: 900_000_000, fundingRate: 0, high24h: 0, low24h: 0 },
  { symbol: 'NVDAUSDT', last: 180, change24h: 1, quoteVolume: 800_000_000, fundingRate: 0, high24h: 0, low24h: 0 },
  { symbol: 'SOLUSDT', last: 150, change24h: 1, quoteVolume: 300_000_000, fundingRate: 0, high24h: 0, low24h: 0 },
  { symbol: 'SUIUSDT', last: 0.7, change24h: 1, quoteVolume: 100_000_000, fundingRate: 0, high24h: 0, low24h: 0 },
];
const picked = pickWhaleSymbols(contracts, tickers);
check('종목 선정: 코인만·거래대금 순', picked.join(',') === 'BTCUSDT,ETHUSDT,SOLUSDT,SUIUSDT', picked.join(','));
check('종목 선정: 주식선물 제외', !picked.includes('NVDAUSDT') && !picked.includes('XAUUSDT'));
const withStable: Contract[] = [...contracts, mkContract('USDCUSDT', 'crypto'), mkContract('FDUSDUSDT', 'crypto')];
const stableTickers = [
  ...tickers,
  { symbol: 'USDCUSDT', last: 1, change24h: 0, quoteVolume: 5_000_000_000, fundingRate: 0, high24h: 0, low24h: 0 },
  { symbol: 'FDUSDUSDT', last: 1, change24h: 0, quoteVolume: 4_000_000_000, fundingRate: 0, high24h: 0, low24h: 0 },
];
const pickedStable = pickWhaleSymbols(withStable, stableTickers);
check(
  '종목 선정: 스테이블코인 쌍 제외(거래대금 1위여도)',
  !pickedStable.includes('USDCUSDT') && !pickedStable.includes('FDUSDUSDT') && pickedStable[0] === 'BTCUSDT',
  pickedStable.join(','),
);
check('스테이블코인 목록', STABLE_BASES.has('USDC') && STABLE_BASES.has('FDUSD') && !STABLE_BASES.has('BTC'));
const many = Array.from({ length: 40 }, (_, i) => mkContract(`C${i}USDT`, 'crypto'));
const manyTickers = many.map((c, i) => ({
  symbol: c.symbol,
  last: 1,
  change24h: 0,
  quoteVolume: 1_000 - i,
  fundingRate: 0,
  high24h: 0,
  low24h: 0,
}));
check('종목 선정: 15개 상한', pickWhaleSymbols(many, manyTickers).length === 15);
check('종목 선정: 스캔 전에는 기본 목록', eq(pickWhaleSymbols([], []), FALLBACK_WHALE_SYMBOLS));
check('기본 목록에 대표 코인 포함', ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'SUIUSDT'].every((s) => FALLBACK_WHALE_SYMBOLS.includes(s)));
check(
  '바이낸스 현물 판정 시 선물 스트림 건너뛰기',
  binanceStreamOffset('spot') === 1 && binanceStreamOffset('futures') === 0 && binanceStreamOffset(null) === 0,
  `${binanceStreamOffset('spot')}/${binanceStreamOffset('futures')}/${binanceStreamOffset(null)}`,
);
check(
  '바이낸스 스트림 폴백 순서(선물 → 거래소 → 데이터 전용)',
  BINANCE_WHALE_STREAMS[0].url.startsWith('wss://fstream.binance.com') &&
    BINANCE_WHALE_STREAMS[1].url.startsWith('wss://stream.binance.com:9443') &&
    BINANCE_WHALE_STREAMS[2].url.startsWith('wss://data-stream.binance.vision'),
  BINANCE_WHALE_STREAMS.map((s) => s.url.split('/')[2]).join(' → '),
);

/* ------------------------------------------------------------------ *
 * 4) 실제 API 스모크 (가짜 데이터 없음)
 * ------------------------------------------------------------------ */
async function live() {
  const fills = await fetchBitgetRecentFills('BTCUSDT', 50);
  check('라이브 비트겟 체결 REST', fills.length >= 10 && fills.every((f) => f.usd > 0), `${fills.length}건 · 최근 $${Math.round(fills[0]?.usd ?? 0)}`);
  const biggest = fills.reduce((m, f) => Math.max(m, f.usd), 0);
  check('라이브 비트겟 체결 시각 최신', Date.now() - Math.max(...fills.map((f) => f.at)) < 5 * 60_000, `최대 $${Math.round(biggest)}`);

  const binance = await fetchBinanceRecentAggTrades('BTCUSDT', 50);
  check('라이브 바이낸스 체결 REST(선물→현물 폴백)', binance.length >= 10 && binance.every((f) => f.usd > 0), `${binance.length}건`);
  check(
    '라이브 바이낸스 체결에 매수·매도 모두',
    binance.some((f) => f.side === 'buy') && binance.some((f) => f.side === 'sell'),
    binance.slice(0, 20).filter((f) => f.side === 'buy').length + '/20 매수',
  );

}

live()
  .catch((e) => {
    fails.push('라이브 스모크');
    console.log(`❌ 라이브 스모크 — ${e instanceof Error ? e.message : e}`);
  })
  .finally(() => {
    console.log(`\n${fails.length === 0 ? '✅ 실시간 기능 검증 통과' : `❌ 실패 ${fails.length}건`} (${pass}개 확인)`);
    if (fails.length) {
      console.log(fails.join('\n'));
      process.exitCode = 1;
    }
  });
