<script lang="ts">
  /**
   * Books from this device to the listener's Drive: once at the app root. It says what Google is asked for before it is
   * asked, then which books came, and how far they are. Files can be dropped anywhere on the window.
   */
  import { onMount } from 'svelte';
  import type { AddJob } from '../../app/adding';
  import { sortIncoming, type NewBook } from '../../core/library/adding';
  import { addBrought, addJobs, addOpen, allowAdding, bring, brought, cameBack, fromDrop, fromFile, isUnderWay, leaveBrought, TROUBLES } from '../addBooks';
  import { dropLeftStep, historyStep } from '../historyStep';
  import { describeFolderError, describeSignInError } from '../signInErrors';
  import { authState, formatBytes, getAppContext, libraryFolders } from '../stores/app';
  import Icon from '../icons/Icon.svelte';
  import Sheet from './Sheet.svelte';

  /** `canDrop`: not over the reader, nor before there is a library. */
  let { canDrop }: { canDrop: boolean } = $props();

  const OWN_FOLDER = 'Bard';

  const ctx = getAppContext()!;
  const adding = ctx.adding!;

  /** Whether Google lets Bard add files; null until it is known. */
  let may = $state<boolean | null>(null);
  /** The library folders that take new files; null until it is known. */
  let targets = $state.raw<Array<{ id: string; name: string }> | null>(null);
  let targetId = $state('');
  let busy = $state(false);
  let error = $state('');
  let apart = $state(false);
  /** By the first file of a book: another name for its folder. */
  let titles = $state<Record<string, string>>({});
  let input = $state<HTMLInputElement>();
  const canPoint = matchMedia('(hover: hover) and (pointer: fine)').matches;

  const sorted = $derived(sortIncoming($brought, { apart }));
  const keyOf = (b: NewBook): string => [...b.files[0]!.file.folders, b.files[0]!.file.name].join('/');
  const sizeOf = (b: NewBook): number => b.files.reduce((sum, { file }) => sum + file.size, 0);
  const titleOf = (b: NewBook): string => titles[keyOf(b)] ?? b.title;
  const percentOf = (j: AddJob): number => Math.floor((100 * j.bytesDone) / Math.max(1, j.bytesTotal));
  const isReady = $derived(sorted.books.length > 0 && targetId !== '' && sorted.books.every((b) => titleOf(b).trim() !== ''));
  const isAdding = $derived($addJobs.some(isUnderWay));

  $effect(() => {
    if (!$addOpen) return;
    void $authState;
    void look();
  });

  async function look(): Promise<void> {
    error = '';
    may = await ctx.auth.mayAdd().catch(() => false);
    if (may) await findTargets();
  }

  async function findTargets(): Promise<void> {
    error = '';
    targets = null;
    try {
      const folders = $libraryFolders.map(({ id, name }) => ({ id, name }));
      const takes = await Promise.all(folders.map(({ id }) => ctx.drive.mayAddTo(id).catch((e: unknown) => gone(e))));
      targets = folders.filter((_, i) => takes[i]);
      if (!targets.some(({ id }) => id === targetId)) targetId = targets[0]?.id ?? '';
    } catch (e) {
      error = describeFolderError(e, "Couldn't look at your library folders.").message;
    }
  }
  /** A folder that isn't there takes nothing; without an answer nothing is known. */
  function gone(e: unknown): boolean {
    if (e instanceof Error && 'status' in e && (e.status === 404 || e.status === 403)) return false;
    throw e;
  }

  async function allow(): Promise<void> {
    busy = true;
    error = '';
    try {
      await allowAdding(ctx); // the page starts anew
    } catch (e) {
      error = describeSignInError(e instanceof Error ? e.message : String(e)).message;
    }
    busy = false;
  }

  async function makeFolder(): Promise<void> {
    busy = true;
    error = '';
    try {
      const id = await ctx.drive.createFolder(OWN_FOLDER, 'root');
      await new Promise<void>((resolve, reject) => {
        ctx.services.addLibraryFolder(id, { name: OWN_FOLDER, onChosen: resolve }).then(() => resolve(), reject);
      });
      targets = [{ id, name: OWN_FOLDER }];
      targetId = id;
    } catch (e) {
      error = describeFolderError(e, "Couldn't make the folder.").message;
    }
    busy = false;
  }

  function choose(): void {
    bring([...(input?.files ?? [])].map((f) => fromFile(f)));
    if (input) input.value = ''; // the same file can be chosen again
  }

  function leaveOut(book: NewBook): void {
    const out = new Set(book.files.map(({ file }) => file));
    brought.update((all) => all.filter((f) => !out.has(f)));
  }

  function add(): void {
    const books = sorted.books.map((b) => ({ ...b, title: titleOf(b).trim() }));
    titles = {};
    apart = false;
    addBrought(adding, books, targetId);
  }

  function close(): void {
    addOpen.set(false);
    cameBack.set(false);
    leaveBrought();
    titles = {};
    apart = false;
    if (!isAdding) adding.clear();
  }

  onMount(() => {
    if (!$addOpen) dropLeftStep('addBooks');
  });
  $effect(() => ($addOpen ? historyStep('addBooks', close) : undefined));

  // ------------------------------------------------------------------ dropped on the window

  let over = $state(false);
  const hasFiles = (e: DragEvent): boolean => !e.defaultPrevented && !!e.dataTransfer?.types.includes('Files');
  function onDragOver(e: DragEvent): void {
    if (!hasFiles(e)) return;
    e.preventDefault(); // or the browser opens the file in place of Bard
    over = canDrop && $authState !== 'signed-out';
    e.dataTransfer!.dropEffect = over ? 'copy' : 'none';
  }
  async function onDrop(e: DragEvent): Promise<void> {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const takes = over;
    over = false;
    if (!takes) return;
    const files = await fromDrop(e.dataTransfer!);
    if (files.length === 0) return;
    bring(files);
    addOpen.set(true);
  }
</script>

<!-- It leaves the window when it goes to nothing. -->
<svelte:window ondragover={onDragOver} ondrop={onDrop} ondragleave={(e) => { if (!e.relatedTarget) over = false; }} />

{#if over}
  <div class="drop-here" aria-hidden="true"><p><Icon name="plus" size={28} />Drop to add to your Drive</p></div>
{/if}

<Sheet open={$addOpen} title="Add books" side onClose={close}>
  <div class="add-books-sheet">
    {#if $addJobs.length > 0}
      <section aria-label="On the way to Drive">
        <ul>
          {#each $addJobs as job (job.id)}
            <li>
              <div class="about">
                <strong>{job.title}</strong>
                {#if job.state === 'adding'}
                  <div class="bar" role="progressbar" aria-label={job.title} aria-valuemin="0" aria-valuemax="100" aria-valuenow={percentOf(job)}><span style:width={`${percentOf(job)}%`}></span></div>
                  <small>{formatBytes(job.bytesDone)} of {formatBytes(job.bytesTotal)}</small>
                {:else if job.state === 'error'}
                  <small class="problem" role="alert">{TROUBLES[job.trouble ?? 'failed']}</small>
                {:else}
                  <small>{job.state === 'waiting' ? 'Waiting' : job.state === 'done' ? 'Added. It shows in your library soon.' : 'It was in your Drive already.'}</small>
                {/if}
              </div>
              {#if job.state === 'error'}<button class="pill" aria-label={`Try again with ${job.title}`} onclick={() => adding.retry(job.id)}>Try again</button>{/if}
              {#if isUnderWay(job) || job.state === 'error'}
                <button class="round" aria-label={`Stop adding ${job.title}`} onclick={() => adding.cancel(job.id)}><Icon name="close" size={18} /></button>
              {:else}<span class="round done"><Icon name="check" size={18} /></span>{/if}
            </li>
          {/each}
        </ul>
        {#if isAdding}<p class="dim after">Keep Bard open until this is done. You can go on listening and reading meanwhile.</p>{/if}
      </section>
    {/if}

    {#if may === null}
      <p class="dim" role="status">One moment…</p>
    {:else if !may}
      <h3>Bard needs one more permission</h3>
      <p>So far, Bard can only read your Drive. To put books there, it asks Google for this:</p>
      <ul class="points">
        <li><strong>Allowed:</strong> add new files and folders, and change or delete the ones Bard added.</li>
        <li><strong>Not allowed:</strong> change or delete anything else in your Drive.</li>
      </ul>
      {#if $cameBack}<p class="problem" role="alert">Google didn't give this permission. If its page shows boxes, tick all of them.</p>{/if}
      <p class="dim">You sign in with Google once more, and Bard starts again.{$brought.length > 0 && !ctx.sharedFiles ? ' Then choose or drop your files again.' : ''}</p>
      <div class="acts"><button class="primary" disabled={busy} onclick={() => void allow()}>Allow adding books</button></div>
    {:else if targets === null}
      {#if !error}<p class="dim" role="status">Looking at your library folders…</p>{:else}<div class="acts"><button onclick={() => void findTargets()}>Try again</button></div>{/if}
    {:else if targets.length === 0}
      <h3>Bard can't add to your library folder</h3>
      <p>Google doesn't let Bard put files there. Bard can make a new folder, “{OWN_FOLDER}”, in My Drive for the books you add, and show its books in your library too.</p>
      <div class="acts"><button class="primary" disabled={busy} onclick={() => void makeFolder()}>Make the folder</button></div>
    {:else}
      {#if sorted.books.length > 0}
        <ul>
          {#each sorted.books as book (keyOf(book))}
            <li>
              <div class="about">
                {#if book.folder}
                  <input type="text" aria-label="Title" value={titleOf(book)} oninput={(e) => (titles[keyOf(book)] = e.currentTarget.value)} />
                {:else}<strong>{book.title}</strong>{/if}
                <small>{book.files.length > 1 ? `${book.files.length} files · ` : ''}{formatBytes(sizeOf(book))}</small>
              </div>
              <button class="round" aria-label={`Leave out ${titleOf(book)}`} onclick={() => leaveOut(book)}><Icon name="close" size={18} /></button>
            </li>
          {/each}
        </ul>
        {#if sorted.isGuess}
          <label class="set-check"><input type="checkbox" bind:checked={apart} /><span>Each audio file is a book of its own</span></label>
        {/if}
        {#if targets.length > 1}
          <label class="set-row"><span>Library folder</span>
            <select bind:value={targetId}>{#each targets as t (t.id)}<option value={t.id}>{t.name}</option>{/each}</select>
          </label>
        {:else}<p class="dim">They go to “{targets[0]!.name}” in your Drive.</p>{/if}
      {:else if $brought.length === 0 && $addJobs.length === 0}
        <p>Choose audiobooks or ebooks on this device. Bard puts them in your Drive, so they show up on all your devices.</p>
        {#if canPoint}<p class="dim">You can also drop files or whole folders on Bard's window.</p>{/if}
      {/if}
      {#if sorted.skipped > 0}
        <p class="dim" role="status">{sorted.skipped === 1 ? "1 file isn't" : `${sorted.skipped} files aren't`} part of a book and stay{sorted.skipped === 1 ? 's' : ''} out. Bard takes .m4b, .m4a, .mp3 and other audio, and .epub.</p>
      {/if}
      <div class="acts">
        {#if sorted.books.length > 0}<button class="primary" disabled={!isReady} onclick={add}>Add to Drive</button>{/if}
        <button class={{ primary: sorted.books.length === 0 }} onclick={() => input?.click()}>{$brought.length > 0 ? 'Choose more files' : 'Choose files'}</button>
      </div>
      <!-- No `accept`: phones grey out .m4b then. -->
      <input type="file" multiple hidden bind:this={input} onchange={choose} />
    {/if}
    {#if error}<p class="problem" role="alert">{error}</p>{/if}
  </div>
</Sheet>

<style>
  .add-books-sheet {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding-bottom: 12px;
    line-height: 1.5;
  }
  h3,
  p,
  ul {
    margin: 0;
  }
  ul {
    padding: 0;
    list-style: none;
  }
  .points {
    display: grid;
    gap: 8px;
  }
  .dim,
  small {
    font-size: 14px;
    color: var(--text-dim);
  }
  .after {
    padding-top: 12px;
  }
  .problem {
    color: #ff9d9d;
  }
  li:not(.points li) {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 60px;
    border-bottom: 1px solid var(--glass-border);
  }
  .about {
    display: grid;
    flex: 1;
    gap: 4px;
    min-width: 0;
    padding: 8px 0;
    overflow-wrap: anywhere;
  }
  .about input {
    width: 100%;
  }
  .round {
    display: grid;
    flex: none;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    background: none;
    color: var(--text-dim);
  }
  .round.done {
    color: var(--accent);
  }
  .pill {
    min-height: 44px;
  }
  .bar {
    height: 4px;
    overflow: hidden;
    border-radius: 2px;
    background: var(--glass-strong);
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  .acts button {
    min-height: 44px;
    border-radius: 999px;
  }
  .drop-here {
    position: fixed;
    z-index: 200;
    inset: 12px;
    display: grid;
    place-items: center;
    border: 2px dashed var(--accent);
    border-radius: 24px;
    background: color-mix(in srgb, var(--surface-solid) 88%, transparent);
    pointer-events: none;
  }
  .drop-here p {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 20px;
    font-weight: 600;
  }
</style>
