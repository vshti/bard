/**
 * Auth token store (plan Task 10 + Addendum A9).
 *
 * IndexedDB database `AUTH_DB_NAME`, store `auth`, one record. DOM-free
 * apart from IndexedDB itself, so the service worker (Task 11) can import
 * it alongside `getValidAccessToken`. `setExpired` posts on
 * the `AUTH_CHANNEL` BroadcastChannel so the page and the SW re-derive their
 * auth state when one of them sees an `invalid_grant` (A9).
 */
import { openDB, type IDBPDatabase } from 'idb';
import type { Credentials, SecretStore } from '../../platform/types';

import { AUTH_CHANNEL, AUTH_DB_NAME } from './storageKeys';
const DB_NAME = AUTH_DB_NAME;
const DB_VERSION = 1;
const STORE = 'auth';
const RECORD = 'state';
const GEMINI = 'gemini-key';

/** Cross-context auth-change channel (A9). */
export { AUTH_CHANNEL };

export interface StoredTokens {
  accessToken: string;
  /** Epoch ms at which the access token expires. */
  expiresAt: number;
  refreshToken: string;
  /** They hold for new files in Drive too. */
  mayAdd?: true;
}

interface AuthRecord {
  credentials?: Credentials;
  tokens?: StoredTokens;
  expired?: boolean;
}

export class TokenStore {
  private dbPromise: Promise<IDBPDatabase> | null = null;

  /** Demo mode passes its own names; the app and the SW use the defaults. */
  constructor(
    private readonly dbName: string = DB_NAME,
    readonly channelName: string = AUTH_CHANNEL,
  ) {}

  private db(): Promise<IDBPDatabase> {
    this.dbPromise ??= openDB(this.dbName, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      },
    });
    return this.dbPromise;
  }

  async getCredentials(): Promise<Credentials | undefined> {
    return (await this.record()).credentials;
  }

  async setCredentials(c: Credentials): Promise<void> {
    const rec = await this.record();
    rec.credentials = c;
    await this.write(rec);
  }

  async getTokens(): Promise<StoredTokens | undefined> {
    return (await this.record()).tokens;
  }

  async setTokens(t: StoredTokens): Promise<void> {
    const rec = await this.record();
    rec.tokens = t;
    await this.write(rec);
  }

  /** The `invalid_grant` flag (A9) — separate from `expiresAt`, which refresh handles. */
  async isExpired(): Promise<boolean> {
    return (await this.record()).expired === true;
  }

  async setExpired(b: boolean): Promise<void> {
    const rec = await this.record();
    rec.expired = b;
    await this.write(rec);
    // A9: other contexts re-read on this message. BroadcastChannel does not
    // deliver to the posting channel itself, but every other channel — the
    // page's auth instance, other tabs, the SW — receives it.
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(this.channelName);
      ch.postMessage({ type: b ? 'expired' : 'recovered' });
      ch.close();
    }
  }

  /** Plan 8: lies beside the sign-in, in a record of its own. */
  geminiKey(): SecretStore {
    return {
      read: async () => {
        const key: unknown = await (await this.db()).get(STORE, GEMINI);
        return typeof key === 'string' && key ? key : null;
      },
      write: async (key) => {
        const db = await this.db();
        if (key === null) await db.delete(STORE, GEMINI);
        else await db.put(STORE, key, GEMINI);
      },
    };
  }

  /** Wipes credentials, tokens and the expired flag. */
  async clear(): Promise<void> {
    const db = await this.db();
    await db.delete(STORE, RECORD);
  }

  private async record(): Promise<AuthRecord> {
    const db = await this.db();
    return ((await db.get(STORE, RECORD)) as AuthRecord | undefined) ?? {};
  }

  private async write(rec: AuthRecord): Promise<void> {
    const db = await this.db();
    await db.put(STORE, rec, RECORD);
  }
}