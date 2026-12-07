import { useMemo } from 'react';
import type { ScanState } from '../hooks/useScanner';
import { fmtPct, fmtPrice, fmtVolume } from '../lib/format';
import { CoinLogo } from './CoinLogo';

const MAJORS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT'] as const;

/**
 * 스캐너 최상단 시장 스트립 — 프로 터미널의 헤더 티커 줄.
 *  · 주력 4종의 현재가·24h·펀딩을 한 줄에 붙이고, 아래에 상승/하락 폭(breadth)을 그린다.
 *  · 타일을 누르면 그 종목으로 스캐너 검색이 걸린다.
 */
export function MarketStrip({ state, onPick }: { state: ScanState; onPick?: (base: string) => void }) {
  const majors = useMemo(
    () =>
      MAJORS.map((symbol) => {
        const ticker = state.tickers.find((t) => t.symbol === symbol);
        return { symbol, base: symbol.replace(/USDT$/, ''), ticker };
      }).filter((m) => m.ticker),
    [state.tickers],
  );

  const breadth = useMemo(() => {
    const rows = state.tickers.filter((t) => t.quoteVolume > 100_000);
    const up = rows.filter((t) => t.change24h > 0).length;
    const down = rows.filter((t) => t.change24h < 0).length;
    const volume = rows.reduce((sum, t) => sum + t.quoteVolume, 0);
    return { up, down, volume, total: up + down };
  }, [state.tickers]);

  if (!majors.length) return null;
  const upPct = breadth.total > 0 ? (breadth.up / breadth.total) * 100 : 50;

  return (
    <section className="okx-strip" data-market-strip>
      <div className="okx-strip-top">
        <span className="okx-strip-tag">
          <i className="okx-live-dot" /> OKX USDT 무기한
        </span>
        <span className="okx-strip-meta">
          {breadth.total > 0 ? (
            <>
              24h <b className="up">▲{breadth.up}</b> / <b className="down">▼{breadth.down}</b> · {fmtVolume(breadth.volume)}
            </>
          ) : (
            '시세 연결 중'
          )}
        </span>
      </div>

      <div className="okx-strip-rows">
        {majors.map(({ symbol, base, ticker }) => {
          const t = ticker!;
          const funding = Number.isFinite(t.fundingRate) ? t.fundingRate : 0;
          return (
            <button
              key={symbol}
              type="button"
              className="okx-tick"
              data-strip-symbol={symbol}
              onClick={() => onPick?.(base)}
              title={`${base} 검색`}
            >
              <CoinLogo base={base} asset="crypto" size={22} />
              <span className="okx-tick-base">{base}</span>
              <span className="okx-tick-price">{fmtPrice(t.last)}</span>
              <span className={`okx-tick-change ${t.change24h >= 0 ? 'up' : 'down'}`}>{fmtPct(t.change24h, 2)}</span>
              <span className={`okx-tick-funding ${funding >= 0 ? 'down' : 'up'}`}>
                펀딩 {funding >= 0 ? '+' : ''}
                {funding.toFixed(3)}%
              </span>
            </button>
          );
        })}
      </div>

      <div className="okx-breadth" aria-hidden>
        <i style={{ width: `${upPct}%` }} />
      </div>
    </section>
  );
}
