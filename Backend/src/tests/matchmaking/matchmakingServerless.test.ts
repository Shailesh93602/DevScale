// REALTIME_TRANSPORT=supabase: the default notify and auto-start use hints and the
// serverless engine, never the socket or Redlock-backed auto-ready.
import {
  describe,
  it,
  expect,
  jest,
  beforeEach,
  afterEach,
} from '@jest/globals';

jest.mock('../../services/cacheService', () => ({
  __esModule: true,
  redis: { status: 'end', quit: jest.fn() },
  redlock: { acquire: jest.fn() },
}));

const order: string[] = [];
const findUser = jest.fn(async () => ({ supabase_id: 'sup-waiter' }));
jest.mock('../../lib/prisma', () => ({
  __esModule: true,
  default: {
    user: { findUnique: (...a: unknown[]) => findUser(...(a as [])) },
  },
}));

const emitToUser = jest.fn();
jest.mock('../../services/socket', () => ({
  __esModule: true,
  default: { emitToUser: (...a: unknown[]) => emitToUser(...a) },
}));

const matchFound = jest.fn(async (id: string) => {
  order.push(`hint:${id}`);
  return true;
});
const battleChanged = jest.fn(async () => true);
jest.mock('../../services/realtime/hintPublisher', () => ({
  __esModule: true,
  hintPublisher: {
    matchFound: (id: string) => matchFound(id),
    battleChanged: (...a: unknown[]) => battleChanged(...(a as [])),
  },
}));

const autoStartServerless = jest.fn(async () => true);
const announce = jest.fn(async () => undefined);
jest.mock('../../services/realtime/serverlessBattle', () => ({
  __esModule: true,
  autoStartMatchedServerless: (...a: unknown[]) =>
    autoStartServerless(...(a as [])),
  announceBattleChange: (...a: unknown[]) => announce(...(a as [])),
}));

const autoReady = jest.fn(async () => true);
jest.mock('../../repositories/battleRepository', () => ({
  __esModule: true,
  BattleRepository: jest.fn().mockImplementation(() => ({
    autoReadyMatchedBattle: (...a: unknown[]) => autoReady(...(a as [])),
  })),
}));

import {
  AUTO_START_COUNTDOWN_MS,
  MatchmakingService,
} from '../../services/matchmaking/matchmakingService';

function redis() {
  const z = new Map<string, number>();
  const h = new Map<string, Map<string, string>>();
  const hash = (k: string) => h.get(k) ?? h.set(k, new Map()).get(k)!;
  return {
    zadd: async (_k: string, s: number, m: string) => (z.set(m, s), 1),
    zrem: async (_k: string, ...ms: string[]) =>
      ms.filter((m) => z.delete(m)).length,
    zscore: async (_k: string, m: string) =>
      z.has(m) ? String(z.get(m)) : null,
    zcard: async () => z.size,
    zrangebyscore: async (_k: string, min: number, max: number) =>
      [...z]
        .filter(([, s]) => s >= min && s <= max)
        .flatMap(([m, s]) => [m, String(s)]),
    hset: async (k: string, f: string, v: string) => {
      if (k.includes('matched')) order.push(`replay:${f}`);
      hash(k).set(f, v);
      return 1;
    },
    hget: async (k: string, f: string) => hash(k).get(f) ?? null,
    hdel: async (k: string, ...fs: string[]) =>
      fs.filter((f) => hash(k).delete(f)).length,
  };
}

function build(autoStart: boolean) {
  return new MatchmakingService({
    redis: redis(),
    redlock: { acquire: async () => ({ release: async () => undefined }) },
    createBattle: async () => ({ battleId: 'b1', slug: 'ranked-b1' }),
    getRating: async () => 1200,
    autoStartEnabled: () => autoStart,
    now: () => 1_000_000,
  });
}

beforeEach(() => {
  process.env.REALTIME_TRANSPORT = 'supabase';
  order.length = 0;
  jest.clearAllMocks();
});
afterEach(() => {
  delete process.env.REALTIME_TRANSPORT;
});

describe('serverless matchmaking', () => {
  it('hints the waiter on their Supabase-id topic after the replay is stored', async () => {
    const s = build(false);
    await s.joinQueue('waiter');
    expect((await s.joinQueue('joiner')).matched).toBe(true);
    expect(findUser).toHaveBeenCalledWith({
      where: { id: 'waiter' },
      select: { supabase_id: true },
    });
    expect(order).toEqual(['replay:waiter', 'hint:sup-waiter']);
    expect(emitToUser).not.toHaveBeenCalled();
    expect((await s.getStatus('waiter')).match?.battleId).toBe('b1');
  });

  it('auto-start goes through the serverless claim and announces it', async () => {
    const s = build(true);
    await s.joinQueue('waiter');
    await s.joinQueue('joiner');
    expect(autoStartServerless).toHaveBeenCalledWith(
      'b1',
      AUTO_START_COUNTDOWN_MS
    );
    expect(announce).toHaveBeenCalledWith('b1', 'started');
    expect(autoReady).not.toHaveBeenCalled();
  });

  it('a failed hint never undoes the match', async () => {
    matchFound.mockRejectedValueOnce(new Error('down'));
    const s = build(false);
    await s.joinQueue('waiter');
    expect((await s.joinQueue('joiner')).matched).toBe(true);
  });

  it('with the default transport the socket path is unchanged', async () => {
    delete process.env.REALTIME_TRANSPORT;
    const s = build(false);
    await s.joinQueue('waiter');
    await s.joinQueue('joiner');
    expect(emitToUser).toHaveBeenCalledWith(
      'b1',
      'waiter',
      'matchmaking:matched',
      expect.objectContaining({ battleId: 'b1' })
    );
    expect(matchFound).not.toHaveBeenCalled();
  });
});
