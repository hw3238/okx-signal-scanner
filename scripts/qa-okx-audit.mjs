/**
 * COTA OKX 전수 점검 하네스 — 메뉴 19종 + 메인 5탭을 412×915 실제 브라우저로 순회하며
 *   콘솔 오류 · pageerror · 실패 요청(4xx/5xx) · 가로 넘침 · 깨진 문구(NaN/undefined/Invalid Date)를 모은다.
 *
 *   npm run build && node scripts/qa-okx-audit.mjs            (전체)
 *   PHASE=radar node scripts/qa-okx-audit.mjs                  (단계별)
 *   URL=https://hw3238.github.io/okx-signal-scanner/ node scripts/qa-okx-audit.mjs
 *
 *  · 결과: /workspace/browser/okx/audit/*.png + audit-report.json + audit.log
 *  · 거래소 한도(429)는 'rate' 로 따로 센다 — 앱 결함과 구분하기 위해서다.
 */
import { chromium } from 'playwright';
import './lib/chromium-env.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const OUT = process.env.OUT || '/workspace/browser/okx/audit';
const PHASE = process.env.PHASE || 'all';
fs.mkdirSync(OUT, { recursive: true });
const LOG = path.join(OUT, 'audit.log');
fs.writeFileSync(LOG, '');
const log = (...args) => {
  const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

function serve(port = 4183) {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    let file = path.join(root, url === '/' ? 'index.html' : url);
    if (!file.startsWith(root)) {
      res.writeHead(403).end();
      return;
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

/** 화면 한 장 측정 — 넘침·깨진 문구·요소 수·본문 미리보기 */
async function measure(page, label) {
  const m = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const scrollableAncestor = (el) => {
      let p = el.parentElement;
      while (p) {
        const s = getComputedStyle(p);
        if (s.overflowX === 'auto' || s.overflowX === 'scroll') return true;
        p = p.parentElement;
      }
      return false;
    };
    const overflows = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none') continue;
      if (r.right > vw + 2 && !scrollableAncestor(el)) {
        overflows.push({
          tag: el.tagName.toLowerCase(),
          cls: (el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '')
            .toString()
            .slice(0, 70),
          right: Math.round(r.right),
          text: (el.textContent || '').trim().slice(0, 50),
        });
        if (overflows.length >= 8) break;
      }
    }
    const badRe = /(NaN|undefined|Invalid Date|Infinity|\[object Object\]|&lt;|null USDT|\$NaN)/;
    const badText = [];
    for (const el of document.querySelectorAll('body *')) {
      if (el.children.length) continue;
      const t = (el.textContent || '').trim();
      if (!t || t.length > 200) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if (badRe.test(t)) {
        badText.push({ text: t.slice(0, 80), cls: String(el.className || el.parentElement?.className || '').slice(0, 60) });
        if (badText.length >= 8) break;
      }
    }
    const docOverflow = document.documentElement.scrollWidth - vw;
    return {
      label: '',
      docOverflow,
      overflows,
      badText,
      bodyText: (document.body.innerText || '').replace(/\s+\n/g, '\n').slice(0, 900),
      buttons: [...document.querySelectorAll('button')].length,
      viewTitle: document.querySelector('.subview-nav b')?.textContent?.trim() || '',
      activeTab: document.querySelector('.bottom-nav .on')?.textContent?.trim() || '',
    };
  });
  m.label = label;
  return m;
}

const main = async () => {
  const server = process.env.URL ? null : await serve();
  const base = process.env.URL || 'http://127.0.0.1:4183/';
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const consoleErrors = [];
  const pageErrors = [];
  const failed = [];
  let phaseLabel = 'boot';
  const ctx = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`[${phaseLabel}] ${m.text()}`.slice(0, 400));
  });
  page.on('pageerror', (e) => pageErrors.push(`[${phaseLabel}] ${e.message}`.slice(0, 400)));
  page.on('requestfailed', (r) => {
    const url = r.url();
    failed.push({ phase: phaseLabel, status: 0, url: url.slice(0, 180), why: (r.failure()?.errorText || '').slice(0, 80) });
  });
  page.on('response', (r) => {
    if (r.status() >= 400) failed.push({ phase: phaseLabel, status: r.status(), url: r.url().slice(0, 180) });
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      'cota.auth.session.v1',
      JSON.stringify({
        accessToken: 'qa-preview-token',
        refreshToken: 'qa-preview-refresh',
        expiresAt: Date.now() + 1000 * 60 * 60 * 24 * 30,
        user: { id: '00000000-0000-0000-0000-000000000000', email: 'qa-preview@cota.local' },
      }),
    );
    localStorage.setItem('cota.okx.exchange.v1', 'okx');
  });

  const report = [];
  const shot = async (name, fullPage = false) => {
    try {
      await page.screenshot({ path: `${OUT}/${name}.png`, fullPage, timeout: 60000 });
    } catch (e) {
      log('shot-failed', name, String(e).slice(0, 120));
    }
  };
  const record = async (label, shotName, fullPage = false) => {
    const m = await measure(page, label);
    report.push(m);
    await shot(shotName, fullPage);
    log(
      'VIEW',
      label,
      JSON.stringify({
        doc: m.docOverflow,
        over: m.overflows.length,
        bad: m.badText.length,
        title: m.viewTitle,
        tab: m.activeTab,
      }),
    );
    if (m.overflows.length) log('  overflow', JSON.stringify(m.overflows));
    if (m.badText.length) log('  badtext', JSON.stringify(m.badText));
    return m;
  };
  const wait = (ms) => page.waitForTimeout(ms);
  const idle = async (ms = 600) => {
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await wait(ms);
  };
  const back = async () => {
    await page.locator('.menu-back').click({ timeout: 8000 }).catch(() => {});
    await wait(450);
  };
  const openMenu = async (key, waitSelector, settle = 4000) => {
    phaseLabel = `view:${key}`;
    await page.locator(`[data-menu="${key}"]`).scrollIntoViewIfNeeded().catch(() => {});
    await page.locator(`[data-menu="${key}"]`).click({ timeout: 10000 });
    if (waitSelector) await page.waitForSelector(waitSelector, { timeout: 25000 }).catch(() => log('MISSING', key, waitSelector));
    await wait(settle);
  };
  const segClicks = async (label) => {
    // 화면 안의 필터 세그먼트를 하나씩 눌러 본다(주문 버튼은 건드리지 않는다).
    const total = await page.locator('.okx-seg button').count();
    for (let i = 0; i < Math.min(total, 6); i++) {
      const b = page.locator('.okx-seg button').nth(i);
      const t = (await b.textContent().catch(() => ''))?.trim();
      await b.click({ timeout: 5000 }).catch(() => {});
      await wait(700);
      const m = await measure(page, `${label}:seg${i}:${t}`);
      report.push(m);
      if (m.overflows.length || m.badText.length) log('SEG', t, JSON.stringify({ over: m.overflows, bad: m.badText }));
    }
  };

  await page.goto(base, { waitUntil: 'domcontentloaded' });
  phaseLabel = 'boot';
  await page.waitForSelector('.bottom-nav [data-tab="menu"]', { timeout: 45000 });
  await wait(1500);
  log('VERSION', JSON.stringify(await page.evaluate(async () => (await fetch('./version.json')).json()).catch(() => null)));

  const doShell = PHASE === 'all' || PHASE === 'shell';
  const doRadar = PHASE === 'all' || PHASE === 'radar';
  const doHeavy = PHASE === 'all' || PHASE === 'heavy';
  const doTrade = PHASE === 'all' || PHASE === 'trade';

  if (doShell) {
    /* ---------------- 메인 5탭 ---------------- */
    phaseLabel = 'tab:scanner';
    await page.locator('.bottom-nav [data-tab="scanner"]').click();
    await page.waitForSelector('.sig-card, .signal-card, [data-sig], .scanner-tab', { timeout: 60000 }).catch(() => {});
    await wait(9000);
    await record('scanner', '10-scanner', false);
    // 검색
    const search = page.locator('input[type="search"]').first();
    if (await search.count()) {
      await search.click();
      await search.fill('BTC');
      await wait(900);
      await record('scanner:search:BTC', '11-scanner-search');
      await search.fill('zzzz');
      await wait(700);
      await record('scanner:search:none', '12-scanner-search-empty');
      await search.fill('');
      await wait(600);
    }
    // 카드 상세(공유 모달)
    const card = page.locator('.sig-card, .signal-card, [data-sig]').first();
    if (await card.count()) {
      await card.click({ timeout: 5000 }).catch(() => {});
      await wait(1200);
      if (await page.locator('.share-modal, [role="dialog"]').count()) {
        await record('scanner:card-modal', '13-scanner-modal');
        await page.keyboard.press('Escape').catch(() => {});
        await page.locator('.share-close, .modal-close, [aria-label="닫기"]').first().click({ timeout: 4000 }).catch(() => {});
        await wait(500);
      }
    }

    phaseLabel = 'tab:market';
    await page.locator('.bottom-nav [data-tab="market"]').click();
    await wait(9000);
    await record('market', '20-market', true);

    phaseLabel = 'tab:history';
    await page.locator('.bottom-nav [data-tab="history"]').click();
    await wait(1200);
    await record('history', '30-history', true);

    phaseLabel = 'tab:settings';
    await page.locator('.bottom-nav [data-tab="settings"]').click();
    await wait(1200);
    await record('settings', '40-settings', true);

    phaseLabel = 'tab:menu';
    await page.locator('.bottom-nav [data-tab="menu"]').click();
    await wait(900);
    const hub = await page.evaluate(() => ({
      rows: [...document.querySelectorAll('.menu-row')].map((r) => r.dataset.menu),
      tools: document.querySelector('.menu-hero-count b')?.textContent?.trim(),
      chips: [...document.querySelectorAll('[data-menu-chip]')].map((c) => c.textContent?.trim()),
      hero: document.querySelector('.menu-hero p')?.textContent?.trim(),
      summary: null,
    }));
    log('HUB', JSON.stringify(hub));
    await record('menu-hub', '50-menu-hub', true);
    // 검색 + 칩
    const ms = page.locator('[data-menu-search]');
    for (const term of ['청산', '없는도구xyz']) {
      await ms.fill(term);
      await wait(700);
      const m = await record(`menu:search:${term}`, `51-menu-search-${term === '청산' ? 'ok' : 'none'}`);
      const sum = await page.locator('[data-menu-summary]').textContent().catch(() => null);
      log('  summary', JSON.stringify(sum), 'rows', await page.locator('.menu-row').count());
      void m;
    }
    await ms.fill('');
    await wait(400);
    for (const chip of ['radar', 'risk', 'analysis', 'alert', 'all']) {
      await page.locator(`[data-menu-chip="${chip}"]`).click().catch(() => {});
      await wait(500);
      await record(`menu:chip:${chip}`, `52-menu-chip-${chip}`);
    }
  }

  /* ---------------- 실전 레이더 ---------------- */
  if (doRadar) {
    if (!doShell) {
      phaseLabel = 'tab:menu';
      await page.locator('.bottom-nav [data-tab="menu"]').click();
      await wait(900);
    }
    for (const [key, sel, settle] of [
      ['bias', '[data-okx-bias]', 12000],
      ['funding', '[data-okx-funding]', 9000],
      ['walls', '[data-okx-walls]', 6000],
      ['whale', '[data-whale-tape]', 9000],
      ['spike', '[data-okx-spike]', 16000],
      ['magnet', '[data-magnet]', 12000],
      ['sector', '[data-sector-rank]', 12000],
      ['heatmap', '[data-okx-heatmap]', 6000],
    ]) {
      await openMenu(key, sel, settle);
      await record(key, `60-${key}`, false);
      if (key === 'bias' || key === 'funding') await segClicks(key);
      if (key === 'walls') {
        await record('walls:scroll', '61-walls-scroll');
        const heads = await page.evaluate(() => document.querySelector('[data-okx-walls]')?.innerText?.slice(0, 500));
        log('WALLS-TEXT', JSON.stringify(heads));
      }
      if (key === 'whale') {
        const th = page.locator('[data-whale-threshold]');
        for (let i = 0; i < Math.min(await th.count(), 4); i++) {
          await th.nth(i).click().catch(() => {});
          await wait(900);
          const m = await measure(page, `whale:th${i}`);
          report.push(m);
          if (m.overflows.length || m.badText.length) log('WHALE-TH', JSON.stringify(m));
        }
        await shot('62-whale-threshold');
        // 일시정지/재개
        await page.locator('[data-whale-pause]').click().catch(() => {});
        await wait(800);
        await record('whale:paused', '63-whale-paused');
        await page.locator('[data-whale-pause]').click().catch(() => {});
        await wait(600);
      }
      if (key === 'spike') {
        for (const f of ['up', 'down', 'volume', 'all']) {
          await page.locator(`[data-spike-filter="${f}"]`).click().catch(() => {});
          await wait(700);
          const m = await measure(page, `spike:${f}`);
          report.push(m);
          if (m.overflows.length || m.badText.length) log('SPIKE', f, JSON.stringify(m));
        }
        await shot('64-spike-filters');
        // 오더북 벽 바로가기
        await page.locator('[data-spike-open-walls]').first().click({ timeout: 5000 }).catch(() => {});
        await wait(5000);
        await record('spike:to-walls', '65-spike-walls');
        await back();
      }
      if (key === 'magnet') {
        const card = page.locator('[data-card]').first();
        if (await card.count()) {
          await card.click({ timeout: 5000 }).catch(() => {});
          await wait(1500);
          await record('magnet:detail', '66-magnet-detail');
        }
      }
      if (key === 'sector') {
        await page.locator('[data-sector-rescan]').scrollIntoViewIfNeeded().catch(() => {});
        await record('sector:filters', '67-sector');
      }
      if (key === 'heatmap') {
        for (const s of ['all', 'major', 'meme']) {
          const b = page.locator(`[data-heat-sector="${s}"]`);
          if (await b.count()) {
            await b.click().catch(() => {});
            await wait(700);
            const m = await measure(page, `heat:${s}`);
            report.push(m);
            if (m.overflows.length || m.badText.length) log('HEAT', s, JSON.stringify(m));
          }
        }
        const tile = page.locator('[data-heat-tile]').first();
        if (await tile.count()) {
          await tile.click({ timeout: 5000 }).catch(() => {});
          await wait(900);
          await record('heat:detail', '68-heat-detail');
        }
      }
      await back();
    }
  }

  /* ---------------- 무거운 스캔(급등·고점 숏·백테스트) ---------------- */
  if (doHeavy) {
    if (!doShell && !doRadar) {
      phaseLabel = 'tab:menu';
      await page.locator('.bottom-nav [data-tab="menu"]').click();
      await wait(900);
    }
    phaseLabel = 'view:surge';
    await openMenu('surge', '[data-surge-root]', 2000);
    await page.waitForSelector('[data-req]', { timeout: 240000 }).catch(() => log('MISSING surge cards'));
    await wait(3000);
    await record('surge', '70-surge', false);
    const surgeInfo = await page.evaluate(() => ({
      sub: document.querySelector('[data-surge-sub]')?.textContent?.trim(),
      top: document.querySelector('[data-surge-top]')?.textContent?.trim(),
      prime: document.querySelector('[data-surge-prime-count]')?.textContent?.trim(),
      failed: document.querySelector('[data-surge-failed]')?.textContent?.trim(),
      cards: document.querySelectorAll('[data-symbol]').length,
      filters: [...document.querySelectorAll('[data-filter]')].map((b) => b.textContent?.trim()),
    }));
    log('SURGE', JSON.stringify(surgeInfo));
    for (const f of ['prime', 'all']) {
      const b = page.locator(`[data-filter="${f}"]`);
      if (await b.count()) {
        await b.click().catch(() => {});
        await wait(800);
        const m = await measure(page, `surge:${f}`);
        report.push(m);
        if (m.overflows.length || m.badText.length) log('SURGE-FILTER', f, JSON.stringify(m));
      }
    }
    await shot('71-surge-cards');
    const basis = page.locator('[data-basis] summary').first();
    if (await basis.count()) {
      await basis.click({ timeout: 5000 }).catch(() => {});
      await wait(600);
      await shot('72-surge-basis');
    }
    await back();

    phaseLabel = 'view:peakShort';
    await openMenu('peakShort', '[data-okx-peak]', 2000);
    await page.waitForSelector('[data-peak-card]', { timeout: 240000 }).catch(() => log('MISSING peak cards'));
    await wait(3000);
    await record('peakShort', '80-peak', false);
    const peakInfo = await page.evaluate(() => ({
      sub: document.querySelector('[data-peak-sub]')?.textContent?.trim(),
      top: document.querySelector('[data-peak-top]')?.textContent?.trim(),
      score: document.querySelector('[data-peak-top-score]')?.textContent?.trim(),
      high: document.querySelector('[data-peak-high-count]')?.textContent?.trim(),
      failed: document.querySelector('[data-peak-failed]')?.textContent?.trim(),
      cards: document.querySelectorAll('[data-peak-card]').length,
      first: document.querySelector('[data-peak-card]')?.innerText?.slice(0, 500),
    }));
    log('PEAK', JSON.stringify(peakInfo));
    for (const f of ['high', 'rejection', 'funding', 'divergence', 'all']) {
      const b = page.locator(`[data-peak-filter="${f}"]`);
      if (await b.count()) {
        await b.click().catch(() => {});
        await wait(700);
        const m = await measure(page, `peak:${f}`);
        report.push(m);
        if (m.overflows.length || m.badText.length) log('PEAK-FILTER', f, JSON.stringify(m));
      }
    }
    for (const s of ['change', 'rr', 'score']) {
      const b = page.locator(`[data-peak-sort="${s}"]`);
      if (await b.count()) {
        await b.click().catch(() => {});
        await wait(600);
      }
    }
    await shot('81-peak-cards');
    await page.locator('[data-peak-card]').first().scrollIntoViewIfNeeded().catch(() => {});
    await shot('82-peak-card');
    await page.locator('.peak-basis summary').first().click({ timeout: 5000 }).catch(() => {});
    await wait(700);
    await shot('83-peak-basis');
    await back();

    phaseLabel = 'view:backtestLab';
    await openMenu('backtestLab', '[data-okx-backtest]', 2000);
    await wait(16000);
    await record('backtestLab', '90-backtest', false);
    const lab = await page.evaluate(() => ({
      stats: document.querySelector('.lab-stats')?.innerText?.slice(0, 400),
      meta: document.querySelector('.lab-meta')?.textContent?.trim(),
      trades: document.querySelectorAll('[data-lab-trade]').length,
    }));
    log('LAB', JSON.stringify(lab));
    await page.locator('[data-lab-tf="4H"]').click().catch(() => {});
    await page.locator('[data-lab-run]').click().catch(() => {});
    await wait(14000);
    await record('backtestLab:4H', '91-backtest-4h', true);
    await page.locator('[data-lab-strategy]').nth(1).click().catch(() => {});
    await page.locator('[data-lab-run]').click().catch(() => {});
    await wait(14000);
    await record('backtestLab:single', '92-backtest-single');
    await back();
  }

  /* ---------------- 자동매매 · 나머지 도구 ---------------- */
  if (doTrade) {
    if (!doShell && !doRadar && !doHeavy) {
      phaseLabel = 'tab:menu';
      await page.locator('.bottom-nav [data-tab="menu"]').click();
      await wait(900);
    }
    for (const [key, sel, settle] of [
      ['auto', '[data-auto-root]', 5000],
      ['positions', '[data-okx-positions]', 3000],
      ['alt', '[data-alt-banner]', 2500],
      ['dna', '[data-dna]', 3000],
      ['survival', '.tab', 1500],
      ['engine', '.tab', 2500],
      ['alerts', '[data-alerts-tab]', 4000],
      ['news', '[data-news-tab]', 6000],
    ]) {
      await openMenu(key, sel, settle);
      await record(key, `A0-${key}`, false);
      if (key === 'auto') {
        const info = await page.evaluate(() => ({
          hero: document.querySelector('[data-auto-hero]')?.innerText?.slice(0, 500),
          bridge: document.querySelector('[data-auto-bridge-missing]')?.textContent?.trim(),
          note: document.querySelector('[data-auto-browser-note]')?.textContent?.trim(),
          only: document.querySelector('[data-auto-okx-only]')?.textContent?.trim(),
        }));
        log('AUTO', JSON.stringify(info));
        const pills = page.locator('[data-auto-mode]');
        for (let i = 0; i < Math.min(await pills.count(), 3); i++) {
          await pills.nth(i).click().catch(() => {});
          await wait(700);
        }
        await shot('A1-auto-modes');
        await page.locator('[data-auto-positions]').scrollIntoViewIfNeeded().catch(() => {});
        await shot('A2-auto-positions');
      }
      if (key === 'positions') {
        await page.locator('[data-position-card]').first().scrollIntoViewIfNeeded().catch(() => {});
        await wait(500);
        await shot('A3-positions-cards');
        // 미리보기 토글
        await page.locator('[data-position-preview-toggle]').click().catch(() => {});
        await wait(1500);
        await record('positions:preview-toggle', 'A4-positions-preview');
      }
      if (key === 'alt') {
        const altInfo = await page.evaluate(() => ({
          banner: document.querySelector('[data-alt-banner]')?.innerText?.slice(0, 300),
          cards: document.querySelectorAll('[data-sig], .sig-card').length,
        }));
        log('ALT', JSON.stringify(altInfo));
        await page.locator('[data-alt-scan]').click().catch(() => {});
        await wait(25000);
        await record('alt:scanned', 'A5-alt-scanned');
      }
      if (key === 'dna') {
        await page.locator('[data-dna-mode="demo"]').click().catch(() => {});
        await wait(900);
        await record('dna:demo', 'A6-dna-demo');
        const info = await page.evaluate(() => ({
          basis: document.querySelector('[data-dna-basis]')?.textContent?.trim(),
          empty: document.querySelector('[data-dna-empty]')?.textContent?.trim(),
          demoNote: document.querySelector('[data-dna-demo-note]')?.textContent?.trim(),
          cumr: document.querySelector('[data-dna-cumr]')?.textContent?.trim(),
        }));
        log('DNA', JSON.stringify(info));
        await page.locator('[data-dna-cooldown-toggle]').click().catch(() => {});
        await wait(700);
        await shot('A7-dna-cooldown');
      }
      if (key === 'alerts') {
        for (const k of ['price', 'rsi', 'funding']) {
          const opt = page.locator(`[data-alert-kind] option[value="${k}"]`);
          if (await opt.count()) {
            await page.locator('[data-alert-kind]').selectOption(k).catch(() => {});
            await wait(600);
          }
        }
        await shot('A8-alerts-form');
        for (const f of ['all', 'macro', 'today']) {
          const b = page.locator(`[data-macro-filter="${f}"]`);
          if (await b.count()) {
            await b.click().catch(() => {});
            await wait(600);
          }
        }
        await page.locator('[data-macro-center]').scrollIntoViewIfNeeded().catch(() => {});
        await shot('A9-alerts-macro');
        const info = await page.evaluate(() => ({
          active: document.querySelector('[data-alert-active-list]')?.textContent?.trim()?.slice(0, 200),
          macro: document.querySelector('[data-macro-list]')?.innerText?.slice(0, 300),
          countdown: document.querySelector('[data-macro-countdown]')?.textContent?.trim(),
        }));
        log('ALERTS', JSON.stringify(info));
      }
      if (key === 'news') {
        for (const f of ['all', 'good', 'bad']) {
          const b = page.locator(`[data-news-filter="${f}"]`);
          if (await b.count()) {
            await b.click().catch(() => {});
            await wait(700);
          }
        }
        await page.locator('[data-news-refresh]').click().catch(() => {});
        await wait(6000);
        await record('news:refresh', 'B1-news');
        const info = await page.evaluate(() => ({
          count: document.querySelector('[data-news-count]')?.textContent?.trim(),
          feeds: document.querySelector('[data-news-feeds]')?.textContent?.trim(),
          status: document.querySelector('[data-news-status]')?.textContent?.trim(),
          first: document.querySelector('[data-news-item]')?.innerText?.slice(0, 240),
        }));
        log('NEWS', JSON.stringify(info));
      }
      if (key === 'survival') {
        const info = await page.evaluate(() => document.body.innerText.slice(0, 400));
        log('SURVIVAL-TEXT', JSON.stringify(info));
      }
      if (key === 'engine') {
        const info = await page.evaluate(() => document.body.innerText.slice(0, 500));
        log('ENGINE-TEXT', JSON.stringify(info));
      }
      await back();
    }
  }

  const rateLimited = failed.filter((f) => f.status === 429);
  const netFails = failed.filter((f) => f.status !== 429);
  const out = {
    base,
    when: new Date().toISOString(),
    views: report,
    consoleErrors,
    pageErrors,
    failedRequests: netFails,
    rateLimited: rateLimited.length,
    rateLimitedSample: [...new Set(rateLimited.map((f) => f.url.split('?')[0]))].slice(0, 10),
  };
  fs.writeFileSync(path.join(OUT, `audit-report-${PHASE}.json`), JSON.stringify(out, null, 1));
  log('SUMMARY', JSON.stringify({
    views: report.length,
    withOverflow: report.filter((v) => v.overflows.length).map((v) => v.label),
    withBadText: report.filter((v) => v.badText.length).map((v) => v.label),
    docOverflow: report.filter((v) => v.docOverflow > 2).map((v) => `${v.label}:${v.docOverflow}`),
    consoleErrors: consoleErrors.length,
    pageErrors: pageErrors.length,
    failedRequests: netFails.length,
    rateLimited: rateLimited.length,
  }));
  log('CONSOLE', JSON.stringify([...new Set(consoleErrors)].slice(0, 25), null, 1));
  log('PAGEERROR', JSON.stringify([...new Set(pageErrors)].slice(0, 15), null, 1));
  log('NETFAIL', JSON.stringify(netFails.slice(0, 25), null, 1));
  await browser.close();
  server?.close();
};

main().catch((e) => {
  console.error('AUDIT FAILED', e);
  fs.appendFileSync(LOG, `AUDIT FAILED ${e}\n`);
  process.exitCode = 1;
});
