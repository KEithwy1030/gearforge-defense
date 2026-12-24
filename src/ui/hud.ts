// DOM HUD 层：顶栏/开波/捷径门/技能/建造菜单/塔面板/事件卡/复活/图鉴/结算。
// 只读 sim 快照渲染，操作一律 dispatch PlayerAction（经场景层）。
import { getLanguage, t } from '../i18n';
import {
  ACHIEVEMENTS, ENEMIES, EVENT_CARDS, L, RELICS, RUN_UNLOCKS, STORY_ACTS, TOWERS,
  eventCard, isBuildable, isGateCell, towerDisplay,
  type EnemyKind, type PlayerAction, type SimEvent, type SimState, type TowerKind,
} from '../view/contract';
import { v } from '../view/strings';
import type { AudioEngine } from './audio';
import {
  CORE_PLATING_CAP, DEFAULT_BALANCE, MAPS, OVERLOAD_BRANCH_COST, WAGER_COST, corePlatingCost,
  firstSpecCost, globalOverchargeCost, isHeatCell, overchargeCost, pathCells,
} from '../sim';

// 第五轮扩展字段/动作（view/contract 未含，经 cast 接入真 sim）
interface ExtState {
  firstRun?: boolean; resonancePending?: boolean; corePlating?: number;
  overloadBranch?: 'duration' | 'rapid' | null; wagerWave?: number;
}
type ExtAction =
  | { type: 'buyCorePlating' }
  | { type: 'chooseOverloadBranch'; branch: 'duration' | 'rapid' }
  | { type: 'placeWager' };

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
  private workshopOpen = false;
  private workshopBtn: HTMLButtonElement | null = null;
  // r10 一键快花 + 专精可达提示（右侧常驻栏，战斗/布防都在，不挡棋盘中心）
  private quickBtn: HTMLButtonElement | null = null;
  private specBtn: HTMLButtonElement | null = null;
  private quickKey = '';
  private specKey = '';
  private specTarget: { id: number; col: number; row: number } | null = null;
  private gatePaid = { A: false, B: false }; // 首次开门付费、重开免费（sim gatePaid 未进快照，事件跟踪）
  private nextSpecFree = false; // 黑市零件：下一座专精免费（sim mods 未进快照，事件跟踪）
  private sellRateOverride: number | null = null; // 黑市零件：卖塔返还 40%
  // 可发现性修复（2026-12-24 老k真人判定：设计存在但玩家不知道）
  private dockKey = '';
  private coachKind: 'upgrade' | 'skill' | 'spec' | null = null;
  private coachShown = new Set<string>(); // 本局已演过（买不起时不循环刷屏，买得起再演）
  private coachDone: Record<string, boolean> = (() => {
    try { return JSON.parse(localStorage.getItem('gearforge-defense:coach') || '{}'); }
    catch { return {}; }
  })();

  constructor(private deps: HudDeps) {
    // r7 视觉修正样式（不改 index.html）：横幅置顶、剧情条克制、工坊打开时召唤按钮让开标题、加载进度条
    const style = document.createElement('style');
    style.textContent = `
      #wave-banner{z-index:40;background:rgba(20,14,8,.55);border:1px solid rgba(255,215,93,.5);
        border-radius:999px;padding:6px 26px;top:21%}
      #story-banner{top:54px;width:min(430px,92vw);padding:5px 14px;background:rgba(26,20,14,.78)}
      #story-title{display:inline;font-size:14px;margin-right:8px}
      #story-body{display:inline;font-size:12px}
      #hint-bar{bottom:118px;font-size:13.5px;padding:6px 18px}
      /* r9：工坊面板悬浮在底部按钮排上方，与过载/工坊/召唤按钮零重叠、同屏一键可达 */
      #bottom-bar{z-index:18}
      #hud.workshop-open #build-sheet{bottom:98px;width:min(680px,calc(100vw - 20px));
        border-radius:18px;border-bottom:1px solid var(--panel-line)}
      #hud.workshop-open #next-wave-btn{transform:none}
      #hud.workshop-open #next-wave-btn:active{transform:translateY(3px)}
      #hud.workshop-open #hint-bar{bottom:auto;top:96px}
      #hud.workshop-open .build-card{padding:6px 8px}
      #hud.workshop-open .ws-icon{width:34px;height:34px}
      #hud.workshop-open .build-card .ds{min-height:0;font-size:11.5px}
      /* r9：金币>=500 过载+工坊双脉冲 */
      /* 脉冲只动光晕不动 transform：按钮位置恒定，真人/自动化点击都不漂移 */
      #workshop-btn.urge,#workshop-btn.ready,#global-oc-btn.urge{animation:spendPulse 1s ease-in-out infinite;border-color:var(--brass-hi)}
      @keyframes spendPulse{50%{box-shadow:0 0 26px rgba(255,215,93,1),inset 0 0 12px rgba(255,215,93,.55)}}
      /* r9：自动开波前 3 秒警告脉冲（开任意面板即暂停取消） */
      #next-wave-btn.warn{animation:warnPulse .55s ease-in-out infinite}
      @keyframes warnPulse{50%{box-shadow:0 4px 0 #6b4a12,0 0 32px rgba(255,90,71,1)}}
      /* r10 快花栏：技能排正上方右侧纵排，脉冲只动光晕不漂移；面板打开时让开 */
      #spend-rail{position:absolute;right:12px;bottom:100px;z-index:19;display:flex;
        flex-direction:column;gap:8px;align-items:flex-end;pointer-events:none}
      #hud.sheet-open #spend-rail{display:none}
      .spend-pill{pointer-events:auto;display:none;text-align:left;cursor:pointer;
        border-radius:16px;padding:9px 16px 8px;font-weight:900;line-height:1.2;
        color:#241a08;background:linear-gradient(180deg,#ffd75d,#d9a441);
        border:2px solid #ffe9b0;box-shadow:0 4px 0 #6b4a12,0 10px 24px rgba(0,0,0,.55);
        animation:spendPulse 1s ease-in-out infinite;max-width:min(340px,72vw)}
      .spend-pill.on{display:block}
      .spend-pill:active{transform:translateY(3px)}
      .spend-pill .sp-main{font-size:19px;display:block;white-space:nowrap}
      .spend-pill .sp-sub{font-size:12px;font-weight:800;display:block;white-space:nowrap;
        overflow:hidden;text-overflow:ellipsis}
      #spec-ready-btn{background:linear-gradient(180deg,#b8ffd2,#37d67a);border-color:#eafff2;
        box-shadow:0 4px 0 #14713c,0 10px 24px rgba(0,0,0,.55)}
      @media (max-width:560px){#spend-rail{right:6px;bottom:86px}
        .spend-pill{padding:7px 12px 6px}.spend-pill .sp-main{font-size:16px}}

      /* 可发现性：常驻三入口 dock（建塔/升级/技能）+ 红点 */
      #spend-dock{position:absolute;left:12px;bottom:100px;z-index:19;display:flex;flex-direction:column;gap:8px;pointer-events:none}
      #hud.sheet-open #spend-dock{display:none}
      .dock-btn{pointer-events:auto;position:relative;text-align:left;cursor:pointer;border-radius:16px;
        padding:8px 14px 7px 12px;font-weight:900;line-height:1.2;color:var(--ink);
        background:rgba(26,20,14,.92);border:2px solid var(--panel-line);
        box-shadow:0 4px 0 rgba(0,0,0,.45),0 10px 24px rgba(0,0,0,.5);max-width:min(300px,62vw)}
      .dock-btn .dk-main{font-size:17px;display:block;white-space:nowrap}
      .dock-btn .dk-sub{font-size:11.5px;font-weight:800;color:var(--ink-dim);display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .dock-btn.ready{border-color:var(--brass-hi);animation:spendPulse 1.1s ease-in-out infinite}
      .dock-btn.ready .dk-sub{color:var(--brass-hi)}
      .dock-btn .dot{position:absolute;top:-6px;right:-6px;width:16px;height:16px;border-radius:50%;
        background:#ff3b30;border:2px solid #fff;display:none;box-shadow:0 2px 8px rgba(0,0,0,.6)}
      .dock-btn.ready .dot{display:block}
      .skill-btn.has-dot::after{content:'';position:absolute;top:2px;right:2px;width:14px;height:14px;
        border-radius:50%;background:#ff3b30;border:2px solid #fff;z-index:3}
      #gold-canbuy{position:absolute;left:12px;top:58px;z-index:18;pointer-events:none;
        background:rgba(26,20,14,.88);border:1px solid var(--panel-line);border-radius:999px;
        padding:5px 13px;font-size:12.5px;font-weight:900;color:var(--brass-hi);white-space:nowrap;
        max-width:92vw;overflow:hidden;text-overflow:ellipsis}
      #codex-hud-btn{position:absolute;left:12px;top:94px;z-index:18;pointer-events:auto;cursor:pointer;
        background:rgba(26,20,14,.88);border:1px solid var(--panel-line);border-radius:999px;
        padding:6px 13px;font-size:12.5px;font-weight:900;color:var(--ink);white-space:nowrap}
      #codex-hud-btn b{color:var(--good)}
      #coach-card{position:absolute;left:50%;transform:translateX(-50%);bottom:176px;z-index:26;
        width:min(540px,94vw);background:linear-gradient(180deg,#3a2812,#241708);
        border:2px solid var(--brass-hi);border-radius:18px;padding:14px 18px 12px;text-align:center;
        box-shadow:0 0 34px rgba(255,215,93,.45),0 18px 44px rgba(0,0,0,.75);display:none;pointer-events:auto}
      #coach-card.on{display:block;animation:coachIn .3s ease-out}
      @keyframes coachIn{from{transform:translateX(-50%) translateY(16px) scale(.96);opacity:0}}
      #coach-title{font-family:var(--display);font-size:23px;color:var(--brass-hi);line-height:1.2}
      #coach-body{font-size:14px;font-weight:700;line-height:1.5;margin:6px 0 11px}
      #coach-go{font-size:17px;font-weight:900;color:#241a08;padding:10px 30px;border:none;border-radius:999px;
        background:linear-gradient(180deg,#b8ffd2,#37d67a);box-shadow:0 4px 0 #14713c;cursor:pointer;
        animation:spendPulse 1s ease-in-out infinite}
      #coach-skip{font-size:13px;font-weight:800;color:var(--ink-dim);background:none;border:none;
        margin-left:12px;cursor:pointer;padding:10px 6px}
      .act-btn.coach-pulse{animation:spendPulse .9s ease-in-out infinite;outline:2px solid #7dffb2}
      #build-note{font-size:12.5px;font-weight:800;color:var(--good);margin:-4px 0 9px}
      @media (max-width:560px){#spend-dock{left:6px;bottom:150px;gap:6px}
        .dock-btn{padding:6px 10px 5px;max-width:56vw}.dock-btn .dk-main{font-size:14px}
        .dock-btn .dk-sub{font-size:10px}
        #gold-canbuy{top:52px;left:6px;font-size:11px;padding:4px 9px}
        #codex-hud-btn{top:84px;left:6px;font-size:11px;padding:5px 9px}
        #coach-card{bottom:196px;padding:11px 13px 9px}#coach-title{font-size:19px}
        #coach-body{font-size:12.5px}#build-note{display:none!important}}
      #load-track{width:min(300px,70vw);height:8px;border-radius:999px;background:rgba(255,215,93,.18);
        border:1px solid rgba(217,164,65,.5);overflow:hidden;margin-top:-6px}
      #load-fill{height:100%;width:8%;background:linear-gradient(90deg,#d9a441,#ffd75d);transition:width .25s}
      #load-note{font-size:12.5px;font-weight:800;color:#ffd75d;text-shadow:0 2px 6px #000;margin-top:-8px}
      #start-btn{animation:startPulse 1.2s ease-in-out infinite}
      @keyframes startPulse{50%{box-shadow:0 4px 0 #6b4a12,0 0 26px rgba(255,215,93,.85)}}
      .ws-icon{width:44px;height:44px;margin:0 auto;background-size:contain;background-repeat:no-repeat;background-position:center}
      .coin-ic{display:inline-block;width:16px;height:16px;vertical-align:-3px;margin-right:3px;
        background:url(assets/icon-coin.png) center/contain no-repeat}
      .gf-ic{display:inline-block;width:17px;height:17px;vertical-align:-3px;margin:0 2px;
        background:center/contain no-repeat;flex:0 0 auto}
      .gf-ic-gear{background-image:url(assets/decor-gears.png)}
      .gf-ic-coin{background-image:url(assets/icon-coin.png)}
      .gf-ic-star{background-image:url(assets/particle-star.png)}
      .gf-ic-core{background-image:url(assets/core-heart.png);background-size:auto 17px;background-position:left center;width:17px}
      .gf-ic-open{border-radius:50%;background:radial-gradient(circle at 38% 35%,#d8ffe6,#37d67a 55%,#14713c);
        box-shadow:0 0 8px rgba(125,255,178,.9);width:13px;height:13px}
      .gf-ic-lock{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M7%2011V8a5%205%200%200%201%2010%200v3%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%272.4%27%2F%3E%3Crect%20x%3D%275%27%20y%3D%2711%27%20width%3D%2714%27%20height%3D%2710%27%20rx%3D%272%27%20fill%3D%27%23d9a441%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2716%27%20r%3D%272%27%20fill%3D%27%232a1a08%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-gift{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Crect%20x%3D%274%27%20y%3D%2710%27%20width%3D%2716%27%20height%3D%2710%27%20rx%3D%271.5%27%20fill%3D%27%23b8732f%27%2F%3E%3Crect%20x%3D%273%27%20y%3D%277%27%20width%3D%2718%27%20height%3D%274%27%20rx%3D%271.5%27%20fill%3D%27%23d9a441%27%2F%3E%3Crect%20x%3D%2711%27%20y%3D%277%27%20width%3D%272.4%27%20height%3D%2713%27%20fill%3D%27%23ffd75d%27%2F%3E%3Ccircle%20cx%3D%279%27%20cy%3D%275%27%20r%3D%272.4%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%272%27%2F%3E%3Ccircle%20cx%3D%2715%27%20cy%3D%275%27%20r%3D%272.4%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%272%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-heart{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M12%2021C6%2016.5%203%2013.2%203%209.6%203%206.6%205.2%204.5%207.8%204.5c1.7%200%203.3.9%204.2%202.3.9-1.4%202.5-2.3%204.2-2.3%202.6%200%204.8%202.1%204.8%205.1%200%203.6-3%206.9-9%2011.4z%27%20fill%3D%27%23ff5a47%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.4%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-bolt{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M13%202%204.5%2013.5H11L9.5%2022%2019%2010h-6.5z%27%20fill%3D%27%23ffd75d%27%20stroke%3D%27%238a5a10%27%20stroke-width%3D%271.2%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-fire{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M12%202c1%204-3%205.5-3%209a3.2%203.2%200%200%200%206.4%200c0-1.2-.5-2.2-1.2-3.2%202.5%201.3%204.3%203.8%204.3%206.7A6.5%206.5%200%200%201%2012%2021a6.5%206.5%200%200%201-6.5-6.5C5.5%208.5%2010.5%206%2012%202z%27%20fill%3D%27%23ff7a3c%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.2%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-check{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712%27%20r%3D%279.5%27%20fill%3D%27%232e7d4f%27%20stroke%3D%27%237dffb2%27%20stroke-width%3D%271.6%27%2F%3E%3Cpath%20d%3D%27m8%2012.5%202.6%202.6L16%209.5%27%20fill%3D%27none%27%20stroke%3D%27%23eafff2%27%20stroke-width%3D%272.6%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-trophy{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M7%204h10v5a5%205%200%200%201-10%200z%27%20fill%3D%27%23ffd75d%27%2F%3E%3Cpath%20d%3D%27M7%205H4a3%203%200%200%200%203.2%204M17%205h3a3%203%200%200%201-3.2%204%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%272%27%2F%3E%3Cpath%20d%3D%27M12%2014v3M8.5%2020h7M10%2017h4l.7%203H9.3z%27%20fill%3D%27%23d9a441%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-map{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M3%206.5%209%204l6%202.5L21%204v13.5L15%2020l-6-2.5L3%2020z%27%20fill%3D%27%23c9a86a%27%20stroke%3D%27%236b4a12%27%20stroke-width%3D%271.4%27%2F%3E%3Cpath%20d%3D%27M9%204v13.5M15%206.5V20%27%20stroke%3D%27%236b4a12%27%20stroke-width%3D%271.4%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-speaker{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M4%2010v4h3.5L13%2019V5L7.5%2010z%27%20fill%3D%27%23ffd75d%27%2F%3E%3Cpath%20d%3D%27M16%209.5a3.6%203.6%200%200%201%200%205M18.5%207a7%207%200%200%201%200%2010%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-mute{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M4%2010v4h3.5L13%2019V5L7.5%2010z%27%20fill%3D%27%23b8a888%27%2F%3E%3Cpath%20d%3D%27m16%209.5%205%205m0-5-5%205%27%20stroke%3D%27%23ff5a47%27%20stroke-width%3D%272.4%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-pause{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Crect%20x%3D%276.5%27%20y%3D%275%27%20width%3D%274%27%20height%3D%2714%27%20rx%3D%271.2%27%20fill%3D%27%23ffd75d%27%2F%3E%3Crect%20x%3D%2713.5%27%20y%3D%275%27%20width%3D%274%27%20height%3D%2714%27%20rx%3D%271.2%27%20fill%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-play{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M7%204.5v15l13-7.5z%27%20fill%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-target{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712%27%20r%3D%278.5%27%20fill%3D%27none%27%20stroke%3D%27%23ff6a55%27%20stroke-width%3D%272.4%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712%27%20r%3D%273%27%20fill%3D%27%23ff5a47%27%2F%3E%3C%2Fsvg%3E")}
      /* r8 事件卡：实底衬+高对比，绝不透明压字 */
      #event-overlay{background:rgba(8,5,3,.78)!important}
      #event-title{background:#241708;border:2px solid #d9a441;border-radius:999px;
        padding:7px 30px;color:#ffd75d;font-family:var(--display);font-size:26px;
        box-shadow:0 10px 30px rgba(0,0,0,.75)}
      #event-cards{background:#1c1208;border:2px solid rgba(217,164,65,.85);border-radius:20px;
        padding:18px;box-shadow:0 22px 55px rgba(0,0,0,.85)}
      .event-card{background:linear-gradient(180deg,#3a2812,#241708)!important;
        border:2px solid #d9a441!important;box-shadow:inset 0 1px 0 rgba(255,233,176,.35),0 12px 28px rgba(0,0,0,.7);
        min-height:132px}
      .event-card:hover,.event-card:focus-visible{border-color:#ffd75d!important;filter:brightness(1.14)}
      .event-card h3{color:#ffe9b0!important;font-size:23px!important;text-shadow:0 2px 5px #000}
      .event-card .gain{color:#8dffb8!important;font-size:15.5px;text-shadow:0 1px 3px #000}
      .event-card .cost{color:#ffc4b8!important;font-size:15.5px;text-shadow:0 1px 3px #000}
      .event-card .ev-ic{width:40px;height:40px;margin-bottom:8px;
        background:url(assets/decor-gears.png) center/contain no-repeat}
      .build-card{background:rgba(46,32,16,.96)!important}
      .sheet{background:rgba(30,21,12,.97)!important}
    `;
    document.head.appendChild(style);
    // 加载进度：监听开始按钮文案里的百分比渲染进度条；按钮本身可先点（加载完自动开局）
    const startBtn = document.getElementById('start-btn');
    if (startBtn && !document.getElementById('load-track')) {
      const track = document.createElement('div'); track.id = 'load-track';
      const fill = document.createElement('div'); fill.id = 'load-fill';
      track.appendChild(fill);
      const note = document.createElement('div'); note.id = 'load-note';
      note.textContent = getLanguage() === 'zh' ? '可先点开始，加载完自动开局' : 'Tap Start anytime — begins when loaded';
      startBtn.after(note); startBtn.after(track);
      const sync = () => {
        const m = /(\d+)%/.exec(startBtn.textContent || '');
        if (m) fill.style.width = `${Math.max(8, Number(m[1]))}%`;
        else { fill.style.width = '100%'; track.style.display = 'none'; note.style.display = 'none'; }
      };
      new MutationObserver(sync).observe(startBtn, { childList: true, characterData: true, subtree: true });
      sync();
    }
    // 全塔过载按钮 emoji 换游戏内齿轮图
    const ocIcon = document.querySelector('#global-oc-btn .oc-icon');
    if (ocIcon) ocIcon.innerHTML = '<span style="display:block;width:24px;height:24px;margin:0 auto;background:url(assets/decor-gears.png) center/contain no-repeat"></span>';
    this.installEmojiScrubber();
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
    // 工坊按钮（第五轮新金币出口入口）：挂到技能按钮排末尾
    const wsBtn = document.createElement('button');
    wsBtn.id = 'workshop-btn';
    wsBtn.className = 'skill-btn';
    wsBtn.style.cssText = 'border-radius:18px;width:64px;height:74px';
    wsBtn.innerHTML = '<span style="display:block;width:26px;height:26px;margin:4px auto 0;background:url(assets/decor-gears.png) center/contain no-repeat"></span>'
      + '<span id="workshop-name"></span><span id="workshop-sub" style="color:var(--brass-hi);font-weight:900"></span>';
    wsBtn.addEventListener('click', () => {
      this.deps.audio.unlock();
      if (this.workshopOpen) { this.closeSheets(); return; }
      this.workshopOpen = true;
      this.sheetKey = '';
      this.renderWorkshopSheet();
      $('tower-sheet').classList.remove('on');
      $('build-sheet').classList.add('on');
      this.deps.onSheetChange(true);
      $('hud').classList.add('sheet-open', 'workshop-open');
    });
    $('skill-btns').appendChild(wsBtn);
    this.workshopBtn = wsBtn;
    // r10 快花栏：专精提示在上、快速强化在下，战斗中常驻可点
    const rail = document.createElement('div');
    rail.id = 'spend-rail';
    const specBtn = document.createElement('button');
    specBtn.id = 'spec-ready-btn';
    specBtn.className = 'spend-pill';
    specBtn.addEventListener('click', () => {
      this.deps.audio.unlock();
      const tgt = this.specTarget;
      if (tgt) this.onCell(tgt.col, tgt.row); // 直达该塔面板选专精（布防期面板打开即暂停倒计时）
    });
    const quickBtn = document.createElement('button');
    quickBtn.id = 'quick-spend-btn';
    quickBtn.className = 'spend-pill';
    quickBtn.addEventListener('click', () => { this.deps.audio.unlock(); this.doQuickSpend(); });
    rail.append(specBtn, quickBtn);
    $('hud').appendChild(rail);
    this.specBtn = specBtn;
    this.quickBtn = quickBtn;
    this.installDiscoverability();
    $('codex-close-btn').addEventListener('click', () => {
      $('codex-overlay').classList.remove('on');
      // 图鉴也算操作面板：关图鉴后若底下还有面板开着，保持布防暂停
      this.deps.onSheetChange($('build-sheet').classList.contains('on')
        || $('tower-sheet').classList.contains('on'));
      this.deps.audio.playSfx('ui');
    });
  }

  /** emoji 图标映射：strings/index/main 不能改，渲染层把 emoji 文本节点换成游戏内图标。 */
  private installEmojiScrubber(): void {
    const MAP: Record<string, string> = {
      '\u{1F381}': 'gift', '\u{1F512}': 'lock', '\u2764': 'heart', '\u{1F4B0}': 'coin',
      '\u{1FA99}': 'coin', '\u2699': 'gear', '\u26A1': 'bolt', '\u{1F525}': 'fire',
      '\u2705': 'check', '\u{1F3C6}': 'trophy', '\u{1F5FA}': 'map', '\u{1F50A}': 'speaker',
      '\u{1F507}': 'mute', '\u23F8': 'pause', '\u25B6': 'play', '\u2605': 'star',
      '\u{1F389}': 'star', '\u{1F7E2}': 'open', '\u{1F47E}': 'target',
    };
    const RE = /[\u{1F000}-\u{1FAFF}\u2300-\u23FF\u2600-\u27BF\uFE0F]/u;
    let scrubbing = false;
    const scrubNode = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent || '';
        if (!RE.test(text)) return;
        const parent = node.parentElement;
        if (!parent || parent.closest('script,style')) return;
        const frag = document.createDocumentFragment();
        for (const ch of text) {
          const icon = MAP[ch];
          if (icon) {
            const sp = document.createElement('span');
            sp.className = `gf-ic gf-ic-${icon}`;
            sp.setAttribute('aria-hidden', 'true');
            frag.appendChild(sp);
          } else if (!RE.test(ch)) frag.appendChild(document.createTextNode(ch));
        }
        parent.replaceChild(frag, node);
        return;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        for (const child of Array.from(node.childNodes)) scrubNode(child);
      }
    };
    scrubNode(document.body);
    new MutationObserver((muts) => {
      if (scrubbing) return;
      scrubbing = true;
      try {
        for (const m of muts) {
          if (m.type === 'characterData') scrubNode(m.target);
          for (const n of Array.from(m.addedNodes)) scrubNode(n);
        }
      } finally { scrubbing = false; }
    }).observe(document.body, { childList: true, characterData: true, subtree: true });
  }

  // ---------- 可发现性：三入口 dock / 金币提示 / 图鉴进度 / 首局引导链 ----------
  private installDiscoverability(): void {
    const hud = $('hud');
    const chip = document.createElement('div'); chip.id = 'gold-canbuy'; hud.appendChild(chip);
    const codexBtn = document.createElement('button'); codexBtn.id = 'codex-hud-btn';
    codexBtn.addEventListener('click', () => { this.deps.audio.unlock(); this.openCodex(); });
    hud.appendChild(codexBtn);
    const dock = document.createElement('div'); dock.id = 'spend-dock';
    const mk = (id: string, fn: () => void) => {
      const b = document.createElement('button'); b.id = id; b.className = 'dock-btn';
      b.innerHTML = '<span class="dot"></span><span class="dk-main"></span><span class="dk-sub"></span>';
      b.addEventListener('click', () => { this.deps.audio.unlock(); fn(); });
      dock.appendChild(b); return b;
    };
    mk('dock-build-btn', () => {
      const s = this.deps.getState(); if (!s) return;
      const cell = this.bestBuildCell(s);
      if (cell) this.onCell(cell[0], cell[1]);
    });
    mk('dock-upgrade-btn', () => {
      const s = this.deps.getState(); if (!s) return;
      const up = this.cheapestUpgrade(s);
      if (up) this.onCell(up.tower.col, up.tower.row);
      else this.deps.toast(v('dockUpgradeNone'));
    });
    mk('dock-skill-btn', () => {
      const s = this.deps.getState(); if (!s) return;
      if (s.phase === 'combat' && s.skillCooldowns.overload <= 0) {
        this.deps.dispatch({ type: 'useOverload' });
      } else this.deps.toast(v('dockSkillPrep'));
    });
    hud.appendChild(dock);
    const coach = document.createElement('div'); coach.id = 'coach-card';
    coach.innerHTML = '<div id="coach-title"></div><div id="coach-body"></div>'
      + '<button id="coach-go"></button><button id="coach-skip"></button>';
    hud.appendChild(coach);
    $('coach-skip').addEventListener('click', () => {
      if (this.coachKind) this.markCoachDone(this.coachKind);
      this.hideCoach();
    });
    $('coach-go').addEventListener('click', () => {
      const s = this.deps.getState(); const kind = this.coachKind;
      if (kind) this.coachShown.add(kind);
      this.hideCoach();
      if (!s || !kind) return;
      this.deps.audio.unlock();
      if (kind === 'skill') { this.deps.dispatch({ type: 'useOverload' }); return; }
      const up = kind === 'spec'
        ? s.towers.filter((tw) => tw.level === 3)
            .map((tw) => ({ tower: tw, cost: this.specMinCost(s, tw) }))
            .sort((a, b) => a.cost - b.cost)[0]
        : this.cheapestUpgrade(s);
      if (up) this.onCell(up.tower.col, up.tower.row);
    });
  }

  private markCoachDone(kind: string): void {
    this.coachDone[kind] = true;
    try { localStorage.setItem('gearforge-defense:coach', JSON.stringify(this.coachDone)); }
    catch { /* 存不了不阻塞 */ }
  }
  private hideCoach(): void {
    this.coachKind = null;
    document.getElementById('coach-card')?.classList.remove('on');
  }
  private showCoach(kind: 'upgrade' | 'skill' | 'spec', title: string, body: string, go: string): void {
    if (this.coachKind === kind) return;
    this.coachKind = kind;
    $('coach-title').textContent = title;
    $('coach-body').textContent = body;
    $('coach-go').textContent = go;
    $('coach-skip').textContent = v('coachSkip');
    $('coach-card').classList.add('on');
    this.deps.audio.playSfx('upgrade');
  }

  /** 最便宜的下一步成长：升级（Lv<3）或专精（Lv3），金币够的优先。 */
  private cheapestUpgrade(s: SimState):
    { tower: SimState['towers'][number]; cost: number; spec: boolean } | null {
    const cands = s.towers.filter((tw) => tw.level < 4).map((tw) => tw.level === 3
      ? { tower: tw, cost: this.specMinCost(s, tw), spec: true }
      : { tower: tw, cost: towerDisplay(tw.kind).costs[tw.level], spec: false });
    if (!cands.length) return null;
    cands.sort((a, b) => (Number(s.gold >= b.cost) - Number(s.gold >= a.cost)) || a.cost - b.cost);
    return cands[0];
  }

  private bestBuildCell(s: SimState): [number, number] | null {
    const path = pathCells(this.deps.getMapId());
    const free = (c: number, r: number) => c >= 0 && c < 14 && r >= 0 && r < 9
      && !path.has(`${c},${r}`)
      && !(s.obstacles ?? []).some((o) => o.col === c && o.row === r)
      && !s.towers.some((tw) => tw.col === c && tw.row === r);
    const pref: [number, number][] = [[9, 3], [9, 2], [8, 3], [9, 5], [4, 5], [5, 3], [8, 5], [4, 3]];
    for (const [c, r] of pref) if (free(c, r)) return [c, r];
    for (let r = 0; r < 9; r++) for (let c = 0; c < 14; c++) if (free(c, r)) return [c, r];
    return null;
  }

  private codexProgressText(): string {
    const unlocked = this.deps.unlockedTowers();
    const locked = TOWERS.filter((td) => !unlocked.includes(td.kind));
    const runs = this.deps.completedRuns();
    const head = v('codexProgress', { a: unlocked.length, b: TOWERS.length });
    if (!locked.length) return `${head} · ${v('codexAll')}`;
    const next = locked[0];
    const totalLocked = locked.length + (this.deps.arcUnlocked() ? 0 : 1);
    return `${head} · ${v('codexNext', {
      n: totalLocked, name: L(next.name), r: Math.max(1, next.unlockRun - runs),
    })}`;
  }

  private renderDiscoverability(s: SimState): void {
    const zh = getLanguage() === 'zh';
    const phase = s.phase === 'prep' || s.phase === 'combat';
    const up = this.cheapestUpgrade(s);
    const unlocked = this.deps.unlockedTowers();
    const buildCost = Math.min(...TOWERS.filter((td) => unlocked.includes(td.kind))
      .map((td) => td.costs[0]));
    const cd = Math.ceil(s.skillCooldowns.overload);
    const key = [s.phase, Math.floor(s.gold), s.towers.map((tw) => `${tw.id}:${tw.level}`).join(','),
      cd, s.wave, zh, this.deps.completedRuns(), unlocked.length].join('|');
    if (key !== this.dockKey) {
      this.dockKey = key;
      const setDock = (id: string, main: string, sub: string, ready: boolean) => {
        const b = document.getElementById(id); if (!b) return;
        (b.querySelector('.dk-main') as HTMLElement).textContent = main;
        (b.querySelector('.dk-sub') as HTMLElement).textContent = sub;
        b.classList.toggle('ready', ready && phase);
        (b as HTMLElement).style.display = phase ? '' : 'none';
      };
      setDock('dock-build-btn', `${zh ? '建塔' : 'Build'} · ${buildCost}g${zh ? '起' : '+'}`,
        v('dockBuildSub', { n: buildCost }), s.gold >= buildCost);
      if (!up) {
        setDock('dock-upgrade-btn', v('dockUpgrade'),
          s.towers.length ? v('dockUpgradeMaxed') : v('dockUpgradeNone'), false);
      } else {
        const name = L(towerDisplay(up.tower.kind).name);
        const sub = up.spec
          ? v('dockSpecSub', { name, c: up.cost })
          : v('dockUpgradeSub', { name, n: up.tower.level, n2: up.tower.level + 1, c: up.cost });
        setDock('dock-upgrade-btn',
          `${zh ? '升级' : 'Upgrade'} · ${up.cost}g`,
          s.gold >= up.cost ? sub : `${sub} · ${v('dockNeedGold', { n: Math.ceil(up.cost - s.gold) })}`,
          s.gold >= up.cost);
      }
      const skillReady = s.phase === 'combat' && cd <= 0;
      setDock('dock-skill-btn', `${zh ? '技能' : 'Skill'} · ${v('overload')}`,
        skillReady ? v('dockSkillReady')
          : cd > 0 ? v('dockSkillCd', { n: cd }) : v('dockSkillPrep'),
        skillReady);
      // 金币旁显性提示能买什么（只列买得起的，全买不起列最近的一个）
      const buys: string[] = [];
      if (s.gold >= buildCost) buys.push(v('goldBuyBuild', { n: buildCost }));
      if (up && s.gold >= up.cost) buys.push(up.spec
        ? v('goldBuySpec', { n: up.cost }) : v('goldBuyUpgrade', { n: up.cost }));
      const ocCost = globalOverchargeCost(s.globalOvercharge ?? 0);
      if (s.gold >= ocCost) buys.push(v('goldBuyGlobal', { n: ocCost }));
      if (s.gold >= 50) buys.push(v('goldBuyWorkshop'));
      const chip = document.getElementById('gold-canbuy');
      if (chip) {
        chip.textContent = buys.length ? v('goldCanBuy', { list: buys.join(' · ') }) : '';
        (chip as HTMLElement).style.display = phase && buys.length ? '' : 'none';
      }
      const codexBtn = document.getElementById('codex-hud-btn');
      if (codexBtn) {
        codexBtn.innerHTML = `${esc(zh ? '图鉴' : 'Codex')} <b>${esc(this.codexProgressText())}</b>`;
        (codexBtn as HTMLElement).style.display = phase ? '' : 'none';
      }
    }
    this.maybeCoach(s, up);
  }

  /** 首局引导链：技能（第1波战斗）→ 升级（第2波布防）→ 专精（到3级），强提示可跳过。 */
  private maybeCoach(s: SimState,
    up: { tower: SimState['towers'][number]; cost: number; spec: boolean } | null): void {
    if (this.deps.completedRuns() >= 2) { this.hideCoach(); return; }
    const sheetOpen = $('hud').classList.contains('sheet-open');
    if (sheetOpen || (s.phase !== 'prep' && s.phase !== 'combat')) return;
    const lv3 = s.towers.find((tw) => tw.level === 3);
    if (lv3 && !this.coachDone.spec
      && (s.gold >= this.specMinCost(s, lv3) || !this.coachShown.has('spec'))) {
      this.showCoach('spec', v('coachSpecTitle'),
        v('coachSpecBody', { name: L(towerDisplay(lv3.kind).name) }), v('coachGoSpec'));
      return;
    }
    if (s.phase === 'prep' && s.wave >= 2 && up && !up.spec && s.gold >= up.cost
      && !this.coachDone.upgrade) {
      this.showCoach('upgrade', v('coachUpgradeTitle'),
        v('coachUpgradeBody', { name: L(towerDisplay(up.tower.kind).name), c: up.cost }),
        v('coachGoUpgrade'));
      return;
    }
    if (s.phase === 'combat' && s.wave <= 3 && s.enemies.length >= 3
      && s.skillCooldowns.overload <= 0 && !this.coachDone.skill) {
      this.showCoach('skill', v('coachSkillTitle'), v('coachSkillBody'), v('coachGoSkill'));
      return;
    }
    if (this.coachKind === 'skill' && s.skillCooldowns.overload > 0) this.hideCoach();
  }


  resetRun(): void {
    this.airdropsLeft = 2;
    this.secondTowerHintShown = false;
    this.storyShownFor.clear();
    this.hintStage = 0;
    this.aimArmed = false;
    this.quickKey = ''; this.specKey = ''; this.specTarget = null;
    this.dockKey = ''; this.coachShown.clear(); this.hideCoach();
    this.gatePaid = { A: false, B: false }; this.nextSpecFree = false; this.sellRateOverride = null;
    this.closeSheets();
    $('airdrop-btn').style.opacity = '1';
    const zh = getLanguage() === 'zh';
    this.showHint(zh ? '点发光塔影建塔 → 召唤第 1 波' : 'Tap a glowing ghost to build → Call Wave 1', 7000);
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
    this.workshopOpen = false;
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
    this.workshopOpen = false;
    this.sheetKey = '';
    $('build-sheet').classList.remove('on');
    $('tower-sheet').classList.remove('on');
    this.deps.onSheetChange(false);
    $('hud').classList.remove('sheet-open', 'workshop-open');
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
    $('build-cards').style.gridTemplateColumns = '';
    $('build-title').textContent = v('buildHere') + (isHeatCell(col, row) ? ` · ${v('heatZone')}` : '');
    let note = document.getElementById('build-note');
    if (!note) {
      note = document.createElement('div'); note.id = 'build-note';
      $('build-cards').before(note);
    }
    note.textContent = v('buildSheetGoldNote');
    note.style.display = '';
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
        <div class="cost">${isUnlocked ? `<span class="coin-ic"></span>${cost}` : '<span class="gf-ic gf-ic-lock"></span>'}</div>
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

  /** 工坊面板（第五轮）：核心护甲 / 过载分支二选一 / 赏金下注，复用建造面板容器。 */
  private renderWorkshopSheet(): void {
    const s = this.deps.getState() as (SimState & ExtState) | null;
    if (!s) return;
    const plating = s.corePlating ?? 0;
    const branch = s.overloadBranch ?? null;
    const wagered = (s.wagerWave ?? 0) === s.wave;
    const key = `w|${Math.floor(s.gold)}|${plating}|${branch}|${wagered}|${s.phase}|${s.wave}`;
    if (key === this.sheetKey && $('build-sheet').classList.contains('on')) return;
    this.sheetKey = key;
    $('build-title').textContent = v('workshopTitle');
    const wsNote = document.getElementById('build-note');
    if (wsNote) wsNote.style.display = 'none';
    const wrap = $('build-cards');
    wrap.style.gridTemplateColumns = 'repeat(2,1fr)';
    wrap.innerHTML = '';
    const card = (icon: string, name: string, cost: string, desc: string,
      disabled: boolean, fn: () => void) => {
      const b = document.createElement('button');
      b.className = `build-card${disabled ? ' cant' : ''}`;
      b.disabled = disabled;
      const sheetIcon = icon === 'core-heart' || icon === 'upgrade-halo';
      b.innerHTML = `<div class="ws-icon" style="background-image:url(assets/${icon}.png);${sheetIcon ? 'background-size:auto 46px;background-position:left center' : ''}"></div><div class="nm">${esc(name)}</div>`
        + `<div class="cost">${cost}</div><div class="ds">${esc(desc)}</div>`;
      b.addEventListener('click', () => {
        this.deps.audio.unlock();
        fn();
        this.sheetKey = '';
        this.renderWorkshopSheet();
      });
      wrap.appendChild(b);
    };
    const dispatchExt = (a: ExtAction) => this.deps.dispatch(a as unknown as PlayerAction);
    const pCost = corePlatingCost(plating);
    card('core-heart', `${v('platingName')} · Lv${plating}`, plating >= CORE_PLATING_CAP ? 'MAX' : `<span class="coin-ic"></span>${pCost}`,
      v('platingDesc'), plating >= CORE_PLATING_CAP || s.gold < pCost,
      () => dispatchExt({ type: 'buyCorePlating' }));
    card('icon-skill-overdrive', v('branchDurationName'), branch ? v('branchDone') : `<span class="coin-ic"></span>${OVERLOAD_BRANCH_COST}`,
      v('branchDurationDesc'), branch !== null || s.gold < OVERLOAD_BRANCH_COST,
      () => dispatchExt({ type: 'chooseOverloadBranch', branch: 'duration' }));
    card('upgrade-halo', v('branchRapidName'), branch ? v('branchDone') : `<span class="coin-ic"></span>${OVERLOAD_BRANCH_COST}`,
      v('branchRapidDesc'), branch !== null || s.gold < OVERLOAD_BRANCH_COST,
      () => dispatchExt({ type: 'chooseOverloadBranch', branch: 'rapid' }));
    card('icon-coin', v('wagerName'), wagered ? v('wagerActive') : `<span class="coin-ic"></span>${WAGER_COST}`,
      v('wagerDesc'), wagered || s.phase !== 'prep' || s.gold < WAGER_COST,
      () => dispatchExt({ type: 'placeWager' }));
  }

  /** 专精实收价唯一口径（镜像 sim specCost）：黑市免费 > 首座（遗物⑦免费，否则 firstSpecCost 四分之一价）> 原价。 */
  private specCost(s: SimState, full: number): number {
    if (this.nextSpecFree) return 0;
    if ((s.stats.specsChosen ?? 0) > 0) return full;
    const relicFree = this.deps.codexData().equippedRelic === 'relicSpec' && this.deps.completedRuns() >= 14;
    return relicFree ? 0 : firstSpecCost(full);
  }

  private renderTowerSheet(): void {
    const s = this.deps.getState();
    if (!s || this.selectedTowerId === null) return;
    const tower = s.towers.find((tw) => tw.id === this.selectedTowerId);
    if (!tower) { this.closeSheets(); return; }
    const td0 = towerDisplay(tower.kind);
    const afford = td0.costs.map((c, i) => (s.gold >= (i >= 3 ? this.specCost(s, c) : c) ? 1 : 0)).join('');
    const key = `t${tower.id}|${tower.level}|${tower.spec}|${tower.targetMode}|${tower.overcharge ?? 0}|${afford}|${s.stats.specsChosen ?? 0}`;
    if (key === this.sheetKey && $('tower-sheet').classList.contains('on')) return;
    this.sheetKey = key;
    const td = towerDisplay(tower.kind);
    const specName = tower.level === 4 ? ` · ${L(tower.spec === 'A' ? td.specA : td.specB)}` : '';
    $('tower-title').textContent = `${L(td.name)} ${v('level', { n: tower.level })}${specName}`;
    const range = td.range[Math.min(3, tower.level - 1)];
    $('tower-info').textContent =
      `${L(td.desc)}${range > 0 ? ` ${v('range', { n: range })}` : ''} ` +
      `${v('towerPath', { a: L(td.specA), b: L(td.specB) })}` +
      (tower.level === 3 ? ` ${v('specLockedNote')}` : '') +
      (tower.level === 3 && (s.stats.specsChosen ?? 0) === 0 ? ` ${v('specResonanceNote')}` : '');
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
      mkBtn(`${v('upgradeTo', { n: cost })}<small>${v('level', { n: tower.level + 1 })}</small>`,
        s.gold >= cost ? 'coach-pulse' : '',
        () => {
          const ev = this.deps.dispatch({ type: 'upgrade', towerId: tower.id });
          if (ev.some((e) => e.type === 'towerUpgraded')) this.renderTowerSheet();
        }, s.gold < cost);
    } else if (tower.level === 3) {
      for (const spec of ['A', 'B'] as const) {
        const full = td.costs[spec === 'A' ? 3 : 4];
        const cost = this.specCost(s, full); // r10b 首座四分之一价 firstSpecCost，首局不再误显免费
        mkBtn(`${esc(L(spec === 'A' ? td.specA : td.specB))} · ${cost}g<small>${esc(L(spec === 'A' ? td.specADesc : td.specBDesc))}</small>`,
          s.gold >= cost ? 'coach-pulse' : '',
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
    const sellRate = this.sellRateOverride
      ?? (this.deps.codexData().equippedRelic === 'relicSell' && this.deps.completedRuns() >= 8 ? 0.85
        : tower.kind === 'furnace' ? DEFAULT_BALANCE.furnaceSellRate : DEFAULT_BALANCE.sellRate);
    const refund = Math.floor(tower.invested * sellRate);
    mkBtn(v('sellFor', { n: refund }), 'danger', () => {
      const ev = this.deps.dispatch({ type: 'sell', towerId: tower.id });
      if (ev.some((e) => e.type === 'towerSold')) this.closeSheets();
    });
  }

  // ---------- r10 一键快花 / 专精可达 ----------
  /** 某塔当前最便宜专精价（与 sim specCost 同口径，见 specCost）。 */
  private specMinCost(s: SimState, tower: SimState['towers'][number]): number {
    const td = towerDisplay(tower.kind);
    return this.specCost(s, Math.min(td.costs[3], td.costs[4]));
  }

  /** 可专精且金币够的塔（投入高者优先，玩家最想先专的那座）。 */
  private specReadyTowers(s: SimState): { tower: SimState['towers'][number]; cost: number }[] {
    if (s.phase !== 'prep' && s.phase !== 'combat') return [];
    return s.towers.filter((tw) => tw.level === 3)
      .map((tw) => ({ tower: tw, cost: this.specMinCost(s, tw) }))
      .filter((x) => s.gold >= x.cost)
      .sort((a, b) => b.tower.invested - a.tower.invested);
  }

  /** 快花保留金：第一座专精（四分之一价+共鸣）还没选时，绝不把专精钱花掉。 */
  private quickReserve(s: SimState): number {
    if ((s.stats.specsChosen ?? 0) > 0) return 0;
    const lv3 = s.towers.filter((tw) => tw.level === 3);
    return lv3.length ? Math.min(...lv3.map((tw) => this.specMinCost(s, tw))) : 0;
  }

  /** 下一笔最优购买：核心告急先护甲；否则全塔过载 vs 单塔过载按边际收益/金币选。 */
  private quickPlan(s: SimState, budgetLeft: number):
    { action: PlayerAction; cost: number; label: string; kind: 'global' | 'single' | 'plating' } | null {
    const zh = getLanguage() === 'zh';
    const spendable = s.gold - this.quickReserve(s);
    if (spendable <= 0 || s.towers.length === 0) return null;
    const ext = s as SimState & ExtState;
    const plating = ext.corePlating ?? 0;
    const pCost = corePlatingCost(plating);
    if (s.coreHp <= Math.max(6, s.coreHpMax * 0.4) && plating < CORE_PLATING_CAP
      && pCost <= spendable && pCost <= budgetLeft) {
      return {
        action: { type: 'buyCorePlating' } as unknown as PlayerAction, cost: pCost,
        label: zh ? `核心护甲 +4 血` : 'Core Plating +4 HP', kind: 'plating',
      };
    }
    const kindW: Record<string, number> = {
      rivet: 1, mortar: 1.25, cryo: 0.8, tesla: 1.1, sniper: 1.3, furnace: 0.55, beacon: 0.65,
    };
    const levelW = [1, 1.7, 2.6, 3.8];
    const weight = (tw: SimState['towers'][number]) =>
      (kindW[tw.kind] ?? 1) * levelW[Math.min(3, tw.level - 1)]
      * Math.pow(1.2, tw.overcharge ?? 0) + tw.invested / 2000;
    const sumW = s.towers.reduce((a, tw) => a + weight(tw), 0);
    type Cand = { action: PlayerAction; cost: number; label: string; kind: 'global' | 'single'; score: number };
    const cands: Cand[] = [];
    const gStacks = s.globalOvercharge ?? 0;
    const gCost = globalOverchargeCost(gStacks);
    cands.push({
      action: { type: 'overchargeAll' }, cost: gCost, kind: 'global',
      label: zh ? `全塔过载 Lv${gStacks + 1}` : `All-Tower Overcharge Lv${gStacks + 1}`,
      score: (0.1 * sumW * Math.pow(1.1, gStacks)) / gCost,
    });
    for (const tw of s.towers) {
      const cost = overchargeCost(tw.overcharge ?? 0);
      cands.push({
        action: { type: 'overcharge', towerId: tw.id }, cost, kind: 'single',
        label: zh ? `单塔过载·${L(towerDisplay(tw.kind).name)}`
          : `Overcharge · ${L(towerDisplay(tw.kind).name)}`,
        score: (0.2 * weight(tw)) / cost,
      });
    }
    cands.sort((a, b) => b.score - a.score);
    // 预算内选最优；一笔都塞不进预算时允许第一笔超预算（贵但花得出去）
    return cands.find((c) => c.cost <= spendable && c.cost <= budgetLeft)
      ?? (budgetLeft >= 300 ? cands.find((c) => c.cost <= spendable) ?? null : null);
  }

  /** 一键快花：每点约花 300 金自动选最优出口，连点花光（保留首专精钱）。 */
  private doQuickSpend(): void {
    const zh = getLanguage() === 'zh';
    const before = this.deps.getState();
    if (!before) return;
    let budget = 300;
    let spent = 0;
    const counts = { global: 0, single: 0, plating: 0 };
    for (let i = 0; i < 16 && budget > 0; i++) {
      const s = this.deps.getState();
      if (!s || (s.phase !== 'prep' && s.phase !== 'combat')) break;
      const plan = this.quickPlan(s, budget);
      if (!plan) break;
      const goldBefore = s.gold;
      const ev = this.deps.dispatch(plan.action);
      const after = this.deps.getState();
      const paid = after ? goldBefore - after.gold : 0;
      if (paid <= 0 || ev.some((e) => e.type === 'actionRejected')) break;
      spent += paid;
      budget -= paid;
      counts[plan.kind]++;
    }
    if (spent > 0) {
      this.deps.audio.playSfx('upgrade');
      const parts = [
        counts.global ? (zh ? `全塔过载×${counts.global}` : `All-Tower ×${counts.global}`) : '',
        counts.single ? (zh ? `单塔过载×${counts.single}` : `Tower ×${counts.single}`) : '',
        counts.plating ? (zh ? `核心护甲×${counts.plating}` : `Plating ×${counts.plating}`) : '',
      ].filter(Boolean).join(' · ');
      this.deps.toast(zh ? `快速强化：花了 ${Math.round(spent)} 金（${parts}）`
        : `Quick Boost: spent ${Math.round(spent)}g (${parts})`);
    } else if (this.specReadyTowers(before).length) {
      this.deps.toast(zh ? '金币留给专精：点绿色按钮选专精触发共鸣'
        : 'Gold reserved for specialization — tap the green button');
    }
    const s = this.deps.getState();
    if (s) this.renderState(s);
  }

  /** 快花栏刷新（renderState 调用；文案不变不重建，防吞点击）。 */
  private renderSpendRail(s: SimState): void {
    const zh = getLanguage() === 'zh';
    const spendPhase = s.phase === 'prep' || s.phase === 'combat';
    // 专精可达提示
    const ready = this.specReadyTowers(s);
    if (this.specBtn) {
      const first = ready[0];
      const key = first ? `${first.tower.id}|${first.cost}|${s.stats.specsChosen ?? 0}|${zh}` : '';
      if (key !== this.specKey) {
        this.specKey = key;
        this.specTarget = first
          ? { id: first.tower.id, col: first.tower.col, row: first.tower.row } : null;
        if (first) {
          const resonance = (s.stats.specsChosen ?? 0) === 0;
          const name = L(towerDisplay(first.tower.kind).name);
          this.specBtn.innerHTML =
            `<span class="sp-main"><span class="gf-ic gf-ic-star"></span>${esc(zh
              ? `${name} 可专精 · ${first.cost}金` : `${name} spec ready · ${first.cost}g`)}</span>`
            + `<span class="sp-sub">${esc(zh
              ? (resonance ? '点这里选专精 → 触发工坊共鸣（全塔+80%）' : '点这里选专精')
              : (resonance ? 'Tap to specialize → Workshop Resonance (+80% all)' : 'Tap to specialize'))}</span>`;
        }
      }
      this.specBtn.classList.toggle('on', !!first);
    }
    // 快速强化（金币≥300 出现，战斗/布防常驻）
    if (this.quickBtn) {
      const show = spendPhase && s.gold >= 300 && s.towers.length > 0;
      const plan = show ? this.quickPlan(s, 300) : null;
      const approx = Math.max(0, Math.min(300, Math.floor(s.gold - this.quickReserve(s))));
      const key = show ? `${approx}|${plan?.label ?? ''}|${zh}` : '';
      if (key !== this.quickKey) {
        this.quickKey = key;
        if (show) {
          this.quickBtn.innerHTML =
            `<span class="sp-main"><span class="gf-ic gf-ic-bolt"></span>${esc(zh
              ? `快速强化 -${approx}金` : `Quick Boost -${approx}g`)}</span>`
            + `<span class="sp-sub">${esc(plan
              ? (zh ? `自动买最优 · 先买${plan.label} · 连点花光`
                : `Auto-buys best · next ${plan.label} · tap again to drain`)
              : (zh ? '金币留给专精' : 'Gold reserved for specialization'))}</span>`;
        }
      }
      this.quickBtn.classList.toggle('on', show);
    }
  }

  // ---------- 状态渲染 ----------
  renderState(s: SimState): void {
    if (s.gold !== this.lastGold) {
      this.lastGold = s.gold;
      $('hud-gold').textContent = `${Math.floor(s.gold)}`;
      if ($('build-sheet').classList.contains('on')) {
        if (this.workshopOpen) this.renderWorkshopSheet(); else this.renderBuildSheet();
      }
      if ($('tower-sheet').classList.contains('on')) this.renderTowerSheet();
    }
    this.renderSpendRail(s);
    this.renderDiscoverability(s);
    if (s.gold >= 300 && this.overflowHintWave !== s.wave
      && (s.phase === 'prep' || s.phase === 'combat')) {
      this.overflowHintWave = s.wave;
      this.showHint(getLanguage() === 'zh' ? '金币富余：点右侧「快速强化」一键花掉'
        : 'Surplus gold: tap Quick Boost on the right', 3600);
    }
    if (this.workshopBtn) {
      const nameEl = document.getElementById('workshop-name');
      const subEl = document.getElementById('workshop-sub');
      if (nameEl) nameEl.textContent = v('workshopBtn');
      const ext = s as SimState & ExtState;
      if (subEl) subEl.innerHTML = (ext.wagerWave ?? 0) === s.wave ? '<span class="gf-ic gf-ic-star"></span>' : '';
      const spendPhase = s.phase === 'prep' || s.phase === 'combat';
      this.workshopBtn.classList.toggle('ready', spendPhase && s.gold >= 50);
      this.workshopBtn.classList.toggle('has-dot', spendPhase && s.gold >= 50);
      this.workshopBtn.classList.toggle('urge', spendPhase && s.gold >= 500);
      this.workshopBtn.title = v('workshopTitle');
    }
    $('hud-lives').textContent = `${s.coreHp}`;
    $('hud-wave').textContent = t('wave', { n: s.wave });
    $('hud-enemies').textContent = s.phase === 'combat'
      ? (window.innerWidth < 560 ? `${s.enemiesRemaining ?? s.enemies.length}`
        : v('enemiesLeft', { n: s.enemiesRemaining ?? s.enemies.length })) : '';
    // 开波按钮
    const btn = $('next-wave-btn') as HTMLButtonElement;
    if (s.phase === 'prep') {
      btn.classList.remove('hidden');
      const unlimited = s.prepUnlimited === true || s.prepSecondsLeft > 900;
      const bonus = !unlimited ? Math.min(30, Math.floor(s.prepSecondsLeft) * 2) : 0;
      const zh = getLanguage() === 'zh';
      const held = $('hud').classList.contains('sheet-open'); // 面板打开=倒计时暂停（场景层 sheetHold）
      const warn = !unlimited && !held && s.prepSecondsLeft <= 3.5;
      btn.classList.toggle('warn', warn);
      const secs = unlimited ? '' : ` (${Math.ceil(s.prepSecondsLeft)}s${held ? (zh ? ' · 已暂停' : ' · paused') : ''})`;
      const sub = warn ? (zh ? '即将自动开波 · 开面板可暂停' : 'Auto-start soon · open a panel to pause')
        : bonus > 0 ? v('callEarlyBonus', { n: bonus }) : '';
      btn.innerHTML = `${esc(v('callWave', { n: s.wave }))}${secs}` +
        (sub ? `<small>${esc(sub)}</small>` : '<small></small>');
    } else {
      btn.classList.add('hidden');
      btn.classList.remove('warn');
    }
    // 捷径门（无门地图隐藏按钮）
    $('gate-btns').style.display = MAPS[this.deps.getMapId()].gates.A ? 'flex' : 'none';
    for (const g of ['A', 'B'] as const) {
      const el = $(g === 'A' ? 'gate-a-btn' : 'gate-b-btn');
      const open = s.gates[g];
      el.classList.toggle('open', open);
      const cd = s.gates.cooldownLeft > 0 ? ` ${Math.ceil(s.gates.cooldownLeft)}s` : '';
      const gateFee = this.gatePaid[g] ? 0 : DEFAULT_BALANCE.gateOpenCost[g];
      const gateBonusPct = Math.round((g === 'A' ? DEFAULT_BALANCE.gateBountyBonusPerGate
        : DEFAULT_BALANCE.gateBountyBonusSecondGate) * 100);
      el.innerHTML = `${g} ${open ? '<span class="gf-ic gf-ic-open"></span>' : '<span class="gf-ic gf-ic-lock"></span>'}${cd}<small>${open ? v('gateOpen') : `${gateFee}g`} · +${gateBonusPct}%</small>`;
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
    const dropLabel = v('airdropBtn', { n: this.airdropsLeft }).replace(/[^\p{L}\p{N}+×·\s]/gu, '').trim();
    const dropBtn = $('airdrop-btn');
    if (dropBtn.dataset.label !== dropLabel) {
      dropBtn.dataset.label = dropLabel;
      dropBtn.innerHTML = `<span class="gf-ic gf-ic-gift"></span>${esc(dropLabel)}`;
    }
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
    ocBtn.classList.toggle('urge', s.gold >= ocCost
      && (s.phase === 'prep' || s.phase === 'combat'));
    ocBtn.classList.toggle('has-dot', s.gold >= ocCost
      && (s.phase === 'prep' || s.phase === 'combat'));
    $('skill-overload-btn').classList.toggle('has-dot',
      s.phase === 'combat' && s.skillCooldowns.overload <= 0);
    // 共鸣持续指示（布防期选专精也不错过）
    const chip = $('resonance-chip');
    if ((s.resonanceLeft ?? 0) > 0) {
      chip.classList.add('on');
      chip.textContent = (s as SimState & ExtState).resonancePending
        ? v('resonanceArmedChip')
        : v('resonanceChip', { n: Math.ceil(s.resonanceLeft ?? 0) });
    } else chip.classList.remove('on');
    // 新人引导：1 座塔且金币够建第二座时提示位置
    if (!this.secondTowerHintShown && s.towers.length === 1 && s.gold >= 50
      && (s.phase === 'prep' || s.phase === 'combat')) {
      this.secondTowerHintShown = true;
      this.showHint(getLanguage() === 'zh' ? '再建一座：下半棋盘发光位' : 'One more: glowing spot below', 5000);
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
      cdEl.innerHTML = '<span class="gf-ic gf-ic-bolt" style="width:24px;height:24px"></span>';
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
          if (ev.wave === 1 && this.hintStage <= 1) {
            this.hintStage = 2;
            if (this.coachDone.upgrade) this.showHint(v('firstKillHint'), 5000);
          }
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
          if (ev.skill === 'overload') {
            this.banner(v('overloadActive'));
            this.markCoachDone('skill');
            if (this.coachKind === 'skill') this.hideCoach();
          }
          if (ev.skill === 'arcStrike') {
            this.aimArmed = false;
            $('skill-arc-btn').classList.remove('aiming');
          }
          break;
        case 'resonance':
          this.banner((s as SimState & ExtState).resonancePending
            ? v('resonanceArmed') : v('resonanceActive'));
          break;
        case 'globalOvercharged': this.deps.toast(v('globalOcBought', { n: ev.stacks })); break;
        case 'eventOffered': this.showEventChoice(ev.options); break;
        case 'reviveOffered': this.showRevive(); break;
        case 'revived': this.deps.toast(v('revivedMsg')); break;
        case 'airdropGranted': this.deps.toast(v('airdropGot')); this.markAirdropUsed(); break;
        case 'gateToggled':
          if (ev.open) this.gatePaid[ev.gate] = true;
          if (ev.cause === 'collapse') this.deps.toast(v('gateSealedMsg'));
          break;
        case 'eventChosen':
          if (ev.eventId === 'blackMarket') { this.nextSpecFree = true; this.sellRateOverride = 0.4; }
          break;
        case 'specChosen':
          this.nextSpecFree = false; this.markCoachDone('spec'); this.hideCoach(); break;
        case 'towerUpgraded':
          this.markCoachDone('upgrade');
          if (this.coachKind === 'upgrade') this.hideCoach();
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
        default: {
          const ext = ev as unknown as { type: string; stacks?: number; coreHp?: number;
            coreHpMax?: number; wave?: number; gold?: number };
          if (ext.type === 'corePlatingBought') {
            this.deps.toast(v('platingBought', { n: ext.coreHp ?? 0, n2: ext.coreHpMax ?? 0 }));
          } else if (ext.type === 'overloadBranchChosen') {
            this.deps.toast(v('branchChosen'));
          } else if (ext.type === 'wagerPlaced') {
            this.deps.toast(v('wagerPlacedMsg', { n: ext.wave ?? s.wave }));
          } else if (ext.type === 'firstRunSupply') {
            this.deps.toast(v('firstRunSupplyMsg', { n: ext.gold ?? 0 }));
          }
          break;
        }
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
    const zh = getLanguage() === 'zh';
    const short: Record<number, [string, string]> = {
      1: ['废铁站起来了，守住心脏齿轮', 'Scrap bots are coming — guard the Heartgear'],
    };
    $('story-title').textContent = L(act.title);
    $('story-body').textContent = short[wave] ? short[wave][zh ? 0 : 1]
      : L(act.body).split(/[。.!！]/)[0].slice(0, 34);
    $('story-banner').classList.add('on');
    window.clearTimeout(this.storyTimer);
    this.storyTimer = window.setTimeout(() => this.hideStory(), 3000);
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
      b.innerHTML = `<div class="ev-ic"></div><h3>${esc(L(card.name))}</h3>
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
    this.deps.onSheetChange(true); // r10 图鉴打开也暂停布防倒计时，不打断操作
  }

  private renderCodex(): void {
    const data = this.deps.codexData();
    $('codex-cores').innerHTML = `<span class="gf-ic gf-ic-gear"></span> ${v('cores')}: ${data.cores} · ${data.runs} ${v('statTime') === 'Run time' ? 'runs' : '局'}`;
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
          isU ? `${td.costs[0]}g` : v('lockedAfterRuns', { n: td.unlockRun }), !isU);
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
        row(null, L(u.label), v('lockedAfterRuns', { n: Number(runs) }), done ? 'OK' : '—', !done);
      }
      row(null, v('hardMode'), v('modeLocked'), data.unlocks.includes('difficulty:hard') ? 'OK' : '—', !data.unlocks.includes('difficulty:hard'));
      row(null, v('endlessMode'), v('modeLocked'), data.unlocks.includes('difficulty:endless') ? 'OK' : '—', !data.unlocks.includes('difficulty:endless'));
      row(null, v('overdriveMode'), v('modeLocked'), data.unlocks.includes('difficulty:overdrive') ? 'OK' : '—', !data.unlocks.includes('difficulty:overdrive'));
    } else if (this.codexTab === 'relics') {
      for (const r of RELICS) {
        const owned = data.unlocks.includes(`relic:${r.id}`);
        const equipped = data.equippedRelic === r.id;
        row(null, L(r.name), owned ? `${L(r.desc)} ${v('selectRelic')}` : v('lockedAfterRuns', { n: r.unlockRun }),
          owned ? v('equipped') : '—', !owned,
          owned ? () => { data.onEquipRelic(equipped ? null : r.id); this.renderCodex(); } : undefined);
      }
    } else {
      for (const a of ACHIEVEMENTS) {
        const done = data.achievements.includes(a.id);
        row(null, L(a.name), L(a.desc), done ? 'DONE' : '—', !done);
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
