#!/usr/bin/env node
/** QA 验收：全按钮全弹窗真点 + 数值断言 + 双语 + 手机 + 坏存档 + 覆盖清单。
 * 手册 3.2 七条（猫咖教训）落地：枚举可点元素逐个真点并核状态数字变化，
 * 断言查数值不查含词，恒真断言一律禁止；未覆盖项在结尾清单明示。
 *
 * 用法:
 *   node scripts/qa-discover.mjs [--dir dist|crazygames-single] [--url URL]
 *     [--shots-dir DIR] [--only a,b] [--expect-default-lang en|zh]
 * --dir 指向单文件目录即验 CrazyGames 单文件包（默认语言期望 en）；
 * dist 本地默认语言期望 zh（老k试玩默认中文）。--url 验线上地址。
 * 场景 setup 允许注入（改存档/金币/核心血/强防线）只为到达分支，
 * 被验动作本身一律真点 UI 并断言数值变化，注入点在日志标注 [setup]。
 *
 * 现行口径（2026-12-24 验收报告后对齐当前构建，改游戏数值/布局时同步这里）：
 * 图鉴收集 35 项（新档 0/35、全解锁种子档 25/35，10 成就不可买）；
 * 图鉴 6 页签序 = 核心商店/收集图鉴/塔/敌人/遗物/成就（遗物第 5、英文敌人第 4）；
 * 工坊 7 卡（护甲/长燃/速转/下注/全塔过载/心脏齿轮·机关全开1200/快速强化），有升格候选时置顶升格卡变 8 卡，
 * 故工坊卡一律按名字点、禁止 nth-child（卡序随候选移位）；
 * 核心公式 = 波*3 + floor(击杀/5) + 通关50 + min(30,floor(剩余金/10)) + 新成就*40；
 * 共鸣是手动牌：首专精发 1 张充能（不自动生效），点 #resonance-btn 才激活 12 秒；
 * 遗物双槽：第二槽核心商店 400 买断，槽1/槽2 分别装备、同一件不占两槽。
 */
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const DIR = resolve(ROOT, opt('--dir', 'dist'));
const EXT_URL = opt('--url', null);
const SHOTS = resolve(ROOT, opt('--shots-dir', 'shots'));
mkdirSync(SHOTS, { recursive: true });
const ONLY = opt('--only', '') ? opt('--only', '').split(',') : null;
const EXPECT_DEFAULT_LANG = opt('--expect-default-lang',
  basename(DIR).includes('crazygames') ? 'en' : 'zh');
const TARGET_TAG = EXT_URL ? 'url' : basename(DIR);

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
function serve(dir) {
  return new Promise((res, rej) => {
    if (!existsSync(join(dir, 'index.html'))) { rej(new Error(`no index.html in ${dir}`)); return; }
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

// ---------- 断言与覆盖记账 ----------
const checks = [];
const covered = new Set();
const uncoveredNotes = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const eq = (name, got, want) => check(name, got === want, `got=${got} want=${want}`);
const approx = (name, got, want, tol = 0.51) =>
  check(name, Math.abs(got - want) <= tol, `got=${got} want≈${want}±${tol}`);
const mark = (group) => covered.add(group);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ALL_UNLOCKS = ['tower:sniper', 'tower:furnace', 'tower:beacon', 'skill:arcStrike',
  'map:twinFoundry', 'map:ringworks', 'difficulty:hard', 'difficulty:endless',
  'difficulty:overdrive', 'mode:dailySeed', 'event:blackMarket', 'event:doubleShift',
  'event:kingsGaze', 'relic:relicGold', 'relic:relicInterest', 'relic:relicGate',
  'relic:relicCooldown', 'relic:relicSell', 'relic:relicCore', 'relic:relicSpec',
  'relic:relicSlow', 'relic:relicDesperate', 'relic:relicEvolution',
  'affix:affixSwift', 'affix:affixElite'];
function profileObj(over = {}) {
  return {
    version: 1, unlocks: [], achievements: [], records: {}, best: null,
    language: null, settings: { muted: false, musicVolume: 0.9, sfxVolume: 1, fxQuality: 'auto' },
    runs: 0, cores: 0, equippedRelic: null, relicSlot2Unlocked: false,
    equippedRelic2: null, achievementCoresClaimed: [],
    wins: 0, hardWins: 0, maxWave: 0,
    deviceId: 'qa-device', firstDate: '2026-12-24', ...over,
  };
}
const seededProfile = (over = {}) => profileObj({
  unlocks: ALL_UNLOCKS, runs: 15, cores: 10, maxWave: 20, wins: 1, ...over,
});

async function main() {
  const chromium = await loadChromium();
  let srv = null, base = EXT_URL;
  if (!base) ({ srv, url: base } = await serve(DIR));
  console.log(`target=${EXT_URL || DIR} expectDefaultLang=${EXPECT_DEFAULT_LANG} shots=${SHOTS}`);
  const browser = await chromium.launch({
    headless: true, args: ['--no-sandbox'], executablePath: findExe(),
  });

  async function newPage(lang, { mobile = false, seed = null, init = null } = {}) {
    const ctx = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 720 },
      ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    try {
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'],
        { origin: new URL(base).origin });
    } catch { /* 剪贴板权限拿不到时分享分支会如实 FAIL */ }
    if (seed) {
      await ctx.addInitScript((p) => {
        try { localStorage.setItem('gearforge-defense:profile-v1', JSON.stringify(p)); } catch {}
      }, seed);
    }
    if (init) await ctx.addInitScript(init);
    const page = await ctx.newPage();
    page.errors = [];
    page.on('console', (m) => {
      if (m.type() === 'error' && !/ERR_TUNNEL|supabase/.test(m.text()))
        page.errors.push(m.text().slice(0, 160));
    });
    page.on('pageerror', (e) => page.errors.push(String(e).slice(0, 160)));
    page.on('requestfailed', (r) => {
      if (/127\.0\.0\.1|localhost|github\.io/.test(r.url()))
        page.errors.push(`reqfail ${r.url()}`);
    });
    const url = lang ? `${base}${base.includes('?') ? '&' : '?'}lang=${lang}` : base;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    const loaded = await page.waitForFunction(() => {
      const b = document.getElementById('start-btn');
      return window.__gearforge?.scene?.isLoaded
        && b && b.getBoundingClientRect().width > 0;
    }, null, { timeout: 90000 }).then(() => true).catch(() => false);
    if (!loaded) console.log('  (warning: scene/layout not ready within 90s)');
    await sleep(500);
    return { ctx, page };
  }

  const forcedClicks = [];
  // 真点：先 Playwright 完整可点性检查；超时则判点击是否已送达
  // （元素自隐藏或文案变化 = 已送达，绝不补点防双击），未送达才坐标真点。
  const elState = (page, sel) => page.evaluate((q) => {
    const el = document.querySelector(q);
    if (!el) return { width: 0, text: '' };
    const r = el.getBoundingClientRect();
    return { width: r.width, text: el.textContent.trim().slice(0, 80),
      cx: r.x + r.width / 2, cy: r.y + r.height / 2,
      rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
      display: getComputedStyle(el).display,
      visibility: getComputedStyle(el).visibility,
      topAtCenter: (() => { const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return t ? (t.id || t.className || t.tagName) : null; })(),
      titleOn: document.getElementById('title-overlay')?.classList.contains('on'),
      hudOn: document.getElementById('hud')?.classList.contains('on'),
      phase: window.__gearforge?.state?.phase,
      gold: window.__gearforge?.state?.gold ?? null,
      cores: window.__gearforge?.profile?.cores ?? null,
      overlays: ['title-overlay','hud','share-overlay','event-overlay','revive-overlay',
        'pause-overlay','codex-overlay','settings-overlay','howto-overlay',
        'settlement-overlay','build-sheet','tower-sheet','coach-card']
        .map((id) => document.getElementById(id)?.classList.contains('on') ? '1' : '0').join('') };
  }, sel).catch(() => ({ width: 0, text: '' }));
  async function realClick(page, sel, group, isTap) {
    if (group) mark(group);
    const before = await elState(page, sel);
    try {
      if (isTap) await page.tap(sel, { timeout: 2500 });
      else await page.click(sel, { timeout: 2500 });
    } catch (e1) {
      const dump = await elState(page, sel);
      console.log(`  (${isTap ? 'tap' : 'click'} fallback ${sel}: ${JSON.stringify(dump)})`);
      // 动态文案按钮（倒计时/金币/冷却每秒变字）文案变化不算送达证据
      const dynamicText = /next-wave|dock-|skill-|gate-|airdrop|spec-ready|quick-spend|workshop|global-oc|hud-/.test(sel);
      // 金币/核心变了 = 点击已送达（快花按钮脉冲动画让 Playwright 超时但其实点中了，
      // 旧逻辑补点会花第二份 300 金）
      const spendSel = /dock-|workshop|global-oc|quick-spend|spec-ready|evolve|gate-|airdrop|share-|build-card|act-btn|shop-buy|next-wave/.test(sel);
      const moneyMoved = spendSel && ((before.gold !== null && dump.gold !== null && dump.gold !== before.gold)
        || (before.cores !== null && dump.cores !== null && dump.cores !== before.cores));
      if (before.width > 0 && (dump.width === 0 || dump.overlays !== before.overlays
        || moneyMoved || (!dynamicText && dump.text !== before.text))) {
        console.log(`  (delivered, element hid/changed itself: ${sel})`);
      } else if (dump.width > 0) {
        forcedClicks.push(sel);
        if (isTap) await page.touchscreen.tap(dump.cx, dump.cy);
        else await page.mouse.click(dump.cx, dump.cy);
      } else if (before.width === 0) {
        await sleep(2500);
        if (isTap) await page.tap(sel, { timeout: 8000 });
        else await page.click(sel, { timeout: 8000 });
      } else throw e1;
    }
    await sleep(isTap ? 400 : 320);
  }
  const click = (page, sel, group) => realClick(page, sel, group, false);
  const tap = (page, sel, group) => realClick(page, sel, group, true);
  const text = (page, sel) => page.evaluate((s) =>
    document.querySelector(s)?.textContent?.trim() || '', sel).catch(() => '');
  const vis = (page, sel) => page.evaluate((s) => {
    const e = document.querySelector(s);
    return !!e && e.offsetParent !== null && getComputedStyle(e).display !== 'none';
  }, sel).catch(() => false);
  const hasClass = (page, sel, cls) => page.evaluate(([s, c]) =>
    document.querySelector(s)?.classList.contains(c) ?? false, [sel, cls]).catch(() => false);
  const st = (page) => page.evaluate(() => {
    const s = window.__gearforge.state;
    if (!s) return null;
    return {
      phase: s.phase, wave: s.wave, gold: s.gold, coreHp: s.coreHp, coreHpMax: s.coreHpMax,
      prepSecondsLeft: s.prepSecondsLeft ?? null,
      towers: s.towers.map((t) => ({ id: t.id, kind: t.kind, level: t.level, spec: t.spec,
        targetMode: t.targetMode, invested: t.invested, overcharge: t.overcharge ?? 0,
        evolved: !!t.evolved, col: t.col, row: t.row, disabledLeft: t.disabledLeft })),
      enemies: s.enemies.length, gates: { ...s.gates },
      gatesDisabled: { ...(s.gatesDisabled || {}) },
      cooldowns: { ...s.skillCooldowns }, overloadLeft: s.overloadLeft ?? 0,
      resonanceLeft: s.resonanceLeft ?? 0, resonanceCharges: s.resonanceCharges ?? null,
      deepPressure: s.deepPressure ?? null, isDeepPressure: !!s.isDeepPressure,
      evolutionsUsed: s.evolutionsUsed ?? null, relicIds: [...(s.relicIds || [])],
      airdropsLeft: s.airdropsLeft ?? null,
      globalOvercharge: s.globalOvercharge ?? 0, corePlating: s.corePlating ?? 0,
      heartgearOverclock: !!s.heartgearOverclock, challengeAffixes: [...(s.challengeAffixes || [])],
      overloadBranch: s.overloadBranch ?? null, wagerWave: s.wagerWave ?? 0,
      pendingEventChoice: s.pendingEventChoice,
      stats: { kills: s.stats.kills, leaks: s.stats.leaks, towersBuilt: s.stats.towersBuilt,
        towersSold: s.stats.towersSold, upgrades: s.stats.upgrades ?? null,
        specsChosen: s.stats.specsChosen, skillsUsed: s.stats.skillsUsed,
        skillsUsedByKind: { ...s.stats.skillsUsedByKind },
        gatesOpened: s.stats.gatesOpened, eventsChosen: [...s.stats.eventsChosen],
        resonanceUses: s.stats.resonanceUses ?? null,
        evolutionsBought: s.stats.evolutionsBought ?? null,
        sinkGoldSpent: { ...(s.stats.sinkGoldSpent || {}) },
        goldFromEarlyCall: s.stats.goldFromEarlyCall, goldEarned: s.stats.goldEarned },
    };
  });
  const prof = (page) => page.evaluate(() => {
    const p = window.__gearforge.profile;
    return { runs: p.runs, cores: p.cores, unlocks: [...p.unlocks],
      achievements: [...(p.achievements || [])],
      equippedRelic: p.equippedRelic, equippedRelic2: p.equippedRelic2 ?? null,
      relicSlot2Unlocked: !!p.relicSlot2Unlocked, language: p.language,
      muted: p.settings.muted, fxQuality: p.settings.fxQuality,
      langStored: localStorage.getItem('gearforge-defense:lang'),
      coachStored: localStorage.getItem('gearforge-defense:coach') };
  });
  const setState = (page, patch) => page.evaluate((p) => {
    Object.assign(window.__gearforge.state, p);
  }, patch);
  const waitState = (page, pred, timeout = 60000) =>
    page.waitForFunction(pred, null, { timeout, polling: 250 }).then(() => true).catch(() => false);
  const shot = (page, name) =>
    page.screenshot({ path: join(SHOTS, `qa-${TARGET_TAG}-${name}.png`) }).catch(() => {});
  const noErrors = (page, label) =>
    check(`${label} 0 console/page/req errors`, page.errors.length === 0,
      page.errors.join('; ') || 'clean');
  const moneySnap = (page) => page.evaluate(() => ({
    gold: window.__gearforge?.state?.gold ?? null,
    cores: window.__gearforge?.profile?.cores ?? null,
  })).catch(() => ({ gold: null, cores: null }));
  const moneyMoved = (a, b) => (a.gold !== null && b.gold !== null && a.gold !== b.gold)
    || (a.cores !== null && b.cores !== null && a.cores !== b.cores);
  // 工坊卡标价读 .cost 元素（整卡 textContent 拼接会把 Lv0 和价格粘成一串数字）
  const workshopCardFee = (page, re) => page.evaluate((src) => {
    const rx = new RegExp(src);
    const card = [...document.querySelectorAll('#build-cards .build-card')]
      .find((c) => rx.test(c.querySelector('.nm')?.textContent || ''));
    return Number((card?.querySelector('.cost')?.textContent || '').match(/(\d+)/)?.[1] ?? NaN);
  }, re).catch(() => NaN);
  // 按可见名字真点（工坊卡序随升格候选移位、图鉴行序随目录变，nth-child 必过期）。
  // re 是正则源字符串，在页面里匹配 textContent；找不到返回 ''，由调用方断言。
  async function clickByText(page, sel, re, group) {
    if (group) mark(group);
    const idx = await page.evaluate(([s, src]) => {
      const rx = new RegExp(src);
      return [...document.querySelectorAll(s)]
        .findIndex((e) => rx.test(e.textContent || ''));
    }, [sel, re]).catch(() => -1);
    if (idx < 0) return '';
    const label = await page.evaluate(([s, i]) =>
      document.querySelectorAll(s)[i]?.textContent?.trim().replace(/\s+/g, ' ').slice(0, 60) || '',
    [sel, idx]).catch(() => '');
    const moneyBefore = await moneySnap(page);
    try {
      await page.locator(sel).nth(idx).click({ timeout: 4000 });
    } catch {
      // 超时但钱已动 = 已送达，绝不补点（护甲/全塔过载补点会多买一层）
      if (!moneyMoved(moneyBefore, await moneySnap(page))) {
        const box = await page.locator(sel).nth(idx).boundingBox().catch(() => null);
        if (!box) return '';
        forcedClicks.push(`${sel}~${re}`);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      }
    }
    await sleep(420);
    return label;
  }
  // 点「某行里的按钮」：行按名字找、按钮按名字找（核心商店行序随目录变）。
  async function clickInRow(page, rowSel, rowRe, btnSel, btnRe, group) {
    if (group) mark(group);
    const idx = await page.evaluate(([rs, rSrc, bs, bSrc]) => {
      const rRx = new RegExp(rSrc); const bRx = new RegExp(bSrc);
      const btns = [...document.querySelectorAll(bs)];
      const row = [...document.querySelectorAll(rs)]
        .find((e) => rRx.test(e.textContent || ''));
      if (!row) return -1;
      const btn = [...row.querySelectorAll('button')]
        .find((b) => bRx.test(b.textContent || ''));
      return btn ? btns.indexOf(btn) : -1;
    }, [rowSel, rowRe, btnSel, btnRe]).catch(() => -1);
    if (idx < 0) return '';
    const label = await page.evaluate(([bs, i]) =>
      document.querySelectorAll(bs)[i]?.textContent?.trim().slice(0, 60) || '',
    [btnSel, idx]).catch(() => '');
    const moneyBefore = await moneySnap(page);
    try {
      await page.locator(btnSel).nth(idx).click({ timeout: 4000 });
    } catch {
      if (!moneyMoved(moneyBefore, await moneySnap(page))) {
        const box = await page.locator(btnSel).nth(idx).boundingBox().catch(() => null);
        if (!box) return '';
        forcedClicks.push(`${btnSel}~${rowRe}`);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      }
    }
    await sleep(420);
    return label;
  }
  // 首屏可达：元素可见、矩形完整落在视口内、中心点命中自己或其子元素（没被别的层盖住）。
  // 抓 2026-12-24 报告真问题：手机 HUD 共鸣按钮出屏/金币波次被遮、结算按钮在首屏外。
  async function firstScreen(page, label, ids, group) {
    if (group) mark(group);
    const rows = await page.evaluate((list) => list.map((id) => {
      const e = document.getElementById(id);
      if (!e) return { id, ok: false, why: 'missing' };
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      const visible = r.width > 0 && r.height > 0
        && cs.display !== 'none' && cs.visibility !== 'hidden';
      const inView = r.x >= -0.5 && r.y >= -0.5
        && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
      const cx = Math.min(Math.max(r.x + r.width / 2, 0), innerWidth - 1);
      const cy = Math.min(Math.max(r.y + r.height / 2, 0), innerHeight - 1);
      const hit = document.elementFromPoint(cx, cy);
      // 不可点元素（金币条 pointer-events:none、disabled 按钮）elementFromPoint 必穿透，
      // 改查中心点有没有被别的可见按钮盖住（手机金币/波次被空投遮挡就是这种）。
      const clickThrough = cs.pointerEvents === 'none' || e.disabled;
      const cover = clickThrough
        ? [...document.querySelectorAll('button')].find((b) => {
          if (b === e || e.contains(b) || b.contains(e) || b.offsetParent === null) return false;
          const br = b.getBoundingClientRect();
          return br.width > 0 && cx >= br.x && cx <= br.right && cy >= br.y && cy <= br.bottom;
        })
        : null;
      const hitSelf = clickThrough ? !cover
        : !!hit && (hit === e || e.contains(hit));
      return { id, ok: visible && inView && hitSelf, visible, inView, hitSelf,
        rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
        hit: cover ? `covered-by:${cover.id || cover.className}`
          : hit ? (hit.id || hit.className || hit.tagName) : null,
        vw: innerWidth, vh: innerHeight };
    }), ids).catch((e) => [{ id: '*', ok: false, why: String(e).slice(0, 120) }]);
    const bad = rows.filter((r) => !r.ok);
    check(label, bad.length === 0,
      bad.length ? JSON.stringify(bad) : `${rows.length} elements in ${rows[0]?.vw}x${rows[0]?.vh}`);
    return rows;
  }
  // 分享弹窗真流程：复制 -> 等 3 秒领取解锁 -> 领取
  async function shareCopyClaim(page) {
    mark('share:copy'); mark('share:claim');
    await click(page, '#share-copy-btn');
    const claimReady = await page.waitForFunction(() => {
      const b = document.getElementById('share-claim-btn');
      return b && b.style.display !== 'none' && !b.disabled;
    }, null, { timeout: 8000 }).then(() => true).catch(() => false);
    check('share claim unlocks after copy+wait', claimReady);
    if (claimReady) await click(page, '#share-claim-btn');
    await sleep(400);
    check('share modal closed after claim', !(await hasClass(page, '#share-overlay', 'on')));
  }
  async function scenario(name, fn) {
    if (ONLY && !ONLY.includes(name)) return;
    console.log(`\n== scenario ${name} ==`);
    try { await fn(); }
    catch (e) { check(`scenario ${name} completes`, false, String(e).slice(0, 300)); }
  }

  // ---------- A 默认语言（无 ?lang=、新访客） ----------
  await scenario('default-lang', async () => {
    const { ctx, page } = await newPage(null);
    const start = await text(page, '#start-btn');
    const isEn = /Start Defense/.test(start);
    const isZh = /开始防守/.test(start);
    check('default language matches target expectation',
      EXPECT_DEFAULT_LANG === 'en' ? isEn : isZh,
      `start="${start}" expect=${EXPECT_DEFAULT_LANG} target=${TARGET_TAG}`);
    mark('title:start-visible');
    noErrors(page, 'default-lang');
    await ctx.close();
  });

  // ---------- A2 坏存档矩阵 ----------
  await scenario('bad-saves', async () => {
    const cases = [
      ['garbage-json', () => { try {
        localStorage.setItem('gearforge-defense:profile-v1', '{oops');
        localStorage.setItem('gearforge-defense:coach', '[[[');
        localStorage.setItem('gearforge-defense:lang', 'fr');
      } catch {} }],
      ['future-version', () => { try {
        localStorage.setItem('gearforge-defense:profile-v1',
          JSON.stringify({ version: 99, runs: 50, cores: 999 }));
      } catch {} }],
      ['wrong-types', () => { try {
        localStorage.setItem('gearforge-defense:profile-v1', JSON.stringify({
          version: 1, runs: 'x', cores: -5, unlocks: 'nope',
          settings: { muted: 'yes', fxQuality: 'ultra' }, language: 'xx',
        }));
      } catch {} }],
    ];
    for (const [label, init] of cases) {
      const { ctx, page } = await newPage('zh', { init });
      check(`bad-save ${label}: title loads`, /开始防守/.test(await text(page, '#start-btn')),
        await text(page, '#start-btn'));
      await click(page, '#start-btn', 'bad-save:start');
      await sleep(600);
      const s = await st(page);
      check(`bad-save ${label}: run starts sane`,
        s && s.phase === 'prep' && s.wave === 1 && s.gold > 0 && s.coreHp > 0,
        JSON.stringify(s && { phase: s.phase, wave: s.wave, gold: s.gold, coreHp: s.coreHp }));
      noErrors(page, `bad-save ${label}`);
      await ctx.close();
    }
    mark('save:bad-profile'); mark('save:future-version'); mark('save:wrong-types');
  });

  // ---------- B 中文新档：标题全弹窗 + 首局真流程 ----------
  await scenario('zh-fresh', async () => {
    const { ctx, page } = await newPage('zh');
    // 可点元素枚举（标题屏）
    const titleButtons = await page.evaluate(() =>
      [...document.querySelectorAll('#title-overlay button')]
        .filter((b) => b.offsetParent !== null)
        .map((b) => b.id || b.className));
    check('title clickable enumeration ==5 (start+4 icons)', titleButtons.length === 5, titleButtons.join(','));
    check('zh codex progress 0/35', /收藏 0\/35/.test(await page.evaluate(() =>
      document.getElementById('codex-btn')?.getAttribute('aria-label') || '')));
    await click(page, '#mode-btn', 'title:mode-panel');
    const lockedModes = await page.evaluate(() =>
      [...document.querySelectorAll('#mode-row .mode-btn.locked')].length);
    check('fresh profile locked modes shown (clickable for unlock hint)', lockedModes >= 3, `locked=${lockedModes}`);
    mark('title:mode-locked');
    await click(page, '#mode-close-btn', 'mode:close');
    // 图鉴 6 页签逐个真点 + 内容行数（序：核心商店/收集图鉴/塔/敌人/遗物/成就）
    await click(page, '#codex-btn', 'title:codex');
    check('codex opens', await hasClass(page, '#codex-overlay', 'on'));
    const tabLabels = await page.evaluate(() =>
      [...document.querySelectorAll('#codex-tabs .codex-tab')]
        .map((b) => b.textContent.trim()));
    eq('codex 6 tabs in order', tabLabels.join(','),
      '机关枢铺子,收藏图鉴,塔,敌人,遗物,功名册');
    const tabCount = tabLabels.length;
    for (let i = 0; i < tabCount; i++) {
      await page.click(`#codex-tabs .codex-tab:nth-child(${i + 1})`);
      await sleep(300);
      const rows = await page.evaluate(() =>
        document.querySelectorAll('#codex-body .codex-row').length);
      const sel = await page.evaluate((idx) =>
        document.querySelectorAll('#codex-tabs .codex-tab')[idx]?.classList.contains('sel'), i);
      check(`codex tab ${i} rows>0 and selected`, rows > 0 && sel, `rows=${rows} sel=${sel}`);
      mark(`codex:tab-${i}`);
    }
    await shot(page, 'codex');
    await click(page, '#codex-close-btn', 'codex:close');
    check('codex closes', !(await hasClass(page, '#codex-overlay', 'on')));
    // 玩法说明
    await click(page, '#howto-btn', 'title:howto');
    check('howto body non-trivial', (await text(page, '#howto-body')).length > 50,
      `${(await text(page, '#howto-body')).length} chars`);
    await click(page, '#howto-close-btn', 'howto:close');
    // 设置：声音/特效/弹窗内切语言
    await click(page, '#settings-btn', 'title:settings');
    check('settings opens', await hasClass(page, '#settings-overlay', 'on'));
    const p0 = await prof(page);
    await click(page, '#settings-sound-btn', 'settings:sound');
    eq('settings sound toggles muted', (await prof(page)).muted, !p0.muted);
    await click(page, '#settings-sound-btn');
    eq('settings sound toggles back', (await prof(page)).muted, p0.muted);
    const fxSeq = [];
    for (let i = 0; i < 3; i++) {
      await click(page, '#settings-fx-btn', 'settings:fx');
      fxSeq.push((await prof(page)).fxQuality);
    }
    eq('settings fx cycles high>low>auto', fxSeq.join('>'), 'high>low>auto');
    await click(page, '#settings-lang-btn', 'settings:lang');
    check('settings lang switch to en in-place',
      /Settings|Sound/.test(await text(page, '#settings-overlay'))
      && (await prof(page)).langStored === 'en',
      `stored=${(await prof(page)).langStored}`);
    await click(page, '#settings-lang-btn');
    eq('settings lang switch back zh stored', (await prof(page)).langStored, 'zh');
    await click(page, '#settings-close-btn', 'settings:close');
    // 开局
    await click(page, '#start-btn', 'title:start');
    await sleep(700);
    let s = await st(page);
    eq('fresh run phase prep wave1', `${s.phase}/${s.wave}`, 'prep/1');
    eq('fresh run start gold 205 (165+40 first-run)', Math.round(s.gold), 205);
    eq('fresh run core 25 (20+5 first-run)', s.coreHp, 25);
    check('dock 3 entrances with prices',
      /建塔/.test(await text(page, '#dock-build-btn'))
      && /进阶/.test(await text(page, '#dock-upgrade-btn'))
      && /绝技/.test(await text(page, '#dock-skill-btn')),
      `${await text(page, '#dock-build-btn')} | ${await text(page, '#dock-upgrade-btn')} | ${await text(page, '#dock-skill-btn')}`);
    check('gold chip says what gold buys', /金币能买/.test(await text(page, '#gold-canbuy')),
      await text(page, '#gold-canbuy'));
    check('codex hud progress 0/35', /收藏 0\/35/.test(await text(page, '#codex-hud-btn')),
      await text(page, '#codex-hud-btn'));
    await shot(page, 'prep');
    // 速度 1->2->3（战斗加速，后面再验回 1）
    await click(page, '#speed-btn', 'hud:speed');
    check('speed 2x label', /二倍速|2/.test(await text(page, '#speed-btn')), await text(page, '#speed-btn'));
    await click(page, '#speed-btn');
    check('speed 3x label', /三倍速|3/.test(await text(page, '#speed-btn')), await text(page, '#speed-btn'));
    // 建塔：dock -> 推荐迫击炮卡
    await click(page, '#dock-build-btn', 'dock:build');
    check('build sheet gold note', /金币还能进阶/.test(await text(page, '#build-note')),
      await text(page, '#build-note'));
    const cardKinds = await page.evaluate(() =>
      [...document.querySelectorAll('#build-cards .build-card')].map((c) => c.dataset.kind));
    eq('build cards 7 kinds', cardKinds.join(','), 'rivet,mortar,cryo,tesla,sniper,furnace,beacon');
    const lockedCards = await page.evaluate(() =>
      [...document.querySelectorAll('#build-cards .build-card.locked-card')]
        .map((c) => c.dataset.kind));
    eq('fresh locked towers sniper/furnace/beacon', lockedCards.join(','), 'sniper,furnace,beacon');
    mark('build:locked-cards');
    const g0 = (await st(page)).gold;
    await click(page, '#build-cards .build-card[data-kind="mortar"]', 'build:mortar');
    s = await st(page);
    eq('mortar built', s.towers.map((t) => t.kind).join(','), 'mortar');
    approx('mortar cost deducted 100', g0 - s.gold, 100);
    // 第二座铆钉
    await click(page, '#dock-build-btn');
    await click(page, '#build-cards .build-card[data-kind="rivet"]', 'build:rivet');
    s = await st(page);
    eq('rivet built gold 55', Math.round(s.gold), 55);
    // 买不起：雷符 100 > 55，真点 cant 卡不应扣钱建塔
    await click(page, '#dock-build-btn');
    const teslaCant = await hasClass(page, '#build-cards .build-card[data-kind="tesla"]', 'cant');
    check('tesla card marked cant-afford', teslaCant);
    await click(page, '#build-cards .build-card[data-kind="tesla"]', 'build:cant-afford');
    s = await st(page);
    check('cant-afford click builds nothing, gold intact',
      s.towers.length === 2 && Math.round(s.gold) === 55,
      `towers=${s.towers.length} gold=${s.gold}`);
    await click(page, '#build-close', 'build:close');
    // 升级 dock：最便宜是铆钉 27
    await click(page, '#dock-upgrade-btn', 'dock:upgrade');
    check('tower sheet shows spec path', /绝学|双弩|破甲/.test(await text(page, '#tower-info')),
      await text(page, '#tower-info'));
    const g1 = (await st(page)).gold;
    await click(page, '#tower-actions .act-btn.coach-pulse', 'tower:upgrade');
    s = await st(page);
    const rivet = s.towers.find((t) => t.kind === 'rivet');
    eq('rivet upgraded to Lv2', rivet.level, 2);
    approx('upgrade cost deducted 27', g1 - s.gold, 27);
    await click(page, '#tower-close', 'tower:close');
    // 索敌模式循环（迫击炮面板：升级 dock 下一最便宜是迫击炮 48）
    await click(page, '#dock-upgrade-btn');
    s = await st(page);
    const mortar = s.towers.find((t) => t.kind === 'mortar');
    const modes = [mortar.targetMode];
    for (let i = 0; i < 3; i++) {
      // 索敌按钮是 ghost 类中带索敌文案者
      const clicked = await page.evaluate(() => {
        const btns = [...document.querySelectorAll('#tower-actions .act-btn.ghost')];
        const b = btns.find((x) => /索敌|优先/.test(x.textContent));
        if (b) { b.click(); return b.textContent.trim(); }
        return '';
      });
      await sleep(350);
      modes.push((await st(page)).towers.find((t) => t.kind === 'mortar').targetMode);
      if (i === 0) check('target mode button found', !!clicked, clicked);
    }
    eq('target mode cycles first>strong>weak>first', modes.join('>'),
      'first>strong>weak>first');
    mark('tower:target-mode');
    await click(page, '#tower-close');
    // 买不起的门/全塔过载/工坊（金币 28）：布防倒计时可能已自动开波、赏金在涨，
    // 慢环境下钱包会先涨过全塔过载价——暂停 sim 并把金币钉回 28 再验买不起
    console.log('[setup] pause sim + set gold=28 for cant-afford sinks');
    await page.evaluate(() => window.__gearforge.scene.setPaused(true));
    await setState(page, { gold: 28 });
    s = await st(page);
    eq('gold before cant-afford sinks', Math.round(s.gold), 28);
    await click(page, '#gate-a-btn', 'gate:cant-afford');
    s = await st(page);
    check('gate A cant-afford stays closed, gold not deducted',
      s.gates.A === false && s.gold >= 27.5, `gateA=${s.gates.A} gold=${s.gold}`);
    await click(page, '#global-oc-btn', 'global-oc:cant-afford');
    s = await st(page);
    check('global OC cant-afford no stack, gold not deducted',
      s.globalOvercharge === 0 && s.gold >= 27.5,
      `stacks=${s.globalOvercharge} gold=${s.gold}`);
    await click(page, '#workshop-btn', 'workshop:open');
    // 原子快照：布防倒计时可能已自动开波、赏金在涨，金币与卡 disabled 必须同帧读，
    // 否则 28 金时读到的卡和后来涨到 50 金的钱包对不上（报告 FAIL#5 时序不稳）。
    const wsSnap = await page.evaluate(() => ({
      gold: Math.floor(window.__gearforge.state.gold),
      phase: window.__gearforge.state.phase,
      cards: [...document.querySelectorAll('#build-cards .build-card')]
        .map((c) => ({ disabled: c.classList.contains('cant'),
          name: c.querySelector('.nm')?.textContent || '',
          cost: Number((c.querySelector('.cost')?.textContent || '').match(/(\d+)/)?.[1] ?? NaN) })),
    }));
    eq('workshop 7 cards (no evolution candidate yet)', wsSnap.cards.length, 7);
    // 价读卡面标价（调参期不写死）：disabled 必须与标价>金币一致
    const wsPrice = (name) => wsSnap.cards.find((c) => c.name === name)?.cost ?? null;
    check('workshop card cant iff price>gold (wager also prep-only; clickable for hint)',
      wsSnap.cards.every((c) => {
        const price = wsPrice(c.name);
        if (price === null) return false;
        const wantDisabled = price > wsSnap.gold
          || (/赏金下注/.test(c.name) && wsSnap.phase !== 'prep');
        return c.disabled === wantDisabled;
      }),
      `gold=${wsSnap.gold} phase=${wsSnap.phase} ${JSON.stringify(wsSnap.cards)}`);
    mark('workshop:cant-afford');
    await click(page, '#build-close', 'workshop:close');
    await page.evaluate(() => window.__gearforge.scene.setPaused(false));
    // 开波 -> 引导卡跳过 -> 技能 dock 放过载（布防倒计时可能已自动开波）
    const phaseBeforeWave = (await st(page)).phase;
    if (phaseBeforeWave === 'prep') {
      await click(page, '#next-wave-btn', 'hud:next-wave');
    } else {
      console.log(`  (wave auto-started by prep countdown, phase=${phaseBeforeWave})`);
      uncoveredNotes.push('zh-fresh wave1 auto-started; next-wave button covered in wave2/seeded/mobile');
    }
    check('combat started', await waitState(page,
      () => window.__gearforge.state.phase === 'combat', 15000));
    const coachUp = await waitState(page,
      () => document.getElementById('coach-card')?.classList.contains('on'), 45000);
    check('skill coach appears wave1 combat', coachUp, await text(page, '#coach-title'));
    if (coachUp) {
      await click(page, '#coach-skip', 'coach:skip');
      check('coach skip hides card', !(await hasClass(page, '#coach-card', 'on')));
      const coachStored = (await prof(page)).coachStored;
      check('coach done flag persisted', !!coachStored && /skill/.test(coachStored),
        coachStored || 'none');
    }
    // 慢环境下波次可能先清完回布防、过载只能战斗中放：等战斗+就绪再点，
    // 布防就提前开波重试（上限 90 秒），不把时序抖动记成技能坏了
    for (let i = 0; i < 30; i++) {
      const cur = await st(page);
      if (cur.stats.skillsUsed >= 1) break;
      if (cur.phase === 'prep') {
        await click(page, '#next-wave-btn').catch(() => {});
        await waitState(page, () => window.__gearforge.state.phase === 'combat', 15000);
      }
      await waitState(page,
        () => document.getElementById('dock-skill-btn')?.classList.contains('ready')
          && window.__gearforge.state.phase === 'combat', 15000);
      if ((await st(page)).phase === 'combat') await click(page, '#dock-skill-btn', 'dock:skill');
    }
    s = await st(page);
    check('overload fired via dock (skillsUsed>=1, cd>0, active>0)',
      s.stats.skillsUsed >= 1 && s.cooldowns.overload > 0 && s.overloadLeft > 0,
      `used=${s.stats.skillsUsed} cd=${s.cooldowns.overload} left=${s.overloadLeft} phase=${s.phase} dock="${await text(page, '#dock-skill-btn')}"`);
    await shot(page, 'combat');
    // 静音/暂停/恢复/局内图鉴
    const muted0 = (await prof(page)).muted;
    await click(page, '#mute-btn', 'hud:mute');
    eq('mute toggles profile muted', (await prof(page)).muted, !muted0);
    await click(page, '#mute-btn');
    eq('mute toggles back', (await prof(page)).muted, muted0);
    await click(page, '#pause-btn', 'hud:pause');
    check('pause overlay opens', await hasClass(page, '#pause-overlay', 'on'));
    await click(page, '#resume-btn', 'pause:resume');
    check('pause overlay closes on resume', !(await hasClass(page, '#pause-overlay', 'on')));
    await click(page, '#codex-hud-btn', 'hud:codex');
    check('in-run codex opens', await hasClass(page, '#codex-overlay', 'on'));
    await click(page, '#codex-close-btn');
    // 等清波 -> 下一波布防，提前开波奖金数值。3 倍速下布防窗口只有几秒、
    // 第 4 波还有事件二选一挡路：轮询处理事件/关面板，抓到任一波>=2 的布防就提前开波，
    // 不能死等 prep+wave2 精确瞬间（报告 dist 轮就是这样冲到第 4 波事件弹窗中断）。
    let prepWave = null;
    const prepDeadline = Date.now() + 180000;
    while (Date.now() < prepDeadline && prepWave === null) {
      s = await st(page);
      if (!s) break;
      // 布防剩时太短（3 倍速下点击可能落在自动开波后、奖金为 0）就等下一波布防
      if (s.phase === 'prep' && s.wave >= 2 && (s.prepSecondsLeft ?? 99) > 2) {
        prepWave = s.wave; break;
      }
      if (s.phase === 'eventChoice') {
        await page.click('#event-cards .event-card:nth-child(1)').catch(() => {});
        await sleep(500);
      } else if (s.phase === 'reviveOffer') {
        check('zh-fresh survives to wave>=2 prep (no revive offer)', false,
          `wave=${s.wave} core=${s.coreHp}`);
        break;
      } else {
        if (await hasClass(page, '#build-sheet', 'on')) await click(page, '#build-close');
        else if (await hasClass(page, '#tower-sheet', 'on')) await click(page, '#tower-close');
        else await sleep(300);
      }
    }
    s = await st(page);
    check('wave1 cleared, reached prep wave>=2', prepWave !== null,
      `prepWave=${prepWave} phase=${s.phase} wave=${s.wave} kills=${s.stats.kills} core=${s.coreHp}`);
    if (prepWave !== null) {
      const earlyBefore = s.stats.goldFromEarlyCall;
      await click(page, '#next-wave-btn', 'hud:next-wave');
      s = await st(page);
      check(`early call bonus paid >0 on wave${prepWave}`,
        s.phase === 'combat' && s.stats.goldFromEarlyCall > earlyBefore,
        `early ${earlyBefore}->${s.stats.goldFromEarlyCall}`);
      mark('hud:early-call-bonus');
    }
    // 暂停重开 -> 全新一局数值
    await click(page, '#pause-btn');
    await click(page, '#pause-restart-btn', 'pause:restart');
    await sleep(700);
    s = await st(page);
    check('pause restart fresh run',
      s.phase === 'prep' && s.wave === 1 && s.towers.length === 0
      && Math.round(s.gold) === 205 && s.coreHp === 25,
      JSON.stringify({ phase: s.phase, wave: s.wave, towers: s.towers.length, gold: s.gold, core: s.coreHp }));
    // 暂停退出回标题
    await click(page, '#pause-btn');
    await click(page, '#pause-quit-btn', 'pause:quit');
    await sleep(500);
    check('pause quit back to title', await hasClass(page, '#title-overlay', 'on')
      && !(await hasClass(page, '#hud', 'on')));
    // 刷新：语言与引导标记保留
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    // 等加载文案换成开始按钮再断言语言（固定 sleep 会撞上「加载中…%」）
    await page.waitForFunction(() =>
      /开始防守|Start Defense/.test(document.getElementById('start-btn')?.textContent || ''),
    null, { timeout: 90000 }).catch(() => {});
    await sleep(300);
    check('reload keeps zh (no param)', /开始防守/.test(await text(page, '#start-btn')),
      await text(page, '#start-btn'));
    mark('save:lang-persist'); mark('save:coach-persist');
    noErrors(page, 'zh-fresh');
    await ctx.close();
  });

  // ---------- C 全解锁存档：7 塔/专精A·B/出售/索敌缺席/工坊/门/空投/雷符 ----------
  await scenario('seeded-full', async () => {
    const { ctx, page } = await newPage('zh', { seed: seededProfile() });
    check('seeded codex progress 25/35 (10 feats not buyable)',
      /收集 25\/35/.test(await page.evaluate(() =>
        document.getElementById('codex-btn')?.getAttribute('aria-label') || '')));
    // 模式/地图按钮逐个真点（模式面板内）
    await click(page, '#mode-btn', 'title:mode-panel-seeded');
    const modeBtns = await page.evaluate(() =>
      [...document.querySelectorAll('#mode-row .mode-btn:not(.affix-btn)')]
        .map((b) => ({ label: b.textContent.trim(), disabled: b.disabled })));
    check('seeded all modes/maps enabled', modeBtns.every((b) => !b.disabled),
      JSON.stringify(modeBtns));
    for (let i = 0; i < modeBtns.length; i++) {
      await page.click(`#mode-row .mode-btn:nth-child(${i + 1})`);
      await sleep(250);
      const sel = await page.evaluate((idx) =>
        document.querySelectorAll('#mode-row .mode-btn')[idx]?.classList.contains('sel'), i);
      check(`mode/map button ${i} (${modeBtns[i].label}) selects`, sel);
    }
    mark('title:modes'); mark('title:maps');
    // 挑战词缀开关：解锁后可切换（开->关，不带进本局免污染数值断言）
    await page.click('#mode-row .affix-btn[data-affix="affixSwift"]');
    await sleep(250);
    check('affix swift toggles on', await page.evaluate(() =>
      document.querySelector('#mode-row .affix-btn[data-affix="affixSwift"]')?.classList.contains('sel')));
    await page.click('#mode-row .affix-btn[data-affix="affixSwift"]');
    await sleep(250);
    check('affix swift toggles off', await page.evaluate(() =>
      !document.querySelector('#mode-row .affix-btn[data-affix="affixSwift"]')?.classList.contains('sel')));
    mark('affix:toggle');
    // 回到普通模式 + S 形地图（前两个模式按钮里普通是第 1 个，地图 S 形在模式后）
    await page.click('#mode-row .mode-btn:nth-child(1)');
    await sleep(250);
    const mapIdx = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('#mode-row .mode-btn')];
      return btns.findIndex((b) => /S形/.test(b.textContent));
    });
    if (mapIdx >= 0) await page.click(`#mode-row .mode-btn:nth-child(${mapIdx + 1})`);
    await sleep(250);
    await click(page, '#mode-close-btn', 'mode:close-seeded');
    // 图鉴遗物装备/卸下 + 落盘（遗物是第 5 页签；每件已拥有遗物槽1/槽2 两钮，
    // 第二槽未买断时槽2钮 disabled）
    await click(page, '#codex-btn');
    await page.click('#codex-tabs .codex-tab:nth-child(5)');
    await sleep(350);
    const equipBtns = await page.evaluate(() =>
      [...document.querySelectorAll('#codex-body .codex-row button.shop-buy')]
        .map((b) => ({ text: b.textContent.trim(), disabled: b.disabled })));
    check('relic equip buttons: 10 relics x 2 slots, slot2 locked disabled',
      equipBtns.length === 20
      && equipBtns.filter((b) => /槽1/.test(b.text)).every((b) => !b.disabled)
      && equipBtns.filter((b) => /槽2/.test(b.text)).every((b) => b.disabled),
      JSON.stringify(equipBtns.slice(0, 4)));
    await page.locator('#codex-body .codex-row button.shop-buy').nth(0).click();
    await sleep(350);
    let p = await prof(page);
    check('relic equipped slot1', !!p.equippedRelic && !p.equippedRelic2,
      `${p.equippedRelic}/${p.equippedRelic2}`);
    const rawSaved = await page.evaluate(() =>
      localStorage.getItem('gearforge-defense:profile-v1') || '');
    check('relic equip persisted to storage', rawSaved.includes(p.equippedRelic));
    await page.locator('#codex-body .codex-row button.shop-buy').nth(0).click();
    await sleep(350);
    p = await prof(page);
    eq('relic unequipped', p.equippedRelic, null);
    mark('codex:relic-equip');
    await click(page, '#codex-close-btn');
    // 开局数值（非首局）
    await click(page, '#start-btn');
    await sleep(700);
    let s = await st(page);
    eq('seeded run start gold 165', Math.round(s.gold), 165);
    eq('seeded run core 20', s.coreHp, 20);
    console.log('[setup] inject gold=5000 + pause sim for exact gold-delta asserts');
    await setState(page, { gold: 5000 });
    await page.evaluate(() => window.__gearforge.scene.setPaused(true));
    // 7 种塔逐个经建造卡真建
    const kinds = ['rivet', 'mortar', 'cryo', 'tesla', 'sniper', 'furnace', 'beacon'];
    const costs = { rivet: 50, mortar: 100, cryo: 60, tesla: 100, sniper: 110, furnace: 80, beacon: 90 };
    for (const kind of kinds) {
      const before = await st(page);
      await click(page, '#dock-build-btn');
      await click(page, `#build-cards .build-card[data-kind="${kind}"]`, `build:${kind}`);
      s = await st(page);
      check(`build ${kind} deducted ${costs[kind]}`,
        s.towers.some((t) => t.kind === kind)
        && Math.abs((before.gold - s.gold) - costs[kind]) < 0.51,
        `gold ${before.gold}->${s.gold} towers=${s.towers.map((t) => t.kind).join(',')}`);
    }
    eq('7 towers fielded', (await st(page)).towers.length, 7);
    await shot(page, 'seven-towers');
    const openSheet = async (kind) => {
      // [setup] 用 hud.onCell 打开指定塔面板（等价点该塔所在格），动作按钮仍真点
      await page.evaluate((k) => {
        const t = window.__gearforge.state.towers.find((x) => x.kind === k);
        window.__gearforge.hud.onCell(t.col, t.row);
      }, kind);
      await sleep(400);
    };
    // 专精 A（迫击炮）：升到 3 级 -> 首专精四分之一价 40
    await openSheet('mortar');
    await click(page, '#tower-actions .act-btn.coach-pulse', 'tower:upgrade-mortar');
    await click(page, '#tower-actions .act-btn.coach-pulse');
    s = await st(page);
    eq('mortar Lv3 before spec', s.towers.find((t) => t.kind === 'mortar').level, 3);
    const specBtnTexts = await page.evaluate(() =>
      [...document.querySelectorAll('#tower-actions .act-btn.coach-pulse')]
        .map((b) => b.textContent.trim().slice(0, 30)));
    eq('spec A/B both offered', specBtnTexts.length, 2);
    const gSpecA = s.gold;
    await clickByText(page, '#tower-actions .act-btn', '集束弹'); // 迫击炮专精 A
    s = await st(page);
    const mortar = s.towers.find((t) => t.kind === 'mortar');
    check('spec A chosen Lv4', mortar.level === 4 && mortar.spec === 'A',
      `level=${mortar.level} spec=${mortar.spec}`);
    approx('first spec quarter price 40 deducted', gSpecA - s.gold, 40);
    // 共鸣是手动牌：首专精只发 1 张充能，不自动生效（旧断言 resonanceLeft>0 已过期）
    check('first spec grants resonance card, not auto-fired',
      s.resonanceCharges === 1 && s.resonanceLeft === 0,
      `charges=${s.resonanceCharges} left=${s.resonanceLeft} btn="${await text(page, '#resonance-btn')}"`);
    mark('spec:A'); mark('spec:resonance-card-grant');
    await click(page, '#tower-close');
    // 专精 B（铆钉）：第二座全价 120
    await openSheet('rivet');
    await click(page, '#tower-actions .act-btn.coach-pulse');
    await click(page, '#tower-actions .act-btn.coach-pulse');
    s = await st(page);
    eq('rivet Lv3 before spec', s.towers.find((t) => t.kind === 'rivet').level, 3);
    const gSpecB = s.gold;
    await clickByText(page, '#tower-actions .act-btn', '破甲矢'); // 铆钉专精 B
    s = await st(page);
    const rivet = s.towers.find((t) => t.kind === 'rivet');
    check('spec B chosen Lv4', rivet.level === 4 && rivet.spec === 'B',
      `level=${rivet.level} spec=${rivet.spec}`);
    approx('second spec full price 120 deducted', gSpecB - s.gold, 120);
    mark('spec:B');
    await click(page, '#tower-close');
    // 升格：升格 pill（候选迫击炮优先）直达塔面板 -> 真点升格按钮 560 金 -> Lv5
    const evoPillUp = await waitState(page,
      () => document.getElementById('evolve-ready-btn')?.classList.contains('on'), 8000);
    check('evolve pill appears with spec tower + gold', evoPillUp,
      await text(page, '#evolve-ready-btn'));
    if (evoPillUp) {
      await click(page, '#evolve-ready-btn', 'evolve:pill');
      check('evolve pill opens mortar sheet',
        await hasClass(page, '#tower-sheet', 'on')
        && /迫击炮/.test(await text(page, '#tower-title')),
        await text(page, '#tower-title'));
      const gEvo = (await st(page)).gold;
      const evoLabel = await clickByText(page, '#tower-actions .act-btn',
        '升格5级', 'evolve:buy');
      s = await st(page);
      const evoMortar = s.towers.find((t) => t.kind === 'mortar');
      check('mortar evolved Lv5, cost560, evolutionsUsed=1',
        !!evoLabel && evoMortar.level === 5 && evoMortar.evolved
        && Math.abs((gEvo - s.gold) - 560) < 0.51 && s.evolutionsUsed === 1
        && s.stats.evolutionsBought === 1,
        `btn="${evoLabel}" level=${evoMortar.level} gold ${gEvo}->${s.gold} used=${s.evolutionsUsed}`);
      await click(page, '#tower-close');
    }
    // 熔炉/信标无索敌按钮，狙击有
    for (const [kind, wantTarget] of [['furnace', false], ['beacon', false], ['sniper', true]]) {
      await openSheet(kind);
      const hasTarget = await page.evaluate(() =>
        [...document.querySelectorAll('#tower-actions .act-btn')]
          .some((b) => /索敌|优先/.test(b.textContent)));
      eq(`${kind} target-mode button presence`, hasTarget, wantTarget);
      await click(page, '#tower-close');
    }
    mark('tower:target-absent-support');
    // 出售信标：返还 floor(90*0.7)=63
    await openSheet('beacon');
    const gSell = (await st(page)).gold;
    const sellBtnText = await text(page, '#tower-actions .act-btn.danger');
    await click(page, '#tower-actions .act-btn.danger', 'tower:sell');
    s = await st(page);
    const sellRefundWant = Number(sellBtnText.match(/(\d+)/)?.[1] ?? NaN);
    check(`sell beacon refund = displayed ${sellRefundWant}, tower gone, sheet closed`,
      !s.towers.some((t) => t.kind === 'beacon') && sellRefundWant > 0
      && Math.abs((s.gold - gSell) - sellRefundWant) < 0.51
      && !(await hasClass(page, '#tower-sheet', 'on')),
      `gold ${gSell}->${s.gold} towers=${s.towers.length} btn="${sellBtnText}"`);
    // 单塔过载（雷符塔）30
    await openSheet('tesla');
    const gOc = (await st(page)).gold;
    const ocClicked = await page.evaluate(() => {
      const b = [...document.querySelectorAll('#tower-actions .act-btn')]
        .find((x) => /过载/.test(x.textContent) && !x.disabled);
      if (b) { b.click(); return b.textContent.trim().slice(0, 30); }
      return '';
    });
    await sleep(400);
    s = await st(page);
    check('single overcharge stack+1 cost 30',
      !!ocClicked && s.towers.find((t) => t.kind === 'tesla').overcharge === 1
      && Math.abs((gOc - s.gold) - 30) < 0.51,
      `${ocClicked} gold ${gOc}->${s.gold}`);
    mark('tower:overcharge');
    const closeTop = await page.evaluate(() => {
      const el = document.getElementById('tower-close');
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return top ? (top.id || top.className || top.tagName) : null;
    });
    check('tower-close not obscured (quick-spend pill overlap)',
      closeTop === 'tower-close', `topAtCenter=${closeTop}`);
    await page.keyboard.press('Escape');
    await sleep(400);
    check('tower sheet closes via Escape', !(await hasClass(page, '#tower-sheet', 'on')));
    mark('tower:close-escape');
    // 全塔过载（价读按钮标价，调参期不写死）
    const gGlobal = (await st(page)).gold;
    const globalFee = Number((await text(page, '#global-oc-cost')).match(/(\d+)/)?.[1] ?? NaN);
    await click(page, '#global-oc-btn', 'global-oc:buy');
    s = await st(page);
    check(`global overcharge stack+1, charged displayed fee ${globalFee}`,
      s.globalOvercharge === 1 && globalFee > 0
      && Math.abs((gGlobal - s.gold) - globalFee) < 0.51,
      `stacks=${s.globalOvercharge} gold ${gGlobal}->${s.gold}`);
    // 快速强化 pill
    console.log('[setup] set gold=1000 for quick-spend pill');
    await setState(page, { gold: 1000 });
    const quickUp = await waitState(page,
      () => document.getElementById('quick-spend-btn')?.classList.contains('on'), 8000);
    check('quick-spend pill appears at >=300g', quickUp, await text(page, '#quick-spend-btn'));
    if (quickUp) {
      await click(page, '#quick-spend-btn', 'quick-spend');
      s = await st(page);
      check('quick-spend spends 0<spent<=320', s.gold < 1000 && s.gold >= 680,
        `gold 1000->${s.gold}`);
    }
    // 专精就绪 pill（冰冻升 3 级）
    await openSheet('cryo');
    await click(page, '#tower-actions .act-btn.coach-pulse');
    await click(page, '#tower-actions .act-btn.coach-pulse');
    await click(page, '#tower-close');
    console.log('[setup] set gold=500 for spec-ready pill');
    await setState(page, { gold: 500 });
    const pillUp = await waitState(page,
      () => document.getElementById('spec-ready-btn')?.classList.contains('on'), 8000);
    check('spec-ready pill appears', pillUp, await text(page, '#spec-ready-btn'));
    if (pillUp) {
      await click(page, '#spec-ready-btn', 'spec-ready-pill');
      check('spec pill opens tower sheet', await hasClass(page, '#tower-sheet', 'on'),
        await text(page, '#tower-title'));
      await click(page, '#tower-close');
    }
    // 工坊：护甲/分支 duration/下注
    console.log('[setup] set gold=1000 for workshop buys');
    await setState(page, { gold: 1000 });
    await click(page, '#workshop-btn', 'workshop:open-seeded');
    // 有升格候选（铆钉 Lv4）时升格卡置顶，工坊 8 卡；一律按名字点
    const wsNames = await page.evaluate(() =>
      [...document.querySelectorAll('#build-cards .build-card .nm')]
        .map((e) => e.textContent.trim()));
    check('workshop 8 cards with evolution card on top',
      wsNames.length === 8 && /绝学升格/.test(wsNames[0]), wsNames.join(' | '));
    mark('workshop:evolve-card');
    let before = await st(page);
    const platingFee = await workshopCardFee(page, '核心护甲');
    await clickByText(page, '#build-cards .build-card', '核心护甲');
    s = await st(page);
    check(`plating bought: charged displayed fee ${platingFee}, max+4, hp healed`,
      s.corePlating === 1 && platingFee > 0
      && Math.abs((before.gold - s.gold) - platingFee) < 0.51
      && s.coreHpMax === before.coreHpMax + 4
      && s.coreHp > before.coreHp && s.coreHp <= s.coreHpMax,
      `gold ${before.gold}->${s.gold} hp ${before.coreHp}/${before.coreHpMax}->${s.coreHp}/${s.coreHpMax}`);
    mark('workshop:plating');
    before = s;
    // 分支价在调参期（120->90->…）：断言实扣 = 卡面标价，不写死数字
    const branchFee = await workshopCardFee(page, '催发岔路：长燃');
    const branchLabel = await clickByText(page, '#build-cards .build-card', '催发岔路：长燃');
    s = await st(page);
    check(`overload branch duration chosen, charged displayed fee ${branchFee}`,
      s.overloadBranch === 'duration' && branchFee > 0
      && Math.abs((before.gold - s.gold) - branchFee) < 0.51,
      `branch=${s.overloadBranch} gold ${before.gold}->${s.gold} label="${branchLabel}"`);
    mark('workshop:branch-duration');
    const rapidDisabled = await page.evaluate(() =>
      [...document.querySelectorAll('#build-cards .build-card')]
        .find((c) => /催发岔路：速转/.test(c.textContent))?.disabled);
    eq('other branch disabled after choice', rapidDisabled, true);
    before = s;
    const wagerFee = await workshopCardFee(page, '赏金下注');
    await clickByText(page, '#build-cards .build-card', '赏金下注');
    s = await st(page);
    check(`wager placed, charged displayed fee ${wagerFee}, wagerWave=wave`,
      s.wagerWave === s.wave && wagerFee > 0
      && Math.abs((before.gold - s.gold) - wagerFee) < 0.51,
      `wagerWave=${s.wagerWave} wave=${s.wave} gold ${before.gold}->${s.gold}`);
    mark('workshop:wager');
    const wagerDisabled = await page.evaluate(() =>
      [...document.querySelectorAll('#build-cards .build-card')]
        .find((c) => /赏金下注/.test(c.textContent))?.disabled);
    eq('wager disabled after placing (once per wave)', wagerDisabled, true);
    // 工坊内全塔过载卡（与 HUD 按钮同价公式 45*1.32^层）
    before = await st(page);
    const gCostWant = await workshopCardFee(page, '全塔过载');
    await clickByText(page, '#build-cards .build-card', '全塔过载', 'workshop:global-oc-card');
    s = await st(page);
    check(`workshop global OC card stack+1, charged displayed fee ${gCostWant}`,
      s.globalOvercharge === before.globalOvercharge + 1 && gCostWant > 0
      && Math.abs((before.gold - s.gold) - gCostWant) < 0.51,
      `stacks ${before.globalOvercharge}->${s.globalOvercharge} gold ${before.gold}->${s.gold}`);
    // 工坊内快速强化一键 300 卡
    before = s;
    await clickByText(page, '#build-cards .build-card', '一键花300金', 'workshop:quick-card');
    s = await st(page);
    check('workshop quick-boost card spends 0<spent<=320',
      s.gold < before.gold && before.gold - s.gold <= 320,
      `gold ${before.gold}->${s.gold}`);
    // 工坊终极项目：心脏齿轮·机关全开 1200 金一次性
    console.log('[setup] set gold=2000 for heartgear overclock');
    await setState(page, { gold: 2000 });
    await sleep(400);
    before = await st(page);
    const hgFee = await workshopCardFee(page, '心脏齿轮·机关全开');
    await clickByText(page, '#build-cards .build-card', '心脏齿轮·机关全开', 'workshop:heartgear');
    s = await st(page);
    check(`heartgear overclock bought, charged displayed fee ${hgFee}`,
      s.heartgearOverclock === true && hgFee === 1200
      && Math.abs((before.gold - s.gold) - 1200) < 0.51,
      `flag=${s.heartgearOverclock} gold ${before.gold}->${s.gold}`);
    await click(page, '#build-close');
    // 捷径门 A/B 开关与费用
    console.log('[setup] set gold=1000 for gates');
    await setState(page, { gold: 1000 });
    // 门费在调参期（115/180->75/130->95/160）：断言实扣 = 按钮标价
    const gateFeeA = Number((await text(page, '#gate-a-btn')).match(/(\d+)g/)?.[1] ?? NaN);
    await click(page, '#gate-a-btn', 'gate:A-open');
    s = await st(page);
    check(`gate A opens, charged displayed fee ${gateFeeA}, cooldown>0`,
      s.gates.A === true && gateFeeA > 0
      && Math.abs(s.gold - (1000 - gateFeeA)) < 0.51 && s.gates.cooldownLeft > 0,
      `gold=${s.gold} cd=${s.gates.cooldownLeft}`);
    console.log('[setup] reset gate cooldown to test close/reopen fees');
    await page.evaluate(() => { window.__gearforge.state.gates.cooldownLeft = 0; });
    await click(page, '#gate-a-btn', 'gate:A-close');
    s = await st(page);
    check('gate A closes free', s.gates.A === false
      && Math.abs(s.gold - (1000 - gateFeeA)) < 0.51,
      `gold=${s.gold}`);
    await page.evaluate(() => { window.__gearforge.state.gates.cooldownLeft = 0; });
    const gateFeeB = Number((await text(page, '#gate-b-btn')).match(/(\d+)g/)?.[1] ?? NaN);
    await click(page, '#gate-b-btn', 'gate:B-open');
    s = await st(page);
    check(`gate B opens, charged displayed fee ${gateFeeB}`,
      s.gates.B === true && gateFeeB > 0
      && Math.abs(s.gold - (1000 - gateFeeA - gateFeeB)) < 0.51,
      `gold=${s.gold} gatesOpened=${s.stats.gatesOpened}`);
    // 双门同开 + A 重开免费（首次开门费只收一次）
    await page.evaluate(() => { window.__gearforge.state.gates.cooldownLeft = 0; });
    await click(page, '#gate-a-btn', 'gate:A-reopen');
    s = await st(page);
    check('both gates open, A reopen free',
      s.gates.A === true && s.gates.B === true
      && Math.abs(s.gold - (1000 - gateFeeA - gateFeeB)) < 0.51,
      `A=${s.gates.A} B=${s.gates.B} gold=${s.gold}`);
    // 空投：取消不发 -> 复制领取 +150
    const gAir = s.gold;
    await click(page, '#airdrop-btn', 'airdrop:open');
    check('airdrop opens share modal', await hasClass(page, '#share-overlay', 'on'));
    await click(page, '#share-cancel-btn', 'share:cancel');
    s = await st(page);
    check('share cancel grants nothing',
      Math.abs(s.gold - gAir) < 0.51 && s.airdropsLeft === 2,
      `gold=${s.gold} left=${s.airdropsLeft}`);
    await click(page, '#airdrop-btn');
    await shareCopyClaim(page);
    s = await st(page);
    approx('airdrop grants +150 after share claim', s.gold - gAir, 150);
    eq('airdropsLeft 2->1', s.airdropsLeft, 1);
    mark('airdrop:grant');
    // 雷符/共鸣都是战斗限定：1 倍速留足窗口（3 倍速强防线几秒清波，
    // 点到时已回布防、技能被拒——旧脚本时序坑），且每次出手前确认还在战斗
    await page.evaluate(() => window.__gearforge.scene.setPaused(false));
    const ensureCombat = async () => {
      for (let i = 0; i < 8; i++) {
        const cur = await st(page);
        if (cur.phase === 'combat') return true;
        if (cur.phase === 'eventChoice') {
          await page.click('#event-cards .event-card:nth-child(1)').catch(() => {});
        } else if (cur.phase === 'prep') {
          if (await hasClass(page, '#build-sheet', 'on')) await click(page, '#build-close');
          else if (await hasClass(page, '#tower-sheet', 'on')) await click(page, '#tower-close');
          else await click(page, '#next-wave-btn');
        }
        await sleep(600);
      }
      return (await st(page)).phase === 'combat';
    };
    check('seeded combat started', await ensureCombat());
    await sleep(800);
    await click(page, '#skill-overload-btn', 'skill:overload-btn');
    s = await st(page);
    check('overload button fires', s.stats.skillsUsedByKind.overload >= 1,
      `overloadUsed=${s.stats.skillsUsedByKind.overload} phase=${s.phase}`);
    await ensureCombat();
    await click(page, '#skill-arc-btn', 'skill:arc-aim');
    if (!(await hasClass(page, '#skill-arc-btn', 'aiming'))) {
      console.log('  (arc aim not armed after first click, clicking again like a player)');
      await click(page, '#skill-arc-btn');
    }
    check('arc aiming class on', await hasClass(page, '#skill-arc-btn', 'aiming'));
    await page.mouse.click(640, 300);
    await sleep(600);
    s = await st(page);
    check('arc strike fired via board click',
      s.stats.skillsUsedByKind.arcStrike >= 1 && s.cooldowns.arcStrike > 0,
      `arcUsed=${s.stats.skillsUsedByKind.arcStrike} cd=${s.cooldowns.arcStrike}`);
    mark('skill:arc-fire');
    // 共鸣牌手动打出（战斗限定）：充能 1->0、生效 >0、使用计数 +1。
    // 强防线清波快，点击可能落在回布防瞬间被拒：确认战斗后真点，
    // 充能没动就换下一波战斗再点（玩家也会再点），最多 3 次。
    s = await st(page);
    const resBefore = { charges: s.resonanceCharges, uses: s.stats.resonanceUses };
    for (let attempt = 0; attempt < 3; attempt++) {
      await ensureCombat();
      await click(page, '#resonance-btn', 'resonance:play');
      s = await st(page);
      if (s.resonanceCharges < resBefore.charges) break;
      console.log(`  (resonance click attempt ${attempt + 1} no charge spent, phase=${s.phase}, retrying in next combat)`);
    }
    s = await st(page);
    check('resonance card played manually in combat',
      resBefore.charges === 1 && s.resonanceCharges === 0
      && s.resonanceLeft > 0 && s.stats.resonanceUses === resBefore.uses + 1,
      `charges ${resBefore.charges}->${s.resonanceCharges} left=${s.resonanceLeft} uses=${s.stats.resonanceUses} deep=${s.deepPressure} phase=${s.phase} wave=${s.wave}`);
    // 重开后工坊分支 rapid（另一分支）
    await click(page, '#pause-btn');
    await click(page, '#pause-restart-btn');
    await sleep(700);
    console.log('[setup] set gold=500 for rapid branch');
    await setState(page, { gold: 500 });
    await click(page, '#workshop-btn');
    const gRapid = (await st(page)).gold;
    const rapidFee = await workshopCardFee(page, '催发岔路：速转');
    await clickByText(page, '#build-cards .build-card', '催发岔路：速转');
    s = await st(page);
    check(`overload branch rapid chosen, charged displayed fee ${rapidFee}`,
      s.overloadBranch === 'rapid' && rapidFee > 0
      && Math.abs((gRapid - s.gold) - rapidFee) < 0.51,
      `branch=${s.overloadBranch} gold ${gRapid}->${s.gold}`);
    mark('workshop:branch-rapid');
    await click(page, '#build-close');
    noErrors(page, 'seeded-full');
    await ctx.close();
  });

  // ---------- C2 核心商店 + 遗物双槽（买第二槽/双装备/买解锁/双遗物入局） ----------
  await scenario('core-shop', async () => {
    const { ctx, page } = await newPage('zh', {
      seed: profileObj({ cores: 560, runs: 6,
        unlocks: ['relic:relicGold', 'relic:relicInterest'] }),
    });
    check('codex button aria-label shows core balance 560', /560/.test(await page.evaluate(() =>
      document.getElementById('codex-btn')?.getAttribute('aria-label') || '')));
    await click(page, '#codex-btn', 'shop:open');
    await page.click('#codex-tabs .codex-tab:nth-child(1)');
    await sleep(350);
    check('core shop opens on shop tab',
      await hasClass(page, '#codex-overlay', 'on')
      && /核心商店/.test(await page.evaluate(() =>
        document.querySelector('#codex-tabs .codex-tab.sel')?.textContent || '')),
      await text(page, '#codex-cores'));
    // 买遗物第二槽 400 -> 余额 160、自动跳遗物页
    const slotLabel = await clickInRow(page, '#codex-body .codex-row', '遗物第二槽',
      '#codex-body button.shop-buy', '买 · 400', 'shop:buy-relic-slot2');
    let p = await prof(page);
    check('relic slot2 bought for 400, balance 160, jumps to relics tab',
      !!slotLabel && p.cores === 160 && p.relicSlot2Unlocked
      && /遗物/.test(await page.evaluate(() =>
        document.querySelector('#codex-tabs .codex-tab.sel')?.textContent || '')),
      `btn="${slotLabel}" cores=${p.cores} unlocked=${p.relicSlot2Unlocked}`);
    // 双槽装备：启动资金进槽1、深金库进槽2（已拥有遗物各两钮，行序同 RELICS 目录）
    const equipBtn = (i) => page.locator('#codex-body .codex-row button.shop-buy').nth(i);
    await equipBtn(0).click(); await sleep(350); // relicGold 槽1
    await equipBtn(3).click(); await sleep(350); // relicInterest 槽2
    p = await prof(page);
    check('two relics equipped in slot1+slot2',
      p.equippedRelic === 'relicGold' && p.equippedRelic2 === 'relicInterest',
      `${p.equippedRelic}/${p.equippedRelic2}`);
    mark('relic:dual-slot-equip');
    // 同一件不能占两槽：把启动资金装进槽2 -> 槽1 自动让出，再装回恢复双槽
    await equipBtn(1).click(); await sleep(350);
    p = await prof(page);
    check('same relic cannot occupy both slots',
      p.equippedRelic === null && p.equippedRelic2 === 'relicGold',
      `${p.equippedRelic}/${p.equippedRelic2}`);
    await equipBtn(0).click(); await sleep(350);
    await equipBtn(3).click(); await sleep(350);
    p = await prof(page);
    const rawSaved = await page.evaluate(() =>
      localStorage.getItem('gearforge-defense:profile-v1') || '');
    check('dual-slot equip restored + persisted',
      p.equippedRelic === 'relicGold' && p.equippedRelic2 === 'relicInterest'
      && rawSaved.includes('relicGold') && rawSaved.includes('relicInterest')
      && rawSaved.includes('"relicSlot2Unlocked":true'),
      `${p.equippedRelic}/${p.equippedRelic2}`);
    // 回商店买解锁：神臂弩 60 -> 余额 100、收集 3/35；买不起的卡 disabled 带还差
    await page.click('#codex-tabs .codex-tab:nth-child(1)');
    await sleep(350);
    const buyLabel = await clickInRow(page, '#codex-body .codex-row', '神臂弩',
      '#codex-body button.shop-buy', '买 · 60', 'shop:buy-unlock');
    p = await prof(page);
    check('shop buys sniper unlock for 60, balance 100, collection 3/35',
      !!buyLabel && p.cores === 100 && p.unlocks.includes('tower:sniper')
      && /收集 3\/35/.test(await text(page, '#codex-cores')),
      `btn="${buyLabel}" cores=${p.cores} unlocks=${p.unlocks.join(',')} head="${await text(page, '#codex-cores')}"`);
    const cantBtns = await page.evaluate(() =>
      [...document.querySelectorAll('#codex-body button.shop-buy')]
        .filter((b) => b.disabled && /还差/.test(b.textContent)).length);
    check('shop cant-afford items disabled with shortfall', cantBtns >= 1,
      `disabledNeed=${cantBtns}`);
    mark('shop:cant-afford');
    await shot(page, 'core-shop');
    await click(page, '#codex-close-btn');
    // 双遗物入局：relicIds 两件、启动资金 +80（165+80=245，非首局因已解锁狙击）
    await click(page, '#start-btn');
    await sleep(700);
    const s = await st(page);
    check('both relics active in run, start gold 245',
      s.relicIds.includes('relicGold') && s.relicIds.includes('relicInterest')
      && Math.round(s.gold) === 245 && s.coreHp === 20,
      `relicIds=${s.relicIds.join(',')} gold=${s.gold} core=${s.coreHp}`);
    mark('relic:dual-slot-in-run');
    noErrors(page, 'core-shop');
    await ctx.close();
  });

  // ---------- D 事件卡两分支（第 4 波布防二选一） ----------
  async function reachEvent(page) {
    await click(page, '#start-btn');
    await sleep(700);
    await click(page, '#speed-btn'); await click(page, '#speed-btn');
    console.log('[setup] inject gold + strong defense via dispatch to reach wave4 event');
    await page.evaluate(() => {
      const g = window.__gearforge;
      g.state.gold = 6000;
      const cells = [[9, 3], [9, 2], [8, 3], [9, 5], [4, 5], [5, 3], [8, 5], [4, 3], [9, 6], [5, 5], [8, 2], [4, 2]];
      const kinds = ['mortar', 'rivet', 'tesla', 'cryo', 'sniper'];
      let ci = 0;
      for (const kind of kinds) {
        while (ci < cells.length) {
          const [col, row] = cells[ci++];
          const ev = g.scene.dispatch({ type: 'build', kind, col, row });
          if (ev.some((e) => e.type === 'towerBuilt')) break;
        }
      }
      for (const t of [...g.state.towers]) {
        g.scene.dispatch({ type: 'upgrade', towerId: t.id });
        g.scene.dispatch({ type: 'upgrade', towerId: t.id });
        g.scene.dispatch({ type: 'chooseSpec', towerId: t.id, spec: 'A' });
      }
    });
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
      const s = await st(page);
      if (s.phase === 'eventChoice') return s;
      if (s.phase === 'reviveOffer') {
        await click(page, '#revive-decline-btn');
        return null;
      }
      if (s.phase === 'prep') {
        if (await hasClass(page, '#build-sheet', 'on')) await click(page, '#build-close');
        if (await hasClass(page, '#tower-sheet', 'on')) await click(page, '#tower-close');
        const s2 = await st(page);
        if (s2.phase === 'prep') await click(page, '#next-wave-btn');
      } else await sleep(1000);
    }
    return null;
  }
  function eventEffectCheck(id, before, after) {
    switch (id) {
      case 'scrapAuction':
        return ['exact', Math.abs((after.gold - before.gold) - 150) < 0.51,
          `gold ${before.gold}->${after.gold}`];
      case 'shortcutCollapse':
        return ['exact', Math.abs((after.gold - before.gold) - 200) < 0.51
          && (after.gatesDisabled.A || after.gatesDisabled.B),
          `gold ${before.gold}->${after.gold} disabled=${JSON.stringify(after.gatesDisabled)}`];
      case 'apprentice': {
        const lvBefore = before.towers.reduce((a, t) => a + t.level, 0);
        const lvAfter = after.towers.reduce((a, t) => a + t.level, 0);
        return ['exact', after.coreHp === Math.max(1, before.coreHp - 3)
          && (lvAfter === lvBefore + 1 || Math.abs((after.gold - before.gold) - 80) < 0.51),
          `core ${before.coreHp}->${after.coreHp} levels ${lvBefore}->${lvAfter}`];
      }
      case 'overchargedGrid':
        return ['exact', after.towers.filter((t) => t.disabledLeft > 0).length >= 1,
          `disabled=${after.towers.filter((t) => t.disabledLeft > 0).length}`];
      case 'heartgearResonance': {
        // sim 口径：core=min(25, core+3)，上限随之抬到 core（可超原上限）
        const wantCore = Math.min(25, before.coreHp + 3);
        return ['exact', after.coreHp === wantCore
          && after.coreHpMax === Math.max(before.coreHpMax, wantCore),
          `core ${before.coreHp}->${after.coreHp} max ${before.coreHpMax}->${after.coreHpMax}`];
      }
      default:
        // rustInfighting/blackMarket/doubleShift/kingsGaze 效果在 sim 内部修正里，
        // 状态面无直接数值可断言：只验选择被记录，如实标 partial。
        return ['recorded-only', after.stats.eventsChosen.includes(id),
          'internal modifier, no state-surface number'];
    }
  }
  for (const cardIdx of [0, 1]) {
    await scenario(`event-card-${cardIdx}`, async () => {
      const { ctx, page } = await newPage('zh', { seed: seededProfile() });
      const s0 = await reachEvent(page);
      check(`event choice reached wave4 (card ${cardIdx} run)`,
        !!s0 && s0.wave === 4 && Array.isArray(s0.pendingEventChoice),
        s0 ? `wave=${s0.wave} options=${s0.pendingEventChoice}` : 'not reached');
      if (s0) {
        check('event overlay on with 2 cards',
          await hasClass(page, '#event-overlay', 'on')
          && (await page.evaluate(() =>
            document.querySelectorAll('#event-cards .event-card').length)) === 2);
        const before = await st(page);
        const chosenId = before.pendingEventChoice[cardIdx];
        await shot(page, `event-${cardIdx}`);
        await page.click(`#event-cards .event-card:nth-child(${cardIdx + 1})`);
        await sleep(500);
        const after = await st(page);
        check(`event card ${cardIdx} (${chosenId}) -> prep, recorded`,
          after.phase === 'prep' && after.stats.eventsChosen.includes(chosenId),
          `phase=${after.phase} chosen=${after.stats.eventsChosen}`);
        const [kind, ok, detail] = eventEffectCheck(chosenId, before, after);
        check(`event effect ${chosenId} [${kind}]`, ok, detail);
        if (kind === 'recorded-only')
          uncoveredNotes.push(`event ${chosenId}: effect is sim-internal, only choice recording asserted`);
        mark(`event:card-${cardIdx}`);
      }
      noErrors(page, `event-card-${cardIdx}`);
      await ctx.close();
    });
  }

  // ---------- D2 复活接受（分享领取） / 拒绝进结算 ----------
  async function dieToRevive(page) {
    await click(page, '#start-btn');
    await sleep(700);
    await click(page, '#speed-btn'); await click(page, '#speed-btn');
    console.log('[setup] set coreHp=1, no towers, to reach revive offer by leaking');
    await setState(page, { coreHp: 1 });
    await click(page, '#next-wave-btn');
    return waitState(page,
      () => document.getElementById('revive-overlay')?.classList.contains('on'), 120000);
  }
  await scenario('revive-accept', async () => {
    const { ctx, page } = await newPage('zh', { seed: seededProfile() });
    const up = await dieToRevive(page);
    let s = await st(page);
    check('revive offer appears on core death', up && s.phase === 'reviveOffer',
      `phase=${s.phase} wave=${s.wave} core=${s.coreHp}`);
    await shot(page, 'revive');
    const goldBefore = s.gold;
    await click(page, '#revive-btn', 'revive:accept-open');
    check('revive accept opens share modal', await hasClass(page, '#share-overlay', 'on'));
    await shareCopyClaim(page);
    s = await st(page);
    check('revived: core=8 gold+100 prep enemies cleared',
      s.coreHp === 8 && Math.abs((s.gold - goldBefore) - 100) < 0.51
      && s.phase === 'prep' && s.enemies === 0,
      `core=${s.coreHp} gold ${goldBefore}->${s.gold} phase=${s.phase} enemies=${s.enemies}`);
    mark('revive:accept');
    noErrors(page, 'revive-accept');
    await ctx.close();
  });
  await scenario('settlement', async () => {
    const { ctx, page } = await newPage('zh', { seed: seededProfile() });
    const up = await dieToRevive(page);
    check('revive offer before decline', up);
    await click(page, '#revive-decline-btn', 'revive:decline');
    const settled = await waitState(page,
      () => document.getElementById('settlement-overlay')?.classList.contains('on'), 15000);
    const s = await st(page);
    const p = await prof(page);
    check('settlement overlay after decline', settled && s.phase === 'lost',
      `phase=${s.phase} wave=${s.wave}`);
    const body = await text(page, '#settlement-body');
    check('settlement body carries kill/leak numbers',
      body.includes(String(s.stats.kills)) && body.length > 30,
      body.replace(/\s+/g, ' ').slice(0, 140));
    eq('profile runs incremented 15->16', p.runs, 16);
    // 现行核心公式：波*3 + floor(击杀/5) + 通关50(本局败=0)
    //   + min(30, floor(剩余金/10)) + 新成就*40（种子档成就为空、本局死亡不达成）
    const battleCores = s.wave * 3 + Math.floor(s.stats.kills / 5);
    const goldCores = Math.min(30, Math.floor(Math.max(0, s.gold) / 10));
    const earned = battleCores + goldCores + p.achievements.length * 40;
    eq('cores earned = battle + leftover-gold/10 capped30 + feats*40',
      p.cores, 10 + earned);
    console.log(`  (cores breakdown battle=${battleCores} goldCores=${goldCores} `
      + `leftoverGold=${Math.floor(s.gold)} feats=${p.achievements.join(',') || 'none'})`);
    await shot(page, 'settlement');
    // 结算按钮首屏可达（报告真问题#2：翻倍/分享/重开/回标题在首屏外）
    await firstScreen(page, 'settlement buttons reachable on first screen',
      ['double-btn', 'share-btn', 'restart-btn', 'quit-btn'], 'settlement:first-screen');
    // 双倍核心：分享领取后 cores 再加一份，按钮隐藏
    await click(page, '#double-btn', 'settlement:double-open');
    check('double opens share modal', await hasClass(page, '#share-overlay', 'on'));
    await shareCopyClaim(page);
    const p2 = await prof(page);
    eq('double cores credited once more', p2.cores, 10 + earned * 2);
    const doubleHidden = await page.evaluate(() =>
      document.getElementById('double-btn').style.display === 'none');
    eq('double button hidden after claim', doubleHidden, true);
    mark('settlement:double');
    // 分享战绩按钮
    await click(page, '#share-btn', 'settlement:share-score');
    await sleep(800);
    const toastText = await text(page, '#toast');
    check('share score gives feedback toast', toastText.length > 0, toastText);
    // 结算退出回标题
    await click(page, '#quit-btn', 'settlement:quit');
    await sleep(500);
    check('settlement quit back to title', await hasClass(page, '#title-overlay', 'on'));
    noErrors(page, 'settlement');
    await ctx.close();
  });
  await scenario('settlement-restart', async () => {
    const { ctx, page } = await newPage('zh', { seed: seededProfile() });
    const up = await dieToRevive(page);
    check('revive offer before settlement-restart', up);
    await click(page, '#revive-decline-btn');
    await waitState(page,
      () => document.getElementById('settlement-overlay')?.classList.contains('on'), 15000);
    await click(page, '#restart-btn', 'settlement:restart');
    await sleep(700);
    const s = await st(page);
    check('settlement restart fresh run',
      s.phase === 'prep' && s.wave === 1 && s.towers.length === 0
      && Math.round(s.gold) === 165 && s.coreHp === 20,
      JSON.stringify({ phase: s.phase, wave: s.wave, gold: s.gold, core: s.coreHp }));
    noErrors(page, 'settlement-restart');
    await ctx.close();
  });

  // ---------- E 英文全流程面 + 语言切换保留 ----------
  await scenario('en-full', async () => {
    const { ctx, page } = await newPage('en');
    check('en codex progress 0/35', /Collection 0\/35/.test(await page.evaluate(() =>
      document.getElementById('codex-btn')?.getAttribute('aria-label') || '')));
    await click(page, '#codex-btn', 'en:codex');
    await page.click('#codex-tabs .codex-tab:nth-child(4)'); // Enemies 是第 4 页签
    await sleep(350);
    const codexText = await text(page, '#codex-body');
    check('en codex enemies English, no CJK', /Scrapper|Runner/.test(codexText)
      && !/[\u4e00-\u9fff]/.test(codexText), codexText.slice(0, 80));
    await click(page, '#codex-close-btn');
    await click(page, '#start-btn', 'en:start');
    await sleep(700);
    check('en dock Build/Upgrade/Skill',
      /Build/.test(await text(page, '#dock-build-btn'))
      && /Upgrade/.test(await text(page, '#dock-upgrade-btn'))
      && /Skill/.test(await text(page, '#dock-skill-btn')),
      `${await text(page, '#dock-build-btn')} | ${await text(page, '#dock-upgrade-btn')} | ${await text(page, '#dock-skill-btn')}`);
    check('en gold chip', /Gold buys/.test(await text(page, '#gold-canbuy')),
      await text(page, '#gold-canbuy'));
    await click(page, '#dock-build-btn', 'en:build-sheet');
    const buildText = await text(page, '#build-sheet');
    check('en build sheet English tower names',
      /Mortar|Crossbow/.test(buildText) && !/[\u4e00-\u9fff]/.test(buildText),
      buildText.replace(/\s+/g, ' ').slice(0, 120));
    await click(page, '#build-cards .build-card[data-kind="mortar"]', 'en:build-mortar');
    await click(page, '#dock-upgrade-btn', 'en:tower-sheet');
    const towerText = await text(page, '#tower-sheet');
    check('en tower sheet English', /Mortar|Upgrade|Sell/.test(towerText)
      && !/[\u4e00-\u9fff]/.test(towerText), towerText.replace(/\s+/g, ' ').slice(0, 120));
    await click(page, '#tower-close');
    await click(page, '#workshop-btn', 'en:workshop');
    const wsText = await text(page, '#build-sheet');
    check('en workshop English', !/[\u4e00-\u9fff]/.test(wsText) && wsText.length > 20,
      wsText.replace(/\s+/g, ' ').slice(0, 120));
    await click(page, '#build-close');
    const bodyText = await page.evaluate(() => document.body.innerText);
    check('en no raw i18n keys', !/dockBuild|coachUpgrade|goldCanBuy|buildSheetGoldNote/.test(bodyText));
    await shot(page, 'en');
    // 回标题切中文再切回英文，刷新保留
    await click(page, '#pause-btn');
    await click(page, '#pause-quit-btn');
    await sleep(500);
    await click(page, '#settings-btn', 'title:settings-lang');
    await click(page, '#settings-lang-btn', 'title:lang-toggle');
    await click(page, '#settings-close-btn');
    check('title lang toggle to zh', /开始防守/.test(await text(page, '#start-btn')),
      await text(page, '#start-btn'));
    eq('lang stored zh', (await prof(page)).langStored, 'zh');
    await click(page, '#settings-btn');
    await click(page, '#settings-lang-btn');
    await click(page, '#settings-close-btn');
    check('title lang toggle back en', /Start Defense/.test(await text(page, '#start-btn')),
      await text(page, '#start-btn'));
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    // 等加载文案换成开始按钮再断言语言（固定 sleep 会撞上「加载中…%」）
    await page.waitForFunction(() =>
      /开始防守|Start Defense/.test(document.getElementById('start-btn')?.textContent || ''),
    null, { timeout: 90000 }).catch(() => {});
    await sleep(300);
    check('reload keeps en (no param)', /Start Defense/.test(await text(page, '#start-btn')),
      await text(page, '#start-btn'));
    mark('save:lang-persist-en');
    noErrors(page, 'en-full');
    await ctx.close();
  });

  // ---------- F0 挑战词缀入局：标题屏开关 -> sim challengeAffixes ----------
  await scenario('affix-run', async () => {
    const { ctx, page } = await newPage('zh', { seed: seededProfile() });
    await click(page, '#mode-btn', 'affix:mode-panel');
    await page.click('#mode-row .affix-btn[data-affix="affixSwift"]');
    await sleep(250);
    await click(page, '#mode-close-btn', 'affix:mode-close');
    await click(page, '#start-btn', 'affix:start');
    await sleep(700);
    const s = await st(page);
    check('affix swift active in run', s.challengeAffixes.includes('affixSwift'),
      JSON.stringify(s.challengeAffixes));
    mark('affix:in-run');
    noErrors(page, 'affix-run');
    await ctx.close();
  });

  // ---------- F 手机 390x844 真触摸 ----------
  await scenario('mobile', async () => {
    const { ctx, page } = await newPage('zh', { mobile: true });
    await tap(page, '#start-btn', 'mobile:start');
    await sleep(800);
    check('mobile dock visible', await vis(page, '#dock-build-btn')
      && await vis(page, '#dock-upgrade-btn') && await vis(page, '#dock-skill-btn'));
    const overflow = await page.evaluate(() =>
      document.documentElement.scrollWidth <= 391);
    check('mobile no h-overflow', overflow,
      `scrollWidth=${await page.evaluate(() => document.documentElement.scrollWidth)}`);
    const btnHeights = await page.evaluate(() => {
      const h = (id) => document.getElementById(id)?.getBoundingClientRect().height ?? 0;
      return { dockBuild: h('dock-build-btn'), nextWave: h('next-wave-btn'),
        pause: h('pause-btn'), speed: h('speed-btn') };
    });
    check('mobile key buttons >=44px tall',
      Object.values(btnHeights).every((h) => h >= 44), JSON.stringify(btnHeights));
    // HUD 出屏/遮挡（报告真问题#1：金币波次被遮、共鸣出屏、下一波文字截断；
    // 旧「无横溢+按钮≥44px」抓不到）——全 HUD 元素矩形在 390x844 内且中心不被盖
    const HUD_IDS = ['hud-gold-wrap', 'hud-wave', 'airdrop-btn', 'speed-btn', 'mute-btn',
      'pause-btn', 'gold-canbuy', 'codex-hud-btn', 'dock-build-btn', 'dock-upgrade-btn',
      'dock-skill-btn', 'gate-a-btn', 'gate-b-btn', 'next-wave-btn', 'skill-overload-btn',
      'global-oc-btn', 'skill-arc-btn', 'workshop-btn', 'resonance-btn'];
    await firstScreen(page, 'mobile HUD all on-screen unobscured (prep)',
      HUD_IDS, 'mobile:hud-first-screen');
    await tap(page, '#dock-build-btn', 'mobile:build-sheet');
    check('mobile build sheet opens', await hasClass(page, '#build-sheet', 'on'));
    await shot(page, 'mobile-build');
    await tap(page, '#build-cards .build-card[data-kind="mortar"]', 'mobile:build');
    let s = await st(page);
    eq('mobile mortar built', s.towers.length, 1);
    await tap(page, '#next-wave-btn', 'mobile:next-wave');
    check('mobile combat', await waitState(page,
      () => window.__gearforge.state.phase === 'combat', 15000));
    if (await hasClass(page, '#coach-card', 'on')) await tap(page, '#coach-skip');
    // 战斗中下一波按钮按设计隐藏（visibility:hidden），不算出屏；其余 HUD 全查
    await firstScreen(page, 'mobile HUD all on-screen unobscured (combat)',
      HUD_IDS.filter((id) => id !== 'next-wave-btn'), 'mobile:hud-first-screen-combat');
    await tap(page, '#pause-btn', 'mobile:pause');
    check('mobile pause opens', await hasClass(page, '#pause-overlay', 'on'));
    await tap(page, '#resume-btn', 'mobile:resume');
    await tap(page, '#codex-hud-btn', 'mobile:codex');
    check('mobile codex opens', await hasClass(page, '#codex-overlay', 'on'));
    await page.tap('#codex-tabs .codex-tab:nth-child(3)');
    await sleep(350);
    const rows = await page.evaluate(() =>
      document.querySelectorAll('#codex-body .codex-row').length);
    check('mobile codex tab tap rows>0', rows > 0, `rows=${rows}`);
    mark('mobile:codex-tab');
    await tap(page, '#codex-close-btn');
    await shot(page, 'mobile-combat');
    noErrors(page, 'mobile');
    await ctx.close();
  });

  // ---------- F2 手机结算：按钮首屏可达（390x844） ----------
  await scenario('mobile-settlement', async () => {
    const { ctx, page } = await newPage('zh', { mobile: true, seed: seededProfile() });
    const up = await dieToRevive(page);
    check('mobile revive offer before settlement', up);
    await tap(page, '#revive-decline-btn', 'mobile:revive-decline');
    const settled = await waitState(page,
      () => document.getElementById('settlement-overlay')?.classList.contains('on'), 15000);
    check('mobile settlement overlay', settled);
    await shot(page, 'mobile-settlement');
    await firstScreen(page, 'mobile settlement buttons reachable on first screen',
      ['double-btn', 'share-btn', 'restart-btn', 'quit-btn'],
      'mobile:settlement-first-screen');
    await tap(page, '#quit-btn', 'mobile:settlement-quit');
    await sleep(500);
    check('mobile settlement quit back to title',
      await hasClass(page, '#title-overlay', 'on'));
    noErrors(page, 'mobile-settlement');
    await ctx.close();
  });

  // ---------- 覆盖汇总 ----------
  const EXPECTED = [
    'title:start', 'title:codex', 'title:howto', 'title:settings', 'title:modes',
    'title:maps', 'title:mode-locked', 'title:lang-toggle',
    'codex:tab-0', 'codex:tab-1', 'codex:tab-2', 'codex:tab-3', 'codex:tab-4', 'codex:tab-5',
    'codex:close', 'codex:relic-equip', 'howto:close',
    'shop:open', 'shop:buy-relic-slot2', 'shop:buy-unlock', 'shop:cant-afford',
    'relic:dual-slot-equip', 'relic:dual-slot-in-run',
    'settings:sound', 'settings:fx', 'settings:lang', 'settings:close',
    'dock:build', 'dock:upgrade', 'dock:skill',
    'build:rivet', 'build:mortar', 'build:cryo', 'build:tesla', 'build:sniper',
    'build:furnace', 'build:beacon', 'build:cant-afford', 'build:locked-cards', 'build:close',
    'tower:upgrade', 'tower:close', 'tower:target-mode', 'tower:target-absent-support',
    'tower:sell', 'tower:overcharge', 'spec:A', 'spec:B', 'spec-ready-pill',
    'spec:resonance-card-grant', 'resonance:play', 'evolve:pill', 'evolve:buy',
    'workshop:open', 'workshop:close', 'workshop:cant-afford', 'workshop:plating',
    'workshop:branch-duration', 'workshop:branch-rapid', 'workshop:wager',
    'workshop:evolve-card', 'workshop:global-oc-card', 'workshop:quick-card', 'workshop:heartgear', 'affix:toggle', 'affix:in-run',
    'gate:A-open', 'gate:A-close', 'gate:A-reopen', 'gate:B-open', 'gate:cant-afford',
    'global-oc:buy', 'global-oc:cant-afford', 'quick-spend',
    'hud:next-wave', 'hud:early-call-bonus', 'hud:speed', 'hud:mute', 'hud:pause',
    'hud:codex', 'pause:resume', 'pause:restart', 'pause:quit',
    'coach:skip', 'skill:arc-aim', 'skill:arc-fire', 'skill:overload-btn',
    'airdrop:open', 'airdrop:grant', 'share:copy', 'share:claim', 'share:cancel',
    'event:card-0', 'event:card-1',
    'revive:accept-open', 'revive:accept', 'revive:decline',
    'settlement:double-open', 'settlement:double', 'settlement:share-score',
    'settlement:quit', 'settlement:restart', 'settlement:first-screen',
    'en:codex', 'en:start', 'en:build-sheet', 'en:build-mortar', 'en:tower-sheet', 'en:workshop',
    'mobile:start', 'mobile:build-sheet', 'mobile:build', 'mobile:next-wave',
    'mobile:pause', 'mobile:resume', 'mobile:codex', 'mobile:codex-tab',
    'mobile:hud-first-screen', 'mobile:hud-first-screen-combat',
    'mobile:revive-decline', 'mobile:settlement-first-screen', 'mobile:settlement-quit',
    'save:bad-profile', 'save:future-version', 'save:wrong-types',
    'save:lang-persist', 'save:lang-persist-en', 'save:coach-persist',
  ];
  const uncovered = EXPECTED.filter((g) => !covered.has(g));
  console.log(`\ncoverage: ${EXPECTED.length - uncovered.length}/${EXPECTED.length} groups`);
  if (!ONLY && uncovered.length) console.log(`uncovered: ${uncovered.join(', ')}`);
  if (forcedClicks.length)
    console.log(`force-clicked (actionability timeout, likely pulse animation): ${[...new Set(forcedClicks)].join(', ')}`);
  for (const n of uncoveredNotes) console.log(`partial: ${n}`);
  uncoveredNotes.push(
    'share:now (navigator.share) not exercised in headless; copy+claim path is the fallback',
    'story-banner click dismiss, hint-bar: display-only, not asserted',
    'double-click spam / multi-popup queue / background-tab: not covered',
    'win settlement (wave20 clear): not covered, lose settlement only',
  );
  if (!ONLY) check('coverage groups complete', uncovered.length === 0, uncovered.join(','));

  await browser.close();
  srv?.close();
  const failed = checks.filter((c) => !c.ok);
  writeFileSync(join(SHOTS, `qa-discover-result-${TARGET_TAG}.json`),
    JSON.stringify({ target: EXT_URL || DIR, expectDefaultLang: EXPECT_DEFAULT_LANG,
      checks, covered: [...covered], uncovered, partial: uncoveredNotes, forcedClicks }, null, 2));
  console.log(`QA ${checks.length - failed.length}/${checks.length} PASS`
    + (failed.length ? ` — FAILURES: ${failed.map((f) => f.name).join(' | ')}` : ''));
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
