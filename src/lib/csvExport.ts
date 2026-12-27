/**
 * 📄 기록 탭 CSV 내보내기 — 순수 함수만 둔다(단위 테스트 scripts/csv-check.ts).
 *
 *  · 맨 앞에 UTF-8 BOM(\uFEFF)을 붙여 엑셀에서 한글이 깨지지 않게 한다.
 *  · 쉼표·따옴표·개행이 있는 셀은 RFC 4180 방식으로 감싸고, 안쪽 따옴표는 두 번 반복한다.
 *  · 수식 인젝션 가드 — 문자열 셀이 = + - @ (또는 탭·CR)로 시작하면 앞에 ' 를 붙여
 *    엑셀이 수식으로 실행하지 않게 한다. **숫자(음수 −0.5 포함)는 그대로** 둔다(수식이 아니다).
 */
import type { HistoryRecord, MyTrade } from './storage';
import { recordKey } from './journal';

export const CSV_BOM = '\uFEFF';

/** 문자열 셀에서만 적용하는 수식 시작 문자 */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;
/** 이미 안전한 순수 숫자 문자열은 가드를 건너뛴다(예: '-0.5') */
const PLAIN_NUMBER = /^-?\d+(?:\.\d+)?$/;

export type CsvValue = string | number | null | undefined;

/** 셀 하나를 CSV 문자열로 — 이스케이프 + 수식 인젝션 가드 */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  let s = String(value);
  if (FORMULA_PREFIX.test(s) && !PLAIN_NUMBER.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** 한 줄(CRLF 종료) */
export function csvRow(values: CsvValue[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

/** 기록 CSV 컬럼(한글 헤더) */
export const HISTORY_CSV_COLUMNS = [
  '감지 시각',
  '종목',
  '코인',
  '타임프레임',
  '방향',
  '전략 ID',
  '전략',
  '진입가',
  '손절가',
  '목표가',
  '손익비(RR)',
  '손절폭(%)',
  '상태',
  '결과(R)',
  '경과 봉',
  '배율',
  '내 진입',
  '내 진입 시각',
  '복기',
] as const;

const STATE_KO: Record<HistoryRecord['state'], string> = {
  open: '진행 중',
  win: '목표 달성',
  loss: '손절 종료',
};
const SIDE_KO: Record<HistoryRecord['side'], string> = { long: '롱', short: '숏' };

/** KST 고정 오프셋 — 실행 환경 시간대와 무관하게 같은 문자열이 나온다 */
const KST_SHIFT_MS = 9 * 3_600_000;

/** epoch ms → KST 'YYYY-MM-DD HH:mm:ss' (0·비유한값은 빈 문자열) */
export function fmtKst(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms + KST_SHIFT_MS).toISOString().slice(0, 19).replace('T', ' ');
}

/** 파일명 — cota-okx-history-YYYY-MM-DD.csv (KST 날짜) */
export function historyCsvFilename(now = Date.now()): string {
  return `cota-okx-history-${new Date(now + KST_SHIFT_MS).toISOString().slice(0, 10)}.csv`;
}

export interface HistoryCsvOptions {
  /** 내 진입 기록(진입 시각·복기 메모)을 signalKey 로 붙인다 */
  myTrades?: MyTrade[];
}

/**
 * 기록 목록 → CSV 문자열(BOM 포함).
 * 빈 목록이면 BOM + 헤더 한 줄만 돌려준다(엑셀에서 열어도 머리글이 보이게).
 */
export function buildHistoryCsv(records: HistoryRecord[], options: HistoryCsvOptions = {}): string {
  const tradeByKey = new Map<string, MyTrade>();
  for (const t of options.myTrades ?? []) if (t?.key) tradeByKey.set(t.key, t);

  let out = CSV_BOM + csvRow([...HISTORY_CSV_COLUMNS]);
  for (const h of records) {
    const mine = tradeByKey.get(recordKey(h));
    out += csvRow([
      fmtKst(h.detectedAt),
      h.symbol,
      h.base,
      h.tf,
      SIDE_KO[h.side] ?? h.side,
      h.strategyId,
      h.strategyShort,
      h.entry,
      h.stop,
      h.target,
      h.rr,
      h.riskPct,
      STATE_KO[h.state] ?? h.state,
      h.r,
      h.bars,
      h.leverage ?? '',
      mine ? '예' : '아니오',
      mine && mine.enteredAt > 0 ? fmtKst(mine.enteredAt) : '',
      mine?.memo ?? '',
    ]);
  }
  return out;
}
