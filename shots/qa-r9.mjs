import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { homedir } from 'node:os';
const require = createRequire(join(homedir(), 'workspace/tmp-geoseen-share/package.json'));
const { chromium } = require('playwright');
const ROOT = join(homedir(), 'workspace/research/ai-game-factory/gearforge-defense');
const MIME = { '.html':'text/html','.js':'text/javascript','.png':'image/png','.woff2':'font/woff2','.json':'application/json','.css':'text/css' };
const srv = createServer((req,rsp)=>{ let p=decodeURIComponent(new URL(req.url,'http://x').pathname); if(p==='/')p='/index.html';
  const f=normalize(join(ROOT,'dist',p)); if(!existsSync(f)){rsp.writeHead(404);rsp.end();return;}
  rsp.writeHead(200,{'content-type':MIME[extname(f)]||'application/octet-stream'}); rsp.end(readFileSync(f)); });
await new Promise(r=>srv.listen(0,'127.0.0.1',r));
const URL_=`http://127.0.0.1:${srv.address().port}/`;
const exeDir=readdirSync(join(homedir(),'.cache/ms-playwright')).filter(d=>/^chromium-\d+$/.test(d)).sort().reverse()[0];
const errors=[]; const log=(...a)=>console.log(...a);
const browser=await chromium.launch({args:['--no-sandbox'],executablePath:join(homedir(),'.cache/ms-playwright',exeDir,'chrome-linux64/chrome')});
const page=await (await browser.newContext({viewport:{width:1280,height:720}})).newPage();
page.on('console',m=>{if(m.type()==='error'&&!m.text().includes('ERR_TUNNEL'))errors.push(m.text());});
page.on('pageerror',e=>errors.push(String(e)));
const cellXY=(c,r)=>page.evaluate(([c,r])=>{const L=window.__gearforge.scene.layoutInfo;
  const dc=L.portrait?r:c,dr=L.portrait?c:r;return{x:L.ox+(dc+.5)*L.cell,y:L.oy+(dr+.5)*L.cell};},[c,r]);
const state=()=>page.evaluate(()=>{const s=window.__gearforge?.state; if(!s)return null;
  return{phase:s.phase,wave:s.wave,gold:Math.floor(s.gold),core:s.coreHp,
  towers:s.towers.map(t=>({kind:t.kind,col:t.col,row:t.row,level:t.level,oc:t.overcharge})),
  enemies:s.enemies.length,kills:s.stats.kills,
  resLeft:+s.resonanceLeft.toFixed(1),resPend:s.resonancePending,
  resStats:{trig:s.stats.resonanceTriggers,eng:+s.stats.resonanceEngagedSeconds.toFixed(1),idle:+s.stats.resonanceIdleBurnSeconds.toFixed(1),prepBurn:+s.stats.resonancePrepBurnSeconds.toFixed(1)},
  cd:s.skillCooldowns,stats:s.stats};});
const shot=n=>page.screenshot({path:join(ROOT,'shots',`qa-r9-${n}.png`)});
const t0=Date.now();
await page.goto(URL_,{waitUntil:'domcontentloaded'});
await page.waitForFunction(()=>window.__gearforge?.scene?.isLoaded,null,{timeout:30000});
log('loaded',(Date.now()-t0)/1000,'s'); await page.waitForTimeout(600); await shot('00-title');
await page.click('#start-btn'); await page.waitForSelector('#hud.on'); await page.waitForTimeout(600);
log('prep',JSON.stringify(await state()));
async function build(kind,col,row){const p=await cellXY(col,row);await page.mouse.click(p.x,p.y);
  if(!await page.waitForSelector('#build-sheet.on',{timeout:1500}).catch(()=>null))return false;
  await page.waitForTimeout(250);const card=page.locator(`.build-card[data-kind="${kind}"]`);
  if(!await card.count()){log('no card',kind);await page.click('#build-close').catch(()=>{});return false;}
  const cls=await card.getAttribute('class')||'';
  if(cls.includes('cant')||cls.includes('locked')){await page.click('#build-close').catch(()=>{});return false;}
  await card.click();await page.waitForTimeout(300);return true;}
async function towerBtn(col,row){const p=await cellXY(col,row);await page.mouse.click(p.x,p.y);
  await page.waitForTimeout(350);const btns=page.locator('#tower-sheet button, .tower-actions button');
  const n=await btns.count(); const texts=[];for(let i=0;i<n;i++)texts.push(await btns.nth(i).innerText().catch(()=>'?'));
  let idx=texts.findIndex(t=>/升级|专精|分支|进化|形态/.test(t)&&!/出售/.test(t));
  if(idx<0)idx=texts.findIndex(t=>/过载/.test(t));
  log('tower panel',col,row,'pick',idx,JSON.stringify(texts));
  let ok=false;
  if(idx>=0&&!await btns.nth(idx).isDisabled().catch(()=>true)){await btns.nth(idx).click();await page.waitForTimeout(350);ok=true;}
  // spec choice overlay if appeared
  const spec=page.locator('.spec-card, .event-card, #spec-overlay button');
  if(await spec.count()){await spec.first().click().catch(()=>{});await page.waitForTimeout(350);log('spec picked');}
  await page.click('#tower-close').catch(()=>{});await page.waitForTimeout(200);return ok;}
await build('mortar',9,3); await build('rivet',4,6);
log('opening',JSON.stringify((await state()).towers),'gold',(await state()).gold);
await page.click('#next-wave-btn'); const tWave=Date.now(); let firstKill=null,shot60=false;
const waveLog={}; let lastWave=0;
const plan=[['cryo',5,3],['rivet',11,6],['tesla',8,5],['mortar',6,6],['cryo',8,6],['tesla',5,5]];
let planIdx=0,shotMid=false,shotRes=false,shotWs=false,shotBoss=false,shotLate=false,gateA=false,gateB=false,spentOC=0,skillsUsed=0;
const tEnd=Date.now()+14*60*1000;
while(Date.now()<tEnd){
  const st=await state(); if(!st){await page.waitForTimeout(400);continue;}
  if(st.wave!==lastWave){lastWave=st.wave;waveLog[st.wave]={core:st.core,gold:st.gold,kills:st.kills,towers:st.towers.length};
    log('wave',st.wave,st.phase,'core',st.core,'gold',st.gold,'towers',st.towers.length,'kills',st.kills);}
  if(firstKill===null&&st.kills>=1){firstKill=((Date.now()-t0)/1000).toFixed(1);log('FIRST KILL',firstKill,'s');}
  if(!shot60&&Date.now()-tWave>55000){shot60=true;await shot('01-first60');log('first60',JSON.stringify(st));
    await page.click('#speed-btn').catch(()=>{});await page.click('#speed-btn').catch(()=>{});
    log('speed',await page.innerText('#speed-btn').catch(()=>'?'));}
  if(await page.locator('#event-overlay.on').count()){await page.waitForTimeout(400);
    await page.locator('#event-cards button').first().click().catch(()=>{});await page.waitForTimeout(350);continue;}
  if(await page.locator('#revive-overlay.on').count()){await shot('07-revive');log('REVIVE wave',st.wave);
    await page.click('#revive-decline-btn').catch(()=>{});await page.waitForTimeout(600);continue;}
  if(st.phase==='won'||st.phase==='lost'){log('ENDED',st.phase,'wave',st.wave);await page.waitForTimeout(1200);await shot('08-end');break;}
  if(!gateA&&st.phase==='prep'&&st.gold>=250&&st.wave>=6){await page.click('#gate-a-btn').catch(()=>{});gateA=true;await page.waitForTimeout(250);continue;}
  if(!gateB&&st.phase==='prep'&&st.gold>=400&&st.wave>=9){await page.click('#gate-b-btn').catch(()=>{});gateB=true;await page.waitForTimeout(250);continue;}
  if(st.phase==='combat'){
    if(st.resLeft>0&&st.enemies>=3&&!shotRes){shotRes=true;await shot('03-resonance');log('resonance shot wave',st.wave,'left',st.resLeft,'enemies',st.enemies,JSON.stringify(st.resStats));}
    if(st.wave>=5&&st.enemies>=10&&!shotMid){shotMid=true;await shot('02-mid');log('mid wave',st.wave,'enemies',st.enemies,'core',st.core);}
    if((st.wave===10||st.wave===20)&&st.enemies>=1&&!shotBoss){shotBoss=true;await page.waitForTimeout(1500);await shot('05-boss');log('boss wave',st.wave,'enemies',st.enemies,'core',st.core);}
    if(st.wave>=16&&st.enemies>=15&&!shotLate){shotLate=true;await shot('06-late');log('late wave',st.wave,'enemies',st.enemies,'core',st.core,'gold',st.gold);}
    if(st.enemies>=12&&st.cd.overload<=0){await page.click('#skill-overload-btn').catch(()=>{});skillsUsed++;await page.waitForTimeout(300);continue;}
    if(st.enemies>=18&&st.cd.arcStrike<=0){await page.click('#skill-arc-btn').catch(()=>{});await page.waitForTimeout(300);
      const p=await cellXY(7,4);await page.mouse.click(p.x,p.y);skillsUsed++;await page.waitForTimeout(300);continue;}
    await page.waitForTimeout(300);continue;
  }
  if(st.phase==='prep'){
    if(st.wave>=6&&!shotWs){shotWs=true;const before=st.gold;
      await page.click('#workshop-btn');await page.waitForTimeout(600);await shot('04-workshop');
      const geo=await page.evaluate(()=>{const r=id=>{const e=document.getElementById(id);if(!e)return null;const b=e.getBoundingClientRect();return{l:b.left,t:b.top,r:b.right,b:b.bottom};};
        const ov=(a,b)=>a&&b&&a.l<b.r&&b.l<a.r&&a.t<b.b&&b.t<a.b;
        return{ovOc:ov(r('build-sheet'),r('global-oc-btn')),sheet:r('build-sheet'),oc:r('global-oc-btn')};});
      log('workshop wave',st.wave,'gold',before,'geo',JSON.stringify(geo));
      await page.click('#global-oc-btn').catch(()=>{});await page.waitForTimeout(450);
      const after=(await state()).gold;spentOC+=Math.max(0,before-after);
      log('OC with workshop open gold',before,'->',after);
      await page.click('#build-close').catch(()=>{});await page.waitForTimeout(300);continue;}
    if(planIdx<plan.length){const[kind,c,r]=plan[planIdx];
      if(st.towers.some(t=>t.col===c&&t.row===r)){planIdx++;continue;}
      if(await build(kind,c,r)){planIdx++;continue;}
      if(st.gold<60){await page.click('#next-wave-btn').catch(()=>{});await page.waitForTimeout(350);continue;}
      planIdx++;continue;}
    if(st.gold>=260){const b=st.gold;await page.click('#global-oc-btn').catch(()=>{});await page.waitForTimeout(350);
      const a=(await state()).gold;spentOC+=Math.max(0,b-a);log('global OC spam',b,'->',a);if(a<b)continue;}
    const up=st.towers.filter(t=>t.level<6).sort((a,b)=>(b.kind==='mortar'||b.kind==='tesla'?1:0)-(a.kind==='mortar'||a.kind==='tesla'?1:0)||a.level-b.level)[0];
    if(st.gold>=70&&up){if(await towerBtn(up.col,up.row))continue;}
    if(st.gold>=140){const b=st.gold;await page.click('#global-oc-btn').catch(()=>{});await page.waitForTimeout(400);
      const a=(await state()).gold;spentOC+=Math.max(0,b-a);log('global OC',b,'->',a);
      if(a>=b){await page.click('#next-wave-btn').catch(()=>{});await page.waitForTimeout(350);}continue;}
    await page.click('#next-wave-btn').catch(()=>{});await page.waitForTimeout(350);continue;
  }
  await page.waitForTimeout(300);
}
log('FINAL',JSON.stringify(await state()));log('waveLog',JSON.stringify(waveLog));
log('skills',skillsUsed,'spentOC',spentOC,'errors',errors.length,errors.slice(0,5));
await browser.close();srv.close();
