/**
 * 🤖 자동매매 감시 시그널 — 스캐너 무조건 노출 검증 (v1.6.4)
 *   실행: npm run check:armed
 *
 *  1) 감시 중인 시그널이 **최소 손익비 미만**이어도(1.2R < 스캐너 1.5R) 목록에 남는가
 *  2) 스캔 목록에 **없는 심볼**(거래대금 순위 변동으로 유니버스 밖)도 감시 목록+실시간 시세로 복원되는가
 *  3) 종료된(state win/loss) 시그널이어도 '진행중만' 필터를 통과하는가
 *  4) 사용자가 직접 좁힌 범위(검색어 · 자산 '주식선물' · 타임프레임)는 감시 카드에도 적용되는가
 *  5) 감시 카드가 목록 **맨 위**(첫 페이지)에 오는가 · 같은 시그널이 두 번 그려지지 않는가
 *  6) 만료된 감시 항목은 빠지는가 · 복원 카드의 가격·손익비·진행도가 감시 목록과 같은가
 *  7) 감시 목록(ArmedPlan)에 스캐너 복원용 표시 정보(tf·asset·전략·태그)가 실리는가
 */
import type { Signal } from '../src/engine/types';
import { DEFAULTS, planAutoOrder, toArmedPlan, type ArmedPlan, type AutoTradeConfig } from '../src/lib/autotrade';
import {
  ARMED_BADGE,
  armedRowsOf,
  buildArmedDisplays,
  buildScannerRows,
  matchesQuery,
  planTf,
  queryTerms,
  scanRowsOf,
  sortRows,
  type ScannerFilter,
} from '../src/lib/scannerView';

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

const NOW = Date.UTC(2026, 11, 3, 10, 0, 0);
/** 봉 마감 시각 기준 (1H) */
const DETECTED = NOW - 30 * 60_000;

function mkSignal(o: Partial<Signal> & Pick<Signal, 'symbol' | 'side'>): Signal {
  const base = o.symbol.replace(/USDT$/, '');
  const entry = o.entry ?? 100;
  const stop = o.stop ?? (o.side === 'long' ? entry * 0.98 : entry * 1.02);
  const target = o.target ?? (o.side === 'long' ? entry * 1.04 : entry * 0.96);
  return {
    id: `${o.symbol}|${o.tf ?? '1H'}|${o.side}|${o.detectedAt ?? DETECTED}`,
    symbol: o.symbol,
    base,
    asset: o.asset ?? 'crypto',
    tf: o.tf ?? '1H',
    side: o.side,
    strategyId: 'sweep-ob',
    strategyName: '유동성 스윕 + 오더블록 리테스트',
    strategyShort: '스윕·OB',
    star: 5,
    entry,
    stop,
    target,
    eq: entry,
    rr: o.rr ?? 2,
    remainingRR: 2,
    currentR: 0,
    price: o.price ?? entry,
    changePct: o.changePct ?? 0,
    progress: 0,
    state: o.state ?? 'open',
    detectedAt: o.detectedAt ?? DETECTED,
    barsSince: 1,
    winRate: o.winRate ?? 62,
    winRateBasis: 'bench',
    strategyExp: 0.44,
    strategyRR: o.rr ?? 2,
    leverage: 10,
    levRoi: 0,
    candles: o.candles ?? [],
    detectedIdx: 0,
    tags: o.tags ?? ['유동성 스윕'],
    fundingRate: 0,
    quoteVolume: 50_000_000,
    decimals: 4,
    ...o,
  } as Signal;
}

const CONFIG: AutoTradeConfig = { ...DEFAULTS, enabled: true, autoEntry: true, minRR: 1.2, entryTtlMin: 240 };

/** 시그널 → 실제 감시 항목(앱에서 만들어지는 그대로) */
function mkPlan(signal: Signal, entry: number): ArmedPlan {
  const plan = planAutoOrder({
    signal: { ...signal, entry },
    seed: 1000,
    config: CONFIG,
    leverage: 10,
    spec: { minTradeNum: 0.01, volumePlace: 2, minTradeUsdt: 5, sizeMultiplier: 0.01, maxLever: 50 },
    available: 900,
  });
  return toArmedPlan({ signal: { ...signal, entry }, plan, now: NOW, ttlMin: 240 });
}

const baseFilter: ScannerFilter = {
  onlyOpen: true,
  asset: 'all',
  tf: 'all',
  minRR: 1.5, // 스캐너 기본값
  stockMinRR: 1.2,
  terms: [],
};

/* ------------------------------------------------------------------ *
 * 0) 기준선 — 필터만으로는 감시 시그널이 사라지는 상황을 먼저 확인
 * ------------------------------------------------------------------ */
const lowRR = mkSignal({ symbol: 'WLDUSDT', side: 'long', entry: 0.25, stop: 0.24, target: 0.2875, rr: 1.2 });
const okRR = mkSignal({ symbol: 'BTCUSDT', side: 'long', entry: 61000, stop: 57950, target: 67000, rr: 2 });
const fourHour = mkSignal({ symbol: 'ETHUSDT', side: 'short', entry: 3000, stop: 3060, target: 2880, rr: 2, tf: '4H' });
const stock = mkSignal({ symbol: 'NVDAUSDT', side: 'long', asset: 'stock', entry: 180, stop: 176, target: 188, rr: 1.3 });

const scanSignals = [lowRR, okRR, fourHour, stock];
const noArmed = scanRowsOf(scanSignals, new Set(), baseFilter);
check(
  '기준선 — 감시 전에는 1.2R 시그널이 스캐너 1.5R 필터에서 빠진다',
  !noArmed.some((r) => r.signal.symbol === 'WLDUSDT') && noArmed.some((r) => r.signal.symbol === 'BTCUSDT'),
  `${noArmed.length}건`,
);

/* ------------------------------------------------------------------ *
 * 1) 감시 중이면 손익비 미만이어도 보인다
 * ------------------------------------------------------------------ */
const wldPlan = mkPlan(lowRR, 0.25);
const btcPlan = mkPlan(okRR, 61000);
const displays = buildArmedDisplays({
  plans: [wldPlan, btcPlan],
  signals: scanSignals,
  priceOf: (s) => (s === 'WLDUSDT' ? 0.26 : 61200),
  now: NOW,
});
const rows = buildScannerRows({ signals: scanSignals, armed: displays, filter: baseFilter });
const wldRow = rows.find((r) => r.signal.symbol === 'WLDUSDT');
check(
  '감시 중 시그널은 최소 손익비(1.5R) 미만이어도 목록에 포함',
  !!wldRow && wldRow.armed && wldRow.signal.rr < 1.5,
  wldRow ? `rr ${wldRow.signal.rr.toFixed(1)}R` : '누락',
);
check('감시 카드 배지 문구 고정', ARMED_BADGE === '🤖 자동매매 감시중', ARMED_BADGE);
check(
  '감시 시그널이 스캔 결과에 있으면 그 카드를 그대로 쓴다(복원 아님)',
  displays.every((d) => !d.reconstructed) && !!wldRow && !wldRow.reconstructed,
);

/* ------------------------------------------------------------------ *
 * 2) 스캔 목록에 없는 심볼(유니버스 밖) 복원
 * ------------------------------------------------------------------ */
const orphanSignal = mkSignal({ symbol: 'PEPEUSDT', side: 'long', entry: 0.00001, stop: 0.0000095, target: 0.0000112, rr: 1.4 });
const orphanPlan = mkPlan(orphanSignal, 0.00001);
const restored = buildArmedDisplays({
  plans: [orphanPlan],
  signals: [lowRR, okRR], // PEPE 는 스캔 결과에 없다
  priceOf: (s) => (s === 'PEPEUSDT' ? 0.0000105 : undefined),
  assetOf: () => 'crypto',
  candlesOf: () => null,
  now: NOW,
});
const restoredRow = restored[0];
check(
  '스캔 목록에 없는 심볼도 감시 목록으로 복원된다',
  restored.length === 1 && restoredRow.reconstructed && restoredRow.signal.symbol === 'PEPEUSDT',
  restoredRow ? `${restoredRow.signal.symbol} (${restoredRow.reconstructed ? '복원' : '매칭'})` : '복원 실패',
);
check(
  '복원 카드의 진입·손절·목표·방향·손익비가 감시 목록과 같다',
  !!restoredRow &&
    restoredRow.signal.entry === orphanPlan.entry &&
    restoredRow.signal.stop === orphanPlan.stop &&
    restoredRow.signal.target === orphanPlan.target &&
    restoredRow.signal.side === orphanPlan.side &&
    Math.abs(restoredRow.signal.rr - orphanPlan.rr) < 1e-9,
  restoredRow
    ? `${restoredRow.signal.entry}/${restoredRow.signal.stop}/${restoredRow.signal.target} · ${restoredRow.signal.rr.toFixed(2)}R`
    : '',
);
check(
  '복원 카드는 실시간 시세로 현재가·진행도를 다시 계산한다',
  !!restoredRow &&
    restoredRow.signal.price === 0.0000105 &&
    restoredRow.signal.progress > 0 &&
    restoredRow.signal.progress < 1,
  restoredRow ? `현재가 ${restoredRow.signal.price} · 진행 ${(restoredRow.signal.progress * 100).toFixed(0)}%` : '',
);
const rowsWithOrphan = buildScannerRows({
  signals: [lowRR, okRR],
  armed: restored,
  filter: baseFilter,
});
check(
  '복원 감시 카드가 스캐너 목록에 실제로 들어간다',
  rowsWithOrphan.length === 2 && rowsWithOrphan[0].signal.symbol === 'PEPEUSDT' && rowsWithOrphan[0].reconstructed,
  `${rowsWithOrphan.length}건`,
);
const noPrice = buildArmedDisplays({ plans: [orphanPlan], signals: [], now: NOW });
check(
  '시세가 없어도 감시 카드를 잃지 않는다(현재가=진입가)',
  noPrice.length === 1 && noPrice[0].signal.price === orphanPlan.entry && noPrice[0].signal.progress === 0,
);

/* ------------------------------------------------------------------ *
 * 3) 종료된 시그널 · 진행중만 필터
 * ------------------------------------------------------------------ */
const closedArmed = mkSignal({ symbol: 'SOLUSDT', side: 'long', state: 'win', rr: 1.9, entry: 200, stop: 194, target: 212, price: 212 });
const closedPlan = mkPlan(closedArmed, 200);
const closedRows = buildScannerRows({
  signals: [closedArmed],
  armed: buildArmedDisplays({ plans: [closedPlan], signals: [closedArmed], now: NOW }),
  filter: { ...baseFilter, onlyOpen: true },
});
check(
  '종료된 시그널이라도 감시 중이면 진행중만 필터를 통과한다',
  closedRows.length === 1 && closedRows[0].armed && closedRows[0].signal.symbol === 'SOLUSDT',
  `${closedRows.length}건`,
);
const notArmedClosed = buildScannerRows({
  signals: [closedArmed],
  armed: [],
  filter: { ...baseFilter, onlyOpen: true },
});
check('감시 중이 아닌 종료 시그널은 그대로 숨겨진다', notArmedClosed.length === 0);

/* ------------------------------------------------------------------ *
 * 4) 사용자가 좁힌 범위는 감시 카드에도 적용
 * ------------------------------------------------------------------ */
const wldDisplays = buildArmedDisplays({
  plans: [wldPlan],
  signals: [lowRR],
  priceOf: () => 0.26,
  now: NOW,
});
check(
  '검색어가 다른 심볼을 가리키면 감시 카드는 끼어들지 않는다',
  buildScannerRows({ signals: [], armed: wldDisplays, filter: { ...baseFilter, terms: queryTerms('BTC') } }).length === 0,
);
check(
  '검색어가 감시 심볼과 맞으면 그대로 보인다',
  buildScannerRows({ signals: [], armed: wldDisplays, filter: { ...baseFilter, terms: queryTerms('wld') } }).length === 1,
);
check(
  '자산 필터 [주식선물] 단독이면 코인 감시 카드를 넣지 않는다',
  buildScannerRows({ signals: [], armed: wldDisplays, filter: { ...baseFilter, asset: 'stock' } }).length === 0,
);
check(
  '자산 필터 [코인]이면 코인 감시 카드가 보인다',
  buildScannerRows({ signals: [], armed: wldDisplays, filter: { ...baseFilter, asset: 'crypto' } }).length === 1,
);
check(
  '타임프레임 필터 4H — 1H 감시 카드는 빠진다',
  buildScannerRows({ signals: [], armed: wldDisplays, filter: { ...baseFilter, tf: '4H' } }).length === 0,
  '사용자가 직접 고른 범위는 존중',
);
check(
  '타임프레임 필터 1H — 1H 감시 카드는 남는다',
  buildScannerRows({ signals: [], armed: wldDisplays, filter: { ...baseFilter, tf: '1H' } }).length === 1,
);

/* ------------------------------------------------------------------ *
 * 5) 순서 · 중복 · 첫 페이지
 * ------------------------------------------------------------------ */
const many: Signal[] = Array.from({ length: 15 }, (_, i) =>
  mkSignal({
    symbol: `C${String(i).padStart(2, '0')}USDT`,
    side: 'long',
    entry: 10 + i,
    stop: 9.6 + i,
    target: 11 + i,
    rr: 2,
    detectedAt: DETECTED - i * 60_000,
  }),
);
const manyRows = buildScannerRows({ signals: many, armed: wldDisplays, filter: baseFilter });
check('감시 카드는 목록 맨 위(첫 12건 안)에 온다', manyRows[0].armed && manyRows[0].signal.symbol === 'WLDUSDT');
check(
  '정렬 규칙 — 감시 → 진행중 → 최근 감지',
  sortRows([
    { signal: mkSignal({ symbol: 'AUSDT', side: 'long', state: 'win' }), armed: false, reconstructed: false },
    { signal: mkSignal({ symbol: 'BUSDT', side: 'long', detectedAt: DETECTED }), armed: false, reconstructed: false },
  ]).map((r) => r.signal.symbol).join(',') === 'BUSDT,AUSDT',
);
const dupDisplays = buildArmedDisplays({
  plans: [wldPlan, { ...wldPlan, qty: 999 }],
  signals: [lowRR],
  now: NOW,
});
check('같은 시그널이 감시 목록에 두 번 있어도 카드는 한 장', dupDisplays.length === 1);
const favDup = buildScannerRows({
  signals: [lowRR],
  armed: wldDisplays,
  filter: baseFilter,
  favorites: [{ signal: lowRR, armed: false, reconstructed: false, stale: false }],
});
check(
  '즐겨찾기 모드에서 같은 시그널은 감시 배지 카드 한 장으로 합쳐진다',
  favDup.length === 1 && favDup[0].armed && favDup[0].signal.symbol === 'WLDUSDT',
);
const favOnlyArmed = buildScannerRows({
  signals: [lowRR],
  armed: wldDisplays,
  filter: baseFilter,
  favorites: [],
});
check('즐겨찾기가 0건이어도 감시 카드는 보인다', favOnlyArmed.length === 1 && favOnlyArmed[0].armed);

/* ------------------------------------------------------------------ *
 * 6) 만료 · 표시 정보
 * ------------------------------------------------------------------ */
const expired = { ...orphanPlan, expiresAt: NOW - 1 };
check('유효시간이 지난 감시 항목은 표시하지 않는다', buildArmedDisplays({ plans: [expired], signals: [], now: NOW }).length === 0);
const revived = { ...orphanPlan, expiresAt: NOW + 60_000 };
check('유효시간이 남은 항목은 표시한다', buildArmedDisplays({ plans: [revived], signals: [], now: NOW }).length === 1);

check(
  '감시 목록에 스캐너 복원용 표시 정보가 실린다',
  orphanPlan.tf === orphanSignal.tf &&
    orphanPlan.asset === 'crypto' &&
    orphanPlan.strategyId === orphanSignal.strategyId &&
    orphanPlan.strategyName === orphanSignal.strategyName &&
    orphanPlan.strategyShort === orphanSignal.strategyShort &&
    (orphanPlan.tags ?? []).join(',') === orphanSignal.tags.join(','),
  `${orphanPlan.tf} · ${orphanPlan.strategyShort} · ${(orphanPlan.tags ?? []).length}태그`,
);
check(
  '타임프레임 없는 예전 감시 항목은 키에서 읽는다',
  planTf({ ...orphanPlan, tf: undefined, key: 'BTCUSDT|4H|long|1' }) === '4H' &&
    planTf({ ...orphanPlan, tf: undefined, key: 'BTCUSDT|1H|long|1' }) === '1H',
);
const restoredTf = buildArmedDisplays({
  plans: [{ ...orphanPlan, tf: undefined, key: 'PEPEUSDT|4H|long|123' }],
  signals: [],
  now: NOW,
});
check('tf 가 없는 감시 항목도 복원 카드에 타임프레임이 들어간다', restoredTf[0]?.signal.tf === '4H');

/* ------------------------------------------------------------------ *
 * 7) 검색 헬퍼
 * ------------------------------------------------------------------ */
check(
  '검색은 심볼 · 전략명 · 태그를 모두 본다',
  matchesQuery(lowRR, queryTerms('wldusdt')) &&
    matchesQuery(lowRR, queryTerms('오더블록')) &&
    matchesQuery(lowRR, queryTerms('유동성')) &&
    !matchesQuery(lowRR, queryTerms('BTC')),
);
check('감시 카드 범위 판정은 armedRowsOf 와 같다', armedRowsOf(wldDisplays, { ...baseFilter, asset: 'stock' }).length === 0);

console.log('');
console.log(`감시 시그널 스캐너 노출 검증: ${pass}/${pass + fails.length} 통과`);
if (fails.length) {
  console.log(`실패: ${fails.join(' · ')}`);
  process.exit(1);
}
