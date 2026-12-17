/**
 * OKX v5 주문 오류 → 한글 안내.
 *
 * OKX 는 `{code:"51008_1000", msg:"Order failed. Insufficient USDT margin in account"}` 처럼
 * **숫자 코드 + 영문 메시지**만 준다. 사용자는 "왜 안 들어갔는지"를 알아야 다음 판단을 할 수 있으므로
 * 화면·로그에는 **항상 쉬운 한글을 앞세우고** 원문 코드를 뒤에 붙인다.
 *
 * ⚠️ 이 표는 OKX 공식 문서(OKX API v5 — Error Code)의 코드 정의를 그대로 따른다(v1.1.5 정정).
 *   이전 판은 50103 을 IP 화이트리스트, 50105 를 권한 부족, 51010 을 "레버리지가 이미 같은 값",
 *   51603 을 "이미 접수된 주문"으로 안내했다. 공식 표에서
 *     50103 = OK-ACCESS-KEY 헤더 없음 · 50105 = Passphrase 불일치 · 50110 = IP 화이트리스트
 *     51010 = 현재 계좌 모드에서 지원하지 않는 요청 · 51603 = 주문이 존재하지 않음
 *     51016 = clOrdId 중복(이미 접수)
 *   이므로, 그대로 두면 사용자가 **엉뚱한 곳**(IP·권한·레버리지)을 고치게 된다.
 *
 * 안드로이드 네이티브(`OkxErrors.java`)에도 같은 표가 있다 — 앱 빌드 때 이 표와 맞춘다.
 */

type ErrorInfo = {
  /** 사용자에게 보여줄 한 문장 — 왜 실패했는지 + 무엇을 하면 되는지 */
  text: string;
};

const TABLE: Record<string, ErrorInfo> = {
  'no-keys': { text: 'API 키가 연결되지 않았습니다. OKX API 키를 다시 연결해 주세요.' },
  network: {
    text: 'OKX에 연결하지 못했습니다(네트워크·CORS·방화벽). https 주소로 열었는지, VPN·광고차단이 OKX 요청을 막고 있지 않은지 확인해 주세요.',
  },

  /* ---- 인증·권한 (공식 표 순서) ---- */
  '50100': { text: 'OKX가 이 API를 동결했습니다. OKX 고객센터에 문의해 주세요.' },
  '50101': {
    text: 'API 키와 거래 환경이 맞지 않습니다. 모의투자 키는 "모의투자", 실거래 키는 "실거래"로 연결해야 합니다(섞이면 모든 주문이 거절됩니다).',
  },
  '50102': {
    text: '기기 시각이 OKX와 30초 넘게 차이납니다. 기기의 "자동 시간 설정"을 켠 뒤 다시 시도해 주세요.',
  },
  '50103': { text: 'OK-ACCESS-KEY 헤더가 비어 있습니다. 키 저장이 되지 않았습니다 — 키를 다시 저장해 주세요.' },
  '50104': { text: 'Passphrase 헤더가 비어 있습니다. OKX API 발급 때 정한 Passphrase를 입력해 주세요.' },
  '50105': { text: 'Passphrase가 맞지 않습니다. OKX API 생성 시 정한 값을 입력해 주세요.' },
  '50106': { text: '서명 헤더가 비어 있습니다. 키를 다시 저장한 뒤 시도해 주세요.' },
  '50110': {
    text: 'IP 화이트리스트에 이 기기가 없습니다. OKX API 설정의 IP 제한을 해제하거나, 지금 쓰는 IP를 등록해 주세요.',
  },
  '50111': { text: 'API Key가 올바르지 않습니다. OKX에서 키를 다시 확인해 주세요.' },
  '50112': { text: 'OK-ACCESS-TIMESTAMP 형식이 맞지 않습니다. 기기 시각(자동 설정)을 확인해 주세요.' },
  '50113': { text: '서명이 맞지 않습니다. Secret Key를 다시 입력해 주세요.' },
  '50114': { text: '인증 정보가 올바르지 않습니다. API Key·Secret·Passphrase를 다시 확인해 주세요.' },
  '50119': {
    text: '이 API 키가 OKX에 없습니다. 삭제된 키이거나 지역(도메인)이 다른 키입니다 — 키를 다시 발급해 주세요.',
  },
  '50120': { text: '이 API 키에는 해당 기능 권한이 없습니다. OKX에서 "거래" 권한을 켜 주세요.' },
  '50121': { text: '이 IP에서는 OKX 서비스를 쓸 수 없습니다. 네트워크(VPN·프록시)를 바꿔 보세요.' },
  '50122': { text: '주문 금액이 OKX 최소 주문 금액보다 작습니다. 수량을 키우거나 레버리지를 올려 주세요.' },
  '50123': { text: '이 API 키에는 해당 코인의 거래 권한이 없습니다. OKX 키 권한을 확인해 주세요.' },
  '50071': { text: '같은 주문 번호(clOrdId)가 이미 접수되어 있습니다(중복 전송 방지).' },

  /* ---- 주문 ---- */
  '51000': {
    text: '주문 파라미터가 OKX 규칙과 맞지 않습니다(포지션 모드·주문 방향·수량 단위). 계좌가 헤지(롱/숏) 모드인지 확인해 주세요.',
  },
  '51001': { text: 'OKX에 없는 종목입니다(상장폐지·티커 변경). 감시 목록에서 제외합니다.' },
  '51004': { text: '현재 레버리지에서 허용되는 최대 포지션 수량을 넘었습니다. 레버리지나 수량을 줄여 주세요.' },
  '51005': { text: 'OKX 최대 주문 수량을 넘었습니다. 수량을 줄여 주세요.' },
  '51006': { text: '주문 가격이 OKX 허용 가격 범위(최대 매수가·최소 매도가)를 벗어났습니다.' },
  '51007': { text: '주문 수량이 너무 작습니다(최소 1계약 이상). 리스크 %나 잔고를 키워 주세요.' },
  '51008': {
    text: '가용 증거금이 부족합니다. 거래 계좌 USDT를 확인하고, 펀딩 계좌에 있다면 OKX 앱 → 자산 → 이체(펀딩→거래)로 옮겨 주세요.',
  },
  '51010': { text: '현재 계좌 모드에서는 지원하지 않는 요청입니다(레버리지·격리 설정 등). 계정 등급을 확인해 주세요.' },
  '51011': { text: '같은 주문 ID가 이미 있습니다(중복 전송 방지).' },
  '51015': { text: '종목(instId)과 상품 유형(instType)이 맞지 않습니다.' },
  '51016': { text: '같은 주문 번호(clOrdId)로 이미 접수된 주문입니다(중복 전송 방지).' },
  '51020': { text: '주문 수량이 OKX 최소 단위보다 작습니다.' },
  '51021': { text: '아직 상장되지 않은 종목입니다.' },
  '51022': { text: '이 계약은 거래가 정지된 상태입니다. 잠시 뒤 다시 시도해 주세요.' },
  '51023': { text: '해당 포지션이 없습니다(이미 닫힘).' },
  '51024': { text: '거래 계정이 동결·제한되어 주문할 수 없습니다. OKX 계정 상태를 확인해 주세요.' },
  '51027': { text: '만기된 계약입니다. 다음 만기 종목으로 바꿔 주세요.' },
  '51028': { text: '인도(정산) 중인 계약입니다. 잠시 뒤 다시 시도해 주세요.' },
  '51029': { text: '정산 중인 계약입니다. 잠시 뒤 다시 시도해 주세요.' },
  '51039': {
    text: '포트폴리오 마진 계좌에서는 선물의 교차 레버리지를 조정할 수 없습니다. 레버리지 설정을 건너뜁니다.',
  },
  '51116': { text: '주문 가격 또는 트리거 가격이 OKX 허용 상한을 넘었습니다.' },
  '51121': { text: '주문 수량이 계약 단위(lotSz)의 배수가 아닙니다. 수량을 단위에 맞춰 내림합니다.' },
  '51131': { text: '증거금이 부족해 주문을 받을 수 없습니다.' },
  '51155': { text: '거주 지역의 규제 제한으로 이 종목은 거래할 수 없습니다.' },
  '51169': { text: '청산할 포지션이 없습니다(이미 닫힘).' },
  '51171': { text: '청산할 포지션이 없습니다(이미 닫힘).' },
  '51277': { text: 'TP(익절) 트리거 가격은 최신 체결가보다 높을 수 없습니다.' },
  '51278': { text: 'SL(손절) 트리거 가격은 최신 체결가보다 낮을 수 없습니다.' },
  '51279': { text: 'TP(익절) 트리거 가격은 최신 체결가보다 낮을 수 없습니다.' },
  '51280': { text: 'SL(손절) 트리거 가격은 최신 체결가보다 높을 수 없습니다.' },
  '51300': { text: 'TP(익절) 트리거 가격이 마크 가격보다 높습니다.' },
  '51302': { text: 'SL(손절) 트리거 가격이 마크 가격보다 낮습니다.' },
  '51303': { text: 'TP(익절) 트리거 가격이 마크 가격보다 낮습니다.' },
  '51304': { text: 'SL(손절) 트리거 가격이 마크 가격보다 높습니다.' },
  '51333': { text: '헤지 모드 청산 주문에는 TP/SL을 함께 걸 수 없습니다.' },
  '51603': { text: 'OKX에서 그 주문을 찾지 못했습니다. 주문이 실제로 접수됐는지 OKX 주문 내역을 확인해 주세요.' },
  '50011': { text: 'OKX 요청 한도를 넘었습니다. 잠시 뒤 자동으로 다시 시도합니다.' },
  '50013': { text: 'OKX 요청 한도를 넘었습니다. 잠시 뒤 자동으로 다시 시도합니다.' },
  '59000': { text: 'OKX 계정 설정 때문에 주문할 수 없습니다(포지션 모드·증거금 모드 확인).' },
  '59002': { text: '설정을 바꾸려면 대기 주문·포지션을 먼저 정리해야 합니다.' },

  /* ---- 자체 점검 코드 ---- */
  'guard:size': { text: '주문 수량이 최소 단위보다 작아 주문하지 않았습니다.' },
  'guard:tp': { text: '목표가·손절가가 현재가와 같은 방향이라 주문하지 않았습니다.' },
  'guard:max': { text: '주문 수량이 OKX 최대 주문 수량을 넘어 주문하지 않았습니다.' },
  'guard:state': { text: '거래가 정지된 종목이라 주문하지 않았습니다.' },
  contract: { text: '계약 단위를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.' },
  order: { text: '주문을 처리하지 못했습니다.' },
  empty: { text: '계좌 응답이 비어 있습니다.' },
};

/** 원문 메시지에서 흔한 원인을 짚는다(코드가 낯설 때). */
function fromMessage(raw: string): string {
  const text = (raw || '').toLowerCase();
  if (!text) return '';
  if (text.includes('insufficient')) return '잔고가 부족합니다.';
  if (text.includes('too many') || text.includes('rate limit')) return '요청이 너무 잦습니다. 잠시 뒤 다시 시도합니다.';
  if (text.includes('does not exist') || text.includes('instrument')) return 'OKX에 없는 종목입니다.';
  if (text.includes('timestamp') || text.includes('time')) return '기기 시각이 OKX 기준과 다릅니다. 자동 시간 설정을 켜 주세요.';
  if (text.includes('signature') || text.includes('sign')) return '서명이 맞지 않습니다. Secret Key를 다시 확인해 주세요.';
  if (text.includes('passphrase')) return 'Passphrase가 맞지 않습니다.';
  if (text.includes('whitelist')) return 'IP 화이트리스트에 이 기기가 없습니다.';
  if (text.includes('api key') || text.includes('apikey')) return 'API Key가 올바르지 않습니다.';
  if (text.includes('posside') || text.includes('position mode')) {
    return '포지션 모드(헤지/단방향)와 주문 방향이 맞지 않습니다.';
  }
  if (text.includes('failed to fetch') || text.includes('load failed') || text.includes('network')) {
    return 'OKX에 연결하지 못했습니다(네트워크·CORS).';
  }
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

/** 하위 코드(`51008_1000`)도 상위 코드로 판정한다 */
const baseOf = (code: string | null | undefined): string => {
  const key = String(code ?? '').trim();
  return key.includes('_') ? key.split('_')[0] : key;
};

const has = (code: string | null | undefined, list: string[]): boolean => {
  const base = baseOf(code);
  return !!base && list.includes(base);
};

export function isAuthError(code?: string | null): boolean {
  return has(code, [
    'no-keys',
    'network',
    '50100',
    '50101',
    '50102',
    '50103',
    '50104',
    '50105',
    '50106',
    '50110',
    '50111',
    '50112',
    '50113',
    '50114',
    '50119',
    '50120',
    '50121',
  ]);
}

/** 기기 시각 차이 — 30초 넘으면 모든 서명 요청이 50102 로 거절된다 */
export function isTimeSkewError(code?: string | null): boolean {
  return has(code, ['50102', '50112']);
}

export function isInsufficientError(code?: string | null): boolean {
  // 51008_* 전부(증거금·잔고·차입 한도)와 현물 잔고 부족(51131), 최소 주문 금액(50122)
  return has(code, ['51008', '51131', '50122']);
}

export function isPositionModeError(code?: string | null): boolean {
  // 59000 = 설정 변경/포지션 모드 문제. 51000(파라미터)은 포지션 모드 말고도 원인이 많아
  // 자동 모드 전환 대상으로 삼지 않는다 — 진단 문구는 okxPrivate.orderHint 가 원문(posSide)으로 판단한다.
  return has(code, ['59000']);
}

export function isPriceTickError(code?: string | null, raw?: string | null): boolean {
  if (has(code, ['51000'])) return true;
  return /must be a multiple|tick|px/i.test(raw ?? '') && /price|px/i.test(raw ?? '');
}

export function isSizeError(code?: string | null): boolean {
  return has(code, ['51007', '51020', '51121', '50122', 'guard:size', 'guard:max']);
}

export function isSymbolError(code?: string | null, raw?: string | null): boolean {
  if (has(code, ['51001', '51021'])) return true;
  return /does not exist|delisted|instrument id/i.test(raw ?? '');
}

export function isTpSlError(code?: string | null): boolean {
  return has(code, ['guard:tp', '51277', '51278', '51279', '51280', '51300', '51302', '51303', '51304']);
}

export function isRetryableError(code?: string | null): boolean {
  return has(code, ['429', '50011', '50013', '50004', '50026']);
}

/**
 * 같은 clOrdId 로 **이미 접수된** 주문 — 새 주문을 넣은 것이 아니므로 "성공"으로 돌려준다.
 * (공식 표: 51016 Client order ID already exists · 51011 Order ID already exists · 50071 already exists)
 * 51603(Order does not exist)은 여기 넣지 않는다 — 그건 접수가 확인되지 않은 상태다.
 */
export const DUPLICATE_ORDER_CODES = ['51011', '51016', '50071'] as const;

export function isDuplicateOrderCode(code?: string | null): boolean {
  return has(code, [...DUPLICATE_ORDER_CODES]);
}

/** 네이티브 자동 보정 기록의 한글 라벨 — 로그에 그대로 붙는다 */
export const RECOVERY_LABEL: Record<string, string> = {
  tick: '호가 단위 보정',
  size: '수량 단위 보정',
  'mode-flip': '포지션 모드 보정',
  margin: '증거금 95%로 축소',
  retry: '잠깐 대기 후 재시도',
};
