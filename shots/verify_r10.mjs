// r10 验收：真鼠标。一键快花(≥300出现/连点花光/保留首专精钱)、战斗中快花、
// 专精可达光柱+按钮直达面板、布防最后5秒操作不自动开波打断。
//  staging 说明：建塔走真鼠标；金币/塔等级/倒计时秒数用 __gearforge.state 摆位到目标场景，
//  被测动作（点快花/点专精/关面板）全部真鼠标。
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { homedir } from 'node:os';
const require = createRequire(join(homedir(), 'workspace/tmp-geoseen-share/package.json'));
const { chromium } = require('playwright');
const ROOT = new globalThis.URL('..', import.meta.url).pathname;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.woff2': 'font/woff2' };
const srv = createServer((req, rsp) => {
  let p = decodeURIComponent(new globalThis.URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(ROOT, 'dist', p));
  if (!existsSync(file)) { rsp.writeHead(404); rsp.end(); return; }
  rsp.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  rsp.end(readFileSync(file));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${srv.address().port}/`;
const exeDir = readdirSync(join(homedir(), '.cache/ms-playwright')).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()[0];
const errors = []; const fails = [];
const log = (...a) => console.log(...a);
const check = (name, ok, extra = '') => { log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!ok) fails.push(name); };
const state = (page) => page.evaluate(() => { const s = window.__gearforge?.state; if (!s) return null;
  return { phase: s.phase, wave: s.wave, gold: Math.floor(s.gold), coreHp: s.coreHp, prep: s.prepSecondsLeft,
    specs: s.stats.specsChosen, globalOc: s.globalOvercharge,
    towers: s.towers.map((t) => ({ kind: t.kind, col: t.col, row: t.row, level: t.level, oc: t.overcharge })),
    obstacles: (s.obstacles || []).map((o) => [o.col, o.row]) }; });
const cellXY = (page, col, row) => page.evaluate(([c, r]) => { const L = window.__gearforge.scene.layoutInfo;
  return { x: L.ox + (c + 0.5) * L.cell, y: L.oy + (r + 0.5) * L.cell }; }, [col, row]);
const stage = (page, fn) => page.evaluate(fn);

const browser = await chromium.launch({ args: ['--no-sandbox'],
  executablePath: join(homedir(), '.cache/ms-playwright', exeDir, 'chrome-linux64/chrome') });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL')) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(URL_, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
await page.click('#start-btn'); await page.waitForSelector('#hud.on'); await page.waitForTimeout(600);

// 真鼠标建两座塔
let st = await state(page);
const cands = [[9, 2], [5, 2], [5, 3], [4, 6], [6, 6], [8, 6]]
  .filter(([c, r]) => !st.obstacles.some(([x, y]) => x === c && y === r));
async function build(kind, [c, r]) {
  const p = await cellXY(page, c, r); await page.mouse.click(p.x, p.y);
  await page.waitForSelector('#build-sheet.on', { timeout: 2000 });
  await page.locator(`.build-card[data-kind="${kind}"]`).click();
  await page.waitForTimeout(350);
}
await build('mortar', cands[0]);
await build('rivet', cands[1]);
st = await state(page);
check('built 2 towers by mouse', st.towers.length === 2, JSON.stringify(st.towers));

// 摆位：金币900 + 迫击炮3级（首专精半价80）→ 快花按钮+专精按钮+光柱应同现
await stage(page, () => { const s = window.__gearforge.state;
  s.gold = 900; s.towers[0].level = 3; s.towers[0].invested = 400; s.prepSecondsLeft = 30; });
await page.waitForTimeout(700);
const quickVisible = await page.locator('#quick-spend-btn.on').isVisible().catch(() => false);
const specVisible = await page.locator('#spec-ready-btn.on').isVisible().catch(() => false);
log('quick btn:', (await page.innerText('#quick-spend-btn')).replace(/\n/g, ' | '));
log('spec btn:', (await page.innerText('#spec-ready-btn')).replace(/\n/g, ' | '));
check('quick-spend visible at gold>=300', quickVisible);
check('spec-ready visible (lv3 + gold enough)', specVisible);
await page.screenshot({ path: join(ROOT, 'shots/r10-01-quick-spec-beam.png') });

// ④a 最后5秒花钱宽限：倒计时2秒时点快花 → 补回5秒不自动开波；同时验一键扣金
await stage(page, () => { window.__gearforge.state.prepSecondsLeft = 2; });
await page.waitForTimeout(250);
const goldBefore = (await state(page)).gold;
await page.click('#quick-spend-btn');
await page.waitForTimeout(500);
st = await state(page);
log(`quick spend #1: gold ${goldBefore} -> ${st.gold} (spent ${goldBefore - st.gold}), globalOc=${st.globalOc}, towerOc=${st.towers.map((t) => t.oc)}`);
check('one click spends ~300g', goldBefore - st.gold >= 200 && goldBefore - st.gold <= 420);
check('first-spec reserve kept (>=80g left)', st.gold >= 80);
check('prep grace: countdown topped to ~5s, still prep', st.phase === 'prep' && st.prep > 3.8, `prep=${st.prep.toFixed(1)}`);
await page.screenshot({ path: join(ROOT, 'shots/r10-02-after-quick-spend.png') });

// 连点花光：再点两次，金币应继续降到接近保留线
for (let i = 0; i < 2; i++) { await page.click('#quick-spend-btn').catch(() => {}); await page.waitForTimeout(400); }
st = await state(page);
log(`after 3 clicks: gold=${st.gold} globalOc=${st.globalOc} towerOc=${st.towers.map((t) => t.oc)}`);
check('repeat clicks drain toward reserve', st.gold < 300 && st.gold >= 80, `gold=${st.gold}`);

// ③ 专精按钮直达塔面板 + ④b 面板打开最后5秒不自动开波
await stage(page, () => { const s = window.__gearforge.state; s.gold = 500; s.prepSecondsLeft = 2; });
await page.waitForTimeout(400);
await page.click('#spec-ready-btn');
await page.waitForSelector('#tower-sheet.on', { timeout: 2000 });
const prepOpen = (await state(page)).prep;
await page.waitForTimeout(2800);
st = await state(page);
log(`panel open at prep~2: after 2.8s phase=${st.phase} prep=${st.prep.toFixed(1)}`);
check('panel open holds countdown (no auto-start)', st.phase === 'prep' && Math.abs(st.prep - prepOpen) < 0.6);
await page.screenshot({ path: join(ROOT, 'shots/r10-03-spec-panel-held.png') });
await page.click('#tower-close'); await page.waitForTimeout(300);

// ② 战斗中快花：开波后金币800，快花常驻可点并扣金
await page.click('#next-wave-btn');
await page.waitForFunction(() => window.__gearforge.state.phase === 'combat', null, { timeout: 8000 });
await stage(page, () => { window.__gearforge.state.gold = 800; });
await page.waitForTimeout(600);
const combatQuick = await page.locator('#quick-spend-btn.on').isVisible().catch(() => false);
check('quick-spend visible in combat', combatQuick);
const cgBefore = (await state(page)).gold;
await page.click('#quick-spend-btn');
await page.waitForTimeout(500);
st = await state(page);
log(`combat quick spend: gold ${cgBefore} -> ${st.gold} (spent ${cgBefore - st.gold}) phase=${st.phase}`);
check('combat one-click spends', cgBefore - st.gold >= 200 && st.phase === 'combat');
await page.screenshot({ path: join(ROOT, 'shots/r10-04-combat-quick-spend.png') });

log('console/page errors:', errors.length, errors.slice(0, 5));
check('zero errors', errors.length === 0);
await browser.close(); srv.close();
log(fails.length ? `RESULT FAIL: ${fails.join(', ')}` : 'RESULT ALL PASS');
process.exit(fails.length ? 1 : 0);
