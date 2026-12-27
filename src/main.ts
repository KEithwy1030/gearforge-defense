// 入口组装点：Phaser 场景（战场预览/战斗）+ DOM HUD + 存档/启封/埋点/告示递帖请人/音频。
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
import { keepPhrasesHtml, v } from './view/strings';
import { defaultRunConfig } from './view/adapter';
import { deriveRunAvailability, evaluateUnlocks } from './sim';
import {
  ACHIEVEMENT_CORE_REWARD, LEFTOVER_CORE_CAP, META_CATALOG, RELIC_SLOT2_PRICE,
  collectionCount, leftoverCores, metaItem,
} from './ui/meta';

const profile = loadProfile();
// ?lang= 参数最高优先，压过存档言语；无参数时才用存档选择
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
let toastQueue: string[] = [];
let toastShowing = false;
// r15 浮层排队：横幅/上一条 toast 在场时新 toast 排队，同屏只出一个、不叠字不互相顶掉。
function toast(msg: string): void {
  const el = $('toast');
  const bannerOn = document.getElementById('wave-banner')?.classList.contains('on');
  // k34r16 锁定说明抢占：牌面/面板打开时的 toast 立即置顶显示，不排队被吞
  const urgent = !!document.getElementById('hud')?.classList.contains('sheet-open')
    || !!document.querySelector('.overlay.on:not(#title-overlay)');
  const hintOn = document.getElementById('hint-bar')?.classList.contains('on');
  if (!urgent && (toastShowing || bannerOn || hintOn)) { // k34r17重写 锁定说明置顶不被横幅/机缘藏
    if (!toastQueue.includes(msg) && toastQueue.length < 3) toastQueue.push(msg);
    if (!toastShowing && (bannerOn || hintOn)) {
      window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => {
        if (toastQueue.length) toast(toastQueue.shift()!);
      }, hintOn && !bannerOn ? 900 : 400); // r17 提示条在场 toast 排队，不叠字盖波表提示
    }
    return;
  }
  toastShowing = true;
  // 锁定说明等 toast：牌面打开时改置顶小条（r15 收窄收高，不遮棋盘、不长驻）
  el.classList.toggle('toast-top',
    !!document.getElementById('hud')?.classList.contains('sheet-open')
    || !!document.querySelector('.overlay.on:not(#title-overlay)'));
  el.innerHTML = keepPhrasesHtml(msg);
  el.classList.add('on');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.remove('on');
    toastShowing = false;
    if (toastQueue.length) window.setTimeout(() => toast(toastQueue.shift()!), 180);
  }, urgent ? 2800 : 1900); // k34r16 锁定说明停留更久看得清
}
document.addEventListener('DOMContentLoaded', () => {
  $('toast').addEventListener('click', () => {
    $('toast').classList.remove('on');
    toastShowing = false;
    window.clearTimeout(toastTimer);
    if (toastQueue.length) toast(toastQueue.shift()!);
  });
});

type Mode = 'normal' | 'hard' | 'endless' | 'overdrive' | 'daily';
let selectedMode: Mode = 'normal';
let selectedMap: RunConfig['mapId'] = 'sCurve';
const selectedAffixes = new Set<string>(); // 挑战铭纹开关（启封后题字屏可选，可多选叠加）
let currentDifficulty: RunConfig['difficulty'] = 'normal';
let currentSeed = 0;
let runActive = false;
let pendingStart = false; // 首屏标题先可点：素材未完时排队，加载完自转开局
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

/** 舆图降门槛（存档层实现，不等 sim 改判定）：满足任一条件即写入 unlocks，
 *  deriveRunAvailability/标题选图读同一份 unlocks，立刻可选。返回新启封的舆图 id。 */
function applyMapThresholds(): string[] {
  const granted: string[] = [];
  const grant = (id: string, ok: boolean) => {
    if (ok && !profile.unlocks.includes(id)) { profile.unlocks.push(id); granted.push(id); }
  };
  grant('map:twinFoundry', profile.wins >= 1 || profile.maxWave >= 15 || profile.runs >= 8);
  grant('map:ringworks', profile.hardWins >= 1 || profile.wins >= 2 || profile.maxWave >= 20);
  return granted;
}

/** 功名册枢币奖励：未发放的（含老存档已达成）补发一次，返回本次数额。 */
function claimAchievementCores(ids: string[]): number {
  let paid = 0;
  for (const id of ids) {
    if (!profile.achievementCoresClaimed.includes(id)) {
      profile.achievementCoresClaimed.push(id);
      paid += ACHIEVEMENT_CORE_REWARD;
    }
  }
  if (paid > 0) profile.cores += paid;
  return paid;
}
// 老存档：舆图新门槛 + 功名赏补发（启动即到账，标题余额可见）
{
  const granted = applyMapThresholds();
  const paid = claimAchievementCores(profile.achievements);
  if (granted.length || paid > 0) saveProfile(profile);
}

/** 枢币铺子购买：扣枢币→写 unlocks→遗物自转佩带空槽/舆图自转选中，下一局即用。 */
function buyUnlock(id: string): { ok: boolean; msg: string } {
  const item = metaItem(id);
  if (!item || item.price === null) return { ok: false, msg: t('locked') };
  if (profile.unlocks.includes(id)) return { ok: false, msg: t('shopOwned') };
  if (profile.cores < item.price) {
    return { ok: false, msg: t('shopNeed', { n: item.price - profile.cores }) };
  }
  profile.cores -= item.price;
  profile.unlocks.push(id);
  let msg = t('shopBought');
  if (item.kind === 'relic') {
    const relicId = id.slice('relic:'.length);
    if (!profile.equippedRelic) profile.equippedRelic = relicId;
    else if (profile.relicSlot2Unlocked && !profile.equippedRelic2) profile.equippedRelic2 = relicId;
    msg = t('shopBoughtRelic');
  } else if (item.kind === 'map') {
    selectedMap = id.slice('map:'.length) as RunConfig['mapId'];
    msg = t('shopBoughtMap');
  }
  saveProfile(profile);
  (telemetry.track.bind(telemetry) as (n: string, d?: Record<string, unknown>) => void)('core_shop_buy', { id, price: item.price, coresLeft: profile.cores });
  refreshTexts();
  return { ok: true, msg };
}

function buyRelicSlot2(): { ok: boolean; msg: string } {
  if (profile.relicSlot2Unlocked) return { ok: false, msg: t('shopOwned') };
  if (profile.cores < RELIC_SLOT2_PRICE) {
    return { ok: false, msg: t('shopNeed', { n: RELIC_SLOT2_PRICE - profile.cores }) };
  }
  profile.cores -= RELIC_SLOT2_PRICE;
  profile.relicSlot2Unlocked = true;
  saveProfile(profile);
  (telemetry.track.bind(telemetry) as (n: string, d?: Record<string, unknown>) => void)('core_shop_buy', { id: 'relicSlot2', price: RELIC_SLOT2_PRICE, coresLeft: profile.cores });
  refreshTexts();
  return { ok: true, msg: t('relicSlot2Owned') };
}

function refreshTexts(): void {
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    if (el.id === 'start-btn' && !scene.isLoaded) return;
    el.textContent = t(el.dataset.i18n as I18nKey);
  });
  document.title = t('title');
  const langLabel = getLanguage() === 'en' ? 'Current English · switch to 中文' : '当前中文 · 切到 English'; // k34r16 显示当前+切换目标
  $('settings-lang-btn').textContent = langLabel;
  // 首屏文字预算：题字屏只留游戏名+副标题+主钮+4 图标钮（无副文案）；
  // 最佳/枢币/收集进度进图鉴，局式/舆图/铭纹进局式牌面，枢币铺子是图鉴页签。
  {
    const collected = collectionCount(profile.unlocks, profile.achievements);
    const affordable = META_CATALOG.some((m) => m.price !== null
      && !profile.unlocks.includes(m.id) && profile.cores >= m.price)
      || (!profile.relicSlot2Unlocked && profile.cores >= RELIC_SLOT2_PRICE);
    const codexBtn = $('codex-btn');
    codexBtn.setAttribute('aria-label',
      `${v('codex')} ${t('collection', { a: collected, b: META_CATALOG.length })} · ${profile.cores}${getLanguage() === 'zh' ? '枢币' : ' coins'}`);
    codexBtn.title = codexBtn.getAttribute('aria-label') ?? '';
    codexBtn.querySelector('.dot')?.classList.toggle('on', affordable);
    for (const [id, label] of [['mode-btn', t('modeSelect')],
      ['howto-btn', t('howToPlay')], ['settings-btn', t('settings')]] as const) {
      $(id).setAttribute('aria-label', label);
      $(id).title = label;
    }
    $('mode-title').textContent = t('modeSelect');
    const zhLbl = getLanguage() === 'zh';
    $('mode-label').textContent = zhLbl ? '局式' : 'Mode';
    $('codex-label').textContent = zhLbl ? '图鉴' : 'Codex';
    $('howto-label').textContent = zhLbl ? '须知' : 'How to';
    $('settings-label').textContent = zhLbl ? '调理' : 'Settings';
  }
  { // r7 须知：按条目切分（条内手动断行保留、词组不拆），每行配语义图标，前4条直显、其余折叠
    const raw = v('howtoBody');
    const hero = raw.split('\n')[0] ?? '';
    const body = raw.split('•').slice(1).map((x) => x.trim()).filter(Boolean);
    // 语义图标（SVG，不重复灯笼）：建塔锤/利钱币/捷径门/疾驰火+共鸣铃/绝学卷/淬火层齿轮/押注骰/升格晶/计时钟
    const icons = ['hammer', 'coin', 'gate', 'flamebell', 'scroll', 'gears', 'dice', 'crystal', 'clock'];
    const row = (line: string, i: number) =>
      `<div class="howto-row"><span class="howto-ic howto-ic-${icons[i] ?? 'scroll'}" aria-hidden="true"></span>`
      + `<span>${keepPhrasesHtml(line)}</span></div>`;
    const zhH = getLanguage() === 'zh';
    $('howto-body').innerHTML =
      `<div class="howto-hero"><span class="howto-ic" style="background-image:url(assets/core-heart.png)"></span><span>${hero}</span></div>`
      + body.slice(0, 2).map(row).join('') // r16 须知只直显2条，不再一面墙
      + `<details class="howto-more"><summary><span class="howto-more-label">${zhH ? '进阶须知 · 点开看' : 'Advanced · tap to open'}</span><span class="howto-arrow" aria-hidden="true">▾</span></summary>`
      + body.slice(2).map((l, i) => row(l, i + 2)).join('') + '</details>';
    const det = $('howto-body').querySelector('.howto-more') as HTMLDetailsElement | null;
    det?.addEventListener('toggle', () => {
      const label = det.querySelector('.howto-more-label');
      if (label) label.textContent = det.open
        ? (zhH ? '进阶须知 · 点收起' : 'Advanced · tap to close')
        : (zhH ? '进阶须知 · 点开看' : 'Advanced · tap to open');
    });
  }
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
  // k34r17重写 静音改喇叭表意：有声/静音两态+aria
  $('mute-btn').innerHTML = `<span class="gf-ic ${audio.muted ? 'gf-ic-mute' : 'gf-ic-speaker'}" aria-hidden="true"></span>`;
  $('mute-btn').classList.toggle('muted', audio.muted);
  $('mute-btn').setAttribute('aria-label', getLanguage() === 'zh'
    ? (audio.muted ? '已静音，点开声音' : '有声，点静音')
    : (audio.muted ? 'Muted, tap for sound' : 'Sound on, tap to mute'));
  $('pause-btn').innerHTML = '<span class="gf-ic gf-ic-pause" aria-hidden="true"></span>'; // k34r16 暂停换木牌
  $('pause-btn').setAttribute('aria-label', getLanguage() === 'zh' ? '暂歇' : 'Pause');
  $('speed-btn').setAttribute('aria-label', getLanguage() === 'zh' ? '疾缓' : 'Speed');
  $('settings-sound-btn').textContent = audio.muted ? t('off') : t('on');
}

onLanguageChange((lang) => {
  profile.language = lang;
  saveProfile(profile);
  refreshTexts();
});
window.addEventListener('pointerdown', () => audio.unlock());

// ---------- 局式/舆图选择 ----------
function renderModeRow(): void {
  const wrap = $('mode-row');
  wrap.innerHTML = '';
  const section = (zh: string, en: string) => { const h=document.createElement('div'); h.className='mode-section'; h.textContent=getLanguage()==='zh'?zh:en; wrap.appendChild(h); };
  section('局式','Mode');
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
    b.className = `mode-btn${selectedMode === m.id ? ' sel' : ''}${locked ? ' locked' : ''}`;
    const mItem = m.unlockId ? metaItem(m.unlockId) : undefined;
    b.innerHTML = `<span class="mode-main">${locked ? '<span class="gf-ic gf-ic-lock"></span>' : selectedMode===m.id ? '<span class="mode-check">选</span>' : ''}${m.label}</span>`
      + (locked && mItem?.price ? `<span class="mode-sub">${mItem.price}${getLanguage() === 'zh' ? '枢币' : ' coins'}</span>` : '');
    if (locked) b.setAttribute('aria-disabled', 'true'); // r7 锁定可点：抖动+启封条件
    b.addEventListener('click', () => {
      audio.playSfx('ui');
      if (locked) {
        b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake');
        toast(mItem ? `${m.label}：${L(mItem.how).replace(/\n/g, '，')}` : v('modeLocked'));
        return;
      }
      selectedMode = m.id;
      renderModeRow();
    });
    wrap.appendChild(b);
  }
  section('舆图','Map');
  const maps: { id: RunConfig['mapId']; label: string; unlockId: string | null }[] = [
    { id: 'sCurve', label: getLanguage() === 'zh' ? '曲水工坊' : 'S-Curve', unlockId: null },
    { id: 'twinFoundry', label: getLanguage() === 'zh' ? '双熔炉' : 'Twin Foundry', unlockId: 'map:twinFoundry' },
    { id: 'ringworks', label: getLanguage() === 'zh' ? '环形工坊' : 'Ringworks', unlockId: 'map:ringworks' },
  ];
  for (const m of maps) {
    const locked = m.unlockId !== null && !profile.unlocks.includes(m.unlockId);
    if (locked && selectedMap === m.id) selectedMap = 'sCurve';
    const b = document.createElement('button');
    b.className = `mode-btn${selectedMap === m.id ? ' sel' : ''}${locked ? ' locked' : ''}`;
    // 锁定舆图也展示：启封条件 + 铺子提前价（价格独立一行），点击直达铺子；锁定态统一灰
    const item = m.unlockId ? metaItem(m.unlockId) : undefined;
    b.innerHTML = `<span class="mode-main">${locked
        ? '<span class="gf-ic gf-ic-lock"></span>' : selectedMap===m.id ? '<span class="mode-check">选</span>' : '<span class="gf-ic gf-ic-map"></span>'}${m.label}</span>`
      + (locked ? `<span class="mode-sub">${item?.price ?? ''}${getLanguage() === 'zh' ? '枢币' : ' coins'}</span>` : '');
    b.title = locked && item ? L(item.how) : m.label;
    b.addEventListener('click', () => {
      audio.playSfx('ui');
      if (locked) {
        b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake');
        if (item) toast(t('mapLockedHow', { name: m.label, how: L(item.how).replace(/\n/g, '，') }));
        $('mode-overlay').classList.remove('on');
        hud.openCodex('shop');
        return;
      }
      selectedMap = m.id; renderModeRow();
    });
    wrap.appendChild(b);
  }
  section('铭纹','Affixes');
  // 挑战铭纹开关：启封后可多选叠加（移速/精锐换赏金），未启封锁定展示
  const affixes = [
    { id: 'affixSwift', label: getLanguage() === 'zh' ? '疾风锈甲潮' : 'Swift Rust',
      sub: '+30% ' + (getLanguage() === 'zh' ? '赏金' : 'bounty') },
    { id: 'affixElite', label: getLanguage() === 'zh' ? '精锐锈甲潮' : 'Elite Rust',
      sub: '+35% ' + (getLanguage() === 'zh' ? '赏金' : 'bounty') },
  ];
  for (const a of affixes) {
    const locked = !profile.unlocks.includes(`affix:${a.id}`);
    if (locked) selectedAffixes.delete(a.id);
    const b = document.createElement('button');
    b.className = `mode-btn affix-btn${selectedAffixes.has(a.id) ? ' sel' : ''}${locked ? ' locked' : ''}`;
    b.dataset.affix = a.id;
    b.innerHTML = `<span class="mode-main">${locked ? '<span class="gf-ic gf-ic-lock"></span>' : selectedAffixes.has(a.id) ? '<span class="mode-check">选</span>' : ''}${a.label}</span>`
      + `<span class="mode-sub">${a.sub}</span>`;
    if (locked) b.setAttribute('aria-disabled', 'true');
    b.addEventListener('click', () => {
      audio.playSfx('ui');
      if (locked) {
        b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake');
        const it = metaItem(`affix:${a.id}`);
        toast(it ? `${a.label}：${L(it.how).replace(/\n/g, '，')}` : v('modeLocked'));
        return;
      }
      if (selectedAffixes.has(a.id)) selectedAffixes.delete(a.id);
      else selectedAffixes.add(a.id);
      renderModeRow();
    });
    wrap.appendChild(b);
  }
}

// ---------- 开局 / 收局 ----------
function dailySeed(): number {
  const d = new Date();
  return (d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate()) >>> 0;
}

function startRun(): void {
  if (!scene.isLoaded) { toast(v('loadingAssets', { n: 0 })); return; } // r9 备战中按钮置灰，不排队误开
  audio.unlock();
  audio.playSfx('wave');
  audio.setMusicIntensity(0.35);
  const avail = deriveRunAvailability(profile.unlocks);
  currentDifficulty = selectedMode === 'daily' ? 'normal' : selectedMode;
  currentSeed = selectedMode === 'daily' ? dailySeed() : (Math.random() * 0xffffffff) >>> 0;
  const relicId = profile.equippedRelic && avail.relics.includes(profile.equippedRelic)
    ? profile.equippedRelic : null;
  const relicId2 = profile.relicSlot2Unlocked && profile.equippedRelic2
    && profile.equippedRelic2 !== relicId && avail.relics.includes(profile.equippedRelic2)
    ? profile.equippedRelic2 : null;
  // 双遗物槽正式入契约：relicId + relicId2 经 adapter 透传 sim，两件同时生效。
  const config = defaultRunConfig({
    unlockedTowers: avail.unlockedTowers,
    relicId,
    relicId2,
    eventPool: avail.eventPool,
    arcStrikeUnlocked: arcUnlocked(),
    difficulty: currentDifficulty,
    mapId: selectedMap,
    challengeAffixes: [...selectedAffixes].filter((id) => profile.unlocks.includes(`affix:${id}`)),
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
    mode: selectedMode, relic: relicId, relic2: relicId2, lang: getLanguage(),
    // 首局保底由 sim 按「普通+仅起始4塔+无雷符」自转判定（适配器不透传新字段）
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


// 35 项启封说明统一走 ui/meta 目录（收局/铺子/图鉴同文案）

function unlockLabel(id: string): string {
  const m = metaItem(id);
  if (m) return L(m.name);
  for (const u of Object.values(RUN_UNLOCKS)) {
    if (u.ids.includes(id)) return L(u.label);
  }
  const ach = ACHIEVEMENTS.find((a) => a.id === id);
  if (ach) return L(ach.name);
  const map: Record<string, { en: string; zh: string }> = {
    'map:twinFoundry': { en: 'Twin Foundry map', zh: '双熔炉舆图' },
    'map:ringworks': { en: 'Ringworks map', zh: '环形工坊舆图' },
    'difficulty:hard': { en: 'Hard difficulty', zh: '困难险级' },
    'difficulty:endless': { en: 'Endless mode', zh: '无尽局式' },
    'difficulty:overdrive': { en: 'Overdrive difficulty', zh: '险境险级' },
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
  const battleCores = wave * 3 + Math.floor(stats.kills / 5) + (won ? 50 : 0);
  const leftoverGold = Math.floor(state.gold);
  const goldCores = leftoverCores(leftoverGold); // 剩余金币 10:1 折枢币，上限 30
  coresEarnedThisRun = battleCores + goldCores;
  profile.cores += coresEarnedThisRun;
  const outcome = evaluateUnlocks(
    {
      runsCompleted: profile.runs, wins: profile.wins, hardWins: profile.hardWins,
      maxWaveReached: profile.maxWave, unlocks: profile.unlocks, achievements: profile.achievements,
    },
    { won, wave, difficulty: currentDifficulty, stats: stats as never },
  );
  // 舆图降门槛在本局收局一并判定（打到 15 波等），新舆图进启封展示
  for (const id of applyMapThresholds()) {
    if (!outcome.newUnlocks.includes(id)) outcome.newUnlocks.push(id);
  }
  for (const id of outcome.newUnlocks) {
    if (!profile.unlocks.includes(id)) profile.unlocks.push(id);
    telemetry.track('unlock', { id });
  }
  for (const id of outcome.newAchievements) {
    if (!profile.achievements.includes(id)) profile.achievements.push(id);
    telemetry.track('achievement', { id });
  }
  const achievementCores = claimAchievementCores(outcome.newAchievements);
  coresEarnedThisRun += achievementCores;
  saveProfile(profile);
  telemetry.track('run_end', {
    won, wave, durationSec: Math.round(stats.durationTicks / 30),
    kills: stats.kills, leaks: stats.leaks, difficulty: currentDifficulty,
    evolutions: stats.evolutionsBought ?? 0,
    gateBonus: Math.floor(stats.gateBonusTotal), interest: Math.floor(stats.interestTotal),
  });
  if (!won) telemetry.track('death', { wave });

  const mins = Math.floor(stats.durationTicks / 1800);
  const secs = Math.floor((stats.durationTicks / 30) % 60);
  const leaked = hud.leakedSummary(state);
  // k34r17重写 新启封卡补本物图：塔图/遗物/功名/舆图逐件对应贴图横排
  const unlockImg = (id: string): string => {
    if (id.startsWith('tower:')) {
      const td = TOWERS.find((x) => x.kind === id.slice(6));
      return td ? `<div class="gf-unlock-img" style="background-image:url(assets/${td.asset}.png)"></div>` : '';
    }
    const IMG: Record<string, string> = {
      'relic:relicGold': 'svg:ingot', 'relic:relicInterest': 'svg:coinup', 'relic:relicGate': 'svg:gate',
      'relic:relicCooldown': 'svg:clock', 'relic:relicSell': 'icon-coin', 'relic:relicCore': 'svg:heartshield',
      'relic:relicSpec': 'svg:scroll', 'relic:relicSlow': 'svg:wind', 'relic:relicDesperate': 'svg:flamebell',
      'relic:relicEvolution': 'svg:crystal',
      'achievement:flawless': 'svg:shield', 'achievement:gateGreed': 'svg:gatecoin',
      'achievement:interest': 'svg:abacus', 'achievement:fiveSpecs': 'svg:banner',
      'achievement:bossEarlyKill': 'svg:sword', 'achievement:endless30': 'svg:infinity',
      'achievement:desperateComeback': 'svg:flame', 'achievement:firstEvolution': 'upgrade-halo',
      'achievement:richEnd': 'svg:coinbag', 'achievement:lastStand': 'core-heart',
      'skill:arcStrike': 'svg:talisman', 'map:twinFoundry': 'tower-furnace', 'map:ringworks': 'svg:map',
      'difficulty:hard': 'enemy-tank', 'difficulty:endless': 'enemy-drone', 'difficulty:overdrive': 'boss-rustking',
      'mode:dailySeed': 'svg:sun', 'affix:affixSwift': 'enemy-wheel', 'affix:affixElite': 'enemy-juggernaut',
      'event:blackMarket': 'decor-crates', 'event:doubleShift': 'svg:flame', 'event:kingsGaze': 'boss-rustking',
    };
    const img = IMG[id] ?? 'svg:scroll';
    return img.startsWith('svg:')
      ? `<div class="gf-unlock-img gf-ic gf-ic-${img.slice(4)}"></div>`
      : `<div class="gf-unlock-img" style="background-image:url(assets/${img}.png)"></div>`;
  };
  const newUnlockHtml = outcome.newUnlocks.length
    ? `<div style="background:linear-gradient(180deg,rgba(200,64,42,.22),rgba(90,42,18,.28));border:2px solid var(--brass-hi);border-radius:14px;padding:9px 12px;margin:7px 0;box-shadow:0 0 24px rgba(255,180,80,.35)">`
      + `<div style="font-family:var(--display);font-size:20px;color:var(--brass-hi)">${v('unlockShowcase')}</div>`
      + outcome.newUnlocks.map((id) => {
          const m = metaItem(id);
          const isRelic = id.startsWith('relic:');
          return `<div class="gf-unlock-row">${unlockImg(id)}<div>`
            + `<div style="font-size:17px;font-weight:900">${unlockLabel(id)}</div>`
            + (m ? `<div>${L(m.desc)}</div>` : '') + `</div></div>`
            + (id.startsWith('achievement:') ? `<div style="font-size:13px;opacity:.85">${t('featDone')}</div>`
            : `<button class="ghost-btn" data-use-unlock="${id}" style="margin:5px 0 2px;padding:8px 16px;font-size:14px">`
            + `${getLanguage() === 'zh'
              ? (isRelic ? `佩带${unlockLabel(id)}·再来一局` : `用${unlockLabel(id)}再来一局`)
              : (isRelic ? t('equipAndRestart') : t('tryItRestart'))}</button>`);
        }).join('')
      + `</div>`
    : '';
  const nextHtml = ''; // r7 下一件启封只在 hud 追赶卡出现一次，不再重复一行
  $('settlement-title').textContent = won ? v('settlementWin') : v('settlementLose');
  $('settlement-body').innerHTML = `
    <div>${won ? L(WIN_LINE) : v('diedAtWave', { n: wave })}</div>
    <div class="stat-grid">
      <span>${v('statKills')}<b>${stats.kills}</b></span>
      <span>${v('statLeaks')}<b>${stats.leaks}</b></span>
      <span>${v('statGold')}<b>${Math.floor(stats.goldEarned)}</b></span>
      <span>${v('statGate')}<b>${Math.floor(stats.gateBonusTotal)}</b></span>
      <span>${v('statInterest')}<b>${Math.floor(stats.interestTotal)}</b></span>
      <span>${v('statEvolutions')}<b>${stats.evolutionsBought ?? 0}</b></span>
      <span>${v('statTime')}<b>${mins}:${String(secs).padStart(2, '0')}</b></span>
      <span>${getLanguage() === 'zh' ? '到达波次' : 'Wave reached'}<b>${wave}</b></span>
    </div>
    ${leaked ? `<div>${v('leakedWhat')}${getLanguage() === 'zh' ? '：' : ': '}${leaked}</div>` : ''}
    <div class="cores-line">${t('coresBreakdown', {
      a: battleCores, g: leftoverGold, b: goldCores, cap: LEFTOVER_CORE_CAP,
      ach: achievementCores > 0 ? t('coresAchPart', { n: achievementCores }) : '',
      total: coresEarnedThisRun,
    })}</div>
    <div>${t('shopBalance', { n: profile.cores })} · ${t('collection', {
      a: collectionCount(profile.unlocks, profile.achievements), b: META_CATALOG.length,
    })}</div>
    ${newUnlockHtml}${nextHtml}`;
  // 启封即用：遗物佩带（空槽优先）/舆图选中后立刻再来一局
  document.querySelectorAll<HTMLButtonElement>('[data-use-unlock]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.useUnlock!;
      if (id.startsWith('relic:')) {
        const relicId = id.slice('relic:'.length);
        if (!profile.equippedRelic || profile.equippedRelic === relicId) profile.equippedRelic = relicId;
        else if (profile.relicSlot2Unlocked && !profile.equippedRelic2) profile.equippedRelic2 = relicId;
        else profile.equippedRelic = relicId;
        saveProfile(profile);
      } else if (id.startsWith('map:')) {
        selectedMap = id.slice('map:'.length) as RunConfig['mapId'];
      } else if (id.startsWith('difficulty:')) {
        selectedMode = id.slice('difficulty:'.length) as Mode;
      } else if (id === 'mode:dailySeed') {
        selectedMode = 'daily';
      }
      (telemetry.track.bind(telemetry) as (n: string, d?: Record<string, unknown>) => void)('unlock_use_now', { id });
      startRun();
    });
  });
  $('restart-btn').textContent = outcome.newUnlocks.length
    ? (getLanguage() === 'zh' ? '按原样重开一局' : 'Restart as-is')
    : t('restart');
  $('double-btn').style.display = '';
  $('double-btn').textContent = getLanguage() === 'zh'
    ? `看告示或递帖·再得${coresEarnedThisRun}枢币` // k34r16 收局明示条件
    : `Double coins · +${coresEarnedThisRun} more`;
  // 通关庆祝先播，收局牌面晚 1.5 秒（DESIGN 第 9 节）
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
      case 'towerEvolved': {
        const trackE = telemetry.track.bind(telemetry) as (n: string, d?: Record<string, unknown>) => void;
        trackE('sink_evolution', { kind: ev.kind, spec: ev.spec, cost: ev.cost, wave: state.wave });
        break;
      }
      case 'resonanceActivated': {
        const trackR = telemetry.track.bind(telemetry) as (n: string, d?: Record<string, unknown>) => void;
        trackR('resonance_play', { wave: state.wave, deepPressure: ev.deepPressure });
        break;
      }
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

// ---------- 告示/递帖请人发奖（真闭环，成功才发） ----------
async function rewardFlow(kind: 'revive' | 'double' | 'airdrop', shareText: string): Promise<boolean> {
  telemetry.track('ad_offer', { kind });
  // 真门槛（第四轮）：有告示看完才发；无 SDK 走递帖请人弹窗——原生递帖请人完成才发，
  // 复制链接后须等 3 秒再点领取；取消/直接关弹窗一律不发（治剪贴板秒发不收金金）。
  let rewarded = false;
  let via = 'cancelled';
  if (adsAvailable()) {
    rewarded = await showRewardedAd(kind);
    via = 'ad';
  } else {
    rewarded = await shareModal(shareText, kind);
    via = rewarded ? 'shared' : 'cancelled';
  }
  telemetry.track('share_result', { outcome: via, rewarded, kind });
  if (rewarded) telemetry.track('ad_complete', { kind, via });
  else toast(t('shareCancelled'));
  return rewarded;
}

function shareModal(shareText: string, kind: 'revive' | 'double' | 'airdrop' = 'airdrop'): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = $('share-overlay');
    const nowBtn = $('share-now-btn') as HTMLButtonElement;
    const copyBtn = $('share-copy-btn') as HTMLButtonElement;
    const claimBtn = $('share-claim-btn') as HTMLButtonElement;
    const cancelBtn = $('share-cancel-btn') as HTMLButtonElement;
    const zhShare = getLanguage() === 'zh';
    $('share-title').textContent = kind === 'revive'
      ? (zhShare ? '请人援手 · 递帖请人续命' : 'Share to revive')
      : kind === 'double'
        ? (zhShare ? '递帖请人领双枢币' : 'Share to double coins')
        : v('shareTitle');
    $('share-body').textContent = kind === 'revive'
      ? (zhShare
        ? '请人援手：请同守人来援，请援完成后机关枢回8点、场上傀儡荡平、再补100金。取消请援，不续命。'
        : 'Share the game with a friend. On completion the core returns to 8, the field clears, and you gain 100 gold. Cancelling gives no revive.')
      : kind === 'double'
        ? (zhShare
          ? `请人援手：看完一则工坊告示或请同守人来援，完成后本局枢币再得一份（共 ${coresEarnedThisRun} 枢币，等于翻倍）。没看完或取消请援，不发放。`
          : `Share the game with a friend to gain another ${coresEarnedThisRun} forge coins (double). Cancelling gives nothing.`)
        : v('shareBody');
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
  showInvalidCell: (c, r) => scene.flashInvalidCell(c, r),
  setAimMode: (on) => scene.setAimMode(on),
  audio,
  toast,
  completedRuns: () => profile.runs,
  unlockedTowers,
  arcUnlocked,
  onAirdrop: () => {
    void (async () => {
      const ok = await rewardFlow('airdrop', t('shareText', { n: scene.state?.wave ?? 0 }));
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
    bestWave: profile.best?.wave ?? 0,
    equippedRelic: profile.equippedRelic,
    onEquipRelic: (id) => {
      profile.equippedRelic = id;
      if (id && profile.equippedRelic2 === id) profile.equippedRelic2 = null;
      saveProfile(profile);
      audio.playSfx('ui');
    },
    equippedRelic2: profile.equippedRelic2,
    relicSlot2Unlocked: profile.relicSlot2Unlocked,
    onEquipRelic2: (id) => {
      if (!profile.relicSlot2Unlocked) { toast(t('relicSlotLocked', { n: RELIC_SLOT2_PRICE })); return; }
      profile.equippedRelic2 = id;
      if (id && profile.equippedRelic === id) profile.equippedRelic = null;
      saveProfile(profile);
      audio.playSfx('ui');
    },
    achievementCoresClaimed: profile.achievementCoresClaimed,
    onBuyUnlock: buyUnlock,
    onBuyRelicSlot2: buyRelicSlot2,
  }),
});

// ---------- 标题/调理/收局接线 ----------
$('mode-btn').addEventListener('click', () => { audio.playSfx('ui'); renderModeRow(); $('mode-overlay').classList.add('on'); });
$('mode-close-btn').addEventListener('click', () => { audio.playSfx('ui'); $('mode-overlay').classList.remove('on'); });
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
$('codex-btn').addEventListener('click', () => { audio.playSfx('ui'); hud.openCodex('unlocks'); });
$('start-btn').addEventListener('click', startRun);
$('restart-btn').addEventListener('click', () => { telemetry.track('restart_click', {}); startRun(); });
$('pause-restart-btn').addEventListener('click', () => {
  telemetry.track('restart_click', {});
  scene.setPaused(false);
  startRun();
});
$('quit-btn').addEventListener('click', quitToTitle);
$('pause-quit-btn').addEventListener('click', quitToTitle);
$('pause-close-btn').addEventListener('click', () => {
  scene.setPaused(false);
  $('pause-overlay').classList.remove('on');
  audio.playSfx('ui');
});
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
  transparent: true, // r6 加载期透出地图底图，不黑场
  scale: { mode: Phaser.Scale.RESIZE, width: window.innerWidth, height: window.innerHeight },
  scene: [],
});
game.scene.add('game', scene, true, {
  audio,
  hooks: {
    onLoadProgress: (p: number) => {
      const btn = $('start-btn') as HTMLButtonElement;
      btn.disabled = true; // r9 棋盘就绪前置灰，文案备战中+真实进度
      btn.textContent = v('loadingAssets', { n: Math.round(p * 100) });
      document.querySelectorAll<HTMLButtonElement>('#title-overlay .icon-btn')
        .forEach((b) => { b.disabled = true; });
    },
    onLoaded: () => {
      const btn = $('start-btn') as HTMLButtonElement;
      btn.disabled = false;
      btn.textContent = t('start');
      document.querySelectorAll<HTMLButtonElement>('#title-overlay .icon-btn')
        .forEach((b) => { b.disabled = false; });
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
