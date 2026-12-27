// DOM HUD 层：顶栏/开波/捷径门/绝技/营造菜单/塔牌面/机缘牌/续命/图鉴/收局。
// 只读 sim 快照渲染，操作一律 dispatch PlayerAction（经场景层）。
import { getLanguage, t } from '../i18n';
import {
  ACHIEVEMENTS, ENEMIES, EVENT_CARDS, EVOLUTION_COMMON, L, RELICS, RUN_UNLOCKS, STORY_ACTS, TOWERS,
  eventCard, evolutionDisplay, isBuildable, isGateCell, towerDisplay,
  type EnemyKind, type PlayerAction, type SimEvent, type SimState, type TowerKind,
} from '../view/contract';
import { keepPhrasesHtml, v } from '../view/strings';
import type { AudioEngine } from './audio';
import {
  CORE_PLATING_CAP, DEFAULT_BALANCE, FIRST_RUN_EARLY_WAVES, FIRST_RUN_GATE_TRIAL_WAVE,
  GLOBAL_OVERCHARGE_CAP, HEARTGEAR_OVERCLOCK_COST, MAPS, OVERCHARGE_CAP,
  OVERLOAD_BRANCH_COST, WAGER_COST, corePlatingCost, evolutionCost,
  firstSpecCost, globalOverchargeCost, isHeatCell, overchargeCost, pathCells, sellRefund,
} from '../sim';
import {
  ACHIEVEMENT_CORE_REWARD, LEFTOVER_CORE_CAP, META_CATALOG, RELIC_SLOT2_PRICE,
  collectionCount, leftoverCores, metaItem,
} from './meta';

// 扩展状态字段（contract SimState 已含 corePlating/overloadBranch/wagerWave/relicIds/升格计数；
 // useResonance/evolve/工坊动作已正式入 contract PlayerAction，不再 cast）
interface ExtState {
  firstRun?: boolean; resonancePending?: boolean;
}

export interface HudDeps {
  dispatch(action: PlayerAction): SimEvent[];
  getState(): SimState | null;
  showRange(col: number, row: number, range: number | null): void;
  showSelection(col: number | null, row?: number): void;
  showInvalidCell?(col: number, row: number): void; // r17 棋盘无效态：红叉抖动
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
    unlocks: string[]; achievements: string[]; cores: number; runs: number; bestWave: number;
    equippedRelic: string | null; onEquipRelic(id: string | null): void;
    equippedRelic2: string | null; relicSlot2Unlocked: boolean;
    onEquipRelic2(id: string | null): void;
    achievementCoresClaimed: string[];
    /** 枢币铺子购买（main 扣枢币/写存档/自转佩带或选图）；ok=false 时 msg 是原因。 */
    onBuyUnlock(id: string): { ok: boolean; msg: string };
    onBuyRelicSlot2(): { ok: boolean; msg: string };
  };
}

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const fmtRange = (n: number): string => getLanguage() === 'zh'
  ? `${['零','一','二','三','四','五','六'][Math.floor(n)] ?? Math.floor(n)}格${n % 1 >= 0.35 && n % 1 < 0.85 ? '半' : n % 1 >= 0.85 ? '余' : ''}`
  : `${n}`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export class Hud {
  private selectedCell: [number, number] | null = null;
  private selectedTowerId: number | null = null;
  private aimArmed = false;
  private airdropsLeft = 2;
  private secondTowerHintShown = false;
  private wave1GateWarned = false; // r18 首波不足2塔开闸先拦一次
  private storyShownFor = new Set<number>();
  private storyTimer = 0;
  private bannerTimer = 0;
  private hintStage = 0;
  private codexTab = 'shop';
  private lastGold = -1;
  private overflowHintWave = -1;
  private sheetKey = ''; // 防金币变化时牌面重建吞点击（第四轮）
  private workshopOpen = false;
  private workshopBtn: HTMLButtonElement | null = null;
  // r10 一指快花 + 绝学可达提示（右侧常驻栏，战斗/布防都在，不挡棋盘中心）
  private quickBtn: HTMLButtonElement | null = null;
  private specBtn: HTMLButtonElement | null = null;
  private evolveBtn: HTMLButtonElement | null = null;
  private quickKey = '';
  private specKey = '';
  private evolveKey = '';
  private specTarget: { id: number; col: number; row: number } | null = null;
  private evolveTarget: { id: number; col: number; row: number } | null = null;
  private pinnedEvolveId: number | null = null; // 升格目标牌钉住：牌面显示谁，点开就是谁，不随金币/投入重算跳变
  private gatePaid = { A: false, B: false };
  // 压力/翻盘/收局追赶（表现层本地跟踪，sim 新字段可选链优先）
  private desperateClears = 0;
  private enhancingSettlement = false; // 首次开门付费、重开不收金（sim gatePaid 未进快照，事件跟踪）
  private nextSpecFree = false; // 黑市机件：下一座绝学不收金（sim mods 未进快照，事件跟踪）
  private sellRateOverride: number | null = null; // 黑市机件：卖塔返还 40%
  // 可发现性修复（2026-12-24 老k真人判定：设计存在但玩家不知道）
  private dockKey = '';
  private lastResCharges = -1; // 共鸣牌张数跟踪：增张即演飞牌（事件/状态双路去重）
  private resCelebratedAt = 0;
  private resPromptWave = -1; // 深压「现在放」提示音每波只响一次
  private resCoachTimer = 0;
  private coachKind: 'upgrade' | 'skill' | 'spec' | null = null;
  // 战斗抽屉自转收起: 打开/触摸时刻(宽限防误关正在点的牌面)、引导本波抑制、收起提示只演一次
  private sheetOpenedAt = 0;
  private sheetTouchedAt = 0;
  private sheetWasOpen = false;
  private coachShownAt = 0;
  private coachSuppressedWave = -1;
  private introHintUntil = 0; // r17 波次构成提示优先于教练卡，先读完再教进阶
  private autoCollapseHintShown = false;
  private coachShown = new Set<string>();
  private pendingHint: { text: string; ms: number } | null = null;
  private hintTimer = 0;
  private coachTimer = 0;
  private coachAutoHiddenKind: string | null = null;
  private coachAutoHiddenUntil = 0; // 浮条排队：教程卡在场时提示/精锐浮条后到
  private leaksThisWave = 0; // r9 本波漏敌数：漏敌波不报守住
  private introShownRun = new Set<string>(); // 本局已演过（买不起时不循环刷屏，买得起再演）
  private coachDone: Record<string, boolean> = (() => {
    try { return JSON.parse(localStorage.getItem('gearforge-defense:coach') || '{}'); }
    catch { return {}; }
  })();

  constructor(private deps: HudDeps) {
    // r7 视觉修正样式（不改 index.html）：横幅置顶、剧情条克制、工坊打开时召唤钮让开标题、加载进度条
    const style = document.createElement('style');
    style.textContent = `
      #wave-banner{z-index:40;background:rgba(20,14,8,.55);border:1px solid rgba(255,215,93,.5);
        border-radius:999px;padding:6px 26px;top:21%}
      #story-banner{top:54px;width:min(430px,92vw);padding:5px 14px;background:rgba(26,20,14,.78)}
      #story-title{display:inline;font-size:14px;margin-right:8px}
      #story-body{display:inline;font-size:12px}
      #hint-bar{font-size:13.5px}
      /* r9：工坊牌面悬浮在底部钮排上方，与淬火/工坊/召唤钮零重叠、同屏一指可达 */
      #bottom-bar{z-index:18}
      #hud.workshop-open #build-sheet{bottom:calc(112px + env(safe-area-inset-bottom));
        width:min(680px,86vw)}
      #hud.workshop-open #next-wave-btn{transform:none}
      #hud.workshop-open #next-wave-btn:active{transform:translateY(3px)}
      #hud.workshop-open #hint-bar{left:auto;right:12px;transform:none;max-width:min(300px,34vw)}
      #hud.workshop-open .build-card{padding:4px 8px 5px}
      #hud.workshop-open .build-card .nm{font-size:14px;line-height:1.25}
      #hud.workshop-open .build-card .cost{font-size:14px;line-height:1.2}
      #hud.workshop-open .ws-icon{width:28px;height:28px;filter:brightness(1.22) saturate(1.12)}
      #hud.workshop-open .build-card .ds{min-height:0;font-size:11px;line-height:1.32;text-wrap:pretty}
      /* r9：金币>=500 淬火+工坊双脉冲 */
      /* 脉冲只动光晕不动 transform：钮位置恒定，真人/自动点击都不漂移 */
      #workshop-btn.urge,#workshop-btn.ready,#global-oc-btn.urge{animation:spendPulse 1s ease-in-out infinite;border-color:var(--brass-hi)}
      @keyframes spendPulse{50%{box-shadow:0 0 26px rgba(255,215,93,1),inset 0 0 12px rgba(255,215,93,.55)}}
      /* r9：自动召唤前 3 秒警告脉冲（开任意牌面即暂停取消） */
      #next-wave-btn.warn{animation:warnPulse .55s ease-in-out infinite}
      @keyframes warnPulse{50%{box-shadow:0 4px 0 #6b4a12,0 0 32px rgba(255,90,71,1)}}
      /* r10 快花栏：绝技排正上方右侧纵排，脉冲只动光晕不漂移；牌面打开时让开 */
      #spend-rail{position:absolute;right:12px;bottom:100px;z-index:19;display:flex;
        flex-direction:column;gap:8px;align-items:flex-end;pointer-events:none}
      #hud.sheet-open #spend-rail{display:none}
      .spend-pill,.dock-btn,#codex-hud-btn,#coach-go,#coach-skip,.shop-buy{min-height:44px}
      #coach-skip{min-width:44px}
      #evolve-ready-btn{background:linear-gradient(180deg,#ffe9b0,#f0a832);border-color:#fff3d6;
        box-shadow:0 4px 0 #8a5a10,0 10px 24px rgba(0,0,0,.55)}
      .spend-pill{pointer-events:auto;display:none;text-align:left;cursor:pointer;
        border-radius:16px;padding:9px 16px 8px;font-weight:900;line-height:1.2;
        color:#241a08;background:linear-gradient(180deg,#ffd75d,#d9a441);
        border:2px solid #ffe9b0;box-shadow:0 4px 0 #6b4a12,0 10px 24px rgba(0,0,0,.55);
        animation:spendPulse 1s ease-in-out infinite;max-width:min(360px,calc(100vw - 24px))}
      .spend-pill.on{display:block}
      .spend-pill:active{transform:translateY(3px)}
      /* pill 文字允许换行，绝不 nowrap 截断（升格目标牌右缘截断教训） */
      .spend-pill .sp-main{font-size:19px;display:block;white-space:normal;overflow-wrap:break-word;line-height:1.25}
      .spend-pill .sp-sub{font-size:12px;font-weight:800;display:block;white-space:normal;
        overflow-wrap:break-word;line-height:1.35;margin-top:2px}
      #spec-ready-btn{background:linear-gradient(180deg,#ffe9b0,#e8a13c);border-color:#fff3d6;
        box-shadow:0 4px 0 #8a5a10,0 10px 24px rgba(0,0,0,.55)}
      @media (max-width:560px){#spend-rail{right:6px;left:auto;bottom:calc(200px + env(safe-area-inset-bottom));align-items:flex-end}
        .spend-pill{padding:7px 11px 6px;max-width:min(62vw,360px)}
        /* 快花牌在场时提示/吐司缩到左侧，不与牌叠压、不压 dock */
        #hud:has(.spend-pill.on) #hint-bar{max-width:34vw}
        body:has(.spend-pill.on) #toast{max-width:34vw}
        .spend-pill .sp-main{font-size:15px}.spend-pill .sp-sub{font-size:11px}}

      /* 可发现性：常驻三入口 dock（建塔/进阶/绝技）+ 红点 */
      #spend-dock{position:absolute;left:12px;bottom:100px;z-index:19;display:flex;flex-direction:column;gap:8px;pointer-events:none}
      #hud.sheet-open #spend-dock{display:none}
      .dock-btn{pointer-events:auto;position:relative;text-align:left;cursor:pointer;border-radius:16px;
        padding:8px 14px 7px 12px;font-weight:900;line-height:1.2;color:var(--ink);
        background:rgba(26,20,14,.92);border:2px solid var(--panel-line);
        box-shadow:0 4px 0 rgba(0,0,0,.45),0 10px 24px rgba(0,0,0,.5);max-width:min(300px,62vw)}
      .dock-btn .dk-main{font-size:17px;display:block;white-space:normal;overflow-wrap:break-word}
      .dock-btn .dk-sub{font-size:11.5px;font-weight:800;color:var(--ink-dim);display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .dock-btn.ready{border-color:var(--brass-hi);animation:spendPulse 1.1s ease-in-out infinite}
      .dock-btn.ready .dk-sub{color:var(--brass-hi)}
      .dock-btn .dot{position:absolute;top:-6px;right:-6px;width:16px;height:16px;border-radius:50%;
        background:linear-gradient(180deg,#ecd28a,#c99a3f);border:1px solid #ffe9b0;display:none;box-shadow:0 2px 8px rgba(0,0,0,.5)}
      .dock-btn.ready .dot{display:block}
      .skill-btn.has-dot::after{content:'';position:absolute;top:2px;right:2px;width:14px;height:14px;
        border-radius:50%;background:#ff3b30;border:2px solid #fff;z-index:3}
      #gold-canbuy{position:absolute;left:12px;top:58px;z-index:28;pointer-events:none;
        background:rgba(26,20,14,.88);border:1px solid var(--panel-line);border-radius:999px;
        padding:5px 13px;font-size:12.5px;font-weight:900;color:var(--brass-hi);white-space:nowrap;
        max-width:min(640px,92vw);overflow:hidden;text-overflow:ellipsis;
        min-height:44px;display:flex;align-items:center}
      #codex-hud-btn{position:absolute;left:12px;top:108px;z-index:28;pointer-events:auto;cursor:pointer;
        background:rgba(26,20,14,.88);border:1px solid var(--panel-line);border-radius:999px;
        padding:6px 13px;font-size:12.5px;font-weight:900;color:var(--ink);white-space:nowrap}
      #codex-hud-btn b{color:var(--good)}
      #coach-card{position:absolute;left:12px;bottom:calc(100px + env(safe-area-inset-bottom));z-index:26;
        width:min(400px,calc(100vw - 24px));max-height:36dvh;overflow-y:auto;
        background:linear-gradient(180deg,rgba(58,40,18,.94),rgba(36,23,8,.94));
        border:2px solid var(--brass-hi);border-radius:18px;padding:12px 16px 10px;text-align:center;
        box-shadow:0 0 34px rgba(255,215,93,.45),0 18px 44px rgba(0,0,0,.75);display:none;pointer-events:auto}
      #coach-card.on{display:block;animation:coachIn .3s ease-out}
      @keyframes coachIn{from{transform:translateY(16px) scale(.96);opacity:0}}
      /* 引导卡占 dock 位时 dock 让开，避免叠压；引导钮本身就是入口 */
      #hud:has(#coach-card.on) #spend-dock{visibility:hidden}
      /* 事件抽屉打开时 dock/快花栏让开，不被抽屉半盖 */
      body:has(#event-overlay.on) #spend-dock,body:has(#event-overlay.on) #spend-rail{visibility:hidden}
      #coach-title{font-family:var(--display);font-size:23px;color:var(--brass-hi);line-height:1.2}
      #coach-body{font-size:14px;font-weight:700;line-height:1.5;margin:6px 0 11px}
      #coach-go{font-size:17px;font-weight:900;color:#241a08;padding:10px 30px;border:none;border-radius:999px;
        background:linear-gradient(180deg,#ffe9b0,#e8a13c);box-shadow:0 4px 0 #8a5a10;cursor:pointer;
        animation:spendPulse 1s ease-in-out infinite}
      #coach-skip{font-size:13px;font-weight:800;color:var(--ink-dim);background:none;border:none;
        margin-left:12px;cursor:pointer;padding:10px 6px}
      .act-btn.coach-pulse{animation:spendPulse .9s ease-in-out infinite;outline:2px solid var(--brass-hi)}
      #build-note{font-size:12.5px;font-weight:800;color:var(--good);margin:-4px 0 9px}
      /* 手机：dock 三入口横排一行（底栏两行上方），rail 在 dock 上方右侧，互不叠压；
         顶行2 空投左/图鉴右，行3 金币能买什么整宽，剧情条行4、共鸣 chip 在时剧情下移一行 */
      @media (max-width:560px){
        #spend-dock{left:6px;right:6px;bottom:142px;flex-direction:row;gap:6px}
        .dock-btn{flex:1 1 0;min-width:0;max-width:none;padding:6px 8px 5px}
        .dock-btn .dk-main{font-size:13px}.dock-btn .dk-sub{font-size:10px}
        #gold-canbuy{top:100px;left:6px;right:6px;max-width:none;font-size:11px;padding:4px 9px}
        #codex-hud-btn{top:56px;right:6px;left:auto;font-size:11px;padding:5px 9px;
          min-height:44px;display:flex;align-items:center}
        #story-banner{top:148px;width:94vw}
        #hud:has(#resonance-chip.on) #story-banner{top:198px}
        #bottom-bar{z-index:14}
        #hud.workshop-open #bottom-bar{z-index:18}
        /* 牌面打开不藏金币入口/共鸣红条/图鉴：抽屉在左下，顶栏入口照常可见可点 */
        #codex-hud-btn{gap:5px}
        #hud.sheet-open #hint-bar{display:none}
        #coach-card{left:6px;bottom:calc(142px + env(safe-area-inset-bottom));
          width:min(73vw,400px);padding:10px 12px 8px}#coach-title{font-size:19px}
        #coach-body{font-size:12.5px}#build-note{font-size:11px;overflow-wrap:break-word}
        #hud.workshop-open #build-sheet{bottom:calc(178px + env(safe-area-inset-bottom));
          width:calc(100vw - 12px);max-height:56dvh;overflow-y:auto}
        #hud.workshop-open #hint-bar{display:none}
        #hud.workshop-open .build-card .ds{display:block;-webkit-line-clamp:none;overflow:visible}}
      #workshop-btn{border-radius:18px;width:64px;height:74px}
      .ws-btn-icon{display:block;width:26px;height:26px;margin:4px auto 0;
        background:url(assets/decor-gears.png) center/contain no-repeat}
      .res-btn-icon{display:block;width:24px;height:24px;margin:3px auto 0;
        background:url(assets/particle-star.png) center/contain no-repeat}
      @media (max-width:560px){#workshop-btn{width:auto;height:62px}
        .ws-btn-icon{width:20px;height:20px;margin:2px auto 0}
        .res-btn-icon{width:19px;height:19px;margin:2px auto 0}}
      #resonance-btn{border-radius:18px;width:70px;height:74px}
      #resonance-btn .res-charges{display:block;font-size:16px;font-weight:900;color:var(--brass-hi);line-height:1.1}
      #resonance-btn.ready{border-color:var(--brass-hi);box-shadow:0 0 16px rgba(255,215,93,.85)}
      #resonance-btn.deep{border-color:#ff3b30;animation:deepPulse .55s ease-in-out infinite}
      @keyframes deepPulse{50%{box-shadow:0 0 30px rgba(255,59,48,1),inset 0 0 14px rgba(255,59,48,.7)}}
      #resonance-btn span{white-space:normal;overflow-wrap:break-word}
      #resonance-btn .res-sub{display:block;font-size:10px;font-weight:900;color:var(--good);line-height:1.15}
      #resonance-btn.deep .res-sub{color:#ff8a7a}
      .shop-buy{margin-left:auto;flex:0 0 auto;border:none;border-radius:999px;padding:8px 14px;
        font-weight:900;font-size:13px;color:#241a08;background:linear-gradient(180deg,#ffd75d,#d9a441);
        box-shadow:0 3px 0 #6b4a12}
      .shop-buy:disabled{opacity:.55;box-shadow:none}
      .shop-buy.owned{background:rgba(217,164,65,.18);color:var(--brass-hi);box-shadow:none}
      .codex-head-note{font-size:13px;font-weight:800;color:var(--brass-hi);padding:4px 2px 8px;text-align:left}
      @media (max-width:560px){#resonance-btn{width:auto;height:62px}
        #resonance-btn .res-charges{font-size:13px}#resonance-btn .res-sub{font-size:9px}}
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
      .gf-ic-open{border-radius:50%;background:radial-gradient(circle at 38% 35%,#fff3d6,#e8a13c 55%,#8a5a10);
        box-shadow:0 0 8px rgba(255,215,93,.9);width:13px;height:13px}
      .gf-ic-lock{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M5 10V7.5a3.5 3.5 0 0 1 7 0V10' fill='none' stroke='%23ffd75d' stroke-width='2.2'/%3E%3Crect x='2' y='10' width='20' height='8.5' rx='2' fill='%23d9a441' stroke='%236b4a12' stroke-width='1.3'/%3E%3Cpath d='M2 13.2h20' stroke='%238a5a10' stroke-width='1.1'/%3E%3Ccircle cx='15.5' cy='14.2' r='1.7' fill='%232a1a08'/%3E%3Cpath d='M15.5 15.4v1.8' stroke='%232a1a08' stroke-width='1.7'/%3E%3C/svg%3E")}
      .gf-ic-gift{background-image:url("data:image/svg+xml,%3Csvg%20xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox=%270%200%2024%2024%27%3E%3Cpath%20d=%27M9%204h6l-1.2%203.2c2.8%201%204.7%203.4%204.7%206.3%200%204-2.8%206.5-6.5%206.5S5.5%2017.5%205.5%2013.5c0-2.9%201.9-5.3%204.7-6.3z%27%20fill=%27%23c8402a%27%20stroke=%27%23ffd75d%27%20stroke-width=%271.4%27%2F%3E%3Cpath%20d=%27M8.2%207.4h7.6%27%20stroke=%27%23ffd75d%27%20stroke-width=%272%27%20stroke-linecap=%27round%27%2F%3E%3Ccircle%20cx=%2712%27%20cy=%2713.5%27%20r=%272.6%27%20fill=%27none%27%20stroke=%27%23ffd75d%27%20stroke-width=%271.6%27%2F%3E%3Cpath%20d=%27M10.8%2012.3h2.4v2.4h-2.4z%27%20fill=%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-heart{background-image:url("data:image/svg+xml,%3Csvg%20xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox=%270%200%2024%2024%27%3E%3Cpath%20d=%27M9%203h6M12%203v2%27%20stroke=%27%23ffd75d%27%20stroke-width=%271.8%27%20stroke-linecap=%27round%27%2F%3E%3Cellipse%20cx=%2712%27%20cy=%2711.5%27%20rx=%276.5%27%20ry=%275.5%27%20fill=%27%23c8402a%27%20stroke=%27%23ffd75d%27%20stroke-width=%271.3%27%2F%3E%3Cpath%20d=%27M8.5%206.8c-1.6%203.2-1.6%206.2%200%209.4M15.5%206.8c1.6%203.2%201.6%206.2%200%209.4M12%206v11%27%20fill=%27none%27%20stroke=%27%23ffd75d%27%20stroke-width=%271.1%27%2F%3E%3Cpath%20d=%27M9.5%2017.5h5M12%2017.5V21%27%20stroke=%27%23ffd75d%27%20stroke-width=%271.8%27%20stroke-linecap=%27round%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-bolt{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M13%202%204.5%2013.5H11L9.5%2022%2019%2010h-6.5z%27%20fill%3D%27%23ffd75d%27%20stroke%3D%27%238a5a10%27%20stroke-width%3D%271.2%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-fire{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M12%202c1%204-3%205.5-3%209a3.2%203.2%200%200%200%206.4%200c0-1.2-.5-2.2-1.2-3.2%202.5%201.3%204.3%203.8%204.3%206.7A6.5%206.5%200%200%201%2012%2021a6.5%206.5%200%200%201-6.5-6.5C5.5%208.5%2010.5%206%2012%202z%27%20fill%3D%27%23ff7a3c%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.2%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-check{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712%27%20r%3D%279.5%27%20fill%3D%27%23c8402a%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.6%27%2F%3E%3Cpath%20d%3D%27m8%2012.5%202.6%202.6L16%209.5%27%20fill%3D%27none%27%20stroke%3D%27%23fff3d6%27%20stroke-width%3D%272.6%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-trophy{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M7%204h10v5a5%205%200%200%201-10%200z%27%20fill%3D%27%23ffd75d%27%2F%3E%3Cpath%20d%3D%27M7%205H4a3%203%200%200%200%203.2%204M17%205h3a3%203%200%200%201-3.2%204%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%272%27%2F%3E%3Cpath%20d%3D%27M12%2014v3M8.5%2020h7M10%2017h4l.7%203H9.3z%27%20fill%3D%27%23d9a441%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-map{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M3%206.5%209%204l6%202.5L21%204v13.5L15%2020l-6-2.5L3%2020z%27%20fill%3D%27%23c9a86a%27%20stroke%3D%27%236b4a12%27%20stroke-width%3D%271.4%27%2F%3E%3Cpath%20d%3D%27M9%204v13.5M15%206.5V20%27%20stroke%3D%27%236b4a12%27%20stroke-width%3D%271.4%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-speaker{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M4%2010v4h3.5L13%2019V5L7.5%2010z%27%20fill%3D%27%23ffd75d%27%2F%3E%3Cpath%20d%3D%27M16%209.5a3.6%203.6%200%200%201%200%205M18.5%207a7%207%200%200%201%200%2010%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-mute{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M4%2010v4h3.5L13%2019V5L7.5%2010z%27%20fill%3D%27%23b8a888%27%2F%3E%3Cpath%20d%3D%27m16%209.5%205%205m0-5-5%205%27%20stroke%3D%27%23ff5a47%27%20stroke-width%3D%272.4%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-pause{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Crect%20x%3D%276.5%27%20y%3D%275%27%20width%3D%274%27%20height%3D%2714%27%20rx%3D%271.2%27%20fill%3D%27%23ffd75d%27%2F%3E%3Crect%20x%3D%2713.5%27%20y%3D%275%27%20width%3D%274%27%20height%3D%2714%27%20rx%3D%271.2%27%20fill%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-play{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cpath%20d%3D%27M7%204.5v15l13-7.5z%27%20fill%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")}
      .gf-ic-target{background-image:url("data:image/svg+xml,%3Csvg%20xmlns=%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox=%270%200%2024%2024%27%3E%3Crect%20x=%274%27%20y=%274%27%20width=%2716%27%20height=%2716%27%20rx=%272%27%20fill=%27%23331708%27%20stroke=%27%23d9a441%27%20stroke-width=%271.6%27%2F%3E%3Cpath%20d=%27M8%2016V8h8v8h-5v-4h2.5%27%20fill=%27none%27%20stroke=%27%23ffd75d%27%20stroke-width=%271.8%27%20stroke-linecap=%27square%27%2F%3E%3C%2Fsvg%3E")}
      /* r8 机缘牌：实底衬+高对比，绝不透明压字 */
      #event-overlay{background:linear-gradient(180deg,rgba(8,5,3,0) 52%,rgba(8,5,3,.34))!important}
      #event-title{background:rgba(36,23,8,.92);border:2px solid #d9a441;border-radius:999px;
        padding:5px 20px;color:#ffd75d;font-family:var(--display);font-size:20px;
        box-shadow:0 10px 30px rgba(0,0,0,.75)}
      #event-cards{background:rgba(28,18,8,.9);backdrop-filter:blur(5px);
        border:2px solid rgba(217,164,65,.85);border-radius:18px;
        padding:12px;box-shadow:0 22px 55px rgba(0,0,0,.85)}
      .event-card{background:linear-gradient(180deg,rgba(58,40,18,.94),rgba(36,23,8,.94))!important;
        border:2px solid #d9a441!important;box-shadow:inset 0 1px 0 rgba(255,233,176,.35),0 12px 28px rgba(0,0,0,.7);
        min-height:104px}
      .event-card:hover,.event-card:focus-visible{border-color:#ffd75d!important;filter:brightness(1.14)}
      .event-card h3{color:#ffe9b0!important;font-size:20px!important;text-shadow:0 2px 5px #000}
      .event-card .gain{color:#ffd75d!important;font-size:14px;text-shadow:0 1px 3px #000}
      .event-card .cost{color:#ffc4b8!important;font-size:14px;text-shadow:0 1px 3px #000}
      .event-card .ev-ic{width:28px;height:28px;margin-bottom:5px;
        background:url(assets/decor-gears.png) center/contain no-repeat}
      @media (max-width:560px){.event-card{min-height:92px;padding:9px 10px}
        .event-card h3{font-size:16px!important}
        .event-card .gain,.event-card .cost{font-size:12.5px}
        #event-title{font-size:18px}}
      .build-card{background:rgba(46,32,16,.88)!important}
      .sheet{background:rgba(30,21,12,.9)!important}
      /* 压力可视化：深压红晕脉冲 / 机关枢危急心跳红晕（DOM 层，盖棋盘不盖牌面） */
      #pressure-vignette{position:fixed;inset:0;z-index:11;pointer-events:none;opacity:0;
        transition:opacity .35s;background:radial-gradient(ellipse at center,
        transparent 52%,rgba(255,40,25,.34) 82%,rgba(190,10,5,.72) 100%)}
      #pressure-vignette.deep{opacity:1;animation:pressurePulse 1.15s ease-in-out infinite}
      #pressure-vignette.critical{opacity:1;animation:coreHeartbeat .88s ease-in-out infinite}
      @keyframes pressurePulse{50%{opacity:.45}}
      @keyframes coreHeartbeat{0%,100%{opacity:.55}18%{opacity:1}36%{opacity:.6}52%{opacity:.95}}
      #core-alarm{position:fixed;left:50%;top:92px;transform:translateX(-50%);z-index:21;
        display:none;pointer-events:none;background:rgba(120,10,5,.92);color:#ffe9e0;
        border:2px solid #ff5a47;border-radius:999px;padding:6px 20px;font-weight:900;
        font-size:17px;box-shadow:0 0 28px rgba(255,59,48,.85);white-space:nowrap}
      #core-alarm.on{display:block;animation:coreHeartbeat .88s ease-in-out infinite}
      #hud.core-critical #hud-lives{color:#ff3b30;animation:coreHeartbeat .88s ease-in-out infinite}
      @media (max-width:560px){#core-alarm{top:236px;font-size:14px;padding:5px 14px}}
      /* 收局追赶感：绝境反杀+下一个启封差多少常驻卡 / 新启封大卡 */
      .gf-settle-card{background:linear-gradient(180deg,rgba(90,50,10,.55),rgba(40,24,8,.55));
        border:2px solid var(--brass-hi,#ffd75d);border-radius:16px;padding:9px 13px 11px;margin:5px 0;
        text-align:left;animation:gfCardIn .45s ease-out}
      .gf-settle-card .gf-desperate{font-family:var(--display);font-size:21px;color:#ffb36b;line-height:1.2}
      .gf-settle-card .gf-next{word-break:keep-all;font-size:15.5px;font-weight:900;color:#ffe9b0;margin-top:5px;line-height:1.55;padding:1px 0}
      .gf-settle-card .gf-track{height:10px;border-radius:999px;background:rgba(255,215,93,.18);
        border:1px solid rgba(255,215,93,.55);margin-top:7px;overflow:hidden}
      .gf-settle-card .gf-fill{height:100%;background:linear-gradient(90deg,#c8402a,#ffd75d);
        border-radius:999px;transition:width .6s ease-out}
      .gf-unlock-big{animation:gfCardIn .55s ease-out;box-shadow:0 0 34px rgba(255,215,93,.55);
        transform-origin:center}
      .gf-unlock-big>div:first-child{font-size:26px!important}
      @keyframes gfCardIn{from{opacity:0;transform:scale(.92) translateY(10px)}}
      #settlement-body{overflow-y:auto;max-height:calc(100dvh - 196px);scrollbar-width:thin}
      /* HUD 密度：顶栏只留图标+数字；金币条可点直达工坊（金币用途入口不砍） */
      .hud-stat .lbl{display:none}
      #gold-canbuy{pointer-events:auto;cursor:pointer}
      /* 共鸣牌可发现性：得牌飞牌卡 + 首次气泡 + 深压提示条可点 */
      #resonance-chip{pointer-events:auto;cursor:pointer}
      #resonance-chip.on{display:flex;align-items:center;justify-content:center;min-height:44px}
      #resonance-chip.urge{background:rgba(140,25,10,.94);border:2px solid #ff8a7a;color:#ffe9e0;
        font-size:16px;padding:7px 20px;animation:resUrge .55s ease-in-out infinite}
      @keyframes resUrge{50%{box-shadow:0 0 34px rgba(255,59,48,1),inset 0 0 14px rgba(255,59,48,.65)}} /* 只动光晕不漂移，点击目标恒定 */
      #resonance-btn.dim{opacity:.55}
      #resonance-btn.pop{animation:resPop .45s ease-out}
      @keyframes resPop{35%{transform:scale(1.22);box-shadow:0 0 34px rgba(255,215,93,1)}}
      #res-card-fly{position:fixed;right:104px;bottom:calc(118px + env(safe-area-inset-bottom));
        z-index:45;pointer-events:none;max-width:min(360px,72vw);
        transform:translate(50%,50%);text-align:center;padding:13px 24px 11px;border-radius:18px;
        background:linear-gradient(180deg,#5a2a12,#331708);border:3px solid #ffd75d;
        box-shadow:0 0 44px rgba(255,180,80,.85),0 18px 44px rgba(0,0,0,.8)}
      #res-card-fly .rc-main{font-family:var(--display);font-size:30px;color:#ffe9b0;line-height:1.15}
      @media (max-width:560px){#res-card-fly{right:76px;bottom:calc(214px + env(safe-area-inset-bottom))}
        #res-card-fly .rc-main{font-size:24px}}
      #res-card-fly .rc-sub{font-size:15px;font-weight:900;color:#ffd75d;margin-top:3px}
      #res-coach{position:fixed;z-index:44;pointer-events:none;display:none;transform:translateX(-50%);
        background:linear-gradient(180deg,#3a2812,#241708);border:2px solid var(--brass-hi);
        border-radius:14px;padding:8px 16px;font-size:15px;font-weight:900;color:#ffe9b0;
        box-shadow:0 0 28px rgba(255,215,93,.6),0 12px 30px rgba(0,0,0,.7);white-space:nowrap;
        animation:resCoachBob .7s ease-in-out infinite}
      #res-coach.on{display:block}
      #res-coach::after{content:'';position:absolute;left:50%;bottom:-9px;transform:translateX(-50%);
        border:5px solid transparent;border-top:6px solid var(--brass-hi);border-bottom:none}
      @keyframes resCoachBob{50%{margin-top:-5px}}
      body:has(#resonance-chip.urge) #core-alarm{top:106px}
      @media (max-width:560px){#resonance-chip.urge{font-size:14px;padding:6px 14px}
        body:has(#resonance-chip.urge) #core-alarm{top:236px}}
      /* 战斗交战中抽屉收窄: 建塔/塔/工坊/引导先变窄不压棋盘, 宽限后自动收起(见 autoCollapseDrawers);
         共鸣红条/金币入口/图鉴 z-index 在抽屉之上, 收窄后照常可点 */
      /* 收窄即时生效不做 width 过渡: 交战瞬间就要让出棋盘, 过渡只会拖泥带水 */
      #hud.combat-engaged .sheet{width:min(560px,58vw);max-height:min(34dvh,300px)}
      #hud.combat-engaged #coach-card{width:min(340px,58vw);max-height:30dvh}
      @media (max-width:560px){
        #hud.combat-engaged .sheet{width:min(62vw,calc(100vw - 12px));max-height:32dvh;
          bottom:calc(152px + env(safe-area-inset-bottom))}
        #hud.combat-engaged.workshop-open #build-sheet{width:min(80vw,calc(100vw - 12px));max-height:40dvh}
        #hud.combat-engaged #coach-card{width:min(62vw,340px);max-height:28dvh}
        /* 牌面打开时 toast 抬到抽屉上方左侧槽, 与抽屉/底栏零重叠(提示同口径) */
        body:has(#hud.sheet-open) #toast{bottom:calc(150px + 38dvh + env(safe-area-inset-bottom));
          max-width:min(62vw,340px)}}
      /* 首屏减负渐进露出：0=只建塔+召唤 1=+进阶 2=第1波战斗+绝技 3=第二波起全露 */
      #hud[data-stage="0"] #dock-upgrade-btn,#hud[data-stage="0"] #dock-skill-btn,
      #hud[data-stage="0"] #gate-btns,#hud[data-stage="0"] #skill-btns,
      #hud[data-stage="0"] #airdrop-btn,#hud[data-stage="0"] #codex-hud-btn,
      #hud[data-stage="0"] #spend-rail,
      #hud[data-stage="1"] #dock-skill-btn,#hud[data-stage="1"] #gate-btns,
      #hud[data-stage="1"] #skill-btns,#hud[data-stage="1"] #airdrop-btn,
      #hud[data-stage="1"] #codex-hud-btn,#hud[data-stage="1"] #spend-rail,
      #hud[data-stage="2"] #gate-btns,#hud[data-stage="2"] #global-oc-btn,
      #hud[data-stage="2"] #workshop-btn,
      #hud[data-stage="2"] #resonance-btn,#hud[data-stage="2"] #airdrop-btn,
      #hud[data-stage="2"] #codex-hud-btn{display:none!important}
      #hud[data-stage="0"] #bottom-bar,#hud[data-stage="1"] #bottom-bar{justify-content:center}
      @media (max-width:560px){
        #hud[data-stage="0"] #spend-dock{right:auto;width:min(230px,64vw)}
        #hud[data-stage="1"] #spend-dock{right:auto;width:min(330px,86vw)}}
      /* r4 分波次引入：2a=甲乙门+全塔淬火 2b=+雷符+工坊 3a=+共鸣+补给+图鉴 3=全露 */
      #hud[data-stage="2a"] #skill-arc-btn,#hud[data-stage="2a"] #workshop-btn,
      #hud[data-stage="2a"] #resonance-btn,#hud[data-stage="2a"] #airdrop-btn,
      #hud[data-stage="2a"] #codex-hud-btn,
      #hud[data-stage="2b"] #resonance-btn,#hud[data-stage="2b"] #airdrop-btn,
      #hud[data-stage="2b"] #codex-hud-btn{display:none!important}
      /* r4 红点带文字理由；无理由的红点去掉（靠边框脉冲+副行文字） */
      .dock-btn .dot{width:auto;height:auto;border-radius:3px 12px 3px 12px;padding:1px 8px;font-size:10.5px;
        font-weight:900;color:#33230a;top:-9px;right:-4px;line-height:1.4;white-space:nowrap}
      .skill-btn.has-dot::after{display:none}
      /* r4 图标不跨系统复用：疾驰=火、雷符=符、工坊=锤、全塔=鼓、共鸣=铃、机缘=卷 */
      .gf-ic-flame-lg,.gf-ic-talisman{display:block;width:27px;height:27px;margin:4px auto 0;background:center/contain no-repeat}
      .gf-ic-flame-lg{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 2c1 4-3 5.5-3 9a3.2 3.2 0 0 0 6.4 0c0-1.2-.5-2.2-1.2-3.2 2.5 1.3 4.3 3.8 4.3 6.7A6.5 6.5 0 0 1 12 21a6.5 6.5 0 0 1-6.5-6.5C5.5 8.5 10.5 6 12 2z' fill='%23ff7a3c' stroke='%23ffd75d' stroke-width='1.2'/%3E%3C/svg%3E")}
      .gf-ic-talisman{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect x='7' y='2.5' width='10' height='19' rx='1.5' fill='%23f2c14e' stroke='%238a5a10' stroke-width='1.4'/%3E%3Cpath d='M13 5 9.5 12H12l-1.5 6L15 10.5h-2.5z' fill='%23c8402a'/%3E%3C/svg%3E")}
      .gf-ic-hammer{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M14 3l7 7-3 3-7-7z' fill='%23d9a441' stroke='%236b4a12' stroke-width='1.3'/%3E%3Cpath d='M11 9l4 4-8.5 8.5a2.1 2.1 0 0 1-3-3z' fill='%238a5a2b' stroke='%235a3a14' stroke-width='1.2'/%3E%3C/svg%3E")}
      .gf-ic-drum{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cellipse cx='12' cy='6' rx='8' ry='3' fill='%23f6ecd7' stroke='%238a5a10' stroke-width='1.4'/%3E%3Cpath d='M4 6v9c0 1.7 3.6 3 8 3s8-1.3 8-3V6c0 1.7-3.6 3-8 3S4 7.7 4 6z' fill='%23c8402a' stroke='%237e2415' stroke-width='1.3'/%3E%3Cpath d='M6 3l4 4M18 3l-4 4' stroke='%23ffd75d' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E")}
      .gf-ic-bell{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 3a6 6 0 0 1 6 6c0 4 1.5 5.5 2.5 6.5h-17C4.5 14.5 6 13 6 9a6 6 0 0 1 6-6z' fill='%23d9a441' stroke='%236b4a12' stroke-width='1.3'/%3E%3Ccircle cx='12' cy='19' r='2.4' fill='%23c8402a'/%3E%3C/svg%3E")}
      .gf-ic-scroll{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect x='5' y='4' width='14' height='16' rx='2' fill='%23f6ecd7' stroke='%238a5a10' stroke-width='1.4'/%3E%3Cpath d='M8.5 8.5h7M8.5 12h7M8.5 15.5h4.5' stroke='%23c8402a' stroke-width='1.8' stroke-linecap='round'/%3E%3C/svg%3E")}
      /* r13 机缘卡图标按卡区分，不再全卡同 crates 图 */
      .gf-ic-flame-lg{background-image:url(assets/icon-skill-overdrive.png)!important}
      .gf-ic-talisman{background-image:url(assets/fx-arc.png)!important}
      #global-oc-btn .gf-ic-drum{width:26px;height:26px;background:url(assets/decor-gears.png) center/contain no-repeat!important}
      .ws-icon.gf-ic{width:40px;height:40px;margin:0 auto}
      .kind-mark{position:absolute;top:4px;left:4px;width:25px;height:25px;border-radius:50%;
        background:rgba(26,18,8,.88);border:1.5px solid #d9a441;display:flex;align-items:center;justify-content:center;z-index:2}
      .kind-mark svg{width:18px;height:18px;fill:none;stroke:#ffe9b0;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
      /* 四塔体型轮廓拉开：连弩窄高、霹雳炮宽扁、冰符瘦高、雷符方正 */
      .build-card[data-kind="rivet"] .tower-thumb{transform:scale(.9,1.06)}
      .build-card[data-kind="mortar"] .tower-thumb{transform:scale(1.13,.9)}
      .build-card[data-kind="cryo"] .tower-thumb{transform:scale(.86,1.13)}
      .build-card[data-kind="tesla"] .tower-thumb{transform:scale(1.02,1.02)}
      .build-card[data-kind="sniper"] .tower-thumb{transform:scale(.92,1.1)}
      .event-card .ev-ic.gf-ic{width:28px;height:28px}
      /* r4 工坊空位补齐：奇数张时末卡横跨两格 */
      #hud.workshop-open #build-cards .build-card:last-child:nth-child(odd){grid-column:span 2}
      /* r4 金币横幅首局后收起成小签 */
      #gold-canbuy.collapsed{max-width:none;width:max-content;opacity:.95}
      #gold-canbuy{gap:9px}
      #gold-canbuy .gb-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      #gold-canbuy .gb-go{flex:0 0 auto;background:linear-gradient(180deg,#ecd28a,#c99a3f);color:#33230a;
        border:1px solid #ffe9b0;border-radius:999px;padding:3px 11px;font-size:12px;font-weight:900;
        box-shadow:0 2px 0 #6b4a12}
      /* r4 续命钮不断词 */
      #revive-btn{white-space:nowrap}
      #revive-overlay .panel{width:min(420px,94vw)}
      .stat-grid span{text-wrap:balance}
      @media (max-width:560px){
        .gf-ic-flame-lg,.gf-ic-talisman{width:20px;height:20px;margin:2px auto 0}
        /* r4 布防底部空耗收起：dock/提示贴召唤钮，棋盘下移贴合（见 GameScene oy） */
        #hud[data-stage="0"] #spend-dock,#hud[data-stage="1"] #spend-dock{bottom:calc(84px + env(safe-area-inset-bottom))}
        #hud[data-stage="0"] #hint-bar,#hud[data-stage="1"] #hint-bar{bottom:calc(150px + env(safe-area-inset-bottom))}
      }

      /* ===== r8 盲判改单 ===== */
      .keep{white-space:nowrap}
      .gate-btn small{white-space:nowrap;font-size:10px}
      #global-oc-btn .oc-stacks{display:inline}
      #global-oc-btn .oc-cost{display:inline;margin-left:3px}
      #wave-banner{background:rgba(26,20,14,.82)}
      /* 浮条：半透明、可关、不遮面板标题（牌面打开时排队，见 showHint/toast） */
      #hint-bar{background:rgba(26,20,14,.82);pointer-events:auto;padding-right:36px}
      #hint-close{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:28px;height:28px;
        min-height:28px;border-radius:50%;border:1px solid var(--panel-line);background:rgba(0,0,0,.35);
        color:var(--ink);font-size:13px;line-height:1;padding:0}
      #toast{background:rgba(26,20,14,.86);pointer-events:auto;cursor:pointer}
      #story-banner{background:rgba(26,20,14,.8)}
      #gold-canbuy{background:rgba(26,20,14,.82)}
      #hud.sheet-open #gold-canbuy,#hud.sheet-open #codex-hud-btn{opacity:.55}
      /* 教程卡：收小、半透明、右上角可关，不挡整片棋盘 */
      #coach-card{width:min(340px,74vw);padding:10px 14px 8px;
        background:linear-gradient(180deg,rgba(58,40,18,.9),rgba(36,23,8,.9))}
      #coach-title{font-size:20px}#coach-body{font-size:13px;margin:4px 0 8px}
      #coach-x{position:absolute;right:6px;top:6px;width:30px;height:30px;min-height:30px;border-radius:50%;
        border:1px solid var(--panel-line);background:rgba(0,0,0,.35);color:var(--ink);font-size:14px;padding:0}
      /* 战斗五圆钮：一字注徽章拉开辨识 */
      .skill-btn .one-note{position:absolute;left:3px;top:3px;z-index:3;width:19px;height:19px;border-radius:50%;
        background:linear-gradient(180deg,#ecd28a,#c99a3f);color:#33230a;border:1px solid #ffe9b0;
        font-size:11px;font-weight:900;line-height:18px;text-align:center;padding:0}
      .skill-btn span{white-space:normal;overflow-wrap:break-word}
      #resonance-btn .res-sub{white-space:normal}
      .dock-btn .dk-sub{white-space:normal;overflow:visible;text-overflow:clip}
      /* 掌柜荐移至卡底，不遮塔图 */
      .build-card .rec-tag{margin:4px auto 0}
      /* 连弩/霹雳炮武器签：弩臂箭矢 vs 炮口炮弹，大而分明 */
      .weapon-mark{position:absolute;right:2px;top:30px;z-index:2;width:34px;height:34px;border-radius:50%;
        background:radial-gradient(circle at 38% 32%,#4a3319,#241708);border:2px solid #d9a441;
        display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(0,0,0,.55)}
      .weapon-mark svg{width:27px;height:27px}
      .kind-mark{width:auto;min-width:34px;height:27px;padding:1px 9px 1px 4px}
      .kind-mark svg{width:21px;height:21px}
      .build-card[data-kind="cryo"] .kind-mark{background:radial-gradient(circle at 38% 32%,#1d4a66,#0e2438);border-color:#9fd8ff}
      .build-card[data-kind="tesla"] .kind-mark{background:radial-gradient(circle at 38% 32%,#5a3a7a,#2c1a44);border-color:#ffd75d}
      .build-card[data-kind="rivet"] .kind-mark{background:radial-gradient(circle at 38% 32%,#6a3a1a,#331708)}
      .build-card[data-kind="mortar"] .kind-mark{background:radial-gradient(circle at 38% 32%,#4a4a52,#1c1c22);border-color:#e8c476}
      /* 全站图标古风立绘化：铜盘衬底+投影，替扁平黄线 */
      .ws-icon.gf-ic,.codex-row .gf-ic,.howto-ic{
        background-color:#3a2812;box-shadow:inset 0 0 18px rgba(255,215,93,.28),inset 0 1px 0 rgba(255,233,176,.4),0 4px 10px rgba(0,0,0,.5);
        border:2px solid rgba(217,164,65,.75);border-radius:14px;
        filter:drop-shadow(0 2px 3px rgba(0,0,0,.45)) saturate(1.15)}
      .ws-icon.gf-ic{background-size:76%!important;background-position:center!important}
      .codex-row .gf-ic{background-size:76%!important;background-position:center!important}
      .howto-ic{background-size:76%!important;background-position:center!important}
      .howto-hero .howto-ic{background-size:auto 40px!important}
      /* 图鉴底行：滚动渐隐+留白，末行不被收起半遮 */
      #codex-body{padding-bottom:40px;scroll-padding-bottom:40px;
        -webkit-mask-image:linear-gradient(180deg,#000 calc(100% - 30px),transparent);
        mask-image:linear-gradient(180deg,#000 calc(100% - 30px),transparent)}
      /* 须知/调理/局式空面板按内容收高 */
      #howto-body{flex:0 1 auto;max-height:54dvh;padding-bottom:6px}
      #howto-overlay .panel{justify-content:flex-start}
      .howto-row{padding:5px 2px}
      #codex-body{flex:0 1 auto}
      #howto-overlay .panel,#settings-overlay .panel,#mode-overlay .panel{height:fit-content}
      /* 工坊卡收高去空 */
      #hud.workshop-open .build-card{padding:6px 8px}
      #hud.workshop-open .ws-icon{width:38px;height:38px}
      /* 底栏减负：五圆钮+甲乙门行合并缩小 */
      @media (max-width:560px){
        #bottom-bar{padding:5px 5px calc(5px + env(safe-area-inset-bottom));gap:5px}
        .skill-btn{height:54px;flex-basis:66px;width:66px}
        #global-oc-btn,#workshop-btn,#resonance-btn{height:54px}
        .gate-btn{width:56px;height:46px;font-size:13px}
        #next-wave-btn{padding:7px 8px;font-size:15px}
        .skill-btn .one-note{width:17px;height:17px;line-height:16px;font-size:10px}
        .weapon-mark{width:29px;height:29px}.weapon-mark svg{width:23px;height:23px}
        #coach-card{width:min(300px,70vw)}
        #global-oc-btn .oc-stacks{display:inline;font-size:10px;line-height:1.1}
        #global-oc-btn .oc-cost{display:inline;font-size:10px;line-height:1.1;margin-left:2px}
        #global-oc-btn{padding:2px 1px;line-height:1.15}
        #resonance-btn .res-charges{display:inline;font-size:12px;margin-left:3px}
        .skill-btn{overflow:hidden}
      }
      /* 桌面适配：面板居中放大、建塔卡放大、工坊不只占左半、标题钮不压棋盘 */
      @media (min-width:900px){
        .sheet{left:50%;right:auto;width:min(920px,94vw);transform:translate(-50%,130%);
          max-height:min(64dvh,600px)}
        .sheet.on{transform:translate(-50%,0)}
        #hud.workshop-open #build-sheet{left:50%;width:min(920px,94vw)}
        #hud.combat-engaged .sheet{width:min(760px,80vw)}
        #build-cards{gap:12px}
        .build-card{padding:12px 8px}
        .build-card .nm{font-size:16px}
        .build-card .ds{font-size:13px;line-height:1.45}
        .build-card .cost{font-size:16px}
        #build-sheet .build-card .tower-thumb{width:74px!important;height:74px!important;
          background-size:auto 74px!important}
        #hud.workshop-open .build-card .nm{font-size:16px}
        #hud.workshop-open .build-card .ds{font-size:12.5px}
        #hud.workshop-open .ws-icon{width:52px;height:52px}
        .sheet-title{font-size:22px}
        #coach-card{left:calc(50% - var(--board-w,1040px)/2 + 12px);width:min(360px,40vw)}
        #title-overlay{padding-bottom:30px}
        #title-overlay .icon-btn{width:56px;height:56px}
        #kaimo-more-games{margin-bottom:18px!important}
        .panel{font-size:15px}
        #settlement-overlay .settlement-panel{width:min(640px,94vw)}
        .skill-btn{width:66px;height:66px}
        #global-oc-btn,#workshop-btn,#resonance-btn{height:66px}
        .gate-btn{width:70px;height:58px;font-size:14px}
      }

      /* ===== r9 盲判改单 ===== */
      .keep{white-space:nowrap;word-break:keep-all}
      /* 跳行清零：正文合理断行，词组不拆、孤字不成行 */
      #hint-bar,#toast,#coach-body,#coach-title,.dock-btn .dk-main,.dock-btn .dk-sub,
      .spend-pill .sp-main,.spend-pill .sp-sub,#wave-banner,#story-banner,.codex-row .ds,
      .codex-row .nm,#settlement-body,.gf-next,.howto-row>span:last-child,.build-card .ds,
      .build-card .nm,#build-note,.event-card .gain,.event-card .cost,#revive-body,#share-body{
        word-break:keep-all;overflow-wrap:break-word;line-break:strict;text-wrap:pretty}
      #next-wave-btn{white-space:nowrap;word-break:keep-all}
      /* 浮条治理：牌面打开金币条/图鉴钮让开；提示在场剧情条排队；toast 避提示 */
      #hud.sheet-open #gold-canbuy,#hud.sheet-open #codex-hud-btn{opacity:0;pointer-events:none}
      body:has(#hint-bar.on) #story-banner{display:none!important}
      body:has(#hint-bar.on) #toast{bottom:calc(302px + env(safe-area-inset-bottom))}
      body:has(#coach-card.on) #toast{bottom:calc(320px + env(safe-area-inset-bottom))} /* r16 toast 不压教练卡 */
      #toast{z-index:60;max-height:none;overflow:visible}
      #toast.toast-top{top:calc(64px + env(safe-area-inset-top));bottom:auto;left:50%;right:auto;
        transform:translateX(-50%);width:max-content;max-width:min(92vw,440px);text-align:center}
      /* 关闭钮补 ×：CSS 画叉，不靠字体字形（防空白圆） */
      #hint-close,#coach-x{font-size:0!important;color:transparent;position:absolute}
      #hint-close::before,#hint-close::after,#coach-x::before,#coach-x::after{content:'';
        position:absolute;left:50%;top:50%;width:13px;height:2.2px;border-radius:2px;background:var(--ink)}
      #hint-close::before,#coach-x::before{transform:translate(-50%,-50%) rotate(45deg)}
      #hint-close::after,#coach-x::after{transform:translate(-50%,-50%) rotate(-45deg)}
      #coach-card{width:min(320px,72vw)}
      /* 卡面辨识：武器条移开图身、独立成行大而可见，徽章不压名价 */
      .weapon-strip{display:flex;align-items:center;justify-content:center;gap:5px;
        margin:3px auto 2px;padding:2px 6px;border-radius:999px;width:max-content;max-width:100%;
        background:radial-gradient(circle at 38% 32%,#4a3319,#241708);border:1.5px solid #d9a441}
      .weapon-strip svg{width:46px;height:30px;flex:0 0 auto}
      .weapon-strip b{font-size:11px;color:#ffe9b0;line-height:1;white-space:nowrap}
      .build-card[data-kind="cryo"] .weapon-strip{background:radial-gradient(circle at 38% 32%,#1d4a66,#0e2438);border-color:#9fd8ff}
      .build-card[data-kind="tesla"] .weapon-strip{background:radial-gradient(circle at 38% 32%,#5a3a7a,#2c1a44);border-color:#ffd75d}
      .build-card[data-kind="mortar"] .weapon-strip{background:radial-gradient(circle at 38% 32%,#4a4a52,#1c1c22);border-color:#e8c476}
      .build-card .tower-thumb{margin:0 auto}
      /* 滚动粘性标题实底不切半行 */
      .sheet{scroll-padding-top:64px}
      .sheet-head{z-index:8;background:linear-gradient(180deg,#3d2a12,#2b1d0b)!important;
        box-shadow:0 10px 16px rgba(0,0,0,.65)}
      #codex-body,#howto-body,#settlement-body{scroll-padding-bottom:44px}
      @media (max-width:560px){
        .weapon-strip svg{width:38px;height:25px}
        .weapon-strip{padding:1px 5px;gap:3px}
        #gold-canbuy.collapsed{right:auto;width:max-content;max-width:72vw}
        #toast.toast-top{top:calc(58px + env(safe-area-inset-top))}
        body:has(#hint-bar.on) #toast{bottom:calc(302px + env(safe-area-inset-bottom))}
        body:has(#hint-bar.on) #toast.toast-top{bottom:auto}
      }
      @media (min-width:900px){
        .weapon-strip svg{width:56px;height:36px}
        /* 桌面操作区收拢到棋盘列宽：顶栏钮/金币条/图鉴钮不散落全屏 */
        #gold-canbuy{left:calc(50% - var(--board-w,1040px)/2 + 12px)}
        #codex-hud-btn{left:calc(50% - var(--board-w,1040px)/2 + 12px)}
        #airdrop-btn{left:calc(50% - var(--board-w,1040px)/2 + 12px)}
      }
      /* ===== r10 盲判改单（r9b）：K28/K25/K33/K27 ===== */
      /* K33 材质层：宣纸纤维+木纹+描金回纹，双线内框+角饰，脱代码方框感 */
      .panel,.sheet,#coach-card,.event-card{
        background:
          repeating-linear-gradient(91deg,rgba(255,233,176,.022) 0 2px,transparent 2px 17px),
          repeating-linear-gradient(178deg,rgba(0,0,0,.11) 0 1px,transparent 1px 29px),
          repeating-linear-gradient(0deg,rgba(246,236,215,.03) 0 1px,transparent 1px 4px),
          radial-gradient(120% 90% at 50% 0%,rgba(246,236,215,.08),transparent 55%),
          linear-gradient(180deg,#372812,#231708)!important;
        border:2px solid #b98a3e!important;border-radius:14px!important;
        outline:1px solid rgba(255,233,176,.38);outline-offset:-7px;
        box-shadow:inset 0 0 0 1px rgba(58,36,16,.9),inset 0 1px 0 rgba(255,233,176,.4),
          inset 0 -14px 28px rgba(0,0,0,.35),0 18px 44px rgba(0,0,0,.62)}
      .panel{position:relative}
      .panel::before,.panel::after{content:'';position:absolute;width:22px;height:22px;pointer-events:none;z-index:3}
      .panel::before{left:5px;top:5px;border-left:3px solid #e8c476;border-top:3px solid #e8c476;border-radius:8px 0 0 0}
      .panel::after{right:5px;bottom:5px;border-right:3px solid #e8c476;border-bottom:3px solid #e8c476;border-radius:0 0 8px 0}
      .build-card,.event-card,#mode-row .mode-btn,.codex-row{
        background:
          repeating-linear-gradient(93deg,rgba(255,233,176,.025) 0 2px,transparent 2px 15px),
          linear-gradient(180deg,rgba(246,236,215,.07),rgba(0,0,0,.16))!important;
        border:1.5px solid rgba(217,164,65,.55)!important;border-radius:10px!important;
        outline:1px solid rgba(255,233,176,.22);outline-offset:-4px;
        box-shadow:inset 0 1px 0 rgba(255,233,176,.3),0 3px 0 rgba(0,0,0,.4),0 6px 14px rgba(0,0,0,.35)}
      .codex-row{margin-bottom:5px;padding:6px 8px!important}
      /* 药丸降圆角+厚度边框：全站 999 圆角改牌形 */
      .big-btn,.ghost-btn,.mode-btn,.codex-tab,.shop-buy,.act-btn,.dock-btn,.spend-pill,
      .gate-btn,#next-wave-btn,.hud-bar,#airdrop-btn,#gold-canbuy,#codex-hud-btn,
      #resonance-chip,#story-banner,#hint-bar,#toast,#wave-banner,#boss-track,
      .build-card .rec-tag,.dock-btn .dot,.icon-btn .dot,#gold-canbuy .gb-go,
      .weapon-strip,.kind-mark,#coach-go,.howto-more summary,.howto-hero{
        border-radius:11px!important}
      .big-btn,.ghost-btn,.mode-btn,.codex-tab,.shop-buy,.act-btn,#next-wave-btn,#coach-go{
        border:2px solid rgba(255,233,176,.65)!important;
        box-shadow:inset 0 1px 0 rgba(255,255,255,.45),inset 0 -3px 0 rgba(0,0,0,.22),
          0 3px 0 rgba(58,36,16,.9),0 8px 18px rgba(0,0,0,.45)!important}
      .ghost-btn,.mode-btn,.codex-tab{background:
          repeating-linear-gradient(93deg,rgba(255,233,176,.03) 0 2px,transparent 2px 15px),
          linear-gradient(180deg,#3d2c16,#2a1c0c)!important}
      .codex-tab.sel{background:linear-gradient(180deg,#a63a26,#7e2a18)!important;color:#ffe9b0!important;
        border-color:#ffd75d!important}
      .icon-btn{border-radius:15px!important;border:2px solid rgba(217,164,65,.7)!important;
        background:repeating-linear-gradient(93deg,rgba(255,233,176,.03) 0 2px,transparent 2px 13px),
          linear-gradient(180deg,#3d2c16,#241708)!important;
        box-shadow:inset 0 1px 0 rgba(255,233,176,.4),0 3px 0 rgba(0,0,0,.5),0 8px 18px rgba(0,0,0,.45)}
      .icon-btn .icon-label small{display:block;font-size:9px;font-weight:800;color:var(--brass-hi);line-height:1.1}
      .hud-btn{border-radius:12px!important;border:2px solid rgba(217,164,65,.65)!important;
        box-shadow:inset 0 1px 0 rgba(255,233,176,.35),0 3px 0 rgba(0,0,0,.45)}
      .sheet-close,#pause-close-btn,#hint-close,#coach-x{border-radius:10px!important;
        border:2px solid rgba(217,164,65,.6)!important}
      .hud-bar{border:2px solid rgba(217,164,65,.65)!important;
        box-shadow:inset 0 1px 0 rgba(255,233,176,.35),0 4px 14px rgba(0,0,0,.5)}
      /* K25 标签牌朱砂描金（蓝雪花/紫闪电退场） */
      .build-card[data-kind="cryo"] .weapon-strip,.build-card[data-kind="tesla"] .weapon-strip,
      .build-card[data-kind="cryo"] .kind-mark,.build-card[data-kind="tesla"] .kind-mark,
      .weapon-strip,.kind-mark{
        background:linear-gradient(180deg,#8e2a18,#5f1d10)!important;border:1.5px solid #ffd75d!important;
        box-shadow:inset 0 1px 0 rgba(255,233,176,.5),0 3px 8px rgba(0,0,0,.5)}
      .weapon-strip b{color:#ffe9b0!important}
      /* 图标容器同配方：深漆底+描金边+回纹角（容器层统一） */
      .ws-icon.gf-ic,.codex-row .gf-ic,.howto-ic{
        background-color:#2e1f0e!important;border:2px solid rgba(217,164,65,.85)!important;
        border-radius:11px!important;outline:1px solid rgba(255,233,176,.3);outline-offset:-5px;
        box-shadow:inset 0 0 16px rgba(200,64,42,.22),inset 0 1px 0 rgba(255,233,176,.45),0 4px 10px rgba(0,0,0,.5)!important}
      /* K27 图鉴页签一行+列表视口放大 */
      #codex-overlay{padding:8px}
      #codex-overlay .panel{width:min(640px,97vw);max-height:calc(100dvh - 16px);height:calc(100dvh - 16px);
        padding:14px 14px 12px;gap:7px}
      .codex-tabs{display:grid!important;grid-template-columns:repeat(6,1fr);gap:5px;overflow:visible;padding:0}
      .codex-tab{width:100%;padding:8px 1px;font-size:12px;white-space:nowrap;min-height:40px}
      #codex-body{flex:1 1 auto!important;min-height:0;max-height:none}
      .codex-row .gf-ic{width:38px;height:38px;flex-basis:38px}
      @media (min-width:900px){
        #codex-overlay .panel{width:min(780px,94vw);height:min(92dvh,860px)}
        .codex-tab{font-size:14px;padding:9px 2px}
      }
      /* K28/K27 绝技钮牌形：文字完整不贴底裁切，回气秒数改右上小牌 */
      .skill-btn{border-radius:14px!important;overflow:visible!important;
        border:2px solid rgba(217,164,65,.75)!important;
        background:repeating-linear-gradient(93deg,rgba(255,233,176,.03) 0 2px,transparent 2px 13px),
          linear-gradient(180deg,#3d2c16,#241708)!important;
        box-shadow:inset 0 1px 0 rgba(255,233,176,.4),0 3px 0 rgba(0,0,0,.5),0 8px 18px rgba(0,0,0,.45)}
      .skill-btn .cd{inset:auto!important;top:-7px;right:-5px;left:auto;bottom:auto;
        min-width:26px;height:22px;padding:0 5px!important;border-radius:7px;
        background:linear-gradient(180deg,#a63a26,#7e2a18)!important;border:1.5px solid #ffd75d;
        font-size:13px!important;line-height:20px;align-items:center!important;justify-content:center;z-index:4}
      .skill-btn.active .cd{display:none!important}
      .skill-btn span{white-space:nowrap}
      #global-oc-btn .oc-stacks,#global-oc-btn .oc-cost{display:inline!important;font-size:9.5px;line-height:1.15}
      #global-oc-btn .oc-cost{margin-left:2px}
      #resonance-btn .res-charges{display:inline!important;font-size:10px;margin-left:2px}
      #resonance-btn .res-sub{display:inline!important;font-size:9px;margin-left:2px}
      .skill-btn{padding:2px 2px!important}
      #dock-skill-btn{display:none!important} /* 绝技牌与炉火疾驰钮合并，不再双入口占层 */
      /* 桌面底部减层：dock/rail/coach/hint 贴底栏上方一线 */
      @media (min-width:561px){
        #bottom-bar{align-items:stretch;padding:8px 12px calc(8px + env(safe-area-inset-bottom))}
        .skill-btn{width:64px;height:58px}
        #global-oc-btn,#workshop-btn,#resonance-btn{width:70px;height:58px}
        .gate-btn{width:78px;height:58px}
        .gate-btn small{display:block;font-size:11px;white-space:nowrap}
        #next-wave-btn{padding:8px 26px}
        #spend-dock{bottom:calc(82px + env(safe-area-inset-bottom));width:216px;gap:6px}
        .dock-btn{padding:6px 12px 5px;max-width:none}
        .dock-btn .dk-main{font-size:15px}.dock-btn .dk-sub{font-size:11px}
        #spend-rail{bottom:calc(82px + env(safe-area-inset-bottom))}
        #coach-card{bottom:calc(82px + env(safe-area-inset-bottom))}
        #hint-bar{bottom:calc(82px + env(safe-area-inset-bottom))}
        #toast{bottom:calc(82px + env(safe-area-inset-bottom))}
        .sheet{bottom:calc(82px + env(safe-area-inset-bottom))}
        #hud.workshop-open #build-sheet{bottom:calc(82px + env(safe-area-inset-bottom))}
        /* 金币药丸移出棋盘：桌面放左侧装饰带 */
        #gold-canbuy{left:max(8px,calc(50% - var(--board-w,1040px)/2 - 128px));top:64px;
          width:min(120px,calc(50vw - var(--board-w,1040px)/2 - 14px));min-width:86px;
          white-space:normal;height:auto;min-height:44px;padding:7px 10px;font-size:12px;
          flex-wrap:wrap;row-gap:5px}
        #gold-canbuy .gb-text{white-space:normal;overflow:visible;text-overflow:clip;line-height:1.35}
        #gold-canbuy.collapsed{width:min(120px,calc(50vw - var(--board-w,1040px)/2 - 14px))}
        #codex-hud-btn{left:max(8px,calc(50% - var(--board-w,1040px)/2 - 128px));top:128px;
          width:min(120px,calc(50vw - var(--board-w,1040px)/2 - 14px));min-width:86px;
          white-space:normal;text-align:center}
      }
      /* ===== 手机底部预算：dock/门筹码一行(44) + 召唤/绝技一行(58)，总高≤15% ===== */
      @media (max-width:560px){
        #bottom-bar{flex-wrap:nowrap;align-items:stretch;height:calc(64px + env(safe-area-inset-bottom));
          padding:6px 6px calc(6px + env(safe-area-inset-bottom));gap:5px}
        #next-wave-btn{order:1;flex:1 1 auto;min-width:112px;font-size:15px;padding:4px 6px;line-height:1.2}
        #next-wave-btn small{font-size:10.5px;white-space:nowrap}
        #next-wave-btn.hidden{display:none!important} /* 战斗中召唤让位绝技排，不占空行 */
        #skill-btns{order:2;flex:1 1 auto;gap:4px;justify-content:flex-end;min-width:0}
        .skill-btn{flex:1 1 0;min-width:42px;max-width:76px;width:auto;height:52px;padding:1px 1px 3px}
        #global-oc-btn,#workshop-btn,#resonance-btn{width:auto;height:52px}
        .skill-btn .gf-ic-flame-lg,.skill-btn .gf-ic-talisman{width:17px;height:17px;margin:1px auto 0}
        .ws-btn-icon{width:19px;height:19px;margin:2px auto 0}
        .res-btn-icon{width:18px;height:18px;margin:2px auto 0}
        #global-oc-btn .gf-ic-drum{width:19px;height:19px}
        .skill-btn span{font-size:9.5px;line-height:1.15;padding:0 1px}
        .skill-btn .one-note{width:16px;height:16px;line-height:15px;font-size:9.5px;left:2px;top:2px}
        /* 甲乙门筹码：与 dock 同行右侧，280金·多赏整行不截断、不与召唤重叠 */
        #gate-btns{position:absolute;right:6px;bottom:calc(100% + 6px);gap:5px;z-index:19}
        .gate-btn{width:80px;height:44px;min-height:44px;font-size:13px;padding:2px 3px;line-height:1.2;
          white-space:nowrap;border-radius:11px!important}
        .gate-btn small{display:block;font-size:10.5px;margin:0;white-space:nowrap}
        .gate-btn .gf-ic{width:13px;height:13px}
        /* dock 筹码行左侧：建塔/进阶两筹码 */
        #spend-dock{left:6px;right:174px;bottom:calc(70px + env(safe-area-inset-bottom));
          flex-direction:row;gap:5px;width:auto}
        #hud[data-stage="0"] #spend-dock,#hud[data-stage="1"] #spend-dock,
        #hud[data-stage="2"] #spend-dock{right:6px;width:auto;bottom:calc(70px + env(safe-area-inset-bottom))}
        .dock-btn{flex:1 1 0;min-width:0;height:44px;min-height:44px;padding:3px 7px 2px}
        .dock-btn .dk-main{font-size:12.5px;line-height:1.2;white-space:nowrap}
        .dock-btn .dk-sub{font-size:9.5px;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .dock-btn .dot{top:-8px;right:-3px;font-size:9.5px;padding:0 6px}
        /* 提示/教程/快花牌占用筹码行，不再叠第三层 */
        #hint-bar,#hud[data-stage="0"] #hint-bar,#hud[data-stage="1"] #hint-bar{left:6px;right:6px;transform:none;width:auto;max-width:none;
          bottom:calc(70px + env(safe-area-inset-bottom));max-height:44px;min-height:36px;
          font-size:12px;padding:5px 34px 5px 10px;text-align:left}
        #hud:has(#hint-bar.on) #spend-dock,#hud:has(#hint-bar.on) #gate-btns{visibility:hidden}
        body:has(#hint-bar.on) #toast{bottom:calc(120px + env(safe-area-inset-bottom))}
        #coach-card{left:6px;right:6px;width:auto;max-width:none;
          bottom:calc(64px + env(safe-area-inset-bottom));max-height:62px;overflow:hidden;
          padding:5px 40px 5px 12px;text-align:left}
        #hud:has(#coach-card.on) #gate-btns,#hud:has(#coach-card.on) #hint-bar{visibility:hidden}
        #coach-title{display:inline;font-size:15px;margin-right:7px}
        #coach-body{display:inline;font-size:11px;line-height:1.3;margin:0}
        #coach-go{font-size:12.5px;padding:3px 14px;margin-left:8px;min-height:30px}
        #coach-skip{font-size:11px;padding:3px 4px;margin-left:4px;min-height:30px}
        #spend-rail{left:6px;right:6px;bottom:calc(70px + env(safe-area-inset-bottom));
          align-items:stretch}
        .spend-pill{max-width:none;padding:5px 12px 4px;min-height:44px}
        .spend-pill .sp-main{font-size:14px}
        .spend-pill .sp-sub{font-size:10.5px;margin-top:0}
        body:has(.spend-pill.on) #spend-dock,body:has(.spend-pill.on) #gate-btns{visibility:hidden}
        #toast{left:6px;right:auto;bottom:calc(120px + env(safe-area-inset-bottom));
          max-width:min(76vw,340px);max-height:none;font-size:12.5px}
        /* 金币药丸移出棋盘：顶栏第二行、补给与图鉴之间，可收起 */
        #gold-canbuy{top:56px;left:140px;right:104px;width:auto;max-width:none;
          min-height:40px;height:auto;padding:4px 9px;font-size:11px;white-space:normal;
          flex-wrap:wrap;row-gap:3px;column-gap:6px}
        #gold-canbuy .gb-text{white-space:normal;overflow:visible;text-overflow:clip;line-height:1.3}
        #gold-canbuy .gb-go{font-size:11px;padding:2px 8px}
        #gold-canbuy.collapsed{left:140px;right:auto;width:max-content;max-width:calc(100vw - 240px)}
        #hud[data-stage="0"] #gold-canbuy,#hud[data-stage="1"] #gold-canbuy,
        #hud[data-stage="2"] #gold-canbuy{left:6px;right:auto;max-width:72vw}
        #hud[data-stage="0"] #gold-canbuy.collapsed,#hud[data-stage="1"] #gold-canbuy.collapsed,
        #hud[data-stage="2"] #gold-canbuy.collapsed{left:6px;max-width:72vw}
        #airdrop-btn{top:56px;left:6px;max-width:130px;font-size:10.5px;padding:0 7px;white-space:nowrap}
        #codex-hud-btn{top:56px;right:6px;left:auto;max-width:94px;min-height:40px}
        #story-banner{top:104px}
        #hud:has(#resonance-chip.on) #story-banner{top:150px}
        .sheet{bottom:calc(120px + env(safe-area-inset-bottom));max-height:60dvh}
        #hud.workshop-open #build-sheet{bottom:calc(120px + env(safe-area-inset-bottom));max-height:60dvh}
        #hud.combat-engaged .sheet{bottom:calc(120px + env(safe-area-inset-bottom))}
        #event-overlay{padding-bottom:calc(120px + env(safe-area-inset-bottom))}
        .codex-tab{font-size:11px;padding:7px 0;min-height:38px}
        #codex-overlay .panel{padding:12px 10px 10px}
      }
      #start-btn{align-self:center;width:min(280px,78vw);min-width:0}
      .gf-ic-clock,.howto-ic-clock{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M4%2017a8%208%200%200%201%2016%200z%27%20fill%3D%27url%28%23w%29%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.6%27%2F%3E%3Cpath%20d%3D%27M12%2017V8l4.5%206.5z%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.1%27%2F%3E%3Cpath%20d%3D%27M5.5%2013.5l1.8.8M8%2010l1.5%201.3M16%2010l-1.5%201.3M18.5%2013.5l-1.8.8%27%20stroke%3D%27%23ffe9b0%27%20stroke-width%3D%271.4%27%20stroke-linecap%3D%27round%27%2F%3E%3Cpath%20d%3D%27M3%2020h18%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%272.2%27%20stroke-linecap%3D%27round%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2717%27%20r%3D%271.5%27%20fill%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-dice,.howto-ic-dice{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M8%2010V4.5M12%2010V3.5M16%2010V5%27%20stroke%3D%27%23e8c476%27%20stroke-width%3D%272.2%27%20stroke-linecap%3D%27round%27%2F%3E%3Ccircle%20cx%3D%278%27%20cy%3D%274%27%20r%3D%271.5%27%20fill%3D%27%23c8402a%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%273.2%27%20r%3D%271.5%27%20fill%3D%27%23c8402a%27%2F%3E%3Ccircle%20cx%3D%2716%27%20cy%3D%274.6%27%20r%3D%271.5%27%20fill%3D%27%23c8402a%27%2F%3E%3Cpath%20d%3D%27M6.5%2010h11l-1.2%2010H7.7z%27%20fill%3D%27url%28%23w%29%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.6%27%2F%3E%3Cpath%20d%3D%27M6.8%2014h10.4M7.3%2017.5h9.4%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.2%27%20opacity%3D%27.8%27%2F%3E%3Crect%20x%3D%2710.4%27%20y%3D%2712.6%27%20width%3D%273.2%27%20height%3D%273.2%27%20fill%3D%27%23c8402a%27%20stroke%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-crystal,.howto-ic-crystal{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712%27%20r%3D%278.2%27%20fill%3D%27none%27%20stroke%3D%27%237fae9d%27%20stroke-width%3D%274.6%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712%27%20r%3D%278.2%27%20fill%3D%27none%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.2%27%20stroke-dasharray%3D%272.4%202.2%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712%27%20r%3D%273.1%27%20fill%3D%27none%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.8%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712%27%20r%3D%271.1%27%20fill%3D%27%23c8402a%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-scroll,.howto-ic-scroll{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Crect%20x%3D%275%27%20y%3D%276.5%27%20width%3D%2714%27%20height%3D%2711%27%20rx%3D%271%27%20fill%3D%27%23f6ecd7%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.6%27%2F%3E%3Cpath%20d%3D%27M5%206.5v11M19%206.5v11%27%20stroke%3D%27url%28%23w%29%27%20stroke-width%3D%273%27%2F%3E%3Ccircle%20cx%3D%275%27%20cy%3D%275.2%27%20r%3D%271.7%27%20fill%3D%27url%28%23g%29%27%2F%3E%3Ccircle%20cx%3D%2719%27%20cy%3D%275.2%27%20r%3D%271.7%27%20fill%3D%27url%28%23g%29%27%2F%3E%3Ccircle%20cx%3D%275%27%20cy%3D%2718.8%27%20r%3D%271.7%27%20fill%3D%27url%28%23g%29%27%2F%3E%3Ccircle%20cx%3D%2719%27%20cy%3D%2718.8%27%20r%3D%271.7%27%20fill%3D%27url%28%23g%29%27%2F%3E%3Cpath%20d%3D%27M8.5%2010h5M8.5%2013.5h3.5%27%20stroke%3D%27%235a3a14%27%20stroke-width%3D%271.6%27%20stroke-linecap%3D%27round%27%2F%3E%3Crect%20x%3D%2714.6%27%20y%3D%2712.4%27%20width%3D%272.8%27%20height%3D%272.8%27%20fill%3D%27%23c8402a%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-gate,.howto-ic-gate{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M3%206.5L12%203.8l9%202.7-1.6%201.8H4.6z%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.2%27%2F%3E%3Cpath%20d%3D%27M5.5%2011h13%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%272.2%27%2F%3E%3Cpath%20d%3D%27M7%2011v9M17%2011v9%27%20stroke%3D%27url%28%23w%29%27%20stroke-width%3D%273%27%2F%3E%3Cpath%20d%3D%27M7%2014.5h10%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.4%27%2F%3E%3Crect%20x%3D%2710.6%27%20y%3D%278.6%27%20width%3D%272.8%27%20height%3D%272.8%27%20fill%3D%27%23c8402a%27%20stroke%3D%27%23ffd75d%27%2F%3E%3Cpath%20d%3D%27M4%2020.5h16%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-coinup,.howto-ic-coinup{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M6%2020C9%2015%2013%2011%2018%205%27%20fill%3D%27none%27%20stroke%3D%27%23c8402a%27%20stroke-width%3D%271.8%27%2F%3E%3Cg%20fill%3D%27url%28%23g%29%27%20stroke%3D%27%238a5a10%27%20stroke-width%3D%271.2%27%3E%3Ccircle%20cx%3D%277%27%20cy%3D%2717.5%27%20r%3D%273.4%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712%27%20r%3D%273.4%27%2F%3E%3Ccircle%20cx%3D%2717%27%20cy%3D%276.5%27%20r%3D%273.4%27%2F%3E%3C%2Fg%3E%3Cg%20fill%3D%27%235a3a14%27%3E%3Crect%20x%3D%275.9%27%20y%3D%2716.4%27%20width%3D%272.2%27%20height%3D%272.2%27%2F%3E%3Crect%20x%3D%2710.9%27%20y%3D%2710.9%27%20width%3D%272.2%27%20height%3D%272.2%27%2F%3E%3Crect%20x%3D%2715.9%27%20y%3D%275.4%27%20width%3D%272.2%27%20height%3D%272.2%27%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E")!important}
      .gf-ic-shield,.howto-ic-shield{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M12%203l7%202.2V11c0%204.8-2.9%208-7%209.8C7.9%2019%205%2015.8%205%2011V5.2z%27%20fill%3D%27url%28%23w%29%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.7%27%2F%3E%3Cpath%20d%3D%27M7.5%208.5h3v3h3v-3h3M7.5%2015.5h3v-2h3v2h3%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.5%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712%27%20r%3D%272.1%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.2%27%2F%3E%3Cg%20fill%3D%27%23ffe9b0%27%3E%3Ccircle%20cx%3D%277.6%27%20cy%3D%276.4%27%20r%3D%27.9%27%2F%3E%3Ccircle%20cx%3D%2716.4%27%20cy%3D%276.4%27%20r%3D%27.9%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2718.6%27%20r%3D%27.9%27%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E")!important}
      .gf-ic-flame,.howto-ic-flame{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M12%203c.8%203.4-2.6%204.8-2.6%207.6a2.8%202.8%200%200%200%205.6%200c0-1-.4-1.9-1-2.8%202.2%201.2%203.8%203.4%203.8%205.9A5.8%205.8%200%200%201%2012%2020a5.8%205.8%200%200%201-5.8-6.3C6.2%209.2%2010.8%206.8%2012%203z%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.3%27%2F%3E%3Cpath%20d%3D%27M12%2020a3.4%203.4%200%200%201-3.4-3.4c0-2%201.8-3%203.4-5%201.6%202%203.4%203%203.4%205A3.4%203.4%200%200%201%2012%2020z%27%20fill%3D%27%23ffd75d%27%20opacity%3D%27.9%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-infinity,.howto-ic-infinity{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M8.5%205.5h7v4h4v5h-4v4h-7v-4h-4v-5h4z%27%20fill%3D%27none%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%272.2%27%20stroke-linejoin%3D%27round%27%2F%3E%3Cpath%20d%3D%27M8.5%209.5h7M12%205.5v13%27%20stroke%3D%27%23c8402a%27%20stroke-width%3D%271.6%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-banner,.howto-ic-banner{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M6%2021V3.5%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%272.4%27%20stroke-linecap%3D%27round%27%2F%3E%3Ccircle%20cx%3D%276%27%20cy%3D%273%27%20r%3D%271.7%27%20fill%3D%27%23c8402a%27%20stroke%3D%27%23ffd75d%27%2F%3E%3Cpath%20d%3D%27M6%205h12.5l-3%203.6%203%203.6H6z%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.3%27%2F%3E%3Cpath%20d%3D%27M9%207.6h5M9%2010h3.4%27%20stroke%3D%27%23ffe9b0%27%20stroke-width%3D%271.4%27%20stroke-linecap%3D%27round%27%2F%3E%3Cpath%20d%3D%27M6%2014.5l2.5%202L6%2018.5%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.5%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-wind,.howto-ic-wind{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M7%2016.5a3.6%203.6%200%201%201%203.6-3.6c2.6%200%202.9-4.4%205.4-4.4a3.4%203.4%200%201%201-3.4%203.4%27%20fill%3D%27none%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%272.3%27%20stroke-linecap%3D%27round%27%2F%3E%3Cpath%20d%3D%27M4%2020h13M8%2020a2.2%202.2%200%201%201%202.2-2.2%27%20fill%3D%27none%27%20stroke%3D%27%23c8402a%27%20stroke-width%3D%271.7%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-sun,.howto-ic-sun{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2710.5%27%20r%3D%274.6%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.5%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2710.5%27%20r%3D%272%27%20fill%3D%27%23ffd75d%27%2F%3E%3Cpath%20d%3D%27M12%202.8v2.4M4.8%205l1.8%201.8M19.2%205l-1.8%201.8M3.5%2010.5h2.4M18.1%2010.5h2.4%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.9%27%20stroke-linecap%3D%27round%27%2F%3E%3Cpath%20d%3D%27M5%2019.5a3%203%200%200%201%203-3h8a3%203%200%200%201%203%203z%27%20fill%3D%27url%28%23w%29%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.3%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-sword,.howto-ic-sword{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M12%202.8l1.9%203.4v8.3h-3.8V6.2z%27%20fill%3D%27%23e8e2d2%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.3%27%2F%3E%3Cpath%20d%3D%27M12%204v10.5%27%20stroke%3D%27%23b98a3e%27%20stroke-width%3D%271.2%27%2F%3E%3Cpath%20d%3D%27M7.5%2015.5h9%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%272.4%27%20stroke-linecap%3D%27round%27%2F%3E%3Cpath%20d%3D%27M12%2015.5v3%27%20stroke%3D%27url%28%23w%29%27%20stroke-width%3D%272.6%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2720.3%27%20r%3D%271.8%27%20fill%3D%27none%27%20stroke%3D%27%23c8402a%27%20stroke-width%3D%271.7%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-ingot,.howto-ic-ingot{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M7.5%209.5h9l3.4%207.5H4.1z%27%20fill%3D%27url%28%23g%29%27%20stroke%3D%27%238a5a10%27%20stroke-width%3D%271.3%27%2F%3E%3Cellipse%20cx%3D%2712%27%20cy%3D%279.5%27%20rx%3D%274%27%20ry%3D%272.2%27%20fill%3D%27%23fff3d6%27%20stroke%3D%27%23b98a3e%27%2F%3E%3Cpath%20d%3D%27M6%2020h3v-1.8h6V20h3%27%20fill%3D%27none%27%20stroke%3D%27%23c8402a%27%20stroke-width%3D%271.6%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-heartshield,.howto-ic-heartshield{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M9%203.5h6M12%203.5v2%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.8%27%20stroke-linecap%3D%27round%27%2F%3E%3Cpath%20d%3D%27M7%206h10l1.6%204.5L17%2015H7L5.4%2010.5z%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.4%27%2F%3E%3Cpath%20d%3D%27M9%206c-1.4%203-1.4%206%200%209M15%206c1.4%203%201.4%206%200%209M12%206v9%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.1%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2710.5%27%20r%3D%271.8%27%20fill%3D%27%23ffd75d%27%2F%3E%3Cpath%20d%3D%27M9.5%2015h5M12%2015v2.5M10.5%2020.5h3%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.7%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-hammer,.howto-ic-hammer{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M13.5%203.5l7%207-3.2%203.2-7-7z%27%20fill%3D%27url%28%23g%29%27%20stroke%3D%27%236b4a12%27%20stroke-width%3D%271.2%27%2F%3E%3Cpath%20d%3D%27M10.5%209.5l4%204-8.3%208.3a2.1%202.1%200%200%201-3-3z%27%20fill%3D%27url%28%23w%29%27%20stroke%3D%27%233a2410%27%20stroke-width%3D%271.1%27%2F%3E%3Cpath%20d%3D%27M14.8%204.8l4.4%204.4%27%20stroke%3D%27%23c8402a%27%20stroke-width%3D%271.6%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-bell,.howto-ic-bell{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M12%204a5.6%205.6%200%200%201%205.6%205.6c0%203.6%201.3%205%202.2%206H4.2c.9-1%202.2-2.4%202.2-6A5.6%205.6%200%200%201%2012%204z%27%20fill%3D%27url%28%23g%29%27%20stroke%3D%27%236b4a12%27%20stroke-width%3D%271.3%27%2F%3E%3Cpath%20d%3D%27M7%2011.5h10M8%208.5h8%27%20stroke%3D%27%238a5a10%27%20stroke-width%3D%271.2%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2718.8%27%20r%3D%272.2%27%20fill%3D%27%23c8402a%27%20stroke%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-flamebell,.howto-ic-flamebell{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M8%204c.6%202.2-1.7%203-1.7%205a1.9%201.9%200%200%200%203.8%200c0-.7-.3-1.3-.8-1.9%201.6.9%202.7%202.4%202.7%204.2A4.2%204.2%200%200%201%208%2015.5a4.2%204.2%200%200%201-4.2-4.2C3.8%208%206.9%206.2%208%204z%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%2F%3E%3Cpath%20d%3D%27M16.5%207.5a4.4%204.4%200%200%201%204.4%204.4c0%202.8%201%203.9%201.7%204.7H10.4c.7-.8%201.7-1.9%201.7-4.7a4.4%204.4%200%200%201%204.4-4.4z%27%20fill%3D%27url%28%23g%29%27%20stroke%3D%27%236b4a12%27%2F%3E%3Ccircle%20cx%3D%2716.5%27%20cy%3D%2719.3%27%20r%3D%271.8%27%20fill%3D%27%23c8402a%27%20stroke%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-case,.howto-ic-case{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Crect%20x%3D%274%27%20y%3D%279%27%20width%3D%2716%27%20height%3D%2710.5%27%20rx%3D%271.2%27%20fill%3D%27url%28%23w%29%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.6%27%2F%3E%3Cpath%20d%3D%27M4%209l2.5-3.5h11L20%209%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.2%27%2F%3E%3Cpath%20d%3D%27M4%2013.5h16%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.2%27%20opacity%3D%27.8%27%2F%3E%3Crect%20x%3D%2710.4%27%20y%3D%2711.8%27%20width%3D%273.2%27%20height%3D%273.6%27%20fill%3D%27url%28%23g%29%27%20stroke%3D%27%236b4a12%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-talisman,.howto-ic-talisman{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Crect%20x%3D%277%27%20y%3D%272.8%27%20width%3D%2710%27%20height%3D%2718.4%27%20rx%3D%271.4%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.5%27%2F%3E%3Ccircle%20cx%3D%2710%27%20cy%3D%275.6%27%20r%3D%271%27%20fill%3D%27%23ffd75d%27%2F%3E%3Ccircle%20cx%3D%2714%27%20cy%3D%275.6%27%20r%3D%271%27%20fill%3D%27%23ffd75d%27%2F%3E%3Cpath%20d%3D%27M13.4%208L9.8%2014.2h2.6L10.8%2019l4-6.6h-2.7z%27%20fill%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-gift,.howto-ic-gift{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M9%204h6l-1.4%203.4c2.9%201%204.9%203.5%204.9%206.6%200%204.2-2.9%206.8-6.5%206.8S5.5%2018.2%205.5%2014c0-3.1%202-5.6%204.9-6.6z%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.4%27%2F%3E%3Cpath%20d%3D%27M8.2%207.6h7.6%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2714%27%20r%3D%272.5%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.5%27%2F%3E%3Crect%20x%3D%2710.9%27%20y%3D%2712.9%27%20width%3D%272.2%27%20height%3D%272.2%27%20fill%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-heart,.howto-ic-heart{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M9%203.5h6M12%203.5v2%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.8%27%20stroke-linecap%3D%27round%27%2F%3E%3Cellipse%20cx%3D%2712%27%20cy%3D%2711%27%20rx%3D%276.4%27%20ry%3D%275.4%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.3%27%2F%3E%3Cpath%20d%3D%27M8.6%206.2c-1.5%203.2-1.5%206.4%200%209.6M15.4%206.2c1.5%203.2%201.5%206.4%200%209.6M12%205.8v10.4%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.1%27%2F%3E%3Cpath%20d%3D%27M9.5%2017h5M12%2017v3.5%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.8%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-bolt,.howto-ic-bolt{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Crect%20x%3D%277%27%20y%3D%272.8%27%20width%3D%2710%27%20height%3D%2718.4%27%20rx%3D%271.4%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.5%27%2F%3E%3Cpath%20d%3D%27M13.4%206L9.8%2013h2.6L10.8%2019l4-7.4h-2.7z%27%20fill%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-trophy,.howto-ic-trophy{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M7.5%204h9l-.8%206.5a3.8%203.8%200%200%201-7.4%200z%27%20fill%3D%27url%28%23g%29%27%20stroke%3D%27%236b4a12%27%20stroke-width%3D%271.3%27%2F%3E%3Cpath%20d%3D%27M7.5%206H4.8a2.8%202.8%200%200%200%203%203.4M16.5%206h2.7a2.8%202.8%200%200%201-3%203.4%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.7%27%2F%3E%3Cpath%20d%3D%27M12%2014v2.5M8.5%2020.5L10%2016.5M15.5%2020.5L14%2016.5M12%2016.5v4%27%20stroke%3D%27url%28%23w%29%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%2F%3E%3Crect%20x%3D%2710.6%27%20y%3D%276.4%27%20width%3D%272.8%27%20height%3D%272.8%27%20fill%3D%27%23c8402a%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-map,.howto-ic-map{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M4%206.5L9%204.5l6%202%205-2v13l-5%202-6-2-5%202z%27%20fill%3D%27%23e8d9b8%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.5%27%2F%3E%3Cpath%20d%3D%27M9%204.5v13M15%206.5v13%27%20stroke%3D%27%23b98a3e%27%20stroke-width%3D%271.2%27%2F%3E%3Cpath%20d%3D%27M6.5%2015c2.5-1%203-4.5%205.5-5s3-2.5%205-3%27%20fill%3D%27none%27%20stroke%3D%27%23c8402a%27%20stroke-width%3D%271.7%27%20stroke-dasharray%3D%272.4%202%27%2F%3E%3Ccircle%20cx%3D%2717%27%20cy%3D%277%27%20r%3D%271.5%27%20fill%3D%27%23c8402a%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-check,.howto-ic-check{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Crect%20x%3D%274.5%27%20y%3D%274.5%27%20width%3D%2715%27%20height%3D%2715%27%20rx%3D%272.5%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.6%27%2F%3E%3Cpath%20d%3D%27m8%2012.6%202.7%202.7L16.2%209.6%27%20fill%3D%27none%27%20stroke%3D%27%23fff3d6%27%20stroke-width%3D%272.7%27%20stroke-linecap%3D%27round%27%20stroke-linejoin%3D%27round%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-lock,.howto-ic-lock{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M5 10V7.5a3.5 3.5 0 0 1 7 0V10' fill='none' stroke='%23ffd75d' stroke-width='2.2'/%3E%3Crect x='2' y='10' width='20' height='8.5' rx='2' fill='%23d9a441' stroke='%236b4a12' stroke-width='1.3'/%3E%3Cpath d='M2 13.2h20' stroke='%238a5a10' stroke-width='1.1'/%3E%3Ccircle cx='15.5' cy='14.2' r='1.7' fill='%232a1a08'/%3E%3Cpath d='M15.5 15.4v1.8' stroke='%232a1a08' stroke-width='1.7'/%3E%3C/svg%3E")!important}
      .gf-ic-speaker,.howto-ic-speaker{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M4%2010v4h3.5L13%2019V5L7.5%2010z%27%20fill%3D%27url%28%23g%29%27%20stroke%3D%27%236b4a12%27%2F%3E%3Cpath%20d%3D%27M16%209.5a3.6%203.6%200%200%201%200%205M18.5%207a7%207%200%200%201%200%2010%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-mute,.howto-ic-mute{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M4%2010v4h3.5L13%2019V5L7.5%2010z%27%20fill%3D%27%23b8a888%27%20stroke%3D%27%236b4a12%27%2F%3E%3Cpath%20d%3D%27m16%209.5%205%205m0-5-5%205%27%20stroke%3D%27%23e0553a%27%20stroke-width%3D%272.4%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-pause,.howto-ic-pause{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Crect%20x%3D%276.5%27%20y%3D%275%27%20width%3D%274%27%20height%3D%2714%27%20rx%3D%271.2%27%20fill%3D%27url%28%23g%29%27%2F%3E%3Crect%20x%3D%2713.5%27%20y%3D%275%27%20width%3D%274%27%20height%3D%2714%27%20rx%3D%271.2%27%20fill%3D%27url%28%23g%29%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-play,.howto-ic-play{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M7.5%204.8v14.4L19%2012z%27%20fill%3D%27url%28%23g%29%27%20stroke%3D%27%236b4a12%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-target,.howto-ic-target{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Crect%20x%3D%274%27%20y%3D%274%27%20width%3D%2716%27%20height%3D%2716%27%20rx%3D%272%27%20fill%3D%27%23331708%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.6%27%2F%3E%3Cpath%20d%3D%27M8%2016V8h8v8h-5v-4h2.5%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.9%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-drum,.howto-ic-drum{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cellipse%20cx%3D%2712%27%20cy%3D%276.5%27%20rx%3D%278%27%20ry%3D%273%27%20fill%3D%27%23f6ecd7%27%20stroke%3D%27url%28%23g%29%27%20stroke-width%3D%271.5%27%2F%3E%3Cpath%20d%3D%27M4%206.5v8.5c0%201.7%203.6%203%208%203s8-1.3%208-3V6.5c0%201.7-3.6%203-8%203S4%208.2%204%206.5z%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.3%27%2F%3E%3Cpath%20d%3D%27M6.5%2014.5l2.5-2.5%203%203%203-3%202.5%202.5%27%20fill%3D%27none%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.4%27%2F%3E%3Cpath%20d%3D%27M6%202.8l4.5%204M18%202.8l-4.5%204%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%272%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-star,.howto-ic-star{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M12%203l2.2%205.2L19.5%206l-2.2%205.3L22%2014l-5.5.8L18%2020l-4.6-3.2L9%2020l1.5-5.2L5%2014l4.7-2.7L7.5%206l5.3%202.2z%27%20fill%3D%27url%28%23g%29%27%20stroke%3D%27%238a5a10%27%20stroke-width%3D%271.2%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712.5%27%20r%3D%272.2%27%20fill%3D%27%23c8402a%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-open,.howto-ic-open{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Ccircle%20cx%3D%2712%27%20cy%3D%2712%27%20r%3D%278.5%27%20fill%3D%27url%28%23g%29%27%20stroke%3D%27%236b4a12%27%20stroke-width%3D%271.4%27%2F%3E%3Cpath%20d%3D%27m8%2012.6%202.7%202.7%205.5-5.7%27%20fill%3D%27none%27%20stroke%3D%27%235a3a14%27%20stroke-width%3D%272.6%27%20stroke-linecap%3D%27round%27%2F%3E%3C%2Fsvg%3E")!important}
      .gf-ic-flame-lg,.howto-ic-flame-lg{background-image:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23ffe9b0%27%2F%3E%3Cstop%20offset%3D%27.55%27%20stop-color%3D%27%23d9a441%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238a5a10%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27r%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23e0553a%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%238e2a18%27%2F%3E%3C%2FlinearGradient%3E%3ClinearGradient%20id%3D%27w%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%270%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a06a34%27%2F%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235a3a14%27%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Cpath%20d%3D%27M2.5%206V2.5H6M18%202.5h3.5V6M21.5%2018v3.5H18M6%2021.5H2.5V18%27%20fill%3D%27none%27%20stroke%3D%27%23d9a441%27%20stroke-width%3D%271.3%27%20opacity%3D%27.75%27%2F%3E%3Cpath%20d%3D%27M12%202.8c.9%203.8-2.9%205.4-2.9%208.5a3.1%203.1%200%200%200%206.2%200c0-1.1-.5-2.1-1.1-3.1%202.4%201.3%204.2%203.8%204.2%206.6A6.4%206.4%200%200%201%2012%2021a6.4%206.4%200%200%201-6.4-6.2C5.6%209.6%2010.7%207%2012%202.8z%27%20fill%3D%27url%28%23r%29%27%20stroke%3D%27%23ffd75d%27%20stroke-width%3D%271.3%27%2F%3E%3Cpath%20d%3D%27M12%2020.5a3.7%203.7%200%200%201-3.7-3.7c0-2.2%202-3.3%203.7-5.5%201.7%202.2%203.7%203.3%203.7%205.5a3.7%203.7%200%200%201-3.7%203.7z%27%20fill%3D%27%23ffd75d%27%2F%3E%3C%2Fsvg%3E")!important}

      /* ===== r11 改单 ===== */
      .icon-btn .icon-label{white-space:nowrap!important;line-height:1!important}
      .icon-btn small{display:none!important}
      .mode-section{grid-column:1/-1;text-align:left;font-family:var(--display);font-size:15px;color:var(--brass-hi);letter-spacing:.18em;margin:7px 2px 1px}
      #mode-row .mode-btn{position:relative;min-height:46px}
      #mode-row .mode-btn.sel{outline:3px solid #ffd75d!important;box-shadow:0 0 0 2px #7e2415,0 0 18px rgba(255,215,93,.55)!important;background:linear-gradient(180deg,rgba(200,64,42,.55),rgba(90,42,18,.72))!important}
      .mode-check{display:inline-grid;place-items:center;width:20px;height:20px;margin-right:5px;border:1.5px solid #ffd75d;background:#c8402a;color:#ffe9b0;font-size:12px;font-weight:900;line-height:1;vertical-align:-4px}
      .locked,.locked-card,.locked-row,#mode-row .mode-btn.locked,.skill-btn.locked{filter:saturate(.45) brightness(.8)!important}
      .locked-card{opacity:.8!important}.locked-row{opacity:.94!important}
      .skill-btn.locked{opacity:.78!important}
      .codex-thumb{position:relative;width:44px;height:44px;flex:0 0 44px;margin:0;background-size:82%!important;background-position:center!important;background-repeat:no-repeat!important}
      .codex-thumb-img{background-size:auto 44px!important;background-position:left center!important}
      .codex-row{display:grid!important;grid-template-columns:44px minmax(0,1fr) auto;align-items:center;gap:9px;padding:6px 8px!important;margin-bottom:5px!important}
      .codex-row>div:nth-child(2){min-width:0}
      .codex-row .nm{white-space:normal;overflow-wrap:break-word;line-height:1.25}
      .codex-row .ds{white-space:pre-line;overflow-wrap:break-word;line-break:strict;line-height:1.38;font-size:12.5px}
      .shop-buy{flex:0 0 auto;min-width:64px;max-width:84px;padding:7px 8px!important;white-space:nowrap!important}
      .weapon-strip{border-radius:6px!important;background:linear-gradient(180deg,rgba(58,38,18,.96),rgba(34,22,10,.96))!important;border:1.5px solid #d9a441!important;box-shadow:inset 0 0 0 2px rgba(255,233,176,.16)}
      .weapon-strip svg{width:40px;height:28px;flex:0 0 auto}
      .build-card[data-kind] .weapon-strip{background:linear-gradient(180deg,rgba(58,38,18,.96),rgba(34,22,10,.96))!important;border-color:#d9a441!important}
      .weapon-strip b{font-size:10.5px!important;white-space:nowrap}
      #hud[data-stage="2"] #bottom-bar{justify-content:center!important}
      #hud[data-stage="2"] #skill-btns{flex:0 0 auto!important;justify-content:center!important}
      .build-card{padding:7px 6px 8px!important}
      .build-card .ds{line-height:1.35}
      #howto-overlay .panel{max-height:92dvh;display:flex;flex-direction:column}
      #howto-body{overflow-y:auto!important;max-height:none!important;min-height:0;padding-bottom:28px!important;scroll-padding-bottom:28px;-webkit-mask-image:none!important;mask-image:none!important}
      #codex-body{-webkit-mask-image:none!important;mask-image:none!important;padding-bottom:28px!important}
      .howto-more{padding-bottom:8px}
      .stat-grid{grid-template-columns:repeat(4,1fr)!important;gap:5px 8px!important}
      .stat-grid span{background:rgba(255,243,214,.07);border:1px solid rgba(217,164,65,.35);border-radius:8px;padding:5px 7px;text-align:center}
      .stat-grid b{float:none!important;display:block;font-size:16px}
      .cores-line{white-space:nowrap!important;font-weight:900;color:var(--brass-hi);font-size:clamp(12px,3.6vw,16px);overflow:hidden;text-overflow:clip}
      #settings-overlay .setting-row{display:grid!important;grid-template-columns:76px minmax(0,1fr);align-items:center;width:100%}
      #settings-overlay .setting-row .ghost-btn{width:100%;min-width:0}
      #settings-overlay .big-btn{flex:0 0 auto!important;width:min(220px,70vw);height:auto;min-height:48px}
      #build-cards .build-card{min-height:0}
      #hud.workshop-open .build-card .ws-icon{width:36px!important;height:36px!important;margin:0 auto 2px!important}
      #hud.workshop-open .build-card .nm{font-size:14px!important;line-height:1.25}
      #hud.workshop-open .build-card .ds{font-size:11.5px!important;line-height:1.32!important}
      @media (min-width:561px){
        #codex-overlay .panel{width:min(920px,94vw)!important;max-width:920px!important}
        #bottom-bar{justify-content:center!important;gap:8px!important}
        #skill-btns{flex:0 0 auto!important;justify-content:center!important}
        #next-wave-btn{flex:0 0 auto!important}
        .codex-row .ds{font-size:13px;white-space:normal!important}
        .codex-row{padding:5px 10px!important}
        #spend-dock{left:max(12px,calc(50% - 540px))!important;right:auto!important}
      }
      @media (max-width:560px){
        #gold-canbuy{top:56px!important;left:6px!important;right:auto!important;width:auto!important;max-width:calc(100vw - 112px)!important;min-height:36px!important;height:36px!important;padding:3px 8px!important;flex-wrap:nowrap!important;white-space:nowrap!important;overflow:hidden!important}
        #gold-canbuy .gb-text{white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;line-height:1.2!important}
        #gold-canbuy .gb-go{white-space:nowrap!important;padding:2px 7px!important}
        #airdrop-btn{top:96px!important}
        #codex-hud-btn{top:56px!important}
        #bottom-bar{height:calc(66px + env(safe-area-inset-bottom))!important}
        .skill-btn{height:60px!important;min-width:44px!important;display:flex!important;flex-direction:column;align-items:center;justify-content:center;gap:0;padding:2px 1px!important;overflow:visible!important}
        .skill-btn .gf-ic-flame-lg,.skill-btn .gf-ic-talisman,.ws-btn-icon,.res-btn-icon,#global-oc-btn .gf-ic-drum{width:15px!important;height:15px!important;margin:0 auto!important}
        #bottom-bar{height:calc(70px + env(safe-area-inset-bottom))!important}
        .skill-btn .cd{position:absolute!important;top:-7px!important;right:-4px!important;left:auto!important;bottom:auto!important;transform:none!important;z-index:4}
        .skill-btn span{white-space:normal!important;overflow:visible!important;text-overflow:clip!important;font-size:9px!important;line-height:1.12!important}
        #global-oc-name,#workshop-name,#resonance-name,#skill-overload-name,#skill-arc-name{display:block;white-space:normal!important}
        #global-oc-cost,#global-oc-stacks,#workshop-sub,#resonance-charges,#resonance-sub{display:inline-block;white-space:nowrap!important;font-size:8.5px!important}
        #coach-card{max-height:none!important;overflow:visible!important;bottom:calc(74px + env(safe-area-inset-bottom))!important;padding:7px 36px 7px 11px!important}
        #coach-title{display:block!important;font-size:16px!important;margin:0 0 2px!important}
        #coach-body{display:block!important;font-size:12px!important;line-height:1.4!important;margin:0 0 7px!important}
        #coach-go{display:inline-block!important;margin:0 8px 0 0!important;min-height:36px!important;padding:6px 18px!important}
        #coach-skip{display:inline-block!important;min-height:36px!important}
        .stat-grid{grid-template-columns:repeat(4,1fr)!important}
        .shop-buy{min-width:58px;max-width:72px}
      }
      #hud[data-stage="3a"] #airdrop-btn,#hud[data-stage="3a"] #codex-hud-btn,
      #hud[data-stage="3b"] #codex-hud-btn,
      #hud[data-stage="4a"] #airdrop-btn{display:none!important}

      /* ===== r12 盲判改单（r11b：K28溢出/遮挡 + K27减层 + 图鉴压缩） ===== */
      /* 图鉴按钮：去宽度上限，三位数+单位完整露出；行高压缩 */
      .shop-buy{max-width:none!important;min-width:0!important;padding:7px 9px!important;font-size:12px!important}
      .codex-row{grid-template-columns:40px minmax(0,1fr) auto!important;gap:8px!important;padding:5px 7px!important;margin-bottom:4px!important}
      .codex-thumb{width:40px!important;height:40px!important;flex-basis:40px!important}
      .codex-row .nm{font-size:14px!important;line-height:1.22!important}
      .codex-row .ds{font-size:12px!important;line-height:1.32!important}
      /* 收局枢币行：一行完整，字号随宽收缩不裁右缘 */
      .cores-line{font-size:clamp(11px,3.4vw,15px)!important;letter-spacing:-.3px;overflow:visible!important;
        width:100%;text-align:center}
      /* 机缘择一：手机整宽两卡，提示/教程不遮卡 */
      #event-overlay{align-items:center!important}
      #event-cards{width:min(720px,94vw)!important}
      .event-card .gain,.event-card .cost{white-space:pre-line!important;line-height:1.42!important}
      body:has(#event-overlay.on) #hint-bar,body:has(#event-overlay.on) #toast,
      body:has(#event-overlay.on) #coach-card{visibility:hidden!important}
      /* 续命/分享标题：黄油体「分」字形劈开，改正文字体 */
      #revive-title,#share-title{font-family:var(--body)!important;font-weight:900!important;letter-spacing:.02em}
      @media (max-width:560px){
        .shop-buy{padding:6px 8px!important;font-size:11.5px!important;min-height:40px!important}
        #event-overlay{padding:0 6px calc(76px + env(safe-area-inset-bottom))!important}
        #event-cards{width:calc(100vw - 12px)!important;gap:8px!important;max-height:44dvh!important}
        .event-card{padding:10px!important;min-height:0!important}
        .event-card h3{font-size:17px!important;margin-bottom:7px!important}
        .event-card .gain,.event-card .cost{font-size:13px!important}
        /* 波1战斗减层：筹码（建塔/进阶）与单张绝技卡合并同一行，空置层取消 */
        #hud[data-stage="2"] #spend-dock{left:6px!important;right:88px!important;width:auto!important;
          bottom:calc(5px + env(safe-area-inset-bottom))!important}
        #hud[data-stage="2"] .dock-btn{height:60px!important;min-height:60px!important}
        #hud[data-stage="2"] #bottom-bar{justify-content:flex-end!important}
        #hud[data-stage="2"] #skill-btns{flex:0 0 76px!important;justify-content:flex-end!important}
        #hud[data-stage="2"] .skill-btn{flex:0 0 76px!important;max-width:76px!important}
        /* 波1筹码已并入底行，提示/教程在其上方一行，两者同显不互盖 */
        #hud[data-stage="2"]:has(#hint-bar.on) #spend-dock,
        #hud[data-stage="2"]:has(#coach-card.on) #spend-dock{visibility:visible!important}
        /* 提示与筹码同行：提示占左、甲乙门筹码留右，不再盖门筹码；无门阶段整行 */
        #hint-bar{right:176px!important;max-height:44px!important}
        #hud[data-stage="0"] #hint-bar,#hud[data-stage="1"] #hint-bar,
        #hud[data-stage="2"] #hint-bar{right:6px!important}
        #hud:has(#hint-bar.on) #gate-btns{visibility:visible!important}
        /* 教程卡（绝技已备）贴筹码行上方紧凑排布，不盖左下筹码，逻辑层自动消失 */
        #coach-card{bottom:calc(70px + env(safe-area-inset-bottom))!important;
          padding:6px 38px 6px 11px!important}
        #coach-title{display:inline!important;font-size:15px!important;margin:0 6px 0 0!important}
        #coach-body{display:inline!important;font-size:11.5px!important;line-height:1.35!important;margin:0!important}
        #coach-go{display:inline-block!important;margin:4px 8px 0 0!important;min-height:32px!important;padding:4px 16px!important}
        #coach-skip{display:inline-block!important;min-height:32px!important;margin-top:4px!important}
      }
      /* ===== r13 盲判改单 ===== */
      /* 1 镜像字根：实测无翻转（transform none、画布墨量正向），是黄油体七段式「2」小字号
         读成镜像、乙字 Z 形读成反 2。徽章改正文字体（弯钩 2 一眼正向），门牌在画布放大细描边 */
      #event-title{font-family:var(--body)!important;font-weight:900!important;letter-spacing:.04em}
      .gate-btn{font-family:"GateSerif",var(--body)!important}
      /* 3 暂歇遮罩下不露教程卡/提示条/金币说明（遮罩半透明，底下浮层一律藏） */
      body:has(#pause-overlay.on) #coach-card,body:has(#pause-overlay.on) #hint-bar,
      body:has(#pause-overlay.on) #gold-explain,body:has(#pause-overlay.on) #toast{visibility:hidden!important}
      /* 2 金币能买什么说明面板：点开真开面板（价目+进工坊），不再只展开 5 秒 */
      #gold-explain{position:absolute;left:12px;top:106px;z-index:42;width:min(320px,calc(100vw - 24px));
        display:none;pointer-events:auto;text-align:left;padding:12px 14px 11px;border-radius:16px;
        background:linear-gradient(180deg,rgba(52,36,16,.98),rgba(30,20,9,.98));
        border:2px solid #d9a441;box-shadow:0 18px 44px rgba(0,0,0,.8);color:var(--ink)}
      #gold-explain.on{display:block}
      #gold-explain h3{margin:0 34px 7px 0;font-size:16px;color:var(--brass-hi)}
      #gold-explain ul{margin:0;padding:0;list-style:none;font-size:13px;font-weight:700;line-height:1.55}
      #gold-explain li b{color:#ffd75d}
      #gold-explain-x{position:absolute;right:7px;top:7px;width:30px;height:30px;min-height:30px;
        border-radius:10px;border:1px solid var(--panel-line);background:rgba(0,0,0,.35);color:var(--ink);
        font-size:15px;line-height:1;padding:0;cursor:pointer}
      #gold-explain-go{margin-top:9px;width:100%;min-height:40px;border:none;border-radius:12px;cursor:pointer;
        font-size:15px;font-weight:900;color:#241a08;background:linear-gradient(180deg,#ffe9b0,#e8a13c);
        box-shadow:0 3px 0 #8a5a10}
      #gold-canbuy{cursor:pointer}
      #hud.sheet-open #gold-explain{display:none!important}
      /* 5 枢币铺子不可买态：灰底+锁感明确，与可买金钮拉开 */
      .shop-buy.cant{background:rgba(90,82,70,.55)!important;color:#cfc4ae!important;
        box-shadow:none!important;opacity:.92}
      .shop-buy.cant::before{content:'锁';font-size:10px;margin-right:4px;color:#e8bc5e}
      /* 6 机缘卡：图标按卡区分（JS 给 ev-ic-* 类），得失一行不孤行 */
      .event-card .ev-ic{width:32px!important;height:32px!important;background-size:contain!important;
        background-repeat:no-repeat!important;background-position:center!important}
      .event-card .gain,.event-card .cost{white-space:nowrap!important}
      @media (max-width:560px){
        #gold-explain{left:6px;top:96px}
        .event-card .gain,.event-card .cost{font-size:clamp(11px,3.3vw,13px)!important}
        /* 4 波3布防底栏重排：召唤钮定宽保全文，技能钮等分收窄不压截召唤文字 */
        #hud[data-stage="3a"] #next-wave-btn,#hud[data-stage="3"] #next-wave-btn:not(.hidden){
          flex:0 0 132px!important;min-width:132px!important;font-size:14px!important;padding:4px 4px!important}
        #hud[data-stage="3a"] #next-wave-btn small,#hud[data-stage="3"] #next-wave-btn small{
          font-size:9.5px!important}
        #hud[data-stage="3a"] #skill-btns,#hud[data-stage="3"] #skill-btns{
          flex:1 1 auto!important;min-width:0!important;gap:3px!important}
        #hud[data-stage="3a"] .skill-btn,#hud[data-stage="3"] .skill-btn{
          flex:1 1 0!important;min-width:0!important;max-width:none!important}
        /* 3 提示条不盖底栏：底边贴筹码行上沿，关后 dock/门筹码完整露出（visibility 已恢复） */
        #hint-bar{bottom:calc(72px + env(safe-area-inset-bottom))!important}
      }
      /* ===== r14 盲判改单（数值玩法未动） ===== */
      /* 1 战斗底栏五卡定宽均分：flex 1 1 0 + min-width 0，内容再长也不撑宽/溢出，
         共鸣牌右缘永远在屏内；回气小牌收进卡内不被 overflow 裁。 */
      #bottom-bar{box-sizing:border-box!important;max-width:100vw!important}
      #skill-btns{display:flex!important;min-width:0!important}
      .skill-btn{flex:1 1 0!important;min-width:0!important;width:auto!important;
        overflow:hidden!important}
      .skill-btn>span{max-width:100%!important}
      .skill-btn .cd{top:2px!important;right:2px!important}
      #resonance-btn{margin-right:0!important}
      #resonance-sub{display:block!important;white-space:normal!important;
        font-size:8.5px!important;line-height:1.15!important;letter-spacing:-.4px;
        word-break:keep-all!important}
      .gate-btn{overflow:hidden!important}
      /* 波次/漏敌状态定宽：波数进位、敌数增减、金币位数变化都不改顶栏宽度 */
      #hud-wave{display:inline-block;min-width:84px;text-align:center}
      #hud-enemies{display:inline-block;min-width:50px;text-align:left}
      #hud-gold-wrap{display:inline-block;min-width:66px}
      @media (min-width:561px){
        #skill-btns{flex:0 0 345px!important;width:345px!important;gap:5px!important}
        /* 桌面五卡同高 66px：共鸣牌图标+名+张数+副字两行全进卡内不裁底 */
        .skill-btn{max-width:none!important;height:66px!important;
          display:flex!important;flex-direction:column;align-items:center;
          justify-content:center;gap:0;padding:2px 1px!important}
        .skill-btn .gf-ic-flame-lg,.skill-btn .gf-ic-talisman,.ws-btn-icon,
        .res-btn-icon,#global-oc-btn .gf-ic-drum{width:15px!important;
          height:15px!important;margin:0 auto!important}
        .skill-btn span{font-size:9.5px!important;line-height:1.12!important}
        .gate-btn{height:66px!important}
        /* 快花/共鸣提示牌右缘收进屏内：棋盘宽超过视口时 right 计算为负会裁字 */
        #spend-rail{right:max(12px,calc(50% - var(--board-w,1040px)/2 + 12px))!important;
          max-width:min(360px,44vw)!important}
        #spend-rail .spend-pill{max-width:100%!important;box-sizing:border-box!important}
        #hud[data-stage="2"] #skill-btns{flex:0 0 76px!important;width:76px!important}
        #hud[data-stage="2a"] #skill-btns{flex:0 0 138px!important;width:138px!important}
        #hud[data-stage="2b"] #skill-btns{flex:0 0 276px!important;width:276px!important}
      }
      @media (max-width:560px){
        #skill-btns{gap:4px!important;justify-content:flex-end!important}
        .skill-btn{max-width:76px!important}
        .skill-btn span{font-size:9px!important}
        #skill-overload-name,#global-oc-name,#skill-arc-name,#workshop-name,#resonance-name{
          font-size:clamp(8.5px,2.5vw,10px)!important;white-space:normal!important}
        /* 布防召唤钮各阶段同宽，波次/倒计时/赏金文案变化不挤五卡 */
        #hud[data-stage="2a"] #next-wave-btn,#hud[data-stage="2b"] #next-wave-btn,
        #hud[data-stage="3a"] #next-wave-btn,#hud[data-stage="3b"] #next-wave-btn,
        #hud[data-stage="4a"] #next-wave-btn,#hud[data-stage="3"] #next-wave-btn:not(.hidden){
          flex:0 0 132px!important;min-width:132px!important;max-width:132px!important;
          font-size:14px!important;padding:4px 4px!important;overflow:hidden!important}
        #hud-wave{min-width:70px}
        #hud-enemies{min-width:42px}
        #hud-gold-wrap{min-width:56px}
        .hud-bar{gap:5px!important;padding:6px 7px!important}
      }
      /* 3 机缘择一/绝技提示：半透明 + 上移/收窄，露出右下机关枢 */
      .event-card{background:linear-gradient(180deg,rgba(58,40,18,.82),rgba(36,23,8,.82))!important;
        backdrop-filter:blur(2px)}
      #coach-card{background:linear-gradient(180deg,rgba(58,40,18,.86),rgba(36,23,8,.86))!important;
        backdrop-filter:blur(2px)}
      @media (max-width:560px){
        #event-overlay{padding:0 6px calc(234px + env(safe-area-inset-bottom))!important;
          justify-content:flex-end!important}
        #event-cards{max-height:34dvh!important}
        #coach-card{left:6px!important;right:auto!important;
          width:min(268px,calc(100vw - 122px))!important;max-width:268px!important}
        #spend-rail{right:112px!important}
        #spend-rail .spend-pill{min-width:0!important;width:100%!important}
        #spend-rail .sp-sub{white-space:normal!important}
        #hud:has(#coach-card.on) #spend-rail{visibility:hidden!important}
      }
      /* 4 图鉴塔页双列大卡填满屏；顶部固定区缩高；调理面板收高 */
      #codex-overlay .panel{gap:5px!important;padding:10px 12px!important}
      #codex-title{font-size:22px!important;line-height:1.25!important;padding:2px 12px!important}
      #codex-cores{font-size:12.5px!important;line-height:1.3!important}
      .codex-tabs{gap:5px!important}
      .codex-tab{min-height:34px!important;padding:5px 1px!important}
      #codex-close-btn{min-height:44px!important;padding:8px 36px!important;font-size:17px!important}
      #codex-body[data-tab="towers"]{display:grid!important;
        grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;align-content:start;
        padding-bottom:12px!important}
      #codex-body[data-tab="towers"] .codex-row{display:flex!important;flex-direction:column;
        align-items:center;text-align:center;gap:4px;padding:10px!important;
        margin:0!important;min-height:212px}
      #codex-body[data-tab="towers"] .codex-thumb{width:54px!important;height:54px!important;
        flex:0 0 54px!important}
      #codex-body[data-tab="towers"] .codex-thumb-img{background-size:auto 54px!important;
        background-position:left center!important}
      #codex-body[data-tab="towers"] .shop-buy{min-height:38px!important;padding:5px 9px!important}
      #codex-body[data-tab="towers"] .nm{font-size:16px!important}
      #codex-body[data-tab="towers"] .ds{font-size:12px!important;line-height:1.38!important}
      #codex-body[data-tab="towers"] .shop-buy{margin-top:auto!important}
      @media (min-width:900px){
        #codex-body[data-tab="towers"] .codex-row{min-height:224px;padding:16px 14px!important}
        #codex-body[data-tab="towers"] .codex-thumb{width:72px!important;height:72px!important;
          flex-basis:72px!important}
        #codex-body[data-tab="towers"] .codex-thumb-img{background-size:auto 72px!important}
        #codex-body[data-tab="towers"] .nm{font-size:17px!important}
      }
      #settings-overlay .panel{gap:6px!important;padding:12px 16px!important;
        width:min(360px,94vw)!important;height:fit-content!important}
      #settings-overlay h2{font-size:24px!important}
      #settings-overlay .setting-row{min-height:40px!important}
      #settings-overlay .ghost-btn{min-height:40px!important;padding:6px 18px!important}
      #settings-close-btn{min-height:44px!important;padding:8px 36px!important;font-size:18px!important}
      /* 5 提示条 × 热区 ≥40px 且不与底栏重叠；金币条整条可点、一次直开 */
      #hint-bar{padding-right:50px!important;min-height:46px}
      #hint-close{width:42px!important;height:42px!important;min-height:42px!important;
        right:2px!important;top:50%!important;transform:translateY(-50%)!important}
      #coach-x{width:40px!important;height:40px!important;min-height:40px!important;
        right:4px!important;top:4px!important}
      #coach-card{padding-right:50px!important}
      #gold-explain-x{width:40px!important;height:40px!important;min-height:40px!important}
      #gold-canbuy{min-height:44px!important;touch-action:manipulation}
      /* 提示条在场时金币条照常可点（旧版 opacity0+pointer-events:none，一次点击落空） */
      #hud.hint-on #gold-canbuy{opacity:.95!important;pointer-events:auto!important}
      @media (max-width:560px){
        #hint-bar{bottom:calc(78px + env(safe-area-inset-bottom))!important;max-height:56px!important}
        #gold-canbuy{height:auto!important}
      }
      /* ===== r15 盲判改单（r14 复打十项，数值玩法未动） ===== */
      /* 3 横幅在场：toast/提示/教程/剧情全让开排队，同屏只出一个 */
      body.banner-on #toast,body.banner-on #hint-bar,body.banner-on #coach-card,
      body.banner-on #story-banner,body.banner-on #resonance-chip{visibility:hidden!important}
      #wave-banner{top:23%!important;width:min(430px,92vw)!important;
        font-size:clamp(21px,5.6vw,34px)!important;line-height:1.25!important;
        padding:8px 16px!important;border-radius:14px!important;
        background:rgba(26,20,14,.78)!important;border:1.5px solid rgba(255,215,93,.65)!important}
      /* 4 锁定提示小 toast：置顶小条不遮棋盘、不长驻（1900ms） */
      #toast{max-width:min(340px,88vw)!important;font-size:13px!important;
        padding:7px 12px!important;line-height:1.35!important}
      #toast.toast-top{top:calc(56px + env(safe-area-inset-top))!important;bottom:auto!important;
        left:50%!important;right:auto!important;transform:translateX(-50%)!important;
        width:max-content!important;max-width:min(330px,88vw)!important;
        font-size:12.5px!important;padding:6px 11px!important;max-height:none!important}
      /* 10 布防首屏二选一常驻：提示横幅在场金币条让开，提示走后金币条回来 */
      #hud.hint-on #gold-canbuy,#hud:has(#coach-card.on) #gold-canbuy{
        opacity:0!important;pointer-events:none!important}
      /* 2 战斗底栏不溢出：卡宽压缩均分、名 nowrap、角标收进卡内不切 */
      #bottom-bar{overflow:visible!important}
      #skill-btns{min-width:0!important;max-width:100%!important}
      .skill-btn{overflow:visible!important;box-sizing:border-box!important}
      .skill-btn>span{max-width:100%!important}
      #skill-overload-name,#global-oc-name,#skill-arc-name,#workshop-name,#resonance-name{
        white-space:nowrap!important;overflow:visible!important;text-overflow:clip!important;
        letter-spacing:-.4px!important}
      .dock-btn{overflow:visible!important}
      .dock-btn .dot{top:2px!important;right:2px!important;z-index:5!important}
      .skill-btn .one-note{left:2px!important;top:2px!important;width:18px!important;height:18px!important;
        min-width:18px!important;border-radius:6px!important;background-color:rgba(36,23,8,.92)!important;
        background-size:78%!important;background-position:center!important;background-repeat:no-repeat!important;
        border:1px solid rgba(217,164,65,.8)!important;box-shadow:0 2px 6px rgba(0,0,0,.5)!important;
        font-size:0!important;line-height:0!important}
      @media (max-width:560px){
        #bottom-bar{gap:4px!important;padding-left:4px!important;padding-right:4px!important}
        #skill-btns{gap:3px!important;flex:1 1 auto!important}
        .skill-btn{flex:1 1 0!important;min-width:0!important;max-width:none!important;
          padding:2px 0 3px!important}
        .skill-btn span{font-size:9px!important}
        #skill-overload-name,#global-oc-name,#skill-arc-name,#workshop-name,#resonance-name{
          font-size:clamp(8px,2.3vw,9.5px)!important;letter-spacing:-1px!important}
        #hud[data-stage="2"] #skill-btns{flex:0 0 72px!important}
        #hud[data-stage="2"] .skill-btn{flex:0 0 72px!important;max-width:72px!important}
        .dock-btn .dot{font-size:9px!important;padding:0 5px!important}
      }
      /* 5 锁定卡塔身剪影看得清：去灰雾、塔图放大提亮，武器条带塔形 */
      .locked-card{opacity:.92!important;filter:saturate(.72) brightness(.96)!important}
      .locked-card .tower-thumb{width:62px!important;height:62px!important;
        background-size:auto 62px!important;filter:brightness(1.18) saturate(1.05)
        drop-shadow(0 3px 5px rgba(0,0,0,.6))!important}
      .build-card[data-kind="sniper"] .weapon-strip,.build-card[data-kind="furnace"] .weapon-strip,
      .build-card[data-kind="beacon"] .weapon-strip{border-color:#ffd75d!important}
      /* 5 敌人小图可分：放大+亮底盘+提亮 */
      #codex-body[data-tab="enemies"] .codex-row{
        grid-template-columns:56px minmax(0,1fr) auto!important;min-height:64px!important}
      #codex-body[data-tab="enemies"] .codex-thumb{width:56px!important;height:56px!important;
        flex-basis:56px!important;border-radius:10px!important;
        background-color:rgba(255,233,176,.14)!important;
        box-shadow:inset 0 0 0 1.5px rgba(255,215,93,.55)!important;
        filter:brightness(1.32) saturate(1.18) drop-shadow(0 2px 4px rgba(0,0,0,.55))!important}
      #codex-body[data-tab="enemies"] .codex-thumb-img{background-size:auto 56px!important;
        background-position:left center!important}
      /* 6 机缘卡收高补图：标题小签、卡高随内容、位置下移不压乙门 */
      #event-title{font-size:19px!important;padding:4px 18px!important;margin:0 auto 6px!important;
        width:max-content!important;max-width:60vw!important;border-radius:11px!important}
      #event-cards{align-items:stretch!important;max-height:none!important;overflow:visible!important}
      .event-card{min-height:0!important;height:auto!important;padding:9px 11px 10px!important}
      .event-card .ev-img{width:52px!important;height:52px!important;margin:0 0 4px!important;
        background-size:auto 52px!important;background-position:left center!important;
        background-repeat:no-repeat!important;position:relative!important;
        filter:brightness(1.22) saturate(1.12) drop-shadow(0 3px 5px rgba(0,0,0,.55))!important}
      .event-card .ev-img .ev-ic{position:absolute!important;right:-8px!important;bottom:-4px!important;
        width:22px!important;height:22px!important;margin:0!important}
      .event-card h3{margin:2px 0 5px!important}
      @media (max-width:560px){
        #event-overlay{padding:0 6px calc(148px + env(safe-area-inset-bottom))!important;
          justify-content:flex-end!important}
        #event-cards{max-height:30dvh!important}
        .event-card .ev-img{width:44px!important;height:44px!important;
          background-size:auto 44px!important}
        .event-card h3{font-size:16px!important}
      }
      /* 7/8 图鉴塔卡高随内容、整句一行不孤行 */
      #codex-body[data-tab="towers"] .codex-row{min-height:0!important;height:auto!important;
        align-self:start!important;padding:10px 8px!important}
      #codex-body[data-tab="towers"] .ds{white-space:pre-line!important;
        word-break:keep-all!important;overflow-wrap:normal!important;
        font-size:10.5px!important;line-height:1.45!important;letter-spacing:-.6px!important}
      #codex-body[data-tab="towers"] .shop-buy{margin-top:6px!important}
      @media (min-width:900px){
        #codex-body[data-tab="towers"] .codex-row{min-height:0!important;padding:14px 12px!important}
        #codex-body[data-tab="towers"] .ds{font-size:12.5px!important}
      }
      /* 8 工坊末卡右列空修：奇数末卡横跨整行（手机2列/桌面3列） */
      #hud.workshop-open #build-cards .build-card:last-child:nth-child(odd){
        grid-column:1/-1!important}
      @media (min-width:900px){
        #hud.workshop-open #build-cards .build-card:last-child:nth-child(3n+1){
          grid-column:1/-1!important}
        #hud.workshop-open #build-cards .build-card:last-child:nth-child(3n+2){
          grid-column:span 2!important}
      }
      /* 8 桌面：金币条一行不断词、建塔卡并入底栏一线 */
      @media (min-width:561px){
        #gold-canbuy{left:8px!important;top:64px!important;width:max-content!important;
          min-width:0!important;max-width:172px!important;height:auto!important;min-height:40px!important;
          white-space:nowrap!important;flex-wrap:nowrap!important;padding:6px 9px!important;
          font-size:11.5px!important;gap:6px!important}
        #gold-canbuy .gb-text{white-space:nowrap!important;overflow:visible!important;
          text-overflow:clip!important;line-height:1.25!important}
        #gold-canbuy.collapsed{width:max-content!important;max-width:172px!important}
        #codex-hud-btn{left:8px!important;top:112px!important;width:max-content!important;
          min-width:0!important;max-width:172px!important;white-space:nowrap!important;
          font-size:11.5px!important;padding:6px 9px!important}
        #spend-dock{left:max(8px,calc(50% - var(--board-w,1040px)/2 + 8px))!important;
          bottom:calc(8px + env(safe-area-inset-bottom))!important;flex-direction:row!important;
          width:auto!important;gap:6px!important;z-index:21!important}
        .dock-btn{height:66px!important;min-height:66px!important;min-width:142px!important;
          max-width:168px!important;padding:6px 10px!important}
        #bottom-bar{padding-left:min(330px,34vw)!important}
        #hud[data-stage="0"] #bottom-bar,#hud[data-stage="1"] #bottom-bar{
          padding-left:min(170px,20vw)!important}
        #gold-canbuy .gb-go{display:none!important}
      }
      /* r15b 亲眼复查修：图鉴塔卡不重叠、快花牌不压门筹码、提示与快花二选一 */
      #codex-body[data-tab="towers"]{grid-auto-rows:max-content!important;
        align-items:start!important;align-content:start!important}
      #codex-body[data-tab="towers"] .codex-row{height:fit-content!important;
        min-height:fit-content!important}
      body:has(.spend-pill.on) #hint-bar{visibility:hidden!important}
      @media (max-width:560px){
        #spend-rail{left:6px!important;right:176px!important;width:auto!important}
        #spend-rail .spend-pill{width:100%!important;min-width:0!important}
        #spend-rail .sp-main{white-space:nowrap!important;font-size:13px!important}
        #spend-rail .sp-sub{white-space:normal!important;font-size:10px!important}
        #resonance-sub{font-size:7.5px!important;letter-spacing:-1px!important;white-space:nowrap!important}
      }
      .locked-card .tower-thumb{filter:brightness(1.38) saturate(1.12)
        drop-shadow(0 3px 5px rgba(0,0,0,.6))!important}

      /* ===== k34r16 盲判r15改单：遮挡/材质/紧凑 ===== */
      /* P0 可成小签不压建塔·金起：dock 去角标，ready 只亮边 */
      .dock-btn .dot{display:none!important}
      .dock-btn.ready{border-color:#ffe9b0!important;box-shadow:0 0 0 1px rgba(255,233,176,.65),0 3px 0 #4a2c0c,0 8px 18px rgba(0,0,0,.45)!important}
      /* P0 提示与教学排队不叠：教练在场提示让位（JS 同步排队补显） */
      body:has(#coach-card.on) #hint-bar{visibility:hidden!important}
      /* k34r16 提示/教练已抬到筹码行上方，建塔·金起与甲乙门不再被藏/被压 */
      #hud:has(#hint-bar.on) #spend-dock,#hud:has(#hint-bar.on) #gate-btns,
      #hud:has(#coach-card.on) #spend-dock,#hud:has(#coach-card.on) #gate-btns{visibility:visible!important}
      #toast.on{opacity:1!important;visibility:visible!important;transition:none!important}
      body:has(#coach-card.on) #story-banner{display:none!important}
      /* P0 炉火疾驰不被进阶卡压：教练卡抬到筹码/门行上方并收窄，底栏整排露出 */
      #coach-card{bottom:calc(128px + env(safe-area-inset-bottom))!important;width:min(320px,72vw)!important;z-index:24!important}
      @media (max-width:560px){
        #coach-card{left:6px!important;bottom:calc(122px + env(safe-area-inset-bottom))!important;
          width:min(300px,74vw)!important;padding:8px 12px 7px!important}
        #hint-bar{bottom:calc(118px + env(safe-area-inset-bottom))!important}
      }
      /* P0 锁定提示面板内/上方可见：置顶木牌小条，压过一切面板 */
      #toast{z-index:130!important}
      #toast.toast-top{position:fixed!important;top:calc(10px + env(safe-area-inset-top))!important;bottom:auto!important;
        left:50%!important;right:auto!important;transform:translateX(-50%)!important;
        width:max-content!important;max-width:min(94vw,460px)!important;text-align:center!important;
        background:repeating-linear-gradient(93deg,rgba(255,233,176,.07) 0 2px,transparent 2px 9px),
          linear-gradient(180deg,#6b4423,#4a2c14 55%,#38200e)!important;
        border:2px solid #d9a441!important;outline:1px solid rgba(255,233,176,.55);outline-offset:-5px;
        border-radius:11px!important;padding:9px 16px!important;
        box-shadow:0 4px 0 #241708,0 14px 34px rgba(0,0,0,.65)!important}
      /* P0 图鉴上下渐隐+页脚不切卡：正文独立滚动区，收起钮在页脚流内 */
      #codex-overlay .panel{display:flex!important;flex-direction:column!important;overflow:hidden!important}
      #codex-body{flex:1 1 auto!important;min-height:0!important;overflow-y:auto!important;
        padding-top:10px!important;padding-bottom:16px!important;scroll-padding-top:10px;scroll-padding-bottom:16px;
        -webkit-mask-image:linear-gradient(180deg,transparent 0,#000 20px,#000 calc(100% - 20px),transparent 100%)!important;
        mask-image:linear-gradient(180deg,transparent 0,#000 20px,#000 calc(100% - 20px),transparent 100%)!important}
      #codex-close-btn{flex:0 0 auto!important;margin-top:10px!important;position:relative;z-index:2}
      /* P0 标题预览塔不被主钮切：主钮收窄收高，底行紧凑 */
      #title-overlay{padding-bottom:calc(12px + env(safe-area-inset-bottom))!important;gap:10px!important}
      #start-btn{width:min(300px,76vw)!important;padding:13px 20px!important;font-size:21px!important}
      /* P1 材质：木纹+宣纸+描金双线+厚度阴影，消纯黑平涂与单色金渐变 */
      #next-wave-btn{
        background:
          repeating-linear-gradient(91deg,rgba(122,74,22,.16) 0 2px,transparent 2px 11px),
          radial-gradient(120% 150% at 50% 0%,rgba(255,250,230,.95),rgba(246,236,215,.55) 42%,transparent 72%),
          linear-gradient(180deg,#f0d9a4 0%,#e3bd72 46%,#c98f3e 78%,#a96f24 100%)!important;
        border:2px solid #7a4a16!important;outline:1px solid rgba(255,243,214,.8);outline-offset:-6px;
        box-shadow:0 5px 0 #5a3410,0 14px 28px rgba(0,0,0,.55),inset 0 2px 0 rgba(255,255,255,.65),inset 0 -8px 14px rgba(122,74,22,.35)!important;
        color:#33230a!important}
      #next-wave-btn:active{transform:translateY(3px);box-shadow:0 2px 0 #5a3410,0 8px 18px rgba(0,0,0,.5),inset 0 2px 0 rgba(255,255,255,.6)!important}
      .hud-bar,.hud-btn{
background:repeating-linear-gradient(92deg,rgba(255,233,176,.06) 0 2px,transparent 2px 10px),
          linear-gradient(180deg,#4a3520,#33240f 60%,#241708)!important;
        border:1.5px solid #c99a3f!important;outline:1px solid rgba(255,233,176,.4);outline-offset:-4px;
        box-shadow:0 3px 0 rgba(20,12,4,.9),0 10px 22px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,243,214,.35)!important}
      .hud-bar{border-radius:14px!important}
      .skill-btn,.gate-btn,.dock-btn{
        background:repeating-linear-gradient(94deg,rgba(255,233,176,.055) 0 2px,transparent 2px 9px),
          radial-gradient(130% 120% at 50% 0%,rgba(246,236,215,.22),transparent 55%),
          linear-gradient(180deg,#553a1e,#3a2812 58%,#2a1a0c)!important;
        border:1.5px solid #c99a3f!important;outline:1px solid rgba(255,233,176,.38);outline-offset:-4px;
        box-shadow:0 4px 0 #1c1006,0 10px 20px rgba(0,0,0,.5),inset 0 1px 0 rgba(255,243,214,.3)!important}
      .skill-btn.ready,.gate-btn.open{border-color:#ffe9b0!important}
      /* P1 图标同配方：喇叭=铜铃/铜钱，暂停=木牌双纸条，工坊=牌楼木牌 */
      #mute-btn .gf-ic,#pause-btn .gf-ic{display:block;width:24px;height:24px;margin:0 auto;background:center/contain no-repeat}
      #mute-btn.muted .gf-ic{filter:saturate(.25) brightness(.72)}
      #mute-btn.muted::after{content:'';position:absolute;left:8px;right:8px;top:50%;height:2.5px;
        background:#e0553a;border-radius:2px;transform:rotate(-32deg);box-shadow:0 1px 3px rgba(0,0,0,.6)}
      #mute-btn,#pause-btn{position:absolute}
      .gf-ic-pause{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect x='3.5' y='3' width='17' height='18' rx='2.5' fill='%235a3a14' stroke='%23d9a441' stroke-width='1.7'/%3E%3Crect x='5.6' y='5.1' width='12.8' height='13.8' rx='1.6' fill='none' stroke='%23ffe9b0' stroke-width='.8' opacity='.65'/%3E%3Crect x='8' y='7' width='3' height='10' rx='1' fill='%23f6ecd7' stroke='%23c99a3f'/%3E%3Crect x='13' y='7' width='3' height='10' rx='1' fill='%23f6ecd7' stroke='%23c99a3f'/%3E%3C/svg%3E")!important}
      /* P1 冰塔降饱和（卡面/图鉴/塔牌面） */
      .build-card[data-kind="cryo"] .tower-thumb,#codex-body .codex-row[data-kind="cryo"] .tower-thumb{
        filter:saturate(.5) brightness(1.04) contrast(.96)!important}
      /* P1 紧凑：波2底栏并行，甲乙门与建塔/进阶并入一行 */
      @media (max-width:560px){
        #bottom-bar{height:calc(60px + env(safe-area-inset-bottom))!important;padding-top:5px!important}
        .skill-btn{height:50px!important}
        #spend-dock{bottom:calc(66px + env(safe-area-inset-bottom))!important;right:158px!important}
        #gate-btns{bottom:calc(100% + 6px)!important;right:6px!important;gap:4px!important}
        .gate-btn{width:74px!important;height:42px!important;min-height:42px!important;font-size:12.5px!important;padding:1px 2px!important}
        .gate-btn small{font-size:10px!important}
        .dock-btn{min-height:42px!important;height:42px!important;padding:3px 8px!important}
        .dock-btn .dk-main{font-size:13px!important;line-height:1.15!important}
        .dock-btn .dk-sub{font-size:10px!important;line-height:1.15!important}
        #gold-canbuy{font-size:10.5px!important;padding:3px 8px 3px 6px!important;gap:5px!important;min-height:32px!important}
      }
      #gold-canbuy .gb-coin{flex:0 0 auto;width:16px;height:16px;display:inline-block;
        background:url(assets/icon-coin.png) center/contain no-repeat}
      /* P1 图鉴塔卡压高+价格居中 */
      #codex-body[data-tab="towers"] .codex-row{padding:9px 8px!important;gap:3px!important}
      #codex-body[data-tab="towers"] .tower-thumb{width:54px!important;height:54px!important}
      #codex-body[data-tab="towers"] .shop-buy{margin:5px auto 0!important;align-self:center!important;
        min-width:92px!important;text-align:center!important;justify-content:center!important}
      /* P1 局式补满网格：奇数末项横跨整行 */
      #mode-row .mode-btn:nth-child(6),#mode-row .mode-btn:nth-child(10){grid-column:1/-1!important}
      /* P1 桌面底部成组：底栏收进棋盘列宽居中 */
      @media (min-width:561px){
        #bottom-bar{left:50%!important;right:auto!important;transform:translateX(-50%);
          width:min(var(--board-w,1040px),100vw)!important;justify-content:center!important;gap:8px!important}
        #coach-card{bottom:calc(140px + env(safe-area-inset-bottom))!important}
        #skill-btns{flex:0 0 auto!important}
        .skill-btn{flex:0 0 66px!important;min-width:66px!important}
        #hint-bar{bottom:calc(140px + env(safe-area-inset-bottom))!important}
      }

      /* ===== k34r17 七项照描述重写（r18 之上，只带功能与布局，r18 新词保留） ===== */
      /* 1 图标：新表意图标（淬火砧/钱袋/算盘/门钱），去重复角标主图标放大 */
      .gf-ic-anvil{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M2.5 6.5h12l6.5 3.2h-6.8l-2.4 3.1h3.4v3H8.6v-3h3.3L9.4 9.7H2.5z' fill='%23d9a441' stroke='%236b4a12' stroke-width='1.4'/%3E%3Cpath d='M6 20h12' stroke='%23ffe9b0' stroke-width='2.2' stroke-linecap='round'/%3E%3Cpath d='M17.5 2.8l.9 2M20.6 4l-1.8 1.2' stroke='%23ff9a3c' stroke-width='1.8' stroke-linecap='round'/%3E%3C/svg%3E")}
      .gf-ic-coinbag{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M9 3.5h6L13.8 7c3 .9 5 3.5 5 6.7 0 4.2-3 6.8-6.8 6.8s-6.8-2.6-6.8-6.8c0-3.2 2-5.8 5-6.7z' fill='%23c8402a' stroke='%23ffd75d' stroke-width='1.5'/%3E%3Cpath d='M8.4 7.4h7.2' stroke='%23ffd75d' stroke-width='1.8' stroke-linecap='round'/%3E%3Ccircle cx='12' cy='14' r='3' fill='%23ffd75d' stroke='%238a5a10'/%3E%3Crect x='10.9' y='12.9' width='2.2' height='2.2' fill='%235a3a14'/%3E%3C/svg%3E")}
      .gf-ic-abacus{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect x='3.5' y='4' width='17' height='16' rx='2' fill='%235a3a14' stroke='%23d9a441' stroke-width='1.7'/%3E%3Cpath d='M3.5 9.5h17M3.5 15h17' stroke='%23ffd75d' stroke-width='1.3'/%3E%3Cg fill='%23ffd75d'%3E%3Ccircle cx='7.5' cy='6.8' r='1.7'/%3E%3Ccircle cx='11' cy='6.8' r='1.7'/%3E%3Ccircle cx='16.5' cy='6.8' r='1.7' fill='%23c8402a'/%3E%3Ccircle cx='6.5' cy='12.2' r='1.7' fill='%23c8402a'/%3E%3Ccircle cx='13' cy='12.2' r='1.7'/%3E%3Ccircle cx='16.5' cy='12.2' r='1.7'/%3E%3Ccircle cx='9' cy='17.6' r='1.7'/%3E%3Ccircle cx='15.5' cy='17.6' r='1.7' fill='%23c8402a'/%3E%3C/g%3E%3C/svg%3E")}
      .gf-ic-gatecoin{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M4 21V9l8-5 8 5v12' fill='none' stroke='%23d9a441' stroke-width='2.4'/%3E%3Cpath d='M8 21v-6.5a4 4 0 0 1 8 0V21' fill='%235a3a14' stroke='%23ffd75d' stroke-width='1.5'/%3E%3Ccircle cx='17.8' cy='17.8' r='3.6' fill='%23ffd75d' stroke='%238a5a10' stroke-width='1.3'/%3E%3Crect x='16.6' y='16.6' width='2.4' height='2.4' fill='%235a3a14'/%3E%3C/svg%3E")}
      .skill-btn .one-note{display:none!important}
      .skill-btn .gf-ic-flame-lg,.skill-btn .gf-ic-talisman{width:30px!important;height:30px!important;margin:2px auto 0!important}
      .ws-btn-icon,.res-btn-icon{width:30px!important;height:30px!important;margin:2px auto 0!important;display:block}
      #global-oc-btn .oc-icon .gf-ic-anvil{width:30px;height:30px;margin:0 auto}
      #mute-btn.muted::after{display:none!important}
      #mute-btn .gf-ic-speaker,#mute-btn .gf-ic-mute{display:block;width:25px;height:25px;margin:0 auto;background:center/contain no-repeat}
      /* 5 锁定卡：抖动±7px+红 outline（toast 置顶见 main urgent） */
      @keyframes gfShake{20%{transform:translateX(-7px)}40%{transform:translateX(7px)}60%{transform:translateX(-7px)}80%{transform:translateX(7px)}}
      .build-card.locked-card.shake{outline:3px solid #ff5a47!important;outline-offset:2px}
      /* 2 孤行：next/漏敌行 balance 换行 */
      .gf-next,#settlement-body>div{text-wrap:balance}
      /* 3 遮挡：牌面上移半透明、教练左置窄条、提示/快花限宽避机关枢、机缘卡缩小 */
      .sheet{background:rgba(26,20,14,.84)!important;backdrop-filter:blur(7px)}
      #coach-card{left:12px!important;right:auto!important;width:min(252px,64vw)!important}
      #hint-bar{max-width:min(340px,64vw)!important}
      #spend-rail{max-width:min(320px,64vw)!important}
      #event-cards{max-height:30dvh!important;overflow-y:auto}
      .event-card .ev-img{width:44px!important;height:44px!important;background-size:auto 44px!important}
      @media (max-width:560px){
        .sheet{bottom:calc(150px + env(safe-area-inset-bottom))!important;max-height:52dvh!important}
        #hud.workshop-open #build-sheet{bottom:calc(150px + env(safe-area-inset-bottom))!important;max-height:52dvh!important}
        #hud.combat-engaged .sheet{bottom:calc(150px + env(safe-area-inset-bottom))!important}
        .build-card{padding:5px 4px 6px!important}
        .build-card .tower-thumb{width:46px!important;height:46px!important;background-size:auto 46px!important}
        .locked-card .tower-thumb{width:50px!important;height:50px!important;background-size:auto 50px!important}
        #coach-card{left:6px!important;bottom:calc(124px + env(safe-area-inset-bottom))!important;
          width:min(242px,62vw)!important;max-height:34dvh!important;overflow-y:auto}
        #hint-bar{left:6px!important;right:auto!important;transform:none!important;width:auto!important;
          max-width:min(300px,64vw)!important;bottom:calc(124px + env(safe-area-inset-bottom))!important;text-align:left!important}
        #spend-rail{left:6px!important;right:auto!important;width:auto!important;max-width:min(300px,64vw)!important;
          bottom:calc(124px + env(safe-area-inset-bottom))!important;align-items:flex-start!important}
        #event-overlay{padding:0 6px calc(124px + env(safe-area-inset-bottom))!important;justify-content:flex-end!important}
        #event-cards{max-height:26dvh!important;width:min(78vw,calc(100vw - 12px))!important}
        .event-card{padding:8px 9px!important}
        .event-card .ev-img{width:40px!important;height:40px!important;background-size:auto 40px!important}
        .event-card h3{font-size:15px!important;margin:1px 0 3px!important}
        .event-card .gain,.event-card .cost{font-size:12px!important}
        .skill-btn .gf-ic-flame-lg,.skill-btn .gf-ic-talisman{width:21px!important;height:21px!important}
        .ws-btn-icon,.res-btn-icon{width:21px!important;height:21px!important}
        #global-oc-btn .oc-icon .gf-ic-anvil{width:21px;height:21px}
      }
      @media (min-width:561px){
        .sheet{bottom:calc(92px + env(safe-area-inset-bottom))!important;max-height:min(54dvh,520px)!important}
        #hud.workshop-open #build-sheet{bottom:calc(92px + env(safe-area-inset-bottom))!important}
        #coach-card{left:max(12px,calc(50% - var(--board-w,1040px)/2 + 12px))!important;bottom:calc(140px + env(safe-area-inset-bottom))!important}
        #hint-bar{left:max(12px,calc(50% - var(--board-w,1040px)/2 + 12px))!important;right:auto!important;transform:none!important;text-align:left!important}
      }
      /* 4 底栏稳定：第1波起两行全露（甲乙门/技能排/进阶/工坊/共鸣/全塔淬火/雷符），
         布防/战斗/机缘三阶段坐标固定，机缘时不撤建塔/进阶 */
      #hud[data-stage] #gate-btns{display:flex!important}
      #hud[data-stage] #skill-btns{display:flex!important}
      #hud[data-stage] #skill-btns .skill-btn{display:flex!important;flex-direction:column;align-items:center;justify-content:center}
      #hud[data-stage] #dock-build-btn,#hud[data-stage] #dock-upgrade-btn{display:block!important}
      body:has(#event-overlay.on) #spend-dock{visibility:visible!important}
      #next-wave-btn.combat-slot{pointer-events:none;opacity:.88;filter:saturate(.75)}
      @media (max-width:560px){
        #bottom-bar{height:calc(60px + env(safe-area-inset-bottom))!important}
        #hud[data-stage] #next-wave-btn:not(.hidden){order:1;flex:0 0 98px!important;width:98px!important;min-width:98px!important;max-width:98px!important;
          font-size:13.5px!important;padding:4px 2px!important}
        #next-wave-btn small{font-size:9.5px!important;white-space:nowrap}
        #next-wave-btn.hidden{display:block!important;visibility:visible!important}
        #hud[data-stage] #skill-btns{order:2;flex:1 1 auto!important;width:auto!important;gap:4px!important;min-width:0}
        #hud[data-stage] #skill-btns .skill-btn{flex:1 1 0!important;min-width:0!important;max-width:none!important;height:50px!important}
        #hud[data-stage] #spend-dock{left:6px!important;right:158px!important;width:auto!important;
          bottom:calc(76px + env(safe-area-inset-bottom))!important}
        #hud[data-stage] #gate-btns{right:6px!important;bottom:calc(76px + env(safe-area-inset-bottom))!important;gap:4px!important}
        #hud[data-stage] .gate-btn{width:74px!important;height:42px!important;min-height:42px!important}
        #hud[data-stage] .dock-btn{height:42px!important;min-height:42px!important}
        #hud[data-stage] #bottom-bar{justify-content:flex-start!important}
      }
      @media (min-width:561px){
        #bottom-bar{padding-left:min(330px,34vw)!important;justify-content:center!important}
        #hud[data-stage="0"] #bottom-bar,#hud[data-stage="1"] #bottom-bar{padding-left:min(330px,34vw)!important;justify-content:center!important}
        #hud[data-stage] #next-wave-btn:not(.hidden){flex:0 0 168px!important;width:168px!important;min-width:168px!important;max-width:168px!important}
        #next-wave-btn.hidden{display:block!important;visibility:visible!important}
        #hud[data-stage] #skill-btns{flex:0 0 auto!important;width:auto!important}
        #hud[data-stage] #skill-btns .skill-btn{flex:0 0 66px!important;width:66px!important;min-width:66px!important;height:58px!important}
        #hud[data-stage] #gate-btns{flex:0 0 auto!important}
        #hud[data-stage] .gate-btn{width:78px!important;height:58px!important;flex:0 0 auto!important}
      }
      @media (min-width:561px) and (max-width:1100px){
        #bottom-bar{padding-left:238px!important}
        #hud[data-stage="0"] #bottom-bar,#hud[data-stage="1"] #bottom-bar{padding-left:238px!important}
        #hud[data-stage] #next-wave-btn:not(.hidden){flex-basis:140px!important;width:140px!important;min-width:140px!important;max-width:140px!important;font-size:16px!important}
        #hud[data-stage] #skill-btns .skill-btn{flex-basis:58px!important;width:58px!important;min-width:58px!important}
        #hud[data-stage] .gate-btn{width:68px!important}
        .dock-btn{min-width:110px!important}
      }
      /* 7 图鉴塔页收紧：塔图34px/desc10px/按钮34px，底部空白收紧 */
      #codex-body[data-tab="towers"] .codex-row{padding:7px 8px!important;gap:2px!important}
      #codex-body[data-tab="towers"] .codex-thumb{width:34px!important;height:34px!important;flex-basis:34px!important}
      #codex-body[data-tab="towers"] .codex-thumb-img{background-size:auto 34px!important}
      #codex-body[data-tab="towers"] .ds{font-size:10px!important;line-height:1.4!important}
      #codex-body[data-tab="towers"] .shop-buy{min-height:34px!important;height:34px!important;padding:4px 10px!important;margin-top:4px!important}
      .gf-unlock-row{display:flex;align-items:center;gap:12px;text-align:left;margin:4px 0}
      .gf-unlock-img{flex:0 0 56px;width:56px;height:56px;background-size:auto 56px;background-position:left center;background-repeat:no-repeat}
      .gf-unlock-img.gf-ic{background-size:contain;background-position:center}
      /* ===== k34r18 盲判r17改单 ===== */
      /* K33 三层材质：外层木纹 / 中层宣纸 / 卡面铜锈，非同一网格 */
      .panel{background:
        repeating-linear-gradient(93deg,rgba(255,214,150,.05) 0 2px,transparent 2px 23px),
        repeating-linear-gradient(178deg,rgba(0,0,0,.16) 0 1px,transparent 1px 41px),
        linear-gradient(180deg,#3d2812,#261806)!important;
        border:2px solid #8a5f2c!important;outline:1px solid rgba(255,233,176,.34);outline-offset:-7px}
      .sheet,#coach-card{background:
        radial-gradient(90% 70% at 18% 8%,rgba(246,236,215,.13),transparent 55%),
        repeating-linear-gradient(88deg,rgba(246,236,215,.035) 0 1px,transparent 1px 9px),
        linear-gradient(180deg,#43331c,#2b1f10)!important;
        border:2px solid #a87f3a!important;outline:1px solid rgba(246,236,215,.30);outline-offset:-6px}
      .build-card,.codex-row,.event-card,#mode-row .mode-btn{background:
        radial-gradient(60% 50% at 85% 12%,rgba(94,140,116,.20),transparent 60%),
        radial-gradient(50% 42% at 10% 88%,rgba(146,90,44,.22),transparent 62%),
        linear-gradient(180deg,#3a2c18,#2a1e10)!important;
        border:1.5px solid rgba(154,116,62,.72)!important;
        outline:1px solid rgba(255,233,176,.20);outline-offset:-4px}
      .sheet-head,.panel h2,#event-title{background:
        repeating-linear-gradient(93deg,rgba(255,214,150,.06) 0 2px,transparent 2px 19px),
        linear-gradient(180deg,#4a3013,#2e1d0a)!important;
        border:1.5px solid #b98a3e!important;box-shadow:inset 0 0 0 1px rgba(255,233,176,.28),0 6px 14px rgba(0,0,0,.5)}
      .panel h2{padding:5px 22px!important;border-radius:6px 14px 6px 14px!important}
      .sheet-title{letter-spacing:.04em}
      .build-card .nm,.codex-row .nm{display:inline-block;background:linear-gradient(180deg,rgba(92,58,28,.92),rgba(58,36,16,.92));
        border:1px solid rgba(217,164,65,.55);border-radius:4px 10px 4px 10px;padding:1px 9px}
      .codex-row .nm{display:inline-block}
      /* 四态：锁定 / 买不起 / 可买 / 已选 */
      .build-card.locked-card,.codex-row.locked-row{border-style:dashed!important;border-color:rgba(169,164,154,.55)!important;
        filter:saturate(.55);opacity:.86!important}
      .build-card.cant:not(.locked-card){border-color:rgba(192,84,58,.75)!important}
      .build-card.cant:not(.locked-card) .cost{color:#ff9a7a!important}
      .build-card:not(.cant):not(.locked-card),.codex-row:not(.locked-row){border-color:rgba(232,196,118,.85)!important}
      .build-card.recommended,.build-card.chosen,.codex-tab.sel,#mode-row .mode-btn.sel{
        border-color:#c8402a!important;box-shadow:inset 0 0 0 1px rgba(255,233,176,.55),0 0 0 2px rgba(200,64,42,.45),0 8px 18px rgba(0,0,0,.45)!important}
      .shop-buy{background:linear-gradient(180deg,#ecd28a,#c99a3f)!important;color:#33230a!important;
        border:1.5px solid #ffe9b0!important;border-radius:6px 14px 6px 14px!important;font-weight:900}
      .shop-buy.cant{background:linear-gradient(180deg,#5a4038,#3c2a24)!important;color:#ffb0a5!important;
        border-color:rgba(192,84,58,.8)!important;border-style:dashed!important}
      .shop-buy.owned{background:linear-gradient(180deg,#8e2f1c,#6e2113)!important;color:#fff3d6!important;
        border-color:#ffd75d!important}
      .shop-buy:disabled{opacity:1!important}
      /* 图标同配方：铜框宣纸底 */
      .gf-ic,.howto-ic{border-radius:7px;box-shadow:inset 0 0 0 1px rgba(185,138,62,.65)}
      .ws-icon,.codex-thumb{border-radius:10px;background-color:rgba(246,236,215,.08);
        box-shadow:inset 0 0 0 1.5px rgba(185,138,62,.75),inset 0 0 12px rgba(94,140,116,.25)}
      /* 得失印章文字替三角 */
      .event-card .gain,.event-card .cost{display:flex;align-items:flex-start;gap:7px;text-align:left}
      .seal-word{flex:0 0 auto;display:inline-block;background:#c8402a;color:#fff3d6;font-weight:900;
        border:1px solid #ffd75d;border-radius:4px;padding:0 6px;line-height:1.45;font-size:12px}
      .event-card .cost .seal-word{background:#4c4438}
      #event-origin{pointer-events:auto;max-width:min(680px,94vw);text-align:center;font-size:12.5px;font-weight:800;
        color:#ffe9b0;background:rgba(43,29,16,.92);border:1px solid rgba(185,138,62,.8);
        border-radius:6px 14px 6px 14px;padding:5px 14px;line-height:1.45}
      /* 提示条同材质 */
      #hint-bar,#toast,#gold-canbuy,#codex-hud-btn,.dock-btn,.spend-pill,.gate-btn,.skill-btn,.hud-bar,.hud-btn{
        background:repeating-linear-gradient(93deg,rgba(255,214,150,.05) 0 2px,transparent 2px 21px),
          linear-gradient(180deg,#3d2812,#261806)!important;
        border:1.5px solid rgba(185,138,62,.85)!important;
        box-shadow:inset 0 0 0 1px rgba(255,233,176,.22),0 8px 18px rgba(0,0,0,.45)}
      #next-wave-btn{background:repeating-linear-gradient(93deg,rgba(255,255,255,.10) 0 2px,transparent 2px 19px),
          linear-gradient(180deg,#ecd28a,#c99a3f)!important;border:1.5px solid #ffe9b0!important;
        white-space:nowrap!important;overflow:visible!important}
      #next-wave-btn small{white-space:nowrap!important;overflow:visible!important}
      .gate-btn{white-space:nowrap!important;overflow:visible!important}
      .gate-btn small{white-space:nowrap!important;overflow:visible!important;text-overflow:clip!important}
      /* toast 不盖顶栏：置顶条落到顶栏下方 */
      #toast.toast-top{top:calc(118px + env(safe-area-inset-top))!important;bottom:auto!important;
        left:50%!important;right:auto!important;transform:translateX(-50%);z-index:65;
        max-width:min(420px,92vw)!important;text-align:center}
      @media (min-width:561px){#toast.toast-top{top:calc(66px + env(safe-area-inset-top))!important}}
      /* 须知/图鉴末行不被收起遮、折叠不半截、空尾收 */
      #howto-body,#codex-body{-webkit-mask-image:none!important;mask-image:none!important;
        padding-bottom:26px!important;scroll-padding-bottom:30px!important}
      #howto-overlay .panel,#codex-overlay .panel{height:fit-content!important;max-height:calc(100dvh - 20px)!important}
      #codex-body{flex:0 1 auto!important;min-height:0!important}
      .howto-row:last-child,.codex-row:last-child{margin-bottom:4px}
      /* 须知/调理/暂歇/续命收高 */
      #settings-overlay .panel,#pause-overlay .panel,#revive-overlay .panel{
        height:fit-content!important;max-height:calc(100dvh - 28px)!important;padding:14px 18px 13px!important;gap:8px!important}
      #revive-overlay .panel{width:min(430px,94vw)}
      #howto-overlay .panel{width:min(620px,96vw)}
      /* 加载主钮不上跳：进度槽定高占位 + 中段机关预览 */
      #start-btn{height:58px!important;min-height:58px!important}
      #load-track{height:8px!important;flex:0 0 8px;visibility:hidden}
      #load-note{height:18px!important;flex:0 0 18px;visibility:hidden;margin-top:-6px!important}
      #load-preview{position:fixed;left:50%;top:46%;transform:translate(-50%,-50%);z-index:19;
        display:none;align-items:flex-end;gap:10px;padding:10px 16px 8px;pointer-events:none;
        background:rgba(38,24,12,.88);border:1.5px solid rgba(185,138,62,.9);border-radius:8px 18px 8px 18px;
        box-shadow:inset 0 0 0 1px rgba(255,233,176,.25),0 14px 34px rgba(0,0,0,.55)}
      #load-preview.on{display:flex}
      #load-preview figure{margin:0;text-align:center}
      #load-preview .lp-img{width:58px;height:58px;background-size:auto 58px;background-position:left center;background-repeat:no-repeat}
      #load-preview figcaption{font-size:11px;font-weight:900;color:#ffe9b0;margin-top:2px;white-space:nowrap}
      /* 句点行尾/失后断行 */
      .panel,.sheet,.event-card,#toast,#hint-bar,#coach-body{line-break:strict;word-break:keep-all;
        overflow-wrap:break-word;text-wrap:pretty;hanging-punctuation:allow-end}
      .build-card .ds,.codex-row .ds,.howto-row>span:last-child{text-wrap:pretty}
      /* 工坊紧凑：整页不半截 */
      #hud.workshop-open #build-sheet{max-height:min(64dvh,560px)!important}
      #hud.workshop-open .build-card{padding:6px 7px 7px!important}
      #hud.workshop-open .ws-icon{width:36px!important;height:36px!important}
      #hud.workshop-open .build-card .ds{font-size:11px!important;line-height:1.38!important}
      @media (max-width:560px){
        #hud[data-stage] #next-wave-btn:not(.hidden){flex:0 0 118px!important;width:118px!important;
          min-width:118px!important;max-width:118px!important;font-size:13px!important;padding:4px 2px!important}
        #hud[data-stage] #spend-dock{right:166px!important}
        #hud[data-stage] .gate-btn{width:78px!important}
        #hud[data-stage] #skill-btns .skill-btn span{font-size:10.5px!important;white-space:nowrap!important}
        /* 战斗底栏减钮放大字：藏工坊/重复绝技入口，其余放大 */
        #hud[data-phase="combat"] #skill-btns #workshop-btn,#hud[data-phase="combat"] #dock-skill-btn{display:none!important}
        #hud[data-phase="combat"] #skill-btns .skill-btn span{font-size:12px!important}
        #hud[data-phase="combat"] #next-wave-btn{font-size:14.5px!important}
        #hud[data-phase="combat"] .dock-btn .dk-main{font-size:14.5px!important}
        #hud.workshop-open #build-sheet{max-height:calc(100dvh - 190px)!important;bottom:calc(124px + env(safe-area-inset-bottom))!important}
        #hud.workshop-open #build-cards{gap:6px!important}
        #hud.workshop-open .build-card{padding:5px 7px 6px!important;min-height:0!important}
        #hud.workshop-open .ws-icon{width:30px!important;height:30px!important}
        #hud.workshop-open .build-card .nm{font-size:13.5px!important;line-height:1.2!important}
        #hud.workshop-open .build-card .cost{font-size:13px!important;line-height:1.15!important}
        #hud.workshop-open .build-card .ds{font-size:10.5px!important;line-height:1.28!important}
        #codex-hud-btn{right:8px!important;max-width:48vw!important;white-space:nowrap!important;overflow:hidden!important}
        #load-preview{top:42%}
        #load-preview .lp-img{width:46px;height:46px;background-size:auto 46px}
      }
      @media (min-width:561px){
        .gate-btn{width:96px!important;min-width:96px!important}
        #hud[data-phase="combat"] #skill-btns #workshop-btn{display:none!important}
        #hud[data-phase="combat"] #skill-btns .skill-btn{flex-basis:76px!important;width:76px!important}
        #hud[data-phase="combat"] #skill-btns .skill-btn span{font-size:12.5px!important}
        #hud[data-phase="combat"] #next-wave-btn{font-size:17px!important}
      }
      /* k34r18 删时钟/骰子/爱心/闪电/奖杯/∞：同配方器物图（宫灯/铜钱/机关枢/雷符/旗/双门环/霜弧） */
      .gf-ic-clock,.howto-ic-clock{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M7 3h10M12 3v3' stroke='%23ffd75d' stroke-width='2' stroke-linecap='round'/%3E%3Crect x='6' y='6' width='12' height='12' rx='4' fill='%23c8402a' stroke='%23ffd75d' stroke-width='1.6'/%3E%3Cpath d='M12 9c1.6 2 1.6 4 0 6-1.6-2-1.6-4 0-6z' fill='%23ffd75d'/%3E%3Cpath d='M8 21h8' stroke='%23ffd75d' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E")!important}
      .gf-ic-dice,.howto-ic-dice{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Ccircle cx='12' cy='12' r='9' fill='%23d9a441' stroke='%236b4a12' stroke-width='1.6'/%3E%3Crect x='8.6' y='8.6' width='6.8' height='6.8' fill='%233a2410'/%3E%3Ccircle cx='12' cy='12' r='7' fill='none' stroke='%23ffe9b0' stroke-width='1.2'/%3E%3C/svg%3E")!important}
      .gf-ic-heart,.howto-ic-heart{background-image:url(assets/core-heart.png)!important;background-size:contain!important;background-position:center!important}
      .gf-ic-bolt,.howto-ic-bolt{background-image:url(assets/fx-arc.png)!important;background-size:contain!important;background-position:center!important}
      .gf-ic-trophy,.howto-ic-trophy{background-image:url(assets/upgrade-banner.png)!important;background-size:contain!important;background-position:center!important}
      .gf-ic-infinity,.howto-ic-infinity{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect x='3' y='4' width='18' height='16' rx='2' fill='%238e2f1c' stroke='%23d9a441' stroke-width='1.6'/%3E%3Cpath d='M12 4v16' stroke='%23d9a441' stroke-width='1.4'/%3E%3Ccircle cx='7.5' cy='10' r='2.4' fill='none' stroke='%23ffd75d' stroke-width='1.8'/%3E%3Ccircle cx='16.5' cy='10' r='2.4' fill='none' stroke='%23ffd75d' stroke-width='1.8'/%3E%3Cpath d='M5 16.5h14' stroke='%235a3a14' stroke-width='2.4'/%3E%3C/svg%3E")!important}
      .gf-ic-wind,.howto-ic-wind{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23e8bc5e' stroke-width='2' stroke-linecap='round'%3E%3Cpath d='M12 3v18M4.5 7.5l15 9M19.5 7.5l-15 9'/%3E%3Ccircle cx='12' cy='12' r='2.2' fill='%23c8402a' stroke='none'/%3E%3C/svg%3E")!important}
    `;
    document.head.appendChild(style);
    // 压力红晕 + 机关枢危急牌（表现层自建 DOM，不改 index.html）
    if (!document.getElementById('pressure-vignette')) {
      const vig = document.createElement('div'); vig.id = 'pressure-vignette';
      document.body.appendChild(vig);
      const alarm = document.createElement('div'); alarm.id = 'core-alarm';
      document.body.appendChild(alarm);
    }
    // 收局增强：main 写入收局体后注入绝境反杀/下一个启封卡（不改 main.ts）
    const settleBody = document.getElementById('settlement-body');
    if (settleBody) {
      new MutationObserver(() => this.enhanceSettlement())
        .observe(settleBody, { childList: true });
    }
    // 加载进度：监听开始钮文案里的百分比渲染进度条；钮本身可先点（加载完自转开局）
    const startBtn = document.getElementById('start-btn');
    if (startBtn && !document.getElementById('load-track')) {
      const track = document.createElement('div'); track.id = 'load-track';
      const fill = document.createElement('div'); fill.id = 'load-fill';
      track.appendChild(fill);
      const note = document.createElement('div'); note.id = 'load-note';
      note.textContent = getLanguage() === 'zh' ? '棋盘就绪后可启局' : 'Start unlocks when the board is ready';
      startBtn.after(note); startBtn.after(track);
      // k34r18 加载中段棋盘预览机关图：机关枢/连弩/霹雳炮本物图，绝对定位不挤主钮
      const preview = document.createElement('div'); preview.id = 'load-preview';
      const zhP = getLanguage() === 'zh';
      preview.innerHTML = [['core-heart', zhP ? '机关枢' : 'Heartgear'],
        ['tower-cannon', zhP ? '连弩塔' : 'Crossbow'],
        ['tower-mortar', zhP ? '霹雳炮' : 'Mortar']]
        .map(([img, cap]) => `<figure><div class="lp-img" style="background-image:url(assets/${img}.png)"></div><figcaption>${cap}</figcaption></figure>`).join('');
      document.body.appendChild(preview);
      const sync = () => {
        const m = /(\d+)%/.exec(startBtn.textContent || '');
        if (m) { // k34r18 定高槽位只切可见性，主钮不上跳；中段机关预览同显
          track.style.visibility = 'visible'; note.style.visibility = 'visible';
          document.getElementById('load-preview')?.classList.add('on');
          fill.style.width = `${Math.max(8, Number(m[1]))}%`;
        }
        else {
          fill.style.width = '100%'; track.style.visibility = 'hidden'; note.style.visibility = 'hidden';
          document.getElementById('load-preview')?.classList.remove('on');
        }
      };
      new MutationObserver(sync).observe(startBtn, { childList: true, characterData: true, subtree: true });
      sync();
    }
    // 全塔淬火钮 emoji 换游戏内机件图
    const ocIcon = document.querySelector('#global-oc-btn .oc-icon');
    if (ocIcon) ocIcon.innerHTML = '<span class="gf-ic gf-ic-anvil" style="display:block;margin:0 auto"></span>'; // k34r17重写 全塔淬火=砧
    this.installEmojiScrubber();
    $('build-close').addEventListener('click', () => this.closeSheets());
    // 牌面内任何点按都续宽限: 战斗自转收起绝不关掉玩家正在点的牌面
    document.addEventListener('pointerdown', (ev) => {
      if ((ev.target as HTMLElement).closest?.('.sheet,#coach-card')) {
        this.sheetTouchedAt = performance.now();
      }
    }, true);
    $('tower-close').addEventListener('click', () => this.closeSheets());
    $('next-wave-btn').addEventListener('click', () => {
      this.deps.audio.unlock();
      // r18 首波漏守卫：第1波不足2塔先拦一次并指第二处塔影，再点可强行开闸（不锁老手）
      const s = this.deps.getState();
      if (s && s.wave === 1 && s.phase === 'prep' && s.towers.length < 2 && !this.wave1GateWarned) {
        this.wave1GateWarned = true;
        this.showHint(getLanguage() === 'zh'
          ? '一座塔守不住第1波：再点一处发光塔影建第2座（再点开闸可强行迎敌）'
          : 'One tower will leak Wave 1: build a second on the other ghost (tap again to force)', 6000);
        return;
      }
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
      const s0 = this.deps.getState();
      // r13 雷符试锋：未启封也能在前3波亲手打（爽点进战场），第4波起恢复启封门槛
      if (!this.deps.arcUnlocked() && !(s0 && s0.wave <= 3)) { this.deps.toast(getLanguage() === 'zh' ? '雷符试锋已毕：守完3局启封，或枢币铺子90枢币提前买' : 'Lightning trial over: finish 3 runs, or 90 coins in the Coin Shop'); return; } // k34r17重写
      const s = s0;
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
    // 工坊钮（第五轮新金币出口入口）：挂到绝技钮排末尾
    const wsBtn = document.createElement('button');
    wsBtn.id = 'workshop-btn';
    wsBtn.className = 'skill-btn';
    wsBtn.innerHTML = '<span class="ws-btn-icon gf-ic gf-ic-hammer"></span>' // k34r17重写 底栏工坊=锤
      + '<span id="workshop-name"></span><span id="workshop-sub" style="color:var(--brass-hi);font-weight:900"></span>';
    wsBtn.addEventListener('click', () => {
      this.deps.audio.unlock();
      if (this.workshopOpen) { this.closeSheets(); return; }
      this.hideCoach();
      this.workshopOpen = true;
      this.sheetKey = '';
      this.renderWorkshopSheet();
      const cur = this.deps.getState();
      if (cur) this.syncWorkshopDisabled(cur); // 打开当帧 disabled 与当前金币一致，不等下一次状态推送
      $('tower-sheet').classList.remove('on');
      $('build-sheet').classList.add('on');
      this.deps.onSheetChange(true);
      $('hud').classList.add('sheet-open', 'workshop-open');
    });
    $('skill-btns').appendChild(wsBtn);
    this.workshopBtn = wsBtn;
    // 共鸣蓄势钮：常驻绝技排，显示蓄势数；深压时红脉冲，点击 dispatch useResonance
    const resBtn = document.createElement('button');
    resBtn.id = 'resonance-btn';
    resBtn.className = 'skill-btn';
    resBtn.innerHTML = '<span class="res-btn-icon gf-ic gf-ic-bell"></span>' // 共鸣保留铃
      + '<span id="resonance-name"></span><span class="res-charges" id="resonance-charges">×0</span>'
      + '<span class="res-sub" id="resonance-sub"></span>';
    resBtn.addEventListener('click', () => {
      this.hideResCoach();
      this.deps.audio.unlock();
      const s = this.deps.getState();
      if (!s) return;
      const info = this.readResonance(s);
      if ((s.resonanceLeft ?? 0) > 0) {
        // 生效中优先报剩余秒数，蓄势为 0 时绝不误报「没牌/在手」
        this.deps.toast(t('resonanceActive', { n: Math.ceil(s.resonanceLeft ?? 0) }));
        return;
      }
      if (info.charges <= 0) {
        this.deps.toast(t('resonanceEmpty'));
        return;
      }
      const ev = this.deps.dispatch({ type: 'useResonance' });
      if (ev.some((e) => (e as { type: string }).type === 'actionRejected')) {
        this.deps.toast(t('resonanceEmpty'));
      } else {
        this.deps.audio.playSfx('upgrade');
        const pr = this.readPressureHud(s);
        this.banner(pr.deep || pr.critical ? t('desperateResonance') : t('resonanceFired'));
      }
    });
    $('skill-btns').appendChild(resBtn);
    // k34r17重写 去重复角标：主图标已放大表意，不再叠同义小徽
    // 深压提示条本身就是大号打牌钮（陌生人不用找小钮）
    $('resonance-chip').addEventListener('click', () => resBtn.click());
    // r10 快花栏：绝学提示在上、一键花金在下，战斗中常驻可点
    const rail = document.createElement('div');
    rail.id = 'spend-rail';
    const specBtn = document.createElement('button');
    specBtn.id = 'spec-ready-btn';
    specBtn.className = 'spend-pill';
    specBtn.addEventListener('click', () => {
      this.deps.audio.unlock();
      const tgt = this.specTarget;
      if (tgt) this.onCell(tgt.col, tgt.row); // 直达该塔牌面择绝学（布防期牌面打开即暂停倒计时）
    });
    const quickBtn = document.createElement('button');
    quickBtn.id = 'quick-spend-btn';
    quickBtn.className = 'spend-pill';
    quickBtn.addEventListener('click', () => { this.deps.audio.unlock(); this.doQuickSpend(); });
    // 升格攒钱目标 pill（后期大额消费常驻入口：够钱直达塔牌面升格，不够显示还差多少）
    const evolveBtn = document.createElement('button');
    evolveBtn.id = 'evolve-ready-btn';
    evolveBtn.className = 'spend-pill';
    evolveBtn.addEventListener('click', () => {
      this.deps.audio.unlock();
      const tgt = this.evolveTarget;
      const s = this.deps.getState();
      const tower = tgt && s ? s.towers.find((tw) => tw.id === tgt.id) : undefined;
      if (tgt && tower && tower.level === 4) { this.onCell(tower.col, tower.row); return; }
      // 目标已升格/拆卖：清钉并按当前候选刷新牌面，绝不打开另1座塔冒充牌面目标
      this.pinnedEvolveId = null;
      this.evolveTarget = null;
      this.evolveKey = '';
      if (s) this.renderState(s);
    });
    rail.append(evolveBtn, specBtn, quickBtn);
    $('hud').appendChild(rail);
    this.specBtn = specBtn;
    this.quickBtn = quickBtn;
    this.evolveBtn = evolveBtn;
    this.installDiscoverability();
    $('codex-close-btn').addEventListener('click', () => {
      $('codex-overlay').classList.remove('on');
      // 图鉴也算操作牌面：关图鉴后若底下还有牌面开着，保持布防暂停
      this.deps.onSheetChange($('build-sheet').classList.contains('on')
        || $('tower-sheet').classList.contains('on'));
      this.deps.audio.playSfx('ui');
    });
  }

  /** emoji 图标映射：strings/index/main 不能改，渲染层把 emoji 文本节点换成游戏内图标。 */
  private installEmojiScrubber(): void {
    const MAP: Record<string, string> = {
      '\u{1F381}': 'coin', '\u{1F512}': 'lock', '\u2764': 'core', '\u{1F4B0}': 'coin',
      '\u{1FA99}': 'coin', '\u2699': 'gear', '\u26A1': 'talisman', '\u{1F525}': 'fire',
      '\u2705': 'check', '\u{1F3C6}': 'banner', '\u{1F5FA}': 'map', '\u{1F50A}': 'speaker',
      '\u{1F507}': 'mute', '\u23F8': 'pause', '\u2605': 'star',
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
    const chip = document.createElement('div'); chip.id = 'gold-canbuy';
    chip.setAttribute('role', 'button');
    // r13 说明面板：点「金币能买什么 · 点开」真开价目面板（旧版只展开横幅 5 秒，盲判读成点不开）
    const explain = document.createElement('div'); explain.id = 'gold-explain';
    const renderExplain = () => {
      const zh = getLanguage() === 'zh';
      explain.innerHTML = `<button id="gold-explain-x" aria-label="${zh ? '关闭说明' : 'Close'}">×</button>`
        + `<h3>${zh ? '金币去处' : 'Where gold goes'}</h3><ul>`
        + (zh
          ? '<li><b>建塔</b> 50金起 · 点棋盘空位</li>'
            + '<li><b>进阶/绝学</b> 点已建的塔</li>'
            + '<li><b>全塔淬火</b> 45金起 · 全塔涨杀伤</li>'
            + '<li><b>甲门190金 / 乙门280金</b> · 首局前3波甲门不收金试开，开门多赏金</li>'
            + '<li><b>工坊</b> 护甲190金起 · 岔路160金 · 押注90金</li>'
            + '<li><b>留金生利</b> 每100金多2金，至多10金</li>'
          : '<li><b>Build</b> from 50g · tap a pad</li>'
            + '<li><b>Upgrade / Spec</b> tap a tower</li>'
            + '<li><b>All-Tower Tempering</b> from 45g</li>'
            + '<li><b>Gate Jia 190g / Yi 280g</b> · Jia trial-opens free in first-run waves 1-3</li>'
            + '<li><b>Workshop</b> plating 190g+ · branch 160g · wager 90g</li>'
            + '<li><b>Interest</b> +2g per 100g saved, max +10g</li>')
        + `</ul><button id="gold-explain-go">${zh ? '进工坊花金币' : 'Open Workshop'}</button>`;
      explain.querySelector('#gold-explain-x')?.addEventListener('click', (e) => {
        e.stopPropagation(); explain.classList.remove('on');
      });
      explain.querySelector('#gold-explain-go')?.addEventListener('click', (e) => {
        e.stopPropagation(); explain.classList.remove('on'); this.workshopBtn?.click();
      });
    };
    explain.addEventListener('pointerdown', (e) => e.stopPropagation());
    // r14 一次点击直开面板：用 pointerdown 而非 click——战斗中金币变化会重写条内
    // DOM，click 可能被吞（点一下没反应、要点第二下）；按下即开，并守卫棋盘防穿透。
    chip.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation(); ev.preventDefault();
      const now = performance.now();
      if (now - Number(chip.dataset.lastTap || 0) < 350) return; // 同一次点按双发去重，不开后立刻关
      chip.dataset.lastTap = String(now);
      (window as unknown as { __gfDomGuardUntil?: number }).__gfDomGuardUntil = performance.now() + 600;
      this.deps.audio.unlock();
      if ((ev.target as HTMLElement).closest('.gb-go')) { explain.classList.remove('on'); this.workshopBtn?.click(); return; }
      if (explain.classList.contains('on')) { explain.classList.remove('on'); return; }
      renderExplain();
      explain.classList.add('on');
    });
    chip.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); });
    hud.appendChild(chip);
    hud.appendChild(explain);
    const codexBtn = document.createElement('button'); codexBtn.id = 'codex-hud-btn';
    codexBtn.addEventListener('click', () => { this.deps.audio.unlock(); this.openCodex(); });
    hud.appendChild(codexBtn);
    const dock = document.createElement('div'); dock.id = 'spend-dock';
    const mk = (id: string, fn: () => void) => {
      const b = document.createElement('button'); b.id = id; b.className = 'dock-btn';
      b.innerHTML = `<span class="dk-main"></span><span class="dk-sub"></span>`; // r16 去「可成」小签：与引导重复喊，ready 高亮已够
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
      if (up) { this.onCell(up.tower.col, up.tower.row); return; }
      const evo = this.evolutionCandidate(s);
      if (evo) { this.onCell(evo.tower.col, evo.tower.row); return; }
      this.deps.toast(v('dockUpgradeNone'));
    });
    mk('dock-skill-btn', () => {
      const s = this.deps.getState(); if (!s) return;
      if (s.phase === 'combat' && s.skillCooldowns.overload <= 0) {
        this.deps.dispatch({ type: 'useOverload' });
      } else this.deps.toast(v('dockSkillPrep'));
    });
    hud.appendChild(dock);
    const coach = document.createElement('div'); coach.id = 'coach-card';
    coach.innerHTML = '<button id="coach-x" aria-label="关闭">✕</button><div id="coach-title"></div><div id="coach-body"></div>'
      + '<button id="coach-go"></button><button id="coach-skip"></button>';
    hud.appendChild(coach);
    $('coach-x').addEventListener('click', () => {
      if (this.coachKind) this.markCoachDone(this.coachKind);
      this.hideCoach();
    });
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
    window.clearTimeout(this.coachTimer);
    this.coachKind = null;
    document.getElementById('coach-card')?.classList.remove('on');
    if (this.pendingHint) { const h = this.pendingHint; this.pendingHint = null; this.showHint(h.text, h.ms); }
  }
  /** 系统钮逐个引入的一句说明（每样只教一次，存档记住；与教程卡排队不叠盖）。 */
  private introHint(id: string, zhText: string, enText: string): void {
    if (this.introShownRun.has(id) || this.coachDone[`intro-${id}`]) return;
    this.introShownRun.add(id);
    this.markCoachDone(`intro-${id}`);
    this.introHintUntil = performance.now() + 5200;
    this.hideCoach();
    this.showHint(getLanguage() === 'zh' ? zhText : enText, 5200);
  }
  private showCoach(kind: 'upgrade' | 'skill' | 'spec', title: string, body: string, go: string): void {
    if (document.getElementById('wave-banner')?.classList.contains('on')) return; // r15 横幅优先，教程排队后到
    if (this.coachKind === kind) return;
    // k34r16 教学与提示排队不叠：教练上场，提示先收起排队、教练走后补显
    if ($('hint-bar').classList.contains('on') && !this.pendingHint) {
      const txt = $('hint-bar').textContent?.replace(/×\s*$/, '').trim();
      if (txt) this.pendingHint = { text: txt, ms: 3200 };
    }
    this.hideHint();
    this.markCoachDone(kind); // r16 显示即记已教：每类只说一次，说完消失不再跨波重复
    this.coachKind = kind;
    this.coachShownAt = performance.now();
    $('coach-title').textContent = title;
    $('coach-body').innerHTML = keepPhrasesHtml(body);
    $('coach-go').textContent = go;
    $('coach-skip').textContent = v('coachSkip');
    $('coach-card').classList.add('on');
    this.deps.audio.playSfx('upgrade');
    // r12 教程卡自动消失（绝技已备6秒/其余10秒），不常驻盖左下；消失后20秒内不重弹同类
    window.clearTimeout(this.coachTimer);
    this.coachTimer = window.setTimeout(() => {
      this.coachAutoHiddenKind = kind;
      this.coachAutoHiddenUntil = performance.now() + 20000;
      this.hideCoach();
    }, kind === 'skill' ? 6000 : 10000);
  }

  /** 本局某遗物是否生效（双槽）：优先 sim 快照 relicIds，兜底存档双槽佩带。 */
  private hasRelic(s: SimState, id: string): boolean {
    if (s.relicIds) return s.relicIds.includes(id);
    const cd = this.deps.codexData();
    return (cd.equippedRelic === id || cd.equippedRelic2 === id)
      && cd.unlocks.includes(`relic:${id}`);
  }

  /** 升格候选：4 级绝学塔且本局名额未满；买得起优先，其次投入最高（玩家的主力塔）。
   *  目标牌一旦显示即钉住该塔（pinnedEvolveId），金币跨过另1座的价、投入变化都不换目标，
   *  直到该塔升格/拆卖/名额满——牌面与点开的牌面永远是同1座。 */
  private evolutionCandidate(s: SimState):
    { tower: SimState['towers'][number]; cost: number } | null {
    if ((s.evolutionsUsed ?? 0) >= (s.evolutionCap ?? 2)) { this.pinnedEvolveId = null; return null; }
    if (this.pinnedEvolveId !== null) {
      const pinned = s.towers.find((tw) => tw.id === this.pinnedEvolveId && tw.level === 4);
      if (pinned) return { tower: pinned, cost: evolutionCost(pinned.kind) };
      this.pinnedEvolveId = null;
    }
    const cands = s.towers.filter((tw) => tw.level === 4)
      .map((tw) => ({ tower: tw, cost: evolutionCost(tw.kind) }));
    if (!cands.length) return null;
    const rank: Record<string, number> = { mortar: 0, tesla: 1, rivet: 2, cryo: 3, sniper: 4, furnace: 5, beacon: 6 };
    cands.sort((a, b) => (Number(s.gold >= b.cost) - Number(s.gold >= a.cost))
      || (rank[a.tower.kind] - rank[b.tower.kind]) || b.tower.invested - a.tower.invested);
    return cands[0];
  }

  /** 最便宜的下一步进境：进阶（3级以下）或绝学（3级），金币够的优先。 */
  private cheapestUpgrade(s: SimState):
    { tower: SimState['towers'][number]; cost: number; spec: boolean } | null {
    const cands = s.towers.filter((tw) => tw.level < 4).map((tw) => tw.level === 3
      ? { tower: tw, cost: this.specMinCost(s, tw), spec: true }
      : { tower: tw, cost: towerDisplay(tw.kind).costs[tw.level as 1 | 2], spec: false });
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
    const data = this.deps.codexData();
    const a = collectionCount(data.unlocks, data.achievements);
    return t('collection', { a, b: META_CATALOG.length }); // 枢币数在图鉴牌面/题字屏，常驻不重复
  }

  private renderDiscoverability(s: SimState): void {
    const zh = getLanguage() === 'zh';
    const phase = s.phase === 'prep' || s.phase === 'combat' || s.phase === 'eventChoice'; // k34r17重写 机缘时不撤建塔/进阶
    const up = this.cheapestUpgrade(s);
    const unlocked = this.deps.unlockedTowers();
    const buildCost = Math.min(...TOWERS.filter((td) => unlocked.includes(td.kind))
      .map((td) => td.costs[0]));
    const cd = Math.ceil(s.skillCooldowns.overload);
    const mobile = window.innerWidth < 560;
    const key = [s.phase, Math.floor(s.gold), s.towers.map((tw) => `${tw.id}:${tw.level}`).join(','),
      cd, s.wave, zh, mobile, this.deps.completedRuns(), unlocked.length,
      this.deps.codexData().cores, this.deps.codexData().unlocks.length,
      s.evolutionsUsed ?? 0, s.globalOvercharge ?? 0].join('|');
    if (key !== this.dockKey) {
      this.dockKey = key;
      const setDock = (id: string, main: string, sub: string, ready: boolean) => {
        const b = document.getElementById(id); if (!b) return;
        (b.querySelector('.dk-main') as HTMLElement).textContent = main;
        (b.querySelector('.dk-sub') as HTMLElement).textContent = sub;
        b.classList.toggle('ready', ready && phase);
        (b as HTMLElement).style.display = phase ? '' : 'none';
      };
      setDock('dock-build-btn', mobile && !zh ? `Build ${buildCost}g+`
        : `${zh ? '建塔' : 'Build'} · ${buildCost}${zh ? '金起' : 'g+'}`,
        v('dockBuildSub'), s.gold >= buildCost);
      const evo = this.evolutionCandidate(s);
      if (!up && evo) {
        const name = L(towerDisplay(evo.tower.kind).name);
        setDock('dock-upgrade-btn',
          zh ? `升格5级 · ${evo.cost}金` : mobile ? `Ascend ${evo.cost}g` : `Ascend to level 5 · ${evo.cost}g`,
          s.gold >= evo.cost
            ? (zh ? `${name} · 可以了，点我` : `${name} · ready, tap`)
            : (zh ? `${name} · 还差 ${Math.ceil(evo.cost - s.gold)} 金`
              : `${name} · need ${Math.ceil(evo.cost - s.gold)}g`),
          s.gold >= evo.cost);
      } else if (!up) {
        setDock('dock-upgrade-btn', v('dockUpgrade'),
          s.towers.length ? v('dockUpgradeMaxed') : v('dockUpgradeNone'), false);
      } else {
        const name = L(towerDisplay(up.tower.kind).name);
        const sub = up.spec
          ? v('dockSpecSub', { name, c: up.cost })
          : v('dockUpgradeSub', { name, n: up.tower.level, n2: up.tower.level + 1, c: up.cost });
        setDock('dock-upgrade-btn',
          `${zh ? '进阶' : 'Upgrade'} · ${up.cost}${zh ? '金' : 'g'}`,
          s.gold >= up.cost ? sub : `${sub} · ${v('dockNeedGold', { n: Math.ceil(up.cost - s.gold) })}`,
          s.gold >= up.cost);
      }
      const skillReady = s.phase === 'combat' && cd <= 0;
      setDock('dock-skill-btn', mobile ? (zh ? '绝技牌' : v('overload')) : `${zh ? '绝技牌' : 'Skill'} · ${v('overload')}`,
        skillReady ? (mobile && zh ? `${v('overload')} · ${v('dockSkillReady')}` : v('dockSkillReady'))
          : cd > 0 ? v('dockSkillCd', { n: cd }) : v('dockSkillPrep'),
        skillReady);
      // 金币旁显性提示能买什么（只列买得起的，全买不起列最近的一个）
      const buys: string[] = [];
      if (s.gold >= buildCost) buys.push(v('goldBuyBuild', { n: buildCost }));
      if (up && s.gold >= up.cost) buys.push(up.spec
        ? v('goldBuySpec', { n: up.cost }) : v('goldBuyUpgrade', { n: up.cost }));
      if (evo && s.gold >= evo.cost) buys.push(v('goldBuyEvolve', { n: evo.cost }));
      const ocCost = globalOverchargeCost(s.globalOvercharge ?? 0);
      if ((s.globalOvercharge ?? 0) < GLOBAL_OVERCHARGE_CAP && s.gold >= ocCost) {
        buys.push(v('goldBuyGlobal', { n: ocCost }));
      }
      /* 工坊入口已有金签按钮，横幅不再复述 */
      const chip = document.getElementById('gold-canbuy');
      if (chip) {
        // 横幅只报能买什么；右侧金签是明确的工坊入口按钮，点签进工坊（不藏横幅里猜）。
        if (!chip.dataset.autoTimer && phase) {
          chip.dataset.autoTimer = '1';
          window.setTimeout(() => {
            chip.dataset.autoCollapsed = '1'; this.dockKey = '';
            const st = this.deps.getState(); if (st) this.renderState(st);
          }, 5000); // r9 首次展示 5 秒后收起小签，不长期压棋盘
        }
        const collapsed = (this.deps.completedRuns() >= 1 || chip.dataset.autoCollapsed === '1')
          && !chip.dataset.expanded;
        chip.classList.toggle('collapsed', collapsed);
        const desk = window.innerWidth >= 561;
        const label = collapsed
          ? (desk ? (zh ? '金币去处' : 'Gold goes to') : (zh ? '金币去处 · 点开' : 'Where gold goes · tap'))
          : buys.length
            ? (desk ? buys.slice(0, 2).join(' · ') : v('goldCanBuy', { list: buys.slice(0, 3).join(' · ') }))
            : (zh ? `攒${buildCost}金建塔` : `Save ${buildCost}g`);
        // r14 文案没变不重写 DOM：条内节点稳定，点按不被重渲染吞掉
        const chipHtml = `<span class="gb-coin" aria-hidden="true"></span><span class="gb-text">${esc(label)}</span>`
          + `<span class="gb-go">${zh ? '进工坊' : 'Workshop'} ›</span>`;
        if (chip.dataset.html !== chipHtml) { chip.dataset.html = chipHtml; chip.innerHTML = chipHtml; }
        (chip as HTMLElement).style.display = phase ? '' : 'none';
      }
      const codexBtn = document.getElementById('codex-hud-btn');
      if (codexBtn) {
        codexBtn.innerHTML = `${esc(zh ? '图鉴' : 'Codex')} <b>${esc(this.codexProgressText())}</b>`;
        (codexBtn as HTMLElement).style.display = phase ? '' : 'none';
      }
    }
    this.maybeCoach(s, up);
  }

  /** 首局引导链：绝技（第1波战斗）→ 进阶（第2波布防）→ 绝学（到3级），强提示可跳过。 */
  private maybeCoach(s: SimState,
    up: { tower: SimState['towers'][number]; cost: number; spec: boolean } | null): void {
    if (this.deps.completedRuns() >= 2) { this.hideCoach(); return; }
    if (this.coachSuppressedWave === s.wave && s.phase === 'combat') return; // 深压收起后本波不再弹
    if (performance.now() < this.introHintUntil) return; // r17 波表提示在场，教练卡排队后到
    const sheetOpen = $('hud').classList.contains('sheet-open');
    if (sheetOpen || (s.phase !== 'prep' && s.phase !== 'combat')) return;
    const coachSuppressed = (k: string) => this.coachAutoHiddenKind === k
      && performance.now() < this.coachAutoHiddenUntil;
    const lv3 = s.towers.find((tw) => tw.level === 3);
    if (lv3 && !coachSuppressed('spec') && !this.coachDone.spec
      && (s.gold >= this.specMinCost(s, lv3) || !this.coachShown.has('spec'))) {
      this.showCoach('spec', v('coachSpecTitle'),
        v('coachSpecBody', { name: L(towerDisplay(lv3.kind).name) }), v('coachGoSpec'));
      return;
    }
    if (s.phase === 'prep' && s.wave >= 2 && up && !up.spec && !coachSuppressed('upgrade') && s.gold >= up.cost
      && !this.coachDone.upgrade) {
      this.showCoach('upgrade', v('coachUpgradeTitle'),
        v('coachUpgradeBody', { name: L(towerDisplay(up.tower.kind).name), c: up.cost }),
        v('coachGoUpgrade'));
      return;
    }
    // r13 绝技提示改险情触发：怪真压过半程才喊出手，不在顺风时教学
    const pressed = s.enemies.filter((e) => e.pathProgress >= 0.5).length;
    if (s.phase === 'combat' && s.wave <= 3 && !coachSuppressed('skill')
      && (pressed >= 2 || s.enemies.length >= 8)
      && s.skillCooldowns.overload <= 0 && !this.coachDone.skill) {
      this.showCoach('skill', v('coachSkillTitle'), v('coachSkillBody'), v('coachGoSkill'));
      return;
    }
    if (this.coachKind === 'skill' && s.skillCooldowns.overload > 0) this.hideCoach();
  }


  resetRun(): void {
    this.airdropsLeft = 2;
    this.secondTowerHintShown = false;
    this.wave1GateWarned = false;
    this.storyShownFor.clear();
    this.hintStage = 0;
    this.aimArmed = false;
    this.quickKey = ''; this.specKey = ''; this.specTarget = null;
    this.evolveKey = ''; this.evolveTarget = null; this.pinnedEvolveId = null;
    this.dockKey = ''; this.coachShown.clear(); this.hideCoach(); this.pendingHint = null; this.introShownRun.clear();
    this.leaksThisWave = 0;
    this.coachSuppressedWave = -1; this.autoCollapseHintShown = false;
    $('hud').classList.remove('combat-engaged');
    this.lastResCharges = -1; this.resPromptWave = -1; this.hideResCoach();
    document.getElementById('res-card-fly')?.remove();
    this.gatePaid = { A: false, B: false }; this.nextSpecFree = false; this.sellRateOverride = null;
    this.closeSheets();
    $('airdrop-btn').style.opacity = '1';
    const zh = getLanguage() === 'zh';
    this.showHint(zh ? '破损傀儡醒了：先点两处发光塔影建两座塔，再开闸迎第1波' : 'Scrap puppets stir: build two towers on the glowing ghosts, then open the gate', 7000);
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
    const trial = gate === 'A' && !wasOpen && !this.gatePaid.A
      && (s as (SimState & ExtState) | null)?.firstRun === true
      && (s?.wave ?? 99) <= FIRST_RUN_GATE_TRIAL_WAVE;
    const events = this.deps.dispatch({ type: 'toggleGate', gate });
    if (events.some((e) => e.type === 'gateToggled') && !trial) {
      this.deps.toast(wasOpen ? v('gateClosedMsg') : v('gateOpened'));
    }
  }

  // ---------- 选格 / 菜单 ----------
  onCell(col: number, row: number): void {
    this.hideCoach();
    // 事件抽屉非交互区点穿棋盘，但事件未选完前棋盘点击不生效（不误开建塔牌面/捷径门）
    if ($('event-overlay').classList.contains('on')
      || $('codex-overlay').classList.contains('on')) return;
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
      this.hideHint();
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
    // r17 棋盘无效态：点怪道/障碍/机关枢不再静默——红叉抖动+一句原因，牌面照常收起
    const zh = getLanguage() === 'zh';
    const core = MAPS[mapId].core;
    const reason = col === core.x && row === core.y
      ? (zh ? '机关枢处不能建塔：点发光塔影' : 'The core sits here: tap a glowing ghost')
      : (s.obstacles ?? []).some((o) => o.col === col && o.row === row)
        ? (zh ? '这里有障碍，不能建塔：点发光塔影' : 'Blocked here: tap a glowing ghost')
        : (zh ? '怪道上不能建塔：点发光塔影' : 'Foes walk here: tap a glowing ghost');
    this.closeSheets();
    this.deps.showInvalidCell?.(col, row);
    this.showHint(reason, 2200);
  }

  closeSheets(): void {
    this.workshopOpen = false;
    if (this.pendingHint) {
      const h = this.pendingHint; this.pendingHint = null;
      window.setTimeout(() => this.showHint(h.text, h.ms), 350);
    }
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
    const key = `b${this.selectedCell[0]},${this.selectedCell[1]}|${s.towers.length}|${TOWERS.map((t) => (s.gold >= t.costs[0] ? 1 : 0)).join('')}|${getLanguage()}`;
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
    // 首建引导：0 塔推荐霹雳炮（溅射清群），已有霹雳炮未有连弩推荐连弩（打飞禽补位）
    const recommended: TowerKind | null = s.towers.length === 0 ? 'mortar'
      : s.towers.length === 1 && s.towers[0].kind === 'mortar' ? 'rivet' : null;
    for (const td of TOWERS) {
      const isUnlocked = unlocked.includes(td.kind);
      const cost = td.costs[0];
      const cant = s.gold < cost;
      const card = document.createElement('button');
      card.className = `build-card${cant ? ' cant' : ''}${isUnlocked ? '' : ' locked-card'}${td.kind === recommended ? ' recommended' : ''}`;
      card.dataset.kind = td.kind;
      card.dataset.state = !isUnlocked ? 'locked' : cant ? 'cant' : td.kind === recommended ? 'chosen' : 'buyable'; // k34r18 四态
      if (!isUnlocked) card.setAttribute('aria-disabled', 'true'); // r7 锁定卡可点：抖动+说明启封条件
      card.innerHTML = `
        <img src="assets/${td.asset}.png" alt="" style="object-position:left;object-fit:none;width:52px;height:52px" />
        <div class="nm">${esc(L(td.name))}</div>
        <div class="cost">${isUnlocked ? `<span class="coin-ic"></span>${cost}` : '<span class="gf-ic gf-ic-lock"></span>'}</div>
        <div class="ds">${esc(isUnlocked ? L(td.desc) : v('lockedAfterRuns', { n: td.unlockRun }))}</div>
        ${td.kind === recommended ? `<div class="rec-tag">${esc(v('recommendedTag'))}</div>` : ''}`;
      // 塔图是 2 帧条：用背景定位裁第一帧更准
      const img = card.querySelector('img') as HTMLImageElement;
      img.style.display = 'none';
      const thumb = document.createElement('div');
      thumb.className = 'tower-thumb';
      thumb.style.cssText = `width:58px;height:58px;margin:0 auto;background:url(assets/${td.asset}.png) left center/auto 58px no-repeat;`;
      card.prepend(thumb);
      // r9 卡面辨识：武器条独立成行（图身下方、名价上方），徽章不压图不压字；
      // 四塔靠武器轮廓分：连弩=横弩臂+三箭矢，霹雳炮=炮筒炮口+炮弹，冰符=六瓣雪花，雷符=竖符+闪电。
      const WEAPON: Record<string, string> = {
        rivet: '<svg viewBox="0 0 48 32" aria-hidden="true"><path d="M4 9h40" stroke="#d9a441" stroke-width="5" stroke-linecap="round"/><path d="M8 9v7M40 9v7" stroke="#ffe9b0" stroke-width="3.4"/><path d="M24 4v20" stroke="#f6ecd7" stroke-width="3.4"/><path d="M17 17l7 7 7-7M24 24v6M18.5 27l5.5 4 5.5-4" fill="none" stroke="#ffd75d" stroke-width="3"/></svg>',
        mortar: '<svg viewBox="0 0 48 32" aria-hidden="true"><path d="M5 27L25 7l7 7L13 30z" fill="#59616a" stroke="#e8c476" stroke-width="2.4"/><path d="M25 7l7 7M20 12l7 7" stroke="#ffd75d" stroke-width="3"/><ellipse cx="29" cy="11" rx="4.6" ry="6.4" transform="rotate(45 29 11)" fill="#8a5a10" stroke="#ffe9b0" stroke-width="2.6"/><circle cx="41" cy="25" r="5.2" fill="#59616a" stroke="#e8c476" stroke-width="2.2"/><path d="M38 22l6 6M44 22l-6 6" stroke="#ffd75d" stroke-width="1.6"/></svg>',
        cryo: '<svg viewBox="0 0 48 32" aria-hidden="true"><rect x="17" y="2" width="14" height="28" rx="2" fill="#f6ecd7" stroke="#c99a3f" stroke-width="1.8"/><rect x="19.4" y="4.4" width="9.2" height="23.2" rx="1.4" fill="none" stroke="#d9a441" stroke-width=".8" opacity=".7"/><g stroke="#8a6a3a" stroke-width="2.4" stroke-linecap="round"><path d="M24 7v18M16.5 11.5l15 9M31.5 11.5l-15 9"/></g><circle cx="24" cy="16" r="2.6" fill="#c8402a" stroke="#ffe9b0" stroke-width=".8"/></svg>',
        tesla: '<svg viewBox="0 0 48 32" aria-hidden="true"><rect x="17" y="2" width="14" height="28" rx="2" fill="#a63a26" stroke="#c99a3f" stroke-width="1.8"/><rect x="19.4" y="4.4" width="9.2" height="23.2" rx="1.4" fill="none" stroke="#ffe9b0" stroke-width=".8" opacity=".65"/><path d="M27 6L20 17h5l-3 9 8-12h-5z" fill="#ffd75d" stroke="#7a4a16" stroke-width=".8"/></svg>',
        sniper: '<svg viewBox="0 0 48 32" aria-hidden="true"><circle cx="36" cy="16" r="10" fill="none" stroke="#c8402a" stroke-width="3.4"/><circle cx="36" cy="16" r="5.4" fill="none" stroke="#ffe9b0" stroke-width="2.6"/><circle cx="36" cy="16" r="1.9" fill="#ffd75d"/><path d="M3 24L33 13" stroke="#f6ecd7" stroke-width="3.4" stroke-linecap="round"/><path d="M3 24l7-1-4 6zM8 19l-1 7 6-3z" fill="#d9a441"/></svg>',
        furnace: '<svg viewBox="0 0 48 32" aria-hidden="true"><path d="M14 29l2.5-16h15L34 29z" fill="#3a2410" stroke="#e8c476" stroke-width="2.4"/><path d="M16.5 13h15l-1 5h-13z" fill="#7e2a18"/><path d="M24 2c3.4 3.6 3.4 6.4 0 8.6C20.6 8.4 20.6 5.6 24 2z" fill="#ff9a3c" stroke="#ffd75d" stroke-width="1.2"/><circle cx="24" cy="22.5" r="4.6" fill="#ffd75d" stroke="#8a5a10" stroke-width="1.6"/><rect x="22.4" y="20.9" width="3.2" height="3.2" fill="#5a3a14"/></svg>',
        beacon: '<svg viewBox="0 0 48 32" aria-hidden="true"><g stroke="#ffd75d" stroke-width="2.6" stroke-linecap="round"><path d="M24 1v4M9 6l3 3M39 6l-3 3M5 16h5M38 16h5"/></g><path d="M17 8h14M24 8v2" stroke="#d9a441" stroke-width="2.6" stroke-linecap="round"/><rect x="16" y="10" width="16" height="14" rx="4" fill="#c8402a" stroke="#ffd75d" stroke-width="2.2"/><path d="M20.5 10c-1.6 4.6-1.6 9.4 0 14M27.5 10c1.6 4.6 1.6 9.4 0 14M16 17h16" fill="none" stroke="#ffe9b0" stroke-width="1.5"/><circle cx="24" cy="17" r="2.6" fill="#ffd75d"/><path d="M19 27h10M24 24v3" stroke="#d9a441" stroke-width="2.4" stroke-linecap="round"/></svg>',
      };
      const ROLE: Record<string, [string, string]> = {
        rivet: ['快射', 'Fast'], mortar: ['溅射', 'Splash'], cryo: ['拖慢', 'Slow'], tesla: ['连锁', 'Chain'],
        sniper: ['远射', 'Far'], furnace: ['产金', 'Gold'], beacon: ['增益', 'Buff'],
      };
      const strip = document.createElement('span');
      strip.className = 'weapon-strip';
      strip.innerHTML = (WEAPON[td.kind] ?? '')
        + `<b>${ROLE[td.kind]?.[getLanguage() === 'zh' ? 0 : 1] ?? ''}</b>`;
      thumb.after(strip);
      void runs;
      const showRange = () => this.deps.showRange(col, row, td.range[0] > 0 ? td.range[0] : null);
      card.addEventListener('pointerenter', showRange);
      card.addEventListener('click', () => {
        this.deps.audio.unlock();
        if (!isUnlocked) {
          card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
          window.setTimeout(() => card.classList.remove('shake'), 950); // k34r17重写 抖动+红outline停留一拍
          const left = Math.max(1, td.unlockRun - runs);
          const price = metaItem(`tower:${td.kind}`)?.price;
          this.deps.toast(getLanguage() === 'zh'
            ? `${L(td.name)}未启封：再守完${left}局${price ? `，或${price}枢币提前买` : ''}`
            : `${L(td.name)} locked: ${left} more run(s)${price ? ` or ${price} coins` : ''}`);
          return;
        }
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

  /** 工坊牌面（第五轮）：机关枢护甲 / 炉火岔路择一 / 赏金押注，复用建塔牌面容器。 */
  private renderWorkshopSheet(): void {
    const s = this.deps.getState() as (SimState & ExtState) | null;
    if (!s) return;
    const plating = s.corePlating ?? 0;
    const branch = s.overloadBranch ?? null;
    const wagered = (s.wagerWave ?? 0) === s.wave;
    const evo = this.evolutionCandidate(s);
    const key = `w|${Math.floor(s.gold)}|${plating}|${branch}|${wagered}|${s.phase}|${s.wave}|${s.globalOvercharge ?? 0}|${s.evolutionsUsed ?? 0}|${evo?.tower.id ?? 0}|${s.heartgearOverclock ? 1 : 0}|${getLanguage()}`;
    if (key === this.sheetKey && $('build-sheet').classList.contains('on')) return;
    this.sheetKey = key;
    $('build-title').textContent = v('workshopTitle');
    let wsNote = document.getElementById('build-note');
    if (!wsNote) {
      wsNote = document.createElement('div'); wsNote.id = 'build-note';
      $('build-cards').before(wsNote);
    }
    // r13 顶栏去重复：攒钱目标与还差多少卡内已有，顶栏只留余金折枢币一句
    {
      const zh = getLanguage() === 'zh';
      wsNote.textContent = zh
        ? `金币 ${Math.floor(s.gold)} · ${t('leftoverChip', { n: leftoverCores(s.gold), cap: LEFTOVER_CORE_CAP })}`
        : `Gold ${Math.floor(s.gold)} · ${t('leftoverChip', { n: leftoverCores(s.gold), cap: LEFTOVER_CORE_CAP })}`;
      wsNote.style.display = '';
    }
    const wrap = $('build-cards');
    wrap.style.gridTemplateColumns = window.innerWidth >= 900 ? 'repeat(3,1fr)' : 'repeat(2,1fr)';
    wrap.innerHTML = '';
    const card = (kind: string, icon: string, name: string, cost: string, desc: string,
      disabled: boolean, fn: () => void, costNum = 0) => {
      const zh2 = getLanguage() === 'zh';
      if (disabled && costNum > s.gold) {
        desc = `${desc}\n${zh2 ? `还差${Math.ceil(costNum - s.gold)}金` : `Need ${Math.ceil(costNum - s.gold)} more gold`}`;
      }
      const b = document.createElement('button');
      b.className = `build-card${disabled ? ' cant' : ''}`;
      b.disabled = false; // 买不起/已满由点击反馈说明，不吞点击
      b.dataset.wsKind = kind;
      b.dataset.wsCost = String(costNum);
      const sheetIcon = ['core-heart','upgrade-halo','upgrade-crystals','tower-aura','tower-furnace','tower-ballista','tower-cannon','tower-frost','tower-arc','tower-sniper'].includes(icon);
      const iconHtml = icon.startsWith('svg:')
        ? `<div class="ws-icon gf-ic gf-ic-${icon.slice(4)}"></div>`
        : `<div class="ws-icon" style="background-image:url(assets/${icon}.png);${sheetIcon ? 'background-size:auto 46px;background-position:left center' : ''}"></div>`;
      b.innerHTML = `${iconHtml}<div class="nm">${esc(name)}</div>`
        + `<div class="cost">${cost}</div><div class="ds">${esc(desc)}</div>`;
      b.addEventListener('click', () => {
        this.deps.audio.unlock();
        const cur = this.deps.getState();
        if (cur && costNum > cur.gold) {
          // 点击当帧再验金币：disabled 状态再旧也买不出去，并立刻同步回正确状态
          this.syncWorkshopDisabled(cur);
          this.deps.toast(v('notEnoughGold'));
          return;
        }
        fn();
        this.sheetKey = '';
        this.renderWorkshopSheet();
        const after = this.deps.getState();
        if (after) this.syncWorkshopDisabled(after);
      });
      wrap.appendChild(b);
    };
    const dispatchExt = (a: PlayerAction) => this.deps.dispatch(a);
    // 升格入口置顶（后期大额消费）：点卡直达该塔牌面升格
    if (evo) {
      const zhE = getLanguage() === 'zh';
      const rule = L(evo.tower.spec === 'B'
        ? evolutionDisplay(evo.tower.kind).ruleB : evolutionDisplay(evo.tower.kind).ruleA);
      card('evolve', 'upgrade-halo',
        `${zhE ? '绝学升格' : 'Evolution'} · ${L(towerDisplay(evo.tower.kind).name)}${zhE ? ' 5级' : ' · level 5'}`,
        `<span class="coin-ic"></span>${evo.cost}`,
        `${rule} · ${L(EVOLUTION_COMMON)} (${s.evolutionsUsed ?? 0}/${s.evolutionCap ?? 2})`,
        s.gold < evo.cost, () => this.onCell(evo.tower.col, evo.tower.row), evo.cost);
    } else if ((s.evolutionsUsed ?? 0) >= (s.evolutionCap ?? 2)) {
      card('evolve-max', 'upgrade-halo', v('evolveTag'), getLanguage() === 'zh' ? '已满' : 'MAX', v('evolveCapReached'), true, () => undefined);
    }
    const pCost = corePlatingCost(plating);
    card('plating', 'svg:shield', `${v('platingName')} · ${getLanguage() === 'zh' ? `${plating}层` : `stack ${plating}`}`, plating >= CORE_PLATING_CAP ? (getLanguage() === 'zh' ? '已满' : 'MAX') : `<span class="coin-ic"></span>${pCost}`,
      v('platingDesc'), plating >= CORE_PLATING_CAP || s.gold < pCost,
      () => dispatchExt({ type: 'buyCorePlating' }), pCost);
    card('branch-duration', 'svg:flamebell', v('branchDurationName'), branch ? v('branchDone') : `<span class="coin-ic"></span>${OVERLOAD_BRANCH_COST}`,
      v('branchDurationDesc'), branch !== null || s.gold < OVERLOAD_BRANCH_COST,
      () => dispatchExt({ type: 'chooseOverloadBranch', branch: 'duration' }), OVERLOAD_BRANCH_COST);
    card('branch-rapid', 'svg:gear', v('branchRapidName'), branch ? v('branchDone') : `<span class="coin-ic"></span>${OVERLOAD_BRANCH_COST}`,
      v('branchRapidDesc'), branch !== null || s.gold < OVERLOAD_BRANCH_COST,
      () => dispatchExt({ type: 'chooseOverloadBranch', branch: 'rapid' }), OVERLOAD_BRANCH_COST);
    card('wager', 'svg:ingot', v('wagerName'), wagered ? v('wagerActive') : `<span class="coin-ic"></span>${WAGER_COST}`,
      v('wagerDesc'), wagered || s.phase !== 'prep' || s.gold < WAGER_COST,
      () => dispatchExt({ type: 'placeWager' }), WAGER_COST);
    // 大额目标入口：全塔淬火（可重复）+ 一键花金一指 300（后期闲钱去处同屏可见）
    const gCost = globalOverchargeCost(s.globalOvercharge ?? 0);
    const gCapped = (s.globalOvercharge ?? 0) >= GLOBAL_OVERCHARGE_CAP;
    const zh3 = getLanguage() === 'zh';
    card('global', 'svg:anvil', zh3 ? `全塔淬火 ${s.globalOvercharge ?? 0}/${GLOBAL_OVERCHARGE_CAP}层` : `All-Tower Tempering stack ${s.globalOvercharge ?? 0}/${GLOBAL_OVERCHARGE_CAP}`,
      gCapped ? (zh3 ? '已满' : 'MAX') : `<span class="coin-ic"></span>${gCost}`,
      zh3 ? '全塔杀伤每层涨10%，利滚利，\n最多8层。满层后攒钱升格。' : 'All towers +10% damage, compounding, max 8 stacks — then save for ascension.',
      gCapped || s.gold < gCost, () => { this.deps.dispatch({ type: 'overchargeAll' }); }, gCost);
    // 工坊压箱绝活：升格/淬火封顶后的 1200 金终极出口，全塔穿甲+杀伤/产出×1.2
    card('heartgear', 'core-heart', zh3 ? '机关枢·机关全开\n压箱绝活' : 'Heartgear Unleashed · Ultimate',
      s.heartgearOverclock ? (zh3 ? '已满' : 'MAX') : `<span class="coin-ic"></span>${HEARTGEAR_OVERCLOCK_COST}`,
      zh3 ? '一次定下：全塔杀伤无视护甲，\n杀伤与熔炉产出多20%。' : 'One-time: all tower damage ignores armor; damage & furnace output ×1.2.',
      !!s.heartgearOverclock || s.gold < HEARTGEAR_OVERCLOCK_COST,
      () => dispatchExt({ type: 'buyHeartgearOverclock' }), HEARTGEAR_OVERCLOCK_COST);
    card('quick', 'svg:coinbag', zh3 ? '一掷300金' : 'Quick Boost · 300g one-tap',
      `<span class="coin-ic"></span>300`,
      zh3 ? '工坊代挑最划算的淬火、淬锋与护甲，\n连点花光闲钱。' : 'Auto-buys the best tempering/plating. Tap again to drain surplus.',
      s.gold < 300 || s.towers.length === 0, () => this.doQuickSpend(), 300);
    this.syncWorkshopDisabled(s);
  }

  /** 工坊卡 disabled 轻量同步：不重建 DOM（防吞点击），按当前金币/阶段/上限逐卡刷新。
   *  每次状态推送都跑，买不起的状态不依赖 sheetKey 重建时机（QA 时序不稳教训）。 */
  private syncWorkshopDisabled(s: SimState): void {
    const cards = document.querySelectorAll<HTMLButtonElement>('#build-cards .build-card[data-ws-kind]');
    if (!cards.length) return;
    const plating = s.corePlating ?? 0;
    const branch = s.overloadBranch ?? null;
    const wagered = (s.wagerWave ?? 0) === s.wave;
    cards.forEach((b) => {
      const kind = b.dataset.wsKind ?? '';
      const cost = Number(b.dataset.wsCost ?? 0);
      const base = kind === 'plating' ? plating >= CORE_PLATING_CAP
        : kind === 'branch-duration' || kind === 'branch-rapid' ? branch !== null
        : kind === 'wager' ? wagered || s.phase !== 'prep'
        : kind === 'global' ? (s.globalOvercharge ?? 0) >= GLOBAL_OVERCHARGE_CAP
        : kind === 'heartgear' ? !!s.heartgearOverclock
        : kind === 'quick' ? s.towers.length === 0
        : kind === 'evolve-max';
      if (b.disabled !== base) b.disabled = base; // r7 买不起可点：点击 toast 还差多少
      b.classList.toggle('cant', base || s.gold < cost);
      b.classList.toggle('chosen', base && kind !== 'evolve-max'); // k34r18 已选态（岔路/押注/已满）
    });
  }

  /** 绝学实收价唯一口径（镜像 sim specCost）：黑市不收金 > 首座（遗物⑦不收金，否则 firstSpecCost 25%价）> 原价。 */
  private specCost(s: SimState, full: number): number {
    if (this.nextSpecFree) return 0;
    if ((s.stats.specsChosen ?? 0) > 0) return full;
    return this.hasRelic(s, 'relicSpec') ? 0 : firstSpecCost(full);
  }

  private renderTowerSheet(): void {
    const s = this.deps.getState();
    if (!s || this.selectedTowerId === null) return;
    const tower = s.towers.find((tw) => tw.id === this.selectedTowerId);
    if (!tower) { this.closeSheets(); return; }
    const td0 = towerDisplay(tower.kind);
    const afford = td0.costs.map((c, i) => (s.gold >= (i >= 3 ? this.specCost(s, c) : c) ? 1 : 0)).join('')
      + (s.gold >= evolutionCost(tower.kind) ? 'E' : '-');
    const key = `t${tower.id}|${tower.level}|${tower.spec}|${tower.targetMode}|${tower.overcharge ?? 0}|${afford}|${s.stats.specsChosen ?? 0}|${s.evolutionsUsed ?? 0}|${getLanguage()}`;
    if (key === this.sheetKey && $('tower-sheet').classList.contains('on')) return;
    this.sheetKey = key;
    const td = towerDisplay(tower.kind);
    const specName = tower.level >= 4 ? ` · ${L(tower.spec === 'A' ? td.specA : td.specB)}` : '';
    $('tower-title').textContent = `${L(td.name)} ${v('level', { n: tower.level })}${specName}`
      + (tower.level >= 5 ? ` · ${v('evolveTag')}` : '');
    const range = td.range[Math.min(3, tower.level - 1)] + (tower.level >= 5 && td.range[3] > 0 ? 0.2 : 0);
    $('tower-info').textContent =
      `${L(td.desc).replace('\n', getLanguage() === 'zh' ? '，' : ' ')}${range > 0 ? `${getLanguage() === 'zh' ? '。' : '. '}${v('range', { n: fmtRange(range) })}` : ''}\n` +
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
      const cost = td.costs[tower.level as 1 | 2];
      mkBtn(`${v('upgradeTo', { n: cost })}<small>${v('level', { n: tower.level + 1 })}</small>`,
        s.gold >= cost ? 'coach-pulse' : '',
        () => {
          const ev = this.deps.dispatch({ type: 'upgrade', towerId: tower.id });
          if (ev.some((e) => e.type === 'towerUpgraded')) this.renderTowerSheet();
        }, s.gold < cost);
    } else if (tower.level === 3) {
      for (const spec of ['A', 'B'] as const) {
        const full = td.costs[spec === 'A' ? 3 : 4];
        const cost = this.specCost(s, full); // r10b 首座25%价 firstSpecCost，首局不再误显不收金
        mkBtn(`${esc(L(spec === 'A' ? td.specA : td.specB))} · ${cost}${getLanguage() === 'zh' ? '金' : 'g'}<small>${esc(L(spec === 'A' ? td.specADesc : td.specBDesc))}</small>`,
          s.gold >= cost ? 'coach-pulse' : '',
          () => {
            const ev = this.deps.dispatch({ type: 'chooseSpec', towerId: tower.id, spec });
            if (ev.some((e) => e.type === 'specChosen')) this.renderTowerSheet();
          }, s.gold < cost);
      }
    } else if (tower.level === 4) {
      // 绝学升格 L5 入口：价格/规则变化/名额/还差多少同屏可见
      const cost = evolutionCost(tower.kind);
      const capped = (s.evolutionsUsed ?? 0) >= (s.evolutionCap ?? 2);
      const rule = L(tower.spec === 'B'
        ? evolutionDisplay(tower.kind).ruleB : evolutionDisplay(tower.kind).ruleA);
      const sub = capped ? v('evolveCapReached')
        : s.gold < cost ? `${rule} ${v('evolveNeedGold', { n: Math.ceil(cost - s.gold) })}`
        : `${rule} ${L(EVOLUTION_COMMON)} (${s.evolutionsUsed ?? 0}/${s.evolutionCap ?? 2})`;
      mkBtn(`${esc(v('evolveBtn', { n: cost }))}<small>${esc(sub)}</small>`,
        !capped && s.gold >= cost ? 'coach-pulse' : '',
        () => {
          const ev = this.deps.dispatch({ type: 'evolve', towerId: tower.id });
          if (ev.some((e) => e.type === 'towerEvolved')) {
            this.deps.audio.playSfx('upgrade');
            this.banner(v('towerEvolvedMsg', { name: L(td.name) }));
            this.sheetKey = '';
            this.renderTowerSheet();
          }
        }, capped || s.gold < cost);
    } else {
      const rule = L(tower.spec === 'B'
        ? evolutionDisplay(tower.kind).ruleB : evolutionDisplay(tower.kind).ruleA);
      mkBtn(`${esc(v('evolveTag'))}<small>${esc(rule)}</small>`, 'ghost', () => undefined, true);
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
    const ocCapped = ocStacks >= OVERCHARGE_CAP;
    mkBtn(ocCapped
      ? `${v('overchargeMax')}<small>${ocStacks === 0 && getLanguage() === 'zh' ? '每层+20%，最多6层\n还没淬锋过' : v('overchargeDesc', { n: Math.round((Math.pow(1.2, ocStacks) - 1) * 100) })}</small>`
      : `${v('overchargeBtn', { n: ocCost })}<small>${ocStacks === 0 && getLanguage() === 'zh' ? '每层+20%，最多6层\n还没淬锋过' : v('overchargeDesc', { n: Math.round((Math.pow(1.2, ocStacks) - 1) * 100) })}</small>`,
      'ghost', () => {
        const ev = this.deps.dispatch({ type: 'overcharge', towerId: tower.id });
        if (ev.some((e) => e.type === 'towerOvercharged')) this.renderTowerSheet();
      }, ocCapped || s.gold < ocCost);
    const sellRate = this.sellRateOverride
      ?? (this.hasRelic(s, 'relicSell') ? 0.85
        : tower.kind === 'furnace' ? DEFAULT_BALANCE.furnaceSellRate : DEFAULT_BALANCE.sellRate);
    const refund = sellRefund(tower.invested, sellRate); // 与 sim 同公式，防浮点少 1 金
    mkBtn(v('sellFor', { n: refund }), 'danger', () => {
      const ev = this.deps.dispatch({ type: 'sell', towerId: tower.id });
      if (ev.some((e) => e.type === 'towerSold')) this.closeSheets();
    });
  }

  // ---------- r10 一指快花 / 绝学可达 ----------
  /** 某塔当前最便宜绝学价（与 sim specCost 同口径，见 specCost）。 */
  private specMinCost(s: SimState, tower: SimState['towers'][number]): number {
    const td = towerDisplay(tower.kind);
    return this.specCost(s, Math.min(td.costs[3], td.costs[4]));
  }

  /** 可成绝学且金币够的塔（投入高者优先，玩家最想先专的那座）。 */
  private specReadyTowers(s: SimState): { tower: SimState['towers'][number]; cost: number }[] {
    if (s.phase !== 'prep' && s.phase !== 'combat') return [];
    return s.towers.filter((tw) => tw.level === 3)
      .map((tw) => ({ tower: tw, cost: this.specMinCost(s, tw) }))
      .filter((x) => s.gold >= x.cost)
      .sort((a, b) => b.tower.invested - a.tower.invested);
  }

  /** 快花保留金：首绝学没选时保留绝学钱；升格目标攒过半时保留升格钱，不被一指快花冲掉。 */
  private quickReserve(s: SimState): number {
    let reserve = 0;
    if ((s.stats.specsChosen ?? 0) === 0) {
      const lv3 = s.towers.filter((tw) => tw.level === 3);
      if (lv3.length) reserve = Math.min(...lv3.map((tw) => this.specMinCost(s, tw)));
    }
    const evo = this.evolutionCandidate(s);
    // 12波起有升格候选就为升格积金：一指花钱不花穿升格价（实测55%门槛永远攒不到）；
    // 首局构筑弱，16波前不攒（傀儡实测首局攒升格通关25%->4%，目标牌面照常显示）
    const reserveWave = (s as SimState & ExtState).firstRun ? 16 : 12;
    if (evo && s.wave >= reserveWave && s.gold >= 100) reserve = Math.max(reserve, evo.cost);
    return reserve;
  }

  /** 下一笔最优购买：机关枢告急先护甲；否则全塔淬火 vs 单塔淬锋按边际收益/金币选。 */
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
        action: { type: 'buyCorePlating' }, cost: pCost,
        label: zh ? '机关枢护甲 上限+4／回3点' : 'Core Plating max +4 / heal +3', kind: 'plating',
      };
    }
    const kindW: Record<string, number> = {
      rivet: 1, mortar: 1.25, cryo: 0.8, tesla: 1.1, sniper: 1.3, furnace: 0.55, beacon: 0.65,
    };
    const levelW = [1, 1.7, 2.6, 3.8, 5.2];
    const weight = (tw: SimState['towers'][number]) =>
      (kindW[tw.kind] ?? 1) * levelW[Math.min(4, tw.level - 1)]
      * Math.pow(1.2, tw.overcharge ?? 0) + tw.invested / 2000;
    const sumW = s.towers.reduce((a, tw) => a + weight(tw), 0);
    type Cand = { action: PlayerAction; cost: number; label: string; kind: 'global' | 'single'; score: number };
    const cands: Cand[] = [];
    const gStacks = s.globalOvercharge ?? 0;
    const gCost = globalOverchargeCost(gStacks);
    if (gStacks < GLOBAL_OVERCHARGE_CAP) {
      cands.push({
        action: { type: 'overchargeAll' }, cost: gCost, kind: 'global',
        label: zh ? `全塔淬火 ${gStacks + 1}层` : `All-Tower Tempering stack ${gStacks + 1}`,
        score: (0.1 * sumW * Math.pow(1.1, gStacks)) / gCost,
      });
    }
    for (const tw of s.towers) {
      if ((tw.overcharge ?? 0) >= OVERCHARGE_CAP) continue; // 满层不再进快花计划
      const cost = overchargeCost(tw.overcharge ?? 0);
      cands.push({
        action: { type: 'overcharge', towerId: tw.id }, cost, kind: 'single',
        label: zh ? `单塔淬锋·${L(towerDisplay(tw.kind).name)}`
          : `Tower Tempering · ${L(towerDisplay(tw.kind).name)}`,
        score: (0.2 * weight(tw)) / cost,
      });
    }
    cands.sort((a, b) => b.score - a.score);
    // 预算内选最优；一笔都塞不进预算时允许第一笔超预算（贵但花得出去）
    return cands.find((c) => c.cost <= spendable && c.cost <= budgetLeft)
      ?? (budgetLeft >= 300 ? cands.find((c) => c.cost <= spendable) ?? null : null);
  }

  /** 一指快花：每点约花 300 金自转选最优出口，连点花光（保留首绝学钱）。 */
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
        counts.global ? (zh ? `全塔淬火×${counts.global}` : `All-Tower ×${counts.global}`) : '',
        counts.single ? (zh ? `单塔淬锋×${counts.single}` : `Tower ×${counts.single}`) : '',
        counts.plating ? (zh ? `机关枢护甲×${counts.plating}` : `Plating ×${counts.plating}`) : '',
      ].filter(Boolean).join(' · ');
      this.deps.toast(zh ? `一掷300金：花了 ${Math.round(spent)} 金（${parts}）`
        : `Quick Boost: spent ${Math.round(spent)}g (${parts})`);
    } else if (this.evolutionCandidate(before) && before.gold >= this.evolutionCandidate(before)!.cost * 0.55) {
      this.deps.toast(zh ? '金币留给升格：点金色升格钮'
        : 'Gold reserved for evolution — tap the gold Evolution button');
    } else if (this.specReadyTowers(before).length) {
      this.deps.toast(zh ? '金币留给绝学：点金色钮择绝学得共鸣牌'
         : 'Gold reserved for specialization — tap the gold button');
    }
    const s = this.deps.getState();
    if (s) this.renderState(s);
  }

  /** 快花栏刷新（renderState 调用；文案不变不重建，防吞点击）。 */
  private renderSpendRail(s: SimState): void {
    const zh = getLanguage() === 'zh';
    const spendPhase = s.phase === 'prep' || s.phase === 'combat';
    // 升格攒钱目标：有候选且金币攒到40%即常驻显示（不够显示还差多少，够了脉冲直达）
    const evo = spendPhase ? this.evolutionCandidate(s) : null;
    if (this.evolveBtn) {
      const show = !!evo && s.gold >= evo.cost * 0.4;
      if (show && evo) this.pinnedEvolveId = evo.tower.id; // 牌面一显示就钉住，之后不跳目标
      const key = show && evo
        ? `${evo.tower.id}|${evo.cost}|${Math.floor(s.gold)}|${s.evolutionsUsed ?? 0}|${zh}` : '';
      if (key !== this.evolveKey) {
        this.evolveKey = key;
        this.evolveTarget = show && evo
          ? { id: evo.tower.id, col: evo.tower.col, row: evo.tower.row } : null;
        if (show && evo) {
          const name = L(towerDisplay(evo.tower.kind).name);
          const rule = L(evo.tower.spec === 'B'
            ? evolutionDisplay(evo.tower.kind).ruleB : evolutionDisplay(evo.tower.kind).ruleA);
          // 主行只放目标+价，副行「还差多少 · 规则 · 通用收益」带分隔，不再挤成一行截断
          const main = zh ? `升格${name} · ${evo.cost}金` : `Ascend ${name} · ${evo.cost}g`;
          const need = s.gold >= evo.cost
            ? (zh ? '可以升格了 · 点我' : 'Ready · tap')
            : (zh ? `还差 ${Math.ceil(evo.cost - s.gold)} 金 · 点开看规则` : `Need ${Math.ceil(evo.cost - s.gold)}g · tap for rules`);
          void rule;
          this.evolveBtn.innerHTML =
            `<span class="sp-main"><span class="gf-ic gf-ic-star"></span>${esc(main)}</span>`
            + `<span class="sp-sub">${esc(need)}</span>`;
        }
      }
      this.evolveBtn.classList.toggle('on', show);
    }
    // 绝学可达提示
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
              ? `${name} 可成绝学 · ${first.cost}金` : `${name} spec ready · ${first.cost}g`)}</span>`
            + `<span class="sp-sub">${esc(zh
              ? (resonance ? '点我择绝学 → 得共鸣牌' : '点我择绝学')
              : (resonance ? 'Tap: spec → Resonance card' : 'Tap to specialize'))}</span>`;
        }
      }
      this.specBtn.classList.toggle('on', !!first);
    }
    // 一键花金（金币≥300 出现，战斗/布防常驻）
    if (this.quickBtn) {
      const show = spendPhase && s.gold >= 300 && s.towers.length > 0;
      const plan = show ? this.quickPlan(s, 300) : null;
      const approx = Math.max(0, Math.min(300, Math.floor(s.gold - this.quickReserve(s))));
      const key = show ? `${approx}|${plan?.label ?? ''}|${zh}` : '';
      if (key !== this.quickKey) {
        this.quickKey = key;
        if (show) {
          this.quickBtn.innerHTML =
            `<span class="sp-main"><span class="gf-ic gf-ic-hammer"></span>${esc(zh
              ? `一掷300金 · 花${approx}金` : `Quick Boost · -${approx}g`)}</span>`
            + `<span class="sp-sub">${esc(plan
              ? (zh ? `先买${plan.label} · 连点花光` : `Next: ${plan.label}`)
              : (zh ? '金币留给绝学/升格' : 'Saved for spec/evolution'))}</span>`;
        }
      }
      this.quickBtn.classList.toggle('on', show);
    }
  }

  /** 共鸣蓄势/深压正规口径：charges=resonanceCharges；深压只认 isDeepPressure 或 deepPressure 数值 ≥5，
   * 不再按场面推导（推导会和 sim 绝境判定不一致，误报深压）。 */
  private readResonance(s: SimState): { charges: number; deep: boolean; hasField: boolean } {
    const charges = typeof s.resonanceCharges === 'number' ? s.resonanceCharges : null;
    const deep = s.isDeepPressure === true
      || (typeof s.deepPressure === 'number' && s.deepPressure >= 5);
    return { charges: Math.max(0, Math.floor(charges ?? 0)), deep, hasField: charges !== null };
  }

  private renderResonanceBtn(s: SimState): void {
    const btn = document.getElementById('resonance-btn');
    if (!btn) return;
    const info = this.readResonance(s);
    const active = (s.resonanceLeft ?? 0) > 0;
    const nameEl = document.getElementById('resonance-name');
    const chEl = document.getElementById('resonance-charges');
    const subEl = document.getElementById('resonance-sub');
    if (nameEl) nameEl.textContent = t('resonance');
    const chargeMax = (s as unknown as { resonanceChargeMax?: number }).resonanceChargeMax;
    if (chEl) chEl.textContent = chargeMax
      ? `×${info.charges}/${chargeMax}` : t('resonanceCharges', { n: info.charges });
    const pressured = info.deep || this.readPressureHud(s).critical;
    if (subEl) {
      subEl.textContent = active
        ? t('resonanceActive', { n: Math.ceil(s.resonanceLeft ?? 0) })
        : pressured && info.charges > 0 ? t('resonanceDeepTap')
        : info.charges > 0 ? t('resonanceEffect') : '';
    }
    btn.classList.toggle('ready', info.charges > 0 || active);
    btn.classList.toggle('deep', pressured && info.charges > 0 && !active);
    btn.classList.toggle('dim', info.charges <= 0 && !active);
    (btn as HTMLButtonElement).title = active
      ? t('resonanceActive', { n: Math.ceil(s.resonanceLeft ?? 0) })
      : info.charges > 0 ? t('resonanceReady') : t('resonanceEmpty');
  }

  private hideResCoach(): void {
    window.clearTimeout(this.resCoachTimer);
    document.getElementById('res-coach')?.classList.remove('on');
  }

  /** 得牌瞬间：中央大字牌面飞入牌位钮，陌生人不用读说明就知道「我有牌了、牌在这」。
   *  首次得牌再加一句气泡指向钮说什么时候放（localStorage 只教一次）。 */
  private celebrateResonance(): void {
    const now = performance.now();
    if (now - this.resCelebratedAt < 1200) return; // 事件路与状态路同一次发牌只演一遍
    this.resCelebratedAt = now;
    this.deps.audio.playSfx('resonance');
    document.getElementById('res-card-fly')?.remove();
    const card = document.createElement('div');
    card.id = 'res-card-fly';
    card.innerHTML = `<div class="rc-main"><span class="gf-ic gf-ic-star" style="width:30px;height:30px"></span>${esc(t('resonanceGained'))}</div>`
      + `<div class="rc-sub">${esc(t('resonanceEffect'))} · ${esc(getLanguage() === 'zh' ? '被压时打' : 'play when pressed')}</div>`;
    document.body.appendChild(card);
    const btn = document.getElementById('resonance-btn');
    const finish = () => {
      card.remove();
      if (!btn) return;
      btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop');
      window.setTimeout(() => btn.classList.remove('pop'), 500);
      if (!this.coachDone.resonance) {
        this.markCoachDone('resonance');
        let bubble = document.getElementById('res-coach');
        if (!bubble) { bubble = document.createElement('div'); bubble.id = 'res-coach'; document.body.appendChild(bubble); }
        const r = btn.getBoundingClientRect();
        bubble.textContent = t('resonanceCoach');
        bubble.classList.add('on'); // 先上屏量宽，钳制中心防手机右缘截断
        const half = bubble.offsetWidth / 2 + 6;
        bubble.style.left = `${Math.min(window.innerWidth - half, Math.max(half, r.left + r.width / 2))}px`;
        bubble.style.top = `${r.top - 52}px`;
        window.clearTimeout(this.resCoachTimer);
        this.resCoachTimer = window.setTimeout(() => this.hideResCoach(), 7000);
      }
    };
    if (btn && card.animate) {
      const cr = card.getBoundingClientRect(); const br = btn.getBoundingClientRect();
      const dx = (br.left + br.width / 2) - (cr.left + cr.width / 2);
      const dy = (br.top + br.height / 2) - (cr.top + cr.height / 2);
      const anim = card.animate([
        { transform: 'translate(50%,50%) scale(.55)', opacity: 0, offset: 0 },
        { transform: 'translate(50%,50%) scale(1.12)', opacity: 1, offset: 0.18 },
        { transform: 'translate(50%,50%) scale(1)', opacity: 1, offset: 0.62 },
        { transform: `translate(calc(50% + ${dx}px), calc(50% + ${dy}px)) scale(.22)`, opacity: 0.9, offset: 1 },
      ], { duration: 1400, easing: 'ease-in-out' });
      anim.onfinish = finish;
      window.setTimeout(() => { if (card.isConnected) finish(); }, 1750); // 动画被打断也收尾
    } else window.setTimeout(finish, 900);
  }

  /** 压力读数（与场景同口径）：深压认 sim 字段，绝境新字段可选链防御式读取。 */
  private readPressureHud(s: SimState): { deep: boolean; critical: boolean } {
    const ext = s as SimState & { desperateState?: boolean | { active?: boolean }; inDesperation?: boolean };
    const desperate = ext.inDesperation === true || ext.desperateState === true
      || (typeof ext.desperateState === 'object' && ext.desperateState?.active === true);
    return {
      deep: desperate || this.readResonance(s).deep,
      critical: s.coreHpMax > 0 && s.coreHp / s.coreHpMax <= 0.35,
    };
  }

  private desperateCount(s: SimState | null): number {
    const st = (s?.stats ?? {}) as { desperateComebacks?: number;
      desperateCounterKills?: number; comebackClears?: number };
    const fromSim = st.desperateComebacks ?? st.desperateCounterKills ?? st.comebackClears;
    return fromSim ?? this.desperateClears; // r7 sim 权威计数，无塔全漏=0
  }

  /** 收局追赶卡：绝境反杀次数 + 下一个启封差几局（进度条）常驻；新启封卡放大入场。 */
  private enhanceSettlement(): void {
    if (this.enhancingSettlement) return;
    const body = document.getElementById('settlement-body');
    if (!body || !body.innerHTML.trim()) return;
    this.enhancingSettlement = true;
    try {
      const s = this.deps.getState();
      const count = this.desperateCount(s);
      const runs = this.deps.completedRuns();
      const owned = new Set(this.deps.codexData().unlocks);
      const next = Object.entries(RUN_UNLOCKS)
        .map(([run, u]) => ({ run: Number(run), u }))
        .sort((a, b) => a.run - b.run)
        .find(({ u }) => u.ids.some((id) => !owned.has(id)));
      const nextHtml = next
        ? `<div class="gf-next">${esc(t('settlementNextGap', {
            name: L(next.u.label), n: Math.max(1, next.run - runs) })).replace(esc(L(next.u.label)), `<span class="nowrap">${esc(L(next.u.label))}</span>`)}</div>`
          + `<div class="gf-track"><div class="gf-fill" style="width:${
            Math.min(100, Math.round((runs / next.run) * 100))}%"></div></div>`
        : `<div class="gf-next">${esc(t('settlementNextDone'))}</div>`;
      let card = body.querySelector('.gf-settle-card');
      if (!card) {
        card = document.createElement('div');
        card.className = 'gf-settle-card';
        body.prepend(card);
      }
      card.innerHTML = `<div class="gf-desperate">${esc(t('settlementDesperate', { n: count }))}</div>${nextHtml}`;
      const unlockBtn = body.querySelector('[data-use-unlock]');
      const unlockCard = unlockBtn?.closest('div[style]');
      if (unlockCard) unlockCard.classList.add('gf-unlock-big');
    } catch { /* 收局增强失败不挡原收局 */ } finally {
      this.enhancingSettlement = false;
    }
  }

  private renderPressure(s: SimState): void {
    const { deep, critical } = this.readPressureHud(s);
    const combat = s.phase === 'combat';
    const vig = document.getElementById('pressure-vignette');
    if (vig) {
      vig.classList.toggle('critical', combat && critical);
      vig.classList.toggle('deep', combat && deep && !critical);
    }
    const alarm = document.getElementById('core-alarm');
    if (alarm) {
      const on = combat && critical;
      alarm.classList.toggle('on', on);
      if (on) alarm.textContent = t('coreCritical', { n: s.coreHp, max: s.coreHpMax });
    }
    $('hud').classList.toggle('core-critical', combat && critical);
    if (s.phase === 'won' || s.phase === 'lost') this.enhanceSettlement();
  }

  /** 战斗抽屉自转收起(表现层): 交战(敌>=8 或深压/机关枢危急)时抽屉先收窄(combat-engaged 类),
   *  牌面打开/最后触摸满 8 秒宽限且仍在交战才自转收起; 布防期不收, 玩家主动点开照常能开
   *  (新开一律重新计宽限)。机缘牌是决策阶段(非 combat)不关, 选完自然消失。
   *  收起后 dock/快花栏恢复, 共鸣红条/金币入口/图鉴全程在抽屉之上可点。 */
  private autoCollapseDrawers(s: SimState): void {
    const sheetOpen = $('build-sheet').classList.contains('on')
      || $('tower-sheet').classList.contains('on');
    const now = performance.now();
    if (sheetOpen && !this.sheetWasOpen) { this.sheetOpenedAt = now; this.sheetTouchedAt = now; }
    this.sheetWasOpen = sheetOpen;
    const { deep, critical } = this.readPressureHud(s);
    const engaged = s.phase === 'combat' && (s.enemies.length >= 8 || deep || critical);
    $('hud').classList.toggle('combat-engaged', engaged);
    if (!engaged) return;
    if (sheetOpen && now - Math.max(this.sheetOpenedAt, this.sheetTouchedAt) > 8000) {
      this.closeSheets();
      this.sheetWasOpen = false;
      if (!this.autoCollapseHintShown) {
        this.autoCollapseHintShown = true;
        this.showHint(getLanguage() === 'zh'
          ? '战斗中牌面已收起 · 点塔或空位可再开' : 'Panel tucked away in combat · tap a tower or spot to reopen', 3000);
      }
    }
    if (this.coachKind && (deep || critical) && now - this.coachShownAt > 8000
      && now - this.sheetTouchedAt > 8000) {
      this.hideCoach();
      this.coachSuppressedWave = s.wave;
    }
  }

  // ---------- 状态渲染 ----------
  renderState(s: SimState): void {
    const stage = s.wave <= 1 && s.phase === 'prep' ? (s.towers.length ? '1' : '0')
      : s.wave <= 1 && s.phase === 'combat' ? '2'
      : s.wave === 2 && s.phase === 'prep' ? '2a'
      : s.wave === 2 && s.phase === 'combat' ? '2b'
      : s.wave === 3 && s.phase === 'prep' ? '3a'
      : s.wave === 3 && s.phase === 'combat' ? '3b'
      : s.wave === 4 && s.phase === 'prep' ? '4a' : '3';
    $('hud').dataset.phase = s.phase; // k34r18 战斗底栏减钮放大字
    if ($('hud').dataset.stage !== stage) {
      $('hud').dataset.stage = stage;
      // 第二波起系统钮分波次逐个引入，各带一句说明
      // r16 术语用到哪波才露哪波：只在第2波布防喊一句险情（必须动手），其余系统按钮自带标签不逐个教学
      if (stage === '4a' && !this.deps.arcUnlocked()) {
        // k34r17重写 雷符试锋交代：第4波布防明说试锋已毕与启封路
        this.introHint('arcTrialDone',
          '雷符试锋已毕：第4波起要守完3局启封，或90枢币提前买',
          'Lightning trial over: from Wave 4, finish 3 runs or buy it for 90 coins');
      }
      if (stage === '2a') {
        // r17 波表提示对齐第2波构成：数字直接读实际波表（首局/非首局不同），改波表提示自动跟
        const wb2 = ((s as SimState & ExtState).firstRun && FIRST_RUN_EARLY_WAVES[2]) || DEFAULT_BALANCE.waves[1];
        const total2 = wb2.groups.reduce((a, g) => a + g.count, 0);
        const wasp2 = wb2.groups.filter((g) => g.kind === 'wasp').reduce((a, g) => a + g.count, 0);
        const elite2 = wb2.groups.reduce((a, g) => a + (g.eliteCount ?? 0), 0);
        const trial2 = (s as SimState & ExtState).firstRun && !this.gatePaid.A && !s.gates.A;
        this.introHint('wave2danger',
          `这一波${total2}只：${wasp2}飞蜂+${elite2}精锐疾行，补塔/留绝技${trial2 ? '/试开甲门' : ''}`,
          `${total2} foes: ${wasp2} flyers + ${elite2} elite runner${elite2 === 1 ? '' : 's'} — build / save skill${trial2 ? ' / trial Gate Jia' : ''}`);
      }
    }
    this.renderPressure(s);
    this.autoCollapseDrawers(s);
    if (s.gold !== this.lastGold) {
      this.lastGold = s.gold;
      $('hud-gold').textContent = `${Math.floor(s.gold)}`;
      if ($('build-sheet').classList.contains('on')) {
        if (this.workshopOpen) this.renderWorkshopSheet(); else this.renderBuildSheet();
      }
      if ($('tower-sheet').classList.contains('on')) this.renderTowerSheet();
    }
    this.renderSpendRail(s);
    this.renderResonanceBtn(s);
    this.renderDiscoverability(s);
    if (this.workshopOpen && $('build-sheet').classList.contains('on')) {
      this.syncWorkshopDisabled(s);
    }
    if (s.gold >= 300 && !this.coachDone['overflow']
      && (s.phase === 'prep' || s.phase === 'combat')) {
      this.markCoachDone('overflow'); // r16 富余提示只说一次，不再每波重复
      const zhHint = getLanguage() === 'zh';
      this.showHint(window.innerWidth < 560
        ? (zhHint ? '金币富余：点下方「一掷300金」' : 'Surplus gold: tap Quick Boost below')
        : (zhHint ? '金币富余：点右侧「一掷300金」' : 'Surplus gold: tap Quick Boost on the right'), 3600);
    }
    if (this.workshopBtn) {
      const nameEl = document.getElementById('workshop-name');
      const subEl = document.getElementById('workshop-sub');
      if (nameEl) nameEl.textContent = v('workshopBtn');
      const ext = s as SimState & ExtState;
      if (subEl) subEl.innerHTML = (ext.wagerWave ?? 0) === s.wave ? '<span class="gf-ic gf-ic-star"></span>' : '';
      const spendPhase = s.phase === 'prep' || s.phase === 'combat';
      this.workshopBtn.classList.toggle('ready', spendPhase && s.gold >= 90);
      this.workshopBtn.classList.toggle('urge', spendPhase && s.gold >= 500);
      this.workshopBtn.title = v('workshopTitle');
    }
    $('hud-lives').textContent = `${s.coreHp}`;
    $('hud-wave').textContent = s.wave <= 20 ? t('wave', { n: s.wave }) : (getLanguage() === 'zh' ? `无尽 ${s.wave} 波` : `Endless ${s.wave}`); // K15 目标常驻：总波数可见，无尽不写 /20
    $('hud-enemies').textContent = s.phase === 'combat'
      ? `${getLanguage() === 'zh' ? '敌' : 'Foes'} ${s.enemiesRemaining ?? s.enemies.length}` : ''; // 图标+数字，不占文字密度
    // 开波钮
    const btn = $('next-wave-btn') as HTMLButtonElement;
    if (s.phase === 'prep') {
      btn.classList.remove('hidden', 'combat-slot');
      const unlimited = s.prepUnlimited === true || s.prepSecondsLeft > 900;
      const bonus = !unlimited ? Math.min(30, Math.floor(s.prepSecondsLeft) * 2) : 0;
      const zh = getLanguage() === 'zh';
      const held = $('hud').classList.contains('sheet-open'); // 牌面打开=倒计时暂停（场景层 sheetHold）
      const warn = !unlimited && !held && s.prepSecondsLeft <= 3.5;
      btn.classList.toggle('warn', warn);
      const secs = unlimited ? '' : ` (${Math.ceil(s.prepSecondsLeft)}${zh ? '秒' : 's'}${held ? (zh ? ' · 已暂停' : ' · paused') : ''})`;
      const sub = unlimited && s.wave === 1 ? (zh ? (s.towers.length < 2 ? '先建满两座塔' : '布防无时限') : (s.towers.length < 2 ? 'Build two towers first' : 'No time limit'))
        : warn ? (zh ? '时辰到自动开闸 · 开牌面可暂歇' : 'Gate opens soon · open a panel to pause')
        : bonus > 0 ? v('callEarlyBonus', { n: bonus }) : '';
      btn.innerHTML = `${esc(v('callWave', { n: s.wave }))}${secs}` +
        (sub ? `<small>${esc(sub)}</small>` : '<small></small>');
    } else if (s.phase === 'combat' || s.phase === 'eventChoice') {
      // k34r17重写 底栏三阶段坐标固定：战斗/机缘召唤槽位保留，不撤不移
      btn.classList.remove('hidden', 'warn');
      btn.classList.add('combat-slot');
      const zhSlot = getLanguage() === 'zh';
      const slotText = s.phase === 'combat'
        ? (zhSlot ? `第${s.wave}波战斗中` : `Wave ${s.wave} fighting`)
        : (zhSlot ? `第${s.wave}波机缘中` : `Wave ${s.wave} event`);
      if (btn.dataset.slot !== slotText) {
        btn.dataset.slot = slotText;
        btn.innerHTML = `${esc(slotText)}<small></small>`;
      }
    } else {
      btn.classList.add('hidden');
      btn.classList.remove('warn', 'combat-slot');
    }
    // 捷径门（无门舆图隐藏钮）
    $('gate-btns').style.setProperty('display', MAPS[this.deps.getMapId()].gates.A ? 'flex' : 'none', 'important'); // 无门舆图仍藏门钮
    for (const g of ['A', 'B'] as const) {
      const el = $(g === 'A' ? 'gate-a-btn' : 'gate-b-btn');
      const open = s.gates[g];
      el.classList.toggle('open', open);
      const cd = s.gates.cooldownLeft > 0 ? ` ${Math.ceil(s.gates.cooldownLeft)}${getLanguage() === 'zh' ? '秒' : 's'}` : '';
      // r17 甲门首局试开：首局前3波未付未开时0金试开，钮面明示
      const gateTrial = g === 'A' && !open && !this.gatePaid.A
        && (s as SimState & ExtState).firstRun === true && s.wave <= FIRST_RUN_GATE_TRIAL_WAVE;
      const gateFee = this.gatePaid[g] || gateTrial ? 0 : DEFAULT_BALANCE.gateOpenCost[g];
      const gateName = getLanguage() === 'zh' ? (g === 'A' ? '甲门' : '乙门') : (g === 'A' ? 'Gate Jia' : 'Gate Yi');
      const gateBonus = getLanguage() === 'zh' ? '赏更厚' : 'more bounty';
      el.innerHTML = `${gateName}${gateTrial ? (getLanguage() === 'zh' ? '·试开' : '·Trial') : ''} ${open ? '<span class="gf-ic gf-ic-open"></span>' : '<span class="gf-ic gf-ic-lock"></span>'}${cd}<small>${open ? v('gateOpen') : `${gateFee}${getLanguage() === 'zh' ? '金' : 'g'}`}·${gateBonus}</small>`;
      el.title = getLanguage() === 'zh'
        ? (open ? `${gateName}已开：赏金更多，怪抄近道，点它关门不收金`
          : gateTrial ? `甲门首局试开：前${FIRST_RUN_GATE_TRIAL_WAVE}波不收金开，赏金更多、怪抄近道；关门不收金，第${FIRST_RUN_GATE_TRIAL_WAVE + 1}波起再开收${DEFAULT_BALANCE.gateOpenCost.A}金`
          : `${gateName}未闩开：花${gateFee}金开门，赏金更多，怪抄近道`)
        : (open ? `${gateName} open: more bounty, foes shortcut, tap to close free`
          : gateTrial ? `Gate Jia trial: free to open in your first ${FIRST_RUN_GATE_TRIAL_WAVE} waves, more bounty, foes shortcut; closing free, reopening later costs ${DEFAULT_BALANCE.gateOpenCost.A}g`
          : `${gateName} locked = closed: pay ${gateFee}g to open for more bounty`);
      el.classList.toggle('urge', !open && s.wave >= 3 && s.towers.length >= 2
        && !(s.gatesDisabled?.[g]));
    }
    // 绝技
    this.renderSkill('skill-overload-btn', s.skillCooldowns.overload, (s.overloadLeft ?? 0) > 0);
    const arcBtn = $('skill-arc-btn') as HTMLButtonElement;
    const arcTrial = !this.deps.arcUnlocked() && s.wave <= 3; // r13 试锋期不灰
    arcBtn.classList.toggle('locked', !this.deps.arcUnlocked() && !arcTrial);
    arcBtn.disabled = false; arcBtn.setAttribute('aria-disabled', String(!this.deps.arcUnlocked() && !arcTrial)); // r11 锁定可点说明，不吞点击
    this.renderSkill('skill-arc-btn', s.skillCooldowns.arcStrike, false);
    this.airdropsLeft = s.airdropsLeft ?? this.airdropsLeft;
    // 保留斜杠：英文 ad/share 不能被清洗成 adshare
    const dropLabel = v('airdropBtn', { n: this.airdropsLeft })
      .replace(/[^\p{L}\p{N}+×·/\s]/gu, '').replace(/\s+/g, ' ').trim();
    const dropBtn = $('airdrop-btn');
    if (dropBtn.dataset.label !== dropLabel) {
      dropBtn.dataset.label = dropLabel;
      dropBtn.innerHTML = `<span class="gf-ic gf-ic-gift"></span>${esc(dropLabel)}`;
    }
    ($('airdrop-btn') as HTMLButtonElement).disabled = this.airdropsLeft <= 0;
    $('airdrop-btn').title = v('airdropTitle');
    $('skill-overload-name').textContent = v('overload');
    $('skill-arc-name').textContent = arcTrial
      ? (getLanguage() === 'zh' ? '雷符·试锋' : 'Lightning·Trial')
      : !this.deps.arcUnlocked() // k34r17重写 第4波起钮名明示试锋毕
        ? (getLanguage() === 'zh' ? '雷符·试锋毕' : 'Lightning·Trial over') : v('arcShort');
    const ocStacks = s.globalOvercharge ?? 0;
    const ocCost = globalOverchargeCost(ocStacks);
    const ocCapped = ocStacks >= GLOBAL_OVERCHARGE_CAP;
    $('global-oc-name').textContent = window.innerWidth < 560 && getLanguage() === 'en'
      ? 'All +10%' : v('globalOcName');
    $('global-oc-cost').textContent = ocCapped ? (getLanguage() === 'zh' ? '已满' : 'MAX') : `${ocCost}${getLanguage() === 'zh' ? '金' : 'g'}`;
    $('global-oc-stacks').textContent = getLanguage() === 'zh' ? `${ocStacks}/${GLOBAL_OVERCHARGE_CAP}层` : `stack ${ocStacks}/${GLOBAL_OVERCHARGE_CAP}`;
    const ocBtn = $('global-oc-btn');
    ocBtn.classList.toggle('cant', ocCapped || s.gold < ocCost);
    ocBtn.classList.toggle('urge', !ocCapped && s.gold >= ocCost
      && (s.phase === 'prep' || s.phase === 'combat'));
    // 共鸣指示优先级：生效中 > 牌在手。生效中且蓄势 0 时绝不提示「牌在手点我打出」
    // （resonancePending 在生效未接敌时也为 true，不能拿它判在手）。
    const chip = $('resonance-chip');
    const zhChip = getLanguage() === 'zh';
    const resInfo = this.readResonance(s);
    // 张数增了就演飞牌（事件路已演的同一次发牌被时间窗去重）
    if (this.lastResCharges >= 0 && resInfo.charges > this.lastResCharges) this.celebrateResonance();
    this.lastResCharges = resInfo.charges;
    const prChip = this.readPressureHud(s);
    if ((s.resonanceLeft ?? 0) > 0) {
      chip.classList.add('on'); chip.classList.remove('urge');
      chip.textContent = zhChip
        ? `共鸣 ${Math.ceil(s.resonanceLeft ?? 0)}秒 · 杀伤涨80%`
        : `Resonance ${Math.ceil(s.resonanceLeft ?? 0)}s · +80% dmg`;
    } else if (resInfo.charges > 0 && s.phase === 'combat' && (prChip.deep || prChip.critical)) {
      // 深压/绝境且有牌：大号红提示条出现，点条即打牌；每波只响一次提示音
      chip.classList.add('on', 'urge');
      chip.textContent = t('resonancePlayNow');
      if (this.resPromptWave !== s.wave) {
        this.resPromptWave = s.wave;
        this.deps.audio.playSfx('resonance');
      }
    } else chip.classList.remove('on', 'urge');
    // 新人引导：1 座塔且金币够建第2座时提示位置
    if (!this.secondTowerHintShown && s.towers.length === 1 && s.gold >= 50
      && (s.phase === 'prep' || s.phase === 'combat')) {
      this.secondTowerHintShown = true;
      this.showHint(getLanguage() === 'zh' ? '首塔已成：第2波飞蜂疾行先补连弩或冰符，点另一处发光塔影' : 'First tower up: Wave 2 brings flyers and runners — add a Crossbow or Frost Talisman on the other ghost', 6000); // k34r17重写 补塔引导提前到首塔建成当下
    }
    // Boss 血条
    const boss = s.enemies.find((e) => e.kind === 'juggernaut' || e.kind === 'rustKing');
    const bar = $('boss-bar');
    if (boss) {
      bar.classList.add('on');
      $('boss-name').textContent = `${L(ENEMIES[boss.kind].name)}${boss.kind === 'rustKing' ? '' : ''}`;
      ($('boss-fill') as HTMLElement).style.width = `${Math.max(0, (boss.hp / boss.hpMax) * 100)}%`;
    } else bar.classList.remove('on');
    // 事件/续命弹窗与 phase 对齐（自愈：phase 变了弹窗跟随）
    if (s.phase === 'eventChoice' && s.pendingEventChoice
      && !$('event-overlay').classList.contains('on')) {
      this.closeSheets(); // k34r18 机缘临门先收建塔/工坊牌面，不叠层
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
      el.classList.add('cooling', 'ready', 'active');
      cdEl.textContent = ''; // 火焰图标到底，不换闪电
    } else if (cd > 0) {
      el.classList.add('cooling');
      el.classList.remove('ready', 'active');
      cdEl.textContent = `${Math.ceil(cd)}`;
    } else {
      el.classList.remove('cooling', 'active');
      el.classList.add('ready');
    }
  }

  // ---------- 事件 -> UI ----------
  handleEvents(events: SimEvent[], s: SimState): void {
    for (const ev of events) {
      switch (ev.type) {
        case 'waveStarted': {
          this.leaksThisWave = 0;
          this.closeSheets();
          this.banner(ev.wave === 10 ? v('comebackWave') : v('waveIncoming', { n: ev.wave }));
          if (ev.interestPaid > 0) this.deps.toast(v('interestPaid', { n: Math.round(ev.interestPaid) }));
          if (ev.wave === 2 && !s.towers.some((tw) => tw.kind === 'cryo')) this.showHint(v('cryoHint'), 5000); // k34r17重写 疾行/冰符提示提前到第2波
          break;
        }
        case 'waveCleared': {
          // r7：清波不自推导反杀；r9：本波漏过敌就不报「守住」，如实报漏敌数
          this.banner(this.leaksThisWave > 0
            ? (getLanguage() === 'zh'
              ? `第 ${ev.wave} 波打完 · 漏敌${this.leaksThisWave}只 · +${ev.clearBonus + ev.furnacePaid} 金`
              : `Wave ${ev.wave} done · ${this.leaksThisWave} leaked · +${ev.clearBonus + ev.furnacePaid}g`)
            : v('waveCleared', { n: ev.wave, g: ev.clearBonus + ev.furnacePaid }));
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
          this.leaksThisWave++;
          const vig = $('leak-vignette');
          vig.classList.add('on');
          window.setTimeout(() => vig.classList.remove('on'), 300);
          // r9：漏敌必报漏敌；0 点杀伤只说未受杀伤，不报「未伤分毫」误导成无事
          this.deps.toast(ev.coreDamage > 0 ? v('leakMsg', { n: ev.coreDamage })
            : (getLanguage() === 'zh' ? '漏敌1只 · 机关枢未受杀伤' : '1 leaked · core took no damage'));
          break;
        }
        case 'enemySpawned':
          if (ev.elite) this.showHint(v('eliteIncoming'), 2600); // 与教程卡排队，不叠盖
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
          this.banner((s.resonanceLeft ?? 0) > 0
            ? v('resonanceActive') : v('resonanceArmed'));
          break;
        case 'globalOvercharged': this.deps.toast(v('globalOcBought', { n: ev.stacks })); break;
        case 'towerEvolved':
          this.banner(v('towerEvolvedMsg', { name: L(towerDisplay(ev.kind).name) }));
          this.deps.audio.playSfx('upgrade');
          break;
        case 'eventOffered': this.showEventChoice(ev.options); break;
        case 'reviveOffered': this.showRevive(); break;
        case 'revived': this.deps.toast(v('revivedMsg')); break;
        case 'airdropGranted': this.deps.toast(v('airdropGot')); this.markAirdropUsed(); break;
        case 'gateToggled': {
          // r17 试开不算已付：第4波起再开仍收费，钮面与 sim 同口径
          const trialOpen = ev.gate === 'A' && ev.open
            && (s as SimState & ExtState).firstRun === true && s.wave <= FIRST_RUN_GATE_TRIAL_WAVE
            && !this.gatePaid.A;
          if (ev.open && !trialOpen) this.gatePaid[ev.gate] = true;
          if (trialOpen) this.deps.toast(getLanguage() === 'zh' ? '甲门试开：怪抄近道，赏金更多' : 'Gate Jia trial open: shortcut for foes, more bounty');
          }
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
          const r = ev.reason;
          const zhR = getLanguage() === 'zh';
          const zhMap: Record<string,string> = {
            'airdrop already used':'补给本局已用完','already evolved':'这座塔已升格','already overclocked':'机关全开已定下',
            'already wagered this wave':'本波已押注','branch already chosen':'炉火岔路已定型','combat only':'战斗中才能用',
            'core cell':'机关枢处不能建塔','evolution cap':'本局升格名额已用完','evolution requires specialization':'先择绝学才能升格',
            'furnace cap':'熔炉至多3座','gate cooldown':'捷径门回气中','gate corridor':'捷径走廊不能建塔',
            'gate permanently closed':'这扇门本局已封死','global overcharge cap':'全塔淬火已满层','no event pending':'眼下没有机缘可选',
            'no gate on this map':'这张舆图没有捷径门','no resonance charge':'还没有共鸣牌','no revive offered':'眼下不能续命',
            'no such tower':'这座塔已不在了','not an option':'这个选项不能选','not enough gold to close':'金币不够关门',
            'not enough gold to open gate':'金币不够开门','not enough gold':'金币不够','not in build phase':'布防时才能建塔',
            'not in prep':'布防时才能做','obstacle':'这里有障碍，不能建塔','occupied':'这里已有塔','on cooldown':'还在回气',
            'out of grid':'棋盘外不能建塔','overcharge cap':'单塔淬锋已满层','path cell':'怪道上不能建塔',
            'plating cap':'机关枢护甲已满层','prep only':'布防时才能做','resonance already active':'共鸣正在生效',
            'skill locked':'守完3局启封','spec requires level 3':'升到3级才能择绝学','tower locked':'这座塔还没启封',
            'unknown action':'现在做不了',
          };
          const msg = zhR ? (zhMap[r] ?? (r.includes('not enough gold') ? v('notEnoughGold') : v('rejected')))
            : (r.includes('not enough gold') ? v('notEnoughGold') : v('rejected'));
          this.deps.toast(msg);
          break;
        }
        default: {
          const ext = ev as unknown as { type: string; stacks?: number; coreHp?: number;
            coreHpMax?: number; wave?: number; gold?: number; charges?: number };
          if (ext.type === 'resonanceCharged') {
            if ((ext.charges ?? 0) > this.lastResCharges) this.celebrateResonance();
            else this.deps.toast(t('resonanceFull'));
          } else if (ext.type === 'resonanceActivated') {
            const pr = this.readPressureHud(s);
            this.banner(pr.deep || pr.critical ? t('desperateResonance') : t('resonanceFired'));
          } else if (ext.type === 'overloadDesperate' || ext.type === 'desperateActivated'
            || ext.type === 'ultimateActivated') {
            this.banner(t('desperateOverload'));
          } else if (ext.type === 'desperateComeback') {
            this.desperateClears = Math.max(this.desperateClears + 1,
              (ext as { count?: number }).count ?? 0);
            this.banner(t('comebackClear'));
          } else if (ext.type === 'corePlatingBought') {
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
    // r15 波后横幅与 toast/提示/教程同屏只出一个：横幅在场其余排队（CSS 隐藏+队列补显）
    document.body.classList.add('banner-on');
    if ($('hint-bar').classList.contains('on') && !this.pendingHint) {
      const txt = $('hint-bar').textContent?.replace(/×\s*$/, '').trim();
      if (txt) this.pendingHint = { text: txt, ms: 3200 };
    }
    this.hideHint();
    this.hideStory();
    window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => {
      el.classList.remove('on');
      document.body.classList.remove('banner-on');
      if (this.pendingHint && !$('hud').classList.contains('sheet-open')) {
        const h = this.pendingHint; this.pendingHint = null;
        window.setTimeout(() => this.showHint(h.text, h.ms), 650); // 先让排队 toast 出
      }
    }, 1500);
  }

  showHint(text: string, ms = 0): void {
    if (document.getElementById('wave-banner')?.classList.contains('on')
      || (this.coachKind && document.getElementById('coach-card')?.classList.contains('on'))
      || $('hud').classList.contains('sheet-open')
      || document.getElementById('event-overlay')?.classList.contains('on')) {
      this.pendingHint = { text, ms }; return; // 教程卡/牌面优先，浮条排队不遮塔位与面板标题
    }
    $('hud').classList.add('hint-on'); // r6 教程提示与金币横幅二选一：提示在场横幅让开
    const el = $('hint-bar');
    el.innerHTML = keepPhrasesHtml(text); // r9 词组禁拆：召唤第1波等整词成行
    const x = document.createElement('button');
    x.id = 'hint-close'; x.textContent = '×';
    x.setAttribute('aria-label', getLanguage() === 'zh' ? '关闭提示' : 'Dismiss');
    // r13 × 不穿透棋盘：按下即截断并给画布上守卫，合成鼠标事件落不到棋盘格
    x.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); e.preventDefault();
      (window as unknown as { __gfDomGuardUntil?: number }).__gfDomGuardUntil = performance.now() + 600;
    });
    x.addEventListener('click', (e) => { e.stopPropagation(); this.hideHint(); });
    el.onpointerdown = (e) => e.stopPropagation();
    el.appendChild(x);
    el.classList.add('on');
    window.clearTimeout(this.hintTimer);
    if (ms > 0) this.hintTimer = window.setTimeout(() => this.hideHint(), ms);
  }
  hideHint(): void { $('hint-bar').classList.remove('on'); $('hud').classList.remove('hint-on'); }

  private maybeShowStory(wave: number): void {
    const act = STORY_ACTS.find((a) => a.wave === wave);
    if (!act || this.storyShownFor.has(wave)) return;
    this.storyShownFor.add(wave);
    if (wave === 1) return; // 第1波剧情并进布防提示，顶部只留一条金币横幅
    const zh = getLanguage() === 'zh';
    const short: Record<number, [string, string]> = {
      1: ['破损傀儡站起来了，守住机关枢', 'Scrap puppets are coming — guard the Heartgear'],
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
    // k34r18 机缘补标题来历：得失写明、择一落定不改，后果保留
    let origin = document.getElementById('event-origin');
    if (!origin) {
      origin = document.createElement('div'); origin.id = 'event-origin';
      $('event-title').after(origin);
    }
    origin.textContent = getLanguage() === 'zh'
      ? '来历：怪潮间隙，旧机件与过路匠人送来机缘。得失写明，择一落定不改。'
      : 'Origin: between waves, old parts and passing smiths bring a turn of fortune. Gain and cost are stated; the choice is final.';
    const wrap = $('event-cards');
    wrap.innerHTML = '';
    // r13 每张机缘卡独立图标（旧版两卡同 crates 图分不出）
    const EV_ICON: Record<string, string> = {
      scrapAuction: 'ingot', apprentice: 'hammer', overchargedGrid: 'talisman',
      rustInfighting: 'sword', shortcutCollapse: 'gate', heartgearResonance: 'bell',
      blackMarket: 'case', doubleShift: 'flame', kingsGaze: 'crystal',
    };
    // r15 机缘卡补本物图（塔/敌/机关枢原图第一帧），不再只有小图标
    const EV_IMG: Record<string, string> = {
      scrapAuction: 'icon-coin', apprentice: 'decor-lamp', overchargedGrid: 'tower-arc', // k34r17重写 拍卖铜钱/学徒宫灯
      rustInfighting: 'enemy-tank', shortcutCollapse: 'enemy-wheel', heartgearResonance: 'core-heart', // k34r17重写 捷径塌方敌车
      blackMarket: 'decor-crates', doubleShift: 'tower-furnace', kingsGaze: 'boss-rustking',
    };
    for (const id of options) {
      const card = eventCard(id);
      const b = document.createElement('button');
      b.className = 'event-card';
      b.dataset.evId = id;
      b.innerHTML = `<div class="ev-img" style="background-image:url(assets/${EV_IMG[id] ?? 'decor-crates'}.png)"><span class="ev-ic gf-ic gf-ic-${EV_ICON[id] ?? 'scroll'}"></span></div><h3>${esc(L(card.name))}</h3>
        <div class="gain"><span class="seal-word">${getLanguage() === 'zh' ? '得' : 'Gain'}</span><span>${esc(L(card.gain).replace(/\n/g, ''))}</span></div>
        <div class="cost"><span class="seal-word">${getLanguage() === 'zh' ? '失' : 'Cost'}</span><span>${esc(L(card.cost).replace(/\n/g, ''))}</span></div>`;
      b.addEventListener('click', () => {
        this.deps.audio.unlock();
        this.deps.audio.playSfx('upgrade');
        $('event-overlay').classList.remove('on');
        this.deps.dispatch({ type: 'chooseEvent', eventId: id });
        if (this.pendingHint) { const h = this.pendingHint; this.pendingHint = null; this.showHint(h.text, h.ms); }
      });
      wrap.appendChild(b);
    }
    this.hideHint(); // r12 机缘卡在场提示不遮卡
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

  // ---------- 图鉴 / 启封 ----------
  openCodex(tab?: string): void {
    if (tab) this.codexTab = tab;
    $('codex-title').textContent = v('codex');
    this.renderCodex();
    $('codex-overlay').classList.add('on');
    this.deps.onSheetChange(true); // r10 图鉴打开也暂停布防倒计时，不打断操作
  }

  private renderCodex(keepScroll = false): void {
    const data = this.deps.codexData();
    const zh = getLanguage() === 'zh';
    const owned = new Set([...data.unlocks, ...data.achievements]);
    const collected = collectionCount(data.unlocks, data.achievements);
    $('codex-cores').innerHTML =
      `<span class="gf-ic gf-ic-core"></span> ${esc(t('shopBalance', { n: data.cores }))}`
      + ` · ${esc(t('collection', { a: collected, b: META_CATALOG.length }))}`
      + ` · ${data.runs} ${zh ? '局' : 'runs'}`
      + (data.bestWave > 0 ? ` · ${esc(t('best'))}: ${esc(t('wave', { n: data.bestWave }))}` : '');
    const tabs: [string, string][] = [
      ['shop', t('shopTab')], ['unlocks', t('collectionTab')], ['towers', v('towersTab')],
      ['enemies', v('enemiesTab')], ['relics', v('relicsTab')], ['feats', v('achievementsTab')],
    ];
    const tabWrap = $('codex-tabs');
    tabWrap.innerHTML = '';
    for (const [id, label] of tabs) {
      const b = document.createElement('button');
      b.className = `codex-tab${this.codexTab === id ? ' sel' : ''}`;
      b.textContent = label;
      b.addEventListener('click', () => { this.codexTab = id; this.renderCodex(); }); // 切页签回顶（renderCodex 默认滚回顶部）
      tabWrap.appendChild(b);
    }
    const body = $('codex-body');
    body.dataset.tab = this.codexTab; // r14 塔页双列大卡靠 data-tab 切布局
    const prevScroll = body.scrollTop;
    body.innerHTML = '';
    body.scrollTop = keepScroll ? prevScroll : 0;
    const note = (text: string) => {
      const d = document.createElement('div');
      d.className = 'codex-head-note'; d.textContent = text;
      body.appendChild(d);
    };
    const ITEM_IMG: Record<string, string> = {
      'skill:arcStrike': 'svg:talisman', 'map:twinFoundry': 'tower-furnace', 'map:ringworks': 'svg:map',
      'difficulty:hard': 'enemy-tank', 'difficulty:endless': 'enemy-drone', 'difficulty:overdrive': 'boss-rustking',
      'mode:dailySeed': 'svg:sun', 'affix:affixSwift': 'enemy-wheel', 'affix:affixElite': 'enemy-juggernaut',
      'event:blackMarket': 'decor-crates', 'event:doubleShift': 'svg:flame', 'event:kingsGaze': 'boss-rustking',
      'relic:relicGold': 'svg:ingot', 'relic:relicInterest': 'svg:coinup', 'relic:relicGate': 'svg:gate',
      'relic:relicCooldown': 'svg:gear', 'relic:relicSell': 'icon-coin', 'relic:relicCore': 'svg:heartshield',
      'relic:relicSpec': 'svg:scroll', 'relic:relicSlow': 'svg:crystal', 'relic:relicDesperate': 'svg:flamebell',
      'relic:relicEvolution': 'svg:scroll',
      'achievement:flawless': 'svg:shield', 'achievement:gateGreed': 'svg:gatecoin',
      'achievement:interest': 'svg:abacus', 'achievement:fiveSpecs': 'svg:banner',
      'achievement:bossEarlyKill': 'svg:sword', 'achievement:endless30': 'svg:banner',
      'achievement:desperateComeback': 'svg:flame', 'achievement:firstEvolution': 'upgrade-halo',
      'achievement:richEnd': 'svg:coinbag', 'achievement:lastStand': 'core-heart', // k34r17重写 遗物/功名逐件不复用
    };
    const itemImg = (id: string): string => {
      if (id.startsWith('tower:')) return towerDisplay(id.slice(6) as TowerKind).asset;
      return ITEM_IMG[id] ?? 'svg:scroll';
    };
    const row = (img: string | null, name: string, desc: string, tag: string,
      locked = false, onTag?: () => void, tagDisabled = false, tagOwned = false) => {
      const div = document.createElement('div');
      div.className = `codex-row${locked ? ' locked-row' : ''}${tagOwned ? ' chosen' : ''}`; // k34r18 四态
      const badge = img === 'lock' || locked
        ? '<span class="gf-ic gf-ic-lock" style="position:absolute;right:-4px;bottom:-4px;width:18px;height:18px"></span>'
        : img === 'check' || tagOwned
          ? '<span class="gf-ic gf-ic-check" style="position:absolute;right:-4px;bottom:-4px;width:18px;height:18px"></span>' : '';
      const thumb = img && img.startsWith('svg:')
        ? `<div class="codex-thumb gf-ic gf-ic-${img.slice(4)}">${badge}</div>`
        : img && img !== 'lock' && img !== 'check'
          ? `<div class="codex-thumb codex-thumb-img" style="background-image:url(assets/${img}.png)">${badge}</div>`
          : `<div class="codex-thumb gf-ic gf-ic-scroll">${badge}</div>`;
      const keepPhrases = (t: string) => esc(t)
        .replace(/绝境反杀/g, '<span class="keep">绝境反杀</span>')
        .replace(/赏金\s*\+30%/g, '<span class="keep">赏金+30%</span>')
        .replace(/赏金\s*\+55%/g, '<span class="keep">赏金+55%</span>');
      div.innerHTML = `${thumb}
        <div><div class="nm">${keepPhrases(name)}</div><div class="ds">${keepPhrases(desc)}</div></div>`;
      if (locked) {
        div.style.cursor = 'pointer';
        div.addEventListener('click', (e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          div.classList.remove('shake'); void div.offsetWidth; div.classList.add('shake');
          this.deps.toast(`${name}：${desc.replace(/\n/g, '，')}`);
        });
      }
      if (tag) {
        const b = document.createElement('button');
        // r13 尚缺枢币=不可买灰态（带锁字），可买金钮与已拥有分开
        const cant = !tagOwned && (tag.startsWith('尚缺') || tag.startsWith('Short')); // k34r18 买不起态
        b.className = `shop-buy${tagOwned ? ' owned' : ''}${cant ? ' cant' : ''}`;
        b.textContent = tag;
        b.disabled = tagDisabled || !onTag;
        if (onTag) b.addEventListener('click', onTag);
        div.appendChild(b);
      }
      body.appendChild(div);
    };
    // r12 去重复文案：铺子/启封册页按钮已写价与去向，说明里不再重复「或枢币铺子提前买」一行
    const shortHow = (m: { how: { en: string; zh: string } }): string => L(m.how)
      .replace(/\n或枢币铺子提前买$/, '').replace(/ — or buy early.*$/, '');
    const buyTag = (id: string, price: number | null):
      { tag: string; onTag?: () => void; disabled: boolean; ownedTag: boolean } => {
      if (owned.has(id)) return { tag: t('shopOwned'), disabled: true, ownedTag: true };
      if (price === null) return { tag: '—', disabled: true, ownedTag: false };
      if (data.cores >= price) {
        return {
          tag: t('shopBuy', { n: price }), disabled: false, ownedTag: false,
          onTag: () => {
            const r = data.onBuyUnlock(id);
            this.deps.toast(r.msg);
            if (r.ok) this.deps.audio.playSfx('upgrade');
            this.renderCodex(true);
          },
        };
      }
      return { tag: t('shopNeed', { n: price - data.cores }), disabled: true, ownedTag: false };
    };

    if (this.codexTab === 'shop') {
      // r6 去重：铺子只列未收且可买的，已入藏不再复列（启封册页看进度、功名册看功名）
      const unownedBuyable = META_CATALOG.filter((m) => m.price !== null && !owned.has(m.id)).length;
      // r13 0枢币不可买态明确：顶注直说还不能买，按钮全走尚缺枢币口径
      note(data.cores <= 0
        ? (zh ? `枢币：0 · 还不能买，打完一局赚枢币再来（共 ${unownedBuyable} 件可提前买）`
          : `Coins: 0 · nothing buyable yet — finish a run to earn coins (${unownedBuyable} items)`)
        : zh
          ? `只列还没启封、能提前买的 ${unownedBuyable} 件 · ${t('shopBalance', { n: data.cores })}`
          : `Only ${unownedBuyable} not-yet-unlocked items you can buy early · ${t('shopBalance', { n: data.cores })}`);
      // 遗物第2匣置顶（400 大目标，还差多少常驻可见）
      if (data.relicSlot2Unlocked) {
        row('svg:case', t('relicSlot2'), t('relicSlot2Owned'), t('shopOwned'), false, undefined, true, true);
      } else if (data.cores >= RELIC_SLOT2_PRICE) {
        row('svg:case', t('relicSlot2'), t('relicSlot2Desc'), t('shopBuy', { n: RELIC_SLOT2_PRICE }),
          false, () => {
            const r = data.onBuyRelicSlot2();
            this.deps.toast(r.msg);
            if (r.ok) { this.deps.audio.playSfx('upgrade'); this.codexTab = 'relics'; }
            this.renderCodex(true);
          });
      } else {
        // r13 与其余商品统一尚缺枢币口径（旧版误写买400，0枢币也像能买）
        row('svg:case', t('relicSlot2'),
          t('relicSlot2Desc'),
          t('shopNeed', { n: RELIC_SLOT2_PRICE - data.cores }), true, undefined, true);
      }
      for (const m of META_CATALOG) {
        if (m.price === null || owned.has(m.id)) continue; // 功名册不卖；已入藏不复列
        const bt = buyTag(m.id, m.price);
        row(itemImg(m.id), L(m.name), `${L(m.desc)}\n${shortHow(m)}`,
          bt.tag, true, bt.onTag, bt.disabled, bt.ownedTag);
      }
      if (!unownedBuyable) note(zh ? '能提前买的都已启封。' : 'Everything buyable is unlocked.');
    } else if (this.codexTab === 'unlocks') {
      // r6 去重：启封册只报进度 + 未收清单（功名归功名册页，购买归铺子页）
      const missing = META_CATALOG.filter((m) => !owned.has(m.id) && m.kind !== 'achievement');
      note(zh
        ? `已启封 ${collected}/${META_CATALOG.length} · 尚待启封 ${META_CATALOG.length - collected} 件 · 点价去铺子（功名见功名册页）`
        : `Collected ${collected}/${META_CATALOG.length} · ${META_CATALOG.length - collected} to go (feats in Feats tab)`);
      for (const m of missing) {
        row(itemImg(m.id), L(m.name), `${L(m.desc)}\n${shortHow(m)}`,
          m.price !== null ? (zh ? `${m.price}枢币` : `${m.price}c`) : '—',
          true, m.price !== null ? () => { this.codexTab = 'shop'; this.renderCodex(); } : undefined,
          m.price === null, false);
      }
      if (!missing.length) note(zh ? '册上已齐。' : 'Collection complete.');
    } else if (this.codexTab === 'towers') {
      const unlocked = this.deps.unlockedTowers();
      for (const td of TOWERS) {
        const isU = unlocked.includes(td.kind);
        const m = metaItem(`tower:${td.kind}`);
        const bt = isU ? null : buyTag(`tower:${td.kind}`, m?.price ?? null);
        row(td.asset, L(td.name),
          // r15 整句一行、语义断开、行尾不留点：职能句；及远句；绝学句
          `${L(td.desc).replace(/\n/g, getLanguage() === 'zh' ? '，' : '; ').replace(/[。．.]$/, '')}\n`
          + `${td.range[0] > 0 ? v('range', { n: fmtRange(td.range[0]) }) + ' · ' : (getLanguage() === 'zh' ? '绝学：' : 'Specs: ')}${L(td.specA)}/${L(td.specB)}`
          + (isU ? '' : `\n${m ? shortHow(m) : ''}`),
          isU ? `${td.costs[0]}${getLanguage() === 'zh' ? '金' : 'g'}` : bt!.tag, !isU, bt?.onTag, bt?.disabled ?? true, bt?.ownedTag);
      }
    } else if (this.codexTab === 'enemies') {
      for (const ed of Object.values(ENEMIES)) row(ed.asset, L(ed.name), L(ed.desc), '', false);
    } else if (this.codexTab === 'relics') {
      const nameOf = (id: string | null) => {
        const r = RELICS.find((x) => x.id === id);
        return r ? L(r.name) : t('emptySlot');
      };
      note(t('relicSlots', { a: nameOf(data.equippedRelic), b: nameOf(data.equippedRelic2) })
        + (data.relicSlot2Unlocked ? '' : ` · ${t('relicSlotLocked', { n: RELIC_SLOT2_PRICE })}`));
      for (const r of RELICS) {
        const has = data.unlocks.includes(`relic:${r.id}`);
        const inSlot1 = data.equippedRelic === r.id;
        const inSlot2 = data.equippedRelic2 === r.id;
        const m = metaItem(`relic:${r.id}`);
        if (!has) {
          const bt = buyTag(`relic:${r.id}`, m?.price ?? null);
          row(itemImg(`relic:${r.id}`), L(r.name), `${L(r.desc)}\n${m ? shortHow(m) : ''}`,
            bt.tag, true, bt.onTag, bt.disabled, bt.ownedTag);
          continue;
        }
        // 已入藏：匣一/匣二 分别佩带（同一件不能占两槽，装一槽自转让出另一槽由 main 处理）
        const div = document.createElement('div');
        div.className = 'codex-row';
        const rImg = itemImg(`relic:${r.id}`);
        div.innerHTML = (rImg.startsWith('svg:')
          ? `<div class="codex-thumb gf-ic gf-ic-${rImg.slice(4)}"></div>`
          : `<div class="codex-thumb codex-thumb-img" style="background-image:url(assets/${rImg}.png)"></div>`)
          + `<div><div class="nm">${esc(L(r.name))}</div>`
          + `<div class="ds">${esc(L(r.desc))}</div></div>`;
        const mkEquip = (slot: 1 | 2, active: boolean, enabled: boolean) => {
          const b = document.createElement('button');
          b.className = `shop-buy${active ? ' owned' : ''}`;
          b.textContent = active
            ? t('equippedSlot', { n: slot })
            : `${t('equip')} · ${slot === 1 ? t('equipSlot1') : t('equipSlot2')}`;
          b.disabled = !enabled;
          b.addEventListener('click', () => {
            if (slot === 1) data.onEquipRelic(active ? null : r.id);
            else data.onEquipRelic2(active ? null : r.id);
            this.renderCodex(true);
          });
          div.appendChild(b);
        };
        mkEquip(1, inSlot1, true);
        mkEquip(2, inSlot2, data.relicSlot2Unlocked);
        body.appendChild(div);
      }
    } else {
      note(zh
        ? `每项功名赏40枢币，收局时发放（在枢币铺子花）`
        : `Each feat pays +${ACHIEVEMENT_CORE_REWARD} forge coins at settlement (spend in Coin Shop)`);
      for (const a of ACHIEVEMENTS) {
        const done = data.achievements.includes(a.id);
        const claimed = data.achievementCoresClaimed.includes(a.id);
        const m = metaItem(a.id);
        row(itemImg(a.id), L(a.name),
          m ? L(m.desc) : L(a.desc),
          done ? (claimed ? t('achievementClaimed') : (zh ? '待发放' : 'Pending'))
            : (zh ? '未达成' : 'Not yet'),
          !done, undefined, true, done);
      }
      void EVENT_CARDS; void RUN_UNLOCKS;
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
