/**
 * Something that lies over a screen and takes a step of the browser's history,
 * so that Back closes it there too. Returns what to call once it is closed.
 */
export function historyStep(name: string, close: () => void): () => void {
  history.pushState({ [name]: true }, '');
  window.addEventListener('popstate', close);
  window.addEventListener('hashchange', close); // to another screen, from outside
  return () => {
    window.removeEventListener('popstate', close);
    window.removeEventListener('hashchange', close);
    // Closed otherwise, its step goes. After Back, or on another screen, this one isn't it any more.
    if (history.state?.[name]) history.back();
  };
}

/**
 * A reload with it open left its step, which Back would only take away. One is left too when another screen is
 * opened from outside; coming back to that is harmless, for it shows the screen it was opened on.
 */
export function dropLeftStep(name: string): void {
  if (history.state?.[name]) history.back();
}
