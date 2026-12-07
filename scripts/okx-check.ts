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

console.log(`\nOKX 어댑터·인텔리전스 검증: ${pass}/${pass + fails.length} 통과`);
if (fails.length) {
  console.log('실패:', fails.join(' · '));
  process.exit(1);
}
