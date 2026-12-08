import { useMemo, useState } from 'react';
import type { ScanState } from '../hooks/useScanner';
import { useLongShortRadar, type RadarRow } from '../hooks/useOkxIntel';
import { fmtPct, fmtPrice, fmtVolume } from '../lib/format';
import { CoinLogo } from './CoinLogo';
import { RefreshIcon } from './Icons';

type Filter = 'all' | 'long' | 'short' | 'split';
type Sort = 'score' | 'volume' | 'change';

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: '전체' },
  { key: 'long', label: '롱 우위' },
  { key: 'short', label: '숏 우위' },
  { key: 'split', label: '엇갈림' },
];

const SORTS: Array<{ key: Sort; label: string }> = [
  { key: 'score', label: '심리 강도' },
  { key: 'volume', label: '거래대금' },
  { key: 'change', label: '24h 변동' },
];

/** 비율 시계열 미니 라인 — 24시간 흐름을 한 줄로 */
function RatioSpark({ points, tone }: { points: number[]; tone: 'long' | 'short' | 'flat' }) {
  if (points.length < 2) return null;
  const W = 92;
  const H = 26;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const d = points
    .map((v, i) => {
      const x = (i / (points.length - 1)) * W;
      const y = H - 2 - ((v - min) / span) * (H - 4);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const stroke = tone === 'long' ? 'var(--up)' : tone === 'short' ? 'var(--down)' : 'var(--sub)';
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="okx-spark" aria-hidden>
      <path d={d} fill="none" stroke={stroke} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function scoreTone(score: number): 'long' | 'short' | 'flat' {
  if (score >= 22) return 'long';
  if (score <= -22) return 'short';
  return 'flat';
}

/**
 * 카드에 붙는 방향 라벨과 같은 기준 — 추정 모드에서는 롱 비중(bias), 원본 통계면 점수.
 *  · 통계 숫자(롱 우위 N)와 필터가 이 기준을 같이 써야 '숏 우위 0'인데 숏 우위 카드가 보이는
 *    모순이 생기지 않는다.
 */
function rowTone(row: RadarRow): 'long' | 'short' | 'flat' {
  if (row.estimated) return row.summary.bias === 'long' ? 'long' : row.summary.bias === 'short' ? 'short' : 'flat';
  return scoreTone(row.score);
}

function RadarCard({ row }: { row: RadarRow }) {
  // 추정 모드에서는 점수(테이커·추세 포함)보다 **롱 비중**이 화면의 방향 라벨과 일치해야 한다.
  const tone = rowTone(row);
  const series = row.account.map((p) => p.ratio);
  const longPct = Math.round(row.summary.accountLongPct);
  const positionPct = Math.round(row.summary.positionLongPct);
  const contra = row.summary.divergence;
  return (
    <article className="okx-row" data-bias-row={row.symbol}>
      <CoinLogo base={row.base} asset="crypto" size={34} side={tone === 'short' ? 'short' : 'long'} />
      <div className="okx-row-main">
        <b>
          {row.base}
          <span className={`okx-tag ${tone === 'long' ? 'long' : tone === 'short' ? 'short' : ''}`} style={{ marginLeft: 6 }}>
            {tone === 'long' ? '롱 우위' : tone === 'short' ? '숏 우위' : '균형'}
          </span>
          {contra && (
            <span className="okx-tag hot" style={{ marginLeft: 4 }}>
              엇갈림
            </span>
          )}
        </b>
        <small>
          {fmtPrice(row.price)} · {fmtPct(row.change24h, 2)} · {fmtVolume(row.quoteVolume)}
        </small>
        <div className={`okx-bias-bar ${tone === 'short' ? 'short' : ''}`} style={{ marginTop: 7 }} aria-hidden>
          <i style={{ width: `${longPct}%` }} />
        </div>
        <small style={{ marginTop: 5 }}>
          {row.estimated ? (
            <>
              심리 롱 <b className="up">{longPct}%</b>
              <em className="okx-est">추정</em>
            </>
          ) : (
            <>
              계좌 롱 <b className="up">{longPct}%</b> · 포지션 롱{' '}
              <b className={positionPct >= 50 ? 'up' : 'down'}>{positionPct}%</b>
            </>
          )}
        </small>
      </div>
      <div className="okx-row-side">
        <b className={tone === 'long' ? 'up' : tone === 'short' ? 'down' : ''}>
          {row.score > 0 ? '+' : ''}
          {row.score}
        </b>
        <small>{row.scoreLabel}</small>
        <RatioSpark points={series} tone={tone} />
      </div>
    </article>
  );
}

export function LongShortRadar({ state }: { state: ScanState }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('score');
  const { rows, loading, error, at, reload } = useLongShortRadar(state.tickers, 14);

  const view = useMemo(() => {
    let list = rows;
    if (filter === 'long') list = list.filter((r) => rowTone(r) === 'long' && !r.summary.divergence);
    if (filter === 'short') list = list.filter((r) => rowTone(r) === 'short' && !r.summary.divergence);
    if (filter === 'split') list = list.filter((r) => r.summary.divergence);
    const sorted = [...list];
    if (sort === 'score') sorted.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
    if (sort === 'volume') sorted.sort((a, b) => b.quoteVolume - a.quoteVolume);
    if (sort === 'change') sorted.sort((a, b) => b.change24h - a.change24h);
    return sorted;
  }, [rows, filter, sort]);

  const longCount = rows.filter((r) => rowTone(r) === 'long').length;
  const shortCount = rows.filter((r) => rowTone(r) === 'short').length;
  const splitCount = rows.filter((r) => r.summary.divergence).length;
  const netScore = rows.length ? Math.round(rows.reduce((sum, r) => sum + r.score, 0) / rows.length) : 0;
  const estimatedCount = rows.filter((r) => r.estimated).length;

  return (
    <div className="okx-page" data-okx-bias>
      <section className="okx-hero">
        <div className="okx-hero-top">
          <div>
            <span className="okx-eyebrow">OKX INTELLIGENCE · LONG / SHORT</span>
            <h2>롱숏 심리 레이더</h2>
            <p>
              계좌 비율(개미)과 포지션 비율(자금) · 테이커 공격 방향 · OI 변화를 합쳐 시장 심리를 한 줄로 읽습니다.
              {rows.some((r) => r.estimated) && ' 브라우저에서는 펀딩·체결 기반 추정치(추정)로 표시합니다.'}
            </p>
          </div>
          <div className="okx-hero-metric">
            <b className={netScore >= 0 ? 'up' : 'down'}>
              {netScore > 0 ? '+' : ''}
              {netScore}
            </b>
            <span>NET BIAS</span>
          </div>
        </div>
        <div className="okx-stat-row" style={{ marginTop: 12 }}>
          <div className="okx-stat">
            <span>롱 우위</span>
            <b className="up">{longCount}</b>
          </div>
          <div className="okx-stat">
            <span>숏 우위</span>
            <b className="down">{shortCount}</b>
          </div>
          <div className="okx-stat">
            <span>{estimatedCount === rows.length && rows.length > 0 ? '추정 종목' : '개미·고래 엇갈림'}</span>
            <b style={{ color: 'var(--amber)' }}>{estimatedCount === rows.length && rows.length > 0 ? estimatedCount : splitCount}</b>
          </div>
        </div>
        <div className="okx-toolbar" style={{ marginTop: 12 }}>
          <div className="okx-seg" role="tablist" aria-label="심리 필터">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                role="tab"
                aria-selected={filter === f.key}
                className={filter === f.key ? 'on' : ''}
                onClick={() => setFilter(f.key)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="okx-seg" role="tablist" aria-label="정렬">
            {SORTS.map((s) => (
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
            <RefreshIcon size={13} /> {loading ? '갱신 중' : '갱신'}
          </button>
        </div>
      </section>

      {error && <div className="okx-alert">⚠️ {error}</div>}

      <div className="okx-list">
        {view.map((row) => (
          <RadarCard key={row.symbol} row={row} />
        ))}
        {view.length === 0 && (
          <div className="okx-empty">
            {loading ? '거래대금 상위 종목의 롱숏 통계를 모으는 중…' : '조건에 맞는 종목이 없습니다. 필터를 바꿔 보세요.'}
          </div>
        )}
      </div>

      <div className="feed-note">
        OKX v5 rubik 통계(롱숏 계좌·포지션 비율, 테이커 대금, OI 추이)와 펀딩비를 조합한 참고 지표입니다. 투자 권유가
        아닙니다.
        {at > 0 && ` · ${new Date(at).toLocaleTimeString('ko-KR', { hour12: false, timeZone: 'Asia/Seoul' })} 갱신`}
      </div>
    </div>
  );
}
