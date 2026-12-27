/**
 * 🐋 급등 탐색기 전용 OI(미결제약정) 관측 (COTA OKX v1.3.0) — OKX 공개 REST에는 OI 과거 시계열이 없으므로,
 * 급등 탐색기가 스캔할 때마다 본 OI를 **한 벌만** 남기고 다음 스캔에서 그 차이를 변동률로 쓴다.
 *
 *  · 값은 전부 거래소 실데이터이고 **변동률만 COTA 관측 기준**이다(화면에도 'COTA 관측'으로 표기).
 *  · 스냅숏은 1벌만 저장한다(전 종목 460여 개 × 여러 벌이면 저장소가 금방 찬다).
 *  · 기준 스냅숏이 5분보다 최근이면 비교하지 않는다(초 단위 차이는 노이즈).
 *  · 저장 키에 okx 를 넣는다 — 같은 origin(hw3238.github.io)의 비트겟판 앱 스냅숏과 섞이지 않게.
 */

const KEY = 'cota.okx.surge.oi.v1';
const MIN_GAP_MS = 5 * 60_000;

interface Snapshot {
  at: number;
  oi: Record<string, number>;
}

function read(): Snapshot | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Snapshot;
    if (!parsed || typeof parsed.at !== 'number' || !parsed.oi) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 현재 OI 스냅숏을 저장하고, 비교 기준이 될 **직전** 스냅숏을 돌려준다.
 * 기준이 5분보다 최근이거나 없으면 `null`(변동률을 만들지 않는다).
 */
export function recordSurgeOi(current: Record<string, number>, now = Date.now()): Snapshot | null {
  const prev = read();
  try {
    localStorage.setItem(KEY, JSON.stringify({ at: now, oi: current }));
  } catch {
    /* 저장할 수 없는 환경 — 변동률만 못 쓴다 */
  }
  if (prev && now - prev.at >= MIN_GAP_MS) return prev;
  return null;
}

/** OI 변동률(%) — 기준값이 없으면 null */
export function surgeOiChangePct(current: number, baseline: number | undefined): number | null {
  if (!baseline || !Number.isFinite(baseline) || baseline <= 0 || !Number.isFinite(current) || current <= 0) return null;
  return (current / baseline - 1) * 100;
}
