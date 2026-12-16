/**
 * OKX v5 주문 오류 → 한글 안내.
 *
 * OKX 는 `{code:"51008", msg:"Insufficient margin"}` 처럼 **숫자 코드 + 영문 메시지**만 준다.
 * 사용자는 "왜 안 들어갔는지"를 알아야 다음 판단을 할 수 있으므로 화면·로그에는
 * **항상 쉬운 한글을 앞세우고** 원문 코드를 뒤에 붙인다.
 *
 * 같은 표가 안드로이드 네이티브(`OkxErrors.java`)에도 있다 — 네이티브가 최종 사유를
 * 같은 문장으로 내려준다.
 */

type ErrorInfo = {
  /** 사용자에게 보여줄 한 문장 — 왜 실패했는지 + 무엇을 하면 되는지 */
  text: string;
};

const TABLE: Record<string, ErrorInfo> = {
  'no-keys': { text: 'API 키가 연결되지 않았습니다. OKX API 키를 다시 연결해 주세요.' },
  '50111': { text: 'API Key가 올바르지 않습니다. OKX에서 키를 다시 확인해 주세요.' },
  '50113': { text: '서명이 맞지 않습니다. Secret Key를 다시 입력해 주세요.' },
  '50114': { text: 'Passphrase가 맞지 않습니다. OKX API 생성 시 정한 값을 입력해 주세요.' },
  '50105': { text: 'API 키 권한이 부족합니다. OKX에서 "거래" 권한을 켜 주세요.' },
  '50112': { text: 'API 키 권한이 부족합니다. OKX에서 "거래" 권한을 켜 주세요.' },
  '50103': { text: 'IP 화이트리스트에 이 기기가 없습니다. OKX API 설정의 IP 제한을 확인해 주세요.' },
  '51000': { text: '주문 파라미터가 OKX 규칙과 맞지 않습니다.' },
  '51001': { text: 'OKX에 없는 종목입니다(상장폐지·티커 변경). 감시 목록에서 제외합니다.' },
  '51004': { text: '현재 레버리지에서 허용되는 최대 포지션 수량을 넘었습니다. 레버리지나 수량을 줄여 주세요.' },
  '51006': { text: '주문 가격이 OKX 허용 가격 범위(최대 매수가·최소 매도가)를 벗어났습니다.' },
  '51008': { text: '가용 증거금이 부족합니다. 수량을 줄이거나 이체 후 다시 시도해 주세요.' },
  '51010': { text: '레버리지가 이미 같은 값입니다.' },
  '51015': { text: '종목(instId)과 상품 유형(instType)이 맞지 않습니다.' },
  '51020': { text: '주문 수량이 OKX 최소 단위보다 작습니다.' },
  '51024': { text: '거래 계정이 동결·제한되어 주문할 수 없습니다. OKX 계정 상태를 확인해 주세요.' },
  '51116': { text: '주문 가격 또는 트리거 가격이 OKX 허용 상한을 넘었습니다.' },
  '51121': { text: '주문 수량이 OKX 최소 단위보다 작습니다.' },
  '51131': { text: '증거금이 부족해 주문을 받을 수 없습니다.' },
  '51155': { text: '거주 지역의 규제 제한으로 이 종목은 거래할 수 없습니다.' },
  '51169': { text: '청산할 포지션이 없습니다(이미 닫힘).' },
  '51171': { text: '청산할 포지션이 없습니다(이미 닫힘).' },
  '51277': { text: 'TP(익절) 트리거 가격은 최신 체결가보다 높을 수 없습니다.' },
  '51603': { text: '같은 주문 번호로 이미 접수된 주문입니다(중복 전송 방지).' },
  '50011': { text: 'OKX 요청 한도를 넘었습니다. 잠시 뒤 자동으로 다시 시도합니다.' },
  '50013': { text: 'OKX 요청 한도를 넘었습니다. 잠시 뒤 자동으로 다시 시도합니다.' },
  '59000': { text: 'OKX 계정 설정 때문에 주문할 수 없습니다(포지션 모드·증거금 모드 확인).' },
  'guard:size': { text: '주문 수량이 최소 단위보다 작아 주문하지 않았습니다.' },
  'guard:tp': { text: '목표가·손절가가 현재가와 같은 방향이라 주문하지 않았습니다.' },
  contract: { text: '계약 단위를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.' },
  order: { text: '주문을 처리하지 못했습니다.' },
  empty: { text: '계좌 응답이 비어 있습니다.' },
};

/** 원문 메시지에서 흔한 원인을 짚는다(코드가 낯설 때). */
function fromMessage(raw: string): string {
  const text = (raw || '').toLowerCase();
  if (!text) return '';
  if (text.includes('insufficient')) return '잔고가 부족합니다.';
  if (text.includes('too many')) return '요청이 너무 잦습니다. 잠시 뒤 다시 시도합니다.';
  if (text.includes('does not exist') || text.includes('instrument')) return 'OKX에 없는 종목입니다.';
  if (text.includes('timestamp')) return '기기 시각이 OKX 기준과 다릅니다. 자동 시간 설정을 켜 주세요.';
  if (text.includes('signature') || text.includes('sign')) return '서명이 맞지 않습니다. Secret Key를 다시 확인해 주세요.';
  if (text.includes('passphrase')) return 'Passphrase가 맞지 않습니다.';
  if (text.includes('api key')) return 'API Key가 올바르지 않습니다.';
  return '';
}

/** 화면·로그에 그대로 쓰는 한 줄 */
export function formatOkxErrorKo(code: string | null | undefined, rawMessage?: string | null): string {
  const key = (code ?? '').trim();
  const raw = (rawMessage ?? '').trim();
  // OKX 는 같은 오류를 `51008_1000` 처럼 하위 코드로 세분하기도 한다 — 상위 코드 안내를 찾는다.
  const baseKey = key.includes('_') ? key.split('_')[0] : '';
  const hit = TABLE[key] ?? (baseKey ? TABLE[baseKey] : undefined);
  if (hit) return raw ? `${hit.text} (${key} · ${raw})` : `${hit.text} (${key})`;
  const guess = fromMessage(raw);
  if (guess) return key ? `${guess} (${key} · ${raw})` : `${guess} (${raw})`;
  if (raw) return `OKX 주문을 처리하지 못했습니다. (${key ? key + ' · ' : ''}${raw})`;
  return 'OKX 주문을 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.';
}

/** 코드 없이 원문만 있을 때 */
export function explainOkxError(rawMessage?: string | null): string {
  return formatOkxErrorKo('', rawMessage);
}


/* ------------------------------------------------------------------ *
 * 분류 — 네이티브(OkxApi)의 게이트와 같은 경계
 * ------------------------------------------------------------------ */

const has = (code: string | null | undefined, list: string[]): boolean =>
  !!code && list.includes(code.trim());

export function isAuthError(code?: string | null): boolean {
  return has(code, ['no-keys', '50111', '50113', '50114', '50105', '50112', '50103']);
}

export function isInsufficientError(code?: string | null): boolean {
  return has(code, ['51008', '51131']);
}

export function isPositionModeError(code?: string | null): boolean {
  return has(code, ['59000']);
}

export function isPriceTickError(code?: string | null, raw?: string | null): boolean {
  if (has(code, ['51000'])) return true;
  return /must be a multiple|tick|px/i.test(raw ?? '') && /price|px/i.test(raw ?? '');
}

export function isSizeError(code?: string | null): boolean {
  return has(code, ['51020', '51121', 'guard:size']);
}

export function isSymbolError(code?: string | null, raw?: string | null): boolean {
  if (has(code, ['51001'])) return true;
  return /does not exist|delisted|instrument id/i.test(raw ?? '');
}

export function isTpSlError(code?: string | null): boolean {
  return has(code, ['guard:tp']);
}

export function isRetryableError(code?: string | null): boolean {
  return has(code, ['429', '50011', '50013', '50004', '50026']);
}

/** 네이티브 자동 보정 기록의 한글 라벨 — 로그에 그대로 붙는다 */
export const RECOVERY_LABEL: Record<string, string> = {
  tick: '호가 단위 보정',
  size: '수량 단위 보정',
  'mode-flip': '포지션 모드 보정',
  margin: '증거금 95%로 축소',
  retry: '잠깐 대기 후 재시도',
};
