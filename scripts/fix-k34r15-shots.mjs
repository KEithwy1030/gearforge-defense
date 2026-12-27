#!/usr/bin/env node
// fix-k34r15 截图+断言：本地 dist，390x844 DSF2 + 桌面 1280x800。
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
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-k34r15-${name}.png`), timeout: 120000 });
const R = (page, ids) => page.evaluate((ids) => { const o = {}; for (const id of ids) { const el = document.getElementById(id);
  if (!el) { o[id] = null; continue; } const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
  o[id] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
    right: Math.round(r.right), bottom: Math.round(r.bottom), disp: cs.display, vis: cs.visibility,
    opacity: cs.opacity, text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 70),
    scrollW: el.scrollWidth, clientW: el.clientWidth }; } return o; }, ids);

// ---------- 移动 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.tap('#start-btn'); await sleep(1600);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  // 10 布防首屏二选一：提示在场金币条让开
  console.log('prep hint/gold:', JSON.stringify(await R(page, ['hint-bar', 'gold-canbuy'])));
  await shot(page, '01-mobile-prep-hint-only');
  // 1 发光塔影真点（塔身视觉中心）开建塔菜单
  const ghost = await page.evaluate(() => (window.__gfGhostSpots || [])[0] || null);
  console.log('ghost spot:', JSON.stringify(ghost));
  await page.touchscreen.tap(ghost.x, ghost.y); await sleep(700);
  console.log('ghost tap build sheet on:', await page.evaluate(() =>
    document.getElementById('build-sheet').classList.contains('on')));
  await shot(page, '02-mobile-build-menu-locked');
  // 4/5 锁定卡真点：小 toast 置顶不遮棋盘
  const lockBox = await page.evaluate(() => { const r = document.querySelector('#build-cards .build-card[data-kind="sniper"]').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, disabled: document.querySelector('#build-cards .build-card[data-kind="sniper"]').disabled }; });
  console.log('locked card box:', JSON.stringify(lockBox));
  await page.touchscreen.tap(lockBox.x, lockBox.y); await sleep(500);
  console.log('locked toast:', JSON.stringify(await R(page, ['toast'])));
  await shot(page, '03-mobile-locked-toast');
  await sleep(2200);
  console.log('locked toast after 2.2s on:', await page.evaluate(() =>
    document.getElementById('toast').classList.contains('on')));
  await page.evaluate(() => window.__gearforge.hud.closeSheets()); await sleep(300);
  // 关提示后金币条回来（二选一另一面）
  await page.evaluate(() => window.__gearforge.hud.hideHint()); await sleep(400);
  console.log('after hint close gold:', JSON.stringify(await R(page, ['gold-canbuy'])));
  await shot(page, '04-mobile-prep-gold-only');
  // 9 边缘列建塔
  const edgeCell = await page.evaluate(() => {
    const st = window.__gearforge.state; st.gold = 999;
    window.__gearforge.hud.renderState(st);
    for (let c = 0; c < 14; c++) {
      window.__gearforge.hud.onCell(c, 0);
      if (document.getElementById('build-sheet').classList.contains('on')) return [c, 0];
    }
    return null;
  });
  console.log('edge cell:', JSON.stringify(edgeCell));
  await sleep(300);
  await page.evaluate(() => document.querySelector('#build-cards .build-card[data-kind="mortar"]')?.click());
  await page.evaluate(() => window.__gearforge.scene.setPaused(false));
  await sleep(1100);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  await shot(page, '05-mobile-edge-tower');
  // 2/5 波2战斗底栏（雷符试锋卡+真图标徽+可成角标）
  await page.evaluate(() => { const st = window.__gearforge.state;
    st.wave = 2; st.phase = 'combat'; st.gold = 999; st.enemiesRemaining = 20;
    window.__gearforge.hud.renderState(st); });
  await sleep(500);
  console.log('wave2 bottom:', JSON.stringify(await page.evaluate(() =>
    [...document.querySelectorAll('#skill-btns .skill-btn')].map((b) => {
      const r = b.getBoundingClientRect();
      return `${b.id}:${Math.round(r.x)}..${Math.round(r.right)} sw=${b.scrollWidth}/${b.clientWidth} name=${b.querySelector('span[id]')?.textContent} badge=${b.querySelector('.one-note')?.className}`;
    }))));
  console.log('dock dots:', JSON.stringify(await page.evaluate(() =>
    [...document.querySelectorAll('.dock-btn')].map((b) => {
      const r = b.getBoundingClientRect(); const d = b.querySelector('.dot')?.getBoundingClientRect();
      return `${b.id}:${Math.round(r.x)}..${Math.round(r.right)} dot=${d ? Math.round(d.x) + '..' + Math.round(d.right) + ',' + Math.round(d.y) : '-'}`;
    }))));
  await shot(page, '06-mobile-wave2-bottom');
  // 2 波10五卡
  await page.evaluate(() => { const st = window.__gearforge.state;
    st.wave = 10; st.phase = 'combat'; st.enemiesRemaining = 18; st.resonanceCharges = 2; st.resonanceLeft = 0;
    window.__gearforge.hud.renderState(st); });
  await sleep(500);
  console.log('wave10 cards:', JSON.stringify(await page.evaluate(() =>
    [...document.querySelectorAll('#skill-btns .skill-btn')].map((b) => {
      const r = b.getBoundingClientRect();
      return `${b.id}:${Math.round(r.x)}..${Math.round(r.right)} sw=${b.scrollWidth}/${b.clientWidth}`;
    }))));
  await shot(page, '07-mobile-wave10-bottom');
  // 3 波后横幅+toast+提示排队同屏只一个
  await page.evaluate(() => {
    const hud = window.__gearforge.hud;
    hud.banner('第 1 波打完 · 漏敌5只 · +13 金');
    hud.deps.toast('熔炉产金 +20 金');
    hud.showHint('进阶提示排队后到', 4000);
  });
  await sleep(450);
  console.log('banner moment:', JSON.stringify(await page.evaluate(() => ({
    banner: document.getElementById('wave-banner').classList.contains('on'),
    toastOn: document.getElementById('toast').classList.contains('on'),
    toastVis: getComputedStyle(document.getElementById('toast')).visibility,
    hintOn: document.getElementById('hint-bar').classList.contains('on'),
  }))));
  await shot(page, '08-mobile-wave-banner-only');
  await sleep(1750);
  console.log('after banner toast queued shows:', JSON.stringify(await R(page, ['toast'])));
  await shot(page, '09-mobile-queued-toast');
  await sleep(2300);
  // 6 机缘卡收高补图不压乙门
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'eventChoice';
    st.pendingEventChoice = ['scrapAuction', 'shortcutCollapse'];
    window.__gearforge.hud.showEventChoice(['scrapAuction', 'shortcutCollapse']); });
  await sleep(600);
  console.log('event:', JSON.stringify(await page.evaluate(() => {
    const sc = window.__gearforge.scene;
    const t = document.getElementById('event-title').getBoundingClientRect();
    const c = document.getElementById('event-cards').getBoundingClientRect();
    const card = document.querySelector('.event-card').getBoundingClientRect();
    return { titleY: Math.round(t.y), titleH: Math.round(t.height),
      cardsTop: Math.round(c.top), cardsBottom: Math.round(c.bottom), cardH: Math.round(card.height),
      gateYiY: Math.round(sc.oy + sc.py(7, 4)), cell: sc.cell };
  })));
  await shot(page, '10-mobile-event-cards');
  await page.evaluate(() => document.querySelector('.event-card')?.click()); await sleep(400);
  // 7/5 图鉴塔卡+敌人小图
  await page.evaluate(() => window.__gearforge.hud.openCodex('towers')); await sleep(600);
  console.log('codex towers:', JSON.stringify(await page.evaluate(() =>
    [...document.querySelectorAll('#codex-body .codex-row')].slice(0, 4).map((r) => {
      const b = r.getBoundingClientRect();
      return `${Math.round(b.width)}x${Math.round(b.height)} ds=${r.querySelector('.ds')?.textContent.replace(/\n/g, ' / ')}`;
    }))));
  await shot(page, '11-mobile-codex-towers');
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '敌人')?.click());
  await sleep(500); await shot(page, '12-mobile-codex-enemies');
  await page.evaluate(() => document.getElementById('codex-close-btn')?.click()); await sleep(300);
  // 8 工坊末卡横跨
  await page.evaluate(() => { const st = window.__gearforge.state;
    st.wave = 3; st.phase = 'prep'; st.gold = 999; window.__gearforge.hud.renderState(st);
    document.getElementById('workshop-btn')?.click(); });
  await sleep(600);
  console.log('workshop cards:', JSON.stringify(await page.evaluate(() =>
    [...document.querySelectorAll('#build-cards .build-card')].map((b) => {
      const r = b.getBoundingClientRect(); return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}w`;
    }))));
  await page.evaluate(() => { document.getElementById('build-sheet').scrollTop = 9999; });
  await sleep(400); await shot(page, '13-mobile-workshop-bottom');
  await ctx.close();
}
// ---------- 桌面 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await page.click('#start-btn'); await sleep(1600);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  console.log('desktop prep hint/gold/dock:', JSON.stringify(await R(page, ['hint-bar', 'gold-canbuy', 'spend-dock', 'bottom-bar'])));
  await shot(page, '14-desktop-prep');
  await page.evaluate(() => window.__gearforge.hud.hideHint()); await sleep(400);
  console.log('desktop gold only:', JSON.stringify(await R(page, ['gold-canbuy', 'codex-hud-btn'])));
  await shot(page, '15-desktop-gold-oneline');
  const ghost = await page.evaluate(() => (window.__gfGhostSpots || [])[0] || null);
  console.log('desktop ghost:', JSON.stringify(ghost));
  await page.mouse.click(ghost.x, ghost.y); await sleep(700);
  console.log('desktop ghost click build sheet on:', await page.evaluate(() =>
    document.getElementById('build-sheet').classList.contains('on')));
  await shot(page, '16-desktop-build-menu');
  await page.evaluate(() => window.__gearforge.hud.closeSheets()); await sleep(300);
  await page.evaluate(() => window.__gearforge.hud.openCodex('towers')); await sleep(600);
  await shot(page, '17-desktop-codex-towers');
  await page.evaluate(() => document.getElementById('codex-close-btn')?.click()); await sleep(300);
  await page.evaluate(() => { const st = window.__gearforge.state;
    st.wave = 10; st.phase = 'combat'; st.gold = 999; st.enemiesRemaining = 18;
    st.resonanceCharges = 2; st.resonanceLeft = 0; window.__gearforge.hud.renderState(st); });
  await sleep(500);
  console.log('desktop combat dock/bottom:', JSON.stringify(await R(page, ['spend-dock', 'bottom-bar', 'gold-canbuy'])));
  await shot(page, '18-desktop-combat-bottom');
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'eventChoice';
    st.pendingEventChoice = ['apprentice', 'heartgearResonance'];
    window.__gearforge.hud.showEventChoice(['apprentice', 'heartgearResonance']); });
  await sleep(600); await shot(page, '19-desktop-event-cards');
  await page.evaluate(() => document.querySelector('.event-card')?.click()); await sleep(300);
  await page.evaluate(() => { const st = window.__gearforge.state;
    st.wave = 3; st.phase = 'prep'; window.__gearforge.hud.renderState(st);
    document.getElementById('workshop-btn')?.click(); });
  await sleep(600);
  console.log('desktop workshop cards:', JSON.stringify(await page.evaluate(() =>
    [...document.querySelectorAll('#build-cards .build-card')].map((b) => {
      const r = b.getBoundingClientRect(); return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}w`;
    }))));
  await shot(page, '20-desktop-workshop');
  await ctx.close();
}
console.log('pageerrors:', errors.length, errors.join(' | '));
await browser.close(); srv.close();
