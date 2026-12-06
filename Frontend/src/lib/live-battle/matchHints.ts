import { MATCH_FOUND_EVENT, userTopic } from '@/lib/realtime-transport';

type ChannelStatus = 'SUBSCRIBED' | 'TIMED_OUT' | 'CLOSED' | 'CHANNEL_ERROR';

interface HintChannel {
  on(
    type: 'broadcast',
    filter: { event: string },
    callback: () => void,
  ): HintChannel;
  subscribe(callback?: (status: `${ChannelStatus}`) => void): unknown;
}

/** The slice of a Supabase client this needs. */
export interface MatchHintClient {
  auth: {
    getSession(): Promise<{
      data: { session: { user?: { id?: string } } | null };
    }>;
  };
  channel(topic: string, opts: { config: { private: boolean } }): HintChannel;
  removeChannel(channel: HintChannel): unknown;
}

export type HintStatus = 'connecting' | 'connected' | 'reconnecting';

/** A "you were matched" hint on the player's own topic; the caller re-reads /matchmaking/status. */
export function subscribeMatchHints(
  client: MatchHintClient,
  onHint: () => void,
  onStatus: (status: HintStatus) => void,
): { stop: () => void; reconnect: () => void } {
  let channel: HintChannel | null = null;
  let stopped = false;

  const leave = () => {
    if (channel) void client.removeChannel(channel);
    channel = null;
  };
  const join = async () => {
    const { data } = await client.auth.getSession().catch(() => ({
      data: { session: null },
    }));
    const id = data.session?.user?.id;
    if (stopped || !id) return;
    leave();
    channel = client
      .channel(userTopic(id), { config: { private: false } })
      .on('broadcast', { event: MATCH_FOUND_EVENT }, () => onHint());
    const joined = channel;
    channel.subscribe((status) => {
      if (stopped || channel !== joined || status === 'CLOSED') return;
      onStatus(status === 'SUBSCRIBED' ? 'connected' : 'reconnecting');
    });
  };

  void join();
  return {
    stop: () => {
      stopped = true;
      leave();
    },
    reconnect: () => {
      onStatus('reconnecting');
      void join();
    },
  };
}
