// WebAudio 全合成音频引擎骨架。无外部音频文件。
// 去机械声：每声随机音高微变 ±5%（旋律音 ±0.6% 防跑调）、随机力度/衰减、
// 泛音层叠加；合成脉冲混响 + 反馈延迟给空间感（干湿克制）。
// BGM 分层：pad/bass 常开，drums/arp/lead 随 setMusicIntensity(0..1) 平滑淡入。
// 接口：unlock()（首次用户手势时调）/ playSfx(name) / setMusicIntensity(x) /
//       setMuted / setVolumes。玩法音色等 DESIGN.md 后往 SFX 表里加。

export type SfxName =
  | 'shoot' | 'explosion' | 'coin' | 'upgrade' | 'ui'
  | 'place' | 'leak' | 'wave' | 'victory' | 'defeat'
  | 'boss' | 'skill' | 'gate' | 'error' | 'overload' | 'resonance';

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
const BPM = 112;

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
  private reverbIn: GainNode | null = null;
  private delayIn: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private layers: Record<'pad' | 'bass' | 'drums' | 'arp' | 'lead', GainNode> | null = null;

  muted: boolean;
  private musicVolume: number;
  private sfxVolume: number;
  private onMuteChange?: (muted: boolean) => void;

  private intensity = 0.25;
  private musicOn = false;
  private schedTimer = 0;
  private step = 0;
  private nextStepAt = 0;
  private voices = 0;
  private lastAt = new Map<string, number>();
  private coinStreak = 0;
  private lastCoinAt = 0;

  constructor(opts: AudioOptions = {}) {
    this.muted = opts.muted ?? false;
    this.musicVolume = clamp01(opts.musicVolume ?? 0.9);
    this.sfxVolume = clamp01(opts.sfxVolume ?? 1);
    this.onMuteChange = opts.onMuteChange;
  }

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

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = 6;
    comp.attack.value = 0.003;
    comp.release.value = 0.24;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 1;
    this.master.connect(comp);

    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = this.sfxVolume;
    this.sfxBus.connect(this.master);
    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = this.musicVolume;
    this.musicBus.connect(this.master);

    // 混响：合成脉冲响应（立体声指数衰减噪声 + 低通平滑）
    const verb = ctx.createConvolver();
    verb.buffer = this.makeImpulse(2.2, 2.6);
    const verbWet = ctx.createGain();
    verbWet.gain.value = 0.5;
    verb.connect(verbWet).connect(this.master);
    this.reverbIn = ctx.createGain();
    this.reverbIn.connect(verb);

    // 延迟：反馈延迟，环内低通逐圈变暗，尾巴进混响
    const delay = ctx.createDelay(1);
    delay.delayTime.value = 60 / BPM / 2; // 八分音符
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
    this.layers = { pad: mk(), bass: mk(), drums: mk(), arp: mk(), lead: mk() };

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
      this.sfxBus?.gain.setTargetAtTime(this.sfxVolume, this.ctx.currentTime, 0.05);
    }
  }

  /** 战斗强度 0..1：驱动 BGM 分层淡入（pad/bass 常开，drums/arp/lead 渐入）。 */
  setMusicIntensity(v: number): void {
    this.intensity = clamp01(v);
    this.applyIntensity(1.1);
  }

  private applyIntensity(rampSec: number): void {
    if (!this.ctx || !this.layers) return;
    const i = this.intensity;
    const t = this.ctx.currentTime;
    const set = (g: GainNode, v: number): void => {
      g.gain.cancelScheduledValues(t);
      g.gain.setTargetAtTime(v, t, rampSec / 3);
    };
    set(this.layers.pad, 0.5);
    set(this.layers.bass, 0.55 + 0.45 * smooth(i, 0, 0.5));
    set(this.layers.drums, smooth(i, 0.25, 0.55));
    set(this.layers.arp, smooth(i, 0.45, 0.75));
    set(this.layers.lead, smooth(i, 0.7, 0.95));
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
    const stepDur = 60 / BPM / 4; // 16 分音符
    while (this.nextStepAt < this.ctx.currentTime + 0.12) {
      if (!this.muted) this.scheduleStep(this.step, this.nextStepAt, stepDur);
      this.step++;
      this.nextStepAt += stepDur;
    }
  }

  private scheduleStep(step: number, at: number, stepDur: number): void {
    const layers = this.layers as NonNullable<typeof this.layers>;
    const bar = Math.floor(step / 16);
    const s16 = step % 16;
    const chord = PROG[bar % PROG.length];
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
    if (s16 % 8 === 0) {
      this.noise({ dur: 0.12, gain: 0.25, filterFreq: 160, type: 'lowpass', at, dest: layers.drums });
    }
    if (s16 % 8 === 4) {
      this.noise({ dur: 0.09, gain: 0.12, filterFreq: 3200, type: 'highpass', at, dest: layers.drums, send: 0.2 });
    }
    if (s16 % 2 === 0) {
      const off = chord.tones[(step / 2) % chord.tones.length];
      tone(chord.root + 36 + off, { type: 'square', dur: stepDur * 1.6, gain: 0.045, filterFreq: 2600, dest: layers.arp, echo: 0.5, send: 0.3 });
    }
    if (s16 === 0 || s16 === 6 || s16 === 10) {
      const off = chord.tones[(bar + s16) % chord.tones.length];
      tone(chord.root + 48 + off, { type: 'triangle', dur: stepDur * 5, gain: 0.09, dest: layers.lead, echo: 0.4, send: 0.45 });
    }
  }

  // ---------- 合成原语 ----------
  private gate(name: string, minGapMs: number): boolean {
    const now = performance.now();
    if (now - (this.lastAt.get(name) ?? 0) < minGapMs) return false;
    if (this.voices > 40) return false;
    this.lastAt.set(name, now);
    return true;
  }

  private tone(o: ToneOpts): void {
    if (!this.ctx || !this.sfxBus) return;
    const ctx = this.ctx;
    const t0 = (o.at ?? ctx.currentTime) + (o.delay ?? 0);
    const human = 1 + rand(-1, 1) * (o.humanize ?? 0.05); // 默认 ±5%
    const gain = o.gain * rand(0.88, 1.08);
    const dur = o.dur * rand(0.92, 1.1);
    const out = ctx.createGain();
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
    const mkOsc = (mult: number, g: number): void => {
      const osc = ctx.createOscillator();
      osc.type = o.type;
      osc.frequency.setValueAtTime(o.from * human * mult, t0);
      if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to * human * mult), t0 + dur);
      const og = ctx.createGain();
      og.gain.value = g;
      osc.connect(og).connect(out);
      this.voices++;
      osc.onended = () => { this.voices--; };
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
    };
    mkOsc(1, 1);
    const p = o.partials ?? 0.4;
    if (p > 0) {
      mkOsc(2, 0.35 * p);
      mkOsc(3.01, 0.14 * p);
    }
  }

  private noise(o: NoiseOpts): void {
    if (!this.ctx || !this.sfxBus || !this.noiseBuf) return;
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
    this.voices++;
    src.onended = () => { this.voices--; };
    src.start(t0, rand(0, 0.5));
    src.stop(t0 + o.dur + 0.05);
  }

  // ---------- 基础音色 ----------
  playSfx(name: SfxName): void {
    if (!this.ctx || this.muted) return;
    switch (name) {
      case 'shoot':
        if (!this.gate(name, 45)) return;
        this.tone({ type: 'square', from: rand(880, 990), to: 320, dur: 0.09, gain: 0.06, filterFreq: 3200, partials: 0.2 });
        break;
      case 'explosion':
        if (!this.gate(name, 70)) return;
        this.noise({ dur: 0.5, gain: 0.4, filterFreq: 1400, filterTo: 90, send: 0.5 });
        this.tone({ type: 'sine', from: 130, to: 38, dur: 0.45, gain: 0.35, partials: 0.1 });
        break;
      case 'coin': {
        if (!this.gate(name, 40)) return;
        const now = performance.now();
        this.coinStreak = now - this.lastCoinAt < 900 ? Math.min(this.coinStreak + 1, 12) : 0;
        this.lastCoinAt = now;
        const base = 1320 * Math.pow(2, this.coinStreak / 24);
        this.tone({ type: 'triangle', from: base, dur: 0.12, gain: 0.09, humanize: 0.006, send: 0.3, echo: 0.2 });
        this.tone({ type: 'triangle', from: base * 1.5, dur: 0.16, gain: 0.07, delay: 0.05, humanize: 0.006, send: 0.3 });
        break;
      }
      case 'upgrade':
        if (!this.gate(name, 90)) return;
        [0, 4, 7, 12].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(69 + semi), dur: 0.22, gain: 0.1, delay: i * 0.07, humanize: 0.006, send: 0.4, echo: 0.25 });
        });
        break;
      case 'ui':
        if (!this.gate(name, 30)) return;
        this.tone({ type: 'sine', from: 660, to: 880, dur: 0.07, gain: 0.07, partials: 0.2 });
        break;
      case 'place':
        if (!this.gate(name, 60)) return;
        this.noise({ dur: 0.14, gain: 0.18, filterFreq: 700, filterTo: 180, send: 0.25 });
        this.tone({ type: 'sine', from: 180, to: 90, dur: 0.16, gain: 0.2, partials: 0.2 });
        break;
      case 'leak':
        if (!this.gate(name, 120)) return;
        this.tone({ type: 'sawtooth', from: 392, to: 196, dur: 0.32, gain: 0.12, filterFreq: 1600, send: 0.35 });
        break;
      case 'wave':
        if (!this.gate(name, 200)) return;
        this.tone({ type: 'sawtooth', from: midiHz(50), dur: 0.5, gain: 0.1, attack: 0.06, filterFreq: 1200, send: 0.5 });
        this.tone({ type: 'sawtooth', from: midiHz(57), dur: 0.5, gain: 0.08, delay: 0.12, attack: 0.06, filterFreq: 1200, send: 0.5 });
        break;
      case 'victory':
        [0, 4, 7, 12, 16].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(62 + semi), dur: 0.5, gain: 0.12, delay: i * 0.13, humanize: 0.006, send: 0.5, echo: 0.3 });
        });
        break;
      case 'boss':
        if (!this.gate(name, 400)) return;
        this.tone({ type: 'sawtooth', from: 82, to: 55, dur: 0.9, gain: 0.3, filterFreq: 700, partials: 0.4, send: 0.6 });
        this.tone({ type: 'sawtooth', from: 123, to: 82, dur: 0.9, gain: 0.18, delay: 0.08, filterFreq: 900, send: 0.6 });
        this.noise({ dur: 0.7, gain: 0.16, filterFreq: 500, filterTo: 120, send: 0.5 });
        break;
      case 'skill':
        if (!this.gate(name, 90)) return;
        this.tone({ type: 'sawtooth', from: rand(1400, 1700), to: 240, dur: 0.22, gain: 0.1, filterFreq: 4200, partials: 0.3, send: 0.35 });
        this.noise({ dur: 0.18, gain: 0.1, filterFreq: 5200, filterTo: 900, send: 0.3 });
        break;
      case 'gate':
        if (!this.gate(name, 150)) return;
        this.noise({ dur: 0.45, gain: 0.2, filterFreq: 900, filterTo: 240, send: 0.35 });
        this.tone({ type: 'square', from: 196, to: 147, dur: 0.4, gain: 0.1, filterFreq: 1100, partials: 0.3 });
        this.tone({ type: 'sine', from: 392, dur: 0.3, gain: 0.1, delay: 0.32, humanize: 0.006, send: 0.4 });
        break;
      case 'overload': {
        // 全塔超载：音阶爬升（D 小调五声上行）+ 蒸汽噪声 swell
        if (!this.gate(name, 200)) return;
        [0, 3, 5, 7, 10, 12, 15, 19, 24].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(62 + semi), dur: 0.34, gain: 0.11, delay: i * 0.09, humanize: 0.006, send: 0.45, echo: 0.3 });
          this.tone({ type: 'square', from: midiHz(50 + semi), dur: 0.2, gain: 0.035, delay: i * 0.09, filterFreq: 2400 });
        });
        this.noise({ dur: 1.1, gain: 0.12, filterFreq: 900, filterTo: 5200, send: 0.3 });
        break;
      }
      case 'resonance': {
        // 工坊共鸣：钟声琶音上行 + 低音根音
        if (!this.gate(name, 200)) return;
        this.tone({ type: 'sine', from: midiHz(38), dur: 1.4, gain: 0.22, partials: 0.3, send: 0.6 });
        [12, 15, 19, 24, 27, 31].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(62 + semi), dur: 0.7, gain: 0.1, delay: 0.08 + i * 0.11, humanize: 0.006, send: 0.6, echo: 0.4 });
        });
        break;
      }
      case 'error':
        if (!this.gate(name, 120)) return;
        this.tone({ type: 'square', from: 220, to: 185, dur: 0.14, gain: 0.08, filterFreq: 1400 });
        break;
      case 'defeat':
        [12, 8, 3, 0].forEach((semi, i) => {
          this.tone({ type: 'triangle', from: midiHz(50 + semi), dur: 0.6, gain: 0.12, delay: i * 0.2, humanize: 0.006, send: 0.5 });
        });
        break;
    }
  }
}
