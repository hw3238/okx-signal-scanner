/**
 * 📊 OKX 실시간 포지션 관제탑 훅 — 앱(네이티브 브리지) 또는 브라우저(직접 서명)의 계좌를 읽는다.
 *
 *  · 앱(APK)   — `OkxApi.positions` 브리지
 *  · 브라우저  — 키가 연결돼 있으면 `okxPrivate.positions` 로 직접 조회(서명은 Web Crypto)
 *  · 키가 없으면 조회하지 않는다 — 화면은 '시뮬레이션 프리뷰'로 UI·조작감을 먼저 확인할 수 있게 한다.
 *  · 조회 결과는 코인 수량 기준(`total`)으로 이미 환산돼 온다 — ctVal 변환을 다시 하지 않는다.
 *  · 8초 간격 자동 갱신(화면이 보일 때만) · 수동 갱신 · 액션 뒤 즉시 갱신.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { autoTradeSupported, isNativeApp, okxPositions, type OkxPosition } from '../lib/native';
import { okxKeySnapshot } from '../lib/okxKeys';

export interface TowerPosition {
  key: string;
  symbol: string;
  base: string;
  holdSide: 'long' | 'short';
  /** 코인 수량 */
  size: number;
  entry: number;
  mark: number;
  liq: number;
  leverage: number;
  margin: number;
  unrealizedPnl: number;
  /** ROE(%) — 증거금 대비 */
  roePct: number;
  sl: number;
  tp: number;
  openedAt: number;
}

export function toTowerPosition(p: OkxPosition): TowerPosition {
  const holdSide = p.holdSide === 'short' ? 'short' : 'long';
  const size = Number(p.total ?? 0);
  const entry = Number(p.openPriceAvg ?? 0);
  const mark = Number(p.markPrice ?? 0);
  const margin = Number(p.marginSize ?? 0);
  const pnl = Number(p.unrealizedPL ?? 0);
  return {
    key: `${p.symbol}|${holdSide}`,
    symbol: p.symbol,
    base: p.symbol.replace(/USDT$/, ''),
    holdSide,
    size,
    entry,
    mark,
    liq: Number(p.liquidationPrice ?? 0),
    leverage: Number(p.leverage ?? 0),
    margin,
    unrealizedPnl: pnl,
    roePct: margin > 0 ? (pnl / margin) * 100 : 0,
    sl: Number(p.presetStopLossPrice ?? 0),
    tp: Number(p.presetStopSurplusPrice ?? 0),
    openedAt: Number(p.ctime ?? 0),
  };
}

/** 지금 계좌를 실제로 읽을 수 있는가 — 앱이거나, 브라우저이면서 키가 저장돼 있을 때 */
export function canReadAccount(): boolean {
  if (isNativeApp()) return true;
  return autoTradeSupported() && okxKeySnapshot().hasKeys;
}

export function useOkxPositions(enabled: boolean, intervalSec = 8) {
  const native = isNativeApp();
  const [positions, setPositions] = useState<TowerPosition[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const busy = useRef(false);
  /** 키 연결 여부 — 브라우저에서는 화면이 안내 문구를 고를 때 쓴다 */
  const connected = canReadAccount();

  const load = useCallback(async () => {
    if (!connected || !enabled || busy.current) return;
    busy.current = true;
    setLoading(true);
    try {
      const res = await okxPositions();
      if (res.ok) {
        setPositions((res.positions ?? []).map(toTowerPosition));
        setError(null);
        setAt(Date.now());
      } else if (res.code === 'no-keys') {
        // 키를 지운 직후 — 오류가 아니라 '미연결' 상태다.
        setPositions([]);
        setError(null);
      } else {
        setError(res.error ?? '포지션을 불러오지 못했습니다');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '포지션을 불러오지 못했습니다');
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [connected, enabled]);

  useEffect(() => {
    if (!connected || !enabled) return;
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, Math.max(3, intervalSec) * 1000);
    return () => clearInterval(timer);
  }, [load, connected, enabled, intervalSec]);

  return { positions, loading, error, at, reload: load, native, connected };
}
