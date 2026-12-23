// 第三轮翻盘修复验收：真鼠标打到第10波小Boss翻盘时刻截图 + 0报错断言
import { createRequire } from 'node:module';
const require = createRequire('/home/hatch/workspace/tmp-geoseen-share/package.json');
const { chromium } = require('playwright');
const URL = 'http://127.0.0.1:8947/';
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
    towers: s.towers.map((t) => ({ kind: t.kind, col: t.col, row: t.row, level: t.level, spec: t.spec })),
    enemies: s.enemies.length,
    boss: s.enemies.filter((e) => e.kind === 'juggernaut').map((e) => ({ hp: Math.round(e.hp), max: Math.round(e.hpMax) })),
    gates: s.gates, cd: s.skillCooldowns, overloadLeft: s.overloadLeft ?? 0,
    resonanceLeft: s.resonanceLeft ?? 0, globalOc: s.globalOvercharge ?? 0,
    jugKilled: s.stats.juggernautKilled, specs: s.stats.specsChosen,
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
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL')) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
await page.waitForTimeout(700);
await page.click('#start-btn');
await page.waitForSelector('#hud.on');
await page.waitForTimeout(600);
log('prep', JSON.stringify(await state(page)));
await page.screenshot({ path: 'shots/r3-01-prep-ghost.png' });

// 首建引导：点推荐位 (9,3) -> 建造菜单迫击炮带推荐标
let p = await cellXY(page, 9, 3);
await page.mouse.click(p.x, p.y);
await page.waitForSelector('#build-sheet.on');
await page.waitForTimeout(350);
const rec = await page.evaluate(() => {
  const card = document.querySelector('.build-card.recommended');
  return card ? { kind: card.dataset.kind, tag: card.querySelector('.rec-tag')?.textContent } : null;
});
log('recommended card', JSON.stringify(rec));
assert(rec?.kind === 'mortar', 'mortar recommended first build');
await page.screenshot({ path: 'shots/r3-02-build-recommended.png' });
await page.click('.build-card[data-kind="mortar"]');
await page.waitForTimeout(300);

// 全塔过载按钮常驻可见
const ocBtn = await page.evaluate(() => {
  const el = document.getElementById('global-oc-btn');
  const r = el.getBoundingClientRect();
  return { visible: r.width > 0 && r.bottom <= innerHeight, text: el.textContent.trim() };
});
log('global oc btn', JSON.stringify(ocBtn));
assert(ocBtn.visible, 'global overcharge button visible in HUD');

// 构筑计划（真鼠标）：[build kind col row] / [up col row] / [spec col row A|B]
const plan = [
  ['build', 'rivet', 9, 2], ['build', 'cryo', 7, 3], ['up', 9, 3], ['up', 9, 2],
  ['build', 'tesla', 8, 3], ['up', 7, 3], ['up', 9, 3], ['up', 8, 3], ['up', 8, 3],
  ['spec', 8, 3, 'B'], ['up', 7, 3], ['spec', 7, 3, 'B'],
  ['build', 'mortar', 4, 6], ['build', 'cryo', 5, 5], ['up', 4, 6], ['up', 9, 2], ['spec', 9, 3, 'B'],
];
const COSTS = { rivet: [50, 40, 70, 120, 120], mortar: [100, 70, 110, 160, 160], cryo: [60, 50, 80, 140, 140], tesla: [100, 80, 130, 180, 180] };
let planIdx = 0;
async function tryPlan(st) {
  if (planIdx >= plan.length) return;
  const [act, a, b, c] = plan[planIdx];
  if (act === 'build') {
    if (st.towers.some((t) => t.col === b && t.row === c)) { planIdx++; return; }
    if (st.gold < COSTS[a][0]) return;
    const q = await cellXY(page, b, c);
    await page.mouse.click(q.x, q.y);
    await page.waitForTimeout(500);
    const ok = await page.evaluate(() => document.getElementById('build-sheet').classList.contains('on'));
    if (!ok) { planIdx++; return; }
    await mouseClickSel(page, `.build-card[data-kind="${a}"]`);
    await page.waitForTimeout(220);
    const afterB = await state(page);
    const built = afterB.towers.some((x) => x.col === b && x.row === c);
    log('plan build', a, b, c, 'gold', st.gold, 'built', built);
    if (built) planIdx++;
  } else {
    const t = st.towers.find((x) => x.col === a && x.row === b);
    if (!t) { planIdx++; return; }
    const cost = act === 'up' ? COSTS[t.kind][t.level] : COSTS[t.kind][c === 'A' ? 3 : 4];
    if (act === 'up' && t.level >= 3) { planIdx++; return; }
    if (act === 'spec' && t.level !== 3) { if (t.level > 3) planIdx++; return; }
    if (st.gold < cost) return;
    const q = await cellXY(page, a, b);
    await page.mouse.click(q.x, q.y);
    await page.waitForTimeout(500);
    await mouseClickSel(page, '#tower-actions .act-btn', act === 'spec' && c === 'B' ? 1 : 0);
    await page.waitForTimeout(220);
    await mouseClickSel(page, '#tower-close');
    const after = await state(page);
    const t2 = after.towers.find((x) => x.col === a && x.row === b);
    const applied = act === 'spec' ? t2?.level === 4 : (t2?.level ?? 0) > t.level;
    log('plan', act, a, b, c ?? '', 'gold', st.gold, 'applied', applied, 'level', t2?.level);
    if (applied) planIdx++;
  }
}

await page.click('#speed-btn'); await page.click('#speed-btn'); // 3x
let gateA = false, overloadUsedAt = 0, shotCombat = false, shotResonance = false, coreAt10 = null;
const t0 = Date.now();
while (Date.now() - t0 < 420000) {
  const st = await state(page);
  if (!st) { await page.waitForTimeout(400); continue; }
  if (st.phase === 'eventChoice') {
    await page.click('.event-card').catch(() => {});
    await page.waitForTimeout(300); continue;
  }
  if (st.phase === 'reviveOffer') { log('revive offered wave', st.wave);
    await page.click('#revive-btn').catch(() => {});
    await page.waitForTimeout(300); continue;
  }
  if (st.phase === 'won' || st.phase === 'lost') { log('run ended', st.phase, 'wave', st.wave); break; }
  if (coreAt10 === null && st.wave >= 10) { coreAt10 = st.coreHp; log('wave10 coreHp', coreAt10, JSON.stringify(st)); }
  if (st.resonanceLeft > 0 && !shotResonance) {
    shotResonance = true;
    await page.screenshot({ path: 'shots/r3-03-resonance.png' });
    log('resonance screenshot, specs=', st.specs);
  }
  if (!gateA && st.wave >= 9 && st.coreHp >= 16 && !st.gates.A) {
    await page.click('#gate-a-btn').catch(() => {});
    gateA = true; log('gate A opened wave', st.wave);
  }
  // 第10波 Boss 在场 -> 全塔超载翻盘
  if (st.wave === 10 && st.boss.length && st.cd.overload <= 0 && !overloadUsedAt) {
    await page.click('#skill-overload-btn');
    overloadUsedAt = Date.now();
    log('OVERLOAD fired at boss', JSON.stringify(st.boss), 'core', st.coreHp);
    await page.waitForTimeout(900);
    await page.screenshot({ path: 'shots/r3-04-wave10-overload.png' });
    const st2 = await state(page);
    log('after overload', JSON.stringify(st2));
    assert(st2.cd.overload > 40, 'overload fired, 90s cooldown running');
  }
  if (st.wave >= 11 || (st.wave === 10 && st.jugKilled)) {
    log('juggernaut killed, wave', st.wave, 'core', st.coreHp);
    await page.screenshot({ path: 'shots/r3-05-after-boss.png' });
    break;
  }
  if (st.wave < 9 && st.phase === 'combat' && st.enemies >= 16 && st.cd.overload <= 0) {
    await page.click('#skill-overload-btn').catch(() => {});
    log('emergency overload wave', st.wave, 'enemies', st.enemies, 'core', st.coreHp);
  }
  await tryPlan(st);
  // 金币>=500 点全塔过载（显性 sink 实测）
  const st3 = await state(page);
  if (st3 && st3.gold >= 650 && st3.wave >= 9) {
    const before = st3.globalOc;
    await page.click('#global-oc-btn').catch(() => {});
    await page.waitForTimeout(250);
    const after = await state(page);
    log('global oc click gold', st3.gold, 'stacks', before, '->', after?.globalOc);
  }
  if (st.phase === 'prep') {
    await page.waitForTimeout(500);
    await page.click('#next-wave-btn').catch(() => {});
  }
  if (!shotCombat && st.wave >= 5 && st.phase === 'combat') {
    shotCombat = true;
    await page.screenshot({ path: 'shots/r3-06-combat.png' });
  }
  await page.waitForTimeout(350);
}
const finalSt = await state(page);
log('final', JSON.stringify(finalSt));
log('errors', JSON.stringify(errors));
assert(errors.length === 0, 'zero console/page errors');
assert(finalSt.jugKilled || finalSt.wave >= 11, 'reached/killed wave10 juggernaut');
await browser.close();
log('R3 VERIFY OK coreAt10=' + coreAt10);
