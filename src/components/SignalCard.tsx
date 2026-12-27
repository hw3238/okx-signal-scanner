import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { Contract, Signal } from '../engine/types';
import { assetClass, assetLabel } from '../lib/asset';
import { copyToClipboard } from '../lib/clipboard';
import { binanceTradeUrl, bitgetFuturesUrl, okxSwapUrl } from '../lib/coinLogo';
import { openExternalUrl } from '../lib/native';
import { EXCHANGES, type Exchange } from '../lib/exchange';
import { fmtPct, fmtPrice, fmtRR, fmtSendTime, sideFullLabel, stateLabel, tfLabel } from '../lib/format';
import { fmtUsdAmount, recommendLeverage } from '../lib/profile';
import { ARMED_BADGE } from '../lib/scannerView';
import { COST_R_ASSUMPTION, costROf } from '../lib/entryGuard';
import { corrWarningTitle, type CorrWarning } from '../lib/correlation';
import { ACCOUNT_UNLINKED_HINT, fmtUsdtBalance, type AccountBase } from '../lib/account';
import {
  copyPriceText,
  copyQtyText,
  fmtUsd,
  formatQty,
  planOrderForSignal,
  resolveRiskPct,
} from '../lib/orderCockpit';
import { MiniCandles } from './MiniCandles';
import { CoinLogo } from './CoinLogo';
import { ArrowUpRightIcon, CheckIcon, CopyIcon, StarIcon } from './Icons';

interface Props {
  signal: Signal;
  /** 지금 선택된 거래소 — 바로가기·안내 문구가 거래소에 맞게 바뀐다(v1.6.0) */
  exchange?: Exchange;
  /** 수동 고정 배율 */
  leverage: number;
  /** 'auto' 면 시그널마다 COTA 추천 배율을 쓴다 */
  leverageMode?: 'auto' | 'manual';
  /** 연결된 OKX 계좌의 실시간 잔고 — 주문 수량·손익의 기준(v1.5.5) */
  account?: AccountBase;
  /** 계좌가 없을 때 자동매매 연결 화면 열기 */
  onConnectAccount?: () => void;
  /** 설정에서 지정한 1회 허용 손실률(%). null/미지정이면 성향 기본값 */
  riskPct?: number | null;
  /** 거래소 계약 정보 — 주문 수량을 OKX 주문 단위에 맞춘다 */
  contract?: Contract | null;
  onOpen: (signal: Signal) => void;
  isFavorite: boolean;
  onToggleFavorite: (signal: Signal) => void;
  /** 내가 실제로 진입했다고 표시한 시그널 — 기록 탭에서 내 매매만 따로 집계 */
  isMyTrade?: boolean;
  onToggleMyTrade?: () => void;
  /** 현재 스캔 결과에 없는 즐겨찾기(저장된 스냅샷) */
  stale?: boolean;
  /** ⚡ 원클릭 주문 — 자동매매 규칙으로 바로 주문(모의/실거래) */
  onQuickOrder?: (signal: Signal) => void;
  quickOrderMode?: 'demo' | 'live';
  /** 주문 요청이 진행 중인 시그널 */
  quickOrderBusy?: boolean;
  /** 🤖 자동매매가 지금 감시 중인 시그널 — 스캐너 필터와 무관하게 항상 보인다(v1.6.4) */
  autoArmed?: boolean;
  /** 스캔 유니버스 밖이라 감시 목록・실시간 시세로 복원한 카드 */
  armedRestored?: boolean;
  /** v1.2.1 낡은 데이터 가드 — 5분 임계값을 넘은 데이터면 카드를 강조한다 */
  dataAge?: { level: 'stale' | 'danger'; ageMin: number } | null;
  /** 카드 상단 보조 배지(예: 🐶 밈 · 24h $46M · +12.4%) — 알트 화면에서만 쓴다 */
  badges?: string[];
  /** 🔗 상관 노출 경고 — 같은 방향 종목 쌍 |r| ≥ 0.70. 표시 전용(주문·차단과 무관) */
  correlation?: CorrWarning[];
  /** ⚖️ OKX 롱/숏 편향 — 개미 계좌 비율 기준(고래 자금과 엇갈리면 경고) */
  bias?: {
    longPct: number;
    bias: 'long' | 'short' | 'balanced';
    divergence: boolean;
    note: string;
    estimated?: boolean;
  } | null;
}

export function SignalCard({
  signal,
  exchange = 'okx',
  leverage,
  leverageMode = 'manual',
  account,
  onConnectAccount,
  riskPct = null,
  contract = null,
  onOpen,
  isFavorite,
  onToggleFavorite,
  isMyTrade = false,
  onToggleMyTrade,
  stale = false,
  onQuickOrder,
  quickOrderMode = 'demo',
  quickOrderBusy = false,
  autoArmed = false,
  armedRestored = false,
  dataAge = null,
  badges = [],
  correlation = [],
  bias = null,
}: Props) {
  const { entry, target, stop, eq, price } = signal;
  const dir = signal.side === 'long' ? 1 : -1;
  const changePct = ((price - entry) / (entry || 1)) * 100 * dir;
  const auto = leverageMode === 'auto';
  // v1.5.7 — 실시간 잔고 구간 + 손절 폭 + 거래소 종목 최대 배율만으로 계산한 유동 추천(매매 스타일 없음)
  const rec = auto ? recommendLeverage(signal, account?.equity ?? null, contract?.maxLever ?? null) : null;
  const lev = auto && rec ? rec.leverage : leverage;
  const roi = changePct * lev;
  /** 계좌 잔고 기준 실시간 평가손익 — 현재가가 진입가에서 얼마나 움직였는지 × 레버리지 */
  const seed = account?.seed ?? 0;
  const connected = !!account?.connected;
  const livePnl = seed > 0 ? (seed * roi) / 100 : null;
  /** 목표가·손절가까지 남은 변동률(현재가 기준, 방향 반영) */
  const toTargetPct = ((target - price) / (price || 1)) * 100 * dir;
  const toStopPct = ((stop - price) / (price || 1)) * 100 * dir;
  const sideClass = signal.side === 'long' ? 'long' : 'short';
  const stateClass = signal.state === 'open' ? 'open' : signal.state === 'win' ? 'win' : 'loss';
  const progress = Math.max(0, Math.min(1, signal.progress));
  const dec = signal.decimals;
  /** v1.2.1 비용/R — 왕복 0.16%(펀딩비 제외) ÷ SL 거리%. 표시 전용 */
  const costR = costROf(signal);

  /** 실전 주문 콕핏 — 연결된 계좌 잔고 · 리스크% 기준 수량·증거금·손익 */
  const appliedRisk = resolveRiskPct(riskPct);
  const plan =
    seed > 0 && appliedRisk != null
      ? planOrderForSignal(signal, {
          seed,
          riskPct: appliedRisk,
          leverage: lev,
          spec: contract ?? undefined,
          available: account?.available ?? null,
        })
      : null;

  const [copied, setCopied] = useState<'entry' | 'qty' | null>(null);
  const copyTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const copyField = async (kind: 'entry' | 'qty', text: string) => {
    if (!text) return;
    const ok = await copyToClipboard(text);
    if (!ok) return;
    setCopied(kind);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(null), 1500);
  };

  const meta = EXCHANGES[exchange];
  /**
   * 거래소 선물 화면을 연다 — OKX은 앱(OKX 안드로이드 앱)으로, 바이낸스는 공식 웹으로.
   * 카드의 공유 모달은 열리지 않는다.
   */
  const openExchange = () => {
    if (exchange === 'okx') void openExternalUrl(okxSwapUrl(signal.symbol));
    else if (exchange === 'bitget') void openExternalUrl(bitgetFuturesUrl(signal.symbol));
    else void openExternalUrl(binanceTradeUrl(signal.symbol));
  };
  const copyProps = (kind: 'entry' | 'qty', text: string, label: string) => ({
    type: 'button' as const,
    className: `copy-btn ${copied === kind ? 'done' : ''}`,
    'aria-label': `${label} 복사`,
    title: `${label} 복사 — OKX 주문 화면에 붙여넣기`,
    onClick: (e: MouseEvent) => {
      e.stopPropagation();
      void copyField(kind, text);
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
    },
  });
  const entryCopy = copyPriceText(entry, dec);
  const qtyCopy = plan?.valid ? copyQtyText(plan.qty, plan.qtyDecimals) : '';
  const minNotionalUsd = Math.round(contract?.minTradeUsdt ?? 5);

  return (
    <article
      className={`signal-card ${sideClass} ${stateClass}${isFavorite ? ' fav' : ''}${stale ? ' stale' : ''}${autoArmed ? ' armed' : ''}${dataAge ? ' data-stale' : ''}`}
      data-signal-card={signal.symbol}
      data-signal-side={signal.side}
      onClick={() => onOpen(signal)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onOpen(signal);
      }}
    >
      <header className="card-head">
        <CoinLogo base={signal.base} asset={signal.asset} side={signal.side} size={40} />
        <div className="sym-title">
          <div className="sym-line">
            <span className="sym">{signal.base}</span>
            <span className="tf">{tfLabel(signal.tf)}</span>
            <span className={`asset ${assetClass(signal.asset)}`}>{assetLabel(signal.asset)}</span>
          </div>
          <div className="sym-sub">
            {signal.symbol} · {signal.strategyShort}
          </div>
        </div>
        <div className="badge-col">
          <span className={`badge ${sideClass}`}>{sideFullLabel(signal.side)}</span>
          <span className={`badge state ${stateClass}`}>{stateLabel(signal.state)}</span>
          {auto && <span className="badge rec">COTA 추천 {lev}x</span>}
          {autoArmed && <span className="badge armed">🤖 감시</span>}
        </div>
        <button
          type="button"
          className={`fav-btn ${isFavorite ? 'on' : ''}`}
          aria-pressed={isFavorite}
          aria-label={isFavorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}
          title={isFavorite ? '즐겨찾기 해제' : '즐겨찾기에 추가'}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(signal);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
          }}
        >
          <StarIcon size={17} filled={isFavorite} />
        </button>
      </header>

      {badges.length > 0 && (
        <div className="card-tags" data-card-tags>
          {badges.map((b) => (
            <span key={b} className="card-tag">
              {b}
            </span>
          ))}
        </div>
      )}

      {correlation.length > 0 && (
        <div
          className="corr-row"
          data-corr-row
          data-corr-level={correlation.some((w) => w.level === 'strong') ? 'strong' : 'caution'}
        >
          {correlation.map((w) => (
            <span
              key={w.key}
              className={`corr-pill ${w.level}`}
              data-corr-pill
              data-corr-level={w.level}
              data-corr-r={w.absR.toFixed(2)}
              title={corrWarningTitle(w)}
            >
              {w.label}
            </span>
          ))}
        </div>
      )}

      {bias && (
        <div className="okx-bias-row" data-card-bias={bias.bias} title={bias.note}>
          <span className={`okx-bias-chip ${bias.divergence ? 'contra' : bias.bias === 'long' ? 'long' : bias.bias === 'short' ? 'short' : ''}`}>
            ⚖️ {bias.estimated ? '심리' : '계좌'} 롱 {bias.longPct}%
            {bias.divergence ? ' · 고래와 엇갈림' : bias.bias === 'long' ? ' · 롱 우위' : bias.bias === 'short' ? ' · 숏 우위' : ' · 균형'}
            {bias.estimated ? ' · 추정' : ''}
          </span>
        </div>
      )}

      {autoArmed && (
        <div className="armed-ribbon" data-auto-armed role="note">
          <b>{ARMED_BADGE}</b>
          <span>
            {armedRestored
              ? '스캔 유니버스 밖 — 감시 목록·실시간 시세로 복원했습니다'
              : '손익비·진행중 필터와 무관하게 항상 표시됩니다'}
          </span>
        </div>
      )}

      {dataAge && (
        <div className={`data-stale-ribbon ${dataAge.level}`} data-card-data-age={dataAge.level} role="note">
          <b>{dataAge.level === 'danger' ? '⛔ 오래된 데이터' : '⚠️ 오래된 데이터'}</b>
          <span>
            {dataAge.ageMin}분 전 데이터입니다 · 재스캔 권장
          </span>
        </div>
      )}

      <div className="price-row">
        <div className="price-block">
          <span className="price-cap">현재가</span>
          <div className="price">{fmtPrice(price, dec)}</div>
          <span className={`price-change ${changePct >= 0 ? 'up' : 'down'}`}>
            진입가 대비 {fmtPct(changePct, 2)}
          </span>
        </div>
        <div className="roi">
          <span className="roi-cap">
            {signal.state === 'open' ? '현재 수익률' : '최종 수익률'} (진입가 기준)
          </span>
          <span className={`roi-value ${roi >= 0 ? 'up' : 'down'}`}>{fmtPct(roi)}</span>
          <span className="roi-sub">
            {livePnl != null
              ? `${lev}x 적용 · 평가손익 ${fmtUsdAmount(livePnl)}`
              : `${lev}x 레버리지 적용`}
          </span>
        </div>
      </div>

      <div className="rr-row">
        <span className="rr-pill">
          손익비 <b>{fmtRR(signal.rr, 1)}</b>
        </span>
        <span className="rr-pill muted">
          잔여 <b>{signal.state === 'open' ? signal.remainingRR.toFixed(1) : '0.0'}R</b>
        </span>
        <span className="rr-pill muted">
          {signal.winRateBasis === 'bench' ? '전수 승률' : '최근 승률'} <b>{signal.winRate.toFixed(0)}%</b>
        </span>
        <span className="rr-pill muted">
          {signal.barsSince === 0 ? '방금 감지' : `${signal.barsSince}봉 전`}
        </span>
        {costR && (
          <span
            className={`rr-pill cost-r ${costR.level}`}
            data-cost-r={costR.costR.toFixed(2)}
            data-cost-r-level={costR.level}
            title={costR.title}
          >
            {costR.label}
          </span>
        )}
      </div>

      {costR && costR.level !== 'ok' && (
        <div className={`cost-r-note ${costR.level}`} data-cost-r-note title={costR.title}>
          비용/R {costR.costR.toFixed(2)}R = 왕복 {costR.costPct.toFixed(2)}% ÷ SL {costR.slPct.toFixed(2)}% ·{' '}
          {COST_R_ASSUMPTION}
        </div>
      )}

      <div className="chart-wrap">
        <MiniCandles candles={signal.candles} signal={signal} showLabels />
      </div>

      <div className="levels">
        <div className="lvl">
          <span className="lvl-label">목표가</span>
          <span className="lvl-value target">{fmtPrice(target, dec)}</span>
          <span className="lvl-usd up">{fmtPct(toTargetPct, 2)}</span>
        </div>
        <div className="lvl">
          <span className="lvl-label">진입가</span>
          <span className="lvl-value entry">{fmtPrice(entry, dec)}</span>
          <span className="lvl-usd muted">기준가</span>
        </div>
        <div className="lvl">
          <span className="lvl-label">본전 (EQ)</span>
          <span className="lvl-value eq">{fmtPrice(eq, dec)}</span>
          <span className="lvl-usd muted">절반 익절</span>
        </div>
        <div className="lvl">
          <span className="lvl-label">손절가</span>
          <span className="lvl-value stop">{fmtPrice(stop, dec)}</span>
          <span className="lvl-usd down">{fmtPct(toStopPct, 2)}</span>
        </div>
      </div>

      <div className="progress-row">
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${progress * 100}%` }} />
          <span className="eq-tick" />
          <span className="price-tick" style={{ left: `${progress * 100}%` }} />
        </div>
        <span className="progress-pct">{Math.round(progress * 100)}%</span>
      </div>

      {signal.state === 'open' && !connected && (
        <section className="cockpit unlinked" data-cockpit-unlinked aria-label="계좌 연결 안내">
          <header className="cockpit-head">
            <span className="cockpit-title">🎯 실전 주문</span>
            <span className="cockpit-risk">실계좌 미연결</span>
          </header>
          <p className="cockpit-unlinked-note">{ACCOUNT_UNLINKED_HINT}</p>
          {onConnectAccount && (
            <button
              type="button"
              className="cockpit-connect"
              onClick={(e) => {
                e.stopPropagation();
                onConnectAccount();
              }}
            >
              OKX 계좌 연결하기
            </button>
          )}
        </section>
      )}

      {connected && plan?.valid && signal.state === 'open' && (
        <section className="cockpit" aria-label="계좌 잔고를 지키는 실전 주문">
          <header className="cockpit-head">
            <span className="cockpit-title">🎯 실전 주문</span>
            <span className="cockpit-risk" data-cockpit-risk>
              계좌 {fmtUsdtBalance(account?.equity)}의 {plan.riskPct}% · {lev}x
            </span>
          </header>
          <div className="cockpit-grid">
            <div className="cockpit-cell">
              <span>주문 수량</span>
              <b>
                {formatQty(plan.qty, plan.qtyDecimals)} <i className="unit">{signal.base}</i>
              </b>
            </div>
            <div className="cockpit-cell">
              <span>필요 증거금</span>
              <b>{fmtUsd(plan.margin)}</b>
            </div>
            <div className="cockpit-cell">
              <span>손절 도달 시</span>
              <b className="down">{fmtUsdAmount(plan.stopLossUsd)}</b>
              <i className="down">{fmtPct(plan.lossRoiPct, 2)}</i>
            </div>
            <div className="cockpit-cell">
              <span>목표 도달 시</span>
              <b className="up">{fmtUsdAmount(plan.profitUsd)}</b>
              <i className="up">{fmtPct(plan.profitRoiPct, 2)}</i>
            </div>
          </div>
          <div className="cockpit-foot">
            <span>포지션 {fmtUsd(plan.notional)}</span>
            <span>손익비 {fmtRR(plan.rr, 1)}</span>
            {rec && (
              <span>
                {rec.tier ? `${rec.tierLabel ?? ''} 추천 ${rec.leverage}x` : `추천 ${rec.leverage}x (잔고 미확인)`}
              </span>
            )}
            {plan.cappedByAvailable && (
              <span className="cockpit-warn">가용 잔고에 맞춰 수량을 줄였습니다</span>
            )}
            {plan.overSeed && <span className="cockpit-warn">⚠️ 증거금이 계좌 잔고보다 큽니다</span>}
            {plan.belowMinQty && (
              <span className="cockpit-warn">
                ⚠️ 최소 주문 수량 {formatQty(plan.minQty ?? 0, plan.qtyDecimals)} {signal.base}보다 작습니다
              </span>
            )}
            {plan.belowMinNotional && (
              <span className="cockpit-warn">⚠️ OKX 최소 주문 금액 ${minNotionalUsd} 미만</span>
            )}
          </div>
        </section>
      )}

      <div className="card-actions">
        {onQuickOrder && signal.state === 'open' && plan?.valid && (
          <button
            type="button"
            className={`quick-order-btn ${quickOrderMode === 'live' ? 'live' : ''} ${quickOrderBusy ? 'busy' : ''}`}
            aria-label={`${signal.base} ${signal.side === 'long' ? '롱' : '숏'} 원클릭 주문`}
            disabled={quickOrderBusy}
            data-quick-order
            onClick={(e) => {
              e.stopPropagation();
              onQuickOrder(signal);
            }}
          >
            <span className="quick-order-emoji">⚡</span>
            <span className="quick-order-copy">
              <b>{quickOrderBusy ? '주문 중…' : `원클릭 ${quickOrderMode === 'live' ? '실거래' : '모의'} 주문`}</b>
              <i>
                {formatQty(plan.qty, plan.qtyDecimals)} {signal.base} · 스크 {fmtUsd(plan.riskUsd)}
              </i>
            </span>
          </button>
        )}
        {onToggleMyTrade && (
          <button
            type="button"
            className={`pin-btn ${isMyTrade ? 'on' : ''}`}
            aria-pressed={isMyTrade}
            aria-label={isMyTrade ? `${signal.base} 내 진입 기록 해제` : `${signal.base} 내 진입으로 기록`}
            title={
              isMyTrade
                ? '내 진입 기록 해제'
                : '내 진입으로 기록 — 기록 탭에서 내 실제 매매만 따로 복기'
            }
            onClick={(e) => {
              e.stopPropagation();
              onToggleMyTrade();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
            }}
          >
            {isMyTrade ? '✓ 진입함' : '📌 내 진입'}
          </button>
        )}
        <button
          type="button"
          className="bitget-link"
          onClick={(e) => {
            e.stopPropagation();
            openExchange();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
          }}
          aria-label={`${signal.base} ${meta.koName} 선물 바로가기`}
          title={`${meta.koName}에서 ${signal.base} 선물 거래 열기`}
        >
          {meta.koName} 바로가기
          <ArrowUpRightIcon size={12} />
        </button>
        <div className="copy-group">
          <button {...copyProps('entry', entryCopy, '진입가')}>
            {copied === 'entry' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
            {copied === 'entry' ? '복사됨' : '진입가'}
          </button>
          {qtyCopy && (
            <button {...copyProps('qty', qtyCopy, '주문 수량')}>
              {copied === 'qty' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
              {copied === 'qty' ? '복사됨' : '수량'}
            </button>
          )}
        </div>
      </div>

      <footer className="card-foot">
        <div className="tags">
          {signal.tags.slice(0, 2).map((t) => (
            <span className="tag" key={t}>
              {t}
            </span>
          ))}
          <span className="tag sent">발송 {fmtSendTime(signal.detectedAt)}</span>
        </div>
        <span className={`share-hint${stale ? ' stale-hint' : ''}`}>
          {stale ? '보관된 스냅샷 · 탭하여 공유' : '탭하여 공유 카드'}
        </span>
      </footer>
    </article>
  );
}
