/** The native part of the Android app, as the screens see it. The only import of Capacitor. */
import { registerPlugin } from '@capacitor/core';

export interface BardPlugin {
  /**
   * `force` replaces a token Drive refused. Rejects with code `needs-ui` (sign
   * in again) or `network` (try later). Keep the token in memory only.
   */
  getToken(options: { force: boolean }): Promise<{ token: string }>;
  /** Shows Google's screen when it is needed; `granted` is false when it was closed or access is missing. */
  signIn(): Promise<{ granted: boolean }>;
  signOut(): Promise<void>;
}

export const Bard = registerPlugin<BardPlugin>('Bard');

export { registerPlugin };
