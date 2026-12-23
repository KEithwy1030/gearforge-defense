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
  startGold: 180, // 调参旋钮②（180±20）
  coreHp: 20,
  prepSeconds: 15,
  earlyCallGoldPerSec: 2,
  earlyCallCap: 30,
  interestRate: 0.03, // 2026-12-23 QA 修复：利息溢出（整局 297）下调
  interestCap: 15,
  gateCloseCost: 0, // 关门免费，鼓励试开捷径
  gateCooldownSeconds: 5,
  gateBountyBonusPerGate: 0.55, // 2026-12-23 QA 修复：35% 无人开门，提高到 55%
  sellRate: 0.7,
  furnaceSellRate: 0.5,
  furnaceCap: 3,
  obstacleCount: 10,
  hpBase: 1.175, // 调参旋钮①：2026-12-23 QA 修复轮（捷径+55%+经济下调+过载sink）机器人复验 1.16→92.5% 过易，调至 1.175（认真 53%）
  bountyRatePerWave: 0.03, // 2026-12-23 QA 修复：赏金衰减，治后半局金币溢出
  speedRatePerWave: 0.008,
  speedCap: 0.15,
  clearBonusBase: 12,
  clearBonusPerWave: 1,
  eliteHpMult: 3.2,
  eliteBountyMult: 2.5,
  reviveCoreHp: 8,
  reviveGold: 100,
  skills: {
    overload: { cooldown: 45, duration: 6, fireRateMult: 2 },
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
      levels: [T(50, 6, 2.0, 2.6), T(40, 9, 2.2, 2.7), T(70, 14, 2.4, 2.8)],
      specA: T(120, 12, 4.8, 2.8), // 双管：分打两个目标
      specB: T(120, 26, 2.0, 2.8), // 穿甲弹：无视护甲，20% 暴击×3
    },
    mortar: {
      levels: [
        T(90, 26, 0.5, 3.4, { splashRadius: 1.1 }),
        T(70, 42, 0.55, 3.5, { splashRadius: 1.2 }),
        T(110, 70, 0.6, 3.6, { splashRadius: 1.35 }),
      ],
      specA: T(160, 32, 0.55, 3.6, { splashRadius: 1.8 }), // 集束弹 4×32
      specB: T(160, 90, 0.5, 3.6, { splashRadius: 1.35 }), // 震荡弹：眩晕 0.8 秒
    },
    cryo: {
      levels: [
        T(60, 3, 1.5, 2.4, { slowPct: 0.35, slowSeconds: 1.5 }),
        T(50, 5, 1.7, 2.5, { slowPct: 0.45, slowSeconds: 1.5 }),
        T(80, 8, 2.0, 2.6, { slowPct: 0.55, slowSeconds: 2.0 }),
      ],
      specA: T(140, 10, 2.0, 2.6, { slowPct: 0.65, slowSeconds: 2.0 }), // 绝对零度：第 4 发冻结
      specB: T(140, 8, 2.0, 2.6, { slowPct: 0.55, slowSeconds: 2.0 }), // 霜爆标记：易伤 +25%
    },
    tesla: {
      levels: [
        T(100, 14, 0.9, 2.7, { chainCount: 3, chainDecay: 0.7 }),
        T(80, 22, 1.0, 2.8, { chainCount: 4, chainDecay: 0.7 }),
        T(130, 36, 1.1, 2.9, { chainCount: 5, chainDecay: 0.75 }),
      ],
      specA: T(180, 36, 1.1, 2.9, { chainCount: 9, chainDecay: 0.9 }), // 超导
      specB: T(180, 30, 1.2, 2.9, { chainCount: 4, chainDecay: 0.75 }), // 静电爆裂
    },
    sniper: {
      levels: [T(110, 70, 0.35, 4.6), T(90, 120, 0.38, 4.9), T(150, 210, 0.42, 5.2)],
      specA: T(200, 210, 0.42, 5.2), // 穿透轨
      specB: T(200, 210, 0.42, 5.2), // 处决
    },
    furnace: {
      levels: [
        T(80, 0, 0, 0, { payout: 12 }),
        T(70, 0, 0, 0, { payout: 22 }),
        T(110, 0, 0, 0, { payout: 38 }),
      ],
      specA: T(150, 0, 0, 0, { payout: 38 }), // 复利熔炉：利息 6%/上限 30
      specB: T(150, 60, 0.7, 3.2, { splashRadius: 1.2 }), // 熔渣炮：停产转火力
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
    runner: { hp: 20, speed: 1.75, bounty: 5, leakDamage: 1 },
    plated: { hp: 140, speed: 0.62, bounty: 12, leakDamage: 2, armor: 3 },
    wasp: { hp: 36, speed: 1.25, bounty: 7, leakDamage: 1, flying: true },
    splitter: { hp: 70, speed: 0.85, bounty: 8, leakDamage: 1 },
    mender: { hp: 90, speed: 0.8, bounty: 14, leakDamage: 1 },
    aegis: { hp: 80, speed: 0.8, bounty: 14, leakDamage: 2, shield: 60 },
    bomber: { hp: 55, speed: 1.15, bounty: 10, leakDamage: 3 },
    summoner: { hp: 220, speed: 0.55, bounty: 25, leakDamage: 3 },
    juggernaut: { hp: 900, speed: 0.5, bounty: 120, leakDamage: 5 },
    rustKing: { hp: 1800, speed: 0.45, bounty: 400, leakDamage: 10 },
  },
  // 20 波写死（DESIGN 4.3）。组内顺序即生成顺序。
  waves: [
    { interval: 0.9, groups: [{ kind: 'scrapper', count: 8 }] },
    { interval: 0.85, groups: [{ kind: 'scrapper', count: 12 }] },
    { interval: 0.8, groups: [{ kind: 'scrapper', count: 10 }, { kind: 'runner', count: 6 }] },
    { interval: 0.75, groups: [{ kind: 'scrapper', count: 16 }, { kind: 'runner', count: 8 }] },
    { interval: 0.9, groups: [{ kind: 'plated', count: 3 }, { kind: 'scrapper', count: 12 }] },
    { interval: 0.5, groups: [{ kind: 'runner', count: 20 }, { kind: 'scrapper', count: 6 }] },
    { interval: 0.8, groups: [{ kind: 'wasp', count: 8 }, { kind: 'scrapper', count: 10 }] },
    { interval: 0.7, groups: [{ kind: 'plated', count: 3 }, { kind: 'runner', count: 12 }, { kind: 'wasp', count: 6 }] },
    { interval: 0.85, groups: [{ kind: 'splitter', count: 5 }, { kind: 'scrapper', count: 12 }] },
    { interval: 1.2, groups: [{ kind: 'juggernaut', count: 1 }, { kind: 'scrapper', count: 10 }] },
    { interval: 0.6, groups: [{ kind: 'mender', count: 4 }, { kind: 'scrapper', count: 18 }, { kind: 'runner', count: 8 }] },
    { interval: 0.75, groups: [{ kind: 'plated', count: 4 }, { kind: 'wasp', count: 8 }, { kind: 'splitter', count: 4 }] },
    { interval: 0.7, groups: [{ kind: 'aegis', count: 5 }, { kind: 'runner', count: 14 }] },
    { interval: 0.4, groups: [{ kind: 'scrapper', count: 30 }, { kind: 'runner', count: 20 }] },
    { interval: 0.8, groups: [{ kind: 'bomber', count: 6 }, { kind: 'plated', count: 5 }, { kind: 'wasp', count: 6 }] },
    {
      interval: 0.8,
      groups: [
        { kind: 'splitter', count: 4 },
        { kind: 'mender', count: 3, eliteCount: 1 },
        { kind: 'plated', count: 3, eliteCount: 1 },
      ],
    },
    { interval: 0.7, groups: [{ kind: 'summoner', count: 3 }, { kind: 'scrapper', count: 14 }, { kind: 'wasp', count: 10 }] },
    { interval: 0.65, groups: [{ kind: 'aegis', count: 7 }, { kind: 'bomber', count: 7 }, { kind: 'runner', count: 12 }] },
    {
      interval: 0.55,
      groups: [
        { kind: 'summoner', count: 3 }, { kind: 'wasp', count: 12 },
        { kind: 'runner', count: 16 }, { kind: 'plated', count: 5 },
      ],
    },
    { interval: 0.9, groups: [{ kind: 'rustKing', count: 1 }] }, // 阶段召唤由 Boss 本体产生
  ],
};

/** 塔过载（金币 sink，2026-12-23 QA 修复）：可重复购买，每层 +15% 伤害/产出/光环，造价指数递增。 */
export const OVERCHARGE_DMG_PER_STACK = 0.15;
export function overchargeCost(stacks: number): number {
  return Math.round(80 * Math.pow(1.7, stacks));
}

export const ALL_TOWERS: TowerKind[] = ['rivet', 'mortar', 'cryo', 'tesla', 'sniper', 'furnace', 'beacon'];
export const STARTER_TOWERS: TowerKind[] = ['rivet', 'mortar', 'cryo'];
export const BOSS_KINDS: EnemyKind[] = ['juggernaut', 'rustKing'];
