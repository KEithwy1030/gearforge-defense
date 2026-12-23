// i18n 框架：中英双语。初值判定：?lang= 参数 > localStorage 已存选择 >
// 域名含 crazygames 默认英文、其他域名默认中文。切换广播事件，
// DOM HUD 与 Phaser 场景都订阅 onLanguageChange 重渲染文案。
// 玩法文案等 DESIGN.md 契约后往字典里加键，en/zh 必须同键（类型强制）。

export type Lang = 'en' | 'zh';

const LANG_KEY = 'gearforge-defense:lang';
export const LANGUAGE_CHANGE_EVENT = 'gearforge:languagechange';

const en = {
  title: 'Gearforge Defense',
  subtitle: 'Build. Upgrade. Hold the line.',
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
  wave: 'Wave {n}',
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
} as const;

export type I18nKey = keyof typeof en;

const zh: Record<I18nKey, string> = {
  title: '发条工坊防线',
  subtitle: '建造 · 升级 · 守住防线',
  start: '开始防守',
  settings: '设置',
  howToPlay: '玩法说明',
  language: '语言',
  sound: '声音',
  music: '音乐',
  sfx: '音效',
  on: '开',
  off: '关',
  close: '关闭',
  back: '返回',
  pause: '暂停',
  resume: '继续',
  restart: '重新开始',
  quit: '回到标题',
  wave: '第 {n} 波',
  gold: '金币',
  lives: '生命',
  score: '分数',
  best: '最佳',
  victory: '胜利！',
  defeat: '熔炉已陷落',
  settlement: '战斗结算',
  wavesSurvived: '守住波数：{n}',
  kills: '击杀：{n}',
  share: '分享',
  shareReward: '分享得奖励',
  shareText: '我在《发条工坊防线》守住了 {n} 波，你能超过我吗？',
  copied: '链接已复制！',
  shareCancelled: '已取消分享，未发放奖励。',
  manualCopy: '请手动复制链接：',
  revive: '复活',
  reviveDesc: '恢复生命继续战斗，每局一次。',
  watchAdRevive: '看广告复活',
  doubleReward: '奖励翻倍',
  watchAdDouble: '看广告翻倍',
  noThanks: '不用了',
  unlocks: '解锁',
  achievements: '成就',
  locked: '未解锁',
  unlocked: '已解锁！',
  upgrade: '升级',
  sell: '出售',
  build: '建造',
  nextWave: '下一波',
  callEarly: '提前召唤（+{n} 金币）',
  speed: '速度',
  comingSoon: '敬请期待',
  loading: '加载中…',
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

/** 订阅语言切换；返回取消订阅函数。 */
export function onLanguageChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// 初值同步到 <html lang>（不触发事件）
document.documentElement.lang = current === 'zh' ? 'zh-CN' : 'en';
