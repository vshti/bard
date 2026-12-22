/**
 * Plan 1.2 Task 15: the rename to Bard. Nothing the user sees says
 * "Earmark"; only the storage identifiers keep the old name, all in one
 * module, so existing sign-ins, progress and downloads survive.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_NAME } from '../src/ui/constants';
import * as storageKeys from '../src/platform/web/storageKeys';

const web = process.cwd();
const repo = join(web, '..', '..');

function walk(dir: string, keep: (p: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, keep));
    else if (keep(p)) out.push(p);
  }
  return out;
}

describe('rename to Bard', () => {
  it('no user-visible "Earmark" remains', () => {
    const files = [
      ...walk(join(web, 'src'), (p) => p.endsWith('.svelte')),
      ...walk(join(web, 'public'), (p) => /\.(md|html|json|webmanifest|svg|txt)$/.test(p)),
      join(web, 'index.html'),
      join(web, 'src', 'ui', 'constants.ts'),
      // The manifest is generated from this config.
      join(web, 'vite.config.ts'),
      join(repo, 'docs', 'google-cloud-setup.md'),
    ];
    const hits: string[] = [];
    for (const f of files) {
      if (f.endsWith('storageKeys.ts')) continue;
      readFileSync(f, 'utf8')
        .split(/\r?\n/)
        .forEach((line, i) => {
          if (/earmark/i.test(line)) hits.push(`${relative(repo, f)}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(hits).toEqual([]);
  });

  it('the app is called Bard and served under /bard/ on Pages', () => {
    expect(APP_NAME).toBe('Bard');
    const config = readFileSync(join(web, 'vite.config.ts'), 'utf8');
    expect(config).toContain("'/bard/'");
    expect(config).toMatch(/name: 'Bard'/);
    expect(config).toMatch(/short_name: 'Bard'/);
    expect(readFileSync(join(web, 'index.html'), 'utf8')).toContain('<title>Bard</title>');
  });

  it('storage identifiers keep their old names, in one place', () => {
    expect(storageKeys).toMatchObject({
      KV_DB_NAME: 'earmark',
      AUTH_DB_NAME: 'earmark-auth',
      AUTH_CHANNEL: 'earmark-auth',
      PKCE_VERIFIER_KEY: 'earmark-pkce-verifier',
      OAUTH_STATE_KEY: 'earmark-oauth-state',
      SW_RELOAD_KEY: 'earmark-sw-reload',
      SETUP_DRAFT_KEY: 'setup-key-draft',
    });
    const src = readFileSync(join(web, 'src', 'platform', 'web', 'storageKeys.ts'), 'utf8');
    expect(src).toMatch(/sign every user out/i);
    // No other source file spells them.
    const others = walk(join(web, 'src'), (p) => /\.(ts|svelte)$/.test(p) && !p.endsWith('storageKeys.ts')).filter((p) =>
      /['"`]earmark(-auth|-pkce-verifier|-oauth-state|-sw-reload)?['"`]/.test(readFileSync(p, 'utf8')),
    );
    expect(others.map((p) => relative(web, p))).toEqual([]);
  });
});

/** Width and height from a PNG's IHDR chunk. */
function pngSize(path: string): [number, number] {
  const b = readFileSync(path);
  expect(b.subarray(1, 4).toString('latin1')).toBe('PNG');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('lyre icons', () => {
  it.each([
    ['icon-192.png', 192],
    ['icon-512.png', 512],
    ['icon-maskable-512.png', 512],
    ['apple-touch-icon-180.png', 180],
    ['favicon-32.png', 32],
    ['favicon-16.png', 16],
  ])('%s is %i px square', (file, size) => {
    expect(pngSize(join(web, 'public', 'icons', file))).toEqual([size, size]);
  });

  it('index.html links the favicon and the 180 px touch icon', () => {
    const html = readFileSync(join(web, 'index.html'), 'utf8');
    expect(html).toMatch(/rel="icon"[^>]*favicon-32\.png/);
    expect(html).toMatch(/rel="apple-touch-icon"[^>]*apple-touch-icon-180\.png/);
  });
});
