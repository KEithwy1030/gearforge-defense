// r9 验收：真鼠标。工坊面板与过载按钮同屏零重叠、布防倒计时真实秒+面板暂停、金币>=500脉冲、后期大群错位。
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
const state = (page) => page.evaluate(() => { const s = window.__gearforge?.state; if (!s) return null;
  return { phase: s.phase, wave: s.wave, gold: Math.floor(s.gold), coreHp: s.coreHp, prep: s.prepSecondsLeft,
    towers: s.towers.map((t) => ({ kind: t.kind, col: t.col, row: t.row, level: t.level })),
    enemies: s.enemies.length, obstacles: (s.obstacles||[]).map(o=>[o.col,o.row]), boss: s.enemies.some((e) => e.kind === 'juggernaut' || e.kind === 'rustKing'),
    cd: s.skillCooldowns }; });
const cellXY = (page, col, row) => page.evaluate(([c, r]) => { const L = window.__gearforge.scene.layoutInfo;
  return { x: L.ox + (c + 0.5) * L.cell, y: L.oy + (r + 0.5) * L.cell }; }, [col, row]);
const browser = await chromium.launch({ args: ['--no-sandbox'],
  executablePath: join(homedir(), '.cache/ms-playwright', exeDir, 'chrome-linux64/chrome') });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL')) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(URL_, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
await page.click('#start-btn'); await page.waitForSelector('#hud.on'); await page.waitForTimeout(500);

// ---- ② 布防倒计时：3x 下按真实秒 + 面板打开暂停 ----
await page.click('#speed-btn'); await page.click('#speed-btn');
log('speed', await page.innerText('#speed-btn'));
const p0 = (await state(page)).prep;
await page.waitForTimeout(3000);
const p1 = (await state(page)).prep;
log(`prep 3x: ${p0.toFixed(1)} -> ${p1.toFixed(1)} in 3.0 real s (delta ${(p0 - p1).toFixed(1)}, expect ~3 not ~9)`);
if (p0 - p1 > 4.5) fails.push('prep accelerated at 3x');
await page.click('#workshop-btn'); await page.waitForTimeout(500);
const p2 = (await state(page)).prep;
await page.waitForTimeout(2500);
const p3 = (await state(page)).prep;
log(`prep panel-open: ${p2.toFixed(1)} -> ${p3.toFixed(1)} in 2.5s (expect ~0) btn=`, (await page.innerText('#next-wave-btn')).replace(/\n/g, ' '));
if (p2 - p3 > 0.6) fails.push('prep not paused with panel open');
await page.screenshot({ path: join(ROOT, 'shots/r9-01-workshop-prep-paused.png') });
await page.click('#build-close'); await page.waitForTimeout(300);

// ---- 建塔计划（同 qa_replay 已验证打法）----
const plan = [
  ['build', 'rivet', 5, 2], ['build', 'mortar', 9, 2], ['build', 'cryo', 5, 3], ['build', 'rivet', 4, 6],
  ['up', 9, 2], ['up', 5, 2], ['build', 'mortar', 6, 6], ['up', 5, 3], ['up', 9, 2], ['build', 'cryo', 8, 6],
  ['up', 4, 6], ['spec', 9, 2, 'A'], ['up', 5, 2], ['spec', 5, 3, 'B'], ['build', 'rivet', 11, 6],
  ['up', 6, 6], ['up', 4, 6], ['spec', 5, 2, 'B'], ['up', 6, 6], ['up', 8, 6], ['spec', 6, 6, 'A'],
  ['build', 'mortar', 5, 5], ['up', 11, 6], ['up', 8, 6], ['spec', 8, 6, 'A'], ['up', 11, 6],
  ['spec', 4, 6, 'A'], ['up', 5, 5], ['up', 5, 5], ['spec', 5, 5, 'B'], ['oc', 9, 2], ['oc', 6, 6],
];
let planIdx = 0; const remap = {};
const isPath = (c, r) => (r === 1 && c <= 10) || (c === 10 && r >= 1 && r <= 4) || (r === 4 && c >= 3 && c <= 10) || (c === 3 && r >= 4 && r <= 7) || (r === 7 && c >= 3);
function altCell(st, c, r) {
  const bad = new Set([...st.obstacles.map(([x, y]) => x + ',' + y), ...st.towers.map((t) => t.col + ',' + t.row)]);
  let best = null, bd = 99;
  for (let x = 0; x < 14; x++) for (let y = 0; y < 9; y++) {
    if (isPath(x, y) || bad.has(x + ',' + y)) continue;
    const d = Math.abs(x - c) + Math.abs(y - r);
    if (d < bd) { bd = d; best = [x, y]; }
  }
  return best;
}
async function tryPlan(st) {
  if (planIdx >= plan.length) return false;
  let [act, a, b, c] = plan[planIdx];
  if (act === 'build') {
    if (st.obstacles.some(([x, y]) => x === b && y === c) || st.towers.some((t) => t.col === b && t.row === c)) {
      const alt = altCell(st, b, c); log('plan build remap', a, b, c, '->', alt); remap[b + ',' + c] = alt; [b, c] = alt;
    }
    const p = await cellXY(page, b, c); await page.mouse.click(p.x, p.y);
    if (!await page.waitForSelector('#build-sheet.on', { timeout: 1200 }).catch(() => null)) return false;
    const card = page.locator(`.build-card[data-kind="${a}"]`);
    const cls = await card.getAttribute('class');
    if (cls.includes('cant') || cls.includes('locked')) { await page.click('#build-close').catch(() => {}); return false; }
    await card.click(); await page.waitForTimeout(250);
    if ((await state(page)).towers.some((t) => t.col === b && t.row === c)) { planIdx++; return true; }
    await page.click('#build-close').catch(() => {}); return false;
  }
  if (remap[a + ',' + b]) [a, b] = remap[a + ',' + b];
  if (!st.towers.some((t) => t.col === a && t.row === b)) { planIdx++; return true; }
  const p = await cellXY(page, a, b); await page.mouse.click(p.x, p.y);
  if (!await page.waitForSelector('#tower-sheet.on', { timeout: 1200 }).catch(() => null)) return false;
  await page.waitForTimeout(150);
  const btns = page.locator('#tower-actions .act-btn'); const n = await btns.count();
  const idx = act === 'up' ? 0 : act === 'spec' ? (c === 'A' ? 0 : 1) : n - 2;
  if (idx < 0 || idx >= n || await btns.nth(idx).isDisabled()) { await page.click('#tower-close').catch(() => {}); return false; }
  await btns.nth(idx).click(); await page.waitForTimeout(200);
  await page.click('#tower-close').catch(() => {}); planIdx++; return true;
}

let wsShot = false, lateShot = false, gateA = false, gateB = false, bestLate = 0;
const deadline = Date.now() + 10 * 60 * 1000; let lastWaveLog = 0;
while (Date.now() < deadline && !(wsShot && lateShot)) {
  const st = await state(page);
  if (!st) { await page.waitForTimeout(400); continue; }
  if (st.wave !== lastWaveLog) { lastWaveLog = st.wave; log('wave', st.wave, st.phase, 'gold', st.gold, 'core', st.coreHp, 'towers', st.towers.length, 'plan', planIdx); }
  if (await page.locator('#event-overlay.on').count()) { await page.locator('#event-cards button').first().click().catch(() => {}); await page.waitForTimeout(350); continue; }
  if (await page.locator('#revive-overlay.on').count()) { await page.click('#revive-btn').catch(() => {}); await page.waitForTimeout(700); continue; }
  if (st.phase === 'won' || st.phase === 'lost') { log('run ended', st.phase, st.wave); break; }
  if (!gateA && st.wave >= 11) { await page.click('#gate-a-btn').catch(() => {}); gateA = true; await page.waitForTimeout(250); continue; }
  if (!gateB && st.wave >= 15) { await page.click('#gate-b-btn').catch(() => {}); gateB = true; await page.waitForTimeout(250); continue; }
  // ④ 后期大群截图（敌人最多时）
  if (st.phase === 'combat' && st.wave >= 14 && st.enemies > bestLate) {
    bestLate = st.enemies;
    if (st.enemies >= 20 || (st.wave >= 17 && st.enemies >= 14)) {
      await page.screenshot({ path: join(ROOT, 'shots/r9-03-late-swarm.png') });
      lateShot = true; log('late swarm shot wave', st.wave, 'enemies', st.enemies, 'gold', st.gold, 'towers', st.towers.length);
      continue;
    }
  }
  // ① 金币>=500：工坊打开+过载同屏、零重叠、脉冲、一键点过载
  if (!wsShot && st.phase === 'prep' && st.gold >= 500) {
    const pulse = await page.evaluate(() => ({
      oc: document.getElementById('global-oc-btn').className,
      ws: document.getElementById('workshop-btn').className }));
    await page.click('#workshop-btn'); await page.waitForTimeout(600);
    const geo = await page.evaluate(() => {
      const r = (id) => { const b = document.getElementById(id).getBoundingClientRect();
        return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
      const sheet = r('build-sheet'), oc = r('global-oc-btn'), ws = r('workshop-btn'), nw = r('next-wave-btn');
      const overlap = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
      const el = document.elementFromPoint((oc.l + oc.r) / 2, (oc.t + oc.b) / 2);
      return { sheet, oc, ws, nw, ovOc: overlap(sheet, oc), ovWs: overlap(sheet, ws), ovNw: overlap(sheet, nw),
        topAtOc: el ? (el.id || el.className || el.tagName) : null,
        ocReachable: !!el?.closest?.('#global-oc-btn') };
    });
    log('gold>=500 pulse classes', JSON.stringify(pulse));
    log('workshop geometry', JSON.stringify(geo));
    if (geo.ovOc || geo.ovWs || geo.ovNw) fails.push('workshop overlaps buttons');
    if (!geo.ocReachable) fails.push('overcharge not reachable with workshop open');
    if (!pulse.oc.includes('urge') || !pulse.ws.includes('urge')) fails.push('pulse class missing at gold>=500');
    await page.screenshot({ path: join(ROOT, 'shots/r9-02-workshop-overcharge.png') });
    const goldBefore = (await state(page)).gold;
    await page.click('#global-oc-btn'); await page.waitForTimeout(450); // 面板开着一键花金币
    const goldAfter = (await state(page)).gold;
    log(`one-click overcharge with workshop open: gold ${goldBefore} -> ${goldAfter}`);
    if (!(goldAfter < goldBefore)) fails.push('overcharge click did not spend gold');
    await page.click('#build-close').catch(() => {}); await page.waitForTimeout(300);
    wsShot = true; continue;
  }
  if (st.phase === 'combat' && st.cd?.overload <= 0 && (st.boss || st.enemies >= 12)) {
    await page.click('#skill-overload-btn').catch(() => {}); await page.waitForTimeout(350); continue;
  }
  // 攒金币等工坊截图时先不花（后期）
  const hoard = !wsShot && st.wave >= 12 && st.gold >= 380;
  if (!hoard && await tryPlan(st).catch(() => false)) continue;
  if (st.phase === 'prep') { await page.click('#next-wave-btn').catch(() => {}); await page.waitForTimeout(350); continue; }
  await page.waitForTimeout(500);
}
log('done wsShot', wsShot, 'lateShot', lateShot, 'bestLateEnemies', bestLate, 'plan', planIdx, '/', plan.length,
  'final', JSON.stringify(await state(page)), 'errors', errors.length, errors.slice(0, 3), 'fails', fails);
await browser.close(); srv.close();
process.exit(errors.length || fails.length || !wsShot || !lateShot ? 1 : 0);
