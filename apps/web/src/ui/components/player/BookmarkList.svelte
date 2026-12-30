<script lang="ts">
  // Plan 1.3 Task 7: the bookmark list shared by the player's bookmark sheet
  // and the desktop chapter drawer. Loads on mount; adding, note editing, jumping and
  // deleting all go through the app services.
  import {
    bookmarksRev,
    controllerState,
    formatClock,
    getAppContext,
    indexEntries,
    placeMs,
    type Bookmark,
  } from '../../stores/app';
  import { clockText, drawnState } from '../../stores/drawnState';

  const ctx = getAppContext();
  const st = $derived($controllerState);
  // The controller pushes a fresh state object every playback tick; deriveds
  // that read `st` re-run per tick. The load effect below tracks only this
  // primitive (Task 7 review), so ticks never reload the list.
  const bookId = $derived($controllerState?.bookId);
  const entry = $derived(bookId ? $indexEntries[bookId] : undefined);
  const chapters = $derived(entry?.chapters ?? []);

  let bookmarks = $state<Bookmark[]>([]);
  /** Plan 1.2 Task 9 (M4): the bookmark whose note is being edited, and its draft. */
  let editing = $state<string | null>(null);
  let noteDraft = $state('');

  const sortedBookmarks = $derived(
    bookmarks
      .filter((b) => !b.deleted)
      .map((b) => ({ ...b, atMs: entry?.ebook && ctx ? ctx.controller.msOf(b) : placeMs(b, entry?.parts) }))
      .sort((a, b) => a.atMs - b.atMs),
  );

  $effect(() => {
    // Plan 1.3 Task 7: `bookmarksRev` reloads this list when a bookmark is
    // added anywhere else (the tool row's Mark button) — the services hold no
    // shared list, so a mounted list would otherwise go stale. The trigger is
    // `bookId` alone: reading `st` here would re-run the effect on every
    // controller tick and reload (an uncached Drive GET plus two IndexedDB
    // writes) per tick — the Task 7 review's Important finding.
    void $bookmarksRev;
    if (bookId) void loadBookmarks();
  });

  async function loadBookmarks(): Promise<void> {
    if (!ctx || !bookId) return;
    try {
      bookmarks = await ctx.services.loadBookmarks(bookId);
    } catch {
      bookmarks = [];
    }
  }

  async function addBookmark(): Promise<void> {
    if (!ctx || !st?.bookId) return;
    bookmarks = await ctx.services.addBookmark(st.bookId, st.bookMs);
    // Any other mounted list reloads.
    bookmarksRev.update((n) => n + 1);
  }

  function startEdit(bm: Bookmark): void {
    editing = bm.id;
    noteDraft = bm.note ?? '';
  }

  async function saveNote(bm: Bookmark): Promise<void> {
    if (!ctx || !st?.bookId) return;
    const note = noteDraft;
    editing = null;
    bookmarks = await ctx.services.editBookmark(st.bookId, bm.id, note);
  }

  async function deleteBookmark(bm: Bookmark): Promise<void> {
    if (!ctx || !st?.bookId) return;
    bookmarks = bookmarks.filter((b) => b.id !== bm.id);
    bookmarks = await ctx.services.deleteBookmark(st.bookId, bm.id);
  }

  function jumpTo(bm: Bookmark): void {
    // m12: a seek keeps playing and respects the decision gate (never a reload).
    void ctx?.jumps.by(() => ctx.controller.seekPlace(bm));
  }

  function chapterAt(ms: number): string {
    let title = '';
    for (const c of chapters) if (c.startMs <= ms) title = c.title;
    return title;
  }
</script>

<div class="bm-add">
  <button class="bm-add-now" onclick={() => void addBookmark()}>＋ Add at {$clockText($drawnState?.bookMs ?? 0)}</button>
</div>
{#if sortedBookmarks.length === 0}
  <p class="notice">No bookmarks yet.</p>
{:else}
  <ul class="bm-list">
    {#each sortedBookmarks as bm (bm.id)}
      <li class="bm-list-item">
        <button class="bm-jump" onclick={() => jumpTo(bm)}>
          {formatClock(bm.atMs)} · {chapterAt(bm.atMs)}{bm.note ? ` '${bm.note}'` : ''}
        </button>
        {#if editing === bm.id}
          <input type="text" aria-label="Bookmark note" bind:value={noteDraft} />
          <button onclick={() => void saveNote(bm)}>Save note</button>
        {:else}
          <button class="bm-edit" onclick={() => startEdit(bm)}>Edit note</button>
        {/if}
        <button class="bm-del" aria-label="Delete bookmark" onclick={() => void deleteBookmark(bm)}>
          Delete
        </button>
      </li>
    {/each}
  </ul>
{/if}