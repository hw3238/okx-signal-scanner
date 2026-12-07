import { useEffect, useRef, useState } from 'react';
import type { Signal } from '../engine/types';
import { drawShareCard } from './shareCard';
import { ArrowUpRightIcon, CloseIcon, DownloadIcon, ShareIcon, StarIcon } from './Icons';
import { isNativeApp, openExternalUrl, saveImageToDevice, shareImageFromDevice } from '../lib/native';
import { EXCHANGES, type Exchange } from '../lib/exchange';
import { binanceTradeUrl, bitgetFuturesUrl, okxSwapUrl } from '../lib/coinLogo';

interface Props {
  signal: Signal;
  /** 지금 선택된 거래소 — 공유 카드의 바로가기 문구·링크가 거래소를 따른다(v1.6.0) */
  exchange?: Exchange;
  leverage: number;
  /** 연결된 계좌 잔고 — 손익 표기 기준(v1.5.5) */
  seed?: number;
  auto?: boolean;
  isFavorite: boolean;
  onToggleFavorite: (signal: Signal) => void;
  onClose: () => void;
}

export function ShareModal({
  signal,
  exchange = 'okx',
  leverage,
  seed = 0,
  auto = false,
  isFavorite,
  onToggleFavorite,
  onClose,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [ready, setReady] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const draw = async () => {
      if (cancelled || !canvasRef.current) return;
      try {
        await drawShareCard(canvasRef.current, signal, leverage, auto, seed);
      } finally {
        if (!cancelled) setReady(true);
      }
    };
    if (document.fonts?.ready) {
      document.fonts.ready.then(draw).catch(() => void draw());
    } else {
      void draw();
    }
    return () => {
      cancelled = true;
    };
  }, [signal, leverage, auto, seed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
    };
  }, [onClose]);

  const fileName = `CRT-${signal.base}-${signal.tf}-${signal.side}.png`;

  const flash = (state: 'saved' | 'failed') => {
    setSaved(state === 'saved');
    setFailed(state === 'failed');
    setTimeout(() => {
      setSaved(false);
      setFailed(false);
    }, 2200);
  };

  const save = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let blob: Blob | null = null;
    try {
      blob = await new Promise((res) => canvas.toBlob((b) => res(b), 'image/png'));
    } catch {
      // 캔버스가 오염된 경우(로고 CORS 거부 등)에도 화면이 멈추지 않게
      flash('failed');
      return;
    }
    if (!blob) return;
    if (isNativeApp()) {
      // WebView에서는 blob 다운로드가 막히므로 네이티브 저장(갤러리)으로 처리
      try {
        await saveImageToDevice(blob, fileName);
        flash('saved');
      } catch {
        flash('failed');
      }
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    flash('saved');
  };

  const share = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob: Blob | null = await new Promise((res) => canvas.toBlob((b) => res(b), 'image/png'));
      if (!blob) return;
      const file = new File([blob], fileName, { type: 'image/png' });
      if (isNativeApp()) {
        await shareImageFromDevice(blob, fileName);
        return;
      }
      const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
      if (nav.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: `${signal.base} ${signal.tf} CRT 시그널` });
      } else {
        await save();
      }
    } catch {
      /* 사용자가 공유를 취소한 경우 · 캔버스 저장 실패 */
    }
  };

  const meta = EXCHANGES[exchange];
  /** 거래소 선물 화면 — 모달은 그대로 두고 OKX은 앱으로, 바이낸스는 공식 웹으로 연다. */
  const openBitget = () => {
    if (exchange === 'okx') void openExternalUrl(okxSwapUrl(signal.symbol));
    else if (exchange === 'bitget') void openExternalUrl(bitgetFuturesUrl(signal.symbol));
    else void openExternalUrl(binanceTradeUrl(signal.symbol));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="share-modal" onClick={(e) => e.stopPropagation()}>
        <div className="share-frame">
          <canvas ref={canvasRef} className={`share-canvas ${ready ? 'in' : ''}`} aria-label="시그널 공유 카드" />
        </div>
        <div className="share-actions">
          <button
            type="button"
            className={`fav-action ${isFavorite ? 'on' : ''}`}
            aria-pressed={isFavorite}
            onClick={() => onToggleFavorite(signal)}
          >
            <StarIcon size={16} filled={isFavorite} />
            {isFavorite ? '즐겨찾기됨' : '즐겨찾기'}
          </button>
          <button className="primary" onClick={() => void save()}>
            <DownloadIcon size={17} />
            {saved ? '저장됨' : failed ? '저장 실패' : 'PNG 저장'}
          </button>
          <button onClick={share}>
            <ShareIcon size={17} />
            공유
          </button>
          <button className="icon-only" onClick={onClose} aria-label="닫기">
            <CloseIcon size={18} />
          </button>
        </div>
        <button
          type="button"
          className="share-bitget"
          onClick={openBitget}
          aria-label={`${signal.base} ${meta.koName} 선물 거래 열기`}
        >
          {meta.koName} 거래
          <ArrowUpRightIcon size={14} />
          <span className="share-bitget-sym">{signal.symbol}</span>
        </button>
      </div>
    </div>
  );
}
