#!/usr/bin/env node
// fix-k34r13 截图：本地 dist，390x844 DSF2 + 桌面 1280x800，亲眼验收用。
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
const shot = (page, name) => page.screenshot({ path: join(ROOT, `shots/fix-k34r13-${name}.png`) });


{
  const { ctx, page } = await newPage({ viewport:{width:390,height:844}, deviceScaleFactor:2, isMobile:true, hasTouch:true });
  await page.tap('#start-btn'); await sleep(1800);
  await page.evaluate(()=>window.__gearforge.scene.setPaused(true));
  await shot(page,'04-mobile-prep');
  await page.screenshot({path:join(ROOT,'shots/fix-k34r13-04b-mobile-gate-zoom.png'),clip:{x:40,y:240,width:310,height:260}});
  await page.evaluate(()=>{const st=window.__gearforge.state;st.wave=3;st.phase='prep';
    st.prepUnlimited=false;st.prepSecondsLeft=12;window.__gearforge.hud.renderState(st);
    window.__gearforge.hud.showHint('新到：共鸣牌被压时打',9000);});
  await sleep(600); await shot(page,'07-mobile-wave3-prep-bottom');
  console.log('wave3 next:', await page.evaluate(()=>{const el=document.getElementById('next-wave-btn');
    const sk=document.getElementById('skill-btns');const a=el.getBoundingClientRect(),b=sk.getBoundingClientRect();
    return {scrollW:el.scrollWidth,clientW:el.clientWidth,w:Math.round(a.width),right:Math.round(a.right),skillX:Math.round(b.x),text:el.textContent};}));
  await ctx.close();
}
{
  const { ctx, page } = await newPage({ viewport:{width:1280,height:800} });
  await page.click('#start-btn'); await sleep(1800);
  await page.evaluate(()=>window.__gearforge.scene.setPaused(true));
  await shot(page,'13-desktop-prep');
  await page.screenshot({path:join(ROOT,'shots/fix-k34r13-13b-desktop-gate-zoom.png'),clip:{x:380,y:120,width:520,height:340}});
  await ctx.close();
}
console.log('pageerrors:',errors.length,errors.join(' | '));
await browser.close(); srv.close();
