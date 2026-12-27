// 数值表：DESIGN.md 第 1/2/3/4/6/8 节全部数字的数据化。
// 调参只改本文件并同步改 DESIGN.md 对应行注明日期（调参旋钮：hpBase / startGold）。
import type { BalanceTable, EnemyKind, MapId, TowerKind, WaveBalance } from './types';

export const DT = 1 / 30; // 固定步长（秒）
export const GRID_COLS = 14;
export const GRID_ROWS = 9;

export interface MapDef {
  /** 地面路线（航点，格坐标；首点在图外入口，末点为核心）。多入口地图有多条。 */
  routes: { x: number; y: number }[][];
  /** 捷径门：from/to 为路径格，corridor 为门廊格（不可建塔）。无门地图为空。 */
  gates: Partial<Record<'A' | 'B', { from: { x: number; y: number }; to: { x: number; y: number }; corridor: { x: number; y: number }[] }>>;
  core: { x: number; y: number };
  /** 黄金位：障碍不许占（DESIGN 1.1「不挡路径两侧的黄金位」）。 */
  goldenCells: { col: number; row: number }[];
}

const golden = (cells: [number, number][]) => cells.map(([col, row]) => ({ col, row }));

export const MAPS: Record<MapId, MapDef> = {
  // 曲水主图：入口 (-1,1) → (10,1) → (10,4) → (3,4) → (3,7) → (13,7) 核心
  sCurve: {
    routes: [[
      { x: -1, y: 1 }, { x: 10, y: 1 }, { x: 10, y: 4 },
      { x: 3, y: 4 }, { x: 3, y: 7 }, { x: 13, y: 7 },
    ]],
    gates: {
      A: { from: { x: 6, y: 1 }, to: { x: 6, y: 4 }, corridor: [{ x: 6, y: 2 }, { x: 6, y: 3 }] },
      B: { from: { x: 7, y: 4 }, to: { x: 7, y: 7 }, corridor: [{ x: 7, y: 5 }, { x: 7, y: 6 }] },
    },
    core: { x: 13, y: 7 },
    goldenCells: golden([
      [9, 2], [9, 3], [8, 2], [8, 3], [7, 2], [7, 3], [5, 2], [5, 3],
      [4, 3], [4, 5], [4, 6], [2, 5], [2, 6], [5, 5], [5, 6], [8, 5], [8, 6],
      [11, 2], [11, 3], [9, 5], [9, 6],
    ]),
  },
  // 双熔炉（开启地图）：双入口汇合到右下核心，无捷径门（赏金加成不适用）。
  twinFoundry: {
    routes: [
      [{ x: -1, y: 1 }, { x: 6, y: 1 }, { x: 6, y: 4 }, { x: 13, y: 4 }, { x: 13, y: 7 }],
      [{ x: -1, y: 7 }, { x: 6, y: 7 }, { x: 6, y: 4 }, { x: 13, y: 4 }, { x: 13, y: 7 }],
    ],
    gates: {},
    core: { x: 13, y: 7 },
    goldenCells: golden([[5, 2], [7, 2], [5, 6], [7, 6], [7, 3], [7, 5], [12, 5], [12, 6]]),
  },
  // 环形工坊（开启地图）：环路绕行，核心居中 (7,4)。
  ringworks: {
    routes: [[
      { x: -1, y: 4 }, { x: 2, y: 4 }, { x: 2, y: 1 }, { x: 11, y: 1 },
      { x: 11, y: 7 }, { x: 7, y: 7 }, { x: 7, y: 4 },
    ]],
    gates: {},
    core: { x: 7, y: 4 },
    goldenCells: golden([[3, 2], [10, 2], [10, 6], [6, 6], [8, 6], [6, 3], [8, 3]]),
  },
};

/** 路径格集合（不可建塔），由航点展开。 */
export function pathCells(mapId: MapId): Set<string> {
  const cells = new Set<string>();
  for (const route of MAPS[mapId].routes) {
    for (let i = 0; i < route.length - 1; i++) {
      const a = route[i];
      const b = route[i + 1];
      const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      for (let s = 0; s <= steps; s++) {
        const x = Math.round(a.x + ((b.x - a.x) * s) / steps);
        const y = Math.round(a.y + ((b.y - a.y) * s) / steps);
        if (x >= 0 && x < GRID_COLS && y >= 0 && y < GRID_ROWS) cells.add(`${x},${y}`);
      }
    }
  }
  return cells;
}

// ---------- 随机机缘牌堆（DESIGN 8.2：基础 6 + 开启 3） ----------
export interface EventCard {
  id: string;
  unlock: boolean; // true = 需局外开启进池
}
export const EVENT_CARDS: EventCard[] = [
  { id: 'scrapAuction', unlock: false },
  { id: 'apprentice', unlock: false },
  { id: 'overchargedGrid', unlock: false },
  { id: 'rustInfighting', unlock: false },
  { id: 'shortcutCollapse', unlock: false },
  { id: 'heartgearResonance', unlock: false },
  { id: 'blackMarket', unlock: true },
  { id: 'doubleShift', unlock: true },
  { id: 'kingsGaze', unlock: true },
];
export const BASE_EVENT_POOL = EVENT_CARDS.filter((c) => !c.unlock).map((c) => c.id);
/** 事件抽卡波次（布防期各抽一次二选一）。 */
export const EVENT_WAVES = [4, 9, 14];

// ---------- 遗物（DESIGN 7.1：开局三选一的被动，效果在 sim 内结算） ----------
export const RELICS: { id: string }[] = [
  { id: 'relicGold' }, // ① 起始 +80 金币
  { id: 'relicInterest' }, // ② 利钱上限 +15
  { id: 'relicGate' }, // ③ 捷径赏金 +7.5 个百分点/扇
  { id: 'relicCooldown' }, // ④ 绝技回气 -20%
  { id: 'relicSell' }, // ⑤ 卖塔返还 85%
  { id: 'relicCore' }, // ⑥ 核心 +6 血
  { id: 'relicSpec' }, // ⑦ 第一座专精免费
  { id: 'relicSlow' }, // ⑧ 减速效果 +10 个百分点
  { id: 'relicDesperate' }, // ⑨ 绝境之心：绝境赏金加成翻倍（+50%→+100%），绝境反杀额外发 1 张共鸣牌
  { id: 'relicEvolution' }, // ⑩ 三度进化：专精进化上限 2→3 座
];

/** 挑战铭纹（局外开启、开局可选，改规则换赏金/分数）：sim 按 RunConfig.challengeAffixes 生效，
 * 未开启能不能选由场景/meta 层管（与遗物同一口径）。效果可叠加（多选）。 */
export interface ChallengeAffixDef {
  id: string;
  speedMult: number; // 敌人移速倍率
  hpMult: number; // 敌人 HP 倍率
  bountyMult: number; // 击杀赏金倍率
  eliteFromWave: number | null; // 该波起每波至多 2 只非 Boss 升精锐
  scoreMult: number; // 结算分数倍率（乘法叠加）
}
export const CHALLENGE_AFFIXES: ChallengeAffixDef[] = [
  // 疾风锈潮：敌人移速 +15%，赏金 +30%
  { id: 'affixSwift', speedMult: 1.15, hpMult: 1, bountyMult: 1.3, eliteFromWave: null, scoreMult: 1.3 },
  // 精锐锈潮：第 6 波起每波至多 2 只精锐提前登场，赏金 +35%
  { id: 'affixElite', speedMult: 1, hpMult: 1, bountyMult: 1.35, eliteFromWave: 6, scoreMult: 1.35 },
];

const T = (
  cost: number, damage: number, fireRate: number, range: number,
  extra: Record<string, number> = {},
) => ({ cost, damage, fireRate, range, ...extra });

export const DEFAULT_BALANCE: BalanceTable = {
  startGold: 165, // r9: 160->165，前期第 3 座塔/首专精链不再卡钱包 // 调参旋钮②（180±20）
  coreHp: 20,
  prepSeconds: 12, // r16 布防15->12秒，砍波间死等（提前召唤赏金上限同步降）
  earlyCallGoldPerSec: 2,
  earlyCallCap: 30,
  interestRate: 0.02, // 2026-12-24 好玩轮：利钱再压，治后期金币溢出
  interestCap: 6, // r16 胜局剩余金304压回300内
  gateCloseCost: 0, // 关门免费，鼓励试开捷径
  gateCooldownSeconds: 5,
  gateBountyBonusPerGate: 0.06, // v6门赏金小回（新人开门不亏） // v4经济回调：首局胜率86%雪崩 // v2回调：14%赏金中位807雪崩 // 9-10波压迫轮：护卫本就走捷径分压，开门边际风险变小、赏金须真有理由 // r10 0.28->0.18 砍认真雪崩（次优基本不开门） // r9: 0.30->0.28 认真雪崩回收（次优基本不开门） // 2026-12-24 第四轮：双门+80%雪崩（赏金中位3025），改递减 第一扇+30%
  gateBountyBonusSecondGate: 0.03, // 压迫轮第二扇追加+8% // r10 0.14->0.09 // r9: 0.15->0.14 // 第二扇追加+15%（双开合计+45%）
  gateOpenCost: { A: 190, B: 280 }, // v9门费压雪崩 // v8门赏金中位486雪崩回调 // v7 乙门涨价压认真雪崩（新人只开A） // v5雪崩回调 // v3：赏金中位581仍雪崩，开门费回调 // 压迫轮降价：门是贪赏金换分压的真决策，不是奢侈品 // r9 开门涨价 // 首次开门费，治第1波双开白嫖；关门/重开免费
  sellRate: 0.7,
  furnaceSellRate: 0.5,
  furnaceCap: 3,
  obstacleCount: 10,
  hpBase: 1.305, // r16 微调守认真胜率带 // 绝境轮回收1.295->1.31（绝境赏金/充能抬胜率） // r9: 1.28->1.295，专精链降价的等比回收（难度挪后期）；首局曲线等比补偿
  bountyRatePerWave: 0.025, // r16 砍敌数后单怪赏金涨幅补偿，经济总量守恒不恢复敌数
  speedRatePerWave: 0.008,
  speedCap: 0.15,
  clearBonusBase: 15, // r16 清波赏上调补偿砍敌数
  clearBonusPerWave: 0.5, // r16 同上
  eliteHpMult: 3.2,
  eliteBountyMult: 2.5,
  reviveCoreHp: 8,
  reviveGold: 100,
  skills: {
    overload: { cooldown: 90, duration: 10, fireRateMult: 2.5 }, // 2026-12-24 翻盘轮：全塔超载10秒出手+150%，回气90s
    arcStrike: { cooldown: 30, radius: 1.6, baseDamage: 120, damagePerWave: 25, stunSeconds: 1 },
    killCooldownReduction: 0.15, // v7击杀充能加强，过载更常救命 // 翻盘结构轮：过载击杀充能 -0.1s/杀（漏怪 -2.5s 见 OVERLOAD_LEAK_CD_REDUCTION）
  },
  difficulty: {
    normal: { hpMult: 1, bountyMult: 1, eliteFromWave: null },
    hard: { hpMult: 1.35, bountyMult: 1.2, eliteFromWave: null },
    endless: { hpMult: 1, bountyMult: 1, eliteFromWave: null },
    overdrive: { hpMult: 1.8, bountyMult: 1.5, eliteFromWave: 10 },
  },
  towers: {
    rivet: {
      levels: [T(50, 18, 2.0, 2.6), T(27, 26, 2.2, 2.7), T(56, 36, 2.4, 2.8)], // r16 连弩加强：胜局占比仅2.1% // 压迫轮：基础伤害上调（胜局占比仅1.5%），mono靠饱和克制压
      specA: T(120, 34, 4.8, 2.8), // v3单发回调，mono靠饱和压 // 双管：分打两个目标，第二发55%（sim falloff，治mono满血通吃）
      specB: T(120, 85, 2.0, 2.8), // 穿甲弹：无视护甲，每5发会心×3（打甲/Boss护卫）
    },
    mortar: {
      levels: [ // 2026-12-24 翻盘轮：迫击炮削溅射+涨价，治单塔最优解
        T(100, 19, 0.5, 3.4, { splashRadius: 0.82 }), // v3占比15%回调
        T(48, 29, 0.55, 3.5, { splashRadius: 0.92 }),
        T(88, 46, 0.55, 3.6, { splashRadius: 0.95 }),
      ],
      specA: T(160, 38, 0.55, 3.6, { splashRadius: 1.35 }), // 集束弹：同敌连吃溅射递减（sim），打散群强、叠Boss弱；v2单发回调（占比曾塌到9.5%）
      specB: T(160, 120, 0.46, 3.6, { splashRadius: 0.95 }), // 震荡弹：昏厥1.0秒，单发不吃溅射递减（控护卫/Boss）
    },
    cryo: {
      levels: [
        T(60, 13, 1.5, 2.4, { slowPct: 0.35, slowSeconds: 1.5 }), // 压迫轮 cryo占比7.7%上调
        T(34, 19, 1.7, 2.5, { slowPct: 0.45, slowSeconds: 1.5 }),
        T(64, 27, 2.0, 2.6, { slowPct: 0.55, slowSeconds: 2.0 }),
      ], // 2026-12-24 翻盘轮：霜冻基础易伤+10%（sim 内），专精B 易伤+35%
      specA: T(140, 28, 2.0, 2.6, { slowPct: 0.7, slowSeconds: 2.0 }), // 绝对零度：第3发冻结（深压保命）
      specB: T(140, 32, 2.0, 2.6, { slowPct: 0.55, slowSeconds: 2.0 }), // 霜爆标记：易伤+40%（sim，放大全队打Boss）
    },
    tesla: {
      levels: [
        T(100, 12, 1.0, 2.7, { chainCount: 4, chainDecay: 0.58 }), // r16 雷符连锁衰减回调治占比
        T(54, 18, 1.05, 2.8, { chainCount: 5, chainDecay: 0.56 }),
        T(104, 28, 1.15, 2.9, { chainCount: 6, chainDecay: 0.58 }),
      ], // 2026-12-24 翻盘轮：电弧前期伤害/连锁上调，首建电弧能活过第5波；后期衰减回收防一家独大
      specA: T(180, 29, 1.15, 2.9, { chainCount: 7, chainDecay: 0.64 }), // 超导（打群/防空），v4连锁衰减回调
      specB: T(180, 34, 1.2, 2.9, { chainCount: 5, chainDecay: 0.72 }), // 静电爆裂：4层引爆180（sim，打护卫堆叠/精锐）
    },
    sniper: {
      levels: [T(110, 74, 0.35, 4.6), T(61, 122, 0.38, 4.9), T(120, 222, 0.44, 5.2)], // 压迫轮v2：占比47.6%回调
      specA: T(200, 255, 0.44, 5.2), // 穿透轨衰减0.75（sim）
      specB: T(200, 255, 0.44, 5.2), // 处决：30%以下斩杀，Boss额外350（sim）
    },
    furnace: {
      levels: [
        T(80, 0, 0, 0, { payout: 12 }),
        T(48, 0, 0, 0, { payout: 22 }), // r9 升级链降价
        T(88, 0, 0, 0, { payout: 38 }),
      ],
      specA: T(150, 0, 0, 0, { payout: 38 }), // 利滚利熔炉：利钱 4%/上限 20（进化后 6%/上限 30，见 sim interestTerms）
      specB: T(150, 110, 0.7, 3.2, { splashRadius: 1.2 }), // 熔渣炮：停产转火力（2026-12-24 加强）
    },
    beacon: {
      levels: [
        T(90, 0, 0, 0, { auraRadius: 2.2, auraFireRatePct: 0.15 }),
        T(54, 0, 0, 0, { auraRadius: 2.4, auraFireRatePct: 0.25 }), // r9 升级链降价
        T(96, 0, 0, 0, { auraRadius: 2.6, auraFireRatePct: 0.35, auraDamagePct: 0.12 }),
      ],
      specA: T(160, 0, 0, 0, { auraRadius: 2.8, auraFireRatePct: 0.35, auraDamagePct: 0.12, auraRangePct: 0.15 }), // 战鼓
      specB: T(160, 0, 0, 0, { auraRadius: 3.0, auraFireRatePct: 0.25 }), // 脉冲信标
    },
  },
  enemies: {
    scrapper: { hp: 30, speed: 1.0, bounty: 5, leakDamage: 1 },
    runner: { hp: 20, speed: 2.0, bounty: 5, leakDamage: 1 }, // 2026-12-24 疾行提速
    plated: { hp: 140, speed: 0.62, bounty: 12, leakDamage: 2, armor: 4 }, // 压迫轮护甲+1：小伤高频（铆钉A/集束）吃亏，穿甲/单发吃香
    wasp: { hp: 30, speed: 1.12, bounty: 7, leakDamage: 1, flying: true }, // 压迫轮：空中分压线，迫击炮打不到 // 翻盘结构轮：前期防空小危险（交错生成后黄蜂太好清）
    splitter: { hp: 78, speed: 0.85, bounty: 8, leakDamage: 1 },
    mender: { hp: 90, speed: 0.8, bounty: 14, leakDamage: 1 },
    aegis: { hp: 80, speed: 0.8, bounty: 14, leakDamage: 2, shield: 75 },
    bomber: { hp: 55, speed: 1.15, bounty: 10, leakDamage: 2 }, // r9 漏怪惩罚摊平
    summoner: { hp: 200, speed: 0.55, bounty: 25, leakDamage: 3 },
    juggernaut: { hp: 400, speed: 0.62, bounty: 130, leakDamage: 3 }, // 压迫轮：护甲4（sim）+阶段分路召唤，慢速给击杀窗口、压力靠护卫/攻城炮
    rustKing: { hp: 620, speed: 0.45, bounty: 50, leakDamage: 10 }, // r10 本体650->680，19波压力回补防死波全堆20，终局不 trivial
  },
  // 20 波写死（DESIGN 4.3）。组内顺序即生成顺序。
  waves: [
    { interval: 0.45, groups: [{ kind: 'scrapper', count: 6 }, { kind: 'runner', count: 3 }] }, // r16 砍敌数收时长：9只快进快出，疾行尾袭保留
    { interval: 0.4, groups: [{ kind: 'scrapper', count: 5 }, { kind: 'runner', count: 8, eliteCount: 1 }, { kind: 'wasp', count: 3 }] }, // r16 第2波必须动手：精锐疾行压阵+飞蜂抄对角，不补塔/进阶/绝技就漏
    { interval: 0.29, groups: [{ kind: 'scrapper', count: 4 }, { kind: 'runner', count: 6 }, { kind: 'wasp', count: 3 }] }, // r17 第3波砍尾16->13只、间隔收紧，尾段残兵不再独走
    { interval: 0.5, groups: [{ kind: 'scrapper', count: 10 }, { kind: 'runner', count: 10 }, { kind: 'wasp', count: 6 }] }, // r16 第4波34->26只，不再从第3波跳崖式翻倍
    { interval: 0.48, groups: [{ kind: 'plated', count: 4 }, { kind: 'scrapper', count: 11 }, { kind: 'wasp', count: 7 }] }, // r16 第5波26->22只
    { interval: 0.42, groups: [{ kind: 'runner', count: 26 }, { kind: 'wasp', count: 9 }, { kind: 'scrapper', count: 4 }] }, // r9: 疾行潮摊平，次优构筑不死在第6波
    { interval: 0.75, groups: [{ kind: 'wasp', count: 12 }, { kind: 'scrapper', count: 10 }, { kind: 'runner', count: 6 }] }, // r8
    { interval: 0.50, groups: [{ kind: 'plated', count: 5 }, { kind: 'runner', count: 18 }, { kind: 'wasp', count: 13 }] }, // 压迫轮8波预演分压：疾行走甲门捷径、装甲主路、黄蜂空线（36只）
    { interval: 0.44, groups: [{ kind: 'splitter', count: 6 }, { kind: 'scrapper', count: 13 }, { kind: 'runner', count: 14 }, { kind: 'wasp', count: 17 }, { kind: 'plated', count: 3 }, { kind: 'aegis', count: 3 }] }, // 第九波五十六只：疾行甲门/装甲+aegis 乙门/分裂废铁主路/黄蜂空线四线分压
    { interval: 0.24, groups: [{ kind: 'runner', count: 14 }, { kind: 'wasp', count: 16 }, { kind: 'scrapper', count: 6 }, { kind: 'splitter', count: 3 }, { kind: 'plated', count: 2 }, { kind: 'aegis', count: 2 }, { kind: 'juggernaut', count: 1 }] }, // 压迫轮10波护卫先行分压、Boss压阵50只：疾行甲门/废铁分裂aegis 乙门/黄蜂空线/Boss主路+阶段召唤
    { interval: 0.52, groups: [{ kind: 'mender', count: 1 }, { kind: 'plated', count: 3 }, { kind: 'scrapper', count: 20 }, { kind: 'runner', count: 12 }, { kind: 'wasp', count: 8 }] }, // 压迫轮11波喘息：Boss后泄压（44只），压力已前移到9-10
    { interval: 0.62, groups: [{ kind: 'plated', count: 5 }, { kind: 'wasp', count: 12 }, { kind: 'splitter', count: 5 }, { kind: 'runner', count: 10 }] }, // 压迫轮12波回收（32只）：不再与9-10叠墙
    { interval: 0.55, groups: [{ kind: 'aegis', count: 9 }, { kind: 'runner', count: 22 }, { kind: 'wasp', count: 6 }] }, // r10 13波承压 // 第七轮承接摊峰
    { interval: 0.36, groups: [{ kind: 'scrapper', count: 34 }, { kind: 'runner', count: 24 }, { kind: 'wasp', count: 6 }] }, // r10 14波潮汐加压 // r9 次优死波摊峰
    { interval: 0.72, groups: [{ kind: 'bomber', count: 7 }, { kind: 'plated', count: 8 }, { kind: 'wasp', count: 12 }, { kind: 'splitter', count: 6 }, { kind: 'mender', count: 1 }] }, // v9 15波死亡墙摊平（bomber12->9）
    { // r8: 16波不再是空波（原7只怪=囤金+17波断崖），真承压；清16共鸣二次触发给翻盘窗口
      interval: 0.68,
      groups: [
        { kind: 'splitter', count: 6 },
        { kind: 'mender', count: 1 },
        { kind: 'plated', count: 3 },
        { kind: 'runner', count: 13 },
        { kind: 'wasp', count: 8 },
      ],
    },
    { interval: 0.56, groups: [{ kind: 'summoner', count: 4, eliteCount: 1 }, { kind: 'scrapper', count: 15 }, { kind: 'runner', count: 12 }, { kind: 'wasp', count: 9 }] }, // r10 17波承压但清17修核心+补给再进18
    { interval: 0.62, groups: [{ kind: 'runner', count: 10 }, { kind: 'aegis', count: 6 }, { kind: 'bomber', count: 6 }, { kind: 'runner', count: 12 }, { kind: 'aegis', count: 5, eliteCount: 1 }, { kind: 'bomber', count: 6 }, { kind: 'scrapper', count: 14 }] }, // r10 18波断崖摊平：交错分组+间隔0.5->0.66，不许几秒清零
    {
      interval: 0.54,
      groups: [
        { kind: 'summoner', count: 3, eliteCount: 1 }, { kind: 'wasp', count: 9 },
        { kind: 'runner', count: 18 }, { kind: 'plated', count: 6 }, { kind: 'bomber', count: 4 }, // r10 19波承压摊死波
      ],
    },
    { interval: 0.9, groups: [{ kind: 'rustKing', count: 1 }] }, // 阶段召唤由 Boss 本体产生
  ],
};

/** 塔过载（金币 sink，2026-12-24 好玩轮加强）：可重复购买，每层 +20% 伤害/产出/光环，造价 55×1.55^层。 */
export const OVERCHARGE_DMG_PER_STACK = 0.2; // 第七轮：乘法利滚利 1.2^层（真数值成长）
export function overchargeMult(stacks: number): number {
  return Math.pow(1 + OVERCHARGE_DMG_PER_STACK, stacks);
}
export function overchargeCost(stacks: number): number {
  return Math.round(30 * Math.pow(1.42, stacks)); // r9: 30/43/61/86/122，出口价对齐真人钱包
}
/** 单塔过载封顶（集成收尾轮）：百分比利滚利不再无限叠，后期大额金币分流到专精进化 L5。 */
export const OVERCHARGE_CAP = 6; // 满层 ×1.2^6≈2.99，累计花费 515 金/塔（5层实测首局通关崩到9%，回调6）

/** 全塔过载（2026-12-24 翻盘轮，金币 sink 显性化）：HUD 常驻钮一指购买，
 * 每层全塔伤害/熔炉产出 +10% 利滚利，造价 45×1.32^层，封顶 8 层（集成收尾实测：6/7层弱构筑被打穿，8层+进化保留分流成立）。 */
export const GLOBAL_OVERCHARGE_DMG_PER_STACK = 0.1; // 第七轮：乘法利滚利 1.1^层（18%实测trivial化）
export function globalOverchargeMult(stacks: number): number {
  return Math.pow(1 + GLOBAL_OVERCHARGE_DMG_PER_STACK, stacks);
}
export function globalOverchargeCost(stacks: number): number {
  return Math.round(45 * Math.pow(1.32, stacks)); // r9: 45/59/78/103/136/180
}
/** 全塔过载封顶（集成收尾轮）：满层 ×1.1^8≈2.14，累计花费 1153 金；再多的钱走进化/护甲。 */
export const GLOBAL_OVERCHARGE_CAP = 8; // 满层 ×1.1^8≈2.14，累计 1153 金（7层实测首局通关9.2%，回调8）

/**
 * 专精进化 L5（集成收尾轮后期大额消费）：4 级专精塔花 350–500 金进化为 5 级，
 * 每局最多进化 2 座（卖掉不退名额）。通用：伤害/产出/光环 ×1.25–1.45（迫击炮×1.2、其余×1.45）、射程 +0.2；
 * 每种专精另有规则变化（见 sim fireTower / interestTerms / 信标脉冲），外观变大变亮+5 刻度。
 * HUD 攒钱目标与塔牌面入口都读本表，价格只此一份。
 */
export const EVOLUTION_CAP = 2;
/** 进化威力倍率按塔种：迫击炮输出占比基线已近五成，×1.2（规则变化是主收益）；
 * 其余 ×1.45。实测全 ×1.45 时胜局迫击炮占比 55% 破多样性线。 */
export const EVOLUTION_MULT: Record<TowerKind, number> = {
  rivet: 1.45, cryo: 1.45, furnace: 1.45, beacon: 1.45, mortar: 1.2, tesla: 1.45, sniper: 1.45,
};
export function evolutionMult(kind: TowerKind): number {
  return EVOLUTION_MULT[kind];
}
export const EVOLUTION_COST: Record<TowerKind, number> = {
  rivet: 560, cryo: 560, furnace: 560, beacon: 560, mortar: 560, tesla: 560, sniper: 560, // v7全500压首局雪崩
}; // v3涨价：进化购买率100%/胜率雪崩回调
export function evolutionCost(kind: TowerKind): number {
  return EVOLUTION_COST[kind];
}

/** 卖塔返还（QA 浮点少 1 金修复）：先把乘积按分取整再 floor，
 * 避免 0.7/0.85/0.4 二进制浮点让整数乘积落在 x.999… 被 floor 砍掉 1 金。
 * sim / HUD / mock 共用本函数，显示与到账永远一致。 */
export function sellRefund(invested: number, rate: number): number {
  return Math.floor(Math.round(invested * rate * 100) / 100);
}
/** 第七轮 Boss 后补给：清第10波 +80 金（全员），喘息期把钱转成构筑再进12-13波。 */
export const BOSS_CLEAR_SUPPLY_GOLD = 80;
/** r8 后期翻盘窗口：清16波共鸣二次触发（待命制，交战才烧）；清18波核心修复+3（不超上限）。 */
export const RESONANCE_RENEW_WAVE = 16;
export const RESONANCE_RENEW_WAVES = [10, 16]; // r10: 清10波共鸣续杯，9–12波压迫期共鸣是救命钮（非顺风加成）
export const LATE_CORE_REPAIR_WAVE = 17; // r10: 修复前移到清17波，进18波前回血（原清18才修，断崖已过）
export const LATE_CORE_REPAIR_HP = 4;
export const CLEAR17_SUPPLY_GOLD = 80;
export const MID_REPAIR_WAVES = [9, 10, 12]; // r16 清10危急维修：核心中位7->8 // r10 危急维修：清9/12波且核心≤50%上限时修+3并补给60金，只救落后构筑不喂领先者
export const MID_REPAIR_HP = 3; // 压迫轮：清9被压后修+3保Boss波可打，不抹掉压迫痕迹
export const MID_REPAIR_THRESHOLD = 0.5;
export const MID_REPAIR_SUPPLY_GOLD = 60; // r10: 清17波补给，18波前把钱转成构筑/护甲

/** 第一座专精折扣（r9）：QA 真人三局专精 0 次、死时剩 657–815 金——专精链太贵太晚。
 * 首专精只收原价的 FIRST_SPEC_FRACTION，配合升级链降价，第一座专精总成本
 * （建+L2+L3+首专精）最贵塔种也压到第 5–6 波可负担，共鸣随之在中段必触发。
 * HUD/场景显示价同步用 firstSpecCost()（集成收尾轮已统一）。 */
export const FIRST_SPEC_FRACTION = 0.25; // r9: 半价->四分之一价（30–50 金）
export function firstSpecCost(base: number): number {
  return Math.ceil(base * FIRST_SPEC_FRACTION);
}

/** 工坊共鸣充能牌：首专精/清10/清16 各发 1 张（上限 2），玩家手动激活全塔 +80% 伤害 12 秒 + 全场减速 35% 2.5 秒。 */
export const RESONANCE_DAMAGE_MULT = 1.8; // 全塔伤害 ×1.8
export const RESONANCE_SECONDS = 12; // 翻盘结构轮：充能牌手动激活 12 秒（原自动触发15秒）
export const RESONANCE_CHARGE_MAX = 2; // 充能牌上限 2 张（首专精/清10/清16各发1张，不自动触发）
export const RESONANCE_SLOW_PCT = 0.35; // 激活瞬间全场减速 35%
export const RESONANCE_SLOW_SECONDS = 2.5; // 全场减速持续 2.5 秒（含期间新生成的敌人）
/** 深压：路径进度 ≥65% 的存活敌人数量。≥5 视为深压（绝境过载/共鸣提示口径）。 */
export const DEEP_PRESSURE_PROGRESS = 0.65;
export const DEEP_PRESSURE_THRESHOLD = 5;
/** 单波漏怪掉血封顶：ceil(核心上限×35%)，最低 6；Boss 攻城炮不计入也不受封顶。 */
export const LEAK_CAP_FRACTION = 0.35;
export const LEAK_CAP_MIN = 6;
export function leakCapForWave(coreHpMax: number): number {
  return Math.max(LEAK_CAP_MIN, Math.ceil(coreHpMax * LEAK_CAP_FRACTION));
}
/** 过载绝境充能：击杀 -0.1s（balance.skills.killCooldownReduction）、漏怪 -2.5s；
 * 核心 ≤35% 或深压 ≥5 时激活为绝境过载：14 秒、出手快慢 ×3（常态 10 秒 ×2.5）。 */
export const OVERLOAD_LEAK_CD_REDUCTION = 2.5;
export const OVERLOAD_DESPERATE_CORE_FRACTION = 0.35;
export const OVERLOAD_DESPERATE_SECONDS = 14;
export const OVERLOAD_DESPERATE_FIRE_RATE_MULT = 3;
/** 动态难度只保不死：HP修正钳制[0.74,1.0]，领先不加压，赏金反向上调。 */
export const DDA_HP_MIN = 0.62; // v6保不死下限再降 // 压迫轮：动态难度只保不死——落后 relief 到0.78，领先绝不加压（上限1.0） // v6保不死下限再降 // 压迫轮：动态难度只保不死——落后 relief 到0.78，领先绝不加压（上限1.0）
export const DDA_HP_MAX = 1.0;
/** 波内生成：支援（维修蛛/召唤塔）首个落在 40% 进度处；尾 25% 生成间隔拉长泄压。 */
export const SUPPORT_SPAWN_FRACTION = 0.4;
export const TAIL_RELIEF_FRACTION = 0.25;
export const TAIL_INTERVAL_MULT = 1.35;
export const HEAD_INTERVAL_MULT = 0.85;
/** 全局生成间隔系数：交错生成把重型摊到波尾拉长战斗，间隔压缩守通关时长 9–13 分钟。 */
export const SPAWN_INTERVAL_SCALE = 0.75;

/** 首波节奏（第六轮，QA 首杀约40秒/blind60 0击杀）：第1波布防改有限倒计时自动开波
 * （建塔牌面打开时画面层暂停布防计时，读牌面不烧时间）；第1波敌人出生即预置推进
 * 4 格，入口到弯道塔射程的空走从约7.5秒压到约3.5秒，首杀目标 ≤20 秒（开局起算）。 */
export const FIRST_WAVE_PREP_SECONDS = 15; // 第七轮：读7张建造卡够用（牌面打开仍暂停）
export const WAVE1_HEAD_START_CELLS = 5; // 第七轮：抵消布防+5秒，首杀仍≤20秒

/** 防空专精（2026-12-24）：电弧塔/铆钉枪对飞禽伤害倍率，首局即有防空手段。 */
export const ANTI_AIR_MULT: Partial<Record<TowerKind, number>> = { tesla: 1.4 }; // r16 飞蜂提前后雷符占比46%回调 // 压迫轮：防空是电弧的活，mono铆钉打黄蜂无加成

/** 中段旺火地（2026-12-24）：下半内圈地块（列2–9、行5–6）建塔 +20% 伤害，分散第一走廊火力。 */
export const HEAT_DMG_MULT = 1.2;
export function isHeatCell(col: number, row: number): boolean {
  return col >= 2 && col <= 9 && row >= 5 && row <= 6;
}

/** 前期压迫曲线（2026-12-24 好玩轮）：1–9 波 HP 额外倍率，认真构筑前期也要漏几只、
 * 核心掉到 15 上下，第 10 波翻盘才有反差；10 波起回落到 1，翻盘点成型。下标=波次-1。 */
export const EARLY_PRESSURE = [1, 1.14, 1.42, 2.02, 2.24, 2.30, 1.98, 1.62, 1.64, 1.10, 1.05, 1.02]; // r16 9/10波泄压：清10核心中位7->8 // r15 4-6波加压治次优前期零漏、10波加压治首局深压10波为0 // r13 4-7/9波加压回收早期金币增益（次优1-6波漏怪中位须≥1） // v13前期小危险回+11-12泄压 // v10压力从10波挪回9波：Boss前被压、清10不崩 // 压迫轮：8-10顶峰、11-12泄压 // 3-7波前期小危险（次优真人1-6波漏怪中位须≥1） // 翻盘结构轮：8/9/12波更密稍脆（1.66/1.58/1.38->1.50/1.40/1.20）

/** 后期压力（r9）：中段摊平的难度挪到 16 波后，认真构筑胜率带不破、次优真人能活到中后期。
 * 首局在 firstRunHpFactor 内等比抵消，首局曲线不变。 */
export function latePressure(wave: number): number {
  // 翻盘结构轮回收：充能牌/封顶/绝境过载/DDA 全是玩家增益，认真胜率 83% 破线，
  // 后期压力上调守恒 40–65% 胜率线（首局在 firstRunHpFactor 内等比抵消，不受影响）
  if (wave >= 20) return 1.60; // 集成收尾：15/16泄压后20波回收守胜率带 // 绝境轮后期回收 // v5认真后期泄压（首局因子除以它，首局相对更难）
  if (wave === 19) return 1.50;
  if (wave === 18) return 1.74;
  if (wave === 17) return 1.72;
  if (wave === 16) return 1.58; // 集成收尾：15波死亡单波34.4%摊峰
  if (wave === 15) return 1.40; // 集成收尾：14->15跳变1.30->1.48摊平
  if (wave === 14) return 1.30;
  if (wave === 13) return 1.14;
  return 1;
} // r8: 4-8逐步加压，核心中位落12-15 // r8: 4-8波逐步加压无凹口，地面血量堆下调、压迫改由4-9波黄蜂/疾行芯片漏怪承担（不开门也漏，机器人核心中位回12-15）

export const ALL_TOWERS: TowerKind[] = ['rivet', 'mortar', 'cryo', 'tesla', 'sniper', 'furnace', 'beacon'];
export const STARTER_TOWERS: TowerKind[] = ['rivet', 'mortar', 'cryo', 'tesla']; // 2026-12-24：电弧塔首局开启，防空不锁
export const BOSS_KINDS: EnemyKind[] = ['juggernaut', 'rustKing'];

/** 首局保底（2026-12-24 第五轮）：新存档第 1 局（仅起始 4 塔、无电弧/信标/熔炉/狙击）
 * 原胜率 0%、死波中位 16，Boss 波无希望。首局专属：核心 +6、起始金 +50、
 * 敌人 HP 曲线下调（4–9 波 ×0.92→19 波 ×0.42、20 波 ×0.45，Boss 本体再 ×0.8）、清 9/14/16 波各补给 +150。
 * 非首局（全塔开启）数值不变，认真构筑胜率带不受影响。 */
export const FIRST_RUN_CORE_BONUS = 7; // r15 新人存活到10波回收（53%<60%线） // r9: 6->5，专精链降价后首局回收 // 第六轮收紧：30→26 血，乱建要漏怪掉血
export const FIRST_RUN_GOLD_BONUS = 40; // r9: 50->40 // 第六轮收紧：起始 240→210 金
export const FIRST_RUN_SUPPLY_GOLD = 150; // 绝境轮新人追赶120->150（18波后收紧对冲首局通关） // v8补给帮认真首局多于新人，回调 // v7新人追赶 // v5新人晚期追赶（认真首局靠工坊涨价对冲） // 集成收尾轮：进化/封顶后首局通关23.8%破25%下限，100->115回调 // r9: 125->100
export const FIRST_RUN_SUPPLY_WAVES = [6, 9, 12, 14, 16]; // r15 清6波补给帮新人中段构筑 // v6加清12补给，新人13-15波死亡墙前追赶
/** 首局前 60 秒大场面（第五轮追加）：前三波密度翻倍+精锐/分裂提前登场，
 * 击杀节奏与金币爆发拉满；清 1/2 波各 +20 早期补给，过载回气首局 90→60 秒，
 * 第一座专精免费——共鸣/绝技在首分钟内都摸得到。非首局波次表不变。 */
export const FIRST_RUN_EARLY_SUPPLY: Record<number, number> = { 1: 20, 2: 20 };
/** r17 甲门首局试开：首局前3波首次开甲门不取分文（与雷符试锋同窗），
 * 关门免费；第4波起再开按190金收费（试开不算已付）。乙门不试开。 */
export const FIRST_RUN_GATE_TRIAL_WAVE = 3;
export const FIRST_RUN_OVERLOAD_CD_MULT = 0.67;
/** 前三波加密怪的赏金打折：场面拉满但不雪崩经济（否则首局胜率 trivial 化）。 */
export const FIRST_RUN_EARLY_BOUNTY_MULT = 0.62; // r16 前三波敌数砍后折扣放宽，首分钟金币守恒 // r13 前三波怪变多，赏金折扣加深防雪崩（次优前期漏怪/mono深压两线回收） // 第六轮：首分钟金币爆发可感（原0.45太 stingy），雪崩靠后期曲线回收
export const FIRST_RUN_EARLY_WAVES: Record<number, WaveBalance> = {
  1: { interval: 0.26, groups: [ // r16 砍到12只：首波快进快出，小精锐压阵保留
    { kind: 'scrapper', count: 7 },
    { kind: 'runner', count: 4 },
    { kind: 'scrapper', count: 1, eliteCount: 1 },
  ] },
  2: { interval: 0.3, groups: [ // r16 16只+飞蜂提前：第2波必须动手（补防空/进阶/绝技），不动手飞蜂漏进枢前
    { kind: 'scrapper', count: 5 }, { kind: 'runner', count: 11, eliteCount: 2 }, { kind: 'wasp', count: 3 },
  ] },
  3: { interval: 0.27, groups: [ // r17 砍尾14->11只：分裂/精锐疾行/飞蜂保留，间隔收紧，分裂尾段不独走
    { kind: 'splitter', count: 1 },
    { kind: 'scrapper', count: 3 }, { kind: 'runner', count: 5, eliteCount: 1 },
    { kind: 'wasp', count: 2 },
  ] },
};
export function firstRunHpFactor(wave: number, kind: EnemyKind): number {
  // 第六轮收紧（首局通关率 43.7%→目标 25–40%）：前两波血量让步保首杀爽点，
  // 中后期曲线整体回收，张力回来；Boss 本体仍额外让一档保留赢的希望。
  let f: number;
  // r9: 专精链/出口降价后首局通关74.7%，曲线整体回收（前两波仍让步保首杀）
  // 翻盘结构轮回收：充能牌/封顶/DDA 让首局通关 53% 破 25–40% 线，曲线整体上调
  // 压迫轮：首局8-10波真被压（盲测满血过Boss是病），11波后泄压保通关率/新人回升
  if (wave <= 2) f = 0.85;
  else if (wave === 3) f = 0.80; // r16 第3波怪死得早些治拖尾，压力靠构成不靠血厚
  else if (wave <= 7) f = 1.34; // r15 首局中段泄压对冲早压上调，保新人存活到10波
  else if (wave === 8) f = 1.72; // r15
  else if (wave === 9) f = 1.90; // r15 // 绝境轮清10核心守10-15 // v11首局Boss前16太高
  else if (wave === 10) f = 1.32; // r16 首局10波深压峰为0，加压回深压 // r15 首局10波深压回收 // 集成收尾：次优真人10波死亡峰泄压 // 绝境轮：清10核心中位守10-15，10波泄压、压力挪12波后 // v10清10核心8太低
  else if (wave >= 20) f = 3.0; // r16 首局通关41.8%回收 // r15 首局通关45%破带回收 // 2026-12-26 玩法轮：2.25->2.02 首局Boss波希望（首局通关24.5%贴25下限、到达20波33%但击杀锈王仅20%，卡点是Boss DPS不是核心血）
  else if (wave === 11) f = 2.55; // r16
  else f = (wave <= 15 ? 4.4 : wave <= 17 ? 4.85 : 5.45) // r16 首局后期回收 // r15 首局后期回收守通关带 // r13 首局通关回收至25-40带 // 集成收尾：新人胜率0%回升泄压 - (wave - 12) * 0.02 // 绝境轮：12-15波泄压救新人、18波后收紧守首局通关25-40% - Math.max(0, wave - 15) * 0.05; // v24新人死16波后段泄压 // v10首局胜率51%回调 // v8首局胜率65%回调；新人靠工坊/进化可发现性+ DDA // 12波1.90 -> 19波1.76（v4首局胜率86%回调）
  f *= Math.pow(1.262 / 1.295, wave - 1); // r8/r9 hpBase补偿
  f /= latePressure(wave); // r9 后期加压只压非首局，首局曲线不变
  if (kind === 'juggernaut' || kind === 'rustKing') f *= 0.95;
  return f;
}

/** 后期金币出口（2026-12-24 第五轮）：全塔过载百分比之外加三个真决策出口。 */
/** ①核心护甲：每层核心上限+4、即时回复+3（防买血硬扛），造价 190×1.45^层，上限 8 层。 */
export const CORE_PLATING_HP = 4;
export const CORE_PLATING_CAP = 8; // r8: 上限6->8，后期闲钱有处去
export function corePlatingCost(stacks: number): number {
  return Math.round(190 * Math.pow(1.45, stacks)); // v9护甲160/232/336… // v7护甲130/189/274… // v5护甲涨价110/160/232… // 压迫轮：回满4点，80/116/168/244…防买血雪崩
}
/** ②蒸汽过载强化分支：一次性 160 金二选一——duration 持续 10→16 秒 / rapid 回气 90→45 秒。 */
export const OVERLOAD_BRANCH_COST = 160; // v5工坊涨价压雪崩 // 压迫轮：工坊分支降价，深压局真买得起
export const OVERLOAD_BRANCH_DURATION_BONUS = 6;
export const OVERLOAD_BRANCH_RAPID_CD_MULT = 0.5;
/** ③赏金押注：布防期押 90 金，下一波敌人气血多两成多、赏金多五成半（贪 vs 稳），每波至多一次。 */
export const WAGER_COST = 90; // v7押注涨价（新人不用，认真贪要付） // r9: 60->50
export const WAGER_HP_MULT = 1.22;
export const WAGER_BOUNTY_MULT = 1.55; // 压迫轮：核心健康时押注贪赏金有真回报

/** 绝境反杀（本轮）：深压（≥5 只进度≥65%）持续 2.5 秒、或核心 ≤35% 进入「绝境」
 * ——被压不再是纯惩罚，是风险收益状态：绝境期击杀赏金 +50%（遗物⑨翻倍到 +100%，
 * 深压段加成封顶 8 金/核心段 16 金防雪崩），击杀充能加速（过载每杀 -0.3s、电弧每杀 -0.4s，
 * 均为常态 2 倍），每 80 次绝境击杀发 1 张共鸣牌。
 * 绝境中清波、或深压解除（≤1 只且核心 >35%）且本段绝境击杀 ≥3，触发「绝境反杀」
 * 事件（stats 计数 + 事件流供表现层演出 + 结算称号/分数）。清波必结束本段绝境；
 * 核心仍 ≤35% 时下一波战斗会重新进入——残血打钱是玩家主动选的押注。
 * 实测教训：深压对认真构筑是每波常态（中位进绝境 8 段、多赚 880 金、胜率 97%），
 * 瞬时深压不算绝境，必须持续压住才进；赏金封顶让绝境是翻盘燃料不是经济引擎。 */
export const DESPERATE_CORE_FRACTION = 0.35;
export const DESPERATE_DEEP_SUSTAIN_SECONDS = 2.5; // 深压持续满 2.5 秒才进绝境（核心触发立即）
export const DESPERATE_BOUNTY_BONUS = 0.5; // 绝境击杀赏金 +50%（含捷径加成部分）
export const DESPERATE_BOUNTY_BONUS_RELIC = 1.0; // 遗物⑨绝境之心：+100%
export const DESPERATE_EPISODE_BONUS_CAP = 10; // 2026-12-26 玩法轮：8->10（试18认真胜率68%破带、试12胜局剩余金304贴300线，微回调）；旧封顶赏金中位仅48金翻盘燃料太薄（遗物⑨翻倍）
export const DESPERATE_CORE_EPISODE_BONUS_CAP = 21; // 2026-12-26：16->21，真残血段给足升级燃料
export const DESPERATE_CHARGE_MULT = 2; // 绝境击杀充能倍率（过载/电弧回气削减 ×2）
export const DESPERATE_KILLS_PER_RESONANCE = 80; // 每 80 次绝境击杀发 1 张共鸣牌（上限照旧）
export const DESPERATE_COMEBACK_MIN_KILLS = 3; // 本段绝境击杀 <3 的解除/清波不算反杀（防深压抖动刷事件）
export const DESPERATE_EXIT_DEEP = 1;
export const DESPERATE_REENTRY_COOLDOWN_SECONDS = 60;
export const DESPERATE_COMEBACK_HEAL = 1; // 2026-12-26 玩法轮：首局反杀回核心+1（仅首局、sim.ts firstRun 门），旧版全关实测+4pp过强故只给首局希望
export const DESPERATE_COMEBACK_HEAL_CAP = 5; // 首局全程回血上限5（试7无增益24.5%，回血不是首局卡点）；仅首局，防刷血靠上限

/** 工坊压箱绝活（本轮后期金币终极出口）：「心脏齿轮超频」1200 金一次性，
 * 进化（≤2 座）+ 全塔过载（8 层封顶）都买满后仍有大额消费。全塔规则变化：
 * 所有伤害无视护甲（穿甲）+ 全塔伤害/熔炉产出 ×1.2。 */
export const HEARTGEAR_OVERCLOCK_COST = 1200;
export const HEARTGEAR_OVERCLOCK_MULT = 1.2;

/** 险守（r13）：敌已冲到路径 80% 后才被斩杀 = 险守，赏金外 +3 金、每波至多 5 次。
 * 把「差点漏了」从无声零漏变成战场上的报字与真金，爽点从菜单挪回战场；封顶防刷钱。 */
export const NEAR_SAVE_PROGRESS = 0.8;
export const NEAR_SAVE_GOLD = 3;
export const NEAR_SAVE_CAP_PER_WAVE = 3; // r13 封顶5->3，险守是报字不是经济引擎

/** 结算分数（本轮）：剩余金币 1:1 转分数，囤金不再是浪费、贪钱有结算回报。
 * score = (清波×100 + 击杀×2 + 核心剩余×25 + 通关 1000 + 绝境反杀×150 + 剩余金) × 铭纹倍率。 */
export const SCORE_PER_WAVE = 100;
export const SCORE_PER_KILL = 2;
export const SCORE_PER_CORE_HP = 25;
export const SCORE_WIN_BONUS = 1000;
export const SCORE_PER_COMEBACK = 150;
export const SCORE_PER_END_GOLD = 1;
