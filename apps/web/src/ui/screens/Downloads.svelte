<script lang="ts">
  /**
   * Downloads screen (plan Task 17): per-book sizes from
   * `downloads.usage()`, the total against the storage quota, remove
   * buttons, and the "Delete downloads when finished" toggle (the
   * controller's finish hook then drops the download — see `createAutoDelete`).
   */
  import type { DownloadsFolder } from '../../platform/types';
  import { onMount } from 'svelte';
  import {
    downloadStates,
    formatBytes,
    getAppContext,
    indexEntries,
    keptByItself,
    library,
    pairedBooks,
    platformHas,
    settings,
    type Settings,
  } from '../stores/app';
  import { keepCurrentDownloaded } from '../stores/playerPrefs';
  import LibraryHead from '../components/LibraryHead.svelte';
  import { isIOSWeb } from '../../platform/web/ios';

  // Plan 1.2 Task 12 (H3, L11): in-progress and failed downloads from the
  // live status, completed ones with Remove, and an honest storage line.

  const ctx = getAppContext();

  interface Usage {
    perBook: Record<string, number>;
    totalBytes: number;
    quotaBytes: number | null;
  }

  let usage = $state<Usage | null>(null);

  async function load(): Promise<void> {
    if (!ctx) return;
    try {
      usage = await ctx.downloads.usage();
    } catch {
      usage = { perBook: {}, totalBytes: 0, quotaBytes: null };
    }
  }

  // Plan 2.2: only on Windows.
  let folder = $state<DownloadsFolder | null>(null);
  let folderProblem = $state(false);
  async function chooseFolder(): Promise<void> {
    folderProblem = false;
    try {
      folder = (await ctx?.desktop?.chooseDownloadsFolder()) ?? folder;
      await load(); // another disk has other room
    } catch {
      folderProblem = true;
    }
  }

  onMount(() => {
    void load();
    void ctx?.desktop?.downloadsFolder().then((f) => (folder = f), () => {});
  });

  function titleOf(bookId: string): string {
    return $library.books[bookId]?.title ?? bookId;
  }

  /** Of a book that has a narration too: otherwise it goes without saying. */
  function isTextOnly(bookId: string): boolean {
    const s = $downloadStates[bookId];
    return s?.state === 'done' && !!s.textOnly && !!$indexEntries[bookId]?.ebook?.narrated;
  }

  function totalLabel(): string {
    if (!usage) return '…';
    const available = usage.quotaBytes !== null ? ` of about ${formatBytes(usage.quotaBytes)} available` : '';
    return `Using ${formatBytes(usage.totalBytes)}${available}`;
  }

  /** The audiobook of an ebook that is here too: the ebook's line says it all. */
  const isVoice = (id: string): boolean => [...$pairedBooks].some(([ebook, audio]) => audio === id && ($downloadStates[ebook]?.state ?? 'none') !== 'none');
  const active = $derived(
    Object.entries($downloadStates).filter(([id, s]) => (s.state === 'downloading' || s.state === 'error') && !isVoice(id)),
  );
  const activeIds = $derived(new Set(active.map(([id]) => id)));
  const completed = $derived(usage ? Object.entries(usage.perBook).filter(([id]) => !activeIds.has(id)) : []);
  const ios = isIOSWeb();

  // A finished download moves to the completed list.
  let lastDone = '';
  $effect(() => {
    const done = Object.entries($downloadStates)
      .filter(([, s]) => s.state === 'done' || s.state === 'none')
      .map(([id, s]) => `${id}:${s.state}`)
      .join(',');
    if (done !== lastDone) {
      lastDone = done;
      void load();
    }
  });

  function pct(done: number, total: number): number {
    return total > 0 ? Math.floor((done / total) * 100) : 0;
  }

  // Plan 3.2: Android gives these, and Windows all but the Wi-Fi.
  const WAITS = { wifi: 'Waiting for Wi-Fi', connection: 'Waiting for a connection', turn: 'Waiting' };
  const WHY = {
    full: `Not enough room on this ${$platformHas.phoneSettings ? 'phone' : 'device'}`,
    signin: 'Sign in again, then retry',
    gone: 'This file is no longer in Drive',
    changed: 'This file changed in Drive. Refresh your library, then retry',
  };

  function retry(bookId: string): void {
    const book = $library.books[bookId];
    if (!ctx || !book) return;
    void ctx.downloads.download(book).catch(() => {});
  }

  async function remove(bookId: string): Promise<void> {
    if (!ctx) return;
    try {
      await ctx.downloads.remove(bookId);
    } finally {
      await load();
    }
  }

  function persist(patch: Partial<Settings>): void {
    if (!ctx) return;
    void ctx.persistSettings({ ...$settings, ...patch });
  }
</script>

<main class="downloads-screen">
  <LibraryHead current="downloads" title="Downloads" />

  <p class="dl-total">{totalLabel()}</p>
  {#if ios}
    <p class="notice">Safari may clear downloads when storage is low.</p>
  {/if}

  {#if active.length > 0}
    <ul class="dl-list">
      {#each active as [bookId, s] (bookId)}
        <li class={['dl-row', ($platformHas.phoneSettings || $platformHas.desktop) && 'dl-said']}>
          <span class="dl-title">{titleOf(bookId)}</span>
          {#if s.state === 'downloading'}
            <span class="dl-size">{formatBytes(s.bytesDone)} of {formatBytes(s.bytesTotal)} · {s.waits ? WAITS[s.waits] : `${pct(s.bytesDone, s.bytesTotal)}%`}</span>
            <button class="dl-remove" onclick={() => ctx?.downloads.cancel(bookId)}>Cancel</button>
          {:else}
            <span class="dl-size dl-error">{s.state === 'error' && s.why ? WHY[s.why] : 'Download failed'}</span>
            <span class="dl-actions">
              <button class="dl-remove" onclick={() => retry(bookId)}>Retry</button>
              <!-- What is there of it stays on the phone, for the retry. -->
              {#if $platformHas.phoneSettings || $platformHas.desktop || $library.books[bookId]?.epub}
                <button class="dl-remove" onclick={() => ctx?.downloads.cancel(bookId)}>Cancel</button>
              {/if}
            </span>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if usage && completed.length === 0 && active.length === 0}
    <p class="notice">No downloads yet. Download a book from its menu to have it offline.</p>
  {:else if usage}
    <ul class="dl-list">
      {#each completed as [bookId, bytes] (bookId)}
        <li class="dl-row">
          <span class="dl-title">{titleOf(bookId)}{#if $keptByItself.has(bookId)}<small class="dl-by">Added by Bard</small>{/if}</span>
          <span class="dl-size">{formatBytes(bytes)}{isTextOnly(bookId) ? ' · Text only' : ''}</span>
          <button
            class="dl-remove"
            aria-label={`Remove ${titleOf(bookId)}`}
            onclick={() => void remove(bookId)}
          >
            Remove
          </button>
        </li>
      {/each}
    </ul>
  {/if}

  {#if $platformHas.phoneSettings}
    <p class="set-note">Downloads are removed if you uninstall Bard.</p>
  {/if}

  {#if folder}
    <div class="dl-row dl-said">
      <span class="dl-title">Downloads folder</span>
      <span class="dl-size">{folder.path}</span>
      <button onclick={() => void chooseFolder()}>Change…</button>
    </div>
    {#if folder.left}
      <p class="notice error" role="alert">{folder.left === 1 ? 'One book' : `${folder.left} books`} couldn't move to this folder: there is no room, or the old folder can't be reached. Bard tries again when you choose a folder, or start Bard anew.</p>
    {:else}
      <p class="set-note">Books that are here already move to a new folder by themselves.</p>
    {/if}
    {#if folderProblem}<p class="notice error" role="alert">Bard can't keep books in that folder. Choose another one.</p>{/if}
  {/if}

  <label class="set-check dl-autodelete">
    <input type="checkbox" checked={$keepCurrentDownloaded} onchange={(e) => keepCurrentDownloaded.set(e.currentTarget.checked)} />
    <span>Keep the books you're in the middle of downloaded</span>
  </label>
  <p class="set-note">
    Up to five, the last used first{$platformHas.phoneSettings ? ', and only on Wi-Fi' : ''}. Bard removes them again after you finish them. What you download yourself stays.{$platformHas.phoneSettings || $platformHas.desktop ? '' : " A browser may not tell Bard whether you're on Wi-Fi or mobile data."}
  </p>

  <label class="set-check">
    <input
      type="checkbox"
      checked={$settings.autoDeleteFinished}
      onchange={(e) => persist({ autoDeleteFinished: e.currentTarget.checked })}
    />
    <span>Delete downloads when finished</span>
  </label>
</main>