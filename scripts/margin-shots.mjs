/**
 * 📸 v1.1.4 교차(cross) 모드 배포 스크린샷 — 라이브 빌드(dist)를 412×915 모바일 뷰포트로 찍는다.
 *
 *   실행: npm run build && node scripts/margin-shots.mjs
 *
 *  · AuthGate(v1.5.8) 이후 세션이 없으면 앱을 그리지 않으므로 테스트 세션·가짜 Supabase 를 심는다.
 *  · 결과: docs/screens/4x-v114-*.png
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import './lib/chromium-env.mjs';
import { installE2EStubs, seedAuthSession } from './lib/auth-seed.mjs';

const PORT = 4191;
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
  env: process.env,
  detached: true,
});

mkdirSync(OUT, { recursive: true });

const run = async () => {
  await waitForServer(URL);
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  const context = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  });
  await context.addInitScript(seedAuthSession);
  await installE2EStubs(context);
  // E2E 스텁은 비트겟 태그(v1.5.7)를 돌려줘 OKX 앱에서 '새 버전' 배너가 뜬다 — 실제 릴리즈(v1.1.4)로 덮어쓴다.
  await context.route('**://api.github.com/repos/hw3238/okx-signal-scanner/releases/latest', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        tag_name: 'v1.1.4',
        name: 'COTA OKX v1.1.4',
        html_url: 'https://github.com/hw3238/okx-signal-scanner/releases/tag/v1.1.4',
        published_at: '2026-12-13T08:13:39Z',
        assets: [
          {
            name: 'okx-cota-scanner.apk',
            browser_download_url:
              'https://github.com/hw3238/okx-signal-scanner/releases/download/v1.1.4/okx-cota-scanner.apk',
          },
        ],
      }),
    }),
  );
  await context.addInitScript(() => {
    localStorage.setItem('cota.exchange.v1', 'okx');
    localStorage.setItem('cota.profile.v1', JSON.stringify({ seed: 1000, style: 'aggressive', updatedAt: Date.now() }));
  });

  const page = await context.newPage();
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(12000);

  const shots = [];
  const shot = async (name) => {
    const file = `${OUT}/${name}.png`;
    await page.screenshot({ path: file });
    shots.push(file);
    console.log('📸', file, await page.evaluate(() => `${innerWidth}×${innerHeight}`));
  };

  await shot('41-v114-scanner-412');

  // 설정 탭 — 앱 버전(v1.1.4) 표시
  const dialogs = await page.$$eval('button', (els) => els.map((e) => e.textContent?.trim()).filter(Boolean));
  const settings = page.getByRole('button', { name: /설정/ }).first();
  if (await settings.count()) {
    await settings.click();
    await page.waitForTimeout(2500);
    // 설정 맨 아래의 'COTA · 앱 v1.1.4' 표시까지 내려서 찍는다.
    const versionLine = page.getByText(/COTA · 앱 v/).first();
    if (await versionLine.count()) {
      await versionLine.scrollIntoViewIfNeeded();
    } else {
      console.log('버전 표기를 찾지 못했습니다 — 설정 본문만 찍습니다.');
    }
    await page.waitForTimeout(1200);
    await shot('42-v114-settings-412');
  } else {
    console.log('설정 버튼을 찾지 못했습니다 — 버튼 목록:', dialogs.slice(0, 30).join(' | '));
  }

  console.log('완료:', shots.join(', '));
  await browser.close();
};

run()
  .catch((e) => {
    console.error('실패:', e.message);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      process.kill(-server.pid);
    } catch {
      /* 이미 종료 */
    }
  });
