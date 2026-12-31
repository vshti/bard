/**
 * Plan 1.1 Task 2 — first-run routing (finding #13).
 * Pure route rules: which screen the guard sends each auth state to, and
 * which Setup step opens.
 */
import { describe, expect, it } from 'vitest';
import { guardRedirect, parseRoute, readerHash, setupStepFor } from '../../src/ui/router';

describe('guardRedirect', () => {
  it('no credentials → Setup key step', () => {
    expect(guardRedirect('no-credentials', false, parseRoute('#/'))).toBe('#/setup/key');
  });
  it('signed out → Setup sign-in step', () => {
    expect(guardRedirect('signed-out', true, parseRoute('#/library'))).toBe('#/setup/signin');
  });
  it('after OAuth callback with no root, route is #/setup at the folder step', () => {
    expect(guardRedirect('signed-in', false, parseRoute('#/'))).toBe('#/setup/folder');
  });
  it('signed in with a root on bare Setup → home', () => {
    expect(guardRedirect('signed-in', true, parseRoute('#/setup'))).toBe('#/');
  });
  it('signed in with a root may re-pick the folder explicitly', () => {
    expect(guardRedirect('signed-in', true, parseRoute('#/setup/folder'))).toBeNull();
  });
  it('expired stays on the current screen (banner instead)', () => {
    expect(guardRedirect('expired', true, parseRoute('#/library'))).toBeNull();
  });
  it('already on Setup is left alone', () => {
    expect(guardRedirect('no-credentials', false, parseRoute('#/setup/key'))).toBeNull();
    expect(guardRedirect('signed-out', false, parseRoute('#/setup'))).toBeNull();
  });
  it('the library folders are for whoever has one; the first is chosen in Setup', () => {
    expect(guardRedirect('expired', true, parseRoute('#/settings/folders'))).toBeNull();
    expect(guardRedirect('signed-in', true, parseRoute('#/settings/folders'))).toBeNull();
    expect(guardRedirect('signed-in', false, parseRoute('#/settings/folders'))).toBe('#/setup/folder');
  });
  it('signed in with a root elsewhere → no redirect', () => {
    expect(guardRedirect('signed-in', true, parseRoute('#/settings'))).toBeNull();
  });
});

describe('setupStepFor', () => {
  it('explicit step wins', () => {
    expect(setupStepFor('signed-in', true, 'key')).toBe(1);
    expect(setupStepFor('signed-in', true, 'folder')).toBe(3);
  });
  it('derives from auth state', () => {
    expect(setupStepFor('no-credentials', false)).toBe(1);
    expect(setupStepFor('signed-out', false)).toBe(2);
    expect(setupStepFor('expired', false)).toBe(2);
    expect(setupStepFor('signed-in', false)).toBe(3);
  });
});

describe('parseRoute', () => {
  it('a book to read, with any id; a broken one leads Home', () => {
    expect(parseRoute(readerHash('a b/ü'))).toEqual({ name: 'read', bookId: 'a b/ü' });
    expect(parseRoute('#/read/%E0%A4%A')).toEqual({ name: 'home' });
    expect(parseRoute('#/read/')).toEqual({ name: 'home' });
  });
  it('parses setup steps and series ids', () => {
    expect(parseRoute('#/setup/folder')).toEqual({ name: 'setup', step: 'folder' });
    expect(parseRoute('#/setup')).toEqual({ name: 'setup' });
    expect(parseRoute('#/book/a%20b')).toEqual({ name: 'book', bookId: 'a b' });
    expect(parseRoute('#/book/abc/reading')).toEqual({ name: 'book', bookId: 'abc', page: 'reading' });
    expect(parseRoute('#/book')).toEqual({ name: 'library' });
    expect(parseRoute('#/series/abc')).toEqual({ name: 'series', seriesId: 'abc' });
    expect(parseRoute('')).toEqual({ name: 'home' });
    expect(parseRoute('#/guide')).toEqual({ name: 'guide' });
    expect(parseRoute('#/settings')).toEqual({ name: 'settings' });
    expect(parseRoute('#/settings/folders')).toEqual({ name: 'folders' });
  });
});

it('the library can be opened at the books that were not begun', () => {
  expect(parseRoute('#/library/notStarted')).toEqual({ name: 'library', filter: 'notStarted' });
  expect(parseRoute('#/library')).toEqual({ name: 'library' });
  expect(parseRoute('#/library/else')).toEqual({ name: 'library' });
});
