import { expect, test } from 'vitest';
import { POLICY } from '../../build/contentPolicy';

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
