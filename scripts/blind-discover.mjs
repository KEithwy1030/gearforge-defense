#!/usr/bin/env node
/** 可发现性盲测：陌生人只看界面文字操作（dock/引导卡/红点），不读代码、不改存档。
 * 记录第几秒发现技能/升级/专精/图鉴进度。用法: node scripts/blind-discover.mjs [--url URL] [--mobile] [--lang en]
 */
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const DIR = resolve(ROOT, opt('--dir', 'dist'));
const EXT_URL = opt('--url', null);
const MOBILE = args.includes('--mobile');
const LANG = opt('--lang', 'zh');
const MAX_S = Number(opt('--window', '360'));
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

const R = { lang: LANG, mobile: MOBILE, events: [], discovered: {}, errors: [], failed: [] };
let t0 = Date.now();
const nowS = () => +((Date.now() - t0) / 1000).toFixed(1);
const log = (m) => { R.events.push({ t: nowS(), m }); console.log(`[${nowS()}s] ${m}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const chromium = await loadChromium();
  let srv = null, url = EXT_URL;
  if (!url) ({ srv, url } = await serve(DIR));
  url += (url.includes('?') ? '&' : '?') + `lang=${LANG}`;
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], executablePath: findExe() });
  const ctx = await browser.newContext({
    viewport: MOBILE ? { width: 390, height: 844 } : { width: 1280, height: 720 },
    ...(MOBILE ? { isMobile: true, hasTouch: true } : {}),
  });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_TUNNEL|supabase/.test(m.text()))
    R.errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => R.errors.push(String(e).slice(0, 200)));
  const isLocal = (u) => /127\.0\.0\.1|localhost|github\.io/.test(u);
  page.on('requestfailed', (r) => { if (isLocal(r.url())) R.failed.push(r.url()); });
  page.on('response', (r) => { if (r.status() >= 400 && isLocal(r.url())) R.failed.push(`${r.status()} ${r.url()}`); });

  const ui = () => page.evaluate(() => {
    const txt = (id) => document.getElementById(id)?.textContent?.trim() || '';
    const vis = (id) => { const e = document.getElementById(id);
      return !!e && e.offsetParent !== null && getComputedStyle(e).display !== 'none'; };
    const s = window.__gearforge?.state;
    return {
      phase: s?.phase, wave: s?.wave, gold: s ? Math.floor(s.gold) : null,
      towers: s?.towers?.map((t) => `${t.kind}Lv${t.level}${t.spec || ''}`) || [],
      specs: s?.stats?.specsChosen ?? 0, skillsUsed: s?.stats?.skillsUsed ?? 0,
      upgrades: s?.stats?.towersUpgraded ?? null,
      coach: vis('coach-card') ? txt('coach-title') : '',
      dockBuild: txt('dock-build-btn'), dockUpgrade: txt('dock-upgrade-btn'),
      dockSkill: txt('dock-skill-btn'), goldChip: txt('gold-canbuy'),
      codexHud: txt('codex-hud-btn'), codexTitle: txt('codex-btn'),
      specPill: vis('spec-ready-btn') ? txt('spec-ready-btn') : '',
      sheet: document.getElementById('hud')?.classList.contains('sheet-open'),
      eventOpen: document.getElementById('event-overlay')?.classList.contains('on'),
      reviveOpen: document.getElementById('revive-overlay')?.classList.contains('on'),
      settlement: document.getElementById('settlement-overlay')?.classList.contains('on'),
    };
  }).catch(() => ({}));
  const shot = (n) => page.screenshot({ path: join(SHOTS, `discover-${MOBILE ? 'm-' : ''}${n}.png`) }).catch(() => {});
  const click = async (sel) => { await page.click(sel, { timeout: 3000 }).catch(() => {}); await sleep(450); };

  t0 = Date.now();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded, null, { timeout: 30000 }).catch(() => {});
  await sleep(600);
  let u = await ui();
  log(`title codex button: "${u.codexTitle}"`);
  if (u.codexTitle) R.discovered.codexProgressAtTitle = nowS();
  await shot('00-title');
  await click('#start-btn');
  await sleep(800);
  u = await ui();
  log(`in-run dock: [${u.dockBuild}] [${u.dockUpgrade}] [${u.dockSkill}]`);
  log(`gold chip: "${u.goldChip}" codex hud: "${u.codexHud}"`);
  if (u.dockUpgrade) R.discovered.upgradeEntranceVisible = nowS();
  if (u.dockSkill) R.discovered.skillEntranceVisible = nowS();
  await shot('01-prep-dock');

  // 陌生人打法：只点界面上写明的东西。布防期优先引导卡>升级dock>建塔dock；战斗放技能。
  let lastWave = 0;
  while (nowS() < MAX_S) {
    u = await ui();
    if (u.settlement) { log('settlement reached'); break; }
    if (u.reviveOpen) { await click('#revive-decline-btn'); break; }
    if (u.eventOpen) { await click('#event-cards .event-card'); continue; }
    if (u.wave !== lastWave) { lastWave = u.wave; log(`wave ${u.wave} ${u.phase} gold=${u.gold} towers=${u.towers.join(',')}`); }
    if (!R.discovered.upgradeUsed && u.towers.some((t) => /Lv[234]/.test(t))) {
      R.discovered.upgradeUsed = nowS(); log(`UPGRADE USED towers=${u.towers.join(',')}`);
    }
    if (u.coach) {
      log(`COACH: ${u.coach}`);
      if (/技能|skill/i.test(u.coach) && !R.discovered.skillCoach) { R.discovered.skillCoach = nowS(); await shot('02-coach-skill'); }
      if (/升级|Upgrade/i.test(u.coach) && !R.discovered.upgradeCoach) { R.discovered.upgradeCoach = nowS(); await shot('03-coach-upgrade'); }
      if (/专精|Specialization/i.test(u.coach) && !R.discovered.specCoach) { R.discovered.specCoach = nowS(); await shot('04-coach-spec'); }
      await click('#coach-go');
      u = await ui();
      // 引导直达面板后点脉冲按钮（升级/专精）
      if (u.sheet) {
        const before = u.gold;
        await click('#tower-actions .act-btn.coach-pulse');
        u = await ui();
        log(`after coach action gold ${before}->${u.gold} towers=${u.towers.join(',')}`);
        if (u.specs > 0 && !R.discovered.specChosen) R.discovered.specChosen = nowS();
        await click('#tower-close');
      }
      continue;
    }
    if (u.specPill && !R.discovered.specPill) {
      R.discovered.specPill = nowS(); log(`SPEC PILL: ${u.specPill}`); await shot('05-spec-pill');
      await click('#spec-ready-btn');
      await click('#tower-actions .act-btn.coach-pulse');
      u = await ui();
      if (u.specs > 0 && !R.discovered.specChosen) R.discovered.specChosen = nowS();
      await click('#tower-close');
      continue;
    }
    if (u.phase === 'prep') {
      // 先升级（dock 写了价格和目标），金币不够再建塔，最后开波
      const upReady = await page.evaluate(() =>
        document.getElementById('dock-upgrade-btn')?.classList.contains('ready')).catch(() => false);
      const buildReady = await page.evaluate(() =>
        document.getElementById('dock-build-btn')?.classList.contains('ready')).catch(() => false);
      if (upReady && u.towers.length >= 2 && u.wave >= 2) {
        await click('#dock-upgrade-btn');
        await click('#tower-actions .act-btn.coach-pulse');
        u = await ui();
        if (u.specs > 0 && !R.discovered.specChosen) R.discovered.specChosen = nowS();
        await click('#tower-close');
        continue;
      }
      if (buildReady && u.towers.length < 4) {
        await click('#dock-build-btn');
        // 点推荐卡，没有就点第一张买得起的
        const clicked = await page.evaluate(() => {
          const cards = [...document.querySelectorAll('#build-cards .build-card')];
          const target = cards.find((c) => c.classList.contains('recommended') && !c.classList.contains('cant'))
            || cards.find((c) => !c.classList.contains('cant') && !c.classList.contains('locked-card'));
          if (target) { target.click(); return target.textContent.trim().slice(0, 40); }
          return '';
        }).catch(() => '');
        log(`built via dock: ${clicked}`);
        continue;
      }
      await click('#next-wave-btn');
      continue;
    }
    if (u.phase === 'combat') {
      const skillReady = await page.evaluate(() =>
        document.getElementById('dock-skill-btn')?.classList.contains('ready')).catch(() => false);
      if (skillReady && u.wave >= 2) { await click('#dock-skill-btn'); log('fired overload via dock'); }
      await sleep(1200);
      continue;
    }
    await sleep(800);
    if (R.discovered.specChosen && u.wave >= 6) { log('spec chosen + wave>=6, stop'); break; }
  }
  u = await ui();
  R.final = u;
  log(`FINAL wave=${u.wave} towers=${u.towers.join(',')} specs=${u.specs} skillsUsed=${u.skillsUsed}`);
  log(`DISCOVERED ${JSON.stringify(R.discovered)}`);
  log(`errors=${R.errors.length} failed=${R.failed.length}`);
  await shot('99-final');
  writeFileSync(join(SHOTS, `discover-result${MOBILE ? '-mobile' : ''}-${LANG}.json`), JSON.stringify(R, null, 2));
  await browser.close();
  srv?.close();
  const ok = R.discovered.skillCoach && R.discovered.upgradeCoach && R.discovered.specChosen
    && R.errors.length === 0;
  console.log(ok ? 'BLIND-DISCOVER PASS' : 'BLIND-DISCOVER FAIL');
  process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
