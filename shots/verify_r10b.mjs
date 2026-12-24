// r10b 验收：价格显示=实收。首局真鼠标建铆钉(50)→升2(27)→升3(56)→首专精(四分之一价30，
// 首局不再误显免费/半价60)，每步读按钮显示价并核点击前后金币差；门按钮价 115/180g +28/+14%。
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
  return { phase: s.phase, gold: s.gold, specs: s.stats.specsChosen,
    towers: s.towers.map((t) => ({ kind: t.kind, col: t.col, row: t.row, level: t.level, spec: t.spec })),
    obstacles: (s.obstacles || []).map((o) => [o.col, o.row]) }; });
const cellXY = (page, col, row) => page.evaluate(([c, r]) => { const L = window.__gearforge.scene.layoutInfo;
  return { x: L.ox + (c + 0.5) * L.cell, y: L.oy + (r + 0.5) * L.cell }; }, [col, row]);
const priceOf = (text) => { const m = text.replace(/\n/g, ' ').match(/(\d+)\s*(?:g|金)/)
  || text.match(/^\s*(\d+)\s*$/m); return m ? +m[1] : null; }; // 建塔卡价=金币图标+裸数字

const browser = await chromium.launch({ args: ['--no-sandbox'],
  executablePath: join(homedir(), '.cache/ms-playwright', exeDir, 'chrome-linux64/chrome') });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL')) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(URL_, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
await page.click('#start-btn'); await page.waitForSelector('#hud.on'); await page.waitForTimeout(600);

let st = await state(page);
log('start gold', st.gold, 'phase', st.phase);
const gateA = (await page.innerText('#gate-a-btn')).replace(/\n/g, ' ');
const gateB = (await page.innerText('#gate-b-btn')).replace(/\n/g, ' ');
log('gates:', gateA, '|', gateB);
check('gate A display 115g +28%', gateA.includes('115g') && gateA.includes('+28%'));
check('gate B display 180g +14%', gateB.includes('180g') && gateB.includes('+14%'));

const cell = [[9, 2], [9, 3], [5, 2], [5, 3], [4, 6]]
  .find(([c, r]) => !st.obstacles.some(([x, y]) => x === c && y === r));
const p = await cellXY(page, cell[0], cell[1]);
await page.mouse.click(p.x, p.y);
await page.waitForSelector('#build-sheet.on', { timeout: 2000 });
const cardText = await page.innerText('.build-card[data-kind="rivet"]');
log('rivet card:', cardText.replace(/\n/g, ' | '));
let shown = priceOf(cardText);
let goldBefore = (await state(page)).gold;
await page.locator('.build-card[data-kind="rivet"]').click();
await page.waitForTimeout(400);
st = await state(page);
check('build rivet shown=paid=50', shown === 50 && goldBefore - st.gold === 50,
  `shown=${shown} paid=${goldBefore - st.gold} towers=${JSON.stringify(st.towers)}`);

async function clickTowerAction(idx, expect, label) {
  const btn = page.locator('#tower-actions .act-btn').nth(idx);
  const text = await btn.innerText();
  const shownPrice = priceOf(text);
  const before = (await state(page)).gold;
  await btn.click();
  await page.waitForTimeout(450);
  const after = await state(page);
  log(`${label}: btn="${text.replace(/\n/g, ' | ')}" gold ${before} -> ${after.gold}`);
  check(`${label} shown=paid=${expect}`, shownPrice === expect && before - after.gold === expect,
    `shown=${shownPrice} paid=${before - after.gold}`);
  return after;
}

// 点塔开面板（面板打开暂停布防计时）
await page.mouse.click(p.x, p.y);
await page.waitForSelector('#tower-sheet.on', { timeout: 2000 });
await page.waitForTimeout(300);
st = await clickTowerAction(0, 27, 'upgrade to Lv2');
check('tower Lv2', st.towers[0].level === 2);
st = await clickTowerAction(0, 56, 'upgrade to Lv3');
check('tower Lv3', st.towers[0].level === 3);

// 首专精：两按钮都应显 30g（120 四分之一），不是 0（首局免费误显）也不是 60（旧半价）
const specTexts = await page.locator('#tower-actions .act-btn').allInnerTexts();
log('spec btns:', specTexts.slice(0, 2).map((t) => t.replace(/\n/g, ' | ')));
check('both spec btns show 30g', priceOf(specTexts[0]) === 30 && priceOf(specTexts[1]) === 30,
  `A=${priceOf(specTexts[0])} B=${priceOf(specTexts[1])}`);
await page.screenshot({ path: join(ROOT, 'shots/r10b-01-spec-price.png') });
st = await clickTowerAction(0, 30, 'first spec A');
check('spec chosen Lv4', st.towers[0].level === 4 && st.towers[0].spec === 'A' && st.specs === 1,
  JSON.stringify(st.towers));
await page.screenshot({ path: join(ROOT, 'shots/r10b-02-after-spec.png') });

log('console/page errors:', errors.length, errors.slice(0, 5));
check('no page errors', errors.length === 0);
await browser.close(); srv.close();
log(fails.length ? `RESULT FAIL: ${fails.join(', ')}` : 'RESULT ALL PASS');
process.exit(fails.length ? 1 : 0);
