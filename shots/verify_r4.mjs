// 第四轮验收：真鼠标全流程（空投门槛/全塔过载2层/共鸣触发/Boss/手机技能排/锁定不可点/0报错）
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
    boss: s.enemies.filter((e) => e.kind === 'juggernaut').map((e) => ({ hp: Math.round(e.hp), max: Math.round(e.hpMax), shield: Math.round(e.shield) })),
    gates: s.gates, cd: s.skillCooldowns, overloadLeft: s.overloadLeft ?? 0,
    resonanceLeft: s.resonanceLeft ?? 0, globalOc: s.globalOvercharge ?? 0,
    airdropsLeft: s.airdropsLeft ?? -1,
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
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL')) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
await page.waitForTimeout(700);
// 锁定模式按钮不可点
const lockedModes = await page.evaluate(() => [...document.querySelectorAll('.mode-btn')].map((b) => ({ t: b.textContent, disabled: b.disabled })));
log('mode btns', JSON.stringify(lockedModes));
assert(lockedModes.some((b) => b.disabled), 'locked mode buttons disabled');
await page.click('#start-btn');
await page.waitForSelector('#hud.on');
await page.waitForTimeout(600);
const arcDisabled = await page.evaluate(() => document.getElementById('skill-arc-btn').disabled);
log('arc locked disabled', arcDisabled);
assert(arcDisabled === true, 'locked arc skill not clickable');
// 建迫击炮+铆钉
let p = await cellXY(page, 9, 3); await page.mouse.click(p.x, p.y);
await page.waitForSelector('#build-sheet.on'); await page.waitForTimeout(350);
await page.click('.build-card[data-kind="mortar"]'); await page.waitForTimeout(300);
p = await cellXY(page, 9, 2); await page.mouse.click(p.x, p.y);
await page.waitForSelector('#build-sheet.on'); await page.waitForTimeout(350);
await page.click('.build-card[data-kind="rivet"]'); await page.waitForTimeout(300);
let st = await state(page); log('built 2 towers', JSON.stringify(st));
assert(st.towers.length === 2, 'two towers built');
// 空投门槛：点开弹窗 -> 取消不发
const gold0 = st.gold;
await page.click('#airdrop-btn'); await page.waitForTimeout(400);
assert(await page.evaluate(() => document.getElementById('share-overlay').classList.contains('on')), 'share modal opens');
await page.screenshot({ path: 'shots/r4-01-airdrop-modal.png' });
await page.click('#share-cancel-btn'); await page.waitForTimeout(300);
st = await state(page);
assert(st.gold === gold0 && st.airdropsLeft === 2, `cancel gives no gold (${gold0}->${st.gold})`);
log('airdrop cancel no gold OK');
// 空投1：复制 -> 立即领取禁用 -> 3秒后领取 +150
for (let i = 1; i <= 2; i++) {
  await page.click('#airdrop-btn'); await page.waitForTimeout(350);
  await page.click('#share-copy-btn'); await page.waitForTimeout(400);
  const claimDisabled = await page.evaluate(() => document.getElementById('share-claim-btn').disabled);
  assert(claimDisabled === true, 'claim disabled during 3s wait');
  await page.waitForTimeout(3400);
  await page.click('#share-claim-btn'); await page.waitForTimeout(400);
  st = await state(page);
  log(`airdrop ${i} claimed gold`, st.gold, 'left', st.airdropsLeft);
  assert(st.airdropsLeft === 2 - i, 'airdropsLeft decrements');
}
assert(st.gold === gold0 + 300, 'two airdrops +300 total');
const airdropBtnDisabled = await page.evaluate(() => document.getElementById('airdrop-btn').disabled);
assert(airdropBtnDisabled === true, 'airdrop button disabled after 2 uses');
// 全塔过载买2层真鼠标
await page.click('#global-oc-btn'); await page.waitForTimeout(350);
await page.click('#global-oc-btn'); await page.waitForTimeout(350);
st = await state(page);
const ocText = await page.evaluate(() => document.getElementById('global-oc-btn').textContent.replace(/\s+/g, ' ').trim());
log('global oc x2', JSON.stringify(st), 'btn:', ocText);
assert(st.globalOc === 2 && ocText.includes('Lv2'), 'global overcharge shows Lv2');
await page.screenshot({ path: 'shots/r4-02-global-oc-lv2.png' });
// 构筑计划打到专精+Boss
const plan = [
  ['build', 'cryo', 7, 3], ['up', 9, 3], ['up', 9, 2],
  ['build', 'tesla', 8, 3], ['up', 7, 3], ['up', 9, 3], ['up', 8, 3], ['up', 8, 3],
  ['spec', 8, 3, 'B'], ['up', 7, 3], ['spec', 7, 3, 'B'],
  ['build', 'mortar', 4, 6], ['build', 'tesla', 2, 6], ['up', 4, 6], ['up', 2, 6], ['up', 9, 2], ['spec', 9, 3, 'B'], ['up', 4, 6], ['spec', 4, 6, 'B'],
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
    await page.mouse.click(q.x, q.y); await page.waitForTimeout(450);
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
    await page.mouse.click(q.x, q.y); await page.waitForTimeout(450);
    await mouseClickSel(page, '#tower-actions .act-btn', act === 'spec' && c === 'B' ? 1 : 0);
    await page.waitForTimeout(250);
    const after = await state(page);
    const t2 = after.towers.find((x) => x.col === a && x.row === b);
    const applied = act === 'spec' ? t2?.level === 4 : (t2?.level ?? 0) > t.level;
    log('plan', act, a, b, c ?? '', 'gold', st.gold, 'applied', applied, 'resonanceLeft', after.resonanceLeft);
    if (act === 'spec' && applied && after.specs === 1) {
      assert(after.resonanceLeft > 0, 'first spec triggers resonance');
      await page.waitForTimeout(150);
      await page.screenshot({ path: 'shots/r4-03-resonance.png' });
      log('RESONANCE screenshot resonanceLeft', after.resonanceLeft);
    }
    await mouseClickSel(page, '#tower-close'); await page.waitForTimeout(150);
    if (applied) planIdx++;
  }
}
await page.click('#speed-btn'); await page.click('#speed-btn');
let coreAt10 = null, coreAt11 = null, shotBoss = false;
const t0 = Date.now();
while (Date.now() - t0 < 420000) {
  const st = await state(page);
  if (!st) { await page.waitForTimeout(400); continue; }
  if (st.phase === 'eventChoice') { await page.click('.event-card').catch(() => {}); await page.waitForTimeout(300); continue; }
  if (st.phase === 'reviveOffer') { log('revive offered wave', st.wave, 'core', st.coreHp); await page.click('#revive-decline-btn').catch(() => {}); await page.waitForTimeout(300); break; }
  if (st.phase === 'won' || st.phase === 'lost') { log('run ended', st.phase, 'wave', st.wave); break; }
  if (coreAt10 === null && st.wave >= 10) { coreAt10 = st.coreHp; log('wave10 coreHp', coreAt10); }
  if (st.wave === 10 && st.boss.length && !shotBoss) {
    shotBoss = true;
    if (st.cd.overload <= 0) await page.click('#skill-overload-btn').catch(() => {});
    await page.waitForTimeout(900);
    await page.screenshot({ path: 'shots/r4-04-wave10-boss.png' });
    log('boss shot', JSON.stringify(await state(page)));
  }
  if (st.wave >= 11) { coreAt11 = st.coreHp; log('wave11 core', coreAt11, 'drop10', coreAt10 - coreAt11, 'jugKilled', st.jugKilled); await page.screenshot({ path: 'shots/r4-05-after-boss.png' }); break; }
  await tryPlan(st);
  if (st.phase === 'prep') { await page.waitForTimeout(400); await page.click('#next-wave-btn').catch(() => {}); }
  await page.waitForTimeout(320);
}
const finalSt = await state(page);
log('final', JSON.stringify(finalSt));
assert(finalSt.specs >= 1, 'spec chosen in real play');
// 手机底部技能排不被切
const mp = await ctx.newPage();
await mp.setViewportSize({ width: 390, height: 844 });
await mp.goto(URL, { waitUntil: 'domcontentloaded' });
await mp.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
await mp.waitForTimeout(600);
await mp.click('#start-btn'); await mp.waitForSelector('#hud.on'); await mp.waitForTimeout(600);
const bounds = await mp.evaluate(() => {
  const out = {};
  for (const id of ['gate-a-btn', 'gate-b-btn', 'next-wave-btn', 'skill-overload-btn', 'global-oc-btn', 'skill-arc-btn']) {
    const r = document.getElementById(id).getBoundingClientRect();
    out[id] = { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) };
  }
  out.innerWidth = innerWidth; out.innerHeight = innerHeight;
  return out;
});
log('mobile bounds', JSON.stringify(bounds));
for (const [id, r] of Object.entries(bounds)) {
  if (typeof r === 'object') assert(r.left >= 0 && r.right <= bounds.innerWidth && r.bottom <= bounds.innerHeight, `${id} within viewport`);
}
await mp.screenshot({ path: 'shots/r4-06-mobile.png' });
log('errors', JSON.stringify(errors));
assert(errors.length === 0, 'zero console/page errors');
await browser.close();
log(`R4 VERIFY OK coreAt10=${coreAt10} coreAt11=${coreAt11}`);
