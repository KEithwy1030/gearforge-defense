#!/usr/bin/env node
// fix-k34r16 截图+断言：隔离 dist（GF_DIST 环境变量，默认 ../dist），390x844 DSF2 + 桌面 1280x800。
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, extname, normalize } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST = process.env.GF_DIST || join(ROOT, 'dist');
const MIME = { '.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.json':'application/json','.mp3':'audio/mpeg' };
const srv = createServer((req, rsp) => { let q = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (q === '/') q = '/index.html';
  const f = normalize(join(DIST, q)); if (!existsSync(f)) { rsp.writeHead(404); rsp.end(); return; }
  rsp.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream' }); rsp.end(readFileSync(f)); });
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
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], executablePath: findExe() });
const errors = [];
async function newPage(opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(URL_, { waitUntil: 'commit', timeout: 90000 });
  await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 90000 });
  await sleep(1400);
  return { ctx, page };
}
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-k34r16-${name}.png`), timeout: 120000 });
const R = (page, ids) => page.evaluate((ids) => { const o = {}; for (const id of ids) { const el = document.getElementById(id);
  if (!el) { o[id] = null; continue; } const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
  o[id] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
    right: Math.round(r.right), bottom: Math.round(r.bottom), disp: cs.display, vis: cs.visibility,
    text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80) }; } return o; }, ids);

// ---------- 移动 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await shot(page, '01-mobile-title');
  console.log('title:', JSON.stringify(await R(page, ['start-btn'])));
  await page.tap('#mode-btn'); await sleep(600);
  await shot(page, '02-mobile-mode');
  await page.tap('#mode-close-btn'); await sleep(300);
  await page.tap('#settings-btn'); await sleep(500);
  console.log('settings lang:', JSON.stringify(await R(page, ['settings-lang-btn'])));
  await shot(page, '03-mobile-settings');
  await page.tap('#settings-close-btn'); await sleep(300);
  await page.tap('#codex-btn'); await sleep(700);
  await page.evaluate(() => window.__gearforge.hud.openCodex('towers')); await sleep(600);
  console.log('codex:', JSON.stringify(await page.evaluate(() => {
    const b = document.getElementById('codex-body'), c = document.getElementById('codex-close-btn');
    const br = b.getBoundingClientRect(), cr = c.getBoundingClientRect();
    const buy = document.querySelector('#codex-body[data-tab="towers"] .shop-buy')?.getBoundingClientRect();
    const card = document.querySelector('#codex-body[data-tab="towers"] .codex-row')?.getBoundingClientRect();
    return { bodyBottom: Math.round(br.bottom), closeY: Math.round(cr.y), overlap: br.bottom > cr.y + 1,
      mask: getComputedStyle(b).maskImage.slice(0, 60),
      cardH: card && Math.round(card.height),
      priceCenterOff: buy && card && Math.round((buy.x + buy.width / 2) - (card.x + card.width / 2)) };
  })));
  await shot(page, '04-mobile-codex-towers');
  await page.evaluate(() => { const b = document.getElementById('codex-body'); b.scrollTop = b.scrollHeight; });
  await sleep(500);
  await shot(page, '05-mobile-codex-bottom');
  await page.tap('#codex-close-btn'); await sleep(300);
  await page.tap('#start-btn'); await sleep(1600);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  await shot(page, '06-mobile-prep');
  console.log('prep:', JSON.stringify(await R(page, ['hint-bar', 'gold-canbuy', 'next-wave-btn', 'dock-build-btn'])));
  const ghost = await page.evaluate(() => (window.__gfGhostSpots || [])[0] || null);
  await page.touchscreen.tap(ghost.x, ghost.y); await sleep(700);
  await shot(page, '07-mobile-build-menu');
  const lockBox = await page.evaluate(() => { const r = document.querySelector('#build-cards .build-card[data-kind="sniper"]').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.touchscreen.tap(lockBox.x, lockBox.y); await sleep(500);
  console.log('locked toast:', JSON.stringify(await R(page, ['toast', 'build-sheet'])));
  await shot(page, '08-mobile-locked-toast');
  await sleep(2200);
  // 建冰塔+连弩，波2布防教练卡与门/底栏并行
  await page.evaluate(() => { document.querySelector('#build-cards .build-card[data-kind="cryo"]')?.click(); });
  await sleep(400);
  await page.evaluate(() => { const st = window.__gearforge.state; st.gold = 400; st.wave = 2; st.phase = 'prep';
    localStorage.removeItem('gearforge-defense:coach');
    window.__gearforge.hud.renderState(st); });
  await sleep(900);
  console.log('wave2:', JSON.stringify(await R(page, ['coach-card', 'hint-bar', 'gate-btns', 'dock-build-btn', 'next-wave-btn', 'skill-overload-btn'])));
  await shot(page, '09-mobile-wave2-coach-gates');
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'combat'; st.wave = 2;
    window.__gearforge.hud.renderState(st); window.__gearforge.scene.setPaused(false); });
  await sleep(3500);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  await shot(page, '10-mobile-battle');
  await ctx.close();
}
// ---------- 桌面 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await shot(page, '11-desktop-title');
  await page.click('#start-btn'); await sleep(1600);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  console.log('desktop bottom:', JSON.stringify(await R(page, ['bottom-bar', 'next-wave-btn', 'spend-dock', 'gold-canbuy'])));
  await shot(page, '12-desktop-prep');
  await page.evaluate(() => { window.__gearforge.scene.setPaused(false);
    document.getElementById('next-wave-btn').click(); });
  await sleep(6000);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  await shot(page, '13-desktop-battle-leftedge');
  await ctx.close();
}
console.log('pageerrors:', JSON.stringify(errors));
await browser.close();
srv.close();
