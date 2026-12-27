// 契约 mock sim：sim 未备好时画面层先行用。数值全部来自 DESIGN.md 第 2/4/6 节，
// 接口严格按第 9 节契约（createSim/dispatch/step，固定步长 1/30，mulberry32 确定性）。
// 真 sim 落地后 adapter.ts 一行切换到真实现，本文件保留作离线兜底。
// 扩展表现事件（towerFired/damage/chain/splash）契约未含，真 sim 不发时场景层差分推断。
import {
  COLS, EVOLUTION_CAP, EVOLUTION_COST, ROWS, isBuildable, towerDisplay,
  type EnemyKind, type EnemyState, type PlayerAction, type ProjectileState,
  type RunConfig, type RunStats, type Seed, type Sim, type SimEvent, type SimState,
  type SpecId, type TowerKind, type TowerState,
} from './contract';

const DT = 1 / 30;

// 塔数值：[伤害, 出手快慢, 射程] × [1,2,3,专A,专B]（DESIGN 第 2 节）
const TOWER_STATS: Record<TowerKind, [number, number, number][]> = {
  rivet: [[6, 2.0, 2.6], [9, 2.2, 2.7], [14, 2.4, 2.8], [12, 4.8, 2.8], [26, 2.0, 2.8]],
  mortar: [[26, 0.5, 3.4], [42, 0.55, 3.5], [70, 0.6, 3.6], [32, 0.55, 3.6], [90, 0.5, 3.6]],
  cryo: [[3, 1.5, 2.4], [5, 1.7, 2.5], [8, 2.0, 2.6], [10, 2.0, 2.6], [8, 2.0, 2.6]],
  tesla: [[14, 0.9, 2.7], [22, 1.0, 2.8], [36, 1.1, 2.9], [36, 1.1, 2.9], [30, 1.2, 2.9]],
  sniper: [[70, 0.35, 4.6], [120, 0.38, 4.9], [210, 0.42, 5.2], [210, 0.42, 5.2], [210, 0.42, 5.2]],
  furnace: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [60, 0.7, 3.2]],
  beacon: [[0, 0, 2.2], [0, 0, 2.4], [0, 0, 2.6], [0, 0, 2.8], [0, 0, 3.0]],
};
const MORTAR_SPLASH = [1.1, 1.2, 1.35, 1.8, 1.35];
const CRYO_SLOW: [number, number][] = [[0.35, 1.5], [0.45, 1.5], [0.55, 2.0], [0.65, 2.0], [0.55, 2.0]];
const TESLA_CHAIN: [number, number][] = [[3, 0.7], [4, 0.7], [5, 0.75], [9, 0.9], [4, 0.7]];
const FURNACE_PAYOUT = [18, 32, 55, 55, 0];
const BEACON_RATE = [0.15, 0.25, 0.35, 0.35, 0.25];

// 敌人基础值（第 1 波）：[HP, 速度, 赏金, 漏怪伤害, 固定减伤, 护盾]
const ENEMY_STATS: Record<EnemyKind, [number, number, number, number, number, number]> = {
  scrapper: [30, 1.0, 5, 1, 0, 0], runner: [20, 1.75, 5, 1, 0, 0],
  plated: [140, 0.62, 12, 2, 3, 0], wasp: [36, 1.25, 7, 1, 0, 0],
  splitter: [70, 0.85, 8, 1, 0, 0], mender: [90, 0.8, 14, 1, 0, 0],
  aegis: [80, 0.8, 14, 2, 0, 60], bomber: [55, 1.15, 10, 3, 0, 0],
  summoner: [220, 0.55, 25, 3, 0, 0], juggernaut: [900, 0.5, 120, 5, 0, 0],
  rustKing: [1800, 0.45, 400, 10, 0, 0],
};

// 波次表（DESIGN 4.3）：[构成, 生成间隔]
const WAVES: [Partial<Record<EnemyKind, number>>, number][] = [
  [{ scrapper: 8 }, 0.9], [{ scrapper: 12 }, 0.85],
  [{ scrapper: 10, runner: 6 }, 0.8], [{ scrapper: 16, runner: 8 }, 0.75],
  [{ plated: 3, scrapper: 12 }, 0.9], [{ runner: 20, scrapper: 6 }, 0.5],
  [{ wasp: 8, scrapper: 10 }, 0.8], [{ plated: 3, runner: 12, wasp: 6 }, 0.7],
  [{ splitter: 5, scrapper: 12 }, 0.85], [{ juggernaut: 1, scrapper: 10 }, 1.2],
  [{ mender: 4, scrapper: 18, runner: 8 }, 0.6], [{ plated: 4, wasp: 8, splitter: 4 }, 0.75],
  [{ aegis: 5, runner: 14 }, 0.7], [{ scrapper: 30, runner: 20 }, 0.4],
  [{ bomber: 6, plated: 5, wasp: 6 }, 0.8], [{ splitter: 4, mender: 3, plated: 3 }, 0.8],
  [{ summoner: 3, scrapper: 14, wasp: 10 }, 0.7], [{ aegis: 7, bomber: 7, runner: 12 }, 0.65],
  [{ summoner: 3, wasp: 12, runner: 16, plated: 5 }, 0.55], [{ rustKing: 1 }, 1.0],
];

interface Enemy extends EnemyState {
  wps: [number, number][]; wp: number; traveled: number; totalDist: number;
  armor: number; shieldMax: number; sinceHit: number; gateBonus: number;
  vulnLeft: number; staticStacks: number; summonLeft: number; bossPhase: number;
  dead: boolean; leaked: boolean; infightLeft: number; baseSpeed: number;
}
interface Tower extends TowerState { shotCount: number; pulseLeft: number }
interface Proj extends ProjectileState {
  speed: number; slowPct: number; slowDur: number; vuln: boolean; stun: number;
  pierceArmor: boolean; crit: boolean; flightLeft: number; fromX: number; fromY: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dist = (x0: number, y0: number, x1: number, y1: number) => Math.hypot(x1 - x0, y1 - y0);

export function createMockSim(config: RunConfig, seed: Seed): Sim {
  const rng = mulberry32(seed);
  const diffHp = config.difficulty === 'hard' ? 1.35 : config.difficulty === 'overdrive' ? 1.8 : 1;
  const diffBounty = config.difficulty === 'hard' ? 1.2 : config.difficulty === 'overdrive' ? 1.5 : 1;
  // 双遗物槽与真 sim 同口径：relicIds ∪ {relicId, relicId2} 去重至多 2 件
  const relicIds = [...new Set(
    [...(config.relicIds ?? []), config.relicId, config.relicId2].filter((x): x is string => !!x),
  )].slice(0, 2);
  const hasRelic = (id: string) => relicIds.includes(id);

  const stats: RunStats = {
    kills: 0, leaks: 0, goldEarned: 0, gateBonusTotal: 0, interestTotal: 0,
    earlyBonusTotal: 0, towersBuilt: 0, specsChosen: 0, skillsUsed: 0,
    coreDamageTaken: 0, durationTicks: 0, leakedKinds: {}, bossKillProgress: 1,
    evolutionsBought: 0, evolutionGoldSpent: 0,
  };
  const state: SimState = {
    tick: 0, phase: 'prep', wave: 1,
    gold: 165 + (hasRelic('relicGold') ? 80 : 0),
    coreHp: 20 + (hasRelic('relicCore') ? 6 : 0),
    coreHpMax: 20 + (hasRelic('relicCore') ? 6 : 0),
    prepSecondsLeft: 9999,
    gates: { A: false, B: false, cooldownLeft: 0 },
    skillCooldowns: { overload: 0, arcStrike: 0 },
    towers: [], enemies: [], projectiles: [],
    pendingEventChoice: null, stats,
    enemiesRemaining: 0, overloadLeft: 0,
    relicIds, evolutionsUsed: 0, evolutionCap: EVOLUTION_CAP,
    resonanceCharges: 0, resonanceChargeMax: 2, resonanceLeft: 0, resonanceSlowLeft: 0,
    deepPressure: 0, isDeepPressure: false,
    corePlating: 0, overloadBranch: null, wagerWave: 0, globalOvercharge: 0,
    arcStrikeUnlocked: config.arcStrikeUnlocked === true,
  };
  const towers = state.towers as Tower[];
  const enemies = state.enemies as Enemy[];
  const projs = state.projectiles as Proj[];
  let nextId = 1;
  let spawnQueue: { kind: EnemyKind; elite: boolean }[] = [];
  let spawnLeft = 0;
  let spawnInterval = 1;
  let reviveUsed = false;
  let airdropUsed = false;
  let sealedGate: 'A' | 'B' | null = null;
  let cdMult = hasRelic('relicCooldown') ? 0.8 : 1;
  let sellRateOverride: number | null = null;
  let nextSpecFree = false;
  let furnaceMult = 1;
  let prepDuration = 15;
  let bountyExtra = 1;
  let elitesFromWave = config.difficulty === 'overdrive' ? 10 : 16;
  let nextWaveHpMult = 1;
  let nextWaveBountyMult = 1;
  let nextWaveExtraRunners = 0;
  let nextWaveInfighting = false;
  let eventOfferedFor = new Set<number>();
  let usedEvents = new Set<string>();

  const hpMult = (w: number) => Math.pow(1.13, w - 1) * diffHp;
  const bountyMult = (w: number) => (1 + 0.06 * (w - 1)) * diffBounty * bountyExtra;
  const speedMult = (w: number) => Math.min(1.15, 1 + 0.008 * (w - 1));
  const statIdx = (t: Tower) => (t.level < 4 ? t.level - 1 : t.spec === 'A' ? 3 : 4);

  function waypoints(flying: boolean): [number, number][] {
    if (flying) return [[-1, 1], [13, 7]];
    const pts: [number, number][] = [[-1, 1]];
    if (state.gates.A && sealedGate !== 'A') pts.push([6, 1], [6, 4]);
    else pts.push([10, 1], [10, 4]);
    if (state.gates.B && sealedGate !== 'B') pts.push([7, 4], [7, 7]);
    else pts.push([3, 4], [3, 7]);
    pts.push([13, 7]);
    // 去重相邻点
    return pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
  }

  function spawn(kind: EnemyKind, elite: boolean, events: SimEvent[], opts?: { hpScale?: number; x?: number; y?: number; wps?: [number, number][]; wp?: number }): Enemy {
    const [hp0, spd, bounty0, leak, armor, shield0] = ENEMY_STATS[kind];
    const w = state.wave;
    const flying = kind === 'wasp';
    const wps = opts?.wps ?? waypoints(flying);
    let total = 0;
    for (let i = 1; i < wps.length; i++) total += dist(wps[i - 1][0], wps[i - 1][1], wps[i][0], wps[i][1]);
    const affixes = ['swift', 'regen', 'armored'] as const;
    const affix = elite ? affixes[Math.floor(rng() * 3)] : null;
    const openGates = (state.gates.A ? 1 : 0) + (state.gates.B ? 1 : 0);
    const gatePct = (openGates >= 1 ? 8 : 0) + (openGates >= 2 ? 4 : 0)
      + openGates * (hasRelic('relicGate') ? 7.5 : 0);
    const baseBounty = Math.round(bounty0 * bountyMult(w) * (elite ? 2.5 : 1) * nextWaveBountyMult);
    const bounty = Math.round(baseBounty * (1 + gatePct / 100));
    const hp = Math.round(hp0 * hpMult(w) * (elite ? 3.2 : 1) * nextWaveHpMult * (opts?.hpScale ?? 1));
    const e: Enemy = {
      id: nextId++, kind,
      x: opts?.x ?? wps[0][0], y: opts?.y ?? wps[0][1],
      hp, hpMax: hp, shield: Math.round(shield0 * hpMult(w)), shieldMax: Math.round(shield0 * hpMult(w)),
      speed: spd * speedMult(w) * (affix === 'swift' ? 1.3 : 1),
      baseSpeed: spd * speedMult(w) * (affix === 'swift' ? 1.3 : 1),
      flying, elite, affix, slowPct: 0, slowLeft: 0, stunLeft: 0,
      pathProgress: 0, bounty, leakDamage: leak + (elite ? 1 : 0),
      wps, wp: opts?.wp ?? 1, traveled: 0, totalDist: total,
      armor: armor + (affix === 'armored' ? 6 : 0), sinceHit: 99,
      gateBonus: bounty - baseBounty, vulnLeft: 0, staticStacks: 0,
      summonLeft: kind === 'summoner' ? 4 : kind === 'rustKing' ? 6 : 0,
      bossPhase: 1, dead: false, leaked: false,
      infightLeft: nextWaveInfighting ? 10 : 0,
    };
    if (opts?.x !== undefined) {
      // 分裂子体：从母体位置继续剩余路径
      let trav = 0;
      for (let i = 1; i < e.wp; i++) trav += dist(wps[i - 1][0], wps[i - 1][1], wps[i][0], wps[i][1]);
      e.traveled = trav;
    }
    enemies.push(e);
    events.push({ type: 'enemySpawned', enemyId: e.id, kind, elite });
    return e;
  }

  function buildWaveQueue(w: number): { kind: EnemyKind; elite: boolean }[] {
    let comp: Partial<Record<EnemyKind, number>>;
    let interval: number;
    if (w <= 20) { [comp, interval] = WAVES[w - 1]; }
    else {
      const k = w - 20;
      comp = { scrapper: 14 + k * 2, runner: 10 + k, plated: 3 + Math.floor(k / 2), wasp: 6 + k, splitter: 3, aegis: 3, bomber: 3, summoner: 2, mender: 2 };
      if (w % 5 === 0) comp.juggernaut = 1;
      interval = Math.max(0.35, 0.6 - k * 0.01);
    }
    spawnInterval = interval;
    const pools = Object.entries(comp).map(([kind, n]) => ({ kind: kind as EnemyKind, n: n ?? 0 }));
    const queue: { kind: EnemyKind; elite: boolean }[] = [];
    // Boss 不排第一：先放几只小怪垫场
    let boss: EnemyKind | null = null;
    for (const p of pools) if (p.kind === 'juggernaut' || p.kind === 'rustKing') { boss = p.kind; p.n = 0; }
    let remaining = pools.reduce((s, p) => s + p.n, 0);
    while (remaining > 0) {
      for (const p of pools) {
        if (p.n > 0) { queue.push({ kind: p.kind, elite: false }); p.n--; remaining--; }
      }
    }
    if (nextWaveExtraRunners > 0) {
      for (let i = 0; i < nextWaveExtraRunners; i++) queue.push({ kind: 'runner', elite: false });
      nextWaveExtraRunners = 0;
    }
    if (boss) queue.splice(Math.min(4, queue.length), 0, { kind: boss, elite: false });
    // 精锐：16 波写死 2 只（维修蛛+重甲），之后随机 6%；锈王的注视/超载提前
    if (w === 16) {
      let marked = 0;
      for (const q of queue) if ((q.kind === 'mender' || q.kind === 'plated') && marked < 2) { q.elite = true; marked++; }
    } else if (w >= elitesFromWave) {
      for (const q of queue) {
        if (q.kind !== 'juggernaut' && q.kind !== 'rustKing' && rng() < 0.06) q.elite = true;
      }
    }
    return queue;
  }

  function startWave(early: boolean, events: SimEvent[]): void {
    const earlyBonus = early && state.wave > 1 ? Math.min(30, Math.floor(state.prepSecondsLeft) * 2) : 0;
    const compound = towers.some((t) => t.kind === 'furnace' && t.level >= 4 && t.spec === 'A');
    const evolvedCompound = towers.some((t) => t.kind === 'furnace' && t.level >= 5 && t.spec === 'A');
    const rate = evolvedCompound ? 0.06 : compound ? 0.04 : 0.02;
    const cap = (evolvedCompound ? 30 : compound ? 20 : 10) + (hasRelic('relicInterest') ? 15 : 0);
    const interest = Math.min(cap, Math.floor(state.gold * rate));
    state.gold += earlyBonus + interest;
    stats.earlyBonusTotal += earlyBonus;
    stats.interestTotal += interest;
    stats.goldEarned += earlyBonus + interest;
    spawnQueue = buildWaveQueue(state.wave);
    spawnLeft = 0.3;
    state.phase = 'combat';
    state.prepSecondsLeft = 0;
    events.push({ type: 'waveStarted', wave: state.wave, earlyCallBonus: earlyBonus, interestPaid: interest });
  }

  function maybeOfferEvent(events: SimEvent[]): void {
    const w = state.wave;
    if (![4, 9, 14].includes(w) || eventOfferedFor.has(w)) return;
    const pool = config.eventPool.filter((id) => !usedEvents.has(id));
    if (pool.length < 2) return;
    eventOfferedFor.add(w);
    const a = pool[Math.floor(rng() * pool.length)];
    let b = pool[Math.floor(rng() * pool.length)];
    if (b === a) b = pool[(pool.indexOf(a) + 1) % pool.length];
    state.pendingEventChoice = [a, b];
    state.phase = 'eventChoice';
    events.push({ type: 'eventOffered', options: [a, b] });
  }

  function enterPrep(events: SimEvent[]): void {
    state.phase = 'prep';
    state.prepSecondsLeft = state.wave === 1 ? 9999 : prepDuration;
    maybeOfferEvent(events);
  }

  function checkCoreDeath(events: SimEvent[]): boolean {
    if (state.coreHp > 0) return false;
    state.coreHp = 0;
    if (!reviveUsed) {
      state.phase = 'reviveOffer';
      events.push({ type: 'reviveOffered' });
    } else {
      state.phase = 'lost';
      events.push({ type: 'runLost', wave: state.wave, stats });
    }
    return true;
  }

  function applyDamage(e: Enemy, raw: number, events: SimEvent[], opts?: { pierceArmor?: boolean; crit?: boolean; silent?: boolean }): void {
    if (e.dead || e.leaked) return;
    let dmg = raw;
    if (e.vulnLeft > 0) dmg *= 1.25;
    if (!opts?.pierceArmor) dmg = Math.max(1, dmg - e.armor);
    e.sinceHit = 0;
    if (e.shield > 0) {
      const absorbed = Math.min(e.shield, dmg);
      e.shield -= absorbed;
      dmg -= absorbed;
    }
    e.hp -= dmg;
    if (!opts?.silent && raw >= 1) {
      events.push({ type: 'damage', enemyId: e.id, x: e.x, y: e.y, amount: Math.round(raw * (e.vulnLeft > 0 ? 1.25 : 1)), crit: opts?.crit });
    }
    if (e.kind === 'rustKing') {
      const frac = e.hp / e.hpMax;
      const phase = frac > 0.66 ? 1 : frac > 0.33 ? 2 : 3;
      if (phase !== e.bossPhase && e.hp > 0) {
        e.bossPhase = phase;
        if (phase === 2) { e.shield += 800; e.shieldMax += 800; e.baseSpeed *= 1.4; e.speed = e.baseSpeed; }
        events.push({ type: 'bossPhase', phase: phase as 1 | 2 | 3 });
      }
    }
    if (e.hp <= 0) e.dead = true;
  }

  function applySlow(e: Enemy, pct: number, dur: number): void {
    let p = pct + (hasRelic('relicSlow') ? 0.10 : 0);
    if (e.kind === 'juggernaut') p = Math.min(p, 0.20);
    if (e.kind === 'rustKing' && e.bossPhase === 3) p = 0;
    if (p >= e.slowPct || e.slowLeft <= 0) e.slowPct = p;
    e.slowLeft = Math.max(e.slowLeft, dur);
  }

  function sweepDead(events: SimEvent[]): void {
    for (let i = enemies.length - 1; i >= 0; i--) {
      const e = enemies[i];
      if (e.leaked) { enemies.splice(i, 1); continue; }
      if (!e.dead) continue;
      enemies.splice(i, 1);
      stats.kills++;
      state.gold += e.bounty;
      stats.goldEarned += e.bounty;
      stats.gateBonusTotal += e.gateBonus;
      if (e.kind === 'rustKing') stats.bossKillProgress = e.pathProgress;
      state.skillCooldowns.overload = Math.max(0, state.skillCooldowns.overload - 0.2);
      state.skillCooldowns.arcStrike = Math.max(0, state.skillCooldowns.arcStrike - 0.2);
      events.push({ type: 'enemyKilled', enemyId: e.id, kind: e.kind, x: e.x, y: e.y, bounty: e.bounty, gateBonus: e.gateBonus, elite: e.elite });
      if (e.kind === 'splitter') {
        for (let k = 0; k < 3; k++) {
          const child = spawn('scrapper', false, events, { x: e.x + (k - 1) * 0.25, y: e.y + (k % 2) * 0.2, wps: e.wps, wp: e.wp, hpScale: 14 / 30 });
          child.bounty = 1; child.gateBonus = 0; child.baseSpeed = 1.4 * speedMult(state.wave); child.speed = child.baseSpeed;
        }
      }
      if (e.kind === 'bomber') {
        for (const t of towers) if (dist(t.col, t.row, e.x, e.y) <= 1.2) t.disabledLeft = Math.max(t.disabledLeft, 3);
        events.push({ type: 'splash', x: e.x, y: e.y, radius: 1.2, kind: 'mortar' });
      }
    }
  }

  function auraBuff(t: Tower): { rate: number; dmg: number; range: number } {
    let best = { rate: 0, dmg: 0, range: 0 };
    for (const b of towers) {
      if (b.kind !== 'beacon' || b.id === t.id || b.disabledLeft > 0) continue;
      const idx = statIdx(b);
      const radius = TOWER_STATS.beacon[idx][2];
      if (dist(b.col, b.row, t.col, t.row) <= radius) {
        const rate = BEACON_RATE[idx];
        if (rate > best.rate) {
          best = { rate, dmg: b.level >= 3 ? 0.10 : 0, range: b.level >= 4 && b.spec === 'A' ? 0.15 : 0 };
        }
      }
    }
    return best;
  }

  function pickTarget(t: Tower, range: number, exclude?: number): Enemy | null {
    let best: Enemy | null = null;
    for (const e of enemies) {
      if (e.dead || e.leaked || e.id === exclude) continue;
      if (t.kind === 'mortar' && e.flying) continue;
      if (dist(t.col, t.row, e.x, e.y) > range) continue;
      if (!best) { best = e; continue; }
      if (t.targetMode === 'first' && (e.pathProgress > best.pathProgress || (e.pathProgress === best.pathProgress && e.id < best.id))) best = e;
      else if (t.targetMode === 'strong' && e.hp + e.shield > best.hp + best.shield) best = e;
      else if (t.targetMode === 'weak' && e.hp + e.shield < best.hp + best.shield) best = e;
    }
    return best;
  }

  function fire(t: Tower, target: Enemy, events: SimEvent[]): void {
    const idx = statIdx(t);
    const [dmg0, ,] = TOWER_STATS[t.kind][idx];
    const buff = auraBuff(t);
    const dmg = dmg0 * (1 + buff.dmg) * ((state.resonanceLeft ?? 0) > 0 ? 1.8 : 1)
      * (t.level >= 5 ? (t.kind === 'mortar' ? 1.2 : 1.45) : 1) * Math.pow(1.2, t.overcharge ?? 0)
      * Math.pow(1.1, state.globalOvercharge ?? 0);
    t.shotCount++;
    events.push({ type: 'towerFired', towerId: t.id, kind: t.kind, x: t.col, y: t.row, targetX: target.x, targetY: target.y });

    if (t.kind === 'tesla') {
      const [chains, decay] = TESLA_CHAIN[idx];
      const hit = new Set<number>();
      const points = [{ x: t.col, y: t.row }];
      let cur: Enemy | null = target;
      let d = dmg;
      for (let c = 0; c < chains && cur; c++) {
        hit.add(cur.id);
        points.push({ x: cur.x, y: cur.y });
        applyDamage(cur, d, events);
        if (t.level >= 4 && t.spec === 'B') {
          cur.staticStacks++;
          if (cur.staticStacks >= 5) {
            cur.staticStacks = 0;
            events.push({ type: 'splash', x: cur.x, y: cur.y, radius: 1.5, kind: 'tesla' });
            for (const e2 of [...enemies]) if (dist(e2.x, e2.y, cur.x, cur.y) <= 1.5) applyDamage(e2, 150, events);
          }
        }
        d *= decay;
        let next: Enemy | null = null; let nd = 1.7;
        for (const e2 of enemies) {
          if (hit.has(e2.id) || e2.dead) continue;
          const dd = dist(cur.x, cur.y, e2.x, e2.y);
          if (dd < nd) { nd = dd; next = e2; }
        }
        cur = next;
      }
      events.push({ type: 'chain', points });
      return;
    }
    if (t.kind === 'sniper' && t.level >= 4 && t.spec === 'A') {
      // 穿透轨：直线全部敌人
      const dx = target.x - t.col, dy = target.y - t.row;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      const line = enemies.filter((e) => {
        if (e.dead) return false;
        const px = e.x - t.col, py = e.y - t.row;
        const along = px * ux + py * uy;
        const perp = Math.abs(px * uy - py * ux);
        return along > 0 && along <= TOWER_STATS.sniper[idx][2] + 0.5 && perp < 0.45;
      }).sort((a, b) => dist(t.col, t.row, a.x, a.y) - dist(t.col, t.row, b.x, b.y));
      let d = dmg;
      for (const e of line) { applyDamage(e, d, events); d *= 0.8; }
      events.push({ type: 'chain', points: [{ x: t.col, y: t.row }, { x: t.col + ux * 5.2, y: t.row + uy * 5.2 }] });
      return;
    }
    // 弹道类
    const mkProj = (tx: number, ty: number, targetId: number | null, splash: number, flight: number): Proj => ({
      id: nextId++, fromTowerId: t.id, kind: t.kind,
      x: t.col, y: t.row, fromX: t.col, fromY: t.row,
      targetEnemyId: targetId, targetX: tx, targetY: ty,
      splashRadius: splash, damage: dmg,
      speed: t.kind === 'sniper' ? 26 : t.kind === 'cryo' ? 11 : 15,
      slowPct: 0, slowDur: 0, vuln: false, stun: 0,
      pierceArmor: false, crit: false, flightLeft: flight,
    });
    if (t.kind === 'mortar') {
      // 1 秒飞禽落点预判
      const lead = 1.0;
      const wp = target.wps[Math.min(target.wp, target.wps.length - 1)];
      const d = dist(target.x, target.y, wp[0], wp[1]) || 1;
      const vx = ((wp[0] - target.x) / d) * target.speed * (1 - target.slowPct);
      const vy = ((wp[1] - target.y) / d) * target.speed * (1 - target.slowPct);
      const tx = target.x + vx * lead, ty = target.y + vy * lead;
      if (t.level >= 4 && t.spec === 'A') {
        for (let k = 0; k < 4; k++) {
          const p = mkProj(tx + (rng() - 0.5) * 1.6, ty + (rng() - 0.5) * 1.6, null, MORTAR_SPLASH[idx], 1.0);
          projs.push(p);
        }
      } else {
        const p = mkProj(tx, ty, null, MORTAR_SPLASH[idx], 1.0);
        if (t.level >= 4 && t.spec === 'B') p.stun = 0.8;
        projs.push(p);
      }
      return;
    }
    const p = mkProj(target.x, target.y, target.id, t.kind === 'furnace' ? 1.2 : 0, 0);
    if (t.kind === 'cryo') {
      const [pct, dur] = CRYO_SLOW[idx];
      p.slowPct = pct; p.slowDur = dur;
      if (t.level >= 4 && t.spec === 'B') p.vuln = true;
      if (t.level >= 4 && t.spec === 'A' && t.shotCount % 4 === 0) p.stun = -1; // 冻结标记，命中时按目标定
    }
    if (t.kind === 'rivet' && t.level >= 4 && t.spec === 'B') {
      p.pierceArmor = true;
      if (rng() < 0.2) { p.crit = true; p.damage *= 3; }
    }
    projs.push(p);
    if (t.kind === 'rivet' && t.level >= 4 && t.spec === 'A') {
      const range = TOWER_STATS.rivet[idx][2] * (1 + buff.range);
      const second = pickTarget(t, range, target.id);
      if (second) projs.push(mkProj(second.x, second.y, second.id, 0, 0));
    }
  }

  function stepTowers(events: SimEvent[]): void {
    for (const t of towers) {
      if (t.disabledLeft > 0) { t.disabledLeft -= DT; continue; }
      if (t.kind === 'beacon') {
        if (t.level >= 4 && t.spec === 'B') {
          t.pulseLeft -= DT;
          if (t.pulseLeft <= 0) {
            t.pulseLeft = 8;
            events.push({ type: 'splash', x: t.col, y: t.row, radius: 3.0, kind: 'beacon' });
            for (const e of enemies) {
              if (dist(e.x, e.y, t.col, t.row) <= 3.0 && e.kind !== 'juggernaut' && e.kind !== 'rustKing') {
                e.stunLeft = Math.max(e.stunLeft, 0.6);
              }
            }
            state.skillCooldowns.overload = Math.max(0, state.skillCooldowns.overload - 2);
            state.skillCooldowns.arcStrike = Math.max(0, state.skillCooldowns.arcStrike - 2);
          }
        }
        continue;
      }
      if (t.kind === 'furnace' && !(t.level >= 4 && t.spec === 'B')) continue;
      t.cooldownLeft -= DT;
      if (t.cooldownLeft > 0) continue;
      const idx = statIdx(t);
      const [, rate, range0] = TOWER_STATS[t.kind][idx];
      const buff = auraBuff(t);
      const range = (range0 + (t.level >= 5 && range0 > 0 ? 0.2 : 0)) * (1 + buff.range);
      const target = pickTarget(t, range);
      if (!target) { t.cooldownLeft = 0; continue; }
      const effRate = rate * (1 + buff.rate) * ((state.overloadLeft ?? 0) > 0 ? 2 : 1);
      t.cooldownLeft = 1 / effRate;
      fire(t, target, events);
    }
  }

  function stepProjectiles(events: SimEvent[]): void {
    for (let i = projs.length - 1; i >= 0; i--) {
      const p = projs[i];
      let arrived = false;
      if (p.flightLeft > 0) {
        // 迫击炮：固定 1 秒飞向落点
        p.flightLeft -= DT;
        const total = 1.0;
        const frac = 1 - Math.max(0, p.flightLeft) / total;
        p.x = p.fromX + (p.targetX - p.fromX) * frac;
        p.y = p.fromY + (p.targetY - p.fromY) * frac;
        arrived = p.flightLeft <= 0;
      } else {
        const target = p.targetEnemyId !== null ? enemies.find((e) => e.id === p.targetEnemyId) : undefined;
        if (target && !target.dead) { p.targetX = target.x; p.targetY = target.y; }
        const d = dist(p.x, p.y, p.targetX, p.targetY);
        const move = p.speed * DT;
        if (d <= move || d < 0.05) { p.x = p.targetX; p.y = p.targetY; arrived = true; }
        else { p.x += ((p.targetX - p.x) / d) * move; p.y += ((p.targetY - p.y) / d) * move; }
      }
      if (!arrived) continue;
      projs.splice(i, 1);
      if (p.splashRadius > 0) {
        events.push({ type: 'splash', x: p.targetX, y: p.targetY, radius: p.splashRadius, kind: p.kind ?? 'mortar' });
        for (const e of [...enemies]) {
          if (e.flying && p.kind === 'mortar') continue;
          if (dist(e.x, e.y, p.targetX, p.targetY) <= p.splashRadius) {
            applyDamage(e, p.damage, events, { pierceArmor: p.pierceArmor, crit: p.crit });
            if (p.stun > 0 && e.kind !== 'juggernaut' && e.kind !== 'rustKing') e.stunLeft = Math.max(e.stunLeft, p.stun);
          }
        }
      } else {
        const target = enemies.find((e) => e.id === p.targetEnemyId);
        if (target && !target.dead) {
          const tower = towers.find((t) => t.id === p.fromTowerId);
          if (tower?.kind === 'sniper' && tower.level >= 4 && tower.spec === 'B'
            && target.hp / target.hpMax < 0.25 && target.kind !== 'juggernaut' && target.kind !== 'rustKing') {
            applyDamage(target, target.hp + target.shield + 999, events, { pierceArmor: true });
          } else {
            if (tower?.kind === 'sniper' && tower.level >= 4 && tower.spec === 'B'
              && (target.kind === 'juggernaut' || target.kind === 'rustKing' || target.elite)) {
              applyDamage(target, p.damage + 300, events, { crit: p.crit });
            } else {
              applyDamage(target, p.damage, events, { pierceArmor: p.pierceArmor, crit: p.crit });
            }
          }
          if (p.slowPct > 0) applySlow(target, p.slowPct, p.slowDur);
          if (p.vuln) target.vulnLeft = Math.max(target.vulnLeft, 2.0);
          if (p.stun === -1) {
            const freeze = target.kind === 'juggernaut' || target.kind === 'rustKing' ? 0.3 : 1.2;
            target.stunLeft = Math.max(target.stunLeft, freeze);
          }
        }
      }
    }
  }

  function stepEnemies(events: SimEvent[]): void {
    for (const e of [...enemies]) {
      if (e.dead || e.leaked) continue;
      e.sinceHit += DT;
      if (e.slowLeft > 0) { e.slowLeft -= DT; if (e.slowLeft <= 0) e.slowPct = 0; }
      if (e.vulnLeft > 0) e.vulnLeft -= DT;
      if (e.affix === 'regen' && e.hp > 0) e.hp = Math.min(e.hpMax, e.hp + e.hpMax * 0.02 * DT);
      if (e.kind === 'aegis' && e.sinceHit > 3 && e.shield < e.shieldMax) {
        e.shield = Math.min(e.shieldMax, e.shield + 8 * hpMult(state.wave) * DT);
      }
      if (e.infightLeft > 0) {
        e.infightLeft -= DT;
        applyDamage(e, (e.hpMax * 0.3 / 10) * DT, events, { silent: true, pierceArmor: true });
        if (e.dead) continue;
      }
      if (e.kind === 'mender') {
        for (const ally of enemies) {
          if (ally === e || ally.dead || ally.kind === 'juggernaut' || ally.kind === 'rustKing') continue;
          if (dist(ally.x, ally.y, e.x, e.y) <= 1.5) {
            ally.hp = Math.min(ally.hpMax, ally.hp + 12 * hpMult(state.wave) * DT);
          }
        }
      }
      if (e.kind === 'summoner') {
        e.summonLeft -= DT;
        if (e.summonLeft <= 0) {
          e.summonLeft = 4;
          for (let k = 0; k < 2; k++) {
            const c = spawn('scrapper', false, events, { x: e.x + (k ? 0.3 : -0.3), y: e.y, wps: e.wps, wp: e.wp, hpScale: 0.6 });
            c.traveled = e.traveled;
          }
        }
      }
      if (e.kind === 'rustKing') {
        e.summonLeft -= DT;
        if (e.summonLeft <= 0) {
          if (e.bossPhase === 1) {
            e.summonLeft = 6;
            for (let k = 0; k < 4; k++) {
              const c = spawn('runner', false, events, { x: e.x + (k - 1.5) * 0.3, y: e.y + 0.3, wps: e.wps, wp: e.wp });
              c.traveled = e.traveled;
            }
          } else if (e.bossPhase === 3) {
            e.summonLeft = 5;
            const alive = towers.filter((t) => t.disabledLeft <= 0);
            for (let k = 0; k < 2 && alive.length; k++) {
              const t = alive.splice(Math.floor(rng() * alive.length), 1)[0];
              t.disabledLeft = Math.max(t.disabledLeft, 2);
            }
            events.push({ type: 'splash', x: e.x, y: e.y, radius: 2.2, kind: 'tesla' });
          } else e.summonLeft = 3;
        }
      }
      if (e.stunLeft > 0) { e.stunLeft -= DT; continue; }
      const fieldSlow = (state.resonanceSlowLeft ?? 0) > 0
        ? (e.kind === 'juggernaut' ? 0.2 : e.kind === 'rustKing' && e.bossPhase === 3 ? 0 : 0.35) : 0;
      const effSlow = Math.max(e.slowPct, fieldSlow);
      let move = e.baseSpeed * (1 - effSlow) * DT;
      e.speed = e.baseSpeed * (1 - effSlow);
      while (move > 0 && e.wp < e.wps.length) {
        const [tx, ty] = e.wps[e.wp];
        const d = dist(e.x, e.y, tx, ty);
        if (d <= move) {
          e.x = tx; e.y = ty; e.traveled += d; move -= d; e.wp++;
        } else {
          e.x += ((tx - e.x) / d) * move;
          e.y += ((ty - e.y) / d) * move;
          e.traveled += move; move = 0;
        }
      }
      e.pathProgress = Math.min(1, e.traveled / (e.totalDist || 1));
      if (e.wp >= e.wps.length) {
        e.leaked = true;
        stats.leaks++;
        stats.leakedKinds[e.kind] = (stats.leakedKinds[e.kind] ?? 0) + 1;
        stats.coreDamageTaken += e.leakDamage;
        state.coreHp -= e.leakDamage;
        events.push({ type: 'enemyLeaked', enemyId: e.id, kind: e.kind, coreDamage: e.leakDamage, coreHpLeft: Math.max(0, state.coreHp) });
        if (checkCoreDeath(events)) return;
      }
    }
  }

  function grantResonance(events: SimEvent[], source: 'firstSpec' | 'wave10' | 'wave16'): void {
    state.resonanceCharges = Math.min(2, (state.resonanceCharges ?? 0) + 1);
    events.push({ type: 'resonanceCharged', charges: state.resonanceCharges, source });
  }

  function waveCleared(events: SimEvent[]): void {
    const clearBonus = 18 + 2 * state.wave;
    let furnacePaid = 0;
    for (const t of towers) {
      if (t.kind === 'furnace') furnacePaid += FURNACE_PAYOUT[statIdx(t)] * furnaceMult * (t.level >= 5 ? 1.45 : 1);
    }
    state.gold += clearBonus + furnacePaid;
    stats.goldEarned += clearBonus + furnacePaid;
    events.push({ type: 'waveCleared', wave: state.wave, clearBonus, furnacePaid });
    if (state.wave === 10 || state.wave === 16) {
      grantResonance(events, state.wave === 10 ? 'wave10' : 'wave16');
    }
    nextWaveHpMult = 1; nextWaveBountyMult = 1; nextWaveInfighting = false;
    if (state.wave >= 20 && config.difficulty !== 'endless') {
      state.phase = 'won';
      events.push({ type: 'runWon', stats });
      return;
    }
    state.wave++;
    enterPrep(events);
  }

  function reject(action: PlayerAction, reason: string): SimEvent[] {
    return [{ type: 'actionRejected', action: action.type, reason }];
  }

  function dispatch(action: PlayerAction): SimEvent[] {
    const events: SimEvent[] = [];
    switch (action.type) {
      case 'build': {
        if (!config.unlockedTowers.includes(action.kind)) return reject(action, 'locked');
        if (!isBuildable(action.col, action.row)) return reject(action, 'invalid');
        if (towers.some((t) => t.col === action.col && t.row === action.row)) return reject(action, 'occupied');
        if (action.kind === 'furnace' && towers.filter((t) => t.kind === 'furnace').length >= 3) return reject(action, 'cap');
        const cost = towerDisplay(action.kind).costs[0];
        if (state.gold < cost) return reject(action, 'gold');
        state.gold -= cost;
        const t: Tower = {
          id: nextId++, kind: action.kind, col: action.col, row: action.row,
          level: 1, spec: null, targetMode: action.kind === 'sniper' ? 'strong' : 'first',
          cooldownLeft: 0, disabledLeft: 0, invested: cost, shotCount: 0, pulseLeft: 4,
        };
        towers.push(t);
        stats.towersBuilt++;
        events.push({ type: 'towerBuilt', towerId: t.id, kind: t.kind, goldAfter: state.gold });
        return events;
      }
      case 'upgrade': {
        const t = towers.find((x) => x.id === action.towerId);
        if (!t || t.level >= 3) return reject(action, 'invalid');
        const cost = towerDisplay(t.kind).costs[t.level as 1 | 2];
        if (state.gold < cost) return reject(action, 'gold');
        state.gold -= cost; t.invested += cost;
        t.level = (t.level + 1) as 2 | 3;
        events.push({ type: 'towerUpgraded', towerId: t.id, kind: t.kind, goldAfter: state.gold });
        return events;
      }
      case 'chooseSpec': {
        const t = towers.find((x) => x.id === action.towerId);
        if (!t || t.level !== 3) return reject(action, 'invalid');
        let cost = towerDisplay(t.kind).costs[action.spec === 'A' ? 3 : 4];
        if (nextSpecFree) cost = 0;
        else if (stats.specsChosen === 0) cost = hasRelic('relicSpec') ? 0 : Math.ceil(cost / 4);
        if (state.gold < cost) return reject(action, 'gold');
        state.gold -= cost; t.invested += cost;
        if (nextSpecFree) nextSpecFree = false;
        t.level = 4; t.spec = action.spec;
        stats.specsChosen++;
        events.push({ type: 'specChosen', towerId: t.id, kind: t.kind, spec: action.spec });
        if (stats.specsChosen === 1) grantResonance(events, 'firstSpec');
        return events;
      }
      case 'sell': {
        const i = towers.findIndex((x) => x.id === action.towerId);
        if (i < 0) return reject(action, 'invalid');
        const t = towers[i];
        const rate = sellRateOverride ?? (hasRelic('relicSell') ? 0.85 : t.kind === 'furnace' ? 0.5 : 0.7);
        const refund = Math.floor(Math.round(t.invested * rate * 100) / 100); // 浮点安全，与 sim 同公式
        state.gold += refund;
        towers.splice(i, 1);
        events.push({ type: 'towerSold', towerId: t.id, kind: t.kind, goldAfter: state.gold });
        return events;
      }
      case 'setTargetMode': {
        const t = towers.find((x) => x.id === action.towerId);
        if (!t) return reject(action, 'invalid');
        t.targetMode = action.mode;
        return events;
      }
      case 'callWaveEarly': {
        if (state.phase !== 'prep') return reject(action, 'phase');
        startWave(true, events);
        return events;
      }
      case 'toggleGate': {
        if (sealedGate === action.gate) return reject(action, 'sealed');
        if (state.gates.cooldownLeft > 0) return reject(action, 'cooldown');
        const open = state.gates[action.gate];
        if (open) {
          if (state.gold < 20) return reject(action, 'gold');
          state.gold -= 20;
        }
        state.gates[action.gate] = !open;
        state.gates.cooldownLeft = 10;
        events.push({ type: 'gateToggled', gate: action.gate, open: !open });
        return events;
      }
      case 'useOverload': {
        if (state.skillCooldowns.overload > 0 || state.phase !== 'combat') return reject(action, 'cooldown');
        state.skillCooldowns.overload = (state.overloadBranch === 'rapid' ? 45 : 90) * cdMult;
        state.overloadLeft = state.overloadBranch === 'duration' ? 16 : 10;
        stats.skillsUsed++;
        events.push({ type: 'skillUsed', skill: 'overload' });
        return events;
      }
      case 'useResonance': {
        if (state.phase !== 'combat') return reject(action, 'combat only');
        if ((state.resonanceCharges ?? 0) <= 0) return reject(action, 'no resonance charge');
        if ((state.resonanceLeft ?? 0) > 0) return reject(action, 'resonance already active');
        state.resonanceCharges = (state.resonanceCharges ?? 0) - 1;
        state.resonanceLeft = 12; // 手动牌：全塔 +80% 12 秒
        state.resonanceSlowLeft = 2.5; // 全场减速 35% 2.5 秒
        const deep = enemies.filter((e) => !e.dead && !e.leaked && e.pathProgress >= 0.65).length;
        events.push({ type: 'resonance', towerId: towers[0]?.id ?? 0, kind: towers[0]?.kind ?? 'rivet' });
        events.push({ type: 'resonanceActivated', chargesLeft: state.resonanceCharges, deepPressure: deep });
        return events;
      }
      case 'useArcStrike': {
        if (!state.arcStrikeUnlocked && state.wave > 3) return reject(action, 'locked'); // r15 前3波试锋
        if (state.skillCooldowns.arcStrike > 0 || state.phase !== 'combat') return reject(action, 'cooldown');
        state.skillCooldowns.arcStrike = 30 * cdMult;
        stats.skillsUsed++;
        const dmg = 120 + 25 * state.wave;
        events.push({ type: 'skillUsed', skill: 'arcStrike', x: action.x, y: action.y });
        events.push({ type: 'splash', x: action.x, y: action.y, radius: 1.6, kind: 'tesla' });
        for (const e of [...enemies]) {
          if (dist(e.x, e.y, action.x, action.y) <= 1.6) {
            applyDamage(e, dmg, events);
            if (e.kind !== 'juggernaut' && e.kind !== 'rustKing') e.stunLeft = Math.max(e.stunLeft, 1.0);
          }
        }
        sweepDead(events);
        return events;
      }
      case 'chooseEvent': {
        if (state.phase !== 'eventChoice' || !state.pendingEventChoice?.includes(action.eventId)) {
          return reject(action, 'phase');
        }
        usedEvents.add(action.eventId);
        state.pendingEventChoice = null;
        events.push({ type: 'eventChosen', eventId: action.eventId });
        switch (action.eventId) {
          case 'scrapAuction': state.gold += 150; stats.goldEarned += 150; nextWaveHpMult = 1.15; break;
          case 'apprentice': {
            const cand = towers.filter((t) => t.level < 3);
            if (cand.length) {
              const t = cand[Math.floor(rng() * cand.length)];
              t.level = (t.level + 1) as 2 | 3;
              events.push({ type: 'towerUpgraded', towerId: t.id, kind: t.kind, goldAfter: state.gold });
            } else state.gold += 80;
            state.coreHp -= 3; stats.coreDamageTaken += 3;
            break;
          }
          case 'overchargedGrid': {
            cdMult *= 0.7;
            const alive = [...towers];
            for (let k = 0; k < 2 && alive.length; k++) {
              alive.splice(Math.floor(rng() * alive.length), 1)[0].disabledLeft = 10;
            }
            break;
          }
          case 'rustInfighting': nextWaveInfighting = true; nextWaveBountyMult = 0.5; break;
          case 'shortcutCollapse': {
            sealedGate = state.gates.A || !state.gates.B ? 'A' : 'B';
            state.gates[sealedGate] = false;
            state.gold += 200; stats.goldEarned += 200;
            break;
          }
          case 'heartgearResonance':
            state.coreHp = Math.min(25, state.coreHp + 3);
            state.coreHpMax = Math.max(state.coreHpMax, state.coreHp);
            nextWaveExtraRunners = 6;
            break;
          case 'blackMarket': nextSpecFree = true; sellRateOverride = 0.4; break;
          case 'doubleShift': furnaceMult = 2; prepDuration = 8; break;
          case 'kingsGaze': bountyExtra = 1.2; elitesFromWave = Math.min(elitesFromWave, state.wave); break;
        }
        if (!checkCoreDeath(events)) {
          state.phase = 'prep';
          state.prepSecondsLeft = prepDuration;
        }
        return events;
      }
      case 'acceptRevive': {
        if (state.phase !== 'reviveOffer') return reject(action, 'phase');
        reviveUsed = true;
        enemies.length = 0; projs.length = 0; spawnQueue = [];
        state.coreHp = 8;
        state.gold += 100;
        events.push({ type: 'revived', coreHp: 8 });
        enterPrep(events);
        if ((state.phase as string) !== 'eventChoice') state.prepSecondsLeft = prepDuration;
        return events;
      }
      case 'declineRevive': {
        if (state.phase !== 'reviveOffer') return reject(action, 'phase');
        reviveUsed = true;
        state.phase = 'lost';
        events.push({ type: 'runLost', wave: state.wave, stats });
        return events;
      }
      case 'evolve': {
        const t = towers.find((x) => x.id === action.towerId);
        if (!t) return reject(action, 'invalid');
        if (t.level >= 5) return reject(action, 'already evolved');
        if (t.level !== 4) return reject(action, 'evolution requires specialization');
        if ((state.evolutionsUsed ?? 0) >= EVOLUTION_CAP) return reject(action, 'evolution cap');
        const cost = EVOLUTION_COST[t.kind];
        if (state.gold < cost) return reject(action, 'not enough gold');
        state.gold -= cost; t.invested += cost;
        t.level = 5; t.evolved = true;
        state.evolutionsUsed = (state.evolutionsUsed ?? 0) + 1;
        stats.evolutionsBought = (stats.evolutionsBought ?? 0) + 1;
        stats.evolutionGoldSpent = (stats.evolutionGoldSpent ?? 0) + cost;
        events.push({ type: 'towerEvolved', towerId: t.id, kind: t.kind, spec: t.spec ?? 'A', cost, goldAfter: state.gold });
        return events;
      }
      case 'buyCorePlating': {
        const stacks = state.corePlating ?? 0;
        if (stacks >= 8) return reject(action, 'plating cap');
        const cost = Math.round(190 * Math.pow(1.45, stacks));
        if (state.gold < cost) return reject(action, 'not enough gold');
        state.gold -= cost;
        state.corePlating = stacks + 1;
        state.coreHpMax += 4;
        state.coreHp = Math.min(state.coreHpMax, state.coreHp + 3); // 上限+4、回复+3
        events.push({ type: 'corePlatingBought', stacks: state.corePlating, coreHp: state.coreHp, coreHpMax: state.coreHpMax });
        return events;
      }
      case 'chooseOverloadBranch': {
        if (state.overloadBranch) return reject(action, 'branch already chosen');
        if (state.gold < 160) return reject(action, 'not enough gold');
        state.gold -= 160;
        state.overloadBranch = action.branch;
        events.push({ type: 'overloadBranchChosen', branch: action.branch });
        return events;
      }
      case 'placeWager': {
        if (state.phase !== 'prep') return reject(action, 'prep only');
        if (state.wagerWave === state.wave) return reject(action, 'already wagered this wave');
        if (state.gold < 90) return reject(action, 'not enough gold');
        state.gold -= 90;
        state.wagerWave = state.wave;
        nextWaveHpMult *= 1.22;
        nextWaveBountyMult *= 1.55;
        events.push({ type: 'wagerPlaced', wave: state.wave, cost: 90 });
        return events;
      }
      case 'overchargeAll': {
        const stacks = state.globalOvercharge ?? 0;
        if (stacks >= 8) return reject(action, 'global overcharge cap');
        const cost = Math.round(45 * Math.pow(1.32, stacks));
        if (state.gold < cost) return reject(action, 'gold');
        state.gold -= cost;
        state.globalOvercharge = stacks + 1;
        events.push({ type: 'globalOvercharged', stacks: state.globalOvercharge });
        return events;
      }
      case 'buyHeartgearOverclock': {
        if (state.heartgearOverclock) return reject(action, 'already overclocked');
        if (state.gold < 1200) return reject(action, 'not enough gold');
        state.gold -= 1200;
        state.heartgearOverclock = true;
        events.push({ type: 'heartgearOverclocked', cost: 1200, goldAfter: state.gold });
        return events;
      }
      case 'grantAirdrop': {
        if (airdropUsed) return reject(action, 'used');
        airdropUsed = true;
        state.gold += 150; stats.goldEarned += 150;
        events.push({ type: 'airdropGranted', gold: 150 });
        return events;
      }
      case 'overcharge': {
        const t = towers.find((x) => x.id === action.towerId);
        if (!t) return reject(action, 'invalid');
        if ((t.overcharge ?? 0) >= 6) return reject(action, 'overcharge cap');
        const cost = Math.round(30 * Math.pow(1.42, t.overcharge ?? 0));
        if (state.gold < cost) return reject(action, 'gold');
        state.gold -= cost; t.invested += cost;
        t.overcharge = (t.overcharge ?? 0) + 1;
        events.push({ type: 'towerOvercharged', towerId: t.id, stacks: t.overcharge });
        return events;
      }
    }
  }

  function step(): SimEvent[] {
    const events: SimEvent[] = [];
    if (state.phase === 'won' || state.phase === 'lost' || state.phase === 'reviveOffer' || state.phase === 'eventChoice') {
      return events;
    }
    state.tick++;
    stats.durationTicks = state.tick;
    if (state.gates.cooldownLeft > 0) state.gates.cooldownLeft -= DT;
    state.skillCooldowns.overload = Math.max(0, state.skillCooldowns.overload - DT);
    state.skillCooldowns.arcStrike = Math.max(0, state.skillCooldowns.arcStrike - DT);
    if ((state.overloadLeft ?? 0) > 0) state.overloadLeft = Math.max(0, (state.overloadLeft ?? 0) - DT);
    if (state.phase === 'combat') {
      if ((state.resonanceLeft ?? 0) > 0) state.resonanceLeft = Math.max(0, (state.resonanceLeft ?? 0) - DT);
      if ((state.resonanceSlowLeft ?? 0) > 0) state.resonanceSlowLeft = Math.max(0, (state.resonanceSlowLeft ?? 0) - DT);
    }
    state.deepPressure = enemies.filter((e) => !e.dead && !e.leaked && e.pathProgress >= 0.65).length;
    state.isDeepPressure = (state.deepPressure as number) >= 5;

    if (state.phase === 'prep') {
      if (state.wave > 1) {
        state.prepSecondsLeft -= DT;
        if (state.prepSecondsLeft <= 0) startWave(false, events);
      }
      stepTowers(events); // 布防期塔不攻击（无敌人），但信标脉冲等照常
      state.enemiesRemaining = 0;
      return events;
    }
    // combat
    if (spawnQueue.length > 0) {
      spawnLeft -= DT;
      if (spawnLeft <= 0) {
        const next = spawnQueue.shift()!;
        spawn(next.kind, next.elite, events);
        spawnLeft = spawnInterval;
      }
    }
    stepEnemies(events);
    if (state.phase !== 'combat') { sweepDead(events); return events; }
    stepTowers(events);
    stepProjectiles(events);
    sweepDead(events);
    state.enemiesRemaining = spawnQueue.length + enemies.length;
    if (spawnQueue.length === 0 && enemies.length === 0 && state.phase === 'combat') {
      waveCleared(events);
    }
    return events;
  }

  return { state, dispatch, step };
}

export { COLS, ROWS };
export type { SpecId };
