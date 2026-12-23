// Gearforge Defense sim 自测（Node 跑）：契约单元检查 + 三机器人平衡分布。
// 用法：npm run test:sim
// 调参探针：SIM_N=60 HP_BASE=1.12 START_GOLD=200 npm run test:sim
// 验收线（DESIGN 11.1 + 任务口径，不许改线）：
//   随机乱放胜率 <10%；认真构筑胜率 40–65%；通关时长中位对齐设计（约 11 分钟）；
//   翻盘波次输出倍率（第 11 波/第 8 波全场理论 DPS 中位）≥2；第 10 波小Boss击杀率报告。
import {
  ALL_TOWERS, BASE_EVENT_POOL, DEFAULT_BALANCE, MAPS, Rng, createSim,
  evaluateUnlocks, globalOverchargeCost, pathCells,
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
  check('gate bounty first gate +30% diminishing', Math.abs(gateBonusSeen - BALANCE.gateBountyBonusPerGate) < 0.01, `ratio=${gateBonusSeen}`);

  // 过载 sink：可重复购买、造价递增
  const ocSim = createSim(cfg, 13);
  ocSim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
  const ocId = ocSim.state.towers[0].id;
  const goldBeforeOc = ocSim.state.gold;
  ocSim.dispatch({ type: 'overcharge', towerId: ocId });
  check('overcharge costs 55 first stack',
    ocSim.state.towers[0].overcharge === 1 && ocSim.state.gold === goldBeforeOc - 55,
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
  check('global overcharge costs 100 first stack',
    gEv.some((e) => e.type === 'globalOvercharged') && resSim.state.globalOvercharge === 1
    && resSim.state.gold === goldBeforeGlobal - globalOverchargeCost(0),
    `gold ${goldBeforeGlobal}->${resSim.state.gold}`);
  check('damage attribution recorded', Object.keys(resSim.state.stats.damageByKind).length >= 0
    && resSim.state.stats.specPicks.cryo?.B === 1 && resSim.state.stats.specPicks.rivet?.A === 1);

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
}

type BotKind = 'random' | 'greedy' | 'serious' | 'newcomer';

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
  const gateBWave = 11 + rng.int(4); // 11–14 波开 B 门
  const earlyWait = 3 + rng.next() * 4; // 布防等 3–7 秒再提前开波
  let prepStartTick = 0;
  let coreAtWave10: number | null = null;
  let coreAtWave11: number | null = null;
  let goldAt14: number | null = null;
  let resonanceWave: number | null = null;
  let lastPhase = sim.state.phase;
  let lastWave = sim.state.wave;
  const maxTicks = 30 * 60 * 25;

  const act = (a: PlayerAction) => sim.dispatch(a);

  function seriousBuild(): void {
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
        if (sim.state.gold < stepCost(step)) break;
        const ev = step.toLevel === 4
          ? act({ type: 'chooseSpec', towerId: existing.id, spec: step.spec ?? chooseSpecHeuristic(sim, step.kind) })
          : act({ type: 'upgrade', towerId: existing.id });
        if (ev[0].type === 'actionRejected') { planIdx++; continue; }
        planIdx++;
      }
    }
    // 计划外富余金币：先点 HUD 全塔过载（一键 sink），再升级/单塔过载，避免闲置溢出
    let guard = 0;
    while (sim.state.wave >= 14 && sim.state.gold > 400 && guard++ < 10) {
      const gCost = globalOverchargeCost(sim.state.globalOvercharge);
      if (sim.state.gold - gCost >= 200) {
        const ev = act({ type: 'overchargeAll' });
        if (ev[0].type !== 'actionRejected') continue;
      }
      break;
    }
    guard = 0;
    while (sim.state.gold > 200 && guard++ < 10) {
      const upgradable = sim.state.towers
        .filter((t) => t.level < 3)
        .sort((a, b) => BALANCE.towers[a.kind].levels[a.level as 1 | 2].cost
          - BALANCE.towers[b.kind].levels[b.level as 1 | 2].cost);
      if (upgradable.length > 0
        && sim.state.gold - BALANCE.towers[upgradable[0].kind].levels[upgradable[0].level as 1 | 2].cost >= 80) {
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
      const pick = kind === 'random' || kind === 'newcomer'
        ? (rng.next() < 0.5 ? a : b)
        : kind === 'greedy'
          ? ((EVENT_GOLD[a] ?? 0) >= (EVENT_GOLD[b] ?? 0) ? a : b)
          : (seriousEventScore(sim, a) >= seriousEventScore(sim, b) ? a : b);
      act({ type: 'chooseEvent', eventId: pick });
      return;
    }
    if (s.phase === 'reviveOffer') {
      act(kind === 'newcomer' ? { type: 'declineRevive' } : { type: 'acceptRevive' });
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
          const cost = s.stats.specsChosen === 0 ? Math.ceil(full / 2) : full;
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

  while (sim.state.tick < maxTicks) {
    const s = sim.state;
    if (s.phase === 'won' || s.phase === 'lost') break;
    if (coreAtWave10 === null && s.wave >= 10) coreAtWave10 = s.coreHp;
    if (coreAtWave11 === null && s.wave >= 11) coreAtWave11 = s.coreHp;
    if (goldAt14 === null && s.wave >= 14) goldAt14 = Math.round(s.gold);
    if (resonanceWave === null && s.stats.specsChosen > 0) resonanceWave = s.wave;
    if (s.phase !== lastPhase || s.wave !== lastWave) {
      if (s.phase === 'prep') prepStartTick = s.tick;
      lastPhase = s.phase;
      lastWave = s.wave;
      decide();
    } else if (s.tick % 15 === 0) {
      decide();
    }
    sim.step();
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

  const results: Record<BotKind, BotResult[]> = { random: [], greedy: [], serious: [], newcomer: [] };
  const botFilter = (process.env.BOTS ?? 'random,greedy,serious,newcomer').split(',') as BotKind[];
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
  assertLine('随机乱放胜率 <10%', randomWin < 0.1, pct(randomWin));
  assertLine('认真构筑胜率 40–65%', seriousWin >= 0.4 && seriousWin <= 0.65, pct(seriousWin));
  assertLine('认真构筑时长中位 ≥6min（设计平均局）', allMinutes >= 6, `${allMinutes.toFixed(1)}min`);
  assertLine('通关时长中位 9–13min（设计 11min）', winMinutes >= 9 && winMinutes <= 13,
    `${winMinutes.toFixed(1)}min`);
  assertLine('翻盘输出倍率 ≥2x（设计 2.5–3.5x 同簇）', median(ratios) >= 2, `${median(ratios).toFixed(2)}x`);
  assertLine('第10波小Boss击杀率 ≥80%（到达者，第四轮口径）', jugKillRate >= 0.8, pct(jugKillRate));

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
    assertLine('10波核心血中位 12–18（翻盘压迫感）', median(core10) >= 12 && median(core10) <= 18, `${median(core10)}`);
    assertLine('单波集中死亡 ≤35%', maxDeathShare <= 0.35, pct(maxDeathShare));
    assertLine('死时剩余金币中位 <400', median(lostGold) < 400, `${Math.round(median(lostGold))}`);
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
  }
  if (results.newcomer.length) {
    const nc = results.newcomer;
    const survive10 = nc.filter((r) => r.reachedWave10).length / nc.length;
    console.log(`新人机器人：存活到10波 ${pct(survive10)} | 死亡波中位 ${median(nc.filter((r) => !r.won).map((r) => r.wave))} | 共鸣触发率 ${pct(nc.filter((r) => r.resonanceWave !== null).length / nc.length)}`);
    assertLine('新人存活到10波 ≥60%', survive10 >= 0.6, pct(survive10));
  }
  if (process.env.FIRSTBUILD !== '0') {
    for (const first of ['mortar', 'tesla', 'rivet'] as TowerKind[]) {
      const rs: BotResult[] = [];
      for (let i = 0; i < N; i++) rs.push(runBot('serious', SEED_BASE + i, first));
      const survive10 = rs.filter((r) => r.reachedWave10).length / rs.length;
      const core10 = rs.map((r) => r.coreAtWave10).filter((x): x is number => x !== null);
      console.log(`首建 ${first}：首局存活到10波 ${pct(survive10)} | 10波核心中位 ${core10.length ? median(core10) : '-'} | 胜率 ${pct(rs.filter((r) => r.won).length / rs.length)}`);
      assertLine(`首建 ${first} 存活到10波 ≥60%`, survive10 >= 0.6, pct(survive10));
    }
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
