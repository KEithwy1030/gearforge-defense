// 告示/递帖请人适配层：CrazyGames SDK 留桩 + 无 SDK 时真递帖请人闭环。
// 发奖铁律：只有 navigator.share 成功 resolve、或剪贴板复制成功才发奖；
// 用户取消（AbortError）不发奖、可重试；剪贴板也失败返回 manual，
// 由调用方展示链接让玩家手动复制——手动路径不发奖（无法验证真复制了）。
// 下载战绩图之类动作永不作为发奖条件。
// TODO(接入 CrazyGames): index.html 引入 SDK 脚本并 init 后，
//   window.CrazyGames.SDK.ad.requestAd('rewarded', callbacks) 才可用；
//   当前检测到 SDK 全局则走真实调用，否则 adsAvailable()=false 走递帖请人兜底。

export type AdKind = 'revive' | 'double' | 'airdrop';
export type AdEnv = 'crazygames' | 'poki' | 'none';

interface CrazyGamesGlobal {
  SDK?: {
    ad?: {
      requestAd?: (
        type: string,
        callbacks: {
          adStarted?: () => void;
          adFinished?: () => void;
          adError?: (err: unknown) => void;
        },
      ) => void;
    };
    game?: {
      gameplayStart?: () => void;
      gameplayStop?: () => void;
      happytime?: () => void;
    };
  };
}

interface PokiGlobal {
  rewardedBreak?: () => Promise<boolean>;
}

function globals(): { CrazyGames?: CrazyGamesGlobal; PokiSDK?: PokiGlobal } {
  return window as unknown as { CrazyGames?: CrazyGamesGlobal; PokiSDK?: PokiGlobal };
}

export function adEnvironment(): AdEnv {
  const w = globals();
  if (w.CrazyGames?.SDK?.ad?.requestAd) return 'crazygames';
  if (w.PokiSDK?.rewardedBreak) return 'poki';
  return 'none';
}

export function adsAvailable(): boolean {
  return adEnvironment() !== 'none';
}

/** CrazyGames 生命周期桩：无 SDK 时静默 no-op，接入后自动生效。 */
export function gameplayStart(): void {
  try {
    globals().CrazyGames?.SDK?.game?.gameplayStart?.();
  } catch {
    /* SDK 异常不影响游戏 */
  }
}
export function gameplayStop(): void {
  try {
    globals().CrazyGames?.SDK?.game?.gameplayStop?.();
  } catch {
    /* 同上 */
  }
}

/** 播放激励视频，resolve(true) = 看完发奖。无告示环境 resolve(false)，调用方走递帖请人兜底。 */
export function showRewardedAd(_kind: AdKind): Promise<boolean> {
  const env = adEnvironment();
  const w = globals();
  if (env === 'crazygames') {
    return new Promise((resolve) => {
      let settled = false;
      const done = (v: boolean): void => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      try {
        w.CrazyGames!.SDK!.ad!.requestAd!('rewarded', {
          adFinished: () => done(true),
          adError: () => done(false),
        });
      } catch {
        done(false);
      }
    });
  }
  if (env === 'poki') {
    return w.PokiSDK!.rewardedBreak!().catch(() => false);
  }
  return Promise.resolve(false);
}

export const GAME_URL = 'https://keithwy1030.github.io/gearforge-defense/';

export type ShareOutcome = 'shared' | 'copied' | 'cancelled' | 'manual';

export interface ShareResult {
  outcome: ShareOutcome;
  /** 只有 shared / copied 为 true。cancelled / manual 一律不发奖。 */
  rewarded: boolean;
  /** 实际递帖请人/复制的文案；manual 时调用方拿它展示手动复制框。 */
  text: string;
}

/**
 * 真递帖请人闭环：优先 Web Share，成功 resolve 才算递帖请人；
 * 取消返回 cancelled 不发奖；不支持 Web Share 时复制文案+链接，
 * 复制成功才算；都失败返回 manual 不发奖。
 */
export async function shareForReward(opts: {
  title: string;
  text: string;
  url?: string;
}): Promise<ShareResult> {
  const url = opts.url ?? GAME_URL;
  const text = opts.text.includes(url) ? opts.text : `${opts.text}\n${url}`;
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: opts.title, text, url });
      return { outcome: 'shared', rewarded: true, text };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { outcome: 'cancelled', rewarded: false, text };
      }
      // 其他递帖请人错误（如平台不支持该载荷）落到剪贴板兜底
    }
  }
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return { outcome: 'copied', rewarded: true, text };
    } catch {
      return { outcome: 'manual', rewarded: false, text };
    }
  }
  return { outcome: 'manual', rewarded: false, text };
}

/**
 * 统一发奖入口：有告示看告示，无告示走递帖请人。resolve(true) 才发奖。
 * 调用方负责埋点 ad_offer/ad_complete/share_result。
 */
/** 原生递帖请人：resolve(true)=递帖请人完成，取消/不支持=false（不发奖）。 */
export async function nativeShare(opts: { title: string; text: string; url?: string }): Promise<boolean> {
  if (typeof navigator.share !== 'function') return false;
  const url = opts.url ?? GAME_URL;
  const text = opts.text.includes(url) ? opts.text : `${opts.text}\n${url}`;
  try {
    await navigator.share({ title: opts.title, text, url });
    return true;
  } catch {
    return false;
  }
}

export async function copyShareText(opts: { text: string; url?: string }): Promise<boolean> {
  const url = opts.url ?? GAME_URL;
  const text = opts.text.includes(url) ? opts.text : `${opts.text}\n${url}`;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export async function rewardViaAdOrShare(
  kind: AdKind,
  share: { title: string; text: string; url?: string },
): Promise<{ rewarded: boolean; via: 'ad' | ShareOutcome }> {
  if (adsAvailable()) {
    const ok = await showRewardedAd(kind);
    return { rewarded: ok, via: 'ad' };
  }
  const r = await shareForReward(share);
  return { rewarded: r.rewarded, via: r.outcome };
}
