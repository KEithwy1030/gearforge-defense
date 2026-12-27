// i18n 框架：中英双语。初值判定：?lang= 参数 > localStorage 已存选择 >
// 域名含 crazygames 默认英文、其他域名默认中文。切换广播事件，
// DOM HUD 与 Phaser 场景都订阅 onLanguageChange 重渲染文案。
// 玩法文案等 DESIGN.md 契约后往字典里加键，en/zh 必须同键（类型强制）。

export type Lang = 'en' | 'zh';

const LANG_KEY = 'gearforge-defense:lang';
export const LANGUAGE_CHANGE_EVENT = 'gearforge:languagechange';

const en = {
  title: 'Gearforge Defense',
  subtitle: 'Build towers. Hold 20 waves.',
  start: 'Start Defense',
  settings: 'Settings',
  howToPlay: 'How to Play',
  language: 'Language',
  sound: 'Sound',
  music: 'Music',
  sfx: 'Effects',
  on: 'On',
  off: 'Off',
  close: 'Close',
  back: 'Back',
  pause: 'Pause',
  resume: 'Resume',
  restart: 'Restart',
  quit: 'Quit to Title',
  wave: 'Wave {n}/20',
  gold: 'Gold',
  lives: 'Lives',
  score: 'Score',
  best: 'Best',
  victory: 'Victory!',
  defeat: 'The forge has fallen',
  settlement: 'Battle Report',
  wavesSurvived: 'Waves survived: {n}',
  kills: 'Kills: {n}',
  share: 'Share',
  shareReward: 'Share for a reward',
  shareText: 'I held the line for {n} waves in Gearforge Defense. Can you beat me?',
  copied: 'Link copied!',
  shareCancelled: 'Share cancelled — no reward.',
  manualCopy: 'Copy this link manually:',
  revive: 'Revive',
  reviveDesc: 'Restore lives and keep fighting — once per run.',
  watchAdRevive: 'Watch ad to revive',
  doubleReward: 'Double rewards',
  watchAdDouble: 'Watch ad to double',
  noThanks: 'No thanks',
  unlocks: 'Unlocks',
  achievements: 'Achievements',
  locked: 'Locked',
  unlocked: 'Unlocked!',
  upgrade: 'Upgrade',
  sell: 'Sell',
  build: 'Build',
  nextWave: 'Next Wave',
  callEarly: 'Call wave early (+{n} gold)',
  speed: 'Speed',
  comingSoon: 'Coming soon',
  loading: 'Loading…',
  coreShop: 'Forge Coin Shop',
  modeSelect: 'Mode & Map',
  shopBalance: 'Forge coins: {n}',
  shopHint: 'Spend forge coins to unlock early — usable next run. Or finish runs to unlock free.',
  shopBuy: 'Buy · {n} coins',
  shopNeed: 'Need {n} more coins',
  shopOwned: 'Owned',
  shopBought: 'Unlocked! Usable next run.',
  shopBoughtRelic: 'Unlocked & equipped for next run!',
  shopBoughtMap: 'Map unlocked & selected!',
  relicSlot2: 'Relic Slot 2',
  relicSlot2Desc: 'Equip a second relic every run. One-time purchase.',
  relicSlot2Owned: 'Slot 2 open — equip in Relics tab',
  collection: 'Collection {a}/{b}',
  shopTab: 'Coin Shop',
  collectionTab: 'Collection',
  equip: 'Equip',
  equipSlot1: 'Slot 1',
  equipSlot2: 'Slot 2',
  equippedSlot: 'Equipped · Slot {n}',
  relicSlots: 'Equipped: {a} + {b}',
  relicSlotLocked: 'Slot 2 locked ({n} coins in Coin Shop)',
  emptySlot: 'empty',
  achievementReward: '+{n} coins',
  achievementClaimed: 'Reward paid',
  coresBreakdown: 'Forge coins: battle {a} + leftover {g}g → {b} (10g = 1 coin, cap {cap}){ach} = {total}',
  coresAchPart: ' + achievements {n}',
  equipAndRestart: 'Equip & play again',
  tryItRestart: 'Play again to use it',
  featDone: 'Feat complete',
  resonance: 'Resonance',
  resonanceCharges: '×{n}',
  resonanceReady: 'Manual card: tap +80% · 12s',
  resonanceTap: 'Tap to play',
  resonanceDeepTap: 'PLAY NOW!',
  resonanceGained: 'Resonance card +1!',
  resonanceEffect: '+80% dmg · 12s',
  resonancePlayNow: 'Play it now! Slow + damage',
  resonanceCoach: 'Pressed? Tap here to play the card',
  resonanceFull: 'Resonance cards full (2/2)',
  resonanceActive: 'Active {n}s',
  resonanceEmpty: 'No card — first spec / clear wave 10·16 grants one',
  resonanceDeep: 'DEEP PRESSURE 5+ — play card!',
  resonanceFired: 'Resonance card played! +80% · 12s',
  saveGoal: 'Save goal: {name} {cost}g · need {n} more',
  saveGoalReady: 'Big buy ready: {name} {cost}g',
  leftoverChip: 'Leftover gold → {n}/{cap} coins at settlement',
  mapLockedHow: '{name} · {how}',
  pressureDeep: 'DEEP PRESSURE — enemies at the core!',
  coreCritical: 'CORE CRITICAL {n}/{max}',
  desperateOverload: 'DESPERATE OVERLOAD!',
  desperateResonance: 'DESPERATE RESONANCE!',
  comebackClear: 'DESPERATE COUNTER-KILL!',
  bossDown: 'BOSS DOWN!',
  settlementDesperate: 'Desperate counter-kills: {n}',
  settlementNextGap: 'Next unlock: {name} — {n} more run(s)',
  settlementNextDone: 'All run unlocks collected',
} as const;

export type I18nKey = keyof typeof en;

const zh: Record<I18nKey, string> = {
  title: '发条工坊防线',
  subtitle: '建塔挡怪 · 守住 20 波',
  start: '启局守枢',
  settings: '调理',
  howToPlay: '守局须知',
  language: '言语',
  sound: '声响',
  music: '乐声',
  sfx: '响动',
  on: '开',
  off: '关',
  close: '收起',
  back: '退回',
  pause: '暂歇',
  resume: '续战',
  restart: '重开一局',
  quit: '回到标题屏',
  wave: '第 {n}/20 波',
  gold: '金币',
  lives: '气血',
  score: '分数',
  best: '最佳',
  victory: '大捷！',
  defeat: '机关枢已停转',
  settlement: '战后收局',
  wavesSurvived: '守住波数：{n}',
  kills: '斩获：{n}',
  share: '分享',
  shareReward: '分享得赏赐',
  shareText: '我在《发条工坊防线》守住了 {n} 波，你能超过我吗？',
  copied: '链接已复制！',
  shareCancelled: '没分享成，未发放赏赐。',
  manualCopy: '请手动复制链接：',
  revive: '续命',
  reviveDesc: '请人援手：看完一则广告或分享给朋友，机关枢回8点、场上荡平、补100金，每局1次。没看完/取消不续命。',
  watchAdRevive: '请人援手（看广告）续命',
  doubleReward: '赏赐双倍',
  watchAdDouble: '请人援手（看广告）领双枢币',
  noThanks: '不用了',
  unlocks: '启封',
  achievements: '功名册',
  locked: '未启封',
  unlocked: '已启封！',
  upgrade: '进阶',
  sell: '拆卖',
  build: '营造',
  nextWave: '下一波',
  callEarly: '提前召唤（+{n} 金币）',
  speed: '疾缓',
  comingSoon: '敬请期待',
  loading: '备战中…',
  coreShop: '枢币铺子',
  modeSelect: '局式与舆图',
  shopBalance: '枢币：{n}',
  shopHint: '花枢币提前启封，下一局就能用；多打几局也可免费启封。枢币是局外钱，机关枢是棋盘右下那座红灯楼。',
  shopBuy: '买·{n}枢币',
  shopNeed: '还差{n}枢币',
  shopOwned: '已入藏',
  shopBought: '已启封！下一局就能用。',
  shopBoughtRelic: '已启封并佩带，下一局生效！',
  shopBoughtMap: '舆图已启封并选定！',
  relicSlot2: '遗物第2匣',
  relicSlot2Desc: '每局多佩带一件遗物。一次买断。',
  relicSlot2Owned: '第2匣已开——去遗物页佩带',
  collection: '收藏 {a}/{b}',
  shopTab: '枢币铺子',
  collectionTab: '收藏图鉴',
  equip: '佩带',
  equipSlot1: '匣一',
  equipSlot2: '匣二',
  equippedSlot: '已佩带 · 匣{n}',
  relicSlots: '已佩带：{a} + {b}',
  relicSlotLocked: '第2匣未开（枢币铺子 {n} 枢币）',
  emptySlot: '空',
  achievementReward: '赏 {n} 枢币',
  achievementClaimed: '赏赐已发',
  coresBreakdown: '枢币：战中得 {a}，余金 {g} 金折 {b} 枢币（10金折1枢币，至多{cap}）{ach}，共 {total} 枢币',
  coresAchPart: '，功名赏 {n} 枢币',
  equipAndRestart: '佩带并再来一局',
  tryItRestart: '再来一局试锋',
  featDone: '功名已达成',
  resonance: '共鸣牌',
  resonanceCharges: '×{n}',
  resonanceReady: '自己点牌：杀伤涨80% · 12秒',
  resonanceTap: '点我打出',
  resonanceDeepTap: '现在放！',
  resonanceGained: '共鸣牌 +1！',
  resonanceEffect: '杀伤涨80% · 12秒',
  resonancePlayNow: '现在放！全场滞行+增伤',
  resonanceCoach: '被压时点这里打牌',
  resonanceFull: '共鸣牌已满（2张）',
  resonanceActive: '生效中 {n}秒',
  resonanceEmpty: '没牌——第1座绝学、清第10与16波发牌',
  resonanceDeep: '深压≥5！打牌翻盘',
  resonanceFired: '共鸣牌打出！杀伤涨80% · 12秒',
  saveGoal: '攒钱目标：{name} {cost}金 · 还差 {n}',
  saveGoalReady: '已攒够：{name} {cost}金',
  leftoverChip: '余金折{n}枢币',
  mapLockedHow: '{name} · {how}',
  pressureDeep: '深压！敌人逼到机关枢了',
  coreCritical: '机关枢危急 {n}/{max}',
  desperateOverload: '绝境催发！',
  desperateResonance: '绝境共鸣！',
  comebackClear: '绝境反杀！',
  bossDown: '首领斩获！',
  settlementDesperate: '绝境反杀：{n} 次',
  settlementNextGap: '下一件启封：{name}，还差{n}局',
  settlementNextDone: '局数启封已集齐',
};

const DICTS: Record<Lang, Record<I18nKey, string>> = { en, zh };

type Listener = (lang: Lang) => void;
const listeners = new Set<Listener>();

function detectInitial(): Lang {
  // 判定顺序（2026-12-24 老k定）：?lang= 参数 > localStorage 已存选择 >
  // 域名含 crazygames 默认英文（CrazyGames 声明项），其他域名默认中文。
  try {
    const param = new URLSearchParams(location.search).get('lang');
    if (param === 'en' || param === 'zh') {
      try { localStorage.setItem(LANG_KEY, param); } catch { /* 存不了不阻塞 */ }
      return param;
    }
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    /* localStorage/URL 不可用时落到域名默认 */
  }
  return location.hostname.toLowerCase().includes('crazygames') ? 'en' : 'zh';
}

let current: Lang = detectInitial();

export function getLanguage(): Lang {
  return current;
}

/** 翻译；vars 替换 {name} 占位。缺键回退英文，再缺回退键名本身。 */
export function t(key: I18nKey, vars?: Record<string, string | number>): string {
  let s: string = DICTS[current][key] ?? en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  }
  return s;
}

export function setLanguage(lang: Lang): void {
  if (lang === current) return;
  current = lang;
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    /* 记住失败不阻塞切换 */
  }
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  for (const fn of listeners) fn(lang);
  window.dispatchEvent(new CustomEvent<Lang>(LANGUAGE_CHANGE_EVENT, { detail: lang }));
}

export function toggleLanguage(): Lang {
  setLanguage(current === 'en' ? 'zh' : 'en');
  return current;
}

/** 订阅言语切换；返回取消订阅函数。 */
export function onLanguageChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// 初值同步到 <html lang>（不触发事件）
document.documentElement.lang = current === 'zh' ? 'zh-CN' : 'en';
