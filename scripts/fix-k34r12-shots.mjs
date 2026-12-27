#!/usr/bin/env node
// fix-k34r12 截图：本地 dist，390x844 DSF2 + 桌面 1280x800，亲眼验收用。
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
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-k34r12-${name}.png`) });
const measure = (page, label) => page.evaluate((label) => {
  const R = (id) => { const el = document.getElementById(id); if (!el) return null;
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      right: Math.round(r.right), bottom: Math.round(r.bottom), disp: cs.display, vis: cs.visibility,
      text: (el.textContent || '').trim().slice(0, 50) }; };
  const overlap = (a, b) => !!a && !!b && a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom;
  const hint = R('hint-bar'), gateA = R('gate-a-btn'), gateB = R('gate-b-btn'), dock = R('spend-dock'),
    skill = R('skill-overload-btn'), coach = R('coach-card'), bar = R('bottom-bar');
  return { label, stage: document.getElementById('hud')?.dataset.stage, hint, gateA, gateB, dock, skill, coach, bar,
    hintGateOverlap: overlap(hint, gateA) || overlap(hint, gateB),
    dockSkillOverlap: overlap(dock, skill),
    board: window.__gearforge.scene.layoutInfo };
}, label).then((m) => console.log('MEASURE', JSON.stringify(m)));

// 加载中：无缝底图 + 备战按钮圆角
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.route('**/assets/*.png', async (route) => { await sleep(3500); route.continue().catch(() => {}); });
  await page.goto(URL_, { waitUntil: 'commit', timeout: 90000 });
  await sleep(1600);
  await shot(page, '00-mobile-loading');
  console.log('loading:', await page.evaluate(() => { const b = document.getElementById('start-btn');
    return b?.textContent + ' radius=' + getComputedStyle(b).borderRadius; }));
  await ctx.close();
}
// 移动
{
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await shot(page, '01-mobile-title');
  await page.tap('#codex-btn'); await sleep(600);
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '枢币铺子')?.click());
  await sleep(500); await shot(page, '02-mobile-codex-shop');
  console.log('shop btns:', await page.evaluate(() => [...document.querySelectorAll('.shop-buy')].slice(0, 8)
    .map((b) => `${b.textContent}:${b.scrollWidth}<=${b.clientWidth}`)));
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '收藏图鉴')?.click());
  await sleep(500); await shot(page, '02b-mobile-codex-unlocks');
  console.log('unlock btns:', await page.evaluate(() => [...document.querySelectorAll('.shop-buy')].slice(0, 8)
    .map((b) => `${b.textContent}:${b.scrollWidth}<=${b.clientWidth}`)));
  console.log('codex rows:', await page.evaluate(() => [...document.querySelectorAll('.codex-row')].slice(0, 3)
    .map((r) => Math.round(r.getBoundingClientRect().height))));
  await page.tap('#codex-close-btn'); await sleep(300);
  await page.tap('#howto-btn'); await sleep(500);
  await page.evaluate(() => { const d = document.querySelector('.howto-more'); if (d) d.open = true;
    document.getElementById('howto-body').scrollTop = 9999; });
  await sleep(500); await shot(page, '03-mobile-howto-advanced');
  await page.tap('#howto-close-btn'); await sleep(300);
  await page.tap('#start-btn'); await sleep(1500);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  await shot(page, '04-mobile-prep');
  await page.screenshot({ path: join(ROOT, 'shots/fix-k34r12-04b-mobile-gate-zoom.png'),
    clip: { x: 40, y: 240, width: 310, height: 260 } });
  // 建塔后召唤进波1战斗：看合并底栏 + 绝技已备弹窗自动消失
  const ghostPt = await page.evaluate(() => { const sc = window.__gearforge.scene;
    return { x: sc.ox + sc.px(9, 3), y: sc.oy + sc.py(9, 3) }; });
  await page.touchscreen.tap(ghostPt.x, ghostPt.y); await sleep(700);
  await page.evaluate(() => document.querySelector('#build-cards .build-card[data-kind="mortar"]')?.click());
  await sleep(600);
  await page.evaluate(() => window.__gearforge.scene.setPaused(false));
  await page.tap('#next-wave-btn'); await sleep(4200);
  await shot(page, '05-mobile-wave1-combat');
  await measure(page, 'wave1-combat');
  console.log('coach on:', await page.evaluate(() => document.getElementById('coach-card')?.classList.contains('on')
    + ' ' + document.getElementById('coach-title')?.textContent));
  await sleep(6800);
  console.log('coach after 6.8s (auto-hide):', await page.evaluate(() =>
    document.getElementById('coach-card')?.classList.contains('on')));
  await shot(page, '05b-mobile-wave1-after-coach');
  // 波2布防新到提示与门筹码同行
  await page.evaluate(() => { const st = window.__gearforge.state; st.wave = 2; st.phase = 'prep';
    window.__gearforge.hud.renderState(st); });
  await sleep(600); await shot(page, '06a-mobile-wave2a-coach');
  await page.evaluate(() => document.querySelector('#coach-skip')?.click()); await sleep(600);
  await shot(page, '06-mobile-wave2a-hint-gates');
  await measure(page, 'wave2a-hint');
  // 机缘2选1：先放提示，再开卡，提示不应遮卡
  await page.evaluate(() => { window.__gearforge.hud.showHint('新到：甲乙门开门多赏金，全塔淬火涨杀伤', 8000);
    const st = window.__gearforge.state; st.phase = 'eventChoice';
    st.pendingEventChoice = ['scrapAuction', 'shortcutCollapse'];
    window.__gearforge.hud.showEventChoice(['scrapAuction', 'shortcutCollapse']); });
  await sleep(600); await shot(page, '07-mobile-event-cards');
  console.log('event hint vis:', await page.evaluate(() => getComputedStyle(document.getElementById('hint-bar')).visibility
    + ' cards=' + [...document.querySelectorAll('.event-card')].map((c) => c.textContent.trim().replace(/\s+/g, '/'))));
  await page.evaluate(() => document.querySelector('.event-card')?.click()); await sleep(500);
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'prep'; st.pendingEventChoice = null; });
  // 续命 + 分享标题字体
  await page.evaluate(() => { window.__gearforge.hud.showRevive(); });
  await sleep(500); await shot(page, '08-mobile-revive');
  await page.evaluate(() => { document.getElementById('revive-overlay').classList.remove('on');
    document.getElementById('share-title').textContent = '请人援手 · 分享续命';
    document.getElementById('share-body').textContent = '请人援手：把游戏分享给朋友，分享完成后机关枢回8点、场上傀儡荡平、再补100金。取消分享，不续命。';
    document.getElementById('share-overlay').classList.add('on'); });
  await sleep(500); await shot(page, '08b-mobile-share-title');
  await page.evaluate(() => document.getElementById('share-overlay').classList.remove('on'));
  // 收局大数字枢币行一行完整 + 半角冒号已全角（DOM 实测长行）
  await page.evaluate(() => {
    document.getElementById('settlement-title').textContent = '机关枢已停转';
    document.getElementById('settlement-body').innerHTML =
      '<div>倒在第 20 波</div><div>漏过去的是：铁甲傀儡×19 · 疾行傀儡×11</div>'
      + '<div class="cores-line">战中168+余金1234折30+功名120=共318枢币</div>'
      + '<div>枢币：318 · 收藏 20/35</div>';
    document.getElementById('settlement-overlay').classList.add('on'); });
  await sleep(500); await shot(page, '09-mobile-settlement-big');
  console.log('cores line:', await page.evaluate(() => { const el = document.querySelector('.cores-line');
    return `${el.textContent} scrollW=${el.scrollWidth} clientW=${el.clientWidth}`; }));
  await ctx.close();
}
// 桌面
{
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await shot(page, '10-desktop-title');
  await page.click('#codex-btn'); await sleep(600);
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '收藏图鉴')?.click());
  await sleep(500); await shot(page, '11-desktop-codex-unlocks');
  await page.click('#codex-close-btn'); await sleep(300);
  await page.click('#start-btn'); await sleep(1500);
  await shot(page, '12-desktop-prep');
  await page.screenshot({ path: join(ROOT, 'shots/fix-k34r12-12b-desktop-gate-zoom.png'),
    clip: { x: 380, y: 120, width: 520, height: 340 } });
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'eventChoice';
    st.pendingEventChoice = ['scrapAuction', 'shortcutCollapse'];
    window.__gearforge.hud.showEventChoice(['scrapAuction', 'shortcutCollapse']); });
  await sleep(600); await shot(page, '13-desktop-event-cards');
  await page.evaluate(() => document.querySelector('.event-card')?.click()); await sleep(400);
  await page.evaluate(() => { const st = window.__gearforge.state; st.wave = 2; st.phase = 'prep';
    window.__gearforge.hud.renderState(st); });
  await sleep(600); await shot(page, '14-desktop-wave2-bottombar');
  await ctx.close();
}
console.log('pageerrors:', errors.length, errors.join(' | '));
await browser.close();
srv.close();
