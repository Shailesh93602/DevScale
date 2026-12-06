import { describe, it, expect, jest, afterEach } from '@jest/globals';
import {
  HintPublisher,
  type HintPublisherDeps,
} from '../../services/realtime/hintPublisher';
import { realtimeTransport } from '../../config/featureFlags';

type Init = Parameters<HintPublisherDeps['fetch']>[1];

function publisher(
  fetchImpl: HintPublisherDeps['fetch'],
  env = { url: 'https://proj.supabase.co/', key: 'sb_publishable_x' }
) {
  return new HintPublisher({ fetch: fetchImpl, env: () => env, now: () => 42 });
}

describe('HintPublisher', () => {
  it('posts one public broadcast that names the battle and carries no state', async () => {
    const calls: { url: string; init: Init }[] = [];
    const p = publisher(async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 202 };
    });
    await expect(p.battleChanged('b-1', 'answer')).resolves.toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      'https://proj.supabase.co/realtime/v1/api/broadcast'
    );
    expect(calls[0].init.headers).toMatchObject({
      apikey: 'sb_publishable_x',
      'Content-Type': 'application/json',
    });
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(calls[0].init.body)).toEqual({
      messages: [
        {
          topic: 'eduscale:battle:b-1',
          event: 'battle:changed',
          payload: { battle_id: 'b-1', reason: 'answer', at: 42 },
          private: false,
        },
      ],
    });
  });

  it('keys match hints by the Supabase auth id', async () => {
    const bodies: string[] = [];
    const p = publisher(async (_u, init) => {
      bodies.push(init.body);
      return { ok: true, status: 202 };
    });
    await p.matchFound('sup-9');
    expect(JSON.parse(bodies[0]).messages[0]).toMatchObject({
      topic: 'eduscale:user:sup-9',
      event: 'matchmaking:matched',
      payload: { at: 42 },
    });
  });

  it('never throws: a refusal, a network error or missing config is just false', async () => {
    await expect(
      publisher(async () => ({ ok: false, status: 401 })).battleChanged(
        'b',
        'x'
      )
    ).resolves.toBe(false);
    await expect(
      publisher(async () => {
        throw new Error('ECONNRESET');
      }).battleChanged('b', 'x')
    ).resolves.toBe(false);
    const fetchSpy = jest.fn(async () => ({ ok: true, status: 202 }));
    await expect(
      publisher(fetchSpy, { url: '', key: '' }).battleChanged('b', 'x')
    ).resolves.toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('REALTIME_TRANSPORT', () => {
  afterEach(() => {
    delete process.env.REALTIME_TRANSPORT;
  });

  it('defaults to socketio; only "supabase" switches', () => {
    expect(realtimeTransport()).toBe('socketio');
    for (const v of ['', 'socket.io', 'yes', 'supa']) {
      process.env.REALTIME_TRANSPORT = v;
      expect(realtimeTransport()).toBe('socketio');
    }
    process.env.REALTIME_TRANSPORT = ' Supabase ';
    expect(realtimeTransport()).toBe('supabase');
  });
});
