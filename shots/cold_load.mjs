import { createRequire } from 'node:module';
const require = createRequire('/home/hatch/workspace/tmp-geoseen-share/package.json');
const { chromium } = require('playwright');
const URL = process.argv[2] || 'http://127.0.0.1:8947/';
const N = Number(process.argv[3] || 5);
const browser = await chromium.launch({ args: ['--no-sandbox'],
  executablePath: '/home/hatch/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome' });
const times = [];
for (let i = 0; i < N; i++) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const pg = await ctx.newPage();
  const errs = [];
  pg.on('pageerror', (e) => errs.push(String(e)));
  const t0 = Date.now();
  await pg.goto(URL, { waitUntil: 'domcontentloaded' });
  await pg.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
  const ms = Date.now() - t0;
  times.push(ms);
  if (i === 0) {
    const res = await pg.evaluate(() => performance.getEntriesByType('resource')
      .map((r) => ({ n: r.name.split('/').pop(), kb: Math.round(r.transferSize / 1024), ms: Math.round(r.duration), start: Math.round(r.startTime) }))
      .sort((a, b) => b.ms - a.ms).slice(0, 10));
    console.log('top resources', JSON.stringify(res));
    console.log('loadMs in page', await pg.evaluate(() => window.__loadMs));
  }
  console.log(`cold ${i + 1}: ${(ms / 1000).toFixed(2)}s errs=${errs.length}`);
  await ctx.close();
}
times.sort((a, b) => a - b);
console.log('median', (times[Math.floor(times.length / 2)] / 1000).toFixed(2) + 's');
await browser.close();
