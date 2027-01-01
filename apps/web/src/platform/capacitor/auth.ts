import { AuthExpiredError } from '../../core/drive/driveClient';
import { joinKey } from '../keyText';
import type { Auth, AuthState, Credentials } from '../types';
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

type Calls = Pick<BardPlugin, 'getToken' | 'googleKey' | 'giveUpSignIn' | 'isSignedIn' | 'openSignInAgain' | 'setGoogleKey' | 'signIn' | 'signOut'>;

/**
 * The user's own Google key, of the type "Desktop app", as in Bard for Windows. The native part has the key, the sign-in
 * and the tokens; each request to Drive asks it for one, and none is kept here.
 *
 * Signing in and out starts the page anew, as the way through Google's page does on the web. So nothing that was
 * read for one account is used for another, and a start is the only place that takes up the work with Drive.
 */
export class NativeAuth implements Auth {
  readonly inBrowser = {
    openAgain: () => void this.plugin.openSignInAgain().catch(() => {}),
    giveUp: () => void this.plugin.giveUpSignIn().catch(() => {}),
  };
  private current: AuthState = 'signed-out';
  private old = false;
  private readonly listeners = new Set<(s: AuthState) => void>();

  constructor(
    private readonly plugin: Calls,
    private readonly startAnew: () => void,
    /** To where the listener enters their key. */
    private readonly toKey: () => void = () => (location.hash = '#/setup/key'),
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
    const now = await this.now();
    if (now !== 'signed-in') this.set(now);
    else if (this.current !== 'expired') this.set('signed-in');
  }
  /** Without an answer, signed in: a no would send the listener to Setup, and a token is asked for anyway. */
  private async now(): Promise<Exclude<AuthState, 'expired'>> {
    try {
      const { signedIn, key, old } = await inTime(this.plugin.isSignedIn(), STATE_MS);
      this.old = old;
      return signedIn ? 'signed-in' : key ? 'signed-out' : 'no-credentials';
    } catch {
      return 'signed-in';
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
      const now = await this.now();
      this.set(now === 'signed-in' ? 'expired' : now);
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

  /** Resolves once the browser came back with the access. Bard itself goes on meanwhile. */
  async signIn({ add = false }: { add?: boolean } = {}): Promise<void> {
    const { granted, why } = await this.plugin.signIn({ add });
    if (why === 'no_key') this.toKey();
    if (!granted) throw new Error(`sign-in failed: ${why ?? 'access_denied'}`);
    this.startAnew();
  }

  async signOut(): Promise<void> {
    try {
      await inTime(this.plugin.signOut(), SIGN_OUT_MS);
    } catch (e) {
      // `disk`: signed out until Android ends the app, and nobody knows of it after that. The page stays, to say so
      // and to try again. Anything else that fails there is done at the next start, once nobody is signed in.
      const now = await this.now();
      if (codeOf(e) === 'disk' && now !== 'signed-in') this.set(now);
      if (codeOf(e) === 'disk' || now === 'signed-in') throw new SignOutError();
    }
    this.set(await this.now());
    this.startAnew();
  }

  async setCredentials({ clientId, clientSecret }: Credentials): Promise<void> {
    await this.plugin.setGoogleKey({ id: clientId, secret: clientSecret });
    await this.reload();
  }
  isOldWay(): boolean {
    return this.old;
  }
  async keyText(): Promise<string | null> {
    return joinKey(await this.plugin.googleKey());
  }
  async clientIdSuffix(): Promise<string | null> {
    return (await this.plugin.isSignedIn()).key ?? null;
  }

  /** The browser comes back to the native part, never to the page. */
  async completeSignIn(): Promise<void> {}
}
