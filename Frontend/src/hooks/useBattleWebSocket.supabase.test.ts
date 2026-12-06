import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

// NEXT_PUBLIC_REALTIME_TRANSPORT=supabase: the battle page's socket hook is fed by the
// live-battle driver (REST snapshots + hint channel) and never opens a Socket.io connection.

const h = vi.hoisted(() => ({
  io: vi.fn(),
  hints: [] as (() => void)[],
  reads: 0,
  snapshot: null as unknown,
}));

vi.mock('socket.io-client', () => ({ io: h.io }));
vi.mock('@/utils/supabase/client', () => ({
  createClient: () => ({
    auth: {
      getSession: () =>
        Promise.resolve({ data: { session: { access_token: 't' } } }),
    },
  }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: null, userId: null }),
}));
vi.mock('@/lib/live-battle/browserDeps', () => ({
  browserLiveBattleDeps: {
    fetchSnapshot: async () => {
      h.reads++;
      return h.snapshot;
    },
    subscribe: (_id: string, onHint: () => void) => {
      h.hints.push(onHint);
      return () => {};
    },
    now: () => Date.now(),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (x: unknown) => clearTimeout(x as number),
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (x: unknown) => clearInterval(x as number),
  },
}));

import { useBattleSocket } from './useBattleWebSocket';

const live = (status: string, question: unknown) => ({
  battle_id: 'b',
  status,
  type: 'QUICK',
  winner_id: null,
  server_now: Date.now(),
  starts_at: Date.now(),
  total_questions: 2,
  current_question_index: question ? 0 : -1,
  question,
  next_check_at: null,
  leaderboard: [],
  participants: [],
  my_answers: [],
});

const flush = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_REALTIME_TRANSPORT', 'supabase');
  h.io.mockClear();
  h.hints.length = 0;
  h.reads = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('useBattleSocket over the Supabase transport', () => {
  it('delivers snapshot-derived events and opens no socket', async () => {
    h.snapshot = live('LOBBY', null);
    const { result } = renderHook(() => useBattleSocket('battle-sb-1'));
    const started = vi.fn();
    const question = vi.fn();
    act(() => {
      result.current.on('battle:started', started);
      result.current.on('battle:question', question);
    });
    await flush();
    expect(result.current.isConnected).toBe(true);
    expect(h.io).not.toHaveBeenCalled();

    // The server pushes a hint; the driver re-reads and replays the transition.
    h.snapshot = live('IN_PROGRESS', {
      id: 'q0',
      index: 0,
      opens_at: Date.now(),
      ends_at: Date.now() + 30_000,
      time_limit: 30,
    });
    h.hints.forEach((hint) => hint());
    await flush();
    expect(h.reads).toBe(2);
    expect(started).toHaveBeenCalledTimes(1);
    expect(question).toHaveBeenCalledWith(
      expect.objectContaining({ index: 0, question_id: 'q0', time_limit: 30 }),
    );
  });
});
