// 画面层消费的 sim 契约（DESIGN.md 第 9 节原文类型）+ 展示数据（塔/敌人/事件/解锁文案）。
// sim 由并行开发者实现；接口对不上时只改 adapter.ts，本文件与场景/HUD 不动。
import { getLanguage } from '../i18n';
import { EVOLUTION_CAP, EVOLUTION_COST } from '../sim/balance';
import { ACHIEVEMENT_GATE_BONUS_GOLD, ACHIEVEMENT_INTEREST_GOLD } from '../sim/unlocks';

export { EVOLUTION_CAP, EVOLUTION_COST, ACHIEVEMENT_GATE_BONUS_GOLD, ACHIEVEMENT_INTEREST_GOLD };

export type Seed = number;
export type TowerKind = 'rivet' | 'mortar' | 'cryo' | 'tesla' | 'sniper' | 'furnace' | 'beacon';
export type EnemyKind =
  | 'scrapper' | 'runner' | 'plated' | 'wasp' | 'splitter' | 'mender'
  | 'aegis' | 'bomber' | 'summoner' | 'juggernaut' | 'rustKing';
export type SpecId = 'A' | 'B';
export type TargetMode = 'first' | 'strong' | 'weak';
export type Phase = 'prep' | 'combat' | 'eventChoice' | 'reviveOffer' | 'won' | 'lost';

export interface BalanceTable { [key: string]: unknown }

export interface RunConfig {
  mapId: 'sCurve' | 'twinFoundry' | 'ringworks';
  difficulty: 'normal' | 'hard' | 'endless' | 'overdrive';
  unlockedTowers: TowerKind[];
  relicId: string | null;
  /** 第二遗物槽（商店解锁后装备）：与 relicId 同时生效。 */
  relicId2?: string | null;
  /** 双槽合并口径，sim 取去重后至多 2 件。 */
  relicIds?: string[];
  eventPool: string[];
  balance: BalanceTable;
  /** 画面层扩展：引雷诀是否已解锁（契约未含，mock 消费，真 sim 可忽略） */
  arcStrikeUnlocked?: boolean;
  /** 挑战词缀（局外解锁、标题屏可选）：affixSwift/affixElite，可多选叠加 */
  challengeAffixes?: string[];
}

export interface RunStats {
  kills: number;
  leaks: number;
  goldEarned: number;
  gateBonusTotal: number;
  interestTotal: number;
  earlyBonusTotal: number;
  towersBuilt: number;
  specsChosen: number;
  skillsUsed: number;
  coreDamageTaken: number;
  durationTicks: number;
  leakedKinds: Partial<Record<EnemyKind, number>>;
  bossKillProgress: number; // Boss 被击杀时路径进度 0..1，未击杀为 1
  evolutionsBought?: number;
  evolutionGoldSpent?: number;
  /** 绝境反杀次数（A 路 sim 可能新增，表现层可选链防御式读取，缺省本地跟踪）。 */
  desperateComebacks?: number;
  desperateCounterKills?: number;
  comebackClears?: number;
}

export interface TowerState {
  id: number; kind: TowerKind; col: number; row: number;
  level: 1 | 2 | 3 | 4 | 5; spec: SpecId | null; targetMode: TargetMode;
  cooldownLeft: number; disabledLeft: number; invested: number; overcharge?: number;
  evolved?: boolean; // L5 专精升格
}
export interface EnemyState {
  id: number; kind: EnemyKind; x: number; y: number;
  hp: number; hpMax: number; shield: number;
  speed: number; flying: boolean; elite: boolean;
  affix: 'swift' | 'regen' | 'armored' | null;
  slowPct: number; slowLeft: number; stunLeft: number;
  pathProgress: number;
  bounty: number; leakDamage: number;
}
export interface ProjectileState {
  id: number; fromTowerId: number; x: number; y: number;
  targetEnemyId: number | null;
  targetX: number; targetY: number; splashRadius: number; damage: number;
  /** 画面层扩展：弹道外观种类（mock 提供；真 sim 缺省时按 fromTowerId 反查塔种） */
  kind?: TowerKind;
}
export interface SimState {
  tick: number;
  phase: Phase;
  wave: number;
  gold: number; coreHp: number; coreHpMax: number;
  prepSecondsLeft: number;
  gates: { A: boolean; B: boolean; cooldownLeft: number };
  skillCooldowns: { overload: number; arcStrike: number };
  towers: TowerState[]; enemies: EnemyState[]; projectiles: ProjectileState[];
  pendingEventChoice: [string, string] | null;
  stats: RunStats;
  /** 画面层扩展（mock 提供，真 sim 缺省时 HUD 降级显示） */
  enemiesRemaining?: number;
  obstacles?: { col: number; row: number }[];
  gatesDisabled?: { A: boolean; B: boolean };
  prepUnlimited?: boolean;
  overloadLeft?: number;
  overloadFireRateMult?: number;
  overloadDesperate?: boolean;
  resonanceLeft?: number;
  /** 共鸣牌（上限2，首专精/清10/清16发牌，useResonance 手动激活） */
  resonanceCharges?: number;
  resonanceChargeMax?: number;
  resonanceSlowLeft?: number;
  resonancePending?: boolean;
  /** 深压指标：路径进度≥65%的存活敌人数（≥5 为深压） */
  deepPressure?: boolean | number;
  isDeepPressure?: boolean;
  leakCapThisWave?: number;
  leakDamageThisWave?: number;
  dynamicHpMult?: number;
  dynamicBountyMult?: number;
  globalOvercharge?: number;
  /** 本局实际生效遗物（双槽）/ 已升格数与上限 / 工坊出口状态 */
  relicIds?: string[];
  evolutionsUsed?: number;
  evolutionCap?: number;
  corePlating?: number;
  overloadBranch?: 'duration' | 'rapid' | null;
  wagerWave?: number;
  airdropsLeft?: number;
  arcStrikeUnlocked?: boolean;
  /** 绝境状态（A 路 sim 可能新增）：true/对象均按绝境演出，缺省按深压+机关枢血推导。 */
  desperateState?: boolean | { active?: boolean; level?: number };
  inDesperation?: boolean;
  ultimateReady?: boolean;
  /** 工坊终极项目「机关枢·机关全开」已买（1200 金：全塔穿甲+伤害/产出×1.2） */
  heartgearOverclock?: boolean;
  /** 本局生效的挑战词缀 id 列表 */
  challengeAffixes?: string[];
}

export type PlayerAction =
  | { type: 'build'; kind: TowerKind; col: number; row: number }
  | { type: 'upgrade'; towerId: number }
  | { type: 'chooseSpec'; towerId: number; spec: SpecId }
  /** 专精升格 L5：4 级专精塔花 350–500 金升格，每局最多 2 座。 */
  | { type: 'evolve'; towerId: number }
  | { type: 'sell'; towerId: number }
  | { type: 'setTargetMode'; towerId: number; mode: TargetMode }
  | { type: 'callWaveEarly' }
  | { type: 'toggleGate'; gate: 'A' | 'B' }
  | { type: 'useOverload' }
  /** 激活一张共鸣牌：全塔伤害 ×1.8 持续 12 秒 + 全场减速 35% 2.5 秒（战斗中手动放牌）。 */
  | { type: 'useResonance' }
  | { type: 'useArcStrike'; x: number; y: number }
  | { type: 'chooseEvent'; eventId: string }
  | { type: 'acceptRevive' } | { type: 'declineRevive' }
  /** 画面层扩展：天降补给发奖（DESIGN 10.2，契约 PlayerAction 未含此动作） */
  | { type: 'grantAirdrop' }
  | { type: 'overcharge'; towerId: number }
  | { type: 'overchargeAll' }
  /** 工坊出口：机关枢护甲（上限+4/回复+2，上限 8 层）/ 催发分支二选一 / 赏金下注。 */
  | { type: 'buyCorePlating' }
  | { type: 'chooseOverloadBranch'; branch: 'duration' | 'rapid' }
  | { type: 'placeWager' }
  /** 工坊终极项目：1200 金一次性，全塔穿甲+伤害/熔炉产出×1.2 */
  | { type: 'buyHeartgearOverclock' };

export type SimEvent =
  | { type: 'waveStarted'; wave: number; earlyCallBonus: number; interestPaid: number }
  | { type: 'waveCleared'; wave: number; clearBonus: number; furnacePaid: number }
  | { type: 'enemySpawned'; enemyId: number; kind: EnemyKind; elite: boolean }
  | { type: 'enemyKilled'; enemyId: number; kind: EnemyKind; x: number; y: number; bounty: number; gateBonus: number; elite?: boolean }
  | { type: 'enemyLeaked'; enemyId: number; kind: EnemyKind; coreDamage: number; coreHpLeft: number; rawCoreDamage?: number; capped?: boolean }
  | { type: 'towerBuilt' | 'towerUpgraded' | 'towerSold'; towerId: number; kind: TowerKind; goldAfter: number }
  | { type: 'specChosen'; towerId: number; kind: TowerKind; spec: SpecId }
  | { type: 'towerEvolved'; towerId: number; kind: TowerKind; spec: SpecId; cost: number; goldAfter: number }
  | { type: 'gateToggled'; gate: 'A' | 'B'; open: boolean; cause?: 'player' | 'collapse' }
  | { type: 'skillUsed'; skill: 'overload' | 'arcStrike'; x?: number; y?: number }
  | { type: 'eventOffered'; options: [string, string] }
  | { type: 'eventChosen'; eventId: string }
  | { type: 'bossPhase'; phase: 1 | 2 | 3 }
  | { type: 'reviveOffered' } | { type: 'revived'; coreHp: number }
  | { type: 'runWon'; stats: RunStats } | { type: 'runLost'; wave: number; stats: RunStats }
  | { type: 'actionRejected'; action: PlayerAction['type']; reason: string }
  // ---- 画面层扩展事件（mock 提供；真 sim 不发时场景层用状态差分推断） ----
  | { type: 'towerFired'; towerId: number; kind: TowerKind; x: number; y: number; targetX: number; targetY: number }
  | { type: 'damage'; enemyId: number; x: number; y: number; amount: number; crit?: boolean }
  | { type: 'chain'; points: { x: number; y: number }[] }
  | { type: 'splash'; x: number; y: number; radius: number; kind: TowerKind }
  | { type: 'airdropGranted'; gold: number }
  | { type: 'towerOvercharged'; towerId: number; stacks: number }
  | { type: 'globalOvercharged'; stacks: number }
  | { type: 'resonance'; towerId: number; kind: TowerKind }
  | { type: 'resonanceCharged'; charges: number; source: 'firstSpec' | 'wave10' | 'wave16' }
  | { type: 'resonanceActivated'; chargesLeft: number; deepPressure: number }
  | { type: 'overloadDesperate'; deepPressure: number; coreHp: number }
  | { type: 'corePlatingBought'; stacks: number; coreHp: number; coreHpMax: number }
  | { type: 'overloadBranchChosen'; branch: 'duration' | 'rapid' }
  | { type: 'wagerPlaced'; wave: number; cost: number }
  // 绝境/终极（A 路 sim 可能新增，表现层防御式消费）
  | { type: 'desperateActivated'; wave?: number }
  | { type: 'desperateComeback'; wave: number; count?: number }
  | { type: 'ultimateActivated'; wave?: number }
  | { type: 'heartgearOverclocked'; cost: number; goldAfter: number };

export interface Sim {
  readonly state: Readonly<SimState>;
  dispatch(action: PlayerAction): SimEvent[];
  step(): SimEvent[];
}

// ---------------- 地图几何（DESIGN 第 1 节） ----------------
export const COLS = 14;
export const ROWS = 9;
export const PATH_WAYPOINTS: [number, number][] = [[-1, 1], [10, 1], [10, 4], [3, 4], [3, 7], [13, 7]];
export const CORE_CELL: [number, number] = [13, 7];
export const GATE_CELLS: Record<'A' | 'B', [number, number][]> = {
  A: [[6, 2], [6, 3]],
  B: [[7, 5], [7, 6]],
};
export const OBSTACLES: [number, number][] = [
  [0, 0], [5, 0], [12, 0], [1, 3], [12, 3], [0, 5], [1, 8], [6, 8], [12, 8], [13, 2],
];
export const RECOMMENDED_SPOTS: [number, number][] = [[9, 3], [9, 2]]; // 2026-12-24 翻盘轮：弯道双走廊，霹雳炮+连弩推荐首建位

export function pathCellSet(): Set<string> {
  const s = new Set<string>();
  const seg = (x0: number, y0: number, x1: number, y1: number) => {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0);
    let x = x0, y = y0;
    s.add(`${x},${y}`);
    while (x !== x1 || y !== y1) { x += dx; y += dy; s.add(`${x},${y}`); }
  };
  for (let i = 0; i < PATH_WAYPOINTS.length - 1; i++) {
    const [x0, y0] = PATH_WAYPOINTS[i], [x1, y1] = PATH_WAYPOINTS[i + 1];
    seg(Math.max(0, x0), y0, x1, y1);
  }
  return s;
}
export const PATH_CELLS = pathCellSet();
export const isPathCell = (c: number, r: number) => PATH_CELLS.has(`${c},${r}`);
export const isGateCell = (c: number, r: number): 'A' | 'B' | null =>
  GATE_CELLS.A.some(([x, y]) => x === c && y === r) ? 'A'
    : GATE_CELLS.B.some(([x, y]) => x === c && y === r) ? 'B' : null;
export const isObstacle = (c: number, r: number) => OBSTACLES.some(([x, y]) => x === c && y === r);
export const isBuildable = (c: number, r: number) =>
  c >= 0 && c < COLS && r >= 0 && r < ROWS && !isPathCell(c, r) && !isGateCell(c, r) && !isObstacle(c, r);

// ---------------- 展示数据（数值与 DESIGN 第 2/4 节一致） ----------------
export interface TowerDisplay {
  kind: TowerKind; asset: string; costs: [number, number, number, number, number]; // 建/2/3/专A/专B
  range: [number, number, number, number];
  name: { en: string; zh: string }; desc: { en: string; zh: string };
  specA: { en: string; zh: string }; specB: { en: string; zh: string };
  specADesc: { en: string; zh: string }; specBDesc: { en: string; zh: string };
  unlockRun: number; // 0=起始可用，否则完成第 N 局解锁
}
export const TOWERS: TowerDisplay[] = [
  { kind: 'rivet', asset: 'tower-cannon', costs: [50, 27, 56, 120, 120], range: [2.6, 2.7, 2.8, 2.8], unlockRun: 0,
    name: { en: 'Repeating Crossbow', zh: '连弩塔' }, desc: { en: 'Cheap fast shots. +40% vs flyers.', zh: '便宜快射，对飞行单位 +40%。' },
    specA: { en: 'Twin Crossbows', zh: '双弩' }, specB: { en: 'Piercing Bolts', zh: '破甲矢' },
    specADesc: { en: 'Hits two targets — swarm clear.', zh: '同时打两个目标，清群。' },
    specBDesc: { en: 'Ignores armor, 20% crit ×3 — anti-armor.', zh: '无视护甲，20% 暴击×3，打重甲。' } },
  { kind: 'mortar', asset: 'tower-mortar', costs: [100, 48, 88, 160, 160], range: [3.4, 3.5, 3.6, 3.6], unlockRun: 0,
    name: { en: 'Mortar', zh: '霹雳炮' }, desc: { en: 'Splash damage. Cannot hit flyers.', zh: '溅射伤害，打不到飞行单位。' },
    specA: { en: 'Cluster Shells', zh: '子母弹' }, specB: { en: 'Concussion', zh: '震天雷' },
    specADesc: { en: 'Four sub-shells — swarm coverage.', zh: '四枚子弹散布，清群覆盖。' },
    specBDesc: { en: 'Hits stun for 1.0s — control when behind.', zh: '命中眩晕 1.0 秒，落后保命。' } },
  { kind: 'cryo', asset: 'tower-frost', costs: [60, 34, 64, 140, 140], range: [2.4, 2.5, 2.6, 2.6], unlockRun: 0,
    name: { en: 'Frost Talisman', zh: '冰符塔' }, desc: { en: 'Slows +10% damage taken.', zh: '减速并使敌人多受 10% 伤害。' },
    specA: { en: 'Deep Freeze', zh: '冰封千里' }, specB: { en: 'Frost Seal', zh: '霜印' },
    specADesc: { en: 'Every 3rd shot freezes — hold the line.', zh: '每第 3 发冻结，落后保命。' },
    specBDesc: { en: 'Slowed enemies take +35% damage.', zh: '被减速者受所有伤害 +35%，放大队友。' } },
  { kind: 'tesla', asset: 'tower-arc', costs: [100, 54, 104, 180, 180], range: [2.7, 2.8, 2.9, 2.9], unlockRun: 0,
    name: { en: 'Thunder Talisman', zh: '雷符塔' }, desc: { en: 'Lightning chains. +60% vs flyers (anti-air).', zh: '闪电连锁，对飞行单位 +60%（打飞禽）。' },
    specA: { en: 'Heavenly Thunder', zh: '天雷引' }, specB: { en: 'Thunder Seal Burst', zh: '雷印爆裂' },
    specADesc: { en: 'Chains up to 8 targets — anti-air swarm clear.', zh: '连锁多达 8 跳，打飞禽清群。' },
    specBDesc: { en: '5 thunder seals explode for 180.', zh: '叠 5 层雷印引爆 180，打堆叠精英。' } },
  { kind: 'sniper', asset: 'tower-sniper', costs: [110, 61, 120, 200, 200], range: [4.6, 4.9, 5.2, 5.2], unlockRun: 1,
    name: { en: 'Arbalest', zh: '神臂弩' }, desc: { en: 'Huge range. Every 4th shot crits ×2.5.', zh: '超远射程，每第 4 发暴击 ×2.5。' },
    specA: { en: 'Piercing Bolt', zh: '贯穿矢' }, specB: { en: 'Executioner', zh: '处决' },
    specADesc: { en: 'Pierces a whole line.', zh: '贯穿直线全部敌人。' },
    specBDesc: { en: 'Executes below 30% HP; +450 vs bosses.', zh: '处决 30% 以下敌人，对首领 额外 +450。' } },
  { kind: 'furnace', asset: 'tower-aura', costs: [80, 48, 88, 150, 150], range: [0, 0, 0, 0], unlockRun: 4,
    name: { en: 'Furnace', zh: '熔炉' }, desc: { en: 'Pays gold after every wave. Max 3.', zh: '每波结束产出金币，上限 3 座。' },
    specA: { en: 'Compound Furnace', zh: '复利熔炉' }, specB: { en: 'Slag Cannon', zh: '熔渣炮' },
    specADesc: { en: 'Interest 4%, cap 20.', zh: '利息 4%、上限 20。' },
    specBDesc: { en: 'Stops paying, becomes a splash cannon.', zh: '停发产出，改造成溅射炮。' } },
  { kind: 'beacon', asset: 'tower-aura', costs: [90, 54, 96, 160, 160], range: [2.2, 2.4, 2.6, 2.8], unlockRun: 5,
    name: { en: 'Beacon Tower', zh: '烽火台' }, desc: { en: 'Nearby towers fire faster.', zh: '范围内友方塔射速提升。' },
    specA: { en: 'War Drum', zh: '战鼓' }, specB: { en: 'Shock Drum', zh: '震鼓' },
    specADesc: { en: 'Also +15% range for allies.', zh: '友方额外 +15% 射程。' },
    specBDesc: { en: 'Drumbeats stun nearby enemies.', zh: '鼓声震眩周围敌人。' } },
];
export const towerDisplay = (k: TowerKind): TowerDisplay => TOWERS.find((t) => t.kind === k)!;

// ---------------- 专精升格 L5（后期大额消费，价格/上限与 sim balance 同源） ----------------
export interface EvolutionDisplay {
  name: { en: string; zh: string };
  /** 升格后规则变化（按专精 A/B 分开写，数字与 sim 实现一致） */
  ruleA: { en: string; zh: string };
  ruleB: { en: string; zh: string };
}
export const EVOLUTIONS: Record<TowerKind, EvolutionDisplay> = {
  rivet: { name: { en: 'Ascended Crossbow', zh: '升格连弩' },
    ruleA: { en: 'Hits 3 targets at once.', zh: '同时打 3 个目标。' },
    ruleB: { en: 'Crit ×3 every 4th shot, still pierces armor.', zh: '每第 4 发暴击×3，仍无视护甲。' } },
  mortar: { name: { en: 'Ascended Mortar', zh: '升格霹雳炮' },
    ruleA: { en: 'Five cluster sub-shells.', zh: '子母弹 4 枚变 5 枚。' },
    ruleB: { en: 'Concussion stun 1.0s → 1.35s.', zh: '震天雷眩晕 1.0 秒变 1.35 秒。' } },
  cryo: { name: { en: 'Ascended Frost', zh: '升格冰符' },
    ruleA: { en: 'Freezes every 2nd shot.', zh: '每第 2 发冻结（原第 3 发）。' },
    ruleB: { en: 'Frost Seal vulnerability +35% → +50%.', zh: '霜印易伤 +35% 变 +50%。' } },
  tesla: { name: { en: 'Ascended Talisman', zh: '升格雷符' },
    ruleA: { en: 'Chains up to 14 targets.', zh: '连锁 8 跳变 14 跳。' },
    ruleB: { en: 'Thunder seal explodes at 4 stacks for 240, wider.', zh: '雷印 4 层引爆 240，范围更大。' } },
  sniper: { name: { en: 'Ascended Arbalest', zh: '升格神臂弩' },
    ruleA: { en: 'Pierce decay 0.85 → 0.92, crit every 3rd shot.', zh: '穿透衰减 0.85 变 0.92，每第 3 发暴击。' },
    ruleB: { en: 'Executes below 40% HP; +700 vs bosses/elites.', zh: '处决线 30% 变 40%，对首领/精英额外 +700。' } },
  furnace: { name: { en: 'Ascended Furnace', zh: '升格熔炉' },
    ruleA: { en: 'Interest 6%, cap 30.', zh: '利息 4% 变 6%、上限 20 变 30。' },
    ruleB: { en: 'Slag shells also slow 30% for 1.5s.', zh: '熔渣弹附带减速 30%、持续 1.5 秒。' } },
  beacon: { name: { en: 'Ascended Beacon', zh: '升格烽火台' },
    ruleA: { en: 'Stronger, wider aura (+30% aura, +0.3 radius).', zh: '光环更强更广（光环 +30%、半径 +0.3）。' },
    ruleB: { en: 'Drumbeat every 5s, stun 1.2s, skills -3s.', zh: '震鼓 7 秒变 5 秒、眩晕 1.2 秒、技能冷却 -3 秒。' } },
};
export const evolutionDisplay = (k: TowerKind): EvolutionDisplay => EVOLUTIONS[k];
/** 升格通用收益文案（HUD 入口/攒钱目标共用）。 */
export const EVOLUTION_COMMON = {
  en: 'Power up (mortar ×1.2, others ×1.45), range +0.2, new rule. Max 2 per run.',
  zh: '威力提升（霹雳炮 ×1.2、其余 ×1.45）、射程 +0.2、规则变化。每局最多 2 座。',
};

export interface EnemyDisplay { asset: string; size: number; name: { en: string; zh: string }; desc: { en: string; zh: string } }
export const ENEMIES: Record<EnemyKind, EnemyDisplay> = {
  scrapper: { asset: 'enemy-scrap', size: 56, name: { en: 'Scrapper', zh: '铁甲傀儡' }, desc: { en: 'Basic ground puppet.', zh: '基础地面兵。' } },
  runner: { asset: 'enemy-wheel', size: 64, name: { en: 'Runner', zh: '疾行傀儡' }, desc: { en: 'Fast and fragile. Mortars miss it.', zh: '高速低血，霹雳炮打不中。' } },
  plated: { asset: 'enemy-tank', size: 88, name: { en: 'Plated Brute', zh: '重甲傀儡' }, desc: { en: 'Armor: -3 damage per hit (min 1). Elite armored: +6 more. Piercing ignores it.', zh: '护甲：每发固定减伤 3（最低 1 点）；精英重甲词缀再 +6。破甲矢无视护甲。' } },
  wasp: { asset: 'enemy-drone', size: 64, name: { en: 'Wasp Puppet', zh: '飞蜂傀儡' }, desc: { en: 'Flies straight at the core.', zh: '飞行直线冲向机关枢。' } },
  splitter: { asset: 'enemy-splitter', size: 72, name: { en: 'Splitter', zh: '分裂陶罐' }, desc: { en: 'Splits into 3 scrappers on death.', zh: '死亡分裂 3 只小傀儡。' } },
  mender: { asset: 'enemy-repair', size: 64, name: { en: 'Mender', zh: '修缮蛛傀' }, desc: { en: 'Heals nearby allies.', zh: '治疗周围友军。' } },
  aegis: { asset: 'enemy-shield', size: 76, name: { en: 'Aegis', zh: '护盾傀儡' }, desc: { en: 'Regenerating shield.', zh: '护盾可回复。' } },
  bomber: { asset: 'enemy-bomber', size: 60, name: { en: 'Bomber', zh: '爆裂桶' }, desc: { en: 'Explodes on death, disables towers.', zh: '死亡爆炸瘫痪周围塔。' } },
  summoner: { asset: 'enemy-repair', size: 84, name: { en: 'Summoner', zh: '召唤幡' }, desc: { en: 'Summons scrappers as it walks.', zh: '边走边召唤铁甲傀儡。' } },
  juggernaut: { asset: 'boss-golem', size: 150, name: { en: 'Juggernaut', zh: '机关巨兽' }, desc: { en: 'Mini-boss. Barely slows.', zh: '小首领，几乎不吃减速。' } },
  rustKing: { asset: 'boss-golem', size: 220, name: { en: 'Rust King', zh: '锈甲王' }, desc: { en: 'Three phases. End it.', zh: '三阶段。终结它。' } },
};

// ---------------- 事件卡（DESIGN 8.2） ----------------
export interface EventCard { id: string; unlockRun: number; name: { en: string; zh: string }; gain: { en: string; zh: string }; cost: { en: string; zh: string } }
export const EVENT_CARDS: EventCard[] = [
  { id: 'scrapAuction', unlockRun: 0, name: { en: 'Scrap Auction', zh: '残甲拍卖' }, gain: { en: '+150 gold now', zh: '立即 +150 金币' }, cost: { en: 'Next wave +15% HP', zh: '下一波敌人气血 +15%' } },
  { id: 'apprentice', unlockRun: 0, name: { en: 'Apprentice', zh: '学徒工' }, gain: { en: 'Random tower +1 level free', zh: '随机一座塔免费升 1 级' }, cost: { en: 'Core -3 HP', zh: '机关枢 -3 血' } },
  { id: 'overchargedGrid', unlockRun: 0, name: { en: 'Thunder Array', zh: '雷符阵' }, gain: { en: 'Skill cooldowns -30% this run', zh: '本局技能冷却 -30%' }, cost: { en: '2 random towers disabled 10s', zh: '随机 2 座塔瘫痪 10 秒' } },
  { id: 'rustInfighting', unlockRun: 0, name: { en: 'Rust Infighting', zh: '锈甲潮内讧' }, gain: { en: 'Next wave enemies hurt each other', zh: '下一波敌人互相攻击' }, cost: { en: 'Next wave bounty -50%', zh: '下一波赏金 -50%' } },
  { id: 'shortcutCollapse', unlockRun: 0, name: { en: 'Shortcut Collapse', zh: '捷径塌方' }, gain: { en: '+200 gold now', zh: '立即 +200 金币' }, cost: { en: 'One shortcut gate seals forever', zh: '一扇捷径门永久关闭' } },
  { id: 'heartgearResonance', unlockRun: 0, name: { en: 'Heartgear Resonance', zh: '机关枢共鸣' }, gain: { en: 'Core +3 HP', zh: '机关枢 +3 血' }, cost: { en: 'Next wave +6 Runners', zh: '下一波多刷 6 只疾行傀儡' } },
  { id: 'blackMarket', unlockRun: 6, name: { en: 'Black-Market Parts', zh: '黑市机件' }, gain: { en: 'Next specialization is free', zh: '下一座专精免费' }, cost: { en: 'Sell refund drops to 40%', zh: '卖塔返还率降到 40%' } },
  { id: 'doubleShift', unlockRun: 9, name: { en: 'Double Furnace', zh: '炉火双倍' }, gain: { en: 'Furnace output ×2', zh: '熔炉产出 ×2' }, cost: { en: 'Prep time drops to 8s', zh: '布防期缩短到 8 秒' } },
  { id: 'kingsGaze', unlockRun: 12, name: { en: "The King's Gaze", zh: '锈甲王的注视' }, gain: { en: 'Bounty +20% this run', zh: '本局赏金 +20%' }, cost: { en: 'Elites start next wave', zh: '精英从下一波开始出现' } },
];
export const eventCard = (id: string): EventCard =>
  EVENT_CARDS.find((c) => c.id === id) ?? EVENT_CARDS[0];

// ---------------- 遗物 / 成就 / 解锁链（DESIGN 第 7 节） ----------------
export interface Relic { id: string; unlockRun: number; name: { en: string; zh: string }; desc: { en: string; zh: string } }
export const RELICS: Relic[] = [
  { id: 'relicGold', unlockRun: 2, name: { en: 'Seed Capital', zh: '启动资金' }, desc: { en: 'Start with +80 gold.', zh: '起始 +80 金币。' } },
  { id: 'relicInterest', unlockRun: 6, name: { en: 'Deep Vault', zh: '深金库' }, desc: { en: 'Interest cap +15.', zh: '利息上限 +15。' } },
  { id: 'relicGate', unlockRun: 7, name: { en: 'Greedy Gears', zh: '贪心机件' }, desc: { en: 'Shortcut bounty +7.5% per gate.', zh: '每扇捷径门赏金 +7.5%。' } },
  { id: 'relicCooldown', unlockRun: 9, name: { en: 'Quick Hands', zh: '快手' }, desc: { en: 'Skill cooldowns -20%.', zh: '技能冷却 -20%。' } },
  { id: 'relicSell', unlockRun: 8, name: { en: 'Full Refund', zh: '全额回收' }, desc: { en: 'Sell refund 85%.', zh: '卖塔返还 85%。' } },
  { id: 'relicCore', unlockRun: 10, name: { en: 'Reinforced Heart', zh: '加固机关枢' }, desc: { en: 'Core +6 HP.', zh: '机关枢 +6 血。' } },
  { id: 'relicSpec', unlockRun: 14, name: { en: 'First Masterwork', zh: '首件杰作' }, desc: { en: 'First specialization free.', zh: '第一座专精免费。' } },
  { id: 'relicSlow', unlockRun: 15, name: { en: 'Deep Frost', zh: '深寒' }, desc: { en: 'Slow effects +10 points.', zh: '减速效果 +10 个百分点。' } },
  { id: 'relicDesperate', unlockRun: 11, name: { en: 'Heart of Desperation', zh: '绝境之心' }, desc: { en: 'Desperation bounty bonus doubled (+100%); a comeback also grants a Resonance card.', zh: '绝境赏金加成翻倍（+100%）；绝境反杀额外发 1 张共鸣牌。' } },
  { id: 'relicEvolution', unlockRun: 16, name: { en: 'Triple Ascension', zh: '三度升格' }, desc: { en: 'Ascension cap 2 → 3 towers per run.', zh: '专精升格上限 2 → 3 座。' } },
];

export interface Achievement { id: string; name: { en: string; zh: string }; desc: { en: string; zh: string } }
export const ACHIEVEMENTS: Achievement[] = [
  { id: 'achievement:flawless', name: { en: 'Flawless Forge', zh: '零漏通关' }, desc: { en: 'Win without leaking.', zh: '通关且零漏怪。' } },
  { id: 'achievement:gateGreed', name: { en: 'Gate Greed', zh: '开门贪满' }, desc: { en: `Earn ${ACHIEVEMENT_GATE_BONUS_GOLD} shortcut bounty in a run.`, zh: `单局捷径赏金 ${ACHIEVEMENT_GATE_BONUS_GOLD}。` } },
  { id: 'achievement:interest', name: { en: 'Compound Interest', zh: '利息大户' }, desc: { en: `Earn ${ACHIEVEMENT_INTEREST_GOLD} interest in a run.`, zh: `单局利息累计 ${ACHIEVEMENT_INTEREST_GOLD}。` } },
  { id: 'achievement:fiveSpecs', name: { en: 'Master Cluster', zh: '专精集群' }, desc: { en: 'Field 5 specialized towers.', zh: '5 座专精同场。' } },
  { id: 'achievement:bossEarlyKill', name: { en: 'King Slayer', zh: '弑王' }, desc: { en: 'Kill the Rust King before the first bend.', zh: '首领在第一个弯道前击杀。' } },
  { id: 'achievement:endless30', name: { en: 'Endless 30', zh: '无尽 30 波' }, desc: { en: 'Survive to wave 30 in Endless.', zh: '无尽撑到 30 波。' } },
  { id: 'achievement:desperateComeback', name: { en: 'Comeback Artist', zh: '绝境反杀' }, desc: { en: 'Trigger 4 desperation comebacks in one run.', zh: '单局绝境反杀 ≥4 次。' } },
  { id: 'achievement:firstEvolution', name: { en: 'First Ascension', zh: '首次升格' }, desc: { en: 'Ascend a specialized tower to Lv5.', zh: '完成 1 座专精升格（Lv5）。' } },
  { id: 'achievement:richEnd', name: { en: 'Rich Finish', zh: '富甲结算' }, desc: { en: 'Finish a run holding ≥320 gold.', zh: '结算剩余金币 ≥320。' } },
  { id: 'achievement:lastStand', name: { en: 'Last Stand', zh: '残血通关' }, desc: { en: 'Win with core HP ≤35% of max.', zh: '机关枢 ≤35% 上限时通关。' } },
];

/** 前 10 局保证解锁表（DESIGN 7.2），key=完成局数 */
export const RUN_UNLOCKS: Record<number, { ids: string[]; label: { en: string; zh: string } }> = {
  1: { ids: ['tower:sniper'], label: { en: 'Arbalest tower', zh: '神臂弩塔' } },
  2: { ids: ['mode:dailySeed', 'relic:relicGold'], label: { en: 'Daily Seed + Seed Capital relic', zh: '每日种子挑战 + 启动资金遗物' } },
  3: { ids: ['skill:arcStrike'], label: { en: 'Call Lightning skill', zh: '引雷诀技能' } },
  4: { ids: ['tower:furnace'], label: { en: 'Furnace tower', zh: '熔炉塔' } },
  5: { ids: ['tower:beacon'], label: { en: 'Beacon Tower tower', zh: '烽火台' } },
  6: { ids: ['event:blackMarket', 'relic:relicInterest'], label: { en: 'New event card + Deep Vault relic', zh: '新事件卡 + 深金库遗物' } },
  7: { ids: ['relic:relicGate'], label: { en: 'Greedy Gears relic', zh: '贪心机件遗物' } },
  8: { ids: ['relic:relicSell'], label: { en: 'Full Refund relic', zh: '全额回收遗物' } },
  9: { ids: ['event:doubleShift', 'relic:relicCooldown'], label: { en: 'New event card + Quick Hands relic', zh: '新事件卡 + 快手遗物' } },
  10: { ids: ['relic:relicCore'], label: { en: 'Reinforced Heart relic', zh: '加固机关枢遗物' } },
  12: { ids: ['event:kingsGaze'], label: { en: 'New event card', zh: '新事件卡' } },
  14: { ids: ['relic:relicSpec'], label: { en: 'First Masterwork relic', zh: '首件杰作遗物' } },
  15: { ids: ['relic:relicSlow'], label: { en: 'Deep Frost relic', zh: '深寒遗物' } },
  11: { ids: ['relic:relicDesperate'], label: { en: 'Heart of Desperation relic', zh: '绝境之心遗物' } },
  13: { ids: ['affix:affixSwift'], label: { en: 'Swift Rust affix', zh: '疾风锈甲潮词缀' } },
  16: { ids: ['relic:relicEvolution'], label: { en: 'Triple Ascension relic', zh: '三度升格遗物' } },
  18: { ids: ['affix:affixElite'], label: { en: 'Elite Rust affix', zh: '精英锈甲潮词缀' } },
};

export const STORY_ACTS = [
  { wave: 1, title: { en: 'Act I — The Rust Arrives', zh: '第一幕 · 锈甲潮初临' },
    body: { en: "Seven days after the forge went silent, the scrap stood up. It doesn't want the factory. It wants the Heartgear — proof the forge still lives.",
            zh: '工坊停产的第七天，残甲自己站了起来。它们要的不是作坊，是机关枢——工坊还活着的证明。' } },
  { wave: 8, title: { en: 'Act II — The Gears Are Learning', zh: '第二幕 · 傀儡在学' },
    body: { en: 'Now they bring shields, medics, and children. The Rust is learning how you fight. Good news: your towers just learned specialization.',
            zh: '它们开始带盾、带医、带孩子。锈甲潮在学你的打法。好消息是：你的塔也刚学会专精。' } },
  { wave: 15, title: { en: 'Act III — The Rust King', zh: '第三幕 · 锈甲王' },
    body: { en: 'Every puppet was a part that fell off the King. Tonight, give the parts back — by cannon fire.',
            zh: '所有残甲都是从它身上掉下来的机件。今晚把机件还给它——用炮火。' } },
];
export const WIN_LINE = {
  en: 'The Heartgear still turns. The forge opens tomorrow.',
  zh: '机关枢还在转。工坊明天开工。',
};

export const L = (o: { en: string; zh: string }): string => o[getLanguage()];
