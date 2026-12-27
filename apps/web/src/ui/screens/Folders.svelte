<script lang="ts">
  /**
   * Settings › Library folders (plan 4.1 Task 7): the folders Bard looks for books in, and the picker to add one.
   * Each folder gone into in the picker is a step of the browser's history, which holds the path: so Back, also the
   * browser's, leads out of it one by one, and a page loaded again is where it was.
   */
  import { onMount, tick } from 'svelte';
  import { authState, folderProblems, folderScans, getAppContext, indexEntries, library, libraryFolders, libraryStatus } from '../stores/app';
  import { folderCounts } from '../libraryView';
  import { openLayer } from '../openLayers';
  import { goBack } from '../stores/layout';
  import FolderPicker, { START, type PickedFolder } from '../components/FolderPicker.svelte';
  import Icon from '../icons/Icon.svelte';

  const REMOVE_NOTE =
    'Removing a folder only hides its books in Bard. Nothing changes in Drive, and your place in each book is kept.';

  type Path = readonly PickedFolder[];
  const kept = (): Path | null => (history.state as { folderPath?: Path } | null)?.folderPath ?? null;

  const services = getAppContext()?.services;
  /** Null while the picker is closed. */
  let path = $state.raw<Path | null>(kept());
  const picking = $derived(path !== null);
  /** Why no folder can be added now. */
  let refusal = $state('');
  /** What came of the last choice, when it changed nothing. */
  let note = $state('');
  let heading = $state<HTMLElement>();
  let addButton = $state<HTMLElement>();

  const rows = $derived(
    $libraryFolders.map(({ id, name, root }) => {
      const scanned = $folderScans[id];
      const scanning = scanned !== undefined || (!root && $libraryStatus === 'refreshing');
      // The first refresh can fail as a whole: then nothing is told of each folder.
      const why = scanning ? undefined : ($folderProblems[id] ?? (!root && $libraryStatus === 'error' ? 'later' : undefined));
      const outer = root?.inside && $libraryFolders.find((f) => f.id === root.inside)?.name;
      return {
        id,
        name,
        where: outer ? `Inside “${outer}”` : root?.location,
        // The books of an outer folder may be made of what is in this one.
        books: root && !(outer && root.bookIds.length === 0) ? folderCounts({ library: $library, index: $indexEntries }, root.bookIds) : '',
        scan: scanning ? `Scanning…${scanned ? ` ${scanned} ${scanned === 1 ? 'folder' : 'folders'}` : ''}` : '',
        waits: !root && !scanning && !why,
        problem:
          why === 'gone'
            ? `This folder can't be found in Drive.${root ? ' Its books stay listed.' : ''}`
            : why && "Bard couldn't read this folder just now.",
      };
    }),
  );

  /** For screen readers: what is scanned, without its count, and then what came of it. */
  let lastScanned = $state('');
  $effect(() => {
    lastScanned = Object.keys($folderScans).at(-1) ?? lastScanned;
  });
  const said = $derived.by(() => {
    if (note) return note;
    const row = rows.find((r) => r.id === lastScanned);
    if (!row) return '';
    return row.scan ? `Scanning “${row.name}”` : `${row.name}: ${row.problem ?? (row.books || row.where || '')}`;
  });

  // ------------------------------------------------------------------ the picker

  /** Set until the browser has gone back: a second press must not take it further. */
  let going = false;
  function goUp(steps: number): void {
    if (going) return;
    going = true;
    history.go(-steps);
  }
  function go(to: Path): void {
    const steps = (path?.length ?? 0) - to.length;
    if (steps > 0) return goUp(steps);
    history.pushState({ folderPath: to }, '');
    path = to;
  }
  function onPopState(): void {
    going = false;
    path = kept();
  }
  // In a folder further in, the picker has a layer of its own.
  $effect(() => (path?.length === 1 ? openLayer(() => goUp(1)) : undefined));

  function add(): void {
    refusal =
      navigator.onLine === false
        ? "You're offline. Connect to the internet to add a folder."
        : $authState !== 'signed-in'
          ? 'Your Google session expired. Sign in again to add a folder.'
          : '';
    note = '';
    if (!refusal) go(START);
  }

  /** Until the folder is chosen. The scan goes on by itself, and shows in the list. */
  async function pick(id: string, name: string): Promise<void> {
    const isNew = await new Promise<boolean>((resolve, reject) => {
      services?.addLibraryFolder(id, { name, onChosen: () => resolve(true) }).then(resolve, reject);
    });
    if (!isNew) note = `“${name}” is in your library already.`;
    const open = kept();
    if (open) goUp(open.length);
  }

  function back(): void {
    if (path) goUp(1);
    else goBack('#/settings');
  }

  // ------------------------------------------------------------------ focus

  let wasPicking: boolean | null = null;
  $effect(() => {
    if (picking === wasPicking) return;
    const closed = wasPicking === true;
    wasPicking = picking;
    if (closed) void tick().then(() => addButton?.focus());
    else {
      window.scrollTo(0, 0);
      heading?.focus({ preventScroll: true });
    }
  });

  onMount(() => {
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  });

  // ------------------------------------------------------------------ the rows

  async function remove(id: string, name: string): Promise<void> {
    if (!window.confirm(`Remove “${name}”?\n\n${REMOVE_NOTE}`)) return;
    note = '';
    void services?.removeLibraryFolder(id).catch(() => {});
    await tick();
    addButton?.focus();
  }

  function tryAgain(id: string, pressed: HTMLElement): void {
    note = '';
    // It goes while the folder is scanned; its row stays.
    pressed.closest('li')?.querySelector<HTMLElement>('.folder-name')?.focus({ preventScroll: true });
    void services?.scanLibraryFolder(id);
  }
</script>

<svelte:window ononline={() => (refusal = '')} />

<main class="folders-screen">
  <button class="back" onclick={back}><Icon name="chevron-left" size={16} /> Back</button>
  <h1 bind:this={heading} tabindex="-1">{picking ? 'Add a folder' : 'Library folders'}</h1>
  <p class="visually-hidden" role="status">{said}</p>
  {#if path}
    <FolderPicker {path} onGo={go} onPick={pick} />
  {:else}
    <p class="dim">Bard looks for books in these Google Drive folders and everything inside them.</p>
    <ul class="chosen">
      {#each rows as row (row.id)}
        <li>
          <span class="picture"><Icon name="folder" size={26} /></span>
          <div class="about">
            <div class="folder-name" tabindex="-1">{row.name}</div>
            {#if row.where}<div>{row.where}</div>{/if}
            {#if row.scan}<div>{row.scan}</div>{:else if row.books}<div>{row.books}</div>{:else if row.waits}<div>Not scanned yet</div>{/if}
            {#if row.problem}
              <div class="problem">{row.problem}</div>
              <button aria-label={`Try again with ${row.name}`} onclick={(e) => tryAgain(row.id, e.currentTarget)}>Try again</button>
            {/if}
          </div>
          {#if rows.length > 1}
            <button class="remove" aria-label={`Remove ${row.name}`} onclick={() => void remove(row.id, row.name)}><Icon name="close" size={22} /></button>
          {/if}
        </li>
      {/each}
    </ul>
    <button class="add" bind:this={addButton} onclick={add}><Icon name="folder" size={21} />Add a folder</button>
    <!-- `said` tells it to screen readers. -->
    {#if note}<p class="notice" aria-hidden="true">{note}</p>{/if}
    {#if refusal}<p class="notice error" role="alert">{refusal}</p>{/if}
    <p class="dim note">{REMOVE_NOTE}</p>
  {/if}
</main>

<style>
  .folders-screen {
    max-width: 560px;
  }
  .back {
    margin-left: -12px;
    background: none;
  }
  h1 {
    margin: 0 0 8px;
  }
  h1:focus {
    outline: none;
    box-shadow: none;
  }
  .dim {
    margin: 0 0 14px;
    font-size: 15px;
    line-height: 1.5;
    color: var(--text-dim);
  }
  .note {
    margin: 0;
    font-size: 14px;
  }
  .chosen {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .chosen li {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 12px 0;
    border-bottom: 1px solid var(--glass-border);
  }
  .picture {
    display: flex;
    color: var(--accent);
  }
  .about {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: 14px;
    line-height: 1.45;
    color: var(--text-dim);
  }
  .folder-name {
    font-size: 17px;
    font-weight: 500;
    color: var(--text);
  }
  .problem {
    color: #ff9d9d;
  }
  .about button {
    min-height: 44px;
    margin-top: 8px;
    color: var(--text);
  }
  .remove {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    background: none;
    color: var(--text-dim);
  }
  .add {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 100%;
    min-height: 50px;
    margin: 22px 0 14px;
    border-radius: 25px;
    background: var(--accent);
    color: var(--tint-accent-on);
    font-weight: 600;
  }
</style>
