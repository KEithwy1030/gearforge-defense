// 数值表：DESIGN.md 第 1/2/3/4/6/8 节全部数字的数据化。
// 调参只改本文件并同步改 DESIGN.md 对应行注明日期（调参旋钮：hpBase / startGold）。
import type { BalanceTable, EnemyKind, MapId, TowerKind } from './types';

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
  startGold: 160, // 2026-12-24 好玩轮：起始金收紧，前期构筑更紧 // 调参旋钮②（180±20）
  coreHp: 20,
  prepSeconds: 15,
  earlyCallGoldPerSec: 2,
  earlyCallCap: 30,
  interestRate: 0.02, // 2026-12-24 好玩轮：利息再压，治后期金币溢出
  interestCap: 10,
  gateCloseCost: 0, // 关门免费，鼓励试开捷径
  gateCooldownSeconds: 5,
  gateBountyBonusPerGate: 0.3, // 2026-12-24 第四轮：双门+80%雪崩（赏金中位3025），改递减 第一扇+30%
  gateBountyBonusSecondGate: 0.15, // 第二扇追加+15%（双开合计+45%）
  gateOpenCost: { A: 100, B: 160 }, // 首次开门费，治第1波双开白嫖；关门/重开免费
  sellRate: 0.7,
  furnaceSellRate: 0.5,
  furnaceCap: 3,
  obstacleCount: 10,
  hpBase: 1.244, // 第四轮：捷径赏金递减+开门费后回收难度 // 2026-12-24 翻盘轮上调（爆发加强后回收胜率） // 调参旋钮①：2026-12-24 好玩轮（过载加强+防空+热区）后上调，机器人复验见 DESIGN 修复轮记录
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
      levels: [T(50, 8, 2.0, 2.6), T(40, 12, 2.2, 2.7), T(70, 17, 2.4, 2.8)], // 2026-12-24 翻盘轮：铆钉伤害上调
      specA: T(120, 15, 4.8, 2.8), // 双管：分打两个目标（打群）
      specB: T(120, 34, 2.0, 2.8), // 穿甲弹：无视护甲，20% 暴击×3（打甲/Boss）
    },
    mortar: {
      levels: [ // 2026-12-24 翻盘轮：迫击炮削溅射+涨价，治单塔最优解
        T(100, 20, 0.5, 3.4, { splashRadius: 0.88 }),
        T(70, 33, 0.55, 3.5, { splashRadius: 0.98 }),
        T(110, 54, 0.6, 3.6, { splashRadius: 1.08 }),
      ],
      specA: T(160, 19, 0.55, 3.6, { splashRadius: 1.42 }), // 集束弹 4×21（打群覆盖）
      specB: T(160, 76, 0.5, 3.6, { splashRadius: 1.08 }), // 震荡弹：眩晕 1.0 秒（控场保命）
    },
    cryo: {
      levels: [
        T(60, 6, 1.5, 2.4, { slowPct: 0.35, slowSeconds: 1.5 }),
        T(50, 9, 1.7, 2.5, { slowPct: 0.45, slowSeconds: 1.5 }),
        T(80, 14, 2.0, 2.6, { slowPct: 0.55, slowSeconds: 2.0 }),
      ], // 2026-12-24 翻盘轮：霜冻基础易伤+10%（sim 内），专精B 易伤+35%
      specA: T(140, 12, 2.0, 2.6, { slowPct: 0.7, slowSeconds: 2.0 }), // 绝对零度：第 3 发冻结（保命控场）
      specB: T(140, 10, 2.0, 2.6, { slowPct: 0.55, slowSeconds: 2.0 }), // 霜爆标记：易伤 +35%（放大全队）
    },
    tesla: {
      levels: [
        T(100, 17, 1.0, 2.7, { chainCount: 4, chainDecay: 0.72 }),
        T(80, 23, 1.05, 2.8, { chainCount: 5, chainDecay: 0.7 }),
        T(130, 34, 1.15, 2.9, { chainCount: 6, chainDecay: 0.72 }),
      ], // 2026-12-24 翻盘轮：电弧前期伤害/连锁上调，首建电弧能活过第5波；后期衰减回收防一家独大
      specA: T(180, 40, 1.15, 2.9, { chainCount: 8, chainDecay: 0.82 }), // 超导（打群/防空）
      specB: T(180, 30, 1.2, 2.9, { chainCount: 5, chainDecay: 0.75 }), // 静电爆裂：5层引爆120（打堆叠/精英）
    },
    sniper: {
      levels: [T(110, 75, 0.35, 4.6), T(90, 125, 0.38, 4.9), T(150, 220, 0.42, 5.2)], // 2026-12-24 翻盘轮：狙击每4发暴击×2.5（sim内）
      specA: T(200, 220, 0.42, 5.2), // 穿透轨（打直线群）
      specB: T(200, 220, 0.42, 5.2), // 处决：30%以下斩杀（打Boss/精英）
    },
    furnace: {
      levels: [
        T(80, 0, 0, 0, { payout: 12 }),
        T(70, 0, 0, 0, { payout: 22 }),
        T(110, 0, 0, 0, { payout: 38 }),
      ],
      specA: T(150, 0, 0, 0, { payout: 38 }), // 复利熔炉：利息 6%/上限 30
      specB: T(150, 75, 0.7, 3.2, { splashRadius: 1.2 }), // 熔渣炮：停产转火力（2026-12-24 加强）
    },
    beacon: {
      levels: [
        T(90, 0, 0, 0, { auraRadius: 2.2, auraFireRatePct: 0.15 }),
        T(80, 0, 0, 0, { auraRadius: 2.4, auraFireRatePct: 0.25 }),
        T(120, 0, 0, 0, { auraRadius: 2.6, auraFireRatePct: 0.35, auraDamagePct: 0.1 }),
      ],
      specA: T(160, 0, 0, 0, { auraRadius: 2.8, auraFireRatePct: 0.35, auraDamagePct: 0.1, auraRangePct: 0.15 }), // 战鼓
      specB: T(160, 0, 0, 0, { auraRadius: 3.0, auraFireRatePct: 0.25 }), // 脉冲信标
    },
  },
  enemies: {
    scrapper: { hp: 30, speed: 1.0, bounty: 5, leakDamage: 1 },
    runner: { hp: 20, speed: 1.9, bounty: 5, leakDamage: 1 }, // 2026-12-24 疾行提速
    plated: { hp: 140, speed: 0.62, bounty: 12, leakDamage: 2, armor: 3 },
    wasp: { hp: 32, speed: 1.15, bounty: 7, leakDamage: 1, flying: true }, // 2026-12-24 防空轮降速降血
    splitter: { hp: 70, speed: 0.85, bounty: 8, leakDamage: 1 },
    mender: { hp: 90, speed: 0.8, bounty: 14, leakDamage: 1 },
    aegis: { hp: 80, speed: 0.8, bounty: 14, leakDamage: 2, shield: 60 },
    bomber: { hp: 55, speed: 1.15, bounty: 10, leakDamage: 3 },
    summoner: { hp: 220, speed: 0.55, bounty: 25, leakDamage: 3 },
    juggernaut: { hp: 860, speed: 0.55, bounty: 150, leakDamage: 5 },
    rustKing: { hp: 550, speed: 0.45, bounty: 400, leakDamage: 10 }, // 2026-12-24 降血摊死波
  },
  // 20 波写死（DESIGN 4.3）。组内顺序即生成顺序。
  waves: [
    { interval: 0.9, groups: [{ kind: 'scrapper', count: 8 }] },
    { interval: 0.85, groups: [{ kind: 'scrapper', count: 12 }] },
    { interval: 0.8, groups: [{ kind: 'scrapper', count: 10 }, { kind: 'runner', count: 9 }] }, // 2026-12-24 前期加压
    { interval: 0.65, groups: [{ kind: 'scrapper', count: 16 }, { kind: 'runner', count: 14 }] },
    { interval: 0.85, groups: [{ kind: 'plated', count: 3 }, { kind: 'scrapper', count: 16 }] },
    { interval: 0.42, groups: [{ kind: 'runner', count: 24 }, { kind: 'scrapper', count: 6 }] },
    { interval: 0.8, groups: [{ kind: 'wasp', count: 8 }, { kind: 'scrapper', count: 10 }] },
    { interval: 0.6, groups: [{ kind: 'plated', count: 5 }, { kind: 'runner', count: 16 }, { kind: 'wasp', count: 6 }] },
    { interval: 0.75, groups: [{ kind: 'splitter', count: 7 }, { kind: 'scrapper', count: 22 }] },
    { interval: 0.95, groups: [{ kind: 'juggernaut', count: 1 }, { kind: 'runner', count: 6 }, { kind: 'scrapper', count: 10 }] },
    { interval: 0.5, groups: [{ kind: 'mender', count: 3 }, { kind: 'plated', count: 3 }, { kind: 'scrapper', count: 20 }, { kind: 'runner', count: 12 }] },
    { interval: 0.72, groups: [{ kind: 'plated', count: 5 }, { kind: 'wasp', count: 9 }, { kind: 'splitter', count: 5 }] },
    { interval: 0.68, groups: [{ kind: 'aegis', count: 6 }, { kind: 'runner', count: 16 }] },
    { interval: 0.4, groups: [{ kind: 'scrapper', count: 30 }, { kind: 'runner', count: 20 }] },
    { interval: 0.8, groups: [{ kind: 'bomber', count: 6 }, { kind: 'plated', count: 5 }, { kind: 'wasp', count: 6 }, { kind: 'splitter', count: 3 }] }, // 2026-12-24：16波峰值前摊到15波
    { // 2026-12-24 翻盘轮：16波再削峰（去精英重甲、维修蛛-1），压力摊到17–19，治单波集中死亡
      interval: 0.95,
      groups: [
        { kind: 'splitter', count: 2 },
        { kind: 'mender', count: 2 },
        { kind: 'plated', count: 3 },
      ],
    },
    { interval: 0.55, groups: [{ kind: 'summoner', count: 4, eliteCount: 2 }, { kind: 'scrapper', count: 24 }, { kind: 'wasp', count: 12 }] },
    { interval: 0.45, groups: [{ kind: 'aegis', count: 14, eliteCount: 3 }, { kind: 'bomber', count: 15 }, { kind: 'runner', count: 30 }] },
    {
      interval: 0.5,
      groups: [
        { kind: 'summoner', count: 4, eliteCount: 1 }, { kind: 'wasp', count: 12 },
        { kind: 'runner', count: 21 }, { kind: 'plated', count: 5 },
      ],
    },
    { interval: 0.9, groups: [{ kind: 'rustKing', count: 1 }] }, // 阶段召唤由 Boss 本体产生
  ],
};

/** 塔过载（金币 sink，2026-12-24 好玩轮加强）：可重复购买，每层 +20% 伤害/产出/光环，造价 55×1.55^层。 */
export const OVERCHARGE_DMG_PER_STACK = 0.2;
export function overchargeCost(stacks: number): number {
  return Math.round(55 * Math.pow(1.55, stacks));
}

/** 全塔过载（2026-12-24 翻盘轮，金币 sink 显性化）：HUD 常驻按钮一键购买，
 * 每层全塔伤害/熔炉产出 +15%，造价 100×1.55^层，无上限。 */
export const GLOBAL_OVERCHARGE_DMG_PER_STACK = 0.15;
export function globalOverchargeCost(stacks: number): number {
  return Math.round(100 * Math.pow(1.55, stacks));
}

/** 工坊共鸣（2026-12-24 翻盘轮）：第一座专精完成时全塔 +50% 伤害 15 秒（战斗计时）。 */
export const RESONANCE_DAMAGE_MULT = 1.5;
export const RESONANCE_SECONDS = 15;

/** 防空专精（2026-12-24）：电弧塔/铆钉枪对飞行单位伤害倍率，首局即有防空手段。 */
export const ANTI_AIR_MULT: Partial<Record<TowerKind, number>> = { tesla: 1.6, rivet: 1.4 };

/** 中段热区（2026-12-24）：下半内圈地块（列2–9、行5–6）建塔 +20% 伤害，分散第一走廊火力。 */
export const HEAT_DMG_MULT = 1.2;
export function isHeatCell(col: number, row: number): boolean {
  return col >= 2 && col <= 9 && row >= 5 && row <= 6;
}

/** 前期压迫曲线（2026-12-24 好玩轮）：1–9 波 HP 额外倍率，认真构筑前期也要漏几只、
 * 核心掉到 15 上下，第 10 波翻盘才有反差；10 波起回落到 1，翻盘点成型。下标=波次-1。 */
export const EARLY_PRESSURE = [1, 1.08, 1.22, 1.38, 1.52, 1.66, 1.78, 1.35, 1.85]; // 2026-12-24 翻盘轮：4-6波略降，电弧/铆钉首建不暴毙

export const ALL_TOWERS: TowerKind[] = ['rivet', 'mortar', 'cryo', 'tesla', 'sniper', 'furnace', 'beacon'];
export const STARTER_TOWERS: TowerKind[] = ['rivet', 'mortar', 'cryo', 'tesla']; // 2026-12-24：电弧塔首局解锁，防空不锁
export const BOSS_KINDS: EnemyKind[] = ['juggernaut', 'rustKing'];
