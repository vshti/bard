import type { AppUpdate } from '../app/appUpdate';
import type { UpdateTrouble } from '../platform/types';

const WHY: Record<UpdateTrouble, string> = {
  offline: 'No connection for the new version',
  full: 'Not enough space for the new version',
  'not-allowed': 'Bard may not install updates yet',
  failed: "The new version couldn't be installed",
};

/** In a few words, for the notice and for Settings. */
export function updateText(u: AppUpdate): string {
  switch (u.is) {
    case 'none':
      return '';
    case 'there':
      return 'New version of Bard';
    case 'loading':
      return `Getting the new version, ${Math.floor(u.part * 100)}%`;
    case 'installing':
      return 'Installing the new version';
    case 'failed':
      return WHY[u.why];
  }
}
