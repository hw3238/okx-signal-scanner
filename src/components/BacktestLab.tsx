import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ScanState } from '../hooks/useScanner';
import { fetchCandlesBar, type OkxBar } from '../api/okx';
import { STRATEGIES, type TF } from '../engine/types';
import { LAB_MAX_BARS, runLab, type LabOutcome } from '../engine/backtestLab';
import { fmtPrice } from '../lib/format';
import { RefreshIcon } from './Icons';

interface Props {
  state: ScanState;
}

const QUICK_SYMBOLS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB'];

const STOP_CHIPS = [2, 3.5, 5];
const R_CHIPS = [1.5, 2, 2.5, 3];

/** 손절폭 기본값 — 앱의 실전 손절폭(1H 3.5% · 4H 4.5%)과 같게 둔다. */
const defaultStop = (tf: TF) => (tf === '1H' ? 3.5 : 4.5);

function normalizeSymbol(raw: string): string {
  const text = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!text) return '';
  return text.endsWith('USDT') ? text : `${text}USDT`;
}

/** 누적 R 곡선 — 백테스트 결과를 한 장에 */
function LabCurve({ points }: { points: LabOutcome['curve'] }) {
  const W = 320;
  const H = 118;
  const PAD = { l: 6, r: 6, t: 10, b: 12 };
  if (points.length < 2) {
    return <div className="okx-empty" style={{ padding: '18px 0' }}>청산된 가상 체결이 2건 이상이어야 곡선이 그려집니다.</div>;
  }
  const values = points.map((p) => p.cumR);
  let hi = Math.max(0.5, ...values);
  let lo = Math.min(-0.5, ...values);
  if (hi - lo < 1e-9) {
    hi = 1;
    lo = -1;
  }
  const plotW = W - PAD.l - PAD.r;
  const plotH = H - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (i / (points.length - 1)) * plotW;
  const y = (v: number) => PAD.t + ((hi - v) / (hi - lo)) * plotH;
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(p.cumR).toFixed(1)}`).join(' ');
  const zeroY = y(0);
  const last = values[values.length - 1];
  const stroke = last >= 0 ? 'var(--up)' : 'var(--down)';
  return (
    <svg className="okx-spark lab-curve" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="누적 R 수익곡선">
      <line x1={PAD.l} x2={W - PAD.r} y1={zeroY} y2={zeroY} stroke="rgba(255,255,255,0.14)" strokeDasharray="3 3" />
      <path
        d={`${line} L${x(points.length - 1).toFixed(1)} ${zeroY.toFixed(1)} L${x(0).toFixed(1)} ${zeroY.toFixed(1)} Z`}
        fill={last >= 0 ? 'rgba(60,230,139,0.12)' : 'rgba(255,77,106,0.12)'}
        stroke="none"
      />
      <path d={line} fill="none" stroke={stroke} strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(points.length - 1)} cy={y(last)} r={2.6} fill={stroke} />
    </svg>
  );
}

export function BacktestLab({ state }: Props) {
  const [symbol, setSymbol] = useState('BTCUSDT');
  const [symbolInput, setSymbolInput] = useState('BTC');
  const [tf, setTf] = useState<TF>('1H');
  const [strategy, setStrategy] = useState<string>('all');
  const [stopPct, setStopPct] = useState(() => defaultStop('1H'));
  const [targetR, setTargetR] = useState(2);
  const [result, setResult] = useState<LabOutcome | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (target: string, timeframe: TF, pick: string, stop: number, rr: number) => {
      const sym = normalizeSymbol(target);
      if (!sym) {
        setError('종목을 입력해 주세요.');
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const candles = await fetchCandlesBar(sym, timeframe as OkxBar, LAB_MAX_BARS, { closedOnly: true });
        if (candles.length < 80) {
          setError(`${sym} 캔들이 부족합니다(${candles.length}봉) — 다른 종목·타임프레임을 골라 보세요.`);
          setResult(null);
          return;
        }
        const ids = pick === 'all' ? STRATEGIES.map((s) => s.id) : [pick];
        setResult(runLab(candles, timeframe, { strategyIds: ids, stopPct: stop, targetR: rr }, sym));
      } catch (e) {
        setError(e instanceof Error ? e.message : '백테스트 데이터를 불러오지 못했습니다');
        setResult(null);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // 첫 진입 — 기본값(BTC · 1H · 전체 · 3.5% · 2R)으로 한 번 돌린다.
  useEffect(() => {
    void run('BTCUSDT', '1H', 'all', defaultStop('1H'), 2);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeTf = (next: TF) => {
    setTf(next);
    setStopPct(defaultStop(next));
  };

  const pickSymbol = (base: string) => {
    const sym = normalizeSymbol(base);
    setSymbol(sym);
    setSymbolInput(sym.replace(/USDT$/, ''));
    void run(sym, tf, strategy, stopPct, targetR);
  };

  const stats = result?.stats;
  const recent = useMemo(() => (result ? [...result.trades].reverse().slice(0, 8) : []), [result]);
  const period = useMemo(() => {
    if (!result || !result.from) return '';
    const fmt = (t: number) => new Date(t).toLocaleDateString('ko-KR', { month: '2-digit', day: '2-digit' });
    return `${fmt(result.from)} ~ ${fmt(result.to)} · ${result.bars}봉`;
  }, [result]);

  const strategyName = strategy === 'all' ? '전체 7기법' : (STRATEGIES.find((s) => s.id === strategy)?.short ?? '');
  const quick = state.tickers.length
    ? QUICK_SYMBOLS.filter((b) => state.tickers.some((t) => t.symbol === `${b}USDT`))
    : QUICK_SYMBOLS;

  return (
    <div className="okx-page" data-okx-backtest>
      <section className="okx-hero">
        <div className="okx-hero-top">
          <div>
            <span className="okx-eyebrow">OKX INTELLIGENCE · BACKTEST LAB</span>
            <h2>나만의 전략 백테스트 랩</h2>
            <p>
              OKX 실제 과거 {LAB_MAX_BARS}봉으로 7대 매매기법을 직접 돌려 봅니다. 손절폭과 목표 R만 바꿔도 승률·기대값·최대
              낙폭이 어떻게 달라지는지 바로 확인하세요.
            </p>
          </div>
          <div className="okx-hero-metric">
            <b className={stats ? (stats.totalR >= 0 ? 'up' : 'down') : ''}>
              {stats ? `${stats.totalR >= 0 ? '+' : ''}${stats.totalR.toFixed(2)}R` : '—'}
            </b>
            <span>누적 R</span>
          </div>
        </div>
      </section>

      <section className="okx-panel lab-controls">
        <div className="lab-field">
          <label htmlFor="lab-symbol">종목</label>
          <div className="lab-symbol-row">
            <input
              id="lab-symbol"
              type="text"
              value={symbolInput}
              data-lab-symbol
              placeholder="예: BTC, ETH, 0G"
              onChange={(e) => setSymbolInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') pickSymbol(symbolInput);
              }}
            />
            <button type="button" className="lab-apply" onClick={() => pickSymbol(symbolInput)}>
              적용
            </button>
          </div>
          <div className="lab-chips">
            {quick.map((base) => (
              <button
                key={base}
                type="button"
                className={`lab-chip ${symbol === `${base}USDT` ? 'on' : ''}`}
                data-lab-quick={base}
                onClick={() => pickSymbol(base)}
              >
                {base}
              </button>
            ))}
          </div>
        </div>

        <div className="lab-field">
          <label>타임프레임</label>
          <div className="okx-seg" role="tablist" aria-label="타임프레임">
            {(['1H', '4H'] as TF[]).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tf === t}
                className={tf === t ? 'on' : ''}
                data-lab-tf={t}
                onClick={() => changeTf(t)}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        <div className="lab-field">
          <label>매매기법</label>
          <div className="lab-chips">
            <button
              type="button"
              className={`lab-chip ${strategy === 'all' ? 'on' : ''}`}
              data-lab-strategy="all"
              onClick={() => setStrategy('all')}
            >
              전체
            </button>
            {STRATEGIES.map((s) => (
              <button
                key={s.id}
                type="button"
                title={s.name}
                className={`lab-chip ${strategy === s.id ? 'on' : ''}`}
                data-lab-strategy={s.id}
                onClick={() => setStrategy(s.id)}
              >
                {s.short}
              </button>
            ))}
          </div>
        </div>

        <div className="lab-field lab-two">
          <div>
            <label htmlFor="lab-stop">손절폭(%)</label>
            <div className="lab-number">
              <input
                id="lab-stop"
                type="number"
                min={0.5}
                max={20}
                step={0.5}
                value={stopPct}
                data-lab-stop
                onChange={(e) => setStopPct(Math.max(0.5, Math.min(20, Number(e.target.value) || 0.5)))}
              />
              <span>%</span>
            </div>
            <div className="lab-chips">
              {STOP_CHIPS.map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`lab-chip ${Math.abs(stopPct - v) < 1e-9 ? 'on' : ''}`}
                  onClick={() => setStopPct(v)}
                >
                  {v}%
                </button>
              ))}
            </div>
          </div>
          <div>
            <label htmlFor="lab-r">목표 R</label>
            <div className="lab-number">
              <input
                id="lab-r"
                type="number"
                min={0.5}
                max={10}
                step={0.5}
                value={targetR}
                data-lab-r
                onChange={(e) => setTargetR(Math.max(0.5, Math.min(10, Number(e.target.value) || 0.5)))}
              />
              <span>R</span>
            </div>
            <div className="lab-chips">
              {R_CHIPS.map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`lab-chip ${Math.abs(targetR - v) < 1e-9 ? 'on' : ''}`}
                  onClick={() => setTargetR(v)}
                >
                  {v}R
                </button>
              ))}
            </div>
          </div>
        </div>

        <button
          type="button"
          className="lab-run"
          data-lab-run
          disabled={loading}
          onClick={() => void run(symbol, tf, strategy, stopPct, targetR)}
        >
          <RefreshIcon size={14} /> {loading ? '시뮬레이션 중…' : '즉시 시뮬레이션 실행'}
        </button>
        <div className="lab-meta">
          {result ? `${result.instrument} · ${result.tf} · ${strategyName} · 손절 ${result.stopPct}% · 목표 ${result.targetR}R · ${period}` : '설정을 확인하고 실행을 누르세요.'}
        </div>
      </section>

      {error && <div className="okx-alert">⚠️ {error}</div>}

      {stats && result && (
        <>
          <section className="okx-panel">
            <div className="okx-panel-head">
              <b>결과 요약</b>
              <span className="muted">수수료 왕복 {result.feePct}% 반영</span>
            </div>
            <div className="lab-stats">
              <div className="okx-stat">
                <span>총 거래</span>
                <b>
                  {stats.n}
                  {stats.opens > 0 && <em className="muted"> +{stats.opens}진행</em>}
                </b>
              </div>
              <div className="okx-stat">
                <span>승률</span>
                <b className={stats.winRate >= 50 ? 'up' : 'down'}>{stats.winRate.toFixed(1)}%</b>
              </div>
              <div className="okx-stat">
                <span>기대값</span>
                <b className={stats.expectancy >= 0 ? 'up' : 'down'}>
                  {stats.expectancy >= 0 ? '+' : ''}
                  {stats.expectancy.toFixed(2)}R
                </b>
              </div>
              <div className="okx-stat">
                <span>누적 R</span>
                <b className={stats.totalR >= 0 ? 'up' : 'down'}>
                  {stats.totalR >= 0 ? '+' : ''}
                  {stats.totalR.toFixed(2)}R
                </b>
              </div>
              <div className="okx-stat">
                <span>최대 낙폭</span>
                <b className="down">-{stats.mdd.toFixed(2)}R</b>
              </div>
              <div className="okx-stat">
                <span>손익비</span>
                <b>
                  {stats.avgLossR > 0 ? (stats.avgWinR / stats.avgLossR).toFixed(2) : '—'}
                  <em className="muted"> PF {Number.isFinite(stats.profitFactor) ? stats.profitFactor.toFixed(2) : '∞'}</em>
                </b>
              </div>
            </div>
          </section>

          <section className="okx-panel">
            <div className="okx-panel-head">
              <b>누적 R 수익곡선</b>
              <span className={`${stats.totalR >= 0 ? 'up' : 'down'}`}>
                {stats.totalR >= 0 ? '+' : ''}
                {stats.totalR.toFixed(2)}R
              </span>
            </div>
            <LabCurve points={result.curve} />
          </section>

          <section className="okx-panel">
            <div className="okx-panel-head">
              <b>최근 가상 체결</b>
              <span className="muted">최근 {recent.length}건</span>
            </div>
            <div className="lab-trades">
              {recent.map((t, i) => (
                <div className="lab-trade" key={`${t.at}-${i}`} data-lab-trade>
                  <span className="lab-trade-when">
                    {new Date(t.at).toLocaleDateString('ko-KR', { month: '2-digit', day: '2-digit' })}
                  </span>
                  <span className="lab-trade-strategy">{t.strategy}</span>
                  <span className={`lab-trade-side ${t.side}`}>{t.side === 'long' ? '롱' : '숏'}</span>
                  <span className="lab-trade-px">
                    {fmtPrice(t.entry)} → {t.exit != null ? fmtPrice(t.exit) : '진행'}
                  </span>
                  <span className={`lab-trade-r ${t.r >= 0 ? 'up' : 'down'}`}>
                    {t.result === 'open' ? '진행' : `${t.r >= 0 ? '+' : ''}${t.r.toFixed(2)}R`}
                  </span>
                </div>
              ))}
              {recent.length === 0 && <div className="okx-empty">이 조건에서 잡힌 체결이 없습니다.</div>}
            </div>
          </section>
        </>
      )}

      <div className="feed-note">
        OKX 실제 캔들 {LAB_MAX_BARS}봉(마감봉)을 쓰고, 진입가는 기법 탐지가가 기준입니다. 같은 봉에서 손절·목표가 모두
        닿으면 손절로 계산합니다. 과거 결과는 미래 수익을 보장하지 않습니다.
      </div>
    </div>
  );
}
