#!/usr/bin/env node
// k34r17 七项照描述重写截图+探针：本地 dist，390x844 DSF2 + 桌面 1280x800。
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, extname, normalize } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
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
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-k34r18-${name}.png`), timeout: 120000 });
const state = (page) => page.evaluate(() => {
  const s = window.__gearforge?.scene?.sim?.state;
  return s ? { wave: s.wave, phase: s.phase, gold: Math.floor(s.gold), core: s.coreHp, towers: s.towers.length } : null;
});
const cellXY = (page, col, row) => page.evaluate(([c, r]) => {
  const li = window.__gearforge.scene.layoutInfo;
  const dc = li.portrait ? r : c, dr = li.portrait ? c : r;
  return { x: li.ox + (dc + 0.5) * li.cell, y: li.oy + (dr + 0.5) * li.cell, cell: li.cell };
}, [col, row]);
const rects = (page) => page.evaluate(() => {
  const ids = ['dock-build-btn', 'dock-upgrade-btn', 'gate-a-btn', 'gate-b-btn', 'next-wave-btn',
    'skill-overload-btn', 'global-oc-btn', 'skill-arc-btn', 'workshop-btn', 'resonance-btn'];
  const out = {};
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) { out[id] = null; continue; }
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    out[id] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      vis: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0, text: el.textContent.trim().slice(0, 24) };
  }
  return out;
});
const tapId = async (page, id) => {
  const b = await page.evaluate((i) => {
    const el = document.getElementById(i); const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, id);
  await page.touchscreen.tap(b.x, b.y);
};
const tapCard = async (page, text) => {
  const c = await page.evaluate((t) => {
    const cards = [...document.querySelectorAll('.build-card')];
    const el = cards.find((x) => x.textContent.includes(t));
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, text);
  if (c) { await sleep(250); await page.touchscreen.tap(c.x, c.y); }
  return !!c;
};

// ---------- 移动 ----------
const ONLY = process.env.ONLY || '';
if (!ONLY || ONLY === 'mobile') {
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await shot(page, '00-mobile-title');
  await page.evaluate(() => document.getElementById('howto-btn')?.click()); await sleep(700);
  await shot(page, '00b-mobile-howto');
  await page.evaluate(() => { const b=document.getElementById('howto-body'); if(b) b.scrollTop=b.scrollHeight; }); await sleep(500);
  await shot(page, '00c-mobile-howto-end');
  await page.evaluate(() => document.getElementById('howto-close-btn')?.click()); await sleep(400);
  await page.tap('#start-btn'); await sleep(1600);
  console.log('prep state:', JSON.stringify(await state(page)));
  console.log('mute:', await page.evaluate(() => ({
    cls: document.getElementById('mute-btn').innerHTML, aria: document.getElementById('mute-btn').getAttribute('aria-label'),
    speed: document.getElementById('speed-btn').textContent })));
  await shot(page, '01-mobile-prep-bottom');
  console.log('rects prep0:', JSON.stringify(await rects(page)));
  // 建塔面板：标题/锁定三塔武器条/上移半透明
  const c1 = await cellXY(page, 9, 3);
  await page.touchscreen.tap(c1.x, c1.y); await sleep(900);
  console.log('build title:', await page.evaluate(() => document.getElementById('build-title').textContent));
  await shot(page, '02-mobile-build-sheet');
  // 锁定卡点击：抖动+红outline+置顶toast
  await tapCard(page, '神臂弩'); await sleep(60);
  console.log('locked click:', await page.evaluate(() => {
    const card = document.querySelector('.build-card[data-kind="sniper"]');
    const toast = document.getElementById('toast');
    return { shake: card.classList.contains('shake'), outline: getComputedStyle(card).outlineColor,
      toast: toast.textContent.trim(), toastTop: toast.classList.contains('toast-top'),
      toastY: Math.round(toast.getBoundingClientRect().y), z: getComputedStyle(toast).zIndex };
  }));
  await shot(page, '03-mobile-locked-toast');
  await sleep(600);
  // 首塔建成当下补塔引导
  await tapCard(page, '霹雳炮'); await sleep(900);
  console.log('after 1st tower:', JSON.stringify(await state(page)),
    'hint:', await page.evaluate(() => document.getElementById('hint-bar').textContent.trim()));
  await shot(page, '04-mobile-first-tower-hint');
  // 第二座连弩
  const c2 = await cellXY(page, 5, 5);
  await page.touchscreen.tap(c2.x, c2.y); await sleep(900);
  await tapCard(page, '连弩塔'); await sleep(900);
  console.log('after 2 towers:', JSON.stringify(await state(page)));
  const rectPrep = await rects(page);
  console.log('rects prep:', JSON.stringify(rectPrep));
  await shot(page, '05-mobile-prep-2towers');
  // 边缘射程圈入屏：右缘格大射程
  const oxBefore = await page.evaluate(() => window.__gearforge.scene.layoutInfo.ox);
  await page.evaluate(() => window.__gearforge.scene.showRange(4, 0, 3.4));
  await sleep(600);
  const edge = await page.evaluate(() => {
    const li = window.__gearforge.scene.layoutInfo;
    const cx = li.ox + (li.portrait ? 0.5 : 4.5) * li.cell;
    return { ox: li.ox, cell: li.cell, circleLeft: Math.round(cx - 3.4 * li.cell), circleRight: Math.round(cx + 3.4 * li.cell), vw: innerWidth };
  });
  console.log('edge range ox before/after:', oxBefore, JSON.stringify(edge));
  await shot(page, '06-mobile-edge-range');
  await page.evaluate(() => window.__gearforge.scene.showRange(0, 0, null));
  await sleep(500);
  // 战斗阶段底栏坐标
  await page.evaluate(() => { window.__gearforge.hud.closeSheets(); window.__gearforge.scene.setSpeed?.(3);
    window.__gearforge.scene.dispatch({type:'callWaveEarly'}); window.__gearforge.scene.dispatch({type:'callWaveEarly'}); });
  await sleep(3500);
  console.log('combat state:', JSON.stringify(await state(page)));
  const rectCombat = await rects(page);
  console.log('rects combat:', JSON.stringify(rectCombat));
  await shot(page, '07-mobile-combat-bottom');
  // 机缘阶段（强制 pending，验卡缩小+底栏不撤+坐标固定）
  await page.evaluate(() => {
    const s = window.__gearforge.scene.sim.state;
    s.phase = 'eventChoice'; s.pendingEventChoice = ['scrapAuction', 'apprentice'];
    window.__gearforge.hud.renderState(s);
  });
  await sleep(700);
  const rectEvent = await rects(page);
  console.log('rects event:', JSON.stringify(rectEvent));
  console.log('event cards:', await page.evaluate(() => [...document.querySelectorAll('.event-card')].map((c) => ({
    h: Math.round(c.getBoundingClientRect().height),
    img: c.querySelector('.ev-img')?.style.backgroundImage, text: c.textContent.trim().slice(0, 30) }))));
  await shot(page, '08-mobile-event');
  // 三阶段坐标对照
  for (const id of Object.keys(rectPrep)) {
    const a = rectPrep[id], b = rectCombat[id], c = rectEvent[id];
    const same = a && b && c && a.x === b.x && a.y === b.y && a.x === c.x && a.y === c.y && a.w === b.w && a.w === c.w;
    console.log(`rect ${id}: prep(${a?.x},${a?.y},${a?.w}) combat(${b?.x},${b?.y},${b?.w}) event(${c?.x},${c?.y},${c?.w}) same=${same} vis=${a?.vis}/${b?.vis}/${c?.vis}`);
  }
  // 选机缘回布防（捷径塌方敌车图另拍一对）
  await page.evaluate(() => {
    const s = window.__gearforge.scene.sim.state;
    s.pendingEventChoice = ['shortcutCollapse', 'heartgearResonance'];
    document.getElementById('event-overlay').classList.remove('on');
    window.__gearforge.hud.renderState(s);
  });
  await sleep(600);
  await shot(page, '09-mobile-event2');
  await page.evaluate(() => document.querySelector('.event-card')?.click());
  await sleep(900);
  console.log('after event:', JSON.stringify(await state(page)));
  // 第4波雷符试锋毕（强制波次验钮名+布防提示）
  await page.evaluate(() => {
    const s = window.__gearforge.scene.sim.state;
    s.wave = 4; s.phase = 'prep'; s.enemies = [];
    window.__gearforge.hud.renderState(s);
  });
  await sleep(800);
  console.log('arc btn wave4:', await page.evaluate(() => document.getElementById('skill-arc-name').textContent),
    'hint:', await page.evaluate(() => document.getElementById('hint-bar').textContent.trim()));
  await shot(page, '10-mobile-arc-trial-done');
  await tapId(page, 'skill-arc-btn'); await sleep(400);
  console.log('arc locked toast:', await page.evaluate(() => document.getElementById('toast').textContent.trim()));
  await shot(page, '11-mobile-arc-locked-toast');
  // 工坊五项图标
  await tapId(page, 'workshop-btn'); await sleep(900);
  await shot(page, '12-mobile-workshop');
  await page.evaluate(() => window.__gearforge.hud.closeSheets());
  // 图鉴塔/遗物/功名
  await page.evaluate(() => window.__gearforge.hud.openCodex('towers')); await sleep(700);
  console.log('codex tower row:', await page.evaluate(() => {
    const row = document.querySelector('#codex-body[data-tab="towers"] .codex-row');
    const thumb = row.querySelector('.codex-thumb'); const ds = row.querySelector('.ds'); const buy = row.querySelector('.shop-buy');
    return { thumb: thumb.getBoundingClientRect().width, ds: getComputedStyle(ds).fontSize,
      buyH: buy ? buy.getBoundingClientRect().height : null, text: row.textContent.trim().slice(0, 60) };
  }));
  await shot(page, '13-mobile-codex-towers');
  await page.evaluate(() => window.__gearforge.hud.openCodex('relics')); await sleep(600);
  await shot(page, '14-mobile-codex-relics');
  await page.evaluate(() => window.__gearforge.hud.openCodex('feats')); await sleep(600);
  await shot(page, '15-mobile-codex-feats');
  await ctx.close();
}

// ---------- 收局新启封本物图（真打输一局） ----------
if (!ONLY || ONLY === 'settle') {
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.tap('#start-btn'); await sleep(1500);
  await page.evaluate(() => {
    const sc = window.__gearforge.scene;
    sc.setSpeed?.(3);
    sc.sim.state.coreHp = 1;
    sc.dispatch({ type: 'callWaveEarly' }); // r18 首波不足2塔先拦一次
    sc.dispatch({ type: 'callWaveEarly' });
  });
  await page.waitForFunction(() => window.__gearforge.scene.sim.state.enemies.length > 0,
    null, { timeout: 60000 });
  console.log('settle pre-leak:', JSON.stringify(await page.evaluate(() => {
    const s = window.__gearforge.scene.sim.state;
    return { phase: s.phase, wave: s.wave, coreHp: s.coreHp,
      enemies: s.enemies.map(e => ({ kind: e.kind, x: e.x, y: e.y, distAlong: e.distAlong, totalLength: e.totalLength })) };
  })));
  await page.evaluate(() => {
    for (const e of window.__gearforge.scene.sim.state.enemies) {
      if (e.route?.length > 1) {
        e.seg = e.route.length - 2;
        const last = e.route[e.route.length - 1];
        e.x = last.x; e.y = last.y;
        e.distAlong = e.totalLength;
      }
    }
  });
  await sleep(3000);
  console.log('settle post-leak:', JSON.stringify(await page.evaluate(() => {
    const s = window.__gearforge.scene.sim.state;
    return { phase: s.phase, coreHp: s.coreHp, enemies: s.enemies.length,
      overlay: document.getElementById('settlement-overlay').className };
  })));
  await page.waitForFunction(() => document.getElementById('revive-overlay').classList.contains('on')
    || document.getElementById('settlement-overlay').classList.contains('on'), null, { timeout: 60000 });
  if (await page.evaluate(() => document.getElementById('revive-overlay').classList.contains('on'))) {
    await page.tap('#revive-decline-btn');
  }
  await page.waitForFunction(() => document.getElementById('settlement-overlay').classList.contains('on'),
    null, { timeout: 60000 });
  await sleep(800);
  console.log('settlement unlock row:', await page.evaluate(() => {
    const row = document.querySelector('.gf-unlock-row');
    return row ? { text: row.textContent.trim().slice(0, 60),
      img: row.querySelector('.gf-unlock-img')?.style.backgroundImage } : null;
  }));
  await shot(page, '16-mobile-settlement-unlock');
  await ctx.close();
}

// ---------- 桌面 ----------
if (!ONLY || ONLY === 'desktop') {
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await shot(page, '20-desktop-title');
  await page.click('#start-btn'); await sleep(1600);
  console.log('desktop prep:', JSON.stringify(await state(page)));
  console.log('desktop rects:', JSON.stringify(await rects(page)));
  await shot(page, '17-desktop-prep');
  const c1 = await cellXY(page, 9, 3);
  await page.mouse.click(c1.x, c1.y); await sleep(900);
  await shot(page, '18-desktop-build-sheet');
  await page.evaluate(() => window.__gearforge.hud.closeSheets());
  await page.evaluate(() => window.__gearforge.hud.openCodex('towers')); await sleep(700);
  await shot(page, '19-desktop-codex-towers');
  await page.evaluate(() => window.__gearforge.hud.closeSheets());
  await page.evaluate(() => { const sc=window.__gearforge.scene; sc.setSpeed?.(3);
    sc.dispatch({type:'callWaveEarly'}); sc.dispatch({type:'callWaveEarly'}); });
  await sleep(6000);
  console.log('desktop combat:', JSON.stringify(await state(page)));
  await shot(page, '21-desktop-combat');
  await ctx.close();
}

console.log('pageerrors:', JSON.stringify(errors));
await browser.close();
srv.close();
