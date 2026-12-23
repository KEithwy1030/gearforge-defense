// 第二轮好玩修复验收：真鼠标桌面 + 手机触摸，0 报错断言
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
  return s ? { phase: s.phase, wave: s.wave, gold: Math.round(s.gold), coreHp: s.coreHp,
    towers: s.towers.map((t) => t.kind), enemies: s.enemies.length } : null;
});
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT: ' + msg); };
const cardsInfo = (page) => page.evaluate(() => [...document.querySelectorAll('.build-card')].map((c) => {
  const r = c.getBoundingClientRect();
  return { kind: c.dataset.kind, left: Math.round(r.left), right: Math.round(r.right),
    top: Math.round(r.top), bottom: Math.round(r.bottom),
    visible: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
}));

const browser = await chromium.launch({ args: ['--no-sandbox'],
  executablePath: '/home/hatch/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome' });

// ---- 桌面 ----
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL')) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
await page.waitForTimeout(900);
await page.screenshot({ path: 'shots/r2-01-title.png' });
await page.mouse.click(640, 640); // Start 大致位置兜底前先点按钮
await page.click('#start-btn').catch(() => {});
await page.waitForSelector('#hud.on');
await page.waitForTimeout(600);
console.log('desktop prep', await state(page));
// 故事横幅：半透明+不挡点击（pointer-events none）
const story = await page.evaluate(() => {
  const el = document.getElementById('story-banner');
  const cs = getComputedStyle(el);
  return { on: el.classList.contains('on'), pe: cs.pointerEvents, bg: cs.backgroundColor };
});
console.log('story banner', story);
await page.screenshot({ path: 'shots/r2-02-prep-story.png' });
// 点热区格 (5,5) 开建造菜单：7 卡全可见 + 热区标题
let p = await cellXY(page, 5, 5);
await page.mouse.click(p.x, p.y);
await page.waitForSelector('#build-sheet.on');
await page.waitForTimeout(400);
const cards = await cardsInfo(page);
console.log('desktop cards', JSON.stringify(cards));
assert(cards.length === 7 && cards.every((c) => c.visible), 'desktop 7 cards visible');
const buildTitle = await page.innerText('#build-title');
console.log('build title', buildTitle);
assert(buildTitle.includes('+20%'), 'heat zone note in build title');
// 首局电弧塔可建（防空）
await page.click('.build-card[data-kind="tesla"]');
await page.waitForTimeout(300);
let st = await state(page);
console.log('after tesla build', st);
assert(st.towers.includes('tesla'), 'tesla buildable in first run');
p = await cellXY(page, 9, 3);
await page.mouse.click(p.x, p.y);
await page.waitForSelector('#build-sheet.on');
await page.click('.build-card[data-kind="rivet"]');
await page.waitForTimeout(300);
await page.screenshot({ path: 'shots/r2-03-build.png' });
await page.click('#next-wave-btn');
await page.click('#speed-btn'); await page.click('#speed-btn');
await page.waitForTimeout(6000);
console.log('desktop combat', await state(page));
await page.screenshot({ path: 'shots/r2-04-combat.png' });

// ---- 手机 390x844 ----
const mob = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15' });
mob.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL')) errors.push('mob:' + m.text()); });
mob.on('pageerror', (e) => errors.push('mob:' + String(e)));
await mob.goto(URL, { waitUntil: 'domcontentloaded' });
await mob.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
await mob.waitForTimeout(800);
await mob.screenshot({ path: 'shots/r2-05-mobile-title.png' });
await mob.tap('#start-btn');
await mob.waitForSelector('#hud.on');
await mob.waitForTimeout(500);
console.log('mobile layout', await mob.evaluate(() => window.__gearforge.scene.layoutInfo));
p = await cellXY(mob, 5, 5);
await mob.touchscreen.tap(p.x, p.y);
await mob.waitForSelector('#build-sheet.on');
await mob.waitForTimeout(450);
const mcards = await cardsInfo(mob);
console.log('mobile cards', JSON.stringify(mcards));
assert(mcards.length === 7 && mcards.every((c) => c.visible), 'mobile 7 cards all visible (2 rows)');
const rows = new Set(mcards.map((c) => c.top));
console.log('mobile card rows', rows.size);
assert(rows.size === 2, 'mobile cards in 2 rows');
await mob.screenshot({ path: 'shots/r2-06-mobile-build.png' });
await mob.tap('.build-card[data-kind="tesla"]');
await mob.waitForTimeout(300);
st = await state(mob);
console.log('mobile after tesla', st);
assert(st.towers.includes('tesla'), 'mobile tesla built');
p = await cellXY(mob, 9, 3);
await mob.touchscreen.tap(p.x, p.y);
await mob.waitForSelector('#build-sheet.on');
await mob.tap('.build-card[data-kind="rivet"]');
await mob.waitForTimeout(300);
await mob.tap('#next-wave-btn');
await mob.waitForTimeout(8000);
console.log('mobile combat', await state(mob));
await mob.screenshot({ path: 'shots/r2-07-mobile-combat.png' });

await browser.close();
console.log('CONSOLE ERRORS:', errors.length);
errors.slice(0, 10).forEach((e) => console.log(' ERR:', e.slice(0, 300)));
process.exit(errors.length ? 1 : 0);
