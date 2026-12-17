/**
 * ⚡ OKX v5 Private API 클라이언트 — **브라우저(웹 배포본)에서 직접** 서명·호출한다.
 *
 *  왜 브라우저에서 되나
 *    OKX 가 `Origin: https://hw3238.github.io` 에 대해 CORS 를 허용한다
 *    (`access-control-allow-origin: https://hw3238.github.io`, `access-control-allow-headers: *`).
 *    그래서 앱(APK)이 `OkxApi.java` 로 하던 서명·주문을 웹에서 Web Crypto 서명으로 그대로 할 수 있다.
 *
 *  이 파일의 원칙
 *    · **네이티브 `OkxApi.java` 와 같은 규칙**을 쓴다 — 심볼 변환·계약 수 변환·호가 배수·수량 내림·
 *      OCO/conditional 병합 조회·amend sCode 검사·본절 SL 폴백이 모두 같은 순서와 같은 한글 사유를 낸다.
 *      (APK와 웹이 서로 다른 주문을 넣으면 같은 설정으로도 결과가 달라진다)
 *    · 키는 `okxKeys.ts`(localStorage)에서 읽고, **서명에만** 쓰며 반환값에 넣지 않는다.
 *    · 공개 시세(계약 스펙·호가·캔들)는 이 파일 안에서 가져와 캐시한다 — `okx.ts` 의 캐시와 섞이지 않게
 *      분리해 두어야 단위 테스트(fetch 모킹)가 결정적이다.
 *    · 모든 요청은 `requestGate`(다른 OKX 호출과 공유)를 지난다 — 탭이 여러 개여도 한도를 나눠 쓴다.
 */
import type { PlaceOrderParams } from '../lib/autotrade';
import { priceText, roundToTick } from '../lib/autotrade';
import type {
  OkxAccount,
  OkxBreakevenResult,
  OkxOrderResult,
  OkxPartialTpResult,
  OkxPosition,
} from '../lib/native';
import {
  formatOkxErrorKo,
  isDuplicateOrderCode,
  isInsufficientError,
  isPositionModeError,
} from '../lib/okxErrors';
import {
  OKX_BASE,
  okxClOrdId,
  okxInstId,
  okxRateLimited,
  okxSignature,
  okxSymbolOf,
  okxTimestamp,
} from '../lib/okxSign';
import { gated, sleep } from './rateLimiter';

/* ------------------------------------------------------------------ *
 * 오류
 * ------------------------------------------------------------------ */

/** OKX 가 돌려준 오류(`code` + 영문 `msg`) — 화면에는 `friendly()`(한글)를 쓴다 */
export class OkxApiError extends Error {
  readonly code: string;
  /** 거래소 원문(영문) — 표기에만 쓴다 */
  readonly raw: string;
  /** 실패 전에 스스로 했던 보정(한글) */
  readonly recovery: string[] = [];

  constructor(code: string, raw?: string) {
    const message = raw && raw.trim() ? raw.trim() : `OKX 오류 ${code}`;
    super(message);
    this.name = 'OkxApiError';
    this.code = String(code ?? '');
    this.raw = raw && raw.trim() ? raw.trim() : '';
  }

  /** 사용자가 바로 읽는 한 문장(원문 코드는 뒤 괄호) */
  friendly(): string {
    return formatOkxErrorKo(this.code, this.raw || this.message);
  }

  /** 종목 자체를 쓸 수 없음(상장폐지·거래 제한) — 감시 목록에서 빼야 한다 */
  symbolGone(): boolean {
    if (this.code === '51001') return true;
    return /does not exist|delisted|instrument id/i.test(this.raw);
  }
}

/** 키 집합 — 서명에 쓰는 원문. 화면·로그로 내보내지 않는다. */
export interface OkxKeySetInput {
  apiKey: string;
  secret: string;
  passphrase: string;
  demo: boolean;
}

function assertKeys(keys: OkxKeySetInput | null | undefined): OkxKeySetInput {
  if (!keys || !keys.apiKey?.trim() || !keys.secret?.trim() || !keys.passphrase?.trim()) {
    throw new OkxApiError('no-keys', 'API 키가 연결되지 않았습니다.');
  }
  return keys;
}

/** 실패 사유를 화면이 쓰는 형태(`code`·`raw`·한글 `error`)로 */
function orderFailure(e: unknown, extra: Partial<OkxOrderResult> = {}): OkxOrderResult {
  if (e instanceof OkxApiError) {
    return { ok: false, error: e.friendly(), code: e.code, raw: e.raw, ...extra };
  }
  return { ok: false, error: e instanceof Error ? e.message : String(e), ...extra };
}

/* ------------------------------------------------------------------ *
 * Private 요청 (서명)
 * ------------------------------------------------------------------ */

type OkxMethod = 'GET' | 'POST';

async function requestOnce(
  keys: OkxKeySetInput,
  method: OkxMethod,
  path: string,
  bodyText: string,
): Promise<unknown[]> {
  const k = assertKeys(keys);
  const ts = okxTimestamp();
  const sign = await okxSignature(k.secret, ts, method, path, bodyText);
  const headers: Record<string, string> = {
    accept: 'application/json',
    'OK-ACCESS-KEY': k.apiKey,
    'OK-ACCESS-SIGN': sign,
    'OK-ACCESS-TIMESTAMP': ts,
    'OK-ACCESS-PASSPHRASE': k.passphrase,
  };
  if (bodyText) headers['content-type'] = 'application/json';
  // 모의투자 — 시스템 계정(Demo)에서 만든 키에만 유효하다
  if (k.demo) headers['x-simulated-trading'] = '1';

  let res: Response;
  try {
    res = await gated(() =>
      fetch(`${OKX_BASE}${path}`, { method, headers, body: bodyText ? bodyText : undefined }),
    );
  } catch {
    // fetch 자체가 실패한 경우(오프라인·CORS·광고차단·사파리 "Load failed")는 HTTP 코드가 없다.
    // 그대로 두면 화면에 "Failed to fetch" 만 남아 원인을 알 수 없으므로 한글 코드로 바꾼다.
    throw new OkxApiError(
      'network',
      'OKX에 연결하지 못했습니다(네트워크·CORS). https 주소로 열었는지, VPN·광고차단이 OKX 요청을 막고 있지 않은지 확인해 주세요.',
    );
  }
  const text = await res.text();
  let json: { code?: unknown; msg?: unknown; data?: unknown };
  try {
    json = JSON.parse(text) as { code?: unknown; msg?: unknown; data?: unknown };
  } catch {
    throw new OkxApiError(`http-${res.status}`, `OKX 응답을 읽을 수 없습니다 (HTTP ${res.status})`);
  }
  const code = String(json.code ?? '');
  if (code !== '0') {
    // OKX v5 는 주문 거절 시 최상위 code="1"·msg="All operations failed" 만 주고,
    // 진짜 사유(sCode·sMsg — 예: 51008·51020·51603·59000)는 data[0] 안에 담는다.
    // 여기서 sCode 를 꺼내 던져야 화면에 실제 사유가 보이고, 중복 주문(51603)·종목 폐지(51001)
    // 같은 분기에도 닿는다. sCode 가 없거나 '0' 이면 종전처럼 최상위 code·msg 를 쓴다.
    const rows = Array.isArray(json.data) ? (json.data as Array<Record<string, unknown> | null>) : [];
    const errItem = rows.find((item) => {
      if (!item || typeof item !== 'object') return false;
      const sCode = String(item.sCode ?? '');
      return sCode !== '' && sCode !== '0';
    });
    if (errItem) throw new OkxApiError(String(errItem.sCode), String(errItem.sMsg ?? json.msg ?? ''));
    throw new OkxApiError(code, String(json.msg ?? ''));
  }
  return Array.isArray(json.data) ? (json.data as unknown[]) : [];
}

/**
 * Private 요청 — 응답 `data` 배열을 돌려준다.
 *  · 429/50011/50013(요청 한도)은 GET 만 한 번 쉬었다 다시 시도한다(쓰기는 중복 위험이 있어 재시도하지 않는다).
 *  · body 가 있으면 **보낸 문자열 그대로** 서명한다(JSON 재직렬화로 서명이 어긋나지 않게).
 */
export async function okxPrivateRequest(
  keys: OkxKeySetInput,
  method: OkxMethod,
  path: string,
  body?: unknown,
): Promise<unknown[]> {
  const bodyText = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  try {
    return await requestOnce(keys, method, path, bodyText);
  } catch (e) {
    if (!(e instanceof OkxApiError) || method !== 'GET' || !okxRateLimited(e.code)) throw e;
    await sleep(650);
    return requestOnce(keys, method, path, bodyText);
  }
}

/** Public 요청(서명 없음) — 계약 스펙·호가·캔들. 실패는 두 번까지 백오프. */
async function publicGet<T = Record<string, unknown>>(path: string): Promise<T[]> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      let res: Response;
      try {
        res = await gated(() => fetch(`${OKX_BASE}${path}`, { headers: { accept: 'application/json' } }));
      } catch {
        throw new OkxApiError('network', 'OKX 공개 시세에 연결하지 못했습니다(네트워크·CORS).');
      }
      const text = await res.text();
      let json: { code?: unknown; msg?: unknown; data?: unknown };
      try {
        json = JSON.parse(text) as { code?: unknown; msg?: unknown; data?: unknown };
      } catch {
        throw new OkxApiError(`http-${res.status}`, `OKX 응답을 읽을 수 없습니다 (HTTP ${res.status})`);
      }
      const code = String(json.code ?? '');
      if (code !== '0') throw new OkxApiError(code, String(json.msg ?? ''));
      return Array.isArray(json.data) ? (json.data as T[]) : [];
    } catch (e) {
      const retryable = e instanceof OkxApiError ? okxRateLimited(e.code) : attempt < 1;
      if (!retryable || attempt >= 2) throw e;
      await sleep(400 * (attempt + 1));
    }
  }
}

/* ------------------------------------------------------------------ *
 * 계약 스펙 · 호가 · 캔들 (공개 API, 캐시)
 * ------------------------------------------------------------------ */

/** 계약 스펙 — 수량·호가 변환의 기준(네이티브 `OkxApi.ContractLimits` 와 같은 값) */
export interface OkxContractLimits {
  instId: string;
  /** 계약 1개의 기초자산 수량 */
  ctVal: number;
  lotSz: number;
  minSz: number;
  /** 코인 수량 최소 주문 = minSz × ctVal */
  minTradeNum: number;
  /** OKX 최소 주문 금액(USDT) — v5 는 명시값이 없어 5 USDT 로 본다(계약 최소금액 규칙) */
  minTradeUSDT: number;
  pricePlace: number;
  priceEndStep: number;
  /** 코인 수량 소수 자리(lotSz × ctVal) */
  volumePlace: number;
  maxLever: number;
  /** 시장가 1회 최대 계약 수(maxMktSz) — 넘으면 OKX 가 51005 로 거절한다 */
  maxMktSz: number;
  /** 종목 상태(live·suspend·preopen 등) — live 가 아니면 주문할 수 없다 */
  state: string;
}

const LIMITS_TTL_MS = 30 * 60_000;
const LIMITS_FAIL_TTL_MS = 60_000;
const QUOTE_TTL_MS = 5_000;
const CANDLE_TTL_MS = 60_000;
const SETTINGS_TTL_MS = 5 * 60_000;

const limitsCache = new Map<string, { at: number; limits: OkxContractLimits }>();
const limitsFailedAt = new Map<string, number>();
const quoteCache = new Map<string, { at: number; price: number }>();
const candleCache = new Map<string, { at: number; rows: ClosedCandle[] }>();
const configCache = new Map<string, { at: number; config: OkxAccountConfig }>();
const fundingCache = new Map<string, { at: number; usdt: number }>();

/** 테스트·키 교체 시 캐시 비우기 */
export function resetOkxPrivateCache(): void {
  limitsCache.clear();
  limitsFailedAt.clear();
  quoteCache.clear();
  candleCache.clear();
  configCache.clear();
  fundingCache.clear();
}

/** `0.00010` → { decimals: 5, step: 10 } — 네이티브 `OkxApi.tickOf` 와 같은 규칙 */
export function tickOf(tickSz: string | null | undefined): { decimals: number; step: number } {
  const text = String(tickSz ?? '').trim();
  const value = Number(text);
  if (!(value > 0)) return { decimals: 0, step: 1 };
  const dot = text.indexOf('.');
  const decimals = dot >= 0 ? text.slice(dot + 1).replace(/0+$/, '').length : 0;
  const place = Math.max(0, Math.min(8, decimals));
  const step = Math.round(value * 10 ** place);
  return { decimals: place, step: step > 0 ? step : 1 };
}

/** 수량 스텝(lotSz × ctVal)의 소수 자리 */
function decimalsOf(step: number): number {
  if (!(step > 0)) return 0;
  for (let d = 0; d <= 8; d += 1) {
    const scaled = step * 10 ** d;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-9) return d;
  }
  return 8;
}

/** 계약 스펙 — 30분 캐시, 실패는 60초 기억(같은 실패로 매 주기 두드리지 않는다) */
export async function contractLimits(symbol: string): Promise<OkxContractLimits | null> {
  const raw = String(symbol ?? '').trim().toUpperCase();
  if (!raw) return null;
  const cached = limitsCache.get(raw);
  const now = Date.now();
  if (cached && now - cached.at < LIMITS_TTL_MS) return cached.limits;
  const failedAt = limitsFailedAt.get(raw);
  if (failedAt && now - failedAt < LIMITS_FAIL_TTL_MS) return null;
  try {
    const rows = await publicGet<Record<string, string>>(
      `/api/v5/public/instruments?instType=SWAP&instId=${encodeURIComponent(okxInstId(raw))}`,
    );
    const row = rows[0];
    if (!row) {
      limitsFailedAt.set(raw, now);
      return null;
    }
    const ctVal = Number(row.ctVal);
    const lotSz = Number(row.lotSz);
    const minSz = Number(row.minSz);
    const tick = tickOf(row.tickSz);
    if (!(ctVal > 0) || !(lotSz > 0) || !(tick.step > 0)) {
      limitsFailedAt.set(raw, now);
      return null;
    }
    const minTradeNum = (minSz > 0 ? minSz : lotSz) * ctVal;
    const limits: OkxContractLimits = {
      instId: String(row.instId ?? okxInstId(raw)),
      ctVal,
      lotSz,
      minSz: minSz > 0 ? minSz : lotSz,
      minTradeNum,
      // OKX v5 는 종목별 최소 주문 금액을 주지 않는다 — 계약 최소 금액(5 USDT)으로 본다.
      minTradeUSDT: 5,
      pricePlace: tick.decimals,
      priceEndStep: tick.step,
      volumePlace: decimalsOf(lotSz * ctVal),
      maxLever: Number(row.lever) > 0 ? Math.round(Number(row.lever)) : 0,
      maxMktSz: Number(row.maxMktSz) > 0 ? Number(row.maxMktSz) : 0,
      state: String(row.state ?? '').toLowerCase(),
    };
    limitsCache.set(raw, { at: now, limits });
    limitsFailedAt.delete(raw);
    return limits;
  } catch {
    limitsFailedAt.set(raw, now);
    return null;
  }
}

/** 소수 문자열 — 지수 표기 없이, 불필요한 0 제거(`0.0005` · `2`) */
export function plainNum(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const fixed = value.toFixed(8).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return fixed === '-0' || fixed === '' ? '0' : fixed;
}

/**
 * 코인 수량 → OKX 계약 수 문자열(lotSz 내림).
 * · OKX 주문 단위는 **계약 수(sz)** — COTA 는 코인 수량으로 계산하므로 여기서 변환한다.
 * · 내림이라 계획한 리스크를 넘기지 않는다. 실패하면 빈 문자열.
 */
export function contractsText(coins: number, limits: OkxContractLimits | null): string {
  if (!limits || !(coins > 0)) return '';
  const contracts = coins / limits.ctVal;
  const lots = Math.floor(contracts / limits.lotSz + 1e-9);
  const sz = lots * limits.lotSz;
  if (!(sz > 0)) return '';
  return plainNum(sz);
}

/** 마지막 체결가 — 5초 캐시. 실패하면 0(이전 값을 살린다) */
export async function lastPrice(symbol: string): Promise<number> {
  const raw = String(symbol ?? '').trim().toUpperCase();
  if (!raw) return 0;
  const now = Date.now();
  const cached = quoteCache.get(raw);
  if (cached && now - cached.at < QUOTE_TTL_MS) return cached.price;
  try {
    const rows = await publicGet<Record<string, string>>(
      `/api/v5/market/ticker?instId=${encodeURIComponent(okxInstId(raw))}`,
    );
    const price = Number(rows[0]?.last ?? 0);
    if (price > 0) {
      quoteCache.set(raw, { at: now, price });
      return price;
    }
    return cached ? cached.price : 0;
  } catch {
    return cached ? cached.price : 0;
  }
}

/** 마감 캔들 — 오래된 → 최신 순(`confirm === '1'` 봉만, 60초 캐시) */
export interface ClosedCandle {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export async function candlesClosed(
  symbol: string,
  bar: '1m' | '5m' | '15m' | '1H' | '4H',
  limit = 40,
): Promise<ClosedCandle[]> {
  const raw = String(symbol ?? '').trim().toUpperCase();
  if (!raw) return [];
  const want = Math.max(10, Math.min(300, Math.round(limit) + 1));
  const key = `${raw}|${bar}|${want}`;
  const now = Date.now();
  const cached = candleCache.get(key);
  if (cached && now - cached.at < CANDLE_TTL_MS) return cached.rows;
  try {
    const rows = await publicGet<string[]>(
      `/api/v5/market/candles?instId=${encodeURIComponent(okxInstId(raw))}&bar=${bar}&limit=${want}`,
    );
    const out: ClosedCandle[] = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 9) continue;
      if (String(row[8]) !== '1') continue; // 진행 중 봉 제외
      const candle = {
        ts: Number(row[0]),
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: Number(row[4]),
      };
      if (candle.ts > 0 && candle.close > 0) out.push(candle);
    }
    out.sort((a, b) => a.ts - b.ts);
    candleCache.set(key, { at: now, rows: out });
    return out;
  } catch {
    return cached ? cached.rows : [];
  }
}

/* ------------------------------------------------------------------ *
 * 계좌
 * ------------------------------------------------------------------ */

export interface OkxAccountConfig {
  /** `long_short_mode`(헤지) / `net_mode`(단방향) */
  posMode: string;
  /** COTA 표기 — `hedge_mode` / `one_way_mode` */
  holdMode: 'hedge_mode' | 'one_way_mode';
  /** 계정 등급(1 단순 · 2 단일통화 · 3 다통화 · 4 포트폴리오) */
  acctLv: string;
  /** 이 API 키의 권한 — `read_only` / `trade` / `withdraw` 를 쉼표로 (OKX account/config 의 `perm`) */
  perm: string;
  /** 키에 묶인 IP 대역(없으면 "") — 브라우저 IP가 다르면 50110 */
  ip: string;
  /** 자동차입 여부 */
  autoLoan: boolean;
}

/** 계정 등급 표기 — 주문 가능 범위를 사용자가 바로 알아보게 */
export const ACCT_LEVEL_LABEL: Record<string, string> = {
  '1': '단순(Spot)',
  '2': '단일통화 증거금',
  '3': '다통화 증거금',
  '4': '포트폴리오 마진',
};

/** 계좌 설정(포지션 모드·계정 등급·키 권한) — 5분 캐시. 주문·청산의 posSide 판단 기준. */
export async function accountConfig(keys: OkxKeySetInput): Promise<OkxAccountConfig> {
  const k = assertKeys(keys);
  const id = `${k.apiKey}|${k.demo}`;
  const now = Date.now();
  const cached = configCache.get(id);
  if (cached && now - cached.at < SETTINGS_TTL_MS) return cached.config;
  const rows = await okxPrivateRequest(k, 'GET', '/api/v5/account/config');
  const row = (rows[0] ?? {}) as Record<string, string>;
  const posMode = String(row.posMode ?? '') === 'long_short_mode' ? 'long_short_mode' : 'net_mode';
  const config: OkxAccountConfig = {
    posMode,
    holdMode: posMode === 'long_short_mode' ? 'hedge_mode' : 'one_way_mode',
    acctLv: String(row.acctLv ?? ''),
    perm: String(row.perm ?? ''),
    ip: String(row.ip ?? ''),
    autoLoan: String((row as Record<string, unknown>).autoLoan ?? '').toLowerCase() === 'true',
  };
  configCache.set(id, { at: now, config });
  return config;
}

/**
 * 주문·청산의 `posSide` 를 보낼지 — **OKX 공식 규칙**.
 *  · 롱숏(헤지) 모드: 선물 주문에 posSide(long/short)가 **필수**다. 빠지면 51000.
 *  · 단방향(net) 모드: posSide 를 보내지 않는다(보내도 net 만 유효).
 *  · 호출부가 모드를 모르면(null) **계좌 설정을 직접 읽는다** — 이전에는 모르면 단방향으로 가정해
 *    헤지 계좌에서 모든 주문이 51000 으로 거절될 수 있었다.
 */
export async function resolveHedge(keys: OkxKeySetInput, requested?: string | null): Promise<boolean> {
  const mode = String(requested ?? '').toLowerCase();
  if (mode.includes('hedge')) return true;
  if (mode.includes('one_way') || mode.includes('oneway') || mode.includes('net')) return false;
  try {
    return (await accountConfig(keys)).holdMode === 'hedge_mode';
  } catch {
    return false;
  }
}

/** 펀딩 계좌의 USDT 잔고(원화 환산 없이 코인 수량) — 실패하면 -1(모름) */
export async function fundingUsdt(keys: OkxKeySetInput): Promise<number> {
  const k = assertKeys(keys);
  const id = `${k.apiKey}|${k.demo}`;
  const cached = fundingCache.get(id);
  const now = Date.now();
  if (cached && now - cached.at < 60_000) return cached.usdt;
  try {
    const rows = await okxPrivateRequest(k, 'GET', '/api/v5/asset/balances?ccy=USDT');
    let usdt = 0;
    for (const raw of rows) {
      const row = raw as Record<string, string>;
      if (String(row.ccy ?? '').toUpperCase() !== 'USDT') continue;
      usdt = Number(row.bal ?? row.availBal ?? 0) || 0;
      break;
    }
    fundingCache.set(id, { at: now, usdt });
    return usdt;
  } catch {
    return -1;
  }
}

/** 주문 실패 사유 뒤에 붙일 **계좌 진단** — 사용자가 바로 다음 행동을 할 수 있게 */
async function orderHint(keys: OkxKeySetInput, code: string, text: string): Promise<string> {
  if (isInsufficientError(code)) {
    // 51008 은 OKX **거래 계좌**의 증거금을 본다. 자금이 펀딩 계좌에 있으면 이체해야 한다.
    const funding = await fundingUsdt(keys);
    if (funding > 0) {
      return `${text} · 펀딩 계좌에 USDT $${plainNum(funding)} 있음 → OKX 앱 → 자산 → 이체(펀딩→거래) 후 다시 시도해 주세요.`;
    }
  }
  if (isPositionModeError(code) || (/^51000$/.test(code) && /posside|position mode/i.test(text))) {
    const mode = await accountConfig(keys)
      .then((c) => c.holdMode)
      .catch(() => null);
    if (mode) {
      return `${text} · 지금 계좌는 ${mode === 'hedge_mode' ? '헤지(롱/숏)' : '단방향(net)'} 모드입니다.`;
    }
  }
  return text;
}

/** 주문 결과의 한글 사유 + 계좌 진단 */
async function orderFailureHinted(keys: OkxKeySetInput, e: unknown, extra: Partial<OkxOrderResult> = {}): Promise<OkxOrderResult> {
  const fail = orderFailure(e, extra);
  if (!fail.code) return fail;
  return { ...fail, error: await orderHint(keys, fail.code, fail.error ?? '') };
}

/**
 * 잔고 + 계좌 설정 — 화면의 `연결 테스트`·주기 잔고 갱신이 쓰는 한 번의 확인.
 *  · equity: totalEq(USD 환산) → USDT eq → adjEq
 *  · available: USDT availEq → availBal → equity
 */
export async function testConnection(keys: OkxKeySetInput): Promise<OkxAccount> {
  const k = assertKeys(keys);
  try {
    const config = await accountConfig(k);
    const rows = await okxPrivateRequest(k, 'GET', '/api/v5/account/balance');
    const row = (rows[0] ?? null) as Record<string, unknown> | null;
    if (!row) throw new OkxApiError('empty', '계좌 잔고를 받지 못했습니다.');
    let usdtEq = 0;
    let usdtAvail = 0;
    const details = Array.isArray(row.details) ? (row.details as Array<Record<string, string>>) : [];
    for (const d of details) {
      if (String(d.ccy ?? '').toUpperCase() !== 'USDT') continue;
      usdtEq = Number(d.eq ?? 0) || 0;
      const availEq = Number(d.availEq ?? 0) || 0;
      const availBal = Number(d.availBal ?? 0) || 0;
      usdtAvail = availEq > 0 ? availEq : availBal;
      break;
    }
    const totalEq = Number(row.totalEq ?? 0) || 0;
    const adjEq = Number(row.adjEq ?? 0) || 0;
    const equity = totalEq > 0 ? totalEq : usdtEq > 0 ? usdtEq : adjEq;
    const upl = Number(row.upl ?? 0) || 0;
    // 거래 계좌 USDT 가 0 이면 **펀딩 계좌**를 한 번 확인한다 — 51008 의 가장 흔한 원인이다
    // (OKX 는 자동매매·선물 주문에 거래(unified) 계좌만 쓴다. 펀딩 계좌 자금은 이체가 필요하다).
    const funding = usdtAvail > 0 ? undefined : await fundingUsdt(k);
    return {
      ok: true,
      demo: k.demo,
      equity,
      available: usdtAvail > 0 ? usdtAvail : Math.max(0, equity),
      unrealizedPL: upl,
      posMode: config.holdMode,
      acctLv: config.acctLv,
      perm: config.perm,
      fundingUsdt: funding != null && funding >= 0 ? funding : undefined,
      accountMode: 'okx',
    };
  } catch (e) {
    const fail = orderFailure(e);
    return { ok: false, demo: k.demo, error: fail.error, code: fail.code };
  }
}

/* ------------------------------------------------------------------ *
 * 주문 전 계좌 점검(pre-flight)
 * ------------------------------------------------------------------ */

/** 한 항목의 점검 결과 — `fail` 이 하나라도 있으면 그 상태로는 주문이 거절된다 */
export interface OkxPreflightCheck {
  id: string;
  level: 'ok' | 'warn' | 'fail';
  text: string;
}

export interface OkxPreflight {
  ok: boolean;
  error?: string;
  code?: string;
  demo: boolean;
  posMode: 'hedge_mode' | 'one_way_mode';
  acctLv: string;
  acctLvLabel: string;
  /** API 키 권한 원문(`read_only,trade`) */
  perm: string;
  canTrade: boolean;
  /** 키에 묶인 IP(없으면 "") */
  ip: string;
  /** 거래(unified) 계좌 USDT 가용 */
  tradingUsdt: number;
  /** 펀딩 계좌 USDT — 읽지 못하면 -1 */
  fundingUsdt: number;
  totalEq: number;
  available: number;
  /** 기기 시각 − OKX 서버 시각(ms). +면 기기가 빠르다. 모르면 0 + timeKnown=false */
  timeSkewMs: number;
  timeKnown: boolean;
  checks: OkxPreflightCheck[];
  /** fail 이 하나라도 있으면 true */
  blocking: boolean;
  /** 화면·로그에 쓰는 한 줄 결론 */
  summary: string;
  at: number;
}

/** 화면용 달러 표기 — 천 단위 쉼표, 소수 2자리까지(0.5 USDT 도 보이게) */
function usdText(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/**
 * 주문을 내기 전에 계좌가 **주문 가능한 상태인지** OKX 공식 항목으로 점검한다.
 *  · 기기 시각(50102) · 키 권한(50120) · 포지션 모드(posSide·51000) · IP 화이트리스트(50110)
 *  · 거래 계좌 vs 펀딩 계좌 USDT(51008) · 계정 등급(포트폴리오 마진은 레버리지 조정 불가)
 * 읽기 전용 4회(시각·설정·잔고·펀딩)만 보낸다 — 주문·이체는 하지 않는다.
 */
export async function accountPreflight(keys: OkxKeySetInput): Promise<OkxPreflight> {
  const k = assertKeys(keys);
  const at = Date.now();
  const [timeRes, cfgRes, balRes, fundRes] = await Promise.allSettled([
    publicGet<Record<string, string>>('/api/v5/public/time'),
    accountConfig(k),
    okxPrivateRequest(k, 'GET', '/api/v5/account/balance'),
    fundingUsdt(k),
  ]);

  const serverTs = timeRes.status === 'fulfilled' ? Number(timeRes.value[0]?.ts ?? 0) || 0 : 0;
  const timeKnown = serverTs > 0;
  const skew = timeKnown ? at - serverTs : 0;

  const cfg = cfgRes.status === 'fulfilled' ? cfgRes.value : null;
  const cfgFail = cfgRes.status === 'rejected' ? orderFailure(cfgRes.reason) : null;

  let totalEq = 0;
  let tradingUsdt = 0;
  let available = 0;
  let balFail: OkxOrderResult | null = null;
  if (balRes.status === 'fulfilled') {
    const row = (balRes.value[0] ?? {}) as Record<string, unknown>;
    totalEq = Number(row.totalEq ?? 0) || 0;
    const details = Array.isArray(row.details) ? (row.details as Array<Record<string, string>>) : [];
    for (const d of details) {
      if (String(d.ccy ?? '').toUpperCase() !== 'USDT') continue;
      const availEq = Number(d.availEq ?? 0) || 0;
      const availBal = Number(d.availBal ?? 0) || 0;
      tradingUsdt = availEq > 0 ? availEq : availBal;
      break;
    }
    available = tradingUsdt > 0 ? tradingUsdt : Math.max(0, totalEq);
  } else {
    balFail = orderFailure(balRes.reason);
  }

  const funding = fundRes.status === 'fulfilled' ? fundRes.value : -1;
  const perm = cfg?.perm ?? '';
  const canTrade = /(^|,)\s*trade\s*(,|$)/i.test(perm);
  const posMode = cfg?.holdMode ?? 'one_way_mode';
  const acctLv = cfg?.acctLv ?? '';
  const acctLvLabel = ACCT_LEVEL_LABEL[acctLv] ?? (acctLv ? `등급 ${acctLv}` : '알 수 없음');
  const checks: OkxPreflightCheck[] = [];
  const add = (level: OkxPreflightCheck['level'], id: string, text: string) => checks.push({ id, level, text });

  /* ① 기기 시각 — OKX 는 30초 넘게 벌어지면 모든 서명 요청을 50102 로 거절한다 */
  if (!timeKnown) {
    add('warn', 'time', 'OKX 서버 시각을 확인하지 못했습니다 — 네트워크가 막혔을 수 있습니다.');
  } else if (Math.abs(skew) > 20_000) {
    const sec = Math.round(Math.abs(skew) / 1000);
    add(
      'fail',
      'time',
      `기기 시각이 OKX보다 ${sec}초 ${skew > 0 ? '빠릅니다' : '느립니다'} — 30초를 넘으면 모든 주문이 50102로 거절됩니다. 기기의 "자동 시간 설정"을 켜 주세요.`,
    );
  } else {
    add('ok', 'time', `기기 시각 OKX와 ${Math.round(Math.abs(skew) / 1000)}초 차이 — 서명 시각 문제 없음.`);
  }

  /* ② 키 권한 */
  if (!cfg) {
    add('fail', 'perm', `계좌 설정을 읽지 못했습니다 — ${cfgFail?.error ?? '키를 확인해 주세요.'}`);
  } else if (!perm) {
    add('warn', 'perm', 'API 키 권한(perm)을 읽지 못했습니다 — 연결 테스트로 확인해 주세요.');
  } else if (!canTrade) {
    add('fail', 'perm', `API 키에 거래 권한이 없습니다(현재 권한: ${perm}) — OKX에서 "거래" 권한을 켜고 키를 다시 발급해 주세요.`);
  } else {
    add('ok', 'perm', `API 키 권한: ${perm} — 거래 권한 있음.`);
  }

  /* ③ 포지션 모드 — 주문의 posSide 규칙을 좌우한다 */
  if (cfg) {
    add(
      'ok',
      'mode',
      posMode === 'hedge_mode'
        ? '포지션 모드: 헤지(롱/숏) — 주문에 posSide를 붙입니다.'
        : '포지션 모드: 단방향(net) — posSide 없이 주문합니다.',
    );
  }

  /* ④ 계정 등급 — 포트폴리오 마진은 선물 단방향만 + 교차 레버리지 조정 불가 */
  if (acctLv === '4') {
    add('warn', 'acct', '포트폴리오 마진 계좌 — 선물은 단방향(net)만 지원하고 교차 레버리지는 조정되지 않습니다(레버리지 설정을 건너뜁니다).');
  } else if (acctLv) {
    add('ok', 'acct', `계정 등급: ${acctLvLabel}.`);
  }

  /* ⑤ IP 화이트리스트 — 브라우저 IP는 바뀔 수 있다 */
  if (cfg?.ip && cfg.ip.trim()) {
    add('warn', 'ip', `API 키에 IP 제한이 걸려 있습니다(${cfg.ip}) — 지금 브라우저 IP가 다르면 50110으로 거절됩니다.`);
  } else if (cfg) {
    add('ok', 'ip', 'IP 제한 없음 — 어디서든 같은 키로 연결됩니다.');
  }

  /* ⑥ 거래 계좌 USDT — 선물 주문은 여기서만 증거금을 쓴다 */
  if (balFail) {
    add('fail', 'trading', `거래 계좌 잔고를 읽지 못했습니다 — ${balFail.error ?? '연결을 확인해 주세요.'}`);
  } else if (tradingUsdt > 0) {
    add('ok', 'trading', `거래 계좌 USDT $${usdText(tradingUsdt)} 사용 가능.`);
  } else if (totalEq > 0.01) {
    // 다통화·포트폴리오 계좌는 다른 자산(BTC 등)이 담보로 잡혀 주문될 수 있다 — 차단하지 않고 알린다.
    add(
      'warn',
      'trading',
      `USDT 가용 $0 · 계좌 총자산 $${usdText(totalEq)} — 다통화 증거금 계좌라면 다른 자산이 담보로 주문될 수 있습니다. 51008이 나면 USDT를 확보해 주세요.`,
    );
  } else if (funding > 0) {
    add(
      'fail',
      'trading',
      `거래 계좌 USDT $0 · 펀딩 계좌 USDT $${usdText(funding)} — OKX 앱 → 자산 → 이체(펀딩→거래)로 옮겨야 주문이 됩니다.`,
    );
  } else {
    add('fail', 'trading', '거래 계좌 USDT가 $0 입니다 — OKX에서 입금하거나 펀딩 계좌에서 이체해 주세요.');
  }

  /* ⑦ 펀딩 계좌 — 자동매매가 쓰지 않는 돈이 얼마인지 */
  if (funding > 0 && tradingUsdt > 0) {
    add('warn', 'funding', `펀딩 계좌에 USDT $${usdText(funding)} — 자동매매는 거래 계좌만 씁니다(필요할 때만 이체).`);
  } else if (funding === 0) {
    add('ok', 'funding', '펀딩 계좌 USDT 없음 — 이체할 잔돈이 없습니다.');
  } else if (funding < 0) {
    add('warn', 'funding', '펀딩 계좌 잔고를 읽지 못했습니다 — 거래 계좌만 확인했습니다.');
  }

  const blocking = checks.some((c) => c.level === 'fail');
  const firstFail = checks.find((c) => c.level === 'fail');
  const summary = blocking
    ? `주문 불가 — ${firstFail?.text ?? '계좌 점검에서 문제가 발견됐습니다.'}`
    : `주문 준비 완료 — 거래 계좌 USDT $${usdText(tradingUsdt)} · ${posMode === 'hedge_mode' ? '헤지' : '단방향'} · ${acctLvLabel}`;

  return {
    ok: !cfgFail && !balFail,
    error: cfgFail?.error ?? balFail?.error,
    code: cfgFail?.code ?? balFail?.code,
    demo: k.demo,
    posMode,
    acctLv,
    acctLvLabel,
    perm,
    canTrade,
    ip: cfg?.ip ?? '',
    tradingUsdt,
    fundingUsdt: funding,
    totalEq,
    available,
    timeSkewMs: skew,
    timeKnown,
    checks,
    blocking,
    summary,
    at,
  };
}

/**
 * 보유 포지션 — 화면·규칙이 읽는 형태로 맞춰 돌려준다.
 *  · `total` 은 **코인 수량**(pos × ctVal), `holdSide` 는 long/short
 *  · TP/SL 은 포지션 응답에 없어서 **대기 중인 조건부 알고 주문**(conditional + oco)에서 붙인다.
 */
export async function positions(keys: OkxKeySetInput): Promise<OkxPosition[]> {
  const k = assertKeys(keys);
  const rows = await okxPrivateRequest(k, 'GET', '/api/v5/account/positions?instType=SWAP');
  const algoByKey = new Map<string, Record<string, string>>();
  try {
    const pending = await pendingTpslOrders(k, null);
    for (const item of pending) {
      const key = `${item.instId}|${String(item.posSide ?? 'net').toLowerCase()}`;
      if (!algoByKey.has(key)) algoByKey.set(key, item as unknown as Record<string, string>);
    }
  } catch {
    /* 알고 주문 조회 실패 — SL/TP 없이 나머지 필드만 채운다 */
  }

  const out: OkxPosition[] = [];
  for (const raw of rows) {
    const p = raw as Record<string, string>;
    const pos = Number(p.pos ?? 0) || 0;
    if (Math.abs(pos) < 1e-12) continue;
    const instId = String(p.instId ?? '');
    if (!instId.endsWith('-USDT-SWAP')) continue;
    const symbol = okxSymbolOf(instId);
    const limits = await contractLimits(symbol);
    const ctVal = limits && limits.ctVal > 0 ? limits.ctVal : 1;
    const posSide = String(p.posSide ?? '');
    const longSide = posSide.toLowerCase() === 'long' || (posSide.toLowerCase() === 'net' && pos > 0);
    const holdSide: 'long' | 'short' = longSide ? 'long' : 'short';
    const avg = Number(p.avgPx ?? 0) || 0;
    const mark = Number(p.markPx ?? 0) || 0;
    const upl = Number(p.upl ?? 0) || 0;
    const margin = Number(p.margin ?? p.imr ?? 0) || 0;
    const lever = Number(p.lever ?? 0) || 0;
    const algo = algoByKey.get(`${instId}|${(posSide || 'net').toLowerCase()}`);
    const sl = algo ? Number(algo.slTriggerPx ?? 0) || 0 : 0;
    const tp = algo ? Number(algo.tpTriggerPx ?? 0) || 0 : 0;
    out.push({
      symbol,
      holdSide,
      total: Math.abs(pos) * ctVal,
      openPriceAvg: avg,
      markPrice: mark,
      unrealizedPL: upl,
      leverage: lever,
      marginSize: margin,
      liquidationPrice: Number(p.liqPx ?? 0) || 0,
      presetStopSurplusPrice: tp,
      presetStopLossPrice: sl,
      ctime: Number(p.cTime ?? 0) || 0,
    });
  }
  return out;
}

/** 청산된 포지션 이력(최근 N일, 최대 100건) — 매매 DNA 화면이 읽는 필드 */
export async function positionHistory(keys: OkxKeySetInput, days = 90): Promise<Array<Record<string, unknown>>> {
  const k = assertKeys(keys);
  const rows = await okxPrivateRequest(k, 'GET', '/api/v5/account/positions-history?instType=SWAP&limit=100');
  const since = Date.now() - Math.max(1, days) * 86_400_000;
  const out: Array<Record<string, unknown>> = [];
  for (const raw of rows) {
    const p = raw as Record<string, string>;
    const instId = String(p.instId ?? '');
    if (!instId.endsWith('-USDT-SWAP')) continue;
    const closedAt = Number(p.uTime ?? 0) || 0;
    if (closedAt > 0 && closedAt < since) continue;
    const pnl = Number(p.realizedPnl ?? p.pnl ?? 0) || 0;
    const fee = Number(p.fee ?? 0) || 0;
    const funding = Number(p.fundingFee ?? 0) || 0;
    const liq = Number(p.liqPenalty ?? 0) || 0;
    out.push({
      symbol: okxSymbolOf(instId),
      baseCoin: instId.split('-')[0],
      holdSide: String(p.posSide ?? '').toLowerCase() === 'short' ? 'short' : 'long',
      netProfit: pnl - Math.abs(fee) + funding - Math.abs(liq),
      pnl,
      marginSize: Number(p.margin ?? 0) || 0,
      leverage: Number(p.lever ?? 0) || 0,
      openTime: Number(p.cTime ?? 0) || 0,
      closeTime: closedAt,
      positionId: String(p.posId ?? ''),
      openAvgPrice: Number(p.openAvgPx ?? 0) || 0,
      closeAvgPrice: Number(p.closeAvgPx ?? 0) || 0,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 레버리지
 * ------------------------------------------------------------------ */

/** set-leverage body — 교차에서는 posSide 없음, 격리에서만 방향을 붙인다(네이티브 `MarginMode` 규칙) */
function leverageBody(symbol: string, leverage: number, holdSide?: string | null, marginMode = 'cross') {
  const body: Record<string, unknown> = {
    instId: okxInstId(symbol),
    lever: String(Math.max(1, Math.round(leverage))),
    mgnMode: marginMode === 'isolated' ? 'isolated' : 'cross',
  };
  if (body.mgnMode === 'isolated' && holdSide) body.posSide = holdSide;
  return body;
}

/**
 * 레버리지 설정 — 실패해도 주문을 막지 않는다.
 *  · 교차(cross)는 방향별 레버리지를 받지 않는다(OKX 공식 문서: `posSide` 는 격리 + 롱숏에서만).
 *  · 격리 + 롱숏은 **방향별로 따로** 설정해야 한다 — 한 번 설정으로 반대 방향이 바뀌지 않는다.
 *  · 포트폴리오 마진(acctLv 4)은 선물 교차 레버리지를 조정할 수 없다(51039) — 보내지 않는다.
 */
export async function setLeverage(
  keys: OkxKeySetInput,
  symbol: string,
  leverage: number,
  holdSide?: string | null,
  marginMode: 'cross' | 'isolated' = 'cross',
): Promise<void> {
  const k = assertKeys(keys);
  try {
    const cfg = await accountConfig(k).catch(() => null);
    if (cfg?.acctLv === '4') return; // 포트폴리오 마진 — 교차 배율 조정 불가(51039)
  } catch {
    /* 설정을 못 읽어도 주문은 시도한다 */
  }
  const send = async (side?: string | null): Promise<boolean> => {
    try {
      await okxPrivateRequest(k, 'POST', '/api/v5/account/set-leverage', leverageBody(symbol, leverage, side, marginMode));
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      // 방향(posSide)을 요구하는 계정 → 방향을 붙여 한 번 더
      if (marginMode === 'cross' && /posside/i.test(message)) {
        try {
          await okxPrivateRequest(k, 'POST', '/api/v5/account/set-leverage', leverageBody(symbol, leverage, holdSide, marginMode));
          return true;
        } catch {
          return false;
        }
      }
      return false;
    }
  };

  if (marginMode === 'isolated') {
    // 롱숏(헤지) 계좌: long·short 각각 설정해야 한다(방향마다 따로).
    const cfg = await accountConfig(k).catch(() => null);
    if (cfg?.holdMode === 'hedge_mode') {
      await send('long');
      await send('short');
      return;
    }
    await send(holdSide ?? null);
    return;
  }
  await send(null);
}

/* ------------------------------------------------------------------ *
 * 주문
 * ------------------------------------------------------------------ */

/** 주문 파라미터 — 네이티브 브리지와 같은 형태(이 파일이 OKX v5 body 로 변환한다) */
export type OkxOrderParams = PlaceOrderParams & { leverage?: number; holdMode?: string; posSide?: string };

/**
 * 진입 주문 — COTA 정규 파라미터(코인 수량·COTA 심볼)를 OKX 주문으로 변환한다.
 *  · size(코인) → 계약 수 = floor(size / ctVal / lotSz) × lotSz, 최소·최대 수량 검증
 *  · TP/SL 은 `attachAlgoOrds`(시장가 청산, `last` 트리거) — 현재가와 같은 방향이면 미리 막는다
 *  · 같은 clOrdId 로 이미 접수된 주문(51016·51011·50071)은 성공으로 돌려준다.
 *    51603(Order does not exist)은 **접수 확인이 안 된 상태**라 성공으로 보지 않는다(v1.1.5 정정).
 */
export async function placeOrder(keys: OkxKeySetInput, params: OkxOrderParams): Promise<OkxOrderResult> {
  const k = assertKeys(keys);
  const symbol = String(params?.symbol ?? '');
  if (!symbol) return { ok: false, error: '종목이 없습니다.', code: 'symbol' };
  try {
    const limits = await contractLimits(symbol);
    if (!limits) throw new OkxApiError('contract', '계약 단위를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
    if (limits.state && limits.state !== 'live') {
      throw new OkxApiError('guard:state', `이 종목은 거래가 정지되어 있습니다(${limits.state}). 잠시 뒤 다시 시도해 주세요.`);
    }

    const coins = Number(params.size ?? 0) || 0;
    if (!(coins > 0)) throw new OkxApiError('guard:size', '주문 수량이 0으로 계산됐습니다.');
    const sz = contractsText(coins, limits);
    if (!sz || Number(sz) < limits.minSz - 1e-9) {
      throw new OkxApiError(
        'guard:size',
        `주문 수량이 최소 단위보다 작습니다 (최소 ${plainNum(limits.minTradeNum)} 코인)`,
      );
    }
    if (limits.maxMktSz > 0 && Number(sz) > limits.maxMktSz) {
      throw new OkxApiError(
        'guard:max',
        `주문 수량 ${plainNum(Number(sz))} 이 OKX 최대 시장가 수량 ${plainNum(limits.maxMktSz)} 보다 큽니다. 수량을 줄여 주세요.`,
      );
    }

    const side = String(params.side ?? 'buy').toLowerCase();
    const buy = side === 'buy' || side === 'long';
    const orderType = String(params.orderType ?? 'market').toLowerCase();
    // 포지션 모드 — 호출부가 모른다고 하면 **계좌 설정을 직접 읽는다**(5분 캐시).
    //  OKX 는 롱숏(헤지) 계좌에서 posSide 없는 선물 주문을 51000 으로 거절한다.
    const hedge = await resolveHedge(k, params.holdMode);
    const body: Record<string, unknown> = {
      instId: okxInstId(symbol),
      tdMode: params.marginMode === 'isolated' ? 'isolated' : 'cross',
      side: buy ? 'buy' : 'sell',
      ordType: orderType === 'limit' ? 'limit' : 'market',
      sz,
    };
    if (hedge) body.posSide = buy ? 'long' : 'short';
    const clientOid = okxClOrdId(params.clientOid);
    if (clientOid) body.clOrdId = clientOid;
    if (orderType === 'limit') {
      const px = Number(params.price ?? 0) || 0;
      if (!(px > 0)) throw new OkxApiError('price', '지정가 가격이 비어 있습니다.');
      body.px = roundToTick(px, limits.pricePlace, limits.priceEndStep);
    }
    if (String(params.tradeSide ?? '').toLowerCase() === 'close') {
      // reduceOnly 는 단방향(net) 전용이다. 헤지는 **반대 side + 닫을 포지션의 posSide** 로 닫는다.
      if (hedge) body.posSide = buy ? 'short' : 'long';
      else body.reduceOnly = true;
    }

    const algo: Record<string, unknown> = {};
    const tp = Number(params.presetStopSurplusPrice ?? 0) || 0;
    const sl = Number(params.presetStopLossPrice ?? 0) || 0;
    const last = await lastPrice(symbol);
    if (tp > 0) {
      if (last > 0 && ((buy && tp <= last) || (!buy && tp >= last))) {
        throw new OkxApiError('guard:tp', '목표가가 현재가와 같은 방향이라 OKX가 거절합니다. 목표가를 다시 계산합니다.');
      }
      algo.tpTriggerPx = roundToTick(tp, limits.pricePlace, limits.priceEndStep);
      algo.tpOrdPx = '-1';
      algo.tpTriggerPxType = 'last';
    }
    if (sl > 0) {
      if (last > 0 && ((buy && sl >= last) || (!buy && sl <= last))) {
        throw new OkxApiError('guard:tp', '손절가가 현재가와 같은 방향이라 OKX가 거절합니다. 손절가를 다시 계산합니다.');
      }
      algo.slTriggerPx = roundToTick(sl, limits.pricePlace, limits.priceEndStep);
      algo.slOrdPx = '-1';
      algo.slTriggerPxType = 'last';
    }
    if (Object.keys(algo).length) {
      // 헤지 계좌에서는 TP/SL 알고 주문도 포지션 방향을 가진다
      if (hedge) algo.posSide = buy ? 'long' : 'short';
      body.attachAlgoOrds = [algo];
    }

    const leverage = Math.max(1, Math.round(Number(params.leverage ?? 1) || 1));
    const cap = limits.maxLever > 0 ? Math.min(limits.maxLever, 1000) : 100;
    await setLeverage(k, symbol, Math.min(cap, leverage), hedge ? (buy ? 'long' : 'short') : null);

    let rows: unknown[];
    try {
      rows = await okxPrivateRequest(k, 'POST', '/api/v5/trade/order', body);
    } catch (e) {
      // 같은 clOrdId 로 **이미 접수된** 주문 — 중복 전송하지 않고 성공으로 돌려준다.
      //  (51016 Client order ID already exists · 51011 · 50071)
      if (e instanceof OkxApiError && isDuplicateOrderCode(e.code)) {
        return { ok: true, orderId: '', clientOid, tradeSide: hedge ? 'open' : undefined };
      }
      throw e;
    }
    const row = (rows[0] ?? {}) as Record<string, string>;
    const sCode = String(row.sCode ?? '0');
    if (sCode !== '0') throw new OkxApiError(sCode, String(row.sMsg ?? ''));
    return {
      ok: true,
      orderId: String(row.ordId ?? ''),
      clientOid: String(row.clOrdId ?? clientOid),
      tradeSide: hedge ? 'open' : undefined,
    };
  } catch (e) {
    return orderFailureHinted(k, e);
  }
}

/**
 * 시장가 청산 — size 는 **코인 수량**.
 *  · `tdMode` 는 대상 포지션의 실제 `mgnMode` 를 따른다(교차 기본) — 교차 포지션에 격리로 보내면 51000.
 *  · 헤지 계좌는 `posSide`, 단방향은 `reduceOnly` 로 닫는다.
 */
export async function closePosition(
  keys: OkxKeySetInput,
  input: { symbol: string; holdSide: string; size: string; holdMode?: string; clientOid?: string },
): Promise<OkxOrderResult> {
  const k = assertKeys(keys);
  const symbol = String(input?.symbol ?? '');
  if (!symbol) return { ok: false, error: '종목이 없습니다.', code: 'symbol' };
  try {
    const coins = Number(input.size ?? 0) || 0;
    if (!(coins > 0)) throw new OkxApiError('guard:size', '청산할 수량이 없습니다.');
    const limits = await contractLimits(symbol);
    if (!limits) throw new OkxApiError('contract', '계약 단위를 확인하지 못했습니다.');
    const sz = contractsText(coins, limits);
    if (!sz || Number(sz) < limits.minSz) throw new OkxApiError('guard:size', '청산 수량이 최소 단위보다 작습니다.');

    const longSide = String(input.holdSide ?? '').toLowerCase() !== 'short';
    // 모드를 모르면 계좌 설정에서 읽는다 — 헤지 계좌에서 posSide 없이 보내면 51000.
    const hedge = await resolveHedge(k, input.holdMode);
    const tdMode = await closeTdMode(k, symbol, longSide, input.holdMode);
    const oid = okxClOrdId(input.clientOid);
    const body: Record<string, unknown> = {
      instId: okxInstId(symbol),
      tdMode,
      side: longSide ? 'sell' : 'buy',
      ordType: 'market',
      sz,
    };
    if (!hedge) body.reduceOnly = true;
    if (hedge) body.posSide = longSide ? 'long' : 'short';
    if (oid) body.clOrdId = oid;

    const rows = await okxPrivateRequest(k, 'POST', '/api/v5/trade/order', body);
    const row = (rows[0] ?? {}) as Record<string, string>;
    const sCode = String(row.sCode ?? '0');
    if (sCode !== '0') throw new OkxApiError(sCode, String(row.sMsg ?? ''));
    return { ok: true, orderId: String(row.ordId ?? ''), clientOid: String(row.clOrdId ?? oid) };
  } catch (e) {
    return orderFailureHinted(k, e);
  }
}

/**
 * 청산·부분익절 주문의 `tdMode` — ① 화면이 명시한 값 ② 대상 포지션의 실제 `mgnMode` ③ 교차(기본).
 * 이전 버전이 남긴 격리 포지션이 있으면 cross 로 보낼 때 OKX 가 거절한다.
 */
async function closeTdMode(
  keys: OkxKeySetInput,
  symbol: string,
  longSide: boolean,
  requested?: string,
): Promise<string> {
  const wanted = String(requested ?? '').toLowerCase();
  if (wanted === 'cross' || wanted === 'isolated') return wanted;
  const row = await findPositionRow(keys, symbol, longSide);
  const actual = String(row?.mgnMode ?? '').toLowerCase();
  if (actual === 'cross' || actual === 'isolated') return actual;
  return 'cross';
}

/** 이 포지션의 계좌 응답 행(계약 수 `pos`·증거금 모드 `mgnMode`) — 없거나 실패하면 null */
async function findPositionRow(
  keys: OkxKeySetInput,
  symbol: string,
  longSide: boolean,
): Promise<Record<string, string> | null> {
  try {
    const rows = await okxPrivateRequest(
      keys,
      'GET',
      `/api/v5/account/positions?instType=SWAP&instId=${encodeURIComponent(okxInstId(symbol))}`,
    );
    for (const raw of rows) {
      const p = raw as Record<string, string>;
      const pos = Number(p.pos ?? 0) || 0;
      if (longSide ? pos > 0 : pos < 0) return p;
    }
  } catch {
    /* 조회 실패 — 호출부가 '수량 미확인'으로 처리한다 */
  }
  return null;
}

/** 50% 반익절 — 지금 포지션 수량을 읽어 `percent`(%) 만큼 시장가 축소한다. */
export async function partialTp(
  keys: OkxKeySetInput,
  input: { symbol: string; holdSide: string; percent?: number; holdMode?: string },
): Promise<OkxPartialTpResult> {
  const k = assertKeys(keys);
  const symbol = String(input?.symbol ?? '');
  const holdSide = String(input?.holdSide ?? 'long').toLowerCase() === 'short' ? 'short' : 'long';
  const percent = Math.max(1, Math.min(99, Number(input?.percent ?? 50) || 50));
  try {
    const held = await positions(k);
    const pos = held.find((p) => p.symbol.toUpperCase() === symbol.toUpperCase() && p.holdSide === holdSide);
    if (!pos || !(pos.total > 0)) return { ok: false, error: '청산할 포지션이 없습니다(이미 닫힘).' };
    const limits = await contractLimits(symbol);
    if (!limits) return { ok: false, error: '계약 단위를 확인하지 못했습니다.' };
    const qty = contractsText((pos.total * percent) / 100, limits);
    if (!qty || Number(qty) < limits.minSz) {
      return { ok: false, error: '분할 익절 수량이 거래소 최소 단위보다 작아 주문하지 않았습니다.' };
    }
    const res = await closePosition(k, {
      symbol,
      holdSide,
      size: plainNum(Number(qty) * limits.ctVal),
      holdMode: input.holdMode,
      clientOid: `pt${Date.now().toString(36)}`,
    });
    if (!res.ok) return { ok: false, error: res.error, code: res.code, raw: res.raw };
    return {
      ok: true,
      orderId: res.orderId,
      clientOid: res.clientOid,
      closed: Number(qty) * limits.ctVal,
      remaining: Math.max(0, pos.total - Number(qty) * limits.ctVal),
      percent,
    };
  } catch (e) {
    return (await orderFailureHinted(k, e)) as OkxPartialTpResult;
  }
}

/* ------------------------------------------------------------------ *
 * 조건부(알고) 주문 — TP/SL 조회 · 본절 이동
 * ------------------------------------------------------------------ */

/** 정규화한 대기 알고 주문 행 — orderId=algoId, planType=`pos_loss`/`pos_profit` */
export interface OkxAlgoPlanRow {
  algoId: string;
  orderId: string;
  instId: string;
  symbol: string;
  posSide: string;
  size: string;
  state: string;
  ordType: string;
  slTriggerPx: string;
  tpTriggerPx: string;
  planType: 'pos_loss' | 'pos_profit';
  triggerPrice: string;
}

/** 진입 주문이 남기는 조건부 알고 주문 */
const ORD_TYPE_CONDITIONAL = 'conditional';
/** attachAlgoOrds(TP+SL 동시)로 만들어지는 OCO 알고 주문 */
const ORD_TYPE_OCO = 'oco';
/** 둘 다 봐야 한다 — 하나라도 빠지면 SL/TP 가 통째로 안 보인다(v1.1.3) */
const PENDING_ORD_TYPES = [ORD_TYPE_CONDITIONAL, ORD_TYPE_OCO] as const;
/** 트리거 가격 기준 — placeOrder 의 attachAlgoOrds 와 같은 값 */
const ALGO_TRIGGER_PX_TYPE = 'last';

/**
 * 대기 중인 TP/SL 알고 주문 — `conditional`·`oco` 두 종류를 모두 조회해 algoId 기준으로 합친다.
 *  · 한쪽 조회가 실패해도 다른 쪽 결과는 살리고, **둘 다** 실패하면 오류를 올린다.
 *  · 정규화한 행에도 원문 트리거를 남긴다 — `positions()` 가 이 값으로 SL/TP 를 채운다.
 */
export async function pendingTpslOrders(
  keys: OkxKeySetInput,
  symbol?: string | null,
): Promise<OkxAlgoPlanRow[]> {
  const k = assertKeys(keys);
  const target = symbol ? okxInstId(symbol) : '';
  const out: OkxAlgoPlanRow[] = [];
  const seen = new Set<string>();
  let failure: unknown = null;
  for (const ordType of PENDING_ORD_TYPES) {
    let rows: unknown[];
    try {
      const path = `/api/v5/trade/orders-algo-pending?ordType=${ordType}${target ? `&instId=${encodeURIComponent(target)}` : ''}`;
      rows = await okxPrivateRequest(k, 'GET', path);
    } catch (e) {
      failure = e;
      continue;
    }
    for (const raw of rows) {
      const a = raw as Record<string, string>;
      const algoId = String(a.algoId ?? '');
      // 같은 algoId 가 두 조회에서 겹치면 한 번만 쓴다(빈 algoId 는 중복 판단 불가 → 그대로 사용)
      if (algoId && seen.has(algoId)) continue;
      if (algoId) seen.add(algoId);
      const slPx = String(a.slTriggerPx ?? '');
      const tpPx = String(a.tpTriggerPx ?? '');
      const instId = String(a.instId ?? '');
      const base = {
        algoId,
        orderId: algoId,
        instId,
        symbol: okxSymbolOf(instId),
        posSide: String(a.posSide ?? 'net'),
        size: String(a.sz ?? ''),
        state: String(a.state ?? ''),
        ordType: String(a.ordType ?? ordType),
        slTriggerPx: slPx,
        tpTriggerPx: tpPx,
      };
      // 손절이 먼저, 익절이 다음 — 화면·로그 순서를 고정한다
      if (Number(slPx) > 0) out.push({ ...base, planType: 'pos_loss', triggerPrice: slPx.trim() });
      if (Number(tpPx) > 0) out.push({ ...base, planType: 'pos_profit', triggerPrice: tpPx.trim() });
    }
  }
  if (!out.length && failure) throw failure;
  return out;
}

/** 이 포지션의 손절 알고 주문 — 없거나 실패하면 null */
async function findStopLossPlan(
  keys: OkxKeySetInput,
  symbol: string,
  holdSide: string,
  hedge: boolean,
): Promise<OkxAlgoPlanRow | null> {
  try {
    const list = await pendingTpslOrders(keys, symbol);
    const target = okxInstId(symbol);
    for (const p of list) {
      if (p.planType !== 'pos_loss') continue;
      if (p.instId.toUpperCase() !== target) continue;
      if (!matchesPosition(p.posSide, holdSide, hedge)) continue;
      return p;
    }
  } catch {
    /* 조회 실패 — 호출부가 새 SL 등록을 시도한다 */
  }
  return null;
}

/** 이 계획 주문이 해당 포지션의 것인가 — 헤지는 posSide 일치, 단방향은 포지션이 하나뿐 */
export function matchesPosition(planPosSide: string, holdSide: string, hedge: boolean): boolean {
  if (!hedge) return true;
  const ps = String(planPosSide ?? '').trim().toLowerCase();
  const hs = String(holdSide ?? '').trim().toLowerCase();
  return !!hs && ps === hs;
}

/**
 * 본절가 — 거래소 호가 배수로 맞춘 문자열.
 *  · 롱 손절은 진입가 **아래**(내림) · 숏 손절은 진입가 **위**(올림) — 손실이 생기지 않는 쪽.
 */
export function breakevenTrigger(longSide: boolean, entry: number, pricePlace: number, priceEndStep: number): string {
  if (!(entry > 0) || !Number.isFinite(entry)) return '';
  const pp = Math.max(0, Math.min(8, Math.round(pricePlace)));
  const step = priceEndStep > 0 ? Math.round(priceEndStep) : 1;
  const scale = 10 ** pp;
  const units = longSide
    ? Math.floor((entry * scale) / step + 1e-9)
    : Math.ceil((entry * scale) / step - 1e-9);
  const ticks = units > 0 ? units : 1; // 0 호가 방지 — 최소 한 틱
  const value = ticks * step;
  const intPart = Math.floor(value / scale);
  const frac = Math.round(value - intPart * scale);
  const fracText = pp > 0 ? String(frac).padStart(pp, '0').replace(/0+$/, '') : '';
  return fracText ? `${intPart}.${fracText}` : String(intPart);
}

/** 본절로 옮길 필요가 있는가 — 롱은 현재 손절이 진입가 아래면 올린다(숏은 반대) */
export function worthMoving(longSide: boolean, currentStop: number, entry: number): boolean {
  if (!(entry > 0)) return false;
  if (!(currentStop > 0)) return true;
  return longSide ? currentStop < entry - 1e-12 : currentStop > entry + 1e-12;
}

/**
 * 반익절 뒤 남은 절반의 손절을 본절가로 옮긴다.
 *  1) 기존 SL 알고 주문의 트리거만 수정(amend-algos) — 가장 깔끔한 길
 *  2) 수정이 안 되면 새 조건부 SL 을 **먼저** 걸고 옛 주문을 취소한다(무방비 구간 방지)
 */
export async function moveStopToBreakeven(
  keys: OkxKeySetInput,
  input: { symbol: string; holdSide: string; entry: number; holdMode?: string },
): Promise<OkxBreakevenResult> {
  const k = assertKeys(keys);
  const symbol = String(input?.symbol ?? '');
  const holdSide = String(input?.holdSide ?? 'long').toLowerCase() === 'short' ? 'short' : 'long';
  const longSide = holdSide !== 'short';
  const entry = Number(input?.entry ?? 0) || 0;
  if (!symbol || !(entry > 0)) return { ok: false, error: '종목·진입가가 필요합니다.' };
  const hedge = String(input.holdMode ?? '').toLowerCase().includes('hedge');
  const limits = await contractLimits(symbol);
  const trigger = breakevenTrigger(
    longSide,
    entry,
    limits ? limits.pricePlace : 8,
    limits ? limits.priceEndStep : 1,
  );
  if (!trigger) return { ok: false, error: '본절가를 계산하지 못했습니다.' };

  const existing = await findStopLossPlan(k, symbol, holdSide, hedge);
  let amendError: string | null = null;
  if (existing) {
    const current = Number(existing.triggerPrice ?? 0) || 0;
    if (!worthMoving(longSide, current, entry)) {
      return { ok: true, via: 'already', trigger: existing.triggerPrice, orderId: existing.algoId };
    }
    if (existing.algoId) {
      try {
        const body = {
          instId: okxInstId(symbol),
          algoId: existing.algoId,
          newSlTriggerPx: trigger,
          newSlOrdPx: '-1',
          newSlTriggerPxType: ALGO_TRIGGER_PX_TYPE,
        };
        const rows = await okxPrivateRequest(k, 'POST', '/api/v5/trade/amend-algos', body);
        const row = (rows[0] ?? {}) as Record<string, string>;
        const sCode = String(row.sCode ?? '');
        // 최상위 code="0" 이어도 개별 주문은 data[0].sCode 로 실패할 수 있다.
        if (sCode !== '0') throw new OkxApiError(sCode, String(row.sMsg ?? '알고 주문 수정 응답이 비어 있습니다.'));
        return { ok: true, via: 'modify', trigger, orderId: existing.algoId };
      } catch (e) {
        amendError = e instanceof OkxApiError ? `${e.code}` : 'amend';
      }
    }
  }

  // 폴백 — 포지션 수량과 실제 mgnMode 를 읽어 새 조건부 SL 을 건다
  const positionRow = await findPositionRow(k, symbol, longSide);
  const contracts = positionRow ? Math.abs(Number(positionRow.pos ?? 0) || 0) : 0;
  if (!limits || !(contracts > 0)) {
    return { ok: false, trigger, error: '포지션 수량을 확인하지 못했습니다.' };
  }
  try {
    const tdMode = (() => {
      const actual = String(positionRow?.mgnMode ?? '').toLowerCase();
      return actual === 'isolated' || actual === 'cross' ? actual : 'cross';
    })();
    const body: Record<string, unknown> = {
      instId: okxInstId(symbol),
      tdMode,
      side: longSide ? 'sell' : 'buy',
      ordType: ORD_TYPE_CONDITIONAL,
      sz: plainNum(contracts),
      slTriggerPx: trigger,
      slOrdPx: '-1',
      slTriggerPxType: ALGO_TRIGGER_PX_TYPE,
    };
    // reduceOnly 는 단방향(net) 전용 — 헤지에서 붙이면 51000/51333 으로 거절된다.
    if (hedge) body.posSide = longSide ? 'long' : 'short';
    else body.reduceOnly = true;
    const rows = await okxPrivateRequest(k, 'POST', '/api/v5/trade/order-algo', body);
    const row = (rows[0] ?? {}) as Record<string, string>;
    const sCode = String(row.sCode ?? '');
    if (sCode !== '0') throw new OkxApiError(sCode, String(row.sMsg ?? '알고 주문 응답이 비어 있습니다.'));
    const newId = String(row.algoId ?? '');
    if (existing) await cancelAlgo(k, symbol, existing.algoId);
    return { ok: true, via: 'place', trigger, orderId: newId };
  } catch (e) {
    const reason = e instanceof OkxApiError ? e.friendly() : e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      trigger,
      error: amendError ? `수정 거절(${amendError}) → 새 SL 등록도 실패 — ${reason}` : reason,
    };
  }
}

/** 새 조건부 알고 주문 — 본절 SL 폴백·수동 SL 등록이 쓴다 */
export async function placeAlgoOrder(
  keys: OkxKeySetInput,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; algoId?: string; error?: string; code?: string }> {
  const k = assertKeys(keys);
  try {
    const rows = await okxPrivateRequest(k, 'POST', '/api/v5/trade/order-algo', body);
    const row = (rows[0] ?? {}) as Record<string, string>;
    const sCode = String(row.sCode ?? '0');
    if (sCode !== '0') throw new OkxApiError(sCode, String(row.sMsg ?? ''));
    return { ok: true, algoId: String(row.algoId ?? '') };
  } catch (e) {
    const fail = orderFailure(e);
    return { ok: false, error: fail.error, code: fail.code };
  }
}

/** 알고 주문 수정 — 개별 `sCode` 까지 확인한다 */
export async function amendAlgo(
  keys: OkxKeySetInput,
  input: { instId: string; algoId: string; newSlTriggerPx?: string; newTpTriggerPx?: string },
): Promise<{ ok: boolean; error?: string; code?: string }> {
  const k = assertKeys(keys);
  try {
    const body: Record<string, unknown> = {
      instId: input.instId,
      algoId: input.algoId,
      newSlTriggerPxType: ALGO_TRIGGER_PX_TYPE,
      newTpTriggerPxType: ALGO_TRIGGER_PX_TYPE,
    };
    if (input.newSlTriggerPx) body.newSlTriggerPx = input.newSlTriggerPx;
    if (input.newTpTriggerPx) body.newTpTriggerPx = input.newTpTriggerPx;
    const rows = await okxPrivateRequest(k, 'POST', '/api/v5/trade/amend-algos', body);
    const row = (rows[0] ?? {}) as Record<string, string>;
    const sCode = String(row.sCode ?? '');
    if (sCode !== '0') throw new OkxApiError(sCode, String(row.sMsg ?? ''));
    return { ok: true };
  } catch (e) {
    const fail = orderFailure(e);
    return { ok: false, error: fail.error, code: fail.code };
  }
}

/** 옛 알고 주문 취소 — 실패해도 조용히 넘어간다(새 SL 이 더 가까워 먼저 걸린다) */
export async function cancelAlgo(keys: OkxKeySetInput, symbol: string, algoId: string): Promise<boolean> {
  if (!algoId) return false;
  try {
    // cancel-algos 는 body 가 **배열**이다 — 보낸 문자열 그대로 서명한다.
    await okxPrivateRequest(keys, 'POST', '/api/v5/trade/cancel-algos', [
      { instId: okxInstId(symbol), algoId },
    ]);
    return true;
  } catch {
    return false;
  }
}

/** 주문 가격 문자열 — 계약 호가 정보가 없으면 종전 표기(최대 8자리) */
export function orderPrice(value: number, limits: OkxContractLimits | null): string {
  if (!(value > 0)) return '';
  return limits ? roundToTick(value, limits.pricePlace, limits.priceEndStep) : priceText(value, null);
}
