// sim 适配层：画面层唯一入口。真 sim 已落地（src/sim/），此处切换完成；
// mockSim 保留作离线兜底（真 sim 异常时手动切回）。normalize 兜底扩展字段。
import type { RunConfig, Seed, Sim } from './contract';
import { createSim, defaultRunConfig as simDefaultConfig } from '../sim';
import type { RunConfig as SimRunConfig } from '../sim';

export function createGameSim(config: RunConfig, seed: Seed): Sim {
  const simConfig: SimRunConfig = simDefaultConfig({
    mapId: config.mapId,
    difficulty: config.difficulty,
    unlockedTowers: config.unlockedTowers,
    unlockedSkills: config.arcStrikeUnlocked ? ['overload', 'arcStrike'] : ['overload'],
    arcStrikeUnlocked: config.arcStrikeUnlocked,
    relicId: config.relicId,
    eventPool: config.eventPool,
  });
  const sim = createSim(simConfig, seed);
  return sim as unknown as Sim;
}

export function defaultRunConfig(opts: {
  unlockedTowers: RunConfig['unlockedTowers'];
  relicId: string | null;
  eventPool: string[];
  arcStrikeUnlocked: boolean;
  difficulty?: RunConfig['difficulty'];
  mapId?: RunConfig['mapId'];
}): RunConfig {
  return {
    mapId: opts.mapId ?? 'sCurve',
    difficulty: opts.difficulty ?? 'normal',
    unlockedTowers: opts.unlockedTowers,
    relicId: opts.relicId,
    eventPool: opts.eventPool,
    balance: {},
    arcStrikeUnlocked: opts.arcStrikeUnlocked,
  };
}
