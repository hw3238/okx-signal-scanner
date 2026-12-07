/**
 * 🪙 알트 전용 유니버스 검증 (v1.6.8)
 *   실행: npm run check:alt
 *
 *  1) 주요 코인 20종(MAJOR_COINS)과 주력 3종(PRIORITY_COINS)이 빠지는가
 *  2) 24h 거래대금 $1,000,000 미만은 빠지고, 정확히 $1M 은 통과하는가(경계)
 *  3) 주식 선물·FX/RWA·스테이블 페어가 빠지는가
 *  4) 거래대금 내림차순 상위 50개까지만 남는가 / 50개 미만이면 통과분 전부인가
 *  5) limit 인자 · 같은 심볼 중복 · 계약 목록 순서와 무관한가
 *  6) 메인 유니버스(pickUniverse)가 이번 변경으로 달라지지 않았는가(주력 3종 + 거래대금 상위 36)
 */
import type { Contract, Ticker } from '../src/engine/types';
import {
  ALT_MIN_QUOTE_VOLUME,
  ALT_TOP_N,
  MAJOR_COINS,
  PRIORITY_COINS,
  pickAltUniverse,
  pickUniverse,
} from '../src/engine/universe';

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

const contract = (symbol: string, over: Partial<Contract> = {}): Contract => ({
  symbol,
  base: symbol.replace(/USDT$/, '').replace(/STOCK$/, ''),
  asset: 'crypto',
  isRwa: false,
  ...over,
});

const ticker = (symbol: string, quoteVolume: number): Ticker => ({
  symbol,
  last: 1,
  change24h: 0,
  quoteVolume,
  fundingRate: 0,
  high24h: 1,
  low24h: 1,
});

/* ---------- 1) 주요 코인·주력 코인 제외 ---------- */
{
  const contracts = [...MAJOR_COINS, ...PRIORITY_COINS].map((s) => contract(s));
  const tickers = contracts.map((c) => ticker(c.symbol, 500_000_000));
  const picked = pickAltUniverse(contracts, tickers);
  check('주요 코인 20종 + 주력 3종은 전부 제외', picked.length === 0, picked.map((c) => c.symbol).join(','));

  const withAlt = [...contracts, contract('PEPEUSDT')];
  const picked2 = pickAltUniverse(withAlt, [...tickers, ticker('PEPEUSDT', 46_000_000)]);
  check('주요 코인은 빠지고 밈 알트만 남는다', picked2.length === 1 && picked2[0].symbol === 'PEPEUSDT', picked2.map((c) => c.symbol).join(','));
}

/* ---------- 2) $1M 유동성 컷 (경계 포함) ---------- */
{
  const contracts = [contract('AAAUSDT'), contract('BBBUSDT'), contract('CCCUSDT')];
  const tickers = [
    ticker('AAAUSDT', ALT_MIN_QUOTE_VOLUME - 1),
    ticker('BBBUSDT', ALT_MIN_QUOTE_VOLUME),
    ticker('CCCUSDT', 2 * ALT_MIN_QUOTE_VOLUME),
  ];
  const picked = pickAltUniverse(contracts, tickers);
  check(
    '거래대금 $1M 미만 제외 · 정확히 $1M 은 통과',
    picked.length === 2 && picked.every((c) => c.symbol !== 'AAAUSDT'),
    picked.map((c) => c.symbol).join(','),
  );
  check('거래대금 상위 순으로 정렬', picked[0]?.symbol === 'CCCUSDT' && picked[1]?.symbol === 'BBBUSDT', picked.map((c) => c.symbol).join(','));

  const noTicker = pickAltUniverse([contract('NOVOLUSDT')], []);
  check('티커가 없는 종목은 거래대금 0 → 제외', noTicker.length === 0, `${noTicker.length}개`);
}

/* ---------- 3) 주식·FX·RWA·스테이블 제외 ---------- */
{
  const contracts = [
    contract('TSLAUSDT', { isRwa: true }),
    contract('NVDAUSDT'),
    contract('SNDKSTOCKUSDT'),
    contract('XAUUSDT', { asset: 'fx' }),
    contract('EURUSDUSDT', { asset: 'fx' }),
    contract('CLUSDT', { asset: 'fx' }),
    contract('USDCUSDT'),
    contract('FDUSDUSDT'),
    contract('WIFUSDT'),
  ];
  const tickers = contracts.map((c) => ticker(c.symbol, 50_000_000));
  const picked = pickAltUniverse(contracts, tickers);
  check(
    '주식 선물·FX/RWA·스테이블 제외, 코인 알트만 남는다',
    picked.length === 1 && picked[0].symbol === 'WIFUSDT',
    picked.map((c) => c.symbol).join(','),
  );
}

/* ---------- 4) 최대 50개 / 50개 미만이면 전부 ---------- */
{
  const many: Contract[] = [];
  const manyTickers: Ticker[] = [];
  for (let i = 0; i < 70; i += 1) {
    const symbol = `ALT${String(i).padStart(3, '0')}USDT`;
    many.push(contract(symbol));
    manyTickers.push(ticker(symbol, 2_000_000 + i * 1_000));
  }
  const picked = pickAltUniverse(many, manyTickers);
  check(`거래대금 상위 ${ALT_TOP_N}개까지만`, picked.length === ALT_TOP_N, `${picked.length}개`);
  check('가장 얇은 두 종목은 잘린다', !picked.some((c) => c.symbol === 'ALT000USDT' || c.symbol === 'ALT001USDT'));
  check('가장 두꺼운 종목이 첫 번째', picked[0]?.symbol === 'ALT069USDT', picked[0]?.symbol ?? '-');

  const few = many.slice(0, 12);
  const fewTickers = manyTickers.slice(0, 12);
  const pickedFew = pickAltUniverse(few, fewTickers);
  check('$1M 이상이 50개 미만이면 통과분 전부', pickedFew.length === 12, `${pickedFew.length}개`);

  const limited = pickAltUniverse(many, manyTickers, 10);
  check('limit 인자(10)를 따른다', limited.length === 10, `${limited.length}개`);
}

/* ---------- 5) 중복·순서 무관 ---------- */
{
  const contracts = [contract('ZZZUSDT'), contract('YYYUSDT'), contract('ZZZUSDT'), contract('XXXUSDT')];
  const tickers = [ticker('ZZZUSDT', 9_000_000), ticker('YYYUSDT', 5_000_000), ticker('XXXUSDT', 3_000_000)];
  const picked = pickAltUniverse(contracts, tickers);
  check(
    '같은 심볼 중복 없이 거래대금 순',
    picked.length === 3 && picked.map((c) => c.symbol).join(',') === 'ZZZUSDT,YYYUSDT,XXXUSDT',
    picked.map((c) => c.symbol).join(','),
  );
}

/* ---------- 6) 메인 유니버스는 그대로 ---------- */
{
  const contracts = [
    contract('BTCUSDT'),
    contract('ETHUSDT'),
    contract('SOLUSDT'),
    ...Array.from({ length: 60 }, (_, i) => contract(`M${String(i).padStart(2, '0')}USDT`)),
  ];
  const tickers = contracts.map((c, i) => ticker(c.symbol, c.symbol === 'SOLUSDT' ? 1 : 10_000_000 - i * 1_000));
  const main = pickUniverse(contracts, tickers);
  check('메인 유니버스 = 주력 3종 + 거래대금 상위 36', main.length === 3 + 36 && main[0].symbol === 'BTCUSDT' && main[1].symbol === 'ETHUSDT' && main[2].symbol === 'SOLUSDT', `${main.length}개`);
  const alt = pickAltUniverse(contracts, tickers);
  check('알트 유니버스에는 BTC·ETH·SOL 이 없다', !alt.some((c) => ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'].includes(c.symbol)));
  // 메인(거래대금 상위 36)과 알트(상위 50)는 일부 종목이 겹칠 수 있다 — 다른 것은 '주요 코인 포함 여부'다.
  check('알트 유니버스 첫 종목은 주요 코인이 아닌 거래대금 1위', alt[0]?.symbol === 'M00USDT', alt[0]?.symbol ?? '-');
}

console.log('');
console.log(`알트 유니버스 검증: ${pass}/${pass + fails.length} 통과`);
if (fails.length) {
  console.log(`실패: ${fails.join(' | ')}`);
  process.exit(1);
}
