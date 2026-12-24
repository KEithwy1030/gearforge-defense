// 入口组装点：Phaser 场景（战场预览/战斗）+ DOM HUD + 存档/解锁/埋点/广告分享/音频。
import Phaser from 'phaser';
import { getLanguage, onLanguageChange, setLanguage, t, toggleLanguage, type I18nKey } from './i18n';
import { GameScene } from './scenes/GameScene';
import { Hud } from './ui/hud';
import { adsAvailable, copyShareText, gameplayStart, gameplayStop, nativeShare, shareForReward, showRewardedAd } from './ui/ads';
import { AudioEngine } from './ui/audio';
import { loadProfile, saveProfile } from './ui/storage';
import { Telemetry, detectPlatform, detectSource } from './ui/telemetry';
import {
  ACHIEVEMENTS, L, RUN_UNLOCKS, TOWERS, WIN_LINE,
  type RunConfig, type SimEvent, type SimState,
} from './view/contract';
import { v } from './view/strings';
import { defaultRunConfig } from './view/adapter';
import { deriveRunAvailability, evaluateUnlocks } from './sim';

const profile = loadProfile();
// ?lang= 参数最高优先，压过存档语言；无参数时才用存档选择
const langParam = new URLSearchParams(location.search).get('lang');
if (langParam === 'en' || langParam === 'zh') {
  profile.language = getLanguage();
  saveProfile(profile);
} else if (profile.language && profile.language !== getLanguage()) {
  setLanguage(profile.language);
}

const audio = new AudioEngine({
  muted: profile.settings.muted,
  musicVolume: profile.settings.musicVolume,
  sfxVolume: profile.settings.sfxVolume,
  onMuteChange: (muted) => {
    profile.settings.muted = muted;
    saveProfile(profile);
    refreshSoundButtons();
  },
});
const telemetry = new Telemetry(profile.deviceId);
telemetry.track('session_start', {
  platform: detectPlatform(), source: detectSource(), lang: getLanguage(), runs: profile.runs,
});
const dayDiff = Math.floor(
  (Date.parse(new Date().toISOString().slice(0, 10)) - Date.parse(profile.firstDate)) / 86400000,
);
if (dayDiff >= 1) telemetry.track('d1_return', { dayDiff, firstDate: profile.firstDate });

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
let toastTimer = 0;
function toast(msg: string): void {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('on');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('on'), 2400);
}

type Mode = 'normal' | 'hard' | 'endless' | 'overdrive' | 'daily';
let selectedMode: Mode = 'normal';
let selectedMap: RunConfig['mapId'] = 'sCurve';
let currentDifficulty: RunConfig['difficulty'] = 'normal';
let currentSeed = 0;
let runActive = false;
let pendingStart = false; // 首屏标题先可点：素材未完时排队，加载完自动开局
let settlementShownForTick = -1;
let coresEarnedThisRun = 0;
let doubledThisRun = false;
let speedIdx = 0;
const SPEEDS = [1, 2, 3];

const scene = new GameScene();
let hud: Hud;

function unlockedTowers() {
  return deriveRunAvailability(profile.unlocks).unlockedTowers;
}
function arcUnlocked(): boolean {
  return profile.unlocks.includes('skill:arcStrike');
}

function refreshTexts(): void {
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    if (el.id === 'start-btn' && !scene.isLoaded) return;
    el.textContent = t(el.dataset.i18n as I18nKey);
  });
  document.title = t('title');
  const langLabel = getLanguage() === 'en' ? '中文' : 'English';
  $('lang-btn').textContent = langLabel;
  $('settings-lang-btn').textContent = langLabel;
  $('title-best').textContent = profile.best
    ? `${t('best')}: ${t('wave', { n: profile.best.wave })} · ⚙${profile.cores} ${v('cores')}`
    : `⚙${profile.cores} ${v('cores')}`;
  {
    const unlocked = unlockedTowers();
    const locked = TOWERS.filter((td) => !unlocked.includes(td.kind));
    $('codex-btn').textContent = locked.length
      ? `${v('codex')} ${v('codexProgress', { a: unlocked.length, b: TOWERS.length })} · ${v('codexNext', {
          n: locked.length + (arcUnlocked() ? 0 : 1),
          name: L(locked[0].name), r: Math.max(1, locked[0].unlockRun - profile.runs),
        })}`
      : `${v('codex')} · ${v('codexAll')}`;
  }
  $('howto-body').textContent = v('howtoBody');
  $('settings-fx-label').textContent = v('fxQuality');
  $('settings-fx-btn').textContent =
    profile.settings.fxQuality === 'high' ? v('fxHigh')
      : profile.settings.fxQuality === 'low' ? v('fxLow') : v('fxAuto');
  $('pause-title').textContent = v('pauseTitle');
  $('double-btn').textContent = v('doubleBtn');
  $('share-btn').textContent = v('shareScore');
  refreshSoundButtons();
  renderModeRow();
  hud?.refreshTexts();
}

function refreshSoundButtons(): void {
  $('mute-btn').textContent = audio.muted ? '🔇' : '🔊';
  $('settings-sound-btn').textContent = audio.muted ? t('off') : t('on');
}

onLanguageChange((lang) => {
  profile.language = lang;
  saveProfile(profile);
  refreshTexts();
});
window.addEventListener('pointerdown', () => audio.unlock());

// ---------- 模式/地图选择 ----------
function renderModeRow(): void {
  const wrap = $('mode-row');
  wrap.innerHTML = '';
  const modes: { id: Mode; label: string; unlockId: string | null }[] = [
    { id: 'normal', label: v('normalMode'), unlockId: null },
    { id: 'daily', label: v('dailySeed'), unlockId: 'mode:dailySeed' },
    { id: 'hard', label: v('hardMode'), unlockId: 'difficulty:hard' },
    { id: 'endless', label: v('endlessMode'), unlockId: 'difficulty:endless' },
    { id: 'overdrive', label: v('overdriveMode'), unlockId: 'difficulty:overdrive' },
  ];
  for (const m of modes) {
    const locked = m.unlockId !== null && !profile.unlocks.includes(m.unlockId);
    const b = document.createElement('button');
    b.className = `mode-btn${selectedMode === m.id ? ' sel' : ''}`;
    b.textContent = locked ? `🔒 ${m.label}` : m.label;
    b.disabled = locked; // 锁定态不可点
    b.addEventListener('click', () => {
      audio.playSfx('ui');
      if (locked) { toast(v('modeLocked')); return; }
      selectedMode = m.id;
      renderModeRow();
    });
    wrap.appendChild(b);
  }
  const maps: { id: RunConfig['mapId']; label: string; unlockId: string | null }[] = [
    { id: 'sCurve', label: getLanguage() === 'zh' ? 'S形工坊' : 'S-Curve', unlockId: null },
    { id: 'twinFoundry', label: getLanguage() === 'zh' ? '双熔炉' : 'Twin Foundry', unlockId: 'map:twinFoundry' },
    { id: 'ringworks', label: getLanguage() === 'zh' ? '环形工坊' : 'Ringworks', unlockId: 'map:ringworks' },
  ];
  for (const m of maps) {
    if (m.unlockId && !profile.unlocks.includes(m.unlockId)) continue;
    const b = document.createElement('button');
    b.className = `mode-btn${selectedMap === m.id ? ' sel' : ''}`;
    b.textContent = `🗺 ${m.label}`;
    b.addEventListener('click', () => { audio.playSfx('ui'); selectedMap = m.id; renderModeRow(); });
    wrap.appendChild(b);
  }
}

// ---------- 开局 / 结算 ----------
function dailySeed(): number {
  const d = new Date();
  return (d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate()) >>> 0;
}

function startRun(): void {
  if (!scene.isLoaded) { pendingStart = true; toast(v('loadingAssets', { n: 0 })); return; }
  audio.unlock();
  audio.playSfx('wave');
  audio.setMusicIntensity(0.35);
  const avail = deriveRunAvailability(profile.unlocks);
  currentDifficulty = selectedMode === 'daily' ? 'normal' : selectedMode;
  currentSeed = selectedMode === 'daily' ? dailySeed() : (Math.random() * 0xffffffff) >>> 0;
  const relicId = profile.equippedRelic && avail.relics.includes(profile.equippedRelic)
    ? profile.equippedRelic : null;
  const config = defaultRunConfig({
    unlockedTowers: avail.unlockedTowers,
    relicId,
    eventPool: avail.eventPool,
    arcStrikeUnlocked: arcUnlocked(),
    difficulty: currentDifficulty,
    mapId: selectedMap,
  });
  runActive = true;
  settlementShownForTick = -1;
  coresEarnedThisRun = 0;
  doubledThisRun = false;
  speedIdx = 0;
  scene.setSpeed(1);
  $('speed-btn').textContent = v('speedBtn', { n: 1 });
  gameplayStart();
  telemetry.track('run_start', {
    seed: currentSeed, map: selectedMap, difficulty: currentDifficulty,
    mode: selectedMode, relic: relicId, lang: getLanguage(),
    // 首局保底由 sim 按「普通+仅起始4塔+无电弧」自动判定（适配器不透传新字段）
    firstRun: profile.runs === 0,
  });
  $('title-overlay').classList.remove('on');
  $('settlement-overlay').classList.remove('on');
  $('pause-overlay').classList.remove('on');
  $('hud').classList.add('on');
  scene.startRun(config, currentSeed);
  hud.resetRun();
}

function quitToTitle(): void {
  audio.playSfx('ui');
  audio.setMusicIntensity(0.22);
  gameplayStop();
  runActive = false;
  scene.setPaused(false);
  scene.stopToPreview();
  $('settlement-overlay').classList.remove('on');
  $('pause-overlay').classList.remove('on');
  $('hud').classList.remove('on');
  $('title-overlay').classList.add('on');
  refreshTexts();
}


const UNLOCK_DESC: Record<string, { en: string; zh: string }> = {
  'tower:sniper': { en: 'Huge range, deletes the strongest bot. Try it next run!', zh: '超远射程专点最强怪，下一局试试！' },
  'skill:arcStrike': { en: 'Tap anywhere: AoE damage + stun. New button bottom-right!', zh: '点任意位置范围伤害+眩晕，右下新技能按钮！' },
  'tower:furnace': { en: 'Prints gold every wave. Build early, get rich.', zh: '每波产金币，早建早回本。' },
  'tower:beacon': { en: 'Buffs every tower around it — cluster up!', zh: '光环强化周围所有塔，扎堆建！' },
};

function unlockLabel(id: string): string {
  for (const u of Object.values(RUN_UNLOCKS)) {
    if (u.ids.includes(id)) return L(u.label);
  }
  const ach = ACHIEVEMENTS.find((a) => a.id === id);
  if (ach) return L(ach.name);
  const map: Record<string, { en: string; zh: string }> = {
    'map:twinFoundry': { en: 'Twin Foundry map', zh: '双熔炉地图' },
    'map:ringworks': { en: 'Ringworks map', zh: '环形工坊地图' },
    'difficulty:hard': { en: 'Hard difficulty', zh: '困难难度' },
    'difficulty:endless': { en: 'Endless mode', zh: '无尽模式' },
    'difficulty:overdrive': { en: 'Overdrive difficulty', zh: '超载难度' },
  };
  return map[id] ? L(map[id]) : id;
}

function handleRunEnd(won: boolean, state: SimState): void {
  if (settlementShownForTick === state.tick) return;
  settlementShownForTick = state.tick;
  runActive = false;
  gameplayStop();
  const wave = state.wave;
  const stats = state.stats;
  profile.runs++;
  profile.maxWave = Math.max(profile.maxWave, wave);
  if (won) {
    profile.wins++;
    if (currentDifficulty === 'hard') profile.hardWins++;
  }
  const score = wave * 100 + stats.kills * 5 + (won ? 1000 : 0);
  if (!profile.best || wave > profile.best.wave || (wave === profile.best.wave && score > profile.best.score)) {
    profile.best = { wave, score, kills: stats.kills, victory: won };
  }
  coresEarnedThisRun = wave * 3 + Math.floor(stats.kills / 5) + (won ? 50 : 0);
  profile.cores += coresEarnedThisRun;
  const outcome = evaluateUnlocks(
    {
      runsCompleted: profile.runs, wins: profile.wins, hardWins: profile.hardWins,
      maxWaveReached: profile.maxWave, unlocks: profile.unlocks, achievements: profile.achievements,
    },
    { won, wave, difficulty: currentDifficulty, stats: stats as never },
  );
  for (const id of outcome.newUnlocks) {
    if (!profile.unlocks.includes(id)) profile.unlocks.push(id);
    telemetry.track('unlock', { id });
  }
  for (const id of outcome.newAchievements) {
    if (!profile.achievements.includes(id)) profile.achievements.push(id);
    telemetry.track('achievement', { id });
  }
  saveProfile(profile);
  telemetry.track('run_end', {
    won, wave, durationSec: Math.round(stats.durationTicks / 30),
    kills: stats.kills, leaks: stats.leaks, difficulty: currentDifficulty,
  });
  if (!won) telemetry.track('death', { wave });

  const mins = Math.floor(stats.durationTicks / 1800);
  const secs = Math.floor((stats.durationTicks / 30) % 60);
  const leaked = hud.leakedSummary(state);
  const newUnlockHtml = outcome.newUnlocks.length
    ? `<div style="background:rgba(55,214,122,.14);border:2px solid var(--good);border-radius:16px;padding:12px 16px;margin:10px 0">`
      + `<div style="font-family:var(--display);font-size:24px;color:var(--good)">${v('unlockShowcase')}</div>`
      + outcome.newUnlocks.map((id) => `<div style="font-size:19px;font-weight:900">${unlockLabel(id)}</div>`
        + (UNLOCK_DESC[id] ? `<div>${L(UNLOCK_DESC[id])}</div>` : '')).join('')
      + `</div>`
    : '';
  let nextHtml = '';
  if (outcome.nextUnlockPreview) {
    const needRuns = Object.entries(RUN_UNLOCKS)
      .find(([, u]) => u.ids.includes(outcome.nextUnlockPreview!))?.[0];
    const remain = needRuns ? Math.max(1, Number(needRuns) - profile.runs) : 1;
    nextHtml = `<div>${v('nextUnlock', { name: unlockLabel(outcome.nextUnlockPreview), n: remain })}</div>`;
  }
  $('settlement-title').textContent = won ? v('settlementWin') : v('settlementLose');
  $('settlement-body').innerHTML = `
    <div>${won ? L(WIN_LINE) : v('diedAtWave', { n: wave })}</div>
    <div class="stat-grid">
      <span>${v('statKills')}<b>${stats.kills}</b></span>
      <span>${v('statLeaks')}<b>${stats.leaks}</b></span>
      <span>${v('statGold')}<b>${Math.floor(stats.goldEarned)}</b></span>
      <span>${v('statGate')}<b>${Math.floor(stats.gateBonusTotal)}</b></span>
      <span>${v('statInterest')}<b>${Math.floor(stats.interestTotal)}</b></span>
      <span>${v('statTime')}<b>${mins}:${String(secs).padStart(2, '0')}</b></span>
    </div>
    ${leaked ? `<div>${v('leakedWhat')}: ${leaked}</div>` : ''}
    <div>⚙ ${v('coresEarned', { n: coresEarnedThisRun })}</div>
    ${newUnlockHtml}${nextHtml}`;
  $('double-btn').style.display = '';
  // 通关庆祝先播，结算面板晚 1.5 秒（DESIGN 第 9 节）
  window.setTimeout(() => {
    $('settlement-overlay').classList.add('on');
    audio.setMusicIntensity(0.22);
  }, won ? 1500 : 800);
}

// ---------- 事件 -> 埋点 ----------
function trackEvents(events: SimEvent[], state: SimState): void {
  for (const ev of events) {
    switch (ev.type) {
      case 'waveStarted':
        telemetry.track('wave_start', { wave: ev.wave, early: ev.earlyCallBonus, interest: ev.interestPaid });
        if (ev.earlyCallBonus > 0) telemetry.track('early_call', { wave: ev.wave, bonus: ev.earlyCallBonus });
        break;
      case 'waveCleared': telemetry.track('wave_clear', { wave: ev.wave }); break;
      case 'towerBuilt': telemetry.track('tower_build', { kind: ev.kind, wave: state.wave }); break;
      case 'towerUpgraded': telemetry.track('tower_upgrade', { kind: ev.kind, wave: state.wave }); break;
      case 'towerSold': telemetry.track('tower_sell', { kind: ev.kind, wave: state.wave }); break;
      case 'specChosen': telemetry.track('spec_choose', { kind: ev.kind, spec: ev.spec, wave: state.wave }); break;
      case 'gateToggled':
        telemetry.track(ev.cause === 'collapse' ? 'gate_sealed' : ev.open ? 'gate_open' : 'gate_close',
          { gate: ev.gate, open: ev.open, wave: state.wave });
        break;
      case 'skillUsed': telemetry.track('skill_use', { skill: ev.skill, wave: state.wave }); break;
      case 'eventChosen': telemetry.track('event_choose', { eventId: ev.eventId, wave: state.wave }); break;
      case 'enemyLeaked': telemetry.track('leak', { kind: ev.kind, wave: state.wave, coreHpLeft: ev.coreHpLeft }); break;
      case 'enemySpawned':
        if (ev.kind === 'juggernaut' || ev.kind === 'rustKing') telemetry.track('boss_reach', { kind: ev.kind, wave: state.wave });
        break;
      case 'enemyKilled':
        if (ev.kind === 'juggernaut' || ev.kind === 'rustKing') telemetry.track('boss_kill', { kind: ev.kind, wave: state.wave });
        break;
      case 'reviveOffered': telemetry.track('revive_offer', { wave: state.wave }); break;
      case 'revived': telemetry.track('revive_accept', { wave: state.wave }); break;
      case 'runWon': handleRunEnd(true, state); break;
      case 'runLost': handleRunEnd(false, state); break;
      default: {
        // 第五轮新事件埋点（telemetry 事件名表未含新名，经 cast 发出）
        const ext = ev as unknown as { type: string; branch?: string; wave?: number };
        const track = telemetry.track.bind(telemetry) as (n: string, d?: Record<string, unknown>) => void;
        if (ext.type === 'corePlatingBought') track('sink_plating', { wave: state.wave });
        else if (ext.type === 'overloadBranchChosen') track('sink_branch', { branch: ext.branch, wave: state.wave });
        else if (ext.type === 'wagerPlaced') track('sink_wager', { wave: ext.wave });
        else if (ext.type === 'firstRunSupply') track('first_run_supply', { wave: ext.wave });
        break;
      }
    }
  }
}

// ---------- 广告/分享发奖（真闭环，成功才发） ----------
async function rewardFlow(kind: 'revive' | 'double', shareText: string): Promise<boolean> {
  telemetry.track('ad_offer', { kind });
  // 真门槛（第四轮）：有广告看完才发；无 SDK 走分享弹窗——原生分享完成才发，
  // 复制链接后须等 3 秒再点领取；取消/直接关弹窗一律不发（治剪贴板秒发免费金）。
  let rewarded = false;
  let via = 'cancelled';
  if (adsAvailable()) {
    rewarded = await showRewardedAd(kind);
    via = 'ad';
  } else {
    rewarded = await shareModal(shareText);
    via = rewarded ? 'shared' : 'cancelled';
  }
  telemetry.track('share_result', { outcome: via, rewarded, kind });
  if (rewarded) telemetry.track('ad_complete', { kind, via });
  else toast(t('shareCancelled'));
  return rewarded;
}

function shareModal(shareText: string): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = $('share-overlay');
    const nowBtn = $('share-now-btn') as HTMLButtonElement;
    const copyBtn = $('share-copy-btn') as HTMLButtonElement;
    const claimBtn = $('share-claim-btn') as HTMLButtonElement;
    const cancelBtn = $('share-cancel-btn') as HTMLButtonElement;
    $('share-title').textContent = v('shareTitle');
    $('share-body').textContent = v('shareBody');
    nowBtn.textContent = v('shareNow');
    copyBtn.textContent = v('shareCopy');
    claimBtn.textContent = v('shareClaim');
    cancelBtn.textContent = v('shareCancel');
    claimBtn.style.display = 'none';
    claimBtn.disabled = true;
    overlay.classList.add('on');
    let timer = 0;
    const done = (ok: boolean) => {
      window.clearInterval(timer);
      overlay.classList.remove('on');
      nowBtn.onclick = null; copyBtn.onclick = null;
      claimBtn.onclick = null; cancelBtn.onclick = null;
      resolve(ok);
    };
    nowBtn.onclick = () => {
      void (async () => {
        const ok = await nativeShare({ title: t('title'), text: shareText });
        if (ok) done(true);
        else toast(t('shareCancelled')); // 取消不发，弹窗保留可改复制
      })();
    };
    copyBtn.onclick = () => {
      void (async () => {
        const ok = await copyShareText({ text: shareText });
        if (!ok) { toast(t('manualCopy')); return; }
        toast(t('copied'));
        claimBtn.style.display = '';
        let left = 3;
        claimBtn.disabled = true;
        claimBtn.textContent = `${v('shareClaim')} (${left})`;
        window.clearInterval(timer);
        timer = window.setInterval(() => {
          left--;
          if (left <= 0) {
            window.clearInterval(timer);
            claimBtn.disabled = false;
            claimBtn.textContent = v('shareClaim');
          } else claimBtn.textContent = `${v('shareClaim')} (${left})`;
        }, 1000);
      })();
    };
    claimBtn.onclick = () => done(true);
    cancelBtn.onclick = () => done(false);
  });
}

// ---------- HUD 组装 ----------
hud = new Hud({
  dispatch: (a) => scene.dispatch(a),
  getState: () => scene.state,
  showRange: (c, r, range) => scene.showRange(c, r, range),
  showSelection: (c, r) => scene.showSelection(c, r),
  setAimMode: (on) => scene.setAimMode(on),
  audio,
  toast,
  completedRuns: () => profile.runs,
  unlockedTowers,
  arcUnlocked,
  onAirdrop: () => {
    void (async () => {
      const ok = await rewardFlow('double', t('shareText', { n: scene.state?.wave ?? 0 }));
      if (ok) {
        telemetry.track('airdrop_use', { wave: scene.state?.wave ?? 0 });
        scene.dispatch({ type: 'grantAirdrop' });
      }
    })();
  },
  onReviveAccept: () => {
    void (async () => {
      const ok = await rewardFlow('revive', t('shareText', { n: scene.state?.wave ?? 0 }));
      if (ok) {
        hud.hideRevive();
        scene.dispatch({ type: 'acceptRevive' });
      }
    })();
  },
  onReviveDecline: () => {
    hud.hideRevive();
    scene.dispatch({ type: 'declineRevive' });
  },
  onSheetChange: (open) => scene.setSheetHold(open),
  onPause: () => {
    if (!runActive) return;
    scene.setPaused(true);
    $('pause-overlay').classList.add('on');
    audio.playSfx('ui');
  },
  onSpeedCycle: () => {
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    scene.setSpeed(SPEEDS[speedIdx]);
    return SPEEDS[speedIdx];
  },
  getMapId: () => selectedMap,
  codexData: () => ({
    unlocks: profile.unlocks,
    achievements: profile.achievements,
    cores: profile.cores,
    runs: profile.runs,
    equippedRelic: profile.equippedRelic,
    onEquipRelic: (id) => {
      profile.equippedRelic = id;
      saveProfile(profile);
      audio.playSfx('ui');
    },
  }),
});

// ---------- 标题/设置/结算接线 ----------
$('lang-btn').addEventListener('click', () => { audio.playSfx('ui'); toggleLanguage(); });
$('settings-lang-btn').addEventListener('click', () => toggleLanguage());
$('settings-btn').addEventListener('click', () => { audio.playSfx('ui'); $('settings-overlay').classList.add('on'); });
$('settings-close-btn').addEventListener('click', () => { audio.playSfx('ui'); $('settings-overlay').classList.remove('on'); });
$('settings-sound-btn').addEventListener('click', () => { audio.unlock(); audio.toggleMute(); });
$('settings-fx-btn').addEventListener('click', () => {
  const order = ['auto', 'high', 'low'] as const;
  const next = order[(order.indexOf(profile.settings.fxQuality) + 1) % 3];
  profile.settings.fxQuality = next;
  saveProfile(profile);
  scene.setFxQuality(next);
  refreshTexts();
});
$('howto-btn').addEventListener('click', () => { audio.playSfx('ui'); $('howto-overlay').classList.add('on'); });
$('howto-close-btn').addEventListener('click', () => { audio.playSfx('ui'); $('howto-overlay').classList.remove('on'); });
$('codex-btn').addEventListener('click', () => { audio.playSfx('ui'); hud.openCodex(); });
$('start-btn').addEventListener('click', startRun);
$('restart-btn').addEventListener('click', () => { telemetry.track('restart_click', {}); startRun(); });
$('pause-restart-btn').addEventListener('click', () => {
  telemetry.track('restart_click', {});
  scene.setPaused(false);
  startRun();
});
$('quit-btn').addEventListener('click', quitToTitle);
$('pause-quit-btn').addEventListener('click', quitToTitle);
$('resume-btn').addEventListener('click', () => {
  scene.setPaused(false);
  $('pause-overlay').classList.remove('on');
  audio.playSfx('ui');
});
$('mute-btn').addEventListener('click', () => { audio.unlock(); audio.toggleMute(); });
$('double-btn').addEventListener('click', () => {
  void (async () => {
    if (doubledThisRun) return;
    const ok = await rewardFlow('double', t('shareText', { n: profile.best?.wave ?? 0 }));
    if (ok) {
      doubledThisRun = true;
      profile.cores += coresEarnedThisRun;
      saveProfile(profile);
      $('double-btn').style.display = 'none';
      toast(v('doubledMsg'));
      refreshTexts();
    }
  })();
});
$('share-btn').addEventListener('click', () => {
  void (async () => {
    const result = await shareForReward({
      title: t('title'),
      text: t('shareText', { n: profile.best?.wave ?? 0 }),
    });
    telemetry.track('share_result', { outcome: result.outcome, rewarded: result.rewarded, kind: 'score' });
    if (result.outcome === 'copied') toast(t('copied'));
    else if (result.outcome === 'cancelled') toast(t('shareCancelled'));
    else if (result.outcome === 'manual') toast(`${t('manualCopy')} ${result.text}`);
  })();
});
window.addEventListener('keydown', (e) => {
  if (!runActive) return;
  if (e.code === 'Space') { e.preventDefault(); scene.dispatch({ type: 'callWaveEarly' }); }
  else if (e.key === '1') scene.dispatch({ type: 'useOverload' });
  else if (e.key === 'Escape') hud.closeSheets();
});

refreshTexts();
scene.setFxQuality(profile.settings.fxQuality);

// ---------- Phaser ----------
const game = new Phaser.Game({
  // Canvas 渲染：精灵量级下足够，且无 GPU/软件渲染环境不卡死（WebGL 实测 1fps vs Canvas 11fps）
  banner: false,
  type: new URLSearchParams(location.search).get('renderer') === 'webgl' ? Phaser.AUTO : Phaser.CANVAS,
  parent: 'app',
  backgroundColor: '#14100c',
  scale: { mode: Phaser.Scale.RESIZE, width: window.innerWidth, height: window.innerHeight },
  scene: [],
});
game.scene.add('game', scene, true, {
  audio,
  hooks: {
    onLoadProgress: (p: number) => {
      const btn = $('start-btn') as HTMLButtonElement;
      btn.disabled = false; // 首屏可点：点击排队，加载完自动开局
      btn.textContent = v('loadingAssets', { n: Math.round(p * 100) });
    },
    onLoaded: () => {
      const btn = $('start-btn') as HTMLButtonElement;
      btn.disabled = false;
      btn.textContent = t('start');
      audio.setMusicIntensity(0.22);
      (window as unknown as { __loadMs: number }).__loadMs = Math.round(performance.now());
      if (pendingStart) { pendingStart = false; startRun(); }
    },
    onState: (state: SimState) => hud.renderState(state),
    onEvents: (events: SimEvent[], state: SimState) => {
      hud.handleEvents(events, state);
      trackEvents(events, state);
    },
    onCell: (col: number, row: number) => hud.onCell(col, row),
    getGoldScreenPos: () => hud.goldScreenPos(),
    onCoinArrive: () => hud.coinArrive(),
  },
});

// 调试/验收句柄（Playwright 真鼠标走流程时读状态用）
(window as unknown as { __gearforge: unknown }).__gearforge = {
  scene, hud, profile, startRun, quitToTitle,
  get state() { return scene.state; },
};
