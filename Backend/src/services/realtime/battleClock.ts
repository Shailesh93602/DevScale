// Battle timing as a pure function of (start instant, question limits, now): no timer runs
// anywhere, every reader and writer computes the same answer from Postgres rows.

/** Manual start: question 0 opens this long after the start request, as on the socket path. */
export const START_DELAY_MS = 2_000;
/** An answer may land this long after its question closes (network grace). */
export const ANSWER_GRACE_MS = 2_000;
/** A scheduled battle nobody opened within this window after its start stays unstarted. */
export const SCHEDULED_START_WINDOW_MS = 60_000;
/** The lobby of a scheduled battle opens this long before its start. */
export const SCHEDULED_LOBBY_LEAD_MS = 60_000;

export interface ClockQuestion {
  id: string;
  time_limit: number;
}

export interface QuestionWindow {
  index: number;
  id: string;
  opensAt: number;
  closesAt: number;
  timeLimitMs: number;
}

export interface BattleClock {
  windows: QuestionWindow[];
  /** -1 before the first question opens; windows.length once the last one closed. */
  currentIndex: number;
  /** When the last question closes. */
  endsAt: number;
  /** When answers stop being accepted and the battle may be finalized. */
  finalizeAt: number;
}

/** `questions` must be in battle order. */
export function computeClock(
  startAt: number,
  questions: ClockQuestion[],
  now: number
): BattleClock {
  let cursor = startAt;
  const windows = questions.map((q, index) => {
    const timeLimitMs = q.time_limit * 1000;
    const w = {
      index,
      id: q.id,
      opensAt: cursor,
      closesAt: cursor + timeLimitMs,
      timeLimitMs,
    };
    cursor = w.closesAt;
    return w;
  });
  let currentIndex = -1;
  if (now >= startAt) {
    const open = windows.findIndex((w) => now < w.closesAt);
    currentIndex = open === -1 ? windows.length : open;
  }
  return {
    windows,
    currentIndex,
    endsAt: cursor,
    finalizeAt: cursor + ANSWER_GRACE_MS,
  };
}

export type AnswerWindowCheck =
  | { ok: true; window: QuestionWindow; timeTakenMs: number }
  | { ok: false; reason: 'unknown' | 'not_open' | 'closed' };

/** Server-measured answer time; the client's own figure is never used. */
export function checkAnswerWindow(
  clock: BattleClock,
  questionId: string,
  now: number
): AnswerWindowCheck {
  const window = clock.windows.find((w) => w.id === questionId);
  if (!window) return { ok: false, reason: 'unknown' };
  if (now < window.opensAt) return { ok: false, reason: 'not_open' };
  if (now > window.closesAt + ANSWER_GRACE_MS)
    return { ok: false, reason: 'closed' };
  const timeTakenMs = Math.min(now - window.opensAt, window.timeLimitMs);
  return { ok: true, window, timeTakenMs };
}

/** The next instant at which the answer to "what is the state" changes on its own. */
export function nextDeadline(clock: BattleClock, now: number): number | null {
  const instants = [
    ...clock.windows.flatMap((w) => [w.opensAt, w.closesAt]),
    clock.finalizeAt,
  ];
  const next = instants.filter((t) => t > now).sort((a, b) => a - b)[0];
  return next ?? null;
}
