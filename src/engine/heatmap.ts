/**
 * 🗺️ OKX 마켓 히트맵 엔진 — 24h 거래대금으로 타일 크기를, 등락률로 색을 정한다.
 *
 * 원칙
 *  1) 타일 크기 = 24h 거래대금(USDT). 화면에는 `sqrt` 대신 **면적 비례**를 쓴다(트리맵 표준).
 *  2) 색 = 24h 등락률. ±6%에서 포화 — 그 이상은 같은 진한 색으로 두어 한 종목이 화면을 지배하지 않게.
 *  3) 섹터는 `engine/sectorRadar` 의 **검증된 대표 코인 매핑**을 그대로 쓴다(추측으로 끼워 넣지 않는다).
 *     여기서는 화면 필터용으로 L1/L2 를 하나로 묶고, 메이저(BTC·ETH·SOL·XRP·BNB)를 따로 뺀다.
 *  4) 트리맵 배치는 순수 함수 — 입력만 같으면 같은 타일이 나온다(단위 검증 가능).
 */
import type { Ticker } from './types';
import { SECTOR_BY_COIN } from './sectorRadar';

export type HeatSector = 'all' | 'major' | 'ai' | 'l1l2' | 'meme' | 'defi';

export const HEAT_SECTORS: Array<{ key: HeatSector; label: string }> = [
  { key: 'all', label: '전체' },
  { key: 'major', label: '메이저' },
  { key: 'ai', label: 'AI' },
  { key: 'l1l2', label: 'L1/L2' },
  { key: 'meme', label: '밈' },
  { key: 'defi', label: 'DeFi' },
];

/** 메이저 — 히트맵에서 '메이저' 필터로 묶는 5종 */
export const MAJOR_BASES = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB'];

/** 베이스 → 히트맵 섹터 (매핑 밖은 null → '전체'에서만 보인다) */
export function heatSectorOf(base: string): HeatSector | null {
  const upper = String(base || '').toUpperCase();
  if (MAJOR_BASES.includes(upper)) return 'major';
  const sector = SECTOR_BY_COIN[upper];
  if (!sector) return null;
  if (sector === 'ai') return 'ai';
  if (sector === 'meme') return 'meme';
  if (sector === 'defi') return 'defi';
  if (sector === 'l1' || sector === 'l2' || sector === 'sol') return 'l1l2';
  return null;
}

export interface HeatCell {
  symbol: string;
  base: string;
  price: number;
  change24h: number;
  quoteVolume: number;
  fundingRate: number;
  sector: HeatSector | null;
  weight: number;
}

/**
 * 티커 → 히트맵 셀. 거래대금 0 은 제외.
 *  · 타일 **면적**은 거래대금의 0.55제곱 — 순서는 거래대금 그대로지만 BTC·ETH 가
 *    화면 절반을 먹어 다른 448종목이 안 보이는 것을 막는 트레이딩뷰식 완화 스케일이다.
 */
export function buildHeatCells(tickers: Ticker[], sector: HeatSector = 'all'): HeatCell[] {
  const cells: HeatCell[] = [];
  for (const t of tickers) {
    if (!(t.quoteVolume > 0) || !(t.last > 0)) continue;
    const base = t.symbol.replace(/USDT$/, '');
    const key = heatSectorOf(base);
    if (sector !== 'all' && key !== sector) continue;
    cells.push({
      symbol: t.symbol,
      base,
      price: t.last,
      change24h: t.change24h,
      quoteVolume: t.quoteVolume,
      fundingRate: t.fundingRate,
      sector: key,
      weight: Math.pow(t.quoteVolume, HEAT_WEIGHT_POWER),
    });
  }
  return cells.sort((a, b) => b.quoteVolume - a.quoteVolume);
}

/** 타일 면적 스케일 지수 — 1이면 거래대금 정비례, 작을수록 대형주 독식을 완화한다. */
export const HEAT_WEIGHT_POWER = 0.55;

export interface TileInput {
  key: string;
  weight: number;
}

export interface TileRect extends TileInput {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 이진 분할 트리맵 — 무게 합이 절반에 가장 가까운 지점에서 나누고, 긴 변을 따라 자른다.
 *  · 아주 작은 타일도 사라지지 않게 최소 무게(전체의 `minRatio`)를 준다.
 *  · 반환 사각형은 `width × height` 안에 들어가고 서로 겹치지 않는다(같은 입력 → 같은 배치).
 */
export function layoutTreemap(
  items: TileInput[],
  width: number,
  height: number,
  minRatio = 0.0006,
): TileRect[] {
  const list = items.filter((i) => i.weight > 0 && i.key);
  if (!list.length || width <= 0 || height <= 0) return [];
  const total = list.reduce((sum, i) => sum + i.weight, 0);
  const floor = total * minRatio;
  const weighted = list.map((i) => ({ ...i, weight: Math.max(i.weight, floor) }));
  const out: TileRect[] = [];

  const split = (group: TileInput[], x: number, y: number, w: number, h: number) => {
    if (group.length === 1) {
      out.push({ key: group[0].key, weight: group[0].weight, x, y, w, h });
      return;
    }
    const sum = group.reduce((s, i) => s + i.weight, 0);
    let acc = 0;
    let cut = 1;
    let best = Infinity;
    for (let i = 0; i < group.length - 1; i += 1) {
      acc += group[i].weight;
      const diff = Math.abs(acc - sum / 2);
      if (diff < best) {
        best = diff;
        cut = i + 1;
      }
    }
    const first = group.slice(0, cut);
    const second = group.slice(cut);
    const share = first.reduce((s, i) => s + i.weight, 0) / (sum || 1);
    if (w >= h) {
      const w1 = w * share;
      split(first, x, y, w1, h);
      split(second, x + w1, y, w - w1, h);
    } else {
      const h1 = h * share;
      split(first, x, y, w, h1);
      split(second, x, y + h1, w, h - h1);
    }
  };

  split(weighted, 0, 0, width, height);
  return out;
}

export interface HeatTone {
  bg: string;
  border: string;
  ink: string;
  intensity: number;
}

type RGB = [number, number, number];

const CALM: RGB = [30, 34, 30];
const UP: RGB = [34, 224, 122];
const DOWN: RGB = [255, 77, 106];
const WHITE: RGB = [255, 255, 255];

function mix(a: RGB, b: RGB, t: number): RGB {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function rgb(c: RGB, alpha = 1): string {
  return alpha >= 1 ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha})`;
}

/** 등락률 → 타일 색. |0.05%| 미만은 중립 회색. */
export function heatTone(changePct: number): HeatTone {
  const intensity = Math.min(1, Math.abs(changePct) / 6);
  if (Math.abs(changePct) < 0.05) {
    return { bg: rgb(CALM), border: rgb(mix(CALM, WHITE, 0.14), 0.7), ink: '#dfe6d8', intensity: 0 };
  }
  const base = mix(CALM, changePct > 0 ? UP : DOWN, 0.22 + 0.7 * intensity);
  return {
    bg: rgb(base),
    border: rgb(mix(base, WHITE, 0.28), 0.45),
    ink: intensity > 0.5 ? (changePct > 0 ? '#04160c' : '#240410') : '#eef4e8',
    intensity,
  };
}
