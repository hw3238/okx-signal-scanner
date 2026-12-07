import { useMemo, useState } from 'react';
import type { ScanState } from '../hooks/useScanner';
import { useOkxTickers } from '../hooks/useOkxIntel';
import { useSpikeRadar } from '../hooks/useSpike';
import {
  matchesSpikeFilter,
  spikeNote,
  SPIKE_FILTERS,
  SPIKE_MIN_SCORE,
  SPIKE_SORTS,
  SPIKE_VOLUME_X,
  type SpikeFilter,
  type SpikeSort,
} from '../engine/spikeRadar';
import { fmtPct, fmtPrice, fmtVolume } from '../lib/format';
import { CoinLogo } from './CoinLogo';
import { RefreshIcon } from './Icons';

interface Props {
  state: ScanState;
  /** 오더북 벽 화면으로 바로 이동 */
  onOpenWalls: (symbol: string) => void;
  /** 스캐너 탭으로 이동 */
  onOpenScanner?: () => void;
}

function oiText(value: number | null): string {
  if (value == null) return 'OI Δ 측정 중';
  return `OI ${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
}

export function SpikeRadar({ state, onOpenWalls, onOpenScanner }: Props) {
  const fallback = useOkxTickers(state.tickers.length ? 0 : 60);
  const tickers = state.tickers.length ? state.tickers : fallback.tickers;
  const [filter, setFilter] = useState<SpikeFilter>('all');
  const [sort, setSort] = useState<SpikeSort>('score');
  const { rows, loading, error, at, progress, reload, targets } = useSpikeRadar(tickers, 40);

  const view = useMemo(() => {
    const list = rows.filter((r) =>
      matchesSpikeFilter(filter, { score: r.score, direction: r.direction, volMultiple: r.metrics.volMultiple }),
    );
    const sorted = [...list];
    if (sort === 'score') sorted.sort((a, b) => b.score - a.score);
    if (sort === 'volume') sorted.sort((a, b) => b.quoteVolume - a.quoteVolume);
    if (sort === 'change') sorted.sort((a, b) => Math.abs(b.metrics.change5m) - Math.abs(a.metrics.change5m));
    return sorted;
  }, [rows, filter, sort]);

  const upCount = rows.filter((r) => r.score >= 30 && r.direction === 'up').length;
  const downCount = rows.filter((r) => r.score >= 30 && r.direction === 'down').length;
  const volCount = rows.filter((r) => r.metrics.volMultiple >= SPIKE_VOLUME_X).length;
  const top = rows[0] ?? null;
  const oiMeasured = rows.some((r) => r.metrics.oiChangePct != null);

  return (
    <div className="okx-page" data-okx-spike>
      <section className="okx-hero">
        <div className="okx-hero-top">
          <div>
            <span className="okx-eyebrow">OKX INTELLIGENCE · SPIKE RADAR</span>
            <h2>OI · 거래량 급변동 스파이크</h2>
            <p>
              거래대금 상위 {targets || 40}종목의 5분·15분 캔들, 평균 대비 거래량 배수, 미결제약정(OI) 변화를 합쳐
              지금 움직이기 시작한 종목을 잡습니다.
            </p>
          </div>
          <div className="okx-hero-metric">
            <b className={top ? (top.direction === 'up' ? 'up' : 'down') : ''}>{top ? top.score : '—'}</b>
            <span>{top ? `${top.base} SPIKE` : 'SPIKE INDEX'}</span>
          </div>
        </div>

        <div className="okx-stat-row" style={{ marginTop: 12 }}>
          <div className="okx-stat">
            <span>급등 감지</span>
            <b className="up">{upCount}</b>
          </div>
          <div className="okx-stat">
            <span>급락 감지</span>
            <b className="down">{downCount}</b>
          </div>
          <div className="okx-stat">
            <span>거래량 {SPIKE_VOLUME_X}배+</span>
            <b style={{ color: 'var(--amber)' }}>{volCount}</b>
          </div>
        </div>

        <div className="okx-toolbar" style={{ marginTop: 12 }}>
          <div className="okx-seg" role="tablist" aria-label="스파이크 필터">
            {SPIKE_FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                role="tab"
                aria-selected={filter === f.key}
                className={filter === f.key ? 'on' : ''}
                data-spike-filter={f.key}
                onClick={() => setFilter(f.key)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="okx-seg" role="tablist" aria-label="정렬">
            {SPIKE_SORTS.map((s) => (
              <button
                key={s.key}
                type="button"
                role="tab"
                aria-selected={sort === s.key}
                className={sort === s.key ? 'on' : ''}
                onClick={() => setSort(s.key)}
              >
                {s.label}
              </button>
            ))}
          </div>
          <button type="button" className="okx-refresh" onClick={() => void reload()} disabled={loading}>
            <RefreshIcon size={13} /> {loading ? `${progress.done}/${progress.total}` : '갱신'}
          </button>
        </div>
      </section>

      {error && <div className="okx-alert">⚠️ {error}</div>}

      <div className="okx-list">
        {view.map((row) => {
          const m = row.metrics;
          const tone = row.direction === 'up' ? 'long' : 'short';
          const detected = row.score >= SPIKE_MIN_SCORE;
          return (
            <article className="okx-row spike-row" key={row.symbol} data-spike-row={row.symbol} data-spike-score={row.score}>
              <CoinLogo base={row.base} asset="crypto" size={34} side={row.direction === 'up' ? 'long' : 'short'} />
              <div className="okx-row-main">
                <b>
                  {row.base}
                  <span className={`okx-tag ${detected ? tone : ''}`} style={{ marginLeft: 6 }}>
                    {detected ? (row.direction === 'up' ? '급등' : '급락') : '관찰'}
                  </span>
                  <span className="okx-tag lime" style={{ marginLeft: 4 }}>
                    5m {fmtPct(m.change5m, 2)}
                  </span>
                </b>
                <small>
                  {fmtPrice(row.price)} · 24h {fmtPct(row.change24h, 2)} · {fmtVolume(row.quoteVolume)}
                </small>
                <small style={{ marginTop: 5 }} className="spike-note">
                  {spikeNote(m)}
                </small>
                <div className="spike-actions">
                  <button type="button" className="spike-action" onClick={() => onOpenWalls(row.symbol)} data-spike-open-walls={row.symbol}>
                    🧱 오더북 벽
                  </button>
                  {onOpenScanner && (
                    <button type="button" className="spike-action" onClick={onOpenScanner}>
                      스캐너
                    </button>
                  )}
                </div>
              </div>
              <div className="okx-row-side spike-side">
                <b className={row.direction === 'up' ? 'up' : 'down'}>{row.score}</b>
                <small>{row.label}</small>
                <small className={m.volMultiple >= SPIKE_VOLUME_X ? 'up' : 'muted'}>
                  거래량 {m.volMultiple.toFixed(1)}x
                </small>
                <small className={m.oiChangePct == null ? 'muted' : Math.abs(m.oiChangePct) < 0.05 ? 'muted' : m.oiChangePct > 0 ? 'up' : 'down'}>
                  {oiText(m.oiChangePct)}
                </small>
              </div>
            </article>
          );
        })}
        {view.length === 0 && (
          <div className="okx-empty">
            {loading ? '5분·15분 캔들과 OI를 모으는 중…' : '조건에 맞는 스파이크가 없습니다. 필터를 바꿔 보세요.'}
          </div>
        )}
      </div>

      <div className="feed-note">
        점수 = |5분 변화|·|15분 변화|·거래량 배수·|OI 변화| 가중 합(0~100). 형성 중인 봉의 거래량은 경과 시간으로 환산하고,
        OI 는 두 스냅숏(10초 이상 간격)의 차이입니다.
        {!oiMeasured && ' 첫 화면에서는 OI 기준선이 없어 다음 갱신부터 표시됩니다.'}
        {at > 0 && ` · ${new Date(at).toLocaleTimeString('ko-KR', { hour12: false, timeZone: 'Asia/Seoul' })} 갱신`}
      </div>
    </div>
  );
}
