// 画面层场景：渲染 sim 快照 + 消费事件播表现（粒子/飘字/震屏/音效），输入翻译成 PlayerAction。
// 场景层不改状态、不算伤害（DESIGN 第 9 节）。标题屏即战场预览（preview 模式演示塔+怪潮）。
import Phaser from 'phaser';
import {
  COLS, ROWS, CORE_CELL, GATE_CELLS, OBSTACLES, PATH_CELLS, RECOMMENDED_SPOTS,
  ENEMIES, TOWERS, isBuildable, isGateCell, towerDisplay,
  type EnemyKind, type PlayerAction, type RunConfig, type Sim, type SimEvent,
  type SimState, type TowerKind,
} from '../view/contract';
import { createGameSim } from '../view/adapter';
import type { AudioEngine } from '../ui/audio';
import { MAPS, isHeatCell, pathCells } from '../sim';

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
const TOWER_ASSETS = ['tower-cannon', 'tower-mortar', 'tower-frost', 'tower-arc'];
const ENEMY_ASSETS = ['enemy-scrap', 'enemy-wheel', 'enemy-tank', 'enemy-drone', 'enemy-splitter', 'enemy-repair', 'enemy-shield', 'enemy-bomber'];
const SINGLE_ASSETS = [
  'build-pad', 'path-tile', 'bg-ground', 'decor-gears', 'decor-pipe', 'decor-crates', 'decor-lamp',
  'particle-dot', 'particle-star', 'particle-gear', 'icon-coin',
];
// 非首屏资产懒加载：Boss 第 10 波、无人机第 7 波、维修蛛第 11 波、专精叠加件 4 级才用。
const DEFERRED_SHEETS: [string, number][] = [
  ['boss-golem', 256], ['enemy-drone', 128], ['enemy-repair', 128],
  ['enemy-splitter', 128], ['enemy-shield', 128], ['enemy-bomber', 128],
  ['tower-sniper', 128], ['tower-aura', 128],
];
const DEFERRED_IMAGES = [
  'upgrade-halo', 'upgrade-twinbarrel', 'upgrade-crystals', 'upgrade-banner',
  'fx-shell', 'fx-arc', 'fx-ice', 'fx-explosion', 'fx-mortar-bomb', 'fx-tracer',
  'fx-aura-ring', 'fx-frost-ring',
];
const FIRST_ENEMY_ASSETS = ['enemy-scrap', 'enemy-wheel', 'enemy-tank'];
const SPEC_OVERLAY: Record<TowerKind, string> = {
  rivet: 'upgrade-twinbarrel', mortar: 'upgrade-banner', cryo: 'upgrade-crystals',
  tesla: 'upgrade-crystals', sniper: 'upgrade-twinbarrel', furnace: 'upgrade-halo', beacon: 'upgrade-banner',
};
const PROJ_ASSET: Partial<Record<TowerKind, string>> = {
  rivet: 'fx-shell', mortar: 'fx-mortar-bomb', cryo: 'fx-ice', sniper: 'fx-tracer', furnace: 'fx-shell',
};

interface TowerView {
  c: Phaser.GameObjects.Container;
  sprite: Phaser.GameObjects.Sprite;
  overlay: Phaser.GameObjects.Image | null;
  pips: Phaser.GameObjects.Graphics;
  aura: Phaser.GameObjects.Image | null;
  attackUntil: number;
  level: number; spec: string | null; disabled: boolean;
}
interface EnemyView {
  c: Phaser.GameObjects.Container;
  sprite: Phaser.GameObjects.Sprite;
  bar: Phaser.GameObjects.Graphics;
  ring: Phaser.GameObjects.Graphics;
  flashUntil: number;
  kind: EnemyKind;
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
  private sheetHold = false; // 建造/塔面板打开时暂停布防倒计时
  private boardC!: Phaser.GameObjects.Container;
  private staticC!: Phaser.GameObjects.Container;
  private rangeG!: Phaser.GameObjects.Graphics;
  private selectG!: Phaser.GameObjects.Graphics;
  private towerC!: Phaser.GameObjects.Container;
  private enemyC!: Phaser.GameObjects.Container;
  private projC!: Phaser.GameObjects.Container;
  private fxC!: Phaser.GameObjects.Container;
  private screenC!: Phaser.GameObjects.Container;
  private coreSprite: Phaser.GameObjects.Sprite | null = null;
  private towerViews = new Map<number, TowerView>();
  private enemyViews = new Map<number, EnemyView>();
  private projViews = new Map<number, Phaser.GameObjects.Image>();
  private emitters = new Map<string, Phaser.GameObjects.Particles.ParticleEmitter>();
  private floaters: { text: Phaser.GameObjects.Text; until: number; vy: number }[] = [];
  private aimMode = false;
  private fxScale = 1;
  private lastStatePush = 0;
  private lastIntensityPush = 0;
  private prevHp = new Map<number, number>();
  private previewEnemies: { sprite: Phaser.GameObjects.Sprite; bar: Phaser.GameObjects.Graphics; t: number; speed: number; kind: EnemyKind }[] = [];
  private previewTowers: Phaser.GameObjects.Sprite[] = [];
  private ghostRings: Phaser.GameObjects.Graphics[] = [];
  private loaded = false;
  private gateStateKey = '';
  private currentMap: RunConfig['mapId'] = 'sCurve';
  private coreCell: [number, number] = CORE_CELL;
  private selectedCell: [number, number] | null = null;
  private rangePreview: { col: number; row: number; range: number } | null = null;

  constructor() { super('game'); }

  init(data: { hooks: SceneHooks; audio: AudioEngine }): void {
    this.hooks = data.hooks;
    this.audio = data.audio;
  }

  preload(): void {
    // 懒加载阶段的 progress 不再禁用开始按钮（首屏已可点）
    this.load.on('progress', (p: number) => { if (!this.loaded) this.hooks?.onLoadProgress(p); });
    this.load.on('loaderror', () => { /* 单张失败不冻结：create 里生成占位纹理自愈 */ });
    for (const a of TOWER_ASSETS) this.load.spritesheet(a, `assets/${a}.png`, { frameWidth: 128, frameHeight: 128 });
    for (const a of FIRST_ENEMY_ASSETS) this.load.spritesheet(a, `assets/${a}.png`, { frameWidth: 128, frameHeight: 128 });
    this.load.spritesheet('core-heart', 'assets/core-heart.png', { frameWidth: 128, frameHeight: 128 });
    for (const a of SINGLE_ASSETS) this.load.image(a, `assets/${a}.png`);
  }

  create(): void {
    this.cameras.main.setBackgroundColor('#14100c');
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
    this.selectG = this.add.graphics();
    this.towerC = this.add.container(0, 0);
    this.enemyC = this.add.container(0, 0);
    this.projC = this.add.container(0, 0);
    this.fxC = this.add.container(0, 0);
    this.boardC.add([this.staticC, this.rangeG, this.selectG, this.towerC, this.enemyC, this.projC, this.fxC]);
    this.screenC = this.add.container(0, 0).setDepth(50);

    const mkEmitter = (name: string, texture: string, tint: number, blend: string) => {
      const em = this.add.particles(0, 0, texture, {
        speed: { min: 40, max: 220 }, lifespan: { min: 280, max: 750 },
        scale: { start: 0.55, end: 0 }, rotate: { min: 0, max: 360 },
        gravityY: 260, emitting: false, tint,
        blendMode: blend === 'ADD' ? Phaser.BlendModes.ADD : Phaser.BlendModes.NORMAL,
      });
      em.setDepth(40);
      this.emitters.set(name, em);
    };
    mkEmitter('amber', 'particle-dot', 0xffc85e, 'ADD');
    mkEmitter('star', 'particle-star', 0xffd75d, 'ADD');
    mkEmitter('gear', 'particle-gear', 0xd9a441, 'NORMAL');
    mkEmitter('red', 'particle-dot', 0xff5a47, 'ADD');
    mkEmitter('cyan', 'particle-dot', 0x9fd8ff, 'ADD');
    mkEmitter('smoke', 'particle-dot', 0x8a7a63, 'NORMAL');

    for (let i = 0; i < 24; i++) {
      const text = this.add.text(0, 0, '', {
        fontFamily: '"Noto Sans SC",sans-serif', fontStyle: '900', color: '#ffe9b0',
        stroke: '#2a1a08', strokeThickness: 4,
      }).setOrigin(0.5).setDepth(60).setVisible(false);
      this.screenC.add(text);
      this.floaters.push({ text, until: 0, vy: 0 });
    }

    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      const dc = Math.floor((p.x - this.ox) / this.cell);
      const dr = Math.floor((p.y - this.oy) / this.cell);
      const col = this.portrait ? dr : dc;
      const row = this.portrait ? dc : dr;
      if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return;
      if (this.preview) return;
      if (this.aimMode) {
        this.aimMode = false;
        this.dispatch({ type: 'useArcStrike', x: col, y: row });
        return;
      }
      this.hooks.onCell(col, row);
    });

    this.layout();
    this.scale.on('resize', () => this.layout());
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
      for (const a of ['enemy-drone', 'enemy-repair', 'enemy-splitter', 'enemy-shield', 'enemy-bomber']) {
        if (this.textures.exists(a) && !this.anims.exists(`${a}-walk`)) {
          this.anims.create({ key: `${a}-walk`, frames: this.anims.generateFrameNumbers(a, { start: 0, end: 3 }), frameRate: 8, repeat: -1 });
        }
      }
      if (this.textures.exists('boss-golem') && !this.anims.exists('boss-walk')) {
        this.anims.create({ key: 'boss-walk', frames: this.anims.generateFrameNumbers('boss-golem', { start: 0, end: 3 }), frameRate: 5, repeat: -1 });
      }
    });
    this.load.start();
  }

  // ---------- 布局 ----------
  private layout(): void {
    const w = this.scale.width, h = this.scale.height;
    this.portrait = h > w;
    const topReserve = this.portrait ? 54 : 60;
    const bottomReserve = this.portrait ? 96 : 104;
    const colsAcross = this.portrait ? ROWS : COLS;
    const rowsDown = this.portrait ? COLS : ROWS;
    this.cell = Math.floor(Math.min(w / colsAcross, (h - topReserve - bottomReserve) / rowsDown));
    this.cell = Math.max(24, this.cell);
    this.ox = Math.round((w - this.cell * colsAcross) / 2);
    const vSpace = h - topReserve - bottomReserve - this.cell * rowsDown;
    this.oy = Math.round(topReserve + vSpace * (this.portrait ? 0.3 : 0.5));
    this.boardC.setPosition(this.ox, this.oy);
    this.gateStateKey = '';
    this.drawStatic(true);
    this.drawRangePreview();
    this.drawSelection();
    // 实体位置下帧 sync 自动跟随新 cell；预览塔/怪立即重排
    this.positionPreview();
  }

  get layoutInfo(): { cell: number; ox: number; oy: number; portrait: boolean; boardW: number; boardH: number } {
    return {
      cell: this.cell, ox: this.ox, oy: this.oy, portrait: this.portrait,
      boardW: (this.portrait ? ROWS : COLS) * this.cell,
      boardH: (this.portrait ? COLS : ROWS) * this.cell,
    };
  }

  // 格坐标 -> 棋盘像素（竖屏转置：x 向下、y 向右，入口在上、核心在下）
  private px(x: number, y: number): number { return ((this.portrait ? y : x) + 0.5) * this.cell; }
  private py(x: number, y: number): number { return ((this.portrait ? x : y) + 0.5) * this.cell; }

  private drawStatic(force = false): void {
    const gates = this.sim?.state.gates;
    const key = `${this.cell}|${this.portrait ? 'v' : 'h'}|${gates?.A ? 1 : 0}${gates?.B ? 1 : 0}|${this.preview ? 'p' : 'r'}|${this.currentMap}`;
    if (!force && key === this.gateStateKey) return;
    this.gateStateKey = key;
    this.staticC.removeAll(true);
    const { width: w, height: h } = this.scale;
    const bg = this.add.tileSprite(-this.ox + w / 2, -this.oy + h / 2, w, h, 'bg-ground')
      .setTileScale(0.5).setTint(0x8a7a68).setAlpha(0.85);
    this.staticC.add(bg);
    const shade = this.add.rectangle(-this.ox + w / 2, -this.oy + h / 2, w, h, 0x14100c, 0.35);
    this.staticC.add(shade);
    // 棋盘静态层烘焙成一张图（路径/建造位/装饰/门），逐帧只画 1 个对象
    const bake = this.add.container(0, 0);
    const bw = (this.portrait ? ROWS : COLS) * this.cell;
    const bh = (this.portrait ? COLS : ROWS) * this.cell;
    const boardBg = this.add.rectangle(bw / 2, bh / 2, bw + 10, bh + 10, 0x241a12, 0.94)
      .setStrokeStyle(2, 0xd9a441, 0.5);
    bake.add(boardBg);
    // 内圈装饰光效（2026-12-24：治内圈暗而空）——两团暖光烘进静态层
    const glow = this.add.graphics();
    glow.fillStyle(0xffb36b, 0.1).fillEllipse(this.px(6.5, 2.5), this.py(6.5, 2.5), this.cell * 7.5, this.cell * 2.4);
    glow.fillStyle(0xff9a5e, 0.12).fillEllipse(this.px(5.5, 5.5), this.py(5.5, 5.5), this.cell * 7.5, this.cell * 2.4);
    glow.fillStyle(0xffd75d, 0.07).fillEllipse(this.px(10.5, 5.5), this.py(10.5, 5.5), this.cell * 4.5, this.cell * 2.2);
    bake.add(glow);
    for (const key2 of pathCells(this.currentMap)) {
      const [c, r] = key2.split(',').map(Number);
      bake.add(this.add.image(this.px(c, r), this.py(c, r), 'path-tile')
        .setDisplaySize(this.cell, this.cell).setTint(0x9a8468));
    }
    (['A', 'B'] as const).filter((g) => MAPS[this.currentMap].gates[g]).forEach((g) => {
      const open = gates?.[g] ?? false;
      const corr = MAPS[this.currentMap].gates[g]!.corridor;
      for (const cellPos of corr) {
        bake.add(this.add.image(this.px(cellPos.x, cellPos.y), this.py(cellPos.x, cellPos.y), 'path-tile')
          .setDisplaySize(this.cell, this.cell)
          .setTint(open ? 0xffd75d : 0x5a4a38).setAlpha(open ? 0.95 : 0.55));
      }
      const c0 = corr[0].x, r0 = corr[0].y, c1 = corr[corr.length - 1].x, r1 = corr[corr.length - 1].y;
      bake.add(this.add.image(this.px((c0 + c1) / 2, (r0 + r1) / 2), this.py((c0 + c1) / 2, (r0 + r1) / 2), 'decor-gears')
        .setDisplaySize(this.cell * 1.15, this.cell * 1.15)
        .setAlpha(open ? 0.35 : 1).setTint(open ? 0x7dffb2 : 0xffffff));
      bake.add(this.add.text(this.px((c0 + c1) / 2, (r0 + r1) / 2), this.py((c0 + c1) / 2, (r0 + r1) / 2) - this.cell * 0.62,
        open ? `${g} +40%` : `${g} \u{1F512}`, {
          fontFamily: '"Noto Sans SC",sans-serif', fontSize: `${Math.max(11, this.cell * 0.26)}px`,
          fontStyle: '900', color: open ? '#7dffb2' : '#ffd75d', stroke: '#14100c', strokeThickness: 3,
        }).setOrigin(0.5));
    });
    const obstacleCells: [number, number][] = (!this.preview && this.sim?.state.obstacles?.length)
      ? this.sim.state.obstacles.map((o) => [o.col, o.row] as [number, number])
      : OBSTACLES;
    const obstacleSet = new Set(obstacleCells.map(([c, r]) => `${c},${r}`));
    for (let c = 0; c < COLS; c++) {
      for (let r = 0; r < ROWS; r++) {
        if (!isBuildable(c, r) || obstacleSet.has(`${c},${r}`)) continue;
        if (pathCells(this.currentMap).has(`${c},${r}`)) continue;
        bake.add(this.add.image(this.px(c, r), this.py(c, r), 'build-pad')
          .setDisplaySize(this.cell * 0.92, this.cell * 0.92).setAlpha(0.26));
        if (isHeatCell(c, r)) {
          // 中段热区地块（+20% 伤害）：橙色描边提示，分散第一走廊火力
          const hg = this.add.graphics();
          hg.fillStyle(0xff7a3c, 0.16).fillRoundedRect(
            (this.portrait ? r : c) * this.cell + 3, (this.portrait ? c : r) * this.cell + 3,
            this.cell - 6, this.cell - 6, 8);
          hg.lineStyle(2, 0xff9a5e, 0.55).strokeRoundedRect(
            (this.portrait ? r : c) * this.cell + 3, (this.portrait ? c : r) * this.cell + 3,
            this.cell - 6, this.cell - 6, 8);
          bake.add(hg);
        }
      }
    }
    const decorAssets = ['decor-gears', 'decor-pipe', 'decor-crates', 'decor-lamp'];
    obstacleCells.forEach(([c, r], i) => {
      bake.add(this.add.image(this.px(c, r), this.py(c, r) + this.cell * 0.3, decorAssets[i % 4])
        .setOrigin(0.5, 1).setDisplaySize(this.cell * 1.05, this.cell * 1.05).setAlpha(0.72).setTint(0xc4b096));
    });
    const entry = MAPS[this.currentMap].routes[0][1] ?? { x: 0, y: 1 };
    bake.add(this.add.image(this.px(Math.max(0, entry.x), entry.y) - this.cell * 0.35, this.py(Math.max(0, entry.x), entry.y) + this.cell * 0.3, 'decor-pipe')
      .setOrigin(0.5, 1).setDisplaySize(this.cell * 1.4, this.cell * 1.4).setTint(0xff9a7a));
    const rt = this.add.renderTexture(0, 0, bw, bh).setOrigin(0, 0);
    rt.draw(bake);
    bake.destroy(true);
    this.staticC.add(rt);
    // 核心（呼吸动画，动态层）
    this.coreSprite = this.add.sprite(this.px(this.coreCell[0], this.coreCell[1]), this.py(this.coreCell[0], this.coreCell[1]) + this.cell * 0.42, 'core-heart')
      .setOrigin(0.5, 1).setDisplaySize(this.cell * 2.0, this.cell * 2.0);
    this.coreSprite.play('core-pulse');
    this.staticC.add(this.coreSprite);
    // 推荐建造位幽灵圈
    this.ghostRings = [];
    if (!this.preview && this.sim && this.sim.state.towers.length < 2 && this.sim.state.wave <= 2) {
      for (const [c, r] of RECOMMENDED_SPOTS) {
        if (this.sim.state.towers.some((t) => t.col === c && t.row === r)) continue;
        const g = this.add.graphics();
        g.lineStyle(3, 0xffd75d, 0.95).strokeCircle(this.px(c, r), this.py(c, r), this.cell * 0.46);
        g.fillStyle(0xffd75d, 0.18).fillCircle(this.px(c, r), this.py(c, r), this.cell * 0.46);
        this.staticC.add(g);
        this.ghostRings.push(g);
        this.tweens.add({ targets: g, alpha: 0.25, duration: 550, yoyo: true, repeat: -1 });
      }
    }
  }

  // ---------- 预览（标题屏战场） ----------
  private buildPreview(): void {
    const spots: [TowerKind, number, number][] = [
      ['rivet', 5, 2], ['mortar', 8, 3], ['cryo', 4, 6], ['tesla', 9, 5], ['tesla', 2, 2], ['rivet', 11, 6],
    ];
    for (const [kind, c, r] of spots) {
      const s = this.add.sprite(this.px(c, r), this.py(c, r) + this.cell * 0.34, towerDisplay(kind).asset)
        .setOrigin(0.5, 1).setDisplaySize(this.cell * 1.45, this.cell * 1.45);
      s.setData('cell', [c, r]);
      this.towerC.add(s);
      this.previewTowers.push(s);
    }
    const kinds: EnemyKind[] = ['scrapper', 'runner', 'scrapper', 'plated', 'runner', 'scrapper', 'plated', 'runner'];
    kinds.forEach((kind, i) => {
      const asset = ENEMIES[kind].asset;
      const s = this.add.sprite(0, 0, asset).setOrigin(0.5, 1);
      s.play(`${asset}-walk`);
      const bar = this.add.graphics();
      this.enemyC.add([s, bar]);
      this.previewEnemies.push({ sprite: s, bar, t: i / kinds.length, speed: 1 / 26, kind });
    });
  }

  private positionPreview(): void {
    for (const s of this.previewTowers) {
      const [c, r] = s.getData('cell') as [number, number];
      s.setPosition(this.px(c, r), this.py(c, r) + this.cell * 0.34)
        .setDisplaySize(this.cell * 1.45, this.cell * 1.45);
    }
  }

  private clearPreview(): void {
    for (const s of this.previewTowers) s.destroy();
    for (const e of this.previewEnemies) { e.sprite.destroy(); e.bar.destroy(); }
    this.previewTowers = [];
    this.previewEnemies = [];
  }

  // ---------- 对外 API ----------
  get isLoaded(): boolean { return this.loaded; }
  get state(): SimState | null { return this.sim?.state ?? null; }
  get inPreview(): boolean { return this.preview; }

  startRun(config: RunConfig, seed: number): void {
    this.clearPreview();
    this.clearEntities();
    this.currentMap = config.mapId;
    this.coreCell = [MAPS[config.mapId].core.x, MAPS[config.mapId].core.y];
    this.sim = createGameSim(config, seed);
    this.preview = false;
    this.paused = false;
    this.acc = 0;
    this.prevHp.clear();
    this.gateStateKey = '';
    this.drawStatic(true);
    this.pushState(true);
  }

  stopToPreview(): void {
    this.sim = null;
    this.currentMap = 'sCurve';
    this.coreCell = CORE_CELL;
    this.preview = true;
    this.clearEntities();
    this.gateStateKey = '';
    this.drawStatic(true);
    if (this.previewTowers.length === 0) this.buildPreview();
    this.positionPreview();
  }

  setPaused(p: boolean): void { this.paused = p; }
  setSheetHold(on: boolean): void { this.sheetHold = on; }
  get isPaused(): boolean { return this.paused; }
  setSpeed(n: number): void { this.speed = n; }
  setFxQuality(q: 'auto' | 'high' | 'low'): void {
    this.fxScale = q === 'low' ? 0.4 : 1;
  }
  setAimMode(on: boolean): void { this.aimMode = on; }

  showRange(col: number, row: number, range: number | null): void {
    this.rangePreview = range === null ? null : { col, row, range };
    this.drawRangePreview();
  }
  showSelection(col: number | null, row?: number): void {
    this.selectedCell = col === null ? null : [col, row ?? 0];
    this.drawSelection();
  }
  private drawRangePreview(): void {
    if (!this.rangeG) return;
    this.rangeG.clear();
    if (!this.rangePreview) return;
    const { col, row, range } = this.rangePreview;
    if (range > 0) {
      this.rangeG.fillStyle(0xffd75d, 0.13).fillCircle(this.px(col, row), this.py(col, row), range * this.cell);
      this.rangeG.lineStyle(2, 0xffd75d, 0.8).strokeCircle(this.px(col, row), this.py(col, row), range * this.cell);
    }
  }
  private drawSelection(): void {
    if (!this.selectG) return;
    this.selectG.clear();
    if (!this.selectedCell) return;
    const [c, r] = this.selectedCell;
    const dc = this.portrait ? r : c;
    const dr = this.portrait ? c : r;
    this.selectG.lineStyle(3, 0xffd75d, 1)
      .strokeRoundedRect(dc * this.cell + 2, dr * this.cell + 2, this.cell - 4, this.cell - 4, 8);
  }

  dispatch(action: PlayerAction): SimEvent[] {
    if (!this.sim) return [];
    const events = this.sim.dispatch(action);
    this.processEvents(events);
    this.pushState(true);
    return events;
  }

  private clearEntities(): void {
    for (const v of this.towerViews.values()) v.c.destroy();
    for (const v of this.enemyViews.values()) v.c.destroy();
    for (const v of this.projViews.values()) v.destroy();
    this.towerViews.clear(); this.enemyViews.clear(); this.projViews.clear();
    this.selectedCell = null; this.rangePreview = null;
    this.drawRangePreview(); this.drawSelection();
  }

  // ---------- 主循环 ----------
  update(time: number, deltaMs: number): void {
    if (this.preview) {
      this.updatePreview(time, deltaMs);
      return;
    }
    if (!this.sim) return;
    const prepHeld = this.sheetHold && this.sim.state.phase === 'prep';
    if (!this.paused && !prepHeld) {
      const slowmo = time < this.slowmoUntil ? 0.3 : 1;
      this.acc += Math.min(0.1, deltaMs / 1000) * this.speed * slowmo;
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
    const wps: [number, number][] = [[-1, 1], [10, 1], [10, 4], [3, 4], [3, 7], [13, 7]];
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
      const size = ENEMIES[e.kind].size * (this.cell / 64) * 1.32;
      e.sprite.setPosition(this.px(x, y), this.py(x, y) + this.cell * 0.34 + Math.sin(time / 180 + e.t * 40) * 2)
        .setDisplaySize(size, size);
    }
    this.previewTowers.forEach((s, i) => {
      s.setRotation(Math.sin(time / 1400 + i * 1.7) * 0.35);
      if (Math.floor(time / 900 + i) % 3 === 0) s.setFrame(1); else s.setFrame(0);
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
  private burst(name: string, x: number, y: number, n: number): void {
    const em = this.emitters.get(name);
    if (!em) return;
    em.explode(Math.max(1, Math.round(n * this.fxScale)), this.ox + x, this.oy + y);
  }

  private floater(x: number, y: number, text: string, color: string, size: number): void {
    const f = this.floaters.find((o) => o.until <= performance.now()) ?? this.floaters[0];
    f.text.setText(text).setColor(color)
      .setFontSize(Math.max(12, size * (this.cell / 64)))
      .setPosition(this.ox + x, this.oy + y).setAlpha(1).setVisible(true).setScale(1);
    f.until = performance.now() + 850;
    f.vy = -46;
  }

  private updateFloaters(time: number, deltaMs: number): void {
    const now = performance.now();
    for (const f of this.floaters) {
      if (!f.text.visible) continue;
      if (now > f.until) { f.text.setVisible(false); continue; }
      f.text.y += (f.vy * deltaMs) / 1000;
      const left = f.until - now;
      if (left < 300) f.text.setAlpha(left / 300);
    }
    void time;
  }

  private explosionFx(x: number, y: number, radiusCells: number, asset = 'fx-explosion'): void {
    if (!this.textures.exists(asset)) return;
    const img = this.add.image(x, y, asset)
      .setDisplaySize(radiusCells * this.cell * 1.7, radiusCells * this.cell * 1.7)
      .setAlpha(0.95).setRotation(Math.random() * Math.PI * 2);
    this.fxC.add(img);
    this.tweens.add({
      targets: img, alpha: 0, scaleX: img.scaleX * 1.35, scaleY: img.scaleY * 1.35,
      duration: 340, ease: 'Cubic.easeOut', onComplete: () => img.destroy(),
    });
  }

  private chainFx(points: { x: number; y: number }[]): void {
    const g = this.add.graphics();
    this.fxC.add(g);
    g.lineStyle(Math.max(2, this.cell * 0.05), 0x9fe8ff, 0.95);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const steps = 5;
      let px = this.px(a.x, a.y), py = this.py(a.x, a.y);
      for (let s = 1; s <= steps; s++) {
        const f = s / steps;
        const ix = a.x + (b.x - a.x) * f;
        const iy = a.y + (b.y - a.y) * f;
        const nx = this.px(ix, iy) + (s < steps ? (Math.random() - 0.5) * this.cell * 0.3 : 0);
        const ny = this.py(ix, iy) + (s < steps ? (Math.random() - 0.5) * this.cell * 0.3 : 0);
        g.lineBetween(px, py, nx, ny);
        px = nx; py = ny;
      }
    }
    this.tweens.add({ targets: g, alpha: 0, duration: 170, onComplete: () => g.destroy() });
  }

  private coinFly(x: number, y: number): void {
    const coin = this.add.image(this.ox + x, this.oy + y, 'icon-coin')
      .setDisplaySize(26, 26).setDepth(65);
    this.screenC.add(coin);
    const target = this.hooks.getGoldScreenPos();
    this.tweens.add({
      targets: coin, x: target.x, y: target.y, scaleX: 0.5, scaleY: 0.5,
      duration: 480, ease: 'Cubic.easeIn',
      onComplete: () => { coin.destroy(); this.audio.playSfx('coin'); this.hooks.onCoinArrive(); },
    });
  }

  private processEvents(events: SimEvent[]): void {
    if (!this.sim) return;
    const state = this.sim.state;
    const firedTowers = new Set<number>();
    const damagedIds = new Set<number>();
    for (const ev of events) {
      switch (ev.type) {
        case 'towerFired': {
          firedTowers.add(ev.towerId);
          const v = this.towerViews.get(ev.towerId);
          if (v) {
            v.attackUntil = performance.now() + 150;
            v.sprite.setFrame(1);
            v.sprite.setRotation(Math.atan2(
              this.py(ev.targetX, ev.targetY) - this.py(ev.x, ev.y),
              this.px(ev.targetX, ev.targetY) - this.px(ev.x, ev.y)) * 0.55);
          }
          if (ev.kind === 'mortar' || ev.kind === 'furnace') this.audio.playSfx('explosion');
          else if (ev.kind === 'tesla') this.audio.playSfx('skill');
          else this.audio.playSfx('shoot');
          break;
        }
        case 'damage': {
          damagedIds.add(ev.enemyId);
          const v = this.enemyViews.get(ev.enemyId);
          if (v) v.flashUntil = performance.now() + 80;
          if (ev.amount >= 8 || ev.crit) {
            const size = ev.crit ? 30 : ev.amount < 50 ? 15 : ev.amount <= 200 ? 20 : 27;
            this.floater(this.px(ev.x, ev.y) + (Math.random() - 0.5) * 18, this.py(ev.x, ev.y) - this.cell * 0.4,
              ev.crit ? `${ev.amount}!` : `${ev.amount}`, ev.crit ? '#ffd75d' : '#ffe9b0', size);
          }
          break;
        }
        case 'chain': this.chainFx(ev.points); break;
        case 'splash': {
          const x = this.px(ev.x, ev.y), y = this.py(ev.x, ev.y);
          if (ev.kind === 'cryo' || ev.kind === 'beacon') this.explosionFx(x, y, ev.radius, 'fx-frost-ring');
          else if (ev.kind === 'tesla') { this.explosionFx(x, y, ev.radius, 'fx-arc'); this.audio.playSfx('skill'); }
          else { this.explosionFx(x, y, ev.radius); this.audio.playSfx('explosion'); }
          this.burst(ev.kind === 'cryo' ? 'cyan' : 'amber', x, y, Math.round(10 * ev.radius));
          break;
        }
        case 'enemyKilled': {
          const x = this.px(ev.x, ev.y), y = this.py(ev.x, ev.y);
          const isBoss = ev.kind === 'juggernaut' || ev.kind === 'rustKing';
          if (isBoss) {
            this.burst('gear', x, y, 70); this.burst('star', x, y, 50);
            this.explosionFx(x, y, 2.4);
            this.cameras.main.shake(300, 0.006);
            this.cameras.main.flash(220, 255, 240, 200);
            this.slowmoUntil = performance.now() + 320;
            this.audio.playSfx('explosion'); this.audio.playSfx('boss');
          } else if (ev.elite) {
            this.burst('star', x, y, 26); this.burst('gear', x, y, 14);
            this.cameras.main.shake(120, 0.002);
            this.audio.playSfx('explosion');
          } else {
            this.burst('gear', x, y, 5); this.burst('amber', x, y, 3);
          }
          if (ev.bounty > 0) {
            this.floater(x, y - this.cell * 0.55, `+${Math.round(ev.bounty)}`, '#ffd75d', isBoss ? 30 : 16);
            if (ev.gateBonus > 0) {
              this.floater(x, y - this.cell * 0.95, `+${Math.round(ev.gateBonus)}⚙`, '#7dffb2', 14);
            }
            this.coinFly(x, y - this.cell * 0.3);
          }
          break;
        }
        case 'enemyLeaked': {
          this.audio.playSfx('leak');
          this.cameras.main.shake(220, 0.005);
          this.cameras.main.flash(180, 255, 60, 40, false);
          if (this.coreSprite) {
            this.tweens.add({ targets: this.coreSprite, x: this.coreSprite.x + 6, duration: 45, yoyo: true, repeat: 5 });
          }
          this.burst('red', this.px(this.coreCell[0], this.coreCell[1]), this.py(this.coreCell[0], this.coreCell[1]), 22);
          break;
        }
        case 'enemySpawned': {
          if (ev.kind === 'juggernaut' || ev.kind === 'rustKing') {
            this.audio.playSfx('boss');
            this.cameras.main.shake(350, 0.004);
          }
          break;
        }
        case 'towerBuilt': {
          this.audio.playSfx('place');
          const t = state.towers.find((x) => x.id === ev.towerId);
          if (t) {
            this.burst('smoke', this.px(t.col, t.row), this.py(t.col, t.row), 10);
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
        case 'resonance': {
          // 工坊共鸣演出：全屏闪光 + 每座塔星火齿轮 + 共鸣塔大光环
          this.audio.playSfx('resonance');
          this.cameras.main.flash(340, 255, 225, 140, false);
          const rt = state.towers.find((x) => x.id === ev.towerId);
          if (rt) this.explosionFx(this.px(rt.col, rt.row), this.py(rt.col, rt.row), 2.2, 'upgrade-halo');
          for (const t of state.towers) {
            this.burst('star', this.px(t.col, t.row), this.py(t.col, t.row) - this.cell * 0.3, 20);
            this.burst('gear', this.px(t.col, t.row), this.py(t.col, t.row), 8);
          }
          const bw2 = (this.portrait ? ROWS : COLS) * this.cell;
          const bh2 = (this.portrait ? COLS : ROWS) * this.cell;
          for (let i = 0; i < 5; i++) {
            this.time.delayedCall(i * 160, () => {
              this.burst('star', Math.random() * bw2, Math.random() * bh2 * 0.7, 30);
            });
          }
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
          if (ev.skill === 'overload') {
            // 全塔超载演出：闪光+震屏+每塔星火+全屏粒子雨
            this.audio.playSfx('overload');
            this.cameras.main.flash(260, 255, 190, 80, false);
            this.cameras.main.shake(220, 0.003);
            for (const t of state.towers) {
              this.burst('star', this.px(t.col, t.row), this.py(t.col, t.row) - this.cell * 0.3, 16);
              this.burst('amber', this.px(t.col, t.row), this.py(t.col, t.row), 10);
            }
            const bw = (this.portrait ? ROWS : COLS) * this.cell;
            const bh = (this.portrait ? COLS : ROWS) * this.cell;
            for (let i = 0; i < 7; i++) {
              this.time.delayedCall(i * 130, () => {
                this.burst(i % 2 ? 'star' : 'amber', Math.random() * bw, Math.random() * bh * 0.8, 26);
              });
            }
          } else if (ev.x !== undefined && ev.y !== undefined) {
            this.audio.playSfx('skill');
            this.chainFx([{ x: ev.x, y: ev.y - 4 }, { x: ev.x, y: ev.y }]);
            this.cameras.main.shake(180, 0.004);
          }
          break;
        }
        case 'waveStarted': this.audio.playSfx('wave'); break;
        case 'waveCleared': {
          this.audio.playSfx('coin');
          this.burst('star', this.px(this.coreCell[0], this.coreCell[1]), this.py(this.coreCell[0], this.coreCell[1]), ev.wave === 10 || ev.wave === 14 ? 60 : 22);
          if (ev.wave === 10 || ev.wave === 14) this.cameras.main.flash(200, 255, 215, 93, false);
          break;
        }
        case 'bossPhase':
          this.audio.playSfx('boss');
          this.cameras.main.shake(300, 0.005);
          break;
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
        if (amt >= 8) this.floater(this.px(e.x, e.y), this.py(e.x, e.y) - this.cell * 0.4, `${amt}`, '#ffe9b0', amt < 50 ? 15 : 20);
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
        const sprite = this.add.sprite(0, this.cell * 0.34, towerDisplay(t.kind).asset).setOrigin(0.5, 1);
        if (t.kind === 'furnace') sprite.setTint(0xffb36b);
        const pips = this.add.graphics();
        c.add([sprite, pips]);
        c.setScale(0.6);
        this.tweens.add({ targets: c, scaleX: 1, scaleY: 1, duration: 220, ease: 'Back.easeOut' });
        this.towerC.add(c);
        v = { c, sprite, overlay: null, pips, aura, attackUntil: 0, level: 0, spec: null, disabled: false };
        this.towerViews.set(t.id, v);
      }
      v.c.setPosition(this.px(t.col, t.row), this.py(t.col, t.row));
      const size = this.cell * 1.45;
      v.sprite.setDisplaySize(size, size).setY(this.cell * 0.34);
      if (v.aura) {
        const range = towerDisplay('beacon').range[Math.min(3, t.level - 1)];
        v.aura.setDisplaySize(range * 2 * this.cell, range * 1.25 * this.cell)
          .setAlpha(0.32 + Math.sin(time / 420) * 0.1);
      }
      if (v.level !== t.level || v.spec !== t.spec) {
        v.level = t.level; v.spec = t.spec;
        v.pips.clear();
        for (let i = 0; i < t.level; i++) {
          v.pips.fillStyle(t.level === 4 ? 0xffd75d : 0xd9a441, 1)
            .fillCircle((i - (t.level - 1) / 2) * this.cell * 0.17, this.cell * 0.44, Math.max(2.5, this.cell * 0.05));
        }
        if (t.level === 4 && !v.overlay && this.textures.exists(SPEC_OVERLAY[t.kind])) {
          v.overlay = this.add.image(this.cell * 0.3, -this.cell * 0.55, SPEC_OVERLAY[t.kind])
            .setDisplaySize(this.cell * 0.85, this.cell * 0.85);
          v.c.add(v.overlay);
          v.sprite.setTint(0xffd76e);
        }
      }
      const disabled = t.disabledLeft > 0;
      if (disabled !== v.disabled) {
        v.disabled = disabled;
        if (disabled) v.sprite.setTint(0x6a6a6a);
        else if (t.level === 4) v.sprite.setTint(0xffd76e);
        else if (t.kind === 'furnace') v.sprite.setTint(0xffb36b);
        else v.sprite.clearTint();
      }
      if (performance.now() > v.attackUntil && String(v.sprite.frame.name) !== '0') {
        v.sprite.setFrame(0);
      }
      // 瞄准：朝最近敌人微转（攻击帧时已转，平时缓转）
      if (performance.now() > v.attackUntil && t.kind !== 'furnace' && t.kind !== 'beacon') {
        let nearest: { x: number; y: number } | null = null; let nd = 3.2;
        for (const e of state.enemies) {
          const d = Math.hypot(e.x - t.col, e.y - t.row);
          if (d < nd) { nd = d; nearest = e; }
        }
        const targetRot = nearest ? Math.atan2(
          this.py(nearest.x, nearest.y) - this.py(t.col, t.row),
          this.px(nearest.x, nearest.y) - this.px(t.col, t.row)) * 0.55
          : Math.sin(time / 1600 + t.id) * 0.12;
        v.sprite.rotation += (targetRot - v.sprite.rotation) * Math.min(1, deltaMs / 160);
      }
      if ((state.overloadLeft ?? 0) > 0 && Math.random() < 0.06) {
        this.burst('smoke', this.px(t.col, t.row), this.py(t.col, t.row) - this.cell * 0.5, 1);
      }
    }
    for (const [id, v] of [...this.towerViews]) {
      if (!seenT.has(id)) {
        this.burst('smoke', v.c.x, v.c.y, 8);
        v.c.destroy();
        this.towerViews.delete(id);
      }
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
        const animKey = e.kind === 'juggernaut' || e.kind === 'rustKing' ? 'boss-walk' : `${asset}-walk`;
        if (this.anims.exists(animKey)) sprite.play(animKey);
        if (e.kind === 'summoner') sprite.setTint(0xc99aff);
        const bar = this.add.graphics();
        c.add([ring, sprite, bar]);
        this.enemyC.add(c);
        v = { c, sprite, bar, ring, flashUntil: 0, kind: e.kind };
        this.enemyViews.set(e.id, v);
      }
      const tx = this.px(e.x, e.y), ty = this.py(e.x, e.y);
      v.c.x += (tx - v.c.x) * lerpK;
      v.c.y += (ty - v.c.y) * lerpK;
      const baseSize = ENEMIES[e.kind].size * (this.cell / 64) * 1.3 * (e.elite ? 1.45 : 1); // 2026-12-24 敌人放大提亮
      const bob = e.flying ? Math.sin(time / 160 + e.id * 2) * this.cell * 0.07 - this.cell * 0.22 : 0;
      v.sprite.setDisplaySize(baseSize, baseSize).setY(this.cell * 0.34 + bob);
      // 朝向：与上一位置差分
      const dx = tx - v.c.x;
      if (Math.abs(dx) > 0.6) v.sprite.setFlipX(dx < 0);
      // 受击闪 / 减速染色 / 眩晕
      if (performance.now() < v.flashUntil) v.sprite.setTintFill(0xffffff);
      else if (e.stunLeft > 0) v.sprite.setTint(0xffe27a);
      else if (e.slowPct > 0) v.sprite.setTint(0x9fd8ff);
      else if (e.kind === 'summoner') v.sprite.setTint(0xc99aff);
      else v.sprite.clearTint();
      // 底影 + 红色敌意圈（与路径/装饰拉开，竖屏小格也可读）；精英金圈 + 护盾圈叠加
      v.ring.clear();
      v.ring.fillStyle(0x000000, 0.45)
        .fillEllipse(0, this.cell * 0.34, this.cell * 0.9, this.cell * 0.34);
      v.ring.fillStyle(0xff5a47, 0.14)
        .fillEllipse(0, this.cell * 0.34, this.cell * 0.96, this.cell * 0.4);
      v.ring.lineStyle(Math.max(2.5, this.cell * 0.07), 0xff6a55, 0.95)
        .strokeEllipse(0, this.cell * 0.34, this.cell * 0.94, this.cell * 0.38);
      if (e.elite) {
        v.ring.lineStyle(3, 0xffd75d, 0.9).strokeCircle(0, 0, this.cell * 0.52);
      }
      if (e.shield > 0) {
        v.ring.lineStyle(2, 0x7ac7ff, 0.75).strokeCircle(0, -this.cell * 0.1, this.cell * 0.48);
      }
      // 血条
      v.bar.clear();
      if (e.hp < e.hpMax || e.shield > 0) {
        const wBar = Math.max(26, baseSize * 0.72);
        const yBar = -this.cell * 0.62 - (e.kind === 'rustKing' || e.kind === 'juggernaut' ? this.cell * 0.5 : 0);
        v.bar.fillStyle(0x14100c, 0.75).fillRoundedRect(-wBar / 2, yBar, wBar, 6, 3);
        const frac = Math.max(0, e.hp / e.hpMax);
        v.bar.fillStyle(frac > 0.45 ? 0x7dffb2 : frac > 0.2 ? 0xffd75d : 0xff5a47, 1)
          .fillRoundedRect(-wBar / 2 + 1, yBar + 1, (wBar - 2) * frac, 4, 2);
        if (e.shield > 0) {
          v.bar.fillStyle(0x7ac7ff, 0.9).fillRoundedRect(-wBar / 2 + 1, yBar - 5, (wBar - 2) * Math.min(1, e.shield / (e.hpMax * 0.5)), 3, 1);
        }
      }
      v.c.setDepth(10 + (this.portrait ? e.x : e.y));
    }
    for (const [id, v] of [...this.enemyViews]) {
      if (!seenE.has(id)) { v.c.destroy(); this.enemyViews.delete(id); }
    }
    // 弹道
    const seenP = new Set<number>();
    for (const p of state.projectiles) {
      seenP.add(p.id);
      let img = this.projViews.get(p.id);
      const kind = p.kind ?? state.towers.find((t) => t.id === p.fromTowerId)?.kind ?? 'rivet';
      if (!img) {
        const projAsset = PROJ_ASSET[kind] ?? 'fx-shell';
        img = this.add.image(this.px(p.x, p.y), this.py(p.x, p.y),
          this.textures.exists(projAsset) ? projAsset : 'particle-dot');
        this.projC.add(img);
        this.projViews.set(p.id, img);
        // 弹道出现 = 塔开火（真 sim 无 towerFired 时的推断）
        const tv = this.towerViews.get(p.fromTowerId);
        if (tv && performance.now() > tv.attackUntil) {
          tv.attackUntil = performance.now() + 150;
          tv.sprite.setFrame(1);
        }
      }
      const px = this.px(p.x, p.y), py = this.py(p.x, p.y);
      const angle = Math.atan2(py - img.y, px - img.x);
      if (Math.abs(px - img.x) + Math.abs(py - img.y) > 1) img.setRotation(angle);
      img.setPosition(px, py);
      const size = (kind === 'mortar' ? 36 : kind === 'sniper' ? 48 : kind === 'cryo' ? 32 : 28) * (this.cell / 64);
      const arcScale = kind === 'mortar' ? 1 + Math.sin(Math.min(1, Math.hypot(p.targetX - p.x, p.targetY - p.y) / 4) * Math.PI) * 0.5 : 1;
      img.setDisplaySize(size * arcScale, size * arcScale);
      // 过载/共鸣期间弹道拖尾
      if (((state.overloadLeft ?? 0) > 0 || (state.resonanceLeft ?? 0) > 0) && Math.random() < 0.75) {
        this.burst((state.overloadLeft ?? 0) > 0 ? 'amber' : 'star', px, py, 1);
      }
    }
    for (const [id, img] of [...this.projViews]) {
      if (!seenP.has(id)) { img.destroy(); this.projViews.delete(id); }
    }
    // 幽灵推荐位随建塔消失
    if (state.towers.length >= 2 && this.ghostRings.length) {
      this.gateStateKey = '';
      this.drawStatic(true);
    }
    void TOWERS; void isGateCell;
  }
}
