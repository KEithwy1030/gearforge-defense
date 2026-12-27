#!/usr/bin/env node
// fix-k34r15 复拍：DSF1 快速抓 toast/横幅瞬时态 + 图鉴/底栏复查。
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, extname, normalize } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MIME = { '.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2' };
const srv = createServer((req, rsp) => { let q = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (q === '/') q = '/index.html';
  const f = normalize(join(ROOT, 'dist', q)); if (!existsSync(f)) { rsp.writeHead(404); rsp.end(); return; }
  rsp.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream' }); rsp.end(readFileSync(f)); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${srv.address().port}/?lang=zh`;
const chromium = await (async () => { try { return (await import('playwright')).chromium; }
  catch { return createRequire(join(homedir(), 'workspace/tmp-geoseen-share/package.json'))('playwright').chromium; } })();
function findExe() { const base = join(homedir(), '.cache/ms-playwright');
  if (!existsSync(base)) return undefined;
  for (const d of readdirSync(base).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
    const exe = join(base, d, 'chrome-linux64/chrome'); if (existsSync(exe)) return exe; } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], executablePath: findExe(),
  proxy: (() => { try { const u = new URL(process.env.https_proxy); return { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: '127.0.0.1,localhost' }; } catch { return undefined; } })() });
const errors = [];
async function newPage(opts) { const ctx = await browser.newContext(opts); const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
  await page.goto(URL_, { waitUntil: 'commit', timeout: 90000 });
  await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 60000 });
  await sleep(900); return { ctx, page }; }
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-k34r15-${name}.png`), timeout: 60000 });

{ const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.tap('#start-btn'); await sleep(1300);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  const ghost = await page.evaluate(() => (window.__gfGhostSpots || [])[0]);
  await page.touchscreen.tap(ghost.x, ghost.y); await sleep(450);
  console.log('ghost sheet on:', await page.evaluate(() => document.getElementById('build-sheet').classList.contains('on')));
  const lockBox = await page.evaluate(() => { const r = document.querySelector('.build-card[data-kind="sniper"]').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.touchscreen.tap(lockBox.x, lockBox.y); await sleep(250);
  console.log('locked toast:', JSON.stringify(await page.evaluate(() => { const el = document.getElementById('toast');
    const r = el.getBoundingClientRect();
    return { on: el.classList.contains('on'), x: Math.round(r.x), y: Math.round(r.y),
      w: Math.round(r.width), h: Math.round(r.height), text: el.textContent }; })));
  await shot(page, '03-mobile-locked-toast');
  await sleep(2100);
  console.log('toast gone after ~2.3s:', await page.evaluate(() => !document.getElementById('toast').classList.contains('on')));
  await page.evaluate(() => window.__gearforge.hud.closeSheets()); await sleep(250);
  // 横幅+toast+提示排队
  await page.evaluate(() => { const hud = window.__gearforge.hud;
    hud.banner('第 1 波打完 · 漏敌5只 · +13 金');
    hud.deps.toast('熔炉产金 +20 金');
    hud.showHint('进阶提示排队后到', 4000); });
  await sleep(300);
  console.log('banner moment:', JSON.stringify(await page.evaluate(() => ({
    banner: document.getElementById('wave-banner').classList.contains('on'),
    toastOn: document.getElementById('toast').classList.contains('on'),
    hintOn: document.getElementById('hint-bar').classList.contains('on') }))));
  await shot(page, '08-mobile-wave-banner-only');
  await sleep(1500);
  console.log('queued toast after banner:', JSON.stringify(await page.evaluate(() => {
    const el = document.getElementById('toast'); return { on: el.classList.contains('on'), text: el.textContent }; })));
  await shot(page, '09-mobile-queued-toast');
  await sleep(2200);
  console.log('queued hint after toast:', JSON.stringify(await page.evaluate(() => {
    const el = document.getElementById('hint-bar'); return { on: el.classList.contains('on'), text: el.textContent }; })));
  // 图鉴塔卡不重叠
  await page.evaluate(() => window.__gearforge.hud.openCodex('towers')); await sleep(500);
  console.log('codex rows:', JSON.stringify(await page.evaluate(() =>
    [...document.querySelectorAll('#codex-body .codex-row')].map((r) => {
      const b = r.getBoundingClientRect();
      return `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)}x${Math.round(b.height)} ds=${r.querySelector('.ds')?.textContent.replace(/\n/g, ' / ')}`;
    }))));
  await shot(page, '11-mobile-codex-towers');
  await page.evaluate(() => document.getElementById('codex-close-btn')?.click()); await sleep(250);
  // 波3布防底栏共鸣副字 + 快花牌不压门
  await page.evaluate(() => { const st = window.__gearforge.state;
    st.wave = 3; st.phase = 'prep'; st.gold = 999; st.resonanceCharges = 2; st.resonanceLeft = 0;
    window.__gearforge.hud.renderState(st); });
  await sleep(500);
  console.log('wave3 prep bottom:', JSON.stringify(await page.evaluate(() => ({
    cards: [...document.querySelectorAll('#skill-btns .skill-btn')].map((b) => {
      const r = b.getBoundingClientRect(); return `${b.id}:${Math.round(r.x)}..${Math.round(r.right)} sw=${b.scrollWidth}/${b.clientWidth}`; }),
    rail: (() => { const el = document.getElementById('spend-rail'); const r = el.getBoundingClientRect();
      return `${Math.round(r.x)}..${Math.round(r.right)}`; })(),
    gates: (() => { const el = document.getElementById('gate-btns'); const r = el.getBoundingClientRect();
      return `${Math.round(r.x)}..${Math.round(r.right)} vis=${getComputedStyle(el).visibility}`; })(),
  }))));
  await shot(page, '21-mobile-wave3-prep-bottom');
  await ctx.close(); }

{ const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await page.click('#start-btn'); await sleep(1300);
  await page.evaluate(() => { window.__gearforge.scene.setPaused(true);
    window.__gearforge.hud.hideHint(); });
  await sleep(350);
  console.log('desktop gold expanded:', JSON.stringify(await page.evaluate(() => {
    const el = document.getElementById('gold-canbuy'); const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      text: el.textContent, sw: el.scrollWidth, cw: el.clientWidth }; })));
  await shot(page, '15-desktop-gold-oneline');
  await page.evaluate(() => window.__gearforge.hud.openCodex('towers')); await sleep(500);
  await shot(page, '17-desktop-codex-towers');
  await ctx.close(); }
console.log('pageerrors:', errors.length, errors.join(' | '));
await browser.close(); srv.close();
