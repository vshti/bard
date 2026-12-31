<script lang="ts">
  /** Before a book's own files leave Drive: what goes, and how it can come back. Where Bard may not do it, the way to it in Drive. */
  import { onMount, tick } from 'svelte';
  import type { RemovalPlan } from '../../app/removing';
  import { allowAdding, cameBack } from '../addBooks';
  import { historyStep } from '../historyStep';
  import { describeFolderError, describeSignInError } from '../signInErrors';
  import { deleteOf, downloadedIds, formatBytes, getAppContext, library, severalDone } from '../stores/app';
  import Sheet from './Sheet.svelte';

  let { bookId }: { bookId: string } = $props();

  const ctx = getAppContext()!;
  const removing = ctx.removing!;
  // It stays what it was when it leaves the library.
  // svelte-ignore state_referenced_locally
  let book = $state($library.books[bookId]);
  let plan = $state<RemovalPlan | null>(null);
  let may = $state(false);
  let busy = $state(false);
  let error = $state('');
  const returned = $cameBack;

  const SHOWN = 5;
  const others = $derived(plan?.others ?? []);

  async function look(): Promise<void> {
    error = '';
    plan = null;
    if (!book) return;
    try {
      const [found, allowed] = await Promise.all([removing.plan(book), ctx.auth.mayAdd()]);
      may = allowed;
      plan = found;
      if (found.way === 'gone') void ctx.refreshLibrary().catch(() => {});
    } catch (e) {
      error = describeFolderError(e, "Couldn't look at this book in your Drive.").message;
    }
  }

  async function remove(): Promise<void> {
    if (!plan || !book || busy) return;
    const [gone, what] = [book, plan];
    busy = true;
    error = '';
    try {
      await removing.remove(gone, what);
      close();
      await tick();
      severalDone.set({ text: `${gone.title} is in the trash of your Google Drive`, undo: () => removing.restore(gone, what) });
    } catch (e) {
      const isRefused = e instanceof Error && 'status' in e && (e.status === 403 || e.status === 404);
      if (isRefused) plan = { ...what, way: 'drive' };
      else error = describeFolderError(e, "Couldn't move all of it to the trash. Try again.").message;
    }
    busy = false;
  }

  async function allow(): Promise<void> {
    busy = true;
    error = '';
    try {
      await allowAdding(ctx, bookId); // the page starts anew
    } catch (e) {
      error = describeSignInError(e instanceof Error ? e.message : String(e)).message;
    }
    busy = false;
  }

  function close(): void {
    cameBack.set(false);
    deleteOf.set(null);
  }

  // After Google's page the library may still be on its way.
  $effect(() => {
    if (!book && $library.books[bookId]) {
      book = $library.books[bookId];
      void look();
    }
  });
  onMount(() => {
    void look();
    return historyStep('deleteBook', close);
  });
</script>

<Sheet open title="Delete from Google Drive" onClose={close}>
  <div class="delete-book">
    {#if book}<h3>{book.title}</h3>{/if}
    {#if !plan}
      {#if !error}<p class="dim" role="status">Looking at the book in your Drive…</p>{:else}<div class="acts"><button onclick={() => void look()}>Try again</button></div>{/if}
    {:else if plan.way === 'gone'}
      <p>It isn't in your Drive any more. It leaves your library soon.</p>
    {:else if plan.way === 'linked'}
      <p>Your library has only a shortcut to this book. Delete the shortcut, or the book itself, in Google Drive.</p>
    {:else if plan.way === 'others'}
      <p>This book belongs to somebody else, so only they can delete it. You can hide it from Bard instead.</p>
    {:else if plan.way === 'drive'}
      <p>Bard didn't add this book, so Google doesn't let Bard delete it. You can do that in Google Drive:</p>
      <p>Open it, {plan.folder === null ? 'then move its files to the trash' : `then move the folder “${plan.folder}” to the trash`}. It leaves Bard by itself after that.</p>
    {:else if !may}
      <p>Bard added this book, so Bard may delete it. On this device it has to ask Google for that permission first.</p>
      {#if returned}<p class="problem" role="alert">Google didn't give this permission. If its page shows boxes, tick all of them.</p>{/if}
      <p class="dim">You sign in with Google once more, and Bard starts again.</p>
    {:else}
      <p>
        {plan.folder === null ? (plan.files === 1 ? 'Its file goes' : `Its ${plan.files} files go`) : `The folder “${plan.folder}” goes, with ${plan.files === 1 ? 'the file' : `the ${plan.files} files`} of this book,`}
        to the trash of your Google Drive ({formatBytes(plan.bytes)}).
      </p>
      {#if others.length > 0}
        <p>Also in that folder, and going with it:</p>
        <ul>
          {#each others.slice(0, SHOWN) as name, i (i)}<li>{name}</li>{/each}
          {#if others.length > SHOWN}<li>and {others.length - SHOWN} more</li>{/if}
        </ul>
      {/if}
      <p>It leaves Bard on all your devices{$downloadedIds.has(bookId) ? ', with its download on this one' : ''}. Your place and bookmarks are kept.</p>
      <p class="dim">You can take it out of the trash in Google Drive for 30 days.</p>
    {/if}
    {#if error}<p class="problem" role="alert">{error}</p>{/if}
    <div class="acts">
      {#if plan?.way === 'drive' || plan?.way === 'linked'}
        <a class="button" href={plan.driveUrl} target="_blank" rel="noopener noreferrer">Open in Google Drive</a>
      {:else if plan?.way === 'bard' && !may}
        <button class="primary" disabled={busy} onclick={() => void allow()}>Ask Google</button>
      {:else if plan?.way === 'bard'}
        <button class="primary" disabled={busy} onclick={() => void remove()}>{busy ? 'Moving…' : 'Move to the trash'}</button>
      {/if}
      <button onclick={close}>{plan?.way === 'bard' ? 'Cancel' : 'Close'}</button>
    </div>
  </div>
</Sheet>

<style>
  .delete-book {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-bottom: 12px;
    line-height: 1.5;
  }
  h3,
  p,
  ul {
    margin: 0;
  }
  ul {
    padding-left: 20px;
    overflow-wrap: anywhere;
  }
  .dim {
    color: var(--text-dim);
  }
  .problem {
    color: #ff9d9d;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 6px;
  }
  .acts :is(button, a) {
    min-height: 44px;
    border-radius: 999px;
  }
</style>
