import { useEffect, useMemo, useState } from 'react';
import type { ScanState } from '../hooks/useScanner';
import { useFundingRadar, type FundingRow } from '../hooks/useOkxIntel';
import { EXTREME_FUNDING_8H, countdownText, fundingCarryLabel } from '../engine/okxIntel';
import { fmtPct, fmtPrice, fmtVolume } from '../lib/format';
import { CoinLogo } from './CoinLogo';
import { RefreshIcon } from './Icons';

type Filter = 'all' | 'pay' | 'receive' | 'extreme';
type Period = '8h' | 'apr';

/** 1초 카운트다운 — 다음 정산까지 남은 시간을 살아 있게 보여 준다. */
function useNow(stepMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), stepMs);
    return () => clearInterval(id);
  }, [stepMs]);
  return now;
}

function barWidth(rate8h: number): number {
  const max = 0.25; // 8시간 0.25% 를 가득 찬 막대로
  return Math.max(2, Math.min(100, (Math.abs(rate8h) / max) * 100));
}

function FundingCard({ row, period, now }: { row: FundingRow; period: Period; now: number }) {
  const carry = fundingCarryLabel(row.rate8h);
  const extreme = Math.abs(row.rate8h) >= EXTREME_FUNDING_8H;
  const value = period === '8h' ? row.rate8h : row.apr;
  const tone = row.rate8h > 0 ? 'down' : row.rate8h < 0 ? 'up' : '';
  return (
    <article className="okx-row" data-funding-row={row.symbol}>
      <CoinLogo base={row.base} asset="crypto" size={34} />
      <div className="okx-row-main">
        <b>
          {row.base}
          <span className={`okx-tag ${extreme ? 'hot' : carry.tone === 'receive' ? 'long' : carry.tone === 'pay' ? 'short' : ''}`} style={{ marginLeft: 6 }}>
            {carry.label}
          </span>
        </b>
        <small>
          {fmtPrice(row.price)} · {fmtPct(row.change24h, 2)} · {fmtVolume(row.quoteVolume)} · {row.interval}h 주기
        </small>
        <div className={`okx-meter ${extreme ? 'warn' : ''}`} aria-hidden>
          <i style={{ width: `${barWidth(row.rate8h)}%` }} />
        </div>
      </div>
      <div className="okx-row-side">
        <b className={tone}>
          {value > 0 ? '+' : ''}
          {value.toFixed(period === '8h' ? 4 : 2)}
          {period === '8h' ? '%' : '%'}
        </b>
        <small className="okx-countdown">
          <i /> {countdownText(row.nextUpdate, now)}
        </small>
      </div>
    </article>
  );
}

export function FundingRadar({ state }: { state: ScanState }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [period, setPeriod] = useState<Period>('8h');
  const { rows, loading, error, at, reload } = useFundingRadar(state.tickers, 40);
  const now = useNow(1000);

  const view = useMemo(() => {
    if (filter === 'pay') return rows.filter((r) => r.rate8h > 0.005);
    if (filter === 'receive') return rows.filter((r) => r.rate8h < -0.005);
    if (filter === 'extreme') return rows.filter((r) => Math.abs(r.rate8h) >= EXTREME_FUNDING_8H);
    // 전체는 절대값이 큰 순서 — 양·음 극단이 위로 온다
    return [...rows].sort((a, b) => Math.abs(b.rate8h) - Math.abs(a.rate8h));
  }, [rows, filter]);

  const extremeRows = rows.filter((r) => Math.abs(r.rate8h) >= EXTREME_FUNDING_8H);
  const avg = rows.length ? rows.reduce((sum, r) => sum + r.rate8h, 0) / rows.length : 0;
  const topLongPay = rows.filter((r) => r.rate8h > 0).sort((a, b) => b.rate8h - a.rate8h)[0];
  const topShortPay = rows.filter((r) => r.rate8h < 0).sort((a, b) => a.rate8h - b.rate8h)[0];
  const nextSettle = rows.reduce<number>((min, r) => (r.nextUpdate > 0 && (min === 0 || r.nextUpdate < min) ? r.nextUpdate : min), 0);

  return (
    <div className="okx-page" data-okx-funding>
      <section className="okx-hero">
        <div className="okx-hero-top">
          <div>
            <span className="okx-eyebrow">OKX INTELLIGENCE · FUNDING CARRY</span>
            <h2>펀딩비 차익 레이더</h2>
            <p>
              OKX 무기한 선물의 정산 펀딩을 8시간 기준과 연환산(APR)으로 정리합니다. ±0.05%(8h) 이상은 극단 펀딩
              경보입니다.
            </p>
          </div>
          <div className="okx-hero-metric">
            <b className="okx-countdown">
              <i /> {nextSettle ? countdownText(nextSettle, now) : '—'}
            </b>
            <span>NEXT SETTLE</span>
          </div>
        </div>

        <div className="okx-stat-row" style={{ marginTop: 12 }}>
          <div className="okx-stat">
            <span>시장 평균 (8h)</span>
            <b className={avg >= 0 ? 'down' : 'up'}>
              {avg > 0 ? '+' : ''}
              {avg.toFixed(4)}%
            </b>
          </div>
          <div className="okx-stat">
            <span>극단 펀딩</span>
            <b style={{ color: extremeRows.length ? 'var(--amber)' : 'var(--ink)' }}>{extremeRows.length}종목</b>
          </div>
          <div className="okx-stat">
            <span>최고 지불</span>
            <b className="down">
              {topLongPay ? `+${topLongPay.rate8h.toFixed(3)}%` : '—'}
              <small style={{ display: 'block', fontSize: 10, color: 'var(--sub)' }}>{topLongPay?.base ?? ''}</small>
            </b>
          </div>
        </div>

        {extremeRows.length > 0 && (
          <div className="okx-alert" style={{ marginTop: 10 }}>
            ⚠️ 극단 펀딩 {extremeRows.length}종목 —{' '}
            {extremeRows
              .slice(0, 3)
              .map((r) => `${r.base} ${r.rate8h > 0 ? '+' : ''}${r.rate8h.toFixed(3)}%`)
              .join(' · ')}
            {extremeRows.length > 3 ? ' 외' : ''}
          </div>
        )}

        <div className="okx-toolbar" style={{ marginTop: 12 }}>
          <div className="okx-seg" role="tablist" aria-label="펀딩 필터">
            {([
              ['all', '전체'],
              ['pay', '롱 지불'],
              ['receive', '숏 수취'],
              ['extreme', '극단'],
            ] as Array<[Filter, string]>).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={filter === key ? 'on' : ''}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="okx-seg" role="tablist" aria-label="표시 단위">
            {([
              ['8h', '8시간'],
              ['apr', 'APR'],
            ] as Array<[Period, string]>).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={period === key}
                className={period === key ? 'on' : ''}
                onClick={() => setPeriod(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <button type="button" className="okx-refresh" onClick={() => void reload()} disabled={loading}>
            <RefreshIcon size={13} /> {loading ? '갱신 중' : '갱신'}
          </button>
        </div>
      </section>

      {error && <div className="okx-alert">⚠️ {error}</div>}

      <div className="okx-list">
        {view.map((row) => (
          <FundingCard key={row.symbol} row={row} period={period} now={now} />
        ))}
        {view.length === 0 && (
          <div className="okx-empty">{loading ? '거래대금 상위 종목의 펀딩비를 모으는 중…' : '조건에 맞는 종목이 없습니다.'}</div>
        )}
      </div>

      <div className="feed-note">
        {topShortPay
          ? `현재 가장 큰 음수 펀딩은 ${topShortPay.base} ${topShortPay.rate8h.toFixed(3)}% (8h) — 숏 포지션이 펀딩을 받는 구간입니다. `
          : ''}
        펀딩은 정산 시각의 포지션에 부과됩니다. 투자 권유가 아닙니다.
        {at > 0 && ` · ${new Date(at).toLocaleTimeString('ko-KR', { hour12: false, timeZone: 'Asia/Seoul' })} 갱신`}
      </div>
    </div>
  );
}
