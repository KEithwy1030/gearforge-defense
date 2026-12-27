#!/usr/bin/env node
// fix-r18 截图+断言：本地 dist，390x844 DSF2 + 桌面 1280x800。
// 验：棋盘三态（常态/选格高亮/无效红叉+原因）、甲门首局试开0金、波2提示读波表。
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, extname, normalize } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.mp3': 'audio/mpeg' };
const srv = createServer((req, rsp) => {
  let q = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (q === '/') q = '/index.html';
  const f = normalize(join(ROOT, 'dist', q)); if (!existsSync(f)) { rsp.writeHead(404); rsp.end(); return; }
  rsp.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream' }); rsp.end(readFileSync(f));
});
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
const browser = await chromium.launch({
  headless: true, args: ['--no-sandbox'], executablePath: findExe(),
  proxy: (() => { try { const u = new URL(process.env.https_proxy); return { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: '127.0.0.1,localhost' }; } catch { return undefined; } })(),
});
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
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-r18-${name}.png`), timeout: 120000 });
const state = (page) => page.evaluate(() => {
  const s = window.__gearforge?.scene?.sim?.state;
  return s ? { wave: s.wave, phase: s.phase, gold: Math.floor(s.gold), core: s.coreHp, gates: { A: s.gates.A, B: s.gates.B }, towers: s.towers.length, firstRun: s.firstRun } : null;
});
// 格坐标 -> 屏幕坐标（scene layoutInfo + portrait 转置）
const cellXY = (page, col, row) => page.evaluate(([c, r]) => {
  const li = window.__gearforge.scene.layoutInfo;
  const dc = li.portrait ? r : c, dr = li.portrait ? c : r;
  return { x: li.ox + (dc + 0.5) * li.cell, y: li.oy + (dr + 0.5) * li.cell, cell: li.cell, portrait: li.portrait };
}, [col, row]);

// ---------- 移动 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.tap('#start-btn'); await sleep(1600);
  console.log('start state:', JSON.stringify(await state(page)));
  await shot(page, '01-mobile-prep-idle');
  // 无效态：点怪道格 (5,1)
  const pathCell = await cellXY(page, 5, 1);
  console.log('pathCell xy:', JSON.stringify(pathCell));
  await page.touchscreen.tap(pathCell.x, pathCell.y); await sleep(250);
  const invalidHint = await page.evaluate(() => document.getElementById('hint-bar')?.textContent?.trim());
  console.log('invalid hint:', invalidHint);
  await shot(page, '02-mobile-invalid-path');
  await sleep(2400);
  // 选格态：点可建空位 (9,3) 开建塔牌面，全场可建高亮
  const buildCell = await cellXY(page, 9, 3);
  await page.touchscreen.tap(buildCell.x, buildCell.y); await sleep(900);
  const sheetOn = await page.evaluate(() => document.getElementById('build-sheet')?.classList.contains('on'));
  console.log('build sheet on:', sheetOn);
  await shot(page, '03-mobile-select-highlight');
  // 建霹雳炮（第一张可用卡）
  const card = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.build-card:not(.locked-card)')];
    const c = cards.find((x) => x.textContent.includes('霹雳炮')) || cards[0];
    if (!c) return null;
    const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: c.textContent.slice(0, 30) };
  });
  console.log('card:', JSON.stringify(card));
  if (card) { await page.touchscreen.tap(card.x, card.y); await sleep(900); }
  // r18 首波守卫：1塔点开闸应被拦（仍prep+提示），不漏怪
  {
    const b = await page.evaluate(() => { const el = document.getElementById('next-wave-btn'); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: el.textContent.trim() }; });
    console.log('wave btn 1-tower:', JSON.stringify(b));
    await page.touchscreen.tap(b.x, b.y); await sleep(700);
    const guard = await page.evaluate(() => document.getElementById('hint-bar')?.textContent?.trim());
    console.log('guard hint:', guard, JSON.stringify(await state(page)));
    await shot(page, '03b-mobile-wave1-guard');
  }
  // 再建连弩于 (5,5)
  const rivetCell = await cellXY(page, 5, 5);
  await page.touchscreen.tap(rivetCell.x, rivetCell.y); await sleep(900);
  const card2 = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.build-card:not(.locked-card)')];
    const c = cards.find((x) => x.textContent.includes('连弩')) || cards[0];
    if (!c) return null;
    const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: c.textContent.slice(0, 30) };
  });
  console.log('card2:', JSON.stringify(card2));
  if (card2) { await page.touchscreen.tap(card2.x, card2.y); await sleep(900); }
  console.log('built state:', JSON.stringify(await state(page)));
  // 甲门试开钮文案 + 真点开门，金币不变
  const gateBtn = await page.evaluate(() => {
    const b = document.getElementById('gate-a-btn'); const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.textContent.trim(), title: b.title, visible: r.width > 0 };
  });
  console.log('gate A btn:', JSON.stringify(gateBtn));
  await shot(page, '04-mobile-gate-trial-btn');
  console.log('gate btn wave1 (progressive reveal, may be hidden):', JSON.stringify(gateBtn));
  // 召唤第1波 3倍速，进第2波布防看波表提示
  await page.evaluate(() => { window.__gearforge.scene.setSpeed?.(3); });
  const callBtn = await page.evaluate(() => {
    const b = document.getElementById('next-wave-btn'); const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.textContent };
  });
  await page.touchscreen.tap(callBtn.x, callBtn.y);
  await sleep(7000);
  console.log('combat state:', JSON.stringify(await state(page)));
  await shot(page, '05b-mobile-combat-w1');
  for (let i = 0; i < 45; i++) {
    await sleep(2000);
    const st = await state(page);
    if (st?.phase === 'prep' && st.wave === 2) break;
  }
  await sleep(300);
  const wave2 = await page.evaluate(() => ({
    hint: document.getElementById('hint-bar')?.textContent?.trim(),
    stage: document.getElementById('hud')?.dataset.stage,
    gateBtn: document.getElementById('gate-a-btn')?.textContent?.trim(),
  }));
  console.log('wave2 prep:', JSON.stringify(wave2), JSON.stringify(await state(page)));
  await shot(page, '06-mobile-wave2-prep');
  // 甲门试开真点：波2布防钮已露出，点开金币不变、门开
  const gateBtn2 = await page.evaluate(() => {
    const b = document.getElementById('gate-a-btn'); const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.textContent.trim(), visible: r.width > 0 && r.y > 0 };
  });
  const goldBeforeGate = (await state(page))?.gold;
  console.log('gate btn wave2:', JSON.stringify(gateBtn2), 'goldBefore', goldBeforeGate);
  if (gateBtn2.visible) { await page.touchscreen.tap(gateBtn2.x, gateBtn2.y); await sleep(900); }
  console.log('gate trial opened:', JSON.stringify(await state(page)));
  await shot(page, '06b-mobile-gate-trial-open');
  await ctx.close();
}
// ---------- 桌面 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await page.click('#start-btn'); await sleep(1600);
  await shot(page, '07-desktop-prep-idle');
  const buildCell = await cellXY(page, 9, 3);
  await page.mouse.click(buildCell.x, buildCell.y); await sleep(900);
  await shot(page, '08-desktop-select-highlight');
  const gateBtn = await page.evaluate(() => document.getElementById('gate-a-btn')?.textContent?.trim());
  console.log('desktop gate A btn:', gateBtn, JSON.stringify(await state(page)));
  await ctx.close();
}
console.log('pageerrors:', JSON.stringify(errors));
await browser.close(); srv.close();
