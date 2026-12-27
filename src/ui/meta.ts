// 局外经济目录（复玩轮+绝境轮扩容）：35 项收集的唯一 UI 口径——名称/说明/工坊自出条件/枢币提前价。
// sim 的 UNLOCK_CATALOG 决定 id 集合；本表只管展示与铺子定价，购买=把 id 写进存档 unlocks，
// deriveRunAvailability / 局式 / 舆图判定都读同一份 unlocks，所以买完下一局立刻能用。
import {
  ACHIEVEMENTS, ACHIEVEMENT_GATE_BONUS_GOLD, ACHIEVEMENT_INTEREST_GOLD,
  EVENT_CARDS, RELICS, TOWERS,
} from '../view/contract';

export interface BiText { en: string; zh: string }

export interface MetaItem {
  id: string;
  kind: 'tower' | 'skill' | 'map' | 'difficulty' | 'relic' | 'event' | 'achievement' | 'mode' | 'affix';
  name: BiText;
  desc: BiText; // 买了/启封了变什么（启封即用说明）
  how: BiText; // 工坊自出条件
  price: number | null; // 枢币提前价；null = 不可买（功名册只能打出来）
}

export const RELIC_SLOT2_PRICE = 400;
export const ACHIEVEMENT_CORE_REWARD = 40;
/** 剩余金币折枢币：10 金 = 1 枢币，单局上限 30。 */
export const LEFTOVER_GOLD_PER_CORE = 10;
export const LEFTOVER_CORE_CAP = 30;
export function leftoverCores(gold: number): number {
  return Math.min(LEFTOVER_CORE_CAP, Math.floor(Math.max(0, gold) / LEFTOVER_GOLD_PER_CORE));
}

const tower = (kind: string) => TOWERS.find((t) => t.kind === kind)!;
const relic = (id: string) => RELICS.find((r) => r.id === id)!;
const event = (id: string) => EVENT_CARDS.find((e) => e.id === id)!;
const ach = (id: string) => ACHIEVEMENTS.find((a) => a.id === id)!;
const afterRuns = (n: number): BiText => ({
  en: `Earned after finishing ${n} run(s) — or buy early in the Coin Shop`,
  zh: `守完${n}局工坊自出\n或枢币铺子提前买`,
});

function towerItem(kind: 'sniper' | 'furnace' | 'beacon', price: number): MetaItem {
  const td = tower(kind);
  return {
    id: `tower:${kind}`, kind: 'tower', name: td.name,
    desc: { en: td.desc.en, zh: td.desc.zh.replace('\n', '，') + '。' },
    how: afterRuns(td.unlockRun), price,
  };
}
function relicItem(id: string, price: number): MetaItem {
  const r = relic(id);
  return {
    id: `relic:${id}`, kind: 'relic', name: r.name,
    desc: { en: r.desc.en, zh: r.desc.zh },
    how: afterRuns(r.unlockRun), price,
  };
}
function eventItem(id: string, price: number): MetaItem {
  const e = event(id);
  return {
    id: `event:${id}`, kind: 'event',
    name: { en: `Event: ${e.name.en}`, zh: `机缘牌：${e.name.zh}` },
    desc: {
      en: `Joins the event pool next run. Gain: ${e.gain.en}. Cost: ${e.cost.en}.`,
      zh: `得：${e.gain.zh}。失：${e.cost.zh}。`,
    },
    how: afterRuns(e.unlockRun), price,
  };
}
function achItem(id: string, threshold: BiText): MetaItem {
  const a = ach(id);
  return {
    id, kind: 'achievement', name: a.name,
    desc: {
      en: threshold.en,
      zh: threshold.zh,
    },
    how: { en: 'Earn it in a run — achievements cannot be bought', zh: '局内达成——功名不可购' },
    price: null,
  };
}

/** 与 sim UNLOCK_CATALOG 同集（35 项）。改 sim 目录时同步这里。 */
export const META_CATALOG: MetaItem[] = [
  towerItem('sniper', 60),
  towerItem('furnace', 120),
  towerItem('beacon', 150),
  {
    id: 'skill:arcStrike', kind: 'skill',
    name: { en: 'Call Lightning skill', zh: '引雷诀' },
    desc: { en: 'Tap anywhere: AoE damage + stun. New skill card next run.', zh: '点任意位置，片伤加昏厥。' },
    how: afterRuns(3), price: 90,
  },
  {
    id: 'map:twinFoundry', kind: 'map',
    name: { en: 'Twin Foundry map', zh: '双熔炉舆图' },
    desc: { en: 'Second map, selectable in Mode & Map right away.', zh: '第2幅舆图，在局式里选。' },
    how: { en: 'Earned: win once, reach wave 15, or finish 8 runs — or buy early', zh: '工坊自出：守满20波\n或到15波，或守完8局' },
    price: 180,
  },
  {
    id: 'map:ringworks', kind: 'map',
    name: { en: 'Ringworks map', zh: '环形工坊舆图' },
    desc: { en: 'Third map, selectable in Mode & Map right away.', zh: '第3幅舆图，在局式里选。' },
    how: { en: 'Earned: win Hard, win twice, or reach wave 20 — or buy early', zh: '工坊自出：困难守满\n或守满2次，或到20波' },
    price: 300,
  },
  {
    id: 'difficulty:hard', kind: 'difficulty',
    name: { en: 'Hard difficulty', zh: '困难险级' },
    desc: { en: 'Tougher foes, richer bounty. Selectable in Mode & Map.', zh: '敌人更硬、赏金更肥。' },
    how: { en: 'Earned: win once — or buy early', zh: '工坊自出：守满20波1次' }, price: 120,
  },
  {
    id: 'difficulty:endless', kind: 'difficulty',
    name: { en: 'Endless mode', zh: '无尽局式' },
    desc: { en: 'Past wave 20, how long can the Heartgear turn?', zh: '守过20波后能撑多久？' },
    how: { en: 'Earned: reach wave 20 — or buy early', zh: '工坊自出：打到第20波' }, price: 150,
  },
  {
    id: 'difficulty:overdrive', kind: 'difficulty',
    name: { en: 'Overdrive difficulty', zh: '险境险级' },
    desc: { en: 'The forge at redline: hardest foes, richest bounty.', zh: '最硬的怪、最肥的赏金。' },
    how: { en: 'Earned: win Hard — or buy early', zh: '工坊自出：困难守满' }, price: 250,
  },
  relicItem('relicGold', 70),
  relicItem('relicInterest', 90),
  relicItem('relicGate', 100),
  relicItem('relicCooldown', 110),
  relicItem('relicSell', 90),
  relicItem('relicCore', 120),
  relicItem('relicSpec', 160),
  relicItem('relicSlow', 140),
  eventItem('blackMarket', 80),
  eventItem('doubleShift', 100),
  eventItem('kingsGaze', 130),
  // 功名册阈值与 sim evaluateAchievements 一一对应（>= 口径写死展示，防"差一点以为够了"）
  achItem('achievement:flawless', { en: 'Win a run with 0 leaks.', zh: '守满20波，漏敌为零。' }),
  achItem('achievement:gateGreed', { en: `Earn ${ACHIEVEMENT_GATE_BONUS_GOLD} shortcut bounty in one run.`, zh: '单局捷径赏金满300金。' }),
  achItem('achievement:interest', { en: `Earn ${ACHIEVEMENT_INTEREST_GOLD} interest in one run.`, zh: '单局利钱累计满25金。' }),
  achItem('achievement:fiveSpecs', { en: '5 specialized towers alive at the same time.', zh: '5座绝学塔同时在场。' }),
  achItem('achievement:bossEarlyKill', { en: 'Kill the boss before the first bend.', zh: '首领未过第1个弯道，便被斩获。' }),
  achItem('achievement:endless30', { en: 'Reach wave 30 in Endless.', zh: '无尽局式守满30波。' }),
  {
    id: 'mode:dailySeed', kind: 'mode',
    name: { en: 'Daily Seed challenge', zh: '每日机缘' },
    desc: { en: 'Same map seed for everyone today — compare waves.', zh: '今天全员同一张图，比谁守得久。' },
    how: afterRuns(2), price: 40,
  },
  // 绝境反杀轮扩容 +8：遗物×2 / 功名册×4 / 挑战铭纹×2（保证表延伸到第 18 局）
  relicItem('relicDesperate', 180),
  relicItem('relicEvolution', 220),
  {
    id: 'affix:affixSwift', kind: 'affix',
    name: { en: 'Affix: Swift Rust', zh: '铭纹：疾风锈甲潮' },
    desc: { en: 'Optional challenge: enemy speed +15%, bounty +30%. Toggle in Mode & Map.', zh: '自选险招：敌人走快15%，赏金+30%。' },
    how: afterRuns(13), price: 160,
  },
  {
    id: 'affix:affixElite', kind: 'affix',
    name: { en: 'Affix: Elite Rust', zh: '铭纹：精锐锈甲潮' },
    desc: { en: 'Optional challenge: elites arrive from wave 6, bounty +35%. Toggle in Mode & Map.', zh: '自选险招：精锐第6波提前来，赏金+35%。' },
    how: afterRuns(18), price: 200,
  },
  achItem('achievement:desperateComeback', { en: 'Trigger 4 desperation comebacks in one run.', zh: '单局绝境反杀满4次。' }),
  achItem('achievement:firstEvolution', { en: 'Ascend 1 specialized tower to level 5.', zh: '1座绝学塔升格5级。' }),
  achItem('achievement:richEnd', { en: 'Finish a run holding 320 gold.', zh: '收局余金满320。' }),
  achItem('achievement:lastStand', { en: 'Win with core HP at or below 35% of max.', zh: '机关枢气血剩35%以下时，守满20波。' }),
];

export const metaItem = (id: string): MetaItem | undefined =>
  META_CATALOG.find((m) => m.id === id);

/** 收集进度：35 项里已入藏几项（功名册 id 同时在 unlocks 与 achievements 里，只算一次）。 */
export function collectionCount(unlocks: string[], achievements: string[]): number {
  const have = new Set([...unlocks, ...achievements]);
  return META_CATALOG.filter((m) => have.has(m.id)).length;
}
