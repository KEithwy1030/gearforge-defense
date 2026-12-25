#!/usr/bin/env node
/** 密集波次分离量化探针（表现层）：注入 36 只同屏挤在路径弯道（setup 注入，只测渲染分离），
 * 暂停 sim 后等平滑收敛，统计渲染中心重叠对数/最近邻距离/最大偏移，并截图。
 * 用法: node scripts/dense-separation-probe.mjs --tag before|after [--dir dist] */
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const TAG = opt('--tag', 'after');
const DIR = resolve(ROOT, opt('--dir', 'dist'));

async function loadChromium() {
  try { return (await import('playwright')).chromium; } catch {}
  for (const from of [process.env.PLAYWRIGHT_REQUIRE_FROM,
    join(homedir(), 'workspace/tmp-geoseen-share/package.json')].filter(Boolean)) {
    try { return createRequire(from)('playwright').chromium; } catch {}
  }
  throw new Error('playwright not found');
}
function findExe() {
  const base = join(homedir(), '.cache/ms-playwright');
  if (!existsSync(base)) return undefined;
  for (const d of readdirSync(base).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
    const exe = join(base, d, 'chrome-linux64/chrome');
    if (existsSync(exe)) return exe;
  }
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.json': 'application/json', '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav', '.ico': 'image/x-icon' };
const srv = createServer((req, rsp) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = normalize(join(DIR, p));
  if (!file.startsWith(DIR) || !existsSync(file)) { rsp.writeHead(404); rsp.end(); return; }
  rsp.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  rsp.end(readFileSync(file));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}/?lang=zh`;

const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: findExe(), args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(url);
await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 60000 });
await page.click('#start-btn');
await page.waitForFunction(() => window.__gearforge?.state?.phase === 'prep', null, { timeout: 30000 });
// setup 注入：36 只沿 S 弯道挤成一团（间距 0.16 格，混体型+3 精英），暂停 sim 只测渲染分离
await page.evaluate(() => {
  const g = window.__gearforge;
  const s = g.state;
  s.phase = 'combat'; s.wave = 14; s.gold = 800;
  const kinds = ['scrapper', 'runner', 'scrapper', 'bomber', 'splitter', 'aegis', 'plated', 'runner'];
  const wps = [[-1, 1], [10, 1], [10, 4], [3, 4], [3, 7], [13, 7]];
  const segs = []; let total = 0;
  for (let i = 1; i < wps.length; i++) {
    const d = Math.hypot(wps[i][0] - wps[i - 1][0], wps[i][1] - wps[i - 1][1]);
    segs.push(d); total += d;
  }
  const at = (dist) => {
    let d = dist;
    for (let i = 0; i < segs.length; i++) {
      if (d <= segs[i]) {
        const f = segs[i] === 0 ? 0 : d / segs[i];
        return [wps[i][0] + (wps[i + 1][0] - wps[i][0]) * f,
          wps[i][1] + (wps[i + 1][1] - wps[i][1]) * f];
      }
      d -= segs[i];
    }
    return wps[wps.length - 1];
  };
  s.enemies = [];
  for (let i = 0; i < 36; i++) {
    const [x, y] = at(11.2 + i * 0.16); // 弯道 (10,1)->(10,4)->(3,4) 一带塔边叠团
    s.enemies.push({
      id: 1000 + i, kind: kinds[i % kinds.length], x, y,
      hp: 60 + (i % 5) * 20, hpMax: 160, shield: i % 8 === 5 ? 40 : 0, shieldMax: 80,
      speed: 1, flying: false, elite: i % 12 === 6, affix: null,
      slowPct: 0, slowLeft: 0, stunLeft: 0, pathProgress: 0.4, bounty: 10,
      gateBonus: 0, leakDamage: 1, bossPhase: 0,
    });
  }
  s.enemiesRemaining = 36;
  s.isDeepPressure = true; s.deepPressure = 9;
  g.scene.setPaused(true);
});
await page.waitForTimeout(700);
await page.evaluate(() => { // 强制推进渲染模拟时间到稳态（无头帧率低，真实浏览器 60fps 约 0.5s 收敛）
  const g = window.__gearforge;
  for (let i = 0; i < 60; i++) g.scene.syncEntities(performance.now(), 50);
});
const stats = await page.evaluate(() => {
  const g = window.__gearforge;
  const cell = g.scene.layoutInfo.cell;
  const views = [...g.scene.enemyViews.values()];
  const pts = views.map((v) => ({ x: v.c.x / cell, y: v.c.y / cell, d: v.sprite.displayWidth / cell }));
  let heavy = 0, any = 0, pairs = 0;
  const nn = pts.map(() => 99);
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
    const dist = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
    const avgD = (pts[i].d + pts[j].d) / 2;
    pairs++;
    if (dist < 0.55 * avgD) heavy++;
    if (dist < 0.85 * avgD) any++;
    nn[i] = Math.min(nn[i], dist); nn[j] = Math.min(nn[j], dist);
  }
  nn.sort((a, b) => a - b);
  const sim = new Map(g.state.enemies.map((e) => [e.id, e]));
  let maxOff = 0;
  for (const v of views) {
    const e = sim.get([...g.scene.enemyViews.entries()].find(([, x]) => x === v)[0]);
    if (!e) continue;
    // 渲染中心（格）与 sim 位置（格中心整数系）差：px=(x+0.5)*cell
    maxOff = Math.max(maxOff, Math.hypot(v.c.x / cell - (e.x + 0.5), v.c.y / cell - (e.y + 0.5)));
  }
  return {
    n: pts.length, pairs, heavy, any,
    nnMin: +nn[0].toFixed(3), nnMedian: +nn[Math.floor(nn.length / 2)].toFixed(3),
    buried: nn.filter((d) => d < 0.35).length, maxOffCells: +maxOff.toFixed(3), cell,
    sepMax: +Math.max(...views.map((v) => Math.hypot(v.sepX, v.sepY) / cell)).toFixed(3),
  };
});
await page.screenshot({ path: join(ROOT, 'shots', `final-dense-${TAG}.png`) });
console.log(JSON.stringify({ tag: TAG, ...stats, errors }));
await browser.close();
srv.close();
