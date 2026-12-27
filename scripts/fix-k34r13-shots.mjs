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

const R=(page,ids)=>page.evaluate((ids)=>{const o={};for(const id of ids){const el=document.getElementById(id);
 if(!el){o[id]=null;continue;}const r=el.getBoundingClientRect(),cs=getComputedStyle(el);
 o[id]={x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height),right:Math.round(r.right),
 bottom:Math.round(r.bottom),disp:cs.display,vis:cs.visibility,cls:el.className,text:(el.textContent||'').trim().slice(0,80),
 scrollW:el.scrollWidth,clientW:el.clientWidth};}return o;},ids);
// 移动
{
  const { ctx, page } = await newPage({ viewport:{width:390,height:844}, deviceScaleFactor:2, isMobile:true, hasTouch:true });
  await shot(page,'01-mobile-title');
  await page.tap('#howto-btn'); await sleep(500);
  await page.evaluate(()=>{const d=document.querySelector('.howto-more');if(d)d.open=true;
    document.getElementById('howto-body').scrollTop=9999;});
  await sleep(500); await shot(page,'02-mobile-howto-advanced');
  console.log('howto tail:', await page.evaluate(()=>document.getElementById('howto-body').textContent.replace(/\s+/g,' ').slice(-260)));
  await page.tap('#howto-close-btn'); await sleep(300);
  await page.tap('#codex-btn'); await sleep(600);
  await page.evaluate(()=>[...document.querySelectorAll('.codex-tab')].find(b=>b.textContent==='枢币铺子')?.click());
  await sleep(500); await shot(page,'03-mobile-shop-zero');
  console.log('shop btns:', await page.evaluate(()=>[...document.querySelectorAll('.shop-buy')].slice(0,6)
    .map(b=>`${b.textContent}:${b.className}`)));
  await page.tap('#codex-close-btn'); await sleep(300);
  await page.tap('#start-btn'); await sleep(1500);
  await page.evaluate(()=>window.__gearforge.scene.setPaused(true));
  await shot(page,'04-mobile-prep');
  await page.screenshot({path:join(ROOT,'shots/fix-k34r13-04b-mobile-gate-zoom.png'),clip:{x:40,y:240,width:310,height:260}});
  // 金币条收起后真点按开说明面板
  await sleep(5600);
  console.log('gold chip before tap:', JSON.stringify(await R(page,['gold-canbuy'])));
  const chipBox=await page.evaluate(()=>{const r=document.getElementById('gold-canbuy').getBoundingClientRect();
    return{x:r.x+r.width/2,y:r.y+r.height/2};});
  await page.touchscreen.tap(chipBox.x,chipBox.y); await sleep(600);
  console.log('gold explain on:', await page.evaluate(()=>document.getElementById('gold-explain')?.classList.contains('on')
    +' | '+document.getElementById('gold-explain')?.textContent.replace(/\s+/g,' ').slice(0,160)));
  await shot(page,'05-mobile-gold-explain');
  await page.evaluate(()=>document.getElementById('gold-explain-x')?.click()); await sleep(300);
  // 提示条×真点按不穿透棋盘 + 关后底栏完整露出
  await page.evaluate(()=>window.__gearforge.hud.showHint('新到：甲乙门带锁=还没开，花190/280金开门多赏金',9000));
  await sleep(500); await shot(page,'06-mobile-hint');
  const hintBefore=await R(page,['hint-bar','spend-dock','gate-btns','bottom-bar']);
  console.log('hint before:',JSON.stringify(hintBefore));
  const xBox=await page.evaluate(()=>{const r=document.getElementById('hint-close').getBoundingClientRect();
    return{x:r.x+r.width/2,y:r.y+r.height/2};});
  await page.touchscreen.tap(xBox.x,xBox.y); await sleep(700);
  console.log('after hint x tap:', await page.evaluate(()=>({
    hintOn:document.getElementById('hint-bar').classList.contains('on'),
    buildSheet:document.getElementById('build-sheet').classList.contains('on'),
    towerSheet:document.getElementById('tower-sheet').classList.contains('on')})));
  console.log('bottom after:',JSON.stringify(await R(page,['spend-dock','gate-btns','bottom-bar','next-wave-btn'])));
  await shot(page,'06b-mobile-after-hint-close');
  // 波3布防底栏（带倒计时+提前赏金小字）
  await page.evaluate(()=>{const st=window.__gearforge.state;st.wave=3;st.phase='prep';
    st.prepUnlimited=false;st.prepSecondsLeft=12;window.__gearforge.hud.renderState(st);});
  await sleep(600); await shot(page,'07-mobile-wave3-prep-bottom');
  console.log('wave3 bottom:',JSON.stringify(await R(page,['next-wave-btn','skill-btns','skill-overload-btn','resonance-btn'])));
  // 机缘卡不同图标+右卡一行+徽章
  await page.evaluate(()=>{const st=window.__gearforge.state;st.phase='eventChoice';
    st.pendingEventChoice=['scrapAuction','shortcutCollapse'];
    window.__gearforge.hud.showEventChoice(['scrapAuction','shortcutCollapse']);});
  await sleep(600); await shot(page,'08-mobile-event-cards');
  const badge=await page.evaluate(()=>{const r=document.getElementById('event-title').getBoundingClientRect();
    return{x:Math.max(0,r.x-14),y:Math.max(0,r.y-10),width:r.width+28,height:r.height+20};});
  await page.screenshot({path:join(ROOT,'shots/fix-k34r13-08b-mobile-event-badge-zoom.png'),clip:badge});
  console.log('event cards:', await page.evaluate(()=>[...document.querySelectorAll('.event-card')]
    .map(c=>c.dataset.evId+':'+c.querySelector('.ev-ic').className+'|'+c.textContent.trim().replace(/\s+/g,'/'))));
  await page.evaluate(()=>document.querySelector('.event-card')?.click()); await sleep(400);
  // 工坊顶栏去重复
  await page.evaluate(()=>{const st=window.__gearforge.state;st.phase='prep';st.wave=3;st.gold=132;
    window.__gearforge.hud.renderState(st);document.getElementById('workshop-btn')?.click();});
  await sleep(700); await shot(page,'09-mobile-workshop-top');
  console.log('workshop note:', await page.evaluate(()=>document.getElementById('build-note')?.textContent));
  await page.evaluate(()=>document.getElementById('build-close')?.click()); await sleep(300);
  // 暂歇时教程卡不露遮罩下
  await page.evaluate(()=>{document.getElementById('coach-card').classList.add('on');
    document.getElementById('coach-title').textContent='绝技已备';
    document.getElementById('coach-body').textContent='炉火疾驰：出手快150%，持续10秒';
    document.getElementById('pause-overlay').classList.add('on');});
  await sleep(500); await shot(page,'10-mobile-pause-coach-hidden');
  console.log('coach vis under pause:', await page.evaluate(()=>
    getComputedStyle(document.getElementById('coach-card')).visibility));
  await page.evaluate(()=>{document.getElementById('pause-overlay').classList.remove('on');
    document.getElementById('coach-card').classList.remove('on');});
  // 战斗敌血条收窄
  await page.evaluate(()=>window.__gearforge.scene.setPaused(false));
  const ghostPt=await page.evaluate(()=>{const sc=window.__gearforge.scene;
    return{x:sc.ox+sc.px(9,3),y:sc.oy+sc.py(9,3)};});
  await page.touchscreen.tap(ghostPt.x,ghostPt.y); await sleep(600);
  await page.evaluate(()=>document.querySelector('#build-cards .build-card[data-kind="mortar"]')?.click());
  await sleep(500);
  await page.evaluate(()=>{const st=window.__gearforge.state;st.wave=1;st.phase='prep';
    window.__gearforge.hud.renderState(st);});
  await page.tap('#next-wave-btn'); await sleep(6500);
  await shot(page,'11-mobile-combat-hpbar');
  await ctx.close();
}
// 桌面
{
  const { ctx, page } = await newPage({ viewport:{width:1280,height:800} });
  await shot(page,'12-desktop-title');
  await page.click('#start-btn'); await sleep(1500);
  await page.evaluate(()=>window.__gearforge.scene.setPaused(true));
  await shot(page,'13-desktop-prep');
  await page.screenshot({path:join(ROOT,'shots/fix-k34r13-13b-desktop-gate-zoom.png'),clip:{x:380,y:120,width:520,height:340}});
  await page.evaluate(()=>{const st=window.__gearforge.state;st.wave=3;st.phase='prep';
    st.prepUnlimited=false;st.prepSecondsLeft=12;window.__gearforge.hud.renderState(st);});
  await sleep(500); await shot(page,'14-desktop-wave3-bottom');
  console.log('desktop wave3:',JSON.stringify(await R(page,['next-wave-btn','skill-btns'])));
  await page.evaluate(()=>{const st=window.__gearforge.state;st.phase='eventChoice';
    st.pendingEventChoice=['apprentice','heartgearResonance'];
    window.__gearforge.hud.showEventChoice(['apprentice','heartgearResonance']);});
  await sleep(600); await shot(page,'15-desktop-event-cards');
  await page.evaluate(()=>document.querySelector('.event-card')?.click()); await sleep(300);
  await ctx.close();
}
console.log('pageerrors:',errors.length,errors.join(' | '));
await browser.close(); srv.close();
