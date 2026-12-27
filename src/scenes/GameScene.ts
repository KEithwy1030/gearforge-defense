// 画面层场景：渲染 sim 快照 + 消费事件播表现（粒子/飘字/震屏/响动），输入翻译成 PlayerAction。
// 场景层不改状态、不算杀伤（DESIGN 第 9 节）。题字屏即战场预览（preview 局式演示塔+怪潮）。
import Phaser from 'phaser';
import {
  COLS, ROWS, CORE_CELL, GATE_CELLS, OBSTACLES, PATH_CELLS, RECOMMENDED_SPOTS,
  ENEMIES, TOWERS, isBuildable, isGateCell, towerDisplay,
  type EnemyKind, type PlayerAction, type RunConfig, type Sim, type SimEvent,
  type SimState, type TowerKind,
} from '../view/contract';
import { createGameSim } from '../view/adapter';
import type { AudioEngine } from '../ui/audio';
import { MAPS, evolutionCost, firstSpecCost, isHeatCell, pathCells } from '../sim';
import { getLanguage, t } from '../i18n';

export interface SceneHooks {
  onLoadProgress(p: number): void;
  onLoaded(): void;
  onState(state: SimState): void;
  onEvents(events: SimEvent[], state: SimState): void;
  onCell(col: number, row: number): void;
  getGoldScreenPos(): { x: number; y: number };
  onCoinArrive(): void;
}

// 首屏只载起始 4 塔 + 前期 3 敌（2026-12-24 冷加载再压），其余懒加载
const TOWER_ASSETS = ['tower-cannon', 'tower-mortar']; // 首屏预览只用这两座，冰/电懒加载
const ENEMY_ASSETS = ['enemy-scrap', 'enemy-wheel', 'enemy-tank', 'enemy-drone', 'enemy-splitter', 'enemy-repair', 'enemy-summoner', 'enemy-shield', 'enemy-bomber', 'enemy-juggernaut', 'boss-rustking'];
const SINGLE_ASSETS = [
  'decor-gears', 'decor-pipe', 'decor-crates', 'decor-lamp',
  'particle-dot', 'particle-star', 'particle-gear', 'icon-coin',
  'floor-plate', 'path-track', 'fx-glow', 'fx-muzzle',
];
// 非首屏资产懒加载：Boss 第 10 波、无人机第 7 波、维修蛛第 11 波、绝学叠加件 4 级才用。
const DEFERRED_SHEETS: [string, number][] = [
  ['enemy-juggernaut', 256], ['boss-rustking', 256], ['enemy-drone', 128], ['enemy-repair', 128], ['enemy-summoner', 128],
  ['enemy-splitter', 128], ['enemy-shield', 128], ['enemy-bomber', 128],
  ['tower-sniper', 128], ['tower-aura', 128], ['tower-furnace', 128], ['tower-frost', 128], ['tower-arc', 128],
  ['enemy-tank', 128],
];
const DEFERRED_IMAGES = [
  'upgrade-halo', 'upgrade-twinbarrel', 'upgrade-crystals', 'upgrade-banner',
  'fx-shell', 'fx-arc', 'fx-ice', 'fx-explosion', 'fx-mortar-bomb', 'fx-tracer',
  'fx-aura-ring', 'fx-frost-ring', 'fx-shockwave', 'fx-pillar', 'fx-shard',
];
const FIRST_ENEMY_ASSETS = ['enemy-scrap', 'enemy-wheel'];
const SPEC_OVERLAY: Record<TowerKind, string> = {
  rivet: 'upgrade-twinbarrel', mortar: 'upgrade-banner', cryo: 'upgrade-crystals',
  tesla: 'upgrade-crystals', sniper: 'upgrade-twinbarrel', furnace: 'upgrade-halo', beacon: 'upgrade-banner',
};
const PROJ_ASSET: Partial<Record<TowerKind, string>> = {
  rivet: 'fx-shell', mortar: 'fx-mortar-bomb', cryo: 'fx-ice', sniper: 'fx-tracer', furnace: 'fx-shell',
};

// 每种塔的攻击节奏：蓄力窗(秒)/后坐弹簧恢复(ms)/踢力/压扁量/闪光色/攻击帧停留(ms)。
// 攻击帧自带炮口火光，只停一瞬(55-130ms)就回待机帧，恢复靠弹簧形变——旧版停 300ms+ 是冻结帧。
const KIND_FX: Record<TowerKind, { charge: number; recoil: number; kick: number; squash: number; muzzle: number; color: number; frameHold: number }> = {
  rivet:   { charge: 0.07, recoil: 150, kick: 0.06, squash: 0.11, muzzle: 0.5,  color: 0xffc85e, frameHold: 55 },
  mortar:  { charge: 0.42, recoil: 470, kick: 0.17, squash: 0.30, muzzle: 0.85, color: 0xff9a5e, frameHold: 95 },
  cryo:    { charge: 0.22, recoil: 260, kick: 0.04, squash: 0.16, muzzle: 0.65, color: 0x9fd8ff, frameHold: 110 },
  tesla:   { charge: 0.30, recoil: 230, kick: 0.03, squash: 0.13, muzzle: 0.7,  color: 0x9fe8ff, frameHold: 130 },
  sniper:  { charge: 0.55, recoil: 510, kick: 0.23, squash: 0.26, muzzle: 0.9,  color: 0xffe9b0, frameHold: 85 },
  furnace: { charge: 0.30, recoil: 340, kick: 0.11, squash: 0.22, muzzle: 0.8,  color: 0xff7a3c, frameHold: 130 },
  beacon:  { charge: 0.40, recoil: 360, kick: 0.0,  squash: 0.14, muzzle: 0.7,  color: 0xffd75d, frameHold: 160 },
};
/** 后坐/受击弹簧曲线：t=0 即峰值(与弹丸离膛、命中同帧)，衰减过冲一小段再回正。
 *  旧版 sin 曲线峰值在中段，塔/怪总在命中后 ~100ms 才变形，读作慢半拍。 */
const springK = (u: number): number => Math.exp(-3.4 * u) * Math.cos(u * Math.PI * 1.55);
interface TowerView {
  c: Phaser.GameObjects.Container;
  rig: Phaser.GameObjects.Container;
  sprite: Phaser.GameObjects.Sprite;
  shadow: Phaser.GameObjects.Sprite;
  glow: Phaser.GameObjects.Image;
  baseGlow: Phaser.GameObjects.Image;
  muzzle: Phaser.GameObjects.Image;
  overlay: Phaser.GameObjects.Image | null;
  pips: Phaser.GameObjects.Graphics;
  gear: Phaser.GameObjects.Graphics; // r18 塔基齿环（转速随蓄力/开火）
  gearPhase: number;
  specBeam: Phaser.GameObjects.Graphics | null; // r10 可成绝学光柱
  specTag: Phaser.GameObjects.Text | null;
  aura: Phaser.GameObjects.Image | null;
  kind: TowerKind;
  attackUntil: number;
  lastFireAt: number;
  fireT0: number;
  aimX: number; aimY: number; // 归一化瞄准方向（棋盘像素系）
  chargeK: number;
  bornAt: number;
  level: number; spec: string | null; disabled: boolean;
}
interface EnemyView {
  c: Phaser.GameObjects.Container;
  sprite: Phaser.GameObjects.Sprite;
  outline: Phaser.GameObjects.Sprite; // 深色剪影描边: 同色怪叠在一起也能分清轮廓
  halo: Phaser.GameObjects.Image; // 精锐/Boss 低曝光晕(普通怪隐藏)
  shadow: Phaser.GameObjects.Sprite;
  sepX: number; sepY: number; // 渲染分离偏移(平滑跟随目标, 不抖)
  crowdScale: number; // 密集时体型微缩(平滑, 防邻居进出时大小跳变)
  bar: Phaser.GameObjects.Graphics;
  ring: Phaser.GameObjects.Graphics;
  key: Phaser.GameObjects.Graphics; // r18 背上发条钥匙
  flashUntil: number;
  hitT0: number; hitAmp: number; knockX: number; knockY: number;
  ghostFrac: number; barPopUntil: number; bornAt: number;
  lastX: number; lastY: number;
  lane: number; scaleV: number; tintV: number; dirX: number; dirY: number;
  kind: EnemyKind;
  elite: boolean;
}
interface ProjView {
  img: Phaser.GameObjects.Image;
  halo: Phaser.GameObjects.Image;
  shadow: Phaser.GameObjects.Image | null;
  reticle: Phaser.GameObjects.Graphics | null;
  lastTrailAt: number;
  fromX: number; fromY: number; // 发射点(格坐标)，算抛物线进度用
  totalDist: number;
}

export class GameScene extends Phaser.Scene {
  private hooks!: SceneHooks;
  private audio!: AudioEngine;
  private sim: Sim | null = null;
  private preview = true;
  private paused = false;
  private speed = 1;
  private slowmoUntil = 0;
  private acc = 0;
  private cell = 64;
  private ox = 0;
  private oy = 0;
  private portrait = false; // 竖屏转置棋盘：14 列变竖向，格子 27px -> 43px（390 宽）
  private sheetHold = false; // 营造/塔牌面打开时暂停布防倒计时
  private prepGraceWave = -1; // r10 最后5秒操作宽限已用波次（每波一次，防无限拖）
  private boardC!: Phaser.GameObjects.Container;
  private staticC!: Phaser.GameObjects.Container;
  private rangeG!: Phaser.GameObjects.Graphics;
  private boardStateG!: Phaser.GameObjects.Graphics; // r17 棋盘三态之选格态高亮层
  private invalidG!: Phaser.GameObjects.Graphics; // r17 棋盘三态之无效态红叉层
  private selectG!: Phaser.GameObjects.Graphics;
  private towerC!: Phaser.GameObjects.Container;
  private enemyC!: Phaser.GameObjects.Container;
  private projC!: Phaser.GameObjects.Container;
  private gateC!: Phaser.GameObjects.Container; // r6 门牌层：压在塔/怪之上，桌面甲门不被塔盖
  private fxC!: Phaser.GameObjects.Container;
  private screenC!: Phaser.GameObjects.Container;
  private coreSprite: Phaser.GameObjects.Sprite | null = null;
  private towerViews = new Map<number, TowerView>();
  private enemyViews = new Map<number, EnemyView>();
  private projViews = new Map<number, ProjView>();
  private trailPool: { img: Phaser.GameObjects.Image; until: number }[] = [];
  private backdropGears: Phaser.GameObjects.Image[] = [];
  private lampGlows: Phaser.GameObjects.Image[] = [];
  private flowDots: Phaser.GameObjects.Image[] = [];
  private coreGlow: Phaser.GameObjects.Image | null = null;
  private runKills = 0;
  private ambientAt = 0;
  private emitters = new Map<string, Phaser.GameObjects.Particles.ParticleEmitter>();
  private floaters: { text: Phaser.GameObjects.Text; until: number; vy: number; pop: number; popUntil: number; prio: boolean }[] = [];
  private aimMode = false;
  private fxScale = 1;
  // ---- 光影分级/粒子池（r5）：总活粒子硬上限 + 优先级预留 + fps 自转降级 ----
  private fxQuality: 'auto' | 'high' | 'low' = 'auto';
  private peakAlive = 0;
  private clampedBursts = 0;
  private ringCount = 0;
  private coinCount = 0;
  private killTimes: number[] = [];
  private lastStreakTier = 0;
  private lastHitstopAt = 0;
  private lastShakeAt = 0;
  private runToken = 0;
  private boardInputGuardUntil = 0; // 开局后短暂忽略棋盘点按：手机点「开始」合成鼠标事件穿透到棋盘会误开建塔牌面盖住 dock
  private fpsEma = 60;
  private fpsFrames = 0;
  get fxStats(): { alive: number; cap: number; peakAlive: number; clampedBursts: number; fxScale: number; fps: number } {
    let alive = 0;
    for (const em of this.emitters.values()) alive += em.getAliveParticleCount();
    return { alive, cap: this.particleCap(), peakAlive: this.peakAlive, clampedBursts: this.clampedBursts, fxScale: this.fxScale, fps: Math.round(this.fpsEma) };
  }
  private particleCap(): number { return this.fxQuality === 'low' ? 200 : 420; }
  private lastStatePush = 0;
  private lastIntensityPush = 0;
  private prevHp = new Map<number, number>();
  private previewEnemies: { sprite: Phaser.GameObjects.Sprite; bar: Phaser.GameObjects.Graphics; t: number; speed: number; kind: EnemyKind }[] = [];
  private previewTowers: Phaser.GameObjects.Sprite[] = [];
  private previewMarks: Phaser.GameObjects.Graphics[] = [];
  private ghostRings: Phaser.GameObjects.Graphics[] = [];
  private loaded = false;
  private gateStateKey = '';
  private currentMap: RunConfig['mapId'] = 'sCurve';
  private coreCell: [number, number] = CORE_CELL;
  private selectedCell: [number, number] | null = null;
  // ---- 压力/翻盘演出（表现层本地跟踪，不写 sim） ----
  private dangerG: Phaser.GameObjects.Graphics | null = null; // 路径末段警告（棋盘坐标）
  private desperateClears = 0;
  private prevDeep = false;
  private lastAlarmAt = 0;
  private lastHeartbeatAt = 0;
  private comebackUntil = 0; // 杀伤数字爆发档窗口
  private lastComebackFxAt = 0;
  private coreFracNow = 1;
  private rangePreview: { col: number; row: number; range: number } | null = null;
  private focusShiftY = 0; // r7 塔牌面打开时棋盘上移，选中塔+射程圈露在牌面上方不被全遮
  private focusShiftX = 0; // k34r17重写 边缘射程圈整圈入屏：棋盘横移让位，点选/ghost/FX 坐标同步

  constructor() { super('game'); }

  init(data: { hooks: SceneHooks; audio: AudioEngine }): void {
    this.hooks = data.hooks;
    this.audio = data.audio;
  }

  preload(): void {
    // 懒加载阶段的 progress 不再禁用开始钮（首屏已可点）
    this.load.on('progress', (p: number) => { if (!this.loaded) this.hooks?.onLoadProgress(p); });
    this.load.on('loaderror', () => { /* 单张失败不冻结：create 里生成占位纹理自愈 */ });
    for (const a of TOWER_ASSETS) this.load.spritesheet(a, `assets/${a}.png`, { frameWidth: 128, frameHeight: 128 });
    for (const a of FIRST_ENEMY_ASSETS) this.load.spritesheet(a, `assets/${a}.png`, { frameWidth: 128, frameHeight: 128 });
    this.load.spritesheet('core-heart', 'assets/core-heart.png', { frameWidth: 128, frameHeight: 128 });
    for (const a of SINGLE_ASSETS) this.load.image(a, `assets/${a}.png`);
  }

  create(): void {
    this.cameras.main.setBackgroundColor('rgba(34,49,46,0)');
    // 缺图自愈：生成占位纹理，绝不因素材失败冻结（星尘守卫教训）
    for (const key of [...TOWER_ASSETS, ...FIRST_ENEMY_ASSETS, 'core-heart', ...SINGLE_ASSETS]) {
      if (!this.textures.exists(key)) {
        const g = this.make.graphics({ x: 0, y: 0 }, false);
        g.fillStyle(0xd9a441, 1).fillCircle(32, 32, 28);
        g.generateTexture(key, 64, 64);
        g.destroy();
      }
    }
    for (const a of FIRST_ENEMY_ASSETS) {
      if (!this.anims.exists(`${a}-walk`)) {
        this.anims.create({ key: `${a}-walk`, frames: this.anims.generateFrameNumbers(a, { start: 0, end: 3 }), frameRate: 8, repeat: -1 });
      }
    }
    if (!this.anims.exists('core-pulse')) {
      this.anims.create({ key: 'core-pulse', frames: this.anims.generateFrameNumbers('core-heart', { start: 0, end: 1 }), frameRate: 2, repeat: -1 });
    }

    this.boardC = this.add.container(0, 0).setDepth(1);
    this.staticC = this.add.container(0, 0);
    this.rangeG = this.add.graphics();
    this.boardStateG = this.add.graphics();
    this.invalidG = this.add.graphics();
    this.selectG = this.add.graphics();
    this.towerC = this.add.container(0, 0);
    this.enemyC = this.add.container(0, 0);
    this.projC = this.add.container(0, 0);
    this.gateC = this.add.container(0, 0);
    this.fxC = this.add.container(0, 0);
    this.boardC.add([this.staticC, this.boardStateG, this.rangeG, this.selectG, this.towerC, this.enemyC, this.projC, this.gateC, this.fxC, this.invalidG]);
    this.dangerG = this.add.graphics().setDepth(5);
    this.fxC.add(this.dangerG);
    this.screenC = this.add.container(0, 0).setDepth(50);

    const mkEmitter = (name: string, texture: string, tint: number, blend: string, maxParticles: number) => {
      const em = this.add.particles(0, 0, texture, {
        speed: { min: 40, max: 220 }, lifespan: { min: 280, max: 750 },
        scale: { start: 0.26, end: 0 }, rotate: { min: 0, max: 360 }, // r4 机关火花小粒，不再金球盖塔
        gravityY: 260, emitting: false, tint, maxParticles,
        blendMode: blend === 'ADD' ? Phaser.BlendModes.ADD : Phaser.BlendModes.NORMAL,
      });
      em.setDepth(40);
      this.emitters.set(name, em);
    };
    // 单发射器池上限（合计 620 分配）+ burst() 总活粒子上限 420 双重封顶
    mkEmitter('amber', 'particle-dot', 0xffc85e, 'ADD', 170);
    mkEmitter('star', 'particle-star', 0xffd75d, 'ADD', 150);
    mkEmitter('gear', 'particle-gear', 0xd9a441, 'NORMAL', 130);
    mkEmitter('red', 'particle-dot', 0xff5a47, 'ADD', 60);
    mkEmitter('cyan', 'particle-dot', 0x9fd8ff, 'ADD', 60);
    mkEmitter('smoke', 'particle-dot', 0x8a7a63, 'NORMAL', 50);

    for (let i = 0; i < 24; i++) {
      const text = this.add.text(0, 0, '', {
        fontFamily: '"Noto Sans SC",sans-serif', fontStyle: '900', color: '#ffe9b0',
        stroke: '#2a1a08', strokeThickness: 4,
      }).setOrigin(0.5).setDepth(60).setVisible(false);
      this.screenC.add(text);
      this.floaters.push({ text, until: 0, vy: 0, pop: 0, popUntil: 0, prio: false });
    }

    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      if (performance.now() < this.boardInputGuardUntil) return;
      // r13 DOM 浮层关闭（提示×等）后的合成点按不穿透棋盘
      const domGuard = (window as unknown as { __gfDomGuardUntil?: number }).__gfDomGuardUntil ?? 0;
      if (performance.now() < domGuard) return;
      const dc = Math.floor((p.x - this.ox - this.focusShiftX) / this.cell);
      const dr = Math.floor((p.y - this.oy - this.focusShiftY) / this.cell);
      const col = this.portrait ? dr : dc;
      const row = this.portrait ? dc : dr;
      if (this.preview) return;
      // r15 发光塔影可点：塔影本体高出格子近一格、箭头在格上方，玩家点塔身/箭头
      // 落点常在格外一格。落点距塔影视觉中心 0.85 格内一律吸附到塔影格开建塔菜单。
      if (!this.aimMode && this.sim && this.sim.state.towers.length < 3 && this.sim.state.wave <= 3) {
        const spots: [number, number][] = [[9, 3], [4, 6], [5, 5], [11, 6]]; // 含 r16 内院推荐位，两版都吸附
        for (const [gc, gr] of spots) {
          if (this.sim.state.towers.some((t) => t.col === gc && t.row === gr)) continue;
          const gx = this.ox + this.focusShiftX + this.px(gc, gr);
          const gy = this.oy + this.focusShiftY + this.py(gc, gr) - this.cell * 0.32;
          if (Math.hypot(p.x - gx, p.y - gy) <= this.cell * 0.9) {
            this.hooks.onCell(gc, gr);
            return;
          }
        }
      }
      if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return;
      if (this.aimMode) {
        this.aimMode = false;
        this.dispatch({ type: 'useArcStrike', x: col, y: row });
        return;
      }
      this.hooks.onCell(col, row);
    });

    this.layout();
    this.scale.on('resize', () => this.layout());
    // r13 门牌衬线字体就绪后重绘门牌（首帧可能 fallback）
    document.fonts?.load('900 20px GateSerif', '甲乙门开').then(() => this.drawStatic(true)).catch(() => undefined);
    this.buildPreview();
    this.loaded = true;
    this.hooks.onLoaded();
    this.loadDeferred();
  }

  private loadDeferred(): void {
    for (const [key, frame] of DEFERRED_SHEETS) {
      if (!this.textures.exists(key)) {
        this.load.spritesheet(key, `assets/${key}.png`, { frameWidth: frame, frameHeight: frame });
      }
    }
    for (const key of DEFERRED_IMAGES) {
      if (!this.textures.exists(key)) this.load.image(key, `assets/${key}.png`);
    }
    this.load.once('complete', () => {
      for (const a of ['enemy-drone', 'enemy-repair', 'enemy-summoner', 'enemy-splitter', 'enemy-shield', 'enemy-bomber', 'enemy-tank']) {
        if (this.textures.exists(a) && !this.anims.exists(`${a}-walk`)) {
          this.anims.create({ key: `${a}-walk`, frames: this.anims.generateFrameNumbers(a, { start: 0, end: 3 }), frameRate: 8, repeat: -1 });
        }
      }
      for (const a of ['enemy-juggernaut', 'boss-rustking']) {
        if (this.textures.exists(a) && !this.anims.exists(`${a}-walk`)) {
          this.anims.create({ key: `${a}-walk`, frames: this.anims.generateFrameNumbers(a, { start: 0, end: 3 }), frameRate: 5, repeat: -1 });
        }
      }
    });
    this.load.start();
  }

  // ---------- 布局 ----------
  private layout(): void {
    const w = this.scale.width, h = this.scale.height;
    this.portrait = h > w;
    const topReserve = this.portrait ? 104 : 54; // r10 顶栏两行(金币药丸移出棋盘)
    // r7 三屏统一：标题/布防/战斗同一预留、同一棋盘尺寸与方格比例，不横向拉伸
    const bottomReserve = this.portrait ? 120 : 82; // r10 底部预算≤15%:筹码行+召唤/绝技行
    const colsAcross = this.portrait ? ROWS : COLS;
    const rowsDown = this.portrait ? COLS : ROWS;
    this.cell = Math.floor(Math.min(w / colsAcross, (h - topReserve - bottomReserve) / rowsDown));
    this.cell = Math.max(24, this.cell);
    this.ox = Math.round((w - this.cell * colsAcross) / 2);
    const vSpace = h - topReserve - bottomReserve - this.cell * rowsDown;
    this.oy = Math.round(topReserve + vSpace * (this.portrait ? 0.9 : 0.5)); // r10 手机棋盘贴底部筹码行
    this.boardC.setPosition(this.ox + this.focusShiftX, this.oy + this.focusShiftY);
    document.documentElement.style.setProperty('--board-w', `${this.cell * colsAcross}px`); // r7 桌面控件收拢到棋盘列宽
    this.gateStateKey = '';
    this.drawStatic(true);
    this.drawRangePreview();
    this.drawSelection();
    this.drawBoardStates(); // r17 选格态高亮随布局重绘
    // 实体位置下帧 sync 自转跟随新 cell；预览塔/怪立即重排
    this.positionPreview();
  }

  get layoutInfo(): { cell: number; ox: number; oy: number; portrait: boolean; boardW: number; boardH: number } {
    return {
      cell: this.cell, ox: this.ox + this.focusShiftX, oy: this.oy + this.focusShiftY, portrait: this.portrait,
      boardW: (this.portrait ? ROWS : COLS) * this.cell,
      boardH: (this.portrait ? COLS : ROWS) * this.cell,
    };
  }

  // 格坐标 -> 棋盘像素（竖屏转置：x 向下、y 向右，入口在上、核心在下）
  private px(x: number, y: number): number { return ((this.portrait ? y : x) + 0.5) * this.cell; }
  private py(x: number, y: number): number { return ((this.portrait ? x : y) + 0.5) * this.cell; }

  private drawStatic(force = false): void {
    const gates = this.sim?.state.gates;
    const key = `${this.cell}|${this.portrait ? 'v' : 'h'}|${gates?.A ? 1 : 0}${gates?.B ? 1 : 0}|${this.preview ? 'p' : 'r'}|${this.currentMap}|${this.scale.width}x${this.scale.height}`;
    if (!force && key === this.gateStateKey) return;
    this.gateStateKey = key;
    this.staticC.removeAll(true);
    this.gateC?.removeAll(true);
    this.backdropGears = []; this.lampGlows = []; this.flowDots = [];
    const { width: w, height: h } = this.scale;
    const bw = (this.portrait ? ROWS : COLS) * this.cell;
    const bh = (this.portrait ? COLS : ROWS) * this.cell;
    // 全屏背景：深色钢板 + 两侧祥云纹 + 横梁 + 挂灯，填满棋盘外留白
    const bg = this.add.tileSprite(-this.ox + w / 2, -this.oy + h / 2, w + 560, h + 360, 'floor-plate') // k34r17重写 横移让位时底图不露边
      .setTileScale(0.85).setTint(0x5c7268).setAlpha(1);
    this.staticC.add(bg);
    const shade = this.add.rectangle(-this.ox + w / 2, -this.oy + h / 2, w + 560, h + 360, 0x100b07, 0.2);
    this.staticC.add(shade);
    // 两侧祥云纹水印（替大齿轮）：金线云卷低透明，不抢棋盘
    const cloudSpots: [number, number, number, number][] = [
      [-this.ox + w * 0.035, -this.oy + h * 0.3, 62, 1], [-this.ox + w * 0.965, -this.oy + h * 0.62, 70, -1],
      [-this.ox + w * 0.05, -this.oy + h * 0.82, 52, -1], [-this.ox + w * 0.955, -this.oy + h * 0.16, 48, 1],
    ];
    for (const [gx, gy, gs, flip] of cloudSpots) {
      const cg = this.add.graphics();
      for (const [ox2, oy2, r0] of [[0, 0, gs], [gs * 0.95, gs * 0.34, gs * 0.58], [-gs * 0.9, gs * 0.42, gs * 0.46]] as const) {
        cg.lineStyle(Math.max(2, gs * 0.04), 0xd9a441, 0.13);
        let prev: [number, number] | null = null;
        for (let i = 0; i <= 72; i++) {
          const ang = (i / 72) * Math.PI * 4.4;
          const rad = r0 * (1 - (i / 72) * 0.78);
          const pt: [number, number] = [gx + flip * (ox2 + Math.cos(ang) * rad), gy + oy2 + Math.sin(ang) * rad * 0.62];
          if (prev) cg.lineBetween(prev[0], prev[1], pt[0], pt[1]);
          prev = pt;
        }
        cg.lineBetween(gx + flip * (ox2 + r0 * 0.4), gy + oy2 + r0 * 0.34, gx + flip * (ox2 + r0 * 1.75), gy + oy2 + r0 * 0.34);
      }
      this.staticC.add(cg);
    }
    // 顶部横梁管道 + 挂灯光晕
    for (const fy of [0.045, 0.955]) {
      const pipe = this.add.tileSprite(-this.ox + w / 2, -this.oy + h * fy, w, 22, 'decor-pipe')
        .setTileScale(0.42, 0.42).setTint(0x8a7a52).setAlpha(0.2);
      this.staticC.add(pipe);
    }
    for (let i = 0; i < 5; i++) {
      const lx = -this.ox + w * (0.12 + i * 0.19), ly = -this.oy + h * 0.07;
      const lamp = this.add.image(lx, ly, 'decor-lamp').setDisplaySize(40, 40).setAlpha(0.9);
      const glow = this.add.image(lx, ly + 8, 'fx-glow').setDisplaySize(190, 190)
        .setTint(0xffb36b).setAlpha(0.17).setBlendMode(Phaser.BlendModes.ADD);
      this.staticC.add([glow, lamp]); this.lampGlows.push(glow);
    }
    // 棋盘静态层烘焙：钢板地面棋盘格 + 轨道路径（按走向旋转）+ 黄铜角标营造位 + 装饰密度
    const bake = this.add.container(0, 0);
    // k34r16 棋盘外圈：石板外沿+木框双层过渡，不再一条金线硬切背景
    const slab = this.add.rectangle(bw / 2, bh / 2, bw + 30, bh + 30, 0x3d4a42, 1)
      .setStrokeStyle(2, 0x8a7a52, 0.8);
    const woodFrame = this.add.rectangle(bw / 2, bh / 2, bw + 18, bh + 18, 0x4a2c14, 1)
      .setStrokeStyle(3, 0x7a4a16, 1);
    const boardBg = this.add.rectangle(bw / 2, bh / 2, bw + 8, bh + 8, 0x2c4038, 1)
      .setStrokeStyle(2, 0xd9a441, 0.75);
    bake.add([slab, woodFrame, boardBg]);
    const frameWood = this.add.graphics();
    frameWood.lineStyle(1.4, 0x2a1a0c, 0.55);
    for (let i = 1; i < 16; i++) {
      const fx = (bw + 18) * i / 16 - 9;
      frameWood.lineBetween(fx, -9, fx, 0).lineBetween(fx, bh, fx, bh + 9);
    }
    for (let i = 1; i < 11; i++) {
      const fy = (bh + 18) * i / 11 - 9;
      frameWood.lineBetween(-9, fy, 0, fy).lineBetween(bw, fy, bw + 9, fy);
    }
    frameWood.fillStyle(0xd9a441, 0.9);
    for (const [cx3, cy3] of [[-5, -5], [bw + 5, -5], [-5, bh + 5], [bw + 5, bh + 5]] as const) {
      frameWood.fillCircle(cx3, cy3, 3.2);
    }
    bake.add(frameWood);
    const paths = pathCells(this.currentMap);
    // r16 去棋盘格：地砖按 2.6 格大块平铺统一色，不再逐格交替；院落分区跨格铺色块
    const ground = this.add.tileSprite(bw / 2, bh / 2, bw, bh, 'floor-plate')
      .setTileScale((this.cell * 3.9) / 256, (this.cell * 3.9) / 256).setTint(0x5d7268);
    bake.add(ground);
    bake.add(this.add.rectangle(bw / 2, bh / 2, bw, bh, 0x2c4038, 0.34)); // 压平地砖接缝，地面成片不成格
    const courtG = this.add.graphics();
    // 内院（中段两路之间）青瓷色块、外院暖灰色块，边缘圆角跨格成片
    const court = (c0: number, r0: number, c1: number, r1: number, color: number, alpha: number) => {
      const x0 = this.portrait ? r0 * this.cell : c0 * this.cell;
      const y0 = this.portrait ? c0 * this.cell : r0 * this.cell;
      const w2 = (this.portrait ? r1 - r0 : c1 - c0) * this.cell;
      const h2 = (this.portrait ? c1 - c0 : r1 - r0) * this.cell;
      courtG.fillStyle(color, alpha).fillRoundedRect(x0, y0, w2, h2, this.cell * 0.5);
      courtG.lineStyle(2, 0xd9a441, alpha * 0.55).strokeRoundedRect(x0, y0, w2, h2, this.cell * 0.5);
    };
    court(3.6, 1.7, 10.4, 4.3, 0x2e4a42, 0.5);
    court(2.6, 4.7, 11.4, 7.3, 0x4a3b26, 0.42);
    court(10.6, 0.3, 13.9, 3.6, 0x3d3222, 0.4);
    // 内院太极 faint + 祥云弧：地景纹样不是格子
    const tx = this.px(6.5, 2.95), ty = this.py(6.5, 2.95), tr = this.cell * 0.85;
    courtG.lineStyle(2, 0xe8bc5e, 0.2).strokeCircle(tx, ty, tr);
    courtG.fillStyle(0xe8bc5e, 0.1).fillCircle(tx, ty - tr / 2, tr / 2);
    courtG.fillStyle(0x1c2b26, 0.22).fillCircle(tx, ty + tr / 2, tr / 2);
    courtG.fillStyle(0xe8bc5e, 0.16).fillCircle(tx, ty + tr / 2, tr * 0.13);
    courtG.fillStyle(0x1c2b26, 0.3).fillCircle(tx, ty - tr / 2, tr * 0.13);
    for (const [cc, rr] of [[1.5, 5.5], [12.2, 5.2], [1.8, 2.8]] as const) {
      const cx3 = this.px(cc, rr), cy3 = this.py(cc, rr);
      for (let k2 = 0; k2 < 3; k2++) {
        courtG.lineStyle(2, 0xe8bc5e, 0.16 - k2 * 0.04)
          .beginPath().arc(cx3, cy3, this.cell * (0.32 + k2 * 0.2), Math.PI * 0.15, Math.PI * 1.25).strokePath();
      }
    }
    bake.add(courtG);
    // 暖光池（烘焙）：三团，治内圈空暗
    const glowG = this.add.graphics();
    glowG.fillStyle(0xffb36b, 0.15).fillEllipse(this.px(6.5, 2.5), this.py(6.5, 2.5), this.cell * 9, this.cell * 3);
    glowG.fillStyle(0xff9a5e, 0.16).fillEllipse(this.px(5.5, 5.5), this.py(5.5, 5.5), this.cell * 9, this.cell * 3);
    glowG.fillStyle(0xffd75d, 0.12).fillEllipse(this.px(11, 6), this.py(11, 6), this.cell * 5.5, this.cell * 2.8);
    glowG.fillStyle(0xffc85e, 0.11).fillEllipse(this.px(1.5, 3.5), this.py(1.5, 3.5), this.cell * 4, this.cell * 4.5);
    glowG.fillStyle(0xffb36b, 0.1).fillEllipse(this.px(12, 1.5), this.py(12, 1.5), this.cell * 4.5, this.cell * 3);
    bake.add(glowG);
    // 路径轨道：邻居判定走向，横/竖/弯道
    const isP = (c: number, r: number) => paths.has(`${c},${r}`);
    for (const key2 of paths) {
      const [c, r] = key2.split(',').map(Number);
      const vert = (isP(c, r - 1) || isP(c, r + 1)) && !(isP(c - 1, r) && isP(c + 1, r));
      const img = this.add.image(this.px(c, r), this.py(c, r), 'path-track')
        .setDisplaySize(this.cell, this.cell).setTint(0xe6d9bd);
      if (this.portrait ? !vert : vert) img.setRotation(Math.PI / 2);
      bake.add(img);
    }
    // 路径压暗成深色走廊: 暖色敌人站在深底上才跳得出来(旧版路径与怪同为棕金, 糊成一片)
    const pathShade = this.add.graphics();
    for (const key2 of paths) {
      const [c, r] = key2.split(',').map(Number);
      const dc = this.portrait ? r : c, dr = this.portrait ? c : r;
      pathShade.fillStyle(0x180f07, 0.4)
        .fillRect(dc * this.cell, dr * this.cell, this.cell, this.cell); // r16 整格连片不描边，石板路成一条
    }
    bake.add(pathShade);
    (['A', 'B'] as const).filter((g) => MAPS[this.currentMap].gates[g]).forEach((g) => {
      const open = gates?.[g] ?? false;
      const corr = MAPS[this.currentMap].gates[g]!.corridor;
      for (const cellPos of corr) {
        bake.add(this.add.image(this.px(cellPos.x, cellPos.y), this.py(cellPos.x, cellPos.y), 'path-track')
          .setDisplaySize(this.cell, this.cell).setRotation(this.portrait ? 0 : Math.PI / 2)
          .setTint(open ? 0xe8c476 : 0x6a5844).setAlpha(open ? 1 : 0.8));
      }
      const c0 = corr[0].x, r0 = corr[0].y, c1 = corr[corr.length - 1].x, r1 = corr[corr.length - 1].y;
      // r16 机关门：红漆木门双扇+铜环（开门后敞开变淡），不再齿轮堵门
      const doorG = this.add.graphics();
      const dcx = this.px((c0 + c1) / 2, (r0 + r1) / 2), dcy = this.py((c0 + c1) / 2, (r0 + r1) / 2);
      const dw = this.cell * 0.86, dh = this.cell * 0.98;
      doorG.fillStyle(0x2a1a0c, 0.9).fillRoundedRect(dcx - dw / 2 - 3, dcy - dh / 2 - 3, dw + 6, dh + 6, 6);
      if (!open) {
        doorG.fillStyle(0x8e2f1c, 1).fillRect(dcx - dw / 2, dcy - dh / 2, dw / 2 - 1.5, dh);
        doorG.fillStyle(0x7c2817, 1).fillRect(dcx + 1.5, dcy - dh / 2, dw / 2 - 1.5, dh);
        doorG.lineStyle(2, 0xd9a441, 0.9).strokeRect(dcx - dw / 2, dcy - dh / 2, dw, dh);
        doorG.fillStyle(0xd9a441, 1);
        for (const sx of [-1, 1]) for (let k2 = 0; k2 < 3; k2++) {
          doorG.fillCircle(dcx + sx * dw * 0.24, dcy - dh * 0.3 + k2 * dh * 0.3, Math.max(2, this.cell * 0.045));
        }
        // r18 双铺首环分开挂（旧双环相切读成 ∞）：环心距拉开、环径收小，环顶有铺首座
        doorG.fillStyle(0xd9a441, 1);
        for (const sx of [-1, 1]) doorG.fillCircle(dcx + sx * dw * 0.24, dcy - this.cell * 0.1, Math.max(2.4, this.cell * 0.055));
        doorG.lineStyle(Math.max(2, this.cell * 0.045), 0xffd75d, 1)
          .strokeCircle(dcx - dw * 0.24, dcy + this.cell * 0.02, this.cell * 0.085)
          .strokeCircle(dcx + dw * 0.24, dcy + this.cell * 0.02, this.cell * 0.085);
        // 横闩：木闩横贯双扇+两端闩座，一眼是机关门不是红牌子
        doorG.fillStyle(0x5a3a14, 1).fillRoundedRect(dcx - dw * 0.44, dcy + dh * 0.24, dw * 0.88, dh * 0.11, 3);
        doorG.lineStyle(1.6, 0xd9a441, 0.9).strokeRoundedRect(dcx - dw * 0.44, dcy + dh * 0.24, dw * 0.88, dh * 0.11, 3);
        doorG.fillStyle(0x2a1a0c, 1);
        for (const sx of [-1, 1]) doorG.fillRect(dcx + sx * dw * 0.34 - 3, dcy + dh * 0.2, 6, dh * 0.19);
      } else {
        doorG.fillStyle(0x8e2f1c, 0.55).fillRect(dcx - dw / 2, dcy - dh / 2, dw * 0.16, dh);
        doorG.fillStyle(0x8e2f1c, 0.55).fillRect(dcx + dw / 2 - dw * 0.16, dcy - dh / 2, dw * 0.16, dh);
        doorG.lineStyle(2, 0xd9a441, 0.7).strokeRect(dcx - dw / 2, dcy - dh / 2, dw, dh);
      }
      bake.add(doorG);
      const gateCx = this.px((c0 + c1) / 2, (r0 + r1) / 2);
      const gateCy = this.py((c0 + c1) / 2, (r0 + r1) / 2);
      // r5 门牌与锁错开：牌在左、锁在牌与齿轮之间留空，门字全露（竖屏）；横屏牌在上、锁在牌右
      // r9 门牌缩小并偏移到走廊外侧，不压路径与怪
      // k34r16 门牌缩小并移出路径：牌在走廊外侧空地，不压怪道
      // k34r17重写 桌面乙门牌移位避塔影：乙门牌挪到走廊右侧空地，不压推荐塔影
      const labelX = this.portrait ? gateCx - this.cell * 1.42
        : g === 'B' ? gateCx + this.cell * 1.62 : gateCx - this.cell * 1.05;
      const labelY = this.portrait ? gateCy - this.cell * 1.12
        : g === 'B' ? gateCy - this.cell * 0.18 : gateCy - this.cell * 1.16;
      const plaque = this.add.text(labelX, labelY,
        getLanguage() === 'zh' ? (open ? `${g === 'A' ? '甲' : '乙'}门·已开` : `${g === 'A' ? '甲' : '乙'}门·未闩`)
          : (open ? `Gate ${g === 'A' ? 'Jia' : 'Yi'} open` : `Gate ${g === 'A' ? 'Jia' : 'Yi'}`), {
          // r13 乙字正向可读：门牌衬线子集+放大细描边，乙下钩分明不读成反 2（实测无翻转）
          fontFamily: '"GateSerif","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif',
          fontSize: `${Math.max(13.5, this.cell * 0.32)}px`,
          fontStyle: '900', color: open ? '#ffd75d' : '#fff3d6', stroke: '#2a1a0c', strokeThickness: 1,
          backgroundColor: 'rgba(92,58,28,.96)', padding: { x: 7, y: 2 }, // k34r16 木牌石碑底，消黑牌
        }).setOrigin(0.5);
      const frame = this.add.graphics();
      // 石碑外框+描金内框双线+木纹横线
      frame.fillStyle(0x4c4438, 0.95).fillRoundedRect(labelX - plaque.width / 2 - 4, labelY - plaque.height / 2 - 4,
        plaque.width + 8, plaque.height + 8, 8);
      frame.lineStyle(2, 0xd9a441, 0.95)
        .strokeRoundedRect(labelX - plaque.width / 2 - 4, labelY - plaque.height / 2 - 4,
          plaque.width + 8, plaque.height + 8, 8);
      frame.lineStyle(1, 0xffe9b0, 0.5)
        .strokeRoundedRect(labelX - plaque.width / 2, labelY - plaque.height / 2,
          plaque.width, plaque.height, 6);
      frame.lineStyle(1, 0x2a1a0c, 0.4);
      for (let i = 1; i <= 2; i++) {
        const gy = labelY - plaque.height / 2 + plaque.height * i / 3;
        frame.lineBetween(labelX - plaque.width / 2 + 3, gy, labelX + plaque.width / 2 - 3, gy);
      }
      // k34r18 甲乙门门旁木牌：牌下木桩落地，牌是立在门旁不是浮签
      frame.fillStyle(0x5a3a14, 0.95).fillRect(labelX - 2.5, labelY + plaque.height / 2 + 3, 5, this.cell * 0.34);
      frame.lineStyle(1.2, 0xd9a441, 0.7)
        .lineBetween(labelX - 2.5, labelY + plaque.height / 2 + 3, labelX - 2.5, labelY + plaque.height / 2 + 3 + this.cell * 0.34);
      this.gateC.add([frame, plaque]);
      // r18 门牌旁现代挂锁撤掉：未闩状态由门上横闩+牌面「未闩」表达
    });
    const sparsePreview = this.preview; // r9 标题预览横竖屏都减塔位噪点与装饰
    const obstacleCells: [number, number][] = (!this.preview && this.sim?.state.obstacles?.length)
      ? this.sim.state.obstacles.map((o) => [o.col, o.row] as [number, number])
      : OBSTACLES;
    const obstacleSet = new Set(obstacleCells.map(([c, r]) => `${c},${r}`));
    // r18 蛋托根治：常态不画每格石盘/角标，院落地面成片；石台只在选格态出现（showSelection）。
    // 旺火地只留一团暖光（无描边椭圆），不排成格。
    const padG = this.add.graphics();
    for (let c = 0; c < COLS; c++) {
      for (let r = 0; r < ROWS; r++) {
        if (!isBuildable(c, r) || obstacleSet.has(`${c},${r}`) || paths.has(`${c},${r}`)) continue;
        if (!isHeatCell(c, r)) continue;
        const scx = this.px(c, r), scy = this.py(c, r);
        padG.fillStyle(0xff7a3c, 0.07).fillEllipse(scx, scy + this.cell * 0.14, this.cell * 1.15, this.cell * 0.62);
        padG.fillStyle(0xffb36b, 0.06).fillEllipse(scx, scy + this.cell * 0.14, this.cell * 0.7, this.cell * 0.38);
      }
    }
    // 院落石缝：几条跨格长缝+散点苔痕，打破整片平色但不排格
    padG.lineStyle(1.4, 0x1c2b26, 0.35);
    for (const [fx, fy, tx2, ty2] of [[0.4, 2.2, 3.4, 2.05], [8.2, 0.5, 11.6, 0.72], [1.2, 6.8, 4.6, 7.0], [9.4, 5.6, 13.2, 5.35], [4.8, 3.9, 7.8, 4.15]] as const) {
      padG.lineBetween(this.px(fx - 0.5, fy - 0.5), this.py(fx - 0.5, fy - 0.5), this.px(tx2 - 0.5, ty2 - 0.5), this.py(tx2 - 0.5, ty2 - 0.5));
    }
    bake.add(padG);
    // 路径方向箭头：沿路线每格一个金色小箭头，下半路径同样有引导感
    const arrowG = this.add.graphics();
    const routePts = MAPS[this.currentMap].routes[0];
    for (let i = 1; i < routePts.length; i++) {
      const a = routePts[i - 1], b = routePts[i];
      const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      for (let k2 = 0; k2 < steps; k2++) {
        const fx2 = a.x + (b.x - a.x) * (k2 + 0.5) / steps;
        const fy2 = a.y + (b.y - a.y) * (k2 + 0.5) / steps;
        const cx2 = this.px(fx2, fy2), cy2 = this.py(fx2, fy2);
        let dx2 = Math.sign(b.x - a.x), dy2 = Math.sign(b.y - a.y);
        if (this.portrait) { const tmp = dx2; dx2 = dy2; dy2 = tmp; }
        if (k2 % 2 !== 0) continue; // r17 方向标每2格一枚并提亮，怪从哪来往哪走一眼清
        // r18 石刻双 chevron 替现代三角箭头：两道折线嵌在石板路上
        const L2 = this.cell * 0.13, W2 = this.cell * 0.15;
        arrowG.lineStyle(Math.max(2, this.cell * 0.045), 0xffe9b0, 0.5);
        for (const back of [-0.09, 0.07]) {
          const bx = cx2 + dx2 * this.cell * back, by = cy2 + dy2 * this.cell * back;
          arrowG.lineBetween(bx - dx2 * L2 - dy2 * W2, by - dy2 * L2 + dx2 * W2, bx + dx2 * L2, by + dy2 * L2);
          arrowG.lineBetween(bx + dx2 * L2, by + dy2 * L2, bx - dx2 * L2 + dy2 * W2, by - dy2 * L2 - dx2 * W2);
        }
      }
    }
    bake.add(arrowG);
    // r17 出怪口做强：入口格朱砂双箭头+「怪从这里来」小牌，不靠猜
    {
      const a0 = routePts[0], b0 = routePts[1];
      const ex = Math.max(0, a0.x), ey = Math.max(0, a0.y);
      const ecx = this.px(ex, ey), ecy = this.py(ex, ey);
      let edx = Math.sign(b0.x - a0.x), edy = Math.sign(b0.y - a0.y);
      if (this.portrait) { const tmp = edx; edx = edy; edy = tmp; }
      const eg = this.add.graphics();
      for (const off of [-0.18, 0.04]) { // r18 入口朱砂双 chevron，不用现代三角
        const cx4 = ecx + edx * this.cell * off, cy4 = ecy + edy * this.cell * off;
        const L3 = this.cell * 0.16, W3 = this.cell * 0.19;
        eg.lineStyle(Math.max(3, this.cell * 0.07), 0xc8402a, 0.95);
        eg.lineBetween(cx4 - edx * L3 - edy * W3, cy4 - edy * L3 + edx * W3, cx4 + edx * L3, cy4 + edy * L3);
        eg.lineBetween(cx4 + edx * L3, cy4 + edy * L3, cx4 - edx * L3 + edy * W3, cy4 - edy * L3 - edx * W3);
      }
      bake.add(eg);
      const entryLabelY = ecy - this.cell * 0.52 < this.cell * 0.34 ? ecy + this.cell * 0.66 : ecy - this.cell * 0.52; // r17 入口牌不裁出棋盘上沿
      const entryLabelX = Math.max(this.cell * 1.15, Math.min(bw - this.cell * 1.15, ecx)); // r17 入口牌不裁左右沿
      const entryLabel = this.add.text(entryLabelX, entryLabelY,
        getLanguage() === 'zh' ? '傀儡自此入' : 'Puppets enter here', {
          fontFamily: '"Noto Sans SC",sans-serif', fontSize: `${Math.max(11, this.cell * 0.26)}px`,
          fontStyle: '900', color: '#fff3d6', stroke: '#2a1a0c', strokeThickness: 2,
          backgroundColor: 'rgba(140,47,28,.92)', padding: { x: 5, y: 1 },
        }).setOrigin(0.5);
      this.gateC.add(entryLabel); // k34r18 入口牌置顶层，桌面不被木箱盖
    }
    // 下半棋盘环境密度：空营造格 faint 齿轮水印 + 铆钉点（不抢塔、不像塔）
    const wmG = this.add.graphics();
    for (let c = 0; c < COLS && !sparsePreview; c++) {
      for (let r = 0; r < ROWS; r++) {
        if (paths.has(`${c},${r}`) || isBuildable(c, r)) continue;
        const x = this.px(c, r), y = this.py(c, r);
        const hash = (c * 31 + r * 17) % 5;
        // r18 每格四铆钉撤掉（蛋托母题之一），只留稀疏纹样
        if (hash === 0) { // r16 祥云纹水印替齿轮
          for (let k2 = 0; k2 < 3; k2++) {
            wmG.lineStyle(2, 0xe8bc5e, 0.14 - k2 * 0.035)
              .beginPath().arc(x, y, this.cell * (0.16 + k2 * 0.13), Math.PI * 0.1, Math.PI * 1.3).strokePath();
          }
        } else if (hash === 1) { // 管线槽
          wmG.lineStyle(Math.max(2, this.cell * 0.05), 0x8a6a44, 0.18)
            .lineBetween(x - this.cell * 0.42, y + this.cell * 0.28, x + this.cell * 0.42, y + this.cell * 0.28);
          wmG.fillStyle(0xffc85e, 0.16).fillCircle(x, y + this.cell * 0.28, Math.max(2, this.cell * 0.05));
        } else if (hash === 2) { // 暖色地灯点
          wmG.fillStyle(0xffb36b, 0.07).fillCircle(x, y, this.cell * 0.34);
          wmG.fillStyle(0xffd75d, 0.22).fillCircle(x, y, Math.max(2, this.cell * 0.055));
        } else if (hash === 3) { // 斜纹钢板
          wmG.lineStyle(2, 0xd9a441, 0.09);
          for (let k2 = -1; k2 <= 1; k2++) {
            wmG.lineBetween(x - this.cell * 0.34, y + k2 * this.cell * 0.2 + this.cell * 0.14,
              x + this.cell * 0.34, y + k2 * this.cell * 0.2 - this.cell * 0.14);
          }
        }
      }
    }
    bake.add(wmG);
    // 散布小齿轮地贴（空营造格，低透明不冒充塔）
    for (let c = 0; c < COLS && !sparsePreview; c++) for (let r = 0; r < ROWS; r++) {
      if (!isBuildable(c, r) || obstacleSet.has(`${c},${r}`) || paths.has(`${c},${r}`)) continue;
      if (true) continue; // r11 装饰移出可建区
      bake.add(this.add.image(this.px(c, r), this.py(c, r), 'decor-gears')
        .setDisplaySize(this.cell * 0.88, this.cell * 0.88)
        .setTint(0xd9a441).setAlpha(0.34).setRotation((c * 7 + r * 3) % 6));
    }
    for (const [lc, lr] of [[2, 6], [11, 5], [6, 8], [3, 2], [8, 3], [6, 6], [12, 3]] as const) {
      bake.add(this.add.image(this.px(lc, lr), this.py(lc, lr), 'fx-glow')
        .setDisplaySize(this.cell * 2.8, this.cell * 2.8).setTint(0xffb36b).setAlpha(0.16)
        .setBlendMode(Phaser.BlendModes.ADD));
    }
    // 障碍装饰：实物 + 地面阴影 + 灯位光晕，密度拉满
    const decorAssets = ['decor-crates', 'decor-lamp', 'decor-crates', 'decor-lamp']; // r16 障碍只留木箱宫灯，去齿轮
    const shadowG = this.add.graphics();
    obstacleCells.forEach(([c, r], i) => {
      if (sparsePreview && i % 4 !== 3) return; // r9 预览只留灯，装饰大减
      // k34r18 入口牌一格半内不放木箱（桌面牌被箱盖根因），只留宫灯
      const nearEntry = Math.abs(c - Math.max(0, MAPS[this.currentMap].routes[0][0].x)) <= 1
        && Math.abs(r - MAPS[this.currentMap].routes[0][0].y) <= 1;
      if (nearEntry && decorAssets[i % 4] === 'decor-crates') return;
      shadowG.fillStyle(0x000000, 0.32).fillEllipse(this.px(c, r), this.py(c, r) + this.cell * 0.36, this.cell * 0.8, this.cell * 0.25);
      // r18 障碍只留实物+软影，石座椭圆+红叉撤掉（点它有无效态原因兜底）
      const isPipe = decorAssets[i % 4] === 'decor-pipe';
      bake.add(this.add.image(this.px(c, r), this.py(c, r) + this.cell * 0.38, decorAssets[i % 4])
        .setOrigin(0.5, 1)
        .setDisplaySize(this.cell * (isPipe ? 0.8 : 0.92), this.cell * (isPipe ? 0.58 : 0.92))
        .setTint(isPipe ? 0xa89070 : decorAssets[i % 4] === 'decor-crates' ? 0xbfae94 : 0xe6d0a8).setAlpha(isPipe ? 0.7 : 0.82));
      if (i % 4 === 3) {
        bake.add(this.add.image(this.px(c, r), this.py(c, r) - this.cell * 0.25, 'fx-glow')
          .setDisplaySize(this.cell * 2.6, this.cell * 2.6).setTint(0xffb36b).setAlpha(0.32)
          .setBlendMode(Phaser.BlendModes.ADD));
      }
    });
    bake.add(shadowG);
    // 入口警示条纹 + 熔炉口
    const entry = MAPS[this.currentMap].routes[0][1] ?? { x: 0, y: 1 };
    const stripeG = this.add.graphics();
    const ex = this.px(Math.max(0, entry.x), entry.y) - this.cell * 0.5;
    const ey = this.py(Math.max(0, entry.x), entry.y) - this.cell * 0.5;
    for (let i = 0; i < 6; i++) {
      stripeG.fillStyle(i % 2 ? 0x1d140d : 0xffc85e, 0.9)
        .fillTriangle(ex, ey + i * this.cell / 6, ex, ey + (i + 1) * this.cell / 6, ex + this.cell * 0.16, ey + (i + 0.5) * this.cell / 6);
    }
    bake.add(stripeG);
    // r9 入口不再横躺装饰炮筒（误认塔/堵路感），只留警示条纹与红光
    bake.add(this.add.image(this.px(Math.max(0, entry.x), entry.y) - this.cell * 0.3, this.py(Math.max(0, entry.x), entry.y) - this.cell * 0.15, 'fx-glow')
      .setDisplaySize(this.cell * 2.2, this.cell * 2.2).setTint(0xff5a47).setAlpha(0.3)
      .setBlendMode(Phaser.BlendModes.ADD));
    // 四角铆钉框 + 边缘暗角
    const frameG = this.add.graphics();
    frameG.lineStyle(2, 0xffe9b0, 0.3).strokeRect(4, 4, bw - 8, bh - 8); // r18 边框铆钉排撤掉
    bake.add(frameG);
    const vig = this.add.graphics();
    const vd = Math.min(bw, bh) * 0.16;
    vig.fillGradientStyle(0x0d0805, 0x0d0805, 0x0d0805, 0x0d0805, 0.34, 0.34, 0, 0)
      .fillRect(0, 0, bw, vd);
    vig.fillGradientStyle(0x0d0805, 0x0d0805, 0x0d0805, 0x0d0805, 0, 0, 0.38, 0.38)
      .fillRect(0, bh - vd, bw, vd);
    vig.fillGradientStyle(0x0d0805, 0x0d0805, 0x0d0805, 0x0d0805, 0.3, 0, 0.3, 0)
      .fillRect(0, 0, vd, bh);
    vig.fillGradientStyle(0x0d0805, 0x0d0805, 0x0d0805, 0x0d0805, 0, 0.3, 0, 0.3)
      .fillRect(bw - vd, 0, vd, bh);
    bake.add(vig);
    const rt = this.add.renderTexture(0, 0, bw, bh).setOrigin(0, 0);
    rt.draw(bake);
    bake.destroy(true);
    this.staticC.add(rt);
    // 路径能量流光点（动态）：沿路线流动，指示敌潮方向
    for (let i = 0; i < 26; i++) {
      const dot = this.add.image(0, 0, 'fx-glow').setDisplaySize(this.cell * 0.5, this.cell * 0.5)
        .setTint(0xffc85e).setAlpha(0.4).setBlendMode(Phaser.BlendModes.ADD).setData('t', i / 26);
      this.staticC.add(dot); this.flowDots.push(dot);
    }
    // 核心光晕 + 呼吸动画
    this.coreGlow = this.add.image(this.px(this.coreCell[0], this.coreCell[1]) + (this.portrait ? -this.cell * 0.34 : -this.cell * 0.18), this.py(this.coreCell[0], this.coreCell[1]) - this.cell * 0.25, 'fx-glow')
      .setDisplaySize(this.cell * 3.4, this.cell * 3.4).setTint(0xff9a5e).setAlpha(0.4)
      .setBlendMode(Phaser.BlendModes.ADD);
    this.staticC.add(this.coreGlow);
    // k34r18 机关枢内收：贴边时整座入屏不被屏边切半（只移显示）
    const coreShiftX = this.portrait ? -this.cell * 0.34 : -this.cell * 0.18;
    this.coreSprite = this.add.sprite(this.px(this.coreCell[0], this.coreCell[1]) + coreShiftX, this.py(this.coreCell[0], this.coreCell[1]) + this.cell * 0.42, 'core-heart')
      .setOrigin(0.5, 1).setDisplaySize(this.cell * (this.portrait ? 1.82 : 1.95), this.cell * (this.portrait ? 1.82 : 1.95));
    this.coreSprite.play('core-pulse');
    this.staticC.add(this.coreSprite);
    // 推荐营造位幽灵圈（r7）：金色塔影+双圈+弹跳箭头，一眼可见；位置分散上下半棋盘
    this.ghostRings = [];
    (window as unknown as { __gfGhostSpots?: unknown }).__gfGhostSpots = [];
    void RECOMMENDED_SPOTS;
    if (!this.preview && this.sim && this.sim.state.towers.length < 3 && this.sim.state.wave <= 3) {
      const spots: [number, number, TowerKind][] = [[9, 3, 'mortar'], [5, 5, 'rivet'], [11, 6, 'rivet']]; // r16 连弩推荐位移内院：够得着飞蜂对角线与中下两路
      let primary = true;
      for (const [c, r, kind] of spots) {
        if (this.sim.state.towers.some((t) => t.col === c && t.row === r)) continue;
        if ((this.sim.state.obstacles ?? []).some((o) => o.col === c && o.row === r)) continue;
        const x = this.px(c, r), y = this.py(c, r);
        const g = this.add.graphics();
        g.fillStyle(0xffd75d, primary ? 0.2 : 0.1).fillRoundedRect(x - this.cell * 0.48, y - this.cell * 0.48, this.cell * 0.96, this.cell * 0.96, 10);
        g.lineStyle(Math.max(3, this.cell * 0.07), 0xffe9b0, 1);
        for (const [sx2, sy2] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
          const cx3 = x + sx2 * this.cell * 0.48, cy3 = y + sy2 * this.cell * 0.48;
          g.lineBetween(cx3, cy3, cx3 - sx2 * this.cell * 0.3, cy3);
          g.lineBetween(cx3, cy3, cx3, cy3 - sy2 * this.cell * 0.3);
        }
        this.staticC.add(g); this.ghostRings.push(g);
        const glow = this.add.image(x, y, 'fx-glow').setDisplaySize(this.cell * 2.1, this.cell * 2.1)
          .setTint(0xffc85e).setAlpha(primary ? 0.78 : 0.3).setBlendMode(Phaser.BlendModes.ADD);
        this.staticC.add(glow);
        ((window as unknown as { __gfGhostSpots?: unknown[] }).__gfGhostSpots ??= [])
          .push({ col: c, row: r, x: this.ox + this.focusShiftX + x, y: this.oy + this.focusShiftY + y - this.cell * 0.32 });
        // r17 塔影改描边幽灵：深色剪影垫底+半透明本体，与已建塔一眼分开
        const ghostOutline = this.add.sprite(x, y + this.cell * 0.36, towerDisplay(kind).asset)
          .setOrigin(0.5, 1).setDisplaySize(this.cell * 1.44, this.cell * 1.44)
          .setTint(0x1c1206).setAlpha(0.55);
        this.staticC.add(ghostOutline);
        const ghost = this.add.sprite(x, y + this.cell * 0.36, towerDisplay(kind).asset)
          .setOrigin(0.5, 1).setDisplaySize(this.cell * 1.34, this.cell * 1.34)
          .setTint(0xffe9b0).setAlpha(primary ? 0.58 : 0.45);
        this.staticC.add(ghost);
        // 弹跳箭头（主推荐位）
        const arrow = this.add.graphics();
        if (!primary) arrow.setAlpha(0.45);
        // k34r18 塔影标记去三角：朱砂菱印+金心
        const aw = this.cell * 0.17, ay = y - this.cell * 0.98;
        arrow.fillStyle(0xc8402a, 1).lineStyle(2, 0xffd75d, 1);
        arrow.fillPoints([{ x, y: ay - aw }, { x: x + aw, y: ay }, { x, y: ay + aw }, { x: x - aw, y: ay }], true);
        arrow.strokePoints([{ x, y: ay - aw }, { x: x + aw, y: ay }, { x, y: ay + aw }, { x: x - aw, y: ay }], true);
        arrow.fillStyle(0xfff3d6, 1).fillCircle(x, ay, Math.max(2, this.cell * 0.045));
        this.staticC.add(arrow);
        
        this.tweens.add({ targets: [g, glow], alpha: primary ? 0.72 : 0.45, duration: 520, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
        this.tweens.add({ targets: ghost, alpha: primary ? 0.4 : 0.32, duration: 520, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
        this.tweens.add({ targets: arrow, y: this.cell * 0.16, duration: 420, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
        primary = false;
      }
    }
  }

  /** k34r18 职能印章：朱砂方印内白描剪影——弩机横臂/炮口圆筒/冰晶菱/雷符竖符，
   *  一眼分四塔；去斜杠双竖徽章。等级在塔基木牌刻痕（见 pips）。 */
  private towerMark(kind: TowerKind): Phaser.GameObjects.Graphics {
    const g = this.add.graphics();
    const u = this.cell / 44;
    const y = -this.cell * 1.3;
    const x0 = -this.cell * 0.46;
    g.translateCanvas(x0, 0);
    const sw = 25 * u, sh = 25 * u;
    g.fillStyle(0x8e2f1c, 0.96).fillRoundedRect(-sw / 2, y - sh / 2, sw, sh, 3.5 * u);
    g.lineStyle(1.8 * u, 0xffd75d, 1).strokeRoundedRect(-sw / 2, y - sh / 2, sw, sh, 3.5 * u);
    g.lineStyle(0.9 * u, 0xfff3d6, 0.75).strokeRoundedRect(-sw / 2 + 2.2 * u, y - sh / 2 + 2.2 * u, sw - 4.4 * u, sh - 4.4 * u, 2.4 * u);
    g.lineStyle(2.6 * u, 0xfff3d6, 1);
    if (kind === 'rivet') { // 弩机：横臂+弩身+三矢
      g.lineBetween(-9 * u, y - 5 * u, 9 * u, y - 5 * u);
      g.lineBetween(-9 * u, y - 5 * u, -6.5 * u, y - 1 * u);
      g.lineBetween(9 * u, y - 5 * u, 6.5 * u, y - 1 * u);
      g.lineBetween(0, y - 8 * u, 0, y + 8 * u);
      for (const dx of [-5.5, 0, 5.5]) {
        g.fillStyle(0xffd75d, 1).fillTriangle((dx - 2.2) * u, y + 4 * u, (dx + 2.2) * u, y + 4 * u, dx * u, y + 8.5 * u);
      }
    } else if (kind === 'mortar') { // 炮口：斜筒+圆口+炮弹
      g.lineStyle(4.2 * u, 0xfff3d6, 1).lineBetween(-7 * u, y + 7 * u, 3 * u, y - 5 * u);
      g.lineStyle(2.6 * u, 0xffd75d, 1).strokeCircle(5.5 * u, y - 6.5 * u, 4.6 * u);
      g.fillStyle(0x2a1a0c, 1).fillCircle(5.5 * u, y - 6.5 * u, 2.6 * u);
      g.fillStyle(0xffd75d, 1).fillCircle(-6 * u, y + 8 * u, 3.4 * u);
      g.lineStyle(1.6 * u, 0xfff3d6, 1).strokeCircle(-6 * u, y + 8 * u, 3.4 * u);
    } else if (kind === 'cryo') { // 冰晶：竖菱+横棱
      g.fillStyle(0xf6ecd7, 1).fillPoints([
        { x: 0, y: y - 10 * u }, { x: 6 * u, y: y - 1 * u }, { x: 0, y: y + 10 * u }, { x: -6 * u, y: y - 1 * u },
      ], true);
      g.lineStyle(1.8 * u, 0x8a6a3a, 1);
      g.lineBetween(-6 * u, y - 1 * u, 6 * u, y - 1 * u);
      g.lineBetween(0, y - 10 * u, 0, y + 10 * u);
      g.fillStyle(0xc8402a, 1).fillCircle(0, y - 1 * u, 2 * u);
    } else if (kind === 'tesla') { // 雷符：竖符纸+朱砂雷纹
      g.fillStyle(0xf2c14e, 1).fillRoundedRect(-5.5 * u, y - 10.5 * u, 11 * u, 21 * u, 2 * u);
      g.lineStyle(1 * u, 0x8a5a10, 1).strokeRoundedRect(-5.5 * u, y - 10.5 * u, 11 * u, 21 * u, 2 * u);
      g.fillStyle(0xc8402a, 1).fillPoints([
        { x: 2.6 * u, y: y - 8 * u }, { x: -3.2 * u, y: y + 1 * u }, { x: 0.4 * u, y: y + 1 * u },
        { x: -2.4 * u, y: y + 8.5 * u }, { x: 3.8 * u, y: y - 1.6 * u }, { x: 0.2 * u, y: y - 1.6 * u },
      ], true);
    } else if (kind === 'sniper') { // 神臂弩：长箭贯靶
      g.lineStyle(2.4 * u, 0xffd75d, 1).strokeCircle(5 * u, y, 6.5 * u);
      g.fillStyle(0xffd75d, 1).fillCircle(5 * u, y, 1.9 * u);
      g.lineStyle(2.8 * u, 0xfff3d6, 1).lineBetween(-10 * u, y + 6 * u, 8 * u, y - 1 * u);
      g.fillStyle(0xfff3d6, 1).fillTriangle(-10 * u, y + 6 * u, -5 * u, y + 6.5 * u, -8.5 * u, y + 1.5 * u);
    } else if (kind === 'furnace') { // 熔炉：炉体+焰
      g.lineBetween(-6.5 * u, y + 9 * u, -4.5 * u, y);
      g.lineBetween(6.5 * u, y + 9 * u, 4.5 * u, y);
      g.lineBetween(-4.5 * u, y, 4.5 * u, y);
      g.fillStyle(0xffd75d, 1).fillTriangle(-3.5 * u, y - 1 * u, 3.5 * u, y - 1 * u, 0, y - 10 * u);
      g.fillStyle(0xffd75d, 1).fillCircle(0, y + 5 * u, 2.6 * u);
    } else { // 烽火台：宫灯
      g.strokeRoundedRect(-5.5 * u, y - 7 * u, 11 * u, 14 * u, 4 * u);
      g.lineBetween(0, y - 11 * u, 0, y - 7 * u);
      g.lineBetween(-8 * u, y - 8 * u, 8 * u, y - 8 * u);
      g.fillStyle(0xffd75d, 1).fillCircle(0, y, 2.6 * u);
      g.lineBetween(-3 * u, y + 7 * u, -3 * u, y + 10.5 * u);
      g.lineBetween(3 * u, y + 7 * u, 3 * u, y + 10.5 * u);
    }
    return g;
  }

  // ---------- 预览（标题屏战场） ----------
  private buildPreview(): void {
    const spots: [TowerKind, number, number][] = this.portrait
      ? [['mortar', 9, 3], ['rivet', 4, 6], ['mortar', 11, 5]] // k34r16 预览塔上移，不被主钮切
      : [['rivet', 5, 2], ['mortar', 9, 3], ['mortar', 4, 6], ['rivet', 11, 6], ['rivet', 2, 5], ['mortar', 8, 5]];
    for (const [kind, c, r] of spots) {
      const s = this.add.sprite(this.px(c, r), this.py(c, r) + this.cell * 0.34, towerDisplay(kind).asset)
        .setOrigin(0.5, 1);
      const ASP: Record<string, [number, number]> = { rivet: [0.9, 1.06], mortar: [1.14, 0.9], cryo: [0.86, 1.14] };
      const [aw3, ah3] = ASP[kind] ?? [1, 1];
      s.setDisplaySize(this.cell * (this.portrait ? 1.28 : 1.4) * aw3, this.cell * (this.portrait ? 1.28 : 1.4) * ah3);
      s.setData('cell', [c, r]);
      s.setData('asp', [aw3, ah3]);
      this.towerC.add(s);
      this.previewTowers.push(s);
      const mark = this.towerMark(kind);
      mark.setPosition(this.px(c, r), this.py(c, r) + this.cell * 0.34);
      mark.setData('cell', [c, r]);
      this.towerC.add(mark);
      this.previewMarks.push(mark);
    }
    const kinds: EnemyKind[] = this.portrait
      ? ['scrapper', 'runner', 'scrapper', 'runner', 'scrapper']
      : ['scrapper', 'runner', 'scrapper', 'runner', 'scrapper', 'runner', 'scrapper', 'runner'];
    kinds.forEach((kind, i) => {
      const asset = ENEMIES[kind].asset;
      const s = this.add.sprite(0, 0, asset).setOrigin(0.5, 1);
      s.play(`${asset}-walk`);
      s.anims.setProgress((i % 4) / 4);
      s.setTint([0xffffff, 0xffe2c4, 0xd8e6ff, 0xffd2c2][i % 4]);
      const bar = this.add.graphics();
      this.enemyC.add([s, bar]);
      this.previewEnemies.push({ sprite: s, bar, t: i / kinds.length, speed: 1 / 26, kind });
    });
  }

  private positionPreview(): void {
    for (const s of this.previewTowers) {
      const [c, r] = s.getData('cell') as [number, number];
      const [aw3, ah3] = (s.getData('asp') as [number, number]) ?? [1, 1];
      s.setPosition(this.px(c, r), this.py(c, r) + this.cell * 0.34)
        .setDisplaySize(this.cell * (this.portrait ? 1.28 : 1.4) * aw3, this.cell * (this.portrait ? 1.28 : 1.4) * ah3);
    }
    for (const m of this.previewMarks) {
      const [c, r] = m.getData('cell') as [number, number];
      m.setPosition(this.px(c, r), this.py(c, r) + this.cell * 0.34);
    }
  }

  private clearPreview(): void {
    for (const s of this.previewTowers) s.destroy();
    for (const m of this.previewMarks) m.destroy();
    this.previewMarks = [];
    for (const e of this.previewEnemies) { e.sprite.destroy(); e.bar.destroy(); }
    this.previewTowers = [];
    this.previewEnemies = [];
  }

  // ---------- 对外 API ----------
  get isLoaded(): boolean { return this.loaded; }
  get state(): SimState | null { return this.sim?.state ?? null; }
  get inPreview(): boolean { return this.preview; }

  startRun(config: RunConfig, seed: number): void {
    this.runToken++;
    this.boardInputGuardUntil = performance.now() + 450;
    this.desperateClears = 0; this.prevDeep = false;
    this.comebackUntil = 0; this.coreFracNow = 1;
    (window as unknown as { __gfDesperateClears?: number }).__gfDesperateClears = 0;
    this.killTimes = []; this.lastStreakTier = 0; this.runKills = 0;
    this.clearPreview();
    this.clearEntities();
    this.currentMap = config.mapId;
    this.coreCell = [MAPS[config.mapId].core.x, MAPS[config.mapId].core.y];
    this.sim = createGameSim(config, seed);
    if (this.sim.state.wave === 1 && this.sim.state.phase === 'prep') { (this.sim.state as { prepUnlimited?: boolean }).prepUnlimited = true; (this.sim.state as { prepSecondsLeft: number }).prepSecondsLeft = 9999; }
    this.preview = false;
    this.layout();
    this.paused = false;
    this.prepGraceWave = -1;
    this.acc = 0;
    this.prevHp.clear();
    this.gateStateKey = '';
    this.drawStatic(true);
    this.pushState(true);
  }

  stopToPreview(): void {
    this.runToken++;
    this.prevDeep = false; this.coreFracNow = 1; this.dangerG?.clear();
    this.killTimes = []; this.lastStreakTier = 0;
    this.sim = null;
    this.currentMap = 'sCurve';
    this.coreCell = CORE_CELL;
    this.preview = true;
    this.layout();
    this.clearEntities();
    this.gateStateKey = '';
    this.drawStatic(true);
    if (this.previewTowers.length === 0) this.buildPreview();
    this.positionPreview();
  }

  setPaused(p: boolean): void { this.paused = p; }
  setSheetHold(on: boolean): void {
    const was = this.sheetHold;
    this.sheetHold = on;
    // r10 牌面在最后5秒关掉：倒计时补回5秒再走，不瞬间自转开波打断操作；
    // 已暂停（paused）则保持暂停，本函数绝不解除暂停。
    if (was && !on) this.prepGraceTopUp();
  }

  /** r10 布防最后5秒宽限：玩家正在操作（关牌面/花钱/营造）时把倒计时补回5秒，每波一次。 */
  private prepGraceTopUp(): void {
    const s = this.sim?.state;
    if (!s || s.phase !== 'prep' || this.paused) return;
    if (s.prepSecondsLeft > 5 || s.prepSecondsLeft > 900) return;
    if (this.prepGraceWave === s.wave) return;
    this.prepGraceWave = s.wave;
    (s as { prepSecondsLeft: number }).prepSecondsLeft = 5; // 快照只读标记，底层 sim 字段可写
    this.pushState(true);
  }
  get isPaused(): boolean { return this.paused; }
  setSpeed(n: number): void { this.speed = n; }
  setFxQuality(q: 'auto' | 'high' | 'low'): void {
    this.fxQuality = q;
    this.fxScale = q === 'low' ? 0.4 : 1;
  }
  setAimMode(on: boolean): void { this.aimMode = on; }

  showRange(col: number, row: number, range: number | null): void {
    this.rangePreview = range === null ? null : { col, row, range };
    // r7 塔牌面：选中塔若会被底部牌面遮住，棋盘上移让塔本体+射程圈露在牌面上方
    const hasTower = range !== null;
    let target = 0;
    let targetX = 0;
    if (hasTower) {
      const towerY = this.oy + this.py(col, row);
      const wantY = this.scale.height * (this.portrait ? 0.36 : 0.42);
      target = Math.max(-this.cell * 4.2, Math.min(0, wantY - towerY));
      // k34r17重写 边缘射程圈整圈入屏：圈出左右屏缘时棋盘横移让位（上限一圈半径内）
      const cx = this.ox + this.px(col, row);
      const rPx = (range ?? 0) * this.cell;
      const margin = 6;
      if (cx - rPx < margin) targetX = margin - (cx - rPx);
      else if (cx + rPx > this.scale.width - margin) targetX = (this.scale.width - margin) - (cx + rPx);
      targetX = Math.max(-this.cell * 3.2, Math.min(this.cell * 3.2, targetX));
    }
    if (Math.abs(target - this.focusShiftY) > 1 || Math.abs(targetX - this.focusShiftX) > 1) {
      this.tweens.add({
        targets: this, focusShiftY: target, focusShiftX: targetX, duration: 240, ease: 'Cubic.easeOut',
        onUpdate: () => this.boardC.setPosition(this.ox + this.focusShiftX, this.oy + this.focusShiftY),
      });
    }
    this.drawRangePreview();
  }
  showSelection(col: number | null, row?: number): void {
    this.selectedCell = col === null ? null : [col, row ?? 0];
    this.drawSelection();
    this.drawBoardStates();
  }
  /** r17 棋盘三态：常态石台淡显（静态层）/ 选格态只高亮可建空位、已占灰环、不可建淡叉 /
   * 无效态红叉抖动（flashInvalidCell）。选已有塔时不高亮全场，只留选中框。 */
  private drawBoardStates(): void {
    if (!this.boardStateG) return;
    this.boardStateG.clear();
    if (!this.selectedCell || !this.sim || this.preview) return;
    const [sc, sr] = this.selectedCell;
    if (this.sim.state.towers.some((t) => t.col === sc && t.row === sr)) return;
    const paths = pathCells(this.currentMap);
    const obstacles = new Set((this.sim.state.obstacles ?? []).map((o) => `${o.col},${o.row}`));
    const gateCells = new Set<string>();
    for (const g of ['A', 'B'] as const) {
      for (const c of MAPS[this.currentMap].gates[g]?.corridor ?? []) gateCells.add(`${c.x},${c.y}`);
    }
    const core = MAPS[this.currentMap].core;
    const g = this.boardStateG;
    for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) {
      const x = this.px(c, r), y = this.py(c, r);
      const occupied = this.sim.state.towers.some((t) => t.col === c && t.row === r);
      const blocked = paths.has(`${c},${r}`) || obstacles.has(`${c},${r}`)
        || gateCells.has(`${c},${r}`) || (c === core.x && r === core.y);
      // r18 选格态石台用压扁八角形（石作台座），不用椭圆坑
      const octa = (cx2: number, cy2: number, rx: number, ry: number) => {
        const pts: { x: number; y: number }[] = [];
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
          pts.push({ x: cx2 + Math.cos(a) * rx, y: cy2 + Math.sin(a) * ry });
        }
        return pts;
      };
      if (occupied) {
        g.lineStyle(2, 0x9a8a70, 0.5).strokePoints(octa(x, y + this.cell * 0.2, this.cell * 0.42, this.cell * 0.24), true);
      } else if (blocked) {
        const d = this.cell * 0.09;
        g.lineStyle(2, 0xc8402a, 0.22)
          .lineBetween(x - d, y - d, x + d, y + d).lineBetween(x + d, y - d, x - d, y + d);
      } else {
        // 可建空位：八角石台提亮，选中格更亮+内圈
        const sel = c === sc && r === sr;
        const cy2 = y + this.cell * 0.2;
        // k34r18 塔位石座阵纹融入地面：青灰石座+同心阵纹+四方刻痕，非金色贴纸
        g.fillStyle(0x4c5a50, sel ? 0.62 : 0.34)
          .fillPoints(octa(x, cy2, this.cell * 0.44, this.cell * 0.26), true);
        g.fillStyle(0x8a9a8c, sel ? 0.30 : 0.14)
          .fillPoints(octa(x, cy2, this.cell * 0.36, this.cell * 0.20), true);
        g.lineStyle(sel ? 3 : 2, sel ? 0xffd75d : 0xc9b98a, sel ? 1 : 0.55)
          .strokePoints(octa(x, cy2, this.cell * 0.44, this.cell * 0.26), true);
        g.lineStyle(1.6, 0xe8d9a8, sel ? 0.95 : 0.45)
          .strokeEllipse(x, cy2, this.cell * 0.52, this.cell * 0.28)
          .strokeEllipse(x, cy2, this.cell * 0.30, this.cell * 0.16);
        for (const [tx3, ty3] of [[-0.44, 0], [0.44, 0], [0, -0.26], [0, 0.26]] as const) {
          g.lineBetween(x + tx3 * this.cell * 0.82, cy2 + ty3 * this.cell * 0.82,
            x + tx3 * this.cell, cy2 + ty3 * this.cell);
        }
        g.fillStyle(sel ? 0xc8402a : 0xd9c98a, sel ? 0.95 : 0.5)
          .fillCircle(x, cy2, Math.max(2, this.cell * (sel ? 0.055 : 0.04)));
      }
    }
  }
  /** r17 无效态：点怪道/障碍/机关枢时红叉闪现+横向抖动，不再静默无反馈。 */
  flashInvalidCell(col: number, row: number): void {
    if (!this.invalidG) return;
    const x = this.px(col, row), y = this.py(col, row);
    const draw = (dx: number, alpha: number) => {
      this.invalidG.clear();
      const d = this.cell * 0.26;
      this.invalidG.fillStyle(0xc8402a, 0.28 * alpha)
        .fillRoundedRect(x - this.cell * 0.44 + dx, y - this.cell * 0.44, this.cell * 0.88, this.cell * 0.88, 8);
      this.invalidG.lineStyle(Math.max(3, this.cell * 0.07), 0xff5a47, alpha)
        .lineBetween(x - d + dx, y - d, x + d + dx, y + d)
        .lineBetween(x + d + dx, y - d, x - d + dx, y + d);
    };
    const t0 = performance.now();
    const tick = () => {
      const k = (performance.now() - t0) / 620;
      if (k >= 1) { this.invalidG.clear(); return; }
      draw(Math.sin(k * Math.PI * 5) * this.cell * 0.07 * (1 - k), 1 - k * 0.55);
      requestAnimationFrame(tick);
    };
    tick();
  }
  private drawRangePreview(): void {
    if (!this.rangeG) return;
    this.rangeG.clear();
    if (!this.rangePreview) return;
    const { col, row, range } = this.rangePreview;
    if (range > 0) {
      const cx4 = this.px(col, row), cy4 = this.py(col, row), rr = range * this.cell;
      this.rangeG.fillStyle(0xffd75d, 0.13).fillCircle(cx4, cy4, rr);
      this.rangeG.lineStyle(4, 0xffd75d, 0.95);
      for (let i = 0; i < 40; i += 2) {
        const a1 = (i / 40) * Math.PI * 2, a2 = ((i + 1) / 40) * Math.PI * 2;
        this.rangeG.lineBetween(cx4 + Math.cos(a1) * rr, cy4 + Math.sin(a1) * rr, cx4 + Math.cos(a2) * rr, cy4 + Math.sin(a2) * rr);
      }
    }
  }
  private drawSelection(): void {
    if (!this.selectG) return;
    this.selectG.clear();
    if (!this.selectedCell) return;
    const [c, r] = this.selectedCell;
    const dc = this.portrait ? r : c;
    const dr = this.portrait ? c : r;
    const x0 = dc * this.cell + 2, y0 = dr * this.cell + 2, sz = this.cell - 4, arm = this.cell * 0.3;
    this.selectG.lineStyle(3.5, 0xffd75d, 1);
    for (const [sx2, sy2] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const cx3 = x0 + sx2 * sz, cy3 = y0 + sy2 * sz;
      this.selectG.lineBetween(cx3, cy3, cx3 + (sx2 ? -arm : arm), cy3);
      this.selectG.lineBetween(cx3, cy3, cx3, cy3 + (sy2 ? -arm : arm));
    }
    const mx = x0 + sz / 2, my = y0 + sz / 2, dd = this.cell * 0.13;
    this.selectG.lineStyle(2.5, 0xc8402a, 1);
    this.selectG.lineBetween(mx, my - dd, mx + dd, my); this.selectG.lineBetween(mx + dd, my, mx, my + dd);
    this.selectG.lineBetween(mx, my + dd, mx - dd, my); this.selectG.lineBetween(mx - dd, my, mx, my - dd);
  }

  dispatch(action: PlayerAction): SimEvent[] {
    if (!this.sim) return [];
    const events = this.sim.dispatch(action);
    // r10 最后5秒还在花钱/营造/进阶（含一指快花）：补5秒宽限，别自转开波打断
    const spendy = ['build', 'upgrade', 'chooseSpec', 'evolve', 'overcharge', 'overchargeAll',
      'buyCorePlating', 'chooseOverloadBranch', 'placeWager', 'buyHeartgearOverclock'].includes(action.type);
    if (spendy && !events.some((e) => e.type === 'actionRejected')) this.prepGraceTopUp();
    this.processEvents(events);
    this.pushState(true);
    return events;
  }

  private clearEntities(): void {
    for (const v of this.towerViews.values()) v.c.destroy();
    for (const v of this.enemyViews.values()) v.c.destroy();
    for (const v of this.projViews.values()) { v.img.destroy(); v.halo.destroy(); v.shadow?.destroy(); v.reticle?.destroy(); }
    this.towerViews.clear(); this.enemyViews.clear(); this.projViews.clear();
    this.selectedCell = null; this.rangePreview = null; this.focusShiftY = 0; this.focusShiftX = 0;
    this.boardC?.setPosition(this.ox, this.oy);
    this.drawRangePreview(); this.drawSelection();
  }

  // ---------- 主循环 ----------
  update(time: number, deltaMs: number): void {
    // fps 自转降级（auto 档）：持续掉帧逐级压粒子量，回稳再逐级恢复
    if (deltaMs > 0 && deltaMs < 250) {
      this.fpsEma += (1000 / deltaMs - this.fpsEma) * 0.04;
      if (this.fxQuality === 'auto' && ++this.fpsFrames >= 90) {
        this.fpsFrames = 0;
        if (this.fpsEma < 32) this.fxScale = Math.max(0.3, this.fxScale - 0.25);
        else if (this.fpsEma < 46) this.fxScale = Math.max(0.45, this.fxScale - 0.15);
        else if (this.fpsEma > 57 && this.fxScale < 1) this.fxScale = Math.min(1, this.fxScale + 0.15);
      }
    }
    this.updateAmbient(time, deltaMs);
    if (this.preview) {
      this.updatePreview(time, deltaMs);
      return;
    }
    if (!this.sim) return;
    const prepHeld = this.sheetHold && this.sim.state.phase === 'prep';
    if (!this.paused && !prepHeld) {
      const slowmo = time < this.slowmoUntil ? 0.3 : 1;
      // r9：布防倒计时按真实秒走，3x 只加速战斗、不加速自转开波（牌面打开另有 sheetHold 全暂停）
      const effSpeed = this.sim.state.phase === 'prep' ? 1 : this.speed;
      this.acc += Math.min(0.1, deltaMs / 1000) * effSpeed * slowmo;
      let steps = 0;
      const batch: SimEvent[] = [];
      while (this.acc >= 1 / 30 && steps < 14) {
        batch.push(...this.sim.step());
        this.acc -= 1 / 30;
        steps++;
      }
      if (steps === 14) this.acc = 0;
      if (batch.length) this.processEvents(batch);
    }
    this.updatePressureFx(time);
    this.syncEntities(time, deltaMs);
    this.updateFloaters(time, deltaMs);
    if (time - this.lastStatePush > 120) this.pushState(false);
    if (time - this.lastIntensityPush > 500) {
      this.lastIntensityPush = time;
      const s = this.sim.state;
      let intensity = 0.22;
      if (s.phase === 'combat') {
        intensity = 0.45 + Math.min(0.3, s.enemies.length / 60) + Math.min(0.15, s.wave / 140);
        if (s.enemies.some((e) => e.kind === 'juggernaut' || e.kind === 'rustKing')) intensity += 0.18;
        if ((s.overloadLeft ?? 0) > 0) intensity += 0.12;
      } else if (s.phase === 'prep') intensity = 0.32;
      this.audio.setMusicIntensity(Math.min(1, intensity));
    }
  }

  private updatePreview(time: number, deltaMs: number): void {
    const wps: [number, number][] = [[-0.3, 1], [10, 1], [10, 4], [3, 4], [3, 7], [13, 7]]; // k34r16 左缘敌不切
    const segs: number[] = [];
    let total = 0;
    for (let i = 1; i < wps.length; i++) {
      const d = Math.hypot(wps[i][0] - wps[i - 1][0], wps[i][1] - wps[i - 1][1]);
      segs.push(d); total += d;
    }
    for (const e of this.previewEnemies) {
      e.t = (e.t + (deltaMs / 1000) * e.speed) % 1;
      let d = e.t * total;
      let x = wps[0][0], y = wps[0][1];
      for (let i = 0; i < segs.length; i++) {
        if (d <= segs[i]) {
          const f = segs[i] === 0 ? 0 : d / segs[i];
          x = wps[i][0] + (wps[i + 1][0] - wps[i][0]) * f;
          y = wps[i][1] + (wps[i + 1][1] - wps[i][1]) * f;
          e.sprite.setFlipX(wps[i + 1][0] < wps[i][0]);
          break;
        }
        d -= segs[i];
      }
      const size = ENEMIES[e.kind].size * (this.cell / 64) * (0.92 + (this.previewEnemies.indexOf(e) % 3) * 0.05);
      e.sprite.setPosition(Math.max(this.cell * 0.52, this.px(x, y)), this.py(x, y) + this.cell * 0.34 + Math.sin(time / 180 + e.t * 40) * 2)
        .setDisplaySize(size, size);
    }
    this.previewTowers.forEach((s, i) => {
      const base = this.cell * (this.portrait ? 1.28 : 1.4);
      const period = 1500 + (i % 3) * 420; // 各塔错开的开火周期
      const u = ((time + i * 613) % period) / period;
      const chargeU = 0.82; // 周期末段蓄力, u 跨过 1 的瞬间开火
      let sx = 1, sy = 1;
      if (u > chargeU) { // 蓄力预压
        const ck = (u - chargeU) / (1 - chargeU);
        sx += ck * 0.05; sy -= ck * 0.06;
        s.setFrame(0);
      } else if (u < 0.3) { // 开火后弹簧后坐, 闪光帧只停前 55ms
        const k = springK(u / 0.3);
        sx += k * 0.13; sy -= k * 0.11;
        s.setFrame(u * period < 60 ? 1 : 0);
      } else {
        s.setFrame(0);
        const breath = Math.sin(time / 680 + i * 1.7) * 0.014;
        sx -= breath; sy += breath;
      }
      s.setRotation(Math.sin(time / 2400 + i * 1.7) * 0.035);
      s.setDisplaySize(base * sx, base * sy);
    });
  }

  private pushState(force: boolean): void {
    if (!this.sim) return;
    const now = performance.now();
    if (!force && now - this.lastStatePush < 100) return;
    this.lastStatePush = now;
    this.hooks.onState(this.sim.state);
  }

  // ---------- 事件表现 ----------
  private burst(name: string, x: number, y: number, n: number, priority = false): void {
    const em = this.emitters.get(name);
    if (!em) return;
    let alive = 0;
    for (const e of this.emitters.values()) alive += e.getAliveParticleCount();
    // 普通光影只能用 cap-80，预留 80 给会心/精锐/Boss/大演出，满池时小火花先被裁
    const budget = (priority ? this.particleCap() : this.particleCap() - 80) - alive;
    let want = Math.max(1, Math.round(n * this.fxScale));
    if (want > budget) { this.clampedBursts++; want = budget; }
    if (want <= 0) return;
    em.explode(want, this.ox + this.focusShiftX + x, this.oy + this.focusShiftY + y);
    if (alive + want > this.peakAlive) this.peakAlive = alive + want;
  }

  /** 冲击波光环（棋盘坐标）：并发上限 12，普通环满了直接跳过不遮棋盘。 */
  private ringFx(x: number, y: number, rCells: number, color: number, alpha = 0.8, dur = 320, priority = false): void {
    if (this.ringCount >= (priority ? 16 : 12)) return;
    this.ringCount++;
    const g = this.add.graphics();
    this.fxC.add(g);
    g.setPosition(x, y);
    g.lineStyle(Math.max(2, this.cell * 0.06), color, alpha)
      .strokeCircle(0, 0, Math.max(6, rCells * this.cell));
    g.setScale(0.25);
    this.tweens.add({
      targets: g, scaleX: 1, scaleY: 1, alpha: 0, duration: dur, ease: 'Cubic.easeOut',
      onComplete: () => { this.ringCount--; g.destroy(); },
    });
  }

  private shakeFx(dur: number, intensity: number, force = false): void {
    const now = performance.now();
    if (!force && now - this.lastShakeAt < 280) return; // 震屏节流，防连续斩获抖个不停
    this.lastShakeAt = now;
    this.cameras.main.shake(dur, intensity);
  }

  /** 顿帧感：短暂慢动作。节流防会心连发把游戏拖成幻灯片。 */
  private hitstop(ms: number, minGapMs: number): void {
    const now = performance.now();
    if (now - this.lastHitstopAt < minGapMs) return;
    this.lastHitstopAt = now;
    this.slowmoUntil = Math.max(this.slowmoUntil, now + ms);
  }

  private floater(x: number, y: number, text: string, color: string, size: number,
    opts: { life?: number; pop?: number; prio?: boolean } = {}): void {
    const now = performance.now();
    // 普通杀伤字同屏封顶 9 个，超了直接丢弃（会心/赏金/横幅 prio 不受限），防叠压糊团
    if (!opts.prio && this.floaters.filter((o) => o.until > now && !o.prio).length >= 9) return;
    // 优先空位；满池时普通字偷最旧的普通字，绝不顶掉会心/赏金/连杀字
    let f = this.floaters.find((o) => o.until <= now);
    if (!f) {
      const pool = opts.prio ? this.floaters : this.floaters.filter((o) => !o.prio);
      f = (pool.length ? pool : this.floaters).reduce((a, b) => (a.until <= b.until ? a : b));
    }
    f.text.setText(text).setColor(color).setStroke('#2a1503', size >= 30 ? 8 : size >= 22 ? 6 : 4)
      .setFontSize(Math.max(12, size * (this.cell / 64)))
      .setPosition(this.ox + this.focusShiftX + x, this.oy + this.focusShiftY + y).setAlpha(1).setVisible(true)
      .setScale(1 + (opts.pop ?? 0));
    f.until = now + (opts.life ?? 850);
    f.vy = size >= 30 ? -78 : -58;
    f.pop = opts.pop ?? 0;
    f.popUntil = now + 190;
    f.prio = !!opts.prio;
  }

  private updateFloaters(time: number, deltaMs: number): void {
    const now = performance.now();
    for (const f of this.floaters) {
      if (!f.text.visible) continue;
      if (now > f.until) { f.text.setVisible(false); continue; }
      f.text.y += (f.vy * deltaMs) / 1000;
      f.vy *= Math.max(0, 1 - deltaMs / 380);
      if (f.pop > 0) {
        const k = Math.max(0, (f.popUntil - now) / 190);
        f.text.setScale(1 + f.pop * k * k);
        if (k === 0) f.pop = 0;
      }
      const left = f.until - now;
      if (left < 300) f.text.setAlpha(left / 300);
    }
    void time;
  }

  private explosionFx(x: number, y: number, radiusCells: number, asset = 'fx-explosion', tint?: number): void {
    if (!this.textures.exists(asset)) return;
    const img = this.add.image(x, y, asset)
      .setDisplaySize(radiusCells * this.cell * 1.7, radiusCells * this.cell * 1.7)
      .setAlpha(0.92).setRotation(Math.random() * Math.PI * 2);
    if (tint !== undefined) img.setTint(tint);
    this.fxC.add(img);
    this.tweens.add({
      targets: img, alpha: 0, scaleX: img.scaleX * 1.35, scaleY: img.scaleY * 1.35,
      duration: 340, ease: 'Cubic.easeOut', onComplete: () => img.destroy(),
    });
  }

  /** 雷符链：逐跳点亮(每跳 22ms)，眼睛能跟上跳跃顺序；外层辉光+白色芯+中点分叉。 */
  private chainFx(points: { x: number; y: number }[]): void {
    const lift = (pt: { x: number; y: number }, first: boolean) => ({
      x: this.px(pt.x, pt.y),
      y: this.py(pt.x, pt.y) - this.cell * (first ? 0.78 : 0.34),
    });
    for (let i = 1; i < points.length; i++) {
      const a = lift(points[i - 1], i === 1), b = lift(points[i], false);
      const draw = () => {
        if (this.preview) return;
        const g = this.add.graphics();
        this.fxC.add(g);
        const steps = 6;
        const pts: { x: number; y: number }[] = [{ ...a }];
        for (let s2 = 1; s2 < steps; s2++) {
          const f = s2 / steps;
          const jitter = Math.sin(f * Math.PI) * this.cell * 0.16;
          pts.push({
            x: a.x + (b.x - a.x) * f + (Math.random() - 0.5) * jitter * 2,
            y: a.y + (b.y - a.y) * f + (Math.random() - 0.5) * jitter * 2,
          });
        }
        pts.push({ ...b });
        const stroke = (w: number, color: number, alpha: number) => {
          g.lineStyle(w, color, alpha);
          for (let s2 = 1; s2 < pts.length; s2++) g.lineBetween(pts[s2 - 1].x, pts[s2 - 1].y, pts[s2].x, pts[s2].y);
        };
        stroke(Math.max(5, this.cell * 0.13), 0x4fc3ff, 0.32);
        stroke(Math.max(2.5, this.cell * 0.055), 0x9fe8ff, 0.95);
        stroke(Math.max(1.2, this.cell * 0.024), 0xffffff, 0.95);
        // 中点分叉小枝
        const mid = pts[3];
        g.lineStyle(Math.max(1.5, this.cell * 0.03), 0x9fe8ff, 0.55)
          .lineBetween(mid.x, mid.y, mid.x + (Math.random() - 0.5) * this.cell * 0.9,
            mid.y + (Math.random() - 0.3) * this.cell * 0.7);
        this.burst('cyan', b.x, b.y, 4);
        this.ringFx(b.x, b.y + this.cell * 0.1, 0.3, 0x9fe8ff, 0.65, 190);
        this.tweens.add({ targets: g, alpha: 0, duration: 210, ease: 'Cubic.easeOut', onComplete: () => g.destroy() });
      };
      if (i === 1) draw();
      else this.time.delayedCall((i - 1) * 22, draw);
    }
  }

  /** 狙击磁轨束：瞬时命中必须有同帧可见弹道，否则杀伤数字凭空出现。束+落点火花，240ms 余辉。 */
  private beamFx(x0: number, y0: number, x1: number, y1: number, pierce: boolean): void {
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 1;
    const ex = pierce ? x1 + (dx / len) * this.cell * 1.6 : x1;
    const ey = pierce ? y1 + (dy / len) * this.cell * 1.6 : y1;
    const g = this.add.graphics();
    this.fxC.add(g);
    g.lineStyle(Math.max(6, this.cell * 0.16), 0xffb36b, 0.28).lineBetween(x0, y0, ex, ey);
    g.lineStyle(Math.max(3, this.cell * 0.07), 0xffd75d, 0.85).lineBetween(x0, y0, ex, ey);
    g.lineStyle(Math.max(1.4, this.cell * 0.03), 0xfff6dd, 1).lineBetween(x0, y0, ex, ey);
    this.tweens.add({ targets: g, alpha: 0, duration: 250, ease: 'Cubic.easeOut', onComplete: () => g.destroy() });
    this.burst('star', x1, y1, 8, true);
    this.ringFx(x1, y1 + this.cell * 0.08, 0.42, 0xffd75d, 0.8, 240, true);
  }

  private coinFly(x: number, y: number): void {
    if (this.coinCount >= 10) return; // 连杀时金币雨封顶，赏金飘字照常
    this.coinCount++;
    const coin = this.add.image(this.ox + this.focusShiftX + x, this.oy + this.focusShiftY + y, 'icon-coin').setDisplaySize(22, 22)
      .setDisplaySize(26, 26).setDepth(65);
    this.screenC.add(coin);
    const target = this.hooks.getGoldScreenPos();
    this.tweens.add({
      targets: coin, x: target.x, y: target.y, scaleX: 0.5, scaleY: 0.5,
      duration: 480, ease: 'Cubic.easeIn',
      onComplete: () => { this.coinCount--; coin.destroy(); this.audio.playSfx('coin'); this.hooks.onCoinArrive(); },
    });
  }


  // ---------- r6 大演出助手 ----------
  private pillarFx(x: number, y: number, color: number, hCells = 3.2, wCells = 0.9, dur = 620): void {
    if (!this.textures.exists('fx-pillar')) return;
    const img = this.add.image(x, y + this.cell * 0.3, 'fx-pillar').setOrigin(0.5, 1)
      .setDisplaySize(wCells * this.cell, hCells * this.cell).setTint(color)
      .setAlpha(0).setBlendMode(Phaser.BlendModes.ADD);
    this.fxC.add(img);
    this.tweens.add({ targets: img, alpha: 0.62, duration: dur * 0.22, ease: 'Cubic.easeOut' });
    this.tweens.add({
      targets: img, alpha: 0, scaleX: img.scaleX * 1.7, delay: dur * 0.3, duration: dur * 0.7,
      ease: 'Cubic.easeIn', onComplete: () => img.destroy(),
    });
  }

  private shockwaveFx(x: number, y: number, rCells: number, color: number, dur = 520): void {
    if (!this.textures.exists('fx-shockwave')) { this.ringFx(x, y, rCells, color, 0.9, dur, true); return; }
    const img = this.add.image(x, y, 'fx-shockwave').setTint(color).setAlpha(0.6)
      .setDisplaySize(this.cell * 0.6, this.cell * 0.6).setBlendMode(Phaser.BlendModes.ADD);
    this.fxC.add(img);
    this.tweens.add({
      targets: img, displayWidth: rCells * 2 * this.cell, displayHeight: rCells * 1.35 * this.cell,
      alpha: 0, duration: dur, ease: 'Cubic.easeOut', onComplete: () => img.destroy(),
    });
  }

  private particleRain(n: number, color: 'star' | 'amber' = 'star'): void {
    const bw = (this.portrait ? ROWS : COLS) * this.cell;
    for (let i = 0; i < 6; i++) {
      this.time.delayedCall(i * 110, () => {
        if (this.preview) return;
        this.burst(color, Math.random() * bw, -this.cell * 0.4 + Math.random() * this.cell, Math.ceil(n / 6), true);
      });
    }
  }

  private centerBanner(text: string, color = '#ffd75d', size = 44, life = 1500, yFrac = 0.18): void {
    const bw = (this.portrait ? ROWS : COLS) * this.cell;
    const bh = (this.portrait ? COLS : ROWS) * this.cell;
    // 横幅固定棋盘上部 18%（光影糊团在中下部），prio 飘字 depth 最高不被盖
    this.floater(bw / 2, bh * yFrac, text, color, size, { life, pop: 0.8, prio: true });
  }

  /** 塔开火完整序列：炮口闪光 + 后坐形变触发 + 弹壳/火花。towerFired 与弹道生成双路去重。 */
  private fireFx(v: TowerView, targetX: number, targetY: number): void {
    const now = performance.now();
    if (now - v.lastFireAt < 80) return;
    v.lastFireAt = now;
    v.fireT0 = now;
    const fx = KIND_FX[v.kind];
    v.attackUntil = now + fx.frameHold;
    v.sprite.setFrame(1);
    const dx = this.px(targetX, targetY) - v.c.x;
    const dy = this.py(targetX, targetY) - v.c.y;
    const len = Math.hypot(dx, dy) || 1;
    v.aimX = dx / len; v.aimY = dy / len;
    v.sprite.setFlipX(dx < -4);
    // 炮口闪光：攻击帧已带火光，叠加层只补方向感，收小收淡防双闪过曝
    v.muzzle.setPosition(v.aimX * this.cell * 0.42, -this.cell * 0.72 + v.aimY * this.cell * 0.2)
      .setRotation(Math.atan2(v.aimY, v.aimX) + (Math.random() - 0.5) * 0.4)
      .setDisplaySize(this.cell * fx.muzzle, this.cell * fx.muzzle)
      .setTint(fx.color).setAlpha(0.55).setVisible(true);
    const mx = v.c.x + v.aimX * this.cell * 0.45, my = v.c.y - this.cell * 0.7;
    if (v.kind === 'mortar' || v.kind === 'furnace') {
      this.burst('smoke', mx, my, 5);
      this.ringFx(v.c.x, v.c.y + this.cell * 0.3, 0.55, 0xffc85e, 0.5, 260);
      this.shakeFx(70, 0.0011);
    } else if (v.kind === 'tesla') {
      this.burst('cyan', mx, my, 6);
    } else if (v.kind === 'cryo') {
      this.burst('cyan', mx, my, 4);
    } else if (v.kind === 'sniper') {
      this.burst('amber', mx, my, 7);
      this.shakeFx(80, 0.0014);
      // 瞬时命中同帧出磁轨束，束端=杀伤数字出现处；绝学A穿透束延长
      this.beamFx(mx, my, this.px(targetX, targetY), this.py(targetX, targetY) - this.cell * 0.3,
        v.level >= 4 && v.spec === 'A');
    } else if (v.kind === 'rivet') {
      if (Math.random() < 0.6) this.burst('gear', mx, my, 1); // 弹壳
    }
    this.audio.playSfx(`fire-${v.kind}`);
  }

  /** 敌人死亡碎裂：克隆精灵压扁消散 + 碎片飞散，按等级分级。 */
  private deathGhost(ev: { enemyId: number; kind: EnemyKind; x: number; y: number }, tier: number): void {
    const v = this.enemyViews.get(ev.enemyId);
    const x = this.px(ev.x, ev.y), y = this.py(ev.x, ev.y);
    if (v) {
      const ghost = this.add.sprite(x, y + this.cell * 0.34, v.sprite.texture.key, v.sprite.frame.name)
        .setOrigin(0.5, 1).setDisplaySize(v.sprite.displayWidth, v.sprite.displayHeight)
        .setFlipX(v.sprite.flipX).setTintFill(0xffdf9e);
      this.fxC.add(ghost);
      this.tweens.add({
        targets: ghost, alpha: 0, scaleX: ghost.scaleX * (1.25 + tier * 0.15), scaleY: ghost.scaleY * 0.45,
        y: ghost.y + this.cell * 0.12, duration: 300 + tier * 90, ease: 'Cubic.easeOut',
        onComplete: () => ghost.destroy(),
      });
      v.c.destroy(); this.enemyViews.delete(ev.enemyId);
    }
    const shards = tier === 3 ? 14 : tier === 2 ? 9 : tier === 1 ? 6 : 4;
    for (let i = 0; i < shards; i++) {
      if (!this.textures.exists('fx-shard')) break;
      const sh = this.add.image(x, y - this.cell * 0.2, 'fx-shard')
        .setDisplaySize(this.cell * (0.16 + Math.random() * 0.22), this.cell * (0.16 + Math.random() * 0.22))
        .setTint([0xd9a441, 0x8a7a63, 0xffc85e, 0x6a5844][i % 4])
        .setRotation(Math.random() * Math.PI * 2);
      this.fxC.add(sh);
      const ang = Math.random() * Math.PI * 2, dist = this.cell * (0.5 + Math.random() * (0.7 + tier * 0.4));
      this.tweens.add({
        targets: sh, x: x + Math.cos(ang) * dist, y: y + Math.abs(Math.sin(ang)) * dist * 0.5 + this.cell * 0.25,
        rotation: sh.rotation + (Math.random() - 0.5) * 9, alpha: 0,
        duration: 420 + Math.random() * 260, ease: 'Cubic.easeOut', onComplete: () => sh.destroy(),
      });
    }
  }

  /** 环境动效：背景齿轮慢转、挂灯呼吸、路径流光、核心光晕、余烬上浮（粒子上限内）。 */
  private updateAmbient(time: number, deltaMs: number): void {
    for (const g of this.backdropGears) g.rotation += (g.getData('spd') as number) * deltaMs / 1000;
    this.lampGlows.forEach((g, i) => g.setAlpha(0.1 + Math.sin(time / 700 + i * 1.9) * 0.035));
    if (this.coreGlow) {
      const crit = this.coreFracNow <= 0.35 && !this.preview;
      const beat = crit ? Math.max(0, Math.sin(time / 150)) ** 3 : 0;
      const k = 1 + Math.sin(time / 520) * 0.14 + beat * 0.35;
      this.coreGlow.setTint(crit ? 0xff3b30 : 0xff9a5e)
        .setDisplaySize(this.cell * 3.4 * k, this.cell * 3.4 * k)
        .setAlpha(0.34 + Math.sin(time / 520) * 0.1 + beat * 0.3);
    }
    const route = MAPS[this.currentMap].routes[0];
    const segs: number[] = []; let total = 0;
    for (let i = 1; i < route.length; i++) {
      const d = Math.hypot(route[i].x - route[i - 1].x, route[i].y - route[i - 1].y);
      segs.push(d); total += d;
    }
    for (const dot of this.flowDots) {
      let t = ((dot.getData('t') as number) + deltaMs / 26000) % 1;
      dot.setData('t', t);
      let d = t * total, x = route[0].x, y = route[0].y;
      for (let i = 0; i < segs.length; i++) {
        if (d <= segs[i]) {
          const f = segs[i] === 0 ? 0 : d / segs[i];
          x = route[i].x + (route[i + 1].x - route[i].x) * f;
          y = route[i].y + (route[i + 1].y - route[i].y) * f;
          break;
        }
        d -= segs[i];
      }
      dot.setPosition(this.px(x, y), this.py(x, y)).setAlpha(0.34 + Math.sin(time / 300 + t * 40) * 0.07);
    }
    if (time - this.ambientAt > 420 && this.fxScale > 0.45) {
      this.ambientAt = time;
      const bw = (this.portrait ? ROWS : COLS) * this.cell;
      const bh = (this.portrait ? COLS : ROWS) * this.cell;
      this.burst('amber', Math.random() * bw, bh * (0.55 + Math.random() * 0.45), 1);
    }
  }


  /** 压力读数：sim 现有字段为准，A 路新增绝境字段可选链防御式读取。 */
  private readPressure(state: SimState): { deep: boolean; critical: boolean; frac: number; nearest: number } {
    const ext = state as SimState & { desperateState?: boolean | { active?: boolean }; inDesperation?: boolean };
    const desperate = ext.inDesperation === true || ext.desperateState === true
      || (typeof ext.desperateState === 'object' && ext.desperateState?.active === true);
    const deep = desperate || state.isDeepPressure === true
      || (typeof state.deepPressure === 'number' && state.deepPressure >= 5);
    const frac = state.coreHpMax > 0 ? state.coreHp / state.coreHpMax : 1;
    const nearest = state.enemies.reduce((m, e) => Math.max(m, e.pathProgress ?? 0), 0);
    return { deep, critical: frac <= 0.35, frac, nearest };
  }

  /** 压力可视化：深压警报+核心心跳（≤35%）+路径末段高亮。红晕脉冲在 HUD DOM 层。 */
  private updatePressureFx(time: number): void {
    const g = this.dangerG;
    if (!g) return;
    g.clear();
    if (this.preview || !this.sim) { this.coreFracNow = 1; return; }
    const state = this.sim.state;
    const { deep, critical, frac, nearest } = this.readPressure(state);
    this.coreFracNow = frac;
    const combat = state.phase === 'combat';
    // 深压进入边沿：警报+报字（节流，持续深压不刷屏）
    if (combat && deep && !this.prevDeep && time - this.lastAlarmAt > 6000) {
      this.lastAlarmAt = time;
      this.audio.playSfx('alarm');
      this.centerBanner(t('pressureDeep'), '#ff6a55', 32, 1600);
      this.shakeFx(180, 0.003, true);
    }
    this.prevDeep = combat && deep;
    // 核心危急心跳：血越低跳越快；核心本体同步搏动+泛红
    if (this.coreSprite) {
      if (critical && combat) {
        const beat = Math.max(0, Math.sin(time / 150)) ** 3;
        const sz = this.cell * 2.05 * (1 + beat * 0.09);
        this.coreSprite.setDisplaySize(sz, sz).setTint(0xff8a75);
        const gap = frac <= 0.2 ? 620 : 880;
        if (time - this.lastHeartbeatAt > gap) {
          this.lastHeartbeatAt = time;
          this.audio.playSfx('heartbeat', frac <= 0.2 ? 1.4 : 1);
        }
      } else {
        this.coreSprite.setDisplaySize(this.cell * 2.05, this.cell * 2.05).clearTint();
      }
    }
    // 路径末段高亮：最近敌人进度≥78% 或深压时，末 3.5 格红橙脉冲+指向核心的箭头+核心警戒环
    if (!combat || (nearest < 0.78 && !deep)) return;
    const route = MAPS[this.currentMap].routes[0];
    const pts: { x: number; y: number }[] = [];
    let remain = 3.5;
    for (let i = route.length - 1; i > 0 && remain > 0; i--) {
      const a = route[i - 1], b = route[i];
      const seg = Math.hypot(b.x - a.x, b.y - a.y);
      const take = Math.min(seg, remain);
      const f = seg > 0 ? take / seg : 0;
      if (pts.length === 0) pts.push({ x: this.px(b.x, b.y), y: this.py(b.x, b.y) });
      pts.push({ x: this.px(b.x + (a.x - b.x) * f, b.y + (a.y - b.y) * f),
                 y: this.py(b.x + (a.x - b.x) * f, b.y + (a.y - b.y) * f) });
      remain -= take;
    }
    const pulse = 0.55 + Math.sin(time / 140) * 0.35;
    const urgency = Math.min(1, Math.max(0, (nearest - 0.7) / 0.3)) * 0.5 + (deep ? 0.5 : 0);
    g.lineStyle(this.cell * 0.36, 0xff3b30, 0.16 + pulse * 0.22 * urgency);
    for (let i = 1; i < pts.length; i++) g.lineBetween(pts[i].x, pts[i].y, pts[i - 1].x, pts[i - 1].y);
    g.lineStyle(this.cell * 0.15, 0xff7a3c, 0.35 + pulse * 0.45 * urgency);
    for (let i = 1; i < pts.length; i++) g.lineBetween(pts[i].x, pts[i].y, pts[i - 1].x, pts[i - 1].y);
    // 箭头：沿末段每 0.85 格一个，指向核心（pts[0] 方向）
    g.fillStyle(0xffd75d, 0.5 + pulse * 0.5);
    for (let i = 1; i < pts.length; i++) {
      const dx = pts[i - 1].x - pts[i].x, dy = pts[i - 1].y - pts[i].y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      for (let d = this.cell * 0.45; d < len; d += this.cell * 0.85) {
        const cxp = pts[i].x + ux * d, cyp = pts[i].y + uy * d;
        const w2 = this.cell * 0.17;
        g.fillTriangle(cxp + ux * w2, cyp + uy * w2,
          cxp - uy * w2 - ux * w2 * 0.6, cyp + ux * w2 - uy * w2 * 0.6,
          cxp + uy * w2 - ux * w2 * 0.6, cyp - ux * w2 - uy * w2 * 0.6);
      }
    }
    const cx = this.px(this.coreCell[0], this.coreCell[1]);
    const cy = this.py(this.coreCell[0], this.coreCell[1]);
    g.lineStyle(Math.max(3, this.cell * 0.07), 0xff3b30, 0.55 + pulse * 0.45)
      .strokeCircle(cx, cy, this.cell * (0.92 + Math.sin(time / 140) * 0.1));
  }

  /** 翻盘全屏演出：慢动作+冲击波+全塔光柱+粒子雨+大字；开杀伤数字爆发档 4.2 秒。 */
  private comebackFx(kind: 'resonance' | 'overload' | 'ultimate', desperate: boolean): void {
    const now = performance.now();
    if (now - this.lastComebackFxAt < 350) return; // 同批双事件（skillUsed+绝境）只演一次
    this.lastComebackFxAt = now;
    if (!this.sim) return;
    const state = this.sim.state;
    this.comebackUntil = now + 4200;
    this.slowmoUntil = Math.max(this.slowmoUntil, now + (desperate ? 680 : 520));
    const color = kind === 'resonance' ? 0xffd75d : 0xff9a5e;
    this.cameras.main.flash(130, desperate ? 255 : 225, desperate ? 170 : 255, 140, false);
    this.shakeFx(desperate ? 340 : 240, desperate ? 0.0055 : 0.004, true);
    const bw = (this.portrait ? ROWS : COLS) * this.cell;
    const bh = (this.portrait ? COLS : ROWS) * this.cell;
    this.shockwaveFx(bw / 2, bh / 2, 7, color, 950);
    this.shockwaveFx(this.px(this.coreCell[0], this.coreCell[1]),
      this.py(this.coreCell[0], this.coreCell[1]), 5.5, 0xffd75d, 860);
    this.ringFx(bw / 2, bh / 2, 3.2, color, 0.9, 700, true);
    state.towers.forEach((tw, i) => {
      this.time.delayedCall(i * 55, () => {
        if (this.preview) return;
        this.pillarFx(this.px(tw.col, tw.row), this.py(tw.col, tw.row), color, 3.2, 0.8, 820);
        this.burst('star', this.px(tw.col, tw.row), this.py(tw.col, tw.row) - this.cell * 0.35, 12, true);
      });
    });
    this.particleRain(desperate ? 96 : 72, kind === 'resonance' ? 'star' : 'amber');
    this.centerBanner(
      kind === 'resonance' ? t('desperateResonance') : t('desperateOverload'),
      desperate ? '#ffb36b' : '#ffd75d', 56, 1900, 0.34);
    this.audio.playSfx(kind === 'resonance' ? 'resonance' : 'overload');
    if (desperate) this.audio.playSfx('comeback');
  }

  /** 清掉深压波：绝境反杀大字+粒子雨+慢动作，次数镜像给收局（HUD 读 window/stats）。 */
  private desperateClearFx(wave: number): void {
    this.desperateClears++;
    (window as unknown as { __gfDesperateClears?: number }).__gfDesperateClears = this.desperateClears;
    const now = performance.now();
    this.slowmoUntil = Math.max(this.slowmoUntil, now + 560);
    this.cameras.main.flash(140, 255, 230, 150, false);
    const bw = (this.portrait ? ROWS : COLS) * this.cell;
    const bh = (this.portrait ? COLS : ROWS) * this.cell;
    this.shockwaveFx(bw / 2, bh / 2, 7.5, 0xffd75d, 1000);
    this.particleRain(110);
    this.centerBanner(t('comebackClear'), '#ffd75d', 64, 2200, 0.34);
    this.audio.playSfx('comeback');
    void wave;
  }

  private processEvents(events: SimEvent[]): void {
    if (!this.sim) return;
    const state = this.sim.state;
    const firedTowers = new Set<number>();
    const damagedIds = new Set<number>();
    // 单批事件上限：3 倍速一帧可积十几步模拟，小火花/飘字超量自转降级，会心与斩获不受限
    let hitFxBatch = 0;
    let floaterBatch = 0;
    const tierOf = (kind: EnemyKind, elite?: boolean): number =>
      kind === 'juggernaut' || kind === 'rustKing' ? 3 : elite ? 2 : ENEMIES[kind].size >= 72 ? 1 : 0;
    for (const ev of events) {
      switch (ev.type) {
        case 'towerFired': {
          firedTowers.add(ev.towerId);
          const v = this.towerViews.get(ev.towerId);
          if (v) this.fireFx(v, ev.targetX, ev.targetY);
          break;
        }
        case 'damage': {
          damagedIds.add(ev.enemyId);
          const v = this.enemyViews.get(ev.enemyId);
          const foe = state.enemies.find((e) => e.id === ev.enemyId);
          const tier = tierOf(foe?.kind ?? v?.kind ?? 'scrapper', foe?.elite ?? v?.elite);
          if (v) {
            v.flashUntil = performance.now() + (tier >= 3 ? 120 : tier === 2 ? 100 : 65);
            v.hitT0 = performance.now();
            v.hitAmp = Math.min(1, 0.35 + ev.amount / 90) * (tier >= 3 ? 0.45 : tier === 2 ? 0.7 : 1);
            v.barPopUntil = performance.now() + 160;
            const foe2 = foe;
            if (foe2) { // 击退感：沿移动反方向视觉偏移（不改 sim 位置）
              const mvx = foe2.x - v.lastX, mvy = foe2.y - v.lastY;
              const ml = Math.hypot(mvx, mvy);
              if (ml > 0.001) { v.knockX = -mvx / ml; v.knockY = -mvy / ml; }
            }
          }
          const hx = this.px(ev.x, ev.y), hy = this.py(ev.x, ev.y) - this.cell * 0.28;
          if (ev.crit) {
            // 会心：金星爆裂 + 光环 + 金字弹跳 + 顿帧，梯度顶格但节流
            this.burst('star', hx, hy, 15, true);
            this.burst('amber', hx, hy, 7, true);
            this.ringFx(hx, hy, 0.55, 0xffd75d, 0.9, 260, true);
            this.hitstop(75, 260);
            this.audio.playSfx('crit');
            const burstTier = performance.now() < this.comebackUntil;
            const critSize = Math.min(64, 36 + ev.amount / 14) * (state.wave >= 8 ? 1.18 : state.wave >= 5 ? 1.08 : 1)
              * (burstTier ? 1.4 : 1);
            if (Math.round(ev.amount) >= 1) this.floater(hx + (Math.random() - 0.5) * 18, hy - this.cell * 0.26,
              `${Math.round(ev.amount)}!`, '#ffd75d', critSize, { life: 1150, pop: 0.7, prio: true }); // r6 0点杀伤不报
          } else if (hitFxBatch < 16) {
            hitFxBatch++;
            // 命中火花按杀伤×敌人等级分级：小怪轻火花，精锐/Boss 受击明显更重
            if (ev.amount >= 110 || (tier >= 2 && ev.amount >= 55)) {
              this.burst('amber', hx, hy, 10 + tier * 3);
              this.burst('star', hx, hy, 5);
              this.ringFx(hx, hy, 0.42 + tier * 0.08, 0xffc85e, 0.55, 220);
              this.audio.playSfx('hit', 1.35);
            } else if (ev.amount >= 40) {
              this.burst('amber', hx, hy, 6 + tier * 2);
              this.audio.playSfx('hit', 1);
            } else if (ev.amount >= 15) {
              this.burst('amber', hx, hy, 3 + tier);
              this.audio.playSfx('hit', 0.7);
            } else {
              this.burst('amber', hx, hy, 2);
            }
            const burstTier2 = performance.now() < this.comebackUntil;
            if (ev.amount >= (burstTier2 ? 8 : 12)
              && (floaterBatch < (burstTier2 ? 9 : 5) || ev.amount >= 150)) {
              floaterBatch++;
              const lateK = state.wave >= 8 ? 1.28 : state.wave >= 5 ? 1.14 : 1;
              const size = (ev.amount < 25 ? 17 : ev.amount < 60 ? 22 : ev.amount < 150 ? 28
                : ev.amount < 350 ? 35 : 43) * lateK * (burstTier2 ? 1.5 : 1);
              const big = ev.amount >= 150 || (burstTier2 && ev.amount >= 60);
              this.floater(hx + ((floaterBatch % 3) - 1) * this.cell * 0.3 + (Math.random() - 0.5) * 12,
                hy - this.cell * (0.12 + (floaterBatch % 3) * 0.18),
                `${Math.round(ev.amount)}`, burstTier2 ? '#ffb36b' : big ? '#ffd75d' : ev.amount >= 60 ? '#ffdf8a' : '#ffe9b0',
                size, { life: big ? 1150 : 720, pop: burstTier2 ? 0.8 : big ? 0.55 : ev.amount >= 60 ? 0.3 : 0, prio: big });
            }
          }
          break;
        }
        case 'chain': {
          this.chainFx(ev.points); // 节点火花随逐跳点亮同步出
          break;
        }
        case 'splash': {
          const x = this.px(ev.x, ev.y), y = this.py(ev.x, ev.y);
          if (ev.kind === 'cryo') {
            this.explosionFx(x, y, ev.radius, 'fx-frost-ring');
            this.burst('cyan', x, y - this.cell * 0.15, 9);
            this.audio.playSfx('hit', 0.8);
          } else if (ev.kind === 'beacon') {
            this.explosionFx(x, y, ev.radius, 'fx-frost-ring', 0xffd75d);
            this.ringFx(x, y, ev.radius, 0xffd75d, 0.65, 380, true);
          } else if (ev.kind === 'tesla') { this.explosionFx(x, y, ev.radius, 'fx-arc'); this.audio.playSfx('skill'); }
          else {
            this.explosionFx(x, y, ev.radius);
            this.audio.playSfx('explosion', ev.kind === 'furnace' ? 1.25 : 1);
            if (ev.kind === 'furnace') { this.burst('red', x, y, 10); this.burst('smoke', x, y, 6); }
          }
          this.burst(ev.kind === 'cryo' ? 'cyan' : 'amber', x, y, Math.round(10 * ev.radius));
          if (ev.radius >= 0.65) {
            this.ringFx(x, y + this.cell * 0.1, ev.radius,
              ev.kind === 'cryo' ? 0x9fd8ff : 0xff9a5e, 0.55, 300);
          }
          break;
        }
        case 'enemyKilled': {
          const x = this.px(ev.x, ev.y), y = this.py(ev.x, ev.y);
          const tier = tierOf(ev.kind, ev.elite);
          this.deathGhost(ev, tier);
          this.runKills++;
          if (this.runKills === 1) {
            // 首杀大场面（首局前 60 秒）：慢动作 + 光柱 + 金币喷泉 + 报字
            this.slowmoUntil = performance.now() + 380;
            this.pillarFx(x, y, 0xffd75d, 3.4, 1.1, 760);
            this.shockwaveFx(x, y, 1.5, 0xffd75d, 560);
            this.burst('star', x, y - this.cell * 0.3, 30, true);
            this.centerBanner(getLanguage() === 'zh' ? '首杀!' : 'FIRST KILL!', '#ffd75d', 46);
            this.audio.playSfx('firstKill');
            for (let i = 0; i < 5; i++) {
              this.time.delayedCall(i * 90, () => this.coinFly(x + (Math.random() - 0.5) * this.cell, y - this.cell * 0.3));
            }
          } else if (this.runKills === 10 || this.runKills === 25 || this.runKills === 50 || this.runKills === 100) {
            this.centerBanner(getLanguage() === 'zh' ? `${this.runKills} 斩获!` : `${this.runKills} KILLS!`, '#ffe9b0', 38);
            this.particleRain(36);
            this.audio.playSfx('streak', 1.2);
          }
          const sizeK = ENEMIES[ev.kind].size / 64; // 体型系数 0.88 小怪 ~ 3.4 锈王
          if (tier === 3) {
            // Boss 死亡连环爆：主爆 + 三段偏移子爆 + 双光环 + 慢动作，runToken 防切屏残留
            const token = this.runToken;
            this.burst('gear', x, y, 64, true); this.burst('star', x, y, 46, true);
            this.burst('smoke', x, y, 18, true);
            this.explosionFx(x, y, 2.6);
            this.ringFx(x, y, 2.2, 0xffd75d, 0.9, 620, true);
            this.ringFx(x, y, 1.4, 0xff9a5e, 0.8, 460, true);
            this.shakeFx(420, 0.007, true);
            this.cameras.main.flash(150, 255, 240, 200);
            this.slowmoUntil = performance.now() + 720;
            this.particleRain(100);
            this.centerBanner(t('bossDown'), '#ffd75d', 50, 2000);
            this.audio.playSfx('explosion', 1.7); this.audio.playSfx('boss');
            this.audio.playSfx('comeback');
            [130, 270, 430].forEach((delay, i) => {
              this.time.delayedCall(delay, () => {
                if (token !== this.runToken || this.preview) return;
                const ox2 = x + (Math.random() - 0.5) * this.cell * 1.6;
                const oy2 = y + (Math.random() - 0.5) * this.cell * 1.1;
                this.explosionFx(ox2, oy2, 1.9 - i * 0.35);
                this.burst(i % 2 ? 'star' : 'gear', ox2, oy2, 34 - i * 7, true);
                this.audio.playSfx('explosion', 1.35 - i * 0.2);
                if (i === 2) this.ringFx(x, y, 2.8, 0xffe9b0, 0.7, 700, true);
              });
            });
          } else if (tier === 2) {
            // 精锐斩获：大爆裂 + 金环 + 顿帧，和普通怪拉开一档
            this.burst('star', x, y, 30, true); this.burst('gear', x, y, 18, true);
            this.burst('amber', x, y, 12, true);
            this.explosionFx(x, y, 1.5);
            this.ringFx(x, y, 1.05, 0xffd75d, 0.9, 420, true);
            this.shakeFx(150, 0.0028);
            this.hitstop(90, 400);
            this.audio.playSfx('eliteKill');
          } else {
            // 普通斩获按体型分级：小怪碎屑，大体型（重甲/分裂/护盾/召唤）带爆图+光环+烟
            const big = tier === 1;
            this.burst('gear', x, y, Math.round(6 * sizeK) + (big ? 5 : 0));
            this.burst('amber', x, y, big ? 9 : 5);
            if (!big) this.ringFx(x, y + this.cell * 0.12, 0.42, 0xffc85e, 0.5, 220);
            if (big) {
              this.burst('smoke', x, y, 6);
              this.explosionFx(x, y, 0.95);
              this.ringFx(x, y, 0.72, 0xffc85e, 0.55, 300);
              this.shakeFx(70, 0.0013);
            }
            if (ev.kind === 'bomber') { this.burst('red', x, y, 16); this.ringFx(x, y, 0.9, 0xff5a47, 0.7, 320); }
            this.audio.playSfx('kill', big ? 1.3 : 0.85);
          }
          // 连杀演出：2.5 秒窗口内跨 5/10/15/20… 档位才报，音高随档位升
          const nowK = performance.now();
          this.killTimes = this.killTimes.filter((t) => nowK - t < 2500);
          this.killTimes.push(nowK);
          const streakStep = state.wave <= 2 ? 3 : 5; // 首两波连杀门槛降低，前 60 秒就有报字
          const streakTier = Math.floor(this.killTimes.length / streakStep);
          if (streakTier > this.lastStreakTier && streakTier >= 1) {
            this.lastStreakTier = streakTier;
            const n = this.killTimes.length;
            const bwS = (this.portrait ? ROWS : COLS) * this.cell;
            const bhS = (this.portrait ? COLS : ROWS) * this.cell;
            this.floater(bwS / 2, bhS * 0.4, // r7 避开顶部横幅/顶栏
              getLanguage() === 'zh' ? `${n} 连杀!` : `${n} KILL STREAK!`,
              '#ffd75d', 30 + Math.min(10, streakTier * 3), { life: 1250, pop: 0.55, prio: true });
            this.burst('star', x, y, 12 + streakTier * 4, true);
            this.audio.playSfx('streak', 0.8 + streakTier * 0.25);
          } else if (streakTier === 0) {
            this.lastStreakTier = 0;
          }
          if (ev.bounty > 0) {
            this.floater(x, y - this.cell * 0.55, `+${Math.round(ev.bounty)}`, '#ffd75d',
              tier === 3 ? 32 : tier === 2 ? 23 : 16, { prio: tier >= 2, pop: tier >= 2 ? 0.4 : 0 });
            if (ev.gateBonus > 0) {
              this.floater(x, y - this.cell * 0.95, `+${Math.round(ev.gateBonus)}${getLanguage() === 'zh' ? '金' : 'g'}`, '#ffd75d', 14);
            }
            this.coinFly(x, y - this.cell * 0.3);
            if (tier >= 2 || state.wave <= 1) {
              const extra = tier === 3 ? 7 : tier === 2 ? 4 : 2;
              for (let i = 0; i < extra; i++) {
                this.time.delayedCall(70 + i * 80, () => this.coinFly(x + (Math.random() - 0.5) * this.cell * 1.2, y - this.cell * 0.3));
              }
            }
          }
          break;
        }
        case 'nearSave': {
          // r13 险守报字：差点漏了才斩杀，战场大字+金环+声纹（爽点在战场不在菜单）
          const nx = this.px(ev.x, ev.y), ny = this.py(ev.x, ev.y);
          this.floater(nx, ny - this.cell * 1.1,
            getLanguage() === 'zh' ? `险守! +${ev.gold}金` : `CLOSE SAVE! +${ev.gold}g`,
            '#ff9a5e', 24, { life: 1300, pop: 0.6, prio: true });
          this.ringFx(nx, ny, 0.9, 0xff9a5e, 0.9, 420, true);
          this.burst('star', nx, ny, 14, true);
          this.audio.playSfx('streak', 1.1);
          break;
        }
        case 'enemyLeaked': {
          this.audio.playSfx('leak');
          this.cameras.main.shake(220, 0.005);
          // 漏敌只边缘红晕（HUD vignette），不整屏红幕遮挡
          if (this.coreSprite) {
            this.tweens.add({ targets: this.coreSprite, x: this.coreSprite.x + 6, duration: 45, yoyo: true, repeat: 5 });
          }
          this.burst('red', this.px(this.coreCell[0], this.coreCell[1]), this.py(this.coreCell[0], this.coreCell[1]), 22);
          break;
        }
        case 'enemySpawned': {
          const foe = state.enemies.find((e) => e.id === ev.enemyId);
          const entry = MAPS[this.currentMap].routes[0][1] ?? { x: 0, y: 1 };
          const sx = this.px(foe?.x ?? entry.x, foe?.y ?? entry.y);
          const sy = this.py(foe?.x ?? entry.x, foe?.y ?? entry.y);
          if (ev.kind === 'juggernaut' || ev.kind === 'rustKing') {
            // Boss 登场：烟尘齿轮喷涌 + 双红金光环扩散 + 震屏（横幅由 HUD 出）
            const token = this.runToken;
            this.audio.playSfx('boss');
            this.shakeFx(380, 0.005, true);
            this.burst('smoke', sx, sy, 26, true);
            this.burst('gear', sx, sy, 30, true);
            this.burst('red', sx, sy, 18, true);
            this.ringFx(sx, sy, 1.9, 0xff5a47, 0.9, 640, true);
            this.time.delayedCall(220, () => {
              if (token !== this.runToken || this.preview) return;
              this.ringFx(sx, sy, 2.6, 0xffd75d, 0.75, 700, true);
              this.burst('star', sx, sy - this.cell * 0.4, 22, true);
            });
          } else if (ev.elite) {
            // 精锐登场小提示：金环 + 星火，玩家一眼能认
            this.ringFx(sx, sy, 0.85, 0xffd75d, 0.85, 420, true);
            this.burst('star', sx, sy - this.cell * 0.2, 12, true);
          }
          break;
        }
        case 'towerBuilt': {
          this.audio.playSfx('place');
          const t = state.towers.find((x) => x.id === ev.towerId);
          if (t) {
            this.burst('smoke', this.px(t.col, t.row), this.py(t.col, t.row) + this.cell * 0.38, 4);
            this.gateStateKey = ''; this.drawStatic(true);
          }
          break;
        }
        case 'towerUpgraded': {
          this.audio.playSfx('upgrade');
          const t = state.towers.find((x) => x.id === ev.towerId);
          if (t) { this.burst('star', this.px(t.col, t.row), this.py(t.col, t.row), 18); }
          break;
        }
        case 'specChosen': {
          this.audio.playSfx('upgrade'); this.audio.playSfx('victory');
          const t = state.towers.find((x) => x.id === ev.towerId);
          if (t) {
            this.burst('star', this.px(t.col, t.row), this.py(t.col, t.row), 36);
            this.explosionFx(this.px(t.col, t.row), this.py(t.col, t.row), 1.1, 'upgrade-halo');
          }
          break;
        }
        case 'towerSold': this.audio.playSfx('coin'); break;
        case 'towerEvolved': {
          // 升格大场面：金柱+冲击波+星爆，比绝学再大一档（外观变大变亮在 syncTowers）
          this.audio.playSfx('upgrade'); this.audio.playSfx('victory');
          const t = state.towers.find((x) => x.id === ev.towerId);
          if (t) {
            const ex = this.px(t.col, t.row); const ey = this.py(t.col, t.row);
            this.pillarFx(ex, ey, 0xffd75d, 3.6, 0.9, 900);
            this.shockwaveFx(ex, ey, 2.6, 0xffd75d, 640);
            this.burst('star', ex, ey - this.cell * 0.4, 48, true);
            this.burst('gear', ex, ey, 10);
            this.explosionFx(ex, ey, 1.5, 'upgrade-halo');
            this.shakeFx(140, 0.0024, true);
          }
          break;
        }
        case 'resonance': {
          // 工坊共鸣大场面：全塔光柱 + 核心冲击波横扫棋盘 + 粒子雨 + 短暂慢动作翻盘感
          this.audio.playSfx('resonance');
          this.cameras.main.flash(120, 255, 225, 140, false);
          this.slowmoUntil = performance.now() + 420;
          const rt = state.towers.find((x) => x.id === ev.towerId);
          if (rt) {
            this.pillarFx(this.px(rt.col, rt.row), this.py(rt.col, rt.row), 0xffd75d, 3.4, 1.0, 820);
            this.shockwaveFx(this.px(rt.col, rt.row), this.py(rt.col, rt.row), 3.2, 0xffd75d, 720);
          }
          const cxR = this.px(this.coreCell[0], this.coreCell[1]);
          const cyR = this.py(this.coreCell[0], this.coreCell[1]);
          this.shockwaveFx(cxR, cyR, 5.5, 0xffb36b, 860);
          state.towers.forEach((t, i) => {
            this.time.delayedCall(i * 70, () => {
              if (this.preview) return;
              this.pillarFx(this.px(t.col, t.row), this.py(t.col, t.row), 0xffd75d, 2.4, 0.55, 640);
              this.burst('star', this.px(t.col, t.row), this.py(t.col, t.row) - this.cell * 0.3, 8, true);
              this.burst('gear', this.px(t.col, t.row), this.py(t.col, t.row), 3);
            });
          });
          this.particleRain(34);
          break;
        }
        case 'globalOvercharged': {
          this.audio.playSfx('upgrade');
          for (const t of state.towers) this.burst('amber', this.px(t.col, t.row), this.py(t.col, t.row) - this.cell * 0.3, 8);
          break;
        }
        case 'gateToggled': {
          this.audio.playSfx('gate');
          this.gateStateKey = ''; this.drawStatic(true);
          const cells = GATE_CELLS[ev.gate];
          this.burst('gear', this.px(cells[0][0], (cells[0][1] + cells[1][1]) / 2), this.py(cells[0][0], (cells[0][1] + cells[1][1]) / 2), 16);
          break;
        }
        case 'skillUsed': {
          if (ev.skill === 'overload' && state.overloadDesperate) {
            this.comebackFx('overload', true);
          } else if (ev.skill === 'overload') {
            // 全塔超载大场面：闪光+震屏+全塔光柱+冲击波+粒子雨+慢动作
            this.audio.playSfx('overload');
            this.cameras.main.flash(110, 255, 190, 80, false);
            this.cameras.main.shake(280, 0.004);
            this.slowmoUntil = performance.now() + 360;
            const bwO = (this.portrait ? ROWS : COLS) * this.cell;
            const bhO = (this.portrait ? COLS : ROWS) * this.cell;
            this.shockwaveFx(bwO / 2, bhO / 2, 5.5, 0xff9a5e, 800);
            state.towers.forEach((t, i) => {
              this.time.delayedCall(i * 60, () => {
                if (this.preview) return;
                this.pillarFx(this.px(t.col, t.row), this.py(t.col, t.row), 0xff9a5e, 2.6, 0.6, 700);
                this.burst('star', this.px(t.col, t.row), this.py(t.col, t.row) - this.cell * 0.3, 7, true);
                this.burst('amber', this.px(t.col, t.row), this.py(t.col, t.row), 4);
              });
            });
            this.particleRain(38, 'amber');
          } else if (ev.x !== undefined && ev.y !== undefined) {
            // 引雷诀：天降光柱 + 连锁雷符 + 双冲击波 + 震屏
            this.audio.playSfx('skill');
            const ax = this.px(ev.x, ev.y), ay = this.py(ev.x, ev.y);
            this.pillarFx(ax, ay, 0x9fe8ff, 5, 1.6, 700);
            this.chainFx([{ x: ev.x, y: ev.y - 5 }, { x: ev.x + 0.3, y: ev.y - 2.5 }, { x: ev.x, y: ev.y }]);
            this.shockwaveFx(ax, ay, 2.2, 0x9fe8ff, 620);
            this.burst('cyan', ax, ay - this.cell * 0.3, 34, true);
            this.burst('star', ax, ay, 18, true);
            this.cameras.main.flash(110, 180, 230, 255, false);
            this.cameras.main.shake(240, 0.005);
            this.hitstop(90, 300);
          }
          break;
        }
        case 'waveStarted': this.audio.playSfx('wave'); break;
        case 'waveCleared': {
          // 清波演出分级：普通波核心星火+光环；Boss 波（10/14）全屏星雨+闪光
          this.audio.playSfx('waveClear');
          // r7：清波本身不算反杀——只认 sim desperateComeback（有塔+本段斩获≥3），无塔全漏不报不计
          this.killTimes = []; this.lastStreakTier = 0;
          const cx = this.px(this.coreCell[0], this.coreCell[1]);
          const cy = this.py(this.coreCell[0], this.coreCell[1]);
          const bossWave = ev.wave === 10 || ev.wave === 14;
          this.burst('star', cx, cy, bossWave ? 56 : 24, true);
          this.burst('gear', cx, cy, bossWave ? 24 : 10, true);
          this.ringFx(cx, cy, bossWave ? 2.4 : 1.5, 0xffd75d, 0.8, 560, true);
          this.shockwaveFx(cx, cy, bossWave ? 6 : 3.4, 0xffd75d, bossWave ? 900 : 640);
          this.pillarFx(cx, cy, 0xffd75d, 3.6, 1.2, 800);
          if (ev.wave === 1) {
            this.centerBanner(getLanguage() === 'zh' ? '第 1 波清剿!' : 'WAVE 1 CLEAR!', '#ffd75d', 40);
            this.particleRain(60);
            for (let i = 0; i < 6; i++) {
              this.time.delayedCall(i * 90, () => this.coinFly(cx + (Math.random() - 0.5) * this.cell * 1.6, cy - this.cell * 0.4));
            }
          }
          if (bossWave) {
            this.cameras.main.flash(130, 255, 215, 93, false);
            const token = this.runToken;
            const bwW = (this.portrait ? ROWS : COLS) * this.cell;
            const bhW = (this.portrait ? COLS : ROWS) * this.cell;
            for (let i = 0; i < 5; i++) {
              this.time.delayedCall(i * 170, () => {
                if (token !== this.runToken || this.preview) return;
                this.burst(i % 2 ? 'star' : 'amber', Math.random() * bwW, Math.random() * bhW * 0.65, 26, true);
              });
            }
          }
          break;
        }
        case 'bossPhase': {
          this.audio.playSfx('boss');
          this.shakeFx(320, 0.005, true);
          const boss = state.enemies.find((e) => e.kind === 'juggernaut' || e.kind === 'rustKing');
          if (boss) {
            const bx = this.px(boss.x, boss.y), by = this.py(boss.x, boss.y);
            this.explosionFx(bx, by, 1.8);
            this.burst('red', bx, by, 26, true);
            this.burst('gear', bx, by, 22, true);
            this.ringFx(bx, by, 1.7, 0xff5a47, 0.9, 540, true);
          }
          break;
        }
        case 'revived':
          this.audio.playSfx('victory');
          this.burst('star', this.px(this.coreCell[0], this.coreCell[1]), this.py(this.coreCell[0], this.coreCell[1]), 50);
          break;
        case 'runWon': {
          this.audio.playSfx('victory');
          for (let i = 0; i < 6; i++) {
            this.time.delayedCall(i * 280, () => {
              this.burst(i % 2 ? 'star' : 'gear',
                Math.random() * (this.portrait ? ROWS : COLS) * this.cell,
                Math.random() * (this.portrait ? COLS : ROWS) * this.cell * 0.7, 34);
            });
          }
          break;
        }
        case 'runLost': this.audio.playSfx('defeat'); break;
        case 'actionRejected': this.audio.playSfx('error'); break;
        case 'airdropGranted': this.audio.playSfx('coin'); break;
        case 'resonanceActivated': {
          const pr = this.readPressure(state);
          this.comebackFx('resonance', pr.deep || pr.critical || (ev.deepPressure ?? 0) >= 5);
          break;
        }
        case 'overloadDesperate': this.comebackFx('overload', true); break;
        case 'desperateActivated': this.comebackFx('ultimate', true); break;
        case 'ultimateActivated': this.comebackFx('ultimate', true); break;
        case 'desperateComeback': {
          if (typeof ev.count === 'number') this.desperateClears = Math.max(this.desperateClears, ev.count - 1);
          this.desperateClearFx(ev.wave);
          break;
        }
        default: break;
      }
    }
    // 差分推断（真 sim 不发扩展事件时）：血量下降 -> 受击闪+飘字
    for (const e of state.enemies) {
      const prev = this.prevHp.get(e.id);
      if (prev !== undefined && e.hp < prev - 0.5 && !damagedIds.has(e.id)) {
        const v = this.enemyViews.get(e.id);
        if (v) v.flashUntil = performance.now() + 80;
        const amt = Math.round(prev - e.hp);
        if (hitFxBatch < 16) { hitFxBatch++; this.burst('amber', this.px(e.x, e.y), this.py(e.x, e.y) - this.cell * 0.28, amt >= 40 ? 6 : 3); }
        if (amt >= 12 && floaterBatch < 5) { floaterBatch++; this.floater(this.px(e.x, e.y) + (Math.random() - 0.5) * 26, this.py(e.x, e.y) - this.cell * (0.34 + (floaterBatch % 3) * 0.15), `${Math.round(amt)}`, '#ffe9b0', amt < 50 ? 15 : 19, { life: 680 }); }
      }
      this.prevHp.set(e.id, e.hp);
    }
    for (const id of [...this.prevHp.keys()]) {
      if (!state.enemies.some((e) => e.id === id)) this.prevHp.delete(id);
    }
    void firedTowers;
    this.hooks.onEvents(events, state);
    this.pushState(true);
  }

  // ---------- 实体同步 ----------
  private syncEntities(time: number, deltaMs: number): void {
    if (!this.sim) return;
    const state = this.sim.state;
    const lerpK = Math.min(1, deltaMs / 55);
    // 塔
    const seenT = new Set<number>();
    const nowMs = performance.now();
    for (const t of state.towers) {
      seenT.add(t.id);
      let v = this.towerViews.get(t.id);
      if (!v) {
        const c = this.add.container(this.px(t.col, t.row), this.py(t.col, t.row));
        let aura: Phaser.GameObjects.Image | null = null;
        if (t.kind === 'beacon' && this.textures.exists('fx-aura-ring')) {
          aura = this.add.image(0, 0, 'fx-aura-ring').setAlpha(0.5);
          c.add(aura);
        }
        // 黄铜底座圈 + 地面阴影：塔"站"在棋盘上
        const baseG = this.add.graphics();
        baseG.fillStyle(0x000000, 0.3).fillEllipse(0, this.cell * 0.36, this.cell * 0.9, this.cell * 0.28);
        baseG.lineStyle(Math.max(2.5, this.cell * 0.055), 0xd9a441, 0.9)
          .strokeEllipse(0, this.cell * 0.36, this.cell * 1.0, this.cell * 0.32);
        baseG.fillStyle(0xffd75d, 0.14).fillEllipse(0, this.cell * 0.36, this.cell * 1.0, this.cell * 0.32);
        // r9 塔底座光池：大椭圆暖光+外圈，7 塔也撑满棋盘不显稀疏
        // r18 外圈椭圆撤掉，塔基身份交给齿环
        const baseGlow = this.add.image(0, this.cell * 0.36, 'fx-glow')
          .setTint(KIND_FX[t.kind].color).setAlpha(0.17).setBlendMode(Phaser.BlendModes.ADD)
          .setDisplaySize(this.cell * 1.85, this.cell * 1.05);
        const rig = this.add.container(0, this.cell * 0.34);
        const glow = this.add.image(0, -this.cell * 0.62, 'fx-glow')
          .setTint(KIND_FX[t.kind].color).setAlpha(0).setBlendMode(Phaser.BlendModes.ADD);
        const tAsset = towerDisplay(t.kind).asset;
        const tTex = this.textures.exists(tAsset) ? tAsset : 'tower-cannon';
        // 投影: 同帧黑影右下偏移, 塔从地面"立"起来(光影层次, 不遮读数)
        const shadow = this.add.sprite(this.cell * 0.07, this.cell * 0.045, tTex)
          .setOrigin(0.5, 1).setTintFill(0x140b04).setAlpha(0.34);
        const sprite = this.add.sprite(0, 0, tTex).setOrigin(0.5, 1);
        if (t.kind === 'furnace') sprite.setTint(0xffb36b);
        if (t.kind === 'cryo') sprite.setTint(0xe6e0d2); // k34r16 冰塔降饱和
        const muzzle = this.add.image(0, -this.cell * 0.72, 'fx-muzzle')
          .setAlpha(0).setVisible(false).setBlendMode(Phaser.BlendModes.ADD);
        rig.add([glow, shadow, sprite, muzzle]);
        rig.add(this.towerMark(t.kind));
        const pips = this.add.graphics();
        const gear = this.add.graphics();
        c.add([baseGlow, baseG, gear, rig, pips]);
        // 建塔砸落：从上方落下 + 压扁回弹（首塔更夸张）
        const first = state.towers.length === 1;
        c.setScale(0.6); rig.setY(this.cell * 0.34 - this.cell * (first ? 1.5 : 0.9));
        this.tweens.add({
          targets: c, scaleX: 1, scaleY: 1, duration: 240, ease: 'Back.easeOut',
        });
        this.tweens.add({
          targets: rig, y: this.cell * 0.34, duration: first ? 340 : 260, ease: 'Bounce.easeOut',
          onComplete: () => {
            this.burst('smoke', this.px(t.col, t.row), this.py(t.col, t.row) + this.cell * 0.42, first ? 6 : 4);
            this.ringFx(this.px(t.col, t.row), this.py(t.col, t.row) + this.cell * 0.3, first ? 0.85 : 0.6, 0xd9a441, 0.7, 320);
            if (first) this.shakeFx(120, 0.0022, true);
          },
        });
        this.towerC.add(c);
        v = {
          c, rig, sprite, shadow, glow, baseGlow, muzzle, overlay: null, pips, gear, gearPhase: t.id * 0.7, specBeam: null, specTag: null, aura, kind: t.kind,
          attackUntil: 0, lastFireAt: 0, fireT0: 0, aimX: 1, aimY: 0, chargeK: 0,
          bornAt: nowMs, level: 0, spec: null, disabled: false,
        };
        this.towerViews.set(t.id, v);
      }
      v.c.setPosition(this.px(t.col, t.row), this.py(t.col, t.row));
      // r14 边缘列塔身/图标向内收：最左/最右显示列整体内移 0.3 格并缩一号，
      // 塔身与塔顶签都不出屏（竖屏显示列=row，横屏=col）。
      const dispCol = this.portrait ? t.row : t.col;
      const dispRow = this.portrait ? t.col : t.row;
      const colsAcross = this.portrait ? ROWS : COLS;
      const rowsDown = this.portrait ? COLS : ROWS;
      // r15 边缘锚点再内缩：左右 0.42 格、上下 0.24 格，塔身/塔顶签不被金币条与屏边压
      const edgeShift = dispCol <= 0 ? this.cell * 0.56
        : dispCol >= colsAcross - 1 ? -this.cell * 0.56 : 0; // k34r18 边缘塔位整座入屏
      const edgeShiftY = dispRow <= 0 ? this.cell * 0.34
        : dispRow >= rowsDown - 1 ? -this.cell * 0.22 : 0;
      if (this.tweens.isTweening(v.rig)) v.rig.setX(edgeShift);
      v.pips.setX(edgeShift);
      const haloPulse = 1 + Math.sin(time / 520 + t.id * 1.9) * 0.07;
      v.baseGlow.setDisplaySize(this.cell * 1.85 * haloPulse, this.cell * 1.05 * haloPulse)
        .setX(edgeShift * 0.6).setY(this.cell * 0.36)
        .setAlpha(0.15 + Math.sin(time / 520 + t.id * 1.9) * 0.04 + ((state.overloadLeft ?? 0) > 0 ? 0.12 : 0));
      // r18 齿环：12 齿黄铜环绕塔基，闲时慢转、蓄力/开火加速——机关在动不是贴图
      {
        const firing = nowMs - v.lastFireAt < 260;
        v.gearPhase += deltaMs * (firing ? 0.012 : 0.0016) * (t.disabledLeft > 0 ? 0 : 1);
        const gx = edgeShift, gy = this.cell * 0.36;
        const rx = this.cell * 0.52, ry = this.cell * 0.19;
        v.gear.clear();
        v.gear.lineStyle(Math.max(2, this.cell * 0.04), 0xd9a441, 0.85);
        for (let i = 0; i < 24; i++) {
          const a1 = v.gearPhase + (i / 24) * Math.PI * 2;
          const a2 = v.gearPhase + ((i + 0.62) / 24) * Math.PI * 2;
          v.gear.lineBetween(gx + Math.cos(a1) * rx, gy + Math.sin(a1) * ry,
            gx + Math.cos(a2) * rx, gy + Math.sin(a2) * ry);
        }
        v.gear.lineStyle(Math.max(2.4, this.cell * 0.055), 0xffe9b0, 0.9);
        for (let i = 0; i < 12; i++) {
          const a = v.gearPhase + (i / 12) * Math.PI * 2;
          v.gear.lineBetween(gx + Math.cos(a) * rx * 0.94, gy + Math.sin(a) * ry * 0.94,
            gx + Math.cos(a) * rx * 1.14, gy + Math.sin(a) * ry * 1.5);
        }
      }
      const size = this.cell * 1.56 * (t.level >= 5 ? 1.16 : 1) * ((edgeShift !== 0 || edgeShiftY !== 0) ? 0.78 : 1); // 升格变大；边缘列缩一号不出屏
      const ASPECT: Record<string, [number, number]> = {
        rivet: [0.9, 1.06], mortar: [1.14, 0.9], cryo: [0.86, 1.14], tesla: [1.02, 1.02],
        sniper: [0.92, 1.1], furnace: [1.08, 0.96], beacon: [0.94, 1.08],
      };
      const [aw2, ah2] = ASPECT[t.kind] ?? [1, 1];
      v.sprite.setDisplaySize(size * aw2, size * ah2);
      v.shadow.setDisplaySize(size * aw2 * 0.94, size * ah2 * 0.94)
        .setPosition(this.cell * 0.07, this.cell * 0.045)
        .setFlipX(v.sprite.flipX)
        .setFrame(v.sprite.frame.name);
      if (v.aura) {
        const range = towerDisplay('beacon').range[Math.min(3, t.level - 1)] + (t.level >= 5 ? 0.3 : 0);
        v.aura.setDisplaySize(range * 2 * this.cell, range * 1.25 * this.cell)
          .setAlpha(0.32 + Math.sin(time / 420) * 0.1);
      }
      if (v.level !== t.level || v.spec !== t.spec) {
        v.level = t.level; v.spec = t.spec;
        v.pips.clear();
        // k34r18 等级印章：塔基木牌上刻等级竖痕，替圆点徽章
        const pw = Math.max(20, this.cell * 0.16 * t.level + this.cell * 0.14);
        const ph = Math.max(11, this.cell * 0.24);
        v.pips.fillStyle(0x3a2410, 0.94).fillRoundedRect(-pw / 2, this.cell * 0.42, pw, ph, 3);
        v.pips.lineStyle(1.6, t.level >= 5 ? 0xfff3b0 : 0xd9a441, 0.95)
          .strokeRoundedRect(-pw / 2, this.cell * 0.42, pw, ph, 3);
        for (let i = 0; i < t.level; i++) {
          const bx = (i - (t.level - 1) / 2) * this.cell * 0.16;
          v.pips.lineStyle(Math.max(2.4, this.cell * 0.055), t.level >= 5 ? 0xc8402a : 0xffe9b0, 1)
            .lineBetween(bx, this.cell * 0.42 + ph * 0.22, bx, this.cell * 0.42 + ph * 0.78);
        }
        if (t.level >= 4 && !v.overlay && this.textures.exists(SPEC_OVERLAY[t.kind])) {
          v.overlay = this.add.image(this.cell * 0.3, -this.cell * 0.95, SPEC_OVERLAY[t.kind]);
          v.rig.add(v.overlay);
        }
        if (v.overlay) {
          const os = this.cell * (t.level >= 5 ? 1.12 : 0.85); // 升格徽记放大
          v.overlay.setDisplaySize(os, os).setPosition(this.cell * 0.32, -this.cell * (t.level >= 5 ? 1.08 : 0.95));
        }
        if (t.level >= 5) v.sprite.setTint(0xffe9a8); // 升格更亮的金
        else if (t.level === 4) v.sprite.setTint(0xffd76e);
        else if (t.kind === 'cryo') v.sprite.setTint(0xe6e0d2);
      }
      // 绝学/升格可达光柱：3级够绝学价（首座四分之一价、遗物⑦不收金，与 sim/HUD 同口径）
      // 或 4级够升格价且名额未满时，塔身金色光柱+标签。纯视觉，不改 sim。
      {
        const tdSpec = towerDisplay(t.kind);
        const specBase = Math.min(tdSpec.costs[3], tdSpec.costs[4]);
        const specCost = (state.stats.specsChosen ?? 0) === 0
          ? ((state.relicIds ?? []).includes('relicSpec') ? 0 : firstSpecCost(specBase))
          : specBase;
        const inPhase = state.phase === 'prep' || state.phase === 'combat';
        const specReady = t.level === 3 && state.gold >= specCost && inPhase;
        const evoReady = t.level === 4 && inPhase
          && (state.evolutionsUsed ?? 0) < (state.evolutionCap ?? 2)
          && state.gold >= evolutionCost(t.kind);
        if (specReady || evoReady) {
          if (!v.specBeam) {
            v.specBeam = this.add.graphics();
            v.c.addAt(v.specBeam, 1); // 塔身之后、底座光池之上
            const zh = getLanguage() === 'zh';
            const resonance = (state.stats.specsChosen ?? 0) === 0;
            v.specTag = this.add.text(0, 0, evoReady
              ? (zh ? '可升格五级!' : 'ASCEND TO LEVEL 5!')
              : zh
                ? (resonance ? '可成绝学 · 共鸣牌!' : '可成绝学!')
                : (resonance ? 'SPEC · RESONANCE CARD!' : 'SPEC READY!'), {
              fontFamily: 'sans-serif', fontSize: '15px', fontStyle: 'bold', color: '#241a08',
              backgroundColor: 'rgba(255,215,93,0.95)', padding: { x: 8, y: 3 },
            }).setOrigin(0.5, 1);
            v.c.add(v.specTag);
          }
          const pulse = 0.72 + Math.sin(time / 260 + t.id) * 0.28;
          const bh = this.cell * 2.7;
          v.specBeam.clear();
          v.specBeam.fillStyle(0xffd75d, 0.26 * pulse)
            .fillRect(-this.cell * 0.42, this.cell * 0.36 - bh, this.cell * 0.84, bh);
          v.specBeam.fillStyle(0xffe9b0, 0.45 * pulse)
            .fillRect(-this.cell * 0.18, this.cell * 0.36 - bh, this.cell * 0.36, bh);
          v.specBeam.fillStyle(0xffffff, 0.6 * pulse)
            .fillRect(-this.cell * 0.07, this.cell * 0.36 - bh, this.cell * 0.14, bh);
          v.specBeam.lineStyle(3, 0xffd75d, 0.9 * pulse)
            .strokeEllipse(0, this.cell * 0.36, this.cell * (1.25 + pulse * 0.25), this.cell * 0.44);
          v.specBeam.setVisible(true);
          if (v.specTag) {
            const zh2 = getLanguage() === 'zh';
            const want = evoReady
              ? (zh2 ? '可升格五级!' : 'ASCEND TO LEVEL 5!')
              : zh2
                ? ((state.stats.specsChosen ?? 0) === 0 ? '可成绝学 · 共鸣牌!' : '可成绝学!')
                : ((state.stats.specsChosen ?? 0) === 0 ? 'SPEC · RESONANCE CARD!' : 'SPEC READY!');
            if (v.specTag.text !== want) v.specTag.setText(want);
          }
          v.specTag?.setVisible(true)
            .setPosition(edgeShift, -this.cell * 1.62 + edgeShiftY + Math.sin(time / 340 + t.id) * 3)
            .setScale(Math.max(0.72, this.cell / 64));
          if (Math.random() < 0.12) {
            this.burst('star', v.c.x + (Math.random() - 0.5) * this.cell * 0.5,
              v.c.y - this.cell * (0.6 + Math.random() * 1.4), 1);
          }
        } else {
          v.specBeam?.setVisible(false);
          v.specTag?.setVisible(false);
        }
      }
      const disabled = t.disabledLeft > 0;
      if (disabled !== v.disabled) {
        v.disabled = disabled;
        if (disabled) v.sprite.setTint(0x6a6a6a);
        else if (t.level >= 5) v.sprite.setTint(0xffe9a8);
        else if (t.level === 4) v.sprite.setTint(0xffd76e);
        else if (t.kind === 'furnace') v.sprite.setTint(0xffb36b);
        else v.sprite.clearTint();
      }
      if (nowMs > v.attackUntil && String(v.sprite.frame.name) !== '0') v.sprite.setFrame(0);
      // 瞄准：找射程内最近敌人，翻面 + 微倾（不再整塔大角度旋转）
      let nearest: { x: number; y: number } | null = null; let nd = 99;
      const rangeCells = (towerDisplay(t.kind).range[Math.min(3, t.level - 1)] || 2.6) + (t.level >= 5 ? 0.2 : 0);
      for (const e of state.enemies) {
        const d = Math.hypot(e.x - t.col, e.y - t.row);
        if (d < nd) { nd = d; nearest = e; }
      }
      const hasTarget = nearest !== null && nd <= rangeCells + 0.4 && !disabled;
      if (hasTarget && nearest) {
        const adx = this.px(nearest.x, nearest.y) - v.c.x;
        const ady = this.py(nearest.x, nearest.y) - v.c.y;
        const alen = Math.hypot(adx, ady) || 1;
        v.aimX += (adx / alen - v.aimX) * Math.min(1, deltaMs / 120);
        v.aimY += (ady / alen - v.aimY) * Math.min(1, deltaMs / 120);
      }
      if (hasTarget && nearest && nowMs - v.lastFireAt > 120) {
        const dx = this.px(nearest.x, nearest.y) - v.c.x;
        if (Math.abs(dx) > 6) v.sprite.setFlipX(dx < 0);
        const tilt = Phaser.Math.Clamp(Math.atan2(this.py(nearest.x, nearest.y) - v.c.y, Math.abs(dx) + 1) * 0.16, -0.13, 0.13);
        v.rig.rotation += ((v.sprite.flipX ? -tilt : tilt) - v.rig.rotation) * Math.min(1, deltaMs / 140);
      } else if (!hasTarget) {
        v.rig.rotation += (Math.sin(time / 1500 + t.id * 2) * 0.03 - v.rig.rotation) * Math.min(1, deltaMs / 300);
      }
      // 蓄力：cooldownLeft 进入蓄力窗且有目标 -> 发光渐强 + 预压扁（真蓄力，不是假动画）
      const fx = KIND_FX[t.kind];
      const charging = hasTarget && t.cooldownLeft > 0 && t.cooldownLeft < fx.charge && state.phase === 'combat';
      const targetCharge = charging ? 1 - t.cooldownLeft / fx.charge : 0;
      v.chargeK += (targetCharge - v.chargeK) * Math.min(1, deltaMs / 45);
      const ck = v.chargeK;
      v.glow.setDisplaySize(this.cell * (0.55 + ck * 0.95), this.cell * (0.55 + ck * 0.95))
        .setAlpha(ck * 0.48).setY(-this.cell * 0.62)
        .setX(v.aimX * ck * this.cell * 0.16);
      if (ck > 0.75 && Math.random() < 0.35) {
        this.burst(t.kind === 'cryo' || t.kind === 'tesla' ? 'cyan' : 'amber',
          v.c.x + (Math.random() - 0.5) * this.cell * 0.7, v.c.y - this.cell * 0.6, 1);
      }
      // 后坐弹簧：发射同帧即最大压扁+反冲(与弹丸离膛对齐)，衰减过冲回正；
      // 蓄力期反向预压+朝目标前倾，先蓄后放的因果一眼可读。
      const sinceFire = nowMs - v.fireT0;
      let squashK = 0, recoilK = 0;
      if (v.fireT0 > 0 && sinceFire < fx.recoil) {
        squashK = springK(sinceFire / fx.recoil);
        recoilK = squashK;
      }
      const breath = Math.sin(time / 680 + t.id * 1.7) * 0.016;
      const over = (state.overloadLeft ?? 0) > 0 || (state.resonanceLeft ?? 0) > 0;
      const amp = over ? 1.3 : 1;
      const preSquash = ck * fx.squash * 0.38; // 蓄力预压按塔种: 迫击炮/狙击蓄得最明显
      v.rig.setScale(
        1 + squashK * fx.squash * amp + preSquash - breath,
        1 - squashK * fx.squash * 0.85 * amp - preSquash * 0.9 + breath,
      );
      if (!this.tweens.isTweening(v.rig)) {
        v.rig.setPosition(
          edgeShift - v.aimX * recoilK * fx.kick * this.cell + v.aimX * ck * this.cell * 0.045,
          this.cell * 0.34 + edgeShiftY - v.aimY * recoilK * fx.kick * this.cell * 0.6
            + v.aimY * ck * this.cell * 0.03 - ck * this.cell * 0.02,
        );
      }
      // 炮口闪光快速衰减
      if (v.muzzle.visible) {
        const mk = 1 - (nowMs - v.lastFireAt) / Math.max(70, fx.recoil * 0.34);
        if (mk <= 0) v.muzzle.setVisible(false).setAlpha(0);
        else v.muzzle.setAlpha(0.55 * mk).setScale(v.muzzle.scaleX * (1 + deltaMs / 320));
      }
      if (over && Math.random() < 0.1) {
        this.burst('star', v.c.x + (Math.random() - 0.5) * this.cell, v.c.y - this.cell * 0.7, 1);
      }
      if ((state.overloadLeft ?? 0) > 0 && Math.random() < 0.06) {
        this.burst('smoke', v.c.x, v.c.y - this.cell * 0.5, 1);
      }
    }
    for (const [id, v] of [...this.towerViews]) {
      if (!seenT.has(id)) {
        this.burst('smoke', v.c.x, v.c.y, 8);
        v.c.destroy();
        this.towerViews.delete(id);
      }
    }
    // 敌人渲染分离(表现层, sim 位置零改动): 近距邻居互斥 + 按 id 金色角环绕错位,
    // 目标偏移在下方平滑跟随(时间常数 ~90ms)不抖; 血条/敌意圈/影都在容器内, 随偏移走。
    // 密集轮加强(36 只同屏探针 scripts/dense-separation-probe.mjs): 半径按真实体型算
    // (旧 0.44 系数比体型小一圈, 团内力互相抵消只剩环绕量级); 欠松弛 0.45+多迭代+
    // 锚点弹簧拉回 sim 位, 防旧版全量修正的相邻交替顶满封顶/交叉抖动; 封顶异性:
    // 沿路径方向放宽(密集 1.0 格, 摊成长队)、垂直路径收紧(0.62 格, 不飘出走廊压塔)。
    const sepTarget = new Map<number, { x: number; y: number; near: number }>();
    {
      const dense = state.enemies.length >= 24;
      const pos = state.enemies.map((e) => {
        const boss = e.kind === 'juggernaut' || e.kind === 'rustKing';
        const view = this.enemyViews.get(e.id);
        // 屏幕系移动方向(竖屏转置): 异性封顶与车道偏移都按它分解
        const dirPx = this.portrait ? (view?.dirY ?? 0) : (view?.dirX ?? 1);
        const dirPy = this.portrait ? (view?.dirX ?? 1) : (view?.dirY ?? 0);
        const dl = Math.hypot(dirPx, dirPy) || 1;
        const lane = ((Math.abs(e.id * 37) % 5) - 2) / 2;
        const laneOff = (boss ? 0 : lane) * this.cell * 0.24;
        const alongOff = boss ? 0 : (((Math.abs(e.id * 29) % 5) - 2) / 2) * this.cell * 0.12;
        return {
          e, x: this.px(e.x, e.y), y: this.py(e.x, e.y), boss,
          r: Math.min(this.cell * 1.1,
            ENEMIES[e.kind].size * (this.cell / 64) * 0.46 * (e.elite ? 1.34 : 1)),
          ux: dirPx / dl, uy: dirPy / dl,
          // 车道/沿程错位并入求解起点, 总偏移一并受封顶管, 不再与分离互相抵消
          startX: this.px(e.x, e.y) + (-dirPy / dl) * laneOff + (dirPx / dl) * alongOff,
          startY: this.py(e.x, e.y) + (dirPx / dl) * laneOff + (dirPy / dl) * alongOff,
        };
      });
      // 迭代松弛: 虚拟位置反复互斥+锚点拉回, 整团摊开但不脱离各自 sim 位太远
      const vx = pos.map((a) => a.startX + Math.cos(a.e.id * 2.399963) * this.cell * 0.04);
      const vy = pos.map((a) => a.startY + Math.sin(a.e.id * 2.399963) * this.cell * 0.028);
      const near = pos.map(() => 0);
      const iters = pos.length >= 24 ? 40 : pos.length >= 12 ? 28 : 16;
      for (let iter = 0; iter < iters; iter++) {
        for (let i = 0; i < pos.length; i++) {
          for (let j = i + 1; j < pos.length; j++) {
            const a = pos[i], b = pos[j];
            let dx = vx[j] - vx[i], dy = (vy[j] - vy[i]) * 1.15; // 纵向轻压缩: 椭圆分离少推出路径行
            const want = (a.r + b.r) * 1.22;
            let d = Math.hypot(dx, dy);
            if (d >= want) continue;
            if (iter === 0) { near[i]++; near[j]++; }
            if (d < 0.01) { // 同格重合: 按 id 对确定方向, 每对固定不乱跳
              const ang = Math.min(a.e.id, b.e.id) * 2.399963 + (Math.max(a.e.id, b.e.id) % 7) * 0.9;
              dx = Math.cos(ang); dy = Math.sin(ang); d = 1;
            }
            const sep = (want - Math.min(d, want)) * 0.45; // 欠松弛: 全量修正会相邻交替过冲
            const wa = a.boss ? 0 : a.e.elite ? 0.35 : 1;
            const wb = b.boss ? 0 : b.e.elite ? 0.35 : 1;
            const ws = wa + wb || 1;
            vx[i] -= (dx / d) * sep * (wa / ws); vy[i] -= (dy / d) * sep * (wa / ws) / 1.15;
            vx[j] += (dx / d) * sep * (wb / ws); vy[j] += (dy / d) * sep * (wb / ws) / 1.15;
          }
        }
        for (let i = 0; i < pos.length; i++) { // 锚点弹簧: 防整团漂移/个体交叉换位
          vx[i] += (pos[i].x - vx[i]) * 0.04;
          vy[i] += (pos[i].y - vy[i]) * 0.04;
        }
      }
      pos.forEach((a, i) => {
        const crowdK = Math.min(1, near[i] / 2.5); // 独行怪不偏移, 成团才环绕散开
        const ang = a.e.id * 2.399963; // 金色角: 相邻 id 方向互不重合, 稳定错位
        const rad = this.cell * (0.21 + 0.05 * (Math.abs(a.e.id * 29) % 3)) * crowdK
          * (a.boss ? 0 : a.e.elite ? 0.5 : 1);
        let ox = vx[i] - a.x + Math.cos(ang) * rad;
        let oy = vy[i] - a.y + Math.sin(ang) * rad * 0.7;
        // 异性封顶: 沿路径摊长队、垂直不飘出走廊; Boss 不移、精锐少移
        const capAlong = this.cell * (a.boss ? 0 : a.e.elite ? 0.66 : dense || near[i] >= 5 ? 1.08 : 0.9);
        const capPerp = this.cell * (a.boss ? 0 : a.e.elite ? 0.46 : 0.7);
        const along = ox * a.ux + oy * a.uy;
        const perp = -ox * a.uy + oy * a.ux;
        const ca = Math.max(-capAlong, Math.min(capAlong, along));
        const cp = Math.max(-capPerp, Math.min(capPerp, perp));
        ox = ca * a.ux - cp * a.uy;
        oy = ca * a.uy + cp * a.ux;
        sepTarget.set(a.e.id, { x: ox, y: oy, near: near[i] });
      });
    }
    // 敌人
    const seenE = new Set<number>();
    for (const e of state.enemies) {
      seenE.add(e.id);
      let v = this.enemyViews.get(e.id);
      if (!v) {
        const c = this.add.container(this.px(e.x, e.y), this.py(e.x, e.y));
        const ring = this.add.graphics();
        const wanted = ENEMIES[e.kind].asset;
        const asset = this.textures.exists(wanted) ? wanted : 'enemy-scrap';
        const sprite = this.add.sprite(0, this.cell * 0.34, asset).setOrigin(0.5, 1);
        const animKey = `${asset}-walk`;
        if (this.anims.exists(animKey)) { sprite.play(animKey); sprite.anims.setProgress((e.id % 4) / 4); }
        const tintV = [0xffffff, 0xfff0d8, 0xe8f2ff, 0xffe4d4, 0xfff8e2][Math.abs(e.id * 37) % 5]; // r7 提亮
        sprite.setTint(tintV);
        const shadow = this.add.sprite(this.cell * 0.1, this.cell * 0.4, asset)
          .setOrigin(0.5, 1).setTintFill(0x0d0602).setAlpha(0.2);
        if (this.anims.exists(animKey)) { shadow.play(animKey); shadow.anims.setProgress((e.id % 4) / 4); }
        // 描边: 同帧深色剪影放大一圈垫底, 重叠时靠暗边分个体(逐帧抄 sprite 帧号)
        const outline = this.add.sprite(0, this.cell * 0.34, asset)
          .setOrigin(0.5, 1).setTintFill(0x170c04).setAlpha(0.5);
        const halo = this.add.image(0, -this.cell * 0.12, 'fx-glow')
          .setTint(e.elite ? 0xffd75d : 0xff7a55).setAlpha(0)
          .setBlendMode(Phaser.BlendModes.ADD);
        const bar = this.add.graphics();
        const key = this.add.graphics();
        c.add([ring, halo, shadow, outline, sprite, key, bar]);
        c.setScale(0.5);
        this.tweens.add({ targets: c, scaleX: 1, scaleY: 1, duration: 200, ease: 'Back.easeOut' });
        this.enemyC.add(c);
        v = {
          c, sprite, outline, halo, shadow, sepX: 0, sepY: 0, crowdScale: 1,
          bar, ring, key, flashUntil: 0, hitT0: 0, hitAmp: 0, knockX: 0, knockY: 0,
          ghostFrac: 1, barPopUntil: 0, bornAt: nowMs, lastX: e.x, lastY: e.y,
          lane: ((Math.abs(e.id * 37) % 5) - 2) / 2,
          scaleV: 0.93 + (Math.abs(e.id * 53) % 5) * 0.035, tintV, dirX: 1, dirY: 0, // r5 大小差收窄 0.93~1.07
          kind: e.kind, elite: e.elite,
        };
        this.enemyViews.set(e.id, v);
      }
      // 同类拆火车：按 id 分 5 条车道，沿移动方向的垂直方向错位（不改 sim 位置）
      const mvx2 = e.x - v.lastX, mvy2 = e.y - v.lastY, mvl = Math.hypot(mvx2, mvy2);
      if (mvl > 0.0005) { v.dirX = mvx2 / mvl; v.dirY = mvy2 / mvl; }
      const bossKind = e.kind === 'juggernaut' || e.kind === 'rustKing';
      const dirPx = this.portrait ? v.dirY : v.dirX;
      const dirPy = this.portrait ? v.dirX : v.dirY;
      // 车道/沿程错位已并入 sepTarget 求解起点, 这里只跟随总偏移
      const sepT = sepTarget.get(e.id) ?? { x: 0, y: 0, near: 0 };
      const sepK = 1 - Math.exp(-deltaMs / 90); // 平滑跟随: 邻居进出不跳位, 密集团不拖尾
      v.sepX += (sepT.x - v.sepX) * sepK;
      v.sepY += (sepT.y - v.sepY) * sepK;
      const tx = Math.max(this.cell * 0.52, this.px(e.x, e.y) + v.sepX); // k34r16 桌面左缘敌身不切（只钳显示）
      const ty = this.py(e.x, e.y) + v.sepY;
      v.c.x += (tx - v.c.x) * lerpK;
      v.c.y += (ty - v.c.y) * lerpK;
      v.lastX = e.x; v.lastY = e.y;
      // 密集微缩: 邻居越多体型越小一档(平滑过渡), 团里个体轮廓分得开; Boss/精锐不缩
      const crowdTarget = bossKind || e.elite ? 1 : sepT.near >= 4 ? 0.86 : sepT.near >= 2 ? 0.92 : 1;
      v.crowdScale += (crowdTarget - v.crowdScale) * (1 - Math.exp(-deltaMs / 180));
      const baseSize = Math.min(bossKind ? this.cell * 3.4 : this.cell * 1.68,
        ENEMIES[e.kind].size * (this.cell / 64) * 1.25 * (bossKind ? 1.14 : 1.0) * (e.elite ? 1.18 : 1) * v.scaleV * v.crowdScale); // r7 敌人放大16%提可读性
      // 步态与行走动画同周期(普通 8fps×4帧=500ms, Boss 5fps×4帧=800ms), 脚步与压扁对齐不滑步
      const walkPeriod = bossKind ? 800 : 500;
      const walkPh = (time / walkPeriod) * Math.PI * 2 + (e.id % 4) * Math.PI / 2;
      const bob = e.flying ? Math.sin(time / 150 + e.id * 2) * this.cell * 0.08 - this.cell * 0.24
        : Math.abs(Math.sin(walkPh)) * -this.cell * 0.035;
      // 受击形变：命中同帧即峰值压扁+击退，弹簧衰减(旧版峰值晚 95ms)
      const sinceHit = nowMs - v.hitT0;
      let hitK = 0;
      if (v.hitT0 > 0 && sinceHit < 210) hitK = springK(sinceHit / 210) * v.hitAmp;
      const walkSquash = e.flying ? 0 : Math.sin(walkPh * 2) * 0.04;
      // k34r18 敌人剪影分工：疾行窄高前倾 / 飞蜂小而高 / 重甲宽扁
      const kindAspect: [number, number] = e.kind === 'runner' ? [0.86, 1.12]
        : e.kind === 'wasp' ? [0.92, 0.92] : e.kind === 'plated' ? [1.16, 0.9] : [1, 1];
      v.sprite.setDisplaySize(
        baseSize * kindAspect[0] * (1 + hitK * 0.22 + walkSquash),
        baseSize * kindAspect[1] * (1 - hitK * 0.2 - walkSquash),
      ).setY(this.cell * 0.34 + bob - (e.kind === 'wasp' ? this.cell * 0.14 : 0))
        .setX(v.knockX * hitK * this.cell * 0.16);
      v.shadow.setDisplaySize(baseSize * 0.72 * (1 + hitK * 0.22), baseSize * 0.5 * (1 - hitK * 0.2))
        .setPosition(this.cell * 0.06 + v.knockX * hitK * this.cell * 0.16, this.cell * 0.4)
        .setFlipX(v.sprite.flipX);
      if (String(v.outline.frame.name) !== String(v.sprite.frame.name)) v.outline.setFrame(v.sprite.frame.name);
      v.outline.setDisplaySize(baseSize * 1.06 * (1 + hitK * 0.22 + walkSquash), baseSize * 1.06 * (1 - hitK * 0.2 - walkSquash))
        .setPosition(v.sprite.x, v.sprite.y).setFlipX(v.sprite.flipX);
      // 精锐/Boss 醒目但不过曝: 低 alpha 光晕呼吸 + 下方金/红双圈(见 ring), 不加全屏闪
      if (e.elite || bossKind) {
        const hp2 = 0.15 + Math.sin(time / 300 + e.id) * 0.045;
        v.halo.setDisplaySize(baseSize * 1.6, baseSize * 1.6)
          .setPosition(0, this.cell * 0.34 - baseSize * 0.48).setAlpha(hp2);
      } else if (v.halo.alpha > 0) v.halo.setAlpha(0);
      if (Math.abs(dirPx) > 0.25) v.sprite.setFlipX(dirPx < 0);
      // r18 发条钥匙：傀儡背上黄铜钥匙随行走转动，停步/眩晕转慢——敌人是机关不是活人
      {
        const flip = v.sprite.flipX ? 1 : -1;
        const kx = flip * baseSize * 0.24 + v.sprite.x;
        const ky = this.cell * 0.34 + bob - baseSize * 0.62;
        const spin = e.stunLeft > 0 ? time * 0.001 : time * 0.006 + e.id;
        const kr = Math.max(2.8, baseSize * 0.085);
        v.key.clear();
        v.key.lineStyle(Math.max(2, this.cell * 0.04), 0x8a5a10, 0.95)
          .lineBetween(kx - flip * kr * 0.9, ky + kr * 0.5, kx, ky);
        v.key.lineStyle(Math.max(2, this.cell * 0.045), 0xffd75d, 0.95);
        for (const sgn of [-1, 1]) {
          const a = spin + (sgn > 0 ? 0 : Math.PI);
          const lx = kx + Math.cos(a) * kr, ly = ky + Math.sin(a) * kr * 0.72;
          v.key.strokeCircle(lx, ly, kr * 0.62);
        }
        v.key.fillStyle(0xd9a441, 1).fillCircle(kx, ky, Math.max(1.8, kr * 0.3));
        // k34r18 场上辨识印：疾行朱砂疾弧 / 飞蜂双翼弧 / 重甲铜甲横纹+方牌
        const mx2 = v.sprite.x, my2 = this.cell * 0.34 + bob - baseSize * 0.86;
        if (e.kind === 'runner') {
          v.key.lineStyle(Math.max(2.4, this.cell * 0.055), 0xc8402a, 0.95);
          for (let i2 = 0; i2 < 3; i2++) {
            const yy = my2 + i2 * this.cell * 0.11;
            v.key.lineBetween(mx2 - this.cell * 0.22, yy, mx2 - this.cell * 0.02, yy - this.cell * 0.05);
            v.key.lineBetween(mx2 - this.cell * 0.02, yy - this.cell * 0.05, mx2 + this.cell * 0.14, yy);
          }
        } else if (e.kind === 'wasp') {
          v.key.lineStyle(Math.max(2.4, this.cell * 0.055), 0xffe9b0, 0.95);
          const flap = Math.sin(time / 55 + e.id) * this.cell * 0.05;
          v.key.beginPath().arc(mx2 - this.cell * 0.16, my2, this.cell * 0.16, Math.PI * 1.05, Math.PI * 1.95).strokePath();
          v.key.beginPath().arc(mx2 + this.cell * 0.16, my2 - flap, this.cell * 0.16, Math.PI * 1.05, Math.PI * 1.95).strokePath();
          v.key.fillStyle(0xc8402a, 1).fillCircle(mx2, my2 + this.cell * 0.04, Math.max(2, this.cell * 0.05));
        } else if (e.kind === 'plated') {
          const bw2 = this.cell * 0.34, bh2 = this.cell * 0.22;
          v.key.fillStyle(0x6a5844, 0.96).fillRoundedRect(mx2 - bw2 / 2, my2 - bh2 / 2, bw2, bh2, 3);
          v.key.lineStyle(1.8, 0xffd75d, 0.95).strokeRoundedRect(mx2 - bw2 / 2, my2 - bh2 / 2, bw2, bh2, 3);
          v.key.lineStyle(2, 0xffe9b0, 0.9);
          for (let i2 = -1; i2 <= 1; i2++) {
            v.key.lineBetween(mx2 - bw2 * 0.34, my2 + i2 * bh2 * 0.26, mx2 + bw2 * 0.34, my2 + i2 * bh2 * 0.26);
          }
        }
      }
      if (nowMs < v.flashUntil) v.sprite.setTintFill(0xfff0d0); // 暖白闪, 不纯白过曝
      else if (e.stunLeft > 0) v.sprite.setTint(0xffe27a);
      else if (e.slowPct > 0) v.sprite.setTint(0x9fd8ff);
      else v.sprite.setTint(v.tintV);
      // 低血冒烟 + 血条闪烁
      const frac = Math.max(0, e.hp / e.hpMax);
      if (frac < 0.25 && frac > 0 && Math.random() < 0.08) {
        this.burst('smoke', v.c.x, v.c.y - this.cell * 0.55, 1);
      }
      // 底影 + 敌意圈（收细收淡，不再抢主体）；精锐金圈 + 护盾圈
      v.ring.clear();
      const footW = Math.min(this.cell * 1.02, baseSize * 0.56);
      v.ring.fillStyle(0x000000, 0.36)
        .fillEllipse(0, this.cell * 0.37, footW, footW * 0.27);
      v.ring.lineStyle(Math.max(1.4, this.cell * 0.03), 0xff6a55, 0.45)
        .strokeEllipse(0, this.cell * 0.37, footW, footW * 0.27);
      if (e.elite || bossKind) {
        const pulse = 1 + Math.sin(time / 260 + e.id) * 0.045;
        const col = bossKind ? 0xff7a55 : 0xffd75d;
        v.ring.lineStyle(3, col, 0.95)
          .strokeEllipse(0, this.cell * 0.37, footW * 1.3 * pulse, footW * 0.36 * pulse);
        v.ring.lineStyle(1.6, 0xfff3cf, 0.55)
          .strokeEllipse(0, this.cell * 0.37, footW * 1.48 * pulse, footW * 0.42 * pulse);
      }
      if (e.shield > 0) {
        v.ring.lineStyle(2, 0x7ac7ff, 0.8)
          .strokeCircle(0, this.cell * 0.34 - baseSize * 0.48, baseSize * 0.55);
      }
      // 血条：白条残影追赶（杀伤可读）+ 受击弹跳
      v.ghostFrac += (frac - v.ghostFrac) * Math.min(1, deltaMs / 260);
      if (v.ghostFrac < frac) v.ghostFrac = frac;
      v.bar.clear();
      if (e.hp < e.hpMax || e.shield > 0) {
        const pop = nowMs < v.barPopUntil ? 1.12 : 1;
        // r13 血条收窄：不宽过怪身、不遮怪（旧版最小 36px 宽于小怪本体）
        const wBar = Math.min(bossKind ? this.cell * 1.5 : this.cell * 0.92,
          Math.max(24, baseSize * 0.58)) * pop;
        const hBar = 6.5 * pop;
        const yBar = this.cell * 0.34 - baseSize - this.cell * 0.05 - (e.id % 3) * 3;
        v.bar.fillStyle(0x0d0803, 0.92).fillRoundedRect(-wBar / 2 - 1, yBar - 1, wBar + 2, hBar + 2, 3);
        v.bar.fillStyle(0x14100c, 0.82).fillRoundedRect(-wBar / 2, yBar, wBar, hBar, 3);
        v.bar.fillStyle(0xffffff, 0.85)
          .fillRoundedRect(-wBar / 2 + 1, yBar + 1, (wBar - 2) * v.ghostFrac, hBar - 2, 2);
        const lowPulse = frac < 0.25 ? (Math.sin(time / 110) > 0 ? 0xff5a47 : 0xffb36b) : null;
        v.bar.fillStyle(lowPulse ?? (frac > 0.45 ? 0xffd75d : frac > 0.2 ? 0xff9a3c : 0xff5a47), 1)
          .fillRoundedRect(-wBar / 2 + 1, yBar + 1, (wBar - 2) * frac, hBar - 2, 2);
        if (e.shield > 0) {
          v.bar.fillStyle(0x7ac7ff, 0.95).fillRoundedRect(-wBar / 2 + 1, yBar - 5, (wBar - 2) * Math.min(1, e.shield / (e.hpMax * 0.5)), 3, 2);
        }
      }
      v.c.setDepth(10 + (this.portrait ? tx : ty) / this.cell + (e.id % 97) * 0.0004); // 按偏移后屏幕纵深排序, 同高按 id 稳定
    }
    for (const [id, v] of [...this.enemyViews]) {
      if (!seenE.has(id)) { v.c.destroy(); this.enemyViews.delete(id); }
    }
    if (state.enemies.length > 1) this.enemyC.sort('depth'); // r9 深度排序真正生效（容器默认按加入序）
    // 弹道：迫击炮真抛物线(抬升+地面影+收缩预警圈) / 熔渣小弧 / 直射弹朝向修正 + 拖尾池
    const seenP = new Set<number>();
    for (const p of state.projectiles) {
      seenP.add(p.id);
      let pv = this.projViews.get(p.id);
      const kind = p.kind ?? state.towers.find((t) => t.id === p.fromTowerId)?.kind ?? 'rivet';
      if (!pv) {
        const projAsset = PROJ_ASSET[kind] ?? 'fx-shell';
        const halo = this.add.image(this.px(p.x, p.y), this.py(p.x, p.y), 'fx-glow')
          .setTint(KIND_FX[kind].color).setAlpha(0.42).setBlendMode(Phaser.BlendModes.ADD);
        const img = this.add.image(this.px(p.x, p.y), this.py(p.x, p.y),
          this.textures.exists(projAsset) ? projAsset : 'particle-dot');
        this.projC.add([halo, img]);
        let shadow: Phaser.GameObjects.Image | null = null;
        let reticle: Phaser.GameObjects.Graphics | null = null;
        if (kind === 'mortar' || kind === 'furnace') {
          shadow = this.add.image(this.px(p.x, p.y), this.py(p.x, p.y) + this.cell * 0.3, 'fx-glow')
            .setTint(0x000000).setAlpha(0.4);
          this.projC.add(shadow);
        }
        if (kind === 'mortar') {
          reticle = this.add.graphics();
          this.projC.add(reticle);
        }
        pv = {
          img, halo, shadow, reticle, lastTrailAt: 0,
          fromX: p.x, fromY: p.y,
          totalDist: Math.max(0.4, Math.hypot(p.targetX - p.x, p.targetY - p.y)),
        };
        this.projViews.set(p.id, pv);
        const tv = this.towerViews.get(p.fromTowerId);
        if (tv) this.fireFx(tv, p.targetX, p.targetY);
      }
      const gx = this.px(p.x, p.y), gy = this.py(p.x, p.y); // 地面投影点
      // 飞禽进度: 迫击炮目标固定, 按剩余距离算; 熔渣追踪弹近似
      const remain = Math.hypot(p.targetX - p.x, p.targetY - p.y);
      const prog = Phaser.Math.Clamp(1 - remain / pv.totalDist, 0, 1);
      const arcCells = kind === 'mortar' ? Math.min(1.55, 0.6 + pv.totalDist * 0.26)
        : kind === 'furnace' ? 0.42 : 0;
      const liftPx = Math.sin(prog * Math.PI) * arcCells * this.cell;
      const px2 = gx, py2 = gy - this.cell * 0.42 - liftPx; // 弹丸在塔口高度出发/落入敌身
      // 朝向: 炮弹图弹头朝右; fx-shell 火焰在右(弹头朝左)须翻转; 冰晶尖朝上须转 90°
      const dxPx = this.px(p.targetX, p.targetY) - this.px(pv.fromX, pv.fromY);
      const groundDy = this.py(p.targetX, p.targetY) - this.py(pv.fromX, pv.fromY);
      const dLift = Math.cos(prog * Math.PI) * Math.PI * arcCells * this.cell; // d(lift)/d(prog)
      let angle = Math.atan2(groundDy - dLift, dxPx);
      if (kind === 'rivet' || kind === 'furnace') angle += Math.PI;
      else if (kind === 'cryo') angle += Math.PI / 2;
      pv.img.setRotation(angle);
      pv.img.setPosition(px2, py2);
      pv.halo.setPosition(px2, py2);
      const size = (kind === 'mortar' ? 42 : kind === 'sniper' ? 58 : kind === 'cryo' ? 38 : 32) * (this.cell / 64);
      const arcK = Math.sin(prog * Math.PI);
      // 直射弹拉长成曳光; 迫击炮随高度微放大(近大远小), 不再夸张膨胀
      if (kind === 'rivet') pv.img.setDisplaySize(size * 1.85, size * 0.62);
      else if (kind === 'cryo') pv.img.setDisplaySize(size * 0.72, size * 1.25);
      else pv.img.setDisplaySize(size * (1 + arcK * 0.3), size * (1 + arcK * 0.3));
      pv.halo.setDisplaySize(size * 1.55, size * 1.55);
      if (pv.shadow) {
        // 影子留在地面投影点, 越高越小越淡——高度感靠影子读
        pv.shadow.setPosition(gx, gy + this.cell * 0.3)
          .setDisplaySize(size * (1.15 - arcK * 0.55), size * 0.42)
          .setAlpha(0.42 - arcK * 0.22);
      }
      if (pv.reticle) {
        // 落点预警: 外圈随飞禽收缩到溅射半径, 内填充渐浓, 临落点转亮——1 秒飞禽全程可读
        const tx2 = this.px(p.targetX, p.targetY), ty2 = this.py(p.targetX, p.targetY) + this.cell * 0.18;
        const splashR = Math.max(0.55, p.splashRadius || 0.85) * this.cell;
        const outerR = splashR * (1.62 - prog * 0.64);
        const urgent = prog > 0.78;
        pv.reticle.clear();
        pv.reticle.fillStyle(0xff5a47, 0.05 + prog * 0.16)
          .fillEllipse(tx2, ty2, splashR * 2, splashR * 1.24);
        pv.reticle.lineStyle(Math.max(2, this.cell * 0.045), urgent ? 0xffd75d : 0xff7a5e, 0.55 + prog * 0.4)
          .strokeEllipse(tx2, ty2, outerR * 2, outerR * 1.24);
        pv.reticle.lineStyle(1.6, 0xff5a47, 0.5)
          .strokeEllipse(tx2, ty2, splashR * 2, splashR * 1.24);
        const tick = this.cell * 0.14;
        pv.reticle.lineStyle(Math.max(2, this.cell * 0.04), 0xffd75d, 0.8);
        for (const [sx2, sy2] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          pv.reticle.lineBetween(
            tx2 + sx2 * (outerR + tick * 0.4), ty2 + sy2 * (outerR * 0.62 + tick * 0.4),
            tx2 + sx2 * (outerR + tick * 1.5), ty2 + sy2 * (outerR * 0.62 + tick * 1.5));
        }
      }
      // 拖尾：池化光点（过载/共鸣更密），迫击炮拖烟感弱光; 总池封顶防爆
      const over2 = (state.overloadLeft ?? 0) > 0 || (state.resonanceLeft ?? 0) > 0;
      if (nowMs - pv.lastTrailAt > (over2 ? 16 : 30)) {
        pv.lastTrailAt = nowMs;
        let slot = this.trailPool.find((o) => o.until <= nowMs);
        if (!slot && this.trailPool.length < 110) {
          const img2 = this.add.image(0, 0, 'fx-glow').setBlendMode(Phaser.BlendModes.ADD).setVisible(false);
          this.projC.add(img2);
          slot = { img: img2, until: 0 };
          this.trailPool.push(slot);
        }
        if (slot) {
          slot.until = nowMs + (over2 ? 300 : 220);
          slot.img.setPosition(px2, py2).setTint(KIND_FX[kind].color)
            .setDisplaySize(size * (over2 ? 1.25 : 0.95), size * (over2 ? 1.25 : 0.95))
            .setAlpha(kind === 'mortar' ? 0.26 : 0.4).setVisible(true);
          this.tweens.add({
            targets: slot.img, alpha: 0, scaleX: slot.img.scaleX * 0.4, scaleY: slot.img.scaleY * 0.4,
            duration: over2 ? 300 : 220, onComplete: () => slot?.img.setVisible(false),
          });
        }
      }
    }
    for (const [id, pv] of [...this.projViews]) {
      if (!seenP.has(id)) {
        pv.img.destroy(); pv.halo.destroy(); pv.shadow?.destroy(); pv.reticle?.destroy();
        this.projViews.delete(id);
      }
    }
    if (state.towers.length >= 3 && this.ghostRings.length) {
      this.gateStateKey = '';
      this.drawStatic(true);
    }
    void TOWERS; void isGateCell;
  }
}
