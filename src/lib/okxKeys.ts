/**
 * 🔑 브라우저용 OKX API 키 저장소 — `localStorage` 한 곳에만.
 *
 *  · 앱(안드로이드 APK)은 키를 SharedPreferences 에 넣고 웹뷰로 내려보내지 않는다.
 *    브라우저(웹 배포본)에는 그런 저장소가 없으므로 **이 브라우저의 localStorage** 에만 넣는다.
 *  · 원문(secret·passphrase)은 이 모듈 밖으로 나가지 않는다:
 *      화면·로그에는 `okxKeySnapshot()` 의 마스킹 값(apiKeyMasked · secretSet · passphraseSet)만 준다.
 *  · COTA 서버(Supabase)로는 **절대 보내지 않는다** — 연결 여부·잔고 요약만 화이트리스트로 나간다
 *    (`src/lib/accountSync.ts`).
 *  · 저장 위치가 브라우저라서 기기·브라우저를 바꾸면 다시 입력해야 하고, 공용 PC 에서는 키 삭제를 권한다.
 */
import type { OkxKeyState } from './native';

export const OKX_KEYS_KEY = 'cota.okx.keys.v1';

export interface OkxKeySet {
  apiKey: string;
  secret: string;
  passphrase: string;
  /** 모의투자(Demo) 계좌 키인가 — 주문에 `x-simulated-trading: 1` 이 붙는다 */
  demo: boolean;
}

interface StoredKeys extends OkxKeySet {
  savedAt: number;
}

/** `1a2b3c4d-…` → `1a2b3c••••••2c7d` — 화면 표기용 */
export function maskOkxKey(apiKey: string | null | undefined): string {
  const key = String(apiKey ?? '');
  if (!key) return '';
  if (key.length <= 8) return `${key.slice(0, 2)}••••`;
  return `${key.slice(0, 6)}••••••${key.slice(-4)}`;
}

function read(): StoredKeys | null {
  try {
    const raw = localStorage.getItem(OKX_KEYS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredKeys>;
    const apiKey = String(parsed.apiKey ?? '').trim();
    const secret = String(parsed.secret ?? '').trim();
    const passphrase = String(parsed.passphrase ?? '').trim();
    if (!apiKey || !secret || !passphrase) return null;
    return { apiKey, secret, passphrase, demo: parsed.demo === true, savedAt: Number(parsed.savedAt) || 0 };
  } catch {
    return null;
  }
}

/** 서명에 쓰는 원문 키 — **okxPrivate 안에서만** 호출한다(화면·로그로 내보내지 않는다). */
export function loadOkxKeys(): OkxKeySet | null {
  const keys = read();
  if (!keys) return null;
  return { apiKey: keys.apiKey, secret: keys.secret, passphrase: keys.passphrase, demo: keys.demo };
}

/** 화면이 읽는 상태 — 원문 없이 마스킹·저장 여부만 */
export function okxKeySnapshot(): OkxKeyState {
  const keys = read();
  if (!keys) return { hasKeys: false, demo: true };
  return {
    hasKeys: true,
    demo: keys.demo,
    apiKeyMasked: maskOkxKey(keys.apiKey),
    secretSet: true,
    passphraseSet: true,
    savedAt: keys.savedAt || 0,
  };
}

/** 키 저장 — 저장 직후의 마스킹 상태를 돌려준다(원문은 돌려주지 않는다). */
export function saveOkxKeys(input: OkxKeySet): OkxKeyState {
  const apiKey = String(input.apiKey ?? '').trim();
  const secret = String(input.secret ?? '').trim();
  const passphrase = String(input.passphrase ?? '').trim();
  if (!apiKey || !secret || !passphrase) throw new Error('API Key · Secret · Passphrase를 모두 입력해 주세요.');
  const stored: StoredKeys = { apiKey, secret, passphrase, demo: !!input.demo, savedAt: Date.now() };
  localStorage.setItem(OKX_KEYS_KEY, JSON.stringify(stored));
  return okxKeySnapshot();
}

/** 키 삭제 — 저장된 원문을 지운다 */
export function clearOkxKeys(): OkxKeyState {
  try {
    localStorage.removeItem(OKX_KEYS_KEY);
  } catch {
    /* 저장소를 쓸 수 없는 환경 */
  }
  return { hasKeys: false, demo: true };
}
