#!/usr/bin/env node
/** 战斗抽屉自动收起探针：布防不收 / 交战收窄 / 8s 宽限后收起 / 触摸续宽限 / 手机零重叠。
 * setup 注入只为到达战斗态，被验动作真点 UI。用法: node scripts/drawer-collapse-probe.mjs */
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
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
  const file = normalize(join(ROOT, 'dist', p));
  if (!file.startsWith(join(ROOT, 'dist')) || !existsSync(file)) { rsp.writeHead(404); rsp.end(); return; }
  rsp.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  rsp.end(readFileSync(file));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}/?lang=zh`;
const chromium = await loadChromium();
const browser = await chromium.launch({ executablePath: findExe(), args: ['--autoplay-policy=no-user-gesture-required'] });
const out = {};
const errors = [];

async function boot(viewport) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 60000 });
  await page.click('#start-btn');
  await page.waitForFunction(() => window.__gearforge?.state?.phase === 'prep', null, { timeout: 30000 });
  return page;
}
const sheetOn = (page) => page.evaluate(() =>
  document.getElementById('build-sheet').classList.contains('on')
  || document.getElementById('tower-sheet').classList.contains('on'));

// ---- 桌面 ----
{
  const page = await boot({ width: 1280, height: 800 });
  // 布防期开面板 9s 不收（倒计时被面板暂停）
  await page.evaluate(() => window.__gearforge.hud.onCell(9, 3));
  await page.waitForTimeout(9000);
  out.prepStaysOpen9s = await sheetOn(page);
  // setup 注入交战态：12 敌+深压，暂停 sim（渲染/HUD 推送照常）
  await page.evaluate(() => {
    const g = window.__gearforge; const s = g.state;
    s.phase = 'combat'; s.wave = 9; s.isDeepPressure = true; s.deepPressure = 8;
    s.enemies = Array.from({ length: 12 }, (_, i) => ({
      id: 2000 + i, kind: 'scrapper', x: 6 + i * 0.3, y: 4, hp: 80, hpMax: 100,
      shield: 0, shieldMax: 0, speed: 1, flying: false, elite: false, affix: null,
      slowPct: 0, slowLeft: 0, stunLeft: 0, pathProgress: 0.5, bounty: 10,
      gateBonus: 0, leakDamage: 1, bossPhase: 0,
    }));
    s.enemiesRemaining = 12;
    g.scene.setPaused(true);
  });
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__gearforge.hud.onCell(9, 3)); // 战斗中主动点开
  await page.waitForTimeout(400);
  out.combatSheetWidth = await page.evaluate(() =>
    Math.round(document.getElementById('build-sheet').getBoundingClientRect().width));
  out.engagedClass = await page.evaluate(() =>
    document.getElementById('hud').classList.contains('combat-engaged'));
  await page.screenshot({ path: join(ROOT, 'shots', 'final-drawer-combat-desktop.png') });
  // 面板是布防期开的、触摸时刻已久：交战后应在宽限外被收起（等最多 9s）
  await page.waitForFunction(() =>
    !document.getElementById('build-sheet').classList.contains('on'), null, { timeout: 9500 })
    .then(() => { out.autoCollapsed = true; }).catch(() => { out.autoCollapsed = false; });
  out.dockBackAfterCollapse = await page.evaluate(() =>
    getComputedStyle(document.getElementById('spend-dock')).display !== 'none');
  // 战斗中主动点开仍能开；6s 时触摸面板续宽限，9s 时仍开；触摸后 8s+ 收起
  await page.evaluate(() => window.__gearforge.hud.onCell(9, 3));
  await page.waitForTimeout(500);
  out.reopenInCombat = await sheetOn(page);
  await page.waitForTimeout(5500);
  const box = await page.evaluate(() => {
    const r = document.getElementById('build-sheet').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + 14 };
  });
  await page.mouse.click(box.x, box.y); // 真点面板标题区续宽限
  await page.waitForTimeout(3200);
  out.touchRenewsGrace = await sheetOn(page);
  await page.waitForFunction(() =>
    !document.getElementById('build-sheet').classList.contains('on'), null, { timeout: 7000 })
    .then(() => { out.collapsesAfterGrace = true; }).catch(() => { out.collapsesAfterGrace = false; });
  await page.close();
}

// ---- 手机 ----
{
  const page = await boot({ width: 390, height: 844 });
  await page.evaluate(() => {
    const g = window.__gearforge; const s = g.state;
    s.phase = 'combat'; s.wave = 9; s.isDeepPressure = true; s.deepPressure = 8; s.gold = 600;
    s.resonanceCharges = 1;
    s.enemies = Array.from({ length: 14 }, (_, i) => ({
      id: 3000 + i, kind: 'runner', x: 5 + i * 0.3, y: 4, hp: 60, hpMax: 100,
      shield: 0, shieldMax: 0, speed: 1, flying: false, elite: false, affix: null,
      slowPct: 0, slowLeft: 0, stunLeft: 0, pathProgress: 0.5, bounty: 10,
      gateBonus: 0, leakDamage: 1, bossPhase: 0,
    }));
    s.enemiesRemaining = 14;
    g.scene.setPaused(true);
    g.hud.onCell(9, 3);
  });
  await page.waitForTimeout(900);
  out.mobileDbg = await page.evaluate(() => {
    const hud = document.getElementById('hud');
    const sheet = document.getElementById('build-sheet');
    return { hudClass: hud.className, sheetParent: sheet.parentElement.id,
      computedW: getComputedStyle(sheet).width,
      match: sheet.matches('#hud.combat-engaged .sheet'),
      rules: [...document.styleSheets].flatMap((sh) => { try { return [...sh.cssRules]; } catch { return []; } })
        .flatMap((r) => r.cssRules ? [...r.cssRules] : [r])
        .filter((r) => r.selectorText && r.selectorText.includes('sheet'))
        .map((r) => r.selectorText + ' {' + r.style.width + '}') };
  });
  out.mobile = await page.evaluate(() => {
    const rect = (id) => {
      const el = document.getElementById(id);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const vis = getComputedStyle(el).display !== 'none' && r.width > 0 && r.height > 0;
      return vis ? { id, x: r.x, y: r.y, w: r.width, h: r.height } : null;
    };
    const ids = ['build-sheet', 'gold-canbuy', 'codex-hud-btn', 'resonance-chip',
      'hint-bar', 'toast', 'bottom-bar', 'spend-dock'];
    const rs = ids.map(rect).filter(Boolean);
    const overlaps = [];
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
      const a = rs[i], b = rs[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox > 2 && oy > 2) overlaps.push(`${a.id}x${b.id}`);
    }
    const sheet = rs.find((r) => r.id === 'build-sheet');
    return { sheetW: sheet ? Math.round(sheet.w) : 0, vw: innerWidth, overlaps,
      visible: rs.map((r) => r.id) };
  });
  await page.screenshot({ path: join(ROOT, 'shots', 'final-drawer-combat-mobile.png') });
  await page.close();
}
console.log(JSON.stringify({ ...out, errors }));
await browser.close();
srv.close();
