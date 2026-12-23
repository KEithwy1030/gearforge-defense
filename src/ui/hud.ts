// DOM HUD 层：顶栏/开波/捷径门/技能/建造菜单/塔面板/事件卡/复活/图鉴/结算。
// 只读 sim 快照渲染，操作一律 dispatch PlayerAction（经场景层）。
import { t } from '../i18n';
import {
  ACHIEVEMENTS, ENEMIES, EVENT_CARDS, L, RELICS, RUN_UNLOCKS, STORY_ACTS, TOWERS,
  eventCard, isBuildable, isGateCell, towerDisplay,
  type EnemyKind, type PlayerAction, type SimEvent, type SimState, type TowerKind,
} from '../view/contract';
import { v } from '../view/strings';
import type { AudioEngine } from './audio';
import { MAPS, globalOverchargeCost, isHeatCell, overchargeCost, pathCells } from '../sim';

export interface HudDeps {
  dispatch(action: PlayerAction): SimEvent[];
  getState(): SimState | null;
  showRange(col: number, row: number, range: number | null): void;
  showSelection(col: number | null, row?: number): void;
  setAimMode(on: boolean): void;
  audio: AudioEngine;
  toast(msg: string): void;
  completedRuns(): number;
  unlockedTowers(): TowerKind[];
  arcUnlocked(): boolean;
  onAirdrop(): void;
  onReviveAccept(): void;
  onReviveDecline(): void;
  onPause(): void;
  onSheetChange(open: boolean): void;
  onSpeedCycle(): number;
  getMapId(): 'sCurve' | 'twinFoundry' | 'ringworks';
  codexData(): {
    unlocks: string[]; achievements: string[]; cores: number; runs: number;
    equippedRelic: string | null; onEquipRelic(id: string | null): void;
  };
}

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export class Hud {
  private selectedCell: [number, number] | null = null;
  private selectedTowerId: number | null = null;
  private aimArmed = false;
  private airdropsLeft = 2;
  private secondTowerHintShown = false;
  private storyShownFor = new Set<number>();
  private storyTimer = 0;
  private bannerTimer = 0;
  private hintStage = 0;
  private codexTab = 'towers';
  private lastGold = -1;
  private overflowHintWave = -1;
  private sheetKey = ''; // 防金币变化时面板重建吞点击（第四轮）

  constructor(private deps: HudDeps) {
    $('build-close').addEventListener('click', () => this.closeSheets());
    $('tower-close').addEventListener('click', () => this.closeSheets());
    $('next-wave-btn').addEventListener('click', () => {
      this.deps.audio.unlock();
      this.deps.dispatch({ type: 'callWaveEarly' });
    });
    $('gate-a-btn').addEventListener('click', () => this.toggleGate('A'));
    $('gate-b-btn').addEventListener('click', () => this.toggleGate('B'));
    $('skill-overload-btn').addEventListener('click', () => {
      this.deps.audio.unlock();
      this.deps.dispatch({ type: 'useOverload' });
    });
    $('global-oc-btn').addEventListener('click', () => {
      this.deps.audio.unlock();
      this.deps.dispatch({ type: 'overchargeAll' });
    });
    $('skill-arc-btn').addEventListener('click', () => {
      this.deps.audio.unlock();
      if (!this.deps.arcUnlocked()) { this.deps.toast(v('lockedSkill')); return; }
      const s = this.deps.getState();
      if (!s || s.skillCooldowns.arcStrike > 0 || s.phase !== 'combat') {
        this.deps.dispatch({ type: 'useArcStrike', x: 6, y: 4 }); // 触发拒绝提示
        return;
      }
      this.aimArmed = !this.aimArmed;
      this.deps.setAimMode(this.aimArmed);
      $('skill-arc-btn').classList.toggle('aiming', this.aimArmed);
      if (this.aimArmed) this.deps.toast(v('arcStrikeAim'));
    });
    $('airdrop-btn').addEventListener('click', () => {
      if (this.airdropsLeft <= 0) { this.deps.toast(v('airdropUsed')); return; }
      this.deps.onAirdrop();
    });
    $('pause-btn').addEventListener('click', () => this.deps.onPause());
    $('speed-btn').addEventListener('click', () => {
      const n = this.deps.onSpeedCycle();
      $('speed-btn').textContent = v('speedBtn', { n });
      this.deps.audio.playSfx('ui');
    });
    $('story-banner').addEventListener('click', () => this.hideStory());
    $('revive-btn').addEventListener('click', () => this.deps.onReviveAccept());
    $('revive-decline-btn').addEventListener('click', () => this.deps.onReviveDecline());
    $('codex-close-btn').addEventListener('click', () => {
      $('codex-overlay').classList.remove('on');
      this.deps.audio.playSfx('ui');
    });
  }

  resetRun(): void {
    this.airdropsLeft = 2;
    this.secondTowerHintShown = false;
    this.storyShownFor.clear();
    this.hintStage = 0;
    this.aimArmed = false;
    this.closeSheets();
    $('airdrop-btn').style.opacity = '1';
    this.showHint(v('tapPadHint'));
    this.maybeShowStory(1);
  }

  markAirdropUsed(): void {
    this.airdropsLeft = Math.max(0, this.airdropsLeft - 1);
    $('airdrop-btn').style.opacity = this.airdropsLeft > 0 ? '1' : '0.4';
    ($('airdrop-btn') as HTMLButtonElement).disabled = this.airdropsLeft <= 0;
  }

  goldScreenPos(): { x: number; y: number } {
    const r = $('hud-gold-wrap').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  coinArrive(): void {
    const el = $('hud-gold-wrap');
    el.classList.remove('pulse');
    void el.offsetWidth;
    el.classList.add('pulse');
  }

  private toggleGate(gate: 'A' | 'B'): void {
    this.deps.audio.unlock();
    const s = this.deps.getState();
    const wasOpen = s?.gates[gate];
    const events = this.deps.dispatch({ type: 'toggleGate', gate });
    if (events.some((e) => e.type === 'gateToggled')) {
      this.deps.toast(wasOpen ? v('gateClosedMsg') : v('gateOpened'));
    }
  }

  // ---------- 选格 / 菜单 ----------
  onCell(col: number, row: number): void {
    const s = this.deps.getState();
    if (!s) return;
    this.deps.audio.playSfx('ui');
    const mapId = this.deps.getMapId();
    const gateDef = (['A', 'B'] as const).find((g) =>
      MAPS[mapId].gates[g]?.corridor.some((c) => c.x === col && c.y === row));
    if (gateDef) { this.toggleGate(gateDef); return; }
    void isGateCell;
    const tower = s.towers.find((tw) => tw.col === col && tw.row === row);
    if (tower) {
      this.selectedTowerId = tower.id;
      this.selectedCell = [col, row];
      this.deps.showSelection(col, row);
      const range = towerDisplay(tower.kind).range[Math.min(3, tower.level - 1)];
      this.deps.showRange(col, row, range > 0 ? range : null);
      this.renderTowerSheet();
      $('build-sheet').classList.remove('on');
      $('tower-sheet').classList.add('on');
      this.deps.onSheetChange(true);
      $('hud').classList.add('sheet-open');
      return;
    }
    const buildable = col >= 0 && col < 14 && row >= 0 && row < 9
      && !pathCells(mapId).has(`${col},${row}`)
      && !(s.obstacles ?? []).some((o) => o.col === col && o.row === row);
    void isBuildable;
    if (buildable) {
      this.selectedCell = [col, row];
      this.selectedTowerId = null;
      this.deps.showSelection(col, row);
      this.renderBuildSheet();
      this.hideHint();
      this.deps.showRange(col, row, TOWERS[0].range[0]);
      $('tower-sheet').classList.remove('on');
      $('build-sheet').classList.add('on');
      this.deps.onSheetChange(true);
      $('hud').classList.add('sheet-open');
      return;
    }
    this.closeSheets();
  }

  closeSheets(): void {
    this.sheetKey = '';
    $('build-sheet').classList.remove('on');
    $('tower-sheet').classList.remove('on');
    this.deps.onSheetChange(false);
    $('hud').classList.remove('sheet-open');
    this.selectedCell = null;
    this.selectedTowerId = null;
    this.deps.showSelection(null);
    this.deps.showRange(0, 0, null);
  }

  private renderBuildSheet(): void {
    const s = this.deps.getState();
    if (!s || !this.selectedCell) return;
    const key = `b${this.selectedCell[0]},${this.selectedCell[1]}|${s.towers.length}|${TOWERS.map((t) => (s.gold >= t.costs[0] ? 1 : 0)).join('')}`;
    if (key === this.sheetKey && $('build-sheet').classList.contains('on')) return;
    this.sheetKey = key;
    const [col, row] = this.selectedCell;
    $('build-title').textContent = v('buildHere') + (isHeatCell(col, row) ? ` · 🔥 ${v('heatZone')}` : '');
    const unlocked = this.deps.unlockedTowers();
    const runs = this.deps.completedRuns();
    const wrap = $('build-cards');
    wrap.innerHTML = '';
    // 首建引导：0 塔推荐迫击炮（溅射清群），已有迫击炮未有铆钉推荐铆钉（防空补位）
    const recommended: TowerKind | null = s.towers.length === 0 ? 'mortar'
      : s.towers.length === 1 && s.towers[0].kind === 'mortar' ? 'rivet' : null;
    for (const td of TOWERS) {
      const isUnlocked = unlocked.includes(td.kind);
      const cost = td.costs[0];
      const cant = s.gold < cost;
      const card = document.createElement('button');
      card.className = `build-card${cant ? ' cant' : ''}${isUnlocked ? '' : ' locked-card'}${td.kind === recommended ? ' recommended' : ''}`;
      card.dataset.kind = td.kind;
      if (!isUnlocked) card.disabled = true; // 锁定态不可点
      card.innerHTML = `
        <img src="assets/${td.asset}.png" alt="" style="object-position:left;object-fit:none;width:52px;height:52px" />
        ${td.kind === recommended ? `<div class="rec-tag">${esc(v('recommendedTag'))}</div>` : ''}
        <div class="nm">${esc(L(td.name))}</div>
        <div class="cost">${isUnlocked ? `🪙 ${cost}` : '🔒'}</div>
        <div class="ds">${esc(isUnlocked ? L(td.desc) : v('lockedAfterRuns', { n: td.unlockRun }))}</div>`;
      // 塔图是 2 帧条：用背景定位裁第一帧更准
      const img = card.querySelector('img') as HTMLImageElement;
      img.style.display = 'none';
      const thumb = document.createElement('div');
      thumb.style.cssText = `width:52px;height:52px;margin:0 auto;background:url(assets/${td.asset}.png) left center/auto 52px no-repeat;${td.kind === 'furnace' ? 'filter:sepia(.6) saturate(2) hue-rotate(-15deg)' : ''}`;
      card.prepend(thumb);
      void runs;
      const showRange = () => this.deps.showRange(col, row, td.range[0] > 0 ? td.range[0] : null);
      card.addEventListener('pointerenter', showRange);
      card.addEventListener('click', () => {
        this.deps.audio.unlock();
        if (!isUnlocked) { this.deps.toast(v('lockedAfterRuns', { n: td.unlockRun })); return; }
        showRange();
        const events = this.deps.dispatch({ type: 'build', kind: td.kind, col, row });
        if (events.some((e) => e.type === 'towerBuilt')) {
          this.closeSheets();
          if (this.hintStage === 0) { this.hintStage = 1; this.hideHint(); }
        }
      });
      wrap.appendChild(card);
    }
  }

  private renderTowerSheet(): void {
    const s = this.deps.getState();
    if (!s || this.selectedTowerId === null) return;
    const tower = s.towers.find((tw) => tw.id === this.selectedTowerId);
    if (!tower) { this.closeSheets(); return; }
    const td0 = towerDisplay(tower.kind);
    const afford = td0.costs.map((c) => (s.gold >= c ? 1 : 0)).join('');
    const key = `t${tower.id}|${tower.level}|${tower.spec}|${tower.targetMode}|${tower.overcharge ?? 0}|${afford}|${s.stats.specsChosen ?? 0}`;
    if (key === this.sheetKey && $('tower-sheet').classList.contains('on')) return;
    this.sheetKey = key;
    const td = towerDisplay(tower.kind);
    const specName = tower.level === 4 ? ` · ${L(tower.spec === 'A' ? td.specA : td.specB)}` : '';
    $('tower-title').textContent = `${L(td.name)} ${v('level', { n: tower.level })}${specName}`;
    const range = td.range[Math.min(3, tower.level - 1)];
    $('tower-info').textContent =
      `${L(td.desc)}${range > 0 ? ` ${v('range', { n: range })}` : ''}` +
      (tower.level === 3 ? ` ${v('specLockedNote')}` : '') +
      (tower.level === 3 && (s.stats.specsChosen ?? 0) === 0 ? ` ⚡ ${v('specResonanceNote')}` : '');
    const wrap = $('tower-actions');
    wrap.innerHTML = '';
    const mkBtn = (html: string, cls: string, fn: () => void, disabled = false) => {
      const b = document.createElement('button');
      b.className = `act-btn ${cls}`;
      b.innerHTML = html;
      b.disabled = disabled;
      b.addEventListener('click', () => { this.deps.audio.unlock(); fn(); });
      wrap.appendChild(b);
      return b;
    };
    if (tower.level < 3) {
      const cost = td.costs[tower.level];
      mkBtn(`${v('upgradeTo', { n: cost })}<small>${v('level', { n: tower.level + 1 })}</small>`, '',
        () => {
          const ev = this.deps.dispatch({ type: 'upgrade', towerId: tower.id });
          if (ev.some((e) => e.type === 'towerUpgraded')) this.renderTowerSheet();
        }, s.gold < cost);
    } else if (tower.level === 3) {
      for (const spec of ['A', 'B'] as const) {
        const full = td.costs[spec === 'A' ? 3 : 4];
        const cost = (s.stats.specsChosen ?? 0) === 0 ? Math.ceil(full / 2) : full;
        mkBtn(`${esc(L(spec === 'A' ? td.specA : td.specB))} · ${cost}g<small>${esc(L(spec === 'A' ? td.specADesc : td.specBDesc))}</small>`, '',
          () => {
            const ev = this.deps.dispatch({ type: 'chooseSpec', towerId: tower.id, spec });
            if (ev.some((e) => e.type === 'specChosen')) this.renderTowerSheet();
          }, s.gold < cost);
      }
    } else {
      mkBtn(v('maxLevel'), 'ghost', () => undefined, true);
    }
    if (tower.kind !== 'furnace' && tower.kind !== 'beacon') {
      const modes = ['first', 'strong', 'weak'] as const;
      const label = tower.targetMode === 'first' ? v('targetFirst')
        : tower.targetMode === 'strong' ? v('targetStrong') : v('targetWeak');
      mkBtn(label, 'ghost', () => {
        const next = modes[(modes.indexOf(tower.targetMode) + 1) % 3];
        this.deps.dispatch({ type: 'setTargetMode', towerId: tower.id, mode: next });
        this.renderTowerSheet();
      });
    }
    const ocStacks = tower.overcharge ?? 0;
    const ocCost = overchargeCost(ocStacks);
    mkBtn(`${v('overchargeBtn', { n: ocCost })}<small>${v('overchargeDesc', { n: ocStacks * 20 })}</small>`,
      'ghost', () => {
        const ev = this.deps.dispatch({ type: 'overcharge', towerId: tower.id });
        if (ev.some((e) => e.type === 'towerOvercharged')) this.renderTowerSheet();
      }, s.gold < ocCost);
    const refund = Math.floor(tower.invested * (tower.kind === 'furnace' ? 0.5 : 0.7));
    mkBtn(v('sellFor', { n: refund }), 'danger', () => {
      const ev = this.deps.dispatch({ type: 'sell', towerId: tower.id });
      if (ev.some((e) => e.type === 'towerSold')) this.closeSheets();
    });
  }

  // ---------- 状态渲染 ----------
  renderState(s: SimState): void {
    if (s.gold !== this.lastGold) {
      this.lastGold = s.gold;
      $('hud-gold').textContent = `${Math.floor(s.gold)}`;
      if ($('build-sheet').classList.contains('on')) this.renderBuildSheet();
      if ($('tower-sheet').classList.contains('on')) this.renderTowerSheet();
    }
    if (s.gold >= 500 && this.overflowHintWave !== s.wave
      && (s.phase === 'prep' || s.phase === 'combat')) {
      this.overflowHintWave = s.wave;
      this.showHint(v('goldOverflowHint'), 3600);
    }
    $('hud-lives').textContent = `${s.coreHp}`;
    $('hud-wave').textContent = t('wave', { n: s.wave });
    $('hud-enemies').textContent = s.phase === 'combat'
      ? (window.innerWidth < 560 ? `\u{1F47E}${s.enemiesRemaining ?? s.enemies.length}`
        : v('enemiesLeft', { n: s.enemiesRemaining ?? s.enemies.length })) : '';
    // 开波按钮
    const btn = $('next-wave-btn') as HTMLButtonElement;
    if (s.phase === 'prep') {
      btn.classList.remove('hidden');
      const unlimited = s.prepUnlimited === true || s.prepSecondsLeft > 900;
      const bonus = !unlimited ? Math.min(30, Math.floor(s.prepSecondsLeft) * 2) : 0;
      const secs = unlimited ? '' : ` (${Math.ceil(s.prepSecondsLeft)}s)`;
      btn.innerHTML = `${esc(v('callWave', { n: s.wave }))}${secs}` +
        (bonus > 0 ? `<small>${esc(v('callEarlyBonus', { n: bonus }))}</small>` : '<small></small>');
    } else {
      btn.classList.add('hidden');
    }
    // 捷径门（无门地图隐藏按钮）
    $('gate-btns').style.display = MAPS[this.deps.getMapId()].gates.A ? 'flex' : 'none';
    for (const g of ['A', 'B'] as const) {
      const el = $(g === 'A' ? 'gate-a-btn' : 'gate-b-btn');
      const open = s.gates[g];
      el.classList.toggle('open', open);
      const cd = s.gates.cooldownLeft > 0 ? ` ${Math.ceil(s.gates.cooldownLeft)}s` : '';
      el.innerHTML = `${g} ${open ? '🟢' : '🔒'}${cd}<small>${open ? v('gateOpen') : `${g === 'A' ? 100 : 160}g`} · +${g === 'A' ? 30 : 15}%</small>`;
      el.classList.toggle('urge', !open && s.wave >= 3 && s.towers.length >= 2
        && !(s.gatesDisabled?.[g]));
    }
    // 技能
    this.renderSkill('skill-overload-btn', s.skillCooldowns.overload, (s.overloadLeft ?? 0) > 0);
    const arcBtn = $('skill-arc-btn') as HTMLButtonElement;
    arcBtn.classList.toggle('locked', !this.deps.arcUnlocked());
    arcBtn.disabled = !this.deps.arcUnlocked(); // 锁定态不可点
    this.renderSkill('skill-arc-btn', s.skillCooldowns.arcStrike, false);
    this.airdropsLeft = s.airdropsLeft ?? this.airdropsLeft;
    $('airdrop-btn').textContent = v('airdropBtn', { n: this.airdropsLeft });
    ($('airdrop-btn') as HTMLButtonElement).disabled = this.airdropsLeft <= 0;
    $('airdrop-btn').title = v('airdropTitle');
    $('skill-overload-name').textContent = v('overload');
    $('skill-arc-name').textContent = v('arcShort');
    const ocStacks = s.globalOvercharge ?? 0;
    const ocCost = globalOverchargeCost(ocStacks);
    $('global-oc-name').textContent = v('globalOcName');
    $('global-oc-cost').textContent = `${ocCost}g`;
    $('global-oc-stacks').textContent = `Lv${ocStacks}`;
    const ocBtn = $('global-oc-btn');
    ocBtn.classList.toggle('cant', s.gold < ocCost);
    ocBtn.classList.toggle('urge', s.gold >= 500 && s.gold >= ocCost
      && (s.phase === 'prep' || s.phase === 'combat'));
    // 共鸣持续指示（布防期选专精也不错过）
    const chip = $('resonance-chip');
    if ((s.resonanceLeft ?? 0) > 0) {
      chip.classList.add('on');
      chip.textContent = v('resonanceChip', { n: Math.ceil(s.resonanceLeft ?? 0) });
    } else chip.classList.remove('on');
    // 新人引导：1 座塔且金币够建第二座时提示位置
    if (!this.secondTowerHintShown && s.towers.length === 1 && s.gold >= 50
      && (s.phase === 'prep' || s.phase === 'combat')) {
      this.secondTowerHintShown = true;
      this.showHint(v('secondTowerHint'), 6000);
    }
    // Boss 血条
    const boss = s.enemies.find((e) => e.kind === 'juggernaut' || e.kind === 'rustKing');
    const bar = $('boss-bar');
    if (boss) {
      bar.classList.add('on');
      $('boss-name').textContent = `${L(ENEMIES[boss.kind].name)}${boss.kind === 'rustKing' ? '' : ''}`;
      ($('boss-fill') as HTMLElement).style.width = `${Math.max(0, (boss.hp / boss.hpMax) * 100)}%`;
    } else bar.classList.remove('on');
    // 事件/复活弹窗与 phase 对齐（自愈：phase 变了弹窗跟随）
    if (s.phase === 'eventChoice' && s.pendingEventChoice
      && !$('event-overlay').classList.contains('on')) {
      this.showEventChoice(s.pendingEventChoice);
    }
    if (s.phase !== 'eventChoice') $('event-overlay').classList.remove('on');
    if (s.phase === 'reviveOffer') this.showRevive();
    else $('revive-overlay').classList.remove('on');
  }

  private renderSkill(id: string, cd: number, active: boolean): void {
    const el = $(id);
    const cdEl = el.querySelector('.cd') as HTMLElement;
    if (active) {
      el.classList.add('cooling', 'ready');
      cdEl.textContent = '⚡';
    } else if (cd > 0) {
      el.classList.add('cooling');
      el.classList.remove('ready');
      cdEl.textContent = `${Math.ceil(cd)}`;
    } else {
      el.classList.remove('cooling');
      el.classList.add('ready');
    }
  }

  // ---------- 事件 -> UI ----------
  handleEvents(events: SimEvent[], s: SimState): void {
    for (const ev of events) {
      switch (ev.type) {
        case 'waveStarted': {
          this.closeSheets();
          this.banner(ev.wave === 10 ? v('comebackWave') : v('waveIncoming', { n: ev.wave }));
          if (ev.interestPaid > 0) this.deps.toast(v('interestPaid', { n: ev.interestPaid }));
          if (ev.wave === 3 && !s.towers.some((tw) => tw.kind === 'cryo')) this.showHint(v('cryoHint'), 5000);
          break;
        }
        case 'waveCleared': {
          this.banner(v('waveCleared', { n: ev.wave, g: ev.clearBonus + ev.furnacePaid }));
          if (ev.furnacePaid > 0) this.deps.toast(v('furnacePaid', { n: ev.furnacePaid }));
          if (ev.wave === 1 && this.hintStage <= 1) { this.hintStage = 2; this.showHint(v('firstKillHint'), 5000); }
          if (ev.wave === 2 && !s.gates.A && MAPS[this.deps.getMapId()].gates.A) {
            this.showHint(v('gateHint'), 7000);
          }
          this.maybeShowStory(ev.wave + 1);
          break;
        }
        case 'enemyLeaked': {
          const vig = $('leak-vignette');
          vig.classList.add('on');
          window.setTimeout(() => vig.classList.remove('on'), 300);
          this.deps.toast(v('leakMsg', { n: ev.coreDamage }));
          break;
        }
        case 'enemySpawned':
          if (ev.elite) this.deps.toast(v('eliteIncoming'));
          break;
        case 'bossPhase':
          this.banner(ev.phase === 2 ? v('bossPhase2') : v('bossPhase3'));
          break;
        case 'skillUsed':
          if (ev.skill === 'overload') this.banner(v('overloadActive'));
          if (ev.skill === 'arcStrike') {
            this.aimArmed = false;
            $('skill-arc-btn').classList.remove('aiming');
          }
          break;
        case 'resonance': this.banner(v('resonanceActive')); break;
        case 'globalOvercharged': this.deps.toast(v('globalOcBought', { n: ev.stacks })); break;
        case 'eventOffered': this.showEventChoice(ev.options); break;
        case 'reviveOffered': this.showRevive(); break;
        case 'revived': this.deps.toast(v('revivedMsg')); break;
        case 'airdropGranted': this.deps.toast(v('airdropGot')); this.markAirdropUsed(); break;
        case 'gateToggled':
          if (ev.cause === 'collapse') this.deps.toast(v('gateSealedMsg'));
          break;
        case 'actionRejected': {
          const msg = ev.reason === 'gold' ? v('notEnoughGold')
            : ev.reason === 'locked' ? v('lockedSkill')
            : ev.reason === 'cooldown' && ev.action === 'toggleGate' ? v('gateCooldown')
            : ev.reason === 'sealed' ? v('gateSealed')
            : ev.reason === 'cap' ? v('furnaceCap')
            : ev.reason === 'used' ? v('airdropUsed')
            : v('rejected');
          this.deps.toast(msg);
          break;
        }
        default: break;
      }
    }
    this.renderState(s);
  }

  banner(text: string): void {
    const el = $('wave-banner');
    el.textContent = text;
    el.classList.add('on');
    window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => el.classList.remove('on'), 1900);
  }

  showHint(text: string, ms = 0): void {
    const el = $('hint-bar');
    el.textContent = text;
    el.classList.add('on');
    if (ms > 0) window.setTimeout(() => this.hideHint(), ms);
  }
  hideHint(): void { $('hint-bar').classList.remove('on'); }

  private maybeShowStory(wave: number): void {
    const act = STORY_ACTS.find((a) => a.wave === wave);
    if (!act || this.storyShownFor.has(wave)) return;
    this.storyShownFor.add(wave);
    $('story-title').textContent = L(act.title);
    $('story-body').textContent = L(act.body);
    $('story-banner').classList.add('on');
    window.clearTimeout(this.storyTimer);
    this.storyTimer = window.setTimeout(() => this.hideStory(), 4200); // 2026-12-24 短时消失不挡路径
  }
  private hideStory(): void { $('story-banner').classList.remove('on'); }

  private showEventChoice(options: [string, string]): void {
    $('event-title').textContent = v('eventTitle');
    const wrap = $('event-cards');
    wrap.innerHTML = '';
    for (const id of options) {
      const card = eventCard(id);
      const b = document.createElement('button');
      b.className = 'event-card';
      b.innerHTML = `<h3>${esc(L(card.name))}</h3>
        <div class="gain">▲ ${esc(L(card.gain))}</div>
        <div class="cost">▼ ${esc(L(card.cost))}</div>`;
      b.addEventListener('click', () => {
        this.deps.audio.unlock();
        this.deps.audio.playSfx('upgrade');
        $('event-overlay').classList.remove('on');
        this.deps.dispatch({ type: 'chooseEvent', eventId: id });
      });
      wrap.appendChild(b);
    }
    $('event-overlay').classList.add('on');
  }

  private showRevive(): void {
    $('revive-title').textContent = v('reviveTitle');
    $('revive-body').textContent = v('reviveBody');
    $('revive-btn').textContent = v('reviveBtn');
    $('revive-decline-btn').textContent = v('declineBtn');
    $('revive-overlay').classList.add('on');
  }
  hideRevive(): void { $('revive-overlay').classList.remove('on'); }

  // ---------- 图鉴 / 解锁 ----------
  openCodex(): void {
    $('codex-title').textContent = v('codex');
    this.renderCodex();
    $('codex-overlay').classList.add('on');
  }

  private renderCodex(): void {
    const data = this.deps.codexData();
    $('codex-cores').textContent = `⚙ ${v('cores')}: ${data.cores} · ${data.runs} ${v('statTime') === 'Run time' ? 'runs' : '局'}`;
    const tabs: [string, string][] = [
      ['towers', v('towersTab')], ['enemies', v('enemiesTab')], ['unlocks', v('unlocksTab')],
      ['relics', v('relicsTab')], ['feats', v('achievementsTab')],
    ];
    const tabWrap = $('codex-tabs');
    tabWrap.innerHTML = '';
    for (const [id, label] of tabs) {
      const b = document.createElement('button');
      b.className = `codex-tab${this.codexTab === id ? ' sel' : ''}`;
      b.textContent = label;
      b.addEventListener('click', () => { this.codexTab = id; this.renderCodex(); });
      tabWrap.appendChild(b);
    }
    const body = $('codex-body');
    body.innerHTML = '';
    const row = (img: string | null, name: string, desc: string, tag: string, locked = false, onTag?: () => void) => {
      const div = document.createElement('div');
      div.className = `codex-row${locked ? ' locked-row' : ''}`;
      div.innerHTML = `${img ? `<div style="width:46px;height:46px;flex:0 0 46px;background:url(assets/${img}.png) left center/auto 46px no-repeat"></div>` : ''}
        <div><div class="nm">${esc(name)}</div><div class="ds">${esc(desc)}</div></div>`;
      if (tag) {
        if (onTag) {
          const b = document.createElement('button');
          b.className = 'tag'; b.textContent = tag;
          b.addEventListener('click', onTag);
          div.appendChild(b);
        } else {
          const sp = document.createElement('span');
          sp.className = 'tag'; sp.textContent = tag;
          div.appendChild(sp);
        }
      }
      body.appendChild(div);
    };
    if (this.codexTab === 'towers') {
      const unlocked = this.deps.unlockedTowers();
      for (const td of TOWERS) {
        const isU = unlocked.includes(td.kind);
        row(td.asset, L(td.name),
          `${L(td.desc)} ${v('range', { n: td.range[0] })} · ${L(td.specA)}/${L(td.specB)}`,
          isU ? `🪙${td.costs[0]}` : `🔒 ${v('lockedAfterRuns', { n: td.unlockRun })}`, !isU);
      }
    } else if (this.codexTab === 'enemies') {
      for (const [kind, ed] of Object.entries(ENEMIES)) {
        row(ed.asset, L(ed.name), L(ed.desc), '', false);
        void kind;
      }
    } else if (this.codexTab === 'unlocks') {
      const entries = Object.entries(RUN_UNLOCKS).sort((a, b) => Number(a[0]) - Number(b[0]));
      for (const [runs, u] of entries) {
        const done = data.runs >= Number(runs);
        row(null, L(u.label), v('lockedAfterRuns', { n: Number(runs) }), done ? '✅' : '🔒', !done);
      }
      row(null, v('hardMode'), v('modeLocked'), data.unlocks.includes('difficulty:hard') ? '✅' : '🔒', !data.unlocks.includes('difficulty:hard'));
      row(null, v('endlessMode'), v('modeLocked'), data.unlocks.includes('difficulty:endless') ? '✅' : '🔒', !data.unlocks.includes('difficulty:endless'));
      row(null, v('overdriveMode'), v('modeLocked'), data.unlocks.includes('difficulty:overdrive') ? '✅' : '🔒', !data.unlocks.includes('difficulty:overdrive'));
    } else if (this.codexTab === 'relics') {
      for (const r of RELICS) {
        const owned = data.unlocks.includes(`relic:${r.id}`);
        const equipped = data.equippedRelic === r.id;
        row(null, L(r.name), owned ? `${L(r.desc)} ${v('selectRelic')}` : v('lockedAfterRuns', { n: r.unlockRun }),
          owned ? (equipped ? `✅ ${v('equipped')}` : v('equipped')) : '🔒', !owned,
          owned ? () => { data.onEquipRelic(equipped ? null : r.id); this.renderCodex(); } : undefined);
      }
    } else {
      for (const a of ACHIEVEMENTS) {
        const done = data.achievements.includes(a.id);
        row(null, L(a.name), L(a.desc), done ? '🏆' : '🔒', !done);
      }
      void EVENT_CARDS;
    }
  }

  refreshTexts(): void {
    const s = this.deps.getState();
    if (s) this.renderState(s);
    if ($('build-sheet').classList.contains('on')) this.renderBuildSheet();
    if ($('tower-sheet').classList.contains('on')) this.renderTowerSheet();
    if ($('codex-overlay').classList.contains('on')) this.renderCodex();
  }

  leakedSummary(s: SimState): string {
    const parts = Object.entries(s.stats.leakedKinds)
      .filter(([, n]) => (n ?? 0) > 0)
      .map(([kind, n]) => `${L(ENEMIES[kind as EnemyKind].name)}×${n}`);
    return parts.join(' · ');
  }
}
