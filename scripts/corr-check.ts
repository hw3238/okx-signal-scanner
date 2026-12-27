/**
 * 🔗 상관 노출 경고 단위 검증 (실행: npm run check:corr)
 *
 *  1) 임계값 경계 — |r| ≥ 0.70 주의(황색) / |r| ≥ 0.85 강한 상관(빨강)
 *  2) 같은 방향(롱끼리/숏끼리) 2개 이상 종목 쌍만 경고 · 반대 방향 미경고 · 1개 이하 미경고
 *  3) 배지 문구 `🔗 상관 노출 · 같은 방향 r=0.82 (BTC·ETH)` 형식
 *  4) 피어슨 상관 재사용(calc.ts) · 표본 부족/비정상 값 무시 · 같은 심볼 중복 제거
 *  5) 정적 단언 — 상관 모듈은 주문·차단·자동매매 모듈을 import 하지 않고, 그 모듈들도 상관 모듈을 참조하지 않는다
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CORR_LOOKBACK,
  CORR_MIN_CLOSES,
  CORR_STRONG_THRESHOLD,
  CORR_WARN_THRESHOLD,
  closeCorrelation,
  corrWarningLabel,
  corrWarningTitle,
  correlationBySymbol,
  correlationLevel,
  dedupeCorrSeries,
  sameSideCorrelationWarnings,
  type CorrSeries,
} from '../src/lib/correlation';
import { pearson, returnsOf } from '../src/lib/calc';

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

/* ---------- 합성 종가 ---------- */
const closesFromReturns = (returns: number[], start = 100): number[] => {
  const out: number[] = [start];
  for (const r of returns) out.push(out[out.length - 1] * (1 + r));
  return out;
};

/** 서로 직교하는 두 zero-mean 벡터 → target 상관을 갖는 수익률 두 줄기 */
function correlatedReturns(n: number, target: number): { a: number[]; b: number[] } {
  const rawA = Array.from({ length: n }, (_, i) => Math.sin(i * 1.7) + (i % 3) * 0.1);
  const rawB = Array.from({ length: n }, (_, i) => Math.cos(i * 2.3) - 0.5);
  const unit = (xs: number[]) => {
    const mean = xs.reduce((s, v) => s + v, 0) / xs.length;
    const centered = xs.map((v) => v - mean);
    const norm = Math.sqrt(centered.reduce((s, v) => s + v * v, 0));
    return centered.map((v) => v / norm);
  };
  const a = unit(rawA);
  let orth = rawB.map((v, i) => v - a[i] * rawB.reduce((s, w, j) => s + w * a[j], 0));
  orth = unit(orth);
  const k = Math.sqrt(Math.max(0, 1 - target * target));
  return { a: a.map((v) => v * 0.02), b: a.map((v, i) => (v * target + orth[i] * k) * 0.02) };
}

/* 1) 임계값 경계 */
check('상수: 주의 0.70 · 강한 상관 0.85', CORR_WARN_THRESHOLD === 0.7 && CORR_STRONG_THRESHOLD === 0.85);
check('0.699 → 경고 없음', correlationLevel(0.699) === null);
check('0.70 경계 → 주의(caution)', correlationLevel(0.7) === 'caution');
check('0.849 → 주의(caution)', correlationLevel(0.849) === 'caution');
check('0.85 경계 → 강한 상관(strong)', correlationLevel(0.85) === 'strong');
check('음수도 |r| 기준 — -0.70 주의 · -0.85 강한 상관', correlationLevel(-0.7) === 'caution' && correlationLevel(-0.85) === 'strong');
check('NaN·Infinity → null', correlationLevel(NaN) === null && correlationLevel(Infinity) === null);

/* 2) 피어슨 상관 재사용 */
{
  const { a, b } = correlatedReturns(30, 0.9999);
  const ca = closesFromReturns(a);
  const cb = closesFromReturns(b);
  const r = closeCorrelation(ca, cb);
  check('같은 수익률 흐름 → r ≈ 0.9999 (calc pearson 재사용)', Math.abs(r - 0.9999) < 1e-9, r.toFixed(6));
  const rNeg = closeCorrelation(ca, closesFromReturns(a.map((v) => -v)));
  check('반대 수익률 → r = −1', Math.abs(rNeg + 1) < 1e-9, rNeg.toFixed(6));
  // calc.ts 의 pearson(returnsOf) 와 같은 값
  const direct = pearson(returnsOf(ca), returnsOf(cb));
  check('calc.ts pearson(returnsOf) 와 동일 값', Math.abs(direct - r) < 1e-12);
}

/* 3) 0.70/0.85 경계를 시리즈로 확인 */
{
  const warn = correlatedReturns(40, 0.7001);
  const rWarn = closeCorrelation(closesFromReturns(warn.a), closesFromReturns(warn.b));
  const strong = correlatedReturns(40, 0.8501);
  const rStrong = closeCorrelation(closesFromReturns(strong.a), closesFromReturns(strong.b));
  const below = correlatedReturns(40, 0.69);
  const rBelow = closeCorrelation(closesFromReturns(below.a), closesFromReturns(below.b));

  const itemsOf = (x: { a: number[]; b: number[] }, sideA: 'long' | 'short' = 'long', sideB: 'long' | 'short' = 'long'): CorrSeries[] => [
    { symbol: 'BTC-USDT-SWAP', base: 'BTC', side: sideA, closes: closesFromReturns(x.a) },
    { symbol: 'ETH-USDT-SWAP', base: 'ETH', side: sideB, closes: closesFromReturns(x.b) },
  ];

  const wWarn = sameSideCorrelationWarnings(itemsOf(warn));
  check('r≈0.70 → 주의(caution) 경고 1건', wWarn.length === 1 && wWarn[0].level === 'caution' && Math.abs(wWarn[0].absR - rWarn) < 1e-12, `${wWarn[0]?.label} (r=${rWarn.toFixed(4)})`);
  const wStrong = sameSideCorrelationWarnings(itemsOf(strong));
  check('r≈0.85 → 강한 상관(strong) 경고 1건', wStrong.length === 1 && wStrong[0].level === 'strong', `${wStrong[0]?.label} (r=${rStrong.toFixed(4)})`);
  check('r≈0.69 → 경고 없음', rBelow < 0.7 && sameSideCorrelationWarnings(itemsOf(below)).length === 0, rBelow.toFixed(4));

  // 배지 문구 형식
  check(
    '배지 문구 `🔗 상관 노출 · 같은 방향 r=0.82 (BTC·ETH)` 형식',
    /^🔗 상관 노출 · 같은 방향 r=\d\.\d{2} \(BTC·ETH\)$/.test(wStrong[0].label) && wStrong[0].label === corrWarningLabel('BTC', 'ETH', wStrong[0].r),
    wStrong[0].label,
  );
  check('툴팁에 표시 전용 명시', /표시 전용/.test(corrWarningTitle(wStrong[0])), corrWarningTitle(wStrong[0]));

  // 반대 방향 미경고
  check('반대 방향(롱·숏)은 r=1이어도 미경고', sameSideCorrelationWarnings(itemsOf(strong, 'long', 'short')).length === 0);
  // 숏끼리는 경고
  const wShort = sameSideCorrelationWarnings(itemsOf(strong, 'short', 'short'));
  check('숏끼리 같은 방향은 경고', wShort.length === 1 && wShort[0].side === 'short' && wShort[0].level === 'strong');
  // 1개 이하 미경고
  const one = [{ symbol: 'BTC-USDT-SWAP', base: 'BTC', side: 'long' as const, closes: closesFromReturns(strong.a) }];
  check('종목 1개 이하 → 경고 없음', sameSideCorrelationWarnings([]).length === 0 && sameSideCorrelationWarnings(one).length === 0);
  // 표본 부족
  check(
    '종가 12개 미만 또는 NaN → 무시',
    closeCorrelation([1, 2, 3], [1, 2, 4]) !== closeCorrelation([1, 2, 3], [1, 2, 4]) &&
      sameSideCorrelationWarnings([
        { symbol: 'A', base: 'A', side: 'long', closes: Array.from({ length: CORR_MIN_CLOSES - 1 }, (_, i) => 100 + i) },
        { symbol: 'B', base: 'B', side: 'long', closes: Array.from({ length: CORR_MIN_CLOSES - 1 }, (_, i) => 100 + i) },
      ]).length === 0,
  );
  // 같은 심볼 중복 제거(긴 시리즈 유지)
  const dup = dedupeCorrSeries([
    { symbol: 'BTC-USDT-SWAP', base: 'BTC', side: 'long', closes: closesFromReturns(strong.a).slice(0, 20) },
    { symbol: 'BTC-USDT-SWAP', base: 'BTC', side: 'long', closes: closesFromReturns(strong.a) },
  ]);
  check('같은 심볼 중복 → 캔들이 긴 시리즈 하나', dup.length === 1 && dup[0].closes.length === closesFromReturns(strong.a).length);
  // 색인 — 양쪽 종목에 같은 경고
  const bySym = correlationBySymbol(wStrong);
  check('색인: 쌍의 양쪽 심볼에 경고가 붙는다', bySym.get('BTC-USDT-SWAP')?.length === 1 && bySym.get('ETH-USDT-SWAP')?.length === 1);
  // 정렬 — 강한 상관이 먼저
  const three = sameSideCorrelationWarnings([
    { symbol: 'BTC-USDT-SWAP', base: 'BTC', side: 'long', closes: closesFromReturns(strong.a) },
    { symbol: 'ETH-USDT-SWAP', base: 'ETH', side: 'long', closes: closesFromReturns(strong.b) },
    { symbol: 'SOL-USDT-SWAP', base: 'SOL', side: 'long', closes: closesFromReturns(warn.b) },
  ]);
  check('여러 쌍은 |r| 큰 순 정렬', three.length >= 2 && three.every((w, i) => i === 0 || three[i - 1].absR >= w.absR), three.map((w) => w.absR.toFixed(3)).join(' ≥ '));
  check('기본 lookback 상수', CORR_LOOKBACK === 120 && closeCorrelation(closesFromReturns(strong.a), closesFromReturns(strong.b), 20) >= 0.8);
}

/* 4) 정적 단언 — 표시 전용 · 주문/차단 모듈 미참조 */
{
  const root = join(process.cwd());
  const read = (p: string) => readFileSync(join(root, p), 'utf8');
  const corrSrc = read('src/lib/correlation.ts');
  const imports = [...corrSrc.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  check('상관 모듈은 calc.ts(피어슨)만 import', imports.length === 1 && imports[0] === './calc', imports.join(', '));

  const orderModules = [
    'src/lib/autotrade.ts',
    'src/lib/browserAutoTrade.ts',
    'src/hooks/useAutoTrade.ts',
    'src/components/AutoTradeTab.tsx',
    'src/api/okxPrivate.ts',
    'src/lib/okxSign.ts',
    'src/lib/entryGuard.ts',
  ];
  const offenders = orderModules.filter((p) => /correlation|CorrWarning|sameSideCorrelationWarnings|corrWarning/i.test(read(p)));
  check('주문·차단·자동매매 모듈은 상관 경고를 참조하지 않는다', offenders.length === 0, offenders.join(', ') || '0건');
  check(
    '상관 모듈은 주문·차단·자동매매 코드를 포함하지 않는다',
    !/autotrade|quickOrder|placeOrder|block|차단\s*조건/i.test(corrSrc.replace(/주문·차단/g, '')),
  );

  // 카드·기록 탭은 표시용으로만 쓴다 — correlation 이 quickOrder 호출 인자 주변에 없다
  const scanner = read('src/components/ScannerTab.tsx');
  const card = read('src/components/SignalCard.tsx');
  check('ScannerTab·SignalCard 가 상관 경고를 표시 전용 prop 으로만 쓴다', /correlation=\{[^}]*corrBySymbol/.test(scanner) && /correlation\?: CorrWarning\[\]/.test(card));
  const quickBlock = card.slice(card.indexOf('onQuickOrder && signal.state'), card.indexOf('data-quick-order'));
  check('원클릭 주문 버튼 코드에 상관 경고 미참조', quickBlock.length > 0 && !/corr/i.test(quickBlock));
}

console.log(`\n${fails.length === 0 ? '✅ 상관 노출 경고 검증 통과' : `❌ 실패 ${fails.length}건`} (${pass}개 확인)`);
if (fails.length) {
  console.log(fails.join('\n'));
  process.exitCode = 1;
}
