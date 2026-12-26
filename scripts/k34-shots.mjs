#!/usr/bin/env node
// K34 称谓清理线上截图：390x844 标题 + 局内技能区，读技能名文本验新称谓。
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
let URL_ = process.argv[2] || 'https://kaimo-gearforge-defense.pages.dev/?lang=zh';
if (URL_ === 'local') { // dist 与线上逐字节一致时本地截图（出口代理拦 Chromium 隧道）
  const { createServer } = await import('node:http');
  const { readFileSync, existsSync } = await import('node:fs');
  const { extname, normalize } = await import('node:path');
  const MIME = { '.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.json':'application/json','.mp3':'audio/mpeg' };
  const srv = createServer((req, rsp) => { let q = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (q === '/') q = '/index.html';
    const f = normalize(join(ROOT, 'dist', q)); if (!existsSync(f)) { rsp.writeHead(404); rsp.end(); return; }
    rsp.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream' }); rsp.end(readFileSync(f)); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  URL_ = `http://127.0.0.1:${srv.address().port}/?lang=zh`;
}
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
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], executablePath: findExe(), proxy: (() => { try { const u = new URL(process.env.https_proxy); return { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), bypass: '127.0.0.1,localhost' }; } catch { return undefined; } })() });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
await page.goto(URL_, { waitUntil: 'commit', timeout: 90000 });
await page.waitForFunction(() => document.querySelector('#start-btn')?.offsetParent, null, { timeout: 60000 });
await sleep(1500);
console.log('title:', await page.innerText('.game-title').catch(() => '?'));
await page.screenshot({ path: join(ROOT, 'shots/k34-title-390.png') });
await page.tap('#start-btn');
await sleep(4000);
const names = await page.evaluate(() => ({
  overload: document.getElementById('skill-overload-name')?.textContent,
  arc: document.getElementById('skill-arc-name')?.textContent,
  hint: document.getElementById('hint-bar')?.textContent?.trim().slice(0, 120),
}));
console.log('skill names:', JSON.stringify(names));
await page.screenshot({ path: join(ROOT, 'shots/k34-game-390.png') });
console.log('pageerrors:', errors.length, errors.join(' | '));
await browser.close();
