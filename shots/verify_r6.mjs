// r6 爽感重做验收：真鼠标首60秒 + 中段 + 共鸣 + Boss，截图 r6-*.png，0报错，粒子峰值<=420
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
const require = createRequire('/home/hatch/workspace/tmp-geoseen-share/package.json');
const { chromium } = require('playwright');
const ROOT = new globalThis.URL('..', import.meta.url).pathname;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const srv = createServer((req, rsp) => {
  let p = decodeURIComponent(new globalThis.URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(ROOT, 'dist', p));
  if (!existsSync(file)) { rsp.writeHead(404); rsp.end(); return; }
  rsp.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  rsp.end(readFileSync(file));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const PAGE_URL = `http://127.0.0.1:${srv.address().port}/`;
const errors = [];
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
const cellXY = (page, col, row) => page.evaluate(([c, r]) => {
  const L = window.__gearforge.scene.layoutInfo;
  const dc = L.portrait ? r : c, dr = L.portrait ? c : r;
  return { x: L.ox + (dc + 0.5) * L.cell, y: L.oy + (dr + 0.5) * L.cell };
}, [col, row]);
const state = (page) => page.evaluate(() => {
  const s = window.__gearforge?.state;
  return s ? {
    phase: s.phase, wave: s.wave, gold: Math.floor(s.gold), coreHp: s.coreHp,
    towers: s.towers.map((t) => ({ kind: t.kind, col: t.col, row: t.row, level: t.level })),
    enemies: s.enemies.length, kills: s.stats.kills,
    boss: s.enemies.filter((e) => e.kind === 'juggernaut').length,
    cd: s.skillCooldowns, resonanceLeft: s.resonanceLeft ?? 0, specs: s.stats.specsChosen,
    fx: window.__gearforge.scene.fxStats,
  } : null;
});
async function mouseClickSel(page, sel, idx = 0) {
  const rect = await page.evaluate(([sel, idx]) => {
    const el = document.querySelectorAll(sel)[idx];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, [sel, idx]);
  if (!rect) return false;
  await page.mouse.click(rect.x, rect.y);
  return true;
}
const browser = await chromium.launch({
  args: ['--no-sandbox'],
  executablePath: '/home/hatch/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome',
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL')) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
const tStart = Date.now();
await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
await page.waitForTimeout(900);
await page.screenshot({ path: 'shots/r6-01-title.png' });
await page.click('#start-btn');
await page.waitForSelector('#hud.on');
await page.waitForTimeout(500);
async function build(kind, col, row) {
  const p = await cellXY(page, col, row);
  await page.mouse.click(p.x, p.y);
  await page.waitForSelector('#build-sheet.on');
  await page.waitForTimeout(320);
  await page.click(`.build-card[data-kind="${kind}"]`);
  await page.waitForTimeout(420);
}
await build('mortar', 9, 3);
await build('rivet', 9, 2);
let st = await state(page);
log('built', JSON.stringify(st.towers), 'gold', st.gold);
assert(st.towers.length === 2, 'two towers');
await page.screenshot({ path: 'shots/r6-02-prep.png' });
await page.click('#next-wave-btn');
log('wave1 started at', ((Date.now() - tStart) / 1000).toFixed(1), 's');
let shotFirst = false, shotStreak = false;
const tWave = Date.now();
while (Date.now() - tWave < 75000) {
  st = await state(page);
  if (!shotFirst && st.kills >= 1) {
    shotFirst = true;
    await page.screenshot({ path: 'shots/r6-03-first-kill.png' });
    log('first kill shot, kills', st.kills, 'fx', JSON.stringify(st.fx));
  }
  if (shotFirst && !shotStreak && st.kills >= 4) {
    shotStreak = true;
    await page.waitForTimeout(250);
    await page.screenshot({ path: 'shots/r6-04-wave1-streak.png' });
    log('streak shot kills', st.kills);
  }
  if (st.phase === 'prep' && st.wave >= 2) break;
  if (st.phase === 'eventChoice') { await page.click('.event-card').catch(() => {}); }
  await page.waitForTimeout(160);
}
st = await state(page);
log('after wave1', JSON.stringify({ wave: st.wave, kills: st.kills, core: st.coreHp, fx: st.fx }),
  'elapsed60check', ((Date.now() - tStart) / 1000).toFixed(1));
assert(shotFirst, 'first kill within window');
// 中段+Boss：3倍速 + 构筑计划（同 r4）
await page.click('#speed-btn'); await page.click('#speed-btn');
const plan = [
  ['build', 'cryo', 7, 3], ['up', 9, 3], ['up', 9, 2],
  ['build', 'tesla', 8, 3], ['up', 7, 3], ['up', 9, 3], ['up', 8, 3], ['up', 8, 3],
  ['spec', 8, 3, 'B'], ['up', 7, 3], ['spec', 7, 3, 'B'],
  ['build', 'mortar', 4, 6], ['build', 'tesla', 2, 6], ['up', 4, 6], ['up', 2, 6], ['up', 9, 2], ['spec', 9, 3, 'B'], ['up', 4, 6], ['spec', 4, 6, 'B'],
];
const COSTS = { rivet: [50, 40, 70, 120, 120], mortar: [100, 70, 110, 160, 160], cryo: [60, 50, 80, 140, 140], tesla: [100, 80, 130, 180, 180] };
let planIdx = 0, shotMid = false, shotRes = false, shotBoss = false;
async function tryPlan(st) {
  if (planIdx >= plan.length) return;
  const [act, a, b, c] = plan[planIdx];
  if (act === 'build') {
    if (st.towers.some((t) => t.col === b && t.row === c)) { planIdx++; return; }
    if (st.gold < COSTS[a][0]) return;
    const q = await cellXY(page, b, c);
    await page.mouse.click(q.x, q.y); await page.waitForTimeout(420);
    const ok = await page.evaluate(() => document.getElementById('build-sheet').classList.contains('on'));
    if (!ok) { planIdx++; return; }
    await mouseClickSel(page, `.build-card[data-kind="${a}"]`); await page.waitForTimeout(220);
    const afterB = await state(page);
    if (afterB.towers.some((x) => x.col === b && x.row === c)) { log('plan build', a, b, c); planIdx++; }
  } else {
    const t = st.towers.find((x) => x.col === a && x.row === b);
    if (!t) { planIdx++; return; }
    let cost = act === 'up' ? COSTS[t.kind][t.level] : COSTS[t.kind][c === 'A' ? 3 : 4];
    if (act === 'spec' && st.specs === 0) cost = Math.ceil(cost / 2);
    if (act === 'up' && t.level >= 3) { planIdx++; return; }
    if (act === 'spec' && t.level !== 3) { if (t.level > 3) planIdx++; return; }
    if (st.gold < cost) return;
    const q = await cellXY(page, a, b);
    await page.mouse.click(q.x, q.y); await page.waitForTimeout(420);
    await mouseClickSel(page, '#tower-actions .act-btn', act === 'spec' && c === 'B' ? 1 : 0);
    await page.waitForTimeout(220);
    const after = await state(page);
    const t2 = after.towers.find((x) => x.col === a && x.row === b);
    const applied = act === 'spec' ? t2?.level === 4 : (t2?.level ?? 0) > t.level;
    log('plan', act, a, b, c ?? '', 'applied', applied, 'resonanceLeft', after.resonanceLeft);
    if (act === 'spec' && applied && !shotRes) {
      shotRes = true;
      await page.waitForTimeout(180);
      await page.screenshot({ path: 'shots/r6-06-resonance.png' });
      log('resonance shot');
    }
    await mouseClickSel(page, '#tower-close'); await page.waitForTimeout(140);
    if (applied) planIdx++;
  }
}
const t0 = Date.now();
while (Date.now() - t0 < 420000) {
  st = await state(page);
  if (!st) { await page.waitForTimeout(400); continue; }
  if (st.phase === 'eventChoice') { await page.click('.event-card').catch(() => {}); await page.waitForTimeout(300); continue; }
  if (st.phase === 'reviveOffer') { await page.click('#revive-decline-btn').catch(() => {}); await page.waitForTimeout(300); break; }
  if (st.phase === 'won' || st.phase === 'lost') { log('run ended', st.phase, st.wave); break; }
  if (!shotMid && st.wave >= 4 && st.enemies >= 8) {
    shotMid = true;
    await page.screenshot({ path: 'shots/r6-05-midcombat.png' });
    log('mid shot wave', st.wave, 'enemies', st.enemies, 'fx', JSON.stringify(st.fx));
  }
  if (st.wave === 10 && st.boss > 0 && !shotBoss) {
    shotBoss = true;
    if (st.cd.overload <= 0) await page.click('#skill-overload-btn').catch(() => {});
    await page.waitForTimeout(650);
    await page.screenshot({ path: 'shots/r6-07-boss-overload.png' });
    log('boss shot', JSON.stringify(await state(page)));
  }
  if (st.wave >= 11) { log('wave11 core', st.coreHp); break; }
  await tryPlan(st);
  if (st.phase === 'prep') { await page.waitForTimeout(350); await page.click('#next-wave-btn').catch(() => {}); }
  await page.waitForTimeout(300);
}
st = await state(page);
log('final', JSON.stringify(st));
log('errors', JSON.stringify(errors));
assert(errors.length === 0, 'zero errors');
assert(st.fx.peakAlive <= 420, `particle peak ${st.fx.peakAlive} <= 420`);
assert(shotMid && shotBoss, `mid=${shotMid} boss=${shotBoss}`);
await browser.close();
srv.close();
log('R6 VERIFY OK peakAlive=' + st.fx.peakAlive + ' fps=' + st.fx.fps);
