// 局外经济目录（复玩轮+绝境轮扩容）：35 项收集的唯一 UI 口径——名称/说明/免费启封条件/机关枢提前价。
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
  how: BiText; // 免费启封条件
  price: number | null; // 机关枢提前价；null = 不可买（功名册只能打出来）
}

export const RELIC_SLOT2_PRICE = 400;
export const ACHIEVEMENT_CORE_REWARD = 40;
/** 剩余金币折机关枢：10 金 = 1 机关枢，单局上限 30。 */
export const LEFTOVER_GOLD_PER_CORE = 10;
export const LEFTOVER_CORE_CAP = 30;
export function leftoverCores(gold: number): number {
  return Math.min(LEFTOVER_CORE_CAP, Math.floor(Math.max(0, gold) / LEFTOVER_GOLD_PER_CORE));
}

const tower = (kind: string) => TOWERS.find((t) => t.kind === kind)!;
const relic = (id: string) => RELICS.find((r) => r.id === id)!;
const event = (id: string) => EVENT_CARDS.find((e) => e.id === id)!;
const ach = (id: string) => ACHIEVEMENTS.find((a) => a.id === id)!;
const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八'];
const afterRuns = (n: number): BiText => ({
  en: `Free after finishing ${n} run(s) — or buy early with cores`,
  zh: `打满${CN_NUM[n] ?? n}局不取分文启封，或先买下`,
});

function towerItem(kind: 'sniper' | 'furnace' | 'beacon', price: number): MetaItem {
  const td = tower(kind);
  return {
    id: `tower:${kind}`, kind: 'tower', name: td.name,
    desc: { en: `${td.desc.en} Buildable from wave 1 next run.`, zh: `${td.desc.zh.replace('\n', '，')}。下一局可建。` },
    how: afterRuns(td.unlockRun), price,
  };
}
function relicItem(id: string, price: number): MetaItem {
  const r = relic(id);
  return {
    id: `relic:${id}`, kind: 'relic', name: r.name,
    desc: { en: `${r.desc.en} Equip it and it applies next run.`, zh: `${r.desc.zh.replace(/。$/, '')}。佩带后下一局生效。` },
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
      zh: `下一局入机缘牌堆。得：${e.gain.zh}。失：${e.cost.zh}。`,
    },
    how: afterRuns(e.unlockRun), price,
  };
}
function achItem(id: string, threshold: BiText): MetaItem {
  const a = ach(id);
  return {
    id, kind: 'achievement', name: a.name,
    desc: {
      en: `${threshold.en} Reward: +${ACHIEVEMENT_CORE_REWARD} forge cores, paid at settlement.`,
      zh: `${threshold.zh.replace(/。$/, '')}。达成赏四十机关枢，收局时发放。`,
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
    desc: { en: 'Tap anywhere: AoE damage + stun. New skill card next run.', zh: '点任意位置，一片杀伤加昏厥。下一局多一张绝技牌。' },
    how: afterRuns(3), price: 90,
  },
  {
    id: 'map:twinFoundry', kind: 'map',
    name: { en: 'Twin Foundry map', zh: '双熔炉舆图' },
    desc: { en: 'Second map, selectable in Mode & Map right away.', zh: '第二幅舆图，买完立刻能在标题屏的局式里选。' },
    how: { en: 'Free: win once, reach wave 15, or finish 8 runs — or buy early', zh: '不取分文：守满二十波一次、打到第十五波，或打满八局；也可先买下' },
    price: 180,
  },
  {
    id: 'map:ringworks', kind: 'map',
    name: { en: 'Ringworks map', zh: '环形工坊舆图' },
    desc: { en: 'Third map, selectable in Mode & Map right away.', zh: '第三幅舆图，买完立刻能在标题屏的局式里选。' },
    how: { en: 'Free: win Hard, win twice, or reach wave 20 — or buy early', zh: '不取分文：困难守满、守满两次，或打到第二十波；也可先买下' },
    price: 300,
  },
  {
    id: 'difficulty:hard', kind: 'difficulty',
    name: { en: 'Hard difficulty', zh: '困难险级' },
    desc: { en: 'Tougher foes, richer bounty. Selectable in Mode & Map.', zh: '敌人更硬、赏金更肥，在标题屏的局式里选。' },
    how: { en: 'Free: win once — or buy early', zh: '不取分文：守满二十波一次；也可先买下' }, price: 120,
  },
  {
    id: 'difficulty:endless', kind: 'difficulty',
    name: { en: 'Endless mode', zh: '无尽局式' },
    desc: { en: 'Past wave 20, how long can the Heartgear turn?', zh: '第二十波之后，机关枢能转多久？' },
    how: { en: 'Free: reach wave 20 — or buy early', zh: '不取分文：打到第二十波；也可先买下' }, price: 150,
  },
  {
    id: 'difficulty:overdrive', kind: 'difficulty',
    name: { en: 'Overdrive difficulty', zh: '险境险级' },
    desc: { en: 'The forge at redline: hardest foes, richest bounty.', zh: '熔炉拉到红线：最硬的怪、最肥的赏金。' },
    how: { en: 'Free: win Hard — or buy early', zh: '不取分文：困难守满；也可先买下' }, price: 250,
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
  achItem('achievement:flawless', { en: 'Win a run with 0 leaks.', zh: '守满二十波，漏敌为零。' }),
  achItem('achievement:gateGreed', { en: `Earn ${ACHIEVEMENT_GATE_BONUS_GOLD} shortcut bounty in one run.`, zh: '单局捷径赏金满三百金。' }),
  achItem('achievement:interest', { en: `Earn ${ACHIEVEMENT_INTEREST_GOLD} interest in one run.`, zh: '单局利钱累计满二十五金。' }),
  achItem('achievement:fiveSpecs', { en: '5 specialized towers alive at the same time.', zh: '五座绝学塔同时在场。' }),
  achItem('achievement:bossEarlyKill', { en: 'Kill the boss before the first bend.', zh: '首领未过第一个弯道，便被斩获。' }),
  achItem('achievement:endless30', { en: 'Reach wave 30 in Endless.', zh: '无尽局式守满三十波。' }),
  {
    id: 'mode:dailySeed', kind: 'mode',
    name: { en: 'Daily Seed challenge', zh: '每日机缘' },
    desc: { en: 'Same map seed for everyone today — compare waves.', zh: '今天全员同一张机缘图，比谁守得久。' },
    how: afterRuns(2), price: 40,
  },
  // 绝境反杀轮扩容 +8：遗物×2 / 功名册×4 / 挑战铭纹×2（保证表延伸到第 18 局）
  relicItem('relicDesperate', 180),
  relicItem('relicEvolution', 220),
  {
    id: 'affix:affixSwift', kind: 'affix',
    name: { en: 'Affix: Swift Rust', zh: '铭纹：疾风锈甲潮' },
    desc: { en: 'Optional challenge: enemy speed +15%, bounty +30%. Toggle in Mode & Map.', zh: '自选险招：敌人走快一成半、赏金多三成，在标题屏的局式里开关。' },
    how: afterRuns(13), price: 160,
  },
  {
    id: 'affix:affixElite', kind: 'affix',
    name: { en: 'Affix: Elite Rust', zh: '铭纹：精锐锈甲潮' },
    desc: { en: 'Optional challenge: elites arrive from wave 6, bounty +35%. Toggle in Mode & Map.', zh: '自选险招：第六波起精锐提前现身、赏金多三成半，在标题屏的局式里开关。' },
    how: afterRuns(18), price: 200,
  },
  achItem('achievement:desperateComeback', { en: 'Trigger 4 desperation comebacks in one run.', zh: '单局绝境反杀满四次。' }),
  achItem('achievement:firstEvolution', { en: 'Ascend 1 specialized tower to level 5.', zh: '一座绝学塔升格五级。' }),
  achItem('achievement:richEnd', { en: 'Finish a run holding 320 gold.', zh: '收局余金满三百二十。' }),
  achItem('achievement:lastStand', { en: 'Win with core HP at or below 35% of max.', zh: '机关枢气血剩三成半以下时，守满二十波。' }),
];

export const metaItem = (id: string): MetaItem | undefined =>
  META_CATALOG.find((m) => m.id === id);

/** 收集进度：35 项里已入藏几项（功名册 id 同时在 unlocks 与 achievements 里，只算一次）。 */
export function collectionCount(unlocks: string[], achievements: string[]): number {
  const have = new Set([...unlocks, ...achievements]);
  return META_CATALOG.filter((m) => have.has(m.id)).length;
}
