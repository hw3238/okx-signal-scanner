/**
 * 🛡️ 관리자 대시보드 (v1.6.0 — 실시간 포지션 모니터링)
 *
 * `cota_profiles`(전체 유저) + `cota_connections`(거래소·API 연결·잔고·포지션)을 Supabase 에서 읽어 보여준다.
 *  · 이 화면은 `cota_profiles.role === 'admin'` 인 계정에게만 열린다(메뉴 자체가 숨겨짐).
 *    데이터도 RLS 가 관리자에게만 전체 행을 돌려주므로, 일반 유저가 URL/상태로 열어도 자기 행만 보인다.
 *  · v1.6.0: 유저가 자동매매로 돌리는 **현재 보유 포지션**(종목·롱/숏·레버리지·진입/현재가·수량·증거금·
 *    미실현 손익·ROE%)과 **총 미실현 손익**을 카드마다 보여준다. 10초 자동 새로고침(ON/OFF)으로
 *    대시보드를 열어 두면 손익 변화가 실시간으로 갱신된다.
 *  · API Key/Secret/Passphrase 는 DB 에 없으므로 화면에도 없다 — 연결 여부(불리언)·잔고·포지션 요약만.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountAuthApi } from '../hooks/useAccountAuth';
import {
  ADMIN_FILTERS,
  adminSummary,
  buildAdminRows,
  connectionLabel,
  exchangeLabel,
  filterAdminRows,
  fmtAgo,
  fmtDay,
  type AdminFilter,
  type AdminUserRow,
  type PositionSummary,
} from '../lib/accountSync';
import { fetchAdminData } from '../lib/supabaseAuth';
import { fmtUsdtBalance } from '../lib/account';

type Status = 'idle' | 'loading' | 'ready' | 'error';

/** 자동 새로고침 주기 — 관리자가 화면을 열어 둔 동안 손익 변화를 따라간다 */
const LIVE_REFRESH_MS = 10_000;

function fmtNum(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 가격 — 큰 값은 소수 2자리, 작은 값은 유효 숫자를 살린다 */
function fmtPrice(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value >= 100) return fmtNum(value, 2);
  if (value >= 1) return fmtNum(value, 4);
  return value.toPrecision(4).replace(/0+$/, '').replace(/\.$/, '');
}

/** 수량 — 소수 꼬리는 최대 4자리 */
function fmtSize(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—';
  const fixed = value.toFixed(Math.abs(value) < 1 ? 4 : 2);
  return fixed.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

function signedUsdt(value: number): string {
  const sign = value > 0 ? '+' : '';
  return `${sign}${fmtNum(value, 2)}`;
}

function PositionRow({ p }: { p: PositionSummary }) {
  const up = p.unrealizedPnl >= 0;
  return (
    <li className={`admin-pos ${p.side}`} data-admin-pos={p.symbol}>
      <div className="admin-pos-top">
        <b className="admin-pos-sym">{p.symbol.replace('USDT', '')}</b>
        <span className={`admin-pos-side ${p.side}`}>{p.side === 'long' ? '롱' : '숏'}</span>
        {p.leverage > 0 && <i className="admin-pos-lev">{p.leverage}x</i>}
        <span className={`admin-pos-pnl ${up ? 'up' : 'down'}`} data-admin-pos-pnl>
          {signedUsdt(p.unrealizedPnl)}
          <em>{p.roePct >= 0 ? '+' : ''}{fmtNum(p.roePct, 1)}%</em>
        </span>
      </div>
      <div className="admin-pos-grid">
        <span>
          진입 <b>{fmtPrice(p.entryPrice)}</b>
        </span>
        <span>
          현재 <b>{fmtPrice(p.markPrice)}</b>
        </span>
        <span>
          수량 <b>{fmtSize(p.size)}</b>
        </span>
        <span>
          증거금 <b>{fmtUsdtBalance(p.margin)}</b>
        </span>
      </div>
    </li>
  );
}

export function AdminDashboard({ auth }: { auth: AccountAuthApi }) {
  const [status, setStatus] = useState<Status>('idle');
  const [rows, setRows] = useState<AdminUserRow[]>([]);
  const [message, setMessage] = useState('');
  const [loadedAt, setLoadedAt] = useState(0);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AdminFilter>('all');
  /** 실시간 자동 갱신 — 기본 ON, 관리자가 끄면 수동 새로고침만 */
  const [live, setLive] = useState(true);
  /** `n초 전` 표시를 다시 그리기 위한 틱 */
  const [now, setNow] = useState(Date.now());
  const loadingRef = useRef(false);

  const load = useCallback(
    async (silent = false) => {
      if (!auth.session || loadingRef.current) return;
      loadingRef.current = true;
      if (!silent) setStatus('loading');
      setMessage('');
      try {
        const data = await fetchAdminData(auth.session);
        setRows(buildAdminRows(data.profiles, data.connections));
        setLoadedAt(Date.now());
        setStatus('ready');
      } catch (err) {
        setMessage(err instanceof Error ? err.message : '유저 목록을 불러오지 못했습니다.');
        setStatus('error');
      } finally {
        loadingRef.current = false;
      }
    },
    [auth.session],
  );

  useEffect(() => {
    if (auth.isAdmin) void load();
  }, [auth.isAdmin, load]);

  /** 10초 자동 갱신 + `n초 전` 틱. 화면이 숨겨져 있으면 요청하지 않는다. */
  useEffect(() => {
    if (!auth.isAdmin) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [auth.isAdmin]);

  useEffect(() => {
    if (!auth.isAdmin || !live) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void load(true);
    }, LIVE_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [auth.isAdmin, live, load]);

  const summary = useMemo(() => adminSummary(rows), [rows]);
  const shown = useMemo(() => filterAdminRows(rows, query, filter), [rows, query, filter]);
  const liveSeconds = loadedAt ? Math.max(0, Math.floor((now - loadedAt) / 1000)) : null;

  if (!auth.isAdmin) {
    return (
      <div className="admin-locked" data-admin-locked>
        <b>🛡️ 관리자 전용</b>
        <p>이 메뉴는 관리자 계정에만 보입니다. 관리자 권한은 운영자가 계정을 승격해야 열려요.</p>
      </div>
    );
  }

  return (
    <div className="admin-dash" data-admin-dashboard>
      <div className="admin-head">
        <div>
          <b>실시간 유저 현황</b>
          <span data-admin-loaded>
            {loadedAt ? `${fmtAgo(new Date(loadedAt).toISOString())} 갱신 · ${summary.total}명` : 'Supabase에서 불러오는 중'}
          </span>
        </div>
        <div className="admin-head-actions">
          <button
            type="button"
            className={`admin-live ${live ? 'on' : ''}`}
            onClick={() => setLive((v) => !v)}
            data-admin-live={live ? 'on' : 'off'}
            aria-pressed={live}
            title={live ? '10초마다 자동 갱신 중 — 누르면 끕니다' : '자동 갱신이 꺼져 있습니다 — 누르면 켭니다'}
          >
            <i className={`admin-live-dot ${live ? 'on' : ''}`} />
            {live ? '실시간 ON' : '실시간 OFF'}
            {live && liveSeconds != null && <em>{liveSeconds}초 전</em>}
          </button>
          <button
            type="button"
            className="admin-refresh"
            onClick={() => void load()}
            disabled={status === 'loading'}
            data-admin-refresh
          >
            {status === 'loading' ? '불러오는 중…' : '새로고침'}
          </button>
        </div>
      </div>

      <div className="admin-summary" data-admin-summary>
        <div className="admin-stat" data-admin-total={summary.total}>
          <span>총 가입 유저</span>
          <b>
            {summary.total}
            <i>명</i>
          </b>
          <em>관리자 {summary.admins}명</em>
        </div>
        <div className="admin-stat" data-admin-api={summary.apiConnected}>
          <span>API 연결</span>
          <b>
            {summary.apiConnected}
            <i>명</i>
          </b>
          <em>실거래 {summary.live}명</em>
        </div>
        <div className="admin-stat" data-admin-auto={summary.autotradeOn}>
          <span>자동매매 ON</span>
          <b>
            {summary.autotradeOn}
            <i>명</i>
          </b>
          <em>{summary.total ? `${Math.round((summary.autotradeOn / summary.total) * 100)}%` : '0%'}</em>
        </div>
        <div className="admin-stat" data-admin-positions={summary.openPositions}>
          <span>열린 포지션</span>
          <b>
            {summary.openPositions}
            <i>개</i>
          </b>
          <em className={summary.totalUnrealized >= 0 ? 'up' : 'down'} data-admin-total-pnl>
            {summary.totalUnrealized >= 0 ? '+' : ''}
            {fmtNum(summary.totalUnrealized, 2)} USDT
          </em>
        </div>
        <div className="admin-stat wide" data-admin-exchanges={`${summary.okx}:${summary.bitget}:${summary.binance}`}>
          <span>거래소 분포</span>
          <div className="admin-split">
            <div>
              <b>{summary.okx}</b>
              <em>OKX</em>
            </div>
            <div>
              <b>{summary.bitget}</b>
              <em>OKX</em>
            </div>
            <div>
              <b>{summary.binance}</b>
              <em>바이낸스</em>
            </div>
          </div>
        </div>
      </div>

      <div className="admin-tools">
        <div className="admin-search">
          <span aria-hidden>🔍</span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="닉네임 · 이메일 · 종목 검색"
            data-admin-search
            inputMode="search"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="검색 지우기">
              ✕
            </button>
          )}
        </div>
        <div className="admin-filters" role="tablist">
          {ADMIN_FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              className={filter === f.key ? 'on' : ''}
              onClick={() => setFilter(f.key)}
              data-admin-filter={f.key}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {status === 'error' ? (
        <div className="admin-empty error" data-admin-error>
          <b>목록을 불러오지 못했어요</b>
          <p>{message}</p>
          <button type="button" className="account-btn primary" onClick={() => void load()}>
            다시 시도
          </button>
        </div>
      ) : status !== 'ready' && !rows.length ? (
        <div className="admin-empty" data-admin-loading>
          <b>유저 목록을 불러오는 중…</b>
          <p>잠시만 기다려 주세요.</p>
        </div>
      ) : shown.length === 0 ? (
        <div className="admin-empty" data-admin-empty>
          <b>{rows.length ? '조건에 맞는 유저가 없어요' : '아직 가입한 유저가 없어요'}</b>
          <p>{rows.length ? '검색어나 필터를 바꿔 보세요.' : '누군가 회원가입하면 여기에 바로 나타납니다.'}</p>
        </div>
      ) : (
        <ul className="admin-list" data-admin-count={shown.length}>
          {shown.map((row) => {
            const pnl = row.unrealizedPnl ?? 0;
            return (
              <li
                key={row.id}
                className={`admin-user ${row.positions.length ? 'has-pos' : ''}`}
                data-admin-row
                data-admin-email={row.email}
                data-admin-pos-count={row.positions.length}
              >
                <div className="admin-user-top">
                  <span className={`admin-avatar ${row.role === 'admin' ? 'admin' : ''}`} aria-hidden>
                    {row.nickname.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="admin-user-id">
                    <b>
                      {row.nickname}
                      <i className={`account-role ${row.role === 'admin' ? 'admin' : ''}`}>{row.role === 'admin' ? '관리자' : '일반'}</i>
                    </b>
                    <span>{row.email}</span>
                  </div>
                  <em className={`admin-auto ${row.autotradeEnabled ? 'on' : 'off'}`}>
                    {row.autotradeEnabled ? '자동매매 ON' : 'OFF'}
                  </em>
                </div>

                <div className="admin-user-meta">
                  <span className={`admin-chip ${row.exchange ?? 'none'}`} data-admin-exchange={row.exchange ?? 'none'}>
                    {exchangeLabel(row.exchange)}
                  </span>
                  <span className={`admin-chip ${row.apiConnected ? 'connected' : ''}`} data-admin-api-state={row.apiConnected ? 'on' : 'off'}>
                    {connectionLabel(row)}
                  </span>
                  {row.equity !== null && <span className="admin-chip equity">총 자산 {fmtUsdtBalance(row.equity)}</span>}
                  {row.positions.length > 0 && (
                    <span className={`admin-chip pnl ${pnl >= 0 ? 'up' : 'down'}`} data-admin-user-pnl>
                      미실현 {signedUsdt(pnl)} USDT
                    </span>
                  )}
                  {row.positions.length > 0 && (
                    <span className="admin-chip pos-count" data-admin-poscount={row.positions.length}>
                      포지션 {row.positions.length}개
                    </span>
                  )}
                </div>

                {row.positions.length > 0 ? (
                  <ul className="admin-pos-list" data-admin-positions-list>
                    {row.positions.map((p) => (
                      <PositionRow key={`${p.symbol}-${p.side}`} p={p} />
                    ))}
                  </ul>
                ) : (
                  <p className="admin-pos-empty" data-admin-no-positions>
                    {row.apiConnected ? '현재 열린 포지션이 없습니다.' : '계좌를 연결하면 포지션이 여기에 보입니다.'}
                  </p>
                )}

                <div className="admin-user-foot">
                  <span>가입 {fmtDay(row.createdAt)}</span>
                  <span>최근 접속 {fmtAgo(row.lastSeenAt)}</span>
                  <span data-admin-updated>상태 {row.updatedAt ? fmtAgo(row.updatedAt) : '—'}</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="admin-note">
        🔒 API Key · Secret · Passphrase 원문은 저장하지 않습니다. 연결 여부·모드·자동매매 상태·잔고·포지션 요약만
        표시돼요. {live ? '실시간 모드: 10초마다 자동으로 다시 불러옵니다.' : '실시간 모드가 꺼져 있어 새로고침을 눌러야 갱신됩니다.'}
        {' '}관리자 승격은 DB에서만 가능합니다.
      </p>
    </div>
  );
}
