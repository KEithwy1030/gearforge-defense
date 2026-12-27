#!/usr/bin/env node
// fix-k34r14 截图：本地 dist，390x844 DSF2 + 桌面 1280x800，亲眼验收用。
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, extname, normalize } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MIME = { '.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.json':'application/json','.mp3':'audio/mpeg' };
const srv = createServer((req, rsp) => { let q = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (q === '/') q = '/index.html';
  const f = normalize(join(ROOT, 'dist', q)); if (!existsSync(f)) { rsp.writeHead(404); rsp.end(); return; }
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
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], executablePath: findExe(),
  proxy: (() => { try { const u = new URL(process.env.https_proxy); return { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: '127.0.0.1,localhost' }; } catch { return undefined; } })() });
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
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-k34r14-${name}.png`), timeout: 120000 });
const R = (page, ids) => page.evaluate((ids) => { const o = {}; for (const id of ids) { const el = document.getElementById(id);
  if (!el) { o[id] = null; continue; } const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
  o[id] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
    right: Math.round(r.right), bottom: Math.round(r.bottom), disp: cs.display, vis: cs.visibility,
    text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
    scrollW: el.scrollWidth, clientW: el.clientWidth }; } return o; }, ids);
const cards = (page) => page.evaluate(() => [...document.querySelectorAll('#skill-btns .skill-btn')]
  .map((b) => { const r = b.getBoundingClientRect();
    return `${b.id}:${Math.round(r.x)},${Math.round(r.width)}w,right=${Math.round(r.right)},sw=${b.scrollWidth},cw=${b.clientWidth}`; }));


{
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.tap('#codex-btn'); await sleep(600);
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '塔')?.click());
  await sleep(500); await shot(page, '03-mobile-codex-towers');
  await page.tap('#codex-close-btn'); await sleep(300);
  await page.tap('#start-btn'); await sleep(1500);
  await page.evaluate(() => { window.__gearforge.scene.setPaused(true);
    const st = window.__gearforge.state; st.wave = 10; st.phase = 'combat'; st.gold = 999;
    st.enemiesRemaining = 18; st.resonanceCharges = 2; st.resonanceLeft = 0;
    window.__gearforge.hud.renderState(st); });
  await sleep(600);
  console.log('rail:', JSON.stringify(await R(page, ['spend-rail', 'quick-spend-btn'])));
  console.log('cards:', await cards(page));
  await shot(page, '07-mobile-combat-bottom');
  await page.screenshot({ path: join(ROOT, 'shots/fix-k34r14-07b-mobile-bottom-zoom.png'),
    clip: { x: 0, y: 640, width: 390, height: 204 }, timeout: 120000 });
  await ctx.close();
}
console.log('pageerrors:', errors.length, errors.join(' | '));
await browser.close(); srv.close();
