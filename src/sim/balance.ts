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
  // S 形主图：入口 (-1,1) → (10,1) → (10,4) → (3,4) → (3,7) → (13,7) 核心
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
  // 双熔炉（解锁地图）：双入口汇合到右下核心，无捷径门（赏金加成不适用）。
  twinFoundry: {
    routes: [
      [{ x: -1, y: 1 }, { x: 6, y: 1 }, { x: 6, y: 4 }, { x: 13, y: 4 }, { x: 13, y: 7 }],
      [{ x: -1, y: 7 }, { x: 6, y: 7 }, { x: 6, y: 4 }, { x: 13, y: 4 }, { x: 13, y: 7 }],
    ],
    gates: {},
    core: { x: 13, y: 7 },
    goldenCells: golden([[5, 2], [7, 2], [5, 6], [7, 6], [7, 3], [7, 5], [12, 5], [12, 6]]),
  },
  // 环形工坊（解锁地图）：环路绕行，核心居中 (7,4)。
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

// ---------- 随机事件池（DESIGN 8.2：基础 6 + 解锁 3） ----------
export interface EventCard {
  id: string;
  unlock: boolean; // true = 需局外解锁进池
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
  { id: 'relicInterest' }, // ② 利息上限 +30
  { id: 'relicGate' }, // ③ 捷径赏金 +15 个百分点/扇
  { id: 'relicCooldown' }, // ④ 技能冷却 -20%
  { id: 'relicSell' }, // ⑤ 卖塔返还 85%
  { id: 'relicCore' }, // ⑥ 核心 +6 血
  { id: 'relicSpec' }, // ⑦ 第一座专精半价
  { id: 'relicSlow' }, // ⑧ 减速效果 +10 个百分点
];

const T = (
  cost: number, damage: number, fireRate: number, range: number,
  extra: Record<string, number> = {},
) => ({ cost, damage, fireRate, range, ...extra });

export const DEFAULT_BALANCE: BalanceTable = {
  startGold: 165, // r9: 160->165，前期第 3 座塔/首专精链不再卡钱包 // 调参旋钮②（180±20）
  coreHp: 20,
  prepSeconds: 15,
  earlyCallGoldPerSec: 2,
  earlyCallCap: 30,
  interestRate: 0.02, // 2026-12-24 好玩轮：利息再压，治后期金币溢出
  interestCap: 10,
  gateCloseCost: 0, // 关门免费，鼓励试开捷径
  gateCooldownSeconds: 5,
  gateBountyBonusPerGate: 0.08, // r10 0.28->0.18 砍认真雪崩（次优基本不开门） // r9: 0.30->0.28 认真雪崩回收（次优基本不开门） // 2026-12-24 第四轮：双门+80%雪崩（赏金中位3025），改递减 第一扇+30%
  gateBountyBonusSecondGate: 0.04, // r10 0.14->0.09 // r9: 0.15->0.14 // 第二扇追加+15%（双开合计+45%）
  gateOpenCost: { A: 115, B: 180 }, // r9 开门涨价 // 首次开门费，治第1波双开白嫖；关门/重开免费
  sellRate: 0.7,
  furnaceSellRate: 0.5,
  furnaceCap: 3,
  obstacleCount: 10,
  hpBase: 1.295, // r9: 1.28->1.295，专精链降价的等比回收（难度挪后期）；首局曲线等比补偿
  bountyRatePerWave: 0.02, // 2026-12-24 好玩轮：赏金涨幅再收紧，前期更紧、后期少溢出
  speedRatePerWave: 0.008,
  speedCap: 0.15,
  clearBonusBase: 12,
  clearBonusPerWave: 1,
  eliteHpMult: 3.2,
  eliteBountyMult: 2.5,
  reviveCoreHp: 8,
  reviveGold: 100,
  skills: {
    overload: { cooldown: 90, duration: 10, fireRateMult: 2.5 }, // 2026-12-24 翻盘轮：全塔超载10秒攻速+150%，冷却90s
    arcStrike: { cooldown: 30, radius: 1.6, baseDamage: 120, damagePerWave: 25, stunSeconds: 1 },
    killCooldownReduction: 0.2,
  },
  difficulty: {
    normal: { hpMult: 1, bountyMult: 1, eliteFromWave: null },
    hard: { hpMult: 1.35, bountyMult: 1.2, eliteFromWave: null },
    endless: { hpMult: 1, bountyMult: 1, eliteFromWave: null },
    overdrive: { hpMult: 1.8, bountyMult: 1.5, eliteFromWave: 10 },
  },
  towers: {
    rivet: {
      levels: [T(50, 11, 2.0, 2.6), T(27, 16, 2.2, 2.7), T(56, 23, 2.4, 2.8)], // r9 占比1%加强
      specA: T(120, 32, 4.8, 2.8), // 双管：分打两个目标（打群）
      specB: T(120, 70, 2.0, 2.8), // 穿甲弹：无视护甲，20% 暴击×3（打甲/Boss）
    },
    mortar: {
      levels: [ // 2026-12-24 翻盘轮：迫击炮削溅射+涨价，治单塔最优解
        T(100, 15, 0.5, 3.4, { splashRadius: 0.82 }), // r9 占比55%削
        T(48, 23, 0.55, 3.5, { splashRadius: 0.92 }), // r9 升级链降价
        T(88, 36, 0.55, 3.6, { splashRadius: 0.95 }),
      ],
      specA: T(160, 20, 0.55, 3.6, { splashRadius: 1.35 }), // 集束弹（打群覆盖）r8微削
      specB: T(160, 100, 0.46, 3.6, { splashRadius: 0.95 }), // 震荡弹：眩晕 1.0 秒（控场保命）r8微削
    },
    cryo: {
      levels: [
        T(60, 9, 1.5, 2.4, { slowPct: 0.35, slowSeconds: 1.5 }), // r8 cryo share buff
        T(34, 13, 1.7, 2.5, { slowPct: 0.45, slowSeconds: 1.5 }), // r9 升级链降价
        T(64, 19, 2.0, 2.6, { slowPct: 0.55, slowSeconds: 2.0 }),
      ], // 2026-12-24 翻盘轮：霜冻基础易伤+10%（sim 内），专精B 易伤+35%
      specA: T(140, 19, 2.0, 2.6, { slowPct: 0.7, slowSeconds: 2.0 }), // 绝对零度：第 3 发冻结（保命控场）
      specB: T(140, 20, 2.0, 2.6, { slowPct: 0.55, slowSeconds: 2.0 }), // 霜爆标记：易伤 +35%（放大全队）
    },
    tesla: {
      levels: [
        T(100, 15, 1.0, 2.7, { chainCount: 4, chainDecay: 0.70 }), // r9 分担占比加强
        T(54, 23, 1.05, 2.8, { chainCount: 5, chainDecay: 0.68 }), // r9 升级链降价
        T(104, 35, 1.15, 2.9, { chainCount: 6, chainDecay: 0.74 }),
      ], // 2026-12-24 翻盘轮：电弧前期伤害/连锁上调，首建电弧能活过第5波；后期衰减回收防一家独大
      specA: T(180, 37, 1.15, 2.9, { chainCount: 8, chainDecay: 0.74 }), // 超导（打群/防空）
      specB: T(180, 37, 1.2, 2.9, { chainCount: 5, chainDecay: 0.72 }), // 静电爆裂：5层引爆（打堆叠/精英）
    },
    sniper: {
      levels: [T(110, 86, 0.35, 4.6), T(61, 142, 0.38, 4.9), T(120, 260, 0.44, 5.2)], // r9 升级链降价
      specA: T(200, 345, 0.44, 5.2), // 穿透轨（打直线群）r8分担占比
      specB: T(200, 345, 0.44, 5.2), // 处决：30%以下斩杀（打Boss/精英）
    },
    furnace: {
      levels: [
        T(80, 0, 0, 0, { payout: 12 }),
        T(48, 0, 0, 0, { payout: 22 }), // r9 升级链降价
        T(88, 0, 0, 0, { payout: 38 }),
      ],
      specA: T(150, 0, 0, 0, { payout: 38 }), // 复利熔炉：利息 6%/上限 30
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
    runner: { hp: 20, speed: 1.9, bounty: 5, leakDamage: 1 }, // 2026-12-24 疾行提速
    plated: { hp: 140, speed: 0.62, bounty: 12, leakDamage: 2, armor: 3 },
    wasp: { hp: 24, speed: 1.05, bounty: 7, leakDamage: 1, flying: true }, // r8: 32/1.15->24/1.05
    splitter: { hp: 70, speed: 0.85, bounty: 8, leakDamage: 1 },
    mender: { hp: 90, speed: 0.8, bounty: 14, leakDamage: 1 },
    aegis: { hp: 80, speed: 0.8, bounty: 14, leakDamage: 2, shield: 60 },
    bomber: { hp: 55, speed: 1.15, bounty: 10, leakDamage: 2 }, // r9 漏怪惩罚摊平
    summoner: { hp: 200, speed: 0.55, bounty: 25, leakDamage: 3 },
    juggernaut: { hp: 460, speed: 0.55, bounty: 120, leakDamage: 3 }, // r10 本体540->460抵10波压迫倍率，击杀率守≥80%
    rustKing: { hp: 620, speed: 0.45, bounty: 50, leakDamage: 10 }, // r10 本体650->680，19波压力回补防死波全堆20，终局不 trivial
  },
  // 20 波写死（DESIGN 4.3）。组内顺序即生成顺序。
  waves: [
    { interval: 0.9, groups: [{ kind: 'scrapper', count: 8 }] },
    { interval: 0.85, groups: [{ kind: 'scrapper', count: 12 }] },
    { interval: 0.8, groups: [{ kind: 'scrapper', count: 10 }, { kind: 'runner', count: 9 }] }, // 2026-12-24 前期加压
    { interval: 0.65, groups: [{ kind: 'scrapper', count: 14 }, { kind: 'runner', count: 12 }, { kind: 'wasp', count: 2 }] }, // r8: wasps chip no-gate builds
    { interval: 0.85, groups: [{ kind: 'plated', count: 3 }, { kind: 'scrapper', count: 14 }, { kind: 'wasp', count: 3 }] }, // r8
    { interval: 0.48, groups: [{ kind: 'runner', count: 19 }, { kind: 'wasp', count: 3 }, { kind: 'scrapper', count: 4 }] }, // r9: 疾行潮摊平，次优构筑不死在第6波
    { interval: 0.75, groups: [{ kind: 'wasp', count: 8 }, { kind: 'scrapper', count: 10 }, { kind: 'runner', count: 6 }] }, // r8
    { interval: 0.64, groups: [{ kind: 'plated', count: 4 }, { kind: 'runner', count: 15 }, { kind: 'wasp', count: 10 }] }, // r10: 压力前移，黄蜂芯片+疾行
    { interval: 0.70, groups: [{ kind: 'splitter', count: 4 }, { kind: 'scrapper', count: 16 }, { kind: 'runner', count: 8 }, { kind: 'wasp', count: 11 }] }, // r10: Boss前真压迫
    { interval: 0.85, groups: [{ kind: 'juggernaut', count: 1 }, { kind: 'runner', count: 7 }, { kind: 'wasp', count: 6 }, { kind: 'scrapper', count: 6 }] }, // r10: 护卫加压，过载留给Boss波
    { interval: 0.48, groups: [{ kind: 'mender', count: 1 }, { kind: 'plated', count: 3 }, { kind: 'scrapper', count: 22 }, { kind: 'runner', count: 14 }, { kind: 'wasp', count: 8 }] }, // r10: 11波芯片漏怪不设墙，清10共鸣续杯对冲
    { interval: 0.66, groups: [{ kind: 'plated', count: 5 }, { kind: 'wasp', count: 12 }, { kind: 'splitter', count: 5 }, { kind: 'runner', count: 10 }] }, // r10: 12波压迫峰，防空/控场救命
    { interval: 0.64, groups: [{ kind: 'aegis', count: 9 }, { kind: 'runner', count: 22 }, { kind: 'wasp', count: 6 }] }, // r10 13波承压 // 第七轮承接摊峰
    { interval: 0.40, groups: [{ kind: 'scrapper', count: 34 }, { kind: 'runner', count: 24 }, { kind: 'wasp', count: 6 }] }, // r10 14波潮汐加压 // r9 次优死波摊峰
    { interval: 0.70, groups: [{ kind: 'bomber', count: 12 }, { kind: 'plated', count: 8 }, { kind: 'wasp', count: 12 }, { kind: 'splitter', count: 6 }, { kind: 'mender', count: 1 }] }, // r10 15波加压摊死波 // r9 次优死波摊峰
    { // r8: 16波不再是空波（原7只怪=囤金+17波断崖），真承压；清16共鸣二次触发给翻盘窗口
      interval: 0.7,
      groups: [
        { kind: 'splitter', count: 6 },
        { kind: 'mender', count: 1 },
        { kind: 'plated', count: 3 },
        { kind: 'runner', count: 16 },
        { kind: 'wasp', count: 8 },
      ],
    },
    { interval: 0.58, groups: [{ kind: 'summoner', count: 5, eliteCount: 1 }, { kind: 'scrapper', count: 18 }, { kind: 'runner', count: 12 }, { kind: 'wasp', count: 9 }] }, // r10 17波承压但清17修核心+补给再进18
    { interval: 0.66, groups: [{ kind: 'runner', count: 10 }, { kind: 'aegis', count: 6 }, { kind: 'bomber', count: 6 }, { kind: 'runner', count: 12 }, { kind: 'aegis', count: 5, eliteCount: 1 }, { kind: 'bomber', count: 6 }, { kind: 'scrapper', count: 14 }] }, // r10 18波断崖摊平：交错分组+间隔0.5->0.66，不许几秒清零
    {
      interval: 0.55,
      groups: [
        { kind: 'summoner', count: 3, eliteCount: 1 }, { kind: 'wasp', count: 9 },
        { kind: 'runner', count: 18 }, { kind: 'plated', count: 6 }, { kind: 'bomber', count: 4 }, // r10 19波承压摊死波
      ],
    },
    { interval: 0.9, groups: [{ kind: 'rustKing', count: 1 }] }, // 阶段召唤由 Boss 本体产生
  ],
};

/** 塔过载（金币 sink，2026-12-24 好玩轮加强）：可重复购买，每层 +20% 伤害/产出/光环，造价 55×1.55^层。 */
export const OVERCHARGE_DMG_PER_STACK = 0.2; // 第七轮：乘法复利 1.2^层（真数值成长）
export function overchargeMult(stacks: number): number {
  return Math.pow(1 + OVERCHARGE_DMG_PER_STACK, stacks);
}
export function overchargeCost(stacks: number): number {
  return Math.round(30 * Math.pow(1.42, stacks)); // r9: 30/43/61/86/122，出口价对齐真人钱包
}

/** 全塔过载（2026-12-24 翻盘轮，金币 sink 显性化）：HUD 常驻按钮一键购买，
 * 每层全塔伤害/熔炉产出 +15%，造价 90×1.45^层，无上限。 */
export const GLOBAL_OVERCHARGE_DMG_PER_STACK = 0.1; // 第七轮：乘法复利 1.1^层（18%实测trivial化）
export function globalOverchargeMult(stacks: number): number {
  return Math.pow(1 + GLOBAL_OVERCHARGE_DMG_PER_STACK, stacks);
}
export function globalOverchargeCost(stacks: number): number {
  return Math.round(45 * Math.pow(1.32, stacks)); // r9: 45/59/78/103/136/180
}
/** 第七轮 Boss 后补给：清第10波 +80 金（全员），喘息期把钱转成构筑再进12-13波。 */
export const BOSS_CLEAR_SUPPLY_GOLD = 80;
/** r8 后期翻盘窗口：清16波共鸣二次触发（待命制，交战才烧）；清18波核心修复+3（不超上限）。 */
export const RESONANCE_RENEW_WAVE = 16;
export const RESONANCE_RENEW_WAVES = [10, 16]; // r10: 清10波共鸣续杯，9–12波压迫期共鸣是救命按钮（非顺风加成）
export const LATE_CORE_REPAIR_WAVE = 17; // r10: 修复前移到清17波，进18波前回血（原清18才修，断崖已过）
export const LATE_CORE_REPAIR_HP = 4;
export const CLEAR17_SUPPLY_GOLD = 80;
export const MID_REPAIR_WAVES = [9, 12]; // r10 危急维修：清9/12波且核心≤40%上限时修+4，≤50%另补给60金，只救落后构筑不喂领先者
export const MID_REPAIR_HP = 4;
export const MID_REPAIR_THRESHOLD = 0.4;
export const MID_REPAIR_SUPPLY_GOLD = 60; // r10: 清17波补给，18波前把钱转成构筑/护甲

/** 第一座专精折扣（r9）：QA 真人三局专精 0 次、死时剩 657–815 金——专精链太贵太晚。
 * 首专精只收原价的 FIRST_SPEC_FRACTION，配合升级链降价，第一座专精总成本
 * （建+L2+L3+首专精）最贵塔种也压到第 5–6 波可负担，共鸣随之在中段必触发。
 * HUD 显示价须同步用 firstSpecCost()（hud 现写死半价，待同步）。 */
export const FIRST_SPEC_FRACTION = 0.25; // r9: 半价->四分之一价（30–50 金）
export function firstSpecCost(base: number): number {
  return Math.ceil(base * FIRST_SPEC_FRACTION);
}

/** 工坊共鸣（2026-12-24 翻盘轮）：第一座专精完成时全塔 +50% 伤害 15 秒（战斗计时）。 */
export const RESONANCE_DAMAGE_MULT = 1.8; // 第七轮：共鸣+80%做真翻盘 // 第六轮：+50%→+65%，共鸣做真翻盘而非锦上添花
export const RESONANCE_SECONDS = 15;

/** 首波节奏（第六轮，QA 首杀约40秒/blind60 0击杀）：第1波布防改有限倒计时自动开波
 * （建造面板打开时画面层暂停布防计时，读面板不烧时间）；第1波敌人出生即预置推进
 * 4 格，入口到弯道塔射程的空走从约7.5秒压到约3.5秒，首杀目标 ≤20 秒（开局起算）。 */
export const FIRST_WAVE_PREP_SECONDS = 15; // 第七轮：读7张建造卡够用（面板打开仍暂停）
export const WAVE1_HEAD_START_CELLS = 5; // 第七轮：抵消布防+5秒，首杀仍≤20秒

/** 防空专精（2026-12-24）：电弧塔/铆钉枪对飞行单位伤害倍率，首局即有防空手段。 */
export const ANTI_AIR_MULT: Partial<Record<TowerKind, number>> = { tesla: 1.6, rivet: 1.4 };

/** 中段热区（2026-12-24）：下半内圈地块（列2–9、行5–6）建塔 +20% 伤害，分散第一走廊火力。 */
export const HEAT_DMG_MULT = 1.2;
export function isHeatCell(col: number, row: number): boolean {
  return col >= 2 && col <= 9 && row >= 5 && row <= 6;
}

/** 前期压迫曲线（2026-12-24 好玩轮）：1–9 波 HP 额外倍率，认真构筑前期也要漏几只、
 * 核心掉到 15 上下，第 10 波翻盘才有反差；10 波起回落到 1，翻盘点成型。下标=波次-1。 */
export const EARLY_PRESSURE = [1, 1.06, 1.18, 1.36, 1.46, 1.54, 1.58, 1.66, 1.58, 1.18, 1.24, 1.38]; // r10: 压迫延到8–12波，峰在8/9/12，11波芯片漏怪不设墙

/** 后期压力（r9）：中段摊平的难度挪到 16 波后，认真构筑胜率带不破、次优真人能活到中后期。
 * 首局在 firstRunHpFactor 内等比抵消，首局曲线不变。 */
export function latePressure(wave: number): number {
  if (wave >= 20) return 1.4; // r10: 逐波摊死波，16软化、17/18承接、19/20收尾
  if (wave === 19) return 1.34;
  if (wave === 18) return 1.68;
  if (wave === 17) return 1.62;
  if (wave === 16) return 1.44;
  if (wave === 15) return 1.48;
  if (wave === 14) return 1.2;
  if (wave === 13) return 1.14;
  return 1;
} // r8: 4-8逐步加压，核心中位落12-15 // r8: 4-8波逐步加压无凹口，地面血量堆下调、压迫改由4-9波黄蜂/疾行芯片漏怪承担（不开门也漏，机器人核心中位回12-15）

export const ALL_TOWERS: TowerKind[] = ['rivet', 'mortar', 'cryo', 'tesla', 'sniper', 'furnace', 'beacon'];
export const STARTER_TOWERS: TowerKind[] = ['rivet', 'mortar', 'cryo', 'tesla']; // 2026-12-24：电弧塔首局解锁，防空不锁
export const BOSS_KINDS: EnemyKind[] = ['juggernaut', 'rustKing'];

/** 首局保底（2026-12-24 第五轮）：新存档第 1 局（仅起始 4 塔、无电弧/信标/熔炉/狙击）
 * 原胜率 0%、死波中位 16，Boss 波无希望。首局专属：核心 +6、起始金 +50、
 * 敌人 HP 曲线下调（4–9 波 ×0.92→19 波 ×0.42、20 波 ×0.45，Boss 本体再 ×0.8）、清 9/14/16 波各补给 +150。
 * 非首局（全塔解锁）数值不变，认真构筑胜率带不受影响。 */
export const FIRST_RUN_CORE_BONUS = 5; // r9: 6->5，专精链降价后首局回收 // 第六轮收紧：30→26 血，乱建要漏怪掉血
export const FIRST_RUN_GOLD_BONUS = 40; // r9: 50->40 // 第六轮收紧：起始 240→210 金
export const FIRST_RUN_SUPPLY_GOLD = 100; // r9: 125->100 // r8: 120->125 // 第六轮收紧：后期补给 150→120（110实测首局通关25.3%贴下限）
export const FIRST_RUN_SUPPLY_WAVES = [9, 14, 16];
/** 首局前 60 秒大场面（第五轮追加）：前三波密度翻倍+精英/分裂提前登场，
 * 击杀节奏与金币爆发拉满；清 1/2 波各 +20 早期补给，过载冷却首局 90→60 秒，
 * 第一座专精免费——共鸣/技能在首分钟内都摸得到。非首局波次表不变。 */
export const FIRST_RUN_EARLY_SUPPLY: Record<number, number> = { 1: 20, 2: 20 };
export const FIRST_RUN_OVERLOAD_CD_MULT = 0.67;
/** 前三波加密怪的赏金打折：场面拉满但不雪崩经济（否则首局胜率 trivial 化）。 */
export const FIRST_RUN_EARLY_BOUNTY_MULT = 0.65; // 第六轮：首分钟金币爆发可感（原0.45太 stingy），雪崩靠后期曲线回收
export const FIRST_RUN_EARLY_WAVES: Record<number, WaveBalance> = {
  1: { interval: 0.36, groups: [
    { kind: 'scrapper', count: 10 },
    { kind: 'scrapper', count: 1, eliteCount: 1 }, // 小精英压阵，首分钟就有大目标
    { kind: 'scrapper', count: 5 },
  ] },
  2: { interval: 0.42, groups: [
    { kind: 'scrapper', count: 14 }, { kind: 'runner', count: 8 },
  ] },
  3: { interval: 0.5, groups: [
    { kind: 'splitter', count: 4 }, // 分裂提前：死亡爆三只，溅射/连锁爽感提前兑现
    { kind: 'scrapper', count: 12 }, { kind: 'runner', count: 6 },
  ] },
};
export function firstRunHpFactor(wave: number, kind: EnemyKind): number {
  // 第六轮收紧（首局通关率 43.7%→目标 25–40%）：前两波血量让步保首杀爽点，
  // 中后期曲线整体回收，张力回来；Boss 本体仍额外让一档保留赢的希望。
  let f: number;
  // r9: 专精链/出口降价后首局通关74.7%，曲线整体回收（前两波仍让步保首杀）
  if (wave <= 2) f = 0.85;
  else if (wave === 3) f = 0.95;
  else if (wave <= 8) f = 1.14;
  else if (wave === 9) f = 1.12; // r10 首局回收续杯/维修强度
  else if (wave === 10) f = 1.05;
  else if (wave >= 20) f = 1.32;
  else if (wave === 11) f = 1.32;
  else f = 1.52 - (wave - 11) * 0.02; // r10 12波1.50 -> 19波1.36，首局通关回收到25–40%
  const midComp = [1.0, 1.0, 1.05, 1.05, 1.10][wave - 8]; // r10 首局8–12波压迫补偿（构成芯片不抵消）
  if (midComp) f /= midComp;
  f *= Math.pow(1.262 / 1.295, wave - 1); // r8/r9 hpBase补偿
  f /= latePressure(wave); // r9 后期加压只压非首局，首局曲线不变
  if (kind === 'juggernaut' || kind === 'rustKing') f *= 0.95;
  return f;
}

/** 后期金币出口（2026-12-24 第五轮）：全塔过载百分比之外加三个真决策出口。 */
/** ①核心护甲：每层核心上限+4 并回复 4（保命 vs 火力），造价 220×1.8^层，上限 4 层。 */
export const CORE_PLATING_HP = 4;
export const CORE_PLATING_CAP = 8; // r8: 上限6->8，后期闲钱有处去
export function corePlatingCost(stacks: number): number {
  return Math.round(50 * Math.pow(1.4, stacks)); // r9: 50/70/98/137/192/269/377/527
}
/** ②蒸汽过载强化分支：一次性 320 金二选一——duration 持续 10→16 秒 / rapid 冷却 90→45 秒。 */
export const OVERLOAD_BRANCH_COST = 120; // r9: 150->120
export const OVERLOAD_BRANCH_DURATION_BONUS = 6;
export const OVERLOAD_BRANCH_RAPID_CD_MULT = 0.5;
/** ③赏金下注：布防期押 120 金，下一波敌人 HP+22%、赏金×1.6（贪 vs 稳），每波至多一次。 */
export const WAGER_COST = 50; // r9: 60->50
export const WAGER_HP_MULT = 1.22;
export const WAGER_BOUNTY_MULT = 1.5; // r8: 1.6->1.5 防下注雪崩囤金
