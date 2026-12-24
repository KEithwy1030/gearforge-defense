// Gearforge Defense 模拟层契约类型（DESIGN.md 第 9 节）。
// sim 是纯逻辑：不碰 Phaser/DOM/localStorage，不用 Math.random/Date.now。
// 场景层只读 SimState 快照 + 消费 SimEvent 队列做表现，写入口只有 PlayerAction。

export type Seed = number; // uint32
export type TowerKind = 'rivet' | 'mortar' | 'cryo' | 'tesla' | 'sniper' | 'furnace' | 'beacon';
export type EnemyKind =
  | 'scrapper' | 'runner' | 'plated' | 'wasp' | 'splitter' | 'mender'
  | 'aegis' | 'bomber' | 'summoner' | 'juggernaut' | 'rustKing';
export type SpecId = 'A' | 'B';
export type TargetMode = 'first' | 'strong' | 'weak';
export type Phase = 'prep' | 'combat' | 'eventChoice' | 'reviveOffer' | 'won' | 'lost';
export type MapId = 'sCurve' | 'twinFoundry' | 'ringworks';
export type Difficulty = 'normal' | 'hard' | 'endless' | 'overdrive';
export type SkillId = 'overload' | 'arcStrike';
export type Affix = 'swift' | 'regen' | 'armored';

export interface RunConfig {
  mapId: MapId;
  difficulty: Difficulty;
  unlockedTowers: TowerKind[];
  /** 已解锁技能；省略 = 两个都可用（场景层按存档传，电弧打击是局外解锁）。 */
  unlockedSkills?: SkillId[];
  /** 兼容画面层口径：电弧打击是否已解锁（unlockedSkills 未传时生效）。 */
  arcStrikeUnlocked?: boolean;
  /** 跳过表现类事件（damage/towerFired/chain/splash），机器人批量验平衡用。 */
  quietEvents?: boolean;
  relicId: string | null;
  /** 首局（新存档第 1 局）：难度曲线/核心保底/专属补给。省略时按「普通难度+仅起始4塔+无电弧」自动判定。 */
  firstRun?: boolean;
  eventPool: string[]; // 本局可用事件卡 id
  balance: BalanceTable; // 全部数值表，数据不是代码
}

// ---------- 状态（场景层只读） ----------
export interface SimState {
  tick: number; // 已跑步数，时间 = tick/30
  phase: Phase;
  wave: number; // 1..20（无尽 >20）
  gold: number;
  coreHp: number;
  coreHpMax: number;
  prepSecondsLeft: number;
  /** 第 1 波布防不限时（点开波才开始），此时 prepSecondsLeft 不倒数、提前奖为 0。 */
  prepUnlimited: boolean;
  gates: { A: boolean; B: boolean; cooldownLeft: number };
  /** 被事件「捷径塌方」永久关闭的门（本局）。 */
  gatesDisabled: { A: boolean; B: boolean };
  skillCooldowns: { overload: number; arcStrike: number };
  /** 蒸汽过载剩余秒数（>0 时全场射速 ×2.5，2026-12-24 翻盘轮）。 */
  overloadLeft: number;
  /** 工坊共鸣剩余秒数（第一座专精/清16波触发，>0 时全塔伤害 ×1.8，只在敌人进入塔射程交战时计时）。 */
  resonanceLeft: number;
  /** 共鸣已触发但尚未开走（布防期/敌人未进射程时待命，不烧时长，r8）。 */
  resonancePending: boolean;
  /** 是否首局（首局难度曲线/保底生效中）。 */
  firstRun: boolean;
  /** 核心护甲层数（金币出口①：每层核心上限+4 并回复 4）。 */
  corePlating: number;
  /** 蒸汽过载强化分支（金币出口②，一次性二选一）：duration=持续+6秒 / rapid=冷却减半。 */
  overloadBranch: 'duration' | 'rapid' | null;
  /** 赏金下注（金币出口③）已押的波次（0=未押）：该波敌人 HP+18%、赏金×1.9。 */
  wagerWave: number;
  /** 全塔过载层数（HUD 一键金币 sink，每层全塔 +15%）。 */
  globalOvercharge: number;
  /** 补给空投剩余次数（每局 2 次，广告/分享完成才发）。 */
  airdropsLeft: number;
  towers: TowerState[];
  enemies: EnemyState[];
  projectiles: ProjectileState[];
  /** 种子决定的障碍格（齿轮柱/熔炉坑），不可建塔。 */
  obstacles: { col: number; row: number }[];
  pendingEventChoice: [string, string] | null;
  /** 本波剩余敌人（场上 + 待生成），HUD 显示用。 */
  enemiesRemaining: number;
  arcStrikeUnlocked: boolean;
  stats: RunStats;
}

export interface TowerState {
  id: number;
  kind: TowerKind;
  col: number;
  row: number;
  level: 1 | 2 | 3 | 4; // 4 = 已选专精
  spec: SpecId | null;
  targetMode: TargetMode;
  cooldownLeft: number;
  disabledLeft: number;
  invested: number; // 总投入（卖塔返还按此算）
  overcharge: number; // 过载层数（金币 sink，每层 +15%）
}

export interface EnemyState {
  id: number;
  kind: EnemyKind;
  x: number;
  y: number; // 格坐标浮点（格中心为整数坐标）
  hp: number;
  hpMax: number;
  shield: number;
  shieldMax: number;
  speed: number; // 当前有效速度（格/秒，含减速/词缀/阶段）
  flying: boolean;
  elite: boolean;
  affix: Affix | null;
  slowPct: number; // 0..1 当前减速比例
  slowLeft: number;
  stunLeft: number;
  pathProgress: number; // 沿路径进度 0..1（索敌 first 用）
  bounty: number; // 击杀基础赏金（不含捷径加成）
  gateBonus: number; // 击杀时额外捷径赏金（出生时门状态快照）
  leakDamage: number;
  bossPhase: 0 | 1 | 2 | 3; // 0 = 非 Boss
}

export interface ProjectileState {
  id: number;
  fromTowerId: number;
  x: number;
  y: number;
  targetEnemyId: number | null; // 迫击炮为 null（打落点）
  targetX: number;
  targetY: number;
  splashRadius: number; // 0 = 单体
  damage: number;
}

export interface RunStats {
  kills: number;
  leaks: number;
  leakDamageTotal: number;
  goldFromBounty: number;
  goldFromGateBonus: number;
  goldFromInterest: number;
  goldFromEarlyCall: number;
  goldFromFurnace: number;
  goldFromClearBonus: number;
  goldFromEvents: number;
  towersBuilt: number;
  towersSold: number;
  upgrades: number;
  specsChosen: number;
  maxSpecsSimultaneous: number;
  skillsUsed: number;
  skillsUsedByKind: { overload: number; arcStrike: number };
  gatesOpened: number;
  eventsChosen: string[];
  wavesCleared: number;
  highestWaveReached: number;
  juggernautKilled: boolean;
  bossKilled: boolean;
  /** Boss 被击杀时的 pathProgress（成就「第一个弯道前击杀」判定用），未杀为 null。 */
  bossKillPathProgress: number | null;
  bossPhaseReached: number;
  revived: boolean;
  damageDealt: number;
  /** 按塔种归因的伤害（构筑多样性验证：胜局单塔种输出占比中位）。 */
  damageByKind: Partial<Record<TowerKind | 'skill', number>>;
  /** 专精选择分布（每塔种 A/B 次数，专精取舍验证）。 */
  specPicks: Partial<Record<TowerKind, { A: number; B: number }>>;
  /** 每波造成的总伤害 / 战斗秒数（翻盘倍率验证与结算用）。 */
  damageByWave: Record<number, number>;
  combatSecondsByWave: Record<number, number>;
  /** 每波开始时全场理论单体 DPS（翻盘倍率验证用）。 */
  fieldDpsByWave: Record<number, number>;
  // ---- 结算/HUD 别名字段（与上面细项同源同步，场景层直接读） ----
  goldEarned: number;
  gateBonusTotal: number;
  interestTotal: number;
  earlyBonusTotal: number;
  coreDamageTaken: number;
  durationTicks: number;
  leakedKinds: Partial<Record<EnemyKind, number>>;
  /** Boss 被击杀时路径进度，未击杀为 1。 */
  bossKillProgress: number;
  /** 共鸣实际在交战中走掉的秒数（r8：敌人进塔射程才烧）/ 布防期烧秒（须为 0）。 */
  resonanceCombatSeconds: number;
  resonancePrepBurnSeconds: number;
  /** r8：共鸣交战秒 / 未接敌空烧秒（须为 0）/ 触发次数（含清16波二次触发）。 */
  resonanceEngagedSeconds: number;
  resonanceIdleBurnSeconds: number;
  resonanceTriggers: number;
  /** r8：清18波核心修复累计。 */
  coreRepairTotal: number;
  /** 新金币出口使用统计（第五轮：选择分布/后期剩余金币验收）。 */
  corePlatingBought: number;
  overloadBranchPicks: { duration: number; rapid: number };
  wagersPlaced: number;
  sinkGoldSpent: { plating: number; branch: number; wager: number; globalOvercharge: number };
  /** 首局专属补给累计金币。 */
  firstRunSupplyGold: number;
}

// ---------- 玩家动作（场景层 -> sim，唯一写入口） ----------
export type PlayerAction =
  | { type: 'build'; kind: TowerKind; col: number; row: number }
  | { type: 'upgrade'; towerId: number }
  | { type: 'chooseSpec'; towerId: number; spec: SpecId }
  | { type: 'sell'; towerId: number }
  | { type: 'setTargetMode'; towerId: number; mode: TargetMode }
  | { type: 'callWaveEarly' }
  | { type: 'toggleGate'; gate: 'A' | 'B' }
  | { type: 'useOverload' }
  | { type: 'useArcStrike'; x: number; y: number }
  | { type: 'chooseEvent'; eventId: string }
  | { type: 'acceptRevive' }
  | { type: 'declineRevive' }
  /** 补给空投发奖（DESIGN 10.2：每局 1 次 +150 金币，广告/分享成功后场景层派发）。 */
  | { type: 'grantAirdrop' }
  /** 塔过载：可重复购买的金币出口，每层 +20% 伤害/产出/光环。 */
  | { type: 'overcharge'; towerId: number }
  /** 全塔过载：HUD 常驻一键 sink，每层全塔 +15%，造价递增无上限。 */
  | { type: 'overchargeAll' }
  /** 核心护甲：每层核心上限+4 并回复 4，造价递增，上限 6 层（真决策：保命 vs 火力）。 */
  | { type: 'buyCorePlating' }
  /** 蒸汽过载强化分支：一次性二选一（持续 vs 冷却），选定不可改。 */
  | { type: 'chooseOverloadBranch'; branch: 'duration' | 'rapid' }
  /** 赏金下注：布防期押注下一波，敌人 HP+18%、赏金×1.9，每波至多一次。 */
  | { type: 'placeWager' };

// ---------- 事件（sim -> 场景层，表现与埋点共用一份） ----------
export type SimEvent =
  | { type: 'waveStarted'; wave: number; earlyCallBonus: number; interestPaid: number }
  | { type: 'waveCleared'; wave: number; clearBonus: number; furnacePaid: number }
  | { type: 'enemySpawned'; enemyId: number; kind: EnemyKind; elite: boolean }
  | { type: 'enemyKilled'; enemyId: number; kind: EnemyKind; x: number; y: number; bounty: number; gateBonus: number; elite: boolean }
  | { type: 'enemyLeaked'; enemyId: number; kind: EnemyKind; coreDamage: number; coreHpLeft: number }
  | { type: 'towerBuilt' | 'towerUpgraded' | 'towerSold'; towerId: number; kind: TowerKind; goldAfter: number }
  | { type: 'specChosen'; towerId: number; kind: TowerKind; spec: SpecId }
  | { type: 'gateToggled'; gate: 'A' | 'B'; open: boolean; cause?: 'player' | 'collapse' }
  | { type: 'skillUsed'; skill: SkillId; x?: number; y?: number }
  | { type: 'eventOffered'; options: [string, string] }
  | { type: 'eventChosen'; eventId: string }
  | { type: 'bossPhase'; phase: 1 | 2 | 3 }
  | { type: 'reviveOffered' }
  | { type: 'revived'; coreHp: number }
  | { type: 'runWon'; stats: RunStats }
  | { type: 'runLost'; wave: number; stats: RunStats }
  | { type: 'actionRejected'; action: PlayerAction['type']; reason: string }
  // 以下为表现层扩展事件（契约之外的补充，场景层可忽略）：
  | { type: 'towerFired'; towerId: number; kind: TowerKind; x: number; y: number; targetX: number; targetY: number; targetEnemyIds: number[] }
  | { type: 'damage'; enemyId: number; x: number; y: number; amount: number; crit?: boolean }
  | { type: 'chain'; points: { x: number; y: number }[] }
  | { type: 'splash'; x: number; y: number; radius: number; kind: TowerKind }
  | { type: 'airdropGranted'; gold: number }
  | { type: 'towerOvercharged'; towerId: number; stacks: number }
  | { type: 'globalOvercharged'; stacks: number }
  | { type: 'resonance'; towerId: number; kind: TowerKind }
  | { type: 'corePlatingBought'; stacks: number; coreHp: number; coreHpMax: number }
  | { type: 'overloadBranchChosen'; branch: 'duration' | 'rapid' }
  | { type: 'wagerPlaced'; wave: number; cost: number }
  | { type: 'firstRunSupply'; wave: number; gold: number }
  | { type: 'enemyStunned'; enemyId: number; seconds: number }
  | { type: 'towerDisabled'; towerId: number; seconds: number };

export interface Sim {
  readonly state: Readonly<SimState>;
  dispatch(action: PlayerAction): SimEvent[]; // 非法动作返回 actionRejected，不抛异常
  step(): SimEvent[]; // 推进 1/30 秒
}

// ---------- 数值表（BalanceTable：DESIGN.md 第 2/4/6 节表格的数据化） ----------
export interface TowerLevelStats {
  cost: number;
  damage: number; // 每发伤害（不攻击的塔为 0）
  fireRate: number; // 发/秒
  range: number; // 格
  splashRadius?: number;
  slowPct?: number; // 0..1
  slowSeconds?: number;
  chainCount?: number; // 电弧连锁跳数（含首目标）
  chainDecay?: number; // 每跳伤害倍率
  auraRadius?: number;
  auraFireRatePct?: number; // 0.35 = +35%
  auraDamagePct?: number;
  auraRangePct?: number;
  payout?: number; // 熔炉每波产出
}

export interface TowerBalance {
  levels: [TowerLevelStats, TowerLevelStats, TowerLevelStats];
  specA: TowerLevelStats;
  specB: TowerLevelStats;
}

export interface EnemyBalance {
  hp: number;
  speed: number; // 格/秒
  bounty: number;
  leakDamage: number;
  armor?: number; // 每发固定减伤
  flying?: boolean;
  shield?: number;
}

export interface WaveGroup {
  kind: EnemyKind;
  count: number;
  /** 本组中精英数量（从组内第一个起算；DESIGN 波次表写死的精英，如第 16 波）。 */
  eliteCount?: number;
}

export interface WaveBalance {
  groups: WaveGroup[];
  interval: number; // 生成间隔秒
}

export interface BalanceTable {
  startGold: number;
  coreHp: number;
  prepSeconds: number;
  earlyCallGoldPerSec: number;
  earlyCallCap: number;
  interestRate: number;
  interestCap: number;
  gateCloseCost: number;
  gateCooldownSeconds: number;
  gateBountyBonusPerGate: number; // 第一扇门赏金加成（第二扇递减，见 balance）
  gateBountyBonusSecondGate: number; // 第二扇门追加加成（递减）
  gateOpenCost: { A: number; B: number }; // 每扇门首次开门费（关门/重开免费）
  sellRate: number;
  furnaceSellRate: number;
  furnaceCap: number;
  obstacleCount: number;
  hpBase: number; // hpMult(w) = hpBase^(w-1)，调参旋钮①
  bountyRatePerWave: number; // bountyMult(w) = 1 + rate*(w-1)
  speedRatePerWave: number;
  speedCap: number;
  clearBonusBase: number;
  clearBonusPerWave: number;
  eliteHpMult: number;
  eliteBountyMult: number;
  reviveCoreHp: number;
  reviveGold: number;
  skills: {
    overload: { cooldown: number; duration: number; fireRateMult: number };
    arcStrike: { cooldown: number; radius: number; baseDamage: number; damagePerWave: number; stunSeconds: number };
    killCooldownReduction: number;
  };
  difficulty: Record<Difficulty, { hpMult: number; bountyMult: number; eliteFromWave: number | null }>;
  towers: Record<TowerKind, TowerBalance>;
  enemies: Record<EnemyKind, EnemyBalance>;
  waves: WaveBalance[]; // 20 波写死
}
