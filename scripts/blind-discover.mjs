#!/usr/bin/env node
/** 可发现性盲测：陌生人只看界面文字操作（dock/引导卡/红点/快花栏），
 * 不读代码、不改存档、不注入状态。打到第 10 波翻盘点为止（手册 3.2：
 * 盲测至少玩到首个翻盘点，只测首 60 秒不许给留存/后期打分）。
 *
 * 记录三件事：
 * 1) 发现秒数：技能/升级/专精/图鉴进度/快花/工坊/事件/空投各在第几秒被
 *    看见、第几秒被真正用上；
 * 2) 金币流向：每次花钱动作的类别与金额（建塔/升级/专精/技能出口/门/事件），
 *    结尾汇总各类别占比——若绝大多数金币仍只流向建更多塔，即可发现性未过
 *    （GAMELOG 2026-12-24 老k点破的致命缺口）；
 * 3) 翻盘行为：核心告急/怪潮压境时玩家下一步点了什么、10 秒后局面如何，
 *    以及第 10 波 Boss 的击杀/漏怪与核心血变化；
 * 4) 9–10 波翻盘验收账（2026-12-24 报告下一缺口）：每波核心起/最低/止、
 *    深压（路径进度≥65% 敌人 ≥5）峰值与持续秒数、共鸣牌发牌/打出时机
 *    （打出时波次/核心/深压/同屏怪）、双门开关与赏金、工坊出口使用
 *    （护甲/分支/下注/各 sink 花费，含快花自动买）、各时点剩余金。
 *    采样器只读 state（200ms 一帧），不注入、不改打法；没用就是 0/空数组，
 *    不许把「没记录」和「用了但没记到」混为一谈。
 *
 * 用法: node scripts/blind-discover.mjs [--dir dist|crazygames-single] [--url URL]
 *        [--mobile] [--lang zh|en] [--window 900] [--shots-dir DIR] [--speed 3]
 * 退出码：0 到达第 10 波且无页面错误；1 未到达/有错误（结果 JSON 照常落盘）。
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
const MOBILE = args.includes('--mobile');
const LANG = opt('--lang', 'zh');
const MAX_S = Number(opt('--window', '900'));
const SPEED = Number(opt('--speed', '3'));
const SHOTS = resolve(ROOT, opt('--shots-dir', 'shots'));
mkdirSync(SHOTS, { recursive: true });
const TAG = `${basename(DIR)}${MOBILE ? '-mobile' : ''}-${LANG}`;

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

const R = {
  target: EXT_URL || DIR, lang: LANG, mobile: MOBILE, speed: SPEED,
  events: [], discovered: {}, actions: [], spendByCategory: {},
  waveLog: [], pressureEvents: [], bossWave10: null,
  // 9–10 波翻盘验收账（采样器回填；先给显式空值，中途崩了也看得出没记到）
  waveTrack: {}, wave9: null, wave10: null,
  deepPressureSummary: null, resonanceTiming: null,
  gateUse: null, workshopUse: null, remainingGold: null,
  errors: [], failedRequests: [], final: null,
};
let t0 = Date.now();
const nowS = () => +((Date.now() - t0) / 1000).toFixed(1);
const log = (m) => { R.events.push({ t: nowS(), m }); console.log(`[${nowS()}s] ${m}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const discover = (key, note) => {
  if (!R.discovered[key]) { R.discovered[key] = nowS(); log(`DISCOVER ${key} @${nowS()}s ${note || ''}`); }
};

async function main() {
  const chromium = await loadChromium();
  let srv = null, url = EXT_URL;
  if (!url) ({ srv, url } = await serve(DIR));
  url += (url.includes('?') ? '&' : '?') + `lang=${LANG}`;
  const browser = await chromium.launch({
    headless: true, args: ['--no-sandbox'], executablePath: findExe(),
  });
  const ctx = await browser.newContext({
    viewport: MOBILE ? { width: 390, height: 844 } : { width: 1280, height: 720 },
    ...(MOBILE ? { isMobile: true, hasTouch: true } : {}),
  });
  try {
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'],
      { origin: new URL(url).origin });
  } catch { /* 分享复制可能失败，如实记录 */ }
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error' && !/ERR_TUNNEL|supabase/.test(m.text()))
      R.errors.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => R.errors.push(String(e).slice(0, 200)));
  const isLocal = (u) => /127\.0\.0\.1|localhost|github\.io/.test(u);
  page.on('requestfailed', (r) => { if (isLocal(r.url())) R.failedRequests.push(r.url()); });
  page.on('response', (r) => {
    if (r.status() >= 400 && isLocal(r.url())) R.failedRequests.push(`${r.status()} ${r.url()}`);
  });

  const ui = () => page.evaluate(() => {
    const txt = (id) => document.getElementById(id)?.textContent?.trim() || '';
    const vis = (id) => {
      const e = document.getElementById(id);
      return !!e && e.offsetParent !== null && getComputedStyle(e).display !== 'none';
    };
    const on = (id) => document.getElementById(id)?.classList.contains('on') ?? false;
    const ready = (id) => document.getElementById(id)?.classList.contains('ready') ?? false;
    const s = window.__gearforge?.state;
    const boss = s?.enemies?.find((e) => e.kind === 'juggernaut' || e.kind === 'rustKing');
    return {
      phase: s?.phase, wave: s?.wave, gold: s ? Math.floor(s.gold) : null,
      coreHp: s?.coreHp, coreHpMax: s?.coreHpMax, enemies: s?.enemies?.length ?? 0,
      kills: s?.stats?.kills ?? 0, leaks: s?.stats?.leaks ?? 0,
      towers: s?.towers?.map((t) => `${t.kind}Lv${t.level}${t.spec || ''}`) || [],
      towerCount: s?.towers?.length ?? 0,
      specs: s?.stats?.specsChosen ?? 0, skillsUsed: s?.stats?.skillsUsed ?? 0,
      upgrades: s?.stats?.upgrades ?? null, towersBuilt: s?.stats?.towersBuilt ?? 0,
      resonanceLeft: s?.resonanceLeft ?? 0, overloadLeft: s?.overloadLeft ?? 0,
      resonanceCharges: s?.resonanceCharges ?? null,
      resonanceUses: s?.stats?.resonanceUses ?? null,
      deepPressure: s?.deepPressure ?? null, isDeepPressure: !!s?.isDeepPressure,
      gates: s?.gates ? { A: !!s.gates.A, B: !!s.gates.B } : null,
      gatesOpened: s?.stats?.gatesOpened ?? null,
      corePlating: s?.corePlating ?? null, overloadBranch: s?.overloadBranch ?? null,
      wagerWave: s?.wagerWave ?? null, wagersPlaced: s?.stats?.wagersPlaced ?? null,
      globalOvercharge: s?.globalOvercharge ?? null,
      evolutionsUsed: s?.evolutionsUsed ?? null,
      resonanceBtn: txt('resonance-btn'),
      resonanceDeepClass: document.getElementById('resonance-btn')?.classList.contains('deep') ?? false,
      resonanceUrge: (() => { const c = document.getElementById('resonance-chip');
        return c?.classList.contains('urge') ? c.textContent.trim() : ''; })(),
      airdropsLeft: s?.airdropsLeft ?? null,
      goldFrom: s ? {
        bounty: Math.round(s.stats.goldFromBounty), gateBonus: Math.round(s.stats.goldFromGateBonus),
        interest: Math.round(s.stats.goldFromInterest), earlyCall: Math.round(s.stats.goldFromEarlyCall),
        furnace: Math.round(s.stats.goldFromFurnace), clearBonus: Math.round(s.stats.goldFromClearBonus),
        events: Math.round(s.stats.goldFromEvents),
      } : null,
      sink: s?.stats?.sinkGoldSpent ? { ...s.stats.sinkGoldSpent } : null,
      boss: boss ? { kind: boss.kind, hpPct: Math.round((boss.hp / boss.hpMax) * 100) } : null,
      coach: on('coach-card') ? txt('coach-title') : '',
      dockBuild: txt('dock-build-btn'), dockUpgrade: txt('dock-upgrade-btn'),
      dockSkill: txt('dock-skill-btn'), goldChip: txt('gold-canbuy'),
      codexHud: txt('codex-hud-btn'), codexTitle: txt('codex-btn'),
      buildReady: ready('dock-build-btn'), upgradeReady: ready('dock-upgrade-btn'),
      skillReady: ready('dock-skill-btn'),
      specPill: on('spec-ready-btn') ? txt('spec-ready-btn') : '',
      quickPill: on('quick-spend-btn') ? txt('quick-spend-btn') : '',
      workshopBtn: vis('workshop-btn') ? txt('workshop-btn') : '',
      gateA: txt('gate-a-btn'), airdropBtn: vis('airdrop-btn') ? txt('airdrop-btn') : '',
      sheet: document.getElementById('hud')?.classList.contains('sheet-open') ?? false,
      eventOpen: on('event-overlay'), reviveOpen: on('revive-overlay'),
      shareOpen: on('share-overlay'), settlement: on('settlement-overlay'),
    };
  }).catch(() => ({}));
  const shot = (n) => page.screenshot({ path: join(SHOTS, `blind-${TAG}-${n}.png`) }).catch(() => {});
  const click = async (sel) => {
    const stateOf = () => page.evaluate((q) => {
      const el = document.querySelector(q);
      if (!el) return { width: 0, text: '' };
      const r = el.getBoundingClientRect();
      return { width: r.width, text: el.textContent.trim().slice(0, 80),
        x: r.x + r.width / 2, y: r.y + r.height / 2,
        overlays: ['title-overlay','hud','share-overlay','event-overlay','revive-overlay',
          'pause-overlay','settlement-overlay','build-sheet','tower-sheet','coach-card']
          .map((id) => document.getElementById(id)?.classList.contains('on') ? '1' : '0').join('') };
    }, sel).catch(() => ({ width: 0, text: '' }));
    const before = await stateOf();
    try { await page.click(sel, { timeout: 2500 }); }
    catch {
      const after = await stateOf();
      // 已送达（自隐藏/文案变化）绝不补点，防双击花两份钱
      const dynamicText = /next-wave|dock-|skill-|gate-|airdrop|spec-ready|quick-spend|workshop|global-oc|hud-/.test(sel);
      const delivered = before.width > 0
        && (after.width === 0 || after.overlays !== before.overlays
          || (!dynamicText && after.text !== before.text));
      if (!delivered && after.width > 0)
        await page.mouse.click(after.x, after.y).catch(() => {});
    }
    await sleep(420);
  };
  // 记一笔花钱动作：动作前后金币差 = 该类别支出（战斗中赏金会混入，标 approx）
  async function act(category, label, fn) {
    const before = await ui();
    await fn();
    const after = await ui();
    const spent = (before.gold ?? 0) - (after.gold ?? 0);
    R.actions.push({ t: nowS(), wave: before.wave, phase: before.phase,
      category, label, goldBefore: before.gold, goldAfter: after.gold,
      spent: spent > 0 ? spent : 0, approx: before.phase === 'combat' });
    if (spent > 0) R.spendByCategory[category] = (R.spendByCategory[category] || 0) + spent;
    log(`ACT ${category} ${label} gold ${before.gold}->${after.gold} wave=${before.wave}`);
    return after;
  }

  // 只读采样器：200ms 读一次 state，记每波核心/深压与共鸣、门、工坊的转移事件。
  // 不写任何游戏状态、不点任何按钮——盲测打法不变，只把账记全。
  async function installSampler() {
    await page.evaluate((epoch) => {
      const track = {
        perWave: {}, deepPeak: 0, deepPeakWave: null, deepSeconds: 0,
        resonanceGrants: [], resonanceUses: [], gateEvents: [], sinkBuys: [],
        samples: 0,
      };
      window.__blindTrack = track;
      let prev = null;
      let lastTick = Date.now();
      const tNow = () => +((Date.now() - epoch) / 1000).toFixed(1);
      const tick = () => {
        const s = window.__gearforge?.state;
        if (!s || !s.stats) return;
        const nowMs = Date.now();
        const dt = Math.min(1, (nowMs - lastTick) / 1000);
        lastTick = nowMs;
        track.samples++;
        const deep = typeof s.deepPressure === 'number' ? s.deepPressure : 0;
        if (deep > track.deepPeak) { track.deepPeak = deep; track.deepPeakWave = s.wave; }
        if (deep >= 5) track.deepSeconds = +(track.deepSeconds + dt).toFixed(2);
        let w = track.perWave[s.wave];
        if (!w) {
          w = track.perWave[s.wave] = {
            wave: s.wave, tStart: tNow(), phaseStart: s.phase,
            coreStart: s.coreHp, coreHpMax: s.coreHpMax, coreMin: s.coreHp,
            coreEnd: null, goldStart: Math.floor(s.gold), goldEnd: null,
            deepPeak: deep, deepSeconds: 0, enemiesPeak: s.enemies.length,
            killsStart: s.stats.kills, leaksStart: s.stats.leaks,
            resonanceChargesStart: s.resonanceCharges ?? null, resonanceUses: 0,
          };
          const pw = prev && track.perWave[prev.wave];
          if (pw && prev.wave !== s.wave && pw.coreEnd === null) {
            pw.coreEnd = s.coreHp; pw.goldEnd = Math.floor(s.gold);
            pw.killsEnd = s.stats.kills; pw.leaksEnd = s.stats.leaks;
          }
        }
        w.coreMin = Math.min(w.coreMin, s.coreHp);
        w.deepPeak = Math.max(w.deepPeak, deep);
        if (deep >= 5) w.deepSeconds = +(w.deepSeconds + dt).toFixed(2);
        w.enemiesPeak = Math.max(w.enemiesPeak, s.enemies.length);
        const cur = {
          wave: s.wave,
          resonanceUses: s.stats.resonanceUses ?? 0,
          charges: s.resonanceCharges ?? 0,
          gateA: !!s.gates?.A, gateB: !!s.gates?.B,
          sink: { ...(s.stats.sinkGoldSpent || {}) },
        };
        if (prev) {
          if (cur.charges > prev.charges) {
            track.resonanceGrants.push({ t: tNow(), wave: s.wave, phase: s.phase,
              chargesAfter: cur.charges, coreHp: s.coreHp, deepPressure: deep });
          }
          if (cur.resonanceUses > prev.resonanceUses) {
            w.resonanceUses += cur.resonanceUses - prev.resonanceUses;
            track.resonanceUses.push({ t: tNow(), wave: s.wave, phase: s.phase,
              coreHp: s.coreHp, coreHpMax: s.coreHpMax, deepPressure: deep,
              enemies: s.enemies.length, chargesAfter: cur.charges,
              bossPresent: s.enemies.some((e) => e.kind === 'juggernaut' || e.kind === 'rustKing') });
          }
          for (const g of ['A', 'B']) {
            const key = g === 'A' ? 'gateA' : 'gateB';
            if (cur[key] !== prev[key]) {
              track.gateEvents.push({ t: tNow(), wave: s.wave, gate: g,
                open: cur[key], gold: Math.floor(s.gold) });
            }
          }
          for (const k of Object.keys(cur.sink)) {
            const spent = (cur.sink[k] || 0) - (prev.sink[k] || 0);
            if (spent > 0) {
              track.sinkBuys.push({ t: tNow(), wave: s.wave, kind: k,
                spent, goldAfter: Math.floor(s.gold) });
            }
          }
        }
        prev = cur;
      };
      window.__blindTimer = setInterval(tick, 200);
      tick();
    }, t0).catch((e) => log(`sampler install failed: ${String(e).slice(0, 120)}`));
  }

  t0 = Date.now();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded,
    null, { timeout: 90000 }).catch(() => {});
  await sleep(600);
  let u = await ui();
  log(`title codex button: "${u.codexTitle}"`);
  if (u.codexTitle) discover('codexProgressAtTitle', u.codexTitle);
  await shot('00-title');
  await click('#start-btn');
  await sleep(800);
  await installSampler();
  u = await ui();
  log(`in-run dock: [${u.dockBuild}] [${u.dockUpgrade}] [${u.dockSkill}]`);
  log(`gold chip: "${u.goldChip}" codex hud: "${u.codexHud}" gates: "${u.gateA}"`);
  if (u.dockBuild) discover('buildEntranceVisible', u.dockBuild);
  if (u.dockUpgrade) discover('upgradeEntranceVisible', u.dockUpgrade);
  if (u.dockSkill) discover('skillEntranceVisible', u.dockSkill);
  if (u.goldChip) discover('goldChipVisible', u.goldChip);
  if (u.workshopBtn) discover('workshopEntranceVisible', u.workshopBtn);
  if (u.airdropBtn) discover('airdropEntranceVisible', u.airdropBtn);
  if (u.resonanceBtn) discover('resonanceEntranceVisible', u.resonanceBtn);
  await shot('01-prep-dock');
  if (SPEED > 1) {
    for (let i = 1; i < SPEED; i++) await click('#speed-btn');
    log(`speed set to ${SPEED}x via speed button`);
  }

  // 陌生人打法：只点界面上写明的东西。
  // 优先级：事件/复活/分享弹窗 > 引导卡 > 专精 pill > 升级 > 建塔(<=6) >
  // 快花(金币富余) > 开波；战斗中技能就绪且怪多/Boss 在场就放。
  let lastWave = 0;
  let lastPhase = '';
  let revivedOnce = false;
  let pressureCooldownUntil = 0;
  let bossSeenAt = null;
  let coreBeforeBossWave = null;
  let goldBeforeBossWave = null;
  const waveStart = {}; // wave -> {t, gold, coreHp, kills, leaks}
  while (nowS() < MAX_S) {
    u = await ui();
    if (!u.phase) { await sleep(800); continue; }
    if (u.wave !== lastWave || (u.phase === 'combat' && lastPhase !== 'combat')) {
      if (u.wave !== lastWave) {
        lastWave = u.wave;
        waveStart[u.wave] = { t: nowS(), gold: u.gold, coreHp: u.coreHp,
          kills: u.kills, leaks: u.leaks };
        log(`wave ${u.wave} ${u.phase} gold=${u.gold} core=${u.coreHp}/${u.coreHpMax} towers=${u.towers.join(',')}`);
        if (u.wave === 10) { coreBeforeBossWave = u.coreHp; goldBeforeBossWave = u.gold; }
        if (u.wave > 10) {
          log('wave 10 cleared, blind target reached');
          R.bossWave10 = { ...(R.bossWave10 || {}), cleared: true,
            coreBefore: coreBeforeBossWave, coreAfter: u.coreHp,
            goldBefore: goldBeforeBossWave, goldAfter: u.gold };
          break;
        }
        await shot(`wave-${String(u.wave).padStart(2, '0')}`);
      }
    }
    lastPhase = u.phase;
    if (u.boss && !bossSeenAt) {
      bossSeenAt = nowS();
      discover('bossSeen', `${u.boss.kind} hp${u.boss.hpPct}%`);
      R.bossWave10 = { bossKind: u.boss.kind, bossSeenAtS: bossSeenAt,
        coreAtBossSeen: u.coreHp, goldAtBossSeen: u.gold };
      await shot('boss-seen');
    }
    if (u.settlement) { log('settlement reached'); break; }
    if (u.shareOpen) {
      // 分享弹窗：复制 -> 等领取 -> 领取（陌生人照按钮文字走）
      discover('shareModalSeen');
      await click('#share-copy-btn');
      const claimReady = await page.waitForFunction(() => {
        const b = document.getElementById('share-claim-btn');
        return b && b.style.display !== 'none' && !b.disabled;
      }, null, { timeout: 8000 }).then(() => true).catch(() => false);
      if (claimReady) await click('#share-claim-btn');
      else await click('#share-cancel-btn');
      continue;
    }
    if (u.reviveOpen) {
      discover('reviveOfferSeen', `wave=${u.wave} core=${u.coreHp}`);
      await shot('revive');
      if (!revivedOnce && u.wave <= 10) {
        revivedOnce = true;
        log('accepting revive via share flow');
        await click('#revive-btn');
      } else {
        log('declining revive');
        await click('#revive-decline-btn');
        await sleep(1200);
        break;
      }
      continue;
    }
    if (u.eventOpen) {
      discover('eventCardSeen', `wave=${u.wave}`);
      const options = await page.evaluate(() =>
        [...document.querySelectorAll('#event-cards .event-card')]
          .map((c) => c.textContent.trim().replace(/\s+/g, ' ').slice(0, 60)));
      log(`event options: ${options.join(' | ')}`);
      await shot(`event-w${u.wave}`);
      await act('event', `choose card0: ${options[0] || ''}`,
        () => click('#event-cards .event-card'));
      continue;
    }
    // 压境记录：核心 <=40% 或同屏怪 >=15，记下局面与紧接着的动作
    const underPressure = (u.coreHpMax && u.coreHp <= u.coreHpMax * 0.4 && u.phase === 'combat')
      || u.enemies >= 15;
    if (underPressure && nowS() > pressureCooldownUntil) {
      pressureCooldownUntil = nowS() + 25;
      const snap = { t: nowS(), wave: u.wave, coreHp: u.coreHp, coreHpMax: u.coreHpMax,
        enemies: u.enemies, gold: u.gold, skillReady: u.skillReady,
        specPill: !!u.specPill, quickPill: !!u.quickPill, boss: u.boss };
      R.pressureEvents.push(snap);
      log(`PRESSURE wave=${u.wave} core=${u.coreHp}/${u.coreHpMax} enemies=${u.enemies} gold=${u.gold} skillReady=${u.skillReady}`);
      await shot(`pressure-w${u.wave}`);
      // 10 秒后回看局面（异步，不阻塞打法）
      const idx = R.pressureEvents.length - 1;
      setTimeout(async () => {
        const later = await ui();
        R.pressureEvents[idx].after10s = { coreHp: later.coreHp,
          enemies: later.enemies, phase: later.phase, wave: later.wave };
      }, 10000);
    }
    if (u.resonanceCharges > 0)
      discover('resonanceCardInHand', `wave=${u.wave} charges=${u.resonanceCharges} btn="${u.resonanceBtn}"`);
    if (u.deepPressure >= 5 || u.resonanceDeepClass)
      discover('deepPressureSeen', `wave=${u.wave} deep=${u.deepPressure} core=${u.coreHp}/${u.coreHpMax}`);
    // 陌生人看到顶部红色大提示条「现在放！」会点它——只认界面提示，不读 sim 状态决策
    if (u.resonanceUrge) {
      discover('resonancePlayNowSeen', u.resonanceUrge);
      await act('resonance', `play-now banner: ${u.resonanceUrge}`,
        () => click('#resonance-chip'));
      continue;
    }
    if (!R.discovered.upgradeUsed && u.towers.some((t) => /Lv[234]/.test(t)))
      discover('upgradeUsed', u.towers.join(','));
    if (u.coach) {
      log(`COACH: ${u.coach}`);
      if (/技能|skill/i.test(u.coach)) discover('skillCoach', u.coach);
      if (/进阶|Upgrade/i.test(u.coach)) discover('upgradeCoach', u.coach);
      if (/绝学|Speciali/i.test(u.coach)) discover('specCoach', u.coach);
      const coachCategory = /绝学|Speciali/i.test(u.coach) ? 'spec'
        : /进阶|Upgrade/i.test(u.coach) ? 'upgrade' : 'skill';
      await act(coachCategory, `coach: ${u.coach}`, async () => {
        await click('#coach-go');
        const u2 = await ui();
        if (u2.sheet) {
          await click('#tower-actions .act-btn.coach-pulse');
          await click('#tower-close');
        }
      });
      u = await ui();
      if (u.specs > 0) discover('specChosen', u.towers.join(','));
      continue;
    }
    if (u.specPill) {
      discover('specPillSeen', u.specPill);
      await act('spec', u.specPill, async () => {
        await click('#spec-ready-btn');
        await click('#tower-actions .act-btn.coach-pulse');
        await click('#tower-close');
      });
      u = await ui();
      if (u.specs > 0) discover('specChosen', u.towers.join(','));
      continue;
    }
    if (u.phase === 'prep') {
      if (u.upgradeReady && u.towerCount >= 2 && u.wave >= 2) {
        await act('upgrade', u.dockUpgrade, async () => {
          await click('#dock-upgrade-btn');
          await click('#tower-actions .act-btn.coach-pulse');
          await click('#tower-close');
        });
        u = await ui();
        if (u.specs > 0) discover('specChosen', u.towers.join(','));
        continue;
      }
      if (u.buildReady && u.towerCount < 6) {
        await act('build', u.dockBuild, async () => {
          await click('#dock-build-btn');
          const clicked = await page.evaluate(() => {
            const cards = [...document.querySelectorAll('#build-cards .build-card')];
            const target = cards.find((c) => c.classList.contains('recommended') && !c.classList.contains('cant'))
              || cards.find((c) => !c.classList.contains('cant') && !c.classList.contains('locked-card'));
            if (target) { target.click(); return target.textContent.trim().slice(0, 40); }
            return '';
          }).catch(() => '');
          log(`built via dock: ${clicked}`);
          await sleep(420);
        });
        continue;
      }
      if (u.quickPill && u.gold >= 600) {
        discover('quickSpendSeen', u.quickPill);
        await act('quick-spend', u.quickPill, () => click('#quick-spend-btn'));
        continue;
      }
      if (u.gold < 100 && u.airdropsLeft > 0 && u.wave >= 5) {
        discover('airdropUsed', `gold=${u.gold}`);
        await click('#airdrop-btn');
        continue;
      }
      await click('#next-wave-btn');
      continue;
    }
    if (u.phase === 'combat') {
      if (u.skillReady && (u.enemies >= 5 || u.boss)) {
        discover('skillUsed', `wave=${u.wave} enemies=${u.enemies}`);
        await act('skill', u.dockSkill, () => click('#dock-skill-btn'));
        continue;
      }
      if (u.quickPill && u.gold >= 900) {
        discover('quickSpendSeen', u.quickPill);
        await act('quick-spend', u.quickPill, () => click('#quick-spend-btn'));
        continue;
      }
      if (u.buildReady && u.towerCount < 6 && u.gold >= 150) {
        await act('build', `combat ${u.dockBuild}`, async () => {
          await click('#dock-build-btn');
          await page.evaluate(() => {
            const cards = [...document.querySelectorAll('#build-cards .build-card')];
            const target = cards.find((c) => !c.classList.contains('cant')
              && !c.classList.contains('locked-card'));
            if (target) target.click();
          }).catch(() => {});
          await sleep(420);
        });
        continue;
      }
      await sleep(1100);
      continue;
    }
    await sleep(800);
  }

  // 等压境回看定时器落账再写结果
  if (R.pressureEvents.some((e) => !e.after10s)) await sleep(10500);
  u = await ui();
  R.final = u;
  // 每波账本：波次开始时的金币/核心/击杀/漏怪
  R.waveLog = Object.entries(waveStart).map(([wave, v]) => ({ wave: Number(wave), ...v }));
  const totalSpent = Object.values(R.spendByCategory).reduce((a, b) => a + b, 0);
  R.spendShare = Object.fromEntries(Object.entries(R.spendByCategory)
    .map(([k, v]) => [k, totalSpent ? +(v / totalSpent).toFixed(3) : 0]));
  if (u.wave >= 10 && !R.bossWave10?.cleared) {
    R.bossWave10 = { ...(R.bossWave10 || {}), cleared: false,
      coreBefore: coreBeforeBossWave, coreAfter: u.coreHp,
      goldBefore: goldBeforeBossWave, goldAfter: u.gold,
      finalPhase: u.phase };
  }
  // 采样器回填 9–10 波翻盘验收账（没用到就是显式 0/空，不留 undefined）
  const track = await page.evaluate(() => {
    clearInterval(window.__blindTimer);
    return window.__blindTrack || null;
  }).catch(() => null);
  if (track) {
    R.waveTrack = track.perWave;
    R.wave9 = track.perWave[9] || null;
    R.wave10 = track.perWave[10] || null;
    R.deepPressureSummary = {
      peak: track.deepPeak, peakWave: track.deepPeakWave,
      secondsAtOrAbove5: track.deepSeconds,
      wave9Peak: R.wave9?.deepPeak ?? null, wave10Peak: R.wave10?.deepPeak ?? null,
      wave9Seconds: R.wave9?.deepSeconds ?? null, wave10Seconds: R.wave10?.deepSeconds ?? null,
      samples: track.samples,
    };
    R.resonanceTiming = {
      grants: track.resonanceGrants, uses: track.resonanceUses,
      chargesLeft: u.resonanceCharges, usesTotal: u.resonanceUses,
    };
    R.gateUse = {
      openedTotal: u.gatesOpened, events: track.gateEvents,
      openAtEnd: u.gates, bonusGold: u.goldFrom?.gateBonus ?? null,
    };
    R.workshopUse = {
      corePlating: u.corePlating, overloadBranch: u.overloadBranch,
      wagersPlaced: u.wagersPlaced, wagerWave: u.wagerWave,
      globalOvercharge: u.globalOvercharge, evolutionsUsed: u.evolutionsUsed,
      sinkGoldSpent: u.sink, sinkBuys: track.sinkBuys,
      note: 'branch/wager only buyable in workshop sheet; plating/global/evolution '
        + 'sink buys may also come from quick-spend pill (see sinkBuys timing)',
    };
    R.remainingGold = {
      wave9Start: R.wave9?.goldStart ?? null,
      wave10Start: R.wave10?.goldStart ?? null,
      afterWave10Clear: track.perWave[11]?.goldStart ?? R.wave10?.goldEnd ?? null,
      final: u.gold,
    };
    if (R.bossWave10 && R.wave10) {
      R.bossWave10 = { ...R.bossWave10, coreMinWave10: R.wave10.coreMin,
        deepPeakWave10: R.wave10.deepPeak, deepSecondsWave10: R.wave10.deepSeconds };
    }
  } else {
    log('WARNING sampler track missing — wave9/10, deep, resonance, gate/workshop NOT recorded');
  }
  log(`WAVE9 ${JSON.stringify(R.wave9)}`);
  log(`WAVE10 ${JSON.stringify(R.wave10)}`);
  log(`DEEP-PRESSURE ${JSON.stringify(R.deepPressureSummary)}`);
  log(`RESONANCE-TIMING ${JSON.stringify(R.resonanceTiming)}`);
  log(`GATE-USE ${JSON.stringify(R.gateUse)}`);
  log(`WORKSHOP-USE ${JSON.stringify(R.workshopUse)}`);
  log(`REMAINING-GOLD ${JSON.stringify(R.remainingGold)}`);
  log(`FINAL wave=${u.wave} phase=${u.phase} core=${u.coreHp}/${u.coreHpMax} towers=${u.towers.join(',')} specs=${u.specs} skillsUsed=${u.skillsUsed} kills=${u.kills} leaks=${u.leaks}`);
  log(`DISCOVERED ${JSON.stringify(R.discovered)}`);
  log(`SPEND ${JSON.stringify(R.spendByCategory)} share=${JSON.stringify(R.spendShare)}`);
  log(`GOLD-FROM ${JSON.stringify(u.goldFrom)} sink=${JSON.stringify(u.sink)}`);
  log(`BOSS-WAVE10 ${JSON.stringify(R.bossWave10)}`);
  log(`PRESSURE-EVENTS ${R.pressureEvents.length}`);
  log(`errors=${R.errors.length} failedRequests=${R.failedRequests.length}`);
  await shot('99-final');
  writeFileSync(join(SHOTS, `blind-discover-result-${TAG}.json`),
    JSON.stringify(R, null, 2));
  await browser.close();
  srv?.close();
  const reached10 = (u.wave ?? 0) >= 10;
  const ok = reached10 && R.errors.length === 0;
  console.log(ok ? `BLIND-DISCOVER PASS (reached wave ${u.wave})`
    : `BLIND-DISCOVER FAIL (final wave ${u.wave}, phase ${u.phase}, errors ${R.errors.length})`);
  process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
