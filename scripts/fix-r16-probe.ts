// r16 前三波探针：按引导建塔（霹雳炮9,3 + 连弩4,6），量波时长/漏怪/金币；
// 第2波分叉：不动手 / 补冰符 / 进阶 / 开疾驰，看是否必须动手。
import { BASE_EVENT_POOL, DEFAULT_BALANCE, createSim } from '../src/sim/index';
import type { RunConfig, Sim } from '../src/sim/index';

function cfg(firstRun: boolean): RunConfig {
  return {
    mapId: 'sCurve', difficulty: 'normal',
    unlockedTowers: firstRun ? ['rivet', 'mortar', 'cryo', 'tesla'] : ['rivet', 'mortar', 'cryo', 'tesla', 'sniper', 'furnace', 'beacon'],
    unlockedSkills: firstRun ? ['overload'] : ['overload', 'arcStrike'],
    relicId: null, eventPool: [...BASE_EVENT_POOL],
    balance: JSON.parse(JSON.stringify(DEFAULT_BALANCE)), quietEvents: true, firstRun,
  };
}

function runWave(sim: Sim, act?: (s: Sim, t: number) => void): { sec: number; leaks: number; kills: number; maxProg: number } {
  const leaks0 = sim.state.stats.leaks, kills0 = sim.state.stats.kills;
  sim.dispatch({ type: 'callWaveEarly' });
  let ticks = 0, maxProg = 0;
  while (sim.state.phase === 'combat' && ticks < 30 * 300) {
    if (act) act(sim, ticks / 30);
    sim.step(); ticks++;
    for (const e of sim.state.enemies) maxProg = Math.max(maxProg, e.pathProgress);
  }
  return { sec: ticks / 30, leaks: sim.state.stats.leaks - leaks0, kills: sim.state.stats.kills - kills0, maxProg };
}

function scenario(firstRun: boolean, w2act: string): void {
  const sim = createSim(cfg(firstRun), 42);
  sim.dispatch({ type: 'build', kind: 'mortar', col: 9, row: 3 });
  sim.dispatch({ type: 'build', kind: 'rivet', col: 5, row: 5 });
  const r1 = runWave(sim);
  const goldAfter1 = Math.floor(sim.state.gold);
  let act: ((s: Sim, t: number) => void) | undefined;
  if (w2act === 'cryo') sim.dispatch({ type: 'build', kind: 'cryo', col: 9, row: 2 });
  if (w2act === 'tesla') sim.dispatch({ type: 'build', kind: 'tesla', col: 9, row: 2 });
  if (w2act === 'rivetTop') sim.dispatch({ type: 'build', kind: 'rivet', col: 9, row: 2 });
  if (w2act === 'rivet2') sim.dispatch({ type: 'build', kind: 'rivet', col: 11, row: 6 });
  if (w2act === 'upgrade') {
    const m = sim.state.towers.find((t) => t.kind === 'mortar')!;
    sim.dispatch({ type: 'upgrade', towerId: m.id });
  }
  if (w2act === 'surge') {
    let done = false;
    act = (s) => {
      if (!done && s.state.enemies.some((e) => e.pathProgress >= 0.45)) {
        done = true; s.dispatch({ type: 'useOverload' });
      }
    };
  }
  if (w2act === 'arc') {
    let done = false;
    act = (s) => {
      const e = s.state.enemies.find((x) => x.pathProgress >= 0.4);
      if (!done && e) { done = true; s.dispatch({ type: 'useArcStrike', x: e.x, y: e.y }); }
    };
  }
  const r2 = runWave(sim, act);
  const goldAfter2 = Math.floor(sim.state.gold);
  const r3 = runWave(sim);
  console.log(`${firstRun ? '首局' : '非首局'} w2=${w2act.padEnd(7)} `
    + `波1 ${r1.sec.toFixed(0)}s 漏${r1.leaks} 金${goldAfter1} | `
    + `波2 ${r2.sec.toFixed(0)}s 漏${r2.leaks} 最深${(r2.maxProg * 100).toFixed(0)}% 金${goldAfter2} | `
    + `波3 ${r3.sec.toFixed(0)}s 漏${r3.leaks} 核心${sim.state.coreHp}/${sim.state.coreHpMax} 金${Math.floor(sim.state.gold)}`);
}

for (const fr of [true, false]) {
  for (const a of ['none', 'cryo', 'tesla', 'rivetTop', 'rivet2', 'upgrade', 'surge', 'arc']) scenario(fr, a);
}
