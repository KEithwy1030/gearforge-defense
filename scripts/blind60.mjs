#!/usr/bin/env node
/**
 * 《Gearforge Defense》首 60 秒陌生人盲测。
 *
 * 模拟一个没玩过的人：只看首屏提示操作——点 Play(Start) → 按发光幽灵圈建塔
 * （截图像素识别金色幽灵圈定位，不写死坐标；识别不到才退回候选位并记为点错风险）
 * → 点开波按钮 → 观察到首杀或满 60 秒。
 * 记录关键节点时间、卡住/点错、控制台/网络错误，截图到 shots/blind60-*.png，
 * 结构化结论打印并写入 shots/blind60-result.json。可重复跑（全新浏览器上下文）。
 *
 * 用法:
 *   node scripts/blind60.mjs                 # 自带静态服务 serve dist/
 *   node scripts/blind60.mjs --dir crazygames-single   # 验单文件包
 *   node scripts/blind60.mjs --url http://127.0.0.1:5173/  # 打 dev 服务
 *   node scripts/blind60.mjs --mobile        # 竖屏 390x844
 * 退出码: 0=PASS/WARN, 1=FAIL（卡住/报错/60 秒内没开波）, 2=脚本自身错误。
 */
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const DIR = resolve(ROOT, opt('--dir', 'dist'));
const EXT_URL = opt('--url', null);
const MOBILE = args.includes('--mobile');
const HEADED = args.includes('--headed');
const WINDOW_S = Number(opt('--window', '60'));
const SHOTS = resolve(ROOT, opt('--shots', 'shots'));
mkdirSync(SHOTS, { recursive: true });

// ---------- Playwright 解析（本地没装就借工作区已有安装，找不到明确报错） ----------
async function loadChromium() {
  try { return (await import('playwright')).chromium; } catch { /* fallthrough */ }
  const candidates = [
    process.env.PLAYWRIGHT_REQUIRE_FROM,
    join(homedir(), 'workspace/tmp-geoseen-share/package.json'),
  ].filter(Boolean);
  for (const from of candidates) {
    try { return createRequire(from)('playwright').chromium; } catch { /* next */ }
  }
  throw new Error('playwright not found: npm i -D playwright, or set PLAYWRIGHT_REQUIRE_FROM=<package.json path>');
}
function findChromiumExe() {
  const base = join(homedir(), '.cache/ms-playwright');
  if (!existsSync(base)) return undefined;
  const dirs = readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
  for (const d of dirs) {
    const exe = join(base, d, 'chrome-linux64/chrome');
    if (existsSync(exe)) return exe;
  }
  return undefined;
}

// ---------- 自带静态服务 ----------
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.json': 'application/json', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ico': 'image/x-icon' };
function serve(dir) {
  return new Promise((res, rej) => {
    const srv = createServer((req, rsp) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p === '/') p = '/index.html';
      const file = normalize(join(dir, p));
      if (!file.startsWith(dir) || !existsSync(file)) { rsp.writeHead(404); rsp.end('not found'); return; }
      rsp.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
      rsp.end(readFileSync(file));
    });
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => res({ srv, url: `http://127.0.0.1:${srv.address().port}/` }));
  });
}

// ---------- 盲测主体 ----------
const FALLBACK_SPOTS = [[9, 3], [9, 2], [5, 2], [8, 3], [4, 6], [11, 6]];
const result = {
  target: EXT_URL || DIR, viewport: MOBILE ? '390x844' : '1280x720',
  events: [], hintsSeen: [], misclicks: 0, stuck: [], errors: [], pageErrors: [], failedRequests: [], externalRequests: [],
  nodes: {}, verdict: null, reasons: [], scriptIssues: [], // 第七轮：脚本问题与游戏问题分开记
};
let t0 = Date.now();
const nowS = () => +((Date.now() - t0) / 1000).toFixed(2);
const log = (msg) => { result.events.push({ t: nowS(), msg }); console.log(`[${nowS().toFixed(1)}s] ${msg}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const chromium = await loadChromium();
  let srv = null, url = EXT_URL;
  if (!url) {
    if (!existsSync(join(DIR, 'index.html'))) throw new Error(`no index.html in ${DIR} (build first)`);
    ({ srv, url } = await serve(DIR));
  }
  log(`serving ${url} (${result.target})`);
  const browser = await chromium.launch({ headless: !HEADED, args: ['--no-sandbox'], executablePath: findChromiumExe() });
  try {
    const ctx = await browser.newContext({
      viewport: MOBILE ? { width: 390, height: 844 } : { width: 1280, height: 720 },
      ...(MOBILE ? { isMobile: true, hasTouch: true } : {}),
    });
    const page = await ctx.newPage(); // 全新上下文 = 陌生人，无存档
    page.on('console', (m) => { if (m.type() === 'error') result.errors.push(`console: ${m.text().slice(0, 200)}`); });
    page.on('pageerror', (e) => { result.errors.push(`pageerror: ${String(e).slice(0, 200)}`); result.pageErrors.push(String(e).slice(0,200)); });
    const isLocal = (u) => /127\.0\.0\.1|localhost/.test(u);
    page.on('requestfailed', (r) => (isLocal(r.url()) ? result.failedRequests : result.externalRequests)
      .push(`${r.url()} ${r.failure()?.errorText || ''}`));
    page.on('response', (r) => { if (r.status() >= 400)
      (isLocal(r.url()) ? result.failedRequests : result.externalRequests).push(`${r.status()} ${r.url()}`); });

    const state = () => page.evaluate(() => {
      const s = window.__gearforge?.state; if (!s) return null;
      return { phase: s.phase, wave: s.wave, gold: Math.floor(s.gold), coreHp: s.coreHp,
        towers: s.towers.map((t) => ({ kind: t.kind, col: t.col, row: t.row })),
        enemies: s.enemies.length, kills: s.stats?.kills ?? null, prep: s.prepSecondsLeft };
    }).catch(() => null);
    const shot = async (name) => { await page.screenshot({ path: join(SHOTS, `blind60-${name}.png`) }); };
    const readHint = async () => {
      const h = await page.evaluate(() => {
        const el = document.getElementById('hint-bar');
        return el?.classList.contains('on') ? el.textContent.trim() : null;
      }).catch(() => null);
      if (h && !result.hintsSeen.some((x) => x.text === h)) {
        result.hintsSeen.push({ t: nowS(), text: h }); log(`hint: "${h}"`);
      }
      return h;
    };

    // 1) 首屏：陌生人看到标题 + Play
    t0 = Date.now();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => window.__gearforge?.scene?.isLoaded
      || document.querySelector('#start-btn')?.offsetParent, null, { timeout: 30000 })
      .catch(() => result.stuck.push('title/start button never became ready'));
    await sleep(500); // 读首屏
    result.nodes.titleReadyAt = nowS();
    result.nodes.startBtnText = await page.innerText('#start-btn').catch(() => null);
    await shot('00-title');
    log(`title ready, start button = "${result.nodes.startBtnText}"`);

    // 2) 点 Play
    await page.click('#start-btn', { timeout: 5000 }).catch(() => result.stuck.push('start button not clickable'));
    const hudOn = await page.waitForSelector('#hud.on', { timeout: 8000 }).catch(() => null);
    if (!hudOn) result.stuck.push('HUD never appeared after Play');
    result.nodes.playClickedAt = nowS();
    await sleep(700); // 读提示条
    await readHint();
    result.nodes.nextWaveBtnText = (await page.innerText('#next-wave-btn').catch(() => '')).replace(/\s+/g, ' ').trim();
    await shot('01-prep');
    log(`in prep, wave button = "${result.nodes.nextWaveBtnText}", state=${JSON.stringify(await state())}`);

    // 第七轮：先把游戏速度归一到 1×——加速状态下布防倒计时飞逝、敌人移动差分会误认幽灵位
    for (let i = 0; i < 4; i++) {
      const label = (await page.innerText('#speed-btn').catch(() => '')).trim();
      if (!label || label.startsWith('1')) break;
      result.scriptIssues.push(`speed was ${label}, cycling back to 1x before ghost detection`);
      await page.click('#speed-btn').catch(() => {});
      await sleep(250);
    }
    // 幽灵圈定位：截图里找金色发光像素，按棋盘格聚类（陌生人"看"到的位置）
    async function detectGhostCells(exclude) {
      const layout = await page.evaluate(() => window.__gearforge?.scene?.layoutInfo || null).catch(() => null);
      if (!layout) return { layout: null, cells: [] };
      // 双帧差分：幽灵圈呼吸脉冲（alpha 0.25<->1），装饰/核心静止，差分只剩幽灵圈
      const bufA = await page.screenshot();
      await sleep(550);
      const bufB = await page.screenshot();
      const cells = await page.evaluate(async ([b64A, b64B, L]) => {
        async function pixels(b64) {
          const img = new Image();
          await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = 'data:image/png;base64,' + b64; });
          const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
          const g = c.getContext('2d'); g.drawImage(img, 0, 0);
          return { data: g.getImageData(0, 0, img.width, img.height).data, w: img.width, h: img.height };
        }
        const A = await pixels(b64A), B = await pixels(b64B);
        const sx = A.w / innerWidth, sy = A.h / innerHeight;
        const x0 = Math.max(0, Math.floor(L.ox * sx)), y0 = Math.max(0, Math.floor(L.oy * sy));
        const x1 = Math.min(A.w, Math.ceil((L.ox + L.boardW) * sx)), y1 = Math.min(A.h, Math.ceil((L.oy + L.boardH) * sy));
        const cellW = L.cell * sx, cellH = L.cell * sy;
        const counts = {};
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          const i = (y * A.w + x) * 4;
          const goldA = A.data[i] - A.data[i + 2], goldB = B.data[i] - B.data[i + 2];
          if (Math.abs(goldA - goldB) > 22 && Math.max(goldA, goldB) > 50
              && Math.max(A.data[i], B.data[i]) > 125) {
            const k = `${Math.floor((x - x0) / cellW)},${Math.floor((y - y0) / cellH)}`;
            counts[k] = (counts[k] || 0) + 1;
          }
        }
        return Object.entries(counts).map(([k, n]) => {
          const [dc, dr] = k.split(',').map(Number);
          return { col: L.portrait ? dr : dc, row: L.portrait ? dc : dr, goldPx: n };
        }).sort((a, b) => b.goldPx - a.goldPx);
      }, [bufA.toString('base64'), bufB.toString('base64'), layout]).catch(() => []);
      // 排除核心区/路径格（箭头流动画差分）/底行（提示条辉光）——都是脚本误认源，非幽灵位
      const PATH = new Set();
      for (let x = 0; x <= 10; x++) PATH.add(`${x},1`);
      for (let y = 1; y <= 4; y++) PATH.add(`10,${y}`);
      for (let x = 3; x <= 10; x++) PATH.add(`${x},4`);
      for (let y = 4; y <= 7; y++) PATH.add(`3,${y}`);
      for (let x = 3; x <= 13; x++) PATH.add(`${x},7`);
      const fresh = cells.filter((c) => c.goldPx >= 25 && !(c.col >= 12 && c.row >= 6)
        && c.row < 8 && !PATH.has(`${c.col},${c.row}`)
        && !exclude.some(([ec, er]) => ec === c.col && er === c.row));
      if (fresh.length) return { layout, cells: fresh };
      console.log(`  ghost diff top cells: ${JSON.stringify(cells.slice(0, 4))}`);
      return { layout, cells: [] };
    }
    const cellXY = async (col, row) => page.evaluate(([c, r]) => {
      const L = window.__gearforge.scene.layoutInfo;
      const dc = L.portrait ? r : c, dr = L.portrait ? c : r;
      return { x: L.ox + (dc + 0.5) * L.cell, y: L.oy + (dr + 0.5) * L.cell };
    }, [col, row]);

    // 3) 按幽灵提示建塔（最多两座，幽灵圈在两座后消失）
    async function buildOne(nth) {
      const st0 = await state();
      if (st0 && st0.phase !== 'prep') {
        // 第七轮：自动开波后幽灵圈已消失、场上移动敌人会污染差分——不再识别/乱点，
        // 这是脚本节奏问题不是游戏问题，转去观察首杀。
        result.scriptIssues.push(`tower ${nth}: wave auto-started (phase=${st0.phase}) before build, ghost detection skipped`);
        log(`tower ${nth}: skipped, wave already auto-started`);
        return false;
      }
      const st = st0;
      const taken = (st?.towers || []).map((t) => [t.col, t.row]);
      const { cells } = await detectGhostCells(taken);
      const viaGhost = cells.length > 0;
      const candidates = [...cells.map((c) => [c.col, c.row]),
        ...FALLBACK_SPOTS.filter(([c, r]) => !taken.some(([tc, tr]) => tc === c && tr === r)
          && !cells.some((g) => g.col === c && g.row === r))];
      log(`tower ${nth}: ghost detection ${viaGhost ? `hit ${JSON.stringify(cells.slice(0, 3))}` : 'MISS, falling back to candidate spots'}`);
      if (!viaGhost) {
        const ph = (await state())?.phase;
        if (ph === 'prep') result.reasons.push(`tower ${nth}: ghost ring not visually detectable in screenshot`);
        else result.scriptIssues.push(`tower ${nth}: ghost miss explained by auto-start (phase=${ph}), not a game issue`);
      }
      for (const [col, row] of candidates.slice(0, 4)) {
        const ph = (await state())?.phase;
        if (ph !== 'prep') {
          result.scriptIssues.push(`tower ${nth}: auto-start during build clicks (phase=${ph}), stopped clicking`);
          return false;
        }
        const p = await cellXY(col, row);
        await page.mouse.click(p.x, p.y);
        const sheet = await page.waitForSelector('#build-sheet.on', { timeout: 1500 }).catch(() => null);
        if (!sheet) { result.misclicks++; log(`  click (${col},${row}) opened nothing (misclick)`); continue; }
        await sleep(500); // 读建造面板
        if (nth === 1) await shot('02-build-sheet');
        const card = page.locator('.build-card.recommended:not(.cant):not(.locked-card)').first();
        const useRec = await card.count().then((n) => n > 0).catch(() => false);
        const pick = useRec ? card : page.locator('.build-card:not(.cant):not(.locked-card)').first();
        if (!(await pick.count().catch(() => 0))) {
          log(`  build sheet at (${col},${row}) has no affordable tower`);
          await page.click('#build-close').catch(() => {});
          return false;
        }
        const kind = await pick.getAttribute('data-kind');
        await pick.click();
        await sleep(400);
        const st2 = await state();
        if (st2 && st2.towers.length > (st?.towers.length || 0)) {
          log(`tower ${nth} built: ${kind} @(${col},${row})${useRec ? ' [recommended card]' : ' [no recommended card]'} gold=${st2.gold}`);
          if (!useRec) result.reasons.push(`tower ${nth}: no recommended card highlighted`);
          return true;
        }
        result.misclicks++; log(`  card click (${kind}) did not build`);
        await page.click('#build-close').catch(() => {});
      }
      result.stuck.push(`could not build tower ${nth}`);
      return false;
    }

    if (await buildOne(1)) {
      result.nodes.firstTowerAt = nowS();
      await readHint();
      await shot('03-first-tower');
      if (await buildOne(2)) result.nodes.secondTowerAt = nowS();
      await shot('04-prep-done');
    }

    // 4) 开波（ prep 倒计时可能已自动开波，如实记录）
    let st = await state();
    if (st?.phase === 'prep') {
      await page.click('#next-wave-btn', { timeout: 5000 }).catch(() => result.stuck.push('next-wave button not clickable'));
      result.nodes.waveStartedBy = 'button';
    } else {
      result.nodes.waveStartedBy = st?.phase === 'combat' ? 'auto-countdown' : `phase=${st?.phase}`;
    }
    const combat = await page.waitForFunction(
      () => window.__gearforge?.state?.phase === 'combat', null, { timeout: 20000 }).catch(() => null);
    if (combat) { result.nodes.firstWaveAt = nowS(); log(`wave started (${result.nodes.waveStartedBy})`); }
    else result.stuck.push('wave never started');
    await sleep(600);
    await shot('05-wave-start');

    // 5) 观察到首杀或满窗口
    while (nowS() < WINDOW_S) {
      st = await state();
      await readHint();
      if (st?.kills >= 1 && !result.nodes.firstKillAt) {
        result.nodes.firstKillAt = nowS();
        log(`first kill at ${result.nodes.firstKillAt}s (wave=${st.wave} gold=${st.gold} core=${st.coreHp})`);
        await shot('06-first-kill');
        break;
      }
      if (st?.phase === 'lost' || st?.phase === 'won') { result.stuck.push(`run ended early: ${st.phase}`); break; }
      await sleep(400);
    }
    st = await state();
    result.finalState = st;
    if (!result.nodes.firstKillAt) await shot('06-window-end');
    log(`final state=${JSON.stringify(st)}`);
  } finally {
    await browser.close();
    if (srv) srv.close();
  }

  // ---------- 结构化结论 ----------
  const n = result.nodes;
  const fail = result.stuck.length > 0 || result.pageErrors.length > 0 || result.failedRequests.length > 0 || !n.firstWaveAt;
  const warn = !fail && (!n.firstKillAt || result.misclicks > 0 || result.reasons.length > 0 || result.externalRequests.length > 0);
  result.verdict = fail ? 'FAIL' : warn ? 'WARN' : 'PASS';
  if (!n.firstKillAt && n.firstWaveAt) result.reasons.push(`no kill within ${WINDOW_S}s window`);
  console.log('\n=== BLIND60 CONCLUSION ===');
  console.log(JSON.stringify({
    verdict: result.verdict,
    firstTowerAt: n.firstTowerAt ?? null, secondTowerAt: n.secondTowerAt ?? null,
    firstWaveAt: n.firstWaveAt ?? null, waveStartedBy: n.waveStartedBy ?? null,
    firstKillAt: n.firstKillAt ?? null, misclicks: result.misclicks,
    stuck: result.stuck, errors: result.errors, failedRequests: result.failedRequests, externalRequests: [...new Set(result.externalRequests)],
    hintsSeen: result.hintsSeen.map((h) => h.text), reasons: result.reasons, scriptIssues: result.scriptIssues,
    finalState: result.finalState ?? null,
  }, null, 2));
  writeFileSync(join(SHOTS, 'blind60-result.json'), JSON.stringify(result, null, 2));
  console.log(`shots: ${join(SHOTS, 'blind60-*.png')}  result: ${join(SHOTS, 'blind60-result.json')}`);
  process.exit(result.verdict === 'FAIL' ? 1 : 0);
}

main().catch((e) => { console.error('blind60 script error:', e.message); process.exit(2); });
