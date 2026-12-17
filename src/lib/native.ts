import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  accountConfig as browserAccountConfig,
  accountPreflight as browserAccountPreflight,
  closePosition as browserClosePosition,
  moveStopToBreakeven as browserMoveStopToBreakeven,
  partialTp as browserPartialTp,
  placeOrder as browserPlaceOrder,
  positionHistory as browserPositionHistory,
  positions as browserPositions,
  testConnection as browserTestConnection,
  type OkxPreflight,
} from '../api/okxPrivate';
import type { PlaceOrderParams } from './autotrade';
import {
  clearOkxKeys as browserClearOkxKeys,
  loadOkxKeys,
  okxKeySnapshot,
  saveOkxKeys as browserSaveOkxKeys,
} from './okxKeys';
import { okxCryptoReady } from './okxSign';
import {
  resetAgentState,
  runBrowserTick,
  type BrowserAgentState,
  type BrowserTickInput,
  type BrowserTickResult,
} from './browserAutoTrade';

interface AppShellPlugin {
  saveImage(options: { base64: string; fileName: string }): Promise<{ uri: string }>;
  shareImage(options: { base64: string; fileName: string }): Promise<void>;
  openExternal(options: { url: string }): Promise<void>;
  /** OKX 무기한 선물 화면을 OKX 안드로이드 앱으로 바로 연다 */
  openOkxSwap(options: { symbol: string; url: string }): Promise<{ via: string; installed?: boolean }>;
  appInfo(): Promise<{ versionName: string; versionCode: number; packageName: string }>;
  /** 알림 권한 현재 상태 (Android 13+ POST_NOTIFICATIONS) */
  notificationPermission(): Promise<{ granted: boolean; supported: boolean }>;
  /** Android 13+ 런타임 알림 권한 요청 */
  requestNotificationPermission(): Promise<{ granted: boolean; supported: boolean }>;
  /** 상단 알림바에 시그널 알림 표시 (탭하면 앱 열림) */
  notifySignal(options: { title: string; body: string; id?: number }): Promise<void>;
  /** Android 8.0+ '출처를 알 수 없는 앱 설치' 허용 여부 */
  canInstallPackages(): Promise<{ allowed: boolean; sdk?: number }>;
  /** 설치 허용 설정 화면으로 이동 */
  openInstallPermissionSettings(): Promise<{ opened: boolean }>;
  /** APK를 앱 캐시에 받아 설치 화면을 연다 */
  downloadAndInstallApk(options: { url: string; fileName?: string }): Promise<ApkInstallResult>;
  /** 네이티브 → 웹 진행률 이벤트 */
  addListener(
    eventName: 'apkProgress',
    listener: (data: ApkProgress) => void,
  ): Promise<{ remove: () => Promise<void> }>;

  /* ---------------- 🤖 비트겟 자동매매 (v1.5.0+) ---------------- */
  /** API Key·Secret·Passphrase를 앱 전용 저장소(SharedPreferences)에 저장 — JS로 원문이 돌아오지 않는다 */
  okxSaveKeys(options: { apiKey: string; secret: string; passphrase: string; demo: boolean }): Promise<OkxKeyState>;
  okxHasKeys(): Promise<OkxKeyState>;
  okxClearKeys(): Promise<OkxKeyState>;
  /** 키 유효성 + USDT 잔고 */
  okxTestConnection(): Promise<OkxAccount>;
  okxGetPositions(): Promise<OkxPositionsResult>;
  okxPlaceOrder(options: PlaceOrderParams & { leverage: number; holdMode?: string }): Promise<OkxOrderResult>;
  /**
   * 과거 포지션(체결) 내역 — **선택 메서드**.
   * 이 메서드가 없는 APK(현재 배포본 포함)에서는 호출이 거절되고, 웹은 매매일지로 대신 분석한다.
   * (`src/lib/tradeDnaSource.ts` → `loadRealAccountHistory`)
   */
  okxPositionHistory?(options: { days?: number }): Promise<{ ok: boolean; rows?: Array<Record<string, unknown>>; error?: string }>;
  /**
   * OKX rubik 통계 프록시 — 브라우저 CORS 로 막히는 롱숏·테이커·OI 통계를 네이티브 HTTP 로 읽는다.
   * 허용 경로는 `/api/v5/rubik/` 로 시작하는 공개 통계뿐이다(주문·계정 경로 불가).
   */
  okxRubik?(options: { path: string }): Promise<{ ok: boolean; data?: unknown; error?: string }>;
  /** 보유 포지션 시장가 청산 — posSide/reduceOnly 규칙은 네이티브가 계좌 모드에 맞춰 고른다 */
  okxClosePosition(options: {
    symbol: string;
    holdSide: string;
    size: string;
    holdMode?: string;
    clientOid?: string;
  }): Promise<OkxOrderResult>;
  /**
   * 선택 메서드(v1.1.0) — 50% 반익절.
   * 네이티브가 지금 포지션 수량을 읽어 `percent` 만큼 계약 단위로 맞춰 시장가 축소한다.
   * 옛 APK 에는 없으므로 호출 전에 존재를 확인한다.
   */
  okxPartialTp?(options: {
    symbol: string;
    holdSide: string;
    percent?: number;
    holdMode?: string;
  }): Promise<OkxPartialTpResult>;
  /** 선택 메서드(v1.1.0) — 남은 포지션의 손절을 본절가로 옮긴다(알고 주문 수정 → 실패 시 재등록) */
  okxMoveStopToBreakeven?(options: {
    symbol: string;
    holdSide: string;
    entry: number;
    holdMode?: string;
  }): Promise<OkxBreakevenResult>;
  /** 24시간 포그라운드 감시 서비스 */
  autoTradeStart(options: { config: string; plans: string; exitSignals?: string }): Promise<AutoTradeNativeStatus>;
  autoTradeStop(): Promise<AutoTradeNativeStatus>;
  /** 웹 엔진의 최신 설정·감시 목록·반대 시그널을 서비스에 넘긴다 */
  autoTradeSync(options: { config: string; plans: string; exitSignals?: string }): Promise<AutoTradeNativeStatus>;
  autoTradeStatus(): Promise<AutoTradeNativeStatus>;
  /** 1일 손실 한도 초기화 — 지금 잔고를 다시 조회해 오늘 기준선으로 잡고 잠금을 푼다(v1.5.4) */
  autoTradeResetDailyLimit(): Promise<AutoTradeNativeStatus & { ok: boolean; dayStartEquity?: number }>;
  addListener(
    eventName: 'autoTradeEvent',
    listener: (data: AutoTradeNativeStatus) => void,
  ): Promise<{ remove: () => Promise<void> }>;

  /* ---------------- 🔔 백그라운드 알림 (v1.5.8+) ---------------- */
  /** 맞춤 알림·설정·경제지표 일정·시그널 범위를 AlertStore 에 저장하고 감시 서비스를 동기화한다 */
  alertsSync(options: {
    alerts: string;
    settings: string;
    macro: string;
    target: string;
    refreshSec: number;
    master: boolean;
  }): Promise<AlertServiceStatus>;
  /** 백그라운드 감시 서비스 상태 */
  alertStatus(): Promise<AlertServiceStatus>;
  /** 테스트 알림 — 4개 채널(시그널·지정가·지표·뉴스) 중 하나로 폰 상단에 표시 */
  alertTest(options?: { kind?: string }): Promise<{ shown: boolean; channel?: string }>;
  /** 감시 중지 — 설정(마스터·조건)은 그대로 두고 서비스만 멈춘다(로그아웃 등) */
  alertsStop(): Promise<AlertServiceStatus>;
}

export interface AlertServiceStatus {
  /** 서비스가 살아 있는가 */
  running: boolean;
  /** 마지막 점검 시각(ms) */
  lastCheckAt?: number;
  /** 이번 주기에 확인한 조건 수 */
  checked?: number;
  /** 누적 발송 알림 수 */
  sent?: number;
  /** 마지막 오류 */
  error?: string;
  /** 설치본이 알림 서비스를 지원하는가 */
  supported?: boolean;
}

export interface ApkProgress {
  /** 0~100 */
  progress: number;
  bytes?: number;
  total?: number;
}

export interface ApkInstallResult {
  started: boolean;
  needsPermission?: boolean;
  bytes?: number;
  path?: string;
}

/* ------------------------------------------------------------------ *
 * 🤖 비트겟 자동매매 브리지 타입
 * ------------------------------------------------------------------ */

export interface OkxKeyState {
  hasKeys: boolean;
  demo: boolean;
  /** 예: bg_9f3k••••••2c7d — 원문은 절대 JS로 오지 않는다 */
  apiKeyMasked?: string;
  /** Secret 저장 여부 — 원문은 절대 JS로 오지 않는다 */
  secretSet?: boolean;
  /** Passphrase 저장 여부 — 저장했는데 화면이 '—' 로 보이던 문제(v1.5.1)의 판정 값 */
  passphraseSet?: boolean;
  /** 판별된 비트겟 계정 종류 — "uta"(통합 v3) / "classic"(클래식 v2) / "unknown" */
  accountMode?: string;
  savedAt?: number;
}

export interface OkxAccount {
  ok: boolean;
  demo?: boolean;
  /** USDT 자산(equity) */
  equity?: number;
  available?: number;
  unrealizedPL?: number;
  /** 포지션 모드: one_way_mode / hedge_mode */
  posMode?: string;
  /** 오늘의 손실 기준 equity — 네이티브가 저장한 값(v1.5.4) */
  dayStartEquity?: number;
  /** 기준선 날짜(KST YYYY-MM-DD) */
  dayKey?: string;
  /** 비트겟 계정 종류 — "uta"(통합계정, v3) / "classic"(클래식, v2) / "unknown" */
  accountMode?: string;
  /** OKX 계정 등급(1 단순 · 2 단일통화 · 3 다통화 · 4 포트폴리오) — 브라우저 연결 확인에서 채운다 */
  acctLv?: string;
  /** API 키 권한(`read_only,trade,withdraw`) */
  perm?: string;
  /** 거래 계좌 USDT 가 0 일 때 펀딩 계좌 USDT — 51008 진단용 */
  fundingUsdt?: number;
  error?: string;
  code?: string;
}

/** 주문 전 계좌 점검 결과(브라우저) */
export type { OkxPreflight };

export interface OkxPosition {
  symbol: string;
  holdSide: 'long' | 'short' | string;
  total: number;
  openPriceAvg: number;
  markPrice: number;
  unrealizedPL: number;
  leverage: number;
  marginSize: number;
  liquidationPrice: number;
  presetStopSurplusPrice?: number;
  presetStopLossPrice?: number;
  ctime: number;
}

export interface OkxPositionsResult {
  ok: boolean;
  positions: OkxPosition[];
  error?: string;
  code?: string;
}

export interface OkxOrderResult {
  ok: boolean;
  orderId?: string;
  clientOid?: string;
  /** 서버가 돌려준 주문 파라미터(디버그용) */
  tradeSide?: string;
  /** 한글 설명(error)과 원문(거래소 영문 메시지) — 원문은 표기에만 쓴다(v1.5.5) */
  error?: string;
  raw?: string;
  code?: string;
  /** 실패 전에 네이티브가 스스로 했던 보정(한글) — 로그에 그대로 남긴다 */
  recovery?: string[];
}

/** 50% 반익절 결과 — closed(코인) / remaining(코인) / percent */
export interface OkxPartialTpResult extends OkxOrderResult {
  closed?: number;
  remaining?: number;
  percent?: number;
}

/** 본절 SL 이동 결과 — via: modify(알고 수정) · place(재등록) · already(이미 본절 이상) */
export interface OkxBreakevenResult {
  ok: boolean;
  via?: string;
  trigger?: string;
  orderId?: string;
  error?: string;
}

export interface AutoTradeNativeStatus {
  running: boolean;
  /** 서비스가 살아 있는가(포그라운드 알림 표시 중) */
  service?: boolean;
  mode?: 'demo' | 'live';
  armed?: number;
  openPositions?: number;
  equity?: number | null;
  /** 가용 잔고 — 서비스가 주기마다 저장한 최신 값(v1.5.4) */
  available?: number | null;
  /** 미실현 손익 — 서비스가 주기마다 저장한 최신 값(v1.5.4) */
  unrealizedPL?: number | null;
  dailyPnl?: number | null;
  /** 오늘의 손실 기준 equity — 웹이 이 값으로 기준선을 맞춘다(v1.5.4) */
  dayStartEquity?: number | null;
  /** 기준선 날짜(KST YYYY-MM-DD) */
  dayKey?: string;
  dailyLocked?: boolean;
  lastTickAt?: number;
  /** 50% 반익절을 이미 마친 포지션 키(`SYMBOL|side`) — v1.5.6 */
  partialTpDone?: string[];
  /** 1일 손실 한도로 서비스가 스스로 꺼졌는지 — 웹 설정도 같이 꺼야 배지가 맞는다 */
  enabled?: boolean;
  log?: { at: number; level: string; text: string }[];
  error?: string;
}

const AppShell = registerPlugin<AppShellPlugin>('AppShell');

export const isNativeApp = () => Capacitor.isNativePlatform();

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('이미지를 읽을 수 없습니다'));
    reader.readAsDataURL(blob);
  });
}

/** 안드로이드 앱: 갤러리(Pictures/COTA)에 PNG 저장 */
export async function saveImageToDevice(blob: Blob, fileName: string): Promise<void> {
  const base64 = await blobToDataUrl(blob);
  await AppShell.saveImage({ base64, fileName });
}

/** 안드로이드 앱: 공유 시트로 PNG 전달 */
export async function shareImageFromDevice(blob: Blob, fileName: string): Promise<void> {
  const base64 = await blobToDataUrl(blob);
  await AppShell.shareImage({ base64, fileName });
}

/** 안드로이드 앱: 외부 링크를 시스템 브라우저로 열기(APK 다운로드 등) */
export async function openExternalUrl(url: string): Promise<void> {
  if (isNativeApp()) {
    await AppShell.openExternal({ url });
    return;
  }
  window.open(url, '_blank', 'noopener');
}

/** 비트겟 선물 화면 열기 — 앱(안드로이드 APK)에서는 비트겟 앱으로, 웹에서는 새 탭으로.
 *  네이티브 경로: 앱 링크 → 커스텀 딥링크 → 비트겟 앱 실행 → (앱이 없을 때만) 브라우저 */
export async function openOkxSwap(symbol: string, url: string): Promise<string> {
  if (!isNativeApp()) {
    window.open(url, '_blank', 'noopener');
    return 'web';
  }
  try {
    const res = await AppShell.openOkxSwap({ symbol, url });
    return res?.via ?? 'browser';
  } catch {
    await AppShell.openExternal({ url });
    return 'browser';
  }
}

/** 안드로이드 앱: 알림 권한 상태 */
export async function nativeNotificationPermission(): Promise<{ granted: boolean; supported: boolean }> {
  if (!isNativeApp()) return { granted: false, supported: false };
  try {
    return await AppShell.notificationPermission();
  } catch {
    return { granted: false, supported: false };
  }
}

/** 안드로이드 앱: Android 13+ 런타임 알림 권한 요청 */
export async function requestNativeNotificationPermission(): Promise<{ granted: boolean; supported: boolean }> {
  if (!isNativeApp()) return { granted: false, supported: false };
  try {
    return await AppShell.requestNotificationPermission();
  } catch {
    return { granted: false, supported: false };
  }
}

/** 안드로이드 앱: 네이티브 알림바에 시그널 알림 표시 */
export async function showNativeNotification(title: string, body: string, id: number): Promise<void> {
  await AppShell.notifySignal({ title, body, id });
}

/** 안드로이드 앱: 설치된 APK 버전 */
export async function nativeAppInfo(): Promise<{ versionName: string; versionCode: number } | null> {
  if (!isNativeApp()) return null;
  try {
    const info = await AppShell.appInfo();
    return { versionName: info.versionName, versionCode: info.versionCode };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * 앱 안에서 바로 업데이트 (v1.4.0+)
 * ------------------------------------------------------------------ */

/** Android 8.0+ 에서 패키지 설치 허용 여부. 웹에서는 false. */
export async function canInstallApk(): Promise<boolean> {
  if (!isNativeApp()) return false;
  try {
    const res = await AppShell.canInstallPackages();
    return !!res?.allowed;
  } catch {
    return false;
  }
}

/** '출처를 알 수 없는 앱 설치' 허용 설정 화면 열기 */
export async function openInstallPermissionSettings(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await AppShell.openInstallPermissionSettings();
  } catch {
    /* 설정 화면을 열 수 없는 기기 */
  }
}

/**
 * 앱 안에서 APK 다운로드 → 설치 화면.
 * 진행률(0~100%)은 onProgress 로 흘려보낸다. 설치 권한이 없으면 needsPermission=true 로 돌아온다.
 */
export async function downloadAndInstallApk(
  url: string,
  onProgress?: (pct: number) => void,
): Promise<ApkInstallResult> {
  if (!isNativeApp()) {
    window.open(url, '_blank', 'noopener');
    return { started: false };
  }
  let handle: { remove: () => Promise<void> } | null = null;
  if (onProgress) {
    try {
      handle = await AppShell.addListener('apkProgress', (data) => {
        if (typeof data?.progress === 'number') onProgress(Math.max(0, Math.min(100, data.progress)));
      });
    } catch {
      handle = null;
    }
  }
  try {
    return await AppShell.downloadAndInstallApk({ url, fileName: 'okx-cota-scanner.apk' });
  } finally {
    if (handle) void handle.remove();
  }
}

/* ------------------------------------------------------------------ *
 * 🤖 OKX 자동매매
 *
 *  같은 함수가 **환경에 따라 두 갈래**로 동작한다(`autoTradePlatform`).
 *   · native  — 안드로이드 APK. Private API 서명·주문은 네이티브(`OkxApi.java`)가 하고,
 *               웹은 명령과 결과(마스킹·잔고·포지션·로그)만 주고받는다(Secret 이 웹뷰로 내려오지 않는다).
 *   · browser — 웹 배포본. OKX 가 이 출처의 CORS 를 허용하므로 화면이 Web Crypto 로 직접 서명·주문한다.
 *               키는 **이 브라우저(localStorage)** 에만 저장되고 어디에도 전송되지 않는다.
 *               감시는 탭이 열려 있는 동안만 돈다(24시간은 APK).
 *   · none    — Web Crypto·저장소가 없는 환경: 키 저장·주문 불가(안내만).
 * ------------------------------------------------------------------ */

export interface AutoTradeBridgeInfo {
  supported: boolean;
}

/**
 * 자동매매가 실제로 도는 환경.
 *  · `native`  — 안드로이드 APK. 24시간 포그라운드 서비스가 주문·감시를 맡는다.
 *  · `browser` — 웹 배포본. **탭이 열려 있는 동안** 이 화면이 같은 규칙으로 직접 주문한다
 *                (OKX 가 이 출처의 CORS 를 허용하고, Web Crypto 로 서명한다).
 *  · `none`    — 서명(Web Crypto)·저장소(localStorage)가 없는 환경 — 모의 시뮬레이션만.
 */
export type AutoTradePlatform = 'native' | 'browser' | 'none';

export function autoTradePlatform(): AutoTradePlatform {
  if (isNativeApp()) return 'native';
  return okxCryptoReady() && hasLocalStorage() ? 'browser' : 'none';
}

/** 자동매매(키 저장·주문·포지션)를 실제로 쓸 수 있는가 — 앱 또는 브라우저 */
export function autoTradeSupported(): boolean {
  return autoTradePlatform() !== 'none';
}

/** 지금이 웹 배포본(브라우저)인가 — 자동매매는 탭이 열려 있는 동안만 돈다 */
export function isBrowserTrading(): boolean {
  return autoTradePlatform() === 'browser';
}

function hasLocalStorage(): boolean {
  try {
    const probe = '__cota_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

export interface SaveKeysResult extends OkxKeyState {
  supported: boolean;
  error?: string;
}

export async function okxSaveKeys(input: {
  apiKey: string;
  secret: string;
  passphrase: string;
  demo: boolean;
}): Promise<SaveKeysResult> {
  if (isBrowserTrading()) {
    // 브라우저 — 키는 이 브라우저(localStorage)에만 넣고 화면에는 마스킹 값만 돌려준다.
    try {
      const state = browserSaveOkxKeys(input);
      // 새 키 = 새 계좌 → 진행 상태(반익절 완료·본절 대기 등)도 새로 시작한다.
      resetAgentState();
      return { supported: true, ...state };
    } catch (e) {
      return { supported: true, hasKeys: false, demo: input.demo, error: errText(e) };
    }
  }
  if (!isNativeApp()) return { supported: false, hasKeys: false, demo: input.demo };
  try {
    const res = await AppShell.okxSaveKeys(input);
    return { supported: true, ...res };
  } catch (e) {
    return { supported: true, hasKeys: false, demo: input.demo, error: errText(e) };
  }
}

/**
 * 이 설치본(APK)에 자동매매 브리지가 있는지 — v1.4.0 이하 앱은 메서드가 없어 호출이 거절된다.
 * (웹은 항상 최신이지만, 앱은 사용자가 업데이트해야 네이티브 기능이 생긴다)
 */
export async function okxBridgeAvailable(): Promise<boolean> {
  // 브라우저는 브리지 개념이 없다 — 서명(Web Crypto)만 있으면 된다.
  if (!isNativeApp()) return autoTradeSupported();
  try {
    await AppShell.okxHasKeys();
    return true;
  } catch {
    return false;
  }
}

export async function okxKeyState(): Promise<OkxKeyState & { supported: boolean }> {
  if (isBrowserTrading()) return { supported: true, ...okxKeySnapshot() };
  if (!isNativeApp()) return { supported: false, hasKeys: false, demo: true };
  try {
    return { supported: true, ...(await AppShell.okxHasKeys()) };
  } catch {
    return { supported: true, hasKeys: false, demo: true };
  }
}

export async function okxClearKeys(): Promise<OkxKeyState & { supported: boolean }> {
  if (isBrowserTrading()) {
    resetAgentState();
    return { supported: true, ...browserClearOkxKeys() };
  }
  if (!isNativeApp()) return { supported: false, hasKeys: false, demo: true };
  try {
    return { supported: true, ...(await AppShell.okxClearKeys()) };
  } catch {
    return { supported: true, hasKeys: false, demo: true };
  }
}

export async function okxTestConnection(): Promise<OkxAccount | null> {
  if (isBrowserTrading()) {
    const keys = loadOkxKeys();
    if (!keys) return { ok: false, error: 'API 키가 연결되지 않았습니다', code: 'no-keys' };
    return browserTestConnection(keys);
  }
  if (!isNativeApp()) return null;
  try {
    return await AppShell.okxTestConnection();
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

/**
 * 브라우저 계좌 설정(포지션 모드·계정 등급) — 앱의 `okxHasKeys` 처럼 화면이 미리 알 필요는 없지만,
 * 자동매매 화면이 단방향/헤지 여부를 표시할 때 쓴다.
 */
export async function okxPreflight(): Promise<OkxPreflight | null> {
  if (!isBrowserTrading()) return null;
  const keys = loadOkxKeys();
  if (!keys) return null;
  try {
    return await browserAccountPreflight(keys);
  } catch {
    return null;
  }
}

export async function okxAccountConfig(): Promise<{ posMode: string; holdMode: string; acctLv: string } | null> {
  if (isBrowserTrading()) {
    const keys = loadOkxKeys();
    if (!keys) return null;
    try {
      return await browserAccountConfig(keys);
    } catch {
      return null;
    }
  }
  return null;
}

export type { BrowserTickInput, BrowserTickResult, BrowserAgentState };

/**
 * 🤖 브라우저 자동매매 한 주기 — 키를 이 모듈이 직접 읽어 서명에만 쓰고 화면으로 내보내지 않는다.
 * `null` 이면 브라우저 자동매매를 쓸 수 없는 환경(또는 키 없음).
 */
export async function browserAutoTradeTick(
  input: BrowserTickInput,
  io: Parameters<typeof runBrowserTick>[2],
): Promise<BrowserTickResult | null> {
  if (!isBrowserTrading()) return null;
  const keys = loadOkxKeys();
  if (!keys) return null;
  return runBrowserTick(keys, input, io);
}

/** 과거 포지션 조회 결과 — 브리지가 없는 설치본은 `bridge-missing` 으로 돌아온다. */
export type OkxHistoryFetch =
  | { ok: true; rows: Array<Record<string, unknown>> }
  | { ok: false; reason: 'bridge-missing' | 'error'; error?: string };

/**
 * 비트겟 과거 포지션 내역(최근 N일).
 *  · 이 APK 에 `okxPositionHistory` 가 없으면 호출이 거절된다 → `bridge-missing`.
 *  · 웹에서는 네이티브에 접근할 수 없다 → `bridge-missing`.
 */
export async function okxHistory(days = 90): Promise<OkxHistoryFetch> {
  if (isBrowserTrading()) {
    const keys = loadOkxKeys();
    if (!keys) return { ok: false, reason: 'bridge-missing', error: 'API 키가 연결되지 않았습니다' };
    try {
      const rows = await browserPositionHistory(keys, days);
      return { ok: true, rows };
    } catch (e) {
      return { ok: false, reason: 'error', error: errText(e) };
    }
  }
  if (!isNativeApp()) return { ok: false, reason: 'bridge-missing', error: '웹에서는 네이티브 브리지를 쓸 수 없습니다' };
  try {
    const res = await AppShell.okxPositionHistory?.({ days });
    if (!res) return { ok: false, reason: 'bridge-missing', error: '브리지 메서드가 없습니다' };
    if (!res.ok) return { ok: false, reason: 'error', error: res.error ?? '과거 포지션을 불러오지 못했습니다' };
    return { ok: true, rows: res.rows ?? [] };
  } catch (e) {
    const text = errText(e);
    if (/not implemented|not available|Unable to find/i.test(text)) {
      return { ok: false, reason: 'bridge-missing', error: text };
    }
    return { ok: false, reason: 'error', error: text };
  }
}

/**
 * rubik 공개 통계 — 앱이면 네이티브 프록시(브리지)를 쓴다. 웹은 null(직접 fetch → CORS).
 */
export async function okxRubik(path: string): Promise<unknown[] | null> {
  if (!isNativeApp()) return null;
  try {
    if (!AppShell.okxRubik) return null;
    const res = await AppShell.okxRubik({ path });
    return res && res.ok && Array.isArray(res.data) ? res.data : null;
  } catch {
    return null;
  }
}

export async function okxPositions(): Promise<OkxPositionsResult> {
  if (isBrowserTrading()) {
    const keys = loadOkxKeys();
    if (!keys) return { ok: false, positions: [], error: 'API 키가 연결되지 않았습니다', code: 'no-keys' };
    try {
      return { ok: true, positions: await browserPositions(keys) };
    } catch (e) {
      return { ok: false, positions: [], error: errText(e) };
    }
  }
  if (!isNativeApp()) return { ok: false, positions: [], error: '앱에서만 조회할 수 있습니다' };
  try {
    return await AppShell.okxGetPositions();
  } catch (e) {
    return { ok: false, positions: [], error: errText(e) };
  }
}

export async function okxPlaceOrder(
  params: PlaceOrderParams & { leverage: number; holdMode?: string },
): Promise<OkxOrderResult> {
  if (isBrowserTrading()) {
    const keys = loadOkxKeys();
    if (!keys) return { ok: false, error: 'API 키가 연결되지 않았습니다', code: 'no-keys' };
    return browserPlaceOrder(keys, params);
  }
  if (!isNativeApp()) {
    return { ok: false, error: '이 환경에서는 실제 주문을 넣을 수 없습니다 — https 주소로 다시 열어 주세요' };
  }
  try {
    return await AppShell.okxPlaceOrder(params);
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

export async function okxClosePosition(input: {
  symbol: string;
  holdSide: string;
  size: string;
  holdMode?: string;
  clientOid?: string;
}): Promise<OkxOrderResult> {
  if (isBrowserTrading()) {
    const keys = loadOkxKeys();
    if (!keys) return { ok: false, error: 'API 키가 연결되지 않았습니다', code: 'no-keys' };
    return browserClosePosition(keys, input);
  }
  if (!isNativeApp()) {
    return { ok: false, error: '이 환경에서는 포지션을 청산할 수 없습니다 — https 주소로 다시 열어 주세요' };
  }
  try {
    return await AppShell.okxClosePosition(input);
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

/**
 * 50% 반익절 — 네이티브가 현재 포지션 수량을 읽어 비율만큼 시장가 축소한다.
 *  · 옛 APK(브리지 없음)에서는 `bridge-missing` 오류를 돌려준다(화면이 안내).
 */
export async function okxPartialTp(input: {
  symbol: string;
  holdSide: string;
  percent?: number;
  holdMode?: string;
}): Promise<OkxPartialTpResult> {
  if (isBrowserTrading()) {
    const keys = loadOkxKeys();
    if (!keys) return { ok: false, error: 'API 키가 연결되지 않았습니다', code: 'no-keys' };
    return browserPartialTp(keys, input);
  }
  if (!isNativeApp()) {
    return { ok: false, error: '이 환경에서는 반익절을 실행할 수 없습니다 — https 주소로 다시 열어 주세요' };
  }
  try {
    if (!AppShell.okxPartialTp) return { ok: false, error: '이 APK에는 반익절 기능이 없습니다 — 앱을 업데이트해 주세요' };
    return await AppShell.okxPartialTp(input);
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

/** 본절 SL 이동 — 반익절 뒤 남은 절반의 손절을 진입가로 옮긴다. */
export async function okxMoveStopToBreakeven(input: {
  symbol: string;
  holdSide: string;
  entry: number;
  holdMode?: string;
}): Promise<OkxBreakevenResult> {
  if (isBrowserTrading()) {
    const keys = loadOkxKeys();
    if (!keys) return { ok: false, error: 'API 키가 연결되지 않았습니다' };
    return browserMoveStopToBreakeven(keys, input);
  }
  if (!isNativeApp()) {
    return { ok: false, error: '이 환경에서는 손절을 옮길 수 없습니다 — https 주소로 다시 열어 주세요' };
  }
  try {
    if (!AppShell.okxMoveStopToBreakeven) {
      return { ok: false, error: '이 APK에는 본절 SL 이동 기능이 없습니다 — 앱을 업데이트해 주세요' };
    }
    return await AppShell.okxMoveStopToBreakeven(input);
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

export async function autoTradeStart(
  config: unknown,
  plans: unknown,
  exitSignals: unknown = [],
): Promise<AutoTradeNativeStatus | null> {
  if (!isNativeApp()) return null;
  try {
    return await AppShell.autoTradeStart({
      config: JSON.stringify(config),
      plans: JSON.stringify(plans),
      exitSignals: JSON.stringify(exitSignals),
    });
  } catch (e) {
    return { running: false, error: errText(e) };
  }
}

export async function autoTradeStop(): Promise<AutoTradeNativeStatus | null> {
  if (!isNativeApp()) return null;
  try {
    return await AppShell.autoTradeStop();
  } catch (e) {
    return { running: false, error: errText(e) };
  }
}

export async function autoTradeSync(
  config: unknown,
  plans: unknown,
  exitSignals: unknown = [],
): Promise<AutoTradeNativeStatus | null> {
  if (!isNativeApp()) return null;
  try {
    return await AppShell.autoTradeSync({
      config: JSON.stringify(config),
      plans: JSON.stringify(plans),
      exitSignals: JSON.stringify(exitSignals),
    });
  } catch (e) {
    return { running: false, error: errText(e) };
  }
}

export async function autoTradeStatus(): Promise<AutoTradeNativeStatus | null> {
  if (!isNativeApp()) return null;
  try {
    return await AppShell.autoTradeStatus();
  } catch {
    return null;
  }
}

/** 1일 손실 한도 초기화 — 네이티브가 계좌를 새로 조회해 기준선을 다시 잡는다(웹에서 잔고를 넘기지 않는다). */
export async function autoTradeResetDailyLimit(): Promise<
  (AutoTradeNativeStatus & { ok: boolean; dayStartEquity?: number; stale?: boolean }) | null
> {
  if (!isNativeApp()) return null;
  try {
    return await AppShell.autoTradeResetDailyLimit();
  } catch (e) {
    return { running: false, ok: false, error: errText(e) };
  }
}

export async function onAutoTradeEvent(
  listener: (state: AutoTradeNativeStatus) => void,
): Promise<{ remove: () => Promise<void> } | null> {
  if (!isNativeApp()) return null;
  try {
    return await AppShell.addListener('autoTradeEvent', listener);
  } catch {
    return null;
  }
}

/**
 * 🔔 백그라운드 알림 브리지 (v1.5.8+)
 *  · 웹에서는 supported:false 로 조용히 끝난다(웹 폴백 감시는 alertBridge 가 맡는다).
 *  · v1.5.7 이하 APK 는 메서드가 없어 호출이 거절된다 → supported:false.
 */
export async function AppShellAlertsSync(payload: {
  alerts: string;
  settings: string;
  macro: string;
  target: string;
  refreshSec: number;
  master: boolean;
}): Promise<AlertServiceStatus> {
  if (!isNativeApp()) return { running: false, supported: false };
  try {
    return { supported: true, ...(await AppShell.alertsSync(payload)) };
  } catch (e) {
    return { running: false, supported: false, error: errText(e) };
  }
}

export async function AppShellAlertStatus(): Promise<AlertServiceStatus> {
  if (!isNativeApp()) return { running: false, supported: false };
  try {
    return { supported: true, ...(await AppShell.alertStatus()) };
  } catch (e) {
    return { running: false, supported: false, error: errText(e) };
  }
}

export async function AppShellAlertsStop(): Promise<AlertServiceStatus> {
  if (!isNativeApp()) return { running: false, supported: false };
  try {
    return { supported: true, ...(await AppShell.alertsStop()) };
  } catch (e) {
    return { running: false, supported: false, error: errText(e) };
  }
}

export async function AppShellAlertTest(kind?: string): Promise<{ shown: boolean; channel?: string }> {
  if (!isNativeApp()) return { shown: false };
  try {
    return await AppShell.alertTest({ kind });
  } catch {
    return { shown: false };
  }
}

function errText(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message?: unknown }).message ?? e);
  return String(e);
}
