#!/usr/bin/env node
// fix-k34r9 截图：本地 dist，390x844 DSF2 + 桌面 1280x800，亲眼验收用。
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
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-k34r9-${name}.png`) });

// r9 mini：终版加载进度条/须知关系句/金币小签收起
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.route('**/assets/*.png', async (route) => { await sleep(4000); route.continue().catch(() => {}); });
  await page.goto(URL_, { waitUntil: 'commit', timeout: 90000 });
  await sleep(2200);
  await shot(page, '00-mobile-loading');
  console.log('loading:', await page.evaluate(() => { const b = document.getElementById('start-btn'); const tr = document.querySelector('.load-track'); return b?.textContent + ' disabled=' + b?.disabled + ' track=' + (tr ? getComputedStyle(tr).display : 'none'); }));
  await ctx.close();
}
{
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.tap('#howto-btn'); await sleep(600);
  await page.evaluate(() => document.querySelector('#howto-body details summary')?.click());
  await sleep(500);
  await shot(page, '05b-mobile-howto-open');
  await page.tap('#howto-close-btn'); await sleep(400);
  await page.tap('#start-btn'); await sleep(6500);
  console.log('chip:', await page.evaluate(() => { const c = document.getElementById('gold-canbuy'); return c?.className + ' ' + c?.textContent; }));
  await shot(page, '07-mobile-prep');
  await ctx.close();
}
console.log('pageerrors:', errors.length, errors.join(' | '));
await browser.close(); srv.close();
