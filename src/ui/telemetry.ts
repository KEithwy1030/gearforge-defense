// 埋点：事件逐条 POST 到 lab-logs Supabase site_requests 表（同星尘守卫口径）。
// site='gearforge-defense'，path='/telemetry/'+事件名，
// referer=事件 JSON 截断 500 字符。anon key 为公开 key（RLS 只允许 INSERT），
// 可进前端代码。sendBeacon 不支持自定义头，统一 fetch keepalive；
// 失败留离线队列（localStorage 持久化）指数退避重试，下次打开补发。

export const TELEMETRY_ENDPOINT =
  'https://hrqlyfsvhjvggnwksbbs.supabase.co/rest/v1/site_requests';
const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
  'eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhycWx5ZnN2aGp2Z2dud2tzYmJzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY5MjAxMTUsImV4cCI6MjExMjQ5NjExNX0.' +
  'AEoTOytPuABEEOxeNewt5uNFExSm9HxKrExr49FlKE4';
export const GAME_VERSION = '0.1.0';
export const SITE = 'gearforge-defense';

export type TelemetryEventType =
  | 'test_ping'
  | 'session_start'
  | 'run_start'
  | 'wave_start'
  | 'wave_clear'
  | 'tower_place'
  | 'tower_upgrade'
  | 'tower_sell'
  | 'leak'
  | 'boss_reach'
  | 'boss_kill'
  | 'run_end'
  | 'unlock'
  | 'achievement'
  | 'ad_offer'
  | 'ad_complete'
  | 'share_result'
  | 'd1_return'
  // DESIGN 10.3 埋点清单
  | 'tower_build' | 'spec_choose' | 'gate_open' | 'gate_close' | 'gate_sealed' | 'early_call' | 'event_choose'
  | 'skill_use' | 'death' | 'revive_offer' | 'revive_accept' | 'airdrop_use'
  | 'restart_click';

interface QueuedEvent {
  type: TelemetryEventType;
  ts: number;
  deviceId: string;
  version: string;
  data: Record<string, unknown>;
}

const QUEUE_KEY = 'gearforge-defense:telemetry-queue';
const QUEUE_CAP = 500;
const BATCH_SIZE = 50;
const RETRY_BASE_MS = 8000;
const RETRY_CAP_MS = 5 * 60 * 1000;

export class Telemetry {
  private queue: QueuedEvent[] = [];
  private flushTimer = 0;
  private flushing = false;
  private retryDelay = RETRY_BASE_MS;

  constructor(private deviceId: string) {
    try {
      const raw = localStorage.getItem(QUEUE_KEY);
      if (raw) this.queue = JSON.parse(raw) as QueuedEvent[];
    } catch {
      this.queue = [];
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) void this.flush();
    });
    window.addEventListener('pagehide', () => void this.flush());
    window.addEventListener('online', () => void this.flush());
    void this.flush();
  }

  track(type: TelemetryEventType, data: Record<string, unknown> = {}): void {
    this.queue.push({ type, ts: Date.now(), deviceId: this.deviceId, version: GAME_VERSION, data });
    if (this.queue.length > QUEUE_CAP) this.queue.splice(0, this.queue.length - QUEUE_CAP);
    this.persist();
    if (this.queue.length >= BATCH_SIZE) void this.flush();
    else this.scheduleFlush(RETRY_BASE_MS);
  }

  private scheduleFlush(delay: number): void {
    if (this.flushTimer) return;
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = 0;
      void this.flush();
    }, delay);
  }

  private persist(): void {
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(this.queue));
    } catch {
      /* 存储不可用时保留内存队列 */
    }
  }

  /** 逐条发送（site_requests 一行一事件）；任一条失败停下留队退避重试。 */
  async flush(): Promise<void> {
    if (this.flushing || this.queue.length === 0) return;
    this.flushing = true;
    try {
      let sent = 0;
      while (this.queue.length > 0 && sent < BATCH_SIZE) {
        const ev = this.queue[0];
        const referer = JSON.stringify({
          ts: ev.ts, deviceId: ev.deviceId, version: ev.version, ...ev.data,
        }).slice(0, 500);
        const res = await fetch(TELEMETRY_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
            Prefer: 'return=minimal',
          },
          body: JSON.stringify({
            site: SITE,
            path: `/telemetry/${ev.type}`,
            referer,
            user_agent: navigator.userAgent,
          }),
          keepalive: true,
        });
        if (!res.ok) break;
        this.queue.shift();
        sent++;
      }
      if (sent > 0) {
        this.persist();
        this.retryDelay = RETRY_BASE_MS;
      }
      if (this.queue.length > 0) {
        this.scheduleFlush(this.retryDelay);
        this.retryDelay = Math.min(RETRY_CAP_MS, this.retryDelay * 2);
      }
    } catch {
      /* 离线：队列已持久化，退避重试 / 下次打开补发 */
      this.scheduleFlush(this.retryDelay);
      this.retryDelay = Math.min(RETRY_CAP_MS, this.retryDelay * 2);
    } finally {
      this.flushing = false;
    }
  }

  get pendingCount(): number {
    return this.queue.length;
  }
}

export function detectSource(): string {
  const host = location.hostname;
  if (host.includes('itch')) return 'itch';
  if (host.includes('crazygames')) return 'crazygames';
  if (host.includes('poki')) return 'poki';
  return 'direct';
}

export function detectPlatform(): string {
  return window.innerWidth <= 700 || 'ontouchstart' in window ? 'mobile' : 'desktop';
}
