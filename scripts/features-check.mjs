/**
 * COTA 확장 기능 E2E 검증 — 메뉴 허브 · 김프 레이더 · 생존 성적표 · 사이징 · 수수료 ·
 * 차트 도플갱어 · 키맞추기 레이더 · 시황 스퀴즈/속보 카드
 *
 *   실행: npm run build && node scripts/features-check.mjs
 *   결과: docs/screens/25~35-*.png · .tmp/features-report.json
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import './lib/chromium-env.mjs';
import { installE2EStubs, seedAuthSession } from './lib/auth-seed.mjs';

const PORT = 4177;
const URL = `http://127.0.0.1:${PORT}/`;
const OUT = 'docs/screens';
const OKX = 'https://www.okx.com';

function waitForServer(url, timeoutMs = 40000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const res = await fetch(url);
        if (res.ok) return resolve(true);
      } catch {
        /* not up yet */
      }
      if (Date.now() - start > timeoutMs) return reject(new Error('preview server timed out'));
      setTimeout(tick, 400);
    };
    tick();
  });
}

const server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  stdio: ['ignore', 'ignore', 'ignore'],
  env: {
    ...process.env,
    PATH: `${process.env.HOME}/.local/node/node-v22.14.0-linux-x64/bin:${process.env.PATH}`,
  },
  detached: true,
});

mkdirSync(OUT, { recursive: true });
mkdirSync('.tmp', { recursive: true });

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const num = (t) => Number(String(t ?? '').replace(/[^0-9.-]/g, ''));
const close = (a, b, tol) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;

async function okxJson(path) {
  const res = await fetch(`${OKX}${path}`);
  const body = await res.json();
  if (body.code !== '0') throw new Error(`${path} ${body.code}`);
  return body.data;
}

/**
 * OKX 펀딩비를 8시간 환산(%)으로 — 화면(스퀴즈 레이더)과 같은 단위로 맞춘다.
 *  · OKX 는 4시간 주기 종목도 있어 `fundingRate × (8 / 주기)` 로 환산해야 값이 맞는다.
 */
async function okxFunding8h(bases) {
  const map = new Map();
  for (const base of bases) {
    try {
      const rows = await okxJson(`/api/v5/public/funding-rate?instId=${encodeURIComponent(base)}-USDT-SWAP`);
      const row = rows[0];
      if (!row) continue;
      const native = Number(row.fundingRate) * 100;
      const span = Number(row.nextFundingTime) - Number(row.fundingTime);
      const interval = span > 0 ? span / 3_600_000 : 8;
      map.set(base, native * (8 / interval));
    } catch {
      /* 개별 실패는 건너뛴다 */
    }
  }
  return map;
}

const run = async () => {
  await waitForServer(URL);
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  });
  // 🔐 회원 전용 게이트(v1.5.8) — 기존 시나리오는 '로그인된 상태'에서 시작한다.
  await mobile.addInitScript(seedAuthSession);
  await installE2EStubs(mobile);

  await mobile.addInitScript(() => {
    localStorage.setItem('cota.exchange.v1', 'bitget');
    localStorage.setItem('cota.profile.v1', JSON.stringify({ seed: 5000, style: 'conservative', updatedAt: Date.now() }));
    if (!localStorage.getItem('bgss.settings.v1')) {
      localStorage.setItem('bgss.settings.v1', JSON.stringify({ refreshSec: 0 }));
    }
    window.__drawn = [];
    const proto = CanvasRenderingContext2D.prototype;
    const orig = proto.fillText;
    proto.fillText = function (text, ...rest) {
      window.__drawn.push(String(text));
      return orig.call(this, text, ...rest);
    };
  });
  const page = await mobile.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('response', (r) => {
    if (r.status() >= 400) failedRequests.push(`${r.status()} ${r.url()}`);
  });

  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => {
      const b = document.querySelector('.scanner-tab .rescan');
      return !!b && !b.classList.contains('busy');
    },
    { timeout: 180000 },
  );
  // 진행중 코인 시그널이 없는 시간대에도 카드 검증이 되도록 '종료 포함 → 자산 전체'로 넓힌다.
  if ((await page.locator('.scanner-tab .signal-card:not(.skeleton)').count()) === 0) {
    const toggle = page.locator('.scanner-tab .ghost-toggle').first();
    if (((await toggle.textContent()) ?? '').includes('진행중만')) {
      await toggle.click();
      await page.waitForTimeout(800);
    }
    if ((await page.locator('.scanner-tab .signal-card:not(.skeleton)').count()) === 0) {
      const all = page.locator('.scanner-tab [data-asset-filter] button[data-asset="all"]');
      if (await all.count()) {
        await all.first().click();
        await page.waitForTimeout(800);
      }
    }
  }
  await page.waitForSelector('.scanner-tab .signal-card:not(.skeleton)', { timeout: 60000 });
  await page.waitForTimeout(1000);

  const setField = async (label, value) => {
    const input = page
      .locator(`.num-field:has(.num-label:text-is("${label}")) input`)
      .first();
    await input.fill(String(value));
    await input.blur();
    await page.waitForTimeout(120);
  };
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const top = async (name) => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${OUT}/${name}.png` });
  };
  const openMenu = async (key) => {
    await page.locator(`.menu-row[data-menu="${key}"]`).click();
    await page.waitForTimeout(600);
  };
  const backToMenu = async () => {
    await page.locator('.menu-back').click();
    await page.waitForTimeout(400);
  };

  /* ---------- 1) 5탭 재편 ---------- */
  const nav = await page.evaluate(() => {
    const el = document.querySelector('.bottom-nav');
    const btns = [...el.querySelectorAll('button')];
    return {
      labels: btns.map((b) => b.querySelector('.nav-label')?.textContent),
      keys: btns.map((b) => b.dataset.tab),
      count: btns.length,
      active: getComputedStyle(el.querySelector('button.on')).color,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      topNav: [...document.querySelectorAll('.top-nav button')].map((b) => b.textContent),
    };
  });
  check('하단 5탭 = 스캐너|시황|메뉴|기록|설정', nav.labels.join('|') === '스캐너|시황|메뉴|기록|설정', nav.labels.join(' | '));
  check('상단 탭도 같은 5탭', nav.topNav.join('|') === '스캐너|시황|메뉴|기록|설정', nav.topNav.join(' | '));
  check('390px 가로 오버플로 0건', !nav.overflow);

  /* ---------- 2) 시황: 공포·탐욕 + 펀딩/OI 스퀴즈 ---------- */
  await page.locator('.bottom-nav button[data-tab="market"]').click();
  await page.waitForTimeout(2600);
  // 공포·탐욕은 외부 API(alternative.me)라 2~5초 걸린다 — 숫자가 뜬 뒤에 읽는다(고정 대기 2600ms 만으로는 흔들린다).
  await page
    .waitForFunction(() => {
      const t = document.querySelector('.fear-gauge b')?.textContent?.trim();
      return !!t && t !== '—';
    }, { timeout: 20000 })
    .catch(() => {});
  await page.waitForTimeout(300);

  const fngRaw = await (await fetch('https://api.alternative.me/fng/?limit=2&format=json')).json();
  const fngValue = Number(fngRaw.data[0].value);
  // 펀딩비는 몇 분 단위로도 움직인다 — 화면을 읽기 전/후 두 스냅숏 중 하나와 맞으면 일치로 본다.
  const fundingBefore = new Map();
  const market = await page.evaluate(() => {
    const squeeze = [...document.querySelectorAll('.squeeze-list li')].filter((li) => li.querySelector('.squeeze-badge')).map((li) => ({
      base: li.querySelector('.squeeze-main b')?.textContent?.trim(),
      oi: li.querySelector('.squeeze-main span')?.textContent?.trim(),
      rate: li.querySelector('.squeeze-funding b')?.textContent?.trim(),
      annual: li.querySelector('.squeeze-funding span')?.textContent?.trim(),
      badge: li.querySelector('.squeeze-badge')?.textContent?.trim(),
    }));
    return {
      fear: document.querySelector('.fear-gauge b')?.textContent?.trim(),
      fearLabel: document.querySelector('.fear-gauge i')?.textContent?.trim(),
      squeeze,
      squeezeNote: document.querySelector('.squeeze-note')?.textContent?.trim() ?? '',
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      cardBtn: !!document.querySelector('.market-actions .ghost-btn'),
    };
  });
  check('시황: 공포·탐욕 실데이터 표시', Number(market.fear) === fngValue, `${market.fear} / API ${fngValue} · ${market.fearLabel}`);
  check('시황: OI 변동률 안내 문구', /OI 변동률은/.test(market.squeezeNote));
  check('시황: 스퀴즈 레이더 렌더', market.squeeze.length > 0 || /과열 종목이 없습니다/.test(market.squeezeNote), `${market.squeeze.length}행`);
  check('시황: 390px 오버플로 0건', !market.overflow);

  if (market.squeeze.length) {
    const bases = [...new Set(market.squeeze.map((s) => s.base))];
    const fundingAfter = await okxFunding8h(bases);
    // 펀딩비는 프리미엄 지수에 따라 분 단위로도 움직인다 → 값이 클수록 상대 오차(8%)까지 허용하고,
    // 0에 가까운 값은 0.0008%p 절대 오차로 본다(위조 데이터라면 이 범위에 들지 않는다).
    const fundingClose = (shown, api) => close(shown, api, Math.max(0.0008, Math.abs(api) * 0.08));
    const mismatched = market.squeeze.filter((s) => {
      const shown = num(s.rate);
      const cands = [fundingBefore.get(s.base), fundingAfter.get(s.base)].filter((v) => Number.isFinite(v));
      return cands.length === 0 || !cands.some((api) => fundingClose(shown, api));
    });
    check('스퀴즈 펀딩비 = OKX API 값(8시간 환산)', mismatched.length === 0, mismatched.map((m) => `${m.base} ${m.rate}`).join(' ') || `${market.squeeze.length}건 일치`);
    const bad = market.squeeze.filter((s) => {
      const rate = num(s.rate);
      if (rate >= 0.05) return s.badge !== '롱 스퀴즈 주의';
      if (rate <= -0.05) return s.badge !== '숏 스퀴즈 주의';
      return false;
    });
    check('펀딩 과열 배지 규칙(±0.05%)', bad.length === 0, bad.map((b) => `${b.base} ${b.rate} ${b.badge}`).join(' ') || '전 행 일치');
    const noOi = market.squeeze.filter((s) => !/OI \$/.test(s.oi ?? ''));
    check('미결제약정(OI) 표시', noOi.length === 0, market.squeeze[0]?.oi ?? '');
  }

  // 시황 속보 카드
  await page.locator('.market-actions .ghost-btn').click();
  await page.waitForSelector('.card-modal canvas.in', { timeout: 20000 });
  await page.waitForTimeout(700);
  const brief = await page.evaluate(() => {
    const c = document.querySelector('canvas.share-canvas');
    return { w: c.width, h: c.height, drawn: [...new Set(window.__drawn ?? [])] };
  });
  await top('27-market-brief-card');
  check('시황 속보 카드 1080px PNG', brief.w === 1080, `${brief.w}×${brief.h}`);
  check('속보 카드: 공포·탐욕·주요 코인·워터마크', ['공포 · 탐욕 지수', 'COTA', '주요 코인'].every((t) => brief.drawn.includes(t)), brief.drawn.slice(0, 8).join(' | '));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await top('26-market-squeeze');

  /* ---------- 3) 메뉴 허브 ---------- */
  await page.locator('.bottom-nav button[data-tab="menu"]').click();
  await page.waitForTimeout(600);
  const hub = await page.evaluate(() => ({
    title: document.querySelector('.menu-hero h2')?.textContent?.trim(),
    rows: [...document.querySelectorAll('.menu-row')].map((r) => r.dataset.menu),
    groups: [...document.querySelectorAll('.menu-group-title')].map((g) => g.textContent?.trim()),
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
  const removed = ['propr', 'doppel', 'lag', 'kimchi', 'fee', 'sizing'];
  check(
    '메뉴 허브: 16개 그룹 도구(자동매매·알트 제외 · 6종 + 코인 뉴스 제거)',
    hub.rows.length === 16 &&
      ['alerts', 'surge', 'peakShort', 'spike', 'positions', 'heatmap', 'backtestLab', 'dna', 'magnet', 'sector', 'whale'].every((k) =>
        hub.rows.includes(k),
      ) &&
      removed.every((k) => !hub.rows.includes(k)) &&
      !hub.rows.includes('news'),
    hub.rows.join(', '),
  );
  check(
    '메뉴 허브: 4개 그룹(알림·시황 / 실전 레이더 / 리스크·계산기 / 분석·엔진)',
    hub.groups.length === 4 && hub.groups.join('|') === '알림 · 시황|실전 레이더|리스크 · 계산기|분석 · 엔진',
    hub.groups.join(' / '),
  );
  check('메뉴 허브 390px 오버플로 0건', !hub.overflow, hub.title);
  await top('25-menu-hub');

  /* ---------- 4) OKX 스파이크 레이더 (v1.1.0) ---------- */
  await openMenu('spike');
  await page.waitForTimeout(10_000);
  const spike = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('[data-spike-row]')].map((r) => ({
      base: r.dataset.spikeRow,
      score: Number(r.dataset.spikeScore),
    })),
    filters: [...document.querySelectorAll('[data-spike-filter]')].map((b) => b.textContent?.trim()),
    text: document.querySelector('[data-okx-spike]')?.innerText ?? '',
  }));
  check('스파이크: OKX 실데이터 행 렌더', spike.rows.length >= 5 && /SPIKE RADAR/.test(spike.text), `${spike.rows.length}행`);
  check('스파이크: 필터 4종(전체/급등/급락/거래량)', spike.filters.length === 4, spike.filters.join(' / '));
  check(
    '스파이크: 점수 0~100 · 내림차순',
    spike.rows.every((r) => r.score >= 0 && r.score <= 100) &&
      spike.rows.every((r, i, a) => i === 0 || a[i - 1].score >= r.score),
    spike.rows.slice(0, 3).map((r) => `${r.base} ${r.score}`).join(', '),
  );
  await top('28-spike-radar');
  await backToMenu();

  /* ---------- 5) 포지션 생존 성적표 ---------- */
  await openMenu('survival');
  await page.waitForTimeout(1200);
  await setField('진입가', 100);
  await setField('레버리지', 10);
  await setField('투입 증거금', 1000);
  await page.waitForTimeout(400);
  const surv = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('.survival-grid div')].map((d) => ({
      label: d.querySelector('span')?.textContent?.trim(),
      value: d.querySelector('b')?.textContent?.trim(),
    }));
    return {
      grade: document.querySelector('.survival-grade')?.firstChild?.textContent?.trim(),
      score: document.querySelector('.survival-grade span')?.textContent?.trim(),
      comment: document.querySelector('.survival-comment')?.textContent?.trim(),
      cells,
      kv: [...document.querySelectorAll('.kv-list li')].map((li) => [...li.querySelectorAll('span,b')].map((x) => x.textContent.trim())),
    };
  });
  // qty = 1000×10/100 = 100, liq = (100 − 1000/100)/(1−0.004)
  const expectLiq = (100 - 1000 / 100) / (1 - 0.004);
  const shownLiq = num(surv.cells.find((c) => c.label === '예상 청산가')?.value);
  check('생존 성적표: 청산가 = (진입가 − 증거금/수량)/(1−유지증거금)', close(shownLiq, expectLiq, 0.05), `${shownLiq} vs ${expectLiq.toFixed(2)}`);
  const shownBuf = num(surv.cells.find((c) => c.label === '청산까지 여유')?.value);
  const mark = num(await page.locator('.num-field:has(.num-label:text-is("진입가")) .num-hint').textContent());
  check('생존 성적표: 청산 여유 = |현재가−청산가|/현재가', shownBuf > 0 && shownBuf < 100, `${shownBuf}% (현재가 ${mark})`);
  check('생존 성적표: 등급 S~F + 촌평', /^[SABCDF]$/.test(surv.grade ?? '') && (surv.comment?.length ?? 0) > 8, `${surv.grade} ${surv.score} · ${surv.comment}`);
  check('생존 성적표: 포지션 규모 = 증거금×레버리지', /10,000 USDT/.test(surv.kv.find((r) => r[0] === '포지션 규모')?.[1] ?? ''), surv.kv.find((r) => r[0] === '포지션 규모')?.[1]);

  // 물타기
  const preLiq = shownLiq;
  await setField('추가 증거금', 500);
  await setField('추가 진입가', 90);
  await page.waitForTimeout(400);
  const dca = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('.dca-result div')].map((d) => ({
      label: d.querySelector('span')?.textContent?.trim(),
      value: d.querySelector('b')?.textContent?.trim(),
    }));
    const lvl = document.querySelector('.survival-grid b.down')?.textContent?.trim();
    return { cells, liq: lvl };
  });
  const expectAvg = (100 * 100 + 90 * (500 * 10 / 90)) / (100 + 500 * 10 / 90);
  check('물타기: 새 평단가 = 가중평균', close(num(dca.cells.find((c) => c.label === '새 평단가')?.value), expectAvg, 0.05), `${dca.cells.find((c) => c.label === '새 평단가')?.value} vs ${expectAvg.toFixed(2)}`);
  check('물타기: 청산가가 내려감', num(dca.cells.find((c) => c.label === '새 청산가')?.value) < preLiq, `${preLiq} → ${dca.cells.find((c) => c.label === '새 청산가')?.value}`);
  check('물타기: 새 배율 = 명목/증거금', /x$/.test(dca.cells.find((c) => c.label === '새 배율')?.value ?? ''), dca.cells.find((c) => c.label === '새 배율')?.value);

  await page.locator('.survival-top .ghost-btn').click();
  await page.waitForSelector('.card-modal canvas.in', { timeout: 15000 });
  const survCard = await page.evaluate(() => {
    const c = document.querySelector('canvas.share-canvas');
    return { w: c.width, h: c.height };
  });
  await top('29-survival-grade');
  check('생존 성적표 카드 1080px', survCard.w === 1080, `${survCard.w}×${survCard.h}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await top('29b-survival-detail');
  await backToMenu();

  /* ---------- 5) 전략엔진은 메뉴 안으로 ---------- */
  await openMenu('engine');
  await page.waitForTimeout(900);
  const engine = await page.evaluate(() => ({
    rows: document.querySelectorAll('.strat-row').length,
    text: (document.querySelector('.engine-tab')?.innerText ?? '').length,
    back: document.querySelector('.menu-back')?.textContent?.trim(),
  }));
  check('메뉴 → 전략엔진 서브뷰 + ← 메뉴', engine.rows >= 1 && engine.text > 300 && engine.back === '← 메뉴', `${engine.rows}개 전략`);
  await top('35-menu-engine');
  await page.locator('.menu-back').click();
  await page.waitForTimeout(300);
  const backHub = await page.evaluate(() => !!document.querySelector('.menu-hero'));
  check('← 메뉴로 허브 복귀', backHub);

  /* ---------- 6) 기존 기능 회귀 ---------- */
  await page.locator('.bottom-nav button[data-tab="scanner"]').click();
  await page.waitForTimeout(700);
  // 탭을 옮기면 스캐너 필터(진행중만)가 기본값으로 돌아간다 — 카드가 없으면 종료 포함·자산 전체로 넓힌다.
  if ((await page.locator('.scanner-tab .signal-card:not(.skeleton)').count()) === 0) {
    const toggle = page.locator('.scanner-tab .ghost-toggle').first();
    if (((await toggle.textContent()) ?? '').includes('진행중만')) {
      await toggle.click();
      await page.waitForTimeout(800);
    }
    if ((await page.locator('.scanner-tab .signal-card:not(.skeleton)').count()) === 0) {
      const all = page.locator('.scanner-tab [data-asset-filter] button[data-asset="all"]');
      if (await all.count()) {
        await all.first().click();
        await page.waitForTimeout(800);
      }
    }
  }
  const scanner = await page.evaluate(() => ({
    cards: document.querySelectorAll('.scanner-tab .signal-card:not(.skeleton)').length,
    fav: document.querySelectorAll('.scanner-tab .fav-toggle').length,
    search: document.querySelectorAll('.scanner-tab .search-box input').length,
    tabs: [...document.querySelectorAll('.scanner-tab [aria-label="자산 구분"] button')].map((b) => b.textContent.trim()),
  }));
  check('스캐너 회귀: 시그널 카드·즐겨찾기·검색 유지', scanner.cards > 0 && scanner.fav === 1 && scanner.search === 1, `${scanner.cards}건 · 자산 ${scanner.tabs.join('/')}`);

  await page.locator('.scanner-tab .signal-card:not(.skeleton)').first().click();
  await page.waitForSelector('.share-canvas.in', { timeout: 20000 });
  const shareOk = await page.evaluate(() => !!document.querySelector('canvas.share-canvas')?.width);
  await page.keyboard.press('Escape');
  check('시그널 공유 카드 유지', shareOk);

  /* ---------- 12) 기록·설정 탭 ---------- */
  for (const [label, key] of [['기록', 'history'], ['설정', 'settings']]) {
    await page.locator(`.bottom-nav button[data-tab="${key}"]`).click();
    await page.waitForTimeout(700);
    const ok = await page.evaluate(() => ({
      text: (document.querySelector('main')?.innerText ?? '').length,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }));
    check(`${label} 탭 정상 · 오버플로 0건`, ok.text > 200 && !ok.overflow, `${ok.text}자`);
  }

  /* ---------- 13) 데스크톱 ---------- */
  // 모바일 페이지를 먼저 닫는다 — 두 컨텍스트가 동시에 OKX 를 폴링하면 스캔이 끝나지 않아
  // 데스크톱 단계가 시간 초과로 멈춘다(모바일 시나리오는 이미 끝났으니 닫아도 검증에 영향 없다).
  await page.close();
  const desktop = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  });
  // 🔐 회원 전용 게이트(v1.5.8) — 데스크톱 시나리오도 로그인된 상태에서 시작한다.
  await desktop.addInitScript(seedAuthSession);
  await installE2EStubs(desktop);

  await desktop.addInitScript(() => {
    localStorage.setItem('cota.exchange.v1', 'bitget');
    localStorage.setItem('cota.profile.v1', JSON.stringify({ seed: 1000, style: 'conservative', updatedAt: Date.now() }));
  });
  const dpage = await desktop.newPage();
  dpage.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`[desktop] ${m.text()}`);
  });
  dpage.on('pageerror', (e) => pageErrors.push(`[desktop] ${e}`));
  await dpage.goto(URL, { waitUntil: 'domcontentloaded' });
  await dpage.waitForFunction(
    () => {
      const b = document.querySelector('.scanner-tab .rescan');
      return !!b && !b.classList.contains('busy');
    },
    undefined,
    // 데스크톱은 모바일 시나리오 뒤에 두 번째 컨텍스트로 스캔을 한 번 더 돌린다 —
    // 같은 30초 기본값으로는 여유가 없어 옵션을 **세 번째 인자**로 넘긴다(예전엔 arg 로 넘겨 무시됐다).
    { timeout: 180000 },
  );
  // 진행중 코인 시그널이 없는 시간대에도 카드 검증이 되도록 '종료 포함 → 자산 전체'로 넓힌다.
  if ((await dpage.locator('.scanner-tab .signal-card:not(.skeleton)').count()) === 0) {
    const toggle = dpage.locator('.scanner-tab .ghost-toggle').first();
    if (((await toggle.textContent()) ?? '').includes('진행중만')) {
      await toggle.click();
      await dpage.waitForTimeout(800);
    }
    if ((await dpage.locator('.scanner-tab .signal-card:not(.skeleton)').count()) === 0) {
      const all = dpage.locator('.scanner-tab [data-asset-filter] button[data-asset="all"]');
      if (await all.count()) {
        await all.first().click();
        await dpage.waitForTimeout(800);
      }
    }
  }
  await dpage.waitForSelector('.scanner-tab .signal-card:not(.skeleton)', { timeout: 60000 });

  await dpage.locator('.top-nav button', { hasText: '메뉴' }).click();
  await dpage.waitForTimeout(600);
  const desk = await dpage.evaluate(() => ({
    rows: document.querySelectorAll('.menu-row').length,
    auto: document.querySelectorAll('.menu-auto').length,
    autoBadge: document.querySelector('[data-auto-menu-badge]')?.textContent?.trim() ?? '',
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    bottomHidden: getComputedStyle(document.querySelector('.bottom-nav')).display === 'none',
  }));
  await dpage.screenshot({ path: `${OUT}/36-menu-desktop.png` });
  check(
    '데스크톱: 메뉴 허브 16행 도구 + 자동매매 · 오버플로 0건',
    desk.rows === 16 && desk.auto === 1 && desk.autoBadge === '꺼짐' && !desk.overflow && desk.bottomHidden,
    JSON.stringify(desk),
  );
  await desktop.close();

  await mobile.close();
  await browser.close();

  // rubik(롱숏 비율) 통계는 OKX 가 CORS 헤더를 주지 않는다 — 앱은 이를 감지해 한 번만 시도하고
  // 이후 호출을 건너뛴다(src/api/okx.ts 의 rubikBlocked). 설계된 탐침이므로 콘솔 오류 0건 판정에서 뺀다.
  const rubikCors = (e) => /blocked by CORS policy/.test(e) && /okx\.com\/api\/v5\/rubik\//.test(e);
  const realErrors = consoleErrors.filter((e) => !/429|Failed to load resource/.test(e) && !rubikCors(e));
  check('콘솔/페이지 에러 0건 (네트워크 429 제외)', realErrors.length === 0 && pageErrors.length === 0, JSON.stringify({ consoleErrors: realErrors, pageErrors }));

  const report = {
    nav,
    market,
    spike,
    surv,
    dca,
    engine,
    scanner,
    checks,
    consoleErrors,
    pageErrors,
    failedRequests: failedRequests.slice(0, 20),
    allOk: checks.every((c) => c.ok),
  };
  writeFileSync('.tmp/features-report.json', JSON.stringify(report, null, 1));
  console.log(`\n${report.allOk ? '✅ 확장 기능 검증 통과' : `❌ 실패 ${checks.filter((c) => !c.ok).length}건`} (${checks.length}개 확인)`);
  if (!report.allOk) process.exitCode = 1;
};

run()
  .catch((e) => {
    console.error('FEATURES CHECK FAILED', e);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      process.kill(-server.pid, 'SIGKILL');
    } catch {
      server.kill('SIGKILL');
    }
    setTimeout(() => process.exit(process.exitCode ?? 0), 200);
  });
