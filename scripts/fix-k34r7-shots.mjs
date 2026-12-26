#!/usr/bin/env node
// fix-k34r7 截图：本地 dist，390x844 DSF2 + 桌面 1280x800，亲眼验收用。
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
async function newPage(opts) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(URL_, { waitUntil: 'commit', timeout: 90000 });
  await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 60000 });
  await sleep(1200);
  return { ctx, page };
}
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-k34r7-${name}.png`) });

// ---------- 加载中（延迟素材，看底图+按钮不折行） ----------
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.route('**/assets/*.png', async (route) => { await sleep(3500); route.continue().catch(() => {}); });
  await page.goto(URL_, { waitUntil: 'commit', timeout: 90000 });
  await sleep(1600);
  await shot(page, '00-mobile-loading');
  console.log('loading btn:', await page.evaluate(() => document.getElementById('start-btn')?.textContent));
  await ctx.close();
}
// ---------- 移动 390x844 DSF2 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await shot(page, '01-mobile-title');
  await page.tap('#mode-btn'); await sleep(500);
  await shot(page, '01b-mobile-mode');
  await page.tap('#mode-close-btn'); await sleep(300);
  await page.tap('#codex-btn'); await sleep(600);
  await shot(page, '02-mobile-codex-shop');
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '机关枢铺子')?.click());
  await sleep(500); await shot(page, '02b-mobile-codex-store');
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '收藏图鉴')?.click());
  await sleep(500); await shot(page, '02c-mobile-codex-unlocks');
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '敌人')?.click());
  await sleep(500); await shot(page, '03-mobile-codex-enemies');
  await page.evaluate(() => { const el = document.getElementById('codex-body'); el.scrollTop = el.scrollHeight; });
  await sleep(500); await shot(page, '03b-mobile-codex-enemies-bottom');
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '功名册')?.click());
  await sleep(500); await shot(page, '04-mobile-codex-feats');
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '塔')?.click());
  await sleep(500); await shot(page, '04b-mobile-codex-towers');
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '遗物')?.click());
  await sleep(500); await shot(page, '04c-mobile-codex-relics');
  await page.tap('#codex-close-btn'); await sleep(400);
  await page.tap('#howto-btn'); await sleep(500);
  await shot(page, '05a-mobile-howto-top');
  await page.evaluate(() => { const d = document.querySelector('.howto-more'); if (d) d.open = true; });
  await sleep(400); await shot(page, '05b-mobile-howto-open');
  console.log('howto summary open (mobile):', await page.evaluate(() => document.querySelector('.howto-more summary')?.textContent));
  await page.evaluate(() => { const el = document.getElementById('howto-body'); el.scrollTop = el.scrollHeight; });
  await sleep(400); await shot(page, '05-mobile-howto-bottom');
  await page.tap('#howto-close-btn'); await sleep(400);
  await page.tap('#settings-btn'); await sleep(500);
  await shot(page, '06-mobile-settings');
  await page.tap('#settings-close-btn'); await sleep(400);
  await page.tap('#start-btn'); await sleep(1500);
  await page.evaluate(() => window.__gearforge.scene.setPaused(true));
  console.log('stage prep:', await page.evaluate(() => document.getElementById('hud').dataset.stage));
  await shot(page, '07-mobile-prep');
  await page.evaluate(() => document.getElementById('dock-build-btn')?.click()); await sleep(700);
  await shot(page, '08-mobile-build-panel');
  await page.evaluate(() => document.querySelector('#build-cards .build-card[data-kind="mortar"]')?.click());
  await sleep(800);
  console.log('stage after build:', await page.evaluate(() => document.getElementById('hud').dataset.stage));
  await shot(page, '09-mobile-prep-built');
  await page.evaluate(() => document.getElementById('dock-upgrade-btn')?.click()); await sleep(700);
  await shot(page, '10-mobile-tower-panel');
  await page.tap('#tower-close').catch(() => {}); await sleep(400);
  await page.evaluate(() => window.__gearforge.scene.setPaused(false));
  await page.tap('#next-wave-btn'); await sleep(3500);
  console.log('stage combat:', await page.evaluate(() => document.getElementById('hud').dataset.stage));
  await page.tap('#coach-go').catch(async () => { await page.tap('#dock-skill-btn').catch(() => {}); });
  await sleep(900);
  await shot(page, '11-mobile-combat-overdrive');
  // 工坊：点金币条直达，滚到底看底部卡与固定标题
  // 分波次引入阶段（仅截图验收：推波次看钮逐个露）
  for (const [wv, ph, nm] of [[2,'prep','11b-mobile-wave2a'],[2,'combat','11c-mobile-wave2b'],[3,'prep','11d-mobile-wave3a']]) {
    await page.evaluate(([w, p]) => { const st = window.__gearforge.state; st.wave = w; st.phase = p; window.__gearforge.hud.renderState(st); }, [wv, ph]);
    await sleep(500); await shot(page, nm);
    console.log(nm, await page.evaluate(() => document.getElementById('hud').dataset.stage));
  }
  await page.evaluate(() => { const st = window.__gearforge.state; st.wave = 2; st.phase = 'combat'; window.__gearforge.hud.renderState(st); });
  await page.evaluate(() => { document.querySelector('#coach-skip')?.click(); document.querySelector('#gold-canbuy .gb-go')?.click(); });
  await sleep(700);
  await shot(page, '12a-mobile-workshop-top');
  await page.evaluate(() => { const el = document.getElementById('build-sheet'); el.scrollTop = el.scrollHeight; });
  await sleep(500);
  await shot(page, '12-mobile-workshop-scroll');
  await page.tap('#build-close').catch(() => {}); await sleep(400);
  // 结算：核心设 1，等漏怪 -> 续命 -> 拒绝 -> 结算
  await page.evaluate(() => { window.__gearforge.state.coreHp = 1; });
  const revive = await page.waitForFunction(() => document.getElementById('revive-overlay')?.classList.contains('on'), null, { timeout: 120000 }).then(() => true).catch(() => false);
  console.log('revive offer:', revive);
  if (revive) {
    await shot(page, '13-mobile-revive');
    await page.tap('#revive-decline-btn');
    await page.waitForFunction(() => document.getElementById('settlement-overlay')?.classList.contains('on'), null, { timeout: 15000 }).catch(() => {});
    await sleep(600);
    await shot(page, '14-mobile-settlement');
  }
  await ctx.close();
}
// ---------- 桌面 1280x800 ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await shot(page, '15-desktop-title');
  await page.click('#mode-btn'); await sleep(500);
  await shot(page, '15b-desktop-mode');
  // 锁定局式点击：抖动+toast 说明启封条件
  await page.evaluate(() => [...document.querySelectorAll('#mode-row .mode-btn.locked')][0]?.click());
  await sleep(450); await shot(page, '15b2-desktop-mode-locked-click');
  console.log('locked mode toast:', await page.evaluate(() => document.getElementById('toast')?.textContent));
  await page.click('#mode-close-btn'); await sleep(300);
  await page.click('#codex-btn'); await sleep(600);
  await shot(page, '15d-desktop-codex-shop');
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '塔')?.click());
  await sleep(500); await shot(page, '15e-desktop-codex-towers');
  await page.evaluate(() => [...document.querySelectorAll('.codex-tab')].find((b) => b.textContent === '功名册')?.click());
  await sleep(500); await shot(page, '15f-desktop-codex-feats');
  await page.click('#codex-close-btn'); await sleep(300);
  await page.click('#howto-btn'); await sleep(500);
  await page.evaluate(() => { const d = document.querySelector('.howto-more'); if (d) d.open = true; });
  await sleep(500); await shot(page, '15g-desktop-howto-open');
  console.log('howto summary open:', await page.evaluate(() => document.querySelector('.howto-more summary')?.textContent));
  await page.click('#howto-close-btn'); await sleep(300);
  await page.click('#settings-btn'); await sleep(500);
  await shot(page, '15c-desktop-settings');
  await page.click('#settings-close-btn'); await sleep(300);
  await page.click('#start-btn'); await sleep(1500);
  await shot(page, '16-desktop-prep');
  await page.click('#dock-build-btn'); await sleep(700);
  await shot(page, '17-desktop-build-panel');
  await page.evaluate(() => document.querySelector('#build-cards .build-card[data-kind="sniper"]')?.click());
  await sleep(450); await shot(page, '17b-desktop-build-locked-click');
  console.log('locked build toast:', await page.evaluate(() => document.getElementById('toast')?.textContent));
  await page.evaluate(() => document.querySelector('#build-cards .build-card[data-kind="mortar"]')?.click());
  await sleep(600);
  // 第二波起全露：直接把波次推到 2 看底栏/共鸣牌不切边（仅截图验收）
  await page.evaluate(() => { window.__gearforge.state.wave = 2; window.__gearforge.hud.renderState(window.__gearforge.state); });
  await sleep(600);
  await shot(page, '18-desktop-wave2-bottombar');
  const resBox = await page.evaluate(() => { const r = document.getElementById('resonance-btn').getBoundingClientRect(); return { left: r.left, right: r.right, vw: innerWidth }; });
  console.log('resonance box:', JSON.stringify(resBox));
  await page.click('#pause-btn'); await sleep(600);
  await shot(page, '19-desktop-pause');
  await ctx.close();
}
{
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page2 = await ctx2.newPage();
  page2.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page2.goto(URL_.replace('lang=zh', 'lang=en'), { waitUntil: 'commit', timeout: 90000 });
  await page2.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 60000 });
  await sleep(1000);
  await page2.screenshot({ path: join(ROOT, 'shots/fix-k34r7-20-mobile-en-title.png') });
  await page2.tap('#start-btn'); await sleep(1500);
  await page2.screenshot({ path: join(ROOT, 'shots/fix-k34r7-21-mobile-en-prep.png') });
  await ctx2.close();
}
// ---------- 无塔全漏到收局：绝境反杀必须 0 次（横幅+收局计数） ----------
{
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.evaluate(() => {
    window.__gfBannerLog = [];
    const el = document.getElementById('wave-banner');
    new MutationObserver(() => { if (el.textContent) window.__gfBannerLog.push(el.textContent); })
      .observe(el, { childList: true, characterData: true, subtree: true });
  });
  await page.tap('#start-btn'); await sleep(1500);
  await page.evaluate(() => window.__gearforge.scene.setSpeed(3));
  const t0 = Date.now();
  let settled = false;
  while (Date.now() - t0 < 420000) {
    const st = await page.evaluate(() => {
      const s = window.__gearforge.state;
      return s ? { phase: s.phase, wave: s.wave, core: s.coreHp, kills: s.stats.kills,
        towers: s.towers.length, comebacks: s.stats.desperateComebacks ?? 0,
        entries: s.stats.desperateEntries ?? 0 } : null;
    });
    if (!st) break;
    if (st.phase === 'lost') { settled = true; console.log('no-tower final:', JSON.stringify(st)); break; }
    if (st.phase === 'reviveOffer') { await page.tap('#revive-decline-btn').catch(() => {}); await sleep(800); continue; }
    if (st.phase === 'eventChoice') {
      await page.evaluate(() => document.querySelector('#event-cards .event-card')?.click());
      await sleep(600); continue;
    }
    if (st.phase === 'prep') { await page.tap('#next-wave-btn').catch(() => {}); }
    await sleep(1500);
  }
  await page.waitForFunction(() => document.getElementById('settlement-overlay')?.classList.contains('on'),
    null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  await shot(page, '22-mobile-notower-settlement');
  const verdict = await page.evaluate(() => ({
    settled: document.getElementById('settlement-overlay')?.classList.contains('on'),
    body: document.getElementById('settlement-body')?.innerText?.slice(0, 400),
    banners: window.__gfBannerLog,
    mirror: window.__gfDesperateClears,
  }));
  console.log('no-tower settlement:', JSON.stringify(verdict));
  console.log('NO-TOWER COMEBACK ZERO:', settled && verdict.mirror === 0
    && !verdict.banners.some((b) => b.includes('绝境反杀'))
    && /绝境反杀：\s*0 次/.test(verdict.body || ''));
  await ctx.close();
}
console.log('pageerrors:', errors.length, errors.join(' | '));
await browser.close();
srv.close();
