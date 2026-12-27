// @vitest-environment jsdom
/** Plan 4.1 Task 7: Settings › Library folders over the real app: the list, the picker, Add, Remove, and what goes wrong. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { get } from 'svelte/store';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, IndexEntry } from '../../src/ui/stores/app';
import { authState, folderProblems, folderScans, indexEntries, library, settings } from '../../src/ui/stores/app';
import { AuthExpiredError } from '../../src/core/drive/driveClient';
import { closeTopLayer } from '../../src/ui/openLayers';
import { folderCounts } from '../../src/ui/libraryView';
import FoldersScreen from '../../src/ui/screens/Folders.svelte';
import { ids } from '../fixtures/library-tree';
import { bootDevice, newDevice } from '../integration/devices';
import { FakeDrive } from '../integration/fakeDrive';
import type { BootedApp } from '../integration/harness';

const SECOND = 'f-second';
const CLUB = 'f-club';
const REMOVE_NOTE =
  'Removing a folder only hides its books in Bard. Nothing changes in Drive, and your place in each book is kept.';

let drive: FakeDrive;
let app: BootedApp;
/** Between the app and Drive. */
let through: ((url: string) => Promise<void>) | null;

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  window.scrollTo = () => {};
  drive = new FakeDrive();
  drive.addFolder('root', 'More books', SECOND);
  drive.addFolder(SECOND, 'Inner', 'f-inner');
  drive.addFile('f-inner', { id: 'f-loose', name: 'Loose.mp3', mimeType: 'audio/mpeg', bytes: drive.getFileRecord('f-tww')!.bytes });
  drive.addFolder(SECOND, 'Empty', 'f-empty');
  Object.assign(drive.addFolder('root', 'Book club', CLUB), { parents: [], sharedWithMe: true });
  drive.addFile(CLUB, { id: 'e-emma', name: 'Emma.epub', mimeType: 'application/epub+zip', size: 0 });
  through = null;
  const real = drive.fetch;
  const fetch: typeof real = async (input, init) => {
    await through?.(decodeURIComponent(String(input)).replaceAll('+', ' '));
    return real(input, init);
  };
  Object.defineProperty(drive, 'fetch', { value: fetch });
  folderProblems.set({});
  folderScans.set({});
  app = await bootDevice(drive, newDevice('A'));
  history.replaceState({ here: true }, '', '#/settings/folders');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function hold(matches: (url: string) => boolean): () => void {
  let open!: () => void;
  const until = new Promise<void>((resolve) => (open = resolve));
  through = async (url) => {
    if (matches(url)) await until;
  };
  return open;
}
const listing = (id: string) => (url: string): boolean => url.includes(`'${id}' in parents`);
const names = (): string[] => screen.getAllByRole('listitem').map((li) => li.querySelector('.folder-name')!.textContent!);
const row = (name: string) => screen.getAllByRole('listitem').find((li) => li.querySelector('.folder-name')?.textContent === name)!;
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const addButton = () => screen.getByRole('button', { name: 'Add a folder' });
/** Opens the picker and waits for its first list. */
async function openPicker(): Promise<void> {
  await fireEvent.click(addButton());
  await screen.findByRole('button', { name: 'Shared with me' });
}
async function choose(name: string): Promise<void> {
  await openPicker();
  await press(name);
  await fireEvent.click(await screen.findByRole('button', { name: `Use “${name}”` }));
  await vi.waitFor(() => expect(addButton()).toBeInTheDocument());
}

describe('the list', () => {
  it('says what it is for, and has a row per folder: its name, where it is, and its books', async () => {
    await app.ctx.services.addLibraryFolder(SECOND);
    await app.ctx.services.addLibraryFolder(CLUB);
    render(FoldersScreen);
    expect(screen.getByRole('heading', { name: 'Library folders' })).toBeInTheDocument();
    expect(screen.getByText('Bard looks for books in these Google Drive folders and everything inside them.')).toBeInTheDocument();
    expect(screen.getByText(REMOVE_NOTE)).toBeInTheDocument();
    expect(names()).toEqual(['Audiobooks', 'More books', 'Book club']);
    expect(row('More books')).toHaveTextContent('My Drive');
    expect(row('More books')).toHaveTextContent('1 audiobook');
    expect(row('Book club')).toHaveTextContent('Shared with me');
    expect(row('Book club')).toHaveTextContent('1 ebook');
  });

  it('a folder with nothing in it says so', async () => {
    await app.ctx.services.addLibraryFolder('f-empty');
    render(FoldersScreen);
    expect(row('Empty')).toHaveTextContent('No books found');
  });

  it('a folder inside another chosen one says so, whichever was chosen first', async () => {
    await app.ctx.services.addLibraryFolder('f-empty');
    await app.ctx.services.addLibraryFolder(SECOND);
    await app.ctx.services.addLibraryFolder('f-inner');
    render(FoldersScreen);
    expect(row('Empty')).toHaveTextContent('Inside “More books”');
    expect(row('Empty')).not.toHaveTextContent('No books');
    expect(row('Inner')).toHaveTextContent('Inside “More books”');
    expect(row('Inner')).toHaveTextContent('1 audiobook');
    expect(row('More books')).not.toHaveTextContent('Inside');
  });
});

describe('the counts', () => {
  const book = (id: string, isEpub: boolean) => ({ id, ...(isEpub ? { epub: { fileId: id } } : {}) }) as Book;
  /** `a`: audiobooks, `e`: ebooks, `n`: ebooks with narration. */
  const counts = (kinds: string): string => {
    const books = Object.fromEntries([...kinds].map((k, i) => [`${i}`, book(`${i}`, k !== 'a')]));
    const index = Object.fromEntries([...kinds].map((k, i) => [`${i}`, { ebook: { narrated: k === 'n' } } as IndexEntry]));
    return folderCounts({ library: { rootId: '', books, series: {}, top: [] }, index }, Object.keys(books));
  };
  it.each([
    ['a', '1 audiobook'],
    ['aa', '2 audiobooks'],
    ['e', '1 ebook'],
    ['een', '3 ebooks, 1 with narration'],
    ['aen', '1 audiobook · 2 ebooks, 1 with narration'],
    ['', 'No books found'],
  ])('%s: %s', (kinds, words) => expect(counts(kinds)).toBe(words));
});

describe('Add a folder', () => {
  it('goes from My Drive into folders, and by Shared with me into those of others', async () => {
    render(FoldersScreen);
    await openPicker();
    expect(screen.getByRole('heading', { name: 'Add a folder' })).toBeInTheDocument();
    await press('More books');
    expect(await screen.findByRole('button', { name: 'Inner' })).toBeInTheDocument();
    await press('My Drive');
    await fireEvent.click(await screen.findByRole('button', { name: 'Shared with me' }));
    expect(await screen.findByRole('button', { name: 'Book club' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More books' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Use/ })).toBeNull(); // it is no folder
  });

  it('shows the folder at once, counts while it is scanned, and then its books, also after leaving the screen', async () => {
    const { unmount } = render(FoldersScreen);
    const open = hold(listing('f-inner'));
    await choose('More books');
    expect(names()).toEqual(['Audiobooks', 'More books']);
    await vi.waitFor(() => expect(row('More books')).toHaveTextContent('Scanning… 1 folder'));
    expect(screen.getByRole('status')).toHaveTextContent('Scanning “More books”');
    await vi.waitFor(() => expect(addButton()).toHaveFocus());
    unmount();
    open();
    await vi.waitFor(() => expect(get(library).books['f-inner']).toBeDefined());
    render(FoldersScreen);
    await vi.waitFor(() => expect(row('More books')).toHaveTextContent('1 audiobook'));
    expect(row('More books')).not.toHaveTextContent('Scanning');
  });

  it('two in a row are both scanned', async () => {
    render(FoldersScreen);
    const open = hold(listing('f-inner'));
    await choose('More books');
    await openPicker();
    await press('Shared with me');
    await fireEvent.click(await screen.findByRole('button', { name: 'Book club' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Use “Book club”' }));
    await vi.waitFor(() => expect(names()).toEqual(['Audiobooks', 'More books', 'Book club']));
    expect(row('Book club')).toHaveTextContent('Scanning…');
    open();
    await vi.waitFor(() => expect(row('Book club')).toHaveTextContent('1 ebook'));
    expect(row('More books')).toHaveTextContent('1 audiobook');
    expect(screen.getByRole('status')).toHaveTextContent('Book club: 1 ebook');
  });

  it('one that is chosen already changes nothing', async () => {
    await app.ctx.services.addLibraryFolder(SECOND);
    render(FoldersScreen);
    const before = app.ctx.getRootIds();
    await choose('More books');
    expect(app.ctx.getRootIds()).toEqual(before);
    expect(get(folderScans)).toEqual({});
    expect(screen.getByText('“More books” is in your library already.', { selector: '.notice' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('“More books” is in your library already.');
    await openPicker(); // another try: it is no news any more
    expect(screen.queryByText(/already/)).toBeNull();
  });

  it('My Drive itself goes by its real id', async () => {
    drive.addFile('nowhere', { id: 'f-my-drive', name: 'My Drive', mimeType: 'application/vnd.google-apps.folder' });
    render(FoldersScreen);
    await openPicker();
    await press('Use “My Drive”');
    await vi.waitFor(() => expect(names()).toEqual(['Audiobooks', 'My Drive']));
    expect(app.ctx.getRootIds()).toEqual([ids.root, 'f-my-drive']);
  });

  it('a list that does not come says why, with Try again', async () => {
    render(FoldersScreen);
    drive.offline = true;
    await fireEvent.click(addButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't reach Google Drive. Check your connection.");
    drive.offline = false;
    await fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'More books' })).toBeInTheDocument();
  });

  it('when My Drive does not say its id, nothing is chosen and the picker says so', async () => {
    render(FoldersScreen);
    await openPicker();
    drive.offline = true;
    await press('Use “My Drive”');
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't reach Google Drive");
    expect(app.ctx.getRootIds()).toEqual([ids.root]);
  });

  it('when a folder can not be chosen, it says that, keeps the list, and Try again chooses again', async () => {
    render(FoldersScreen);
    await openPicker();
    await press('More books');
    await screen.findByRole('button', { name: 'Inner' });
    vi.spyOn(app.ctx.services, 'addLibraryFolder').mockRejectedValueOnce(new Error('QuotaExceededError'));
    await press('Use “More books”');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't choose this folder.");
    expect(screen.getByRole('button', { name: 'Inner' })).toBeInTheDocument();
    await fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(names()).toEqual(['Audiobooks', 'More books']));
  });

  it('when Try again fails too, that is said anew, and Try again keeps the focus', async () => {
    render(FoldersScreen);
    await openPicker();
    await press('More books');
    await screen.findByRole('button', { name: 'Inner' });
    const add = vi.spyOn(app.ctx.services, 'addLibraryFolder').mockRejectedValue(new Error('QuotaExceededError'));
    await press('Use “More books”');
    const words = await screen.findByText("Couldn't choose this folder.");
    const again = screen.getByRole('button', { name: 'Try again' });
    again.focus();
    await fireEvent.click(again);
    await vi.waitFor(() => expect(screen.getByText("Couldn't choose this folder.")).not.toBe(words));
    expect(add).toHaveBeenCalledTimes(2);
    expect(again).toHaveFocus();
  });

  it('when the session expires in the picker, it says so and leads to signing in again', async () => {
    const signIn = vi.spyOn(app.ctx.auth, 'signIn').mockResolvedValue(undefined);
    render(FoldersScreen);
    await openPicker();
    // As the Android app says it, too.
    vi.spyOn(app.ctx.drive, 'listChildren').mockRejectedValue(new AuthExpiredError('sign in again'));
    await press('More books');
    let alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your Google session expired.');
    expect(within(alert).queryByRole('button', { name: 'Try again' })).toBeNull();
    await fireEvent.click(within(alert).getByRole('button', { name: 'Sign in again' }));
    expect(signIn).toHaveBeenCalledTimes(1);
    vi.mocked(app.ctx.drive.listChildren).mockRestore();
    await press('My Drive');
    await screen.findByRole('button', { name: 'More books' });
    vi.spyOn(app.ctx.services, 'addLibraryFolder').mockRejectedValue(new AuthExpiredError());
    await press('Use “My Drive”');
    alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your Google session expired.');
    expect(within(alert).getByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
  });

  it('without a connection or a session it says why, and the list still shows', async () => {
    render(FoldersScreen);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await fireEvent.click(addButton());
    expect(screen.getByRole('alert')).toHaveTextContent("You're offline. Connect to the internet to add a folder.");
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    authState.set('expired');
    await fireEvent.click(addButton());
    expect(screen.getByRole('alert')).toHaveTextContent('Your Google session expired. Sign in again to add a folder.');
    expect(names()).toEqual(['Audiobooks']);
  });
});

describe('the way back', () => {
  const steps = [
    ['the browser Back', () => history.back()],
    ["Android's Back", () => closeTopLayer()],
    ['the Back button', () => screen.getByRole('button', { name: 'Back' }).click()],
  ] as const;
  it.each(steps)('%s goes up folder by folder, then closes the picker', async (_, back) => {
    render(FoldersScreen);
    await openPicker();
    await press('More books');
    await press(await screen.findByRole('button', { name: 'Inner' }).then((b) => b.textContent!.trim()));
    await screen.findByRole('button', { name: 'Use “Inner”' });
    for (const at of ['More books', 'My Drive']) {
      back();
      expect(await screen.findByRole('button', { name: `Use “${at}”` })).toBeInTheDocument();
    }
    back();
    await vi.waitFor(() => expect(names()).toEqual(['Audiobooks']));
    expect(history.state).toEqual({ here: true });
    await vi.waitFor(() => expect(addButton()).toHaveFocus());
    expect(closeTopLayer()).toBe(false);
  });

  it('a folder in the path and a choice leave no step behind', async () => {
    render(FoldersScreen);
    await openPicker();
    await fireEvent.click(await screen.findByRole('button', { name: 'More books' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Inner' }));
    await screen.findByRole('button', { name: 'Use “Inner”' });
    await press('My Drive');
    await screen.findByRole('button', { name: 'Use “My Drive”' });
    await fireEvent.click(await screen.findByRole('button', { name: 'More books' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Use “More books”' }));
    await vi.waitFor(() => expect(names()).toEqual(['Audiobooks', 'More books']));
    expect(history.state).toEqual({ here: true });
  });

  it('a page loaded again with the picker open shows it where it was', async () => {
    const { unmount } = render(FoldersScreen);
    await openPicker();
    await press('More books');
    await screen.findByRole('button', { name: 'Use “More books”' });
    unmount();
    render(FoldersScreen);
    expect(await screen.findByRole('button', { name: 'Use “More books”' })).toBeInTheDocument();
  });

  it('opening a folder keeps the focus in the picker', async () => {
    render(FoldersScreen);
    await openPicker();
    await press('More books');
    await screen.findByRole('button', { name: 'Inner' });
    expect(screen.getByText('More books', { selector: 'strong' })).toHaveFocus();
  });
});

describe('Remove', () => {
  it('the only folder has none', () => {
    render(FoldersScreen);
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
  });

  it('asks first, and then hides the books', async () => {
    await app.ctx.services.addLibraryFolder(SECOND);
    render(FoldersScreen);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await press('Remove More books');
    expect(confirm).toHaveBeenCalledExactlyOnceWith(`Remove “More books”?\n\n${REMOVE_NOTE}`);
    expect(names()).toEqual(['Audiobooks', 'More books']);
    confirm.mockReturnValue(true);
    await press('Remove More books');
    await vi.waitFor(() => expect(names()).toEqual(['Audiobooks']));
    await vi.waitFor(() => expect(get(library).books['f-inner']).toBeUndefined());
    await vi.waitFor(() => expect(addButton()).toHaveFocus());
  });
});

describe('a folder with a problem', () => {
  it('gone: its books stay listed, and Try again finds it when it is back', async () => {
    await app.ctx.services.addLibraryFolder(SECOND);
    const record = drive.getFileRecord(SECOND)!;
    drive.deleteFile(SECOND);
    await app.ctx.refreshLibrary();
    render(FoldersScreen);
    expect(row('More books')).toHaveTextContent("This folder can't be found in Drive. Its books stay listed.");
    expect(row('More books')).toHaveTextContent('1 audiobook');
    drive['files'].set(SECOND, record);
    await press('Try again with More books');
    await vi.waitFor(() => expect(row('More books')).not.toHaveTextContent("can't be found"));
    expect(row('More books')).toContainElement(document.activeElement as HTMLElement);
    await vi.waitFor(() => expect(row('More books')).not.toHaveTextContent('Scanning'));
    expect(row('More books')).toHaveTextContent('1 audiobook');
    expect(row('More books')).toContainElement(document.activeElement as HTMLElement);
  });

  it('one that never answered stays chosen under the name it was picked by, also after a new start', async () => {
    render(FoldersScreen);
    through = async (url) => {
      if (listing(SECOND)(url) && url.includes('nextPageToken') && get(folderScans)[SECOND] !== undefined) throw new TypeError('Failed to fetch');
    };
    await choose('More books');
    await vi.waitFor(() => expect(row('More books')).toHaveTextContent("Bard couldn't read this folder just now."));
    expect(row('More books')).not.toHaveTextContent('No books');
    expect(await app.ctx.local.get('library-folder-names')).toEqual({ [SECOND]: 'More books' });
    through = null;
    await press('Try again with More books');
    await vi.waitFor(() => expect(row('More books')).toHaveTextContent('1 audiobook'));
  });

  it('without a name to go by it is a folder in Google Drive, and one never found has no books that stay', async () => {
    await app.ctx.services.addLibraryFolder('f-nowhere');
    render(FoldersScreen);
    expect(row('A folder in Google Drive')).toHaveTextContent("This folder can't be found in Drive.");
    expect(row('A folder in Google Drive')).not.toHaveTextContent('stay listed');
  });

  it('one that nobody has tried to read yet is not said to have failed', () => {
    settings.update((all) => ({ ...all, libraryRootIds: [ids.root, SECOND] })); // from another device
    render(FoldersScreen);
    expect(row('A folder in Google Drive')).toHaveTextContent('Not scanned yet');
    expect(row('A folder in Google Drive')).not.toHaveTextContent("couldn't");
  });
});
