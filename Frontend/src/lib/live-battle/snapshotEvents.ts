import type { BattleEventMap } from '@/hooks/useBattleWebSocket';
import type { LeaderboardEntry } from '@/types/battle';

/** GET /battles/:id/live (Backend/src/services/realtime/serverlessBattle.ts). Times are server ms. */
export interface LiveSnapshot {
  battle_id: string;
  status: string;
  type: string;
  winner_id: string | null;
  server_now: number;
  starts_at: number | null;
  total_questions: number;
  current_question_index: number;
  question: {
    id: string;
    index: number;
    opens_at: number;
    ends_at: number;
    time_limit: number;
  } | null;
  next_check_at: number | null;
  leaderboard: LeaderboardEntry[];
  participants: BattleEventMap['battle:state']['participants'];
  my_answers: BattleEventMap['battle:state']['my_answers'];
}

export type LiveEvent = {
  [E in keyof BattleEventMap]: [E, BattleEventMap[E]];
}[keyof BattleEventMap];

/** Server instant → local clock, given skew = server − local. */
const toLocal = (serverMs: number, skewMs: number) => serverMs - skewMs;

function questionEvent(s: LiveSnapshot, skewMs: number): LiveEvent | null {
  if (!s.question) return null;
  return [
    'battle:question',
    {
      index: s.question.index,
      total_questions: s.total_questions,
      question_id: s.question.id,
      time_limit: s.question.time_limit,
      ends_at: toLocal(s.question.ends_at, skewMs),
    },
  ];
}

function rosterEvents(prev: LiveSnapshot, next: LiveSnapshot): LiveEvent[] {
  const before = new Map(prev.participants.map((p) => [p.user_id, p]));
  const after = new Set(next.participants.map((p) => p.user_id));
  const total = next.participants.length;
  const ready = next.participants.filter((p) => p.status === 'READY').length;
  const events: LiveEvent[] = [];
  for (const p of next.participants) {
    const was = before.get(p.user_id);
    if (!was) {
      events.push([
        'battle:participant_joined',
        {
          user: {
            id: p.user_id,
            username: p.username,
            avatar_url: p.avatar_url,
          },
          total_count: total,
        },
      ]);
    }
    if (p.status === 'READY' && was?.status !== 'READY') {
      events.push([
        'battle:participant_ready',
        { user_id: p.user_id, ready_count: ready, total_count: total },
      ]);
    }
  }
  for (const id of before.keys()) {
    if (!after.has(id))
      events.push([
        'battle:participant_left',
        { user_id: id, total_count: total },
      ]);
  }
  return events;
}

function statusEvent(next: LiveSnapshot, skewMs: number): LiveEvent {
  switch (next.status) {
    case 'IN_PROGRESS':
      return [
        'battle:started',
        { started_at: toLocal(next.starts_at ?? next.server_now, skewMs) },
      ];
    case 'COMPLETED':
      return [
        'battle:completed',
        { winner_id: next.winner_id, leaderboard: next.leaderboard },
      ];
    default:
      return ['battle:status_changed', { status: next.status }];
  }
}

/** The Socket.io events the battle page would have received between two snapshots. */
export function snapshotEvents(
  prev: LiveSnapshot | null,
  next: LiveSnapshot,
  skewMs: number,
): LiveEvent[] {
  const question = questionEvent(next, skewMs);
  if (!prev) {
    const state: LiveEvent = [
      'battle:state',
      {
        status: next.status,
        current_question_index: next.question?.index ?? -1,
        question_ends_at: next.question
          ? toLocal(next.question.ends_at, skewMs)
          : null,
        leaderboard: next.leaderboard,
        participants: next.participants,
        my_answers: next.my_answers,
      },
    ];
    return question ? [question, state] : [state];
  }

  const events = rosterEvents(prev, next);
  if (prev.status !== next.status) events.push(statusEvent(next, skewMs));
  if (question && prev.question?.id !== next.question?.id)
    events.push(question);
  if (
    next.status !== 'COMPLETED' &&
    JSON.stringify(prev.leaderboard) !== JSON.stringify(next.leaderboard)
  ) {
    events.push(['battle:score_update', { leaderboard: next.leaderboard }]);
  }
  return events;
}

/** Per-second events derived locally from the last snapshot; no server tick exists. */
export function tickEvent(
  s: LiveSnapshot | null,
  skewMs: number,
  localNow: number,
): LiveEvent | null {
  if (s?.status !== 'IN_PROGRESS') return null;
  if (s.question) {
    const left = Math.ceil(
      (toLocal(s.question.ends_at, skewMs) - localNow) / 1000,
    );
    return left > 0 ? ['battle:timer_tick', { seconds_remaining: left }] : null;
  }
  if (s.current_question_index === -1 && s.starts_at !== null) {
    const left = Math.ceil((toLocal(s.starts_at, skewMs) - localNow) / 1000);
    return left > 0 ? ['battle:countdown', { seconds_remaining: left }] : null;
  }
  return null;
}
