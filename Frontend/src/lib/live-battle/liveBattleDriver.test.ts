import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  DEADLINE_SLACK_MS,
  LIVE_POLL_MS,
  LiveBattleDriver,
  POLL_MS,
  type LiveBattleDeps,
} from './liveBattleDriver';
import type { LiveSnapshot } from './snapshotEvents';

const SKEW = 2_000;

function snapshot(over: Partial<LiveSnapshot> = {}): LiveSnapshot {
  const serverNow = Date.now() + SKEW;
  return {
    battle_id: 'b1',
    status: 'IN_PROGRESS',
    type: 'QUICK',
    winner_id: null,
    server_now: serverNow,
    starts_at: serverNow - 1_000,
    total_questions: 2,
    current_question_index: 0,
    question: {
      id: 'q0',
      index: 0,
      opens_at: serverNow - 1_000,
      ends_at: serverNow + 9_000,
      time_limit: 10,
    },
    next_check_at: serverNow + 9_000,
    leaderboard: [],
    participants: [],
    my_answers: [],
    ...over,
  };
}

function harness(fetchSnapshot: LiveBattleDeps['fetchSnapshot']) {
  let hint: (() => void) | null = null;
  let live: ((v: boolean) => void) | null = null;
  const unsubscribe = vi.fn();
  const deps: LiveBattleDeps = {
    fetchSnapshot: vi.fn(fetchSnapshot),
    subscribe: (_id, onHint, onLive) => {
      hint = onHint;
      live = onLive;
      return unsubscribe;
    },
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  };
  const driver = new LiveBattleDriver('b1', deps);
  const seen: [string, unknown][] = [];
  const listen = (...events: string[]) =>
    events.forEach((e) => driver.on(e, (d) => seen.push([e, d])));
  return {
    driver,
    deps,
    seen,
    listen,
    hint: () => hint?.(),
    setLive: (v: boolean) => live?.(v),
    unsubscribe,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('LiveBattleDriver', () => {
  it('connects on the first snapshot and replays it as socket events', async () => {
    const h = harness(async () => snapshot());
    h.listen('connect', 'battle:question', 'battle:state');
    h.driver.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.seen.map(([e]) => e)).toEqual([
      'connect',
      'battle:question',
      'battle:state',
    ]);
    expect(h.driver.connected).toBe(true);
  });

  it('re-reads at the next deadline, converted to the local clock', async () => {
    let n = 0;
    const h = harness(async () =>
      n++ === 0
        ? snapshot({ next_check_at: Date.now() + SKEW + 3_000 })
        : snapshot({
            question: {
              id: 'q1',
              index: 1,
              opens_at: 0,
              ends_at: Date.now() + SKEW + 10_000,
              time_limit: 10,
            },
            current_question_index: 1,
          }),
    );
    h.listen('battle:question');
    h.driver.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.deps.fetchSnapshot).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000 + DEADLINE_SLACK_MS - 1);
    expect(h.deps.fetchSnapshot).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.deps.fetchSnapshot).toHaveBeenCalledTimes(2); // the deadline, before any poll
    expect(
      h.seen.map(([, d]) => (d as { question_id: string }).question_id),
    ).toEqual(['q0', 'q1']);
  });

  it('a hint triggers a read; overlapping triggers coalesce into one extra read', async () => {
    let release: (() => void) | null = null;
    const h = harness(
      () =>
        new Promise((resolve) => {
          release = () => resolve(snapshot());
        }),
    );
    h.driver.start();
    h.hint();
    h.hint();
    expect(h.deps.fetchSnapshot).toHaveBeenCalledTimes(1);
    release!();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.deps.fetchSnapshot).toHaveBeenCalledTimes(2);
  });

  it('polls when no hint arrives', async () => {
    const h = harness(async () => snapshot({ next_check_at: null }));
    h.driver.start();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(h.deps.fetchSnapshot).toHaveBeenCalledTimes(4);
  });

  it('slows the safety-net poll while the hint channel is live', async () => {
    const h = harness(async () => snapshot({ next_check_at: null }));
    h.driver.start();
    h.setLive(true);
    await vi.advanceTimersByTimeAsync(LIVE_POLL_MS);
    expect(h.deps.fetchSnapshot).toHaveBeenCalledTimes(2);
    h.setLive(false);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(h.deps.fetchSnapshot).toHaveBeenCalledTimes(3);
  });

  it('ticks the timer locally each second', async () => {
    const h = harness(async () => snapshot());
    h.listen('battle:timer_tick');
    h.driver.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(
      h.seen.map(
        ([, d]) => (d as { seconds_remaining: number }).seconds_remaining,
      ),
    ).toEqual([8, 7, 6]);
  });

  it('a listener added after the first snapshot still gets the state and question', async () => {
    const h = harness(async () => snapshot());
    h.driver.start();
    await vi.advanceTimersByTimeAsync(0);
    h.listen('battle:state', 'battle:question');
    expect(h.seen.map(([e]) => e)).toEqual(['battle:state', 'battle:question']);
  });

  it('a listener added later gets the latest state, not the first snapshot', async () => {
    let next = snapshot({
      status: 'LOBBY',
      question: null,
      next_check_at: null,
    });
    const h = harness(async () => next);
    h.driver.start();
    await vi.advanceTimersByTimeAsync(0);
    next = snapshot();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    h.listen('battle:state', 'battle:question');
    expect(h.seen).toEqual([
      [
        'battle:state',
        expect.objectContaining({
          status: 'IN_PROGRESS',
          current_question_index: 0,
        }),
      ],
      ['battle:question', expect.objectContaining({ question_id: 'q0' })],
    ]);
  });

  it('stops polling once the battle is over', async () => {
    const h = harness(async () =>
      snapshot({ status: 'COMPLETED', question: null, next_check_at: null }),
    );
    h.driver.start();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(h.deps.fetchSnapshot).toHaveBeenCalledTimes(1);
  });

  it('reports a disconnect after two failed reads, and reconnects on the next good one', async () => {
    let fail = false;
    const h = harness(async () =>
      fail ? null : snapshot({ next_check_at: null }),
    );
    h.listen('connect', 'disconnect');
    h.driver.start();
    await vi.advanceTimersByTimeAsync(0);
    fail = true;
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(h.driver.connected).toBe(false);
    fail = false;
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(h.seen.map(([e]) => e)).toEqual([
      'connect',
      'disconnect',
      'connect',
    ]);
  });

  it('disconnect() unsubscribes and stops every timer', async () => {
    const h = harness(async () => snapshot());
    h.driver.start();
    await vi.advanceTimersByTimeAsync(0);
    h.driver.disconnect();
    expect(h.unsubscribe).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(h.deps.fetchSnapshot).toHaveBeenCalledTimes(1);
  });
});
