import { describe, it, expect } from 'vitest';
import { snapshotEvents, tickEvent, type LiveSnapshot } from './snapshotEvents';

const SKEW = 5_000; // server clock runs 5 s ahead of this browser

function snap(over: Partial<LiveSnapshot> = {}): LiveSnapshot {
  return {
    battle_id: 'b1',
    status: 'IN_PROGRESS',
    type: 'QUICK',
    winner_id: null,
    server_now: 100_000,
    starts_at: 90_000,
    total_questions: 3,
    current_question_index: 0,
    question: {
      id: 'q0',
      index: 0,
      opens_at: 90_000,
      ends_at: 120_000,
      time_limit: 30,
    },
    next_check_at: 120_000,
    leaderboard: [],
    participants: [
      { user_id: 'a', username: 'A', status: 'PLAYING', score: 0, rank: 1 },
      { user_id: 'b', username: 'B', status: 'PLAYING', score: 0, rank: 2 },
    ],
    my_answers: [],
    ...over,
  };
}

describe('snapshotEvents', () => {
  it('first snapshot: the question (on the local clock) then the state replay', () => {
    const events = snapshotEvents(null, snap(), SKEW);
    expect(events.map(([e]) => e)).toEqual(['battle:question', 'battle:state']);
    expect(events[0][1]).toMatchObject({
      index: 0,
      question_id: 'q0',
      ends_at: 115_000,
    });
    expect(events[1][1]).toMatchObject({
      status: 'IN_PROGRESS',
      current_question_index: 0,
      question_ends_at: 115_000,
    });
  });

  it('a question change is announced once', () => {
    const next = snap({
      question: {
        id: 'q1',
        index: 1,
        opens_at: 120_000,
        ends_at: 150_000,
        time_limit: 30,
      },
      current_question_index: 1,
    });
    expect(snapshotEvents(snap(), next, SKEW).map(([e]) => e)).toEqual([
      'battle:question',
    ]);
    expect(snapshotEvents(next, next, SKEW)).toEqual([]);
  });

  it('roster: joins, ready-ups and leaves become the socket events', () => {
    const prev = snap({
      status: 'LOBBY',
      question: null,
      participants: [
        { user_id: 'a', username: 'A', status: 'JOINED', score: 0, rank: 0 },
      ],
    });
    const next = snap({
      status: 'LOBBY',
      question: null,
      participants: [
        { user_id: 'b', username: 'B', status: 'READY', score: 0, rank: 0 },
      ],
    });
    expect(snapshotEvents(prev, next, 0)).toEqual([
      [
        'battle:participant_joined',
        {
          user: { id: 'b', username: 'B', avatar_url: undefined },
          total_count: 1,
        },
      ],
      [
        'battle:participant_ready',
        { user_id: 'b', ready_count: 1, total_count: 1 },
      ],
      ['battle:participant_left', { user_id: 'a', total_count: 1 }],
    ]);
  });

  it('status transitions map to lobby / started / completed / cancelled', () => {
    const waiting = snap({ status: 'WAITING', question: null });
    const lobby = snap({ status: 'LOBBY', question: null });
    expect(snapshotEvents(waiting, lobby, 0)).toEqual([
      ['battle:status_changed', { status: 'LOBBY' }],
    ]);
    const counting = snap({
      question: null,
      current_question_index: -1,
      starts_at: 102_000,
    });
    expect(snapshotEvents(lobby, counting, SKEW)).toEqual([
      ['battle:started', { started_at: 97_000 }],
    ]);
    const lb = [{ user_id: 'a', username: 'A', score: 100, rank: 1 }];
    const done = snap({
      status: 'COMPLETED',
      question: null,
      winner_id: 'a',
      leaderboard: lb as never,
    });
    expect(snapshotEvents(snap(), done, 0)).toEqual([
      ['battle:completed', { winner_id: 'a', leaderboard: lb }],
    ]);
    expect(
      snapshotEvents(lobby, snap({ status: 'CANCELLED', question: null }), 0),
    ).toEqual([['battle:status_changed', { status: 'CANCELLED' }]]);
  });

  it('a leaderboard change is a score update', () => {
    const lb = [{ user_id: 'a', username: 'A', score: 150, rank: 1 }];
    expect(
      snapshotEvents(snap(), snap({ leaderboard: lb as never }), 0),
    ).toEqual([['battle:score_update', { leaderboard: lb }]]);
  });
});

describe('tickEvent', () => {
  it('counts the open question down on the local clock', () => {
    expect(tickEvent(snap(), SKEW, 105_000)).toEqual([
      'battle:timer_tick',
      { seconds_remaining: 10 },
    ]);
    expect(tickEvent(snap(), SKEW, 115_000)).toBeNull();
  });

  it('counts down to the first question, and is silent outside a live battle', () => {
    const counting = snap({
      question: null,
      current_question_index: -1,
      starts_at: 110_000,
    });
    expect(tickEvent(counting, 0, 107_500)).toEqual([
      'battle:countdown',
      { seconds_remaining: 3 },
    ]);
    expect(
      tickEvent(snap({ status: 'LOBBY', question: null }), 0, 0),
    ).toBeNull();
    expect(tickEvent(null, 0, 0)).toBeNull();
  });
});
