import { createRequire } from 'node:module';
const require = createRequire('/home/hatch/workspace/tmp-geoseen-share/package.json');
const { chromium } = require('playwright');
const URL = 'http://127.0.0.1:8947/';
const SHOT = 'shots/qa-replay/';
const log = (...a) => console.log(new Date().toISOString().slice(11,19), ...a);
const browser = await chromium.launch({ args:['--no-sandbox'], executablePath:'/home/hatch/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome' });
const errors = [];
function watch(page, tag){ page.on('console', m=>{ if(m.type()==='error') errors.push(tag+': '+m.text().slice(0,160)); });
  page.on('pageerror', e=>errors.push(tag+': PAGEERROR '+String(e).slice(0,160))); }
const state = page => page.evaluate(()=>{ const s=window.__gearforge?.state; if(!s) return null;
  return { phase:s.phase, wave:s.wave, gold:Math.floor(s.gold), coreHp:s.coreHp, prep:s.prepSecondsLeft,
    towers:s.towers.map(t=>({id:t.id,kind:t.kind,col:t.col,row:t.row,level:t.level,spec:t.spec,oc:t.overcharge??0})),
    enemies:s.enemies.length, kinds:[...new Set(s.enemies.map(e=>e.kind))],
    boss:s.enemies.filter(e=>e.kind==='juggernaut'||e.kind==='rustKing').map(e=>({k:e.kind,hp:Math.round(e.hp),max:Math.round(e.hpMax)})),
    gates:s.gates, cd:s.skillCooldowns, stats:s.stats }; });
const cellXY = (page,col,row)=>page.evaluate(([c,r])=>{ const L=window.__gearforge.scene.layoutInfo;
  const dc=L.portrait?r:c, dr=L.portrait?c:r;
  return { x:L.ox+(dc+0.5)*L.cell, y:L.oy+(dr+0.5)*L.cell, cell:L.cell, portrait:L.portrait }; },[col,row]);

// ---------- cold load x2 + zh default title ----------
for(let i=0;i<2;i++){ const ctx=await browser.newContext({viewport:{width:1280,height:720}});
  const pg=await ctx.newPage(); watch(pg,'cold'+i); const t0=Date.now();
  await pg.goto(URL,{waitUntil:'domcontentloaded'});
  await pg.waitForFunction(()=>window.__gearforge?.scene?.isLoaded,null,{timeout:30000});
  log(`cold load ${i+1}: ${((Date.now()-t0)/1000).toFixed(2)}s`);
  if(i===0){ await pg.waitForTimeout(900); await pg.screenshot({path:SHOT+'01-title-zh.png'});
    log('ZH title start-btn=', await pg.innerText('#start-btn'), '| lang-btn=', await pg.innerText('#lang-btn').catch(()=>'(none)')); }
  await ctx.close(); }

// ---------- desktop full run (zh) ----------
const ctx=await browser.newContext({viewport:{width:1280,height:720}});
const page=await ctx.newPage(); watch(page,'desktop');
await page.goto(URL,{waitUntil:'domcontentloaded'});
await page.waitForFunction(()=>window.__gearforge?.scene?.isLoaded,null,{timeout:30000});
await page.waitForTimeout(600);
const tRun=Date.now();
await page.click('#start-btn');
await page.waitForSelector('#hud.on'); await page.waitForTimeout(500);
log('layout', JSON.stringify(await page.evaluate(()=>window.__gearforge.scene.layoutInfo)));
log('start state', JSON.stringify(await state(page)));
await page.screenshot({path:SHOT+'02-prep-zh.png'});
// speed up x2 clicks, record labels
for(let i=0;i<2;i++){ await page.click('#speed-btn'); await page.waitForTimeout(200);
  log('speed-btn now:', await page.innerText('#speed-btn')); }

// build plan: [action, kind/col/row or towerCol,towerRow, costEst, specIdx]
const plan=[
 ['build','rivet',5,2],['build','mortar',9,2],['build','cryo',5,3],['build','rivet',4,6],
 ['up',9,2],['up',5,2],['build','mortar',6,6],['up',5,3],['up',9,2],['build','cryo',8,6],
 ['up',4,6],['spec',9,2,'A'],['up',5,2],['spec',5,3,'B'],['build','rivet',11,6],
 ['up',6,6],['up',4,6],['spec',5,2,'B'],['up',6,6],['up',8,6],['spec',6,6,'A'],
 ['build','mortar',5,5],['up',11,6],['up',8,6],['spec',8,6,'A'],['up',11,6],
 ['spec',4,6,'A'],['up',5,5],['up',5,5],['spec',5,5,'B'],['oc',9,2],['oc',6,6],
];
let planIdx=0, lastWave=0, reviveUsed=false, gateA=false, gateB=false, shotsDone=new Set();
async function tryPlan(st){
  if(planIdx>=plan.length) return false;
  const [act,a,b,c]=plan[planIdx];
  if(act==='build'){
    const p=await cellXY(page,b,c); await page.mouse.click(p.x,p.y);
    const opened=await page.waitForSelector('#build-sheet.on',{timeout:1200}).catch(()=>null);
    if(!opened){ log('build sheet did not open at',b,c,'phase',st.phase); return false; }
    if(!shotsDone.has('build')){ shotsDone.add('build'); await page.waitForTimeout(300);
      await page.screenshot({path:SHOT+'03-build-sheet.png'});
      log('build cards:', await page.evaluate(()=>[...document.querySelectorAll('.build-card')].map(x=>{
        const r=x.getBoundingClientRect(); return x.dataset.kind+':'+(r.left>=0&&r.right<=innerWidth?'vis':'CUT');}).join(' '))); }
    const card=page.locator(`.build-card[data-kind="${a}"]`);
    const cls=await card.getAttribute('class');
    if(cls.includes('cant')||cls.includes('locked')){ await page.click('#build-close').catch(()=>{}); return false; }
    await card.click(); await page.waitForTimeout(250);
    const st2=await state(page);
    if(st2.towers.some(t=>t.col===b&&t.row===c)){ log(`built ${a} @${b},${c} gold=${st2.gold} wave=${st2.wave}`); planIdx++; return true; }
    log('build failed',a,b,c); await page.click('#build-close').catch(()=>{}); return false;
  }
  // tower actions
  const tw=st.towers.find(t=>t.col===a&&t.row===b);
  if(!tw){ log('plan tower missing',act,a,b); planIdx++; return true; }
  const p=await cellXY(page,a,b); await page.mouse.click(p.x,p.y);
  const opened=await page.waitForSelector('#tower-sheet.on',{timeout:1200}).catch(()=>null);
  if(!opened){ log('tower sheet did not open',a,b); return false; }
  await page.waitForTimeout(200);
  const btns=page.locator('#tower-actions .act-btn');
  const n=await btns.count(); let idx=-1;
  if(act==='up') idx=0;
  else if(act==='spec') idx=(c==='A'?0:1);
  else if(act==='oc'){ // overcharge button is second-last
    idx=n-2; }
  if(idx<0||idx>=n){ await page.click('#tower-close').catch(()=>{}); return false; }
  const dis=await btns.nth(idx).isDisabled();
  const label=(await btns.nth(idx).innerText()).replace(/\n/g,' ');
  if(dis){ await page.click('#tower-close').catch(()=>{}); return false; }
  if(act==='spec'&&!shotsDone.has('spec')){ shotsDone.add('spec'); await page.screenshot({path:SHOT+'07-spec-choice.png'}); }
  await btns.nth(idx).click(); await page.waitForTimeout(250);
  log(`${act} @${a},${b} [${label}] wave=${st.wave}`);
  await page.click('#tower-close').catch(()=>{});
  planIdx++; return true;
}

const deadline=Date.now()+9*60*1000;
let final=null;
while(Date.now()<deadline){
  const st=await state(page);
  if(!st){ await page.waitForTimeout(500); continue; }
  if(st.wave!==lastWave && (st.phase==='prep'||st.phase==='combat')){
    log(`-- wave ${st.wave} ${st.phase} gold=${st.gold} core=${st.coreHp} towers=${st.towers.length} [${st.towers.map(t=>t.kind+t.level+(t.spec||'')).join(',')}] stats=${JSON.stringify(st.stats)}`);
    lastWave=st.wave;
  }
  // overlays first
  if(await page.locator('#event-overlay.on').count()){
    const txt=await page.innerText('#event-cards'); log('EVENT:',txt.replace(/\n+/g,' | ').slice(0,300));
    await page.screenshot({path:SHOT+`event-w${st.wave}.png`});
    await page.locator('#event-cards button').first().click(); await page.waitForTimeout(400); continue;
  }
  if(await page.locator('#revive-overlay.on').count()){
    log('REVIVE offered wave',st.wave, await page.innerText('#revive-body'));
    await page.screenshot({path:SHOT+'10-revive.png'});
    await page.click('#revive-btn'); reviveUsed=true; await page.waitForTimeout(800);
    log('after revive', JSON.stringify(await state(page))); continue;
  }
  if(await page.locator('#settlement-overlay.on').count()){
    final=st; log('SETTLEMENT phase',st.phase,'wave',st.wave,'core',st.coreHp,'stats',JSON.stringify(st.stats));
    log('settlement text:', (await page.innerText('#settlement-overlay')).replace(/\n+/g,' | ').slice(0,600));
    await page.waitForTimeout(1600); await page.screenshot({path:SHOT+'11-settlement.png'});
    break;
  }
  if(st.phase==='won'||st.phase==='lost'){ await page.waitForTimeout(1500); continue; }
  // gates: open A after boss wave starts (w>=11), B w>=15
  if(!gateA && st.wave>=11){ await page.click('#gate-a-btn').catch(()=>{}); gateA=true;
    await page.waitForTimeout(300); log('opened gate A, gates=',JSON.stringify((await state(page)).gates)); continue; }
  if(!gateB && st.wave>=15){ await page.click('#gate-b-btn').catch(()=>{}); gateB=true;
    await page.waitForTimeout(300); log('opened gate B, gates=',JSON.stringify((await state(page)).gates)); continue; }
  // overload skill when boss on field or swarm
  if(st.phase==='combat' && st.cd && st.cd.overload<=0 && (st.boss.length||st.enemies>=10)){
    await page.click('#skill-overload-btn').catch(()=>{});
    log(`OVERLOAD fired wave=${st.wave} enemies=${st.enemies} boss=${JSON.stringify(st.boss)}`);
    await page.waitForTimeout(400);
    if(st.boss.length) await page.screenshot({path:SHOT+'09-boss-overload.png'});
    continue;
  }
  if(st.boss.length && !shotsDone.has('boss'+st.wave)){ shotsDone.add('boss'+st.wave);
    await page.screenshot({path:SHOT+`boss-w${st.wave}.png`}); log('boss on field',JSON.stringify(st.boss)); }
  if(st.phase==='combat' && st.wave===3 && st.enemies>=5 && !shotsDone.has('w3')){
    shotsDone.add('w3'); await page.screenshot({path:SHOT+'04-combat-w3.png'}); }
  if(st.phase==='combat' && st.wave===8 && st.enemies>=6 && !shotsDone.has('w8')){
    shotsDone.add('w8'); await page.screenshot({path:SHOT+'05-combat-w8.png'}); }
  if(st.phase==='combat' && st.wave===14 && st.enemies>=12 && !shotsDone.has('w14')){
    shotsDone.add('w14'); await page.screenshot({path:SHOT+'08-swarm-w14.png'}); }
  // spend money
  const acted=await tryPlan(st).catch(e=>{ log('tryPlan err',String(e).slice(0,120)); return false; });
  if(acted) continue;
  // call wave early in prep
  if(st.phase==='prep'){
    const btn=page.locator('#next-wave-btn');
    if(await btn.isVisible().catch(()=>false)){ await btn.click().catch(()=>{}); await page.waitForTimeout(400); continue; }
  }
  await page.waitForTimeout(600);
}
log('run wall time min', ((Date.now()-tRun)/60000).toFixed(1), 'planIdx', planIdx, '/', plan.length, 'reviveUsed', reviveUsed);
if(final){ // voluntary restart check
  const rb=page.locator('#restart-btn');
  log('restart visible', await rb.isVisible().catch(()=>false), await rb.innerText().catch(()=>''));
  await rb.click().catch(()=>{}); await page.waitForTimeout(1200);
  log('after restart click state', JSON.stringify(await state(page)));
  await page.screenshot({path:SHOT+'12-restart.png'});
}
await ctx.close();

// ---------- mobile 390x844 touch, few waves ----------
const mctx=await browser.newContext({viewport:{width:390,height:844}, hasTouch:true, isMobile:true,
  userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'});
const mp=await mctx.newPage(); watch(mp,'mobile');
const mt0=Date.now();
await mp.goto(URL,{waitUntil:'domcontentloaded'});
await mp.waitForFunction(()=>window.__gearforge?.scene?.isLoaded,null,{timeout:30000});
log('mobile cold load', ((Date.now()-mt0)/1000).toFixed(2)+'s');
await mp.waitForTimeout(800); await mp.screenshot({path:SHOT+'13-mobile-title.png'});
log('mobile title start=', await mp.innerText('#start-btn'));
await mp.tap('#start-btn'); await mp.waitForSelector('#hud.on'); await mp.waitForTimeout(600);
log('mobile layout', JSON.stringify(await mp.evaluate(()=>window.__gearforge.scene.layoutInfo)));
await mp.screenshot({path:SHOT+'14-mobile-prep.png'});
async function mBuild(kind,col,row){
  const p=await cellXY(mp,col,row); log('tap cell',col,row,'->',Math.round(p.x),Math.round(p.y),'cellPx',p.cell);
  await mp.touchscreen.tap(p.x,p.y);
  const opened=await mp.waitForSelector('#build-sheet.on',{timeout:2000}).catch(()=>null);
  if(!opened){ log('mobile build sheet FAIL',col,row); return false; }
  await mp.waitForTimeout(350);
  log('mobile build cards:', await mp.evaluate(()=>[...document.querySelectorAll('.build-card')].map(x=>{
    const r=x.getBoundingClientRect(); return x.dataset.kind+':'+Math.round(r.left)+'-'+Math.round(r.right)+(r.left>=0&&r.right<=innerWidth?'':' CUT');}).join(' ')));
  await mp.screenshot({path:SHOT+'15-mobile-build.png'});
  await mp.tap(`.build-card[data-kind="${kind}"]`); await mp.waitForTimeout(400);
  const st=await state(mp); log('mobile after build',kind,JSON.stringify(st.towers),'gold',st.gold);
  return st.towers.some(t=>t.col===col&&t.row===row);
}
await mBuild('rivet',5,2); await mBuild('mortar',9,2);
await mp.tap('#speed-btn'); await mp.waitForTimeout(200); await mp.tap('#speed-btn');
log('mobile speed', await mp.innerText('#speed-btn'));
let mLast=0; const mDeadline=Date.now()+150000;
while(Date.now()<mDeadline){
  const st=await state(mp); if(!st){ await mp.waitForTimeout(500); continue; }
  if(st.wave!==mLast){ log(`mobile wave ${st.wave} ${st.phase} gold=${st.gold} core=${st.coreHp} towers=${st.towers.length}`); mLast=st.wave; }
  if(st.phase==='combat'&&st.wave===2&&st.enemies>=4){ await mp.screenshot({path:SHOT+'16-mobile-combat.png'}); }
  if(st.wave>=4&&st.phase==='prep') break;
  if(st.phase==='prep'){ const b=mp.locator('#next-wave-btn');
    if(await b.isVisible().catch(()=>false)){ await b.tap().catch(()=>{}); await mp.waitForTimeout(400); continue; } }
  await mp.waitForTimeout(700);
}
log('mobile final', JSON.stringify(await state(mp)));
await mctx.close();

// ---------- EN ?lang=en ----------
const ectx=await browser.newContext({viewport:{width:1280,height:720}});
const ep=await ectx.newPage(); watch(ep,'en');
await ep.goto(URL+'?lang=en',{waitUntil:'domcontentloaded'});
await ep.waitForFunction(()=>window.__gearforge?.scene?.isLoaded,null,{timeout:30000});
await ep.waitForTimeout(800); await ep.screenshot({path:SHOT+'17-title-en.png'});
log('EN start-btn=', await ep.innerText('#start-btn'), '| howto=', await ep.innerText('#howto-btn').catch(()=>''));
await ep.click('#start-btn'); await ep.waitForSelector('#hud.on'); await ep.waitForTimeout(500);
const p=await cellXY(ep,5,2); await ep.mouse.click(p.x,p.y);
await ep.waitForSelector('#build-sheet.on',{timeout:3000}).catch(()=>null);
await ep.waitForTimeout(400); await ep.screenshot({path:SHOT+'18-build-en.png'});
log('EN build sheet:', (await ep.innerText('#build-sheet')).replace(/\n+/g,' | ').slice(0,400));
log('EN next-wave btn:', await ep.innerText('#next-wave-btn'));
await ectx.close();

log('ERRORS:', errors.length? JSON.stringify(errors,null,1):'none');
await browser.close();
