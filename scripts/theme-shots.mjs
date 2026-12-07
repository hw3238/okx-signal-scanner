/**
 * 🎨 거래소별 테마 스크린샷 (v1.6.0)
 *
 *   실행: npm run build && npm run theme-shots
 *
 *  · 바이낸스(골드&차콜) / 비트겟(시안&옵시디언) 두 테마에서
 *    스캐너 · 자동매매 · 메뉴 · 설정 화면을 모바일 뷰포트(390×844)로 찍는다.
 *  · 결과는 docs/screens/2xx-theme-*.png — read_file 로 직접 열어 시각 확인한다.
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import './lib/chromium-env.mjs';
import { installE2EStubs, seedAuthSession } from './lib/auth-seed.mjs';

const PORT = 4183;
const URL = `http://127.0.0.1:${PORT}/`;
const OUT = 'docs/screens';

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

const run = async () => {
  await waitForServer(URL);
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  const shots = [];

  for (const exchange of ['binance', 'bitget']) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
    });
    await context.addInitScript(seedAuthSession);
    await installE2EStubs(context);
    await context.addInitScript((ex) => {
      localStorage.setItem('cota.exchange.v1', ex);
      localStorage.setItem('bgss.settings.v1', JSON.stringify({ refreshSec: 0 }));
    }, exchange);
    const page = await context.newPage();
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.signal-card, .empty-card, .tab', { timeout: 30000 });
    await page.waitForTimeout(4500);

    const shot = async (name, fullPage = false) => {
      const file = `${OUT}/2${exchange === 'binance' ? '0' : '1'}${name}.png`;
      await page.screenshot({ path: file, fullPage });
      shots.push(file);
      console.log(`📸 ${file}`);
    };

    await shot('-theme-scanner');
    await page.evaluate(() => window.scrollTo(0, 0));

    // 메뉴 → 자동매매
    await page.locator('.bottom-nav button[data-tab="menu"]').click();
    await page.waitForTimeout(500);
    await shot('-theme-menu');
    await page.locator('.menu-row[data-menu="auto"], .menu-auto').first().click();
    await page.waitForSelector('[data-auto-root]', { timeout: 15000 });
    await page.waitForTimeout(600);
    await shot('-theme-auto');
    await page.locator('.auto-hero, [data-auto-guard]').first().scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(300);
    await shot('-theme-auto-full', true);

    // 설정
    await page.locator('.bottom-nav button[data-tab="settings"]').click();
    await page.waitForSelector('#settings-exchange', { timeout: 15000 });
    await page.waitForTimeout(500);
    await shot('-theme-settings');
    await page.locator('#settings-exchange').scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(300);
    await shot('-theme-settings-exchange');

    // 대비 점검용 — variables 확인
    const vars = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return {
        attr: document.documentElement.getAttribute('data-exchange'),
        bg: cs.getPropertyValue('--bg').trim(),
        card: cs.getPropertyValue('--card').trim(),
        ink: cs.getPropertyValue('--ink').trim(),
        accent: cs.getPropertyValue('--accent').trim(),
      };
    });
    console.log(`🎨 ${exchange}:`, JSON.stringify(vars));
    await context.close();
  }

  await browser.close();
  console.log(JSON.stringify({ ok: true, shots }, null, 2));
  try {
    process.kill(-server.pid);
  } catch {
    /* already gone */
  }
};

run().catch((err) => {
  console.error('❌', err);
  try {
    process.kill(-server.pid);
  } catch {
    /* ignore */
  }
  process.exit(1);
});
