/**
 * Plan 1.2 Task 13 (owner report): a failed sign-in, phrased for people. The
 * raw text goes behind a details toggle, with anything token- or code-shaped
 * removed — never a token, an authorization code or the client secret.
 */
export interface SignInError {
  message: string;
  detail: string;
  /** Only signing in again helps. */
  expired?: boolean;
}

/** Long opaque runs (codes, tokens, secrets) and `code=…`/`secret=…` values. */
function redact(raw: string): string {
  return raw
    .replace(/\b(code|token|access_token|refresh_token|client_secret|secret)=([^\s&]+)/gi, '$1=…')
    .replace(/[A-Za-z0-9._~/+-]{20,}/g, '…');
}

export function describeSignInError(raw: string): SignInError {
  const text = raw.toLowerCase();
  let message = 'Sign-in failed.';
  if (text.includes('missing_permission')) message = 'Bard needs every permission it asks for. Sign in again, and tick all the boxes on Google\'s page.';
  else if (text.includes('other_project'))
    message = "This key belongs to another Google project or account than the one Bard uses here, so your places wouldn't come along. Nothing has changed. Use the key from your first project, or sign out of Bard in Settings first.";
  else if (text.includes('no_key')) message = 'Bard needs your own Google key first.';
  else if (text.includes('no_browser')) message = 'This device has no browser to sign in with.';
  else if (text.includes('sign-in failed: disk')) message = "Bard couldn't keep the sign-in on this device. Free some space, then try again.";
  else if (text.includes('timed_out')) message = "Sign-in didn't finish. Try again.";
  else if (text.includes('access_denied') || text.includes('given_up')) message = "Sign-in was cancelled. Try again when you're ready.";
  else if (text.includes('state mismatch') || text.includes('not started in this tab'))
    message = "Sign-in didn't finish in this tab. Start again from here.";
  else if (text.includes('redirect_uri_mismatch'))
    message = 'Google rejected the redirect address. Check it matches step 1 exactly.';
  else if (text.includes('invalid_client') || text.includes('unauthorized_client'))
    message = "Google didn't accept this Client ID or secret. Check them in step 1.";
  else if (text.includes('failed to fetch') || text.includes('networkerror') || text.includes('network request failed') || text.includes('load failed'))
    message = "Couldn't reach Google. Check your connection.";
  return { message, detail: redact(raw) };
}

/** Plan 1.2 Task 13 (M8): a Drive error while browsing folders, phrased for people. `otherwise`: when it isn't the connection. */
export function describeFolderError(error: unknown, otherwise = "Couldn't load your folders."): SignInError {
  const raw = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && error.name === 'AuthExpiredError')
    return { message: 'Your Google session expired.', detail: redact(raw), expired: true };
  const text = raw.toLowerCase();
  const message =
    text.includes('failed to fetch') || text.includes('offline') || text.includes('network')
      ? "Couldn't reach Google Drive. Check your connection."
      : otherwise;
  return { message, detail: redact(raw) };
}
