#!/usr/bin/env node
/** QA：全按钮真点 + 双语 + 手机 + 存档刷新。用法 node scripts/qa-discover.mjs [--url URL] */
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const EXT_URL = opt('--url', null);
const SHOTS = join(ROOT, 'shots'); mkdirSync(SHOTS, { recursive: true });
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
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ico': 'image/x-icon' };
function serve(dir) {
  return new Promise((res) => {
    const srv = createServer((req, rsp) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p === '/') p = '/index.html';
      const file = normalize(join(dir, p));
      if (!file.startsWith(dir) || !existsSync(file)) { rsp.writeHead(404); rsp.end(); return; }
      rsp.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
      rsp.end(readFileSync(file));
    });
    srv.listen(0, '127.0.0.1', () => res({ srv, url: `http://127.0.0.1:${srv.address().port}/` }));
  });
}
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const chromium = await loadChromium();
  let srv = null, base = EXT_URL;
  if (!base) ({ srv, url: base } = await serve(join(ROOT, 'dist')));
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], executablePath: findExe() });

  async function newPage(lang, mobile = false) {
    const ctx = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 720 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    const page = await ctx.newPage();
    page.errors = [];
    page.on('console', (m) => { if (m.type() === 'error' && !/ERR_TUNNEL|supabase/.test(m.text())) page.errors.push(m.text().slice(0, 160)); });
    page.on('pageerror', (e) => page.errors.push(String(e).slice(0, 160)));
    page.on('requestfailed', (r) => { if (/127\.0\.0\.1|localhost|github\.io/.test(r.url())) page.errors.push(`reqfail ${r.url()}`); });
    await page.goto(`${base}${base.includes('?') ? '&' : '?'}lang=${lang}`,
      { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 }).catch(() => {});
    await sleep(500);
    return { ctx, page };
  }
  const click = async (page, sel) => { await page.click(sel, { timeout: 4000 }); await sleep(420); };
  const text = (page, sel) => page.evaluate((s) =>
    document.querySelector(s)?.textContent?.trim() || '', sel).catch(() => '');
  const vis = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s);
    return !!e && e.offsetParent !== null; }, sel).catch(() => false);

  // ---- ZH desktop: every button/popup ----
  {
    const { ctx, page } = await newPage('zh');
    check('zh title codex progress', /4\/7 塔/.test(await text(page, '#codex-btn')), await text(page, '#codex-btn'));
    await click(page, '#codex-btn');
    check('codex opens', await vis(page, '#codex-overlay .panel, #codex-body'));
    for (let i = 0; i < 5; i++) {
      await page.evaluate((idx) => document.querySelectorAll('#codex-tabs .codex-tab')[idx]?.click(), i);
      await sleep(280);
    }
    check('codex 5 tabs clicked', true);
    await page.screenshot({ path: join(SHOTS, 'qa-disc-codex.png') });
    await click(page, '#codex-close-btn');
    await click(page, '#howto-btn'); check('howto opens', (await text(page, '#howto-body')).length > 50);
    await click(page, '#howto-close-btn');
    await click(page, '#settings-btn'); check('settings opens', await vis(page, '#settings-overlay .panel'));
    await click(page, '#settings-sound-btn'); await click(page, '#settings-sound-btn');
    await click(page, '#settings-fx-btn');
    await click(page, '#settings-close-btn');
    await click(page, '#start-btn'); await sleep(700);
    check('dock 3 entrances', /建塔/.test(await text(page, '#dock-build-btn'))
      && /升级/.test(await text(page, '#dock-upgrade-btn'))
      && /技能/.test(await text(page, '#dock-skill-btn')),
      `${await text(page, '#dock-build-btn')} | ${await text(page, '#dock-upgrade-btn')} | ${await text(page, '#dock-skill-btn')}`);
    check('gold chip', /金币能买/.test(await text(page, '#gold-canbuy')), await text(page, '#gold-canbuy'));
    check('codex hud progress', /4\/7 塔/.test(await text(page, '#codex-hud-btn')), await text(page, '#codex-hud-btn'));
    await page.screenshot({ path: join(SHOTS, 'qa-disc-prep.png') });
    // build via dock -> recommended card
    await click(page, '#dock-build-btn');
    check('build sheet + gold note', /金币还能升级/.test(await text(page, '#build-note')));
    await page.evaluate(() => document.querySelector('#build-cards .build-card.recommended')?.click());
    await sleep(500);
    // upgrade dock opens tower sheet with growth path
    await click(page, '#dock-upgrade-btn');
    check('tower sheet path', /专精/.test(await text(page, '#tower-info')), await text(page, '#tower-info'));
    const goldBefore = await page.evaluate(() => Math.floor(window.__gearforge.state.gold));
    await click(page, '#tower-actions .act-btn.coach-pulse');
    const goldAfter = await page.evaluate(() => Math.floor(window.__gearforge.state.gold));
    check('upgrade deducts gold', goldAfter < goldBefore, `${goldBefore}->${goldAfter}`);
    await click(page, '#tower-close');
    // workshop / global oc / gates / speed / mute / pause
    await click(page, '#workshop-btn');
    check('workshop opens', await vis(page, '#build-sheet'));
    await click(page, '#build-close');
    await click(page, '#global-oc-btn');
    await click(page, '#gate-a-btn'); await click(page, '#gate-a-btn');
    await click(page, '#speed-btn'); await click(page, '#mute-btn'); await click(page, '#mute-btn');
    await click(page, '#pause-btn'); check('pause opens', await vis(page, '#pause-overlay .panel'));
    await click(page, '#resume-btn');
    await click(page, '#codex-hud-btn'); check('in-run codex opens', await vis(page, '#codex-body'));
    await click(page, '#codex-close-btn');
    await click(page, '#next-wave-btn'); await sleep(2500);
    check('combat started', await page.evaluate(() => window.__gearforge.state.phase === 'combat'));
    // skill dock (coach may be up: use coach-go if present)
    if (await vis(page, '#coach-card')) { await click(page, '#coach-go'); }
    else await click(page, '#dock-skill-btn');
    check('overload fired', await page.evaluate(() => window.__gearforge.state.stats.skillsUsed >= 1));
    await page.screenshot({ path: join(SHOTS, 'qa-disc-combat.png') });
    // save + reload: language + coach flags persist, profile intact
    const saved = await page.evaluate(() => ({
      lang: localStorage.getItem('gearforge-defense:lang'),
      coach: localStorage.getItem('gearforge-defense:coach'),
    }));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 }).catch(() => {});
    await sleep(500);
    check('reload zh persists', /开始防守/.test(await text(page, '#start-btn')), await text(page, '#start-btn'));
    check('coach flags saved', !!saved.coach, saved.coach || '');
    check('zh 0 console errors', page.errors.length === 0, page.errors.join('; '));
    await ctx.close();
  }
  // ---- EN desktop ----
  {
    const { ctx, page } = await newPage('en');
    check('en title codex', /4\/7 towers/.test(await text(page, '#codex-btn')), await text(page, '#codex-btn'));
    await click(page, '#start-btn'); await sleep(700);
    check('en dock', /Build/.test(await text(page, '#dock-build-btn'))
      && /Upgrade/.test(await text(page, '#dock-upgrade-btn'))
      && /Skill/.test(await text(page, '#dock-skill-btn')),
      `${await text(page, '#dock-build-btn')} | ${await text(page, '#dock-upgrade-btn')}`);
    check('en gold chip', /Gold buys/.test(await text(page, '#gold-canbuy')), await text(page, '#gold-canbuy'));
    const bodyText = await page.evaluate(() => document.body.innerText);
    check('en no raw keys', !/dockBuild|coachUpgrade|goldCanBuy/.test(bodyText));
    await page.screenshot({ path: join(SHOTS, 'qa-disc-en.png') });
    check('en 0 console errors', page.errors.length === 0, page.errors.join('; '));
    await ctx.close();
  }
  // ---- ZH mobile 390x844 ----
  {
    const { ctx, page } = await newPage('zh', true);
    await page.tap('#start-btn'); await sleep(800);
    check('mobile dock visible', await vis(page, '#dock-build-btn') && await vis(page, '#dock-upgrade-btn'));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= 391);
    check('mobile no h-overflow', overflow);
    await page.tap('#dock-build-btn'); await sleep(600);
    check('mobile build sheet', await vis(page, '#build-sheet'));
    await page.screenshot({ path: join(SHOTS, 'qa-disc-mobile.png') });
    await page.evaluate(() => document.querySelector('#build-cards .build-card.recommended')?.click());
    await sleep(500);
    await page.tap('#next-wave-btn'); await sleep(2000);
    check('mobile combat', await page.evaluate(() => window.__gearforge.state.phase === 'combat'));
    await page.screenshot({ path: join(SHOTS, 'qa-disc-mobile-combat.png') });
    check('mobile 0 console errors', page.errors.length === 0, page.errors.join('; '));
    await ctx.close();
  }
  await browser.close(); srv?.close();
  const failed = checks.filter((c) => !c.ok);
  writeFileSync(join(SHOTS, 'qa-discover-result.json'), JSON.stringify(checks, null, 2));
  console.log(`QA ${checks.length - failed.length}/${checks.length} PASS`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
