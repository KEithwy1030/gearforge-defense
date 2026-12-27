// Gearforge Defense 模拟引擎：纯逻辑、固定步长 dt=1/30、种子确定性。
// 不碰 Phaser/DOM/localStorage，不用 Math.random/Date.now。
// 数值全部来自 RunConfig.balance（默认 DEFAULT_BALANCE，源头 DESIGN.md）。
import {
  ANTI_AIR_MULT, BASE_EVENT_POOL, CORE_PLATING_CAP, CORE_PLATING_HP, DEFAULT_BALANCE, DT,
  EVENT_WAVES, FIRST_RUN_CORE_BONUS, FIRST_RUN_GOLD_BONUS, FIRST_RUN_SUPPLY_GOLD,
  FIRST_RUN_EARLY_BOUNTY_MULT, FIRST_RUN_EARLY_SUPPLY, FIRST_RUN_EARLY_WAVES,
  FIRST_RUN_OVERLOAD_CD_MULT, FIRST_RUN_GATE_TRIAL_WAVE, FIRST_WAVE_PREP_SECONDS, WAVE1_HEAD_START_CELLS,
  FIRST_RUN_SUPPLY_WAVES, GRID_COLS, GRID_ROWS, OVERLOAD_BRANCH_COST,
  OVERLOAD_BRANCH_DURATION_BONUS, OVERLOAD_BRANCH_RAPID_CD_MULT, STARTER_TOWERS,
  WAGER_BOUNTY_MULT, WAGER_COST, WAGER_HP_MULT, corePlatingCost, firstRunHpFactor,
  BOSS_CLEAR_SUPPLY_GOLD, EARLY_PRESSURE, HEAT_DMG_MULT, MAPS, globalOverchargeMult, overchargeMult,
  RESONANCE_DAMAGE_MULT, RESONANCE_SECONDS, firstSpecCost, globalOverchargeCost, isHeatCell, latePressure, overchargeCost, pathCells,
  RESONANCE_RENEW_WAVES, LATE_CORE_REPAIR_WAVE, LATE_CORE_REPAIR_HP, CLEAR17_SUPPLY_GOLD,
  MID_REPAIR_WAVES, MID_REPAIR_HP, MID_REPAIR_THRESHOLD, MID_REPAIR_SUPPLY_GOLD,
  RESONANCE_CHARGE_MAX, RESONANCE_SLOW_PCT, RESONANCE_SLOW_SECONDS,
  DEEP_PRESSURE_PROGRESS, DEEP_PRESSURE_THRESHOLD, leakCapForWave,
  OVERLOAD_LEAK_CD_REDUCTION, OVERLOAD_DESPERATE_CORE_FRACTION,
  OVERLOAD_DESPERATE_SECONDS, OVERLOAD_DESPERATE_FIRE_RATE_MULT,
  DDA_HP_MIN, DDA_HP_MAX, SUPPORT_SPAWN_FRACTION, TAIL_RELIEF_FRACTION,
  TAIL_INTERVAL_MULT, HEAD_INTERVAL_MULT, SPAWN_INTERVAL_SCALE,
  RELICS, OVERCHARGE_CAP, GLOBAL_OVERCHARGE_CAP, EVOLUTION_CAP,
  evolutionCost, evolutionMult, sellRefund,
  CHALLENGE_AFFIXES, DESPERATE_CORE_FRACTION, DESPERATE_BOUNTY_BONUS,
  DESPERATE_BOUNTY_BONUS_RELIC, DESPERATE_CHARGE_MULT, DESPERATE_KILLS_PER_RESONANCE, DESPERATE_DEEP_SUSTAIN_SECONDS, DESPERATE_EPISODE_BONUS_CAP, DESPERATE_REENTRY_COOLDOWN_SECONDS, DESPERATE_CORE_EPISODE_BONUS_CAP, DESPERATE_COMEBACK_HEAL, DESPERATE_COMEBACK_HEAL_CAP,
  DESPERATE_COMEBACK_MIN_KILLS, DESPERATE_EXIT_DEEP,
  HEARTGEAR_OVERCLOCK_COST, HEARTGEAR_OVERCLOCK_MULT,
  SCORE_PER_WAVE, SCORE_PER_KILL, SCORE_PER_CORE_HP, SCORE_WIN_BONUS,
  SCORE_PER_COMEBACK, SCORE_PER_END_GOLD,
  NEAR_SAVE_PROGRESS, NEAR_SAVE_GOLD, NEAR_SAVE_CAP_PER_WAVE,
} from './balance';
import { Rng } from './rng';
import type {
  Affix, BalanceTable, EnemyKind, EnemyState, PlayerAction, ProjectileState,
  RunConfig, RunStats, Seed, Sim, SimEvent, SimState, SpecId, TowerKind,
  TowerLevelStats, TowerState, WaveMetric,
} from './types';

interface Pt { x: number; y: number }

interface ITower extends TowerState {
  shotCount: number;
  pulseTimer: number;
}

interface IEnemy extends EnemyState {
  route: Pt[];
  seg: number; // 当前航段下标（route[seg] -> route[seg+1]）
  distAlong: number;
  totalLength: number;
  baseSpeed: number;
  armor: number;
  vulnLeft: number; // 霜爆易伤剩余
  vulnPct: number; // 当前易伤比例（基础霜冻 0.10 / 专精B 0.35）
  staticStacks: number;
  staticLeft: number;
  sinceDamaged: number; // 护盾回复计时
  mortarHitTick: number; // 上次吃迫击炮溅射的 tick（集束同敌递减）
  mortarHitChain: number; // 0.5秒内连吃溅射次数
  summonTimer: number;
  bossSummonTimer: number;
  bossDisableTimer: number;
  infightDps: number; // 锈潮内讧：每秒自伤（0 = 无）
  dead: boolean;
  leaked: boolean;
  spawnWave: number;
}

interface IProjectile extends ProjectileState {
  kind: TowerKind;
  spec: SpecId | null;
  speed: number; // 格/秒（迫击炮用 flightLeft 插值）
  flightLeft: number;
  flightTotal: number;
  fromX: number;
  fromY: number;
  stunSeconds: number;
  pierceArmor: boolean;
  slowPct: number;
  slowSeconds: number;
  freezeSeconds: number;
  vulnPct: number; // 命中附加易伤比例（0=无）
  groundOnly: boolean;
  crit: boolean;
}

interface SpawnEntry { kind: EnemyKind; elite: boolean; lane?: 'A' | 'B' } // lane=护卫强制走该捷径门分压（门关也走，开门才有赏金）

const round2 = (n: number) => Math.round(n * 100) / 100;
const dist = (ax: number, ay: number, bx: number, by: number) => {
  const dx = bx - ax;
  const dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
};
const isBoss = (k: EnemyKind) => k === 'juggernaut' || k === 'rustKing';

function emptyStats(): RunStats {
  return {
    kills: 0, leaks: 0, leakDamageTotal: 0,
    goldFromBounty: 0, goldFromGateBonus: 0, goldFromInterest: 0,
    goldFromEarlyCall: 0, goldFromFurnace: 0, goldFromClearBonus: 0, goldFromEvents: 0,
    towersBuilt: 0, towersSold: 0, upgrades: 0, specsChosen: 0, maxSpecsSimultaneous: 0,
    skillsUsed: 0, skillsUsedByKind: { overload: 0, arcStrike: 0 },
    gatesOpened: 0, eventsChosen: [],
    wavesCleared: 0, highestWaveReached: 1,
    juggernautKilled: false, bossKilled: false, bossKillPathProgress: null, bossPhaseReached: 0,
    revived: false, damageDealt: 0, damageByKind: {}, specPicks: {},
    damageByWave: {}, combatSecondsByWave: {}, waveMetrics: {}, comebackEvents: [],
    goldEarned: 0, gateBonusTotal: 0, interestTotal: 0, earlyBonusTotal: 0,
    coreDamageTaken: 0, durationTicks: 0, leakedKinds: {}, bossKillProgress: 1,
    resonanceCombatSeconds: 0, resonancePrepBurnSeconds: 0,
    resonanceEngagedSeconds: 0, resonanceIdleBurnSeconds: 0, resonanceTriggers: 0, coreRepairTotal: 0,
    resonanceChargesGranted: 0, resonanceChargesWasted: 0, resonanceUses: 0,
    killsDuringResonance: 0, leaksDuringResonance: 0,
    overloadDesperateUses: 0, overloadCooldownChargedByKills: 0,
    overloadCooldownChargedByLeaks: 0, leakCapSavedHp: 0, bossCannonDamage: 0,
    deepPressurePeak: 0, deepPressureSeconds: 0,
    dynamicHpMultMin: 1, dynamicHpMultMax: 1,
    corePlatingBought: 0, evolutionsBought: 0, evolutionGoldSpent: 0,
    overloadBranchPicks: { duration: 0, rapid: 0 },
    wagersPlaced: 0, sinkGoldSpent: { plating: 0, branch: 0, wager: 0, globalOvercharge: 0, evolution: 0, heartgear: 0 },
    firstRunSupplyGold: 0,
    desperateEntries: 0, desperateComebacks: 0, desperateKills: 0,
    desperateBonusGold: 0, desperateSeconds: 0, heartgearBought: false,
    endGold: 0, coreHpEnd: 0, coreHpMaxEnd: 0, settlementScore: 0, titleId: 'apprenticeSmith',
  };
}

/** 结算分数（纯函数，表现层/mock 可复算）：剩余金币 1:1 转分，铭纹倍率乘总分。 */
export function settlementScoreOf(args: {
  wavesCleared: number; kills: number; coreHp: number; won: boolean;
  desperateComebacks: number; endGold: number; affixScoreMult?: number;
}): number {
  const base = args.wavesCleared * SCORE_PER_WAVE + args.kills * SCORE_PER_KILL
    + Math.max(0, args.coreHp) * SCORE_PER_CORE_HP + (args.won ? SCORE_WIN_BONUS : 0)
    + args.desperateComebacks * SCORE_PER_COMEBACK
    + Math.max(0, args.endGold) * SCORE_PER_END_GOLD;
  return Math.floor(base * (args.affixScoreMult ?? 1));
}

/** 结算称号（纯函数，优先级从上到下；文案在表现层 i18n 按 titleId 查）。 */
export function runTitleOf(args: {
  won: boolean; leaks: number; coreHp: number; coreHpMax: number;
  desperateComebacks: number; endGold: number; wave: number;
}): string {
  const coreFrac = args.coreHpMax > 0 ? args.coreHp / args.coreHpMax : 1;
  if (args.won && args.leaks === 0) return 'flawlessGear'; // 无伤齿轮
  if (args.desperateComebacks >= 3) return 'desperateKing'; // 绝境之王
  if (args.won && coreFrac <= DESPERATE_CORE_FRACTION) return 'lastGear'; // 最后齿轮
  if (args.desperateComebacks >= 2) return 'comebackSmith'; // 反杀工匠
  if (args.won && args.endGold >= 800) return 'richSmith'; // 富甲工坊
  if (args.won) return 'rustBreaker'; // 破锈者
  if (args.desperateComebacks >= 1) return 'desperateFighter'; // 绝境斗士
  if (args.wave >= 15) return 'fallenSmith'; // 倒在决战前
  return 'apprenticeSmith'; // 学徒工匠
}

/** 塔当前等级的数值行（4 级 = 专精行；5 级 = 进化行：专精行 ×1.25–1.45 威力/产出、
 * 射程 +0.2、溅射 +0.2、减速 +5 点、光环 +30% 且半径 +0.3、超导连锁 +4 跳）。
 * 每种专精的规则变化在 fireTower/interestTerms/信标脉冲里按 level>=5 分支。 */
export function towerStats(balance: BalanceTable, t: TowerState): TowerLevelStats {
  const b = balance.towers[t.kind];
  if (t.level >= 4) {
    const row = t.spec === 'A' ? b.specA : b.specB;
    if (t.level < 5) return row;
    return {
      ...row,
      cost: evolutionCost(t.kind),
      damage: row.damage * evolutionMult(t.kind),
      range: row.range > 0 ? row.range + 0.2 : row.range,
      splashRadius: row.splashRadius ? row.splashRadius + (t.kind === 'mortar' ? 0.1 : 0.2) : row.splashRadius,
      slowPct: row.slowPct ? Math.min(0.75, row.slowPct + 0.05) : row.slowPct,
      chainCount: row.chainCount
        ? row.chainCount + (t.kind === 'tesla' && t.spec === 'A' ? 2 : 0) // v4进化连锁+6太强（占比49%）
        : row.chainCount,
      auraRadius: row.auraRadius ? row.auraRadius + 0.3 : row.auraRadius,
      auraFireRatePct: row.auraFireRatePct ? row.auraFireRatePct * 1.3 : row.auraFireRatePct,
      auraDamagePct: row.auraDamagePct ? row.auraDamagePct * 1.3 : row.auraDamagePct,
      auraRangePct: row.auraRangePct ? row.auraRangePct + 0.05 : row.auraRangePct,
      payout: row.payout ? row.payout * evolutionMult(t.kind) : row.payout,
    };
  }
  return b.levels[t.level - 1];
}

interface Aura { fireRatePct: number; damagePct: number; rangePct: number }
const NO_AURA: Aura = { fireRatePct: 0, damagePct: 0, rangePct: 0 };

/** 光环取最强一座不叠加（DESIGN 2 节通用规则）。 */
function auraFor(towers: TowerState[], balance: BalanceTable, self: TowerState): Aura {
  let best: Aura = NO_AURA;
  for (const b of towers) {
    if (b.kind !== 'beacon' || b.id === self.id || b.disabledLeft > 0) continue;
    const s = towerStats(balance, b);
    if (dist(b.col, b.row, self.col, self.row) > (s.auraRadius ?? 0)) continue;
    const oc = overchargeMult(b.overcharge ?? 0);
    const cand: Aura = {
      fireRatePct: (s.auraFireRatePct ?? 0) * oc,
      damagePct: (s.auraDamagePct ?? 0) * oc,
      rangePct: s.auraRangePct ?? 0,
    };
    if (cand.fireRatePct > best.fireRatePct
      || (cand.fireRatePct === best.fireRatePct && cand.damagePct > best.damagePct)) best = cand;
  }
  return best;
}

export function createSim(config: RunConfig, seed: Seed): Sim {
  // 场景层可能传空 balance 占位：缺数值表时回退默认表，不崩。
  const balance = config.balance && config.balance.towers ? config.balance : DEFAULT_BALANCE;
  const map = MAPS[config.mapId];
  const rng = new Rng(seed);
  // 双遗物槽（集成收尾轮）：relicIds ∪ {relicId, relicId2} 去重、过滤无效 id、至多 2 件同时生效。
  const validRelics = new Set(RELICS.map((r) => r.id));
  const relicIds = [...new Set(
    [...(config.relicIds ?? []), config.relicId, config.relicId2]
      .filter((x): x is string => !!x && validRelics.has(x)),
  )].slice(0, 2);
  const hasRelic = (id: string): boolean => relicIds.includes(id);
  // 挑战铭纹（绝境轮）：去重/过滤非法后效果乘法叠加；能不能选由 meta 层管。
  const affixDefs = CHALLENGE_AFFIXES.filter((a) => (config.challengeAffixes ?? []).includes(a.id));
  const affixSpeedMult = affixDefs.reduce((m, a) => m * a.speedMult, 1);
  const affixHpMult = affixDefs.reduce((m, a) => m * a.hpMult, 1);
  const affixBountyMult = affixDefs.reduce((m, a) => m * a.bountyMult, 1);
  const affixScoreMult = affixDefs.reduce((m, a) => m * a.scoreMult, 1);
  const affixEliteFromWave = affixDefs.reduce<number | null>(
    (min, a) => (a.eliteFromWave === null ? min : min === null ? a.eliteFromWave : Math.min(min, a.eliteFromWave)), null);
  const quiet = !!config.quietEvents;
  const diff = balance.difficulty[config.difficulty];
  const unlockedSkills = config.unlockedSkills
    ?? (config.arcStrikeUnlocked === undefined
      ? ['overload', 'arcStrike'] as const
      : config.arcStrikeUnlocked ? ['overload', 'arcStrike'] as const : ['overload'] as const);
  const eventPool = config.eventPool.length > 0 ? [...config.eventPool] : [...BASE_EVENT_POOL];

  // ---- 障碍：种子决定，不占路径/门廊/黄金位 ----
  const pathSet = pathCells(config.mapId);
  const corridorSet = new Set<string>();
  for (const g of Object.values(map.gates)) {
    for (const c of g.corridor) corridorSet.add(`${c.x},${c.y}`);
  }
  const goldenSet = new Set(map.goldenCells.map((c) => `${c.col},${c.row}`));
  const obstacleCandidates: { col: number; row: number }[] = [];
  for (let col = 0; col < GRID_COLS; col++) {
    for (let row = 0; row < GRID_ROWS; row++) {
      const k = `${col},${row}`;
      if (pathSet.has(k) || corridorSet.has(k) || goldenSet.has(k)) continue;
      if (col === map.core.x && row === map.core.y) continue;
      obstacleCandidates.push({ col, row });
    }
  }
  rng.shuffle(obstacleCandidates);
  const obstacles = obstacleCandidates.slice(0, balance.obstacleCount);
  const obstacleSet = new Set(obstacles.map((o) => `${o.col},${o.row}`));

  // 首局判定（第五轮）：显式 config.firstRun 优先；省略时「普通难度+仅起始4塔+无电弧打击」
  // 即新存档第 1 局（开启链保证第 2 局起必有狙击，画面层适配器不透传新字段也成立）。
  const firstRun = config.firstRun ?? (config.difficulty === 'normal'
    && config.unlockedTowers.every((k) => STARTER_TOWERS.includes(k))
    && !unlockedSkills.includes('arcStrike'));
  const coreHpMax = balance.coreHp + (hasRelic('relicCore') ? 6 : 0)
    + (firstRun ? FIRST_RUN_CORE_BONUS : 0);
  const state: SimState = {
    tick: 0,
    phase: 'prep',
    wave: 1,
    gold: balance.startGold + (hasRelic('relicGold') ? 80 : 0) + (firstRun ? FIRST_RUN_GOLD_BONUS : 0),
    coreHp: coreHpMax,
    coreHpMax,
    prepSecondsLeft: FIRST_WAVE_PREP_SECONDS, // 第六轮：第1波布防有限倒计时，自动开波（牌面打开时画面层暂停计时）
    prepUnlimited: false,
    gates: { A: false, B: false, cooldownLeft: 0 },
    gatesDisabled: { A: false, B: false },
    skillCooldowns: { overload: 0, arcStrike: 0 },
    overloadLeft: 0,
    overloadFireRateMult: 1,
    overloadDesperate: false,
    resonanceLeft: 0,
    resonanceCharges: 0,
    resonanceChargeMax: RESONANCE_CHARGE_MAX,
    resonanceSlowLeft: 0,
    resonancePending: false,
    deepPressure: 0,
    isDeepPressure: false,
    leakCapThisWave: leakCapForWave(coreHpMax),
    leakDamageThisWave: 0,
    dynamicHpMult: 1,
    dynamicBountyMult: 1,
    firstRun,
    corePlating: 0,
    overloadBranch: null,
    wagerWave: 0,
    globalOvercharge: 0,
    relicIds,
    evolutionsUsed: 0,
    evolutionCap: EVOLUTION_CAP + (hasRelic('relicEvolution') ? 1 : 0), // 遗物⑩三度进化
    airdropsLeft: 2,
    desperate: false,
    inDesperation: false,
    desperateEpisodeKills: 0,
    desperateEpisodeBonusGold: 0,
    heartgearOverclock: false,
    challengeAffixes: affixDefs.map((a) => a.id),
    towers: [],
    enemies: [],
    projectiles: [],
    obstacles,
    pendingEventChoice: null,
    enemiesRemaining: 0,
    arcStrikeUnlocked: unlockedSkills.includes('arcStrike'),
    stats: emptyStats(),
  };

  const towers = state.towers as ITower[];
  const enemies = state.enemies as IEnemy[];
  const projectiles = state.projectiles as IProjectile[];

  let nextId = 1;
  let spawnCounter = 0;
  let spawnQueue: SpawnEntry[] = [];
  let nearSavesThisWave = 0; // r13 险守计数（每波封顶）
  let spawnTimer = 0;
  let spawnInterval = 0.9;
  let spawnTotal = 0; // 本波计划生成数（尾部泄压进度口径）
  let spawnDone = 0;
  let reviveUsed = false;
  let airdropsUsed = 0;
  const gatePaid = { A: false, B: false }; // 首次开门费已付
  let waveRestart = false; // 续命后重开同一波：不重复发利钱/提前奖/事件
  const offeredEventWaves = new Set<number>();
  const usedEventCards = new Set<string>();
  // 事件/遗物造成的本局修正
  const mods = {
    nextWaveHpMult: 1, // 废料拍卖
    nextWaveBountyMult: 1, // 锈潮内讧
    nextWaveInfight: false,
    curWaveHpMult: 1, // 本波生效中的事件修正（开波时由 nextWave* 转入）
    curWaveBountyMult: 1,
    curWaveInfight: false,
    nextWaveExtraRunners: 0, // 核心共鸣
    elitesFromNextWave: false, // 锈王的注视
    bountyMult: 1, // 锈王的注视 +20%
    skillCooldownMult: (hasRelic('relicCooldown') ? 0.8 : 1),
    sellRateOverride: null as number | null, // 黑市零件 40%
    nextSpecFree: false,
    furnacePayoutMult: 1, // 双倍班次
    prepSeconds: balance.prepSeconds,
    firstSpecUsed: false,
  };

  // ---------- 翻盘结构轮 helpers ----------
  function ensureWaveMetric(wave: number): WaveMetric {
    let m = state.stats.waveMetrics[wave];
    if (!m) {
      m = {
        wave, plannedSpawns: 0, spawned: 0, kills: 0, leaks: 0,
        leakDamage: 0, leakCapSaved: 0, bossCannonDamage: 0,
        coreHpStart: state.coreHp, coreHpEnd: null,
        goldStart: Math.round(state.gold), goldEnd: null,
        combatSeconds: 0, damage: 0, maxAlive: 0, maxDeepPressure: 0,
        resonanceUses: 0, overloadUses: 0, overloadDesperateUses: 0,
        dynamicHpMult: state.dynamicHpMult, dynamicBountyMult: state.dynamicBountyMult,
        cleared: false,
      };
      state.stats.waveMetrics[wave] = m;
    }
    return m;
  }

  /** 深压 = 路径进度 ≥65% 的存活敌人数；同步状态暴露与峰值指标。 */
  function updateDeepPressure(): number {
    let n = 0;
    for (const e of enemies) {
      if (!e.dead && !e.leaked && e.pathProgress >= DEEP_PRESSURE_PROGRESS) n++;
    }
    state.deepPressure = n;
    state.isDeepPressure = n >= DEEP_PRESSURE_THRESHOLD;
    if (n > state.stats.deepPressurePeak) state.stats.deepPressurePeak = n;
    const m = state.stats.waveMetrics[state.wave];
    if (m && n > m.maxDeepPressure) m.maxDeepPressure = n;
    if (m && enemies.length > m.maxAlive) m.maxAlive = enemies.length;
    return n;
  }

  function recordComeback(kind: 'resonance' | 'overloadDesperate' | 'leakCap' | 'ddaRelief' | 'desperateEnter' | 'desperateComeback'): void {
    state.stats.comebackEvents.push({
      wave: state.wave, tick: state.tick, kind,
      coreHp: state.coreHp, deepPressure: updateDeepPressure(),
      enemiesAlive: enemies.length,
    });
  }

  /** 发一张共鸣充能牌（不自动触发）；满牌溢出记 wasted。 */
  function grantResonance(events: SimEvent[], source: 'firstSpec' | 'wave10' | 'wave16' | 'desperate'): void {
    if (state.resonanceCharges < RESONANCE_CHARGE_MAX) {
      state.resonanceCharges++;
      state.stats.resonanceChargesGranted++;
    } else {
      state.stats.resonanceChargesWasted++;
    }
    events.push({ type: 'resonanceCharged', charges: state.resonanceCharges, source });
  }

  // ---------- 绝境反杀（本轮）：被压=风险收益状态 ----------
  const coreDesperate = (): boolean => state.coreHp > 0
    && state.coreHp <= state.coreHpMax * DESPERATE_CORE_FRACTION;

  let desperateDeepTimer = 0; // 深压持续计时（瞬时深压是常态，持续压住才算绝境）
  let desperateCooldownLeft = 0; // 深压触发再入回气（核心触发不受限）
  let desperateCoreEpisode = false; // 本段是否核心触发（封顶更高）
  function enterDesperate(events: SimEvent[]): void {
    state.desperate = true;
    desperateCoreEpisode = coreDesperate();
    state.desperateEpisodeKills = 0;
    state.desperateEpisodeBonusGold = 0;
    state.stats.desperateEntries = (state.stats.desperateEntries ?? 0) + 1;
    recordComeback('desperateEnter');
    events.push({
      type: 'desperateEntered', wave: state.wave,
      deepPressure: state.deepPressure, coreHp: state.coreHp, coreHpMax: state.coreHpMax,
    });
  }

  /** 结束本段绝境：本段击杀 ≥3 记「绝境反杀」（事件+计数+遗物⑨发牌），否则静默结束。 */
  function endDesperate(events: SimEvent[], cause: 'waveClear' | 'pressureCleared'): void {
    if (!state.desperate) return;
    const kills = state.desperateEpisodeKills ?? 0;
    const bonusGold = Math.round(state.desperateEpisodeBonusGold ?? 0);
    state.desperate = false;
    desperateCooldownLeft = DESPERATE_REENTRY_COOLDOWN_SECONDS;
    state.desperateEpisodeKills = 0;
    state.desperateEpisodeBonusGold = 0;
    if (kills >= DESPERATE_COMEBACK_MIN_KILLS) {
      state.stats.desperateComebacks = (state.stats.desperateComebacks ?? 0) + 1;
      const m = state.stats.waveMetrics[state.wave];
      if (m) m.desperateComebacks = (m.desperateComebacks ?? 0) + 1;
      recordComeback('desperateComeback');
      // 反杀回血：核心+1（全程上限3），被压翻盘真有喘息
      const healedTotal = state.stats.desperateHealTotal ?? 0;
      if (firstRun && healedTotal < DESPERATE_COMEBACK_HEAL_CAP && state.coreHp > 0) {
        const healed = Math.min(DESPERATE_COMEBACK_HEAL, state.coreHpMax - state.coreHp);
        if (healed > 0) {
          state.coreHp += healed;
          state.stats.desperateHealTotal = healedTotal + healed;
          state.stats.coreRepairTotal += healed;
        }
      }
      events.push({
        type: 'desperateComeback', wave: state.wave, kills, bonusGold,
        coreHp: state.coreHp, cause,
      });
      // 2026-12-26 玩法轮：每局第一次绝境反杀发一张共鸣牌（被压活下来=挣到翻盘钮，
      // 不再只有遗物⑨才有）；遗物⑨仍每次反杀都发。牌上限2照旧，顺风局不触发不白给。
      if (hasRelic('relicDesperate') || (state.stats.desperateComebacks ?? 0) === 1) {
        grantResonance(events, 'desperate');
      }
    } else {
      events.push({ type: 'desperateEnded', wave: state.wave, kills });
    }
  }

  /** 每步战斗末尾判定绝境进出：深压≥5 持续 2.5 秒或核心≤35% 进入；
   * 深压解除（≤1 且核心>35%）退出。清波退出在 clearWave 里。 */
  function updateDesperate(events: SimEvent[]): void {
    if (state.phase !== 'combat' || state.coreHp <= 0) return;
    // r6 守卫：无塔漏怪不触发绝境反杀（没建塔被压不算反杀局）；塔卖光则本段静默作废
    if (state.towers.length === 0) {
      desperateDeepTimer = 0;
      if (state.desperate) {
        state.desperate = false;
        state.desperateEpisodeKills = 0;
        state.desperateEpisodeBonusGold = 0;
        events.push({ type: 'desperateEnded', wave: state.wave, kills: 0 });
      }
      return;
    }
    desperateCooldownLeft = Math.max(0, desperateCooldownLeft - DT);
    const deep = updateDeepPressure();
    if (!state.desperate) {
      desperateDeepTimer = deep >= DEEP_PRESSURE_THRESHOLD ? desperateDeepTimer + DT : 0;
      if (coreDesperate()
        || (desperateCooldownLeft <= 0
          && desperateDeepTimer >= DESPERATE_DEEP_SUSTAIN_SECONDS)) {
        desperateDeepTimer = 0;
        enterDesperate(events);
      }
    } else if (!coreDesperate() && deep <= DESPERATE_EXIT_DEEP) {
      endDesperate(events, 'pressureCleared');
    }
  }

  const clampDda = (x: number) => Math.min(DDA_HP_MAX, Math.max(DDA_HP_MIN, x));

  /**
   * 动态难度只保不死（压迫轮）：领先/满血绝不加压（满血碾过Boss靠护卫分压治，
   * 不靠偷偷涨血）；只有核心告急/连漏才 relief，HP 最低 0.78、赏金反向上调，
   * 让落后构筑（新人）有翻盘窗口但不保赢。下降步长≤0.08、回升≤0.04。
   */
  function computeNextWaveDda(clearedWave: number, events: SimEvent[]): void {
    const m = state.stats.waveMetrics[clearedWave];
    const coreFrac = state.coreHpMax > 0 ? state.coreHp / state.coreHpMax : 1;
    let target = 1;
    if (coreFrac <= 0.25) target -= 0.36;
    else if (coreFrac <= 0.4) target -= 0.16;
    else if (coreFrac <= 0.55) target -= 0.08; // v13半血以下轻 relief（新人）
    const leaks = m?.leaks ?? 0;
    if (leaks >= 12) target -= 0.28; // 绝境轮连漏 relief 加深（新人波15墙，认真单波漏≥12少见） // v22连漏分级 relief
    else if (leaks >= 7) target -= 0.05;
    if (state.gold < 80) target -= 0.02; // 钱包见底给追赶空间
    const prev = state.dynamicHpMult;
    // 下降≤0.10救命、回升≤0.08不长期躺 relief（v4：relief躺太久变雪崩）
    const next = clampDda(Math.min(prev + 0.08, Math.max(prev - 0.10, clampDda(target))));
    state.dynamicHpMult = Math.round(next * 1000) / 1000;
    state.dynamicBountyMult = Math.round(
      Math.min(1.16, Math.max(1, 1 + (1 - state.dynamicHpMult) * 0.7)) * 1000) / 1000; // v31落后赏金追赶加码
    if (state.dynamicHpMult <= 0.9 && prev > 0.9) recordComeback('ddaRelief');
    void events;
  }

  // ---------- 公式（DESIGN 4.2） ----------
  const hpMult = (w: number) => Math.pow(balance.hpBase, w - 1) * diff.hpMult
    * (w <= EARLY_PRESSURE.length ? EARLY_PRESSURE[w - 1] : 1) * latePressure(w); // r9 难度中段->后期
  const bountyMult = (w: number) => (1 + balance.bountyRatePerWave * (w - 1)) * diff.bountyMult;
  const speedMult = (w: number) => 1 + Math.min(balance.speedCap, balance.speedRatePerWave * (w - 1));

  function interestTerms(): { rate: number; cap: number } {
    const compound = towers.some((t) => t.kind === 'furnace' && t.level >= 4 && t.spec === 'A');
    // 进化利滚利熔炉（L5 A）：利钱 6%、上限 30（进化规则变化之一）
    const evolvedCompound = towers.some((t) => t.kind === 'furnace' && t.level >= 5 && t.spec === 'A');
    return {
      rate: evolvedCompound ? 0.06 : compound ? 0.04 : balance.interestRate,
      cap: (evolvedCompound ? 30 : compound ? 20 : balance.interestCap)
        + (hasRelic('relicInterest') ? 15 : 0),
    };
  }

  function sellRateFor(kind: TowerKind): number {
    if (mods.sellRateOverride !== null) return mods.sellRateOverride;
    if (hasRelic('relicSell')) return 0.85;
    return kind === 'furnace' ? balance.furnaceSellRate : balance.sellRate;
  }

  function specCost(t: ITower, spec: SpecId): number {
    const base = spec === 'A' ? balance.towers[t.kind].specA.cost : balance.towers[t.kind].specB.cost;
    if (mods.nextSpecFree) return 0;
    if (!mods.firstSpecUsed) return hasRelic('relicSpec') ? 0 : firstSpecCost(base); // r9 首专精大幅折扣（遗物⑦免费），见 balance FIRST_SPEC_FRACTION
    return base;
  }

  // ---------- 路线 ----------
  /** 按当前门状态拼地面路线（已在路上的不回头：路线在出生时定死）。 */
  function buildRoute(routeIdx: number, forceLane?: 'A' | 'B'): Pt[] {
    const base = map.routes[routeIdx % map.routes.length];
    let pts = base.map((p) => ({ ...p }));
    for (const gateId of ['A', 'B'] as const) {
      const g = map.gates[gateId];
      // 护卫分压：指定 lane 的护卫强制走捷径（门关也突入）；玩家开门则全军走捷径换赏金
      if (!g || (!state.gates[gateId] && forceLane !== gateId)) continue;
      const fromIdx = pts.findIndex((p) => p.x === g.from.x && p.y === g.from.y);
      // from 点可能在航段中间（不在航点表里）：先把 from/to 插入航点序列
      pts = insertPointOnRoute(pts, g.from);
      pts = insertPointOnRoute(pts, g.to);
      const i = pts.findIndex((p) => p.x === g.from.x && p.y === g.from.y);
      const j = pts.findIndex((p) => p.x === g.to.x && p.y === g.to.y);
      if (i >= 0 && j > i) pts = [...pts.slice(0, i + 1), ...pts.slice(j)];
      void fromIdx;
    }
    return pts;
  }

  function insertPointOnRoute(pts: Pt[], p: Pt): Pt[] {
    if (pts.some((q) => q.x === p.x && q.y === p.y)) return pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const onSeg = (p.x - a.x) * (b.y - a.y) === (p.y - a.y) * (b.x - a.x)
        && p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x)
        && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);
      if (onSeg) return [...pts.slice(0, i + 1), { ...p }, ...pts.slice(i + 1)];
    }
    return pts;
  }

  function routeLength(route: Pt[]): number {
    let len = 0;
    for (let i = 0; i < route.length - 1; i++) len += dist(route[i].x, route[i].y, route[i + 1].x, route[i + 1].y);
    return len;
  }

  // ---------- 敌人生成 ----------
  interface SpawnOpts {
    elite?: boolean;
    hpScale?: number; // 召唤物 60% / 分裂子体单独数值
    bountyScale?: number; // 召唤物 0
    at?: Pt; // 分裂子体出生点
    routeFrom?: IEnemy; // 继承母体路线进度（分裂）
    waveOverride?: number;
    speedOverride?: number; // 分裂子体 1.4 格/秒
    lane?: 'A' | 'B'; // 护卫分压路线（强制捷径）
  }

  function spawnEnemy(kind: EnemyKind, opts: SpawnOpts, events: SimEvent[]): IEnemy {
    const wave = opts.waveOverride ?? state.wave;
    const eb = balance.enemies[kind];
    const elite = !!opts.elite && !isBoss(kind);
    const affix: Affix | null = elite ? rng.pick(['swift', 'regen', 'armored'] as const) : null;
    const flying = !!eb.flying;
    const openGates = (state.gates.A ? 1 : 0) + (state.gates.B ? 1 : 0);
    // 赏金递减（第四轮）：第一扇 +30%，第二扇追加 +15%，双开合计 +45%
    const gateBonusRate = (openGates >= 1 ? balance.gateBountyBonusPerGate : 0)
      + (openGates >= 2 ? balance.gateBountyBonusSecondGate : 0)
      + openGates * (hasRelic('relicGate') ? 0.075 : 0);

    const hpScale = (opts.hpScale ?? 1) * (elite ? balance.eliteHpMult : 1);
    const hpMax = eb.hp * hpMult(wave) * hpScale * (opts.at ? 1 : mods.curWaveHpMult)
      * state.dynamicHpMult // 有界动态难度（下一波修正，[0.82,1.12]）
      * affixHpMult // 挑战铭纹
      * (firstRun ? firstRunHpFactor(wave, kind) : 1);
    const shieldMax = (eb.shield ?? 0) * hpMult(wave) * (elite ? balance.eliteHpMult : 1)
      * state.dynamicHpMult;
    const bounty = eb.bounty * bountyMult(wave) * mods.bountyMult * mods.curWaveBountyMult
      * state.dynamicBountyMult * affixBountyMult // 挑战铭纹赏金
      * (elite ? balance.eliteBountyMult : 1) * (opts.bountyScale ?? 1)
      * (firstRun && wave <= 3 ? FIRST_RUN_EARLY_BOUNTY_MULT : 1);

    let route: Pt[];
    let seg = 0;
    let distAlong = 0;
    let x: number;
    let y: number;
    if (opts.routeFrom && flying) {
      route = [{ x: opts.at!.x, y: opts.at!.y }, { ...map.core }];
      x = opts.at!.x;
      y = opts.at!.y;
    } else if (opts.routeFrom) {
      route = opts.routeFrom.route;
      seg = opts.routeFrom.seg;
      distAlong = opts.routeFrom.distAlong;
      x = opts.at!.x;
      y = opts.at!.y;
    } else if (flying) {
      const entry = map.routes[0][0];
      route = [{ ...entry }, { ...map.core }];
      x = entry.x;
      y = entry.y;
    } else {
      route = buildRoute(spawnCounter++, opts.lane);
      x = route[0].x;
      y = route[0].y;
    }
    const totalLength = routeLength(route);
    if (wave === 1 && !opts.at && !opts.routeFrom) {
      // 第六轮首波节奏：出生即预置推进，省掉入口到射程的空走（首杀 ≤20 秒）
      let advance = Math.min(WAVE1_HEAD_START_CELLS, totalLength * 0.5);
      distAlong = advance;
      while (advance > 0 && seg < route.length - 1) {
        const target = route[seg + 1];
        const d = dist(x, y, target.x, target.y);
        if (d <= advance) { x = target.x; y = target.y; advance -= d; seg++; }
        else { x += ((target.x - x) / d) * advance; y += ((target.y - y) / d) * advance; advance = 0; }
      }
    }
    const baseSpeed = (opts.speedOverride ?? eb.speed) * speedMult(wave) * affixSpeedMult
      * (affix === 'swift' ? 1.3 : 1); // 挑战铭纹移速（疾风锈潮+15%）

    const e: IEnemy = {
      id: nextId++, kind, x, y,
      hp: hpMax, hpMax, shield: shieldMax, shieldMax,
      speed: baseSpeed, flying, elite, affix,
      slowPct: 0, slowLeft: 0, stunLeft: 0,
      pathProgress: totalLength > 0 ? distAlong / totalLength : 0,
      bounty: round2(bounty),
      gateBonus: round2(bounty * gateBonusRate),
      leakDamage: eb.leakDamage + (elite ? 1 : 0),
      bossPhase: isBoss(kind) ? 1 : 0, // 压迫轮：小Boss也有阶段（66%/33%召唤护卫）
      route, seg, distAlong, totalLength, baseSpeed,
      armor: (eb.armor ?? 0) + (affix === 'armored' ? 6 : 0)
        + (kind === 'juggernaut' ? 4 : kind === 'rustKing' ? 3 : 0), // Boss护甲：穿甲/单发/易伤有价值，高频小伤吃亏
      vulnLeft: 0, vulnPct: 0, staticStacks: 0, staticLeft: 0, sinceDamaged: 99,
      mortarHitTick: -999, mortarHitChain: 0,
      summonTimer: 4, bossSummonTimer: 6, bossDisableTimer: 5,
      infightDps: mods.curWaveInfight && !opts.at ? hpMax * 0.015 : 0,
      dead: false, leaked: false, spawnWave: wave,
    };
    enemies.push(e);
    if (state.phase === 'combat') ensureWaveMetric(state.wave).spawned++;
    events.push({ type: 'enemySpawned', enemyId: e.id, kind, elite });
    return e;
  }

  // ---------- 伤害与死亡 ----------
  interface DamageOpts {
    pierceArmor?: boolean;
    execute?: boolean; // 狙击专精B 处决
    executeThreshold?: number; // 处决线（默认 30%，进化后 40%）
    executeBonus?: number; // 对 Boss/精锐额外伤害（默认 450，进化后 700）
    ignoreShield?: boolean; // 内讧自伤
    ignoreArmor?: boolean;
    crit?: boolean;
    source?: TowerKind | 'skill'; // 伤害归因（构筑多样性验证）
  }

  /** 返回实际造成的伤害（护盾吸收也计入）。死亡在 processDeaths 统一结算。 */
  /** 抗mono饱和克制（盲测轮加强）：同种塔≥3座起该塔种全收益陡降——盲测照推荐堆
   * 1迫击+5铆钉全专精A零漏通关/深压0/核心满血，旧曲线（5座×0.46、总输出2.3座）
   * 压不住。新曲线每座倍率 3座×0.76/4座×0.52/5座×0.28/6座×0.26（总输出 2.28/2.08/1.4/1.56 座）：
   * 第4座同种起总输出不增反降，mono必漏怪被压；多样构筑（每种≤2）零惩罚。
   * 伤害/减速/熔炉产出共用本倍率，敌人适应单一火力形状。 */
  function saturationMult(source?: TowerKind | 'skill'): number {
    if (!source || source === 'skill') return 1;
    let n = 0;
    for (const t of towers) if (t.kind === source) n++;
    return n >= 3 ? Math.max(0.26, 1 - 0.24 * (n - 2)) : 1;
  }

  function damageEnemy(e: IEnemy, raw: number, opts: DamageOpts = {}): number {
    if (e.dead || e.leaked || raw <= 0) return 0;
    let dmg = raw * saturationMult(opts.source)
      * (e.vulnLeft > 0 ? 1 + e.vulnPct : 1); // 霜冻易伤（基础+10%/专精B+40%）
    if (opts.execute && !isBoss(e.kind) && !e.elite
      && e.hp < e.hpMax * (opts.executeThreshold ?? 0.3)) {
      dmg = e.hp + e.shield; // 直接处决（默认 30% 以下，进化后 40%）
    } else if (opts.execute && (isBoss(e.kind) || e.elite)) {
      dmg += opts.executeBonus ?? 450;
    }
    // 心脏齿轮超频：全塔伤害无视护甲（绝技/内讧不算塔伤）
    const heartgearPierce = !!state.heartgearOverclock && !!opts.source && opts.source !== 'skill';
    if (!opts.pierceArmor && !heartgearPierce && !opts.ignoreArmor && e.armor > 0) {
      dmg = Math.max(1, dmg - e.armor);
    }
    e.sinceDamaged = 0;
    let dealt = 0;
    if (!opts.ignoreShield && e.shield > 0) {
      const absorbed = Math.min(e.shield, dmg);
      e.shield -= absorbed;
      dmg -= absorbed;
      dealt += absorbed;
    }
    if (dmg > 0) {
      dealt += Math.min(e.hp, dmg);
      e.hp -= dmg;
    }
    state.stats.damageDealt += dealt;
    if (opts.source) {
      state.stats.damageByKind[opts.source] = (state.stats.damageByKind[opts.source] ?? 0) + dealt;
    }
    if (!quiet && dealt >= 1) {
      pendingEvents.push({
        type: 'damage', enemyId: e.id, x: e.x, y: e.y,
        amount: Math.round(dealt), crit: opts.crit,
      });
    }
    const w = state.wave;
    state.stats.damageByWave[w] = (state.stats.damageByWave[w] ?? 0) + dealt;
    if (state.phase === 'combat') ensureWaveMetric(w).damage += dealt;
    if (e.hp <= 0 && !e.dead) e.dead = true;
    if (e.kind === 'rustKing' && !e.dead) checkBossPhase(e);
    if (e.kind === 'juggernaut' && !e.dead) checkJuggernautPhase(e);
    return dealt;
  }

  // Boss阶段召唤队列：damageEnemy 内只入队，step/processDeaths 安全点统一生成分路护卫
  const bossSummonQueue: { kind: EnemyKind; lane?: 'A' | 'B'; at?: Pt; routeFrom?: IEnemy }[] = [];
  function flushBossSummons(events: SimEvent[]): void {
    while (bossSummonQueue.length > 0) {
      const q = bossSummonQueue.shift()!;
      spawnEnemy(q.kind, { lane: q.lane, at: q.at, routeFrom: q.routeFrom, bountyScale: 0.5 }, events);
    }
  }

  /** 小Boss阶段（压迫轮）：66%护盾+召唤甲门疾行/黄蜂分压；33%护盾+召唤乙门废铁/甲门疾行+提速。
   * 集火Boss的mono构筑被两翼护卫偷家，深压逼共鸣/过载荡平。 */
  function checkJuggernautPhase(e: IEnemy): void {
    const frac = e.hp / e.hpMax;
    if (e.bossPhase === 1 && frac <= 0.66) {
      e.bossPhase = 2;
      state.stats.bossPhaseReached = Math.max(state.stats.bossPhaseReached, 2);
      e.shieldMax = e.hpMax * 0.10;
      e.shield = e.shieldMax;
      bossSummonQueue.push(
        { kind: 'runner', lane: 'A' }, { kind: 'runner', lane: 'A' },
        { kind: 'runner', lane: 'A' }, { kind: 'runner', lane: 'A' },
        { kind: 'wasp', at: { x: e.x, y: e.y }, routeFrom: e },
        { kind: 'wasp', at: { x: e.x, y: e.y }, routeFrom: e },
        { kind: 'wasp', at: { x: e.x, y: e.y }, routeFrom: e },
      );
      pendingEvents.push({ type: 'bossPhase', phase: 2 });
    } else if (e.bossPhase === 2 && frac <= 0.33) {
      e.bossPhase = 3;
      state.stats.bossPhaseReached = Math.max(state.stats.bossPhaseReached, 3);
      e.shieldMax = e.hpMax * 0.08;
      e.shield = e.shieldMax;
      e.baseSpeed *= 1.15;
      bossSummonQueue.push(
        { kind: 'scrapper', lane: 'B' }, { kind: 'scrapper', lane: 'B' },
        { kind: 'scrapper', lane: 'B' }, { kind: 'scrapper', lane: 'B' },
        { kind: 'runner', at: { x: e.x, y: e.y }, routeFrom: e },
        { kind: 'runner', at: { x: e.x, y: e.y }, routeFrom: e },
        { kind: 'wasp', at: { x: e.x, y: e.y }, routeFrom: e },
        { kind: 'wasp', at: { x: e.x, y: e.y }, routeFrom: e },
      );
      pendingEvents.push({ type: 'bossPhase', phase: 3 });
    }
  }

  function checkBossPhase(e: IEnemy): void {
    const frac = e.hp / e.hpMax;
    const phase = frac > 0.66 ? 1 : frac > 0.33 ? 2 : 3;
    if (phase > e.bossPhase) {
      e.bossPhase = phase as 1 | 2 | 3;
      state.stats.bossPhaseReached = Math.max(state.stats.bossPhaseReached, phase);
      if (phase === 2) {
        // 获得护盾 800（基础值，随 hpMult 缩放，DESIGN 4.2）
        e.shieldMax = 150 * hpMult(e.spawnWave) * (firstRun ? firstRunHpFactor(e.spawnWave, e.kind) : 1); // 2026-12-24 锈王二阶段盾下调
        e.shield = e.shieldMax;
      }
      pendingEvents.push({ type: 'bossPhase', phase: phase as 1 | 2 | 3 });
    }
  }

  const pendingEvents: SimEvent[] = [];

  function applyStun(e: IEnemy, seconds: number, events: SimEvent[]): void {
    if (e.kind === 'juggernaut') return; // 免疫昏厥
    const eff = e.kind === 'rustKing' ? Math.min(seconds, 0.3) : seconds;
    if (eff > e.stunLeft) {
      e.stunLeft = eff;
      if (!quiet) events.push({ type: 'enemyStunned', enemyId: e.id, seconds: eff });
    }
  }

  function applySlow(e: IEnemy, pct: number, seconds: number, vulnPct: number, sourceKind?: TowerKind): void {
    // 同种饱和同样压减速：mono霜冻减速/易伤陡降
    let eff = pct * saturationMult(sourceKind) + (hasRelic('relicSlow') ? 0.1 : 0);
    if (e.kind === 'juggernaut') eff = Math.min(eff, 0.2); // 减速至多 20%
    if (e.kind === 'rustKing' && e.bossPhase === 3) eff = 0; // 三阶段免疫减速
    if (eff <= 0) return;
    if (eff >= e.slowPct || e.slowLeft <= 0) e.slowPct = eff; // 取最强一档不叠加
    e.slowLeft = Math.max(e.slowLeft, seconds); // 持续时间刷新
    if (vulnPct > 0) {
      e.vulnLeft = Math.max(e.vulnLeft, seconds);
      e.vulnPct = Math.max(e.vulnPct, vulnPct);
    }
  }

  /** 结算所有已死亡敌人：赏金/分裂/自爆/绝技回气。循环到无新死亡（爆炸不伤敌，无连锁）。 */
  function processDeaths(events: SimEvent[]): void {
    flushBossSummons(events);
    if (!enemies.some((e) => e.dead)) return;
    let guard = 0;
    while (guard++ < 10) {
      const dead = enemies.filter((e) => e.dead);
      if (dead.length === 0) break;
      for (const e of dead) {
        enemies.splice(enemies.indexOf(e), 1);
        state.stats.kills++;
        if (state.phase === 'combat') ensureWaveMetric(state.wave).kills++;
        if (state.resonanceLeft > 0) state.stats.killsDuringResonance++;
        // 绝境反杀轮：绝境期击杀赏金 +50%（遗物⑨ +100%），被压打钱是主动押注。
        // 只在当下真被压（深压≥5 或核心≤35%）时给加成/加速充能，压力解除后的
        // 收尾击杀不吃加成——绝境段是反杀窗口，不是整波经济引擎（实测雪崩教训）。
        const pressureNow = state.desperate
          && (updateDeepPressure() >= DEEP_PRESSURE_THRESHOLD || coreDesperate());
        let desperateBonus = 0;
        if (state.desperate) {
          const rate = hasRelic('relicDesperate') ? DESPERATE_BOUNTY_BONUS_RELIC : DESPERATE_BOUNTY_BONUS;
          // 每段加成封顶：绝境是翻盘燃料不是经济引擎（遗物⑨封顶翻倍）
          const capLeft = Math.max(0, (desperateCoreEpisode ? DESPERATE_CORE_EPISODE_BONUS_CAP : DESPERATE_EPISODE_BONUS_CAP) * (hasRelic('relicDesperate') ? 2 : 1)
            - (state.desperateEpisodeBonusGold ?? 0));
          desperateBonus = pressureNow ? round2(Math.min((e.bounty + e.gateBonus) * rate, capLeft)) : 0;
          state.stats.desperateKills = (state.stats.desperateKills ?? 0) + 1;
          state.stats.desperateBonusGold = round2((state.stats.desperateBonusGold ?? 0) + desperateBonus);
          state.desperateEpisodeKills = (state.desperateEpisodeKills ?? 0) + 1;
          state.desperateEpisodeBonusGold = round2((state.desperateEpisodeBonusGold ?? 0) + desperateBonus);
          if ((state.stats.desperateKills ?? 0) % DESPERATE_KILLS_PER_RESONANCE === 0) {
            grantResonance(events, 'desperate'); // 绝境充能：每 80 次绝境击杀发 1 张共鸣牌
          }
        }
        state.gold = round2(state.gold + e.bounty + e.gateBonus + desperateBonus);
        // r13 险守：冲到路径80%后才被斩杀，+3金（每波封顶5次）+事件报字
        if (e.pathProgress >= NEAR_SAVE_PROGRESS && nearSavesThisWave < NEAR_SAVE_CAP_PER_WAVE
          && state.phase === 'combat') {
          nearSavesThisWave++;
          state.gold = round2(state.gold + NEAR_SAVE_GOLD);
          events.push({ type: 'nearSave', enemyId: e.id, x: e.x, y: e.y, gold: NEAR_SAVE_GOLD, countThisWave: nearSavesThisWave });
        }
        state.stats.goldFromBounty = round2(state.stats.goldFromBounty + e.bounty);
        state.stats.goldFromGateBonus = round2(state.stats.goldFromGateBonus + e.gateBonus);
        { // 过载充能：击杀 -0.15s，真被压时 ×2 加速（电弧 -0.2s 同倍率）
          const chargeMult = pressureNow ? DESPERATE_CHARGE_MULT : 1;
          const cut = Math.min(state.skillCooldowns.overload,
            balance.skills.killCooldownReduction * chargeMult);
          state.skillCooldowns.overload -= cut;
          state.stats.overloadCooldownChargedByKills += cut;
          state.skillCooldowns.arcStrike = Math.max(0, state.skillCooldowns.arcStrike - 0.2 * chargeMult);
        }
        if (e.kind === 'juggernaut') state.stats.juggernautKilled = true;
        if (e.kind === 'rustKing') {
          state.stats.bossKilled = true;
          state.stats.bossKillPathProgress = e.pathProgress;
        }
        events.push({
          type: 'enemyKilled', enemyId: e.id, kind: e.kind, x: e.x, y: e.y,
          bounty: e.bounty, gateBonus: e.gateBonus, elite: e.elite,
          ...(desperateBonus > 0 ? { desperateBonus } : {}),
        });
        if (e.kind === 'splitter') {
          for (let i = 0; i < 3; i++) {
            spawnEnemy('scrapper', {
              at: { x: e.x, y: e.y }, routeFrom: e,
              hpScale: 14 / balance.enemies.scrapper.hp,
              bountyScale: 1 / balance.enemies.scrapper.bounty,
              speedOverride: 1.4,
            }, events);
          }
        }
        if (e.kind === 'bomber') {
          for (const t of towers) {
            if (dist(t.col, t.row, e.x, e.y) <= 1.2 && t.disabledLeft < 3) {
              t.disabledLeft = 3;
              events.push({ type: 'towerDisabled', towerId: t.id, seconds: 3 });
            }
          }
        }
      }
    }
  }

  // ---------- 波次流程 ----------
  /**
   * 波内交错生成（翻盘结构轮）：各兵种组按 (i+0.5)/count 的相对位置均匀交错，
   * 不再整组排队（防空/溅射/控场全程有活干）；支援（维修蛛/召唤塔）抽出，
   * 首个落在 40% 进度处、其余在 40%–75% 间摊开，不开局白送也不压尾。
   */
  function interleaveEntries(groups: SpawnEntry[][]): SpawnEntry[] {
    const support: SpawnEntry[] = [];
    const main: { e: SpawnEntry; pos: number; group: number }[] = [];
    groups.forEach((group, gi) => {
      group.forEach((e, i) => {
        if (e.kind === 'mender' || e.kind === 'summoner') support.push(e);
        else main.push({ e, pos: (i + 0.5) / group.length, group: gi });
      });
    });
    main.sort((a, b) => a.pos - b.pos || a.group - b.group);
    const out = main.map((m) => m.e);
    const total = out.length + support.length;
    support.forEach((e, k) => {
      const frac = SUPPORT_SPAWN_FRACTION
        + (support.length > 1 ? (k * (0.75 - SUPPORT_SPAWN_FRACTION)) / support.length : 0);
      const idx = Math.min(out.length, Math.floor(total * frac));
      out.splice(idx, 0, e);
    });
    return out;
  }

  function waveComposition(wave: number): { entries: SpawnEntry[]; interval: number } {
    if (wave <= 20) {
      const wb = (firstRun && FIRST_RUN_EARLY_WAVES[wave]) || balance.waves[wave - 1];
      // 护卫分压路线（压迫轮）：8波预演、9-10波四线分压、11-12波半数护卫走捷径。
      // 主路大部队 + 甲门疾行 + 乙门装甲/废铁 + 黄蜂空线，单簇火力守不住全线。
      const laneFor = (kind: EnemyKind, i: number): 'A' | 'B' | undefined => {
        if (wave === 8) return kind === 'runner' ? 'A' : undefined;
        if (wave === 9) return kind === 'runner' ? 'A' : kind === 'plated' || kind === 'aegis' ? 'B' : undefined;
        if (wave === 10) {
          return kind === 'runner' ? 'A'
            : kind === 'scrapper' || kind === 'splitter' || kind === 'aegis' ? 'B' : undefined;
        }
        if (wave === 11 || wave === 12) {
          return kind === 'runner' && i % 2 === 0 ? 'A' : undefined;
        }
        return undefined;
      };
      const groups: SpawnEntry[][] = wb.groups.map((g) => {
        const group: SpawnEntry[] = [];
        for (let i = 0; i < g.count; i++) {
          group.push({ kind: g.kind, elite: i < (g.eliteCount ?? 0), lane: laneFor(g.kind, i) });
        }
        return group;
      });
      const entries: SpawnEntry[] = groups.flat();
      // 精锐提前（超载难度 / 锈王的注视）：每波把至多 2 只非 Boss 升为精锐，优先高威胁兵种
      const eliteEarly = (diff.eliteFromWave !== null && wave >= diff.eliteFromWave)
        || (affixEliteFromWave !== null && wave >= affixEliteFromWave) // 精锐锈潮铭纹
        || mods.elitesFromNextWave;
      if (eliteEarly && wave < 20) {
        const priority: EnemyKind[] = ['summoner', 'mender', 'aegis', 'plated', 'splitter', 'bomber'];
        let upgraded = entries.filter((e) => e.elite).length;
        for (const kind of priority) {
          for (const e of entries) {
            if (upgraded >= 2) break;
            if (e.kind === kind && !e.elite) { e.elite = true; upgraded++; }
          }
        }
      }
      if (mods.nextWaveExtraRunners > 0) {
        groups.push(Array.from({ length: mods.nextWaveExtraRunners },
          () => ({ kind: 'runner' as EnemyKind, elite: false })));
      }
      return { entries: interleaveEntries(groups), interval: wb.interval };
    }
    // 无尽模式：20 波后公式续跑，复用 14–19 波构成轮换 + 精锐递增
    const base = waveComposition(14 + ((wave - 21) % 6));
    const extraElites = Math.min(6, Math.floor((wave - 20) / 2));
    let n = 0;
    for (const e of base.entries) {
      if (n >= extraElites) break;
      if (!e.elite && !isBoss(e.kind)) { e.elite = true; n++; }
    }
    return base;
  }

  function startWave(early: boolean, events: SimEvent[]): void {
    state.phase = 'combat';
    state.prepUnlimited = false;
    let earlyBonus = 0;
    let interestPaid = 0;
    if (!waveRestart) {
      if (early && state.wave > 1) {
        earlyBonus = Math.min(balance.earlyCallCap, Math.floor(state.prepSecondsLeft) * balance.earlyCallGoldPerSec);
      }
      const { rate, cap } = interestTerms();
      interestPaid = state.wave > 1 ? round2(Math.min(cap, state.gold * rate)) : 0;
      state.gold = round2(state.gold + earlyBonus + interestPaid);
      state.stats.goldFromEarlyCall = round2(state.stats.goldFromEarlyCall + earlyBonus);
      state.stats.goldFromInterest = round2(state.stats.goldFromInterest + interestPaid);
    }
    waveRestart = false;
    // 事件修正转入本波
    mods.curWaveHpMult = mods.nextWaveHpMult;
    mods.curWaveBountyMult = mods.nextWaveBountyMult;
    mods.curWaveInfight = mods.nextWaveInfight;
    const comp = waveComposition(state.wave);
    spawnQueue = comp.entries;
    spawnInterval = comp.interval * SPAWN_INTERVAL_SCALE;
    spawnTimer = 0;
    spawnTotal = comp.entries.length;
    spawnDone = 0;
    state.leakDamageThisWave = 0;
    nearSavesThisWave = 0;
    state.leakCapThisWave = leakCapForWave(state.coreHpMax);
    { // 逐波指标开账（续命重开同波覆盖重记）
      delete state.stats.waveMetrics[state.wave];
      const m = ensureWaveMetric(state.wave);
      m.plannedSpawns = spawnTotal;
      m.dynamicHpMult = state.dynamicHpMult;
      m.dynamicBountyMult = state.dynamicBountyMult;
      state.stats.dynamicHpMultMin = Math.min(state.stats.dynamicHpMultMin, state.dynamicHpMult);
      state.stats.dynamicHpMultMax = Math.max(state.stats.dynamicHpMultMax, state.dynamicHpMult);
    }
    mods.nextWaveHpMult = 1;
    mods.nextWaveBountyMult = 1;
    mods.nextWaveInfight = false;
    mods.nextWaveExtraRunners = 0;
    state.stats.highestWaveReached = Math.max(state.stats.highestWaveReached, state.wave);
    events.push({ type: 'waveStarted', wave: state.wave, earlyCallBonus: earlyBonus, interestPaid });
  }

  function enterPrep(events: SimEvent[]): void {
    state.phase = 'prep';
    state.prepSecondsLeft = state.wave === 1 ? FIRST_WAVE_PREP_SECONDS : mods.prepSeconds;
    state.prepUnlimited = false;
    const isEventWave = EVENT_WAVES.includes(state.wave)
      || (config.difficulty === 'endless' && state.wave > 20 && state.wave % 5 === 4);
    if (isEventWave && !offeredEventWaves.has(state.wave) && !waveRestart) {
      const available = eventPool.filter((id) => !usedEventCards.has(id));
      if (available.length >= 2) {
        offeredEventWaves.add(state.wave);
        const shuffled = rng.shuffle([...available]);
        const options: [string, string] = [shuffled[0], shuffled[1]];
        state.pendingEventChoice = options;
        state.phase = 'eventChoice';
        events.push({ type: 'eventOffered', options });
      }
    }
  }

  /** r8 交战判定：任一敌人进入任一伤害塔射程（迫击炮只算地面目标，信标/未专精熔炉不算）。 */
  function resonanceEngaged(): boolean {
    for (const t of towers) {
      if (t.disabledLeft > 0) continue;
      const ts = towerStats(balance, t);
      if (ts.damage <= 0 || ts.fireRate <= 0 || ts.range <= 0) continue;
      const range = ts.range * (1 + auraCached(t).rangePct);
      for (const e of enemies) {
        if (e.dead || (t.kind === 'mortar' && e.flying)) continue;
        if (dist(t.col, t.row, e.x, e.y) <= range) return true;
      }
    }
    return false;
  }

  // 共鸣改充能牌：发牌不自动触发，玩家用 useResonance 手动激活（见 dispatch）。

  function clearWave(events: SimEvent[]): void {
    endDesperate(events, 'waveClear'); // 绝境中清波 = 绝境反杀（击杀≥3），本段绝境结束
    const clearBonus = balance.clearBonusBase + balance.clearBonusPerWave * state.wave
      + (state.wave === 10 ? BOSS_CLEAR_SUPPLY_GOLD : 0)
      + (state.wave === 17 ? CLEAR17_SUPPLY_GOLD : 0); // r10 清17补给+80，18波前转构筑
    let furnacePaid = 0;
    for (const t of towers) {
      if (t.kind !== 'furnace') continue;
      const s = towerStats(balance, t);
      furnacePaid += (s.payout ?? 0) * mods.furnacePayoutMult
        * saturationMult('furnace') // 同种饱和：3座熔炉产出同降
        * overchargeMult(t.overcharge)
        * globalOverchargeMult(state.globalOvercharge)
        * (state.heartgearOverclock ? HEARTGEAR_OVERCLOCK_MULT : 1); // 心脏齿轮超频产出×1.2
    }
    state.gold = round2(state.gold + clearBonus + furnacePaid);
    state.stats.goldFromClearBonus = round2(state.stats.goldFromClearBonus + clearBonus);
    state.stats.goldFromFurnace = round2(state.stats.goldFromFurnace + furnacePaid);
    state.stats.wavesCleared++;
    events.push({ type: 'waveCleared', wave: state.wave, clearBonus, furnacePaid });
    const supplyGold = firstRun
      ? (FIRST_RUN_EARLY_SUPPLY[state.wave]
        ?? (FIRST_RUN_SUPPLY_WAVES.includes(state.wave) ? FIRST_RUN_SUPPLY_GOLD : 0))
      : 0;
    if (supplyGold > 0) {
      // 首局专属补给（第五轮）：前两波金币爆发 + 翻盘点后/决战前追赶补给
      state.gold = round2(state.gold + supplyGold);
      state.stats.firstRunSupplyGold += supplyGold;
      state.stats.goldFromEvents += supplyGold;
      events.push({ type: 'firstRunSupply', wave: state.wave, gold: supplyGold });
    }
    // 翻盘结构轮：清10/16波各发一张共鸣充能牌（上限2，不自动触发）；清17波修核心+4再进18
    if (RESONANCE_RENEW_WAVES.includes(state.wave)) {
      grantResonance(events, state.wave === 10 ? 'wave10' : 'wave16');
    }
    if (MID_REPAIR_WAVES.includes(state.wave) && state.coreHp > 0
      && state.coreHp <= state.coreHpMax * 0.5) {
      if (state.coreHp <= state.coreHpMax * MID_REPAIR_THRESHOLD) {
        const healed = Math.min(MID_REPAIR_HP, state.coreHpMax - state.coreHp);
        if (healed > 0) { state.coreHp += healed; state.stats.coreRepairTotal += healed; }
      }
      state.gold = round2(state.gold + MID_REPAIR_SUPPLY_GOLD);
    }
    if (state.wave === LATE_CORE_REPAIR_WAVE && state.coreHp > 0) {
      const healed = Math.min(LATE_CORE_REPAIR_HP, state.coreHpMax - state.coreHp);
      if (healed > 0) { state.coreHp += healed; state.stats.coreRepairTotal += healed; }
    }
    { // 逐波指标结账
      const m = ensureWaveMetric(state.wave);
      m.cleared = true;
      m.coreHpEnd = state.coreHp;
      m.goldEnd = Math.round(state.gold);
      m.combatSeconds = Math.round(m.combatSeconds * 100) / 100;
      m.damage = Math.round(m.damage);
    }
    if (state.wave >= 20 && config.difficulty !== 'endless') {
      state.phase = 'won';
      events.push({ type: 'runWon', stats: state.stats });
      return;
    }
    computeNextWaveDda(state.wave, events); // 有界动态难度：下一波 HP/赏金修正
    state.wave++;
    enterPrep(events);
  }

  function coreHit(damage: number, events: SimEvent[], opts: { bossCannon?: boolean } = {}): void {
    state.coreHp -= damage;
    state.stats.leakDamageTotal += damage;
    if (opts.bossCannon) { // Boss 攻城炮：不计入单波漏怪封顶，也不受封顶保护
      state.stats.bossCannonDamage += damage;
      ensureWaveMetric(state.wave).bossCannonDamage += damage;
    }
    if (state.coreHp <= 0) {
      const m = ensureWaveMetric(state.wave);
      if (m.coreHpEnd === null) { m.coreHpEnd = 0; m.goldEnd = Math.round(state.gold); }
      state.coreHp = 0;
      state.desperate = false; // 核心归零本段绝境作废（续命后重新判定）
      state.desperateEpisodeKills = 0;
      state.desperateEpisodeBonusGold = 0;
      if (!reviveUsed) {
        state.phase = 'reviveOffer';
        events.push({ type: 'reviveOffered' });
      } else {
        state.phase = 'lost';
        events.push({ type: 'runLost', wave: state.wave, stats: state.stats });
      }
    }
  }

  // ---------- 机缘牌效果（DESIGN 8.2） ----------
  function applyEventCard(eventId: string, events: SimEvent[]): void {
    usedEventCards.add(eventId);
    state.stats.eventsChosen.push(eventId);
    switch (eventId) {
      case 'scrapAuction':
        state.gold = round2(state.gold + 150);
        state.stats.goldFromEvents += 150;
        mods.nextWaveHpMult *= 1.15;
        break;
      case 'apprentice': {
        const eligible = towers.filter((t) => t.level < 3);
        if (eligible.length > 0) {
          const t = rng.pick(eligible);
          t.level = (t.level + 1) as 2 | 3;
          events.push({ type: 'towerUpgraded', towerId: t.id, kind: t.kind, goldAfter: state.gold });
        } else {
          state.gold = round2(state.gold + 80); // 无可升塔时折金币（设计未写死，兜底）
          state.stats.goldFromEvents += 80;
        }
        state.coreHp = Math.max(1, state.coreHp - 3); // 代价不直接致死（2026-12-24 学徒代价-3）
        break;
      }
      case 'overchargedGrid': {
        mods.skillCooldownMult *= 0.7;
        state.skillCooldowns.overload *= 0.7;
        state.skillCooldowns.arcStrike *= 0.7;
        const shuffled = rng.shuffle([...towers]);
        for (const t of shuffled.slice(0, 2)) {
          t.disabledLeft = Math.max(t.disabledLeft, 10);
          events.push({ type: 'towerDisabled', towerId: t.id, seconds: 10 });
        }
        break;
      }
      case 'rustInfighting':
        mods.nextWaveInfight = true;
        mods.nextWaveBountyMult *= 0.5;
        break;
      case 'shortcutCollapse': {
        state.gold = round2(state.gold + 200);
        state.stats.goldFromEvents += 200;
        const gate: 'A' | 'B' = state.gates.B ? 'B' : 'A';
        state.gates[gate] = false;
        state.gatesDisabled[gate] = true;
        events.push({ type: 'gateToggled', gate, open: false, cause: 'collapse' });
        break;
      }
      case 'heartgearResonance':
        state.coreHp = Math.min(25, state.coreHp + 3); // 2026-12-24 事件回血下调
        state.coreHpMax = Math.max(state.coreHpMax, state.coreHp);
        mods.nextWaveExtraRunners += 6;
        break;
      case 'blackMarket':
        mods.nextSpecFree = true;
        mods.sellRateOverride = 0.4;
        break;
      case 'doubleShift':
        mods.furnacePayoutMult = 2;
        mods.prepSeconds = 8;
        state.prepSecondsLeft = Math.min(state.prepSecondsLeft, 8);
        break;
      case 'kingsGaze':
        mods.bountyMult *= 1.2;
        mods.elitesFromNextWave = true;
        break;
      default:
        break;
    }
  }

  // ---------- 玩家动作 ----------
  function reject(action: PlayerAction, reason: string): SimEvent[] {
    return [{ type: 'actionRejected', action: action.type, reason }];
  }

  function dispatch(action: PlayerAction): SimEvent[] {
    const events: SimEvent[] = [];
    const inBuildPhase = state.phase === 'prep' || state.phase === 'combat';
    switch (action.type) {
      case 'build': {
        if (!inBuildPhase) return reject(action, 'not in build phase');
        if (!config.unlockedTowers.includes(action.kind)) return reject(action, 'tower locked');
        const { col, row } = action;
        if (col < 0 || col >= GRID_COLS || row < 0 || row >= GRID_ROWS) return reject(action, 'out of grid');
        const key = `${col},${row}`;
        if (pathSet.has(key)) return reject(action, 'path cell');
        if (corridorSet.has(key)) return reject(action, 'gate corridor');
        if (obstacleSet.has(key)) return reject(action, 'obstacle');
        if (col === map.core.x && row === map.core.y) return reject(action, 'core cell');
        if (towers.some((t) => t.col === col && t.row === row)) return reject(action, 'occupied');
        if (action.kind === 'furnace'
          && towers.filter((t) => t.kind === 'furnace').length >= balance.furnaceCap) {
          return reject(action, 'furnace cap');
        }
        const cost = balance.towers[action.kind].levels[0].cost;
        if (state.gold < cost) return reject(action, 'not enough gold');
        state.gold = round2(state.gold - cost);
        const t: ITower = {
          id: nextId++, kind: action.kind, col, row, level: 1, spec: null,
          targetMode: action.kind === 'sniper' ? 'strong' : 'first',
          cooldownLeft: 0, disabledLeft: 0, invested: cost, overcharge: 0, evolved: false, shotCount: 0, pulseTimer: 8,
        };
        towers.push(t);
        state.stats.towersBuilt++;
        events.push({ type: 'towerBuilt', towerId: t.id, kind: t.kind, goldAfter: state.gold });
        return events;
      }
      case 'upgrade': {
        if (!inBuildPhase) return reject(action, 'not in build phase');
        const t = towers.find((x) => x.id === action.towerId);
        if (!t) return reject(action, 'no such tower');
        if (t.level >= 3) return reject(action, t.level === 3 ? 'choose spec instead' : t.level === 4 ? 'evolve instead' : 'max level');
        const cost = balance.towers[t.kind].levels[t.level as 1 | 2].cost;
        if (state.gold < cost) return reject(action, 'not enough gold');
        state.gold = round2(state.gold - cost);
        t.invested += cost;
        t.level = (t.level + 1) as 2 | 3;
        state.stats.upgrades++;
        events.push({ type: 'towerUpgraded', towerId: t.id, kind: t.kind, goldAfter: state.gold });
        return events;
      }
      case 'chooseSpec': {
        if (!inBuildPhase) return reject(action, 'not in build phase');
        const t = towers.find((x) => x.id === action.towerId);
        if (!t) return reject(action, 'no such tower');
        if (t.level !== 3) return reject(action, 'spec requires level 3');
        const cost = specCost(t, action.spec);
        if (state.gold < cost) return reject(action, 'not enough gold');
        state.gold = round2(state.gold - cost);
        t.invested += cost;
        t.level = 4;
        t.spec = action.spec;
        if (mods.nextSpecFree) mods.nextSpecFree = false;
        mods.firstSpecUsed = true;
        state.stats.specsChosen++;
        const picks = state.stats.specPicks[t.kind] ?? { A: 0, B: 0 };
        picks[action.spec]++;
        state.stats.specPicks[t.kind] = picks;
        state.stats.maxSpecsSimultaneous = Math.max(
          state.stats.maxSpecsSimultaneous, towers.filter((x) => x.level >= 4).length,
        );
        events.push({ type: 'specChosen', towerId: t.id, kind: t.kind, spec: action.spec });
        if (state.stats.specsChosen === 1) {
          // 工坊共鸣改充能牌：第一座专精发 1 张牌（上限2），不自动触发，
          // 玩家留到深压/Boss 波用 useResonance 手动激活。
          grantResonance(events, 'firstSpec');
        }
        return events;
      }
      case 'evolve': {
        // 专精进化 L5（后期大额消费）：4 级专精塔 350–500 金进化，每局最多 2 座，卖掉不退名额。
        if (!inBuildPhase) return reject(action, 'not in build phase');
        const t = towers.find((x) => x.id === action.towerId);
        if (!t) return reject(action, 'no such tower');
        if (t.level >= 5) return reject(action, 'already evolved');
        if (t.level !== 4) return reject(action, 'evolution requires specialization');
        if (state.evolutionsUsed >= state.evolutionCap) return reject(action, 'evolution cap'); // 遗物⑩上限3
        const cost = evolutionCost(t.kind);
        if (state.gold < cost) return reject(action, 'not enough gold');
        state.gold = round2(state.gold - cost);
        t.invested += cost;
        t.level = 5;
        t.evolved = true;
        state.evolutionsUsed++;
        state.stats.evolutionsBought++;
        state.stats.evolutionGoldSpent += cost;
        state.stats.sinkGoldSpent.evolution += cost;
        events.push({
          type: 'towerEvolved', towerId: t.id, kind: t.kind,
          spec: t.spec ?? 'A', cost, goldAfter: state.gold,
        });
        return events;
      }
      case 'sell': {
        if (!inBuildPhase) return reject(action, 'not in build phase');
        const idx = towers.findIndex((x) => x.id === action.towerId);
        if (idx < 0) return reject(action, 'no such tower');
        const t = towers[idx];
        const refund = sellRefund(t.invested, sellRateFor(t.kind)); // 浮点安全取整，防少 1 金
        towers.splice(idx, 1);
        state.gold = round2(state.gold + refund);
        state.stats.towersSold++;
        events.push({ type: 'towerSold', towerId: t.id, kind: t.kind, goldAfter: state.gold });
        return events;
      }
      case 'setTargetMode': {
        const t = towers.find((x) => x.id === action.towerId);
        if (!t) return reject(action, 'no such tower');
        t.targetMode = action.mode;
        return events;
      }
      case 'callWaveEarly': {
        if (state.phase !== 'prep') return reject(action, 'not in prep');
        startWave(true, events);
        return events;
      }
      case 'toggleGate': {
        if (!inBuildPhase) return reject(action, 'not in build phase');
        const g = map.gates[action.gate];
        if (!g) return reject(action, 'no gate on this map');
        if (state.gatesDisabled[action.gate]) return reject(action, 'gate permanently closed');
        if (state.gates.cooldownLeft > 0) return reject(action, 'gate cooldown');
        const opening = !state.gates[action.gate];
        // r17 甲门首局试开：首局前3波首次开甲门免费，试开不记已付（第4波起再开收费）
        const gateTrial = opening && action.gate === 'A' && firstRun
          && state.wave <= FIRST_RUN_GATE_TRIAL_WAVE && !gatePaid.A;
        if (opening && !gatePaid[action.gate] && !gateTrial) {
          const fee = balance.gateOpenCost[action.gate];
          if (state.gold < fee) return reject(action, 'not enough gold to open gate');
          state.gold = round2(state.gold - fee);
          gatePaid[action.gate] = true;
        }
        if (!opening) {
          if (state.gold < balance.gateCloseCost) return reject(action, 'not enough gold to close');
          state.gold = round2(state.gold - balance.gateCloseCost);
        }
        state.gates[action.gate] = opening;
        state.gates.cooldownLeft = balance.gateCooldownSeconds;
        if (opening) state.stats.gatesOpened++;
        events.push({ type: 'gateToggled', gate: action.gate, open: opening, cause: 'player' });
        return events;
      }
      case 'useOverload': {
        if (state.phase !== 'combat') return reject(action, 'combat only');
        if (!unlockedSkills.includes('overload')) return reject(action, 'skill locked');
        if (state.skillCooldowns.overload > 0) return reject(action, 'on cooldown');
        // 绝境判定：核心 ≤35% 或深压 ≥5 -> 14 秒出手快慢 ×3（常态 10 秒 ×2.5）
        const deep = updateDeepPressure();
        const desperate = state.towers.length > 0
          && (state.coreHp <= state.coreHpMax * OVERLOAD_DESPERATE_CORE_FRACTION
          || deep >= DEEP_PRESSURE_THRESHOLD);
        const normalDuration = balance.skills.overload.duration
          + (state.overloadBranch === 'duration' ? OVERLOAD_BRANCH_DURATION_BONUS : 0);
        state.overloadLeft = desperate
          ? Math.max(OVERLOAD_DESPERATE_SECONDS, normalDuration)
          : normalDuration;
        state.overloadFireRateMult = desperate
          ? OVERLOAD_DESPERATE_FIRE_RATE_MULT
          : balance.skills.overload.fireRateMult;
        state.overloadDesperate = desperate;
        state.skillCooldowns.overload = balance.skills.overload.cooldown * mods.skillCooldownMult
          * (state.overloadBranch === 'rapid' ? OVERLOAD_BRANCH_RAPID_CD_MULT : 1)
          * (firstRun ? FIRST_RUN_OVERLOAD_CD_MULT : 1); // 首局过载转得快，首分钟就能再摸一次
        state.stats.skillsUsed++; state.stats.skillsUsedByKind.overload++;
        const m = ensureWaveMetric(state.wave);
        m.overloadUses++;
        if (desperate) {
          state.stats.overloadDesperateUses++;
          m.overloadDesperateUses++;
          recordComeback('overloadDesperate');
          events.push({ type: 'overloadDesperate', deepPressure: deep, coreHp: state.coreHp });
        }
        events.push({ type: 'skillUsed', skill: 'overload' });
        return events;
      }
      case 'useResonance': {
        if (state.phase !== 'combat') return reject(action, 'combat only');
        if (state.resonanceCharges <= 0) return reject(action, 'no resonance charge');
        if (state.resonanceLeft > 0) return reject(action, 'resonance already active');
        state.resonanceCharges--;
        // 深压放牌奖励（压迫轮）：深压≥5时激活持续+4秒——共鸣是救命牌不是顺风加成
        state.resonanceLeft = RESONANCE_SECONDS
          + (updateDeepPressure() >= DEEP_PRESSURE_THRESHOLD ? 4 : 0);
        state.resonanceSlowLeft = RESONANCE_SLOW_SECONDS; // 全场减速 35%，2.5 秒
        state.stats.resonanceUses++;
        state.stats.resonanceTriggers++;
        ensureWaveMetric(state.wave).resonanceUses++;
        const deep = updateDeepPressure();
        recordComeback('resonance');
        // resonance 事件保留给画面层大场面（towerId 取第一座塔，无塔为 0）
        events.push({
          type: 'resonance',
          towerId: towers[0]?.id ?? 0, kind: towers[0]?.kind ?? 'rivet',
        });
        events.push({
          type: 'resonanceActivated',
          chargesLeft: state.resonanceCharges, deepPressure: deep,
        });
        return events;
      }
      case 'useArcStrike': {
        if (state.phase !== 'combat') return reject(action, 'combat only');
        // r15 雷符试锋：未启封也能在前3波亲手打（爽点进战场），第4波起恢复启封门槛
        if (!unlockedSkills.includes('arcStrike') && state.wave > 3) return reject(action, 'skill locked');
        if (state.skillCooldowns.arcStrike > 0) return reject(action, 'on cooldown');
        const sk = balance.skills.arcStrike;
        const dmg = sk.baseDamage + sk.damagePerWave * state.wave;
        state.skillCooldowns.arcStrike = sk.cooldown * mods.skillCooldownMult;
        state.stats.skillsUsed++; state.stats.skillsUsedByKind.arcStrike++;
        events.push({ type: 'skillUsed', skill: 'arcStrike', x: action.x, y: action.y });
        for (const e of [...enemies]) {
          if (dist(e.x, e.y, action.x, action.y) <= sk.radius) {
            damageEnemy(e, dmg, { source: 'skill' });
            applyStun(e, sk.stunSeconds, events);
          }
        }
        if (pendingEvents.length) events.push(...pendingEvents.splice(0));
        processDeaths(events);
        return events;
      }
      case 'chooseEvent': {
        if (state.phase !== 'eventChoice' || !state.pendingEventChoice) {
          return reject(action, 'no event pending');
        }
        if (!state.pendingEventChoice.includes(action.eventId)) return reject(action, 'not an option');
        state.pendingEventChoice = null;
        state.phase = 'prep';
        applyEventCard(action.eventId, events);
        events.push({ type: 'eventChosen', eventId: action.eventId });
        return events;
      }
      case 'acceptRevive': {
        if (state.phase !== 'reviveOffer') return reject(action, 'no revive offered');
        reviveUsed = true;
        state.stats.revived = true;
        enemies.length = 0;
        projectiles.length = 0;
        spawnQueue = [];
        state.coreHp = balance.reviveCoreHp;
        state.gold = round2(state.gold + balance.reviveGold);
        waveRestart = true;
        events.push({ type: 'revived', coreHp: state.coreHp });
        enterPrep(events);
        return events;
      }
      case 'declineRevive': {
        if (state.phase !== 'reviveOffer') return reject(action, 'no revive offered');
        reviveUsed = true;
        state.phase = 'lost';
        events.push({ type: 'runLost', wave: state.wave, stats: state.stats });
        return events;
      }
      case 'overcharge': {
        if (!inBuildPhase) return reject(action, 'not in build phase');
        const t = towers.find((x) => x.id === action.towerId);
        if (!t) return reject(action, 'no such tower');
        if (t.overcharge >= OVERCHARGE_CAP) return reject(action, 'overcharge cap'); // 封顶分流进化
        const cost = overchargeCost(t.overcharge);
        if (state.gold < cost) return reject(action, 'not enough gold');
        state.gold = round2(state.gold - cost);
        t.invested += cost;
        t.overcharge++;
        events.push({ type: 'towerOvercharged', towerId: t.id, stacks: t.overcharge });
        return events;
      }
      case 'overchargeAll': {
        if (!inBuildPhase) return reject(action, 'not in build phase');
        if (state.globalOvercharge >= GLOBAL_OVERCHARGE_CAP) return reject(action, 'global overcharge cap'); // 封顶分流进化
        const cost = globalOverchargeCost(state.globalOvercharge);
        if (state.gold < cost) return reject(action, 'not enough gold');
        state.gold = round2(state.gold - cost);
        state.stats.sinkGoldSpent.globalOvercharge += cost;
        state.globalOvercharge++;
        events.push({ type: 'globalOvercharged', stacks: state.globalOvercharge });
        return events;
      }
      case 'buyCorePlating': {
        if (!inBuildPhase) return reject(action, 'not in build phase');
        if (state.corePlating >= CORE_PLATING_CAP) return reject(action, 'plating cap');
        const cost = corePlatingCost(state.corePlating);
        if (state.gold < cost) return reject(action, 'not enough gold');
        state.gold = round2(state.gold - cost);
        state.corePlating++;
        state.coreHpMax += CORE_PLATING_HP;
        state.coreHp = Math.min(state.coreHpMax, state.coreHp + 3); // 压迫轮工坊护甲：上限+4、即时回复+3，深压局真保命
        state.stats.corePlatingBought++;
        state.stats.sinkGoldSpent.plating += cost;
        events.push({
          type: 'corePlatingBought', stacks: state.corePlating,
          coreHp: state.coreHp, coreHpMax: state.coreHpMax,
        });
        return events;
      }
      case 'chooseOverloadBranch': {
        if (!inBuildPhase) return reject(action, 'not in build phase');
        if (state.overloadBranch !== null) return reject(action, 'branch already chosen');
        if (state.gold < OVERLOAD_BRANCH_COST) return reject(action, 'not enough gold');
        state.gold = round2(state.gold - OVERLOAD_BRANCH_COST);
        state.overloadBranch = action.branch;
        state.stats.overloadBranchPicks[action.branch]++;
        state.stats.sinkGoldSpent.branch += OVERLOAD_BRANCH_COST;
        events.push({ type: 'overloadBranchChosen', branch: action.branch });
        return events;
      }
      case 'placeWager': {
        if (state.phase !== 'prep') return reject(action, 'prep only');
        if (state.wagerWave === state.wave) return reject(action, 'already wagered this wave');
        if (state.gold < WAGER_COST) return reject(action, 'not enough gold');
        state.gold = round2(state.gold - WAGER_COST);
        state.wagerWave = state.wave;
        mods.nextWaveHpMult *= WAGER_HP_MULT;
        mods.nextWaveBountyMult *= WAGER_BOUNTY_MULT;
        state.stats.wagersPlaced++;
        state.stats.sinkGoldSpent.wager += WAGER_COST;
        events.push({ type: 'wagerPlaced', wave: state.wave, cost: WAGER_COST });
        return events;
      }
      case 'buyHeartgearOverclock': {
        // 工坊压箱绝活：1200 金一次性，进化+过载封顶后仍有大额出口；全塔穿甲+伤害/产出×1.2
        if (!inBuildPhase) return reject(action, 'not in build phase');
        if (state.heartgearOverclock) return reject(action, 'already overclocked');
        if (state.gold < HEARTGEAR_OVERCLOCK_COST) return reject(action, 'not enough gold');
        state.gold = round2(state.gold - HEARTGEAR_OVERCLOCK_COST);
        state.heartgearOverclock = true;
        state.stats.heartgearBought = true;
        state.stats.sinkGoldSpent.heartgear = (state.stats.sinkGoldSpent.heartgear ?? 0)
          + HEARTGEAR_OVERCLOCK_COST;
        events.push({
          type: 'heartgearOverclocked', cost: HEARTGEAR_OVERCLOCK_COST, goldAfter: state.gold,
        });
        return events;
      }
      case 'grantAirdrop': {
        if (airdropsUsed >= 2) return reject(action, 'airdrop already used');
        airdropsUsed++;
        state.airdropsLeft = 2 - airdropsUsed;
        state.gold = round2(state.gold + 150);
        state.stats.goldFromEvents += 150;
        events.push({ type: 'airdropGranted', gold: 150 });
        return events;
      }
      default:
        return reject(action, 'unknown action');
    }
  }

  // ---------- 塔开火 ----------
  /** 单遍取前 k 个目标（盯防平局按 enemyId 小者优先），避免每 tick 排序。 */
  function rankTargets(t: ITower, range: number, groundOnly: boolean, k = 2): IEnemy[] {
    const key = (e: IEnemy) => (t.targetMode === 'first' ? -e.pathProgress
      : t.targetMode === 'strong' ? -(e.hp + e.shield) : e.hp + e.shield);
    const best: IEnemy[] = [];
    const bestKeys: number[] = [];
    const rangeSq = range * range;
    for (const e of enemies) {
      if (e.dead || e.leaked || (groundOnly && e.flying)) continue;
      const dx = e.x - t.col;
      const dy = e.y - t.row;
      if (dx * dx + dy * dy > rangeSq) continue;
      const ek = key(e);
      let i = 0;
      while (i < best.length && (bestKeys[i] < ek || (bestKeys[i] === ek && best[i].id < e.id))) i++;
      if (i < k) {
        best.splice(i, 0, e);
        bestKeys.splice(i, 0, ek);
        if (best.length > k) { best.pop(); bestKeys.pop(); }
      }
    }
    return best;
  }

  // 光环按 tick 缓存（塔/信标状态一 tick 内不变）
  let auraCacheTick = -1;
  const auraCache = new Map<number, Aura>();
  function auraCached(t: ITower): Aura {
    if (auraCacheTick !== state.tick) {
      auraCacheTick = state.tick;
      auraCache.clear();
    }
    let a = auraCache.get(t.id);
    if (!a) {
      a = auraFor(towers, balance, t);
      auraCache.set(t.id, a);
    }
    return a;
  }

  function addProjectile(p: Partial<IProjectile> & Pick<IProjectile, 'kind' | 'fromTowerId' | 'x' | 'y' | 'damage'>): void {
    projectiles.push({
      id: nextId++, targetEnemyId: null, targetX: p.x, targetY: p.y,
      splashRadius: 0, spec: null, speed: 12, flightLeft: 0, flightTotal: 0,
      fromX: p.x, fromY: p.y, stunSeconds: 0, pierceArmor: false,
      slowPct: 0, slowSeconds: 0, freezeSeconds: 0, vulnPct: 0, groundOnly: false, crit: false,
      ...p,
    } as IProjectile);
  }

  function fireTower(t: ITower, events: SimEvent[]): void {
    const s = towerStats(balance, t);
    if (s.damage <= 0 || s.fireRate <= 0) return;
    if (enemies.length === 0) return;
    const aura = auraCached(t);
    const range = s.range * (1 + aura.rangePct);
    const dmgMult = (1 + aura.damagePct) * overchargeMult(t.overcharge)
      * globalOverchargeMult(state.globalOvercharge)
      * (state.resonanceLeft > 0 ? RESONANCE_DAMAGE_MULT : 1)
      * (state.heartgearOverclock ? HEARTGEAR_OVERCLOCK_MULT : 1) // 心脏齿轮超频全塔×1.2
      * (isHeatCell(t.col, t.row) ? HEAT_DMG_MULT : 1);
    const groundOnly = t.kind === 'mortar';
    const evolved = t.level >= 5;
    const targets = rankTargets(t, range, groundOnly,
      t.kind === 'rivet' && t.spec === 'A' && evolved ? 3 : 2);
    if (targets.length === 0) {
      t.cooldownLeft = Math.max(t.cooldownLeft, 0.1); // 盯防节流，敌人进射程最多晚 0.1 秒开火
      return;
    }
    const period = 1 / (s.fireRate * (1 + aura.fireRatePct)
      * (state.overloadLeft > 0 ? state.overloadFireRateMult : 1));
    t.cooldownLeft += period;
    t.shotCount++;
    const target = targets[0];
    const firedIds: number[] = [target.id];

    switch (t.kind) {
      case 'rivet': {
        const specA = t.level >= 4 && t.spec === 'A';
        const specB = t.level >= 4 && t.spec === 'B';
        // 进化 B：会心每第 5 发 -> 每第 4 发；进化 A：双管 -> 三管（单目标时仍双发，不白送三倍）
        const crit = specB && t.shotCount % (evolved ? 4 : 5) === 0;
        const shots = specA
          ? (evolved
            ? [...targets.slice(0, 3), ...(targets.length < 2 ? [targets[0]] : [])]
            : [targets[0], targets[1] ?? targets[0]])
          : [targets[0]];
        shots.forEach((e, shotIdx) => {
          // 双管递减（压迫轮抗mono）：第二发55%、第三发45%，单目标不再双倍白送
          const falloff = shotIdx === 0 ? 1 : shotIdx === 1 ? 0.55 : 0.45;
          addProjectile({
            kind: t.kind, fromTowerId: t.id, x: t.col, y: t.row,
            damage: s.damage * dmgMult * falloff * (crit ? 3 : 1) * (e.flying ? (ANTI_AIR_MULT.rivet ?? 1) : 1),
            targetEnemyId: e.id, targetX: e.x, targetY: e.y,
            speed: 14, pierceArmor: specB, spec: t.spec, crit,
          });
          if (e.id !== target.id) firedIds.push(e.id);
        });
        break;
      }
      case 'cryo': {
        const specA = t.level >= 4 && t.spec === 'A';
        // 进化 A：每第 3 发冻结 -> 每第 2 发
        const freeze = specA && t.shotCount % (evolved ? 2 : 3) === 0 ? 1.2 : 0;
        addProjectile({
          kind: t.kind, fromTowerId: t.id, x: t.col, y: t.row,
          damage: s.damage * dmgMult,
          targetEnemyId: target.id, targetX: target.x, targetY: target.y,
          speed: 11, slowPct: s.slowPct ?? 0, slowSeconds: s.slowSeconds ?? 0,
          freezeSeconds: freeze, vulnPct: t.level >= 4 && t.spec === 'B' ? (evolved ? 0.55 : 0.4) : 0.1, spec: t.spec, // 压迫轮 B易伤40%/进化55%
        });
        break;
      }
      case 'mortar': {
        // 炮弹飞禽 1.0 秒打当前落点：疾行兵会走出溅射圈（DESIGN 2.2「打疾行兵会打空」），
        // 减速后才打得中——这是配减速塔的决策来源，不做完美预判。
        const lx = target.x;
        const ly = target.y;
        const cluster = t.level >= 4 && t.spec === 'A';
        // 进化 A：集束 4 枚 -> 5 枚（6 枚实测胜率/占比双爆）
        const offsets = cluster
          ? (evolved
            ? [[0, 0], [0.7, 0.3], [-0.7, 0.3], [0, -0.7], [0, 0.7]]
            : [[0, 0], [0.7, 0.3], [-0.7, 0.3], [0, -0.7]])
          : [[0, 0]];
        for (const [ox, oy] of offsets) {
          addProjectile({
            kind: t.kind, fromTowerId: t.id, x: t.col, y: t.row,
            damage: s.damage * dmgMult,
            targetX: lx + ox, targetY: ly + oy,
            splashRadius: s.splashRadius ?? 0, flightLeft: 1.0, flightTotal: 1.0,
            stunSeconds: t.level >= 4 && t.spec === 'B' ? (evolved ? 1.35 : 1.0) : 0, // 进化 B 昏厥 1.0->1.35 秒
            groundOnly: true, spec: t.spec,
          });
        }
        break;
      }
      case 'tesla': {
        const hit = new Set<number>();
        const chainPoints: Pt[] = [{ x: t.col, y: t.row }];
        let current: IEnemy | undefined = target;
        let dmg = s.damage * dmgMult;
        const chain = s.chainCount ?? 1;
        for (let jump = 0; jump < chain && current; jump++) {
          hit.add(current.id);
          chainPoints.push({ x: current.x, y: current.y });
          if (jump > 0) firedIds.push(current.id);
          damageEnemy(current, dmg * (current.flying ? (ANTI_AIR_MULT.tesla ?? 1) : 1), { source: 'tesla' });
          if (t.level >= 4 && t.spec === 'B') {
            current.staticStacks++;
            current.staticLeft = 4;
            // 压迫轮 B：4层引爆210（进化3层280/范围1.8），打护卫堆叠真有理由选B
            if (current.staticStacks >= (evolved ? 3 : 4)) {
              current.staticStacks = 0;
              const cx = current.x;
              const cy = current.y;
              for (const e of [...enemies]) {
                if (!e.dead && dist(e.x, e.y, cx, cy) <= (evolved ? 1.8 : 1.5)) {
                  damageEnemy(e, (evolved ? 240 : 180) * dmgMult, { source: 'tesla' });
                }
              }
            }
          }
          const from = current;
          let next: IEnemy | undefined;
          let bestD = 1.8;
          for (const e of enemies) {
            if (e.dead || hit.has(e.id)) continue;
            const d = dist(from.x, from.y, e.x, e.y);
            if (d < bestD || (d === bestD && next && e.id < next.id)) { bestD = d; next = e; }
          }
          current = next;
          dmg *= s.chainDecay ?? 0.7;
        }
        if (!quiet) events.push({ type: 'chain', points: chainPoints });
        break;
      }
      case 'sniper': {
        const sniperCrit = t.shotCount % (evolved ? 3 : 4) === 0;
        const sniperDmg = s.damage * dmgMult * (sniperCrit ? 2.2 : 1); // v2会心回调
        if (t.level >= 4 && t.spec === 'A') {
          // 穿透轨：贯穿直线全部敌人，每穿一个伤害 ×0.8
          const dx = target.x - t.col;
          const dy = target.y - t.row;
          const len = Math.hypot(dx, dy) || 1;
          const ux = dx / len;
          const uy = dy / len;
          const inLine = enemies
            .filter((e) => !e.dead)
            .map((e) => {
              const px = e.x - t.col;
              const py = e.y - t.row;
              const along = px * ux + py * uy;
              const perp = Math.abs(px * uy - py * ux);
              return { e, along, perp };
            })
            .filter((r) => r.along >= 0 && r.along <= range && r.perp <= 0.45)
            .sort((a, b) => a.along - b.along || a.e.id - b.e.id);
          let dmg = sniperDmg;
          firedIds.length = 0;
          for (const r of inLine) {
            damageEnemy(r.e, dmg, { source: 'sniper', crit: sniperCrit });
            firedIds.push(r.e.id);
            dmg *= evolved ? 0.88 : 0.75; // v2穿透衰减（护卫成线不再一枪串全队）
          }
        } else {
          damageEnemy(target, sniperDmg, {
            execute: t.level >= 4 && t.spec === 'B', source: 'sniper', crit: sniperCrit,
            executeThreshold: evolved ? 0.4 : 0.3, executeBonus: evolved ? 550 : 350,
          });
        }
        break;
      }
      case 'furnace': { // 专精B 熔渣炮（进化 B 附带减速 30%/1.5 秒）
        addProjectile({
          kind: t.kind, fromTowerId: t.id, x: t.col, y: t.row,
          damage: s.damage * dmgMult,
          targetEnemyId: target.id, targetX: target.x, targetY: target.y,
          splashRadius: s.splashRadius ?? 0, speed: 9, spec: t.spec,
          slowPct: evolved ? 0.3 : 0, slowSeconds: evolved ? 1.5 : 0,
        });
        break;
      }
      default:
        break;
    }
    if (!quiet) {
      events.push({
        type: 'towerFired', towerId: t.id, kind: t.kind, x: t.col, y: t.row,
        targetX: target.x, targetY: target.y, targetEnemyIds: firedIds,
      });
    }
    if (pendingEvents.length) events.push(...pendingEvents.splice(0));
  }

  function explodeProjectile(p: IProjectile, events: SimEvent[]): void {
    if (p.splashRadius > 0) {
      if (!quiet) events.push({ type: 'splash', x: p.targetX, y: p.targetY, radius: p.splashRadius, kind: p.kind });
      for (const e of [...enemies]) {
        if (e.dead || (p.groundOnly && e.flying)) continue;
        if (dist(e.x, e.y, p.targetX, p.targetY) <= p.splashRadius) {
          // 集束递减（压迫轮抗mono）：同一敌人0.5秒内连吃迫击炮溅射，每发×0.6^n；
          // 打散群每只吃满，叠一处轰Boss/护卫堆收益递减，震荡单发不受影响
          let splashDmg = p.damage;
          if (p.kind === 'mortar') {
            e.mortarHitChain = state.tick - e.mortarHitTick <= 15 ? e.mortarHitChain + 1 : 0;
            e.mortarHitTick = state.tick;
            splashDmg *= Math.pow(0.6, e.mortarHitChain);
          }
          damageEnemy(e, splashDmg, { pierceArmor: p.pierceArmor, source: p.kind });
          if (p.stunSeconds > 0) applyStun(e, p.stunSeconds, events);
          if (p.slowPct > 0) applySlow(e, p.slowPct, p.slowSeconds, p.vulnPct, p.kind);
        }
      }
    } else if (p.targetEnemyId !== null) {
      const e = enemies.find((x) => x.id === p.targetEnemyId);
      if (e && !e.dead) {
        damageEnemy(e, p.damage, { pierceArmor: p.pierceArmor, crit: p.crit, source: p.kind });
        if (p.slowPct > 0) applySlow(e, p.slowPct, p.slowSeconds, p.vulnPct, p.kind);
        if (p.freezeSeconds > 0) applyStun(e, p.freezeSeconds, events);
      }
    }
    if (pendingEvents.length) events.push(...pendingEvents.splice(0));
  }

  // ---------- 主步进 ----------
  function step(): SimEvent[] {
    const events: SimEvent[] = [];
    if (state.phase === 'won' || state.phase === 'lost'
      || state.phase === 'eventChoice' || state.phase === 'reviveOffer') {
      return events; // 决策暂停：不推进时间
    }
    state.tick++;

    // 通用计时器
    state.skillCooldowns.overload = Math.max(0, state.skillCooldowns.overload - DT);
    state.skillCooldowns.arcStrike = Math.max(0, state.skillCooldowns.arcStrike - DT);
    state.overloadLeft = Math.max(0, state.overloadLeft - DT);
    if (state.overloadLeft <= 0 && state.overloadFireRateMult !== 1) {
      state.overloadFireRateMult = 1;
      state.overloadDesperate = false;
    }
    state.gates.cooldownLeft = Math.max(0, state.gates.cooldownLeft - DT);
    for (const t of towers) t.disabledLeft = Math.max(0, t.disabledLeft - DT);

    if (state.phase === 'prep') {
      if (!state.prepUnlimited) {
        state.prepSecondsLeft -= DT;
        if (state.prepSecondsLeft <= 0) {
          state.prepSecondsLeft = 0;
          startWave(false, events);
        }
      }
      return events;
    }

    // ---- combat ----
    // 共鸣充能牌手动激活后按战斗时间走表（布防期暂停，跨波保留剩余）；
    // 交战/空烧分开记，指标诚实反映玩家放牌时机。
    if (state.resonanceLeft > 0) {
      const burn = Math.min(DT, state.resonanceLeft);
      state.resonanceLeft -= burn;
      state.stats.resonanceCombatSeconds += burn;
      if (resonanceEngaged()) state.stats.resonanceEngagedSeconds += burn;
      else state.stats.resonanceIdleBurnSeconds += burn;
    }
    state.resonanceSlowLeft = Math.max(0, state.resonanceSlowLeft - DT);
    const w = state.wave;
    state.stats.combatSecondsByWave[w] = (state.stats.combatSecondsByWave[w] ?? 0) + DT;
    ensureWaveMetric(w).combatSeconds += DT;
    if (updateDeepPressure() >= DEEP_PRESSURE_THRESHOLD) {
      state.stats.deepPressureSeconds += DT;
    }
    if (state.desperate) {
      state.stats.desperateSeconds = (state.stats.desperateSeconds ?? 0) + DT;
    }

    // 生成
    spawnTimer -= DT;
    while (spawnQueue.length > 0 && spawnTimer <= 0) {
      const entry = spawnQueue.shift()!;
      spawnEnemy(entry.kind, { elite: entry.elite, lane: entry.lane }, events);
      spawnDone++;
      // 尾 25% 泄压：生成间隔 ×1.55 给喘息/收尾；头部 ×0.92 先把压力顶起来
      const progress = spawnTotal > 0 ? spawnDone / spawnTotal : 1;
      const intervalMult = progress >= 1 - TAIL_RELIEF_FRACTION
        ? TAIL_INTERVAL_MULT
        : progress < SUPPORT_SPAWN_FRACTION ? HEAD_INTERVAL_MULT : 1;
      spawnTimer += spawnInterval * intervalMult;
    }

    // 敌人行为与移动
    const leakedNow: IEnemy[] = [];
    const enemyCountAtStart = enemies.length;
    for (let ei = 0; ei < enemyCountAtStart; ei++) {
      const e = enemies[ei];
      if (e.dead) continue;
      e.slowLeft = Math.max(0, e.slowLeft - DT);
      if (e.slowLeft <= 0) e.slowPct = 0;
      e.stunLeft = Math.max(0, e.stunLeft - DT);
      e.vulnLeft = Math.max(0, e.vulnLeft - DT);
      if (e.vulnLeft <= 0) e.vulnPct = 0;
      e.sinceDamaged += DT;
      if (e.staticLeft > 0) {
        e.staticLeft -= DT;
        if (e.staticLeft <= 0) e.staticStacks = 0;
      }
      if (e.affix === 'regen') e.hp = Math.min(e.hpMax, e.hp + e.hpMax * 0.02 * DT);
      if (e.kind === 'aegis' && e.sinceDamaged > 3 && e.shield < e.shieldMax) {
        e.shield = Math.min(e.shieldMax, e.shield + 8 * hpMult(e.spawnWave) * DT);
      }
      if (e.infightDps > 0) {
        damageEnemy(e, e.infightDps * DT, { ignoreShield: true, ignoreArmor: true });
        if (e.dead) continue;
      }
      if (e.kind === 'mender') {
        const heal = 7 * hpMult(e.spawnWave) * DT; // 2026-12-24：治疗量下调，治16波断崖
        for (const ally of enemies) {
          if (ally === e || ally.dead || isBoss(ally.kind)) continue;
          if (dist(ally.x, ally.y, e.x, e.y) <= 1.2) {
            ally.hp = Math.min(ally.hpMax, ally.hp + heal);
          }
        }
      }
      if (e.kind === 'summoner') {
        e.summonTimer -= DT;
        if (e.summonTimer <= 0) {
          e.summonTimer += 4;
          for (let i = 0; i < 2; i++) {
            spawnEnemy('scrapper', {
              at: { x: e.x, y: e.y }, routeFrom: e, hpScale: 0.6, bountyScale: 0,
            }, events);
          }
        }
      }
      if (e.kind === 'juggernaut') {
        e.bossDisableTimer -= DT; // 攻城炮轰核心（Boss必掉血威胁，拖越久越疼）
        if (e.bossDisableTimer <= 0) {
          e.bossDisableTimer += e.bossPhase >= 3 ? 10 : 15; // 三阶段攻城炮提速
          events.push({
            type: 'enemyLeaked', enemyId: e.id, kind: e.kind,
            coreDamage: 1, coreHpLeft: Math.max(0, state.coreHp - 1),
            rawCoreDamage: 1, capped: false,
          });
          coreHit(1, events, { bossCannon: true }); // Boss 炮不计封顶
          if (state.phase !== 'combat') return events;
        }
        e.bossSummonTimer -= DT;
        if (e.bossSummonTimer <= 0) {
          e.bossSummonTimer += 5; // v17定时召唤加密保深压
          // 定时护卫从甲门分压突入（不再只在Boss脚下出生被集火顺手清掉）
          spawnEnemy('runner', { lane: 'A', bountyScale: 0.5 }, events);
          spawnEnemy('wasp', { at: { x: e.x, y: e.y }, routeFrom: e, bountyScale: 0.5 }, events); // 空援降在Boss身边保深压
        }
      }
      if (e.kind === 'rustKing') {
        e.bossSummonTimer -= DT;
        if (e.bossSummonTimer <= 0) {
          e.bossSummonTimer += 6;
          const kinds: EnemyKind[] = e.bossPhase === 1
            ? ['runner', 'runner', 'runner', 'runner']
            : e.bossPhase === 2
              ? ['scrapper', 'scrapper', 'wasp', 'wasp']
              : ['runner', 'runner', 'runner'];
          for (const k of kinds) {
            spawnEnemy(k, { at: { x: e.x, y: e.y }, routeFrom: e, bountyScale: 0 }, events);
          }
        }
        if (e.bossPhase === 3) {
          e.bossDisableTimer -= DT;
          if (e.bossDisableTimer <= 0) {
            e.bossDisableTimer += 5;
            const shuffled = rng.shuffle([...towers]);
            for (const t of shuffled.slice(0, 2)) {
              t.disabledLeft = Math.max(t.disabledLeft, 2);
              events.push({ type: 'towerDisabled', towerId: t.id, seconds: 2 });
            }
          }
        }
      }

      // 移动
      let speed = e.baseSpeed;
      if (e.kind === 'rustKing' && e.bossPhase >= 2) speed *= 1.4;
      let effSlow = e.slowLeft > 0 ? e.slowPct : 0;
      if (state.resonanceSlowLeft > 0) { // 共鸣全场减速 35%（Boss 抗性规则不变）
        let fieldSlow = RESONANCE_SLOW_PCT;
        if (e.kind === 'juggernaut') fieldSlow = Math.min(fieldSlow, 0.2);
        if (e.kind === 'rustKing' && e.bossPhase === 3) fieldSlow = 0;
        effSlow = Math.max(effSlow, fieldSlow);
      }
      if (effSlow > 0) speed *= 1 - effSlow;
      if (e.stunLeft > 0) speed = 0;
      e.speed = speed;
      let remaining = speed * DT;
      while (remaining > 0 && e.seg < e.route.length - 1) {
        const target = e.route[e.seg + 1];
        const d = dist(e.x, e.y, target.x, target.y);
        if (d <= remaining) {
          e.x = target.x;
          e.y = target.y;
          e.distAlong += d;
          remaining -= d;
          e.seg++;
        } else {
          e.x += ((target.x - e.x) / d) * remaining;
          e.y += ((target.y - e.y) / d) * remaining;
          e.distAlong += remaining;
          remaining = 0;
        }
      }
      e.pathProgress = e.totalLength > 0 ? Math.min(1, e.distAlong / e.totalLength) : 1;
      if (e.seg >= e.route.length - 1) {
        e.leaked = true;
        leakedNow.push(e);
      }
    }

    // 漏怪结算：单波掉血封顶 ceil(核心上限×35%)（最低6，Boss炮除外）；
    // 封顶后漏怪仍计数、仍给过载充能 -2.5s，只是不再扣血——一波崩盘不直接判死。
    for (const e of leakedNow) {
      enemies.splice(enemies.indexOf(e), 1);
      state.stats.leaks++;
      state.stats.leakedKinds[e.kind] = (state.stats.leakedKinds[e.kind] ?? 0) + 1;
      const m = ensureWaveMetric(state.wave);
      m.leaks++;
      if (state.resonanceLeft > 0) state.stats.leaksDuringResonance++;
      state.leakCapThisWave = leakCapForWave(state.coreHpMax);
      const allowed = Math.min(e.leakDamage,
        Math.max(0, state.leakCapThisWave - state.leakDamageThisWave));
      const saved = e.leakDamage - allowed;
      if (saved > 0) {
        state.stats.leakCapSavedHp += saved;
        m.leakCapSaved += saved;
        if (m.leakCapSaved === saved) recordComeback('leakCap'); // 本波首次封顶救命
      }
      state.leakDamageThisWave += allowed;
      m.leakDamage += allowed;
      { // 过载绝境充能：漏怪 -2.5s
        const cut = Math.min(state.skillCooldowns.overload, OVERLOAD_LEAK_CD_REDUCTION);
        state.skillCooldowns.overload -= cut;
        state.stats.overloadCooldownChargedByLeaks += cut;
      }
      events.push({
        type: 'enemyLeaked', enemyId: e.id, kind: e.kind,
        coreDamage: allowed, coreHpLeft: Math.max(0, state.coreHp - allowed),
        rawCoreDamage: e.leakDamage, capped: saved > 0,
      });
      if (allowed > 0) coreHit(allowed, events);
      if (state.phase !== 'combat') return events;
    }

    // 信标脉冲（专精B；进化 B：7 秒 -> 5 秒、昏厥 0.9 -> 1.2 秒、绝技回气 -2 -> -3 秒）
    for (const t of towers) {
      if (t.kind !== 'beacon' || t.level < 4 || t.spec !== 'B' || t.disabledLeft > 0) continue;
      const evolved = t.level >= 5;
      t.pulseTimer -= DT;
      if (t.pulseTimer <= 0) {
        t.pulseTimer += evolved ? 5 : 7;
        const radius = towerStats(balance, t).auraRadius ?? 3;
        for (const e of enemies) {
          if (!e.dead && dist(e.x, e.y, t.col, t.row) <= radius) {
            applyStun(e, evolved ? 1.2 : 0.9, events);
          }
        }
        const refund = evolved ? 3 : 2;
        state.skillCooldowns.overload = Math.max(0, state.skillCooldowns.overload - refund);
        state.skillCooldowns.arcStrike = Math.max(0, state.skillCooldowns.arcStrike - refund);
      }
    }

    // 塔开火
    for (const t of towers) {
      if (t.cooldownLeft > 0) t.cooldownLeft -= DT;
      if (t.cooldownLeft <= 0 && t.disabledLeft <= 0) fireTower(t, events);
    }

    // 弹丸
    for (let pi = projectiles.length - 1; pi >= 0; pi--) {
      const p = projectiles[pi];
      let done = false;
      if (p.flightTotal > 0) {
        p.flightLeft -= DT;
        const frac = 1 - Math.max(0, p.flightLeft) / p.flightTotal;
        p.x = p.fromX + (p.targetX - p.fromX) * frac;
        p.y = p.fromY + (p.targetY - p.fromY) * frac;
        if (p.flightLeft <= 0) { explodeProjectile(p, events); done = true; }
      } else {
        const target = enemies.find((e) => e.id === p.targetEnemyId);
        if (target && !target.dead) { p.targetX = target.x; p.targetY = target.y; }
        const d = dist(p.x, p.y, p.targetX, p.targetY);
        const stepLen = p.speed * DT;
        if (d <= stepLen + 0.05) {
          p.x = p.targetX;
          p.y = p.targetY;
          explodeProjectile(p, events);
          done = true;
        } else {
          p.x += ((p.targetX - p.x) / d) * stepLen;
          p.y += ((p.targetY - p.y) / d) * stepLen;
        }
      }
      if (done) projectiles.splice(pi, 1);
    }

    processDeaths(events);
    if (pendingEvents.length) events.push(...pendingEvents.splice(0));
    updateDesperate(events); // 绝境进出判定（清波退出在 clearWave）

    if (state.phase === 'combat' && spawnQueue.length === 0 && enemies.length === 0) {
      projectiles.length = 0;
      clearWave(events);
    }
    return events;
  }

  /** 同步结算/HUD 别名字段（与细项同源），每次 dispatch/step 后调用。 */
  function syncAliases(): void {
    const s = state.stats;
    s.gateBonusTotal = s.goldFromGateBonus;
    s.interestTotal = s.goldFromInterest;
    s.earlyBonusTotal = s.goldFromEarlyCall;
    s.coreDamageTaken = s.leakDamageTotal;
    s.durationTicks = state.tick;
    s.bossKillProgress = s.bossKillPathProgress ?? 1;
    s.goldEarned = round2(
      s.goldFromBounty + s.goldFromGateBonus + s.goldFromInterest + s.goldFromEarlyCall
      + s.goldFromFurnace + s.goldFromClearBonus + s.goldFromEvents
      + (s.desperateBonusGold ?? 0),
    );
    // 结算数据实时同步（剩余金1:1转分 + 称号，结算界面直接读 stats）
    s.endGold = Math.floor(state.gold);
    s.coreHpEnd = state.coreHp;
    s.coreHpMaxEnd = state.coreHpMax;
    s.settlementScore = settlementScoreOf({
      wavesCleared: s.wavesCleared, kills: s.kills, coreHp: state.coreHp,
      won: state.phase === 'won', desperateComebacks: s.desperateComebacks ?? 0,
      endGold: s.endGold, affixScoreMult,
    });
    s.titleId = runTitleOf({
      won: state.phase === 'won', leaks: s.leaks, coreHp: state.coreHp,
      coreHpMax: state.coreHpMax, desperateComebacks: s.desperateComebacks ?? 0,
      endGold: s.endGold, wave: state.wave,
    });
    state.inDesperation = !!state.desperate;
    state.enemiesRemaining = enemies.length + spawnQueue.length;
    updateDeepPressure();
    state.resonancePending = state.resonanceCharges > 0
      || (state.resonanceLeft > 0 && !resonanceEngaged());
    state.leakCapThisWave = leakCapForWave(state.coreHpMax);
  }
  syncAliases();

  return {
    state,
    dispatch: (action) => { const ev = dispatch(action); syncAliases(); return ev; },
    step: () => { const ev = step(); syncAliases(); return ev; },
  };
}
