// NEXT_PUBLIC_REALTIME_TRANSPORT must match the backend's REALTIME_TRANSPORT.
// supabase: battles over Supabase Realtime hints + the REST API, no socket server.
export type RealtimeTransport = 'socketio' | 'supabase';

export function realtimeTransport(): RealtimeTransport {
  return process.env.NEXT_PUBLIC_REALTIME_TRANSPORT?.trim().toLowerCase() ===
    'supabase'
    ? 'supabase'
    : 'socketio';
}

export const isSupabaseTransport = () => realtimeTransport() === 'supabase';

/** Same topic names as Backend/src/services/realtime/hintPublisher.ts. */
export const battleTopic = (battleId: string) => `eduscale:battle:${battleId}`;
export const userTopic = (supabaseUserId: string) =>
  `eduscale:user:${supabaseUserId}`;
export const BATTLE_CHANGED_EVENT = 'battle:changed';
export const MATCH_FOUND_EVENT = 'matchmaking:matched';
