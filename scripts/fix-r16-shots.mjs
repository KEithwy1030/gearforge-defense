#!/usr/bin/env node
// fix-r16 截图+断言：本地 dist，390x844 DSF2 + 桌面 1280x800。
// 验：棋盘去格/木门、须知2条、引导单次（coachDone 落账）、第2波险情提示。
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, extname, normalize } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.mp3': 'audio/mpeg' };
const srv = createServer((req, rsp) => {
  let q = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (q === '/') q = '/index.html';
  const f = normalize(join(ROOT, 'dist', q)); if (!existsSync(f)) { rsp.writeHead(404); rsp.end(); return; }
  rsp.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream' }); rsp.end(readFileSync(f));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${srv.address().port}/?lang=zh`;
async function loadChromium() {
  try { return (await import('playwright')).chromium; } catch { /* fallthrough */ }
  return createRequire(join(homedir(), 'workspace/tmp-geoseen-share/package.json'))('playwright').chromium;
}
function findExe() {
  const base = join(homedir(), '.cache/ms-playwright');
  if (!existsSync(base)) return undefined;
  for (const d of readdirSync(base).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
    const exe = join(base, d, 'chrome-linux64/chrome');
    if (existsSync(exe)) return exe;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chromium = await loadChromium();
const browser = await chromium.launch({
  headless: true, args: ['--no-sandbox'], executablePath: findExe(),
  proxy: (() => { try { const u = new URL(process.env.https_proxy); return { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: '127.0.0.1,localhost' }; } catch { return undefined; } })(),
});
const errors = [];
async function newPage(opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(URL_, { waitUntil: 'commit', timeout: 90000 });
  await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 60000 });
  await sleep(1200);
  return { ctx, page };
}
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-r16-${name}.png`), timeout: 120000 });

// ---------- 移动 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await shot(page, '01-mobile-title');
  // 须知：只直显2条
  await page.tap('#howto-btn'); await sleep(700);
  const howto = await page.evaluate(() => {
    const rows = document.querySelectorAll('#howto-body > .howto-row').length;
    const more = document.querySelector('#howto-body .howto-more');
    return { visibleRows: rows, moreOpen: more?.open ?? null, text: document.getElementById('howto-body')?.textContent?.slice(0, 80) };
  });
  console.log('howto:', JSON.stringify(howto));
  await shot(page, '02-mobile-howto');
  await page.evaluate(() => document.querySelector('#howto-overlay .panel-close, #howto-close')?.click()
    || document.getElementById('howto-overlay')?.classList.remove('on'));
  await sleep(400);
  await page.tap('#start-btn'); await sleep(1600);
  await shot(page, '03-mobile-prep');
  // 按发光塔影建霹雳炮+连弩（真点）
  for (let i = 0; i < 2; i++) {
    const ghost = await page.evaluate(() => (window.__gfGhostSpots || [])[0] || null);
    console.log('ghost', i, JSON.stringify(ghost));
    if (!ghost) break;
    await page.touchscreen.tap(ghost.x, ghost.y); await sleep(900);
    await shot(page, `04-mobile-buildsheet-${i}`);
    const card = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.build-card:not(.locked)')];
      const c = cards[0]; if (!c) return null;
      const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: c.textContent.slice(0, 30) };
    });
    console.log('card', JSON.stringify(card));
    if (card) { await page.touchscreen.tap(card.x, card.y); await sleep(900); }
  }
  await shot(page, '05-mobile-built');
  // 召唤第1波，3倍速打完进第2波布防，看险情提示+引导
  await page.evaluate(() => { window.__gearforge.scene.setSpeed?.(3); });
  const callBtn = await page.evaluate(() => {
    const b = document.getElementById('next-wave-btn'); const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.textContent };
  });
  console.log('call', JSON.stringify(callBtn));
  await page.touchscreen.tap(callBtn.x, callBtn.y);
  await sleep(6000);
  await shot(page, '06-mobile-wave1-combat');
  // 等进第2波布防（最多90秒）
  let stage = '';
  for (let i = 0; i < 45; i++) {
    await sleep(2000);
    stage = await page.evaluate(() => document.getElementById('hud')?.dataset.stage || '');
    const st = await page.evaluate(() => {
      const s = window.__gearforge?.scene?.sim?.state;
      return s ? { wave: s.wave, phase: s.phase, core: s.coreHp, gold: Math.floor(s.gold) } : null;
    });
    console.log('poll', stage, JSON.stringify(st));
    if (stage === '2a') break;
    if (st?.phase === 'prep' && st.wave === 2) break;
  }
  await sleep(800);
  const hint = await page.evaluate(() => ({
    hint: document.getElementById('hint-bar')?.textContent?.trim(),
    coach: document.getElementById('coach-card')?.classList.contains('on')
      ? document.getElementById('coach-card')?.textContent?.trim().slice(0, 80) : null,
    coachDone: localStorage.getItem('gearforge-defense:coach'),
    stage: document.getElementById('hud')?.dataset.stage,
  }));
  console.log('wave2prep:', JSON.stringify(hint));
  await shot(page, '07-mobile-wave2-prep');
  await ctx.close();
}
// ---------- 桌面 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await shot(page, '08-desktop-title');
  await page.click('#start-btn'); await sleep(1600);
  await shot(page, '09-desktop-prep');
  await ctx.close();
}
console.log('pageerrors:', JSON.stringify(errors));
await browser.close(); srv.close();
