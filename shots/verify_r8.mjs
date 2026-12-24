// r7 验收：真鼠标首60秒 + 中段 + 工坊，截图 r7-*.png，0报错，报首杀与标题可点时间
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { homedir } from 'node:os';
const require = createRequire(join(homedir(), 'workspace/tmp-geoseen-share/package.json'));
const { chromium } = require('playwright');
const ROOT = new globalThis.URL('..', import.meta.url).pathname;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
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
const errors = [];
const log = (...a) => console.log(...a);
const cellXY = (page, col, row) => page.evaluate(([c, r]) => {
  const L = window.__gearforge.scene.layoutInfo;
  const dc = L.portrait ? r : c, dr = L.portrait ? c : r;
  return { x: L.ox + (dc + 0.5) * L.cell, y: L.oy + (dr + 0.5) * L.cell };
}, [col, row]);
const state = (page) => page.evaluate(() => {
  const s = window.__gearforge?.state;
  return s ? { phase: s.phase, wave: s.wave, gold: Math.floor(s.gold), coreHp: s.coreHp,
    towers: s.towers.map((t) => ({ kind: t.kind, col: t.col, row: t.row, level: t.level })),
    enemies: s.enemies.length, kills: s.stats.kills, fx: window.__gearforge.scene.fxStats } : null;
});
const browser = await chromium.launch({ args: ['--no-sandbox'],
  executablePath: join(homedir(), '.cache/ms-playwright', exeDir, 'chrome-linux64/chrome') });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_TUNNEL_CONNECTION_FAILED')) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
const t0 = Date.now();
await page.goto(URL_, { waitUntil: 'domcontentloaded' });
// 标题可点时间：按钮可见且未禁用（加载中也可点排队）
await page.waitForFunction(() => { const b = document.getElementById('start-btn');
  return b && b.offsetParent && !b.disabled; }, null, { timeout: 30000 });
log('start clickable at', ((Date.now() - t0) / 1000).toFixed(2), 's, text=', await page.innerText('#start-btn'));
await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 });
log('scene loaded at', ((Date.now() - t0) / 1000).toFixed(2), 's');
await page.waitForTimeout(600);
await page.screenshot({ path: join(ROOT, 'shots/r8-00-title.png') });
await page.click('#start-btn');
await page.waitForSelector('#hud.on');
await page.waitForTimeout(700);
await page.screenshot({ path: join(ROOT, 'shots/r8-00b-prep.png') });
async function build(kind, col, row) {
  const p = await cellXY(page, col, row);
  await page.mouse.click(p.x, p.y);
  await page.waitForSelector('#build-sheet.on', { timeout: 3000 });
  await page.waitForTimeout(300);
  await page.click(`.build-card[data-kind="${kind}"]`);
  await page.waitForTimeout(450);
}
await build('mortar', 9, 3);
await page.screenshot({ path: join(ROOT, 'shots/r8-00c-first-tower.png') });
await build('rivet', 4, 6);
log('built', JSON.stringify((await state(page)).towers));
await page.click('#next-wave-btn');
const tWave = Date.now(); let firstKillAt = null;
while (Date.now() - tWave < 90000) {
  const st = await state(page);
  if (st.kills >= 1 && firstKillAt === null) {
    firstKillAt = (Date.now() - t0) / 1000;
    await page.screenshot({ path: join(ROOT, 'shots/r8-00d-first-kill.png') });
    log('FIRST KILL at', firstKillAt.toFixed(1), 's from page load, wave t+', ((Date.now() - tWave) / 1000).toFixed(1));
  }
  if (st.phase === 'prep' && st.wave >= 2) break;
  if (st.phase === 'eventChoice') { await page.waitForTimeout(600); await page.screenshot({ path: join(ROOT, 'shots/r8-02-event.png') }); log('event shot wave', st.wave); await page.click('.event-card').catch(() => {}); }
  await page.waitForTimeout(200);
}
log('after wave1', JSON.stringify(await state(page)));
// 中段：3倍速推进到第5波布防，顺路建塔，截中段战斗+工坊
await page.click('#speed-btn'); await page.click('#speed-btn');
let shotMid = false, shotWs = false, shotEvent = false;
const tMid = Date.now();
while (Date.now() - tMid < 300000) {
  const st = await state(page);
  if (!st) { await page.waitForTimeout(400); continue; }
  if (st.phase === 'eventChoice') { if (!shotEvent) { shotEvent = true; await page.waitForTimeout(600); await page.screenshot({ path: join(ROOT, 'shots/r8-02-event.png') }); log('event shot wave', st.wave); } await page.click('.event-card').catch(() => {}); await page.waitForTimeout(300); continue; }
  if (st.phase === 'reviveOffer') { await page.click('#revive-decline-btn').catch(() => {}); break; }
  if (st.phase === 'won' || st.phase === 'lost') { log('run ended', st.phase, st.wave); break; }
  if (st.phase === 'combat' && st.wave >= 4 && st.enemies >= 8 && !shotMid) {
    shotMid = true;
    await page.screenshot({ path: join(ROOT, 'shots/r8-01-mid-combat.png') });
    log('mid combat shot wave', st.wave, 'enemies', st.enemies, 'fx', JSON.stringify(st.fx));
  }
  if (st.phase === 'prep') {
    // 布防期补塔/升级花金币，制造密度
    if (st.towers.length < 6 && st.gold >= 70) {
      const spots = [[11, 6, 'rivet'], [8, 5, 'cryo'], [5, 2, 'tesla'], [2, 5, 'rivet']];
      const nxt = spots.find(([c, r]) => !st.towers.some((t) => t.col === c && t.row === r));
      if (nxt) { await build(nxt[2], nxt[0], nxt[1]).catch(() => {}); continue; }
    }
    if (st.wave >= 5 && !shotWs) {
      shotWs = true;
      await page.mouse.click(...Object.values(await page.evaluate(() => {
        const r = document.getElementById('workshop-btn').getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })));
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(ROOT, 'shots/r8-03-workshop.png') });
      log('workshop shot wave', st.wave, 'gold', st.gold);
      await page.click('#build-close').catch(() => {});
      await page.waitForTimeout(300);
      break;
    }
    await page.click('#next-wave-btn').catch(() => {});
  }
  await page.waitForTimeout(350);
}
const emojiLeft = await page.evaluate(() => (document.body.innerText.match(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF\uFE0F]/gu) || []));
log('emoji in DOM text:', JSON.stringify(emojiLeft));
log('final', JSON.stringify(await state(page)), 'errors', errors.length, errors.slice(0, 5));
await browser.close(); srv.close();
process.exit(errors.length || emojiLeft.length ? 1 : 0);
