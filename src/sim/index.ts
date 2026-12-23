// 模拟层出口。场景层从这里 import，不直接摸内部文件。
import { BASE_EVENT_POOL, DEFAULT_BALANCE, STARTER_TOWERS } from './balance';
import type { RunConfig } from './types';

export * from './types';
export {
  ALL_TOWERS, BASE_EVENT_POOL, BOSS_KINDS, DEFAULT_BALANCE, DT, EVENT_CARDS,
  EVENT_WAVES, GRID_COLS, GRID_ROWS, MAPS, OVERCHARGE_DMG_PER_STACK, RELICS,
  GLOBAL_OVERCHARGE_DMG_PER_STACK, RESONANCE_DAMAGE_MULT, RESONANCE_SECONDS,
  STARTER_TOWERS, globalOverchargeCost, isHeatCell, overchargeCost, pathCells,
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
