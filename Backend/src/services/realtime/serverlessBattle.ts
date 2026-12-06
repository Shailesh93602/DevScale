import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { createAppError } from '../../utils/errorHandler.js';
import logger from '../../utils/logger.js';
import {
  BATTLE_TX_MAX_WAIT_MS,
  BATTLE_TX_TIMEOUT_MS,
} from '../../utils/deadlines.js';
import {
  battleDetailInclude,
  creatorSelect,
} from '../../repositories/battle/battleShapes.js';
import { resolveBattleId } from '../../repositories/battle/lock.js';
import {
  checkAllParticipantsDone,
  recordAnswer,
  writeFinalLeaderboard,
} from '../../repositories/battle/gameplay.js';
import { buildLeaderboard } from '../../repositories/battle/scoring.js';
import { BattleRatingService } from '../rating/battleRatingService.js';
import { hintPublisher } from './hintPublisher.js';
import {
  BattleClock,
  checkAnswerWindow,
  computeClock,
  nextDeadline,
  SCHEDULED_LOBBY_LEAD_MS,
  SCHEDULED_START_WINDOW_MS,
  START_DELAY_MS,
} from './battleClock.js';

// The battle state machine for REALTIME_TRANSPORT=supabase: Postgres rows are the only state,
// every transition is a conditional UPDATE, and deadlines are checked when someone reads or
// writes. No Redlock, no in-process timer. Design: docs/REALTIME_ON_SERVERLESS.md.

const txOptions = {
  maxWait: BATTLE_TX_MAX_WAIT_MS,
  timeout: BATTLE_TX_TIMEOUT_MS,
};
const ratingService = new BattleRatingService();

type Tx = Prisma.TransactionClient;

async function seatsToPlaying(tx: Tx, battleId: string) {
  await tx.battleParticipant.updateMany({
    where: { battle_id: battleId, status: { in: ['JOINED', 'READY'] } },
    data: { status: 'PLAYING' },
  });
}

async function loadClock(
  client: Tx,
  battleId: string,
  now: number
): Promise<BattleClock | null> {
  const battle = await client.battle.findUnique({
    where: { id: battleId },
    select: { start_time: true },
  });
  if (!battle?.start_time) return null;
  const questions = await client.battleQuestion.findMany({
    where: { battle_id: battleId },
    orderBy: { order: 'asc' },
    select: { id: true, time_limit: true },
  });
  return computeClock(battle.start_time.getTime(), questions, now);
}

// ── Start ────────────────────────────────────────────────────────────────

/** LOBBY → IN_PROGRESS for the creator; the UPDATE is the claim, a failed guard rolls it back. */
export async function startBattleServerless(
  battleIdOrSlug: string,
  userId: string,
  now = Date.now()
) {
  const battleId = await resolveBattleId(battleIdOrSlug);
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.battle.updateMany({
      where: { id: battleId, status: 'LOBBY', user_id: userId },
      data: {
        status: 'IN_PROGRESS',
        start_time: new Date(now + START_DELAY_MS),
      },
    });
    if (claimed.count === 0) {
      const current = await tx.battle.findUnique({
        where: { id: battleId },
        select: { user_id: true, status: true },
      });
      if (!current) throw createAppError('Battle not found', 404);
      if (current.user_id !== userId)
        throw createAppError('Only the creator can start this battle', 403);
      if (current.status === 'IN_PROGRESS')
        throw createAppError('This battle has already been started.', 409);
      throw createAppError('Battle must be in LOBBY state to start', 400);
    }

    const battle = await tx.battle.findUniqueOrThrow({
      where: { id: battleId },
      include: { participants: true, _count: { select: { questions: true } } },
    });
    if (battle.current_participants < 2)
      throw createAppError('Need at least 2 participants to start', 400);
    const ready = battle.participants.filter((p) => p.status === 'READY');
    if (ready.length < battle.current_participants)
      throw createAppError('Not all participants are ready', 400);
    if (battle._count.questions < battle.total_questions) {
      throw createAppError(
        `Battle needs ${battle.total_questions} questions but only has ${battle._count.questions}. Add questions before starting.`,
        400
      );
    }
    await seatsToPlaying(tx, battleId);
    return tx.battle.findUniqueOrThrow({
      where: { id: battleId },
      include: battleDetailInclude,
    });
  }, txOptions);
}

/** Matchmaking auto-start: both seats go straight to PLAYING; question 0 opens after `delayMs`. */
export async function autoStartMatchedServerless(
  battleId: string,
  delayMs: number,
  now = Date.now()
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.battle.updateMany({
      where: {
        id: battleId,
        status: { in: ['WAITING', 'LOBBY'] },
        current_participants: { gte: 2 },
      },
      data: { status: 'IN_PROGRESS', start_time: new Date(now + delayMs) },
    });
    if (claimed.count === 0) return false;
    await seatsToPlaying(tx, battleId);
    return true;
  }, txOptions);
}

// ── Answer ───────────────────────────────────────────────────────────────

/** Timing comes from the server clock; the client's `time_taken_ms` is ignored. */
export async function submitAnswerServerless(
  battleId: string,
  questionId: string,
  userId: string,
  selectedOption: number,
  now = Date.now()
) {
  const result = await prisma.$transaction(async (tx) => {
    // Conditional UPDATE: refuses a finished battle and holds the row lock, so answers to one
    // battle (rank recalculation) and its completion serialize in Postgres, not in Redis.
    const live = await tx.battle.updateMany({
      where: { id: battleId, status: 'IN_PROGRESS' },
      data: { updated_at: new Date() },
    });
    if (live.count === 0)
      throw createAppError('This battle is not in progress', 409);

    const clock = await loadClock(tx, battleId, now);
    if (!clock) throw createAppError('This battle is not in progress', 409);
    const check = checkAnswerWindow(clock, questionId, now);
    if (!check.ok) {
      if (check.reason === 'unknown')
        throw createAppError('Invalid question', 400);
      if (check.reason === 'not_open')
        throw createAppError('This question is not open yet', 409);
      throw createAppError('Answer submitted after the time limit', 400);
    }
    return recordAnswer(tx, {
      battleId,
      questionId,
      userId,
      selectedOption,
      timeTakenMs: check.timeTakenMs,
    });
  }, txOptions);

  const completed = result.participant_done
    ? await finalizeIfDue(battleId, now)
    : false;
  return { ...result, battle_completed: completed };
}

// ── Completion ───────────────────────────────────────────────────────────

/** Exactly one caller wins the IN_PROGRESS → COMPLETED UPDATE; only it writes results and Elo. */
export async function finalizeBattleServerless(
  battleId: string
): Promise<boolean> {
  const won = await prisma.$transaction(async (tx) => {
    const claimed = await tx.battle.updateMany({
      where: { id: battleId, status: 'IN_PROGRESS' },
      data: { status: 'COMPLETED', ended_at: new Date() },
    });
    if (claimed.count === 0) return false;
    const standings = await tx.battleParticipant.findMany({
      where: { battle_id: battleId },
      orderBy: [{ score: 'desc' }, { avg_time_per_answer_ms: 'asc' }],
      select: { user_id: true, score: true, correct_count: true },
    });
    await tx.battle.update({
      where: { id: battleId },
      data: { winner_id: standings[0]?.user_id ?? null },
    });
    await writeFinalLeaderboard(battleId, standings, tx);
    return true;
  }, txOptions);

  if (won) {
    try {
      await ratingService.applyBattleResult(battleId);
    } catch (err) {
      logger.error(`rating update for battle ${battleId}:`, err);
    }
  }
  return won;
}

/** Finalizes when the last answer window has closed or every active player is done. */
export async function finalizeIfDue(
  battleId: string,
  now = Date.now()
): Promise<boolean> {
  const clock = await loadClock(prisma, battleId, now);
  const due =
    (clock !== null && now >= clock.finalizeAt) ||
    (await checkAllParticipantsDone(battleId));
  return due ? finalizeBattleServerless(battleId) : false;
}

// ── Lazy transitions on read ─────────────────────────────────────────────

/** Applies every transition whose deadline has passed; returns what changed, if anything. */
export async function syncBattle(
  battleId: string,
  now = Date.now()
): Promise<string | null> {
  const battle = await prisma.battle.findUnique({
    where: { id: battleId },
    select: { status: true, type: true, start_time: true },
  });
  if (!battle) throw createAppError('Battle not found', 404);
  let status = battle.status;
  let changed: string | null = null;

  const scheduledAt =
    battle.type === 'SCHEDULED' ? battle.start_time?.getTime() : undefined;
  const inStartWindow =
    scheduledAt !== undefined && now < scheduledAt + SCHEDULED_START_WINDOW_MS;
  if (
    status === 'WAITING' &&
    inStartWindow &&
    now >= scheduledAt - SCHEDULED_LOBBY_LEAD_MS
  ) {
    const opened = await prisma.battle.updateMany({
      where: { id: battleId, status: 'WAITING' },
      data: { status: 'LOBBY' },
    });
    if (opened.count === 1) changed = 'lobby';
    status = 'LOBBY';
  }
  if (status === 'LOBBY' && inStartWindow && now >= scheduledAt) {
    const started = await prisma.$transaction(async (tx) => {
      const claimed = await tx.battle.updateMany({
        where: { id: battleId, status: 'LOBBY' },
        data: { status: 'IN_PROGRESS' },
      });
      if (claimed.count === 1) await seatsToPlaying(tx, battleId);
      return claimed.count === 1;
    }, txOptions);
    if (started) changed = 'started';
    status = 'IN_PROGRESS';
  }
  if (status === 'IN_PROGRESS' && (await finalizeIfDue(battleId, now))) {
    changed = 'completed';
  }
  return changed;
}

// ── Snapshot ─────────────────────────────────────────────────────────────

/** Everything a client needs to render the battle at `now`, including when to look again. */
export async function getLiveBattle(
  battleIdOrSlug: string,
  viewerId: string | undefined,
  now = Date.now()
) {
  const battleId = await resolveBattleId(battleIdOrSlug);
  const changed = await syncBattle(battleId, now);
  if (changed) await hintPublisher.battleChanged(battleId, changed);

  const battle = await prisma.battle.findUniqueOrThrow({
    where: { id: battleId },
    include: {
      participants: { include: { user: { select: creatorSelect } } },
    },
  });
  const clock =
    battle.status === 'IN_PROGRESS'
      ? await loadClock(prisma, battleId, now)
      : null;
  const open = clock?.windows[clock.currentIndex];
  const scheduledAt = battle.start_time?.getTime() ?? null;
  let nextCheckAt: number | null = clock ? nextDeadline(clock, now) : null;
  if (battle.type === 'SCHEDULED' && scheduledAt !== null) {
    if (battle.status === 'WAITING')
      nextCheckAt = scheduledAt - SCHEDULED_LOBBY_LEAD_MS;
    if (battle.status === 'LOBBY') nextCheckAt = scheduledAt;
  }

  const myAnswers = viewerId
    ? await prisma.battleAnswer.findMany({
        where: { battle_id: battleId, user_id: viewerId },
        select: {
          question_id: true,
          selected_option: true,
          is_correct: true,
          points_earned: true,
          question: { select: { correct_answer: true, explanation: true } },
        },
      })
    : [];

  return {
    battle_id: battleId,
    status: battle.status,
    type: battle.type,
    winner_id: battle.winner_id,
    server_now: now,
    starts_at: scheduledAt,
    total_questions: clock?.windows.length ?? battle.total_questions,
    current_question_index: clock?.currentIndex ?? -1,
    question: open
      ? {
          id: open.id,
          index: open.index,
          opens_at: open.opensAt,
          ends_at: open.closesAt,
          time_limit: open.timeLimitMs / 1000,
        }
      : null,
    next_check_at: nextCheckAt,
    leaderboard: await buildLeaderboard(battleId),
    participants: battle.participants.map((p) => ({
      user_id: p.user_id,
      username: p.user.username,
      avatar_url: p.user.avatar_url,
      status: p.status,
      score: p.score,
      rank: p.rank,
    })),
    my_answers: myAnswers.map((a) => ({
      question_id: a.question_id,
      selected_option: a.selected_option,
      is_correct: a.is_correct,
      points_earned: a.points_earned,
      correct_answer: a.question.correct_answer,
      explanation: a.question.explanation,
    })),
  };
}

export type LiveBattle = Awaited<ReturnType<typeof getLiveBattle>>;

/** Tells subscribers to re-read; resolves a slug so the topic is always the UUID. */
export async function announceBattleChange(
  battleIdOrSlug: string,
  reason: string
): Promise<void> {
  const battleId = await resolveBattleId(battleIdOrSlug);
  await hintPublisher.battleChanged(battleId, reason);
}
