/**
 * 📄 기록 CSV 내보내기 단위 검증 (실행: npm run check:csv)
 *
 *  1) UTF-8 BOM(\uFEFF) · 한글 컬럼 헤더 · CRLF
 *  2) CSV 이스케이프 — 쉼표·따옴표·개행이 있는 셀은 감싸고 따옴표는 두 번 반복
 *  3) 수식 인젝션 가드 — = + - @ 로 시작하는 문자열은 ' 를 붙이고, 음수 숫자(−0.5)는 그대로
 *  4) 빈 목록 → BOM + 헤더 한 줄
 *  5) 파일명 cota-okx-history-YYYY-MM-DD.csv (KST 날짜)
 *  6) 기록 → 행 매핑(내 진입·복기 메모 포함)
 */
import {
  CSV_BOM,
  HISTORY_CSV_COLUMNS,
  buildHistoryCsv,
  csvCell,
  fmtKst,
  historyCsvFilename,
} from '../src/lib/csvExport';
import type { HistoryRecord, MyTrade } from '../src/lib/storage';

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

/* 1) BOM · 헤더 */
const empty = buildHistoryCsv([]);
check('빈 목록도 UTF-8 BOM으로 시작', empty.charCodeAt(0) === 0xfeff && empty.startsWith(CSV_BOM));
check('빈 목록 = BOM + 헤더 한 줄(CRLF)', empty === CSV_BOM + HISTORY_CSV_COLUMNS.join(',') + '\r\n', JSON.stringify(empty.slice(0, 24)));
check(
  '한글 컬럼 헤더 포함',
  ['감지 시각', '종목', '코인', '타임프레임', '방향', '전략', '손익비(RR)', '결과(R)', '복기'].every((c) => HISTORY_CSV_COLUMNS.includes(c as never)),
  HISTORY_CSV_COLUMNS.join(' | '),
);
check('헤더에 BOM은 한 번만', empty.indexOf(CSV_BOM) === 0 && !empty.slice(1).includes(CSV_BOM));

/* 2) 이스케이프 */
check('일반 문자열은 그대로', csvCell('BTC') === 'BTC');
check('쉼표는 큰따옴표로 감싼다', csvCell('BTC,ETH') === '"BTC,ETH"');
check('따옴표는 두 번 반복', csvCell('a "quoted" b') === '"a ""quoted"" b"');
check('개행 포함 셀은 감싼다', csvCell('line1\nline2') === '"line1\nline2"' && csvCell('line1\r\nline2') === '"line1\r\nline2"');
check('빈 값·null·undefined는 빈 셀', csvCell('') === '' && csvCell(null) === '' && csvCell(undefined) === '');
check('비유한 숫자(NaN·Infinity)는 빈 셀', csvCell(NaN) === '' && csvCell(Infinity) === '');

/* 3) 수식 인젝션 가드 */
check('= 시작 문자열은 앞에 \' 를 붙인다', csvCell('=HYPERLINK("http://evil")') === `"'=HYPERLINK(""http://evil"")"` || csvCell('=HYPERLINK("http://evil")') === `'=HYPERLINK("http://evil")`, csvCell('=1+1'));
check('@ 시작 문자열 가드', csvCell('@SUM(A1)') === "'@SUM(A1)");
check('+ 시작 문자열 가드', csvCell('+cmd|calc') === "'+cmd|calc");
check('- 시작 문자열 가드', csvCell('-cmd') === "'-cmd");
check('탭·CR 시작 문자열 가드', csvCell('\t=1') === "'\t=1" && csvCell('\r=1') === '"\'\r=1"');
check('음수 숫자 −0.5 는 그대로 둔다', csvCell(-0.5) === '-0.5' && csvCell(-1234.5678) === '-1234.5678');
check('안전한 숫자 문자열 -0.5 는 가드하지 않는다', csvCell('-0.5') === '-0.5');
check('수식 가드 + 쉼표 이스케이프 함께', csvCell('=A1,B1') === `"'=A1,B1"`, csvCell('=A1,B1'));
check('음수 숫자 셀은 CSV에서도 -0.5', `x,${csvCell(-0.5)}` === 'x,-0.5');

/* 4) KST 시각 · 파일명 */
check('KST 시각 포맷', fmtKst(Date.UTC(2026, 11, 26, 15, 4, 5)) === '2026-12-27 00:04:05', fmtKst(Date.UTC(2026, 11, 26, 15, 4, 5)));
check(
  '파일명 cota-okx-history-YYYY-MM-DD.csv (KST 날짜 경계)',
  historyCsvFilename(Date.UTC(2026, 11, 26, 14, 59, 59)) === 'cota-okx-history-2026-12-26.csv' &&
    historyCsvFilename(Date.UTC(2026, 11, 26, 15, 0, 0)) === 'cota-okx-history-2026-12-27.csv',
  historyCsvFilename(Date.UTC(2026, 11, 26, 15, 0, 0)),
);

/* 5) 기록 → CSV 행 */
const DETECTED_AT = Date.UTC(2026, 11, 26, 15, 0, 0); // 2026-12-27 00:00:00 KST
const ENTERED_AT = Date.UTC(2026, 11, 27, 1, 0, 0); // 2026-12-27 10:00:00 KST
const rec: HistoryRecord = {
  id: `BTC-USDT-SWAP|4H|long|${DETECTED_AT}`,
  symbol: 'BTC-USDT-SWAP',
  base: 'BTC',
  asset: 'crypto',
  tf: '4H',
  side: 'long',
  strategyId: 'sweep-ob',
  strategyShort: '스윕·OB',
  entry: 61000.1,
  stop: 59750.5,
  target: 64000,
  rr: 2.4,
  riskPct: 2.05,
  detectedAt: DETECTED_AT,
  firstSeen: DETECTED_AT,
  state: 'loss',
  r: -1,
  bars: 7,
  leverage: 10,
};
const myTrades: MyTrade[] = [
  { key: rec.id, enteredAt: ENTERED_AT, memo: '=추격 주의, "주의"' },
];
const csv = buildHistoryCsv([rec], { myTrades });
const lines = csv.slice(1).split('\r\n');
check('데이터 1건 → 헤더 + 1행', lines.filter(Boolean).length === 2, `${lines.filter(Boolean).length}줄`);
check('BOM은 맨 앞 한 번', csv.charCodeAt(0) === 0xfeff && !csv.slice(1).includes(CSV_BOM));
const row = lines[1];
check('행에 한글 방향·상태', row.includes(',롱,') && row.includes(',손절 종료,'));
check('행에 음수 결과(R) 그대로', row.includes(',-1,7,10,예,'));
check('수식 가드된 복기 메모', row.endsWith(`,"'=추격 주의, ""주의"""`), row.slice(-60));
check('내 진입 시각 KST', row.includes(fmtKst(ENTERED_AT)) && fmtKst(DETECTED_AT) === '2026-12-27 00:00:00' && fmtKst(ENTERED_AT) === '2026-12-27 10:00:00', fmtKst(ENTERED_AT));
check('내 진입 없는 기록은 "아니오"', buildHistoryCsv([rec]).includes(',아니오,,'));

console.log(`\n${fails.length === 0 ? '✅ CSV 내보내기 검증 통과' : `❌ 실패 ${fails.length}건`} (${pass}개 확인)`);
if (fails.length) {
  console.log(fails.join('\n'));
  process.exitCode = 1;
}
