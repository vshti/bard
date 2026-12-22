/**
 * Ambient shims for the service worker's TypeScript context only.
 *
 * The SW imports Task 10's `getValidAccessToken`/`TokenStore`, which live in
 * modules that also contain page-only code paths (`WebPkceAuth.signIn`,
 * `completeSignIn`, the visibilitychange hook). Those references never execute
 * in a worker — the SW only calls `getValidAccessToken` — but `tsc` still needs
 * the names to exist under `lib: ["WebWorker"]`, which lacks `document` and
 * `sessionStorage`. Declaration-only: no runtime effect. The real globals are
 * used wherever the code actually runs in a page.
 */
declare const document: {
  visibilityState: string;
  addEventListener(type: string, listener: () => void): void;
};
declare const sessionStorage: {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

// The worker's `location` is typed as `WorkerLocation`, which lacks the page's
// `Location.assign`. `WebPkceAuth`'s default `navigate` calls it, but the SW
// never navigates — the augmentation only satisfies the SW-side tsc pass and
// exists solely inside `src/sw/tsconfig.json`'s program.
interface WorkerLocation {
  assign(url: string): void;
}