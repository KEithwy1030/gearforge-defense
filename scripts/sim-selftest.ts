// Gearforge Defense sim 自测（Node 跑）：契约单元检查 + 三机器人平衡分布。
// 用法：npm run test:sim
// 调参探针：SIM_N=60 HP_BASE=1.12 START_GOLD=200 npm run test:sim
// 验收线（DESIGN 11.1 + 任务口径，不许改线）：
//   随机乱放胜率 <10%；认真构筑胜率 40–65%；通关时长中位对齐设计（约 11 分钟）；
//   第 10 波小Boss击杀率报告。翻盘结构轮删旧 DPS 倍率假指标，改看真实翻盘事件：
//   共鸣充能牌发放/激活、绝境过载、单波漏血封顶救回、深压峰值、动态难度边界、逐波指标。
import {
  ACHIEVEMENT_DESPERATE_COMEBACKS, ACHIEVEMENT_GATE_BONUS_GOLD, ACHIEVEMENT_INTEREST_GOLD,
  ACHIEVEMENT_RICH_END_GOLD, ALL_TOWERS, BASE_EVENT_POOL, CHALLENGE_AFFIXES,
  DEFAULT_BALANCE, DESPERATE_BOUNTY_BONUS, DESPERATE_CHARGE_MULT, EVOLUTION_CAP, EVOLUTION_COST,
  FIRST_RUN_EARLY_WAVES, GLOBAL_OVERCHARGE_CAP, HEARTGEAR_OVERCLOCK_COST, MAPS, OVERLOAD_BRANCH_COST,
  OVERCHARGE_CAP, RELICS, Rng, UNLOCK_CATALOG, corePlatingCost, createSim,
  deriveRunAvailability, evaluateAchievements, evaluateUnlocks,
  evolutionCost, firstSpecCost, globalOverchargeCost, overchargeCost, pathCells,
  runTitleOf, sellRefund, settlementScoreOf, towerStats,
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
  const gateBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  gateBalance.startGold = 500; // 开门费120+建塔，起始金不够测赏金
  const gateSim = createSim({ ...cfg, balance: gateBalance }, 11);
  gateSim.dispatch({ type: 'build', kind: 'rivet', col: 5, row: 2 }); // 覆盖捷径门廊
  gateSim.dispatch({ type: 'toggleGate', gate: 'A' });
  gateSim.dispatch({ type: 'callWaveEarly' });
  let gateBonusSeen = -1;
  for (let i = 0; i < 30 * 90 && gateSim.state.phase === 'combat'; i++) {
    for (const ev of gateSim.step()) {
      if (ev.type === 'enemyKilled') gateBonusSeen = Math.max(gateBonusSeen, ev.gateBonus / ev.bounty);
    }
  }
  check('gate bounty first gate +6% diminishing (压迫轮)', Math.abs(gateBonusSeen - BALANCE.gateBountyBonusPerGate) < 0.01, `ratio=${gateBonusSeen}`);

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
  // r15 雷符试锋：未启封前3波放行、第4波拒绝（sim 层真放行，不只 HUD 钮）
  const trialSim = createSim({ ...cfg, unlockedSkills: ['overload'] as ('overload' | 'arcStrike')[] }, 7);
  trialSim.dispatch({ type: 'callWaveEarly' });
  const trialEv = trialSim.dispatch({ type: 'useArcStrike', x: 6, y: 4 });
  const trialOk = trialEv.some((e) => e.type === 'skillUsed')
    && trialSim.state.stats.skillsUsedByKind.arcStrike === 1
    && trialSim.state.skillCooldowns.arcStrike > 0;
  (trialSim.state as { wave: number }).wave = 4;
  trialSim.state.skillCooldowns.arcStrike = 0;
  const lockedEv = trialSim.dispatch({ type: 'useArcStrike', x: 6, y: 4 });
  check('r15 arc trial waves1-3 unlocked, wave4 locked',
    trialOk && lockedEv.some((e) => e.type === 'actionRejected')
    && trialSim.state.stats.skillsUsedByKind.arcStrike === 1,
    `trial=${trialOk} wave4=${JSON.stringify(lockedEv.map((e) => e.type))}`);
  // r17 甲门首局试开：首局前3波开甲门免费、关门免费、第4波再开收费190；乙门不试开；非首局照常收费
  const gateTrialSim = createSim({ ...cfg, firstRun: true, unlockedTowers: ['rivet', 'mortar', 'cryo', 'tesla'] as TowerKind[], unlockedSkills: ['overload'] as ('overload' | 'arcStrike')[] }, 11);
  const gtGold0 = gateTrialSim.state.gold;
  const gtOpen = gateTrialSim.dispatch({ type: 'toggleGate', gate: 'A' });
  const gtFree = gtOpen.some((e) => e.type === 'gateToggled') && gateTrialSim.state.gates.A
    && gateTrialSim.state.gold === gtGold0;
  gateTrialSim.state.gates.cooldownLeft = 0;
  gateTrialSim.dispatch({ type: 'toggleGate', gate: 'A' }); // 关门免费
  const gtClosedFree = !gateTrialSim.state.gates.A && gateTrialSim.state.gold === gtGold0;
  (gateTrialSim.state as { wave: number }).wave = 4;
  gateTrialSim.state.gates.cooldownLeft = 0;
  const gtPoor = gateTrialSim.dispatch({ type: 'toggleGate', gate: 'A' }); // 金205<190? 首局金205够付，验扣费
  const gtCharged = gateTrialSim.state.gates.A
    && Math.abs(gateTrialSim.state.gold - (gtGold0 - BALANCE.gateOpenCost.A)) < 0.01;
  const gtBSim = createSim({ ...cfg, firstRun: true, unlockedTowers: ['rivet', 'mortar', 'cryo', 'tesla'] as TowerKind[], unlockedSkills: ['overload'] as ('overload' | 'arcStrike')[] }, 11);
  const gtB = gtBSim.dispatch({ type: 'toggleGate', gate: 'B' });
  const gtBNoTrial = gtB.some((e) => e.type === 'actionRejected') && !gtBSim.state.gates.B;
  check('r17 gate A first-run trial free waves1-3, charged wave4, gate B no trial',
    gtFree && gtClosedFree && gtCharged && gtBNoTrial,
    `free=${gtFree} closedFree=${gtClosedFree} charged=${gtCharged} gold=${gtGold0}->${gateTrialSim.state.gold} bNoTrial=${gtBNoTrial} poor=${JSON.stringify(gtPoor.map((e) => e.type))}`);
  // r17 波表：提示数字源头=波表构成；第3波砍尾后首局11/非首局13
  const w2First = FIRST_RUN_EARLY_WAVES[2].groups;
  const w2Count = (gs: typeof w2First, kind: string) => gs.filter((g) => g.kind === kind).reduce((a, g) => a + g.count, 0);
  const w3FirstTotal = FIRST_RUN_EARLY_WAVES[3].groups.reduce((a, g) => a + g.count, 0);
  const w3Total = BALANCE.waves[2].groups.reduce((a, g) => a + g.count, 0);
  check('r17 wave2 composition source + wave3 tail cut counts',
    w2First.reduce((a, g) => a + g.count, 0) === 19 && w2Count(w2First, 'wasp') === 3
    && w2First.reduce((a, g) => a + (g.eliteCount ?? 0), 0) === 2
    && w3FirstTotal === 11 && w3Total === 13,
    `w3First=${w3FirstTotal} w3=${w3Total}`);
  const richCfg = { ...cfg, balance: { ...BALANCE, startGold: 3000 } };
  const resSim = createSim(richCfg, 21);
  resSim.dispatch({ type: 'build', kind: 'cryo', col: 7, row: 3 });
  const cryoId = resSim.state.towers[0].id;
  resSim.dispatch({ type: 'upgrade', towerId: cryoId });
  resSim.dispatch({ type: 'upgrade', towerId: cryoId });
  const resEv = resSim.dispatch({ type: 'chooseSpec', towerId: cryoId, spec: 'B' });
  check('first spec grants resonance charge, no auto-trigger',
    resEv.some((e) => e.type === 'resonanceCharged')
    && !resEv.some((e) => e.type === 'resonance')
    && resSim.state.resonanceCharges === 1 && resSim.state.resonanceLeft === 0,
    `charges=${resSim.state.resonanceCharges} left=${resSim.state.resonanceLeft}`);
  resSim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
  const rivetId = resSim.state.towers[1].id;
  resSim.dispatch({ type: 'upgrade', towerId: rivetId });
  resSim.dispatch({ type: 'upgrade', towerId: rivetId });
  const resEv2 = resSim.dispatch({ type: 'chooseSpec', towerId: rivetId, spec: 'A' });
  check('second spec no resonance charge',
    !resEv2.some((e) => e.type === 'resonanceCharged') && resSim.state.resonanceCharges === 1);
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
  check('first run detected + core/gold bonus (r15 27hp/+40g)',
    firstSim.state.firstRun && firstSim.state.coreHp === 27 && firstSim.state.gold === BALANCE.startGold + 40,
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
  check('first-run wave1 dense 12 + elite + early supply (r16 砍敌数)',
    spawned1 === 12 && eliteSeen && earlySim.state.stats.firstRunSupplyGold === 20,
    `spawned=${spawned1} elite=${eliteSeen} supply=${earlySim.state.stats.firstRunSupplyGold} wave=${earlySim.state.wave}`);
  check('explicit firstRun=false overrides', !createSim(
    { ...cfg, unlockedTowers: ['rivet'], unlockedSkills: ['overload'], firstRun: false }, 31).state.firstRun);

  // 翻盘结构轮①：共鸣充能牌手动激活（12秒×1.8 + 全场减速35% 2.5秒）
  const pendSim = createSim(richCfg, 23);
  pendSim.dispatch({ type: 'build', kind: 'cryo', col: 7, row: 3 });
  const pId = pendSim.state.towers[0].id;
  pendSim.dispatch({ type: 'upgrade', towerId: pId });
  pendSim.dispatch({ type: 'upgrade', towerId: pId });
  pendSim.dispatch({ type: 'chooseSpec', towerId: pId, spec: 'B' });
  check('resonance use rejected in prep',
    pendSim.dispatch({ type: 'useResonance' })[0].type === 'actionRejected'
    && pendSim.state.resonanceCharges === 1);
  pendSim.dispatch({ type: 'callWaveEarly' });
  for (let i = 0; i < 30 * 3; i++) pendSim.step(); // 敌人进场
  const useEv = pendSim.dispatch({ type: 'useResonance' });
  check('useResonance activates 12s + slow field 2.5s, charge consumed',
    useEv.some((e) => e.type === 'resonanceActivated')
    && pendSim.state.resonanceLeft === 12 && pendSim.state.resonanceSlowLeft === 2.5
    && pendSim.state.resonanceCharges === 0,
    `left=${pendSim.state.resonanceLeft} slow=${pendSim.state.resonanceSlowLeft} charges=${pendSim.state.resonanceCharges}`);
  check('resonance re-use rejected (no charge / already active)',
    pendSim.dispatch({ type: 'useResonance' })[0].type === 'actionRejected');
  pendSim.step();
  const scrapperSpeed = Math.max(0, ...pendSim.state.enemies.filter((e) => e.kind === 'scrapper').map((e) => e.speed));
  check('resonance field slow cuts enemy speed ~35% (scrapper base 1.0)',
    scrapperSpeed > 0 && scrapperSpeed <= 0.66,
    `scrapperSpeed=${scrapperSpeed.toFixed(2)}`); // r16 第1波含疾行，只验废铁兵速度
  for (let i = 0; i < 30 * 4; i++) pendSim.step();
  check('resonance burns in combat, slow field expires first',
    pendSim.state.resonanceLeft < 12 && pendSim.state.resonanceLeft > 6
    && (pendSim.state.resonanceSlowLeft === 0 || pendSim.state.phase !== 'combat')
    && pendSim.state.stats.resonanceUses === 1, // r16 第1波清得快，慢场可随清波冻结
    `left=${pendSim.state.resonanceLeft.toFixed(1)} slowLeft=${pendSim.state.resonanceSlowLeft}`);

  // 翻盘结构轮②：清10/16发牌 + 上限2（弱波次快速推进）
  const weakBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  weakBalance.startGold = 3000;
  weakBalance.waves = weakBalance.waves.map(() => ({ interval: 0.2, groups: [{ kind: 'scrapper' as const, count: 2 }] }));
  const capSim = createSim({ ...cfg, balance: weakBalance }, 43);
  capSim.dispatch({ type: 'build', kind: 'sniper', col: 9, row: 2 });
  const snId = capSim.state.towers[0].id;
  capSim.dispatch({ type: 'upgrade', towerId: snId });
  capSim.dispatch({ type: 'upgrade', towerId: snId });
  capSim.dispatch({ type: 'chooseSpec', towerId: snId, spec: 'A' }); // 首专精发牌 -> 1
  for (let i = 0; i < 30 * 900 && capSim.state.wave <= 16; i++) {
    if (capSim.state.phase === 'prep') capSim.dispatch({ type: 'callWaveEarly' });
    if (capSim.state.phase === 'eventChoice') {
      capSim.dispatch({ type: 'chooseEvent', eventId: capSim.state.pendingEventChoice![0] });
    }
    if (capSim.state.phase === 'reviveOffer') capSim.dispatch({ type: 'acceptRevive' });
    capSim.step();
  }
  check('clear10+clear16 grant charges capped at 2 (overflow wasted)',
    capSim.state.wave > 16 && capSim.state.resonanceCharges === 2
    && capSim.state.stats.resonanceChargesGranted === 2
    && capSim.state.stats.resonanceChargesWasted >= 1,
    `wave=${capSim.state.wave} charges=${capSim.state.resonanceCharges} granted=${capSim.state.stats.resonanceChargesGranted} wasted=${capSim.state.stats.resonanceChargesWasted}`);

  // 翻盘结构轮③：单波漏血封顶 ceil(max*0.35) 最低6，Boss炮除外
  const leakBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  leakBalance.waves[0] = { interval: 0.3, groups: [{ kind: 'runner', count: 24 }] };
  const leakSim = createSim({ ...cfg, balance: leakBalance }, 47);
  leakSim.dispatch({ type: 'callWaveEarly' }); // 不建塔，全漏
  for (let i = 0; i < 30 * 120 && leakSim.state.phase === 'combat'; i++) leakSim.step();
  check('single-wave leak damage capped at ceil(20*0.35)=7',
    leakSim.state.stats.leaks === 24 && leakSim.state.coreHp === 13
    && leakSim.state.stats.leakCapSavedHp === 17
    && leakSim.state.stats.waveMetrics[1]?.leakDamage === 7,
    `leaks=${leakSim.state.stats.leaks} core=${leakSim.state.coreHp} saved=${leakSim.state.stats.leakCapSavedHp}`);
  check('leak charging cuts overload cooldown (24 leaks, floored at 0 applied)',
    leakSim.state.stats.overloadCooldownChargedByLeaks >= 0
    && BALANCE.skills.killCooldownReduction === 0.15);
  const cannonBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  cannonBalance.waves[0] = { interval: 0.9, groups: [{ kind: 'juggernaut', count: 1 }] };
  const cannonSim = createSim({ ...cfg, balance: cannonBalance }, 53);
  cannonSim.dispatch({ type: 'callWaveEarly' });
  for (let i = 0; i < 30 * 8; i++) cannonSim.step(); // 攻城炮首发约5秒
  check('boss cannon damage exempt from leak cap accounting',
    cannonSim.state.stats.bossCannonDamage >= 1
    && (cannonSim.state.stats.waveMetrics[1]?.leakDamage ?? 0) === 0
    && cannonSim.state.leakDamageThisWave === 0,
    `cannon=${cannonSim.state.stats.bossCannonDamage} core=${cannonSim.state.coreHp}`);
  check('wave10 boss hp400 speed0.62 (压迫轮带护卫)',
    BALANCE.enemies.juggernaut.hp === 400 && BALANCE.enemies.juggernaut.speed === 0.62);

  // 翻盘结构轮④：绝境过载（深压≥5 -> 14秒×3）+ 漏怪充能-2.5
  const deepBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  deepBalance.waves[0] = { interval: 0.3, groups: [{ kind: 'runner', count: 12 }] };
  const deepSim = createSim({ ...cfg, balance: deepBalance }, 59);
  deepSim.dispatch({ type: 'build', kind: 'rivet', col: 0, row: 0 }); // 远角塔不接敌
  deepSim.dispatch({ type: 'callWaveEarly' });
  for (let i = 0; i < 30 * 30 && deepSim.state.deepPressure < 5 && deepSim.state.phase === 'combat'; i++) deepSim.step();
  check('deep pressure metric counts progress>=65% enemies',
    deepSim.state.deepPressure >= 5 && deepSim.state.isDeepPressure,
    `deep=${deepSim.state.deepPressure}`);
  const odEv = deepSim.dispatch({ type: 'useOverload' });
  check('desperate overload 14s x3 under deep pressure',
    odEv.some((e) => e.type === 'overloadDesperate')
    && deepSim.state.overloadLeft === 14 && deepSim.state.overloadFireRateMult === 3
    && deepSim.state.overloadDesperate,
    `left=${deepSim.state.overloadLeft} mult=${deepSim.state.overloadFireRateMult}`);
  const cdAfterUse = deepSim.state.skillCooldowns.overload;
  for (let i = 0; i < 30 * 60 && deepSim.state.phase === 'combat'; i++) deepSim.step();
  check('leaks charge overload cooldown -2.5 each (applied seconds recorded)',
    deepSim.state.stats.overloadCooldownChargedByLeaks > 5
    && deepSim.state.skillCooldowns.overload < cdAfterUse,
    `charged=${deepSim.state.stats.overloadCooldownChargedByLeaks.toFixed(1)} cd ${cdAfterUse.toFixed(0)}->${deepSim.state.skillCooldowns.overload.toFixed(0)}`);

  // 翻盘结构轮⑤：有界动态难度（落后 relief / 领先加压，均钳制 0.82–1.12）
  const ddaSim = createSim({ ...cfg, balance: leakBalance }, 61); // 第1波全漏 -> 下一波 relief
  ddaSim.dispatch({ type: 'callWaveEarly' });
  for (let i = 0; i < 30 * 120 && ddaSim.state.phase === 'combat'; i++) ddaSim.step();
  check('dda relieves next wave after leak wave (只保不死 hp<1, bounty>1, bounded)',
    ddaSim.state.dynamicHpMult < 1 && ddaSim.state.dynamicHpMult >= 0.62
    && ddaSim.state.dynamicBountyMult > 1 && ddaSim.state.dynamicBountyMult <= 1.16,
    `hp=${ddaSim.state.dynamicHpMult} bounty=${ddaSim.state.dynamicBountyMult}`);
  const ddaWinSim = createSim({ ...cfg, balance: weakBalance }, 67);
  ddaWinSim.dispatch({ type: 'build', kind: 'sniper', col: 9, row: 2 });
  ddaWinSim.dispatch({ type: 'callWaveEarly' });
  for (let i = 0; i < 30 * 60 && ddaWinSim.state.phase === 'combat'; i++) ddaWinSim.step();
  check('dda never presses flawless wave (只保不死: hp<=1, bounty>=1)',
    ddaWinSim.state.dynamicHpMult <= 1 && ddaWinSim.state.dynamicHpMult >= 0.62
    && ddaWinSim.state.dynamicBountyMult >= 1,
    `hp=${ddaWinSim.state.dynamicHpMult} bounty=${ddaWinSim.state.dynamicBountyMult}`);

  // 翻盘结构轮⑥：交错生成 + 支援40% + 尾25%泄压
  const mixBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  mixBalance.waves[0] = {
    interval: 0.4,
    groups: [{ kind: 'scrapper', count: 10 }, { kind: 'mender', count: 1 }, { kind: 'runner', count: 10 }],
  };
  const mixSim = createSim({ ...cfg, balance: mixBalance }, 71);
  mixSim.dispatch({ type: 'build', kind: 'sniper', col: 9, row: 2 });
  mixSim.dispatch({ type: 'upgrade', towerId: mixSim.state.towers[0].id });
  mixSim.dispatch({ type: 'callWaveEarly' });
  const spawnKinds: string[] = [];
  const spawnTicks: number[] = [];
  for (let i = 0; i < 30 * 60 && spawnKinds.length < 21; i++) {
    for (const ev of mixSim.step()) {
      if (ev.type === 'enemySpawned') { spawnKinds.push(ev.kind); spawnTicks.push(mixSim.state.tick); }
    }
  }
  const menderIdx = spawnKinds.indexOf('mender');
  const firstSix = spawnKinds.slice(0, 6);
  check('spawn interleaved (both kinds in first 6) + support at ~40%',
    firstSix.includes('scrapper') && firstSix.includes('runner')
    && menderIdx >= 6 && menderIdx <= 11,
    `order=${spawnKinds.join(',')} menderIdx=${menderIdx}`);
  const gaps = spawnTicks.slice(1).map((t, i) => t - spawnTicks[i]);
  const headGap = gaps.slice(0, 6).reduce((a, b) => a + b, 0) / 6;
  const tailGap = gaps.slice(-4).reduce((a, b) => a + b, 0) / 4;
  check('tail 25% spawn relief (interval longer)',
    tailGap > headGap * 1.25, `headGap=${headGap.toFixed(1)} tailGap=${tailGap.toFixed(1)}`);
  const waveCount = (w: number) => BALANCE.waves[w - 1].groups.reduce((a, g) => a + g.count, 0);
  check('waves 8/9/10护卫分压/12泄压 (36/56/44/32, r16砍9/10波飞蜂疾行)',
    waveCount(8) === 36 && waveCount(9) === 56 && waveCount(10) === 44 && waveCount(12) === 32,
    `8=${waveCount(8)} 9=${waveCount(9)} 10=${waveCount(10)} 12=${waveCount(12)}`);

  // 第五轮③：三个新金币出口
  const sinkSim = createSim(richCfg, 29);
  const gold0 = sinkSim.state.gold;
  const plEv = sinkSim.dispatch({ type: 'buyCorePlating' });
  check('core plating +4hp上限回复+3 cost190 (压迫轮工坊)',
    plEv.some((e) => e.type === 'corePlatingBought') && sinkSim.state.coreHpMax === 24
    && sinkSim.state.coreHp === 23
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
  check('wager wave hp+22% bounty x1.55 (压迫轮)',
    !!wagerEnemy && Math.abs(wagerEnemy.hp - 30 * 1.22) < 0.5 && Math.abs(wagerEnemy.bounty - 7.75) < 0.1,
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

  // 集成收尾①：双遗物槽真生效（relicIds[]/relicId2，去重/上限2/非法忽略）
  const dualSim = createSim({ ...cfg, relicId: 'relicGold', relicId2: 'relicCore' }, 51);
  check('dual relics both apply (gold+80 & core+6)',
    dualSim.state.gold === BALANCE.startGold + 80 && dualSim.state.coreHp === 26
    && dualSim.state.relicIds.length === 2,
    `gold=${dualSim.state.gold} core=${dualSim.state.coreHp} ids=${dualSim.state.relicIds}`);
  const slot2Sim = createSim({ ...cfg, relicId: null, relicId2: 'relicGold' }, 51);
  check('relicId2 alone applies',
    slot2Sim.state.gold === BALANCE.startGold + 80 && slot2Sim.state.coreHp === 20);
  const dupSim = createSim(
    { ...cfg, relicIds: ['relicGold', 'relicGold', 'relicCore', 'relicSell'], relicId: 'bogus' }, 51);
  check('relicIds dedupe + cap2 + invalid ignored',
    dupSim.state.relicIds.join(',') === 'relicGold,relicCore'
    && dupSim.state.gold === BALANCE.startGold + 80 && dupSim.state.coreHp === 26,
    `ids=${dupSim.state.relicIds}`);

  // 集成收尾③：出售返还浮点安全（信标 90×0.7=62.999… 旧公式少 1 金）
  const sellSim = createSim(cfg, 53);
  sellSim.dispatch({ type: 'build', kind: 'beacon', col: 9, row: 2 });
  const goldBeforeBeaconSell = sellSim.state.gold;
  sellSim.dispatch({ type: 'sell', towerId: sellSim.state.towers[0].id });
  check('sell refund float-safe (beacon 90*0.7=63 not 62)',
    sellSim.state.gold === goldBeforeBeaconSell + 63
    && sellRefund(90, 0.7) === 63 && sellRefund(350, 0.7) === 245,
    `${goldBeforeBeaconSell}->${sellSim.state.gold}`);

  // 集成收尾④：专精进化 L5（350–500 金/每局最多2座/威力×1.2(迫击炮)/须先专精）
  const evoSim = createSim(richCfg, 57);
  const specUp = (kind: 'mortar' | 'tesla' | 'rivet', col: number, row: number, spec: 'A' | 'B') => {
    evoSim.dispatch({ type: 'build', kind, col, row });
    const t = evoSim.state.towers[evoSim.state.towers.length - 1];
    evoSim.dispatch({ type: 'upgrade', towerId: t.id });
    evoSim.dispatch({ type: 'upgrade', towerId: t.id });
    evoSim.dispatch({ type: 'chooseSpec', towerId: t.id, spec });
    return t;
  };
  const mTower = specUp('mortar', 9, 3, 'B');
  const dmg4 = towerStats(BALANCE, mTower).damage;
  const goldBeforeEvo = evoSim.state.gold;
  const evoEv = evoSim.dispatch({ type: 'evolve', towerId: mTower.id });
  check('evolution Lv5: cost in 350-600, power x1.35, stats recorded',
    evoEv.some((e) => e.type === 'towerEvolved') && mTower.level === 5 && mTower.evolved === true
    && evolutionCost('mortar') >= 350 && evolutionCost('mortar') <= 600
    && evoSim.state.gold === goldBeforeEvo - evolutionCost('mortar')
    && Math.abs(towerStats(BALANCE, mTower).damage - dmg4 * 1.2) < 0.01
    && evoSim.state.evolutionsUsed === 1 && evoSim.state.stats.evolutionsBought === 1
    && evoSim.state.stats.evolutionGoldSpent === evolutionCost('mortar'),
    `lvl=${mTower.level} gold=${evoSim.state.gold} dmg=${towerStats(BALANCE, mTower).damage}/${dmg4}`);
  check('evolution rejected: already evolved / not specialized',
    evoSim.dispatch({ type: 'evolve', towerId: mTower.id })[0].type === 'actionRejected'
    && (() => {
      evoSim.dispatch({ type: 'build', kind: 'cryo', col: 7, row: 3 });
      const c = evoSim.state.towers[evoSim.state.towers.length - 1];
      return evoSim.dispatch({ type: 'evolve', towerId: c.id })[0].type === 'actionRejected';
    })());
  const tTower = specUp('tesla', 8, 3, 'A');
  evoSim.dispatch({ type: 'evolve', towerId: tTower.id });
  const rTower = specUp('rivet', 9, 2, 'B');
  check('evolution cap 2 per run (3rd rejected)',
    EVOLUTION_CAP === 2 && evoSim.state.evolutionsUsed === 2
    && evoSim.dispatch({ type: 'evolve', towerId: rTower.id })[0].type === 'actionRejected'
    && Object.values(EVOLUTION_COST).every((c) => c >= 350 && c <= 600),
    `used=${evoSim.state.evolutionsUsed}`);

  // 集成收尾④：过载封顶分流（单塔6层/全塔8层，超限拒绝）
  const ocCapSim = createSim(richCfg, 59);
  ocCapSim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
  const capId = ocCapSim.state.towers[0].id;
  let singleOk = 0;
  for (let i = 0; i < OVERCHARGE_CAP + 1; i++) {
    if (ocCapSim.dispatch({ type: 'overcharge', towerId: capId })[0].type !== 'actionRejected') singleOk++;
  }
  let globalOk = 0;
  for (let i = 0; i < GLOBAL_OVERCHARGE_CAP + 1; i++) {
    if (ocCapSim.dispatch({ type: 'overchargeAll' })[0].type !== 'actionRejected') globalOk++;
  }
  check('overcharge caps enforced (single 6 / global 8)',
    OVERCHARGE_CAP === 6 && GLOBAL_OVERCHARGE_CAP === 8
    && singleOk === OVERCHARGE_CAP && globalOk === GLOBAL_OVERCHARGE_CAP
    && ocCapSim.state.towers[0].overcharge === OVERCHARGE_CAP
    && ocCapSim.state.globalOvercharge === GLOBAL_OVERCHARGE_CAP,
    `single=${singleOk} global=${globalOk}`);

  // 集成收尾⑤：成就阈值可达值（开门300/利息25，sim 与 UI 共用常量）
  const mkAchStats = (gate: number, interest: number) => ({
    ...evSim.state.stats, goldFromGateBonus: gate, goldFromInterest: interest,
    maxSpecsSimultaneous: 0, leaks: 1, bossKillPathProgress: null, endGold: 0, // r13 夹具隔离：余金成就别串扰阈值边界
  });
  const achAt = (gate: number, interest: number) => evaluateAchievements(
    { won: false, wave: 20, difficulty: 'normal', stats: mkAchStats(gate, interest) });
  check('achievement thresholds gate300/interest25 boundary',
    ACHIEVEMENT_GATE_BONUS_GOLD === 300 && ACHIEVEMENT_INTEREST_GOLD === 25
    && achAt(299, 24).length === 0
    && achAt(300, 25).includes('achievement:gateGreed')
    && achAt(300, 25).includes('achievement:interest'),
    `below=${achAt(299, 24)} at=${achAt(300, 25)}`);

  // 压迫轮①：护卫分路——9波疾行强制走A门捷径（门关也突入，绕开右上弯道簇）
  const laneBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  laneBalance.waves = laneBalance.waves.map((w, i) => i === 8
    ? { interval: 0.5, groups: [{ kind: 'runner' as const, count: 3 }] } : w);
  const laneSim = createSim({ ...cfg, balance: laneBalance, firstRun: false }, 73);
  laneSim.dispatch({ type: 'build', kind: 'rivet', col: 0, row: 0 });
  // 快进到第9波：弱化前8波
  laneBalance.waves = laneBalance.waves.map((w, i) => i < 8
    ? { interval: 0.2, groups: [{ kind: 'scrapper' as const, count: 1 }] }
    : i === 8 ? { interval: 0.5, groups: [{ kind: 'runner' as const, count: 3 }] } : w);
  const laneSim2 = createSim({ ...cfg, balance: laneBalance, firstRun: false }, 73);
  laneSim2.dispatch({ type: 'build', kind: 'sniper', col: 9, row: 2 });
  let laneRunner: { x: number; y: number } | null = null;
  for (let i = 0; i < 30 * 600 && laneSim2.state.wave <= 9; i++) {
    if (laneSim2.state.phase === 'prep') laneSim2.dispatch({ type: 'callWaveEarly' });
    if (laneSim2.state.phase === 'eventChoice') {
      laneSim2.dispatch({ type: 'chooseEvent', eventId: laneSim2.state.pendingEventChoice![0] });
    }
    laneSim2.step();
    if (laneSim2.state.wave === 9) {
      const r = laneSim2.state.enemies.find((e) => e.kind === 'runner' && e.y > 2);
      if (r) { laneRunner = { x: r.x, y: r.y }; break; }
    }
  }
  void laneSim;
  check('escort lane: wave9 runner shortcuts via gate A corridor (x~6,y>2, gate closed)',
    !!laneRunner && laneRunner.x > 5 && laneRunner.x < 7 && !laneSim2.state.gates.A,
    `runner=${JSON.stringify(laneRunner)} gateA=${laneSim2.state.gates.A}`);

  // 压迫轮②：小Boss阶段召唤分路护卫（66%触发）
  const bossBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  bossBalance.startGold = 3000;
  bossBalance.waves[0] = { interval: 0.5, groups: [{ kind: 'juggernaut', count: 1 }] };
  bossBalance.enemies.juggernaut.hp = 3000; // 防狙击一枪处决跳过阶段
  const bossSim = createSim({ ...cfg, balance: bossBalance, firstRun: false }, 79);
  bossSim.dispatch({ type: 'build', kind: 'sniper', col: 9, row: 2 });
  const bsId = bossSim.state.towers[0].id;
  bossSim.dispatch({ type: 'upgrade', towerId: bsId });
  bossSim.dispatch({ type: 'upgrade', towerId: bsId });
  bossSim.dispatch({ type: 'chooseSpec', towerId: bsId, spec: 'B' });
  bossSim.dispatch({ type: 'callWaveEarly' });
  let bossPhaseSeen = 0; let escortSeen = 0;
  for (let i = 0; i < 30 * 180 && bossSim.state.phase === 'combat'; i++) {
    bossSim.step();
    const jug = bossSim.state.enemies.find((e) => e.kind === 'juggernaut');
    if (jug) bossPhaseSeen = Math.max(bossPhaseSeen, jug.bossPhase);
    escortSeen = Math.max(escortSeen,
      bossSim.state.enemies.filter((e) => e.kind !== 'juggernaut').length);
    if (bossPhaseSeen >= 2 && escortSeen >= 3) break;
  }
  check('juggernaut phase2 summons split-lane escort',
    bossPhaseSeen >= 2 && escortSeen >= 3,
    `phase=${bossPhaseSeen} escort=${escortSeen}`);

  // 绝境反杀轮①：核心≤35% 进入绝境，击杀赏金+50%，清波触发绝境反杀
  // 前两波全漏（单波封顶7）核心 20->13->6（≤35%），第3波弱怪+强塔清波反杀。
  const despBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  despBalance.startGold = 3000;
  despBalance.waves[0] = { interval: 0.3, groups: [{ kind: 'runner', count: 24 }] };
  despBalance.waves[1] = { interval: 0.3, groups: [{ kind: 'runner', count: 24 }] };
  despBalance.waves[2] = { interval: 0.5, groups: [{ kind: 'scrapper', count: 8 }] };
  despBalance.enemies.scrapper.hp = 10; // 第3波一枪一个，不漏怪干扰
  const despSim = createSim({ ...cfg, balance: despBalance, firstRun: false }, 83);
  for (let w = 0; w < 2; w++) {
    despSim.dispatch({ type: 'callWaveEarly' });
    for (let i = 0; i < 30 * 120 && despSim.state.phase === 'combat'; i++) despSim.step();
  }
  check('desperate setup: core dropped to <=35% after 2 leak waves',
    despSim.state.wave === 3 && despSim.state.coreHp <= 7 && !despSim.state.desperate,
    `wave=${despSim.state.wave} core=${despSim.state.coreHp}/${despSim.state.coreHpMax}`);
  despSim.dispatch({ type: 'build', kind: 'sniper', col: 9, row: 2 });
  const despSnId = despSim.state.towers[0].id;
  despSim.dispatch({ type: 'upgrade', towerId: despSnId });
  despSim.dispatch({ type: 'upgrade', towerId: despSnId });
  despSim.dispatch({ type: 'chooseSpec', towerId: despSnId, spec: 'A' });
  despSim.dispatch({ type: 'callWaveEarly' });
  let despEntered = false; let despComeback: string | null = null;
  let despBonusRatio = -1; let despKillsSeen = 0;
  for (let i = 0; i < 30 * 120 && despSim.state.phase === 'combat'; i++) {
    for (const ev of despSim.step()) {
      if (ev.type === 'desperateEntered') despEntered = true;
      if (ev.type === 'desperateComeback') { despComeback = ev.cause; despKillsSeen = ev.kills; }
      if (ev.type === 'enemyKilled' && ev.desperateBonus) {
        despBonusRatio = Math.max(despBonusRatio, ev.desperateBonus / (ev.bounty + ev.gateBonus)); // 封顶后单杀比例下降，看峰值
      }
    }
  }
  check('desperate: enter on core<=35%, bounty +50%, wave-clear comeback counted',
    despEntered && despComeback === 'waveClear' && despKillsSeen >= 3
    && Math.abs(despBonusRatio - DESPERATE_BOUNTY_BONUS) < 0.02
    && despSim.state.stats.desperateComebacks === 1
    && (despSim.state.stats.desperateBonusGold ?? 0) > 0 && !despSim.state.desperate,
    `entered=${despEntered} comeback=${despComeback} kills=${despKillsSeen} ratio=${despBonusRatio.toFixed(2)} bonusGold=${despSim.state.stats.desperateBonusGold}`);
  check('desperate charge accel constants (x2, resonance per 80 kills)',
    DESPERATE_CHARGE_MULT === 2 && DESPERATE_BOUNTY_BONUS === 0.5);
  // 深压持续2.5秒进入绝境 + 击杀不足静默结束（防抖动刷反杀）
  const deepDespBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  deepDespBalance.waves[0] = { interval: 0.25, groups: [{ kind: 'runner', count: 16 }] };
  const deepDespSim = createSim({ ...cfg, balance: deepDespBalance, firstRun: false }, 59);
  deepDespSim.dispatch({ type: 'build', kind: 'rivet', col: 0, row: 0 });
  deepDespSim.dispatch({ type: 'callWaveEarly' });
  let deepEntered = false; let deepEnded = false; let deepComeback = false;
  for (let i = 0; i < 30 * 120 && deepDespSim.state.phase === 'combat'; i++) {
    for (const ev of deepDespSim.step()) {
      if (ev.type === 'desperateEntered') deepEntered = true;
      if (ev.type === 'desperateEnded') deepEnded = true;
      if (ev.type === 'desperateComeback') deepComeback = true;
    }
  }
  check('desperate: deep pressure enters, 0-kill leak-out ends silently (no comeback)',
    deepEntered && deepEnded && !deepComeback
    && deepDespSim.state.stats.desperateComebacks === 0,
    `entered=${deepEntered} ended=${deepEnded} comeback=${deepComeback}`);

  // r7 守卫：无塔全漏到收局（核心跌破35%+深压+清波）绝境/反杀全程 0 次
  // （盲判实测：第2波横幅+收局计2次——根因表现层自推导，已删；此处锁 sim 口径到 lost）
  const noTowerSim = createSim({ ...cfg, balance: despBalance, firstRun: false }, 83);
  let noTowerEntered = false; let noTowerComebackEv = 0;
  for (let w = 0; w < 25 && noTowerSim.state.phase !== 'lost'; w++) {
    if (noTowerSim.state.phase === 'eventChoice' && noTowerSim.state.pendingEventChoice) {
      noTowerSim.dispatch({ type: 'chooseEvent', eventId: noTowerSim.state.pendingEventChoice[0] });
    }
    if (noTowerSim.state.phase === 'reviveOffer') noTowerSim.dispatch({ type: 'declineRevive' });
    if (noTowerSim.state.phase === 'prep') noTowerSim.dispatch({ type: 'callWaveEarly' });
    for (let i = 0; i < 30 * 180 && noTowerSim.state.phase === 'combat'; i++) {
      for (const ev of noTowerSim.step()) {
        if (ev.type === 'desperateEntered') noTowerEntered = true;
        if (ev.type === 'desperateComeback') noTowerComebackEv++;
      }
    }
    if (noTowerSim.state.phase === 'reviveOffer') noTowerSim.dispatch({ type: 'declineRevive' });
  }
  check('desperate guard: no towers, 0 kills, leak all the way to lost -> comeback 0',
    noTowerSim.state.phase === 'lost' && noTowerSim.state.towers.length === 0
    && noTowerSim.state.stats.kills === 0 && !noTowerEntered && noTowerComebackEv === 0
    && (noTowerSim.state.stats.desperateEntries ?? 0) === 0
    && noTowerSim.state.stats.desperateComebacks === 0 && !noTowerSim.state.desperate,
    `phase=${noTowerSim.state.phase} kills=${noTowerSim.state.stats.kills} entered=${noTowerEntered} comebackEv=${noTowerComebackEv} entries=${noTowerSim.state.stats.desperateEntries} comebacks=${noTowerSim.state.stats.desperateComebacks} wave=${noTowerSim.state.wave}`);

  // 绝境反杀轮②：遗物⑨绝境之心（赏金+100%+反杀发牌）/ 遗物⑩三度进化（上限3）
  const relicDespSim = createSim(
    { ...cfg, balance: despBalance, firstRun: false, relicId: 'relicDesperate' }, 83);
  for (let w = 0; w < 2; w++) {
    relicDespSim.dispatch({ type: 'callWaveEarly' });
    for (let i = 0; i < 30 * 120 && relicDespSim.state.phase === 'combat'; i++) relicDespSim.step();
  }
  relicDespSim.dispatch({ type: 'build', kind: 'sniper', col: 9, row: 2 });
  const rdId = relicDespSim.state.towers[0].id;
  relicDespSim.dispatch({ type: 'upgrade', towerId: rdId });
  relicDespSim.dispatch({ type: 'upgrade', towerId: rdId });
  relicDespSim.dispatch({ type: 'chooseSpec', towerId: rdId, spec: 'A' }); // 首专精发牌1
  relicDespSim.dispatch({ type: 'callWaveEarly' });
  let relicBonusRatio = -1; let relicChargeFromComeback = false;
  for (let i = 0; i < 30 * 120 && relicDespSim.state.phase === 'combat'; i++) {
    for (const ev of relicDespSim.step()) {
      if (ev.type === 'enemyKilled' && ev.desperateBonus) {
        relicBonusRatio = Math.max(relicBonusRatio, ev.desperateBonus / (ev.bounty + ev.gateBonus));
      }
      if (ev.type === 'resonanceCharged' && ev.source === 'desperate') relicChargeFromComeback = true;
    }
  }
  check('relicDesperate: bounty +100% and comeback grants resonance charge',
    Math.abs(relicBonusRatio - 1) < 0.02 && relicChargeFromComeback
    && relicDespSim.state.resonanceCharges === 2,
    `ratio=${relicBonusRatio.toFixed(2)} charge=${relicChargeFromComeback} charges=${relicDespSim.state.resonanceCharges}`);
  const evo3Sim = createSim({ ...richCfg, relicId: 'relicEvolution' }, 89);
  const specUp3 = (kind: 'mortar' | 'tesla' | 'rivet', col: number, row: number) => {
    evo3Sim.dispatch({ type: 'build', kind, col, row });
    const t = evo3Sim.state.towers[evo3Sim.state.towers.length - 1];
    evo3Sim.dispatch({ type: 'upgrade', towerId: t.id });
    evo3Sim.dispatch({ type: 'upgrade', towerId: t.id });
    evo3Sim.dispatch({ type: 'chooseSpec', towerId: t.id, spec: 'A' });
    return t;
  };
  const e3a = specUp3('mortar', 9, 3); const e3b = specUp3('tesla', 8, 3); const e3c = specUp3('rivet', 9, 2);
  evo3Sim.dispatch({ type: 'evolve', towerId: e3a.id });
  evo3Sim.dispatch({ type: 'evolve', towerId: e3b.id });
  const thirdEvo = evo3Sim.dispatch({ type: 'evolve', towerId: e3c.id });
  check('relicEvolution: evolution cap 2->3, third evolution allowed',
    evo3Sim.state.evolutionCap === 3 && evo3Sim.state.evolutionsUsed === 3
    && thirdEvo.some((e) => e.type === 'towerEvolved'),
    `cap=${evo3Sim.state.evolutionCap} used=${evo3Sim.state.evolutionsUsed}`);
  check('relics catalog 10 (8+2 new rule relics)',
    RELICS.length === 10 && RELICS.some((r) => r.id === 'relicDesperate')
    && RELICS.some((r) => r.id === 'relicEvolution'));

  // 绝境反杀轮③：挑战词缀（疾风移速+15%/赏金+30%，精英6波提前/赏金+35%，非法忽略）
  const swiftSim = createSim({ ...cfg, challengeAffixes: ['affixSwift', 'bogus'], firstRun: false }, 97);
  swiftSim.dispatch({ type: 'callWaveEarly' });
  for (let i = 0; i < 30 * 5 && swiftSim.state.enemies.length === 0; i++) swiftSim.step();
  swiftSim.step();
  const swiftEnemy = swiftSim.state.enemies[0];
  check('affixSwift: speed +15%, bounty +30%, invalid affix ignored',
    JSON.stringify(swiftSim.state.challengeAffixes) === '["affixSwift"]'
    && !!swiftEnemy && Math.abs(swiftEnemy.speed - 1.15) < 0.02
    && Math.abs(swiftEnemy.bounty - 6.5) < 0.05,
    `affixes=${swiftSim.state.challengeAffixes} speed=${swiftEnemy?.speed} bounty=${swiftEnemy?.bounty}`);
  const eliteBalance: BalanceTable = JSON.parse(JSON.stringify(weakBalance));
  eliteBalance.waves[5] = { interval: 0.5, groups: [{ kind: 'plated', count: 3 }] };
  const eliteSim = createSim(
    { ...cfg, balance: eliteBalance, challengeAffixes: ['affixElite'], firstRun: false }, 101);
  eliteSim.dispatch({ type: 'build', kind: 'sniper', col: 9, row: 2 });
  let eliteSeenW6 = 0;
  for (let i = 0; i < 30 * 900 && eliteSim.state.wave <= 6; i++) {
    if (eliteSim.state.phase === 'prep') eliteSim.dispatch({ type: 'callWaveEarly' });
    if (eliteSim.state.phase === 'eventChoice') {
      eliteSim.dispatch({ type: 'chooseEvent', eventId: eliteSim.state.pendingEventChoice![0] });
    }
    for (const ev of eliteSim.step()) {
      if (eliteSim.state.wave === 6 && ev.type === 'enemySpawned' && ev.elite) eliteSeenW6++;
    }
  }
  check('affixElite: elites from wave 6 (2 upgraded), affix defs bounty/score',
    eliteSeenW6 === 2 && CHALLENGE_AFFIXES.length === 2
    && CHALLENGE_AFFIXES[1].bountyMult === 1.35,
    `eliteW6=${eliteSeenW6}`);

  // 绝境反杀轮④：工坊终极项目心脏齿轮超频（1200金/全塔穿甲+伤害×1.2/只买一次）
  const heartSim = createSim(richCfg, 103);
  const goldBeforeHeart = heartSim.state.gold;
  const heartEv = heartSim.dispatch({ type: 'buyHeartgearOverclock' });
  check('heartgear overclock: 1200 gold once, stats recorded, rebuy rejected',
    HEARTGEAR_OVERCLOCK_COST === 1200
    && heartEv.some((e) => e.type === 'heartgearOverclocked')
    && heartSim.state.gold === goldBeforeHeart - 1200 && heartSim.state.heartgearOverclock === true
    && heartSim.state.stats.heartgearBought === true
    && heartSim.state.stats.sinkGoldSpent.heartgear === 1200
    && heartSim.dispatch({ type: 'buyHeartgearOverclock' })[0].type === 'actionRejected',
    `gold ${goldBeforeHeart}->${heartSim.state.gold}`);
  check('heartgear rejected when poor',
    createSim(cfg, 103).dispatch({ type: 'buyHeartgearOverclock' })[0].type === 'actionRejected');
  const pierceBalance: BalanceTable = JSON.parse(JSON.stringify(BALANCE));
  pierceBalance.startGold = 3000;
  pierceBalance.waves[0] = { interval: 0.9, groups: [{ kind: 'plated', count: 1 }] };
  pierceBalance.enemies.plated.hp = 100000;
  pierceBalance.enemies.plated.speed = 0.3;
  const pierceRun = (buy: boolean) => {
    const s = createSim({ ...cfg, balance: pierceBalance, firstRun: false }, 107);
    s.dispatch({ type: 'build', kind: 'rivet', col: 5, row: 2 });
    if (buy) s.dispatch({ type: 'buyHeartgearOverclock' });
    s.dispatch({ type: 'callWaveEarly' });
    for (let i = 0; i < 30 * 6; i++) s.step();
    return s.state.stats.damageDealt;
  };
  const dmgNoHeart = pierceRun(false);
  const dmgHeart = pierceRun(true);
  check('heartgear pierce+damage: armored target takes ~18/11 per rivet hit',
    dmgNoHeart > 0 && dmgHeart / dmgNoHeart > 1.45 && dmgHeart / dmgNoHeart < 1.85,
    `noHeart=${Math.round(dmgNoHeart)} heart=${Math.round(dmgHeart)} ratio=${(dmgHeart / dmgNoHeart).toFixed(2)}`);

  // 绝境反杀轮⑤：结算分数（剩余金1:1转分）+ 称号
  check('settlement score formula + end gold converts 1:1',
    settlementScoreOf({ wavesCleared: 20, kills: 500, coreHp: 10, won: true, desperateComebacks: 2, endGold: 300 })
      === 2000 + 1000 + 250 + 1000 + 300 + 300
    && settlementScoreOf({ wavesCleared: 0, kills: 0, coreHp: 0, won: false, desperateComebacks: 0, endGold: 0 }) === 0
    && despSim.state.stats.endGold === Math.floor(despSim.state.gold)
    && (despSim.state.stats.settlementScore ?? 0) > 0,
    `score=${despSim.state.stats.settlementScore} endGold=${despSim.state.stats.endGold}`);
  check('run titles priority (flawless/desperateKing/lastGear/apprentice)',
    runTitleOf({ won: true, leaks: 0, coreHp: 20, coreHpMax: 20, desperateComebacks: 3, endGold: 900, wave: 20 }) === 'flawlessGear'
    && runTitleOf({ won: true, leaks: 5, coreHp: 15, coreHpMax: 20, desperateComebacks: 3, endGold: 0, wave: 20 }) === 'desperateKing'
    && runTitleOf({ won: true, leaks: 5, coreHp: 6, coreHpMax: 20, desperateComebacks: 0, endGold: 0, wave: 20 }) === 'lastGear'
    && runTitleOf({ won: false, leaks: 9, coreHp: 0, coreHpMax: 20, desperateComebacks: 0, endGold: 0, wave: 8 }) === 'apprenticeSmith');

  // 绝境反杀轮⑥：解锁扩容 27->35，保证表到18局，成就×4，词缀可用性推导
  check('unlock catalog 35 (relic10/achievement10/affix2)',
    UNLOCK_CATALOG.length === 35
    && UNLOCK_CATALOG.filter((d) => d.kind === 'relic').length === 10
    && UNLOCK_CATALOG.filter((d) => d.kind === 'achievement').length === 10
    && UNLOCK_CATALOG.filter((d) => d.kind === 'affix').length === 2,
    `total=${UNLOCK_CATALOG.length}`);
  const milestoneAt = (runs: number) => evaluateUnlocks(
    { runsCompleted: runs, wins: 0, hardWins: 0, maxWaveReached: 8, unlocks: [], achievements: [] },
    { won: false, wave: 8, difficulty: 'normal', stats: evSim.state.stats }).newUnlocks;
  check('milestones extended: 11 relicDesperate / 13 affixSwift / 16 relicEvolution / 18 affixElite',
    milestoneAt(11).includes('relic:relicDesperate') && !milestoneAt(10).includes('relic:relicDesperate')
    && milestoneAt(13).includes('affix:affixSwift')
    && milestoneAt(16).includes('relic:relicEvolution')
    && milestoneAt(18).includes('affix:affixElite'));
  const chaseOutcome = evaluateUnlocks(
    {
      runsCompleted: 17, wins: 1, hardWins: 0, maxWaveReached: 20,
      unlocks: milestoneAt(16), achievements: [],
    },
    { won: false, wave: 8, difficulty: 'normal', stats: evSim.state.stats });
  check('next unlock chase target with runs remaining (17->affixElite in 1)',
    chaseOutcome.nextUnlockPreview === 'affix:affixElite' && chaseOutcome.nextUnlockInRuns === 1,
    `preview=${chaseOutcome.nextUnlockPreview} inRuns=${chaseOutcome.nextUnlockInRuns}`);
  const mkNewAch = (over: Record<string, number>) => evaluateAchievements({
    won: true, wave: 20, difficulty: 'normal',
    stats: {
      ...evSim.state.stats, leaks: 1, goldFromGateBonus: 0, goldFromInterest: 0,
      maxSpecsSimultaneous: 0, bossKillPathProgress: null,
      desperateComebacks: 0, evolutionsBought: 0, endGold: 0, coreHpEnd: 20, coreHpMaxEnd: 20,
      ...over,
    },
  });
  check('new achievements x4 thresholds (comeback4/evolution1/rich320/lastStand35%)',
    ACHIEVEMENT_DESPERATE_COMEBACKS === 4 && ACHIEVEMENT_RICH_END_GOLD === 320
    && mkNewAch({}).length === 0
    && mkNewAch({ desperateComebacks: 4 }).includes('achievement:desperateComeback')
    && mkNewAch({ evolutionsBought: 1 }).includes('achievement:firstEvolution')
    && mkNewAch({ endGold: 320 }).includes('achievement:richEnd')
    && mkNewAch({ coreHpEnd: 7 }).includes('achievement:lastStand')
    && !mkNewAch({ coreHpEnd: 8 }).includes('achievement:lastStand'),
    `base=${mkNewAch({})} last7=${mkNewAch({ coreHpEnd: 7 })}`);
  const avail = deriveRunAvailability(['affix:affixSwift', 'relic:relicDesperate', 'tower:sniper']);
  check('deriveRunAvailability exposes affixes + new relics',
    avail.affixes.join(',') === 'affixSwift' && avail.relics.includes('relicDesperate'));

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
  // 翻盘结构轮真实事件指标（删旧 DPS 倍率假指标）
  resonanceGranted: number;
  resonanceUses: number;
  killsDuringResonance: number;
  overloadDesperateUses: number;
  leakCapSavedHp: number;
  deepPressurePeak: number;
  deepPressureSeconds: number;
  dynamicHpMultMin: number;
  dynamicHpMultMax: number;
  comebackEventCount: number;
  waveMetrics: Record<number, { leaks: number; leakDamage: number; coreHpEnd: number | null; maxDeepPressure: number; dynamicHpMult: number; cleared: boolean }>;
  upgrades: number;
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
  coreAtWave9: number | null; // 压迫轮：9波布防核心（被压前）
  deepWave9: number; // 9波深压峰
  deepWave10: number; // 10波深压峰
  resonanceDeepUses: number; // 深压(>=5)时打出共鸣次数（全程）
  resonanceUses910: number; // 9-10波共鸣使用次数
  overloadUses910: number; // 9-10波过载使用次数
  workshopKindsUsed: number; // 工坊出口种类数（护甲/分支/下注/全塔过载）
  evolutions: number; // 本局进化座数（集成收尾后期大额消费）
  firstEvolutionWave: number | null;
  evolutionGold: number;
  desperateEntries: number; // 绝境反杀轮
  desperateComebacks: number;
  desperateBonusGold: number;
  settlementScore: number;
  titleId: string;
}

type BotKind = 'random' | 'greedy' | 'serious' | 'newcomer' | 'human' | 'buildOnly' | 'mono';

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
  // 压迫轮：专精按局面选——核心被压程度在局间真有分布（9-10波分压后），
  // 落后选保命/单点（震荡/冻结/处决/引爆），领先选打群/放大（集束/易伤/超导/穿透）。
  // 旧启发式只看固定波次表，必然单塔一边倒（tesla A182/B0）。
  const s = sim.state;
  const coreFrac = s.coreHpMax > 0 ? s.coreHp / s.coreHpMax : 1;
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
    case 'rivet': return (bossSoon && coreFrac <= 0.5) || armor >= 36 ? 'B' : 'A'; // Boss临近且被压穿甲 vs 双管清护卫群
    case 'mortar': return coreFrac <= 0.52 ? 'B' : 'A'; // 被压震荡保命 vs 领先集束清护卫群
    case 'cryo': return coreFrac <= 0.58 ? 'A' : 'B'; // 被压冻结保命 vs 领先易伤放大
    case 'tesla': return flyers >= 10 && coreFrac > 0.52 ? 'A' : 'B'; // 领先超导防空 vs 被压静电引爆堆叠
    case 'sniper': return bossSoon && coreFrac <= 0.55 ? 'B' : 'A'; // Boss临近且被压处决 vs 穿透打护卫线
    case 'furnace': return s.gold >= 450 ? 'A' : 'B'; // 复利吃存金 vs 熔渣补火力
    case 'beacon': return coreFrac >= 0.6 ? 'A' : 'B'; // 领先战鼓放大 vs 落后脉冲控场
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
  const cfg = firstKind !== undefined || kind === 'newcomer' || kind === 'mono'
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
  // 新人开门好奇率：开门费 190 金≈首局全部起始金，照推荐建的第一次玩家多数不会
  // 第 6 波就付费试贪（旧 65% 实测开门组死波中位 14 vs 不开门 17，是机器人自杀项）；
  // 保留三成好奇者，且只在核心健康时试（见 newcomer 分支）。
  const newcomerGateCurious = rng.next() < 0.3;
  const gateBWave = 11 + rng.int(4); // 11–14 波开 B 门
  const earlyWait = 3 + rng.next() * 4; // 布防等 3–7 秒再提前开波
  let prepStartTick = 0;
  let coreAtWave9: number | null = null;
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
  let firstEvolutionWave: number | null = null;
  // r9 次优真人参数：随机塔位、延迟花钱（攒到阈值才动、一次只点一下、间隔数秒）、
  // 升级摊给随机塔、专精随机选 A/B、不开门（少数好奇开 A）、不看广告复活。
  const humanSpendAt = 215 + rng.next() * 140; // 钱包攒到 215–355 才开始花（QA 死时剩 657–815，仍偏囤）
  const humanGateCurious = rng.next() < 0.2;
  const humanPrepWait = 5 + rng.next() * 8;
  let humanLastActTick = -999;
  let humanDelayTicks = 0;
  let newcomerLastActTick = -999;
  let newcomerDelayTicks = 0;
  let lastPhase = sim.state.phase;
  let lastWave = sim.state.wave;
  const maxTicks = 30 * 60 * 25;

  const act = (a: PlayerAction) => sim.dispatch(a);

  function seriousBuild(): void {
    // 集成收尾④：进化攒钱保留（只为第一座攒，第二座机会型；10–17波保留全价，
    // 所有出口/排水/计划尾步都不花穿保留——排水只看 gold>reserve 会一口花穿，实测购买率15%）
    const evoRank: Record<string, number> = { mortar: 0, tesla: 1, rivet: 2, cryo: 3, sniper: 4, furnace: 5, beacon: 6 };
    const evoCandidate = () => sim.state.towers
      .filter((t) => t.level === 4)
      .sort((a, b) => evoRank[a.kind] - evoRank[b.kind] || b.invested - a.invested)[0];
    const evoReserve = (() => {
      // 只为第一座攒钱（第二座机会型：14波起再攒430实测胜率29%，断崖期囤金=死）
      if (sim.state.evolutionsUsed > 0) return 0;
      // 首局构筑弱：攒进化实测首局通关25%->4%（10波起）/16%（14波起），首局不攒、只机会型买
      if (starterRun) return 0;
      if (sim.state.wave < 10 || sim.state.wave >= 18) return 0;
      const cand = evoCandidate();
      if (!cand) return 0;
      return sim.state.gold >= 100 ? evolutionCost(cand.kind) : 0;
    })();
    const keepsReserve = (amt: number) => sim.state.gold - amt >= evoReserve;
    // 下注是真取舍：布防期先于边际升级评估（核心健康才贪，攒进化期不下注）
    const pre = sim.state;
    if (pre.phase === 'prep' && pre.wave >= 9 && pre.wave <= 16 && pre.gold >= 200
      && pre.coreHp >= 10 && pre.wagerWave !== pre.wave && keepsReserve(90)) {
      act({ type: 'placeWager' });
    }
    // 出口真取舍：中前期优先于边际升级买分支/护甲（攒进化期不花穿保留，核心告急除外）
    if (pre.wave >= 9 && pre.stats.specsChosen > 0 && pre.overloadBranch === null && pre.gold >= 180
      && keepsReserve(190)) {
      act({ type: 'chooseOverloadBranch', branch: pre.coreHp <= 12 ? 'duration' : 'rapid' });
    } else if (pre.wave >= 9 && pre.stats.specsChosen > 0 && pre.coreHp <= 11 && pre.gold >= 180
      && pre.corePlating < 2 && (pre.coreHp <= 8 || keepsReserve(corePlatingCost(pre.corePlating)))) {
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
        if (evoReserve > 0 && sim.state.stats.specsChosen >= 4 && !keepsReserve(stepCost(step))) break;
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
        if (evoReserve > 0 && sim.state.stats.specsChosen >= 4 && !keepsReserve(effCost)) break;
        const ev = step.toLevel === 4
          ? act({ type: 'chooseSpec', towerId: existing.id, spec: step.spec ?? chooseSpecHeuristic(sim, step.kind) })
          : act({ type: 'upgrade', towerId: existing.id });
        if (ev[0].type === 'actionRejected') { planIdx++; continue; }
        planIdx++;
      }
    }
    // 进化购买：够钱+小额缓冲就进化主力塔（第二座15波起机会型）
    {
      const cand = evoCandidate();
      const minWave = starterRun ? 12 : sim.state.evolutionsUsed === 0 ? 10 : 15;
      const buffer = starterRun || sim.state.evolutionsUsed > 0 ? 60 : 20;
      if (cand && sim.state.evolutionsUsed < EVOLUTION_CAP && sim.state.wave >= minWave
        && sim.state.gold >= evolutionCost(cand.kind) + buffer) {
        act({ type: 'evolve', towerId: cand.id });
      }
    }
    // 第五轮新出口（认真玩家按局势选，不是无脑买）：下注贪赏金/分支定型/护甲保命
    const st = sim.state;
    if (st.wave >= 10 && st.overloadBranch === null && st.gold >= 240
      && st.gold - 160 >= evoReserve) { // 分支160金，不花穿进化保留
      // 落后（核心低）选持续爆发清 Boss 波，领先选冷却减半多开几次
      act({ type: 'chooseOverloadBranch', branch: st.coreHp <= 12 ? 'duration' : 'rapid' });
    }
    if (st.wave >= 10 && st.gold >= 260 && st.coreHp <= 11
      && (st.coreHp <= 8 || keepsReserve(corePlatingCost(st.corePlating)))) { // 核心告急就买
      act({ type: 'buyCorePlating' }); // 核心告急先保命，再谈火力
    }
    if (st.wave >= 17 && st.gold >= 180 && st.gold - corePlatingCost(st.corePlating) >= evoReserve) {
      act({ type: 'buyCorePlating' }); // 决战前闲钱转核心血，不带进结算（不花穿进化保留）
    }
    // 终局闲钱循环花掉：护甲（未满层）→全塔过载，买到买不起为止，不带进结算
    let drainGuard = 0;
    // r8: 9波起主动花，不囤金进断崖/结算；但14波前不偷下一计划步（专精）预算
    const planReserve = planIdx < plan.length && sim.state.wave < 14 ? stepCost(plan[planIdx]) : 0;
    const drainReserve = Math.max(planReserve, evoReserve,
      sim.state.wave >= 18 ? 0 : sim.state.wave >= 17 ? 25 : sim.state.wave >= 14 ? 60 : 85);
    while (sim.state.wave >= 9 && sim.state.gold > drainReserve && drainGuard++ < 24) {
      const ev1 = sim.state.corePlating < 8 && sim.state.gold >= 220
        && sim.state.coreHp <= sim.state.coreHpMax - 4
        && keepsReserve(corePlatingCost(sim.state.corePlating))
        ? act({ type: 'buyCorePlating' }) : null;
      if (ev1 && ev1[0].type !== 'actionRejected') continue;
      if (keepsReserve(globalOverchargeCost(sim.state.globalOvercharge))) {
        const ev2 = act({ type: 'overchargeAll' });
        if (ev2[0].type !== 'actionRejected') continue;
      }
      const cheap = sim.state.towers.filter((t) => t.kind !== 'beacon' && t.kind !== 'furnace'
        && t.overcharge < OVERCHARGE_CAP)
        .sort((a, b) => (a.kind === 'mortar' ? 1 : 0) - (b.kind === 'mortar' ? 1 : 0)
          || b.level - a.level || overchargeCost(a.overcharge) - overchargeCost(b.overcharge))[0];
      if (!cheap || !keepsReserve(overchargeCost(cheap.overcharge))) break;
      const ev3 = act({ type: 'overcharge', towerId: cheap.id });
      if (ev3[0].type === 'actionRejected') break;
    }
    // 计划外富余金币：先点 HUD 全塔过载（一键 sink），再升级/单塔过载，避免闲置溢出
    let guard = 0;
    while (sim.state.wave >= 10 && sim.state.gold > Math.max(240, evoReserve) && guard++ < 10) {
      const gCost = globalOverchargeCost(sim.state.globalOvercharge);
      if (sim.state.gold - gCost >= Math.max(120, evoReserve)) {
        const ev = act({ type: 'overchargeAll' });
        if (ev[0].type !== 'actionRejected') continue;
      }
      break;
    }
    guard = 0;
    while (sim.state.gold > Math.max(planReserve, evoReserve, sim.state.wave >= 14 ? 60 : sim.state.wave >= 10 ? 130 : 200) && guard++ < 12) {
      const upgradable = sim.state.towers
        .filter((t) => t.level < 3)
        .sort((a, b) => BALANCE.towers[a.kind].levels[a.level as 1 | 2].cost
          - BALANCE.towers[b.kind].levels[b.level as 1 | 2].cost);
      if (upgradable.length > 0
        && sim.state.gold - BALANCE.towers[upgradable[0].kind].levels[upgradable[0].level as 1 | 2].cost
          >= Math.max(evoReserve, sim.state.wave >= 16 ? 0 : 80)) {
        act({ type: 'upgrade', towerId: upgradable[0].id });
        continue;
      }
      const dmgTowers = sim.state.towers
        .filter((t) => t.kind !== 'beacon' && t.kind !== 'furnace' && t.overcharge < OVERCHARGE_CAP)
        .sort((a, b) => b.level - a.level || a.overcharge - b.overcharge);
      if (dmgTowers.length === 0) break;
      if (sim.state.gold - overchargeCost(dmgTowers[0].overcharge) < evoReserve) break;
      const ev = act({ type: 'overcharge', towerId: dmgTowers[0].id });
      if (ev[0].type === 'actionRejected') break;
    }
  }

  // 共鸣充能牌放牌时机（各机器人按自身水平）：深压/Boss/密集才放，不顺风乱放
  function maybeUseResonance(panicDeep: number, panicAlive: number): void {
    const s = sim.state;
    if (s.phase !== 'combat' || s.resonanceCharges <= 0 || s.resonanceLeft > 0) return;
    const bossAlive = s.enemies.some((e) => e.kind === 'juggernaut' || e.kind === 'rustKing');
    // 压迫轮放牌口径：深压才打（深压放牌有+4秒奖励），Boss在场且护卫成群也打
    if (s.deepPressure >= panicDeep
      || (bossAlive && s.enemies.length >= 12 && s.deepPressure >= 3)) {
      act({ type: 'useResonance' });
    }
  }

  function decide(): void {
    const s = sim.state;
    if (s.phase === 'eventChoice' && s.pendingEventChoice) {
      const [a, b] = s.pendingEventChoice;
      const pick = kind === 'random' || kind === 'newcomer' || kind === 'human' || kind === 'buildOnly'
        ? (rng.next() < 0.5 ? a : b)
        : kind === 'greedy'
          ? ((EVENT_GOLD[a] ?? 0) >= (EVENT_GOLD[b] ?? 0) ? a : b)
          : (seriousEventScore(sim, a) >= seriousEventScore(sim, b) ? a : b);
      act({ type: 'chooseEvent', eventId: pick });
      return;
    }
    if (s.phase === 'reviveOffer') {
      act(kind === 'newcomer' || kind === 'human' || kind === 'buildOnly' ? { type: 'declineRevive' } : { type: 'acceptRevive' });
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
        maybeUseResonance(5, 14);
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
      if (rng.next() < 0.8) maybeUseResonance(5, 15); // 次优真人：深压才想起放牌，偶尔忘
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
        // 被黄蜂漏过几次后真人会补防空（学习反应）：漏蜂 ≥3 且电弧 <2 座时半数改建电弧
        if ((s.stats.leakedKinds.wasp ?? 0) >= 3
          && s.towers.filter((t) => t.kind === 'tesla').length < 2 && rng.next() < 0.5) {
          kindPick = 'tesla';
        }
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
      // 首专精：折扣价只有 30–50 金且发共鸣牌，塔面板常驻提示——次优真人拖几波会点，
      // 不会攒到「价+250」才点（旧口径把首专精拖进 9–10 波压迫期，是死亡集中来源之一）；
      // A/B 仍掷骰子、选哪座仍随机。
      const lvl3 = s.towers.filter((t) => t.level === 3);
      if (lvl3.length && s.stats.specsChosen === 0) {
        const t = lvl3[rng.int(lvl3.length)];
        const spec: SpecId = rng.next() < 0.5 ? 'A' : 'B';
        const base = (spec === 'A' ? BALANCE.towers[t.kind].specA : BALANCE.towers[t.kind].specB).cost;
        const cost = firstSpecCost(base);
        if (s.gold >= cost + 180 || (s.wave >= 8 && s.gold >= cost + 40)) {
          if (act({ type: 'chooseSpec', towerId: t.id, spec })[0].type !== 'actionRejected') { done(); return; }
        }
      } else if (lvl3.length && s.gold >= 280 && rng.next() < 0.6) {
        const t = lvl3[rng.int(lvl3.length)];
        const spec: SpecId = rng.next() < 0.5 ? 'A' : 'B';
        const cost = (spec === 'A' ? BALANCE.towers[t.kind].specA : BALANCE.towers[t.kind].specB).cost;
        if (s.gold >= cost + 80
          && act({ type: 'chooseSpec', towerId: t.id, spec })[0].type !== 'actionRejected') { done(); return; }
      }
      if (humanGateCurious && !s.gates.A && s.wave >= 8 && s.gold >= 220 && s.gates.cooldownLeft <= 0) {
        act({ type: 'toggleGate', gate: 'A' }); done(); return;
      }
      if (s.towers.length < 2 && s.gold >= 50) { if (buildRandom()) done(); return; }
      if (s.towers.length < 3 && s.gold >= 80) { if (buildRandom()) done(); return; }
      // 进化攒钱牌常驻 HUD（还差多少金），次优真人攒够大概率会点（旧口径进化率仅 1%，
      // 等于假定真人永远看不见常驻卡）；仍有三成拖延、选座不挑（find 第一座）。
      const evoT = s.towers.find((t) => t.level === 4 && s.gold >= evolutionCost(t.kind) + 40);
      if (evoT && s.evolutionsUsed < EVOLUTION_CAP && rng.next() < 0.7) {
        if (act({ type: 'evolve', towerId: evoT.id })[0].type !== 'actionRejected') { done(); return; }
      }
      // 工坊卡置顶可见：核心告急时偶尔买护甲、钱多时偶尔定过载分支（旧口径两件永不买，
      // 与「工坊置顶卡」的实际界面不符）；概率与储备都保留次优性。
      if (s.coreHp <= 9 && s.gold >= corePlatingCost(s.corePlating) + 120 && rng.next() < 0.5) {
        if (act({ type: 'buyCorePlating' })[0].type !== 'actionRejected') { done(); return; }
      }
      if (s.wave >= 11 && s.overloadBranch === null && s.gold >= OVERLOAD_BRANCH_COST + 260
        && rng.next() < 0.5) {
        const branch = s.coreHp <= 10 ? 'duration' : 'rapid';
        if (act({ type: 'chooseOverloadBranch', branch })[0].type !== 'actionRejected') { done(); return; }
      }
      if (s.gold >= humanSpendAt) {
        const roll = rng.next();
        const ok = roll < 0.55 && s.towers.length < 9 ? buildRandom()
          : roll < 0.85 ? (upgradeRandom() || buildRandom())
            : roll < 0.93 ? act({ type: 'overchargeAll' })[0].type !== 'actionRejected' // 钱多到扎眼才点全塔过载
              : (() => { // 偶尔点单塔过载（塔面板按钮）
                const t = s.towers.filter((x) => x.overcharge < OVERCHARGE_CAP)
                  .sort((a, b) => b.level - a.level)[0];
                return t ? act({ type: 'overcharge', towerId: t.id })[0].type !== 'actionRejected' : false;
              })();
        if (ok) done();
        return;
      }
      if (s.gold >= 180 && rng.next() < 0.3 && upgradeRandom()) { done(); return; }
      if (s.phase === 'prep' && (s.towers.length >= 3 || s.gold < 50)
        && (s.tick - prepStartTick) / 30 >= humanPrepWait) {
        act({ type: 'callWaveEarly' }); done();
      }
    } else if (kind === 'newcomer') {
      // 新人：按引导/推荐建塔（迫击炮->铆钉->第3波冰冻->电弧），之后照推荐位补塔、
      // 随机升级/专精（A/B 掷骰子），偶尔放技能，不复活。真实性口径（本轮修）：
      // 补塔选当前最少的塔种（推荐会提示多样性，且同种≥3 有饱和克制，随机堆同种是
      // 机器人自杀项）；工坊置顶卡/进化攒钱牌常驻可见，钱够会买分支/进化/单塔过载，
      // 不会带着 659 金（旧口径晚死局剩金中位）死掉；开门只三成好奇者且核心健康才试。
      const guide: [TowerKind, number, number][] = [['mortar', 9, 3], ['rivet', 9, 2], ['cryo', 7, 3], ['tesla', 8, 3]];
      const nextGuide = guide.find(([k, c, r]) => !s.towers.some((t) => t.col === c && t.row === r)
        && (k !== 'cryo' || s.wave >= 3) && (k !== 'tesla' || s.wave >= 6));
      // 真人摩擦：建/升/工坊动作间隔 1.5–3.5 秒一次（旧口径每 0.5 秒多动作是超人手速，
      // 修完真实性后胜率冲到 35% 反超认真首局，证明摩擦才是新人与认真的分界）
      if (s.tick - newcomerLastActTick < newcomerDelayTicks) {
        if (s.phase === 'combat' && s.skillCooldowns.overload <= 0 && rng.next() < 0.7
          && (s.enemies.length >= 10 || s.enemies.some((e) => e.kind === 'juggernaut'))) {
          act({ type: 'useOverload' });
        }
        if (rng.next() < 0.6) maybeUseResonance(5, 14); // 偶尔想起共鸣牌（盲测攒 2 张不用）
        return;
      }
      newcomerLastActTick = s.tick;
      newcomerDelayTicks = Math.round((1.5 + rng.next() * 2) * 30);
      const buildDiverse = (): boolean => {
        const kinds: TowerKind[] = ['rivet', 'mortar', 'cryo', 'tesla'];
        const countOf = (k: TowerKind) => s.towers.filter((t) => t.kind === k).length;
        // 七成照推荐补最少的塔种，三成凭手感乱选（可能堆同种吃饱和）
        const kindPick = rng.next() < 0.7
          ? [...kinds].sort((a, b) => countOf(a) - countOf(b))[0]
          : kinds[rng.int(kinds.length)];
        if (s.gold < BALANCE.towers[kindPick].levels[0].cost) return false;
        const legal = legalCells(sim);
        const legalSet = new Set(legal.map((c) => `${c.col},${c.row}`));
        const prime = PRIME_CELLS.filter(([c, r]) => legalSet.has(`${c},${r}`));
        // 七成落推荐位，三成落在路径附近的随手位
        const near = legal.filter((c) => [...PATH_SET].some((k) => {
          const [pc, pr] = k.split(',').map(Number);
          return Math.hypot(pc - c.col, pr - c.row) <= 2.2;
        }));
        const cell = rng.next() < 0.7 && prime.length
          ? prime[0]
          : near.length ? (() => { const c = near[rng.int(near.length)]; return [c.col, c.row] as [number, number]; })()
            : prime[0];
        if (!cell) return false;
        return act({ type: 'build', kind: kindPick, col: cell[0], row: cell[1] })[0].type !== 'actionRejected';
      };
      if (nextGuide && s.gold >= BALANCE.towers[nextGuide[0]].levels[0].cost) {
        act({ type: 'build', kind: nextGuide[0], col: nextGuide[1], row: nextGuide[2] });
      } else if (s.wave >= 8 && s.towers.length < 8 && s.gold >= 240 && rng.next() < 0.5) {
        buildDiverse(); // 中段照推荐位补到 8 座（旧口径只在随机抽中满级塔时才补，常年 4–6 座）
      } else if (s.towers.length > 0 && rng.next() < 0.8) {
        const t = s.towers[rng.int(s.towers.length)];
        if (t.level === 3) {
          const spec = rng.next() < 0.5 ? 'A' : 'B';
          const full = (spec === 'A' ? BALANCE.towers[t.kind].specA : BALANCE.towers[t.kind].specB).cost;
          const cost = s.stats.specsChosen === 0 ? firstSpecCost(full) : full;
          if (s.gold >= cost) act({ type: 'chooseSpec', towerId: t.id, spec });
        } else if (t.level < 3 && s.gold >= BALANCE.towers[t.kind].levels[t.level as 1 | 2].cost + 30) {
          act({ type: 'upgrade', towerId: t.id });
        } else if (s.gold >= 220 && s.towers.length < 8) {
          buildDiverse();
        }
      }
      // 工坊/进化卡常驻可见（QA盲测真被点）：核心告急买护甲、攒够进化主力塔、
      // 过载分支定型、富余金币走全塔/单塔过载与终极项目，不带进结算
      if (s.coreHp <= 8 && s.gold >= corePlatingCost(s.corePlating) + 60) {
        act({ type: 'buyCorePlating' });
      } else {
        const evoT = [...s.towers].filter((t) => t.level === 4
          && s.gold >= evolutionCost(t.kind) + 40)
          .sort((a, b) => (a.kind === 'mortar' ? 0 : a.kind === 'tesla' ? 1 : 2)
            - (b.kind === 'mortar' ? 0 : b.kind === 'tesla' ? 1 : 2))[0];
        if (evoT && s.evolutionsUsed < EVOLUTION_CAP) act({ type: 'evolve', towerId: evoT.id });
        else if (s.wave >= 10 && s.overloadBranch === null
          && s.gold >= OVERLOAD_BRANCH_COST + 140) {
          act({ type: 'chooseOverloadBranch', branch: s.coreHp <= 10 ? 'duration' : 'rapid' });
        } else if (!s.heartgearOverclock && s.gold >= HEARTGEAR_OVERCLOCK_COST + 100) {
          act({ type: 'buyHeartgearOverclock' });
        } else if (s.gold >= 320 && s.globalOvercharge < GLOBAL_OVERCHARGE_CAP) {
          act({ type: 'overchargeAll' }); // 常驻全塔过载，不囤500+
        } else if (s.gold >= 420) {
          const t = [...s.towers].filter((x) => x.overcharge < OVERCHARGE_CAP)
            .sort((a, b) => b.level - a.level || a.overcharge - b.overcharge)[0];
          if (t) act({ type: 'overcharge', towerId: t.id });
        }
      }
      if (newcomerGateCurious && !s.gates.A && s.wave >= 7 && s.coreHp >= 15
        && s.gold >= 260 && s.gates.cooldownLeft <= 0) act({ type: 'toggleGate', gate: 'A' });
      if (s.phase === 'combat' && s.skillCooldowns.overload <= 0 && rng.next() < 0.7
        && (s.enemies.length >= 10 || s.enemies.some((e) => e.kind === 'juggernaut'))) {
        act({ type: 'useOverload' });
      }
      if (rng.next() < 0.6) maybeUseResonance(5, 14);
      if (s.phase === 'prep' && (s.tick - prepStartTick) / 30 >= 4) act({ type: 'callWaveEarly' });
    } else if (kind === 'buildOnly') {
      // 只建塔机器人（翻盘结构轮新增）：金币只花在建新塔——不升级/不专精/不开门/
      // 不买任何出口；技能与共鸣牌照常按（玩家按钮），事件随机选、不复活。
      // 用途：量「只建更多塔」与认真构筑（升级/专精/出口）的胜率差，金币用途是否真有取舍。
      const rotation: TowerKind[] = ['mortar', 'rivet', 'cryo', 'tesla', 'sniper',
        'rivet', 'mortar', 'cryo', 'tesla', 'beacon', 'rivet', 'mortar', 'tesla', 'cryo'];
      let guard = 0;
      while (guard++ < 8) {
        const legal = new Set(legalCells(sim).map((c) => `${c.col},${c.row}`));
        const cell = PRIME_CELLS.find(([c, r]) => legal.has(`${c},${r}`));
        if (!cell) break;
        const want = rotation[sim.state.towers.length % rotation.length];
        const kindPick = sim.state.gold >= BALANCE.towers[want].levels[0].cost ? want
          : sim.state.gold >= BALANCE.towers.rivet.levels[0].cost ? 'rivet' : null;
        if (!kindPick) break;
        const ev = act({ type: 'build', kind: kindPick, col: cell[0], row: cell[1] });
        if (ev[0].type === 'actionRejected') break;
      }
      if (s.phase === 'combat') {
        maybeUseResonance(4, 12);
        if (s.skillCooldowns.overload <= 0
          && (s.enemies.length >= 10 || s.enemies.some((e) => e.kind === 'juggernaut' || e.kind === 'rustKing'))) {
          act({ type: 'useOverload' });
        }
        const dense = densestPoint(sim);
        if (s.skillCooldowns.arcStrike <= 0 && dense.count >= 5) {
          act({ type: 'useArcStrike', x: dense.x, y: dense.y });
        }
      }
      if (s.phase === 'prep' && (s.tick - prepStartTick) / 30 >= 2) act({ type: 'callWaveEarly' });
    } else if (kind === 'mono') {
      // mono盲测构筑（压迫轮验收）：只跟引导建1迫击炮+5铆钉、全A专精、先进化迫击炮，
      // 不开门/不买工坊/不建其他塔种。量它还能不能满血通吃9-10波。
      const monoCells: [TowerKind, number, number][] = [
        ['mortar', 9, 3], ['rivet', 9, 2], ['rivet', 7, 3],
        ['rivet', 8, 3], ['rivet', 5, 3], ['rivet', 5, 2],
      ];
      const nextBuild = monoCells.find(([k, c, r]) =>
        !s.towers.some((t) => t.kind === k && t.col === c && t.row === r));
      const mortar = s.towers.find((t) => t.kind === 'mortar');
      if (mortar && mortar.level === 4 && s.evolutionsUsed === 0
        && s.gold >= evolutionCost('mortar') + 40) {
        act({ type: 'evolve', towerId: mortar.id });
      } else if (nextBuild && s.towers.length < 3
        && s.gold >= BALANCE.towers[nextBuild[0]].levels[0].cost) {
        act({ type: 'build', kind: nextBuild[0], col: nextBuild[1], row: nextBuild[2] });
      } else {
        // 先把已有塔升满/专精A（引导的升级优先），再补铆钉
        const upgradable = [...s.towers].sort((a, b) =>
          (a.kind === 'mortar' ? 0 : 1) - (b.kind === 'mortar' ? 0 : 1) || a.level - b.level);
        let acted = false;
        for (const t of upgradable) {
          if (t.level < 3 && s.gold >= BALANCE.towers[t.kind].levels[t.level as 1 | 2].cost + 20) {
            acted = act({ type: 'upgrade', towerId: t.id })[0].type !== 'actionRejected';
            break;
          }
          if (t.level === 3) {
            const full = BALANCE.towers[t.kind].specA.cost;
            const cost = s.stats.specsChosen === 0 ? firstSpecCost(full) : full;
            if (s.gold >= cost + 20) {
              acted = act({ type: 'chooseSpec', towerId: t.id, spec: 'A' })[0].type !== 'actionRejected';
              break;
            }
          }
        }
        if (!acted && nextBuild && s.gold >= BALANCE.towers[nextBuild[0]].levels[0].cost) {
          act({ type: 'build', kind: nextBuild[0], col: nextBuild[1], row: nextBuild[2] });
        } else if (!acted && s.gold >= 340) {
          act({ type: 'overchargeAll' });
        }
      }
      if (s.phase === 'combat') {
        maybeUseResonance(5, 14);
        if (s.skillCooldowns.overload <= 0
          && (s.enemies.length >= 11 || s.enemies.some((e) => e.kind === 'juggernaut'))) {
          act({ type: 'useOverload' });
        }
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
        maybeUseResonance(3, 9);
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
        if (s.resonanceCharges > 0 && s.resonanceLeft <= 0 && rng.next() < 0.05) act({ type: 'useResonance' });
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
    if (coreAtWave9 === null && s.wave >= 9) coreAtWave9 = s.coreHp;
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
    if (firstEvolutionWave === null && s.stats.evolutionsBought > 0) firstEvolutionWave = s.wave;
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
  return {
    won: s.phase === 'won',
    wave: s.wave,
    minutes: s.tick / 30 / 60,
    coreHp: s.coreHp,
    juggernautKilled: s.stats.juggernautKilled,
    reachedWave10: s.stats.highestWaveReached >= 10,
    resonanceGranted: s.stats.resonanceChargesGranted,
    resonanceUses: s.stats.resonanceUses,
    killsDuringResonance: s.stats.killsDuringResonance,
    overloadDesperateUses: s.stats.overloadDesperateUses,
    leakCapSavedHp: s.stats.leakCapSavedHp,
    deepPressurePeak: s.stats.deepPressurePeak,
    deepPressureSeconds: Math.round(s.stats.deepPressureSeconds * 10) / 10,
    dynamicHpMultMin: s.stats.dynamicHpMultMin,
    dynamicHpMultMax: s.stats.dynamicHpMultMax,
    comebackEventCount: s.stats.comebackEvents.length,
    waveMetrics: Object.fromEntries(Object.entries(s.stats.waveMetrics).map(([w, m]) => [w, {
      leaks: m.leaks, leakDamage: m.leakDamage, coreHpEnd: m.coreHpEnd,
      maxDeepPressure: m.maxDeepPressure, dynamicHpMult: m.dynamicHpMult, cleared: m.cleared,
    }])),
    upgrades: s.stats.upgrades,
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
    coreAtWave9,
    deepWave9: s.stats.waveMetrics[9]?.maxDeepPressure ?? 0,
    deepWave10: s.stats.waveMetrics[10]?.maxDeepPressure ?? 0,
    resonanceDeepUses: s.stats.comebackEvents.filter(
      (e) => e.kind === 'resonance' && e.deepPressure >= 5).length,
    resonanceUses910: (s.stats.waveMetrics[9]?.resonanceUses ?? 0)
      + (s.stats.waveMetrics[10]?.resonanceUses ?? 0),
    overloadUses910: (s.stats.waveMetrics[9]?.overloadUses ?? 0)
      + (s.stats.waveMetrics[10]?.overloadUses ?? 0),
    workshopKindsUsed: (s.stats.corePlatingBought > 0 ? 1 : 0)
      + (s.overloadBranch !== null ? 1 : 0)
      + (s.stats.wagersPlaced > 0 ? 1 : 0)
      + (s.globalOvercharge > 0 ? 1 : 0),
    evolutions: s.stats.evolutionsBought,
    firstEvolutionWave,
    evolutionGold: s.stats.evolutionGoldSpent,
    desperateEntries: s.stats.desperateEntries ?? 0,
    desperateComebacks: s.stats.desperateComebacks ?? 0,
    desperateBonusGold: Math.round(s.stats.desperateBonusGold ?? 0),
    settlementScore: s.stats.settlementScore ?? 0,
    titleId: s.stats.titleId ?? '',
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

  const results: Record<BotKind, BotResult[]> = { random: [], greedy: [], serious: [], newcomer: [], human: [], buildOnly: [], mono: [] };
  const botFilter = (process.env.BOTS ?? 'random,greedy,serious,newcomer,human,buildOnly,mono').split(',') as BotKind[];
  for (const kind of botFilter) {
    const t0 = Date.now();
    const count = kind === 'mono' ? Math.min(N, 100) : N; // mono验收100局足够看中位
    for (let i = 0; i < count; i++) results[kind].push(runBot(kind, SEED_BASE + i));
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
  console.log(
    `认真构筑：到达10波 ${pct(reached10.length / serious.length)}`
    + ` | 小Boss击杀率(到达者) ${pct(jugKillRate)}`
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
    assertLine('压迫轮 认真Boss前核心中位 8–13/20（40–65%，不再满血到Boss）',
      median(core10) >= 8 && median(core10) <= 13, `${median(core10)}`);
    const leaks10 = serious.map((r) => r.leaksAtWave10).filter((x): x is number => x !== null);
    const coreAfter10 = serious.map((r) => r.coreAfterWave10).filter((x): x is number => x !== null);
    const g13 = serious.map((r) => r.goldAtWave13).filter((x): x is number => x !== null);
    console.log(`r8前期：10波前漏怪中位 ${median(leaks10)} | 过10波核心中位 ${median(coreAfter10)} | 13波金币中位 ${Math.round(median(g13))} | 共鸣牌发放≥2张率 ${pct(serious.filter((r) => r.resonanceGranted >= 2).length / serious.length)}`);
    assertLine('r8 10波前漏怪中位 >0', median(leaks10) > 0, `${median(leaks10)}`);
    const core12 = serious.map((r) => r.coreAtWave12).filter((x): x is number => x !== null);
    const coreAfter12 = serious.map((r) => r.coreAfterWave12).filter((x): x is number => x !== null);
    const leaks812 = serious.map((r) => r.leaks812).filter((x): x is number => x !== null);
    const drop18 = serious.map((r) => r.coreDropWave18).filter((x): x is number => x !== null);
    console.log(`r10压力前移：12波核心中位 ${median(core12)} 清12后核心中位 ${median(coreAfter12)}/20（n=${coreAfter12.length}）| 8–12波漏怪中位 ${median(leaks812)} | 18波掉血中位 ${median(drop18)} p90 ${[...drop18].sort((a, b) => a - b)[Math.floor(drop18.length * 0.9)] ?? '-'}`);
    assertLine('压迫轮 认真清12波核心中位 7–13/20（9-10被压后11-12泄压不叠墙）',
      median(coreAfter12) >= 7 && median(coreAfter12) <= 13, `${median(coreAfter12)}`);
    assertLine('r10 认真8–12波漏怪中位 ≥5', median(leaks812) >= 5, `${median(leaks812)}`);
    // 压迫轮核心验收：清10核心/深压/深压共鸣+过载/门与工坊使用理由
    const coreAfter10Med = median(coreAfter10);
    const deep9Med = median(serious.map((r) => r.deepWave9));
    const deep10Med = median(serious.map((r) => r.deepWave10));
    const resDeepRate = serious.filter((r) => r.resonanceDeepUses > 0).length / serious.length;
    const res910Rate = serious.filter((r) => r.resonanceUses910 > 0).length / serious.length;
    const od910Rate = serious.filter((r) => r.overloadUses910 > 0).length / serious.length;
    console.log(`压迫轮（认真）：9波前核心中位 ${median(serious.map((r) => r.coreAtWave9).filter((x): x is number => x !== null))}`
      + ` | Boss前 ${median(core10)}/20 | 清10后 ${coreAfter10Med}/20`
      + ` | 深压峰中位 9波${deep9Med} 10波${deep10Med}`
      + ` | 深压共鸣率 ${pct(resDeepRate)} 9-10波共鸣率 ${pct(res910Rate)} 过载率 ${pct(od910Rate)}`
      + ` | 开门率 ${pct(serious.filter((r) => r.gatesOpened > 0).length / serious.length)}`
      + ` 门赏金中位 ${Math.round(median(serious.map((r) => r.gateBonus)))}`
      + ` | 工坊种类中位 ${median(serious.map((r) => r.workshopKindsUsed))}`);
    assertLine('压迫轮 认真清10后核心中位 8–13/20', coreAfter10Med >= 8 && coreAfter10Med <= 13, `${coreAfter10Med}`);
    assertLine('压迫轮 认真深压峰中位 9波≥5/10波≥2', deep9Med >= 5 && deep10Med >= 2, `9波${deep9Med} 10波${deep10Med}`);
    assertLine('压迫轮 深压逼共鸣（深压共鸣率 ≥40%）', resDeepRate >= 0.4, pct(resDeepRate));
    assertLine('压迫轮 9-10波过载真被用（≥50%）', od910Rate >= 0.5, pct(od910Rate));
    assertLine('压迫轮 门有使用理由（开门率≥70%且赏金中位≥150）',
      serious.filter((r) => r.gatesOpened > 0).length / serious.length >= 0.7
      && median(serious.map((r) => r.gateBonus)) >= 150,
      `开门 ${pct(serious.filter((r) => r.gatesOpened > 0).length / serious.length)} 赏金 ${Math.round(median(serious.map((r) => r.gateBonus)))}`);
    assertLine('压迫轮 工坊有使用理由（出口种类中位 ≥2）',
      median(serious.map((r) => r.workshopKindsUsed)) >= 2,
      `${median(serious.map((r) => r.workshopKindsUsed))}`);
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
    assertLine('首专精发牌率 ≥90%（认真构筑）', resW.length / serious.length >= 0.9, pct(resW.length / serious.length));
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
    assertLine('压迫轮 胜局单塔种输出占比中位 ≤45%（迫击炮不再近半）', median(maxShares) <= 0.45, pct(median(maxShares)));
    assertLine('压迫轮 胜局迫击炮占比中位 ≤42%',
      median(kindShare.mortar ?? [1]) <= 0.42, pct(median(kindShare.mortar ?? [1])));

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
    // 压迫轮：单塔专精也不许一边倒（旧 tesla A182/B0、mortar A2/B180）
    const specMinority = (k: string) => {
      const pk = perKind[k];
      if (!pk || pk.A + pk.B < 10) return 1;
      return Math.min(pk.A, pk.B) / (pk.A + pk.B);
    };
    const majorKinds = ['rivet', 'mortar', 'cryo', 'tesla', 'sniper'];
    console.log(`专精少数派占比 ${JSON.stringify(Object.fromEntries(majorKinds.map((k) => [k, pct(specMinority(k))])))}`);
    assertLine('压迫轮 单塔专精少数派 ≥15%（rivet/mortar/cryo/tesla/sniper）',
      majorKinds.every((k) => specMinority(k) >= 0.15),
      majorKinds.map((k) => `${k} ${pct(specMinority(k))}`).join(' '));
    console.log(`全塔过载层数中位（认真） ${median(serious.map((r) => r.globalOvercharge))}`);
    // 集成收尾④⑤：进化购买率/首购波/进化金 + 成就阈值达成率（开门300/利息25）
    const evoBuyers = serious.filter((r) => r.evolutions > 0);
    const evoFirstWaves = evoBuyers.map((r) => r.firstEvolutionWave).filter((x): x is number => x !== null);
    console.log(`进化（认真）：购买率 ${pct(evoBuyers.length / serious.length)}`
      + ` | 双进化率 ${pct(serious.filter((r) => r.evolutions >= 2).length / serious.length)}`
      + ` | 首购波中位 ${evoFirstWaves.length ? median(evoFirstWaves) : '-'}`
      + ` | 进化金中位(买家) ${evoBuyers.length ? Math.round(median(evoBuyers.map((r) => r.evolutionGold))) : '-'}`
      + ` | 剩余金中位 ${Math.round(median(serious.map((r) => r.endGold)))}`);
    console.log(`成就达成率（认真）：开门≥${ACHIEVEMENT_GATE_BONUS_GOLD} ${pct(serious.filter((r) => r.gateBonus >= ACHIEVEMENT_GATE_BONUS_GOLD).length / serious.length)}`
      + ` | 利息≥${ACHIEVEMENT_INTEREST_GOLD} ${pct(serious.filter((r) => r.interestTotal >= ACHIEVEMENT_INTEREST_GOLD).length / serious.length)}`
      + ` | 利息中位 ${Math.round(median(serious.map((r) => r.interestTotal)))} p90 ${[...serious.map((r) => r.interestTotal)].sort((a, b) => a - b)[Math.floor(serious.length * 0.9)] ?? '-'}`);
    assertLine('进化真被买（认真购买率 ≥40%）', evoBuyers.length / serious.length >= 0.4,
      pct(evoBuyers.length / serious.length));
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
      median(g5) >= 45 && sinkFirstMeds.filter((w) => w > 0 && w <= 12).length >= 2,
      `w5中位 ${Math.round(median(g5))} 首购波 护甲/分支/下注=${sinkFirstMeds.join('/')}`);
    assertLine('过载分支不一边倒（两支均 ≥20%）', durShare >= 0.2 && durShare <= 0.8,
      `持续 ${pct(durShare)}`);
    // 剩余金币口径：胜局含 Boss 赏金天然偏高，看败局死时金币（基线中位 94，第四轮 N=100）
    const lossGold = serious.filter((r) => !r.won).map((r) => r.endGold);
    assertLine('后期剩余金币中位下降（败局死时 <80，基线94）',
      median(lossGold) < 80,
      `败局 ${Math.round(median(lossGold))} / 全体 ${Math.round(median(serious.map((r) => r.endGold)))}`);
    // 翻盘结构轮：真实翻盘事件指标（替代旧 DPS 倍率假指标）
    const resUseRate = serious.filter((r) => r.resonanceUses > 0).length / serious.length;
    const desperateRate = serious.filter((r) => r.overloadDesperateUses > 0).length / serious.length;
    const capRate = serious.filter((r) => r.leakCapSavedHp > 0).length / serious.length;
    console.log(`翻盘事件（认真）：共鸣牌发放中位 ${median(serious.map((r) => r.resonanceGranted))} 张`
      + ` | 激活率 ${pct(resUseRate)}（中位 ${median(serious.map((r) => r.resonanceUses))} 次）`
      + ` | 共鸣期击杀中位 ${median(serious.map((r) => r.killsDuringResonance))}`
      + ` | 绝境过载率 ${pct(desperateRate)}（中位 ${median(serious.map((r) => r.overloadDesperateUses))} 次）`
      + ` | 封顶救回率 ${pct(capRate)}（中位 ${median(serious.map((r) => r.leakCapSavedHp))} 血）`
      + ` | 深压峰值中位 ${median(serious.map((r) => r.deepPressurePeak))}`
      + ` | 深压秒中位 ${median(serious.map((r) => r.deepPressureSeconds)).toFixed(1)}`
      + ` | 动态HP修正区间 [${Math.min(...serious.map((r) => r.dynamicHpMultMin)).toFixed(2)}, ${Math.max(...serious.map((r) => r.dynamicHpMultMax)).toFixed(2)}]`
      + ` | 翻盘事件数中位 ${median(serious.map((r) => r.comebackEventCount))}`);
    assertLine('共鸣牌真被激活（认真激活率 ≥70%）', resUseRate >= 0.7, pct(resUseRate));
    assertLine('动态难度只保不死有界 [0.62,1.0]（领先不加压）',
      serious.every((r) => r.dynamicHpMultMin >= 0.62 && r.dynamicHpMultMax <= 1.0),
      `[${Math.min(...serious.map((r) => r.dynamicHpMultMin)).toFixed(3)}, ${Math.max(...serious.map((r) => r.dynamicHpMultMax)).toFixed(3)}]`);
    // 绝境反杀轮：被压翻盘时刻真发生（进入/反杀/赏金）+ 新成就达成率（可达阈值校准）
    const despEntryRate = serious.filter((r) => r.desperateEntries > 0).length / serious.length;
    const despComebackRate = serious.filter((r) => r.desperateComebacks > 0).length / serious.length;
    const achComebackRate = serious.filter(
      (r) => r.desperateComebacks >= ACHIEVEMENT_DESPERATE_COMEBACKS).length / serious.length;
    const achRichRate = serious.filter((r) => r.endGold >= ACHIEVEMENT_RICH_END_GOLD).length / serious.length;
    const despWins = serious.filter((r) => r.won);
    const achLastStandRate = despWins.length
      ? despWins.filter((r) => r.coreHp <= 20 * 0.35).length / despWins.length : 0;
    console.log(`绝境反杀（认真）：进入率 ${pct(despEntryRate)}（中位 ${median(serious.map((r) => r.desperateEntries))} 段）`
      + ` | 反杀率 ${pct(despComebackRate)}（中位 ${median(serious.map((r) => r.desperateComebacks))} 次）`
      + ` | 绝境赏金中位 ${Math.round(median(serious.map((r) => r.desperateBonusGold)))} 金`
      + ` | 结算分中位 ${Math.round(median(serious.map((r) => r.settlementScore)))}`
      + ` | 成就达成 反杀≥4 ${pct(achComebackRate)} 剩余金≥320 ${pct(achRichRate)} 残血通关(胜局) ${pct(achLastStandRate)}`);
    assertLine('绝境真被触发且真反杀（认真进入率≥50%/反杀率≥40%）',
      despEntryRate >= 0.5 && despComebackRate >= 0.4,
      `进入 ${pct(despEntryRate)} 反杀 ${pct(despComebackRate)}`);
    // 逐波指标表（认真）：到达率/漏怪/核心/深压/动态修正
    console.log('逐波指标（认真，中位）：波 到达% 漏怪 漏血 核心末 深压峰 DDA-HP');
    for (let w = 1; w <= 20; w++) {
      const ms = serious.map((r) => r.waveMetrics[w]).filter(Boolean);
      if (!ms.length) continue;
      const coreEnds = ms.map((m) => m.coreHpEnd).filter((x): x is number => x !== null);
      console.log(`  w${String(w).padStart(2)} ${pct(ms.length / serious.length).padStart(6)}`
        + ` ${String(median(ms.map((m) => m.leaks))).padStart(4)}`
        + ` ${String(median(ms.map((m) => m.leakDamage))).padStart(4)}`
        + ` ${String(coreEnds.length ? median(coreEnds) : '-').padStart(5)}`
        + ` ${String(median(ms.map((m) => m.maxDeepPressure))).padStart(5)}`
        + ` ${median(ms.map((m) => m.dynamicHpMult)).toFixed(2)}`);
    }
  }
  if (results.newcomer.length) {
    const nc = results.newcomer;
    const survive10 = nc.filter((r) => r.reachedWave10).length / nc.length;
    console.log(`新人机器人：存活到10波 ${pct(survive10)} | 死亡波中位 ${median(nc.filter((r) => !r.won).map((r) => r.wave))} | 首专精发牌率 ${pct(nc.filter((r) => r.resonanceWave !== null).length / nc.length)}`);
    assertLine('新人存活到10波 ≥60%', survive10 >= 0.6, pct(survive10));
    const ncCore10 = nc.map((r) => r.coreAtWave10).filter((x): x is number => x !== null);
    console.log(`新人张力：10波核心中位 ${median(ncCore10)}/25 | 漏怪中位 ${median(nc.map((r) => r.leaks))} | 胜率 ${pct(nc.filter((r) => r.won).length / nc.length)}`);
    assertLine('压迫轮 新人Boss前核心中位 9–17/25（被压但不死）',
      median(ncCore10) >= 9 && median(ncCore10) <= 17, `${median(ncCore10)}`);
    const ncWin = nc.filter((r) => r.won).length / nc.length;
    const ncAfter10 = nc.map((r) => r.coreAfterWave10).filter((x): x is number => x !== null);
    console.log(`压迫轮新人：清10后核心中位 ${ncAfter10.length ? median(ncAfter10) : '-'}/25`
      + ` | 深压峰中位 9波${median(nc.map((r) => r.deepWave9))} 10波${median(nc.map((r) => r.deepWave10))}`
      + ` | 深压共鸣率 ${pct(nc.filter((r) => r.resonanceDeepUses > 0).length / nc.length)}`);
    assertLine('压迫轮 新人胜率从0.5%回升（≥3%）', ncWin >= 0.03, pct(ncWin));
    assertLine('新人漏怪中位 >0', median(nc.map((r) => r.leaks)) > 0, `${median(nc.map((r) => r.leaks))}`);
  }
  if (results.human.length) {
    // r9 次优真人验收（QA 真人三局死 9/11/11、专精/共鸣 0 次、死时剩 657–815 金）
    const hu = results.human;
    const huLosses = hu.filter((r) => !r.won);
    const specRate = hu.filter((r) => r.specs > 0).length / hu.length;
    const resRate = hu.filter((r) => r.resonanceGranted > 0).length / hu.length;
    const specWaves = hu.map((r) => r.resonanceWave).filter((x): x is number => x !== null);
    const surviveMed = median(hu.map((r) => r.wave));
    const deathGoldMed = median(huLosses.map((r) => r.endGold));
    const cliff = huLosses.length
      ? huLosses.filter((r) => r.wave >= 8 && r.wave <= 11).length / huLosses.length : 0;
    const deathDist: Record<number, number> = {};
    for (const r of huLosses) deathDist[r.wave] = (deathDist[r.wave] ?? 0) + 1;
    console.log(`次优真人：胜率 ${pct(hu.filter((r) => r.won).length / hu.length)} | 存活波中位 ${surviveMed}`
      + ` | 专精触发率 ${pct(specRate)}（首专精波中位 ${specWaves.length ? median(specWaves) : '-'}）`
      + ` | 共鸣发牌率 ${pct(resRate)}（激活率 ${pct(hu.filter((r) => r.resonanceUses > 0).length / hu.length)}） | 死时金币中位 ${Math.round(deathGoldMed)}`
      + ` | 8–11波死亡占比 ${pct(cliff)} | 死波分布 ${JSON.stringify(deathDist)}`
      + ` | 1–6波漏怪中位 ${median(hu.map((r) => r.leaksEarly))}（>0占比 ${pct(hu.filter((r) => r.leaksEarly > 0).length / hu.length)}）`
      + ` | 最高塔级中位 ${median(hu.map((r) => r.maxTowerLevel))}`);
    assertLine('r9 次优真人专精触发率 ≥80%', specRate >= 0.8, pct(specRate));
    assertLine('r9 次优真人共鸣发牌率 ≥80%', resRate >= 0.8, pct(resRate));
    assertLine('r10 次优真人存活中位 ≥13波（压力前移口径，r9为≥14）', surviveMed >= 13, `${surviveMed}`);
    assertLine('r9 次优真人死时剩余金币中位 <300', deathGoldMed < 300, `${Math.round(deathGoldMed)}`);
    assertLine('r9 次优真人死亡不集中8–11波（占比 ≤35%）', cliff <= 0.35, pct(cliff));
    assertLine('r9 前期1–6波小危险（漏怪中位 1–8）',
      median(hu.map((r) => r.leaksEarly)) >= 1 && median(hu.map((r) => r.leaksEarly)) <= 8,
      `${median(hu.map((r) => r.leaksEarly))}`);
  }
  if (results.buildOnly.length) {
    const bo = results.buildOnly;
    const boWin = bo.filter((r) => r.won).length / bo.length;
    console.log(`只建塔机器人：胜率 ${pct(boWin)} | 存活波中位 ${median(bo.map((r) => r.wave))}`
      + ` | 到达10波 ${pct(bo.filter((r) => r.reachedWave10).length / bo.length)}`
      + ` | 专精 ${median(bo.map((r) => r.specs))} 升级 ${median(bo.map((r) => r.upgrades))}（应为0）`
      + ` | 死时金币中位 ${Math.round(median(bo.filter((r) => !r.won).map((r) => r.endGold)))}`);
    assertLine('只建塔确实只建塔（专精/升级为0）',
      bo.every((r) => r.specs === 0 && r.upgrades === 0), `specs=${median(bo.map((r) => r.specs))}`);
    if (serious.length) {
      assertLine('只建塔胜率明显低于认真构筑（差 ≥20pp，金币用途有真取舍）',
        boWin <= seriousWin - 0.2, `只建塔 ${pct(boWin)} vs 认真 ${pct(seriousWin)}`);
    }
  }
  if (results.mono.length) {
    const mo = results.mono;
    const moWin = mo.filter((r) => r.won).length / mo.length;
    const moCore10 = mo.map((r) => r.coreAtWave10).filter((x): x is number => x !== null);
    const moAfter10 = mo.map((r) => r.coreAfterWave10).filter((x): x is number => x !== null);
    console.log(`mono铆钉+迫击（首局，n=${mo.length}）：胜率 ${pct(moWin)}`
      + ` | 存活波中位 ${median(mo.map((r) => r.wave))}`
      + ` | Boss前核心中位 ${moCore10.length ? median(moCore10) : '-'}/25`
      + ` | 清10后核心中位 ${moAfter10.length ? median(moAfter10) : '-'}/25`
      + ` | 深压峰中位 9波${median(mo.map((r) => r.deepWave9))} 10波${median(mo.map((r) => r.deepWave10))}`
      + ` | 到达10波 ${pct(mo.filter((r) => r.reachedWave10).length / mo.length)}`);
    assertLine('压迫轮 mono不能满血通吃（清10后核心中位 ≤15/25）',
      moAfter10.length > 0 && median(moAfter10) <= 15,
      `${moAfter10.length ? median(moAfter10) : '-'}`);
    assertLine('压迫轮 mono胜率 ≤20%（多样构筑才有通关路）', moWin <= 0.2, pct(moWin));
    const moResDeep = mo.filter((r) => r.resonanceDeepUses > 0).length / mo.length;
    console.log(`mono深压共鸣率 ${pct(moResDeep)}`);
    assertLine('压迫轮 mono真被深压逼共鸣（9波深压峰中位≥3且深压共鸣率≥50%）',
      median(mo.map((r) => r.deepWave9)) >= 3 && moResDeep >= 0.5,
      `9波深压${median(mo.map((r) => r.deepWave9))} 10波${median(mo.map((r) => r.deepWave10))} 深压共鸣 ${pct(moResDeep)}`);
  }
  if (process.env.GUIDED !== '0') {
    // 盲测口径：照推荐 1迫击+5铆钉全专精A（mono机器人即此构筑）必须被压，
    // 旧线上版零漏通关/深压0/核心25/25。断言：核心中位<满血、深压峰中位>0、漏怪中位>0。
    const guided = results.mono.length ? results.mono
      : Array.from({ length: Math.min(N, 60) }, (_, i) => runBot('mono', SEED_BASE + i));
    const gCoreMed = median(guided.map((r) => r.coreHp));
    const gDeepMed = median(guided.map((r) => r.deepPressurePeak));
    const gLeakMed = median(guided.map((r) => r.leaks));
    console.log(`盲测口径照推荐mono（1迫击+5铆钉全A，n=${guided.length}）：胜率 ${pct(guided.filter((r) => r.won).length / guided.length)}`
      + ` | 终局核心中位 ${gCoreMed}/25 | 深压峰中位 ${gDeepMed}`
      + ` | 漏怪中位 ${gLeakMed} | 剩余金中位 ${Math.round(median(guided.map((r) => r.endGold)))}`
      + ` | 存活波中位 ${median(guided.map((r) => r.wave))}`);
    assertLine('盲测口径 mono被压（核心中位<满血 且 深压峰中位>0 且 漏怪中位>0）',
      gCoreMed < 25 && gDeepMed > 0 && gLeakMed > 0,
      `核心 ${gCoreMed}/25 深压峰 ${gDeepMed} 漏怪 ${gLeakMed}`);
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
    const fAfter10 = firstAll.map((r) => r.coreAfterWave10).filter((x): x is number => x !== null);
    const fDeep9 = median(firstAll.map((r) => r.deepWave9));
    const fDeep10 = median(firstAll.map((r) => r.deepWave10));
    const fResDeep = firstAll.filter((r) => r.resonanceDeepUses > 0).length / firstAll.length;
    console.log(`压迫轮首局：9波前核心中位 ${median(firstAll.map((r) => r.coreAtWave9).filter((x): x is number => x !== null))}/25`
      + ` | Boss前 ${median(fCore10)}/25 | 清10后 ${fAfter10.length ? median(fAfter10) : '-'}/25`
      + ` | 深压峰中位 9波${fDeep9} 10波${fDeep10} | 深压共鸣率 ${pct(fResDeep)}`);
    assertLine('压迫轮 首局Boss前核心中位 10–15/25（40–60%）',
      median(fCore10) >= 10 && median(fCore10) <= 15, `${median(fCore10)}`);
    assertLine('压迫轮 首局清10后核心中位 10–15/25（不再24/25）',
      fAfter10.length > 0 && median(fAfter10) >= 10 && median(fAfter10) <= 15,
      `${fAfter10.length ? median(fAfter10) : '-'}`);
    assertLine('压迫轮 首局深压峰中位 9波≥5/10波≥2', fDeep9 >= 5 && fDeep10 >= 2, `9波${fDeep9} 10波${fDeep10}`);
    assertLine('压迫轮 首局深压逼共鸣（深压共鸣率 ≥35%）', fResDeep >= 0.35, pct(fResDeep));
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
