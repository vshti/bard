<script lang="ts">
  /** While several books are being chosen: how many, and what can be done with them. On a phone it takes the menu's place. */
  import { openLayer } from '../openLayers';
  import { formatBytes, downloadedIds, downloadStates, getAppContext, platformHas, countedProgress } from '../stores/app';
  import { selectedBooks, selection, stopSelecting } from '../stores/selection';
  import { countText, downloadSeveral, finishSeveral, removeSeveral, toDownload, usable } from '../severalBooks';
  import Icon from '../icons/Icon.svelte';

  let busy = $state(false);
  let hideFailed = $state(false);

  const books = $derived($selectedBooks);
  const able = $derived(usable(books));
  const missing = $derived.by(() => {
    void $downloadedIds;
    void $downloadStates;
    return toDownload(books);
  });
  const here = $derived(books.filter((b) => $downloadedIds.has(b.id)));
  /** With all of them here, the button takes them away. */
  const removes = $derived(missing.length === 0 && here.length > 0);
  /** Audio only: of an ebook's text nobody knows the size yet, and it is small. */
  const bytes = $derived(missing.reduce((n, b) => n + b.parts.reduce((m, p) => m + p.size, 0), 0));
  const allFinished = $derived(able.length > 0 && able.every((b) => $countedProgress[b.id]?.finished));

  $effect(() => openLayer(stopSelecting));
  $effect(() => {
    window.addEventListener('hashchange', stopSelecting);
    return () => window.removeEventListener('hashchange', stopSelecting);
  });
  // The last of them went, as when another device hid it.
  $effect(() => {
    if ($selection && books.length === 0) stopSelecting();
  });
  $effect(() => {
    void books;
    hideFailed = false;
  });

  function onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
    e.preventDefault();
    stopSelecting();
  }

  /** One at a time; the choosing is over once it is done. */
  async function run(act: (ctx: NonNullable<ReturnType<typeof getAppContext>>) => void | Promise<void>): Promise<void> {
    const ctx = getAppContext();
    if (!ctx || busy) return;
    busy = true;
    try {
      await act(ctx);
      stopSelecting();
    } finally {
      busy = false;
    }
  }
  const hide = (): Promise<void> => run((ctx) => ctx.services.setHidden(books.map((b) => b.id), true)).catch(() => void (hideFailed = true));
</script>

<svelte:window onkeydown={onKey} />

<div class="select-bar" role="toolbar" aria-label="Selected books">
  <div class="select-head">
    <button class="select-close" aria-label="Stop selecting" onclick={stopSelecting}><Icon name="close" size={18} /></button>
    <span role="status">{hideFailed ? "Bard couldn't store that on this device. Try again." : `${countText(books.length)} selected`}</span>
  </div>
  <div class="select-acts">
    {#if $platformHas.downloads}
      <button disabled={busy || (!removes && missing.length === 0)} onclick={() => void run((ctx) => (removes ? removeSeveral(ctx, books) : downloadSeveral(ctx, books)))}>
        <Icon name={removes ? 'trash' : 'download'} size={20} /><span>{removes ? 'Remove download' : 'Download'}{!removes && bytes > 0 ? ` (${formatBytes(bytes)})` : ''}</span>
      </button>
    {/if}
    <button disabled={busy || able.length === 0} onclick={() => void run((ctx) => finishSeveral(ctx, books, !allFinished))}>
      <Icon name={allFinished ? 'check-off' : 'check'} size={20} /><span>{allFinished ? 'Mark unfinished' : 'Mark finished'}</span>
    </button>
    <button disabled={busy} onclick={() => void hide()}><Icon name="eye-off" size={20} /><span>Hide</span></button>
  </div>
</div>
