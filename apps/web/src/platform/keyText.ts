import type { Credentials } from './types';

/** One line, so that it can go through a message, a note or the clipboard to another device. */
export const joinKey = (key: { id?: string | null; secret?: string | null } | null): string | null =>
  key?.id && key.secret ? `${key.id} ${key.secret}` : null;

/**
 * Both halves of a Google key in what was pasted: the line from `joinKey`, both lines of Google's page, or the file that
 * Google gives to download. A field for one line takes the line ends out. Null: it isn't both.
 */
export function splitKey(text: string): Credentials | null {
  const clientId = /[\w-]+\.apps\.googleusercontent\.com/.exec(text);
  if (!clientId) return null;
  const inFile = /"client_secret"\s*:\s*"([^"]+)"/.exec(text);
  const after = /^[\s,;]*(?:client secret:?\s*)?([\w-]{16,})\s*$/i.exec(text.slice(clientId.index + clientId[0].length));
  const clientSecret = (inFile ?? after)?.[1];
  return clientSecret ? { clientId: clientId[0], clientSecret } : null;
}
