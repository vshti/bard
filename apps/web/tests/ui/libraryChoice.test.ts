/** Sorting and filtering the Library. */
import { describe, expect, it } from 'vitest';
import { PAUSED, WANT } from '../../src/core/hardcover/types';
import {
  chosenBooks,
  chosenSeries,
  EVERYTHING,
  offered,
  parseSort,
  sortText,
  tagOptions,
  toggleTag,
  type ChoiceState,
  type LibraryChoice,
  type LibrarySort,
  type SortBy,
} from '../../src/ui/libraryChoice';
import { nestedIndex, nestedLibrary, rec } from './nestedFixture';

function state(more: Partial<ChoiceState> = {}): ChoiceState {
  return { library: nestedLibrary(), index: nestedIndex(), progress: {}, downloaded: new Set(), tags: {}, ...more };
}
const filtered = (s: ChoiceState, choice: Partial<LibraryChoice>, query = '') =>
  chosenBooks(s, { ...EVERYTHING, ...choice }, query, { by: 'library', turned: false })
    .map((b) => b.id)
    .sort();
const sorted = (s: ChoiceState, by: SortBy, turned = false) => chosenBooks(s, EVERYTHING, '', { by, turned }).map((b) => b.id);

const TAGS = {
  frost: { genres: ['Fantasy', 'Horror'], moods: ['dark'], year: 2001, rating: 4.1 },
  thaw: { genres: ['fantasy'], moods: ['hopeful'], year: 2003, rating: 3.2 },
  lantern: { genres: ['Mystery'], moods: ['dark'], shelf: WANT },
};

describe('filters', () => {
  it('by status, which are never two at once', () => {
    const s = state({ progress: { frost: rec('frost', 5000), thaw: rec('thaw', 0, true), ash: rec('ash', 0) } });
    expect(filtered(s, { status: 'inProgress' })).toEqual(['frost']);
    expect(filtered(s, { status: 'finished' })).toEqual(['thaw']);
    expect(filtered(s, { status: 'notStarted' })).toEqual(['ash', 'ash10', 'ash9', 'flame', 'kindling', 'lantern']);
  });

  it('one of the chosen genres is enough, whatever its capitals, but each part has to fit', () => {
    const s = state({ tags: TAGS });
    expect(filtered(s, { genres: ['Fantasy'] })).toEqual(['frost', 'thaw']);
    expect(filtered(s, { genres: ['Fantasy', 'Mystery'] })).toEqual(['frost', 'lantern', 'thaw']);
    expect(filtered(s, { genres: ['Fantasy', 'Mystery'], moods: ['dark'] })).toEqual(['frost', 'lantern']);
    expect(filtered(s, { genres: ['Fantasy'], authors: ['M. Road'] })).toEqual([]);
    expect(filtered(s, { genres: ['Fantasy'] }, 'thaw')).toEqual(['thaw']);
    expect(filtered({ ...s, downloaded: new Set(['thaw']) }, { genres: ['Fantasy'], downloaded: true })).toEqual(['thaw']);
  });

  it('by the status chosen in Bard, offered only where a book has it', () => {
    const s = state({ tags: TAGS });
    expect(filtered(s, { status: 'want' })).toEqual(['lantern']);
    expect(offered(s, EVERYTHING).statuses).toEqual(['notStarted', 'inProgress', 'finished', 'want']);
    expect(offered(state({ tags: { ash: { shelf: PAUSED } } }), EVERYTHING).statuses).toContain('paused');
    // Chosen, it stays when the last such book is gone.
    expect(offered(s, { ...EVERYTHING, status: 'paused' }).statuses).toContain('paused');
    expect(offered(s, EVERYTHING).kinds).toEqual([]);
  });

  it('series show when one of their books fits', () => {
    const s = state({ tags: TAGS });
    expect(chosenSeries(s, EVERYTHING, '')).toEqual(['north', 'ember', 'winter']);
    expect(chosenSeries(s, { ...EVERYTHING, genres: ['Horror'] }, '')).toEqual(['north', 'winter']);
    expect(chosenSeries(s, { ...EVERYTHING, genres: ['Horror'] }, 'winter')).toEqual(['north', 'winter']);
    expect(chosenSeries(s, { ...EVERYTHING, genres: ['Horror'] }, 'thaw')).toEqual([]);
  });
});

describe('what can be chosen', () => {
  it('counts with the choice of the other parts, not of its own', () => {
    const s = state({ tags: TAGS });
    expect(tagOptions(s, EVERYTHING, 'genres')).toEqual([
      { tag: 'Fantasy', count: 2 },
      { tag: 'Horror', count: 1 },
      { tag: 'Mystery', count: 1 },
    ]);
    const dark = { ...EVERYTHING, moods: ['dark'], genres: ['Horror'] };
    expect(tagOptions(s, dark, 'genres').map((o) => `${o.tag} ${o.count}`)).toEqual(['Fantasy 1', 'Horror 1', 'Mystery 1']);
    expect(tagOptions(s, dark, 'moods').map((o) => `${o.tag} ${o.count}`)).toEqual(['dark 1']);
  });

  it('keeps what is chosen though no book has it, and lists authors by last name', () => {
    expect(tagOptions(state(), { ...EVERYTHING, genres: ['Gone'] }, 'genres')).toEqual([{ tag: 'Gone', count: 0 }]);
    expect(tagOptions(state(), EVERYTHING, 'authors').map((o) => o.tag)).toEqual(['R. Ember', 'M. Road', 'Ingrid Vale']);
  });

  it('a second tap takes a tag away again', () => {
    const once = toggleTag(EVERYTHING, 'moods', 'dark');
    expect(once.moods).toEqual(['dark']);
    expect(toggleTag(once, 'moods', 'Dark').moods).toEqual([]);
    expect(EVERYTHING.moods).toEqual([]);
  });
});

describe('order', () => {
  it('titles without their article, with numbers as numbers, and round', () => {
    const titles = ['ash', 'ash9', 'ash10', 'kindling', 'frost', 'flame', 'thaw', 'lantern'];
    expect(sorted(state(), 'title').slice(0, 3)).toEqual(['ash', 'ash9', 'ash10']);
    expect(sorted(state(), 'title').at(-1)).toBe('lantern');
    expect([...sorted(state(), 'title')].sort()).toEqual([...titles].sort());
    expect(sorted(state(), 'title', true)[0]).toBe('lantern');
  });

  it('authors by last name with their series in order, and those without an author last both ways', () => {
    const known = (turned: boolean) => sorted(state(), 'author', turned).slice(0, 4);
    expect(known(false)).toEqual(['kindling', 'lantern', 'frost', 'thaw']);
    expect(known(true)).toEqual(['frost', 'thaw', 'lantern', 'kindling']);
  });

  it.each([
    ['Mary Ann Reed', 'Tom Sand'],
    ['Reed, Mary Ann', 'Tom Sand'],
    ['Mary Ann Reed & Tom Zed', 'Tom Sand'],
    ['Reed', 'Ann Sand and Mary Reed'],
  ])('%s stands before %s', (first, second) => {
    const index = nestedIndex();
    index.frost!.meta.author = second;
    index.thaw!.meta.author = first;
    const order = sorted(state({ index }), 'author');
    expect(order.indexOf('thaw')).toBeLessThan(order.indexOf('frost'));
  });

  it('what is not known stands last both ways', () => {
    const s = state({ tags: TAGS });
    expect(sorted(s, 'year').slice(0, 2)).toEqual(['thaw', 'frost']);
    expect(sorted(s, 'year', true).slice(0, 2)).toEqual(['frost', 'thaw']);
    expect(sorted(s, 'rating').slice(0, 2)).toEqual(['frost', 'thaw']);
    expect(sorted(s, 'length', true)[0]).toBe('frost');
    expect(sorted(s, 'length').indexOf('frost')).toBe(3); // the longest of the four that are known
  });

  it('by when it was opened, and how far it is', () => {
    const progress = { frost: rec('frost', 600_000, false, '2026-12-01T00:00:00Z'), thaw: rec('thaw', 600_000, false, '2026-12-03T00:00:00Z'), kindling: rec('kindling', 0, true, '2026-12-02T00:00:00Z') };
    const s = state({ progress });
    expect(sorted(s, 'opened').slice(0, 3)).toEqual(['thaw', 'kindling', 'frost']);
    expect(sorted(s, 'progress').slice(0, 3)).toEqual(['kindling', 'thaw', 'frost']);
    expect(sorted(s, 'progress', true).slice(-3)).toEqual(['frost', 'thaw', 'kindling']); // those not begun are first
    const marked = { ...progress, lantern: { ...rec('lantern', 0, true, '2026-12-09T00:00:00Z'), listenedAt: '1970-01-01T00:00:00.000Z' } };
    expect(sorted(state({ progress: marked }), 'opened').slice(0, 3)).toEqual(['thaw', 'kindling', 'frost']);
    const reset = { ...progress, lantern: { ...rec('lantern', 0, false, '2026-12-09T00:00:00Z'), partFileId: '' } };
    expect(sorted(state({ progress: reset }), 'opened').slice(0, 3)).toEqual(['thaw', 'kindling', 'frost']);
  });

  it('is kept as text, and what cannot be read is no order', () => {
    const sort: LibrarySort = { by: 'author', turned: true };
    expect(parseSort(sortText(sort))).toEqual(sort);
    expect(parseSort('library turned')).toEqual({ by: 'library', turned: false });
    expect(parseSort('moon')).toBeNull();
  });
});
