import {
  snapshotEvents,
  tickEvent,
  type LiveEvent,
  type LiveSnapshot,
} from './snapshotEvents';

// Stands in for the battle Socket.io connection under NEXT_PUBLIC_REALTIME_TRANSPORT=supabase:
// re-reads GET /battles/:id/live on a hint, at the snapshot's next deadline and on a slow poll,
// and replays the differences as the socket events the battle page already handles.

export const POLL_MS = 5_000;
/** While the hint channel is subscribed the poll is only a safety net. */
export const LIVE_POLL_MS = 30_000;
export const TICK_MS = 1_000;
/** Read a deadline this long after it passes, so the server is sure to see it passed. */
export const DEADLINE_SLACK_MS = 300;
/** Events a listener registered after the first snapshot still needs, built from the latest one. */
const STICKY = new Set<string>(['battle:state', 'battle:question']);
const TERMINAL = new Set(['COMPLETED', 'CANCELLED']);

type Handler = (data: unknown) => void;

export interface LiveBattleDeps {
  fetchSnapshot: (battleId: string) => Promise<LiveSnapshot | null>;
  /** Subscribes to the battle's hint topic; returns the unsubscribe. */
  subscribe: (
    battleId: string,
    onHint: () => void,
    onLive: (live: boolean) => void,
  ) => () => void;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
}

export class LiveBattleDriver {
  connected = false;
  private readonly handlers = new Map<string, Set<Handler>>();
  private snapshot: LiveSnapshot | null = null;
  private skewMs = 0;
  private inflight: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private hintsLive = false;
  private lastReadAt = 0;
  private stopped = false;
  private unsubscribe: (() => void) | null = null;
  private poll: unknown = null;
  private tick: unknown = null;
  private deadline: unknown = null;

  constructor(
    private readonly battleId: string,
    private readonly d: LiveBattleDeps,
  ) {}

  start(): this {
    this.unsubscribe = this.d.subscribe(
      this.battleId,
      () => void this.refresh(),
      (live) => {
        this.hintsLive = live;
      },
    );
    this.poll = this.d.setInterval(() => this.onPoll(), POLL_MS);
    this.tick = this.d.setInterval(() => this.onTick(), TICK_MS);
    void this.refresh();
    return this;
  }

  on(event: string, handler: Handler): this {
    const set = this.handlers.get(event) ?? new Set();
    set.add(handler);
    this.handlers.set(event, set);
    // React re-subscribes on every dependency change; a stale replay would roll the page back.
    if (STICKY.has(event) && this.snapshot) {
      const current = snapshotEvents(null, this.snapshot, this.skewMs).find(
        ([name]) => name === event,
      );
      if (current) handler(current[1]);
    }
    return this;
  }

  off(event: string, handler: Handler): this {
    this.handlers.get(event)?.delete(handler);
    return this;
  }

  /** Client → server socket events have no meaning here: every write is a REST call. */
  emit(): this {
    return this;
  }

  disconnect(): this {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.stopTimers();
    if (this.connected) {
      this.connected = false;
      this.fire('disconnect', 'io client disconnect');
    }
    return this;
  }

  /** Coalesces overlapping triggers into at most one extra read. */
  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.inflight) {
      this.again = true;
      return this.inflight;
    }
    this.inflight = this.readLoop().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async readLoop(): Promise<void> {
    do {
      this.again = false;
      const sentAt = this.d.now();
      this.lastReadAt = sentAt;
      const next = await this.d.fetchSnapshot(this.battleId).catch(() => null);
      if (this.stopped) return;
      if (next) this.apply(next, (sentAt + this.d.now()) / 2);
      else this.onReadFailed();
    } while (this.again && !this.stopped);
  }

  private apply(next: LiveSnapshot, localAt: number) {
    this.failures = 0;
    this.skewMs = next.server_now - localAt;
    const events = snapshotEvents(this.snapshot, next, this.skewMs);
    this.snapshot = next;
    if (!this.connected) {
      this.connected = true;
      this.fire('connect', undefined);
    }
    for (const [event, payload] of events)
      this.emitLocal([event, payload] as LiveEvent);
    if (TERMINAL.has(next.status)) {
      this.stopTimers();
      return;
    }
    this.scheduleDeadline(next.next_check_at);
  }

  private onReadFailed() {
    this.failures += 1;
    if (this.connected && this.failures >= 2) {
      this.connected = false;
      this.fire('disconnect', 'transport error');
    }
  }

  private scheduleDeadline(serverAt: number | null) {
    if (this.deadline !== null) this.d.clearTimeout(this.deadline);
    this.deadline = null;
    if (serverAt === null) return;
    const delay =
      Math.max(0, serverAt - this.skewMs - this.d.now()) + DEADLINE_SLACK_MS;
    this.deadline = this.d.setTimeout(() => {
      this.deadline = null;
      void this.refresh();
    }, delay);
  }

  private onPoll() {
    const since = this.d.now() - this.lastReadAt;
    if (!this.hintsLive || since >= LIVE_POLL_MS) void this.refresh();
  }

  private onTick() {
    const event = tickEvent(this.snapshot, this.skewMs, this.d.now());
    if (event) this.emitLocal(event);
  }

  private emitLocal([event, payload]: LiveEvent) {
    this.fire(event, payload);
  }

  private fire(event: string, payload: unknown) {
    for (const h of [...(this.handlers.get(event) ?? [])]) h(payload);
  }

  private stopTimers() {
    if (this.poll !== null) this.d.clearInterval(this.poll);
    if (this.tick !== null) this.d.clearInterval(this.tick);
    if (this.deadline !== null) this.d.clearTimeout(this.deadline);
    this.poll = this.tick = this.deadline = null;
  }
}
