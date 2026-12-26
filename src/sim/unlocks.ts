// 局外开启链与成就判定（DESIGN 7 节，35 个开启）。
// 纯函数：场景层在结算时传入存档摘要 + 本局结果，拿回新开启并写入存档。
// 条件取「局数到达」与「波次/通关提前达成」先到者（7.2）。
import type { Difficulty, RunStats } from './types';

export interface UnlockDef {
  id: string;
  kind: 'tower' | 'skill' | 'map' | 'difficulty' | 'relic' | 'event' | 'achievement' | 'mode' | 'affix';
}

export const UNLOCK_CATALOG: UnlockDef[] = [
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
  // 绝境反杀轮扩容 +8：遗物×2（真改规则）/ 成就×4（可达阈值）/ 挑战铭纹×2（开局可选）
  { id: 'relic:relicDesperate', kind: 'relic' }, // 绝境之心：绝境赏金+100%、反杀发共鸣牌
  { id: 'relic:relicEvolution', kind: 'relic' }, // 三度进化：进化上限 2→3
  { id: 'achievement:desperateComeback', kind: 'achievement' }, // 单局绝境反杀≥4
  { id: 'achievement:firstEvolution', kind: 'achievement' }, // 单局完成 1 座专精进化
  { id: 'achievement:richEnd', kind: 'achievement' }, // 结算剩余金币≥320
  { id: 'achievement:lastStand', kind: 'achievement' }, // 残血通关（核心≤35%）
  { id: 'affix:affixSwift', kind: 'affix' }, // 疾风锈潮：移速+15%/赏金+30%
  { id: 'affix:affixElite', kind: 'affix' }, // 精锐锈潮：6波起精锐提前/赏金+35%
]; // 共 35 个（2026-12-24 电弧塔改首局可用；绝境轮 27→35）

/** 保证表延伸到第 18 局（绝境轮）：1–10 局每局有新东西，11–18 局隔局滴灌
 * （遗物⑨⑩/铭纹×2 填 11/13/16/18），19–20 局靠成就追赶（结算预告永远有下一个目标，
 * 见 nextUnlockPreview + nextUnlockInRuns）。输了也算完成。 */
const RUN_MILESTONES: Record<number, string[]> = {
  1: ['tower:sniper'],
  2: ['mode:dailySeed', 'relic:relicGold'],
  3: ['skill:arcStrike'],
  4: ['tower:furnace'],
  5: ['tower:beacon'],
  6: ['event:blackMarket', 'relic:relicInterest'],
  7: ['relic:relicGate'],
  8: ['relic:relicSell'],
  9: ['event:doubleShift', 'relic:relicCooldown'],
  10: ['relic:relicCore'],
  11: ['relic:relicDesperate'],
  12: ['event:kingsGaze'],
  13: ['affix:affixSwift'],
  14: ['relic:relicSpec'],
  15: ['relic:relicSlow'],
  16: ['relic:relicEvolution'],
  18: ['affix:affixElite'],
};

export interface ProfileSummary {
  /** 已完成局数（含刚结算的这一局）。 */
  runsCompleted: number;
  wins: number; // 含本局
  hardWins: number; // 含本局
  maxWaveReached: number; // 含本局
  unlocks: string[]; // 已有开启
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
  /** 结算界面预告的下一个开启（手册 1.6），全开启为 null。 */
  nextUnlockPreview: string | null;
  /** 距下一个保证表开启还差几局（0=本局刚开启/行为型成就追赶，全开启为 null）。
   * 结算文案「再打 N 局开启 X」用，保证每局结算都有追赶目标。 */
  nextUnlockInRuns?: number | null;
}

/** 成就阈值唯一口径（集成收尾轮按机器人分布定可达值）：sim 判定、contract 文案、meta 铺子共用，
 * 改阈值只改这里。旧值 500/300 在现行赏金/利钱口径下基本不可达（见 GAMELOG 集成收尾轮）。 */
export const ACHIEVEMENT_GATE_BONUS_GOLD = 300;
export const ACHIEVEMENT_INTEREST_GOLD = 25; // serious 利钱中位18/p90 23；25=攒钱/利滚利/利钱遗物打法可达（旧300/50/40/30实测达成率0%）
/** 绝境轮新成就阈值（按机器人分布定可达值，selftest 打印达成率校准）。 */
export const ACHIEVEMENT_DESPERATE_COMEBACKS = 4; // 单局绝境反杀次数（认真中位5次，≥2达成率90%太易，≥4为追赶目标）
export const ACHIEVEMENT_RICH_END_GOLD = 320; // 结算剩余金币（认真胜局剩余金中位~300，320=贪钱打法可达）
export const ACHIEVEMENT_LAST_STAND_FRACTION = 0.35; // 残血通关：核心 ≤35% 上限

/** 成就判定（DESIGN 7.1 成就×10），返回本局达成的成就 id。 */
export function evaluateAchievements(result: RunResult): string[] {
  const s = result.stats;
  const earned: string[] = [];
  if (result.won && s.leaks === 0) earned.push('achievement:flawless');
  if (s.goldFromGateBonus >= ACHIEVEMENT_GATE_BONUS_GOLD) earned.push('achievement:gateGreed');
  if (s.goldFromInterest >= ACHIEVEMENT_INTEREST_GOLD) earned.push('achievement:interest');
  if (s.maxSpecsSimultaneous >= 5) earned.push('achievement:fiveSpecs');
  // 第一个弯道在 pathProgress ≈ 11/34 ≈ 0.32 处
  if (s.bossKillPathProgress !== null && s.bossKillPathProgress < 0.32) {
    earned.push('achievement:bossEarlyKill');
  }
  if (result.difficulty === 'endless' && result.wave >= 30) earned.push('achievement:endless30');
  // 绝境轮新成就×4（新 stats 字段缺失时按 0 处理，旧存档/mock 不误发）
  if ((s.desperateComebacks ?? 0) >= ACHIEVEMENT_DESPERATE_COMEBACKS) {
    earned.push('achievement:desperateComeback');
  }
  if (s.evolutionsBought >= 1) earned.push('achievement:firstEvolution');
  if ((s.endGold ?? 0) >= ACHIEVEMENT_RICH_END_GOLD) earned.push('achievement:richEnd');
  if (result.won && (s.coreHpMaxEnd ?? 0) > 0
    && (s.coreHpEnd ?? 0) <= (s.coreHpMaxEnd ?? 0) * ACHIEVEMENT_LAST_STAND_FRACTION) {
    earned.push('achievement:lastStand');
  }
  return earned;
}

export function evaluateUnlocks(profile: ProfileSummary, result: RunResult): UnlockOutcome {
  const have = new Set(profile.unlocks);
  const fresh: string[] = [];
  const grant = (id: string) => {
    if (!have.has(id) && !fresh.includes(id)) fresh.push(id);
  };

  // 局数保证表：到达该局数即开启（输了也算完成）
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

  // 预告下一个开启：按保证表顺序找第一个还没拿到的，并算还差几局（追赶目标）
  let nextUnlockPreview: string | null = null;
  let nextUnlockInRuns: number | null = null;
  const milestoneEntries = Object.entries(RUN_MILESTONES)
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  for (const [runStr, ids] of milestoneEntries) {
    const pending = ids.find((id) => !have.has(id) && !fresh.includes(id));
    if (pending) {
      nextUnlockPreview = pending;
      nextUnlockInRuns = Math.max(0, Number(runStr) - profile.runsCompleted);
      break;
    }
  }
  if (!nextUnlockPreview) {
    // 保证表走完（18 局后）：追赶目标切到行为型成就/地图/难度，保证结算永远有下一个
    for (const def of UNLOCK_CATALOG) {
      if (!have.has(def.id) && !fresh.includes(def.id)) {
        nextUnlockPreview = def.id;
        nextUnlockInRuns = 0; // 行为达成，不按局数
        break;
      }
    }
  }

  return { newUnlocks: fresh, newAchievements, nextUnlockPreview, nextUnlockInRuns };
}

/** 从开启列表推导一局的可用塔/绝技/机缘牌堆/遗物/挑战铭纹（场景层组装 RunConfig 用）。 */
export function deriveRunAvailability(unlocks: string[]): {
  unlockedTowers: ('rivet' | 'mortar' | 'cryo' | 'tesla' | 'sniper' | 'furnace' | 'beacon')[];
  unlockedSkills: ('overload' | 'arcStrike')[];
  eventPool: string[];
  relics: string[];
  affixes: string[];
} {
  const has = (id: string) => unlocks.includes(id);
  const towers: ReturnType<typeof deriveRunAvailability>['unlockedTowers'] = ['rivet', 'mortar', 'cryo', 'tesla'];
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
    affixes: unlocks.filter((id) => id.startsWith('affix:')).map((id) => id.slice('affix:'.length)),
  };
}
