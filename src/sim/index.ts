// 模拟层出口。场景层从这里 import，不直接摸内部文件。
import { BASE_EVENT_POOL, DEFAULT_BALANCE, STARTER_TOWERS } from './balance';
import type { RunConfig } from './types';

export * from './types';
export {
  ALL_TOWERS, BASE_EVENT_POOL, BOSS_KINDS, DEFAULT_BALANCE, DT, EVENT_CARDS,
  EVENT_WAVES, GRID_COLS, GRID_ROWS, MAPS, OVERCHARGE_DMG_PER_STACK, RELICS,
  GLOBAL_OVERCHARGE_DMG_PER_STACK, RESONANCE_DAMAGE_MULT, RESONANCE_SECONDS,
  FIRST_SPEC_FRACTION, firstSpecCost,
  BOSS_CLEAR_SUPPLY_GOLD, globalOverchargeMult, overchargeMult,
  STARTER_TOWERS, globalOverchargeCost, isHeatCell, overchargeCost, pathCells,
  CORE_PLATING_CAP, CORE_PLATING_HP, FIRST_RUN_CORE_BONUS, FIRST_RUN_GOLD_BONUS,
  FIRST_RUN_SUPPLY_GOLD, FIRST_RUN_SUPPLY_WAVES, OVERLOAD_BRANCH_COST, WAGER_BOUNTY_MULT,
  WAGER_COST, WAGER_HP_MULT, corePlatingCost, firstRunHpFactor,
  FIRST_WAVE_PREP_SECONDS, WAVE1_HEAD_START_CELLS,
  RESONANCE_RENEW_WAVE, LATE_CORE_REPAIR_WAVE, LATE_CORE_REPAIR_HP,
} from './balance';
export { createSim, estimateFieldDps, towerStats } from './sim';
export {
  UNLOCK_CATALOG, deriveRunAvailability, evaluateAchievements, evaluateUnlocks,
} from './unlocks';
export type { ProfileSummary, RunResult, UnlockOutcome } from './unlocks';
export { Rng } from './rng';

/** 默认一局配置（起始 4 塔含电弧 + 基础事件池 + 默认数值表），场景层按存档覆盖。 */
export function defaultRunConfig(overrides: Partial<RunConfig> = {}): RunConfig {
  return {
    mapId: 'sCurve',
    difficulty: 'normal',
    unlockedTowers: [...STARTER_TOWERS],
    unlockedSkills: ['overload'],
    relicId: null,
    eventPool: [...BASE_EVENT_POOL],
    balance: DEFAULT_BALANCE,
    ...overrides,
  };
}
