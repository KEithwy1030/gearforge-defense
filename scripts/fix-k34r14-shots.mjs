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

// 移动
{
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await shot(page, '01-mobile-title');
  // 调理面板收高
  await page.tap('#settings-btn'); await sleep(500);
  await shot(page, '02-mobile-settings');
  console.log('settings panel:', JSON.stringify(await page.evaluate(() => {
    const p = document.querySelector('#settings-overlay .panel').getBoundingClientRect();
    return { w: Math.round(p.width), h: Math.round(p.height) }; })));
  await page.tap('#settings-close-btn'); await sleep(300);
  // 图鉴塔页双列 + 顶部固定区缩高
  await page.tap('#codex-btn'); await sleep(600);
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '塔')?.click());
  await sleep(500); await shot(page, '03-mobile-codex-towers');
  console.log('codex towers:', JSON.stringify(await page.evaluate(() => {
    const body = document.getElementById('codex-body');
    const rows = [...body.querySelectorAll('.codex-row')].map((r) => {
      const b = r.getBoundingClientRect(); return `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)}x${Math.round(b.height)}`; });
    const head = ['codex-title', 'codex-cores', 'codex-tabs'].map((id) =>
      `${id}:${Math.round(document.getElementById(id).getBoundingClientRect().height)}`);
    return { tab: body.dataset.tab, cols: getComputedStyle(body).gridTemplateColumns, rows, head,
      panelH: Math.round(document.querySelector('#codex-overlay .panel').getBoundingClientRect().height) };
  })));
  await page.tap('#codex-close-btn'); await sleep(300);
  await page.tap('#start-btn'); await sleep(1500);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  // 金币条一次点击直开面板（提示条在场时真点按，旧版此时金币条不可点）
  await page.evaluate(() => window.__gearforge.hud.showHint('布防提示在场时金币条也应可点', 9000));
  await sleep(400);
  console.log('gold chip:', JSON.stringify(await R(page, ['gold-canbuy'])));
  const chipBox = await page.evaluate(() => { const r = document.getElementById('gold-canbuy').getBoundingClientRect();
    return { x: r.x + r.width / 3, y: r.y + r.height / 2 }; });
  await page.touchscreen.tap(chipBox.x, chipBox.y); await sleep(500);
  console.log('gold explain on after 1 tap:', await page.evaluate(() =>
    document.getElementById('gold-explain')?.classList.contains('on')));
  await shot(page, '04-mobile-gold-explain-onetap');
  await page.evaluate(() => document.getElementById('gold-explain-x')?.click()); await sleep(300);
  // 提示条 × 热区与底栏不重叠
  await page.evaluate(() => window.__gearforge.hud.showHint('新到：甲乙门带锁=还没开，花190/280金开门多赏金，怪抄近道', 9000));
  await sleep(500);
  console.log('hint:', JSON.stringify(await R(page, ['hint-bar', 'hint-close', 'bottom-bar'])));
  await shot(page, '05-mobile-hint');
  const xBox = await page.evaluate(() => { const r = document.getElementById('hint-close').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.touchscreen.tap(xBox.x, xBox.y); await sleep(600);
  console.log('after hint x tap:', await page.evaluate(() => ({
    hintOn: document.getElementById('hint-bar').classList.contains('on'),
    buildSheet: document.getElementById('build-sheet').classList.contains('on'),
    towerSheet: document.getElementById('tower-sheet').classList.contains('on') })));
  // 边缘列建塔（竖屏最左显示列=row 0）：找可建格真建一座霹雳炮
  const edgeCell = await page.evaluate(() => {
    const st = window.__gearforge.state; st.gold = 999;
    window.__gearforge.hud.renderState(st);
    for (let c = 4; c < 14; c++) {
      window.__gearforge.hud.onCell(c, 0);
      if (document.getElementById('build-sheet').classList.contains('on')) return [c, 0];
    }
    return null;
  });
  console.log('edge cell (col,row):', JSON.stringify(edgeCell));
  await sleep(400);
  await page.evaluate(() => document.querySelector('#build-cards .build-card[data-kind="mortar"]')?.click());
  await page.evaluate(() => window.__gearforge.scene.setPaused(false));
  await sleep(1200);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  await shot(page, '06-mobile-edge-tower');
  await page.screenshot({ path: join(ROOT, 'shots/fix-k34r14-06b-mobile-edge-zoom.png'),
    clip: { x: 0, y: 100, width: 200, height: 560 }, timeout: 120000 });
  console.log('towers:', await page.evaluate(() =>
    window.__gearforge.state.towers.map((t) => `${t.kind}@${t.col},${t.row}`).join(' ')));
  // 战斗五卡定宽均分 + 波次/敌数状态宽度不变
  const setCombat = (wave, foes) => page.evaluate(([w, f]) => {
    const st = window.__gearforge.state;
    st.wave = w; st.phase = 'combat'; st.gold = 999; st.enemiesRemaining = f;
    st.resonanceCharges = 2; st.resonanceLeft = 0;
    window.__gearforge.hud.renderState(st);
  }, [wave, foes]);
  await setCombat(9, 8); await sleep(500);
  const barA = await page.evaluate(() => Math.round(document.querySelector('.hud-bar').getBoundingClientRect().width));
  console.log('combat wave9 cards:', await cards(page), 'hudbarW=', barA);
  await setCombat(10, 18); await sleep(500);
  const barB = await page.evaluate(() => Math.round(document.querySelector('.hud-bar').getBoundingClientRect().width));
  console.log('combat wave10 cards:', await cards(page), 'hudbarW=', barB);
  await shot(page, '07-mobile-combat-bottom');
  await page.screenshot({ path: join(ROOT, 'shots/fix-k34r14-07b-mobile-bottom-zoom.png'),
    clip: { x: 0, y: 640, width: 390, height: 204 }, timeout: 120000 });
  // 机缘2选1上移露出右下机关枢
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'eventChoice';
    st.pendingEventChoice = ['scrapAuction', 'shortcutCollapse'];
    window.__gearforge.hud.showEventChoice(['scrapAuction', 'shortcutCollapse']); });
  await sleep(600); await shot(page, '08-mobile-event-cards');
  console.log('event vs core:', JSON.stringify(await page.evaluate(() => {
    const sc = window.__gearforge.scene;
    const cardsEl = document.getElementById('event-cards').getBoundingClientRect();
    return { cardsBottom: Math.round(cardsEl.bottom), cardsTop: Math.round(cardsEl.top),
      coreX: Math.round(sc.ox + sc.px(13, 7)), coreY: Math.round(sc.oy + sc.py(13, 7)),
      cell: sc.cell, oy: sc.oy };
  })));
  await page.evaluate(() => document.querySelector('.event-card')?.click()); await sleep(400);
  // 绝技提示（教程卡）收窄半透明露出右下枢
  await page.evaluate(() => { const st = window.__gearforge.state; st.wave = 5; st.phase = 'combat';
    window.__gearforge.hud.renderState(st);
    window.__gearforge.hud.showCoach('skill', '绝技已备', '炉火疾驰：出手快150%，持续10秒，怪压过来时放', '现在放'); });
  await sleep(600);
  console.log('coach:', JSON.stringify(await R(page, ['coach-card', 'coach-x', 'spend-rail'])));
  await shot(page, '09-mobile-coach');
  await ctx.close();
}
// 桌面
{
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await page.click('#settings-btn'); await sleep(500);
  await shot(page, '10-desktop-settings');
  console.log('desktop settings panel:', JSON.stringify(await page.evaluate(() => {
    const p = document.querySelector('#settings-overlay .panel').getBoundingClientRect();
    return { w: Math.round(p.width), h: Math.round(p.height) }; })));
  await page.click('#settings-close-btn'); await sleep(300);
  await page.click('#codex-btn'); await sleep(600);
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '塔')?.click());
  await sleep(500); await shot(page, '11-desktop-codex-towers');
  await page.click('#codex-close-btn'); await sleep(300);
  await page.click('#start-btn'); await sleep(1500);
  await page.evaluate(() => { window.__gearforge.scene.setPaused(true);
    const st = window.__gearforge.state; st.wave = 10; st.phase = 'combat'; st.gold = 999;
    st.enemiesRemaining = 18; st.resonanceCharges = 2; st.resonanceLeft = 0;
    window.__gearforge.hud.renderState(st); });
  await sleep(500); await shot(page, '12-desktop-combat-bottom');
  console.log('desktop combat cards:', await cards(page));
  await page.evaluate(() => { const st = window.__gearforge.state; st.phase = 'eventChoice';
    st.pendingEventChoice = ['apprentice', 'heartgearResonance'];
    window.__gearforge.hud.showEventChoice(['apprentice', 'heartgearResonance']); });
  await sleep(600); await shot(page, '13-desktop-event-cards');
  await page.evaluate(() => document.querySelector('.event-card')?.click()); await sleep(300);
  await ctx.close();
}
console.log('pageerrors:', errors.length, errors.join(' | '));
await browser.close(); srv.close();
