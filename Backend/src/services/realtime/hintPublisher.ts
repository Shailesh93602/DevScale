import logger from '../../utils/logger.js';
import { REALTIME_BROADCAST_TIMEOUT_MS } from '../../utils/deadlines.js';

// Supabase Realtime broadcast hints for REALTIME_TRANSPORT=supabase. Public channels can be
// forged, so a hint carries no state: clients answer it by re-reading the API.
// See docs/REALTIME_ON_SERVERLESS.md.

export const BATTLE_CHANGED_EVENT = 'battle:changed';
export const MATCH_FOUND_EVENT = 'matchmaking:matched';

export const battleTopic = (battleId: string) => `eduscale:battle:${battleId}`;
/** Keyed by the Supabase auth id, which the browser already has in its session. */
export const userTopic = (supabaseUserId: string) =>
  `eduscale:user:${supabaseUserId}`;

export interface HintMessage {
  topic: string;
  event: string;
  payload: Record<string, unknown>;
}

type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  }
) => Promise<{ ok: boolean; status: number }>;

export interface HintPublisherDeps {
  fetch: FetchLike;
  env: () => { url?: string; key?: string };
  now: () => number;
}

const defaultDeps: HintPublisherDeps = {
  fetch: (url, init) => fetch(url, init),
  env: () => ({
    url: process.env.SUPABASE_URL,
    // Public channels accept the publishable key; a server key is used when set.
    key:
      process.env.SUPABASE_SECRET_KEY ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY,
  }),
  now: () => Date.now(),
};

export class HintPublisher {
  constructor(private readonly d: HintPublisherDeps = defaultDeps) {}

  /** One REST call, no socket. True when accepted; never throws (a lost hint only adds latency). */
  async send(messages: HintMessage[]): Promise<boolean> {
    if (messages.length === 0) return false;
    const { url, key } = this.d.env();
    if (!url || !key) {
      logger.warn('Realtime hint not sent: SUPABASE_URL or key is not set');
      return false;
    }
    try {
      const res = await this.d.fetch(
        `${url.replace(/\/$/, '')}/realtime/v1/api/broadcast`,
        {
          method: 'POST',
          headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messages: messages.map((m) => ({ ...m, private: false })),
          }),
          signal: AbortSignal.timeout(REALTIME_BROADCAST_TIMEOUT_MS),
        }
      );
      if (!res.ok) logger.warn('Realtime hint refused', { status: res.status });
      return res.ok;
    } catch (err) {
      logger.warn('Realtime hint failed', { err });
      return false;
    }
  }

  battleChanged(battleId: string, reason: string): Promise<boolean> {
    return this.send([
      {
        topic: battleTopic(battleId),
        event: BATTLE_CHANGED_EVENT,
        payload: { battle_id: battleId, reason, at: this.d.now() },
      },
    ]);
  }

  matchFound(supabaseUserId: string): Promise<boolean> {
    return this.send([
      {
        topic: userTopic(supabaseUserId),
        event: MATCH_FOUND_EVENT,
        payload: { at: this.d.now() },
      },
    ]);
  }
}

export const hintPublisher = new HintPublisher();
