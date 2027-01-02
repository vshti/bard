/**
 * Hash routes and the first-run guard (plan Task 15, A15; plan 1.1 Task 2).
 * Pure functions so the rules are unit-testable without a DOM.
 */
import type { AuthState } from '../platform/types';

export type SetupStepName = 'key' | 'signin' | 'folder';

export type Route =
  | { name: 'setup'; step?: SetupStepName; code?: string }
  | { name: 'guide' }
  | { name: 'home' }
  | { name: 'library'; filter?: 'notStarted' }
  | { name: 'finished' }
  | { name: 'upNext' }
  | { name: 'whatNext' }
  | { name: 'inside' }
  | { name: 'series'; seriesId?: string }
  | { name: 'book'; bookId: string; page?: 'reading' }
  | { name: 'statistics' }
  | { name: 'downloads' }
  | { name: 'settings' }
  | { name: 'folders' }
  | { name: 'hidden' }
  | { name: 'checkup' }
  | { name: 'player' }
  | { name: 'screen'; deviceId: string }
  | { name: 'read'; bookId: string };

const SETUP_STEPS: readonly SetupStepName[] = ['key', 'signin', 'folder'];

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#/, '').split('/').filter(Boolean);
  switch (parts[0]) {
    case 'setup': {
      if (parts[1] === 'with') return { name: 'setup', step: 'key', code: parts[2] ?? '' };
      const step = SETUP_STEPS.find((s) => s === parts[1]);
      return step ? { name: 'setup', step } : { name: 'setup' };
    }
    case 'guide':
      return { name: 'guide' };
    case 'library':
      return parts[1] === 'notStarted' ? { name: 'library', filter: 'notStarted' } : { name: 'library' };
    case 'finished':
      return { name: 'finished' };
    case 'up-next':
      return { name: 'upNext' };
    case 'what-next':
      return { name: 'whatNext' };
    case 'inside':
      return { name: 'inside' };
    case 'statistics':
      return { name: 'statistics' };
    case 'downloads':
      return { name: 'downloads' };
    case 'settings':
      return { name: parts[1] === 'folders' || parts[1] === 'hidden' || parts[1] === 'checkup' ? parts[1] : 'settings' };
    case 'player':
      return { name: 'player' };
    case 'screen': {
      const deviceId = decoded(parts[1]);
      return deviceId ? { name: 'screen', deviceId } : { name: 'home' };
    }
    case 'read': {
      const bookId = decoded(parts[1]);
      return bookId ? { name: 'read', bookId } : { name: 'home' };
    }
    case 'book': {
      const bookId = decoded(parts[1]);
      if (!bookId) return { name: 'library' };
      return parts[2] === 'reading' ? { name: 'book', bookId, page: 'reading' } : { name: 'book', bookId };
    }
    case 'series':
      return parts[1] ? { name: 'series', seriesId: parts[1] } : { name: 'series' };
    default:
      return { name: 'home' };
  }
}

export const readerHash = (bookId: string): string => `#/read/${encodeURIComponent(bookId)}`;
/** What another device plays, on this screen. */
export const screenHash = (deviceId: string): string => `#/screen/${encodeURIComponent(deviceId)}`;
/** A book's own page, or what Bard counted of it. */
export const bookHash = (bookId: string, page?: 'reading'): string => `#/book/${encodeURIComponent(bookId)}${page ? `/${page}` : ''}`;

function decoded(part: string | undefined): string {
  try {
    return decodeURIComponent(part ?? '');
  } catch {
    return ''; // typed by hand
  }
}

/**
 * Where the guard sends the user, or null to stay. Setup (and its guide) is
 * never interrupted, except that a fully configured device on a bare
 * `#/setup` goes home; an explicit step (`#/setup/folder`) is a deliberate
 * re-pick from Settings and stays.
 */
export function guardRedirect(state: AuthState, hasRoot: boolean, route: Route): string | null {
  if (route.name === 'guide') return null;
  if (route.name === 'setup') {
    return state === 'signed-in' && hasRoot && !route.step ? '#/' : null;
  }
  if (state === 'no-credentials') return '#/setup/key';
  if (state === 'signed-out') return '#/setup/signin';
  if (state === 'signed-in' && !hasRoot) return '#/setup/folder';
  return null;
}

/** The Setup step (1–3) to open; step 4 (scan) follows a folder choice. */
export function setupStepFor(state: AuthState, _hasRoot: boolean, step?: SetupStepName): 1 | 2 | 3 {
  if (step === 'key') return 1;
  if (step === 'signin') return state === 'no-credentials' ? 1 : 2;
  if (step === 'folder') return 3;
  if (state === 'no-credentials') return 1;
  if (state === 'signed-in') return 3;
  return 2;
}
