// Gearforge Defense 模拟引擎：纯逻辑、固定步长 dt=1/30、种子确定性。
// 不碰 Phaser/DOM/localStorage，不用 Math.random/Date.now。
// 数值全部来自 RunConfig.balance（默认 DEFAULT_BALANCE，源头 DESIGN.md）。
import {
  ANTI_AIR_MULT, BASE_EVENT_POOL, CORE_PLATING_CAP, CORE_PLATING_HP, DEFAULT_BALANCE, DT,
  EVENT_WAVES, FIRST_RUN_CORE_BONUS, FIRST_RUN_GOLD_BONUS, FIRST_RUN_SUPPLY_GOLD,
  FIRST_RUN_EARLY_BOUNTY_MULT, FIRST_RUN_EARLY_SUPPLY, FIRST_RUN_EARLY_WAVES,
  FIRST_RUN_OVERLOAD_CD_MULT, FIRST_WAVE_PREP_SECONDS, WAVE1_HEAD_START_CELLS,
  FIRST_RUN_SUPPLY_WAVES, GRID_COLS, GRID_ROWS, OVERLOAD_BRANCH_COST,
  OVERLOAD_BRANCH_DURATION_BONUS, OVERLOAD_BRANCH_RAPID_CD_MULT, STARTER_TOWERS,
  WAGER_BOUNTY_MULT, WAGER_COST, WAGER_HP_MULT, corePlatingCost, firstRunHpFactor,
  BOSS_CLEAR_SUPPLY_GOLD, EARLY_PRESSURE, HEAT_DMG_MULT, MAPS, globalOverchargeMult, overchargeMult,
  RESONANCE_DAMAGE_MULT, RESONANCE_SECONDS, firstSpecCost, globalOverchargeCost, isHeatCell, latePressure, overchargeCost, pathCells,
  RESONANCE_RENEW_WAVES, LATE_CORE_REPAIR_WAVE, LATE_CORE_REPAIR_HP, CLEAR17_SUPPLY_GOLD,
  MID_REPAIR_WAVES, MID_REPAIR_HP, MID_REPAIR_THRESHOLD, MID_REPAIR_SUPPLY_GOLD,
} from './balance';
import { Rng } from './rng';
import type {
  Affix, BalanceTable, EnemyKind, EnemyState, PlayerAction, ProjectileState,
  RunConfig, RunStats, Seed, Sim, SimEvent, SimState, SpecId, TowerKind,
  TowerLevelStats, TowerState,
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

interface SpawnEntry { kind: EnemyKind; elite: boolean }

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
    damageByWave: {}, combatSecondsByWave: {}, fieldDpsByWave: {},
    goldEarned: 0, gateBonusTotal: 0, interestTotal: 0, earlyBonusTotal: 0,
    coreDamageTaken: 0, durationTicks: 0, leakedKinds: {}, bossKillProgress: 1,
    resonanceCombatSeconds: 0, resonancePrepBurnSeconds: 0,
    resonanceEngagedSeconds: 0, resonanceIdleBurnSeconds: 0, resonanceTriggers: 0, coreRepairTotal: 0,
    corePlatingBought: 0, overloadBranchPicks: { duration: 0, rapid: 0 },
    wagersPlaced: 0, sinkGoldSpent: { plating: 0, branch: 0, wager: 0, globalOvercharge: 0 },
    firstRunSupplyGold: 0,
  };
}

/** 塔当前等级的数值行（4 级 = 专精行）。 */
export function towerStats(balance: BalanceTable, t: TowerState): TowerLevelStats {
  const b = balance.towers[t.kind];
  if (t.level === 4) return t.spec === 'A' ? b.specA : b.specB;
  return b.levels[t.level - 1];
}

/**
 * 全场理论单体 DPS（不含溅射/连锁的额外目标、不含过载/易伤，含信标光环）。
 * 翻盘倍率验证与场景层展示共用同一口径。
 */
export function estimateFieldDps(state: Readonly<SimState>, balance: BalanceTable): number {
  let total = 0;
  for (const t of state.towers) {
    const s = towerStats(balance, t);
    if (s.damage <= 0 || s.fireRate <= 0) continue;
    const aura = auraFor(state.towers, balance, t);
    let dps = s.damage * s.fireRate * (1 + aura.fireRatePct) * (1 + aura.damagePct)
      * overchargeMult(t.overcharge ?? 0)
      * globalOverchargeMult(state.globalOvercharge ?? 0)
      * (isHeatCell(t.col, t.row) ? HEAT_DMG_MULT : 1);
    if (t.kind === 'sniper') dps *= 1.375; // 每 4 发暴击 ×2.5 的期望
    if (t.kind === 'rivet' && t.level === 4 && t.spec === 'A') dps *= 2; // 双管双目标按总输出计
    if (t.kind === 'rivet' && t.level === 4 && t.spec === 'B') dps *= 1.4; // 暴击期望
    if (t.kind === 'mortar' && t.level === 4 && t.spec === 'A') dps *= 4; // 集束 4 枚
    total += dps;
  }
  return total;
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
  const relic = config.relicId;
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
  // 即新存档第 1 局（解锁链保证第 2 局起必有狙击，画面层适配器不透传新字段也成立）。
  const firstRun = config.firstRun ?? (config.difficulty === 'normal'
    && config.unlockedTowers.every((k) => STARTER_TOWERS.includes(k))
    && !unlockedSkills.includes('arcStrike'));
  const coreHpMax = balance.coreHp + (relic === 'relicCore' ? 6 : 0)
    + (firstRun ? FIRST_RUN_CORE_BONUS : 0);
  const state: SimState = {
    tick: 0,
    phase: 'prep',
    wave: 1,
    gold: balance.startGold + (relic === 'relicGold' ? 80 : 0) + (firstRun ? FIRST_RUN_GOLD_BONUS : 0),
    coreHp: coreHpMax,
    coreHpMax,
    prepSecondsLeft: FIRST_WAVE_PREP_SECONDS, // 第六轮：第1波布防有限倒计时，自动开波（面板打开时画面层暂停计时）
    prepUnlimited: false,
    gates: { A: false, B: false, cooldownLeft: 0 },
    gatesDisabled: { A: false, B: false },
    skillCooldowns: { overload: 0, arcStrike: 0 },
    overloadLeft: 0,
    resonanceLeft: 0,
    resonancePending: false,
    firstRun,
    corePlating: 0,
    overloadBranch: null,
    wagerWave: 0,
    globalOvercharge: 0,
    airdropsLeft: 2,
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
  let spawnTimer = 0;
  let spawnInterval = 0.9;
  let reviveUsed = false;
  let airdropsUsed = 0;
  const gatePaid = { A: false, B: false }; // 首次开门费已付
  let waveRestart = false; // 复活后重开同一波：不重复发利息/提前奖/事件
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
    skillCooldownMult: (relic === 'relicCooldown' ? 0.8 : 1),
    sellRateOverride: null as number | null, // 黑市零件 40%
    nextSpecFree: false,
    furnacePayoutMult: 1, // 双倍班次
    prepSeconds: balance.prepSeconds,
    firstSpecUsed: false,
  };

  // ---------- 公式（DESIGN 4.2） ----------
  const hpMult = (w: number) => Math.pow(balance.hpBase, w - 1) * diff.hpMult
    * (w <= EARLY_PRESSURE.length ? EARLY_PRESSURE[w - 1] : 1) * latePressure(w); // r9 难度中段->后期
  const bountyMult = (w: number) => (1 + balance.bountyRatePerWave * (w - 1)) * diff.bountyMult;
  const speedMult = (w: number) => 1 + Math.min(balance.speedCap, balance.speedRatePerWave * (w - 1));

  function interestTerms(): { rate: number; cap: number } {
    const compound = towers.some((t) => t.kind === 'furnace' && t.level === 4 && t.spec === 'A');
    return {
      rate: compound ? 0.04 : balance.interestRate,
      cap: (compound ? 20 : balance.interestCap) + (relic === 'relicInterest' ? 15 : 0),
    };
  }

  function sellRateFor(kind: TowerKind): number {
    if (mods.sellRateOverride !== null) return mods.sellRateOverride;
    if (relic === 'relicSell') return 0.85;
    return kind === 'furnace' ? balance.furnaceSellRate : balance.sellRate;
  }

  function specCost(t: ITower, spec: SpecId): number {
    const base = spec === 'A' ? balance.towers[t.kind].specA.cost : balance.towers[t.kind].specB.cost;
    if (mods.nextSpecFree) return 0;
    if (!mods.firstSpecUsed) return relic === 'relicSpec' ? 0 : firstSpecCost(base); // r9 首专精大幅折扣（遗物⑦免费），见 balance FIRST_SPEC_FRACTION
    return base;
  }

  // ---------- 路线 ----------
  /** 按当前门状态拼地面路线（已在路上的不回头：路线在出生时定死）。 */
  function buildRoute(routeIdx: number): Pt[] {
    const base = map.routes[routeIdx % map.routes.length];
    let pts = base.map((p) => ({ ...p }));
    for (const gateId of ['A', 'B'] as const) {
      const g = map.gates[gateId];
      if (!g || !state.gates[gateId]) continue;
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
      + openGates * (relic === 'relicGate' ? 0.075 : 0);

    const hpScale = (opts.hpScale ?? 1) * (elite ? balance.eliteHpMult : 1);
    const hpMax = eb.hp * hpMult(wave) * hpScale * (opts.at ? 1 : mods.curWaveHpMult)
      * (firstRun ? firstRunHpFactor(wave, kind) : 1);
    const shieldMax = (eb.shield ?? 0) * hpMult(wave) * (elite ? balance.eliteHpMult : 1);
    const bounty = eb.bounty * bountyMult(wave) * mods.bountyMult * mods.curWaveBountyMult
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
      route = buildRoute(spawnCounter++);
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
    const baseSpeed = (opts.speedOverride ?? eb.speed) * speedMult(wave) * (affix === 'swift' ? 1.3 : 1);

    const e: IEnemy = {
      id: nextId++, kind, x, y,
      hp: hpMax, hpMax, shield: shieldMax, shieldMax,
      speed: baseSpeed, flying, elite, affix,
      slowPct: 0, slowLeft: 0, stunLeft: 0,
      pathProgress: totalLength > 0 ? distAlong / totalLength : 0,
      bounty: round2(bounty),
      gateBonus: round2(bounty * gateBonusRate),
      leakDamage: eb.leakDamage + (elite ? 1 : 0),
      bossPhase: kind === 'rustKing' ? 1 : 0,
      route, seg, distAlong, totalLength, baseSpeed,
      armor: (eb.armor ?? 0) + (affix === 'armored' ? 6 : 0),
      vulnLeft: 0, vulnPct: 0, staticStacks: 0, staticLeft: 0, sinceDamaged: 99,
      summonTimer: 4, bossSummonTimer: 6, bossDisableTimer: 5,
      infightDps: mods.curWaveInfight && !opts.at ? hpMax * 0.015 : 0,
      dead: false, leaked: false, spawnWave: wave,
    };
    enemies.push(e);
    events.push({ type: 'enemySpawned', enemyId: e.id, kind, elite });
    return e;
  }

  // ---------- 伤害与死亡 ----------
  interface DamageOpts {
    pierceArmor?: boolean;
    execute?: boolean; // 狙击专精B 处决
    ignoreShield?: boolean; // 内讧自伤
    ignoreArmor?: boolean;
    crit?: boolean;
    source?: TowerKind | 'skill'; // 伤害归因（构筑多样性验证）
  }

  /** 返回实际造成的伤害（护盾吸收也计入）。死亡在 processDeaths 统一结算。 */
  function damageEnemy(e: IEnemy, raw: number, opts: DamageOpts = {}): number {
    if (e.dead || e.leaked || raw <= 0) return 0;
    let dmg = raw * (e.vulnLeft > 0 ? 1 + e.vulnPct : 1); // 霜冻易伤（基础+10%/专精B+35%）
    if (opts.execute && !isBoss(e.kind) && !e.elite && e.hp < e.hpMax * 0.3) {
      dmg = e.hp + e.shield; // 直接处决（30% 以下）
    } else if (opts.execute && (isBoss(e.kind) || e.elite)) {
      dmg += 450;
    }
    if (!opts.pierceArmor && !opts.ignoreArmor && e.armor > 0) dmg = Math.max(1, dmg - e.armor);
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
    if (e.hp <= 0 && !e.dead) e.dead = true;
    if (e.kind === 'rustKing' && !e.dead) checkBossPhase(e);
    if (e.kind === 'juggernaut' && !e.dead && e.bossPhase === 0 && e.hp <= e.hpMax * 0.5) {
      e.bossPhase = 2; // 半血护盾阶段（第四轮 Boss 加强）
      e.shieldMax = e.hpMax * 0.12;
      e.shield = e.shieldMax;
      pendingEvents.push({ type: 'bossPhase', phase: 2 });
    }
    return dealt;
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
    if (e.kind === 'juggernaut') return; // 免疫眩晕
    const eff = e.kind === 'rustKing' ? Math.min(seconds, 0.3) : seconds;
    if (eff > e.stunLeft) {
      e.stunLeft = eff;
      if (!quiet) events.push({ type: 'enemyStunned', enemyId: e.id, seconds: eff });
    }
  }

  function applySlow(e: IEnemy, pct: number, seconds: number, vulnPct: number): void {
    let eff = pct + (relic === 'relicSlow' ? 0.1 : 0);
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

  /** 结算所有已死亡敌人：赏金/分裂/自爆/技能冷却。循环到无新死亡（爆炸不伤敌，无连锁）。 */
  function processDeaths(events: SimEvent[]): void {
    if (!enemies.some((e) => e.dead)) return;
    let guard = 0;
    while (guard++ < 10) {
      const dead = enemies.filter((e) => e.dead);
      if (dead.length === 0) break;
      for (const e of dead) {
        enemies.splice(enemies.indexOf(e), 1);
        state.stats.kills++;
        state.gold = round2(state.gold + e.bounty + e.gateBonus);
        state.stats.goldFromBounty = round2(state.stats.goldFromBounty + e.bounty);
        state.stats.goldFromGateBonus = round2(state.stats.goldFromGateBonus + e.gateBonus);
        state.skillCooldowns.overload = Math.max(0, state.skillCooldowns.overload - balance.skills.killCooldownReduction);
        state.skillCooldowns.arcStrike = Math.max(0, state.skillCooldowns.arcStrike - balance.skills.killCooldownReduction);
        if (e.kind === 'juggernaut') state.stats.juggernautKilled = true;
        if (e.kind === 'rustKing') {
          state.stats.bossKilled = true;
          state.stats.bossKillPathProgress = e.pathProgress;
        }
        events.push({
          type: 'enemyKilled', enemyId: e.id, kind: e.kind, x: e.x, y: e.y,
          bounty: e.bounty, gateBonus: e.gateBonus, elite: e.elite,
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
  function waveComposition(wave: number): { entries: SpawnEntry[]; interval: number } {
    if (wave <= 20) {
      const wb = (firstRun && FIRST_RUN_EARLY_WAVES[wave]) || balance.waves[wave - 1];
      const entries: SpawnEntry[] = [];
      for (const g of wb.groups) {
        for (let i = 0; i < g.count; i++) {
          entries.push({ kind: g.kind, elite: i < (g.eliteCount ?? 0) });
        }
      }
      // 精英提前（超载难度 / 锈王的注视）：每波把至多 2 只非 Boss 升为精英，优先高威胁兵种
      const eliteEarly = (diff.eliteFromWave !== null && wave >= diff.eliteFromWave)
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
      for (let i = 0; i < mods.nextWaveExtraRunners; i++) entries.push({ kind: 'runner', elite: false });
      return { entries, interval: wb.interval };
    }
    // 无尽模式：20 波后公式续跑，复用 14–19 波构成轮换 + 精英递增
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
    spawnInterval = comp.interval;
    spawnTimer = 0;
    mods.nextWaveHpMult = 1;
    mods.nextWaveBountyMult = 1;
    mods.nextWaveInfight = false;
    mods.nextWaveExtraRunners = 0;
    state.stats.highestWaveReached = Math.max(state.stats.highestWaveReached, state.wave);
    state.stats.fieldDpsByWave[state.wave] = Math.round(estimateFieldDps(state, balance));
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

  function triggerResonance(events: SimEvent[], towerId: number, kind: TowerKind): void {
    state.resonanceLeft = Math.max(state.resonanceLeft, RESONANCE_SECONDS);
    state.resonancePending = !resonanceEngaged();
    state.stats.resonanceTriggers++;
    events.push({ type: 'resonance', towerId, kind });
  }

  function clearWave(events: SimEvent[]): void {
    const clearBonus = balance.clearBonusBase + balance.clearBonusPerWave * state.wave
      + (state.wave === 10 ? BOSS_CLEAR_SUPPLY_GOLD : 0)
      + (state.wave === 17 ? CLEAR17_SUPPLY_GOLD : 0); // r10 清17补给+80，18波前转构筑
    let furnacePaid = 0;
    for (const t of towers) {
      if (t.kind !== 'furnace') continue;
      const s = towerStats(balance, t);
      furnacePaid += (s.payout ?? 0) * mods.furnacePayoutMult
        * overchargeMult(t.overcharge)
        * globalOverchargeMult(state.globalOvercharge);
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
    // r10 翻盘窗口：清10/16波共鸣续杯（待命，交战才烧）；清17波修核心+4再进18
    if (RESONANCE_RENEW_WAVES.includes(state.wave) && towers.length > 0) {
      triggerResonance(events, towers[0].id, towers[0].kind);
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
    if (state.wave >= 20 && config.difficulty !== 'endless') {
      state.phase = 'won';
      events.push({ type: 'runWon', stats: state.stats });
      return;
    }
    state.wave++;
    enterPrep(events);
  }

  function coreHit(damage: number, events: SimEvent[]): void {
    state.coreHp -= damage;
    state.stats.leakDamageTotal += damage;
    if (state.coreHp <= 0) {
      state.coreHp = 0;
      if (!reviveUsed) {
        state.phase = 'reviveOffer';
        events.push({ type: 'reviveOffered' });
      } else {
        state.phase = 'lost';
        events.push({ type: 'runLost', wave: state.wave, stats: state.stats });
      }
    }
  }

  // ---------- 事件卡效果（DESIGN 8.2） ----------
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
          cooldownLeft: 0, disabledLeft: 0, invested: cost, overcharge: 0, shotCount: 0, pulseTimer: 8,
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
        if (t.level >= 3) return reject(action, t.level === 3 ? 'choose spec instead' : 'max level');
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
          state.stats.maxSpecsSimultaneous, towers.filter((x) => x.level === 4).length,
        );
        events.push({ type: 'specChosen', towerId: t.id, kind: t.kind, spec: action.spec });
        if (state.stats.specsChosen === 1) {
          // 工坊共鸣（r8 交战计时）：第一座专精触发，全塔 +80% 伤害 15 秒；
          // 只在敌人进入塔射程交战时走表——布防/敌人未接敌零烧。
          triggerResonance(events, t.id, t.kind);
        }
        return events;
      }
      case 'sell': {
        if (!inBuildPhase) return reject(action, 'not in build phase');
        const idx = towers.findIndex((x) => x.id === action.towerId);
        if (idx < 0) return reject(action, 'no such tower');
        const t = towers[idx];
        const refund = Math.floor(t.invested * sellRateFor(t.kind));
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
        if (opening && !gatePaid[action.gate]) {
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
        state.overloadLeft = balance.skills.overload.duration
          + (state.overloadBranch === 'duration' ? OVERLOAD_BRANCH_DURATION_BONUS : 0);
        state.skillCooldowns.overload = balance.skills.overload.cooldown * mods.skillCooldownMult
          * (state.overloadBranch === 'rapid' ? OVERLOAD_BRANCH_RAPID_CD_MULT : 1)
          * (firstRun ? FIRST_RUN_OVERLOAD_CD_MULT : 1); // 首局过载转得快，首分钟就能再摸一次
        state.stats.skillsUsed++; state.stats.skillsUsedByKind.overload++;
        events.push({ type: 'skillUsed', skill: 'overload' });
        return events;
      }
      case 'useArcStrike': {
        if (state.phase !== 'combat') return reject(action, 'combat only');
        if (!unlockedSkills.includes('arcStrike')) return reject(action, 'skill locked');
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
        state.coreHp = Math.min(state.coreHpMax, state.coreHp + CORE_PLATING_HP / 2); // 上限+4、即时回复+2，防买血硬扛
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
  /** 单遍取前 k 个目标（索敌平局按 enemyId 小者优先），避免每 tick 排序。 */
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
      * (isHeatCell(t.col, t.row) ? HEAT_DMG_MULT : 1);
    const groundOnly = t.kind === 'mortar';
    const targets = rankTargets(t, range, groundOnly);
    if (targets.length === 0) {
      t.cooldownLeft = Math.max(t.cooldownLeft, 0.1); // 索敌节流，敌人进射程最多晚 0.1 秒开火
      return;
    }
    const period = 1 / (s.fireRate * (1 + aura.fireRatePct)
      * (state.overloadLeft > 0 ? balance.skills.overload.fireRateMult : 1));
    t.cooldownLeft += period;
    t.shotCount++;
    const target = targets[0];
    const firedIds: number[] = [target.id];

    switch (t.kind) {
      case 'rivet': {
        const specA = t.level === 4 && t.spec === 'A';
        const specB = t.level === 4 && t.spec === 'B';
        const crit = specB && t.shotCount % 5 === 0; // 20% 暴击×3（确定性计数，期望与随机一致）
        const shots = specA ? [targets[0], targets[1] ?? targets[0]] : [targets[0]];
        for (const e of shots) {
          addProjectile({
            kind: t.kind, fromTowerId: t.id, x: t.col, y: t.row,
            damage: s.damage * dmgMult * (crit ? 3 : 1) * (e.flying ? (ANTI_AIR_MULT.rivet ?? 1) : 1),
            targetEnemyId: e.id, targetX: e.x, targetY: e.y,
            speed: 14, pierceArmor: specB, spec: t.spec, crit,
          });
          if (e.id !== target.id) firedIds.push(e.id);
        }
        break;
      }
      case 'cryo': {
        const specA = t.level === 4 && t.spec === 'A';
        const freeze = specA && t.shotCount % 3 === 0 ? 1.2 : 0;
        addProjectile({
          kind: t.kind, fromTowerId: t.id, x: t.col, y: t.row,
          damage: s.damage * dmgMult,
          targetEnemyId: target.id, targetX: target.x, targetY: target.y,
          speed: 11, slowPct: s.slowPct ?? 0, slowSeconds: s.slowSeconds ?? 0,
          freezeSeconds: freeze, vulnPct: t.level === 4 && t.spec === 'B' ? 0.35 : 0.1, spec: t.spec,
        });
        break;
      }
      case 'mortar': {
        // 炮弹飞行 1.0 秒打当前落点：疾行兵会走出溅射圈（DESIGN 2.2「打疾行兵会打空」），
        // 减速后才打得中——这是配减速塔的决策来源，不做完美预判。
        const lx = target.x;
        const ly = target.y;
        const cluster = t.level === 4 && t.spec === 'A';
        const offsets = cluster ? [[0, 0], [0.7, 0.3], [-0.7, 0.3], [0, -0.7]] : [[0, 0]];
        for (const [ox, oy] of offsets) {
          addProjectile({
            kind: t.kind, fromTowerId: t.id, x: t.col, y: t.row,
            damage: s.damage * dmgMult,
            targetX: lx + ox, targetY: ly + oy,
            splashRadius: s.splashRadius ?? 0, flightLeft: 1.0, flightTotal: 1.0,
            stunSeconds: t.level === 4 && t.spec === 'B' ? 1.0 : 0,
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
          if (t.level === 4 && t.spec === 'B') {
            current.staticStacks++;
            current.staticLeft = 4;
            if (current.staticStacks >= 5) {
              current.staticStacks = 0;
              const cx = current.x;
              const cy = current.y;
              for (const e of [...enemies]) {
                if (!e.dead && dist(e.x, e.y, cx, cy) <= 1.5) {
                  damageEnemy(e, 180 * dmgMult, { source: 'tesla' }); // 第七轮：静电引爆三位数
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
        const sniperCrit = t.shotCount % 4 === 0; // 每 4 发暴击 ×2.5（确定性计数）
        const sniperDmg = s.damage * dmgMult * (sniperCrit ? 2.5 : 1);
        if (t.level === 4 && t.spec === 'A') {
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
            dmg *= 0.85;
          }
        } else {
          damageEnemy(target, sniperDmg, {
            execute: t.level === 4 && t.spec === 'B', source: 'sniper', crit: sniperCrit,
          });
        }
        break;
      }
      case 'furnace': { // 专精B 熔渣炮
        addProjectile({
          kind: t.kind, fromTowerId: t.id, x: t.col, y: t.row,
          damage: s.damage * dmgMult,
          targetEnemyId: target.id, targetX: target.x, targetY: target.y,
          splashRadius: s.splashRadius ?? 0, speed: 9, spec: t.spec,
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
          damageEnemy(e, p.damage, { pierceArmor: p.pierceArmor, source: p.kind });
          if (p.stunSeconds > 0) applyStun(e, p.stunSeconds, events);
        }
      }
    } else if (p.targetEnemyId !== null) {
      const e = enemies.find((x) => x.id === p.targetEnemyId);
      if (e && !e.dead) {
        damageEnemy(e, p.damage, { pierceArmor: p.pierceArmor, crit: p.crit, source: p.kind });
        if (p.slowPct > 0) applySlow(e, p.slowPct, p.slowSeconds, p.vulnPct);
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
    // 共鸣交战计时（r8）：敌人进入塔射程/发生交火才走表；
    // 布防期、敌人未接敌（场上只有未进射程的敌人/待生成队列）一秒不烧。
    if (state.resonanceLeft > 0) {
      if (resonanceEngaged()) {
        state.resonancePending = false;
        const burn = Math.min(DT, state.resonanceLeft);
        state.resonanceLeft -= burn;
        state.stats.resonanceCombatSeconds += burn; // 不逐 tick 舍入（1/30 舍到 0.03 会少计 10%）
        state.stats.resonanceEngagedSeconds += burn;
      } else {
        state.resonancePending = true;
      }
    }
    const w = state.wave;
    state.stats.combatSecondsByWave[w] = (state.stats.combatSecondsByWave[w] ?? 0) + DT;

    // 生成
    spawnTimer -= DT;
    while (spawnQueue.length > 0 && spawnTimer <= 0) {
      const entry = spawnQueue.shift()!;
      spawnEnemy(entry.kind, { elite: entry.elite }, events);
      spawnTimer += spawnInterval;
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
        e.bossDisableTimer -= DT; // 攻城炮：每 12 秒轰核心 -1（第四轮，Boss 必掉血威胁）
        if (e.bossDisableTimer <= 0) {
          e.bossDisableTimer += 15; // 第七轮攻城炮12→15秒，Boss波不崩核心
          events.push({
            type: 'enemyLeaked', enemyId: e.id, kind: e.kind,
            coreDamage: 1, coreHpLeft: Math.max(0, state.coreHp - 1),
          });
          coreHit(1, events);
          if (state.phase !== 'combat') return events;
        }
        e.bossSummonTimer -= DT;
        if (e.bossSummonTimer <= 0) {
          e.bossSummonTimer += 8;
          for (let i = 0; i < 2; i++) {
            spawnEnemy('runner', { at: { x: e.x, y: e.y }, routeFrom: e, bountyScale: 0 }, events);
          }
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
      if (e.slowLeft > 0) speed *= 1 - e.slowPct;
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

    // 漏怪结算
    for (const e of leakedNow) {
      enemies.splice(enemies.indexOf(e), 1);
      state.stats.leaks++;
      state.stats.leakedKinds[e.kind] = (state.stats.leakedKinds[e.kind] ?? 0) + 1;
      events.push({
        type: 'enemyLeaked', enemyId: e.id, kind: e.kind,
        coreDamage: e.leakDamage, coreHpLeft: Math.max(0, state.coreHp - e.leakDamage),
      });
      coreHit(e.leakDamage, events);
      if (state.phase !== 'combat') return events;
    }

    // 信标脉冲（专精B）
    for (const t of towers) {
      if (t.kind !== 'beacon' || t.level !== 4 || t.spec !== 'B' || t.disabledLeft > 0) continue;
      t.pulseTimer -= DT;
      if (t.pulseTimer <= 0) {
        t.pulseTimer += 7;
        const radius = towerStats(balance, t).auraRadius ?? 3;
        for (const e of enemies) {
          if (!e.dead && dist(e.x, e.y, t.col, t.row) <= radius) applyStun(e, 0.9, events);
        }
        state.skillCooldowns.overload = Math.max(0, state.skillCooldowns.overload - 2);
        state.skillCooldowns.arcStrike = Math.max(0, state.skillCooldowns.arcStrike - 2);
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
      + s.goldFromFurnace + s.goldFromClearBonus + s.goldFromEvents,
    );
    state.enemiesRemaining = enemies.length + spawnQueue.length;
  }
  syncAliases();

  return {
    state,
    dispatch: (action) => { const ev = dispatch(action); syncAliases(); return ev; },
    step: () => { const ev = step(); syncAliases(); return ev; },
  };
}
