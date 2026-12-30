// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { CLAUDE } from '../../src/core/explain/claude';
import { GEMINI } from '../../src/core/explain/gemini';
import { articleOf, define } from '../../src/core/dictionary/wikimedia';
import { POLICY, windowsPolicy } from '../../build/contentPolicy';

/** The built pages themselves are looked at in tests/dev/buildGuard.test.ts. */
test('the policy lets nothing run that is not a file of Bard', () => {
  const rules = Object.fromEntries(POLICY.split('; ').map((r) => [r.split(' ')[0], r.split(' ').slice(1)]));
  expect(rules['default-src']).toEqual(["'none'"]);
  expect(rules['script-src']).toEqual(["'self'"]);
  expect(rules['worker-src']).toEqual(["'self'"]);
  expect(rules['frame-src']).toEqual(['blob:']);
  expect(rules['object-src']).toEqual(["'none'"]);
  expect(rules['base-uri']).toEqual(["'none'"]);
  expect(rules['form-action']).toEqual(["'none'"]);
  for (const [name, sources] of Object.entries(rules)) expect(sources, name).not.toContain('*');
});

/** The dev server has no policy: only here is it seen that the built page may ask what Bard asks. */
test('the policy lets Bard look words up', async () => {
  const allows = (rule: string, url: string): boolean =>
    POLICY.split('; ').find((r) => r.startsWith(rule))!.split(' ').some((s) => new RegExp(`^${s.replaceAll('.', '\\.').replace('*', '[^/]+')}/`).test(url));
  const asked: string[] = [];
  const fetchFn = (async (url: string) => {
    asked.push(url);
    return url.includes('wiktionary') ? Response.json({ en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'a boat' }] }] }) : Response.json({});
  }) as unknown as typeof fetch;
  const go = new AbortController().signal;
  const entries = await define('ferry', 'en', fetchFn, go);
  await articleOf('ferry', entries, 'de', fetchFn, go).catch(() => null);
  expect(asked.some((u) => u.includes('wikipedia'))).toBe(true);
  for (const url of asked) expect(allows('connect-src', url), url).toBe(true);
  for (const host of ['thumb', 'upload']) expect(allows('img-src', `https://${host}.wikimedia.org/a.jpg`)).toBe(true);
  expect(allows('img-src', 'https://example.com/a.jpg')).toBe(false);
});

test('the Windows app may ask its Rust part and play what that brings, and no more', () => {
  const extra = (policy: string) => policy.split(/;? /).filter((w) => !POLICY.split(/;? /).includes(w));
  expect(extra(windowsPolicy(false))).toEqual(['https://bard.localhost', 'ipc:', 'http://ipc.localhost', 'https://ipc.localhost']);
  expect(extra(windowsPolicy(true))).toContain('http://127.0.0.1:5190');
});

/** Plan 5. */
test('the policy lets Bard ask Hardcover, and show its pictures', () => {
  const rule = (name: string): string => POLICY.split('; ').find((r) => r.startsWith(name))!;
  expect(rule('connect-src')).toContain(' https://api.hardcover.app');
  expect(rule('img-src')).toContain(' https://*.hardcover.app');
});

/** Plan 8. */
test('the policy lets Bard ask Gemini and Claude', () => {
  for (const host of [GEMINI, CLAUDE]) expect(POLICY.split('; ').find((r) => r.startsWith('connect-src'))).toContain(` ${new URL(host).origin}`);
});
