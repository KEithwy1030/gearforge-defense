#!/usr/bin/env node
// fix-k34r17 截图+断言：隔离 dist（GF_DIST），390x844 DSF2 + 桌面 1280x800。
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
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-k34r17-${name}.png`), timeout: 180000 });
const R = (page, ids) => page.evaluate((ids) => { const o = {}; for (const id of ids) { const el = document.getElementById(id);
  if (!el) { o[id] = null; continue; } const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
  o[id] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
    right: Math.round(r.right), bottom: Math.round(r.bottom), disp: cs.display, vis: cs.visibility,
    text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 90) }; } return o; }, ids);
const BOTTOM = ['dock-build-btn','dock-upgrade-btn','gate-a-btn','gate-b-btn','next-wave-btn',
  'skill-overload-btn','global-oc-btn','skill-arc-btn','workshop-btn','resonance-btn'];

// ---------- 移动 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.tap('#codex-btn'); await sleep(600);
  await page.evaluate(() => window.__gearforge.hud.openCodex('towers')); await sleep(600);
  console.log('codex-towers:', JSON.stringify(await page.evaluate(() => {
    const p = document.querySelector('#codex-overlay .panel').getBoundingClientRect();
    const c = document.getElementById('codex-close-btn').getBoundingClientRect();
    return { panelH: Math.round(p.height), panelBottom: Math.round(p.bottom), closeBottom: Math.round(c.bottom) };
  })));
  await shot(page, '01-mobile-codex-towers');
  await page.evaluate(() => window.__gearforge.hud.openCodex('relics')); await sleep(500);
  await shot(page, '02-mobile-codex-relics');
  await page.evaluate(() => window.__gearforge.hud.openCodex('feats')); await sleep(500);
  await shot(page, '03-mobile-codex-feats');
  await page.tap('#codex-close-btn'); await sleep(300);
  await page.tap('#start-btn'); await sleep(1600);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  console.log('prep-w1 bottom:', JSON.stringify(await R(page, BOTTOM)));
  console.log('prep-w1 top:', JSON.stringify(await R(page, ['speed-btn','mute-btn','hint-bar'])));
  await shot(page, '04-mobile-prep-w1-bottom');
  const ghost = await page.evaluate(() => (window.__gfGhostSpots || [])[0] || null);
  await page.touchscreen.tap(ghost.x, ghost.y); await sleep(700);
  console.log('build-sheet:', JSON.stringify(await R(page, ['build-sheet','build-title'])));
  await shot(page, '05-mobile-build-sheet');
  const lockBox = await page.evaluate(() => { const r = document.querySelector('#build-cards .build-card[data-kind="sniper"]').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.touchscreen.tap(lockBox.x, lockBox.y); await sleep(350);
  console.log('locked:', JSON.stringify(await page.evaluate(() => {
    const card = document.querySelector('#build-cards .build-card[data-kind="sniper"]');
    const t = document.getElementById('toast'); const r = t.getBoundingClientRect();
    return { shake: card.classList.contains('shake'), toast: t.textContent.trim(),
      toastY: Math.round(r.y), toastVis: getComputedStyle(t).visibility, toastOp: getComputedStyle(t).opacity };
  })));
  await shot(page, '06-mobile-locked-shake-toast');
  await sleep(800);
  // 建霹雳炮后补塔提示提前出现
  await page.evaluate(() => { document.querySelector('#build-cards .build-card[data-kind="mortar"]')?.click(); });
  await sleep(700);
  console.log('after-1tower hint:', JSON.stringify(await R(page, ['hint-bar'])));
  await shot(page, '07-mobile-second-tower-hint');
  // 工坊图标
  await page.evaluate(() => document.getElementById('workshop-btn').click()); await sleep(600);
  await shot(page, '08-mobile-workshop');
  await page.evaluate(() => document.getElementById('build-close').click()); await sleep(400);
  // 波1战斗底栏位置固定
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'combat'; st.wave = 1;
    window.__gearforge.hud.renderState(st); });
  await sleep(500);
  console.log('combat-w1 bottom:', JSON.stringify(await R(page, BOTTOM)));
  await shot(page, '09-mobile-combat-w1-bottom');
  // 波2布防教练窄条不盖机关枢（右下枢列 x>285）
  await page.evaluate(() => { const st = window.__gearforge.state; st.gold = 400; st.wave = 2; st.phase = 'prep';
    localStorage.removeItem('gearforge-defense:coach');
    window.__gearforge.hud.renderState(st); });
  await sleep(900);
  console.log('wave2 coach:', JSON.stringify(await R(page, ['coach-card','hint-bar'])));
  await shot(page, '10-mobile-wave2-coach-strip');
  // 机缘卡缩小 + 底栏建塔/进阶不撤
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'eventChoice'; st.wave = 4;
    st.pendingEventChoice = ['scrapAuction','shortcutCollapse'];
    window.__gearforge.hud.renderState(st); });
  await sleep(700);
  console.log('event:', JSON.stringify(await R(page, ['event-cards','dock-build-btn','dock-upgrade-btn','next-wave-btn'])));
  await shot(page, '11-mobile-event-cards');
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'prep'; st.pendingEventChoice = null;
    document.getElementById('event-overlay').classList.remove('on');
    window.__gearforge.hud.renderState(st); });
  await sleep(600);
  console.log('wave4 arc:', JSON.stringify(await R(page, ['skill-arc-btn','hint-bar'])));
  await shot(page, '12-mobile-wave4-arc-trial-end');
  // 边缘塔位射程圈不切（右边缘可建格）
  await page.evaluate(() => { window.__gearforge.hud.onCell(11, 8); });
  await sleep(900);
  console.log('edge sheet:', JSON.stringify(await R(page, ['build-sheet'])));
  await shot(page, '13-mobile-edge-range');
  await page.evaluate(() => window.__gearforge.hud.closeSheets()); await sleep(500);
  // 收局新启封本物图（注入与 main 相同结构验版式）
  await page.evaluate(() => {
    document.getElementById('settlement-title').textContent = '机关枢已停转';
    document.getElementById('settlement-body').innerHTML =
      '<div class="gf-settle-card"><div class="gf-desperate">绝境反杀：0 次</div>'
      + '<div class="gf-next">下一件启封：<span class="nowrap">每日机缘+盘缠遗物</span>，<span class="keep">还差1局</span></div>'
      + '<div class="gf-track"><div class="gf-fill" style="width:50%"></div></div></div>'
      + '<div>倒在第 3 波</div>'
      + '<div class="leaked-line">漏过去的是：疾行傀儡×16 · 铁甲傀儡×22 · 分裂陶罐×2 · 飞蜂傀儡×4</div>'
      + '<div style="background:linear-gradient(180deg,rgba(200,64,42,.22),rgba(90,42,18,.28));border:2px solid var(--brass-hi);border-radius:14px;padding:9px 12px;margin:7px 0">'
      + '<div style="font-family:var(--display);font-size:20px;color:var(--brass-hi)">新启封！</div>'
      + '<div class="gf-unlock-row"><div class="gf-unlock-img" style="background-image:url(assets/tower-sniper.png)"></div>'
      + '<div class="gf-unlock-txt"><div style="font-size:17px;font-weight:900">神臂弩</div><div>及远极广，每4发会心。</div>'
      + '<button class="ghost-btn" style="margin:5px 0 2px;padding:8px 16px;font-size:14px">用神臂弩再来一局</button></div></div></div>';
    document.getElementById('settlement-overlay').classList.add('on');
  });
  await sleep(700);
  await shot(page, '14-mobile-settlement-unlock');
  await ctx.close();
}
// ---------- 桌面 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await page.click('#start-btn'); await sleep(1600);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  console.log('desktop prep bottom:', JSON.stringify(await R(page, BOTTOM)));
  await shot(page, '15-desktop-prep-gate-label');
  const ghost = await page.evaluate(() => (window.__gfGhostSpots || [])[0] || null);
  await page.mouse.click(ghost.x, ghost.y); await sleep(700);
  await shot(page, '16-desktop-build-sheet');
  await page.evaluate(() => window.__gearforge.hud.closeSheets()); await sleep(400);
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'eventChoice'; st.wave = 4;
    st.pendingEventChoice = ['apprentice','heartgearResonance'];
    window.__gearforge.hud.renderState(st); });
  await sleep(700);
  console.log('desktop event:', JSON.stringify(await R(page, ['event-cards','dock-build-btn','dock-upgrade-btn'])));
  await shot(page, '17-desktop-event-cards');
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'combat'; st.wave = 4;
    st.pendingEventChoice = null; document.getElementById('event-overlay').classList.remove('on');
    window.__gearforge.hud.renderState(st); });
  await sleep(500);
  console.log('desktop combat bottom:', JSON.stringify(await R(page, BOTTOM)));
  await shot(page, '18-desktop-combat-bottom');
  await ctx.close();
}
console.log('pageerrors:', JSON.stringify(errors));
await browser.close();
srv.close();
