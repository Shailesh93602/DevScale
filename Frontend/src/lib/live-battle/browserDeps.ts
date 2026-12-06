import { createClient } from '@/utils/supabase/client';
import { BATTLE_CHANGED_EVENT, battleTopic } from '@/lib/realtime-transport';
import type { LiveBattleDeps } from './liveBattleDriver';
import type { LiveSnapshot } from './snapshotEvents';

/** The browser wiring: the API for state, a public Supabase broadcast channel for hints. */
export const browserLiveBattleDeps: LiveBattleDeps = {
  fetchSnapshot: async (battleId) => {
    // Loaded on first use: httpClient builds a Supabase client at import time.
    const { httpClient } = await import('@/hooks/axios/httpClient');
    const res = await httpClient.get<{ data: LiveSnapshot }>(
      `/battles/${battleId}/live`,
    );
    return res.data?.data ?? null;
  },
  subscribe: (battleId, onHint, onLive) => {
    const supabase = createClient();
    const channel = supabase
      .channel(battleTopic(battleId), { config: { private: false } })
      .on('broadcast', { event: BATTLE_CHANGED_EVENT }, () => onHint())
      .subscribe((status) => onLive(status === 'SUBSCRIBED'));
    return () => {
      void supabase.removeChannel(channel);
    };
  },
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) =>
    globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (h) =>
    globalThis.clearInterval(h as ReturnType<typeof setInterval>),
};
