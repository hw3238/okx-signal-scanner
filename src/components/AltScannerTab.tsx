import { useEffect, useMemo } from 'react';
import type { Signal } from '../engine/types';
import { SECTOR_BY_COIN, SECTORS } from '../engine/sectorRadar';
import type { ScanState } from '../hooks/useScanner';
import type { FavoriteEntry } from '../lib/favorites';
import { fmtPct, fmtTime, fmtVolume } from '../lib/format';
import type { Settings } from '../lib/storage';
import type { MyTrade } from '../lib/storage';
import type { AccountBase } from '../lib/account';
import type { Exchange } from '../lib/exchange';
import { ScannerTab } from './ScannerTab';

/**
 * 🪙 알트코인 시그널 (v1.6.8)
 *
 * 메인 스캐너와 **같은 엔진·같은 카드**를 쓰되 유니버스만 다르다.
 *   · 대상: 주요 코인 20종 제외 · 24h 거래대금 $1M+ · 거래대금 상위 50개(밈·중소형 알트)
 *   · 전략: `analyzeSymbol` 7대 기법 · 손절폭 1H 3.5% / 4H 4.5% · 손익비·점수까지 메인과 동일
 *   · 분리: 자동매매·알림·매매일지·스냅숏은 메인 스캐너 것만 쓴다(이 화면은 보기 + 사용자가 누른 원클릭 주문).
 *
 * 화면에 처음 들어오면 한 번 스캔을 시작하고, 그 뒤로는 `↻ 알트 스캔`을 누를 때만 새로 받는다
 * (100개 마켓×2 타임프레임을 60초마다 자동으로 돌리면 거래소 레이트리밋만 잡아먹는다).
 */

const SECTOR_LABEL: Record<string, string> = Object.fromEntries(
  SECTORS.map((s) => [s.key, `${s.emoji} ${s.label}`]),
);

export interface AltScannerBundle {
  exchange: Exchange;
  state: ScanState;
  settings: Settings;
  favorites: FavoriteEntry[];
  isFavorite: (signal: Signal) => boolean;
  onToggleFavorite: (signal: Signal) => void;
  onSettings: (patch: Partial<Settings>) => void;
  onOpen: (signal: Signal) => void;
  /** ↻ 알트 스캔 — 캐시를 무시하고 새 캔들로 다시 계산 */
  onScan: () => void;
  account: AccountBase;
  onConnectAccount: () => void;
  myTrades: MyTrade[];
  onToggleMyTrade: (key: string) => void;
  onQuickOrder?: (signal: Signal) => void;
  quickOrderMode?: 'demo' | 'live';
  quickOrderSymbol?: string | null;
}

export function AltScannerTab({
  exchange,
  state,
  settings,
  favorites,
  isFavorite,
  onToggleFavorite,
  onSettings,
  onOpen,
  onScan,
  account,
  onConnectAccount,
  myTrades,
  onToggleMyTrade,
  onQuickOrder,
  quickOrderMode,
  quickOrderSymbol,
}: AltScannerBundle) {
  // 화면에 처음 들어왔을 때(아직 아무 결과도 없을 때) 한 번 스캔한다.
  // 거래소를 바꾸면 useScanner 가 알트 상태를 idle 로 비우므로, 그때도 새 거래소 마켓으로 다시 스캔한다.
  useEffect(() => {
    if (state.status === 'idle') onScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.status]);

  /** 알트 유니버스 종목(이번에 실제로 스캔한 마켓) — 즐겨찾기는 이 범위만 보여준다 */
  const altSymbols = useMemo(() => new Set(state.analyses.map((a) => a.symbol)), [state.analyses]);

  /** 알트 유니버스 밖(주요 코인·주식·FX) 즐겨찾기가 이 화면에 끼지 않도록 거른다. */
  const altFavorites = useMemo(
    () => (altSymbols.size ? favorites.filter((f) => altSymbols.has(f.signal.symbol)) : favorites),
    [favorites, altSymbols],
  );

  const tickerBySymbol = useMemo(() => new Map(state.tickers.map((t) => [t.symbol, t])), [state.tickers]);
  const openSignals = useMemo(() => state.signals.filter((s) => s.state === 'open'), [state.signals]);
  const openCount = openSignals.length;
  const memeCount = useMemo(
    () => openSignals.filter((s) => SECTOR_BY_COIN[s.base] === 'meme').length,
    [openSignals],
  );

  /** 카드 보조 배지 — 섹터(밈 여부) · 24h 거래대금 · 24h 변동률 */
  const signalBadges = (signal: Signal): string[] => {
    const out: string[] = [];
    const sector = SECTOR_BY_COIN[signal.base];
    if (sector) out.push(SECTOR_LABEL[sector]);
    else out.push('🪙 알트');
    const vol = tickerBySymbol.get(signal.symbol)?.quoteVolume ?? signal.quoteVolume;
    if (Number.isFinite(vol) && vol > 0) out.push(`24h ${fmtVolume(vol)}`);
    const change = tickerBySymbol.get(signal.symbol)?.change24h;
    if (Number.isFinite(change)) out.push(`24h ${fmtPct(change ?? 0, 1)}`);
    return out;
  };

  const scanning = state.status === 'scanning';
  const pct = state.progress.total ? Math.round((state.progress.done / state.progress.total) * 100) : 0;
  const elapsed = state.elapsedMs >= 1000 ? `${(state.elapsedMs / 1000).toFixed(1)}초` : null;
  const universeCount = state.markets;

  return (
    <ScannerTab
      exchange={exchange}
      state={state}
      settings={settings}
      favorites={altFavorites}
      isFavorite={isFavorite}
      onToggleFavorite={onToggleFavorite}
      onSettings={onSettings}
      onOpen={onOpen}
      onRescan={onScan}
      account={account}
      onConnectAccount={onConnectAccount}
      myTrades={myTrades}
      onToggleMyTrade={onToggleMyTrade}
      onQuickOrder={onQuickOrder}
      quickOrderMode={quickOrderMode}
      quickOrderSymbol={quickOrderSymbol}
      hideQuickFilters
      signalBadges={signalBadges}
      searchPlaceholder="알트 심볼·전략 검색 (예: PEPE, WIF, EMA)"
      banner={
        <section className="alt-banner" data-alt-banner>
          <div className="alt-banner-head">
            <span className="alt-banner-emoji" aria-hidden>
              🪙
            </span>
            <div className="alt-banner-copy">
              <b>알트코인 시그널</b>
              <p>
                주요 코인 20종 제외 · 24h 거래대금 <b>$1M+</b> 밈·중소형 알트 상위 {universeCount || 50}개 · 7대
                전략 동일 적용
              </p>
            </div>
            <button
              type="button"
              className={`alt-scan-btn ${scanning ? 'busy' : ''}`}
              onClick={onScan}
              disabled={scanning}
              data-alt-scan
            >
              ↻ 알트 스캔
            </button>
          </div>
          <div className="alt-banner-stats">
            <span>
              대상 <b>{universeCount || '-'}</b>개
            </span>
            <span>
              진행 중 <b>{openCount}</b>
            </span>
            <span>
              🐶 밈 <b>{memeCount}</b>
            </span>
            {scanning && (
              <span className="alt-progress-label">
                스캔 중 <b>{pct}%</b>
              </span>
            )}
            {!scanning && state.finishedAt > 0 && (
              <span className="muted">
                {fmtTime(state.finishedAt)} 갱신{elapsed ? ` · ${elapsed}` : ''}
              </span>
            )}
          </div>
          {scanning && (
            <div className="alt-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <i style={{ width: `${pct}%` }} />
            </div>
          )}
          <div className="alt-banner-note">
            ⚡ 원클릭 주문은 이 화면의 시그널에만 · 자동매매·알림·매매일지는 메인 스캐너와 분리되어 있습니다
          </div>
        </section>
      }
    />
  );
}
