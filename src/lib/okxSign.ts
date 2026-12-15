/**
 * 🔏 OKX v5 Private API 서명 — **브라우저(Web Crypto)** 판.
 *
 *  네이티브(`android/.../OkxApi.java`)가 HmacSHA256 + Base64 로 만들던 값을 그대로 만든다.
 *  OKX 는 `Origin: https://hw3238.github.io` 에 대해 CORS 를 허용하므로(`access-control-allow-headers: *`)
 *  브라우저에서도 서명·호출이 가능하다 — 이 파일이 그 서명 부분만 맡는다.
 *
 *  규격
 *    · timestamp = ISO-8601 UTC 밀리초 (`2026-12-15T12:34:56.789Z`) — 네이티브와 같은 표기
 *    · prehash   = timestamp + METHOD + requestPath + body
 *    · sign      = Base64( HMAC-SHA256(secret, prehash) )
 *    · 헤더      = OK-ACCESS-KEY / OK-ACCESS-SIGN / OK-ACCESS-TIMESTAMP / OK-ACCESS-PASSPHRASE
 *    · 모의투자  = `x-simulated-trading: 1` (시스템 계정 키로 만든 키에만 유효)
 *
 *  · secret 은 이 파일을 거쳐 서명에만 쓰이고 밖으로 나가지 않는다(반환값은 서명 문자열).
 *  · `crypto.subtle` 은 보안 컨텍스트(https·localhost)에서만 있다 — 없으면 `okxCryptoReady()` 가 false.
 *  · Node 22 에도 `crypto.subtle` 이 있어 `npm run check:okx-browser` 로 같은 값을 검증한다.
 */

export const OKX_BASE = 'https://www.okx.com';

/** 브라우저에서 서명할 수 있는 환경인가 — https(또는 localhost) + Web Crypto */
export function okxCryptoReady(): boolean {
  try {
    return typeof crypto !== 'undefined' && typeof crypto.subtle?.importKey === 'function';
  } catch {
    return false;
  }
}

/** OKX 가 요구하는 ISO-8601 UTC 타임스탬프(밀리초) — `new Date().toISOString()` 과 같은 표기 */
export function okxTimestamp(now: number = Date.now()): string {
  return new Date(now).toISOString();
}

/** 서명 대상 문자열 — timestamp + METHOD(대문자) + requestPath(쿼리 포함) + body */
export function okxPrehash(timestamp: string, method: string, requestPath: string, body = ''): string {
  return `${timestamp}${String(method || 'GET').toUpperCase()}${requestPath}${body ?? ''}`;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * 바이트 → Base64 (패딩 포함).
 * · `btoa`·`Buffer` 없이 순수 계산만 쓴다 — 브라우저·Node 가 같은 결과를 낸다(테스트 결정성).
 */
export function base64FromBytes(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    out += B64[b0 >> 2];
    out += B64[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? B64[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < bytes.length ? B64[b2 & 0x3f] : '=';
  }
  return out;
}

/** HMAC-SHA256 → Base64 — OKX `OK-ACCESS-SIGN` 값 */
export async function okxHmacBase64(secret: string, message: string): Promise<string> {
  if (!okxCryptoReady()) throw new Error('이 브라우저에서는 서명(Web Crypto)을 쓸 수 없습니다. https 주소로 열어 주세요.');
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(secret ?? '')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(String(message ?? '')));
  return base64FromBytes(new Uint8Array(sig));
}

/** 서명 한 번에 — `okxHmacBase64(secret, okxPrehash(...))` */
export async function okxSignature(
  secret: string,
  timestamp: string,
  method: string,
  requestPath: string,
  body = '',
): Promise<string> {
  return okxHmacBase64(secret, okxPrehash(timestamp, method, requestPath, body));
}

/**
 * OKX clOrdId — **영문·숫자만 32자 이내**(하이픈·밑줄은 거절된다).
 * 네이티브 `OkxApi.clOrdId` 와 같은 규칙.
 */
export function okxClOrdId(raw: string | null | undefined): string {
  const text = String(raw ?? '').replace(/[^A-Za-z0-9]/g, '');
  return text.length > 32 ? text.slice(0, 32) : text;
}

/** COTA 심볼(`BTCUSDT`) → OKX instId(`BTC-USDT-SWAP`) */
export function okxInstId(symbol: string | null | undefined): string {
  const raw = String(symbol ?? '').trim().toUpperCase();
  if (!raw) return '';
  if (raw.includes('-')) return raw;
  const base = raw.endsWith('USDT') ? raw.slice(0, -4) : raw;
  return `${base}-USDT-SWAP`;
}

/** OKX instId(`BTC-USDT-SWAP`) → COTA 심볼(`BTCUSDT`) */
export function okxSymbolOf(instId: string | null | undefined): string {
  const raw = String(instId ?? '').trim().toUpperCase();
  if (!raw) return '';
  if (!raw.includes('-')) return raw;
  return `${raw.split('-')[0]}USDT`;
}

/** 요청 한도 응답(HTTP 429 · OKX 50011/50013) — 한 번 쉬었다 다시 시도한다 */
export function okxRateLimited(code: string | null | undefined): boolean {
  const c = String(code ?? '').trim();
  return c === '429' || c === '50011' || c === '50013';
}
