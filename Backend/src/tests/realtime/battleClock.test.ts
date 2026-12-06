import { describe, it, expect } from '@jest/globals';
import {
  ANSWER_GRACE_MS,
  checkAnswerWindow,
  computeClock,
  nextDeadline,
} from '../../services/realtime/battleClock';

const T0 = 1_000_000;
const questions = [
  { id: 'q0', time_limit: 10 },
  { id: 'q1', time_limit: 20 },
];

describe('computeClock', () => {
  it('lays the windows end to end from the start instant', () => {
    const c = computeClock(T0, questions, T0);
    expect(c.windows.map((w) => [w.opensAt, w.closesAt])).toEqual([
      [T0, T0 + 10_000],
      [T0 + 10_000, T0 + 30_000],
    ]);
    expect(c.endsAt).toBe(T0 + 30_000);
    expect(c.finalizeAt).toBe(T0 + 30_000 + ANSWER_GRACE_MS);
  });

  it.each([
    [T0 - 1, -1],
    [T0, 0],
    [T0 + 9_999, 0],
    [T0 + 10_000, 1],
    [T0 + 29_999, 1],
    [T0 + 30_000, 2],
  ])('at %d the current index is %d', (now, index) => {
    expect(computeClock(T0, questions, now).currentIndex).toBe(index);
  });
});

describe('checkAnswerWindow', () => {
  const clockAt = (now: number) => computeClock(T0, questions, now);

  it('measures time on the server and caps it at the limit', () => {
    expect(
      checkAnswerWindow(clockAt(T0 + 4_000), 'q0', T0 + 4_000)
    ).toMatchObject({
      ok: true,
      timeTakenMs: 4_000,
    });
    const inGrace = T0 + 10_000 + ANSWER_GRACE_MS;
    expect(checkAnswerWindow(clockAt(inGrace), 'q0', inGrace)).toMatchObject({
      ok: true,
      timeTakenMs: 10_000,
    });
  });

  it('refuses a question that is not open yet, closed, or not in the battle', () => {
    expect(checkAnswerWindow(clockAt(T0 + 1), 'q1', T0 + 1)).toEqual({
      ok: false,
      reason: 'not_open',
    });
    const late = T0 + 10_000 + ANSWER_GRACE_MS + 1;
    expect(checkAnswerWindow(clockAt(late), 'q0', late)).toEqual({
      ok: false,
      reason: 'closed',
    });
    expect(checkAnswerWindow(clockAt(T0), 'nope', T0)).toEqual({
      ok: false,
      reason: 'unknown',
    });
  });
});

describe('nextDeadline', () => {
  it('is the next open/close/finalize instant, then nothing', () => {
    expect(nextDeadline(computeClock(T0, questions, T0 - 5), T0 - 5)).toBe(T0);
    expect(nextDeadline(computeClock(T0, questions, T0), T0)).toBe(T0 + 10_000);
    const afterEnd = T0 + 30_000;
    expect(nextDeadline(computeClock(T0, questions, afterEnd), afterEnd)).toBe(
      afterEnd + ANSWER_GRACE_MS
    );
    const done = afterEnd + ANSWER_GRACE_MS;
    expect(nextDeadline(computeClock(T0, questions, done), done)).toBeNull();
  });
});
