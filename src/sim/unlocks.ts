// 局外解锁链与成就判定（DESIGN 7 节，28 个解锁）。
// 纯函数：场景层在结算时传入存档摘要 + 本局结果，拿回新解锁并写入存档。
// 条件取「局数到达」与「波次/通关提前达成」先到者（7.2）。
import type { Difficulty, RunStats } from './types';

export interface UnlockDef {
  id: string;
  kind: 'tower' | 'skill' | 'map' | 'difficulty' | 'relic' | 'event' | 'achievement' | 'mode';
}

export const UNLOCK_CATALOG: UnlockDef[] = [
  { id: 'tower:tesla', kind: 'tower' },
  { id: 'tower:sniper', kind: 'tower' },
  { id: 'tower:furnace', kind: 'tower' },
  { id: 'tower:beacon', kind: 'tower' },
  { id: 'skill:arcStrike', kind: 'skill' },
  { id: 'map:twinFoundry', kind: 'map' },
  { id: 'map:ringworks', kind: 'map' },
  { id: 'difficulty:hard', kind: 'difficulty' },
  { id: 'difficulty:endless', kind: 'difficulty' },
  { id: 'difficulty:overdrive', kind: 'difficulty' },
  { id: 'relic:relicGold', kind: 'relic' },
  { id: 'relic:relicInterest', kind: 'relic' },
  { id: 'relic:relicGate', kind: 'relic' },
  { id: 'relic:relicCooldown', kind: 'relic' },
  { id: 'relic:relicSell', kind: 'relic' },
  { id: 'relic:relicCore', kind: 'relic' },
  { id: 'relic:relicSpec', kind: 'relic' },
  { id: 'relic:relicSlow', kind: 'relic' },
  { id: 'event:blackMarket', kind: 'event' },
  { id: 'event:doubleShift', kind: 'event' },
  { id: 'event:kingsGaze', kind: 'event' },
  { id: 'achievement:flawless', kind: 'achievement' },
  { id: 'achievement:gateGreed', kind: 'achievement' },
  { id: 'achievement:interest', kind: 'achievement' },
  { id: 'achievement:fiveSpecs', kind: 'achievement' },
  { id: 'achievement:bossEarlyKill', kind: 'achievement' },
  { id: 'achievement:endless30', kind: 'achievement' },
  { id: 'mode:dailySeed', kind: 'mode' },
]; // 共 28 个

/** 前 15 局保证表（7.2 前 10 局写死 + 遗物⑥⑦⑧与第三张事件卡分散到 12/14/15 局）。 */
const RUN_MILESTONES: Record<number, string[]> = {
  1: ['tower:tesla'],
  2: ['mode:dailySeed', 'relic:relicGold'],
  3: ['skill:arcStrike'],
  4: ['tower:sniper'],
  5: ['tower:furnace'],
  6: ['event:blackMarket', 'relic:relicInterest'],
  7: ['tower:beacon'],
  8: ['relic:relicGate'],
  9: ['event:doubleShift', 'relic:relicCooldown'],
  10: ['relic:relicSell'],
  12: ['event:kingsGaze', 'relic:relicCore'],
  14: ['relic:relicSpec'],
  15: ['relic:relicSlow'],
};

export interface ProfileSummary {
  /** 已完成局数（含刚结算的这一局）。 */
  runsCompleted: number;
  wins: number; // 含本局
  hardWins: number; // 含本局
  maxWaveReached: number; // 含本局
  unlocks: string[]; // 已有解锁
  achievements: string[]; // 已有成就
}

export interface RunResult {
  won: boolean;
  wave: number; // 到达波次
  difficulty: Difficulty;
  stats: RunStats;
}

export interface UnlockOutcome {
  newUnlocks: string[];
  newAchievements: string[];
  /** 结算界面预告的下一个解锁（手册 1.6），全解锁为 null。 */
  nextUnlockPreview: string | null;
}

/** 成就判定（DESIGN 7.1 成就×6），返回本局达成的成就 id。 */
export function evaluateAchievements(result: RunResult): string[] {
  const s = result.stats;
  const earned: string[] = [];
  if (result.won && s.leaks === 0) earned.push('achievement:flawless');
  if (s.goldFromGateBonus >= 500) earned.push('achievement:gateGreed');
  if (s.goldFromInterest >= 300) earned.push('achievement:interest');
  if (s.maxSpecsSimultaneous >= 5) earned.push('achievement:fiveSpecs');
  // 第一个弯道在 pathProgress ≈ 11/34 ≈ 0.32 处
  if (s.bossKillPathProgress !== null && s.bossKillPathProgress < 0.32) {
    earned.push('achievement:bossEarlyKill');
  }
  if (result.difficulty === 'endless' && result.wave >= 30) earned.push('achievement:endless30');
  return earned;
}

export function evaluateUnlocks(profile: ProfileSummary, result: RunResult): UnlockOutcome {
  const have = new Set(profile.unlocks);
  const fresh: string[] = [];
  const grant = (id: string) => {
    if (!have.has(id) && !fresh.includes(id)) fresh.push(id);
  };

  // 局数保证表：到达该局数即解锁（输了也算完成）
  for (const [runStr, ids] of Object.entries(RUN_MILESTONES)) {
    if (profile.runsCompleted >= Number(runStr)) ids.forEach(grant);
  }
  // 通关/波次提前达成
  if (profile.wins >= 1) {
    grant('map:twinFoundry');
    grant('difficulty:hard');
  }
  if (profile.maxWaveReached >= 20) grant('difficulty:endless');
  if (profile.hardWins >= 1) {
    grant('map:ringworks');
    grant('difficulty:overdrive');
  }

  const earned = evaluateAchievements(result);
  const newAchievements = earned.filter((id) => !profile.achievements.includes(id));
  newAchievements.forEach(grant);

  // 预告下一个解锁：按保证表顺序找第一个还没拿到的
  let nextUnlockPreview: string | null = null;
  const milestoneOrder = Object.entries(RUN_MILESTONES)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .flatMap(([, ids]) => ids);
  for (const id of milestoneOrder) {
    if (!have.has(id) && !fresh.includes(id)) { nextUnlockPreview = id; break; }
  }
  if (!nextUnlockPreview) {
    for (const def of UNLOCK_CATALOG) {
      if (!have.has(def.id) && !fresh.includes(def.id)) { nextUnlockPreview = def.id; break; }
    }
  }

  return { newUnlocks: fresh, newAchievements, nextUnlockPreview };
}

/** 从解锁列表推导一局的可用塔/技能/事件池（场景层组装 RunConfig 用）。 */
export function deriveRunAvailability(unlocks: string[]): {
  unlockedTowers: ('rivet' | 'mortar' | 'cryo' | 'tesla' | 'sniper' | 'furnace' | 'beacon')[];
  unlockedSkills: ('overload' | 'arcStrike')[];
  eventPool: string[];
  relics: string[];
} {
  const has = (id: string) => unlocks.includes(id);
  const towers: ReturnType<typeof deriveRunAvailability>['unlockedTowers'] = ['rivet', 'mortar', 'cryo'];
  if (has('tower:tesla')) towers.push('tesla');
  if (has('tower:sniper')) towers.push('sniper');
  if (has('tower:furnace')) towers.push('furnace');
  if (has('tower:beacon')) towers.push('beacon');
  const eventPool = [
    'scrapAuction', 'apprentice', 'overchargedGrid',
    'rustInfighting', 'shortcutCollapse', 'heartgearResonance',
  ];
  if (has('event:blackMarket')) eventPool.push('blackMarket');
  if (has('event:doubleShift')) eventPool.push('doubleShift');
  if (has('event:kingsGaze')) eventPool.push('kingsGaze');
  return {
    unlockedTowers: towers,
    unlockedSkills: has('skill:arcStrike') ? ['overload', 'arcStrike'] : ['overload'],
    eventPool,
    relics: unlocks.filter((id) => id.startsWith('relic:')).map((id) => id.slice('relic:'.length)),
  };
}
