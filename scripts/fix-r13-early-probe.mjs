#!/usr/bin/env node
// r13 前三波险情探针：本地 dist，390x844，按引导建塔真玩到第3波，
// 记录每波最大路径进度/漏敌/核心/雷符试锋钮/绝技教练卡，截图亲眼验收。
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, extname, normalize } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MIME = { '.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.json':'application/json','.mp3':'audio/mpeg' };
const srv = createServer((req, rsp) => { let q = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (q === '/') q = '/index.html';
  const f = normalize(join(ROOT, 'dist', q)); if (!existsSync(f)) { rsp.writeHead(404); rsp.end(); return; }
  rsp.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream' }); rsp.end(readFileSync(f)); });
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
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], executablePath: findExe(),
  proxy: (() => { try { const u = new URL(process.env.https_proxy); return { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: '127.0.0.1,localhost' }; } catch { return undefined; } })() });
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
await page.goto(URL_, { waitUntil: 'commit', timeout: 90000 });
await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 60000 });
await sleep(1000);
await page.tap('#start-btn');
await sleep(1200);
// 按引导构筑：霹雳炮+连弩+冰符（金位，障碍挡住就换备选格）
const built = await page.evaluate(() => {
  const sc = window.__gearforge.scene;
  const plan = [['mortar', [[9,2],[8,2],[9,3],[7,2]]], ['rivet', [[8,3],[7,3],[5,2],[8,2]]]];
  const out = [];
  for (const [kind, cells] of plan) {
    for (const [col, row] of cells) {
      const before = window.__gearforge.state.towers.length;
      sc.dispatch({ type: 'build', kind, col, row });
      if (window.__gearforge.state.towers.length > before) { out.push(`${kind}@${col},${row}`); break; }
    }
  }
  return { built: out, gold: Math.floor(window.__gearforge.state.gold) };
});
console.log('BUILD', JSON.stringify(built));
await page.screenshot({ path: join(ROOT, 'shots/fix-r13-01-prep.png') });
// 开波 + 3倍速
await page.evaluate(() => window.__gearforge.scene.dispatch({ type: 'callWaveEarly' }));
for (let i = 0; i < 2; i++) { await page.tap('#speed-btn').catch(() => {}); await sleep(200); }
const waves = {};
let arcTrialSeen = '', coachSeen = '', arcUsed = false, arcFired = null;
const t0 = Date.now();
while (Date.now() - t0 < 150000) {
  const s = await page.evaluate(() => {
    const st = window.__gearforge.state;
    const arc = document.getElementById('skill-arc-btn');
    return { wave: st.wave, phase: st.phase, core: st.coreHp, coreMax: st.coreHpMax,
      kills: st.stats.kills, leaks: st.stats.leaks, gold: Math.floor(st.gold),
      maxProg: Math.max(0, ...st.enemies.map((e) => e.pathProgress)),
      pressed: st.enemies.filter((e) => e.pathProgress >= 0.5).length,
      enemies: st.enemies.length,
      arcText: arc ? arc.textContent.trim().slice(0, 30) : '', arcUsedCount: st.stats.skillsUsedByKind?.arcStrike ?? -1, arcCd: st.skillCooldowns.arcStrike,
      arcVis: arc ? getComputedStyle(arc).display !== 'none' && arc.offsetParent !== null : false,
      coach: document.getElementById('coach-card')?.classList.contains('on')
        ? document.getElementById('coach-title')?.textContent : '' };
  }).catch(() => null);
  if (!s) break;
  const w = waves[s.wave] ??= { maxProg: 0, maxPressed: 0, leaks0: s.leaks, coreMin: s.core };
  w.maxProg = Math.max(w.maxProg, s.maxProg); w.maxPressed = Math.max(w.maxPressed, s.pressed);
  w.coreMin = Math.min(w.coreMin, s.core); w.leaks = s.leaks - w.leaks0; w.kills = s.kills;
  if (s.arcVis && s.arcText) arcTrialSeen = s.arcText;
  if (s.coach) coachSeen = s.coach;
  if (arcUsed && !arcFired && s.arcUsedCount > 0) arcFired = { wave: s.wave, count: s.arcUsedCount, cd: Math.round(s.arcCd) };
  // 第2波怪压过半程时真点雷符试锋（点钮进瞄准，再点棋盘中部）
  if (!arcUsed && s.wave === 3 && s.phase === 'combat' && s.pressed >= 1) {
    arcUsed = true;
    await page.tap('#skill-arc-btn').catch(() => {});
    await sleep(400);
    await page.screenshot({ path: join(ROOT, 'shots/fix-r13-02-arc-aim.png') });
    await page.touchscreen.tap(195, 380).catch(() => {});
    await sleep(600);
    await page.screenshot({ path: join(ROOT, 'shots/fix-r13-03-arc-fired.png') });
    console.log('ARC_TRIAL_TAPPED wave2 pressed=', s.pressed);
  }
  if (s.wave === 2 && s.phase === 'combat' && !waves.shot2) { waves.shot2 = 1; await page.screenshot({ path: join(ROOT, 'shots/fix-r13-04-wave2.png') }); }
  if (s.wave >= 4) break;
  if (s.phase === 'prep' && s.wave > 1) {
    // 布防期补一座塔再开波（真人节奏）
    await page.evaluate(() => {
      const sc = window.__gearforge.scene; const st = window.__gearforge.state;
      for (const [kind, cells] of [['cryo', [[5,3],[4,3],[7,3],[5,5]]], ['rivet', [[4,5],[5,6],[8,5],[4,6]]], ['tesla', [[11,2],[11,3],[9,5],[9,6]]]]) {
        for (const [col, row] of cells) {
          const b = st.towers.length; sc.dispatch({ type: 'build', kind, col, row });
          if (st.towers.length > b) break;
        }
      }
      sc.dispatch({ type: 'callWaveEarly' });
    }).catch(() => {});
  }
  await sleep(500);
}
await page.screenshot({ path: join(ROOT, 'shots/fix-r13-05-after-wave3.png') });
console.log('WAVES', JSON.stringify(waves));
console.log('ARC_TRIAL_BTN', arcTrialSeen, '| COACH', coachSeen, '| ERRORS', JSON.stringify(errors));
console.log('ARC_TRIAL_FIRED', arcFired);
await browser.close(); srv.close();
