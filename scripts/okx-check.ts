/**
 * OKX 어댑터 · 인텔리전스 단위 검증
 *
 *  1) 심볼 변환 — COTA(`BTCUSDT`) ⇄ OKX(`BTC-USDT-SWAP`)
 *  2) 호가 스펙 변환 — tickSz → {pricePlace, priceEndStep}
 *  3) 펀딩 — 8시간 환산 · APR · 극단 판정 · 카운트다운
 *  4) 롱숏 요약 — 편향·엇갈림 판정
 *  5) 오더북 — 불균형·벽·스프레드
 *  6) 고래 심리 점수 · 추정 롱 비중 경계
 *  7) 실 API — 계약·캔들(시간 오름차순·마감봉)·티커·펀딩·오더북·OI
 */
import {
  estimateLongSharePct,
  fetchCandles,
  fetchCandlesBar,
  fetchContracts,
  fetchFundingOne,
  fetchOpenInterestBoard,
  fetchOrderBook,
  fetchTickers,
  tickOf,
  toInstId,
  toSymbol,
} from '../src/api/okx';
import {
  biasOf,
  countdownText,
  funding8h,
  fundingApr,
  imbalanceNote,
  isExtremeFunding,
  longShare,
  summarizeBook,
  summarizeLongShort,
  whaleScore,
} from '../src/engine/okxIntel';
import {
  matchesSpikeFilter,
  oiChangePct,
  pctChange,
  spikeMetrics,
  spikeScore,
  volumeMultiple,
} from '../src/engine/spikeRadar';
import { labLevels, maxDrawdown, resolveLabTrade, runLab, summarizeLab, type LabTrade } from '../src/engine/backtestLab';
import { buildHeatCells, heatSectorOf, heatTone, layoutTreemap } from '../src/engine/heatmap';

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

/* 1) 심볼 */
check('심볼 변환: BTCUSDT → BTC-USDT-SWAP', toInstId('BTCUSDT') === 'BTC-USDT-SWAP');
check('심볼 변환: 1INCHUSDT', toInstId('1INCHUSDT') === '1INCH-USDT-SWAP');
check('심볼 변환: instId → 심볼', toSymbol('BTC-USDT-SWAP') === 'BTCUSDT');
check('심볼 변환: 이미 instId 면 그대로', toInstId('ETH-USDT-SWAP') === 'ETH-USDT-SWAP');

/* 2) 호가 */
check('호가: 0.1 → 자리수1·스텝1', JSON.stringify(tickOf('0.1')) === JSON.stringify({ decimals: 1, step: 1 }));
check('호가: 0.0005 → 자리수4·스텝5', JSON.stringify(tickOf('0.0005')) === JSON.stringify({ decimals: 4, step: 5 }));
check('호가: 0.00010 → 자리수4·스텝1', JSON.stringify(tickOf('0.00010')) === JSON.stringify({ decimals: 4, step: 1 }));
check('호가: 1 → 자리수0·스텝1', JSON.stringify(tickOf('1')) === JSON.stringify({ decimals: 0, step: 1 }));

/* 3) 펀딩 */
check('펀딩: 4시간 주기 → 8시간 환산 2배', Math.abs(funding8h(0.01, 4) - 0.02) < 1e-9);
check('펀딩: APR = 8h × 3 × 365', Math.abs(fundingApr(0.01, 8) - 0.01 * 3 * 365) < 1e-9);
check('펀딩: 0.05%(8h) 극단', isExtremeFunding(0.05, 8) && isExtremeFunding(0.1, 4));
check('펀딩: 0.04% 는 극단 아님', !isExtremeFunding(0.04, 8));
check('펀딩: 카운트다운 표기', countdownText(Date.now() + 3_600_000 + 120_000).includes('시간'), countdownText(Date.now() + 3_600_000));
check('펀딩: 남은 시간 0 이면 0초', countdownText(Date.now() - 1000, Date.now()).includes('0'));

/* 4) 롱숏 */
check('롱숏: 1.3 → 롱 편향', biasOf(1.3) === 'long');
check('롱숏: 0.6 → 숏 편향', biasOf(0.6) === 'short');
check('롱숏: 1.02 → 균형', biasOf(1.02) === 'balanced');
check('롱숏: 롱 비중 50% 경계', Math.abs(longShare(1) - 50) < 1e-9);
check('롱숏: 비율 2 → 롱 66.7%', Math.abs(longShare(2) - 66.666) < 0.01);
const diverged = summarizeLongShort(
  [{ at: 1, ratio: 1.6 }, { at: 2, ratio: 1.8 }],
  [{ at: 1, ratio: 1.5 }, { at: 2, ratio: 0.7 }],
);
check('롱숏: 개미 롱 · 고래 숏 → 엇갈림', diverged.divergence && /엇갈림|역추세/.test(diverged.note), diverged.note);
const agreed = summarizeLongShort([{ at: 2, ratio: 1.5 }], [{ at: 2, ratio: 1.6 }]);
check('롱숏: 둘 다 롱 → 엇갈림 아님', !agreed.divergence && /롱 우위/.test(agreed.note), agreed.note);

/* 5) 오더북 */
const bids = [
  { price: 100, size: 1, usd: 100 },
  { price: 99.9, size: 1, usd: 99.9 },
  { price: 99.8, size: 30, usd: 2994 },
  { price: 99.7, size: 1, usd: 99.7 },
  { price: 99.6, size: 1, usd: 99.6 },
];
const asks = [
  { price: 100.1, size: 10, usd: 1001 },
  { price: 100.2, size: 1, usd: 100.2 },
  { price: 100.3, size: 1, usd: 100.3 },
  { price: 100.4, size: 1, usd: 100.4 },
  { price: 100.5, size: 1, usd: 100.5 },
  { price: 100.6, size: 1_000, usd: 100600 },
];
const book = summarizeBook(bids, asks, 10, 3);
check('오더북: 스프레드 0.1%', Math.abs(book.spreadPct - 0.1) < 0.02, String(book.spreadPct));
check('오더북: 매도 우위(음수)', book.imbalance < -0.9, String(book.imbalance));
check('오더북: 가장 큰 벽 = 매도', book.topWall?.side === 'ask' && book.topWall.usd === 100600, JSON.stringify(book.topWall));
check('오더북: 해석 문장', /매도 벽/.test(imbalanceNote(book.imbalance)));
check('오더북: 잔량 균형이면 중립 문장', /비슷/.test(imbalanceNote(0.02)));

/* 6) 심리 점수 */
const bullish = whaleScore({ accountLongPct: 70, positionLongPct: 72, takerDelta: 0.5, priceChangePct: 6, oiChangePct: 4 });
const bearish = whaleScore({ accountLongPct: 30, positionLongPct: 28, takerDelta: -0.5, priceChangePct: -6, oiChangePct: 4 });
check('심리: 롱 우위 점수 > 숏 우위 점수', bullish.score > 0 && bearish.score < 0, `${bullish.score} / ${bearish.score}`);
check('심리: 점수 범위 -100~100', Math.abs(bullish.score) <= 100 && Math.abs(bearish.score) <= 100);
check('심리: 라벨 한글', /우위|중립/.test(bullish.label), bullish.label);
const est = estimateLongSharePct({ funding8h: -0.2, change24h: -12, takerDelta: -1 });
const est2 = estimateLongSharePct({ funding8h: 0.2, change24h: 12, takerDelta: 1 });
check('추정 롱 비중: 15~85 경계', est >= 15 && est2 <= 85, `${est} ~ ${est2}`);
check('추정 롱 비중: 약세 조건이 더 낮다', est < 50 && est2 > 50);

/* 7) 실 API */
const contracts = await fetchContracts();
check(
  '실 API: 계약 목록(USDT 무기한 · 주식 제외)',
  contracts.length > 100 && contracts.every((c) => /USDT$/.test(c.symbol) && c.asset === 'crypto'),
  `${contracts.length}종목`,
);
check('실 API: 주식·지수 상품 제외', !contracts.some((c) => /^(SKHYNIX|AAPL|US100|CSOP)/.test(c.base)), 'SKHYNIX·AAPL·US100 없음');
const btc = contracts.find((c) => c.symbol === 'BTCUSDT');
check('실 API: BTC 계약 스펙', !!btc && (btc.decimals ?? 99) <= 8 && (btc.minTradeNum ?? 0) > 0, JSON.stringify({ d: btc?.decimals, step: btc?.priceEndStep, min: btc?.minTradeNum, vp: btc?.volumePlace }));

const tickers = await fetchTickers();
check('실 API: 티커', tickers.length > 100 && tickers.every((t) => t.last > 0), `${tickers.length}종목`);
const btcTicker = tickers.find((t) => t.symbol === 'BTCUSDT');
check('실 API: BTC 거래대금 > $100M', (btcTicker?.quoteVolume ?? 0) > 100_000_000, `$${Math.round((btcTicker?.quoteVolume ?? 0) / 1e6)}M`);

const candles = await fetchCandles('BTCUSDT', '1H', 200);
const ascending = candles.every((c, i) => i === 0 || c.t > candles[i - 1].t);
check('실 API: 캔들 200봉 · 시간 오름차순', candles.length === 200 && ascending, `${candles.length}봉`);
check('실 API: 캔들 가격 유효', candles.every((c) => c.h >= c.l && c.c > 0));
const long150 = await fetchCandles('BTCUSDT', '1H', 450);
check('실 API: 450봉 페이지네이션', long150.length >= 400, `${long150.length}봉`);

const funding = await fetchFundingOne('BTCUSDT', true);
check('실 API: 펀딩', !!funding && Number.isFinite(funding.rate) && funding.nextUpdate > 0, JSON.stringify(funding));
const oi = await fetchOpenInterestBoard();
check('실 API: OI 전 종목', oi.size > 100 && (oi.get('BTCUSDT') ?? 0) > 0, `${oi.size}종목`);
const bookLive = await fetchOrderBook('BTCUSDT', 20);
check(
  '실 API: 오더북(매수<매도)',
  bookLive.bids.length > 0 && bookLive.asks.length > 0 && bookLive.bids[0].price < bookLive.asks[0].price,
  `bid ${bookLive.bids[0]?.price} / ask ${bookLive.asks[0]?.price}`,
);

/* 8) v1.1.0 신규 — 스파이크 엔진 */
check('스파이크: 변화율 계산', Math.abs(pctChange(100, 103) - 3) < 1e-9 && pctChange(0, 5) === 0);
const baseBar = { t: 0, o: 100, h: 101, l: 99, c: 100, v: 100 };
const volCandles = Array.from({ length: 13 }, (_, i) => ({ ...baseBar, t: i * 300_000, v: 100, c: 100 + i * 0.1 }));
volCandles[volCandles.length - 1] = { ...volCandles[volCandles.length - 1], v: 150 };
const lastT = volCandles[volCandles.length - 1].t;
// 1분 경과(봉 5분의 20%) — 150 → 환산 750 → 평균 100 대비 7.5배
const vmFull = volumeMultiple(volCandles, '5m', lastT + 300_000);
const vmPartial = volumeMultiple(volCandles, '5m', lastT + 60_000);
check('스파이크: 봉 마감 기준 거래량 1.5배', Math.abs(vmFull - 1.5) < 1e-6, String(vmFull));
check('스파이크: 형성 중 봉은 시간 비율 환산', Math.abs(vmPartial - 7.5) < 1e-6, String(vmPartial));
check('스파이크: OI 변화 10초 미만이면 null', oiChangePct({ at: 1_000, oi: 100 }, { at: 5_000, oi: 105 }) === null);
check('스파이크: OI 변화율', Math.abs((oiChangePct({ at: 0, oi: 100 }, { at: 60_000, oi: 104 }) ?? 0) - 4) < 1e-9);
const baseMetrics = { change5m: 1.5, change15m: 1.8, volMultiple: 3, oiChangePct: 2.5 };
const spikeUp = spikeScore(baseMetrics);
const spikeDown = spikeScore({ ...baseMetrics, change5m: -1.5, change15m: -1.8, oiChangePct: -2.5 });
check('스파이크: 급등 점수 90~100', spikeUp.score >= 90 && spikeUp.direction === 'up', `${spikeUp.score} ${spikeUp.label}`);
check('스파이크: 급락 방향·점수 대칭', spikeDown.direction === 'down' && Math.abs(spikeDown.score - spikeUp.score) <= 1, `${spikeDown.score}`);
check('스파이크: 잡음은 관찰', spikeScore({ change5m: 0.05, change15m: 0.02, volMultiple: 1, oiChangePct: null }).score < 30);
check('스파이크: 점수 0~100 경계', spikeScore({ change5m: 99, change15m: 99, volMultiple: 999, oiChangePct: 999 }).score === 100);
check(
  '스파이크: 필터(급등/급락/거래량3x)',
  matchesSpikeFilter('up', { score: 60, direction: 'up', volMultiple: 1 }) &&
    !matchesSpikeFilter('up', { score: 60, direction: 'down', volMultiple: 1 }) &&
    matchesSpikeFilter('volume', { score: 5, direction: 'up', volMultiple: 3.2 }) &&
    matchesSpikeFilter('all', { score: 5, direction: 'up', volMultiple: 1 }) &&
    !matchesSpikeFilter('down', { score: 5, direction: 'down', volMultiple: 1 }),
);
const metricsLive = spikeMetrics(
  volCandles,
  [],
  lastT + 300_000,
  null,
);
check('스파이크: 15m 캔들 없으면 5m 3봉으로 합성', Math.abs(metricsLive.change15m - pctChange(volCandles[9].c, volCandles[12].c)) < 1e-9, String(metricsLive.change15m));

/* 9) v1.1.0 신규 — 백테스트 랩 */
const levels = labLevels(100, 'long', 4, 2);
check('랩: 손절 = 진입 − 4%', Math.abs(levels.stop - 96) < 1e-9 && Math.abs(levels.target - 108) < 1e-9, JSON.stringify(levels));
const shortLevels = labLevels(100, 'short', 5, 3);
check('랩: 숏 손절·목표 반대 방향', shortLevels.stop > 100 && shortLevels.target < 100);
const labCandles = [
  { t: 0, o: 100, h: 100, l: 100, c: 100, v: 1 },
  { t: 1, o: 100, h: 106, l: 99, c: 101, v: 1 },
  { t: 2, o: 101, h: 112, l: 97, c: 108, v: 1 },
];
const winTrade = resolveLabTrade(labCandles, 0, 'long', 100, 95, 110, 5);
check('랩: 목표 도달 → win 2R', winTrade.result === 'win' && Math.abs(winTrade.r - 2) < 1e-9, JSON.stringify(winTrade));
const lossTrade = resolveLabTrade([
  { t: 0, o: 100, h: 100, l: 100, c: 100, v: 1 },
  { t: 1, o: 100, h: 101, l: 94, c: 95, v: 1 },
], 0, 'long', 100, 95, 110, 5);
check('랩: 손절 → -1R', lossTrade.result === 'loss' && lossTrade.r === -1);
const bothTrade = resolveLabTrade([
  { t: 0, o: 100, h: 100, l: 100, c: 100, v: 1 },
  { t: 1, o: 100, h: 112, l: 94, c: 100, v: 1 },
], 0, 'long', 100, 95, 110, 5);
check('랩: 같은 봉 손절·목표 동시 → 손절 우선', bothTrade.result === 'loss');
const openTrade = resolveLabTrade([
  { t: 0, o: 100, h: 100, l: 100, c: 100, v: 1 },
  { t: 1, o: 100, h: 101, l: 99, c: 100, v: 1 },
], 0, 'long', 100, 95, 110, 5);
check('랩: 미청산은 open', openTrade.result === 'open' && openTrade.r === 0);
const fakeTrades: LabTrade[] = [
  { strategyId: 'x', strategy: '테스트', side: 'long', entryIdx: 1, exitIdx: 2, entry: 100, stop: 96, target: 108, exit: 108, result: 'win', r: 2, at: 1, bars: 1 },
  { strategyId: 'x', strategy: '테스트', side: 'long', entryIdx: 3, exitIdx: 4, entry: 100, stop: 96, target: 108, exit: 96, result: 'loss', r: -1, at: 2, bars: 1 },
  { strategyId: 'x', strategy: '테스트', side: 'short', entryIdx: 5, exitIdx: 6, entry: 100, stop: 104, target: 92, exit: 92, result: 'win', r: 2, at: 3, bars: 1 },
  { strategyId: 'x', strategy: '테스트', side: 'long', entryIdx: 7, exitIdx: null, entry: 100, stop: 96, target: 108, exit: null, result: 'open', r: 0, at: 4, bars: 0 },
];
const labStats = summarizeLab(fakeTrades, 0.12, 4);
check('랩: 승률 66.7% · 3건 집계', labStats.n === 3 && Math.abs(labStats.winRate - 66.6667) < 0.01, `${labStats.winRate.toFixed(2)}%`);
check('랩: 기대값 = 1R', Math.abs(labStats.expectancy - 1) < 1e-9, String(labStats.expectancy));
check('랩: MDD 1R', Math.abs(labStats.mdd - 1) < 1e-9, String(labStats.mdd));
check('랩: 진행중 1건 분리', labStats.opens === 1);
check('랩: 손익비 2', Math.abs(labStats.avgWinR / labStats.avgLossR - 2) < 1e-9);
check('랩: MDD 계산(2R 상승 후 3R 하락)', maxDrawdown([{ at: 1, cumR: 2 }, { at: 2, cumR: 1 }, { at: 3, cumR: -1 }]) === 3);

/* 10) v1.1.0 신규 — 히트맵 */
check('히트맵: 섹터 매핑(AI·밈·L1/L2·DeFi)', heatSectorOf('FET') === 'ai' && heatSectorOf('DOGE') === 'meme' && heatSectorOf('ARB') === 'l1l2' && heatSectorOf('UNI') === 'defi' && heatSectorOf('BTC') === 'major', `${heatSectorOf('FET')}/${heatSectorOf('ARB')}`);
const heatCells = buildHeatCells(
  [
    { symbol: 'BTCUSDT', last: 100, change24h: 2, quoteVolume: 1_000, fundingRate: 0.01, high24h: 100, low24h: 100 },
    { symbol: 'PEPEUSDT', last: 0.001, change24h: -5, quoteVolume: 100, fundingRate: 0, high24h: 0.001, low24h: 0.001 },
    { symbol: 'ZEROUSDT', last: 1, change24h: 0, quoteVolume: 0, fundingRate: 0, high24h: 1, low24h: 1 },
  ],
  'meme',
);
check('히트맵: 섹터 필터·거래대금 0 제외', heatCells.length === 1 && heatCells[0].base === 'PEPE', JSON.stringify(heatCells.map((c) => c.base)));
const toneUp = heatTone(6);
const toneDown = heatTone(-6);
const toneFlat = heatTone(0);
check('히트맵: 상승·하락 색 구분', toneUp.bg !== toneDown.bg && toneFlat.intensity === 0, `${toneUp.bg} / ${toneDown.bg}`);
check('히트맵: 강도 0~1', heatTone(100).intensity === 1 && heatTone(-100).intensity === 1);
const tiles = layoutTreemap(
  Array.from({ length: 40 }, (_, i) => ({ key: `C${i}`, weight: 1000 - i * 20 })),
  100,
  120,
);
const inBounds = tiles.every((t) => t.x >= -1e-6 && t.y >= -1e-6 && t.x + t.w <= 100 + 1e-6 && t.y + t.h <= 120 + 1e-6);
const area = tiles.reduce((sum, t) => sum + t.w * t.h, 0);
check('히트맵: 트리맵 40타일 · 경계 안', tiles.length === 40 && inBounds);
check('히트맵: 타일 면적 합 = 전체', Math.abs(area - 100 * 120) < 1, area.toFixed(2));
const overlap = tiles.some((a, i) =>
  tiles.some((b, j) => j > i && a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6),
);
check('히트맵: 타일 겹침 없음', !overlap);

/* 11) 실 OKX 데이터 — 5m 캔들 · 500봉 백테스트 */
const c5 = await fetchCandlesBar('BTCUSDT', '5m', 24);
check('실 API: 5m 캔들 24봉 오름차순', c5.length === 24 && c5.every((c, i) => i === 0 || c.t > c5[i - 1].t), `${c5.length}봉`);
const c15 = await fetchCandlesBar('BTCUSDT', '15m', 16);
check('실 API: 15m 캔들(최소 20봉)', c15.length >= 16 && c15.every((c, i) => i === 0 || c.t > c15[i - 1].t), `${c15.length}봉`);
const liveMetrics = spikeMetrics(c5, c15, Date.now(), 0.4);
check('실 API: 스파이크 지표 유한값', Number.isFinite(liveMetrics.change5m) && Number.isFinite(liveMetrics.change15m) && liveMetrics.volMultiple > 0, `5m ${liveMetrics.change5m.toFixed(2)}% · ${liveMetrics.volMultiple.toFixed(2)}x`);
const labCandlesLive = await fetchCandlesBar('BTCUSDT', '4H', 500, { closedOnly: true });
const lab = runLab(labCandlesLive, '4H', { strategyIds: ['sweep-ob', 'break-retest-20', 'supertrend-donchian'], stopPct: 4.5, targetR: 2 }, 'BTCUSDT');
check('실 API: 500봉 백테스트(마감봉) 실행', lab.bars >= 400 && lab.trades.length > 0, `${lab.bars}봉 · ${lab.trades.length}건`);
check(
  '실 API: 백테스트 통계 유한값',
  Number.isFinite(lab.stats.expectancy) && Number.isFinite(lab.stats.mdd) && lab.stats.mdd >= 0 && lab.curve.length === lab.stats.n,
  `승률 ${lab.stats.winRate.toFixed(1)}% · 기대값 ${lab.stats.expectancy.toFixed(2)}R · MDD ${lab.stats.mdd.toFixed(2)}R · ${lab.stats.n}건`,
);
check(
  '랩: 손절·수수료 반영',
  lab.trades.every((t) => t.result === 'open' || (t.side === 'long' ? t.stop < t.entry && t.target > t.entry : t.stop > t.entry && t.target < t.entry)) &&
    lab.trades.filter((t) => t.result === 'loss').every((t) => t.r < -1),
  `수수료 ${lab.feePct}%`,
);

console.log(`\nOKX 어댑터·인텔리전스 검증: ${pass}/${pass + fails.length} 통과`);
if (fails.length) {
  console.log('실패:', fails.join(' · '));
  process.exit(1);
}
