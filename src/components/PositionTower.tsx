import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ScanState } from '../hooks/useScanner';
import { useOkxPositions, type TowerPosition } from '../hooks/useOkxPositions';
import { okxClosePosition, okxMoveStopToBreakeven, okxPartialTp } from '../lib/native';
import { fmtPrice } from '../lib/format';
import { CoinLogo } from './CoinLogo';
import { RefreshIcon } from './Icons';

interface Props {
  state: ScanState;
  /** API 키 연결(자동매매 화면)으로 이동 */
  onConnectAccount?: () => void;
}

interface Toast {
  tone: 'ok' | 'warn';
  text: string;
}

/** 미리보기용 기준 가격 — 실제 티커가 있으면 그 가격을 쓴다. */
function seedPrice(state: ScanState, symbol: string, fallback: number): number {
  return state.tickers.find((t) => t.symbol === symbol)?.last ?? fallback;
}

function usd(value: number, signed = false): string {
  const sign = signed && value > 0 ? '+' : '';
  const abs = Math.abs(value);
  const text = abs >= 1000 ? abs.toLocaleString('en-US', { maximumFractionDigits: 0 }) : abs.toFixed(2);
  return `${value < 0 ? '-' : sign}$${text}`;
}

export function PositionTower({ state, onConnectAccount }: Props) {
  const { positions, loading, error, at, reload, connected } = useOkxPositions(true, 8);
  /** 계좌가 연결되지 않았으면 미리보기 — UI·조작감을 바로 확인할 수 있게. */
  const [preview, setPreview] = useState(!connected);
  const [sim, setSim] = useState<TowerPosition[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  /** 스캔 상태가 갱신돼도 가격 흔들기 타이머가 재시작하지 않도록 ref로 읽는다. */
  const stateRef = useRef(state);
  stateRef.current = state;

  /** 시뮬레이션 포지션 시드 — 화면을 열 때 한 번 만들고, 가격만 흔든다. */
  useEffect(() => {
    if (!preview) return;
    const btc = seedPrice(state, 'BTCUSDT', 96000);
    const eth = seedPrice(state, 'ETHUSDT', 3200);
    const sol = seedPrice(state, 'SOLUSDT', 190);
    const mk = (base: string, price: number, holdSide: 'long' | 'short', size: number, leverage: number, driftPct: number): TowerPosition => {
      const entry = price * (1 - (holdSide === 'long' ? driftPct : -driftPct) / 100);
      const mark = price;
      const margin = (entry * size) / leverage;
      const pnl = holdSide === 'long' ? (mark - entry) * size : (entry - mark) * size;
      return {
        key: `${base}USDT|${holdSide}`,
        symbol: `${base}USDT`,
        base,
        holdSide,
        size,
        entry,
        mark,
        liq: holdSide === 'long' ? entry * (1 - 0.95 / leverage) : entry * (1 + 0.95 / leverage),
        leverage,
        margin,
        unrealizedPnl: pnl,
        roePct: margin > 0 ? (pnl / margin) * 100 : 0,
        sl: 0,
        tp: 0,
        openedAt: Date.now() - 1000 * 60 * 47,
      };
    };
    setSim([
      mk('BTC', btc, 'long', 0.052, 10, 1.4),
      mk('ETH', eth, 'short', 1.9, 15, 0.9),
      mk('SOL', sol, 'long', 38, 20, 2.2),
    ]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview]);

  /** 미리보기 가격 흔들기 — 실제 주문이 아니라는 것이 화면에 항상 표시된다. */
  useEffect(() => {
    if (!preview) return;
    timer.current = setInterval(() => {
      setSim((prev) =>
        prev.map((p) => {
          const base = seedPrice(stateRef.current, p.symbol, p.mark);
          const drift = (Math.random() - 0.5) * 0.004;
          const mark = base * (1 + drift);
          const pnl = p.holdSide === 'long' ? (mark - p.entry) * p.size : (p.entry - mark) * p.size;
          return {
            ...p,
            mark,
            unrealizedPnl: pnl,
            roePct: p.margin > 0 ? (pnl / p.margin) * 100 : 0,
          };
        }),
      );
    }, 2500);
    return () => {
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
    };
  }, [preview]);

  const list = preview ? sim : positions;

  const totals = useMemo(() => {
    const pnl = list.reduce((sum, p) => sum + p.unrealizedPnl, 0);
    const margin = list.reduce((sum, p) => sum + p.margin, 0);
    const notional = list.reduce((sum, p) => sum + p.entry * p.size, 0);
    return { pnl, margin, notional, roe: margin > 0 ? (pnl / margin) * 100 : 0, count: list.length };
  }, [list]);

  const flash = useCallback((tone: Toast['tone'], text: string) => {
    setToast({ tone, text });
    setTimeout(() => setToast(null), 6000);
  }, []);

  const doPartial = async (p: TowerPosition) => {
    if (preview) {
      setSim((prev) =>
        prev.map((x) =>
          x.key === p.key
            ? (() => {
                const size = x.size / 2;
                const margin = x.margin / 2;
                const pnl = x.holdSide === 'long' ? (x.mark - x.entry) * size : (x.entry - x.mark) * size;
                return { ...x, size, margin, unrealizedPnl: pnl, roePct: margin > 0 ? (pnl / margin) * 100 : 0 };
              })()
            : x,
        ),
      );
      flash('ok', `[미리보기] ${p.base} 50% 반익절 — 실제 주문은 나가지 않았습니다.`);
      return;
    }
    setBusy(p.key);
    const res = await okxPartialTp({ symbol: p.symbol, holdSide: p.holdSide, percent: 50 });
    setBusy(null);
    if (res.ok) {
      flash('ok', `${p.base} 50% 반익절 완료 — 남은 수량 ${Number(res.remaining ?? 0).toFixed(4)} · 주문 ${res.orderId ?? ''}`);
      void reload();
    } else {
      flash('warn', `반익절 실패 — ${res.error ?? '알 수 없는 오류'}`);
    }
  };

  const doBreakeven = async (p: TowerPosition) => {
    if (preview) {
      setSim((prev) => prev.map((x) => (x.key === p.key ? { ...x, sl: x.entry } : x)));
      flash('ok', `[미리보기] ${p.base} 본절 SL — 실제 주문은 나가지 않았습니다.`);
      return;
    }
    setBusy(`be:${p.key}`);
    const res = await okxMoveStopToBreakeven({ symbol: p.symbol, holdSide: p.holdSide, entry: p.entry });
    setBusy(null);
    if (res.ok) {
      flash('ok', `${p.base} 본절 SL ${res.via === 'already' ? '이미 본절 이상' : '설정 완료'} — 트리거 ${res.trigger ?? ''}`);
      void reload();
    } else {
      flash('warn', `본절 SL 실패 — ${res.error ?? '알 수 없는 오류'}`);
    }
  };

  const doClose = async (p: TowerPosition) => {
    if (!preview) {
      const ok = window.confirm(
        `${p.base} ${p.holdSide === 'long' ? '롱' : '숏'} ${p.size} 를 시장가로 전량 청산할까요?\n실제 주문이 나갑니다.`,
      );
      if (!ok) return;
    }
    if (preview) {
      setSim((prev) => prev.filter((x) => x.key !== p.key));
      flash('ok', `[미리보기] ${p.base} 전량 청산 — 실제 주문은 나가지 않았습니다.`);
      return;
    }
    setBusy(`close:${p.key}`);
    const res = await okxClosePosition({ symbol: p.symbol, holdSide: p.holdSide, size: String(p.size) });
    setBusy(null);
    if (res.ok) {
      flash('ok', `${p.base} 시장가 청산 완료 — 주문 ${res.orderId ?? ''}`);
      void reload();
    } else {
      flash('warn', `청산 실패 — ${res.error ?? '알 수 없는 오류'}`);
    }
  };

  const bar = (p: TowerPosition) => {
    const lo = Math.min(p.liq || p.entry * 0.8, p.entry, p.mark);
    const hi = Math.max(p.tp || p.entry * 1.35, p.entry, p.mark);
    const span = hi - lo || 1;
    const pct = (v: number) => Math.max(0, Math.min(100, ((v - lo) / span) * 100));
    const distLiq = Math.abs(p.mark - p.liq) > 0 && p.mark > 0 ? (Math.abs(p.mark - p.liq) / p.mark) * 100 : 0;
    return { pct, distLiq };
  };

  return (
    <div className="okx-page" data-okx-positions>
      <section className="okx-hero">
        <div className="okx-hero-top">
          <div>
            <span className="okx-eyebrow">OKX INTELLIGENCE · POSITION TOWER</span>
            <h2>실시간 포지션 관제탑</h2>
            <p>
              보유 중인 OKX 포지션의 미실현 손익·ROE·청산 거리·SL/TP 상태를 한 화면에 모았습니다. 원탭 반익절 ·
              본절 SL · 시장가 청산까지 여기서 끝냅니다.
            </p>
          </div>
          <div className="okx-hero-metric">
            <b className={totals.pnl >= 0 ? 'up' : 'down'}>{usd(totals.pnl, true)}</b>
            <span>
              {totals.pnl >= 0 ? '+' : ''}
              {totals.roe.toFixed(2)}% · {totals.count}건
            </span>
          </div>
        </div>

        <div className="okx-stat-row" style={{ marginTop: 12 }}>
          <div className="okx-stat">
            <span>총 미실현</span>
            <b className={totals.pnl >= 0 ? 'up' : 'down'}>{usd(totals.pnl, true)}</b>
          </div>
          <div className="okx-stat">
            <span>투입 증거금</span>
            <b>{usd(totals.margin)}</b>
          </div>
          <div className="okx-stat">
            <span>명목 규모</span>
            <b>{usd(totals.notional)}</b>
          </div>
        </div>

        <div className="pos-toolbar">
          <button
            type="button"
            className={`pos-preview-toggle ${preview ? 'on' : ''}`}
            data-position-preview-toggle
            onClick={() => setPreview((v) => !v)}
          >
            <i aria-hidden /> {preview ? '시뮬레이션 프리뷰 ON' : '시뮬레이션 프리뷰'}
          </button>
          {connected && !preview && (
            <button type="button" className="okx-refresh" onClick={() => void reload()} disabled={loading}>
              <RefreshIcon size={13} /> {loading ? '갱신 중' : at ? '실시간 8초' : '조회'}
            </button>
          )}
          {!connected && (
            <span className="pos-native-note">메뉴 → OKX 자동매매에서 API 키를 연결하면 실제 포지션이 보입니다</span>
          )}
        </div>
      </section>

      {preview && (
        <div className="okx-alert preview" data-position-preview-banner>
          ⚠️ 시뮬레이션 프리뷰 — 화면·버튼 동작만 확인하는 모드입니다. 실제 주문은 나가지 않습니다.
        </div>
      )}

      {!preview && error && (
        <div className="okx-alert" data-position-error>
          ⚠️ {error}
          {onConnectAccount && (
            <button type="button" className="okx-cta" style={{ marginLeft: 8 }} onClick={onConnectAccount}>
              API 키 연결
            </button>
          )}
        </div>
      )}

      {!preview && !error && list.length === 0 && !loading && (
        <div className="okx-empty">보유 중인 OKX 포지션이 없습니다.</div>
      )}

      <div className="pos-list">
        {list.map((p) => {
          const g = bar(p);
          const up = p.holdSide === 'long';
          return (
            <article className="okx-panel pos-card" key={p.key} data-position-card={p.symbol} data-position-side={p.holdSide}>
              <div className="pos-head">
                <CoinLogo base={p.base} asset="crypto" size={30} side={up ? 'long' : 'short'} />
                <div className="pos-title">
                  <b>
                    {p.base} / USDT
                    <span className={`okx-tag ${up ? 'long' : 'short'}`} style={{ marginLeft: 6 }}>
                      {up ? '롱' : '숏'}
                    </span>
                    {p.leverage > 0 && (
                      <span className="okx-tag lime" style={{ marginLeft: 4 }}>
                        {Math.round(p.leverage)}x
                      </span>
                    )}
                  </b>
                  <small>
                    수량 {p.size.toFixed(4)} · 증거금 {usd(p.margin)} · {p.sl > 0 ? `SL ${fmtPrice(p.sl)}` : 'SL 없음'}
                  </small>
                </div>
                <div className="pos-pnl">
                  <b className={p.unrealizedPnl >= 0 ? 'up' : 'down'}>{usd(p.unrealizedPnl, true)}</b>
                  <span className={p.roePct >= 0 ? 'up' : 'down'}>
                    {p.roePct > 0 ? '+' : ''}
                    {p.roePct.toFixed(2)}%
                  </span>
                </div>
              </div>

              <div className="pos-meter" aria-hidden>
                <div className="pos-meter-track">
                  <i className="pos-meter-liq" style={{ left: `${g.pct(p.liq)}%` }} />
                  <i className="pos-meter-entry" style={{ left: `${g.pct(p.entry)}%` }} />
                  <i className={`pos-meter-mark ${up ? 'long' : 'short'}`} style={{ left: `${g.pct(p.mark)}%` }} />
                  {p.tp > 0 && <i className="pos-meter-tp" style={{ left: `${g.pct(p.tp)}%` }} />}
                </div>
                <div className="pos-meter-labels">
                  <span>청산 {fmtPrice(p.liq)}</span>
                  <span>진입 {fmtPrice(p.entry)}</span>
                  <span>마크 {fmtPrice(p.mark)}</span>
                  <span>{p.tp > 0 ? `TP ${fmtPrice(p.tp)}` : 'TP 없음'}</span>
                </div>
              </div>

              <div className="pos-foot">
                <span className="pos-dist">
                  청산까지 <b>{g.distLiq.toFixed(2)}%</b>
                </span>
                <div className="pos-actions">
                  <button
                    type="button"
                    className="pos-btn partial"
                    data-position-action="partial"
                    disabled={busy === p.key}
                    onClick={() => void doPartial(p)}
                  >
                    {busy === p.key ? '주문 중…' : '50% 반익절'}
                  </button>
                  <button
                    type="button"
                    className="pos-btn breakeven"
                    data-position-action="breakeven"
                    disabled={busy === `be:${p.key}`}
                    onClick={() => void doBreakeven(p)}
                  >
                    {busy === `be:${p.key}` ? '이동 중…' : '본절 SL'}
                  </button>
                  <button
                    type="button"
                    className="pos-btn close"
                    data-position-action="close"
                    disabled={busy === `close:${p.key}`}
                    onClick={() => void doClose(p)}
                  >
                    {busy === `close:${p.key}` ? '청산 중…' : '시장가 청산'}
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {toast && (
        <div className={`pos-toast ${toast.tone}`} data-position-toast>
          {toast.text}
        </div>
      )}

      <div className="feed-note">
        포지션·SL/TP 는 OKX 계정 API 에서 8초마다 읽습니다(앱은 네이티브 서명 · 브라우저는 Web Crypto 서명).
        반익절·본절·청산 주문은 앱과 키가 연결된 브라우저에서 실행되며, 시뮬레이션 프리뷰에서는 실제 주문이
        나가지 않습니다.
        {at > 0 && !preview && ` · ${new Date(at).toLocaleTimeString('ko-KR', { hour12: false, timeZone: 'Asia/Seoul' })} 갱신`}
        {preview && ' · 미리보기 가격은 실제 시세를 기준으로 흔든 값입니다.'}
      </div>
    </div>
  );
}
