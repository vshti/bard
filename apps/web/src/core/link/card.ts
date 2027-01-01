/**
 * How the listener's devices find each other: each keeps one small file in Drive's hidden folder, its card. It says that
 * Bard is open there, and holds what two browsers have to tell each other once before they can talk directly
 * (WebRTC's offer and answer). Nobody writes to another device's card, so no two writes ever collide.
 */
export const CARD_PREFIX = 'bardlink-';
export const cardName = (deviceId: string): string => `${CARD_PREFIX}${deviceId}.json`;
export const deviceOf = (name: string): string | null => (name.startsWith(CARD_PREFIX) && name.endsWith('.json') ? name.slice(CARD_PREFIX.length, -'.json'.length) : null);

/** An offer, or the answer to the one with this `id`. */
export interface Note {
  id: string;
  sdp: string;
}

export interface Card {
  v: 1;
  name: string;
  /** Another one with each start of Bard: what an earlier one was told counts no more. */
  run: string;
  /** Bard is no longer open there. */
  gone?: true;
  calls: Record<string, Note>;
  answers: Record<string, Note>;
}

const isDict = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function notesIn(x: unknown): Record<string, Note> {
  const all: Record<string, Note> = Object.create(null) as Record<string, Note>;
  if (isDict(x)) for (const [to, n] of Object.entries(x)) if (isDict(n) && typeof n.id === 'string' && typeof n.sdp === 'string') all[to] = { id: n.id, sdp: n.sdp };
  return all;
}

/** Null for what this Bard doesn't understand. */
export function parseCard(text: string): Card | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isDict(raw) || raw.v !== 1 || typeof raw.name !== 'string' || typeof raw.run !== 'string') return null;
  return { v: 1, name: raw.name, run: raw.run, ...(raw.gone === true ? { gone: true as const } : {}), calls: notesIn(raw.calls), answers: notesIn(raw.answers) };
}
