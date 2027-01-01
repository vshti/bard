import { AuthExpiredError } from '../../core/drive/driveClient';
import type { Auth, AuthState, Credentials } from '../types';
import { joinKey } from '../keyText';
import type { Shell } from './bridge';

type Calls = Pick<Shell, 'account' | 'setKey' | 'googleKey' | 'signIn' | 'openSignInAgain' | 'giveUpSignIn' | 'signOut' | 'token'>;

/**
 * Plan 2.1: the user's own Google key, of the type "Desktop app". The Rust part has the key and the sign-in, in the
 * Windows Credential Manager; the page only gets tokens for Drive.
 *
 * As on Android, signing in and out starts the page anew: nothing read for one account is used for another.
 */
export class DesktopAuth implements Auth {
  readonly inBrowser = {
    openAgain: () => void this.shell.openSignInAgain().catch(() => {}),
    giveUp: () => void this.shell.giveUpSignIn().catch(() => {}),
  };
  private current: AuthState = 'no-credentials';
  private key: string | null = null;
  private adds = false;
  /** The last token given to the page. */
  private had: string | null = null;
  private readonly listeners = new Set<(s: AuthState) => void>();

  constructor(
    private readonly shell: Calls,
    private readonly startAnew: () => void,
  ) {}

  state(): AuthState {
    return this.current;
  }
  subscribe(fn: (s: AuthState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async reload(): Promise<void> {
    const { state, key, adds } = await this.shell.account();
    this.key = key;
    this.adds = adds;
    if (state === this.current) return;
    this.current = state;
    for (const fn of [...this.listeners]) fn(state);
  }

  async setCredentials({ clientId, clientSecret }: Credentials): Promise<void> {
    await this.shell.setKey(clientId, clientSecret);
    await this.reload();
  }

  async mayAdd(): Promise<boolean> {
    return this.adds;
  }

  async signIn({ add = false }: { add?: boolean } = {}): Promise<void> {
    try {
      await this.shell.signIn(add);
    } catch (e) {
      throw new Error(String(e));
    }
    this.startAnew();
  }

  async signOut(): Promise<void> {
    await this.shell.signOut();
    await this.reload();
    this.startAnew();
  }

  async getToken(force = false): Promise<string> {
    try {
      this.had = await this.shell.token(force ? this.had : null);
    } catch (e) {
      // A TypeError is what `fetch` gives without a connection, and is treated like that everywhere.
      if (e !== 'needs-ui') throw new TypeError('Network request failed: no answer from Google');
      await this.reload();
      throw new AuthExpiredError('sign in again');
    }
    if (this.current !== 'signed-in') await this.reload();
    return this.had;
  }

  async keyText(): Promise<string | null> {
    return joinKey(await this.shell.googleKey());
  }

  async clientIdSuffix(): Promise<string | null> {
    return this.key;
  }

  /** The browser comes back to the Rust part, never to the page. */
  async completeSignIn(): Promise<void> {}
}
