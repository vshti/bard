// @vitest-environment jsdom
/** Opening a book shows the player, unless the user has gone elsewhere while it loaded. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openAndShow, resetAppContext, setAppContext, type AppContext, type Book } from '../../src/ui/stores/app';

const BOOK = { id: 'b' } as Book;

let finish: (result: { kind: string }) => void;
let fail: (err: Error) => void;
const playOpened = vi.fn(async () => {});
const openBook = vi.fn(() => new Promise((resolve, reject) => ((finish = resolve), (fail = reject))));

/** Goes there as a link or Back does: the address changes, then `hashchange` comes. */
async function goTo(hash: string): Promise<void> {
  const heard = announced(hash);
  location.hash = hash;
  await heard;
}

/** The `hashchange` of this very address; those of earlier ones may still be on their way. */
function announced(hash: string): Promise<void> {
  return new Promise((resolve) => {
    const hear = (e: HashChangeEvent): void => {
      if (new URL(e.newURL).hash !== hash) return;
      window.removeEventListener('hashchange', hear);
      resolve();
    };
    window.addEventListener('hashchange', hear);
  });
}

beforeEach(async () => {
  if (location.hash !== '#/library') await goTo('#/library');
  playOpened.mockClear();
  setAppContext({ openBook, controller: { playOpened } } as unknown as AppContext);
});
afterEach(() => resetAppContext());

it('shows the player once the book is open', async () => {
  const done = openAndShow(BOOK);
  expect(location.hash).toBe('#/library');
  finish({ kind: 'local' });
  await done;
  expect(location.hash).toBe('#/player');
});

it('shows the player when opening fails, so that it can say so', async () => {
  const done = openAndShow(BOOK);
  fail(new Error('no'));
  await done;
  expect(location.hash).toBe('#/player');
});

it.each(['resolves', 'fails'])('leaves the address alone after going to another screen (opening %s)', async (how) => {
  const done = openAndShow(BOOK);
  await goTo('#/settings');
  if (how === 'fails') fail(new Error('no'));
  else finish({ kind: 'local' });
  await done;
  expect(location.hash).toBe('#/settings');
});

it('does so too when the change has not been announced yet', async () => {
  const done = openAndShow(BOOK);
  location.hash = '#/settings';
  finish({ kind: 'local' });
  await done;
  expect(location.hash).toBe('#/settings');
});

it('keeps a player closed that was collapsed while another book loaded', async () => {
  await goTo('#/player');
  const done = openAndShow(BOOK);
  await goTo('#/library');
  finish({ kind: 'local' });
  await done;
  expect(location.hash).toBe('#/library');
});

it('stays after leaving and coming back', async () => {
  const done = openAndShow(BOOK);
  await goTo('#/settings');
  await goTo('#/library');
  finish({ kind: 'local' });
  await done;
  expect(location.hash).toBe('#/library');
});

it('does not take the late notice of an earlier change for a new one', async () => {
  location.hash = '#/series';
  const done = openAndShow(BOOK); // its hashchange is still to come
  await announced('#/series');
  finish({ kind: 'local' });
  await done;
  expect(location.hash).toBe('#/player');
});

it('plays the book, also when the user has gone elsewhere meanwhile', async () => {
  const done = openAndShow(BOOK);
  await goTo('#/settings');
  expect(playOpened).not.toHaveBeenCalled();
  finish({ kind: 'ok' });
  await done;
  expect(playOpened).toHaveBeenCalledExactlyOnceWith('b');
});

it('does not wait for the sound before it shows the player', async () => {
  playOpened.mockReturnValueOnce(new Promise(() => {}));
  const done = openAndShow(BOOK);
  finish({ kind: 'ok' });
  await done;
  expect(location.hash).toBe('#/player');
});

it.each(['superseded', 'fails'])('plays nothing when the book did not open (%s)', async (how) => {
  const done = openAndShow(BOOK);
  if (how === 'fails') fail(new Error('no'));
  else finish({ kind: how });
  await done;
  expect(playOpened).not.toHaveBeenCalled();
});
