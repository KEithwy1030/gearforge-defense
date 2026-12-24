// 离线音频压力测试：假 AudioContext 记录整张节点图，模拟最坏情况
// （BGM 满压力 + 全部开火/命中/击杀刷屏 + 大场面轮番触发），
// 然后逐采样渲染混音（振荡器/噪声/增益包络/总线自动化/混响延迟发送近似，
// 滤波器按增益 1 保守估计），过胶水压缩→软削波→限幅模型，断言不削波。
// 用法：node scripts/audio-stress.mjs（项目根目录）
import { buildSync } from 'esbuild';
import { pathToFileURL } from 'node:url';

const SR = 22050;

// ---------- 假 AudioParam：自动化事件 + valueAt ----------
class Param {
  constructor(v = 0) { this._value = v; this.events = []; this._final = null; }
  get value() { return this._value; }
  set value(v) { this._value = v; }
  setValueAtTime(v, t) { this.events.push({ type: 'set', v, t }); this._final = null; }
  linearRampToValueAtTime(v, t) { this.events.push({ type: 'lin', v, t }); this._final = null; }
  exponentialRampToValueAtTime(v, t) { this.events.push({ type: 'exp', v, t }); this._final = null; }
  setTargetAtTime(v, t, tc) { this.events.push({ type: 'tgt', v, t, tc }); this._final = null; }
  cancelScheduledValues(t) {
    const cur = this.valueAt(t);
    this.events = this.events.filter((e) => e.t < t);
    this.events.push({ type: 'set', v: cur, t });
    this._final = null;
  }
  // 预计算每段起点值，之后 valueAt 二分查找
  finalize() {
    const evs = [...this.events].sort((a, b) => a.t - b.t);
    let cur = this._value; let prevT = 0;
    for (const e of evs) {
      e.startV = cur; e.startT = prevT;
      if (e.type === 'tgt') {
        // 到下一事件或无穷远的趋近值在 valueAt 里算；这里先记参数
        e.curAt = (t) => e.v + (e.startV - e.v) * Math.exp(-Math.max(0, t - e.t) / e.tc);
        cur = e.v; prevT = e.t; // 下一段起点近似（下一事件 startV 由其前段重算见下）
      } else { cur = e.v; prevT = e.t; }
    }
    // 修正：tgt 段后下一事件的 startV 应为趋近到该时刻的值
    for (let i = 0; i + 1 < evs.length; i++) {
      if (evs[i].type === 'tgt') evs[i + 1].startV = evs[i].curAt(evs[i + 1].t);
    }
    this._final = evs;
    return evs;
  }
  valueAt(t) {
    const evs = this._final ?? this.finalize();
    if (!evs.length) return this._value;
    let lo = 0; let hi = evs.length - 1; let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (evs[mid].t <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    const next = evs[idx + 1];
    if (next && (next.type === 'lin' || next.type === 'exp')) {
      const from = idx >= 0 ? this._segValue(evs[idx], next.t, true) : this._value;
      const fromT = idx >= 0 ? evs[idx].t : 0;
      const f = Math.min(1, Math.max(0, (t - fromT) / Math.max(1e-9, next.t - fromT)));
      return next.type === 'lin'
        ? from + (next.v - from) * f
        : from * Math.pow(next.v / Math.max(from, 1e-6), f);
    }
    if (idx < 0) return evs[0].type === 'set' ? evs[0].v : this._value;
    return this._segValue(evs[idx], t, false);
  }
  _segValue(e, t, atEnd) {
    if (e.type === 'tgt') return e.curAt(atEnd ? t : t);
    return e.v;
  }
}

// ---------- 假节点图 ----------
class Node {
  constructor(kind) { this.kind = kind; this.outputs = []; }
  connect(dest) { this.outputs.push(dest); return dest; }
}
class Gain extends Node { constructor() { super('gain'); this.gain = new Param(1); } }
class Osc extends Node {
  constructor(ctx) { super('osc'); this.ctx = ctx; this.type = 'sine'; this.frequency = new Param(440); this.startAt = 0; this.stopAt = Infinity; this.onended = null; this.ended = false; }
  start(t = 0) { this.startAt = t; }
  stop(t = 0) { this.stopAt = t; }
}
class BufSrc extends Node {
  constructor(ctx) { super('buf'); this.ctx = ctx; this.buffer = null; this.loop = false; this.playbackRate = new Param(1); this.startAt = 0; this.offset = 0; this.stopAt = Infinity; this.onended = null; this.ended = false; }
  start(t = 0, offset = 0) { this.startAt = t; this.offset = offset; }
  stop(t = 0) { this.stopAt = t; }
}
class Biquad extends Node { constructor() { super('biquad'); this.type = 'lowpass'; this.frequency = new Param(1000); } }
class Comp extends Node {
  constructor() {
    super('comp');
    this.threshold = new Param(-24); this.knee = new Param(30);
    this.ratio = new Param(12); this.attack = new Param(0.003); this.release = new Param(0.25);
  }
}
class Delay extends Node { constructor() { super('delay'); this.delayTime = new Param(0); } }
class Convolver extends Node { constructor() { super('convolver'); this.buffer = null; } }
class Shaper extends Node { constructor() { super('shaper'); this.curve = null; this.oversample = 'none'; } }

class FakeCtx {
  constructor() {
    this.currentTime = 0; this.sampleRate = SR; this.state = 'running';
    this.destination = new Node('destination');
    this.sources = []; this.allNodes = [];
  }
  _reg(n) { this.allNodes.push(n); return n; }
  createGain() { return this._reg(new Gain()); }
  createOscillator() { const o = this._reg(new Osc(this)); this.sources.push(o); return o; }
  createBufferSource() { const s = this._reg(new BufSrc(this)); this.sources.push(s); return s; }
  createBiquadFilter() { return this._reg(new Biquad()); }
  createDynamicsCompressor() { return this._reg(new Comp()); }
  createDelay() { return this._reg(new Delay()); }
  createConvolver() { return this._reg(new Convolver()); }
  createWaveShaper() { return this._reg(new Shaper()); }
  createBuffer(ch, len) {
    const chans = Array.from({ length: ch }, () => new Float32Array(len));
    return { numberOfChannels: ch, length: len, sampleRate: SR, getChannelData: (c) => chans[c] };
  }
  resume() { return Promise.resolve(); }
  advance(t) {
    this.currentTime = t;
    const due = this.sources.filter((s) => !s.ended && s.stopAt <= t).sort((a, b) => a.stopAt - b.stopAt);
    for (const s of due) { s.ended = true; s.onended?.(); }
  }
}

// ---------- 加载被测引擎 ----------
buildSync({
  entryPoints: ['src/ui/audio.ts'], bundle: true, format: 'esm',
  outfile: 'node_modules/.cache/audio-stress-bundle.mjs', logLevel: 'silent',
});
const { AudioEngine, AUDIO_LIMITS } = await import(
  pathToFileURL(`${process.cwd()}/node_modules/.cache/audio-stress-bundle.mjs`).href
);

let schedCb = null;
let fakeMs = 0;
Object.defineProperty(performance, 'now', { value: () => fakeMs, configurable: true });
globalThis.window = {
  AudioContext: FakeCtx,
  setInterval: (cb) => { schedCb = cb; return 1; },
  clearInterval: () => {},
};

const engine = new AudioEngine({});
engine.unlock();
const ctx = engine.ctx; // TS private 仅编译期，运行时可读（测试脚本专用）
if (!ctx) throw new Error('engine did not create AudioContext');

// ---------- 模拟：菜单 1s → 压力爬满 → 6s 最坏刷屏 → 回落 1s ----------
const FIRES = ['fire-rivet', 'fire-mortar', 'fire-cryo', 'fire-tesla', 'fire-sniper', 'fire-furnace', 'fire-beacon'];
const MAJORS = [
  () => engine.playSfx('eliteKill'),
  () => engine.playSfx('streak', 1.55),
  () => engine.playSfx('leak'),
  () => engine.playSfx('resonance'),
  () => engine.playSfx('overload'),
  () => { engine.playSfx('explosion', 1.7); engine.playSfx('boss'); }, // Boss 死亡旧组合
  () => { engine.playSfx('upgrade'); engine.playSfx('victory'); }, // 进化旧组合
  () => engine.playSfx('heartbeat', 1.4),
  () => engine.playSfx('alarm'),
  () => engine.playSfx('comeback'),
  () => engine.playSfx('firstKill'),
  () => engine.playSfx('waveClear'),
  () => engine.playSfx('bossKill'),
  () => engine.playSfx('evolve'),
];
let simT = 0;
let lastSched = 0;
function stepTo(tEnd, onTick) {
  while (simT < tEnd) {
    simT = Math.min(tEnd, simT + 0.005);
    fakeMs = simT * 1000;
    ctx.advance(simT);
    if (simT - lastSched >= 0.025) { lastSched = simT; schedCb?.(); }
    onTick?.(simT);
  }
}
engine.setMusicIntensity(0.22);
stepTo(1.0);
const layerLevelsAt = () => layerGains().map((p) => +p.valueAt(simT).toFixed(3));
const menuLayers = layerLevelsAt();

let lastSpam = 0; let lastMajor = 0; let majorIdx = 0; let lastBoss = 0;
stepTo(8.0, (t) => {
  engine.setMusicIntensity(Math.min(1, 0.22 + (t - 1) * 0.8)); // 1s 内爬满
  if (t - lastSpam >= 0.016) {
    lastSpam = t;
    for (const f of FIRES) engine.playSfx(f);
    engine.playSfx('hit', 1.35); engine.playSfx('hit', 1); engine.playSfx('hit', 0.7);
    engine.playSfx('kill', 1.3); engine.playSfx('kill', 0.85);
    engine.playSfx('coin'); engine.playSfx('crit'); engine.playSfx('skill');
    engine.playSfx('explosion', 1.0); engine.playSfx('shoot');
  }
  if (t - lastMajor >= 0.5) { lastMajor = t; MAJORS[majorIdx++ % MAJORS.length](); }
  if (t - lastBoss >= 2.1) { lastBoss = t; engine.playSfx('boss'); }
});
const combatLayers = layerLevelsAt();

// 峰值刷屏中大场面必须抢占成功（新声源数 ≥8）
const srcBefore = ctx.sources.length;
engine.playSfx('bossKill');
const bossKillVoices = ctx.sources.length - srcBefore;
const srcBeforeLeak = ctx.sources.length;
fakeMs += 600; // 过 leak 节流
engine.playSfx('leak');
const leakVoices = ctx.sources.length - srcBeforeLeak;

engine.setMusicIntensity(0.22);
stepTo(9.0);
ctx.advance(11); // 收尾 onended

function layerGains() {
  // musicBus = 输出到 biquad 的 gain；layers = 输出到 musicBus 的 gains
  const musicBus = ctx.allNodes.find(
    (n) => n.kind === 'gain' && n.outputs.some((o) => o.kind === 'biquad'),
  );
  return ctx.allNodes
    .filter((n) => n.kind === 'gain' && n.outputs.includes(musicBus))
    .map((n) => n.gain);
}

// ---------- 渲染混音（主总线输入处求和，再过压缩/软削波/限幅模型） ----------
const DUR = 10.5;
const N = Math.floor(DUR * SR);
const mix = new Float32Array(N);

// 动态参数（总线/层/闪避）预渲染时间线；静态/包络参数逐源算
const timelineCache = new Map();
function timeline(param) {
  let tl = timelineCache.get(param);
  if (!tl) {
    tl = new Float32Array(N);
    param.finalize();
    for (let i = 0; i < N; i++) tl[i] = param.valueAt(i / SR);
    timelineCache.set(param, tl);
  }
  return tl;
}

// 枚举 source→首个压缩器 的所有路径：增益参数列表 + 延迟偏移 + 标量
function pathsFrom(src) {
  const out = [];
  const walk = (node, gains, shift, scalar, visited, filters = []) => {
    for (const next of node.outputs) {
      if (visited.has(next)) continue;
      const v2 = new Set(visited); v2.add(next);
      if (next.kind === 'comp' || next.kind === 'destination') {
        out.push({ gains, shift, scalar, filters });
      } else if (next.kind === 'gain') {
        walk(next, [...gains, next.gain], shift, scalar, v2, filters);
      } else if (next.kind === 'convolver') {
        walk(next, gains, shift, scalar * 0.35, v2, filters); // 混响能量近似
      } else if (next.kind === 'delay') {
        walk(next, gains, shift + next.delayTime.valueAt(src.startAt), scalar, v2, filters);
      } else {
        // biquad 用一阶低通/高通近似（真实二阶衰减更强，仍偏保守）
        walk(next, gains, shift, scalar, v2, [...filters, { type: next.type, freq: next.frequency }]);
      }
    }
  };
  walk(src, [], 0, 1, new Set([src]));
  return out;
}

function waveValue(src, t, phase) {
  if (src.kind === 'buf') {
    const data = src.buffer.getChannelData(0);
    const idx = Math.floor((src.offset + (t - src.startAt) * src.playbackRate.value) * SR) % data.length;
    return data[(idx + data.length) % data.length];
  }
  const p = phase % 1;
  switch (src.type) {
    case 'square': return p < 0.5 ? 1 : -1;
    case 'sawtooth': return 2 * p - 1;
    case 'triangle': return p < 0.5 ? 4 * p - 1 : 3 - 4 * p;
    default: return Math.sin(2 * Math.PI * p);
  }
}

const contribPeak = [];
for (const src of ctx.sources) {
  const t0 = Math.max(0, src.startAt);
  const t1 = Math.min(DUR, src.stopAt);
  if (!(t1 > t0) || src.stopAt <= src.startAt) continue; // 被抢占在发声前
  const paths = pathsFrom(src);
  if (!paths.length) continue;
  const n0 = Math.floor(t0 * SR);
  const n1 = Math.min(N, Math.ceil(t1 * SR));
  // 波形逐采样（振荡器相位积分，频率自动化）
  const wave = new Float32Array(n1 - n0);
  let phase = 0;
  if (src.kind === 'osc') src.frequency.finalize();
  for (let n = n0; n < n1; n++) {
    const t = n / SR;
    wave[n - n0] = waveValue(src, t, phase);
    if (src.kind === 'osc') phase += src.frequency.valueAt(t) / SR;
  }
  for (const path of paths) {
    const shiftN = Math.round(path.shift * SR);
    const dyn = path.gains.filter((p) => p.events.length > 8).map(timeline);
    let scalar = path.scalar;
    const statics = [];
    for (const p of path.gains.filter((q) => q.events.length <= 8)) {
      p.finalize();
      if (p.events.every((e) => e.type === 'set')) scalar *= p.valueAt(t0);
      else statics.push(p);
    }
    const fstate = path.filters.map((f) => {
      f.freq.finalize();
      const staticF = f.freq.events.length <= 1 ? f.freq.valueAt(t0) : null;
      return { ...f, lp: 0, alpha: staticF ? 1 - Math.exp(-2 * Math.PI * staticF / SR) : 0, hold: 0 };
    });
    for (let n = n0; n < n1; n++) {
      const m = n + shiftN;
      if (m >= N) break;
      const t = n / SR;
      let g = scalar;
      for (const p of statics) g *= p.valueAt(t);
      let v = wave[n - n0] * g;
      for (const f of fstate) {
        if (!f.alpha || --f.hold <= 0) {
          f.alpha = 1 - Math.exp(-2 * Math.PI * Math.max(20, f.freq.valueAt(t)) / SR);
          f.hold = 32;
        }
        f.lp += f.alpha * (v - f.lp);
        v = f.type === 'highpass' ? v - f.lp : f.lp;
      }
      for (const tl of dyn) v *= tl[m];
      mix[m] += v;
      if (Math.abs(v) > (src._peak ?? 0)) src._peak = Math.abs(v);
    }
  }
}

// 主链模型：胶水压缩 → 软削波（曲线查表，输入钳 ±1）→ 砖墙限幅
const comps = ctx.allNodes.filter((n) => n.kind === 'comp');
const glue = comps.find((c) => c.ratio.value < 20);
const limiter = comps.find((c) => c.ratio.value >= 20);
const shaper = ctx.allNodes.find((n) => n.kind === 'shaper');
function compStage(buf, comp) {
  const thr = comp.threshold.value; const knee = comp.knee.value;
  const ratio = comp.ratio.value;
  const aC = Math.exp(-1 / (comp.attack.value * SR));
  const rC = Math.exp(-1 / (comp.release.value * SR));
  let env = 0; let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = Math.abs(buf[i]);
    env = x > env ? aC * env + (1 - aC) * x : rC * env + (1 - rC) * x;
    const db = 20 * Math.log10(Math.max(env, 1e-9));
    const over = db - thr;
    let grDb = 0;
    if (over > knee / 2) grDb = over - over / ratio;
    else if (over > -knee / 2) grDb = ((over + knee / 2) ** 2 / (2 * knee)) * (1 - 1 / ratio);
    buf[i] *= Math.pow(10, -grDb / 20);
    peak = Math.max(peak, Math.abs(buf[i]));
  }
  return peak;
}
const peakOf = (buf) => buf.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
for (const src of ctx.sources) if (src._peak) contribPeak.push([src._peak, src.kind, src.type ?? '', +src.startAt.toFixed(2)]);
contribPeak.sort((a, b) => b[0] - a[0]);
console.log('top contributors:', contribPeak.slice(0, 10).map((c) => c.join('/')).join(' '));
console.log('timeline max:', [...timelineCache.values()].map((tl) => tl.reduce((m,x)=>Math.max(m,x),0).toFixed(2)).join(','));
const prePeak = peakOf(mix);
const prePeakAt = mix.findIndex((x) => Math.abs(x) === prePeak) / SR;
const sortedAbs = Float32Array.from(mix, Math.abs).sort();
const p999 = sortedAbs[Math.floor(sortedAbs.length * 0.999)];
const gluePeak = compStage(mix, glue);
const makeup = ctx.allNodes.find((n) => n.kind === 'gain' && n.outputs.includes(shaper));
for (let i = 0; i < mix.length; i++) mix[i] *= makeup?.gain.value ?? 1;
let satSamples = 0;
for (let i = 0; i < mix.length; i++) {
  const x = mix[i];
  if (Math.abs(x) > 0.7) satSamples++;
  const cx = Math.max(-1, Math.min(1, x));
  const idx = Math.round(((cx + 1) / 2) * (shaper.curve.length - 1));
  mix[i] = shaper.curve[idx];
}
const shaperPeak = peakOf(mix);
const postPeak = compStage(mix, limiter);
const rms = Math.sqrt(mix.reduce((s, x) => s + x * x, 0) / mix.length);

// ---------- 断言 ----------
const checks = [];
const check = (name, ok, detail) => checks.push([name, ok, detail]);
check('声部峰值不超硬上限+溢出', engine.peakSfxVoices <= AUDIO_LIMITS.maxSfxVoices + 6,
  `peak=${engine.peakSfxVoices} cap=${AUDIO_LIMITS.maxSfxVoices}`);
check('刷屏音被丢弃（准入生效）', engine.droppedSfx > 0, `dropped=${engine.droppedSfx}`);
check('优先级抢占发生', engine.stolenVoices > 0, `stolen=${engine.stolenVoices}`);
check('刷屏中 Boss 死亡必响', bossKillVoices >= 8, `newSources=${bossKillVoices}`);
check('刷屏中漏怪必响', leakVoices >= 3, `newSources=${leakVoices}`);
check('限幅器参数', comps.length === 2 && limiter?.threshold.value === AUDIO_LIMITS.limiterThresholdDb,
  `comps=${comps.length} thr=${limiter?.threshold.value} ratio=${limiter?.ratio.value}`);
check('软削波存在', !!shaper?.curve, `curve=${shaper?.curve?.length}`);
check('主总线输入峰值受控', prePeak <= 3.0, `prePeak=${prePeak.toFixed(3)} @${prePeakAt.toFixed(2)}s p99.9=${p999.toFixed(3)}`);
check('软削波饱和占比低', satSamples / mix.length < 0.02, `sat=${(100 * satSamples / mix.length).toFixed(2)}%`);
check('输出不削波', postPeak <= 0.99, `postPeak=${postPeak.toFixed(3)} shaperPeak=${shaperPeak.toFixed(3)} gluePeak=${gluePeak.toFixed(3)}`);
check('输出有声（RMS 正常）', rms > 0.02 && rms < 0.5, `rms=${rms.toFixed(3)}`);
check('菜单 BGM 只有 pad/bass', menuLayers.filter((v) => v > 0.05).length <= 2, `menu=${menuLayers}`);
check('满压力 BGM 全层打开', combatLayers.filter((v) => v > 0.5).length >= 5, `combat=${combatLayers}`);

let fail = 0;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${detail}`);
  if (!ok) fail++;
}
console.log(`sources=${ctx.sources.length} peakVoices=${engine.peakSfxVoices} dropped=${engine.droppedSfx} stolen=${engine.stolenVoices}`);
process.exit(fail ? 1 : 0);
