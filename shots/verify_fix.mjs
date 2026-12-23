import { createRequire } from 'node:module';
const require = createRequire('/home/hatch/workspace/tmp-geoseen-share/package.json');
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8947/';
const errors = [];
const cellXY = (page, col, row) => page.evaluate(([c, r]) => {
  const L = window.__gearforge.scene.layoutInfo;
  const dc = L.portrait ? r : c, dr = L.portrait ? c : r;
  return { x: L.ox + (dc + 0.5) * L.cell, y: L.oy + (dr + 0.5) * L.cell };
}, [col, row]);
const state = (page) => page.evaluate(() => {
  const s = window.__gearforge.state;
  return s ? {
    phase: s.phase, wave: s.wave, gold: Math.round(s.gold), coreHp: s.coreHp,
    towers: s.towers.length, enemies: s.enemies.length, prep: s.prepSecondsLeft,
    gates: s.gates, oc: s.towers.map((t) => t.overcharge ?? 0),
  } : null;
});
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT: ' + msg); };

const browser = await chromium.launch({
  args: ['--no-sandbox'],
  executablePath: '/home/hatch/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome',
});
// cold load x3 fresh contexts
for (let i = 0; i < 3; i++) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const pg = await ctx.newPage();
  const t0 = Date.now();
  await pg.goto(URL, { waitUntil: 'domcontentloaded' });
  await pg.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
  console.log(`cold load ${i + 1}: ${((Date.now() - t0) / 1000).toFixed(2)}s to playable title`);
  await ctx.close();
}

const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL')) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(URL + '?lang=en', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
await page.waitForTimeout(800);
await page.screenshot({ path: 'shots/fix-01-title.png' });
await page.click('#start-btn');
await page.waitForSelector('#hud.on');
await page.waitForTimeout(500);
console.log('desktop layout', await page.evaluate(() => window.__gearforge.scene.layoutInfo));
console.log('prep', await state(page));

let p = await cellXY(page, 5, 2);
await page.mouse.click(p.x, p.y);
await page.waitForSelector('#build-sheet.on');
await page.waitForTimeout(400);
const cards = await page.evaluate(() => [...document.querySelectorAll('.build-card')].map((c) => {
  const r = c.getBoundingClientRect();
  return { kind: c.dataset.kind, left: Math.round(r.left), right: Math.round(r.right), visible: r.left >= 0 && r.right <= innerWidth };
}));
console.log('build cards', JSON.stringify(cards));
assert(cards.length === 7 && cards.every((c) => c.visible), '7th card truncated');
await page.screenshot({ path: 'shots/fix-02-build-menu.png' });
await page.click('.build-card[data-kind="rivet"]');
await page.waitForTimeout(300);
p = await cellXY(page, 8, 3);
await page.mouse.click(p.x, p.y);
await page.waitForSelector('#build-sheet.on');
await page.click('.build-card[data-kind="mortar"]');
await page.waitForTimeout(300);
assert((await state(page)).towers === 2, 'towers=2');
await page.click('#gate-a-btn');
await page.waitForTimeout(300);
console.log('gate A', (await state(page)).gates);
await page.click('#next-wave-btn');
await page.click('#speed-btn'); await page.click('#speed-btn');
await page.waitForTimeout(3500);
console.log('combat', await state(page));
await page.screenshot({ path: 'shots/fix-03-combat.png' });
for (let i = 0; i < 60; i++) {
  const ph = (await state(page)).phase;
  if (ph === 'prep' || ph === 'eventChoice') break;
  await page.waitForTimeout(1000);
}
console.log('wave2 prep', await state(page));
if ((await state(page)).phase === 'eventChoice') {
  await page.click('.event-card');
  await page.waitForTimeout(400);
}
// tower panel: prep hold + next-wave hit
p = await cellXY(page, 5, 2);
await page.mouse.click(p.x, p.y);
await page.waitForSelector('#tower-sheet.on');
await page.waitForTimeout(300);
const prep1 = (await state(page)).prep;
await page.waitForTimeout(2500);
const prep2 = (await state(page)).prep;
console.log(`prep hold check: ${prep1.toFixed(2)} -> ${prep2.toFixed(2)}`);
assert(Math.abs(prep1 - prep2) < 0.05, 'prep countdown burned while panel open');
const hit = await page.evaluate(() => {
  const b = document.getElementById('next-wave-btn');
  const r = b.getBoundingClientRect();
  const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { hit: el === b || b.contains(el), tag: el && (el.id || el.className) };
});
console.log('next-wave hit test with panel open', hit);
assert(hit.hit, 'next-wave covered by panel');
await page.screenshot({ path: 'shots/fix-04-tower-panel.png' });
await page.evaluate(() => window.__gearforge.scene.dispatch({ type: 'grantAirdrop' }));
await page.waitForTimeout(300);
const ocBtn = page.locator('#tower-actions .act-btn', { hasText: 'Overcharge' });
console.log('overcharge btn', await ocBtn.innerText());
await ocBtn.click();
await page.waitForTimeout(300);
console.log('after overcharge', await state(page));
assert((await state(page)).oc[0] === 1, 'overcharge stack=1');
await page.click('#tower-close');
await page.waitForTimeout(200);
await page.click('#next-wave-btn');
await page.waitForTimeout(3000);
console.log('wave2 combat', await state(page));
await page.screenshot({ path: 'shots/fix-05-wave2.png' });

// mobile 390x844
const mob = await browser.newPage({
  viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
});
mob.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL')) errors.push('mob:' + m.text()); });
mob.on('pageerror', (e) => errors.push('mob:' + String(e)));
const t0 = Date.now();
await mob.goto(URL, { waitUntil: 'domcontentloaded' });
await mob.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
console.log(`mobile cold load ${((Date.now() - t0) / 1000).toFixed(2)}s`);
await mob.waitForTimeout(800);
await mob.screenshot({ path: 'shots/fix-06-mobile-title.png' });
await mob.tap('#start-btn');
await mob.waitForSelector('#hud.on');
await mob.waitForTimeout(500);
const layout = await mob.evaluate(() => window.__gearforge.scene.layoutInfo);
console.log('mobile layout', layout);
assert(layout.cell >= 40 && layout.boardW >= 380, 'mobile cell/board too small');
await mob.screenshot({ path: 'shots/fix-07-mobile-prep.png' });
p = await cellXY(mob, 5, 2);
await mob.touchscreen.tap(p.x, p.y);
await mob.waitForSelector('#build-sheet.on');
await mob.waitForTimeout(400);
await mob.screenshot({ path: 'shots/fix-08-mobile-build.png' });
await mob.tap('.build-card[data-kind="rivet"]');
await mob.waitForTimeout(300);
p = await cellXY(mob, 8, 3);
await mob.touchscreen.tap(p.x, p.y);
await mob.waitForSelector('#build-sheet.on');
await mob.tap('.build-card[data-kind="mortar"]');
await mob.waitForTimeout(300);
console.log('mobile after build', await state(mob));
assert((await state(mob)).towers === 2, 'mobile towers=2');
await mob.tap('#next-wave-btn');
await mob.waitForTimeout(7000);
console.log('mobile combat', await state(mob));
await mob.screenshot({ path: 'shots/fix-09-mobile-combat.png' });

// --- language rules: no param=zh, ?lang=en, toggle+reload persists ---
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const lp = await ctx.newPage();
  lp.on('pageerror', (e) => errors.push('lang:' + String(e)));
  await lp.goto(URL, { waitUntil: 'domcontentloaded' });
  await lp.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
  await lp.waitForTimeout(600);
  const zhTitle = await lp.innerText('.game-title');
  console.log('lang no-param title:', zhTitle);
  assert(zhTitle.includes('发条'), 'no-param should be Chinese');
  await lp.screenshot({ path: 'shots/fix-10-lang-zh.png' });
  await lp.click('#lang-btn'); // -> English, saved
  await lp.waitForTimeout(400);
  await lp.reload({ waitUntil: 'domcontentloaded' });
  await lp.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
  await lp.waitForTimeout(600);
  const afterTitle = await lp.innerText('.game-title');
  console.log('lang after toggle+reload title:', afterTitle);
  assert(afterTitle.includes('Gearforge'), 'toggle should persist after reload');
  await lp.screenshot({ path: 'shots/fix-12-lang-persist.png' });
  await ctx.close();
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const ep = await ctx2.newPage();
  await ep.goto(URL + '?lang=en', { waitUntil: 'domcontentloaded' });
  await ep.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
  await ep.waitForTimeout(600);
  const enTitle = await ep.innerText('.game-title');
  console.log('lang ?lang=en title:', enTitle);
  assert(enTitle.includes('Gearforge'), '?lang=en should be English');
  await ep.screenshot({ path: 'shots/fix-11-lang-en.png' });
  await ctx2.close();
}

await browser.close();
console.log('CONSOLE ERRORS:', errors.length);
errors.slice(0, 20).forEach((e) => console.log(' ERR:', e.slice(0, 300)));
process.exit(errors.length ? 1 : 0);
