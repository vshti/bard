import { AuthExpiredError } from '../../core/drive/driveClient';
import type { Auth, AuthState } from '../types';
import type { BardPlugin } from './bridge';
import { codeOf, inTime } from './nativeLink';

/** Whether anybody is signed in is known on the phone itself. */
const STATE_MS = 5_000;
/** Google may take its time, and one request waits for the other. */
const TOKEN_MS = 60_000;
/** The native part drops the account at once; only Google's own memory of the token can take longer. */
const SIGN_OUT_MS = 10_000;

/** The phone still has the account, or may have it again after a restart. */
export class SignOutError extends Error {
  constructor() {
    super('not signed out');
    this.name = 'SignOutError';
  }
}

type Calls = Pick<BardPlugin, 'getToken' | 'isSignedIn' | 'signIn' | 'signOut'>;

/**
 * Plan 3.1: Google's sign-in as Android has it. There is no key to enter, and no token is kept here: each request
 * to Drive asks for one, which the native part has in memory.
 *
 * Signing in and out starts the page anew, as the way through Google's page does on the web. So nothing that was
 * read for one account is used for another, and a start is the only place that takes up the work with Drive.
 */
export class NativeAuth implements Auth {
  readonly needsCredentials = false;
  private current: AuthState = 'signed-out';
  private readonly listeners = new Set<(s: AuthState) => void>();

  constructor(
    private readonly plugin: Calls,
    private readonly startAnew: () => void,
  ) {}

  state(): AuthState {
    return this.current;
  }
  subscribe(fn: (s: AuthState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private set(next: AuthState): void {
    if (next === this.current) return;
    this.current = next;
    for (const fn of [...this.listeners]) fn(next);
  }

  /** Whether the access still holds shows with the first request to Drive. */
  async reload(): Promise<void> {
    const signedIn = await this.isSignedIn();
    if (!signedIn) this.set('signed-out');
    else if (this.current === 'signed-out') this.set('signed-in');
  }
  /** Without an answer, yes: a no would send the listener to Setup, and a token is asked for anyway. */
  private async isSignedIn(): Promise<boolean> {
    try {
      return (await inTime(this.plugin.isSignedIn(), STATE_MS)).signedIn;
    } catch {
      return true;
    }
  }

  async getToken(force = false): Promise<string> {
    try {
      const { token } = await inTime(this.plugin.getToken({ force }), TOKEN_MS);
      if (this.current === 'expired') this.set('signed-in');
      return token;
    } catch (e) {
      // A TypeError is what `fetch` gives without a connection, and is treated like that everywhere.
      if (codeOf(e) !== 'needs-ui') throw new TypeError('Network request failed: no answer from Google');
      this.set((await this.isSignedIn()) ? 'expired' : 'signed-out');
      throw new AuthExpiredError('sign in again');
    }
  }

  async mayAdd(): Promise<boolean> {
    try {
      return (await inTime(this.plugin.isSignedIn(), STATE_MS)).adds;
    } catch {
      return false;
    }
  }

  /** Resolves once Google's screen is closed, or was not needed. */
  async signIn({ add = false }: { add?: boolean } = {}): Promise<void> {
    let granted: boolean;
    try {
      ({ granted } = await this.plugin.signIn({ add }));
    } catch {
      throw new Error('Network request failed: no answer from Google');
    }
    if (!granted) throw new Error('sign-in failed: access_denied');
    this.startAnew();
  }

  async signOut(): Promise<void> {
    try {
      await inTime(this.plugin.signOut(), SIGN_OUT_MS);
    } catch (e) {
      // `disk`: signed out until Android ends the app, and nobody knows of it after that. The page stays, to say so
      // and to try again. Anything else that fails there is done at the next start, once nobody is signed in.
      if (codeOf(e) === 'disk') this.set('signed-out');
      if (codeOf(e) === 'disk' || (await this.isSignedIn())) throw new SignOutError();
    }
    this.set('signed-out');
    this.startAnew();
  }

  // The key is Bard's own, and there is no way back from a page of Google's.
  async setCredentials(): Promise<void> {}
  async completeSignIn(): Promise<void> {}
  async clientIdSuffix(): Promise<null> {
    return null;
  }
}
