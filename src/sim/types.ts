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
  /** 已开启绝技；省略 = 两个都可用（场景层按存档传，电弧打击是局外开启）。 */
  unlockedSkills?: SkillId[];
  /** 兼容画面层口径：电弧打击是否已开启（unlockedSkills 未传时生效）。 */
  arcStrikeUnlocked?: boolean;
  /** 跳过表现类事件（damage/towerFired/chain/splash），机器人批量验平衡用。 */
  quietEvents?: boolean;
  relicId: string | null;
  /** 第二遗物槽（局外铺子开启）：与 relicId 同时生效，重复/无效 id 忽略。 */
  relicId2?: string | null;
  /** 双槽合并口径：sim 取 relicIds ∪ {relicId, relicId2} 去重后至多 2 件生效。 */
  relicIds?: string[];
  /** 挑战铭纹（局外开启、开局可选）：affixSwift 疾风锈潮（移速+15%/赏金+30%）/
   * affixElite 精锐锈潮（6 波起精锐提前/赏金+35%）。可多选叠加，非法 id 忽略；
   * 能不能选（是否已开启）由场景/meta 层管，sim 只生效。 */
  challengeAffixes?: string[];
  /** 首局（新存档第 1 局）：难度曲线/核心保底/专属补给。省略时按「普通难度+仅起始4塔+无电弧」自动判定。 */
  firstRun?: boolean;
  eventPool: string[]; // 本局可用机缘牌 id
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
  /** 蒸汽过载剩余秒数（>0 时全场出手快慢 ×overloadFireRateMult）。 */
  overloadLeft: number;
  /** 当前过载出手快慢倍率（未激活 1 / 常态 2.5 / 绝境 3）。 */
  overloadFireRateMult: number;
  /** 当前过载是否为绝境过载（核心≤35% 或深压≥5 时激活：14秒×3）。 */
  overloadDesperate: boolean;
  /** 工坊共鸣剩余秒数（充能牌手动激活，>0 时全塔伤害 ×1.8，战斗中计时、布防期暂停）。 */
  resonanceLeft: number;
  /** 共鸣充能牌张数（上限 2；首专精/清10/清16各发1张，不自动触发）。 */
  resonanceCharges: number;
  resonanceChargeMax: number;
  /** 共鸣全场减速剩余秒数（激活后 2.5 秒全场 -35% 移速，含新生成敌人）。 */
  resonanceSlowLeft: number;
  /** 兼容旧字段：有充能牌待用或共鸣已激活但未接敌。 */
  resonancePending: boolean;
  /** 深压指标：路径进度 ≥65% 的存活敌人数量（≥5 为深压）。 */
  deepPressure: number;
  isDeepPressure: boolean;
  /** 本波漏怪掉血封顶与已用额度（Boss 攻城炮除外）。 */
  leakCapThisWave: number;
  leakDamageThisWave: number;
  /** 有界动态难度：本波（战斗中）/下一波（布防期）HP 与赏金修正，均在 [0.82,1.12]。 */
  dynamicHpMult: number;
  dynamicBountyMult: number;
  /** 是否首局（首局难度曲线/保底生效中）。 */
  firstRun: boolean;
  /** 本局实际生效的遗物（双槽去重后，HUD/场景核对显示用）。 */
  relicIds: string[];
  /** 已进化塔数（专精进化 L5，每局上限 evolutionCap，卖掉不退名额）。 */
  evolutionsUsed: number;
  evolutionCap: number;
  /** 核心护甲层数（金币出口①：每层核心上限+4、即时回复+3，上限 8 层）。 */
  corePlating: number;
  /** 蒸汽过载强化分支（金币出口②，一次性二选一）：duration=持续+6秒 / rapid=回气减半。 */
  overloadBranch: 'duration' | 'rapid' | null;
  /** 赏金押注（金币出口③）已押的波次（0=未押）：该波敌人 HP+18%、赏金×1.9。 */
  wagerWave: number;
  /** 全塔过载层数（HUD 一指金币 sink，每层全塔 +10% 利滚利，封顶 6 层）。 */
  globalOvercharge: number;
  /** 补给空投剩余次数（每局 2 次，告示/邀友完成才发）。 */
  airdropsLeft: number;
  // ---- 绝境反杀轮（可选字段：mock 构造字面量可不填，真 sim 永远填满） ----
  /** 是否处于绝境（深压≥5 或核心≤35%，战斗中）：击杀赏金+50%、充能加速。 */
  desperate?: boolean;
  /** desperate 的别名（表现层防御式读取口径，syncAliases 同步）。 */
  inDesperation?: boolean;
  /** 本段绝境已击杀数（反杀判定 ≥3 用，演出进度条可读）。 */
  desperateEpisodeKills?: number;
  /** 本段绝境已多赚的赏金（演出/结算展示）。 */
  desperateEpisodeBonusGold?: number;
  /** 工坊压箱绝活「心脏齿轮超频」是否已买（1200 金：全塔穿甲+伤害/产出×1.2）。 */
  heartgearOverclock?: boolean;
  /** 本局生效的挑战铭纹 id 列表（去重/过滤非法后）。 */
  challengeAffixes?: string[];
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
  level: 1 | 2 | 3 | 4 | 5; // 4 = 已选专精，5 = 专精进化（L5）
  spec: SpecId | null;
  targetMode: TargetMode;
  cooldownLeft: number;
  disabledLeft: number;
  invested: number; // 总投入（卖塔返还按此算）
  overcharge: number; // 过载层数（金币 sink，每层 +20% 利滚利，封顶 6 层）
  evolved?: boolean; // 是否已进化 L5（level===5 时为 true）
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
  speed: number; // 当前有效速度（格/秒，含减速/铭纹/阶段）
  flying: boolean;
  elite: boolean;
  affix: Affix | null;
  slowPct: number; // 0..1 当前减速比例
  slowLeft: number;
  stunLeft: number;
  pathProgress: number; // 沿路径进度 0..1（盯防 first 用）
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
  /** 逐波指标（翻盘结构轮）：每波生成/击杀/漏怪/封顶救回/深压峰值/动态难度/翻盘钮使用。 */
  waveMetrics: Record<number, WaveMetric>;
  /** 翻盘事件流水：共鸣激活/绝境过载/封顶救命/动态难度 relief 的发生波次与当时局面。 */
  comebackEvents: ComebackEvent[];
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
  // ---- 翻盘结构轮指标 ----
  resonanceChargesGranted: number; // 实际入账张数
  resonanceChargesWasted: number; // 满牌溢出张数
  resonanceUses: number; // 手动激活次数（= resonanceTriggers）
  killsDuringResonance: number;
  leaksDuringResonance: number;
  overloadDesperateUses: number;
  overloadCooldownChargedByKills: number; // 击杀充能实际减掉的秒数
  overloadCooldownChargedByLeaks: number; // 漏怪充能实际减掉的秒数
  leakCapSavedHp: number; // 单波封顶救回的核心血累计
  bossCannonDamage: number; // Boss 攻城炮伤害（不计封顶）
  deepPressurePeak: number;
  deepPressureSeconds: number; // 深压（≥5）持续秒数
  dynamicHpMultMin: number;
  dynamicHpMultMax: number;
  /** 新金币出口使用统计（第五轮：选择分布/后期剩余金币验收）。 */
  corePlatingBought: number;
  evolutionsBought: number; // 专精进化 L5 购买次数（≤2）
  evolutionGoldSpent: number;
  overloadBranchPicks: { duration: number; rapid: number };
  wagersPlaced: number;
  sinkGoldSpent: { plating: number; branch: number; wager: number; globalOvercharge: number; evolution: number; heartgear?: number };
  /** 首局专属补给累计金币。 */
  firstRunSupplyGold: number;
  // ---- 绝境反杀轮（可选字段：mock 构造字面量可不填，真 sim 永远填满） ----
  desperateEntries?: number; // 进入绝境段数
  desperateComebacks?: number; // 绝境反杀次数（清波/深压解除且本段击杀≥3）
  desperateKills?: number; // 绝境期击杀总数
  desperateBonusGold?: number; // 绝境赏金加成累计金币
  desperateSeconds?: number; // 绝境持续秒数（战斗时间）
  desperateHealTotal?: number; // 绝境反杀回血累计（上限3）
  heartgearBought?: boolean; // 是否买了心脏齿轮超频
  /** 结算数据（syncAliases 实时同步，结算界面直接读）：剩余金币/核心/分数/称号。 */
  endGold?: number; // 当前金币取整（结算时即剩余金币，1:1 转分数）
  coreHpEnd?: number;
  coreHpMaxEnd?: number;
  settlementScore?: number; // 见 balance SCORE_* 公式（含铭纹倍率）
  titleId?: string; // 结算称号 id（runTitle 判定，文案在表现层 i18n）
}

export interface WaveMetric {
  wave: number;
  plannedSpawns: number; // 波次表计划生成数（不含召唤/分裂子体）
  spawned: number; // 实际生成（含召唤/分裂）
  kills: number;
  leaks: number;
  leakDamage: number; // 实际扣核心（封顶后）
  leakCapSaved: number; // 本波封顶挡下的伤害
  bossCannonDamage: number;
  coreHpStart: number;
  coreHpEnd: number | null; // 清波/死亡时填
  goldStart: number;
  goldEnd: number | null;
  combatSeconds: number;
  damage: number;
  maxAlive: number;
  maxDeepPressure: number;
  resonanceUses: number;
  overloadUses: number;
  overloadDesperateUses: number;
  dynamicHpMult: number;
  dynamicBountyMult: number;
  cleared: boolean;
  desperateComebacks?: number; // 本波绝境反杀次数
}

export interface ComebackEvent {
  wave: number;
  tick: number;
  kind: 'resonance' | 'overloadDesperate' | 'leakCap' | 'ddaRelief' | 'desperateEnter' | 'desperateComeback';
  coreHp: number;
  deepPressure: number;
  enemiesAlive: number;
}

// ---------- 玩家动作（场景层 -> sim，唯一写入口） ----------
export type PlayerAction =
  | { type: 'build'; kind: TowerKind; col: number; row: number }
  | { type: 'upgrade'; towerId: number }
  | { type: 'chooseSpec'; towerId: number; spec: SpecId }
  /** 专精进化 L5：4 级专精塔花 350–500 金进化（每局最多 2 座，规则+外观变化）。 */
  | { type: 'evolve'; towerId: number }
  | { type: 'sell'; towerId: number }
  | { type: 'setTargetMode'; towerId: number; mode: TargetMode }
  | { type: 'callWaveEarly' }
  | { type: 'toggleGate'; gate: 'A' | 'B' }
  | { type: 'useOverload' }
  /** 激活一张共鸣充能牌：全塔伤害×1.8 持续12秒 + 全场减速35% 2.5秒（战斗中可用）。 */
  | { type: 'useResonance' }
  | { type: 'useArcStrike'; x: number; y: number }
  | { type: 'chooseEvent'; eventId: string }
  | { type: 'acceptRevive' }
  | { type: 'declineRevive' }
  /** 补给空投发奖（DESIGN 10.2：每局 1 次 +150 金币，告示/邀友成功后场景层派发）。 */
  | { type: 'grantAirdrop' }
  /** 塔过载：可重复购买的金币出口，每层 +20% 利滚利，封顶 6 层。 */
  | { type: 'overcharge'; towerId: number }
  /** 全塔过载：HUD 常驻一指 sink，每层全塔 +10% 利滚利，造价递增，封顶 8 层。 */
  | { type: 'overchargeAll' }
  /** 核心护甲：每层核心上限+4、即时回复+3，造价 190×1.45^层，上限 8 层（真决策：保命 vs 火力）。 */
  | { type: 'buyCorePlating' }
  /** 蒸汽过载强化分支：一次性二选一（持续 vs 回气），选定不可改。 */
  | { type: 'chooseOverloadBranch'; branch: 'duration' | 'rapid' }
  /** 赏金押注：布防期押注下一波，敌人 HP+18%、赏金×1.9，每波至多一次。 */
  | { type: 'placeWager' }
  /** 工坊压箱绝活「心脏齿轮超频」：1200 金一次性，全塔穿甲+伤害/熔炉产出×1.2。 */
  | { type: 'buyHeartgearOverclock' };

// ---------- 事件（sim -> 场景层，表现与埋点共用一份） ----------
export type SimEvent =
  | { type: 'waveStarted'; wave: number; earlyCallBonus: number; interestPaid: number }
  | { type: 'waveCleared'; wave: number; clearBonus: number; furnacePaid: number }
  | { type: 'enemySpawned'; enemyId: number; kind: EnemyKind; elite: boolean }
  | { type: 'enemyKilled'; enemyId: number; kind: EnemyKind; x: number; y: number; bounty: number; gateBonus: number; elite: boolean; desperateBonus?: number }
  | { type: 'enemyLeaked'; enemyId: number; kind: EnemyKind; coreDamage: number; coreHpLeft: number; rawCoreDamage?: number; capped?: boolean }
  | { type: 'towerBuilt' | 'towerUpgraded' | 'towerSold'; towerId: number; kind: TowerKind; goldAfter: number }
  | { type: 'specChosen'; towerId: number; kind: TowerKind; spec: SpecId }
  | { type: 'towerEvolved'; towerId: number; kind: TowerKind; spec: SpecId; cost: number; goldAfter: number }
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
  | { type: 'resonanceCharged'; charges: number; source: 'firstSpec' | 'wave10' | 'wave16' | 'desperate' }
  | { type: 'resonanceActivated'; chargesLeft: number; deepPressure: number }
  | { type: 'overloadDesperate'; deepPressure: number; coreHp: number }
  | { type: 'corePlatingBought'; stacks: number; coreHp: number; coreHpMax: number }
  | { type: 'overloadBranchChosen'; branch: 'duration' | 'rapid' }
  | { type: 'wagerPlaced'; wave: number; cost: number }
  | { type: 'firstRunSupply'; wave: number; gold: number }
  | { type: 'enemyStunned'; enemyId: number; seconds: number }
  | { type: 'towerDisabled'; towerId: number; seconds: number }
  // 绝境反杀轮：进入绝境（演出开场）/ 绝境反杀（演出高潮）/ 绝境静默结束（击杀不足不算反杀）
  | { type: 'desperateEntered'; wave: number; deepPressure: number; coreHp: number; coreHpMax: number }
  | { type: 'desperateComeback'; wave: number; kills: number; bonusGold: number; coreHp: number; cause: 'waveClear' | 'pressureCleared' }
  | { type: 'desperateEnded'; wave: number; kills: number }
  | { type: 'heartgearOverclocked'; cost: number; goldAfter: number }
  | { type: 'nearSave'; enemyId: number; x: number; y: number; gold: number; countThisWave: number };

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
  /** 本组中精锐数量（从组内第一个起算；DESIGN 波次表写死的精锐，如第 16 波）。 */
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
