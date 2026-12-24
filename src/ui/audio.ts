// WebAudio 全合成音频引擎。无外部音频文件。
// 爽感分级（可辨识层级，弱→强）：命中/开火（tier0 刷屏音）< 普通击杀（连杀音高阶梯）
//   < 连杀档位（和弦随档变厚）< 精英击杀（大爆+金币琶音+音乐闪避）
//   < 共鸣/进化（钟声/锻锤+闪避）< Boss 死亡（次低音坠落+连环爆+胜利琶音）。
//   负面音独立声纹：漏怪=核心钝击+双音下行（连漏升调升压），核心危急=心跳（低血加不协和音）。
//   兼容旧调用：explosion power≥1.55 自动升格 Boss 死亡音、紧随其后的 boss 改死亡呻吟
//   （与 Boss 登场咆哮区分）；upgrade 后 150ms 内的 victory 升格进化/专精号角。
//   新调用可直用 'bossKill' / 'evolve'。
// 防破音四层：①声部注册表并发上限+同名上限+优先级抢占（高 tier 偷低 tier 最旧声部淡出）
//   ②动态余量（活跃声部越多 SFX 总线自动降增益）③大音效闪避 BGM ④主总线
//   胶水压缩→软削波→砖墙限幅。离线验证：scripts/audio-stress.mjs。
// BGM 分层随压力：pad/bass 常开，drums/arp/lead/tension 依次随 intensity 淡入；
//   速度 102→128 BPM、低通截止频率随压力打开，鼓/贝斯密度随压力加花。
// 接口：unlock() / playSfx(name, power) / setMusicIntensity(x) / setMuted / setVolumes。

export type SfxName =
  | 'shoot' | 'explosion' | 'coin' | 'upgrade' | 'ui'
  | 'place' | 'leak' | 'wave' | 'victory' | 'defeat'
  | 'boss' | 'skill' | 'gate' | 'error' | 'overload' | 'resonance'
  // 分级打击音：命中/暴击/击杀/精英击杀/连杀（power 参数缩放力度与音高）
  | 'hit' | 'crit' | 'kill' | 'eliteKill' | 'streak'
  // 每种塔独立开火音 + 首杀/清波演出音
  | 'fire-rivet' | 'fire-mortar' | 'fire-cryo' | 'fire-tesla' | 'fire-sniper'
  | 'fire-furnace' | 'fire-beacon' | 'firstKill' | 'waveClear'
  // 压力演出：核心心跳/深压警报/绝境反杀号角
  | 'heartbeat' | 'alarm' | 'comeback'
  // 顶格大场面：Boss 死亡 / 专精进化（旧组合调用也会自动升格，见文件头）
  | 'bossKill' | 'evolve';

/** 并发与限幅参数（离线压力测试按此断言）。tier: 0 刷屏 1 普通 2 重要 3 大场面。 */
export const AUDIO_LIMITS = {
  maxSfxVoices: 30, // SFX 声部硬上限（tone/noise 各算 1 声部，泛音不另计）
  softCapByTier: [18, 24, 28, 30] as readonly number[], // 各 tier 准入软上限
  limiterThresholdDb: -1.2,
} as const;

const PRIO: Record<SfxName, number> = {
  shoot: 0, hit: 0, coin: 0, ui: 0,
  'fire-rivet': 0, 'fire-mortar': 0, 'fire-cryo': 0, 'fire-tesla': 0,
  'fire-sniper': 1, 'fire-furnace': 0, 'fire-beacon': 1,
  kill: 1, place: 1, gate: 1, skill: 1, error: 1, wave: 1, upgrade: 1, explosion: 1,
  crit: 2, streak: 2, firstKill: 2, waveClear: 2, overload: 2, alarm: 2, heartbeat: 2,
  eliteKill: 3, leak: 3, resonance: 3, comeback: 3, boss: 3,
  bossKill: 3, evolve: 3, victory: 3, defeat: 3,
};
/** 同名并发上限：防单一刷屏音吃满声部（未列出的不限，靠总上限）。 */
const PER_NAME_CAP: Partial<Record<SfxName, number>> = {
  hit: 3, coin: 4, kill: 6, explosion: 4, shoot: 3,
  'fire-rivet': 4, 'fire-mortar': 3, 'fire-cryo': 4, 'fire-tesla': 4,
  'fire-sniper': 3, 'fire-furnace': 3, 'fire-beacon': 2,
};

const rand = (a: number, b: number): number => a + Math.random() * (b - a);
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const smooth = (v: number, lo: number, hi: number): number => {
  const t = clamp01((v - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
};
const midiHz = (m: number): number => 440 * Math.pow(2, (m - 69) / 12);

// Dm – Bb – F – C（锻造/蒸汽朋克小调进行），root 为 MIDI，tones 为半音偏移
const PROG = [
  { root: 38, tones: [0, 3, 7, 10] },
  { root: 34, tones: [0, 4, 7, 11] },
  { root: 41, tones: [0, 4, 7, 11] },
  { root: 36, tones: [0, 4, 7, 11] },
];

interface ToneOpts {
  type: OscillatorType; from: number; to?: number; dur: number; gain: number;
  delay?: number; at?: number; attack?: number;
  humanize?: number; // 音高微变比例，默认 0.05（±5%）
  partials?: number; // 泛音层强度 0..1
  filterFreq?: number;
  dest?: GainNode; send?: number; echo?: number; // 混响/延迟发送量
}
interface NoiseOpts {
  dur: number; gain: number; filterFreq: number; filterTo?: number;
  type?: BiquadFilterType; delay?: number; at?: number;
  dest?: GainNode; send?: number;
}

interface Voice {
  id: number; name: string; tier: number; t0: number;
  gain: GainNode; stops: Array<() => void>; dead: boolean;
}

export interface AudioOptions {
  muted?: boolean;
  musicVolume?: number;
  sfxVolume?: number;
  onMuteChange?: (muted: boolean) => void;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private musicFilter: BiquadFilterNode | null = null;
  private delayNode: DelayNode | null = null;
  private reverbIn: GainNode | null = null;
  private delayIn: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private layers: Record<'pad' | 'bass' | 'drums' | 'arp' | 'lead' | 'tension', GainNode> | null = null;

  muted: boolean;
  private musicVolume: number;
  private sfxVolume: number;
  private onMuteChange?: (muted: boolean) => void;

  private intensity = 0.25; // 平滑后的实际强度
  private targetIntensity = 0.25;
  private appliedIntensity = -1;
  private bpm = 108;
  private musicOn = false;
  private schedTimer = 0;
  private step = 0;
  private nextStepAt = 0;

  // 声部注册表（仅 SFX；BGM 声部 tier=-1 不入表、不被抢占）
  private voices = new Map<number, Voice>();
  private voiceSeq = 0;
  private curName = '';
  private curTier = 1;
  private peakVoices = 0;
  private dropped = 0;
  private stolen = 0;

  private lastAt = new Map<string, number>();
  private coinStreak = 0;
  private killCombo = 0;
  private lastKillAt = 0;
  private lastCoinAt = 0;
  private leakStreak = 0;
  private lastLeakAt = 0;
  private lastMegaExplosionAt = -1e9; // 旧调用升格判定
  private lastUpgradeAt = -1e9;

  constructor(opts: AudioOptions = {}) {
    this.muted = opts.muted ?? false;
    this.musicVolume = clamp01(opts.musicVolume ?? 0.9);
    this.sfxVolume = clamp01(opts.sfxVolume ?? 1);
    this.onMuteChange = opts.onMuteChange;
  }

  // 调试/离线测试读数
  get activeSfxVoices(): number { return this.voices.size; }
  get peakSfxVoices(): number { return this.peakVoices; }
  get droppedSfx(): number { return this.dropped; }
  get stolenVoices(): number { return this.stolen; }

  /** 首次用户手势时调用（浏览器自动播放策略）。重复调用安全。 */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    // 主总线：胶水压缩 → 软削波 → 砖墙限幅。任何叠音峰值出不了 0dBFS。
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = AUDIO_LIMITS.limiterThresholdDb;
    limiter.knee.value = 2;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.12;
    limiter.connect(ctx.destination);
    const shaper = ctx.createWaveShaper();
    shaper.curve = makeSoftClipCurve();
    shaper.oversample = '2x';
    shaper.connect(limiter);
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -14;
    glue.knee.value = 18;
    glue.ratio.value = 3;
    glue.attack.value = 0.002;
    glue.release.value = 0.18;
    const makeup = ctx.createGain();
    makeup.gain.value = 1.7; // 补偿胶水压缩的增益衰减，峰值由软削波+限幅兜底
    glue.connect(makeup).connect(shaper);
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 1;
    this.master.connect(glue);

    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = this.sfxVolume;
    this.sfxBus.connect(this.master);
    // BGM 经低通进主总线：压力低时闷、压力高时打开（applyIntensity 驱动截止频率）
    this.musicFilter = ctx.createBiquadFilter();
    this.musicFilter.type = 'lowpass';
    this.musicFilter.frequency.value = 1600;
    this.musicFilter.connect(this.master);
    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = this.musicVolume;
    this.musicBus.connect(this.musicFilter);

    // 混响：合成脉冲响应（立体声指数衰减噪声 + 低通平滑）
    const verb = ctx.createConvolver();
    verb.buffer = this.makeImpulse(2.2, 2.6);
    const verbWet = ctx.createGain();
    verbWet.gain.value = 0.5;
    verb.connect(verbWet).connect(this.master);
    this.reverbIn = ctx.createGain();
    this.reverbIn.connect(verb);

    // 延迟：反馈延迟，环内低通逐圈变暗，尾巴进混响；延迟时间随 BPM 走
    const delay = ctx.createDelay(1);
    delay.delayTime.value = 60 / this.bpm / 2; // 八分音符
    this.delayNode = delay;
    const fb = ctx.createGain();
    fb.gain.value = 0.32;
    const fbLp = ctx.createBiquadFilter();
    fbLp.type = 'lowpass';
    fbLp.frequency.value = 2400;
    delay.connect(fb).connect(fbLp).connect(delay);
    const delayWet = ctx.createGain();
    delayWet.gain.value = 0.45;
    delay.connect(delayWet).connect(this.master);
    delay.connect(this.reverbIn);
    this.delayIn = ctx.createGain();
    this.delayIn.connect(delay);

    const mk = (): GainNode => {
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(this.musicBus as GainNode);
      return g;
    };
    this.layers = { pad: mk(), bass: mk(), drums: mk(), arp: mk(), lead: mk(), tension: mk() };

    const len = ctx.sampleRate;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuf.getChannelData(0);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      lp += 0.35 * (w - lp);
      data[i] = w * 0.7 + lp * 0.6;
    }
    this.applyIntensity(0.1);
    this.startMusic();
  }

  private makeImpulse(dur: number, decay: number): AudioBuffer {
    const ctx = this.ctx as AudioContext;
    const rate = ctx.sampleRate;
    const buf = ctx.createBuffer(2, Math.floor(rate * dur), rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      const pre = Math.floor(rate * 0.012);
      for (let i = pre; i < d.length; i++) {
        const t = (i - pre) / d.length;
        const w = Math.random() * 2 - 1;
        lp += 0.32 * (w - lp);
        d[i] = lp * Math.pow(1 - t, decay) * 1.6;
      }
    }
    return buf;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.02);
    }
    this.onMuteChange?.(muted);
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  setVolumes(music: number, sfx: number): void {
    this.musicVolume = clamp01(music);
    this.sfxVolume = clamp01(sfx);
    if (this.ctx) {
      this.musicBus?.gain.setTargetAtTime(this.musicVolume, this.ctx.currentTime, 0.05);
      this.updateSfxBus();
    }
  }

  /** 战斗强度 0..1：驱动 BGM 分层/速度/亮度。内部平滑，调用方步进推送不跳变。 */
  setMusicIntensity(v: number): void {
    this.targetIntensity = clamp01(v);
    if (!this.musicOn) { // 音乐未跑（未 unlock）时直接对齐，unlock 后不爬坡
      this.intensity = this.targetIntensity;
      this.applyIntensity(0.6);
    }
  }

  private applyIntensity(rampSec: number): void {
    if (!this.ctx || !this.layers) return;
    const i = this.intensity;
    this.appliedIntensity = i;
    const t = this.ctx.currentTime;
    const set = (g: GainNode, v: number): void => {
      g.gain.cancelScheduledValues(t);
      g.gain.setTargetAtTime(v, t, rampSec / 3);
    };
    // 阈值对齐调用方口径：菜单 .22 / 备战 .32 只有 pad+bass，战斗 .45 起鼓入，
    // 敌群多 .6+ arp，Boss/过载 .8+ lead，绝境 .9+ tension 不协和脉冲。
    set(this.layers.pad, 0.5 - 0.16 * smooth(i, 0.8, 1)); // 高压给打击层让位
    set(this.layers.bass, 0.5 + 0.5 * smooth(i, 0.1, 0.5));
    set(this.layers.drums, smooth(i, 0.36, 0.58));
    set(this.layers.arp, smooth(i, 0.52, 0.74));
    set(this.layers.lead, smooth(i, 0.76, 0.94));
    set(this.layers.tension, smooth(i, 0.84, 0.97));
    if (this.musicFilter) {
      const cutoff = 1000 + 4800 * smooth(i, 0.2, 0.95);
      this.musicFilter.frequency.cancelScheduledValues(t);
      this.musicFilter.frequency.setTargetAtTime(cutoff, t, rampSec / 3);
    }
  }

  startMusic(): void {
    if (!this.ctx || this.musicOn) return;
    this.musicOn = true;
    this.step = 0;
    this.nextStepAt = this.ctx.currentTime + 0.06;
    this.schedTimer = window.setInterval(() => this.schedule(), 25);
  }

  stopMusic(): void {
    this.musicOn = false;
    if (this.schedTimer) window.clearInterval(this.schedTimer);
    this.schedTimer = 0;
  }

  private schedule(): void {
    if (!this.ctx || !this.layers) return;
    // 强度与速度平滑跟随目标（每 25ms 一步，约 0.4s 到位，不跳变不拖沓）
    this.intensity += (this.targetIntensity - this.intensity) * 0.07;
    if (Math.abs(this.intensity - this.appliedIntensity) > 0.004) this.applyIntensity(0.3);
    const targetBpm = 102 + 26 * this.intensity; // 102 菜单 → 128 绝境
    this.bpm += (targetBpm - this.bpm) * 0.05;
    if (this.delayNode) {
      const want = 60 / this.bpm / 2;
      if (Math.abs(this.delayNode.delayTime.value - want) > 0.01) {
        this.delayNode.delayTime.setTargetAtTime(want, this.ctx.currentTime, 0.2);
      }
    }
    const stepDur = 60 / this.bpm / 4; // 16 分音符
    while (this.nextStepAt < this.ctx.currentTime + 0.12) {
      if (!this.muted) this.scheduleStep(this.step, this.nextStepAt, stepDur);
      this.step++;
      this.nextStepAt += stepDur;
    }
  }

  private scheduleStep(step: number, at: number, stepDur: number): void {
    const layers = this.layers as NonNullable<typeof this.layers>;
    const i = this.intensity;
    const bar = Math.floor(step / 16);
    const s16 = step % 16;
    const chord = PROG[bar % PROG.length];
    this.curName = 'music';
    this.curTier = -1; // BGM 声部不入注册表、不占 SFX 上限、不被抢占
    const tone = (midi: number, o: Partial<ToneOpts>): void => {
      this.tone({
        type: 'triangle', from: midiHz(midi), dur: stepDur * 2, gain: 0.1,
        at, humanize: 0.006, partials: 0.3, ...o,
      } as ToneOpts);
    };
    if (s16 === 0) {
      // pad：整小节和弦垫
      for (const off of chord.tones) {
        tone(chord.root + 24 + off, {
          type: 'sawtooth', dur: stepDur * 16, gain: 0.035, attack: 0.4,
          filterFreq: 900, dest: layers.pad, send: 0.5,
        });
      }
    }
    if (s16 % 4 === 0) {
      tone(chord.root + 12, { type: 'sine', dur: stepDur * 3.5, gain: 0.22, dest: layers.bass, partials: 0.15 });
    }
    if (s16 === 14 && i > 0.6) {
      // 高压贝斯八度跳音（推着走）
      tone(chord.root + 24, { type: 'sine', dur: stepDur * 1.8, gain: 0.16, dest: layers.bass, partials: 0.2 });
    }
    if (s16 % 8 === 0) {
      this.noise({ dur: 0.12, gain: 0.25, filterFreq: 160, type: 'lowpass', at, dest: layers.drums });
    }
    if (s16 === 14 && i > 0.8) {
      this.noise({ dur: 0.1, gain: 0.18, filterFreq: 160, type: 'lowpass', at, dest: layers.drums });
    }
    if (s16 % 8 === 4) {
      this.noise({ dur: 0.09, gain: 0.12, filterFreq: 3200, type: 'highpass', at, dest: layers.drums, send: 0.2 });
    }
    if (i > 0.65 && s16 % 2 === 1) {
      // 高压踩镲加密到八分音符
      this.noise({ dur: 0.04, gain: 0.045, filterFreq: 7000, type: 'highpass', at, dest: layers.drums });
    }
    if (s16 % 2 === 0) {
      const off = chord.tones[(step / 2) % chord.tones.length];
      tone(chord.root + 36 + off, { type: 'square', dur: stepDur * 1.6, gain: 0.045, filterFreq: 2600, dest: layers.arp, echo: 0.5, send: 0.3 });
    }
    if (s16 === 0 || s16 === 6 || s16 === 10) {
      const off = chord.tones[(bar + s16) % chord.tones.length];
      tone(chord.root + 48 + off, { type: 'triangle', dur: stepDur * 5, gain: 0.09, dest: layers.lead, echo: 0.4, send: 0.45 });
    }
    if (s16 === 0 || s16 === 8) {
      // tension：小九度不协和脉冲 + 低鼓，绝境层专属声纹
      tone(chord.root + 25, {
        type: 'sawtooth', dur: stepDur * 3, gain: 0.05, attack: 0.02,
        filterFreq: 1400, dest: layers.tension, send: 0.4,
      });
      tone(chord.root, { type: 'sine', dur: 0.18, gain: 0.3, dest: layers.tension, partials: 0.05 });
    }
  }

  // ---------- 声部管理：并发上限 / 优先级抢占 / 动态余量 / 闪避 ----------
  private registerVoice(gain: GainNode, t0: number): Voice | null {
    if (this.curTier < 0) return null; // BGM 不入表
    const v: Voice = {
      id: ++this.voiceSeq, name: this.curName, tier: this.curTier, t0,
      gain, stops: [], dead: false,
    };
    this.voices.set(v.id, v);
    this.peakVoices = Math.max(this.peakVoices, this.voices.size);
    this.updateSfxBus();
    return v;
  }

  private unregisterVoice(v: Voice | null): void {
    if (!v || v.dead) return;
    v.dead = true;
    if (this.voices.delete(v.id)) this.updateSfxBus();
  }

  /**
   * 逐声部准入：单个大音效一次加十几个声部，只在入口查上限会被它自己冲破
   * （离线压力测试实测峰值 48）。每个 tone/noise 创建前过这里：
   * tier2/3 先抢占低 tier，tier3 全是大场面时允许溢出到硬上限+6，其余丢弃尾音。
   */
  private admitVoice(): boolean {
    if (this.curTier < 0) return true; // BGM 不限
    const hard = AUDIO_LIMITS.maxSfxVoices;
    const cap = this.curTier >= 3 ? hard : AUDIO_LIMITS.softCapByTier[this.curTier];
    if (this.voices.size < cap) return true;
    if (this.curTier >= 2 && this.stealOne(this.curTier)) return true;
    if (this.curTier >= 3 && this.voices.size < hard + 6) return true;
    this.dropped++;
    return false;
  }

  /** 动态余量：活跃声部越多总线增益越低（1/√n），叠音峰值不随声部数线性涨。 */
  private sfxBusTarget = 1;
  private updateSfxBus(): void {
    if (!this.ctx || !this.sfxBus) return;
    const n = this.voices.size;
    const headroom = n <= 8 ? 1 : Math.max(0.42, Math.sqrt(8 / n));
    const target = this.sfxVolume * headroom;
    // 快攻慢放：声部一帧跳满时余量必须赶在攻击瞬态前压下去，恢复则慢防抽吸
    const tc = target < this.sfxBusTarget ? 0.004 : 0.06;
    this.sfxBusTarget = target;
    this.sfxBus.gain.setTargetAtTime(target, this.ctx.currentTime, tc);
  }

  /** 抢占：偷掉 tier 更低的最旧声部，8ms 淡出防咔哒。返回是否偷到。 */
  private stealOne(belowTier: number): boolean {
    if (!this.ctx) return false;
    let victim: Voice | null = null;
    for (const v of this.voices.values()) {
      if (v.tier >= belowTier) continue;
      if (!victim || v.tier < victim.tier || (v.tier === victim.tier && v.t0 < victim.t0)) victim = v;
    }
    if (!victim) return false;
    const now = this.ctx.currentTime;
    victim.gain.gain.cancelScheduledValues(now);
    victim.gain.gain.setTargetAtTime(0, now, 0.008);
    for (const stop of victim.stops) { try { stop(); } catch { /* 已停 */ } }
    this.stolen++;
    this.unregisterVoice(victim);
    return true;
  }

  /**
   * 准入：同名节流 + 同名并发上限 + tier 软上限。
   * tier3 大场面先抢占低 tier 声部腾位（腾到硬上限-6 为止），保证必响；
   * 低 tier 满额直接丢弃（刷屏音丢了听不出来，破音听得出来）。
   */
  private gate(name: SfxName, minGapMs: number, tier: number): boolean {
    const now = performance.now();
    if (now - (this.lastAt.get(name) ?? 0) < minGapMs) return false;
    const perName = PER_NAME_CAP[name];
    if (perName !== undefined) {
      let same = 0;
      for (const v of this.voices.values()) if (v.name === name) same++;
      if (same >= perName) { this.dropped++; return false; }
    }
    const hard = AUDIO_LIMITS.maxSfxVoices;
    if (tier >= 3) {
      let guard = 0;
      while (this.voices.size > hard - 6 && guard++ < 12 && this.stealOne(3)) { /* 腾位 */ }
      if (this.voices.size >= hard + 6) { this.dropped++; return false; } // 全是大场面才丢
    } else if (this.voices.size >= AUDIO_LIMITS.softCapByTier[tier]) {
      // tier2 可抢 tier0/1 腾位，tier0/1 只丢自己
      if (tier === 2 && this.stealOne(2)) { /* 已腾位 */ }
      else { this.dropped++; return false; }
    }
    this.lastAt.set(name, now);
    return true;
  }

  /** 大音效闪避 BGM：depth 0..1 压低比例，hold 秒后平滑恢复。让大场面顶出来而非靠加音量。 */
  private duckMusic(depth: number, hold: number): void {
    if (!this.ctx || !this.musicBus) return;
    const now = this.ctx.currentTime;
    const g = this.musicBus.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(this.musicVolume * (1 - depth), now, 0.008);
    g.setTargetAtTime(this.musicVolume, now + hold, 0.18);
  }

  // ---------- 合成原语 ----------
  private tone(o: ToneOpts): void {
    if (!this.ctx || !this.sfxBus || !this.admitVoice()) return;
    const ctx = this.ctx;
    const t0 = (o.at ?? ctx.currentTime) + (o.delay ?? 0);
    const human = 1 + rand(-1, 1) * (o.humanize ?? 0.05); // 默认 ±5%
    const gain = o.gain * rand(0.88, 1.08);
    const dur = o.dur * rand(0.92, 1.1);
    const out = ctx.createGain();
    out.gain.value = 0;
    out.gain.setValueAtTime(0, t0);
    out.gain.linearRampToValueAtTime(gain, t0 + (o.attack ?? 0.005));
    out.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    let head: AudioNode = out;
    if (o.filterFreq) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = o.filterFreq;
      out.connect(f);
      head = f;
    }
    head.connect(o.dest ?? this.sfxBus);
    if (o.send && this.reverbIn) {
      const s = ctx.createGain();
      s.gain.value = o.send;
      head.connect(s).connect(this.reverbIn);
    }
    if (o.echo && this.delayIn) {
      const s = ctx.createGain();
      s.gain.value = o.echo;
      head.connect(s).connect(this.delayIn);
    }
    const voice = this.registerVoice(out, t0);
    const mkOsc = (mult: number, g: number, main: boolean): void => {
      const osc = ctx.createOscillator();
      osc.type = o.type;
      osc.frequency.setValueAtTime(o.from * human * mult, t0);
      if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to * human * mult), t0 + dur);
      const og = ctx.createGain();
      og.gain.value = g;
      osc.connect(og).connect(out);
      if (voice) voice.stops.push(() => osc.stop(ctx.currentTime + 0.02));
      if (main) osc.onended = () => this.unregisterVoice(voice);
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
    };
    mkOsc(1, 1, true);
    const p = o.partials ?? 0.4;
    if (p > 0) {
      mkOsc(2, 0.35 * p, false);
      mkOsc(3.01, 0.14 * p, false);
    }
  }

  private noise(o: NoiseOpts): void {
    if (!this.ctx || !this.sfxBus || !this.noiseBuf || !this.admitVoice()) return;
    const ctx = this.ctx;
    const t0 = (o.at ?? ctx.currentTime) + (o.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    src.playbackRate.value = rand(0.9, 1.1);
    const f = ctx.createBiquadFilter();
    f.type = o.type ?? 'lowpass';
    f.frequency.setValueAtTime(o.filterFreq * rand(0.92, 1.08), t0);
    if (o.filterTo) f.frequency.exponentialRampToValueAtTime(Math.max(40, o.filterTo), t0 + o.dur);
    const g = ctx.createGain();
    g.gain.value = 0;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(o.gain * rand(0.88, 1.08), t0 + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
    src.connect(f).connect(g);
    g.connect(o.dest ?? this.sfxBus);
    if (o.send && this.reverbIn) {
      const s = ctx.createGain();
      s.gain.value = o.send;
      g.connect(s).connect(this.reverbIn);
    }
    const voice = this.registerVoice(g, t0);
    if (voice) voice.stops.push(() => src.stop(ctx.currentTime + 0.02));
    src.onended = () => this.unregisterVoice(voice);
    src.start(t0, rand(0, 0.5));
    src.stop(t0 + o.dur + 0.05);
  }

  // ---------- 顶格大场面（各自独立声纹 + 闪避 BGM） ----------
  private bossKillSound(): void {
    // Boss 死亡：次低音坠落 + 双层连环爆 + 铜管式下行和弦收尾转胜利琶音
    this.duckMusic(0.55, 0.7);
    this.tone({ type: 'sine', from: 96, to: 27, dur: 1.15, gain: 0.44, partials: 0.08, send: 0.5 });
    this.noise({ dur: 0.85, gain: 0.4, filterFreq: 1600, filterTo: 70, send: 0.55 });
    this.noise({ dur: 0.6, gain: 0.3, filterFreq: 900, filterTo: 90, delay: 0.16, send: 0.5 });
    this.noise({ dur: 0.5, gain: 0.22, filterFreq: 700, filterTo: 80, delay: 0.34, send: 0.45 });
    [50, 46, 43].forEach((midi, i) => {
      this.tone({
        type: 'sawtooth', from: midiHz(midi), dur: 0.55, gain: 0.11,
        delay: 0.1 + i * 0.17, attack: 0.03, filterFreq: 1100, partials: 0.35, send: 0.55,
      });
    });
    [0, 4, 7, 12].forEach((semi, i) => {
      this.tone({
        type: 'triangle', from: midiHz(74 + semi), dur: 0.5, gain: 0.1,
        delay: 0.62 + i * 0.1, humanize: 0.006, send: 0.55, echo: 0.3,
      });
    });
  }

  private evolveSound(big: boolean): void {
    // 进化/专精：锻锤三击（金属泛音）→ 上行大和弦 → 星尘琶音。big=真进化再加一层低音与闪避。
    this.duckMusic(big ? 0.5 : 0.38, 0.55);
    if (big) this.tone({ type: 'sine', from: 130, to: 40, dur: 0.9, gain: 0.33, partials: 0.1, send: 0.45 });
    [0, 0.14, 0.3].forEach((d, i) => {
      this.tone({
        type: 'square', from: 1240 + i * 420, dur: 0.34, gain: 0.07 - i * 0.012,
        delay: d, humanize: 0.01, partials: 0.85, filterFreq: 5200, send: 0.5,
      });
      this.noise({ dur: 0.07, gain: 0.1, filterFreq: 4800, filterTo: 1600, delay: d, send: 0.3 });
    });
    [0, 4, 7, 12, 16].forEach((semi, i) => {
      this.tone({
        type: 'triangle', from: midiHz(66 + semi), dur: 0.6, gain: 0.11,
        delay: 0.34 + i * 0.09, humanize: 0.006, send: 0.55, echo: 0.3,
      });
    });
    this.noise({ dur: 0.7, gain: 0.05, filterFreq: 7600, filterTo: 3200, type: 'highpass', delay: 0.4, send: 0.45 });
  }

  // ---------- 音效分发 ----------
  /** power 0.5~1.8：分级力度（大体型/Boss 更响更低沉，连杀档位音高更高）。 */
  playSfx(name: SfxName, power = 1): void {
    if (!this.ctx || this.muted) return;
    const pw = Math.min(1.8, Math.max(0.5, power));
    this.curName = name;
    this.curTier = PRIO[name];
    if (name === 'explosion' && pw >= 1.3) this.curTier = 3;
    if (name === 'heartbeat' && pw >= 1.3) this.curTier = 3;
    const tier = this.curTier;
    switch (name) {
      case 'shoot':
        if (!this.gate(name, 45, tier)) return;
        this.tone({ type: 'square', from: rand(880, 990), to: 320, dur: 0.09, gain: 0.06, filterFreq: 3200, partials: 0.2 });
        break;
      case 'explosion':
        if (pw >= 1.55) {
          // 旧调用升格：Boss 死亡量级（场景层以 1.7 调主爆）
          if (!this.gate('bossKill', 500, 3)) return;
          this.curName = 'bossKill';
          this.lastMegaExplosionAt = performance.now();
          this.bossKillSound();
          break;
        }
        if (!this.gate(name, 70, tier)) return;
        this.noise({ dur: 0.5 * pw, gain: Math.min(0.5, 0.38 * pw), filterFreq: 1400 / pw, filterTo: 90, send: 0.5 });
        this.tone({ type: 'sine', from: 130 / pw, to: 38, dur: 0.45 * pw, gain: Math.min(0.46, 0.33 * pw), partials: 0.1 });
        if (pw >= 1.3) this.duckMusic(0.3, 0.35);
        break;
      case 'bossKill':
        if (!this.gate(name, 500, tier)) return;
        this.lastMegaExplosionAt = performance.now();
        this.bossKillSound();
        break;
      case 'evolve':
        if (!this.gate(name, 400, tier)) return;
        this.evolveSound(true);
        break;
      case 'hit':
        // 命中轻响：短噪声擦 + 方波咔哒，55ms 节流防高频塔叠成噪声墙
        if (!this.gate(name, 55, tier)) return;
        this.noise({ dur: 0.05, gain: 0.05 * pw, filterFreq: 3600, filterTo: 1400 });
        this.tone({ type: 'square', from: rand(620, 760) * pw, to: 300, dur: 0.05, gain: 0.028 * pw, filterFreq: 2800, partials: 0.15 });
        break;
      case 'crit':
        // 暴击金属高 ping + 上行泛音，140ms 节流
        if (!this.gate(name, 140, tier)) return;
        this.tone({ type: 'triangle', from: 1560, to: 2340, dur: 0.16, gain: 0.11, humanize: 0.01, partials: 0.5, send: 0.4, echo: 0.25 });
        this.noise({ dur: 0.08, gain: 0.07, filterFreq: 6400, filterTo: 2400, send: 0.3 });
        break;
      case 'kill': {
        // 击杀：碎裂 + 低频 punch（体感重量）+ 连杀音高阶梯（2 秒内逐级爬升，断连重置）
        if (!this.gate(name, 60, tier)) return;
        const nowK = performance.now();
        this.killCombo = nowK - this.lastKillAt < 2000 ? Math.min(this.killCombo + 1, 16) : 0;
        this.lastKillAt = nowK;
        const ladder = Math.pow(2, this.killCombo / 18);
        this.noise({ dur: 0.22 * pw, gain: Math.min(0.32, 0.19 * pw), filterFreq: 1100 / pw, filterTo: 160, send: 0.35 });
        this.tone({ type: 'sine', from: 230 / pw, to: 68, dur: 0.14 * pw, gain: Math.min(0.24, 0.15 * pw), partials: 0.05 });
        this.tone({ type: 'triangle', from: rand(420, 520) / pw * ladder, to: 140 * ladder, dur: 0.18 * pw, gain: 0.09 * pw, partials: 0.6 });
        if (this.killCombo >= 4) {
          this.tone({ type: 'sine', from: midiHz(74 + Math.min(12, this.killCombo)), dur: 0.14, gain: 0.055, humanize: 0.006, send: 0.35 });
        }
        if (this.killCombo >= 9) {
          // 高连杀火花层：和普通击杀拉开听感
          this.noise({ dur: 0.1, gain: 0.05, filterFreq: 7200, filterTo: 3000, type: 'highpass', send: 0.3 });
        }
        break;
      }
      case 'eliteKill':
        // 精英击杀：大爆 + 五度堆叠和弦 + 金币五连琶音 + 闪避（明确高普通击杀一档）
        if (!this.gate(name, 250, tier)) return;
        this.duckMusic(0.32, 0.4);
        this.noise({ dur: 0.55, gain: 0.4, filterFreq: 1300, filterTo: 80, send: 0.55 });
        this.tone({ type: 'sine', from: 110, to: 36, dur: 0.5, gain: 0.34, partials: 0.1 });
        [62, 69, 74].forEach((midi) => {
          this.tone({ type: 'triangle', from: midiHz(midi), dur: 0.45, gain: 0.07, delay: 0.04, humanize: 0.006, send: 0.5 });
        });
        [0, 4, 7, 12, 16].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(76 + semi), dur: 0.2, gain: 0.075, delay: 0.07 + i * 0.06, humanize: 0.006, send: 0.4 });
        });
        break;
      case 'streak': {
        // 连杀：档位越高音越高、和弦越厚（3→5 音）+ 鼓点落点，power 0.8 起步逐档 +0.25
        if (!this.gate(name, 300, tier)) return;
        const tierN = Math.max(0, Math.min(3, Math.round((pw - 0.8) / 0.25)));
        const base = 62 + tierN * 3;
        this.tone({ type: 'sine', from: 170, to: 52, dur: 0.24, gain: 0.24 + tierN * 0.04, partials: 0.05, send: 0.3 });
        [0, 4, 7, 12, 16].slice(0, 3 + Math.min(2, tierN)).forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(base + semi), dur: 0.26, gain: 0.1, delay: i * 0.07, humanize: 0.006, send: 0.45, echo: 0.3 });
        });
        if (tierN >= 2) this.duckMusic(0.22, 0.3);
        break;
      }
      case 'coin': {
        if (!this.gate(name, 40, tier)) return;
        const now = performance.now();
        this.coinStreak = now - this.lastCoinAt < 900 ? Math.min(this.coinStreak + 1, 12) : 0;
        this.lastCoinAt = now;
        const base = 1320 * Math.pow(2, this.coinStreak / 24);
        this.tone({ type: 'triangle', from: base, dur: 0.12, gain: 0.08, humanize: 0.006, send: 0.3, echo: 0.2 });
        this.tone({ type: 'triangle', from: base * 1.5, dur: 0.16, gain: 0.06, delay: 0.05, humanize: 0.006, send: 0.3 });
        break;
      }
      case 'upgrade':
        if (!this.gate(name, 90, tier)) return;
        this.lastUpgradeAt = performance.now();
        [0, 4, 7, 12].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(69 + semi), dur: 0.22, gain: 0.1, delay: i * 0.07, humanize: 0.006, send: 0.4, echo: 0.25 });
        });
        break;
      case 'ui':
        if (!this.gate(name, 30, tier)) return;
        this.tone({ type: 'sine', from: 660, to: 880, dur: 0.07, gain: 0.07, partials: 0.2 });
        break;
      case 'place':
        if (!this.gate(name, 60, tier)) return;
        this.noise({ dur: 0.14, gain: 0.18, filterFreq: 700, filterTo: 180, send: 0.25 });
        this.tone({ type: 'sine', from: 180, to: 90, dur: 0.16, gain: 0.2, partials: 0.2 });
        break;
      case 'leak': {
        // 漏怪：核心钝击 + 双音下行警示 + 碎裂噪声；4 秒内连漏升调升压（越漏越慌）
        if (!this.gate(name, 150, tier)) return;
        const nowL = performance.now();
        this.leakStreak = nowL - this.lastLeakAt < 4000 ? Math.min(this.leakStreak + 1, 5) : 0;
        this.lastLeakAt = nowL;
        const up = 1 + this.leakStreak * 0.07;
        this.duckMusic(0.28, 0.35);
        this.tone({ type: 'sine', from: 120 * up, to: 42, dur: 0.34, gain: 0.34, partials: 0.08 });
        this.noise({ dur: 0.24, gain: 0.2, filterFreq: 1800, filterTo: 300, send: 0.35 });
        [0, 0.15].forEach((d, i) => {
          this.tone({
            type: 'sawtooth', from: (i ? 311 : 415) * up, to: (i ? 233 : 311) * up,
            dur: 0.2, gain: 0.1 + this.leakStreak * 0.012, delay: d, filterFreq: 1800, partials: 0.3, send: 0.35,
          });
        });
        break;
      }
      case 'wave':
        if (!this.gate(name, 200, tier)) return;
        this.tone({ type: 'sawtooth', from: midiHz(50), dur: 0.5, gain: 0.1, attack: 0.06, filterFreq: 1200, send: 0.5 });
        this.tone({ type: 'sawtooth', from: midiHz(57), dur: 0.5, gain: 0.08, delay: 0.12, attack: 0.06, filterFreq: 1200, send: 0.5 });
        break;
      case 'victory':
        if (performance.now() - this.lastUpgradeAt < 150) {
          // 旧调用升格：upgrade+victory 同拍 = 专精/进化大场面，与通关号角区分
          if (!this.gate('evolve', 400, 3)) return;
          this.curName = 'evolve';
          this.evolveSound(false);
          break;
        }
        if (!this.gate(name, 350, tier)) return;
        this.duckMusic(0.4, 0.6);
        [0, 4, 7, 12, 16].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(62 + semi), dur: 0.5, gain: 0.12, delay: i * 0.13, humanize: 0.006, send: 0.5, echo: 0.3 });
        });
        break;
      case 'boss':
        if (performance.now() - this.lastMegaExplosionAt < 300) {
          // 紧跟 Boss 死亡主爆：死亡呻吟下行，不再放登场咆哮（两者必须可区分）
          this.tone({ type: 'sawtooth', from: 110, to: 38, dur: 0.85, gain: 0.2, delay: 0.05, filterFreq: 650, partials: 0.35, send: 0.55 });
          break;
        }
        if (!this.gate(name, 400, tier)) return;
        this.duckMusic(0.35, 0.5);
        this.tone({ type: 'sawtooth', from: 82, to: 55, dur: 0.9, gain: 0.3, filterFreq: 700, partials: 0.4, send: 0.6 });
        this.tone({ type: 'sawtooth', from: 123, to: 82, dur: 0.9, gain: 0.18, delay: 0.08, filterFreq: 900, send: 0.6 });
        this.tone({ type: 'sine', from: 64, to: 36, dur: 0.3, gain: 0.3, delay: 0.04, partials: 0.05 });
        this.noise({ dur: 0.7, gain: 0.16, filterFreq: 500, filterTo: 120, send: 0.5 });
        break;
      case 'skill':
        if (!this.gate(name, 90, tier)) return;
        this.tone({ type: 'sawtooth', from: rand(1400, 1700), to: 240, dur: 0.22, gain: 0.1, filterFreq: 4200, partials: 0.3, send: 0.35 });
        this.noise({ dur: 0.18, gain: 0.1, filterFreq: 5200, filterTo: 900, send: 0.3 });
        break;
      case 'gate':
        if (!this.gate(name, 150, tier)) return;
        this.noise({ dur: 0.45, gain: 0.2, filterFreq: 900, filterTo: 240, send: 0.35 });
        this.tone({ type: 'square', from: 196, to: 147, dur: 0.4, gain: 0.1, filterFreq: 1100, partials: 0.3 });
        this.tone({ type: 'sine', from: 392, dur: 0.3, gain: 0.1, delay: 0.32, humanize: 0.006, send: 0.4 });
        break;
      case 'overload': {
        // 全塔超载：音阶爬升（D 小调五声上行）+ 蒸汽噪声 swell + 闪避
        if (!this.gate(name, 200, tier)) return;
        this.duckMusic(0.3, 0.5);
        [0, 3, 5, 7, 10, 12, 15, 19, 24].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(62 + semi), dur: 0.34, gain: 0.11, delay: i * 0.09, humanize: 0.006, send: 0.45, echo: 0.3 });
          this.tone({ type: 'square', from: midiHz(50 + semi), dur: 0.2, gain: 0.035, delay: i * 0.09, filterFreq: 2400 });
        });
        this.noise({ dur: 1.1, gain: 0.12, filterFreq: 900, filterTo: 5200, send: 0.3 });
        this.tone({ type: 'sine', from: 160, to: 42, dur: 0.8, gain: 0.3, partials: 0.1, send: 0.4 });
        this.tone({ type: 'sawtooth', from: 220, to: 1760, dur: 0.85, gain: 0.045, filterFreq: 3600, send: 0.4 });
        break;
      }
      case 'resonance': {
        // 工坊共鸣：钟声琶音上行 + 五度钟堆 + 低音根音 + 强闪避（翻盘牌必须顶出来）
        if (!this.gate(name, 200, tier)) return;
        this.duckMusic(0.48, 0.65);
        this.tone({ type: 'sine', from: midiHz(38), dur: 1.4, gain: 0.26, partials: 0.3, send: 0.6 });
        this.tone({ type: 'sine', from: 190, to: 48, dur: 0.9, gain: 0.3, partials: 0.1, send: 0.5 });
        this.noise({ dur: 1.0, gain: 0.08, filterFreq: 700, filterTo: 4800, send: 0.45 });
        [62, 69, 74].forEach((midi) => {
          this.tone({ type: 'sine', from: midiHz(midi), dur: 1.1, gain: 0.08, delay: 0.05, humanize: 0.004, partials: 0.55, send: 0.65 });
        });
        [12, 15, 19, 24, 27, 31].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(62 + semi), dur: 0.7, gain: 0.1, delay: 0.08 + i * 0.11, humanize: 0.006, send: 0.6, echo: 0.4 });
        });
        break;
      }
      case 'fire-rivet':
        if (!this.gate(name, 50, tier)) return;
        this.noise({ dur: 0.045, gain: 0.075, filterFreq: 4200, filterTo: 1500 });
        this.tone({ type: 'square', from: rand(980, 1120), to: 340, dur: 0.07, gain: 0.05, filterFreq: 3400, partials: 0.2 });
        break;
      case 'fire-mortar':
        if (!this.gate(name, 120, tier)) return;
        this.noise({ dur: 0.34, gain: 0.3, filterFreq: 900, filterTo: 110, send: 0.45 });
        this.tone({ type: 'sine', from: 150, to: 44, dur: 0.36, gain: 0.3, partials: 0.12, send: 0.35 });
        this.tone({ type: 'triangle', from: 520, to: 980, dur: 0.3, gain: 0.035, delay: 0.05, send: 0.3 }); // 炮弹呼啸
        break;
      case 'fire-cryo':
        if (!this.gate(name, 80, tier)) return;
        this.tone({ type: 'sine', from: rand(1500, 1750), to: 620, dur: 0.18, gain: 0.07, partials: 0.45, send: 0.4, echo: 0.25 });
        this.noise({ dur: 0.14, gain: 0.05, filterFreq: 6800, filterTo: 2600, type: 'highpass', send: 0.3 });
        break;
      case 'fire-tesla':
        if (!this.gate(name, 90, tier)) return;
        this.tone({ type: 'sawtooth', from: rand(1900, 2300), to: 300, dur: 0.16, gain: 0.08, filterFreq: 5200, partials: 0.25, send: 0.35 });
        this.noise({ dur: 0.12, gain: 0.09, filterFreq: 6000, filterTo: 1200, send: 0.3 });
        break;
      case 'fire-sniper':
        if (!this.gate(name, 140, tier)) return;
        this.noise({ dur: 0.28, gain: 0.34, filterFreq: 2600, filterTo: 240, send: 0.55 });
        this.tone({ type: 'sine', from: 210, to: 52, dur: 0.34, gain: 0.32, partials: 0.1, send: 0.4 });
        this.tone({ type: 'triangle', from: 2340, to: 1560, dur: 0.2, gain: 0.05, delay: 0.03, humanize: 0.01, send: 0.45 });
        break;
      case 'fire-furnace':
        if (!this.gate(name, 120, tier)) return;
        this.noise({ dur: 0.4, gain: 0.2, filterFreq: 1100, filterTo: 180, send: 0.4 });
        this.tone({ type: 'sawtooth', from: 130, to: 65, dur: 0.38, gain: 0.14, filterFreq: 800, partials: 0.3 });
        break;
      case 'fire-beacon':
        if (!this.gate(name, 200, tier)) return;
        this.tone({ type: 'triangle', from: midiHz(69), dur: 0.4, gain: 0.08, humanize: 0.006, send: 0.55, echo: 0.35 });
        this.tone({ type: 'triangle', from: midiHz(76), dur: 0.4, gain: 0.06, delay: 0.12, humanize: 0.006, send: 0.55 });
        break;
      case 'firstKill':
        if (!this.gate(name, 500, tier)) return;
        this.duckMusic(0.25, 0.4);
        this.noise({ dur: 0.5, gain: 0.3, filterFreq: 1500, filterTo: 120, send: 0.5 });
        this.tone({ type: 'sine', from: 180, to: 48, dur: 0.5, gain: 0.3, partials: 0.1 });
        [0, 4, 7, 12].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(74 + semi), dur: 0.34, gain: 0.1, delay: 0.05 + i * 0.09, humanize: 0.006, send: 0.5, echo: 0.3 });
        });
        break;
      case 'waveClear':
        if (!this.gate(name, 400, tier)) return;
        this.duckMusic(0.18, 0.35);
        [0, 4, 7, 12].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(66 + semi), dur: 0.42, gain: 0.1, delay: i * 0.1, humanize: 0.006, send: 0.5, echo: 0.3 });
        });
        this.noise({ dur: 0.5, gain: 0.06, filterFreq: 5000, filterTo: 1800, type: 'highpass', send: 0.4 });
        break;
      case 'heartbeat': {
        // 核心危急心跳：双 thump 低音；power≥1.3（核心 ≤20%）加小二度不协和层+第二跳加重
        if (!this.gate(name, 320, tier)) return;
        const gap = pw >= 1.3 ? 0.13 : 0.16;
        [0, gap].forEach((d, i) => {
          this.tone({ type: 'sine', from: i ? 58 : 66, to: 34, dur: 0.16, gain: Math.min(0.45, (i ? 0.3 : 0.42) * pw), delay: d, partials: 0.08 });
        });
        if (pw >= 1.3) {
          this.tone({ type: 'sine', from: 69.3, to: 36, dur: 0.2, gain: 0.16, partials: 0.05 });
        }
        break;
      }
      case 'alarm': {
        // 深压警报：两声下行方波汽笛 + 低脉冲垫底，不循环刷（场景层节流调用）
        if (!this.gate(name, 900, tier)) return;
        this.tone({ type: 'sine', from: 98, to: 55, dur: 0.5, gain: 0.22, partials: 0.1 });
        [0, 0.34].forEach((d) => {
          this.tone({ type: 'square', from: 740, to: 466, dur: 0.3, gain: 0.07, delay: d, filterFreq: 2200, partials: 0.25, send: 0.3 });
        });
        break;
      }
      case 'comeback': {
        // 绝境反杀号角：上行大三和弦 + 冲击低音 + 闪避
        if (!this.gate(name, 500, tier)) return;
        this.duckMusic(0.42, 0.55);
        this.tone({ type: 'sine', from: 150, to: 40, dur: 0.7, gain: 0.32, partials: 0.1, send: 0.5 });
        [0, 4, 7, 12, 16, 19].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(62 + semi), dur: 0.55, gain: 0.11, delay: i * 0.09, humanize: 0.006, send: 0.55, echo: 0.35 });
        });
        this.noise({ dur: 0.6, gain: 0.07, filterFreq: 6000, filterTo: 2000, type: 'highpass', send: 0.45 });
        break;
      }
      case 'error':
        if (!this.gate(name, 120, tier)) return;
        this.tone({ type: 'square', from: 220, to: 185, dur: 0.14, gain: 0.08, filterFreq: 1400 });
        break;
      case 'defeat':
        if (!this.gate(name, 600, tier)) return;
        this.duckMusic(0.6, 1.2);
        [12, 8, 3, 0].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(50 + semi), dur: 0.6, gain: 0.12, delay: i * 0.2, humanize: 0.006, send: 0.5 });
        });
        break;
    }
  }
}

/** 软削波曲线：|x|<0.7 线性直通，之上 tanh 渐近 ±1，限幅器前最后一道保险。 */
function makeSoftClipCurve(): Float32Array<ArrayBuffer> {
  const n = 1024;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const ax = Math.abs(x);
    curve[i] = ax < 0.7 ? x : Math.sign(x) * (0.7 + 0.3 * Math.tanh((ax - 0.7) / 0.3));
  }
  return curve;
}
