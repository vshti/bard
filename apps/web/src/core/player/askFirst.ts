import type { PlatformPlayer } from '../../platform/types';

/** What a sleeping page must not do to a player that somebody else uses by now. */
const COMMANDS = new Set<PropertyKey>(['load', 'play', 'pause', 'seek', 'setRate', 'setVolume']);

/**
 * Plan 3.1 (R12): the player, but `may` is asked right before each command. On
 * a no nothing happens: `load`, `play` and `seek` then resolve all the same,
 * so the caller must look whether it still has the player.
 */
export function askFirst(player: PlatformPlayer, may: () => Promise<boolean>): PlatformPlayer {
  return new Proxy(player, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      const run = value.bind(target) as (...args: unknown[]) => unknown;
      if (!COMMANDS.has(key)) return run;
      return async (...args: unknown[]) => {
        if (await may()) await run(...args);
      };
    },
  });
}
