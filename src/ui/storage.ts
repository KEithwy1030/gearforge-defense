// 存档 schema v1：解锁/成就/最佳/语言/设置/设备ID。
// 带迁移骨架：新版本往 MIGRATIONS 里加一步（v→v+1），loadProfile 逐级跑；
// 读到损坏/未知版本不崩，回退新档但尽量保留可识别字段。
// 模拟层永不碰 localStorage，只有 UI 层读写。
import type { Lang } from '../i18n';

export interface BestRecord {
  wave: number;
  score: number;
  kills: number;
  victory?: boolean;
}

export interface Settings {
  muted: boolean;
  musicVolume: number; // 0..1
  sfxVolume: number; // 0..1
  fxQuality: 'auto' | 'high' | 'low';
}

export interface Profile {
  version: 1;
  unlocks: string[];
  achievements: string[];
  /** 按地图/难度 id 的最佳；键格式等 DESIGN.md 契约 */
  records: Record<string, BestRecord>;
  best: BestRecord | null;
  language: Lang | null; // null = 未手动选过，i18n 按浏览器语言
  settings: Settings;
  runs: number;
  /** 工坊核心（局外货币，结算获得/翻倍） */
  cores: number;
  /** 下一局装备的遗物 id（槽 1） */
  equippedRelic: string | null;
  /** 遗物第二槽（核心商店 400 买断，买前 equippedRelic2 不生效） */
  relicSlot2Unlocked: boolean;
  /** 下一局装备的遗物 id（槽 2，需 relicSlot2Unlocked） */
  equippedRelic2: string | null;
  /** 已发放核心奖励的成就 id（防重复发；老存档成就在启动时补发一次） */
  achievementCoresClaimed: string[];
  wins: number;
  hardWins: number;
  maxWave: number;
  deviceId: string;
  firstDate: string; // YYYY-MM-DD，d1_return 埋点用
}

const PROFILE_KEY = 'gearforge-defense:profile-v1';

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function newDeviceId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `dev-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  }
}

export function freshProfile(): Profile {
  return {
    version: 1,
    unlocks: [],
    achievements: [],
    records: {},
    best: null,
    language: null,
    settings: { muted: false, musicVolume: 0.9, sfxVolume: 1, fxQuality: 'auto' },
    runs: 0,
    cores: 0,
    equippedRelic: null,
    relicSlot2Unlocked: false,
    equippedRelic2: null,
    achievementCoresClaimed: [],
    wins: 0,
    hardWins: 0,
    maxWave: 0,
    deviceId: newDeviceId(),
    firstDate: today(),
  };
}

/** 迁移链：键 = 源版本，值 = 升到下一版。当前只有 v1，留骨架。 */
const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {
  // 1: (raw) => ({ ...raw, version: 2, /* 新增字段默认值 */ }),
};

const CURRENT_VERSION = 1;

function migrate(raw: Record<string, unknown>): Record<string, unknown> | null {
  let cur = raw;
  let v = typeof cur.version === 'number' ? cur.version : 0;
  while (v < CURRENT_VERSION) {
    const step = MIGRATIONS[v];
    if (!step) return null; // 无迁移路径的旧档：放弃，调用方回退新档
    cur = step(cur);
    v = typeof cur.version === 'number' ? cur.version : v + 1;
  }
  return v === CURRENT_VERSION ? cur : null; // 未来版本（降级打开）也不硬读
}

/** 把任意读到的对象收敛成合法 Profile：逐字段校验，坏字段用默认值。 */
function sanitize(raw: Record<string, unknown>): Profile {
  const fresh = freshProfile();
  const strArr = (x: unknown): string[] =>
    Array.isArray(x) ? x.filter((i): i is string => typeof i === 'string') : [];
  const num = (x: unknown, d: number): number =>
    typeof x === 'number' && Number.isFinite(x) ? x : d;
  const best = (x: unknown): BestRecord | null => {
    if (!x || typeof x !== 'object') return null;
    const b = x as Record<string, unknown>;
    return {
      wave: num(b.wave, 0),
      score: num(b.score, 0),
      kills: num(b.kills, 0),
      victory: b.victory === true,
    };
  };
  const s = (raw.settings ?? {}) as Record<string, unknown>;
  const records: Record<string, BestRecord> = {};
  if (raw.records && typeof raw.records === 'object') {
    for (const [k, v] of Object.entries(raw.records as Record<string, unknown>)) {
      const b = best(v);
      if (b) records[k] = b;
    }
  }
  return {
    version: 1,
    unlocks: strArr(raw.unlocks),
    achievements: strArr(raw.achievements),
    records,
    best: best(raw.best),
    language: raw.language === 'en' || raw.language === 'zh' ? raw.language : null,
    settings: {
      muted: s.muted === true,
      musicVolume: Math.min(1, Math.max(0, num(s.musicVolume, fresh.settings.musicVolume))),
      sfxVolume: Math.min(1, Math.max(0, num(s.sfxVolume, fresh.settings.sfxVolume))),
      fxQuality: s.fxQuality === 'high' || s.fxQuality === 'low' ? s.fxQuality : 'auto',
    },
    runs: Math.max(0, Math.floor(num(raw.runs, 0))),
    cores: Math.max(0, Math.floor(num(raw.cores, 0))),
    equippedRelic: typeof raw.equippedRelic === 'string' ? raw.equippedRelic : null,
    relicSlot2Unlocked: raw.relicSlot2Unlocked === true,
    equippedRelic2: typeof raw.equippedRelic2 === 'string' ? raw.equippedRelic2 : null,
    achievementCoresClaimed: strArr(raw.achievementCoresClaimed),
    wins: Math.max(0, Math.floor(num(raw.wins, 0))),
    hardWins: Math.max(0, Math.floor(num(raw.hardWins, 0))),
    maxWave: Math.max(0, Math.floor(num(raw.maxWave, 0))),
    deviceId: typeof raw.deviceId === 'string' && raw.deviceId ? raw.deviceId : fresh.deviceId,
    firstDate: typeof raw.firstDate === 'string' && raw.firstDate ? raw.firstDate : fresh.firstDate,
  };
}

export function loadProfile(): Profile {
  try {
    const rawText = localStorage.getItem(PROFILE_KEY);
    if (!rawText) return freshProfile();
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== 'object') return freshProfile();
    const migrated = migrate(parsed as Record<string, unknown>);
    if (!migrated) return freshProfile();
    return sanitize(migrated);
  } catch {
    return freshProfile();
  }
}

export function saveProfile(profile: Profile): void {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  } catch {
    /* 存储满/不可用时静默，游戏继续 */
  }
}
