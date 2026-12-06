import { useEffect, useState, useCallback, useRef } from 'react';
import { useToast } from '@/hooks/use-toast';
import { io, Socket } from 'socket.io-client';
import { socketBaseUrl, warmRealtimeHost } from '@/lib/realtime-host';
import { useAuth } from '@/contexts/AuthContext';
import { createClient } from '@/utils/supabase/client';
import { LeaderboardEntry } from '@/types/battle';
import { isSupabaseTransport } from '@/lib/realtime-transport';
import { LiveBattleDriver } from '@/lib/live-battle/liveBattleDriver';
import { browserLiveBattleDeps } from '@/lib/live-battle/browserDeps';

// ── Socket event shapes (matching backend battleSocket.ts) ──────────────────

export interface BattleEventMap {
  // Status lifecycle
  'battle:status_changed': { status: string };
  'battle:countdown': { seconds_remaining: number };
  'battle:started': { started_at: number };
  'battle:completed': {
    winner_id: string | null;
    leaderboard: LeaderboardEntry[];
  };

  // Question flow
  'battle:question': {
    index: number;
    total_questions: number;
    question_id: string;
    time_limit: number;
    ends_at: number;
  };
  'battle:timer_tick': { seconds_remaining: number };

  // Answers
  'battle:answer_result': {
    is_correct: boolean;
    points_earned: number;
    correct_answer: number;
    explanation?: string | null;
  };
  'battle:score_update': { leaderboard: LeaderboardEntry[] };

  // Participants
  'battle:participant_joined': {
    user: { id: string; username: string; avatar_url?: string | null };
    total_count: number;
  };
  'battle:participant_ready': {
    user_id: string;
    ready_count: number;
    total_count: number;
  };
  'battle:participant_left': { user_id: string; total_count: number };

  // Reconnect state snapshot
  'battle:state': {
    status: string;
    current_question_index: number;
    question_ends_at: number | null;
    leaderboard: LeaderboardEntry[];
    participants: Array<{
      user_id: string;
      username: string;
      avatar_url?: string | null;
      status: string;
      score: number;
      rank: number;
    }>;
    /** The receiving player's own answers, so a reload does not re-offer them. */
    my_answers: Array<{
      question_id: string;
      selected_option: number;
      is_correct: boolean;
      points_earned: number;
      correct_answer: number;
      explanation?: string | null;
    }>;
  };

  // Chat
  'chat:message': {
    battle_id: string;
    user_id: string;
    username: string;
    avatar_url?: string;
    message: string;
    timestamp: number;
  };

  // Client → server
  'battle:join': { battle_id: string };
  'battle:leave': { battle_id: string };
}

async function getAuthToken(): Promise<string | null> {
  try {
    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    return session?.access_token ?? null;
  } catch {
    return null;
  }
}

// ── Shared socket singleton per battle ──────────────────────────────────────

/** A Socket.io socket, or the Supabase-transport driver that mimics one. */
interface BattleConnection {
  connected: boolean;
  on(event: string, handler: (data: unknown) => void): unknown;
  off(event: string, handler: (data: unknown) => void): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  disconnect(): unknown;
}

const sockets = new Map<string, BattleConnection>();

function getSocket(battleId: string): BattleConnection {
  if (sockets.has(battleId)) return sockets.get(battleId)!;
  if (isSupabaseTransport()) {
    const live = new LiveBattleDriver(battleId, browserLiveBattleDeps).start();
    sockets.set(battleId, live);
    return live;
  }

  warmRealtimeHost();
  const socket = io(socketBaseUrl(), {
    path: '/socket.io',
    transports: ['websocket'],
    reconnection: true,
    reconnectionAttempts: 10,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    // Read per handshake: a token captured at creation expires (~1 h) and every reconnect is refused.
    auth: (cb) => {
      void getAuthToken().then((token) => cb(token ? { token } : {}));
    },
  });

  socket.on('connect', () => {
    socket.emit('battle:join', { battle_id: battleId });
  });

  sockets.set(battleId, socket);
  return socket;
}

function releaseSocket(battleId: string) {
  clearTimeout(releaseTimers.get(battleId));
  releaseTimers.delete(battleId);
  holders.delete(battleId);
  const socket = sockets.get(battleId);
  if (socket) {
    socket.emit('battle:leave', { battle_id: battleId });
    socket.disconnect();
    sockets.delete(battleId);
  }
}

// Every mounted useBattleSocket holds its battle's socket; the last one out
// closes it. The close waits RELEASE_GRACE_MS so lobby → battle (one page
// unmounts, the next mounts a moment later) keeps the same connection and
// misses no battle:started / battle:question frame.
export const RELEASE_GRACE_MS = 5000;
const holders = new Map<string, number>();
const releaseTimers = new Map<string, ReturnType<typeof setTimeout>>();

function holdSocket(battleId: string) {
  clearTimeout(releaseTimers.get(battleId));
  releaseTimers.delete(battleId);
  holders.set(battleId, (holders.get(battleId) ?? 0) + 1);
}

function unholdSocket(battleId: string) {
  const left = (holders.get(battleId) ?? 0) - 1;
  if (left > 0) {
    holders.set(battleId, left);
    return;
  }
  holders.delete(battleId);
  releaseTimers.set(
    battleId,
    setTimeout(() => {
      if (!holders.has(battleId)) releaseSocket(battleId);
    }, RELEASE_GRACE_MS),
  );
}

// ── Primary hook ─────────────────────────────────────────────────────────────

export function useBattleSocket(battleId: string) {
  const { toast } = useToast();
  const socketRef = useRef<BattleConnection | null>(null);
  // Handlers registered through `on()` before the socket exists. The socket is
  // created only after getAuthToken() resolves, but every consumer registers
  // its listeners in a mount effect — synchronously, before that promise
  // settles. `on()` used to do `socketRef.current?.on(...)`, which was a
  // silent no-op at that moment, so the battle page never received
  // battle:started / battle:question / battle:answer_result / battle:completed
  // at all: the frames reached the browser socket and nobody was listening.
  // (Only `connect` worked, because it is attached inside the .then below —
  // which is why the "Live" indicator lit up while the page sat in the lobby.)
  const pendingRef = useRef<
    { event: string; handler: (data: unknown) => void }[]
  >([]);
  const [isConnected, setIsConnected] = useState(false);

  useEffect(() => {
    if (!battleId) return;
    holdSocket(battleId);
    let cancelled = false;
    let detach = () => {};

    getAuthToken().then(() => {
      if (cancelled) return;
      const socket = getSocket(battleId);
      socketRef.current = socket;

      for (const { event, handler } of pendingRef.current) {
        socket.on(event, handler);
      }
      pendingRef.current = [];

      const onConnect = () => setIsConnected(true);
      const onDisconnect = () => setIsConnected(false);
      const onError = (err: unknown) => {
        if (!(err as Error).message.includes('Authentication')) {
          toast({
            title: 'Connection Error',
            description: 'Failed to connect to battle server.',
            variant: 'destructive',
          });
        }
      };

      socket.on('connect', onConnect);
      socket.on('disconnect', onDisconnect);
      socket.on('connect_error', onError);
      detach = () => {
        socket.off('connect', onConnect);
        socket.off('disconnect', onDisconnect);
        socket.off('connect_error', onError);
      };

      if (socket.connected) setIsConnected(true);
    });

    return () => {
      cancelled = true;
      detach();
      unholdSocket(battleId);
    };
  }, [battleId, toast]);

  const on = useCallback(
    <E extends keyof BattleEventMap>(
      event: E,
      handler: (data: BattleEventMap[E]) => void,
    ): (() => void) => {
      const name = event as string;
      const h = handler as (data: unknown) => void;
      const s = socketRef.current;
      if (s) {
        s.on(name, h);
      } else {
        pendingRef.current.push({ event: name, handler: h });
      }
      return () => {
        socketRef.current?.off(name, h);
        pendingRef.current = pendingRef.current.filter((p) => p.handler !== h);
      };
    },
    [],
  );

  const emit = useCallback(
    <E extends keyof BattleEventMap>(event: E, data: BattleEventMap[E]) => {
      socketRef.current?.emit(event as string, data);
    },
    [],
  );

  const disconnect = useCallback(() => {
    releaseSocket(battleId);
    socketRef.current = null;
    setIsConnected(false);
  }, [battleId]);

  return { isConnected, on, emit, disconnect, socket: socketRef };
}

// ── Convenience hooks ────────────────────────────────────────────────────────

export function useBattleChat(battleId: string) {
  const { user, userId } = useAuth();
  const { isConnected, on, emit } = useBattleSocket(battleId);
  const [messages, setMessages] = useState<BattleEventMap['chat:message'][]>(
    [],
  );

  useEffect(() => {
    return on('chat:message', (msg) => {
      if (msg.battle_id === battleId) {
        setMessages((prev) => [...prev, msg]);
      }
    });
  }, [battleId, on]);

  const sendMessage = useCallback(
    (message: string) => {
      if (!message.trim() || !user || !userId) return;
      emit('chat:message', {
        battle_id: battleId,
        user_id: userId,
        username: user.username || 'Anonymous',
        avatar_url: user.avatar_url || '',
        message: message.trim(),
        timestamp: Date.now(),
      });
    },
    [battleId, emit, user, userId],
  );

  return { messages, sendMessage, isConnected };
}

export function useBattleTimer(battleId: string) {
  const { on } = useBattleSocket(battleId);
  const [secondsRemaining, setSecondsRemaining] = useState<number | null>(null);
  const [endsAt, setEndsAt] = useState<number | null>(null);

  useEffect(() => {
    const offTick = on('battle:timer_tick', (data) =>
      setSecondsRemaining(data.seconds_remaining),
    );
    const offQ = on('battle:question', (data) => {
      setSecondsRemaining(data.time_limit);
      setEndsAt(data.ends_at);
    });
    return () => {
      offTick();
      offQ();
    };
  }, [on]);

  return { secondsRemaining, endsAt };
}

export function useBattleLeaderboard(battleId: string) {
  const { on } = useBattleSocket(battleId);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);

  useEffect(() => {
    return on('battle:score_update', (data) =>
      setLeaderboard(data.leaderboard),
    );
  }, [on]);

  const seedLeaderboard = useCallback((entries: LeaderboardEntry[]) => {
    setLeaderboard((prev) => {
      if (prev.length > 0) return prev; // ws data takes precedence
      return entries;
    });
  }, []);

  return { leaderboard, seedLeaderboard };
}

// ── Legacy / compat exports ──────────────────────────────────────────────────

export const useBattleWebSocket = useBattleSocket;

export function useBattleParticipants(battleId: string) {
  const { on } = useBattleSocket(battleId);
  const [joined, setJoined] = useState<
    { user_id: string; username: string; avatar_url?: string | null }[]
  >([]);

  useEffect(() => {
    const offJoin = on('battle:participant_joined', ({ user: joiner }) => {
      setJoined((prev) =>
        prev.some((u) => u.user_id === joiner.id)
          ? prev
          : [
              ...prev,
              {
                user_id: joiner.id,
                username: joiner.username,
                avatar_url: joiner.avatar_url,
              },
            ],
      );
    });
    const offLeave = on('battle:participant_left', ({ user_id }) => {
      setJoined((prev) => prev.filter((u) => u.user_id !== user_id));
    });
    return () => {
      offJoin();
      offLeave();
    };
  }, [on]);

  return joined;
}
