/**
 * Plan 1.2 Task 4: UI components and screens reach sync only through the app
 * services. Type-only imports are allowed (they vanish at build time). The
 * stores module (`src/ui/stores`) is the app's state layer and may.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

it('no src/ui file imports a value from core/sync', () => {
  const offenders = files(join(process.cwd(), 'src', 'ui'))
    .filter((f) => /\.(ts|svelte)$/.test(f) && !/[\\/]stores[\\/]/.test(f))
    .flatMap((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .filter((l) => /^\s*import\s+(?!type\b).*core\/sync/.test(l))
        .map((l) => `${f}: ${l.trim()}`),
    );
  expect(offenders).toEqual([]);
});
