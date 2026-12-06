import { describe, it, expect, vi } from 'vitest';
import { subscribeMatchHints, type MatchHintClient } from './matchHints';

function fakeClient(userId: string | null) {
  const channels: {
    topic: string;
    opts: unknown;
    fire: () => void;
    status: (s: string) => void;
  }[] = [];
  const removed: unknown[] = [];
  const client = {
    auth: {
      getSession: async () => ({
        data: { session: userId ? { user: { id: userId } } : null },
      }),
    },
    channel(topic: string, opts: unknown) {
      const entry = { topic, opts, fire: () => {}, status: (_s: string) => {} };
      channels.push(entry);
      const ch = {
        on(_t: string, filter: { event: string }, cb: () => void) {
          expect(filter.event).toBe('matchmaking:matched');
          entry.fire = cb;
          return ch;
        },
        subscribe(cb: (s: string) => void) {
          entry.status = cb;
          return ch;
        },
      };
      return ch;
    },
    removeChannel: (ch: unknown) => removed.push(ch),
  };
  return { client: client as unknown as MatchHintClient, channels, removed };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('subscribeMatchHints', () => {
  it("listens on the player's own public topic and reports the channel state", async () => {
    const { client, channels } = fakeClient('sup-1');
    const onHint = vi.fn();
    const onStatus = vi.fn();
    subscribeMatchHints(client, onHint, onStatus);
    await settle();
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({
      topic: 'eduscale:user:sup-1',
      opts: { config: { private: false } },
    });
    channels[0].status('SUBSCRIBED');
    channels[0].status('CHANNEL_ERROR');
    expect(onStatus.mock.calls.map(([s]) => s)).toEqual([
      'connected',
      'reconnecting',
    ]);
    channels[0].fire();
    expect(onHint).toHaveBeenCalledTimes(1);
  });

  it('stop() leaves the channel and silences it; no session means no channel', async () => {
    const t = fakeClient('sup-2');
    const onHint = vi.fn();
    const sub = subscribeMatchHints(t.client, onHint, vi.fn());
    await settle();
    sub.stop();
    expect(t.removed).toHaveLength(1);

    const anon = fakeClient(null);
    subscribeMatchHints(anon.client, vi.fn(), vi.fn());
    await settle();
    expect(anon.channels).toHaveLength(0);
  });
});
