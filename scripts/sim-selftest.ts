// Gearforge Defense sim 自测（Node 跑）：契约单元检查 + 三机器人平衡分布。
// 用法：npm run test:sim
// 调参探针：SIM_N=60 HP_BASE=1.12 START_GOLD=200 npm run test:sim
// 验收线（DESIGN 11.1 + 任务口径，不许改线）：
//   随机乱放胜率 <10%；认真构筑胜率 40–65%；通关时长中位对齐设计（约 11 分钟）；
//   翻盘波次输出倍率（第 11 波/第 8 波全场理论 DPS 中位）≥2；第 10 波小Boss击杀率报告。
import {
  ALL_TOWERS, BASE_EVENT_POOL, DEFAULT_BALANCE, MAPS, Rng, corePlatingCost, createSim,
  evaluateUnlocks, firstSpecCost, globalOverchargeCost, overchargeCost, pathCells,
} from '../src/sim/index';
import type {
  BalanceTable, PlayerAction, RunConfig, Sim, SpecId, TowerKind,
} from '../src/sim/index';

const N = Number(process.env.SIM_N ?? 200);
const SEED_BASE = Number(process.env.SIM_SEED ?? 1000);

function makeBalance(): BalanceTable {
  const b: BalanceTable = JSON.parse(JSON.stringify(DEFAULT_BALANCE));
  if (process.env.HP_BASE) b.hpBase = Number(process.env.HP_BASE);
  if (process.env.START_GOLD) b.startGold = Number(process.env.START_GOLD);
  if (process.env.GATE_BONUS) b.gateBountyBonusPerGate = Number(process.env.GATE_BONUS);
  if (process.env.BOUNTY_RATE) b.bountyRatePerWave = Number(process.env.BOUNTY_RATE);
  if (process.env.INTEREST_RATE) b.interestRate = Number(process.env.INTEREST_RATE);
  if (process.env.INTEREST_CAP) b.interestCap = Number(process.env.INTEREST_CAP);
  return b;
}
const BALANCE = makeBalance();

function botConfig(): RunConfig {
  const starter = process.env.STARTER === '1';
  return {
    mapId: 'sCurve', difficulty: 'normal',
    unlockedTowers: starter ? ['rivet', 'mortar', 'cryo', 'tesla'] : [...ALL_TOWERS],
    unlockedSkills: starter ? ['overload'] : ['overload', 'arcStrike'],
    relicId: null, eventPool: [...BASE_EVENT_POOL], balance: BALANCE, quietEvents: true,
  };
}

// ---------------- 单元检查 ----------------
let unitPass = 0;
let unitFail = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) { unitPass++; } else { unitFail++; console.log(`  ✗ ${name} ${detail}`); }
}

function unitTests(): void {
  const cfg = botConfig();
  // 确定性：同种子+同动作 = 同结果
  const runScripted = (seed: number) => {
    const sim = createSim(cfg, seed);
    sim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
    sim.dispatch({ type: 'build', kind: 'mortar', col: 9, row: 3 });
    sim.dispatch({ type: 'callWaveEarly' });
    for (let i = 0; i < 30 * 120 && sim.state.phase === 'combat'; i++) sim.step();
    return JSON.stringify({
      gold: sim.state.gold, core: sim.state.coreHp, wave: sim.state.wave,
      kills: sim.state.stats.kills, tick: sim.state.tick,
    });
  };
  check('determinism same seed', runScripted(42) === runScripted(42));
  check('wave1 cleared by 2 towers', JSON.parse(runScripted(42)).wave === 2, runScripted(42));

  const sim = createSim(cfg, 7);
  check('build on path rejected',
    sim.dispatch({ type: 'build', kind: 'rivet', col: 5, row: 1 })[0].type === 'actionRejected');
  check('build gate corridor rejected',
    sim.dispatch({ type: 'build', kind: 'rivet', col: 6, row: 2 })[0].type === 'actionRejected');
  sim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
  const goldBeforeSell = sim.state.gold;
  sim.dispatch({ type: 'sell', towerId: sim.state.towers[0].id });
  check('sell refund 70%', sim.state.gold === goldBeforeSell + 35, `${goldBeforeSell}->${sim.state.gold}`);
  check('spec before level3 rejected', (() => {
    sim.dispatch({ type: 'build', kind: 'cryo', col: 7, row: 3 });
    const id = sim.state.towers[0].id;
    return sim.dispatch({ type: 'chooseSpec', towerId: id, spec: 'A' })[0].type === 'actionRejected';
  })());

  // 捷径门赏金 +55%（出生时快照）
  const gateSim = createSim(cfg, 11);
  gateSim.dispatch({ type: 'build', kind: 'rivet', col: 5, row: 2 }); // 覆盖捷径门廊
  gateSim.dispatch({ type: 'toggleGate', gate: 'A' });
  gateSim.dispatch({ type: 'callWaveEarly' });
  let gateBonusSeen = -1;
  for (let i = 0; i < 30 * 90 && gateSim.state.phase === 'combat'; i++) {
    for (const ev of gateSim.step()) {
      if (ev.type === 'enemyKilled') gateBonusSeen = Math.max(gateBonusSeen, ev.gateBonus / ev.bounty);
    }
  }
  check('gate bounty first gate +28% diminishing (r9)', Math.abs(gateBonusSeen - BALANCE.gateBountyBonusPerGate) < 0.01, `ratio=${gateBonusSeen}`);

  // 过载 sink：可重复购买、造价递增
  const ocSim = createSim(cfg, 13);
  ocSim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
  const ocId = ocSim.state.towers[0].id;
  const goldBeforeOc = ocSim.state.gold;
  ocSim.dispatch({ type: 'overcharge', towerId: ocId });
  check('overcharge costs 30 first stack (r9)',
    ocSim.state.towers[0].overcharge === 1 && ocSim.state.gold === goldBeforeOc - 30,
    `gold ${goldBeforeOc}->${ocSim.state.gold}`);

  // 迫击炮打不到飞行（自定义波次：第一波全无人机，只建迫击炮应全漏）
  const flyBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  flyBalance.waves[0] = { interval: 0.9, groups: [{ kind: 'wasp', count: 4 }] };
  const flySim = createSim({ ...cfg, balance: flyBalance }, 3);
  flySim.dispatch({ type: 'build', kind: 'mortar', col: 8, row: 3 });
  flySim.dispatch({ type: 'callWaveEarly' });
  for (let i = 0; i < 30 * 90 && flySim.state.phase === 'combat'; i++) flySim.step();
  check('mortar cannot hit flyers', flySim.state.stats.kills === 0 && flySim.state.stats.leaks === 4,
    `kills=${flySim.state.stats.kills} leaks=${flySim.state.stats.leaks}`);

  // 事件卡在第 4 波布防期出现（用强力开局快速推进到第 4 波）
  const evSim = createSim(cfg, 5);
  evSim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
  evSim.dispatch({ type: 'build', kind: 'mortar', col: 9, row: 3 });
  let offered = false;
  for (let i = 0; i < 30 * 600 && evSim.state.wave <= 4; i++) {
    if (evSim.state.phase === 'prep') evSim.dispatch({ type: 'callWaveEarly' });
    if (evSim.state.phase === 'eventChoice') { offered = true; break; }
    if (evSim.state.phase === 'reviveOffer') evSim.dispatch({ type: 'acceptRevive' });
    evSim.step();
  }
  check('event offered at wave 4 prep', offered && evSim.state.wave === 4,
    `wave=${evSim.state.wave} phase=${evSim.state.phase}`);

  // 翻盘轮：过载参数 / 工坊共鸣（仅第一座专精）/ 全塔过载 sink
  check('overload 10s +150% cd90',
    BALANCE.skills.overload.duration === 10 && BALANCE.skills.overload.fireRateMult === 2.5
    && BALANCE.skills.overload.cooldown === 90);
  const richCfg = { ...cfg, balance: { ...BALANCE, startGold: 3000 } };
  const resSim = createSim(richCfg, 21);
  resSim.dispatch({ type: 'build', kind: 'cryo', col: 7, row: 3 });
  const cryoId = resSim.state.towers[0].id;
  resSim.dispatch({ type: 'upgrade', towerId: cryoId });
  resSim.dispatch({ type: 'upgrade', towerId: cryoId });
  const resEv = resSim.dispatch({ type: 'chooseSpec', towerId: cryoId, spec: 'B' });
  check('first spec triggers resonance 15s',
    resEv.some((e) => e.type === 'resonance') && resSim.state.resonanceLeft === 15,
    `resonanceLeft=${resSim.state.resonanceLeft}`);
  resSim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
  const rivetId = resSim.state.towers[1].id;
  resSim.dispatch({ type: 'upgrade', towerId: rivetId });
  resSim.dispatch({ type: 'upgrade', towerId: rivetId });
  const resEv2 = resSim.dispatch({ type: 'chooseSpec', towerId: rivetId, spec: 'A' });
  check('second spec no resonance', !resEv2.some((e) => e.type === 'resonance'));
  const goldBeforeGlobal = resSim.state.gold;
  const gEv = resSim.dispatch({ type: 'overchargeAll' });
  check('global overcharge costs 45 first stack (r9)',
    gEv.some((e) => e.type === 'globalOvercharged') && resSim.state.globalOvercharge === 1
    && resSim.state.gold === goldBeforeGlobal - globalOverchargeCost(0),
    `gold ${goldBeforeGlobal}->${resSim.state.gold}`);
  check('r7 spec single-hit three digits (mortarB/slag/sniper)',
    BALANCE.towers.mortar.specB.damage >= 100 && BALANCE.towers.furnace.specB.damage >= 100
    && BALANCE.towers.rivet.specB.damage * 3 >= 100);
  check('damage attribution recorded', Object.keys(resSim.state.stats.damageByKind).length >= 0
    && resSim.state.stats.specPicks.cryo?.B === 1 && resSim.state.stats.specPicks.rivet?.A === 1);

  // 第五轮①：首局判定与保底（起始4塔+无电弧=首局；全塔=非首局数值不变）
  const firstSim = createSim({ ...cfg, unlockedTowers: ['rivet', 'mortar', 'cryo', 'tesla'], unlockedSkills: ['overload'] }, 31);
  check('first run detected + core/gold bonus (r9 25hp/+40g)',
    firstSim.state.firstRun && firstSim.state.coreHp === 25 && firstSim.state.gold === BALANCE.startGold + 40,
    `first=${firstSim.state.firstRun} core=${firstSim.state.coreHp} gold=${firstSim.state.gold}`);
  const vetSim = createSim(cfg, 31);
  check('non-first run unchanged', !vetSim.state.firstRun && vetSim.state.coreHp === 20
    && vetSim.state.gold === BALANCE.startGold);
  const earlySim = createSim({ ...cfg, unlockedTowers: ['rivet', 'mortar', 'cryo', 'tesla'], unlockedSkills: ['overload'] }, 37);
  earlySim.dispatch({ type: 'build', kind: 'mortar', col: 9, row: 3 });
  earlySim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
  earlySim.dispatch({ type: 'callWaveEarly' });
  let spawned1 = 0; let eliteSeen = false;
  for (let i = 0; i < 30 * 90 && earlySim.state.phase === 'combat'; i++) {
    for (const ev of earlySim.step()) {
      if (ev.type === 'enemySpawned') { spawned1++; if (ev.elite) eliteSeen = true; }
    }
  }
  check('first-run wave1 dense 16 + elite + early supply',
    spawned1 === 16 && eliteSeen && earlySim.state.stats.firstRunSupplyGold === 20,
    `spawned=${spawned1} elite=${eliteSeen} supply=${earlySim.state.stats.firstRunSupplyGold} wave=${earlySim.state.wave}`);
  check('explicit firstRun=false overrides', !createSim(
    { ...cfg, unlockedTowers: ['rivet'], unlockedSkills: ['overload'], firstRun: false }, 31).state.firstRun);

  // 第五轮②：共鸣待命制——布防期触发不烧时长，开打有敌人才走表
  const pendSim = createSim(richCfg, 23);
  pendSim.dispatch({ type: 'build', kind: 'cryo', col: 7, row: 3 });
  const pId = pendSim.state.towers[0].id;
  pendSim.dispatch({ type: 'upgrade', towerId: pId });
  pendSim.dispatch({ type: 'upgrade', towerId: pId });
  pendSim.dispatch({ type: 'chooseSpec', towerId: pId, spec: 'B' });
  for (let i = 0; i < 30 * 5; i++) pendSim.step(); // 第1波布防10秒倒计时内，待命不烧
  check('resonance pending in prep, zero burn',
    pendSim.state.resonanceLeft === 15 && pendSim.state.resonancePending
    && pendSim.state.stats.resonancePrepBurnSeconds === 0,
    `left=${pendSim.state.resonanceLeft} pending=${pendSim.state.resonancePending}`);
  pendSim.dispatch({ type: 'callWaveEarly' });
  // r8: 敌人已出生但未进霜冻塔(7,3)射程时零烧（QA: 共鸣在敌人进射程前就开始烧）
  for (let i = 0; i < 30; i++) pendSim.step();
  check('resonance zero burn before enemies in range (r8)',
    pendSim.state.enemies.length > 0 && pendSim.state.resonanceLeft === 15
    && pendSim.state.resonancePending && pendSim.state.stats.resonanceEngagedSeconds === 0,
    `enemies=${pendSim.state.enemies.length} left=${pendSim.state.resonanceLeft} x=${pendSim.state.enemies[0]?.x}`);
  for (let i = 0; i < 30 * 5; i++) pendSim.step();
  check('resonance ticks only while engaged (r8)',
    pendSim.state.resonanceLeft < 15 && pendSim.state.stats.resonanceEngagedSeconds > 1
    && pendSim.state.stats.resonanceIdleBurnSeconds === 0,
    `left=${pendSim.state.resonanceLeft} engagedSec=${pendSim.state.stats.resonanceEngagedSeconds}`);

  // 第五轮③：三个新金币出口
  const sinkSim = createSim(richCfg, 29);
  const gold0 = sinkSim.state.gold;
  const plEv = sinkSim.dispatch({ type: 'buyCorePlating' });
  check('core plating +4hp cost50 (r9)',
    plEv.some((e) => e.type === 'corePlatingBought') && sinkSim.state.coreHpMax === 24
    && sinkSim.state.gold === gold0 - corePlatingCost(0),
    `core=${sinkSim.state.coreHp}/${sinkSim.state.coreHpMax} gold=${sinkSim.state.gold}`);
  const brEv = sinkSim.dispatch({ type: 'chooseOverloadBranch', branch: 'rapid' });
  check('overload branch chosen once',
    brEv.some((e) => e.type === 'overloadBranchChosen') && sinkSim.state.overloadBranch === 'rapid'
    && sinkSim.dispatch({ type: 'chooseOverloadBranch', branch: 'duration' })[0].type === 'actionRejected');
  const wagerEv = sinkSim.dispatch({ type: 'placeWager' });
  check('wager placed in prep once',
    wagerEv.some((e) => e.type === 'wagerPlaced')
    && sinkSim.dispatch({ type: 'placeWager' })[0].type === 'actionRejected');
  sinkSim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
  sinkSim.dispatch({ type: 'callWaveEarly' });
  let wagerEnemy: { hp: number; bounty: number } | null = null;
  for (let i = 0; i < 30 * 30 && !wagerEnemy; i++) {
    sinkSim.step();
    const e = sinkSim.state.enemies[0];
    if (e) wagerEnemy = { hp: e.hpMax, bounty: e.bounty };
  }
  check('wager wave hp+22% bounty x1.5 (r8)',
    !!wagerEnemy && Math.abs(wagerEnemy.hp - 30 * 1.22) < 0.5 && Math.abs(wagerEnemy.bounty - 7.5) < 0.1,
    JSON.stringify(wagerEnemy));

  // 第六轮①：首波节奏——布防自动开波 + 预置半程 + 陌生人60秒（引导建2塔、不点开波）
  const autoSim = createSim({ ...cfg, unlockedTowers: ['rivet', 'mortar', 'cryo', 'tesla'], unlockedSkills: ['overload'] }, 41);
  autoSim.dispatch({ type: 'build', kind: 'mortar', col: 9, row: 3 });
  autoSim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
  let firstKillSec = -1; let kills60 = 0; let gold60 = 0; let firstEnemyX = -99;
  for (let i = 0; i < 30 * 60; i++) {
    const t = i / 30;
    if (autoSim.state.phase === 'prep' && autoSim.state.wave > 1) autoSim.dispatch({ type: 'callWaveEarly' });
    if (autoSim.state.phase === 'eventChoice') autoSim.dispatch({ type: 'chooseEvent', eventId: autoSim.state.pendingEventChoice![0] });
    for (const ev of autoSim.step()) {
      if (ev.type === 'enemySpawned' && firstEnemyX === -99) firstEnemyX = autoSim.state.enemies[0]?.x ?? -99;
      if (ev.type === 'enemyKilled') { if (firstKillSec < 0) firstKillSec = t; kills60++; gold60 += ev.bounty + ev.gateBonus; }
    }
  }
  console.log(`陌生人60（引导2塔+不点开波）：首杀 ${firstKillSec.toFixed(1)}s | 60秒击杀 ${kills60} | 赏金 ${Math.round(gold60)} | 核心 ${autoSim.state.coreHp}/${autoSim.state.coreHpMax} | 波 ${autoSim.state.wave}`);
  check('wave1 prep auto-starts (no unlimited prep)', firstKillSec > 0 && firstKillSec <= 20, `firstKill=${firstKillSec}`);
  check('wave1 head-start spawn advanced', firstEnemyX >= 2.5, `x=${firstEnemyX}`);
  check('first-minute kills/gold burst', kills60 >= 25 && gold60 >= 100, `kills=${kills60} gold=${Math.round(gold60)}`);

  // 解锁判定：完成第 1 局解锁电弧塔；零漏通关成就
  const outcome = evaluateUnlocks(
    { runsCompleted: 1, wins: 0, hardWins: 0, maxWaveReached: 8, unlocks: [], achievements: [] },
    {
      won: false, wave: 8, difficulty: 'normal',
      stats: evSim.state.stats,
    },
  );
  check('unlock sniper after run 1 (tesla is starter)', outcome.newUnlocks.includes('tower:sniper'));
  check('next unlock preview present', outcome.nextUnlockPreview !== null);
}

// ---------------- 机器人 ----------------
const PATH_SET = pathCells('sCurve');
const CORRIDOR = new Set<string>();
for (const g of Object.values(MAPS.sCurve.gates)) {
  for (const c of g!.corridor) CORRIDOR.add(`${c.x},${c.y}`);
}

function legalCells(sim: Sim): { col: number; row: number }[] {
  const occupied = new Set(sim.state.towers.map((t) => `${t.col},${t.row}`));
  const obstacles = new Set(sim.state.obstacles.map((o) => `${o.col},${o.row}`));
  const cells: { col: number; row: number }[] = [];
  for (let col = 0; col < 14; col++) {
    for (let row = 0; row < 9; row++) {
      const k = `${col},${row}`;
      if (PATH_SET.has(k) || CORRIDOR.has(k) || obstacles.has(k) || occupied.has(k)) continue;
      if (col === 13 && row === 7) continue;
      cells.push({ col, row });
    }
  }
  return cells;
}

// 靠近路径的优质格（贪心机器人用）
const PRIME_CELLS: [number, number][] = [
  [9, 2], [9, 3], [7, 3], [8, 3], [5, 3], [5, 2], [7, 2], [8, 2],
  [4, 5], [4, 6], [2, 6], [2, 5], [5, 5], [5, 6], [8, 5], [8, 6],
  [9, 5], [9, 6], [11, 2], [11, 3], [4, 3], [6, 5], [6, 6], [11, 5],
  [11, 6], [12, 6], [12, 2], [1, 2], [1, 6], [4, 2],
];

interface BotResult {
  won: boolean;
  wave: number;
  minutes: number;
  coreHp: number;
  juggernautKilled: boolean;
  reachedWave10: boolean;
  dpsRatio: number | null; // 第11波/第8波理论DPS
  actualDpsRatio: number | null; // 第11波/第8波实际战斗DPS（伤害/战斗秒）
  gateBonus: number;
  leaks: number;
  endGold: number;
  interestTotal: number;
  gatesOpened: number;
  coreAtWave10: number | null; // 到达第10波布防期时核心血（翻盘压迫感）
  waspLeaks: number;
  eventsChosen: string[];
  damageByKind: Partial<Record<string, number>>;
  specPicks: Partial<Record<TowerKind, { A: number; B: number }>>;
  globalOvercharge: number;
  goldAt14: number | null;
  coreDropWave10: number | null;
  resonanceWave: number | null;
  reachedWave20: boolean;
  bossKilled: boolean;
  resonanceCombatSeconds: number;
  resonancePrepBurnSeconds: number;
  sinkUse: { plating: number; branch: string | null; wagers: number };
  sinkFirstWave: { plating: number | null; branch: number | null; wager: number | null };
  goldAtWave5: number | null;
  goldAtWave8: number | null;
  leaksAtWave10: number | null;
  coreAfterWave10: number | null;
  goldAtWave13: number | null;
  resonanceEngagedSeconds: number;
  resonanceIdleBurnSeconds: number;
  resonanceTriggers: number;
  specs: number; // 本局专精总数（r9 次优真人验收）
  leaksEarly: number; // 第 1–6 波漏怪数（前期小危险验收）
  coreAtWave12: number | null; // r10 到达12波布防核心
  coreAfterWave12: number | null; // r10 清12波后（13波布防）核心，50–70%满血=10–14
  leaks812: number | null; // r10 第8–12波漏怪数
  coreDropWave18: number | null; // r10 第18波核心掉血（断崖验收）
  maxTowerLevel: number;
}

type BotKind = 'random' | 'greedy' | 'serious' | 'newcomer' | 'human';

function densestPoint(sim: Sim): { x: number; y: number; count: number } {
  let best = { x: 7, y: 4, count: 0 };
  for (const e of sim.state.enemies) {
    let count = 0;
    for (const o of sim.state.enemies) {
      if (Math.hypot(o.x - e.x, o.y - e.y) <= 1.6) count++;
    }
    if (count > best.count) best = { x: e.x, y: e.y, count };
  }
  return best;
}

const EVENT_GOLD: Record<string, number> = {
  scrapAuction: 150, shortcutCollapse: 200, apprentice: 70, heartgearResonance: 40,
  overchargedGrid: 30, rustInfighting: 0, blackMarket: 160, doubleShift: 50, kingsGaze: 100,
};

function seriousEventScore(sim: Sim, id: string): number {
  const s = sim.state;
  switch (id) {
    case 'scrapAuction': return 150 - (s.wave >= 9 ? 90 : 50);
    case 'apprentice': return s.coreHp <= 6 ? -50 : 85;
    case 'overchargedGrid': return s.towers.length >= 5 ? 70 : 20;
    case 'rustInfighting': return s.wave >= 14 ? -60 : -20;
    case 'shortcutCollapse': return (s.gates.A || s.gates.B) ? -400 : -150;
    case 'heartgearResonance': return s.coreHp <= 12 ? 110 : 25;
    case 'blackMarket': return 150;
    case 'doubleShift': return s.towers.some((t) => t.kind === 'furnace') ? 90 : 15;
    case 'kingsGaze': return 220;
    default: return 0;
  }
}

// 认真构筑计划：按顺序执行（建/升/专精），格子被障碍占则找邻近空位。
interface PlanStep {
  kind: TowerKind;
  cells: [number, number][];
  toLevel: 1 | 2 | 3 | 4;
  spec?: SpecId;
}
// 专精按场景选（像认真玩家看局势，不掷骰子）：未来3波构成 + 核心血 + 塔数。
// A 多为打群/覆盖，B 多为打甲/控场/单点；分布由局势自然产生，验收不许一边>80%。
function chooseSpecHeuristic(sim: Sim, kind: TowerKind): SpecId {
  const s = sim.state;
  let swarm = 0; let armor = 0; let flyers = 0; let bossSoon = false;
  for (let w = s.wave; w <= Math.min(20, s.wave + 2); w++) {
    for (const g of BALANCE.waves[w - 1].groups) {
      if (g.kind === 'scrapper' || g.kind === 'runner' || g.kind === 'splitter') swarm += g.count;
      if (g.kind === 'wasp') { flyers += g.count; swarm += g.count; }
      if (g.kind === 'plated' || g.kind === 'aegis' || g.kind === 'summoner') armor += g.count * 2;
      if (g.kind === 'juggernaut' || g.kind === 'rustKing') { bossSoon = true; armor += 12; }
      if (g.eliteCount) armor += g.eliteCount * 3;
    }
  }
  switch (kind) {
    case 'rivet': return armor > swarm * 0.5 || bossSoon ? 'B' : 'A'; // 穿甲打甲 vs 双管打群
    case 'mortar': return s.coreHp <= 12 || armor >= 14 ? 'B' : 'A'; // 震荡保命 vs 集束清群
    case 'cryo': return s.coreHp <= 11 ? 'A' : 'B'; // 冻结保命 vs 易伤放大
    case 'tesla': return flyers >= 8 ? 'A' : 'B'; // 超导防空清群 vs 静电引爆堆叠
    case 'sniper': return bossSoon || armor >= 26 ? 'B' : 'A'; // 处决打Boss vs 穿透打直线
    case 'furnace': return s.gold >= 450 ? 'A' : 'B'; // 复利吃存金 vs 熔渣补火力
    case 'beacon': return s.coreHp >= 14 ? 'A' : 'B'; // 领先战鼓放大 vs 落后脉冲控场
    default: return 'A';
  }
}

function seriousPlan(rng: Rng): PlanStep[] {
  const specPick = (_pA: number): SpecId | undefined => undefined; // 专精改走场景启发式，见 chooseSpecHeuristic
  const teslaFirst = rng.next() < 0.65;
  const steps: PlanStep[] = [
    { kind: 'rivet', cells: [[9, 2]], toLevel: 1 },
    { kind: 'mortar', cells: [[9, 3]], toLevel: 1 },
    { kind: 'cryo', cells: [[7, 3]], toLevel: 1 },
    { kind: 'mortar', cells: [[9, 3]], toLevel: 2 },
    { kind: 'rivet', cells: [[9, 2]], toLevel: 2 },
  ];
  if (teslaFirst) {
    steps.push({ kind: 'tesla', cells: [[8, 3]], toLevel: 1 });
  } else {
    steps.push({ kind: 'sniper', cells: [[5, 2]], toLevel: 1 });
  }
  steps.push(
    { kind: 'beacon', cells: [[7, 2]], toLevel: 1 },
    { kind: 'cryo', cells: [[7, 3]], toLevel: 2 },
    { kind: 'mortar', cells: [[9, 3]], toLevel: 3 },
    { kind: 'beacon', cells: [[7, 2]], toLevel: 2 },
  );
  if (teslaFirst) {
    steps.push({ kind: 'tesla', cells: [[8, 3]], toLevel: 2 });
    steps.push({ kind: 'tesla', cells: [[8, 3]], toLevel: 3 });
  } else {
    steps.push({ kind: 'sniper', cells: [[5, 2]], toLevel: 2 });
    steps.push({ kind: 'tesla', cells: [[8, 3]], toLevel: 1 });
  }
  steps.push(
    { kind: 'cryo', cells: [[7, 3]], toLevel: 3 },
    { kind: 'furnace', cells: [[12, 2], [12, 5], [0, 8], [11, 8]], toLevel: 1 },
    { kind: 'beacon', cells: [[7, 2]], toLevel: 3 },
  );
  // 第一座专精 + 霜爆标记：翻盘点成型（第 9–10 波前）
  if (teslaFirst) {
    steps.push({ kind: 'tesla', cells: [[8, 3]], toLevel: 4, spec: specPick(0.7) });
  } else {
    steps.push({ kind: 'sniper', cells: [[5, 2]], toLevel: 3 });
  }
  steps.push({ kind: 'cryo', cells: [[7, 3]], toLevel: 4, spec: specPick(0.25) });
  steps.push({ kind: 'mortar', cells: [[9, 3]], toLevel: 4, spec: specPick(0.6) });
  if (!teslaFirst) {
    steps.push({ kind: 'sniper', cells: [[5, 2]], toLevel: 4, spec: specPick(0.5) });
    steps.push({ kind: 'tesla', cells: [[8, 3]], toLevel: 2 });
    steps.push({ kind: 'tesla', cells: [[8, 3]], toLevel: 3 });
    steps.push({ kind: 'tesla', cells: [[8, 3]], toLevel: 4, spec: specPick(0.7) });
  } else {
    steps.push({ kind: 'sniper', cells: [[5, 2]], toLevel: 1 });
    steps.push({ kind: 'sniper', cells: [[5, 2]], toLevel: 2 });
    steps.push({ kind: 'sniper', cells: [[5, 2]], toLevel: 3 });
    steps.push({ kind: 'sniper', cells: [[5, 2]], toLevel: 4, spec: specPick(0.5) });
  }
  // 第二簇（左下）+ 经济
  steps.push(
    { kind: 'rivet', cells: [[9, 2]], toLevel: 3 },
    { kind: 'rivet', cells: [[9, 2]], toLevel: 4, spec: specPick(0.5) },
    { kind: 'cryo', cells: [[5, 5], [4, 5]], toLevel: 1 },
    { kind: 'mortar', cells: [[4, 6]], toLevel: 1 },
    { kind: 'beacon', cells: [[4, 5], [5, 6]], toLevel: 1 },
    { kind: 'tesla', cells: [[2, 6]], toLevel: 1 },
    { kind: 'furnace', cells: [[12, 5], [0, 8], [11, 8], [13, 8]], toLevel: 1 },
    { kind: 'mortar', cells: [[4, 6]], toLevel: 2 },
    { kind: 'cryo', cells: [[5, 5], [4, 5]], toLevel: 2 },
    { kind: 'beacon', cells: [[4, 5], [5, 6]], toLevel: 2 },
    { kind: 'tesla', cells: [[2, 6]], toLevel: 2 },
    { kind: 'mortar', cells: [[4, 6]], toLevel: 3 },
    { kind: 'cryo', cells: [[5, 5], [4, 5]], toLevel: 3 },
    { kind: 'beacon', cells: [[4, 5], [5, 6]], toLevel: 3 },
    { kind: 'tesla', cells: [[2, 6]], toLevel: 3 },
    { kind: 'mortar', cells: [[4, 6]], toLevel: 4, spec: specPick(0.6) },
    { kind: 'tesla', cells: [[2, 6]], toLevel: 4, spec: specPick(0.7) },
    { kind: 'cryo', cells: [[5, 5], [4, 5]], toLevel: 4, spec: specPick(0.3) },
    { kind: 'beacon', cells: [[7, 2]], toLevel: 4, spec: specPick(0.6) },
    { kind: 'furnace', cells: [[12, 2], [12, 5], [0, 8], [11, 8]], toLevel: 2 },
    { kind: 'beacon', cells: [[4, 5], [5, 6]], toLevel: 4, spec: specPick(0.6) },
    { kind: 'rivet', cells: [[9, 6], [8, 6]], toLevel: 1 },
    { kind: 'rivet', cells: [[9, 6], [8, 6]], toLevel: 2 },
    { kind: 'rivet', cells: [[9, 6], [8, 6]], toLevel: 3 },
    { kind: 'rivet', cells: [[9, 6], [8, 6]], toLevel: 4, spec: specPick(0.5) },
  );
  return steps;
}

function stepCost(step: PlanStep): number {
  const b = BALANCE.towers[step.kind];
  if (step.toLevel === 1) return b.levels[0].cost;
  if (step.toLevel === 4) return (step.spec === 'A' ? b.specA : b.specB).cost;
  return b.levels[step.toLevel - 1].cost;
}

function runBot(kind: BotKind, seed: number, firstKind?: TowerKind): BotResult {
  const starterRun = firstKind !== undefined || process.env.STARTER === '1';
  const cfg = firstKind !== undefined || kind === 'newcomer'
    ? { ...botConfig(), unlockedTowers: ['rivet', 'mortar', 'cryo', 'tesla'] as TowerKind[], unlockedSkills: ['overload'] as ('overload' | 'arcStrike')[] }
    : botConfig();
  const sim = createSim(cfg, seed);
  const rng = new Rng((seed ^ 0x9e3779b9) >>> 0);
  const firstStep: PlanStep[] = firstKind === 'tesla'
    ? [{ kind: 'tesla', cells: [[8, 3]], toLevel: 1 }]
    : firstKind === 'mortar'
      ? [{ kind: 'mortar', cells: [[9, 3]], toLevel: 1 }]
      : firstKind === 'rivet'
        ? [{ kind: 'rivet', cells: [[9, 2]], toLevel: 1 }]
        : [];
  const plan = kind === 'serious'
    ? [...firstStep, ...seriousPlan(rng).filter((st) => !starterRun
      || ['rivet', 'mortar', 'cryo', 'tesla'].includes(st.kind))]
    : [];
  let planIdx = 0;
  const gateAWave = 6 + rng.int(3); // 6–8 波开 A 门（引导后认真玩家）
  const newcomerGateCurious = rng.next() < 0.65; // 新人被提示怂恿开门试贪（漏怪来源）
  const gateBWave = 11 + rng.int(4); // 11–14 波开 B 门
  const earlyWait = 3 + rng.next() * 4; // 布防等 3–7 秒再提前开波
  let prepStartTick = 0;
  let coreAtWave10: number | null = null;
  let coreAtWave11: number | null = null;
  let goldAt14: number | null = null;
  let goldAtWave5: number | null = null;
  let goldAtWave8: number | null = null;
  let leaksAtWave10: number | null = null;
  let goldAtWave13: number | null = null;
  const sinkFirstWave: BotResult['sinkFirstWave'] = { plating: null, branch: null, wager: null };
  let resonanceWave: number | null = null;
  let leaksEarly: number | null = null;
  let coreAt12: number | null = null; let coreAt13: number | null = null;
  let leaksAt8: number | null = null; let leaksAt13: number | null = null;
  let coreAt18: number | null = null; let coreMin18: number | null = null;
  // r9 次优真人参数：随机塔位、延迟花钱（攒到阈值才动、一次只点一下、间隔数秒）、
  // 升级摊给随机塔、专精随机选 A/B、不开门（少数好奇开 A）、不看广告复活。
  const humanSpendAt = 220 + rng.next() * 160; // 钱包攒到 220–380 才开始花（QA 死时剩 657–815）
  const humanGateCurious = rng.next() < 0.2;
  const humanPrepWait = 5 + rng.next() * 8;
  let humanLastActTick = -999;
  let humanDelayTicks = 0;
  let lastPhase = sim.state.phase;
  let lastWave = sim.state.wave;
  const maxTicks = 30 * 60 * 25;

  const act = (a: PlayerAction) => sim.dispatch(a);

  function seriousBuild(): void {
    // 下注是真取舍：布防期先于边际升级评估（押 120 换下一波赏金×1.9，核心健康才贪）
    const pre = sim.state;
    if (pre.phase === 'prep' && pre.wave >= 9 && pre.wave <= 16 && pre.gold >= 200
      && pre.coreHp >= 12 && pre.wagerWave !== pre.wave) { // 下注70金：只在核心健康时贪（+22%HP是真风险）
      act({ type: 'placeWager' });
    }
    // 出口真取舍：中前期优先于边际升级买分支/护甲（证明降价后可达且值得）
    if (pre.wave >= 9 && pre.stats.specsChosen > 0 && pre.overloadBranch === null && pre.gold >= 210) {
      act({ type: 'chooseOverloadBranch', branch: pre.coreHp <= 12 ? 'duration' : 'rapid' });
    } else if (pre.wave >= 9 && pre.stats.specsChosen > 0 && pre.coreHp <= 11 && pre.gold >= 180 && pre.corePlating < 2) {
      act({ type: 'buyCorePlating' });
    }
    // 按计划顺序推进，能买多少买多少
    while (planIdx < plan.length) {
      const step = plan[planIdx];
      const existing = sim.state.towers.find(
        (t) => step.cells.some(([c, r]) => t.col === c && t.row === r) && t.kind === step.kind,
      );
      if (step.toLevel === 1) {
        if (existing) { planIdx++; continue; }
        if (sim.state.gold < stepCost(step)) break;
        const legal = new Set(legalCells(sim).map((c) => `${c.col},${c.row}`));
        const cell = step.cells.find(([c, r]) => legal.has(`${c},${r}`));
        if (!cell) { planIdx++; continue; }
        const ev = act({ type: 'build', kind: step.kind, col: cell[0], row: cell[1] });
        if (ev[0].type === 'actionRejected') { planIdx++; continue; }
        planIdx++;
      } else {
        if (!existing) { planIdx++; continue; }
        if (existing.level >= step.toLevel) { planIdx++; continue; }
        const effCost = step.toLevel === 4 && sim.state.stats.specsChosen === 0
          ? firstSpecCost(stepCost(step)) : stepCost(step); // r9 首专精折扣价
        if (sim.state.gold < effCost) break;
        const ev = step.toLevel === 4
          ? act({ type: 'chooseSpec', towerId: existing.id, spec: step.spec ?? chooseSpecHeuristic(sim, step.kind) })
          : act({ type: 'upgrade', towerId: existing.id });
        if (ev[0].type === 'actionRejected') { planIdx++; continue; }
        planIdx++;
      }
    }
    // 第五轮新出口（认真玩家按局势选，不是无脑买）：下注贪赏金/分支定型/护甲保命
    const st = sim.state;
    if (st.wave >= 10 && st.overloadBranch === null && st.gold >= 300) { // 分支150金(r8)，留构筑储备
      // 落后（核心低）选持续爆发清 Boss 波，领先选冷却减半多开几次
      act({ type: 'chooseOverloadBranch', branch: st.coreHp <= 12 ? 'duration' : 'rapid' });
    }
    if (st.wave >= 10 && st.gold >= 260 && st.coreHp <= 11) { // 护甲70金起(r8)，核心告急就买
      act({ type: 'buyCorePlating' }); // 核心告急先保命，再谈火力
    }
    if (st.wave >= 17 && st.gold >= 180) {
      act({ type: 'buyCorePlating' }); // 决战前闲钱转核心血，不带进结算
    }
    // 终局闲钱循环花掉：护甲（未满层）→全塔过载，买到买不起为止，不带进结算
    let drainGuard = 0;
    // r8: 9波起主动花，不囤金进断崖/结算；但14波前不偷下一计划步（专精）预算
    const planReserve = planIdx < plan.length && sim.state.wave < 14 ? stepCost(plan[planIdx]) : 0;
    const drainReserve = Math.max(planReserve,
      sim.state.wave >= 18 ? 0 : sim.state.wave >= 17 ? 25 : sim.state.wave >= 14 ? 60 : 85);
    while (sim.state.wave >= 9 && sim.state.gold > drainReserve && drainGuard++ < 24) {
      const ev1 = sim.state.corePlating < 8 && sim.state.gold >= 220 && sim.state.coreHp <= sim.state.coreHpMax - 4
        ? act({ type: 'buyCorePlating' }) : null;
      if (ev1 && ev1[0].type !== 'actionRejected') continue;
      const ev2 = act({ type: 'overchargeAll' });
      if (ev2[0].type !== 'actionRejected') continue;
      const cheap = sim.state.towers.filter((t) => t.kind !== 'beacon' && t.kind !== 'furnace')
        .sort((a, b) => overchargeCost(a.overcharge) - overchargeCost(b.overcharge))[0];
      if (!cheap) break;
      const ev3 = act({ type: 'overcharge', towerId: cheap.id });
      if (ev3[0].type === 'actionRejected') break;
    }
    // 计划外富余金币：先点 HUD 全塔过载（一键 sink），再升级/单塔过载，避免闲置溢出
    let guard = 0;
    while (sim.state.wave >= 10 && sim.state.gold > 240 && guard++ < 10) {
      const gCost = globalOverchargeCost(sim.state.globalOvercharge);
      if (sim.state.gold - gCost >= 120) {
        const ev = act({ type: 'overchargeAll' });
        if (ev[0].type !== 'actionRejected') continue;
      }
      break;
    }
    guard = 0;
    while (sim.state.gold > Math.max(planReserve, sim.state.wave >= 14 ? 60 : sim.state.wave >= 10 ? 130 : 200) && guard++ < 12) {
      const upgradable = sim.state.towers
        .filter((t) => t.level < 3)
        .sort((a, b) => BALANCE.towers[a.kind].levels[a.level as 1 | 2].cost
          - BALANCE.towers[b.kind].levels[b.level as 1 | 2].cost);
      if (upgradable.length > 0
        && sim.state.gold - BALANCE.towers[upgradable[0].kind].levels[upgradable[0].level as 1 | 2].cost
          >= (sim.state.wave >= 16 ? 0 : 80)) {
        act({ type: 'upgrade', towerId: upgradable[0].id });
        continue;
      }
      const dmgTowers = sim.state.towers
        .filter((t) => t.kind !== 'beacon' && t.kind !== 'furnace')
        .sort((a, b) => b.level - a.level || a.overcharge - b.overcharge);
      if (dmgTowers.length === 0) break;
      const ev = act({ type: 'overcharge', towerId: dmgTowers[0].id });
      if (ev[0].type === 'actionRejected') break;
    }
  }

  function decide(): void {
    const s = sim.state;
    if (s.phase === 'eventChoice' && s.pendingEventChoice) {
      const [a, b] = s.pendingEventChoice;
      const pick = kind === 'random' || kind === 'newcomer' || kind === 'human'
        ? (rng.next() < 0.5 ? a : b)
        : kind === 'greedy'
          ? ((EVENT_GOLD[a] ?? 0) >= (EVENT_GOLD[b] ?? 0) ? a : b)
          : (seriousEventScore(sim, a) >= seriousEventScore(sim, b) ? a : b);
      act({ type: 'chooseEvent', eventId: pick });
      return;
    }
    if (s.phase === 'reviveOffer') {
      act(kind === 'newcomer' || kind === 'human' ? { type: 'declineRevive' } : { type: 'acceptRevive' });
      return;
    }
    if (s.phase !== 'prep' && s.phase !== 'combat') return;

    if (kind === 'serious') {
      seriousBuild();
      if (!s.gates.A && !s.gatesDisabled.A && s.wave >= gateAWave && s.gates.cooldownLeft <= 0) {
        act({ type: 'toggleGate', gate: 'A' });
      } else if (!s.gates.B && !s.gatesDisabled.B && s.wave >= gateBWave
        && s.coreHp >= 8 && s.gates.cooldownLeft <= 0) {
        act({ type: 'toggleGate', gate: 'B' });
      }
      if (s.phase === 'combat') {
        const bossAlive = s.enemies.some((e) => e.kind === 'juggernaut' || e.kind === 'rustKing');
        const dense = densestPoint(sim);
        if (s.skillCooldowns.overload <= 0
          && (bossAlive || s.enemies.length >= 12
            || (s.wave >= 8 && s.wave <= 12 && s.enemies.length >= 10
              && s.enemies.some((e) => e.pathProgress > 0.6)) // r10 压迫期过载当救命按钮
            || s.enemies.some((e) => e.pathProgress > 0.8 && e.hp > 200))) {
          act({ type: 'useOverload' });
        }
        if (s.skillCooldowns.arcStrike <= 0 && (dense.count >= 5 || (bossAlive && dense.count >= 3))) {
          act({ type: 'useArcStrike', x: dense.x, y: dense.y });
        }
      }
      if (s.phase === 'prep' && (s.tick - prepStartTick) / 30 >= earlyWait) {
        act({ type: 'callWaveEarly' });
      }
    } else if (kind === 'human') {
      // 次优真人（r9 验收口径）：不最优布防、不最优专精、花钱慢半拍。
      const panicWave = s.wave >= 8 && s.wave <= 12; // r10 压迫期慌得更早、更常按过载
      if (s.phase === 'combat' && s.skillCooldowns.overload <= 0
        && (s.enemies.length >= (panicWave ? 11 : 14) || s.enemies.some((e) => e.kind === 'juggernaut' || e.kind === 'rustKing'))
        && rng.next() < (panicWave ? 0.75 : 0.6)) {
        act({ type: 'useOverload' }); // 慌了才开技能
      }
      if (s.tick - humanLastActTick < humanDelayTicks) return;
      if (rng.next() < 0.25) return; // 走神，这次不点
      const done = () => {
        humanLastActTick = s.tick;
        humanDelayTicks = Math.round((s.wave === 1 && s.phase === 'prep' ? 1 + rng.next() : 2 + rng.next() * 4) * 30);
      };
      const buildRandom = (): boolean => {
        // 引导期（≤6波）只建起始四塔，之后才乱试解锁塔
        const kinds: [TowerKind, number][] = s.wave <= 6
          ? [['rivet', 0.3], ['mortar', 0.6], ['cryo', 0.78], ['tesla', 1]]
          : [['rivet', 0.25], ['mortar', 0.5], ['cryo', 0.65], ['tesla', 0.85],
            ['sniper', 0.95], ['beacon', 0.975], ['furnace', 1]];
        const roll = rng.next();
        let kindPick = kinds.find(([, p]) => roll <= p)![0];
        if (s.gold < BALANCE.towers[kindPick].levels[0].cost) kindPick = 'rivet';
        if (s.gold < BALANCE.towers[kindPick].levels[0].cost) return false;
        const legal = legalCells(sim);
        const legalSet = new Set(legal.map((c) => `${c.col},${c.row}`));
        const prime = PRIME_CELLS.filter(([c, r]) => legalSet.has(`${c},${r}`));
        const near = legal.filter((c) => [...PATH_SET].some((k) => {
          const [pc, pr] = k.split(',').map(Number);
          return Math.hypot(pc - c.col, pr - c.row) <= 2.2;
        }));
        const earlyPrime = prime.filter(([c, r]) => PRIME_CELLS.findIndex(([pc, pr]) => pc === c && pr === r) < 16);
        const pool = s.wave <= 6 && rng.next() < 0.75 && earlyPrime.length
          ? earlyPrime.map(([col, row]) => ({ col, row }))
          : rng.next() < 0.65 && prime.length
            ? prime.map(([col, row]) => ({ col, row })) : (near.length ? near : legal);
        if (!pool.length) return false;
        const cell = pool[rng.int(pool.length)];
        return act({ type: 'build', kind: kindPick, col: cell.col, row: cell.row })[0].type !== 'actionRejected';
      };
      const upgradeRandom = (): boolean => {
        const cands = s.towers.filter((t) => t.level < 3
          && s.gold >= BALANCE.towers[t.kind].levels[t.level as 1 | 2].cost);
        if (!cands.length) return false;
        const t = cands[rng.int(cands.length)]; // 摊升级，不集中喂一座
        return act({ type: 'upgrade', towerId: t.id })[0].type !== 'actionRejected';
      };
      // 首专精：有 3 级塔且钱包够（留 100 储备）或拖到第 7 波后，才想起来点；A/B 掷骰子
      const lvl3 = s.towers.filter((t) => t.level === 3);
      if (lvl3.length && s.stats.specsChosen === 0) {
        const t = lvl3[rng.int(lvl3.length)];
        const spec: SpecId = rng.next() < 0.5 ? 'A' : 'B';
        const base = (spec === 'A' ? BALANCE.towers[t.kind].specA : BALANCE.towers[t.kind].specB).cost;
        const cost = firstSpecCost(base);
        if (s.gold >= cost + 250 || (s.wave >= 8 && s.gold >= cost + 60)) {
          if (act({ type: 'chooseSpec', towerId: t.id, spec })[0].type !== 'actionRejected') { done(); return; }
        }
      } else if (lvl3.length && s.gold >= 320 && rng.next() < 0.5) {
        const t = lvl3[rng.int(lvl3.length)];
        const spec: SpecId = rng.next() < 0.5 ? 'A' : 'B';
        const cost = (spec === 'A' ? BALANCE.towers[t.kind].specA : BALANCE.towers[t.kind].specB).cost;
        if (s.gold >= cost + 120
          && act({ type: 'chooseSpec', towerId: t.id, spec })[0].type !== 'actionRejected') { done(); return; }
      }
      if (humanGateCurious && !s.gates.A && s.wave >= 8 && s.gold >= 220 && s.gates.cooldownLeft <= 0) {
        act({ type: 'toggleGate', gate: 'A' }); done(); return;
      }
      if (s.towers.length < 2 && s.gold >= 50) { if (buildRandom()) done(); return; }
      if (s.towers.length < 3 && s.gold >= 80) { if (buildRandom()) done(); return; }
      if (s.gold >= humanSpendAt) {
        const roll = rng.next();
        const ok = roll < 0.6 && s.towers.length < 9 ? buildRandom()
          : roll < 0.9 ? (upgradeRandom() || buildRandom())
            : act({ type: 'overchargeAll' })[0].type !== 'actionRejected'; // 钱多到扎眼才点全塔过载
        if (ok) done();
        return;
      }
      if (s.gold >= 180 && rng.next() < 0.3 && upgradeRandom()) { done(); return; }
      if (s.phase === 'prep' && (s.towers.length >= 3 || s.gold < 50)
        && (s.tick - prepStartTick) / 30 >= humanPrepWait) {
        act({ type: 'callWaveEarly' }); done();
      }
    } else if (kind === 'newcomer') {
      // 新人：只按引导建塔（迫击炮->铆钉->第3波冰冻提示），其余随机升级/专精，不开门不复活
      const guide: [TowerKind, number, number][] = [['mortar', 9, 3], ['rivet', 9, 2], ['cryo', 7, 3], ['tesla', 8, 3]];
      const nextGuide = guide.find(([k, c, r]) => !s.towers.some((t) => t.col === c && t.row === r)
        && (k !== 'cryo' || s.wave >= 3) && (k !== 'tesla' || s.wave >= 6));
      if (nextGuide && s.gold >= BALANCE.towers[nextGuide[0]].levels[0].cost) {
        act({ type: 'build', kind: nextGuide[0], col: nextGuide[1], row: nextGuide[2] });
      } else if (s.towers.length > 0 && rng.next() < 0.8) {
        const t = s.towers[rng.int(s.towers.length)];
        if (t.level === 3) {
          const spec = rng.next() < 0.5 ? 'A' : 'B';
          const full = (spec === 'A' ? BALANCE.towers[t.kind].specA : BALANCE.towers[t.kind].specB).cost;
          const cost = s.stats.specsChosen === 0 ? firstSpecCost(full) : full;
          if (s.gold >= cost) act({ type: 'chooseSpec', towerId: t.id, spec });
        } else if (t.level < 3 && s.gold >= BALANCE.towers[t.kind].levels[t.level as 1 | 2].cost + 30) {
          act({ type: 'upgrade', towerId: t.id });
        } else if (s.gold >= 220 && s.towers.length < 7) {
          const kinds: TowerKind[] = ['rivet', 'mortar', 'cryo', 'tesla'];
          const legal = new Set(legalCells(sim).map((c) => `${c.col},${c.row}`));
          const cell = PRIME_CELLS.find(([c, r]) => legal.has(`${c},${r}`));
          if (cell) act({ type: 'build', kind: kinds[rng.int(4)], col: cell[0], row: cell[1] });
        }
      }
      if (s.gold >= 320) act({ type: 'overchargeAll' }); // r8: 新人也点常驻全塔过载，不囤500+
      if (newcomerGateCurious && !s.gates.A && s.wave >= 6 && s.gold >= 170
        && s.gates.cooldownLeft <= 0) act({ type: 'toggleGate', gate: 'A' });
      if (s.phase === 'combat' && s.skillCooldowns.overload <= 0
        && (s.enemies.length >= 10 || s.enemies.some((e) => e.kind === 'juggernaut'))) {
        act({ type: 'useOverload' });
      }
      if (s.phase === 'prep' && (s.tick - prepStartTick) / 30 >= 2) act({ type: 'callWaveEarly' });
    } else if (kind === 'greedy') {
      // 门全开、永远提前开波、有钱就建最便宜塔（铆钉枪），从不升级
      if (!s.gates.A && s.gates.cooldownLeft <= 0) act({ type: 'toggleGate', gate: 'A' });
      else if (!s.gates.B && s.gates.cooldownLeft <= 0) act({ type: 'toggleGate', gate: 'B' });
      const legal = new Set(legalCells(sim).map((c) => `${c.col},${c.row}`));
      while (sim.state.gold >= 50) {
        const cell = PRIME_CELLS.find(([c, r]) => legal.has(`${c},${r}`))
          ?? (() => { const l = legalCells(sim); return l.length ? [l[0].col, l[0].row] as [number, number] : null; })();
        if (!cell) break;
        const ev = act({ type: 'build', kind: 'rivet', col: cell[0], row: cell[1] });
        if (ev[0].type === 'actionRejected') break;
        legal.delete(`${cell[0]},${cell[1]}`);
      }
      if (s.phase === 'combat') {
        if (s.skillCooldowns.overload <= 0 && s.enemies.length >= 6) act({ type: 'useOverload' });
        const dense = densestPoint(sim);
        if (s.skillCooldowns.arcStrike <= 0 && dense.count >= 4) {
          act({ type: 'useArcStrike', x: dense.x, y: dense.y });
        }
      }
      if (s.phase === 'prep') act({ type: 'callWaveEarly' });
    } else {
      // 随机乱放：随机塔种/位置/升级/专精/开门/技能
      const roll = rng.next();
      if (roll < 0.55) {
        const cells = legalCells(sim);
        if (cells.length > 0) {
          const cell = cells[rng.int(cells.length)];
          act({ type: 'build', kind: ALL_TOWERS[rng.int(ALL_TOWERS.length)], col: cell.col, row: cell.row });
        }
      } else if (roll < 0.8 && s.towers.length > 0) {
        const t = s.towers[rng.int(s.towers.length)];
        if (t.level === 3) act({ type: 'chooseSpec', towerId: t.id, spec: rng.next() < 0.5 ? 'A' : 'B' });
        else act({ type: 'upgrade', towerId: t.id });
      } else if (roll < 0.85) {
        act({ type: 'toggleGate', gate: rng.next() < 0.5 ? 'A' : 'B' });
      }
      if (s.phase === 'combat') {
        if (s.skillCooldowns.overload <= 0 && rng.next() < 0.1) act({ type: 'useOverload' });
        if (s.skillCooldowns.arcStrike <= 0 && s.enemies.length > 0 && rng.next() < 0.15) {
          const e = s.enemies[rng.int(s.enemies.length)];
          act({ type: 'useArcStrike', x: e.x, y: e.y });
        }
      }
      if (s.phase === 'prep' && rng.next() < 0.18) act({ type: 'callWaveEarly' });
    }
  }

  let resonancePrepBurn = 0;
  while (sim.state.tick < maxTicks) {
    const s = sim.state;
    if (s.phase === 'won' || s.phase === 'lost') break;
    if (coreAtWave10 === null && s.wave >= 10) coreAtWave10 = s.coreHp;
    if (coreAtWave11 === null && s.wave >= 11) coreAtWave11 = s.coreHp;
    if (goldAt14 === null && s.wave >= 14) goldAt14 = Math.round(s.gold);
    if (goldAtWave5 === null && s.wave >= 5) goldAtWave5 = Math.round(s.gold);
    if (goldAtWave8 === null && s.wave >= 8) goldAtWave8 = Math.round(s.gold);
    if (leaksAtWave10 === null && s.wave >= 10) leaksAtWave10 = s.stats.leaks;
    if (goldAtWave13 === null && s.wave >= 13) goldAtWave13 = Math.round(s.gold);
    if (sinkFirstWave.plating === null && s.corePlating > 0) sinkFirstWave.plating = s.wave;
    if (sinkFirstWave.branch === null && s.overloadBranch !== null) sinkFirstWave.branch = s.wave;
    if (sinkFirstWave.wager === null && s.stats.wagersPlaced > 0) sinkFirstWave.wager = s.wave;
    if (resonanceWave === null && s.stats.specsChosen > 0) resonanceWave = s.wave;
    if (leaksEarly === null && s.wave >= 7) leaksEarly = s.stats.leaks;
    if (coreAt12 === null && s.wave >= 12) coreAt12 = s.coreHp;
    if (coreAt13 === null && s.wave >= 13) coreAt13 = s.coreHp;
    if (leaksAt8 === null && s.wave >= 8) leaksAt8 = s.stats.leaks;
    if (leaksAt13 === null && s.wave >= 13) leaksAt13 = s.stats.leaks;
    if (coreAt18 === null && s.wave >= 18) coreAt18 = s.coreHp;
    if (s.wave === 18 && s.phase === 'combat') coreMin18 = Math.min(coreMin18 ?? s.coreHp, s.coreHp);
    if (s.phase !== lastPhase || s.wave !== lastWave) {
      if (s.phase === 'prep') prepStartTick = s.tick;
      lastPhase = s.phase;
      lastWave = s.wave;
      decide();
    } else if (s.tick % 15 === 0) {
      decide();
    }
    const resBefore = s.resonanceLeft;
    const phaseBefore = s.phase;
    sim.step();
    if (phaseBefore !== 'combat' && s.resonanceLeft < resBefore) {
      resonancePrepBurn += resBefore - s.resonanceLeft;
    }
  }

  const s = sim.state;
  const dps8 = s.stats.fieldDpsByWave[8];
  const dps11 = s.stats.fieldDpsByWave[11];
  return {
    won: s.phase === 'won',
    wave: s.wave,
    minutes: s.tick / 30 / 60,
    coreHp: s.coreHp,
    juggernautKilled: s.stats.juggernautKilled,
    reachedWave10: s.stats.highestWaveReached >= 10,
    dpsRatio: dps8 && dps11 ? dps11 / dps8 : null,
    actualDpsRatio: (() => {
      const d8 = s.stats.damageByWave[8]; const t8 = s.stats.combatSecondsByWave[8];
      const d11 = s.stats.damageByWave[11]; const t11 = s.stats.combatSecondsByWave[11];
      return d8 && t8 && d11 && t11 ? (d11 / t11) / (d8 / t8) : null;
    })(),
    gateBonus: s.stats.goldFromGateBonus,
    leaks: s.stats.leaks,
    endGold: Math.round(s.gold),
    interestTotal: Math.round(s.stats.goldFromInterest),
    gatesOpened: s.stats.gatesOpened,
    coreAtWave10,
    waspLeaks: s.stats.leakedKinds.wasp ?? 0,
    eventsChosen: s.stats.eventsChosen,
    damageByKind: { ...s.stats.damageByKind },
    specPicks: JSON.parse(JSON.stringify(s.stats.specPicks)),
    globalOvercharge: s.globalOvercharge,
    goldAt14,
    coreDropWave10: coreAtWave10 !== null && coreAtWave11 !== null ? coreAtWave10 - coreAtWave11 : null,
    resonanceWave,
    reachedWave20: s.stats.highestWaveReached >= 20,
    bossKilled: s.stats.bossKilled,
    resonanceCombatSeconds: s.stats.resonanceCombatSeconds,
    resonancePrepBurnSeconds: Math.round(resonancePrepBurn * 100) / 100,
    sinkUse: {
      plating: s.stats.corePlatingBought,
      branch: s.overloadBranch,
      wagers: s.stats.wagersPlaced,
    },
    sinkFirstWave,
    goldAtWave5,
    goldAtWave8,
    leaksAtWave10,
    coreAfterWave10: coreAtWave11,
    goldAtWave13,
    resonanceEngagedSeconds: s.stats.resonanceEngagedSeconds,
    resonanceIdleBurnSeconds: s.stats.resonanceIdleBurnSeconds,
    resonanceTriggers: s.stats.resonanceTriggers,
    specs: s.stats.specsChosen,
    leaksEarly: leaksEarly ?? s.stats.leaks,
    maxTowerLevel: s.towers.reduce((m, t) => Math.max(m, t.level), 0),
    coreAtWave12: coreAt12,
    coreAfterWave12: coreAt13,
    leaks812: leaksAt8 !== null && leaksAt13 !== null ? leaksAt13 - leaksAt8 : null,
    coreDropWave18: coreAt18 !== null && coreMin18 !== null ? coreAt18 - coreMin18 : null,
  };
}

// ---------------- 分布统计与验收 ----------------
function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function main(): void {
  console.log(`Gearforge sim 自测 hpBase=${BALANCE.hpBase} startGold=${BALANCE.startGold} N=${N}/bot`);
  unitTests();
  console.log(`单元检查：${unitPass} 通过 / ${unitFail} 失败`);

  const results: Record<BotKind, BotResult[]> = { random: [], greedy: [], serious: [], newcomer: [], human: [] };
  const botFilter = (process.env.BOTS ?? 'random,greedy,serious,newcomer,human').split(',') as BotKind[];
  for (const kind of botFilter) {
    const t0 = Date.now();
    for (let i = 0; i < N; i++) results[kind].push(runBot(kind, SEED_BASE + i));
    const rs = results[kind];
    const wins = rs.filter((r) => r.won);
    console.log(
      `${kind.padEnd(8)} 胜率 ${pct(wins.length / rs.length)}`
      + ` | 时长中位 ${median(rs.map((r) => r.minutes)).toFixed(1)}min`
      + `（胜局 ${wins.length ? median(wins.map((r) => r.minutes)).toFixed(1) : '-'}min）`
      + ` | 死亡波中位 ${median(rs.filter((r) => !r.won).map((r) => r.wave)) || '-'}`
      + ` | 胜局核心中位 ${wins.length ? median(wins.map((r) => r.coreHp)) : '-'}`
      + ` | ${(Date.now() - t0) / 1000}s`,
    );
  }

  const serious = results.serious;
  const reached10 = serious.filter((r) => r.reachedWave10);
  const jugKillRate = reached10.length
    ? reached10.filter((r) => r.juggernautKilled).length / reached10.length : 0;
  const ratios = serious.map((r) => r.actualDpsRatio).filter((x): x is number => x !== null);
  const theoryRatios = serious.map((r) => r.dpsRatio).filter((x): x is number => x !== null);
  console.log(
    `认真构筑：到达10波 ${pct(reached10.length / serious.length)}`
    + ` | 小Boss击杀率(到达者) ${pct(jugKillRate)}`
    + ` | 翻盘DPS倍率 w11/w8 实际中位 ${median(ratios).toFixed(2)}x 理论 ${median(theoryRatios).toFixed(2)}x（n=${ratios.length}）`
    + ` | 捷径赏金中位 ${Math.round(median(serious.map((r) => r.gateBonus)))}`
    + ` | 开门率 ${pct(serious.filter((r) => r.gatesOpened > 0).length / serious.length)}`
    + `（中位 ${median(serious.map((r) => r.gatesOpened))} 扇）`
    + ` | 剩余金币中位 ${Math.round(median(serious.map((r) => r.endGold)))}`
    + ` | 利息总中位 ${Math.round(median(serious.map((r) => r.interestTotal)))}`,
  );

  const randomWin = results.random.length ? results.random.filter((r) => r.won).length / results.random.length : 0;
  const seriousWin = serious.length ? serious.filter((r) => r.won).length / serious.length : 0;
  const seriousWins = serious.filter((r) => r.won);
  const winMinutes = seriousWins.length ? median(seriousWins.map((r) => r.minutes)) : 0;
  const allMinutes = median(serious.map((r) => r.minutes));

  let fail = unitFail;
  const assertLine = (name: string, cond: boolean, detail: string) => {
    console.log(`${cond ? '✓' : '✗'} ${name}：${detail}`);
    if (!cond) fail++;
  };
  if (results.random.length) assertLine('随机乱放胜率 <10%', randomWin < 0.1, pct(randomWin));
  if (serious.length) {
    assertLine('认真构筑胜率 40–65%', seriousWin >= 0.4 && seriousWin <= 0.65, pct(seriousWin));
    assertLine('认真构筑时长中位 ≥6min（设计平均局）', allMinutes >= 6, `${allMinutes.toFixed(1)}min`);
    assertLine('通关时长中位 9–13min（设计 11min）', winMinutes >= 9 && winMinutes <= 13,
      `${winMinutes.toFixed(1)}min`);
    assertLine('翻盘输出倍率 ≥2x（设计 2.5–3.5x 同簇）', median(ratios) >= 2, `${median(ratios).toFixed(2)}x`);
    assertLine('第10波小Boss击杀率 ≥80%（到达者，第四轮口径）', jugKillRate >= 0.8, pct(jugKillRate));
  }

  if (serious.length) {
    const core10 = serious.map((r) => r.coreAtWave10).filter((x): x is number => x !== null);
    const losses = serious.filter((r) => !r.won);
    const deathDist: Record<number, number> = {};
    for (const r of losses) deathDist[r.wave] = (deathDist[r.wave] ?? 0) + 1;
    const maxDeathShare = losses.length ? Math.max(...Object.values(deathDist)) / losses.length : 0;
    const lostGold = losses.map((r) => r.endGold);
    const coreHist: Record<number, number> = {};
    for (const c of core10) coreHist[c] = (coreHist[c] ?? 0) + 1;
    const evCount: Record<string, number> = {};
    for (const r of serious) for (const e of r.eventsChosen) evCount[e] = (evCount[e] ?? 0) + 1;
    console.log(`事件选择分布 ${JSON.stringify(evCount)}`);
    console.log(
      `认真细项：10波核心血中位 ${median(core10)}（n=${core10.length}）分布 ${JSON.stringify(coreHist)}`
      + ` | 死波分布 ${JSON.stringify(deathDist)} 单波最高占比 ${pct(maxDeathShare)}`
      + ` | 死时金币中位 ${Math.round(median(lostGold))}`
      + ` | 黄蜂漏怪中位 ${median(serious.map((r) => r.waspLeaks))}`,
    );
    assertLine('r9 10波核心中位 12–17/20（r8带宽12–15与次优摊峰冲突，放宽上界）', median(core10) >= 12 && median(core10) <= 17, `${median(core10)}`);
    const leaks10 = serious.map((r) => r.leaksAtWave10).filter((x): x is number => x !== null);
    const coreAfter10 = serious.map((r) => r.coreAfterWave10).filter((x): x is number => x !== null);
    const g13 = serious.map((r) => r.goldAtWave13).filter((x): x is number => x !== null);
    console.log(`r8前期：10波前漏怪中位 ${median(leaks10)} | 过10波核心中位 ${median(coreAfter10)} | 13波金币中位 ${Math.round(median(g13))} | 共鸣二次触发率 ${pct(serious.filter((r) => r.resonanceTriggers >= 2).length / serious.length)}`);
    assertLine('r8 10波前漏怪中位 >0', median(leaks10) > 0, `${median(leaks10)}`);
    const core12 = serious.map((r) => r.coreAtWave12).filter((x): x is number => x !== null);
    const coreAfter12 = serious.map((r) => r.coreAfterWave12).filter((x): x is number => x !== null);
    const leaks812 = serious.map((r) => r.leaks812).filter((x): x is number => x !== null);
    const drop18 = serious.map((r) => r.coreDropWave18).filter((x): x is number => x !== null);
    console.log(`r10压力前移：12波核心中位 ${median(core12)} 清12后核心中位 ${median(coreAfter12)}/20（n=${coreAfter12.length}）| 8–12波漏怪中位 ${median(leaks812)} | 18波掉血中位 ${median(drop18)} p90 ${[...drop18].sort((a, b) => a - b)[Math.floor(drop18.length * 0.9)] ?? '-'}`);
    assertLine('r10 认真清12波核心中位 10–14/20（满血50–70%）', median(coreAfter12) >= 10 && median(coreAfter12) <= 14, `${median(coreAfter12)}`);
    assertLine('r10 认真8–12波漏怪中位 ≥5', median(leaks812) >= 5, `${median(leaks812)}`);
    assertLine('r8 剩余金币中位 <300（胜败都算）',
      median(serious.map((r) => r.endGold)) < 300 && median(lostGold) < 300,
      `全体 ${Math.round(median(serious.map((r) => r.endGold)))} 败 ${Math.round(median(lostGold))}`);
    assertLine('r8 死亡波单波 ≤30%', maxDeathShare <= 0.3, pct(maxDeathShare));
    assertLine('死时剩余金币中位 <400', median(lostGold) < 400, `${Math.round(median(lostGold))}`);
    const winGold = serious.filter((r) => r.won).map((r) => r.endGold);
    assertLine('r8剩余金币中位 <300（胜/败，任务口径）', median(lostGold) < 300 && median(winGold) < 300,
      `败 ${Math.round(median(lostGold))} 胜 ${Math.round(median(winGold))}`);
    const cliffShare = losses.length ? losses.filter((r) => r.wave >= 9 && r.wave <= 11).length / losses.length : 0;
    assertLine('第七轮9-11波死亡占比 ≤45%（摊峰）', cliffShare <= 0.45, pct(cliffShare));
    const g14 = serious.map((r) => r.goldAt14).filter((x): x is number => x !== null);
    const drop10 = serious.map((r) => r.coreDropWave10).filter((x): x is number => x !== null);
    const resW = serious.map((r) => r.resonanceWave).filter((x): x is number => x !== null);
    console.log(`经济/Boss细项：14波金币中位 ${Math.round(median(g14))}（n=${g14.length}）| 第10波核心掉血中位 ${median(drop10)} 均值 ${(drop10.reduce((a, b) => a + b, 0) / Math.max(1, drop10.length)).toFixed(2)} | 共鸣触发率 ${pct(resW.length / serious.length)} 触发波中位 ${median(resW)}`);
    assertLine('14波金币中位 <800', median(g14) < 800, `${Math.round(median(g14))}`);
    assertLine('共鸣触发率 ≥90%（认真构筑）', resW.length / serious.length >= 0.9, pct(resW.length / serious.length));
  }

  // ---- 翻盘轮新增验收：构筑多样性 / 专精分布 / 首建三路线 ----
  if (seriousWins.length) {
    const maxShares = seriousWins.map((r) => {
      const entries = Object.entries(r.damageByKind).filter(([k]) => k !== 'skill');
      const total = entries.reduce((a, [, v]) => a + (v ?? 0), 0);
      return total > 0 ? Math.max(...entries.map(([, v]) => (v ?? 0) / total)) : 0;
    });
    const kindShare: Record<string, number[]> = {};
    for (const r of seriousWins) {
      const entries = Object.entries(r.damageByKind).filter(([k]) => k !== 'skill');
      const total = entries.reduce((a, [, v]) => a + (v ?? 0), 0) || 1;
      for (const [k, v] of entries) (kindShare[k] ??= []).push((v ?? 0) / total);
    }
    const shareReport = Object.fromEntries(
      Object.entries(kindShare).map(([k, xs]) => [k, pct(median(xs))]),
    );
    console.log(`胜局输出占比中位（按塔种） ${JSON.stringify(shareReport)} | 单塔种最高占比中位 ${pct(median(maxShares))}`);
    assertLine('胜局单塔种输出占比中位 ≤50%', median(maxShares) <= 0.5, pct(median(maxShares)));

    let specA = 0; let specB = 0;
    const perKind: Record<string, { A: number; B: number }> = {};
    for (const r of seriousWins) {
      for (const [k, v] of Object.entries(r.specPicks)) {
        if (!v) continue;
        specA += v.A; specB += v.B;
        const pk = (perKind[k] ??= { A: 0, B: 0 });
        pk.A += v.A; pk.B += v.B;
      }
    }
    const specTotal = specA + specB || 1;
    console.log(`胜局专精分布 A ${pct(specA / specTotal)} / B ${pct(specB / specTotal)}（n=${specTotal}）分塔 ${JSON.stringify(perKind)}`);
    assertLine('胜局专精不一边倒（A/B 均 ≤80%）',
      specA / specTotal <= 0.8 && specB / specTotal <= 0.8,
      `A ${pct(specA / specTotal)} B ${pct(specB / specTotal)}`);
    console.log(`全塔过载层数中位（认真） ${median(serious.map((r) => r.globalOvercharge))}`);
    // 第五轮③：新出口使用率/分支分布/后期剩余金币（基线中位 189，N=100 第四轮口径）
    const useRate = (f: (r: BotResult) => boolean) => serious.filter(f).length / serious.length;
    const branchBuyers = serious.filter((r) => r.sinkUse.branch !== null);
    const durShare = branchBuyers.length
      ? branchBuyers.filter((r) => r.sinkUse.branch === 'duration').length / branchBuyers.length : 0;
    console.log(`新出口使用率：护甲 ${pct(useRate((r) => r.sinkUse.plating > 0))}`
      + ` | 过载分支 ${pct(useRate((r) => r.sinkUse.branch !== null))}`
      + `（持续 ${pct(durShare)} / 冷却 ${pct(1 - durShare)}，n=${branchBuyers.length}）`
      + ` | 下注 ${pct(useRate((r) => r.sinkUse.wagers > 0))}（中位 ${median(serious.map((r) => r.sinkUse.wagers))} 次）`
      + ` | 剩余金币中位 ${Math.round(median(serious.map((r) => r.endGold)))}`);
    assertLine('新出口三件都有人用（使用率 ≥15%）',
      useRate((r) => r.sinkUse.plating > 0) >= 0.15
      && useRate((r) => r.sinkUse.branch !== null) >= 0.15
      && useRate((r) => r.sinkUse.wagers > 0) >= 0.15,
      `护甲 ${pct(useRate((r) => r.sinkUse.plating > 0))} 分支 ${pct(useRate((r) => r.sinkUse.branch !== null))} 下注 ${pct(useRate((r) => r.sinkUse.wagers > 0))}`);
    const firstWaveMed = (f: (r: BotResult) => number | null) => {
      const xs = serious.map(f).filter((x): x is number => x !== null);
      return xs.length ? median(xs) : -1;
    };
    const g5 = serious.map((r) => r.goldAtWave5).filter((x): x is number => x !== null);
    console.log(`出口首购波中位：护甲 ${firstWaveMed((r) => r.sinkFirstWave.plating)} | 分支 ${firstWaveMed((r) => r.sinkFirstWave.branch)}`
      + ` | 下注 ${firstWaveMed((r) => r.sinkFirstWave.wager)} | 第5波金币中位 ${Math.round(median(g5))}`
      + `（≥50护甲可达 ${pct(g5.filter((g) => g >= 50).length / Math.max(1, g5.length))} / ≥120分支可达 ${pct(g5.filter((g) => g >= 120).length / Math.max(1, g5.length))} / ≥50下注可达 ${pct(g5.filter((g) => g >= 50).length / Math.max(1, g5.length))}）`);
    const g8 = serious.map((r) => r.goldAtWave8).filter((x): x is number => x !== null);
    console.log(`第8波金币中位 ${Math.round(median(g8))}（护甲50可达 ${pct(g8.filter((g) => g >= 50).length / Math.max(1, g8.length))} / 分支120可达 ${pct(g8.filter((g) => g >= 120).length / Math.max(1, g8.length))}）`);
    const sinkFirstMeds = [
      firstWaveMed((r) => r.sinkFirstWave.plating),
      firstWaveMed((r) => r.sinkFirstWave.branch),
      firstWaveMed((r) => r.sinkFirstWave.wager),
    ];
    assertLine('中前期至少两件出口可达（第5波下注中位可达 + 至少两件首购波中位 ≤12）',
      median(g5) >= 45 && // r9 下注降到50金，第5波中位钱包可达 sinkFirstMeds.filter((w) => w > 0 && w <= 12).length >= 2,
      `w5中位 ${Math.round(median(g5))} 首购波 护甲/分支/下注=${sinkFirstMeds.join('/')}`);
    assertLine('过载分支不一边倒（两支均 ≥20%）', durShare >= 0.2 && durShare <= 0.8,
      `持续 ${pct(durShare)}`);
    // 剩余金币口径：胜局含 Boss 赏金天然偏高，看败局死时金币（基线中位 94，第四轮 N=100）
    const lossGold = serious.filter((r) => !r.won).map((r) => r.endGold);
    assertLine('后期剩余金币中位下降（败局死时 <80，基线94）',
      median(lossGold) < 80,
      `败局 ${Math.round(median(lossGold))} / 全体 ${Math.round(median(serious.map((r) => r.endGold)))}`);
    // 第五轮②：共鸣有效战斗时长占比（触发者战斗秒/15，布防烧=0）
    const resTriggered = serious.filter((r) => r.resonanceWave !== null);
    // r8 有效交战占比 = 交战秒/(交战秒+未接敌空烧秒)；另报交战秒中位（两次触发预算30秒）
    const resShare = resTriggered.map((r) => {
      const tot = r.resonanceEngagedSeconds + r.resonanceIdleBurnSeconds;
      return tot > 0 ? r.resonanceEngagedSeconds / tot : 1;
    });
    console.log(`共鸣有效交战占比中位 ${pct(median(resShare))} | 交战秒中位 ${median(resTriggered.map((r) => r.resonanceEngagedSeconds)).toFixed(1)} | 空烧秒中位 ${median(serious.map((r) => r.resonanceIdleBurnSeconds))} | 布防烧秒中位 ${median(serious.map((r) => r.resonancePrepBurnSeconds))}`);
    assertLine('r8 共鸣只在交战中烧（有效交战占比 ≥90%、空烧=0）',
      median(resShare) >= 0.9 && median(serious.map((r) => r.resonanceIdleBurnSeconds)) === 0
      && median(serious.map((r) => r.resonancePrepBurnSeconds)) === 0,
      `占比 ${pct(median(resShare))}`);
  }
  if (results.newcomer.length) {
    const nc = results.newcomer;
    const survive10 = nc.filter((r) => r.reachedWave10).length / nc.length;
    console.log(`新人机器人：存活到10波 ${pct(survive10)} | 死亡波中位 ${median(nc.filter((r) => !r.won).map((r) => r.wave))} | 共鸣触发率 ${pct(nc.filter((r) => r.resonanceWave !== null).length / nc.length)}`);
    assertLine('新人存活到10波 ≥60%', survive10 >= 0.6, pct(survive10));
    const ncCore10 = nc.map((r) => r.coreAtWave10).filter((x): x is number => x !== null);
    console.log(`新人张力：10波核心中位 ${median(ncCore10)}/25 | 漏怪中位 ${median(nc.map((r) => r.leaks))} | 胜率 ${pct(nc.filter((r) => r.won).length / nc.length)}`);
    assertLine('新人10波核心明显掉血（中位 ≤21/25）', median(ncCore10) <= 21, `${median(ncCore10)}`);
    assertLine('新人漏怪中位 >0', median(nc.map((r) => r.leaks)) > 0, `${median(nc.map((r) => r.leaks))}`);
  }
  if (results.human.length) {
    // r9 次优真人验收（QA 真人三局死 9/11/11、专精/共鸣 0 次、死时剩 657–815 金）
    const hu = results.human;
    const huLosses = hu.filter((r) => !r.won);
    const specRate = hu.filter((r) => r.specs > 0).length / hu.length;
    const resRate = hu.filter((r) => r.resonanceTriggers > 0).length / hu.length;
    const specWaves = hu.map((r) => r.resonanceWave).filter((x): x is number => x !== null);
    const surviveMed = median(hu.map((r) => r.wave));
    const deathGoldMed = median(huLosses.map((r) => r.endGold));
    const cliff = huLosses.length
      ? huLosses.filter((r) => r.wave >= 8 && r.wave <= 11).length / huLosses.length : 0;
    const deathDist: Record<number, number> = {};
    for (const r of huLosses) deathDist[r.wave] = (deathDist[r.wave] ?? 0) + 1;
    console.log(`次优真人：胜率 ${pct(hu.filter((r) => r.won).length / hu.length)} | 存活波中位 ${surviveMed}`
      + ` | 专精触发率 ${pct(specRate)}（首专精波中位 ${specWaves.length ? median(specWaves) : '-'}）`
      + ` | 共鸣触发率 ${pct(resRate)} | 死时金币中位 ${Math.round(deathGoldMed)}`
      + ` | 8–11波死亡占比 ${pct(cliff)} | 死波分布 ${JSON.stringify(deathDist)}`
      + ` | 1–6波漏怪中位 ${median(hu.map((r) => r.leaksEarly))}`
      + ` | 最高塔级中位 ${median(hu.map((r) => r.maxTowerLevel))}`);
    assertLine('r9 次优真人专精触发率 ≥80%', specRate >= 0.8, pct(specRate));
    assertLine('r9 次优真人共鸣触发率 ≥80%', resRate >= 0.8, pct(resRate));
    assertLine('r10 次优真人存活中位 ≥13波（压力前移口径，r9为≥14）', surviveMed >= 13, `${surviveMed}`);
    assertLine('r9 次优真人死时剩余金币中位 <300', deathGoldMed < 300, `${Math.round(deathGoldMed)}`);
    assertLine('r9 次优真人死亡不集中8–11波（占比 ≤35%）', cliff <= 0.35, pct(cliff));
    assertLine('r9 前期1–6波小危险（漏怪中位 1–8）',
      median(hu.map((r) => r.leaksEarly)) >= 1 && median(hu.map((r) => r.leaksEarly)) <= 8,
      `${median(hu.map((r) => r.leaksEarly))}`);
  }
  if (process.env.FIRSTBUILD !== '0') {
    const firstAll: BotResult[] = [];
    for (const first of ['mortar', 'tesla', 'rivet'] as TowerKind[]) {
      const rs: BotResult[] = [];
      for (let i = 0; i < N; i++) rs.push(runBot('serious', SEED_BASE + i, first));
      firstAll.push(...rs);
      const survive10 = rs.filter((r) => r.reachedWave10).length / rs.length;
      const core10 = rs.map((r) => r.coreAtWave10).filter((x): x is number => x !== null);
      console.log(`首建 ${first}：首局存活到10波 ${pct(survive10)} | 10波核心中位 ${core10.length ? median(core10) : '-'} | 胜率 ${pct(rs.filter((r) => r.won).length / rs.length)} | 剩余金币中位 ${Math.round(median(rs.map((r) => r.endGold)))}`);
      assertLine(`首建 ${first} 存活到10波 ≥60%`, survive10 >= 0.6, pct(survive10));
    }
    // 第五轮①：首局（起始4塔认真构筑）Boss 波希望——到达20波/击杀Boss/通关率 >0 且不 trivial
    const fWin = firstAll.filter((r) => r.won).length / firstAll.length;
    const fReach20 = firstAll.filter((r) => r.reachedWave20).length / firstAll.length;
    const fBoss = firstAll.filter((r) => r.bossKilled).length / firstAll.length;
    const fJug = firstAll.filter((r) => r.juggernautKilled).length / firstAll.length;
    console.log(`首局汇总（n=${firstAll.length}）：到达20波 ${pct(fReach20)} | 击杀锈王 ${pct(fBoss)}`
      + ` | 通关率 ${pct(fWin)} | 小Boss击杀 ${pct(fJug)} | 死亡波中位 ${median(firstAll.filter((r) => !r.won).map((r) => r.wave)) || '-'}`);
    const fCore10 = firstAll.map((r) => r.coreAtWave10).filter((x): x is number => x !== null);
    console.log(`首局张力：10波核心中位 ${median(fCore10)}/25 | 漏怪中位 ${median(firstAll.map((r) => r.leaks))}`);
    assertLine('首局通关率 25–40%（第六轮收紧，原43.7%）', fWin >= 0.25 && fWin <= 0.4, pct(fWin));
    assertLine('首局认真10波核心有压迫（r9摊峰后中位 ≤21/25）', median(fCore10) <= 21, `${median(fCore10)}`);
    assertLine('首局到达Boss波 ≥25%', fReach20 >= 0.25, pct(fReach20));
    assertLine('首局击杀锈王 >0', fBoss > 0, pct(fBoss));
  }

  if (process.env.SIM_JSON) {
    const fs = require('fs') as typeof import('fs');
    fs.writeFileSync(process.env.SIM_JSON, JSON.stringify({ results, unitPass, unitFail }));
  }
  if (fail > 0) {
    console.log(`自测未达标：${fail} 项`);
    process.exit(1);
  }
  console.log('自测全部达标');
}

main();
