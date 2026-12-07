import { useMemo, useState } from 'react';
import type { ScanState } from '../hooks/useScanner';
import { useOkxTickers } from '../hooks/useOkxIntel';
import {
  buildHeatCells,
  heatTone,
  HEAT_SECTORS,
  layoutTreemap,
  type HeatCell,
  type HeatSector,
} from '../engine/heatmap';
import { fmtPct, fmtPrice, fmtVolume } from '../lib/format';
import { CoinLogo } from './CoinLogo';

interface Props {
  state: ScanState;
  onOpenWalls: (symbol: string) => void;
}

/** 트리맵 좌표계 — 화면 비율(세로가 조금 긴 모바일)에 맞춘 가상 크기 */
const MAP_W = 100;
const MAP_H = 132;

export function MarketHeatmap({ state, onOpenWalls }: Props) {
  const fallback = useOkxTickers(state.tickers.length ? 0 : 60);
  const tickers = state.tickers.length ? state.tickers : fallback.tickers;
  const [sector, setSector] = useState<HeatSector>('all');
  const [selected, setSelected] = useState<string | null>(null);

  const cells = useMemo(() => buildHeatCells(tickers, sector), [tickers, sector]);
  const tiles = useMemo(
    () => layoutTreemap(cells.map((c) => ({ key: c.symbol, weight: c.weight })), MAP_W, MAP_H),
    [cells],
  );
  const bySymbol = useMemo(() => new Map(cells.map((c) => [c.symbol, c])), [cells]);

  const stats = useMemo(() => {
    const up = cells.filter((c) => c.change24h > 0);
    const down = cells.filter((c) => c.change24h < 0);
    const upVol = up.reduce((s, c) => s + c.quoteVolume, 0);
    const downVol = down.reduce((s, c) => s + c.quoteVolume, 0);
    const total = upVol + downVol;
    return {
      up: up.length,
      down: down.length,
      upShare: total > 0 ? (upVol / total) * 100 : 50,
      total,
    };
  }, [cells]);

  const active: HeatCell | null = selected ? (bySymbol.get(selected) ?? null) : null;

  return (
    <div className="okx-page" data-okx-heatmap>
      <section className="okx-hero">
        <div className="okx-hero-top">
          <div>
            <span className="okx-eyebrow">OKX INTELLIGENCE · MARKET HEATMAP</span>
            <h2>전 종목 마켓 히트맵</h2>
            <p>
              OKX USDT 무기한 {tickers.filter((t) => t.quoteVolume > 0).length}종목을 24h 거래대금(√ 스케일)로 깔고, 등락률을
              색으로 칠했습니다. 타일을 누르면 상세와 오더북 벽으로 이어집니다.
            </p>
          </div>
          <div className="okx-hero-metric">
            <b className={stats.upShare >= 50 ? 'up' : 'down'}>{Math.round(stats.upShare)}%</b>
            <span>상승 거래대금</span>
          </div>
        </div>

        <div className="okx-stat-row" style={{ marginTop: 12 }}>
          <div className="okx-stat">
            <span>상승</span>
            <b className="up">{stats.up}</b>
          </div>
          <div className="okx-stat">
            <span>하락</span>
            <b className="down">{stats.down}</b>
          </div>
          <div className="okx-stat">
            <span>24h 거래대금</span>
            <b>{fmtVolume(stats.total)}</b>
          </div>
        </div>

        <div className="okx-toolbar" style={{ marginTop: 12 }}>
          <div className="okx-seg heat-seg" role="tablist" aria-label="섹터 필터">
            {HEAT_SECTORS.map((s) => (
              <button
                key={s.key}
                type="button"
                role="tab"
                aria-selected={sector === s.key}
                className={sector === s.key ? 'on' : ''}
                data-heat-sector={s.key}
                onClick={() => {
                  setSector(s.key);
                  setSelected(null);
                }}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="okx-panel heat-panel">
        <div className="heat-scale" aria-hidden>
          <span>-6%</span>
          <i className="heat-scale-bar" />
          <span>+6%</span>
        </div>
        <div className="heat-map" data-heat-map>
          {tiles.map((t) => {
            const cell = bySymbol.get(t.key);
            if (!cell) return null;
            const tone = heatTone(cell.change24h);
            const label = t.w >= 11 && t.h >= 7;
            const small = t.w >= 7 && t.h >= 4.6;
            return (
              <button
                key={t.key}
                type="button"
                className={`heat-tile ${selected === t.key ? 'on' : ''}`}
                style={{
                  left: `${t.x}%`,
                  top: `${t.y}%`,
                  width: `${t.w}%`,
                  height: `${t.h}%`,
                  background: tone.bg,
                  borderColor: tone.border,
                  color: tone.ink,
                }}
                data-heat-tile={t.key}
                onClick={() => setSelected(t.key)}
                title={`${cell.base} ${cell.change24h.toFixed(2)}%`}
              >
                {small && (
                  <span className="heat-tile-inner">
                    <b>{cell.base}</b>
                    {label && <em>{fmtPct(cell.change24h, 1)}</em>}
                  </span>
                )}
              </button>
            );
          })}
          {tiles.length === 0 && <div className="okx-empty">표시할 종목이 없습니다.</div>}
        </div>
      </section>

      {active ? (
        <section className="okx-panel heat-detail" data-heat-detail={active.symbol}>
          <div className="okx-panel-head">
            <b>
              <CoinLogo base={active.base} asset="crypto" size={24} side={active.change24h >= 0 ? 'long' : 'short'} />{' '}
              {active.base} / USDT
            </b>
            <span className={active.change24h >= 0 ? 'up' : 'down'}>{fmtPct(active.change24h, 2)}</span>
          </div>
          <div className="okx-stat-row">
            <div className="okx-stat">
              <span>현재가</span>
              <b>{fmtPrice(active.price)}</b>
            </div>
            <div className="okx-stat">
              <span>24h 거래대금</span>
              <b>{fmtVolume(active.quoteVolume)}</b>
            </div>
            <div className="okx-stat">
              <span>펀딩비(8h)</span>
              <b className={active.fundingRate >= 0 ? 'up' : 'down'}>
                {active.fundingRate ? `${active.fundingRate.toFixed(4)}%` : '—'}
              </b>
            </div>
          </div>
          <div className="heat-detail-foot">
            <span className="muted">
              {active.sector ? `섹터 ${HEAT_SECTORS.find((s) => s.key === active.sector)?.label}` : '섹터 미분류'} · 24h
              거래대금 비중 {stats.total > 0 ? ((active.quoteVolume / stats.total) * 100).toFixed(2) : '0.00'}%
            </span>
            <button type="button" className="okx-cta" onClick={() => onOpenWalls(active.symbol)} data-heat-open-walls={active.symbol}>
              🧱 오더북 벽 열기
            </button>
          </div>
        </section>
      ) : (
        <div className="okx-note">타일을 누르면 현재가 · 24h 변동 · 거래대금 · 펀딩비와 오더북 벽 바로가기가 열립니다.</div>
      )}

      <div className="feed-note">
        타일 크기 = 24h 거래대금(0.55제곱 완화 스케일), 색 = 24h 등락률(±6% 포화). 토큰화 주식·지수·원자재 상품은
        제외한 OKX USDT 무기한 전 종목입니다. 펀딩비는 거래대금 상위 종목만 표시됩니다.
      </div>
    </div>
  );
}
