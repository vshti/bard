import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { appAddress, codeOf, readCode, setupAddress, WEBSITE } from '../../../src/core/setup/code';
import { pathOf, qrOf } from '../../../src/core/setup/qr';

const key = { clientId: '123456789012-made-up.apps.googleusercontent.com', clientSecret: 'GOCSPX-a-made-up-secret' };

describe('a key as an address', () => {
  it('comes back as it was, for the app and for the website', () => {
    for (const kind of ['app', 'web'] as const) expect(readCode(codeOf({ kind, key })!)).toEqual({ kind, key });
    expect(setupAddress(WEBSITE, codeOf({ kind: 'app', key })!)).toMatch(/^https:\/\/vshti\.github\.io\/bard\/#\/setup\/with\/a\.123456789012-/);
  });
  it('is nothing else', () => {
    expect(codeOf({ kind: 'app', key: { ...key, clientId: 'demo' } })).toBeNull();
    expect(codeOf({ kind: 'app', key: { ...key, clientSecret: 'a b' } })).toBeNull();
    for (const text of ['', 'a', 'x.123456-a.GOCSPX-abcdef', 'a.123456-a', 'a.123456-a.GOCSPX-abcdef.more', 'a.12"3456.GOCSPX-abcdef', 'a.123456-a;end.GOCSPX-abcdef']) expect(readCode(text), text).toBeNull();
  });
  it('can go to the app, or to where the app is', () => {
    expect(appAddress('a.b.c')).toBe('intent://setup/a.b.c#Intent;scheme=bard;package=io.github.vshti.bard;S.browser_fallback_url=https%3A%2F%2Fgithub.com%2Fvshti%2Fbard%2Freleases%2Flatest;end');
  });
});

/** What a code reader (jsQR) gave back for 19 texts from 1 to 412 bytes, in every size, on 2027-01-01. */
it('draws the codes that were read then', () => {
  const sum = (text: string): string => createHash('sha256').update(qrOf(text).map((row) => row.map(Number).join('')).join('\n')).digest('hex').slice(0, 16);
  expect(['Bard', setupAddress(WEBSITE, codeOf({ kind: 'app', key })!), 'é'.repeat(200)].map((t) => [qrOf(t).length, sum(t)])).toMatchInlineSnapshot(`
    [
      [
        21,
        "7150c1fba2295856",
      ],
      [
        49,
        "cf5147559ab4017f",
      ],
      [
        77,
        "68017767791728ff",
      ],
    ]
  `);
  expect(() => qrOf('x'.repeat(413))).toThrow();
  expect(pathOf([[true, false]])).toEqual({ size: 9, path: 'M4 4h1v1h-1z' });
});
