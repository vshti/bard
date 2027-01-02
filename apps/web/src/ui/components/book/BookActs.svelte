<script lang="ts">
  /** What is done with a book most, in sight. The rest is behind its ⋮. */
  import type { Snippet } from 'svelte';
  import { isEbook, type Book } from '../../../core/types';
  import Icon from '../../icons/Icon.svelte';
  import { formatBytes } from '../../libraryView';
  import { downloadStates, downloadedIds, getAppContext, indexEntries, pairedBooks, platformHas, progressByBook } from '../../stores/app';

  let {
    book,
    /** What the reader says on Hardcover. */
    status = '',
    onStatus,
    onDownloads,
    children,
  }: {
    book: Book;
    status?: string;
    onStatus: () => void;
    /** Asks which part to download, or whether to remove it. */
    onDownloads: (from: HTMLElement) => void;
    children?: Snippet;
  } = $props();

  const ctx = getAppContext();
  const ebook = $derived($indexEntries[book.id]?.ebook);
  const isLocked = $derived(!!ebook?.locked);
  const isFinished = $derived($progressByBook[book.id]?.finished ?? false);
  const isHere = $derived($downloadedIds.has(book.id));
  const download = $derived($downloadStates[book.id]);
  const isComing = $derived(download?.state === 'downloading');
  const hasChoice = $derived(isHere || (isEbook(book) && !!ebook?.narrated && ($platformHas.ebookSound || $pairedBooks.has(book.id))));
  const bytes = $derived(isEbook(book) ? 0 : book.parts.reduce((sum, p) => sum + p.size, 0));
  const downloadText = $derived.by(() => {
    if (download?.state === 'downloading') return download.bytesTotal > 0 ? `${Math.floor((download.bytesDone / download.bytesTotal) * 100)}%` : 'Downloading';
    if (download?.state === 'error') return 'Download failed';
    return isHere ? 'Downloaded' : 'Download';
  });

  function onDownload(e: MouseEvent & { currentTarget: HTMLElement }): void {
    if (hasChoice && download?.state !== 'error') return onDownloads(e.currentTarget);
    // How it goes, and a failure, show here by its status.
    void ctx?.downloads.download(book).catch(() => {});
  }
</script>

<div class="book-acts" role="group" aria-label={`${book.title}: actions`}>
  {#if $platformHas.downloads && !isLocked}
    <button class={[isHere && 'on']} disabled={isComing} aria-haspopup={hasChoice ? 'dialog' : undefined} aria-label={isComing ? `Downloading, ${downloadText}` : undefined} onclick={onDownload}>
      <Icon name="download" size={22} />
      <span>{downloadText}</span>
      {#if download?.state === 'error'}<small>Try again</small>
      {:else if !isHere && !isComing && bytes > 0}<small>{formatBytes(bytes)}</small>{/if}
    </button>
  {/if}
  {#if !isLocked}
    <button class={[isFinished && 'on']} aria-pressed={isFinished || undefined} onclick={() => void ctx?.services.markFinished(book.id, !isFinished)}><Icon name="check" size={22} /><span>{isFinished ? 'Finished' : 'Mark finished'}</span></button>
  {/if}
  {#if ctx?.hardcover}
    <button class={[status && 'on']} aria-label={`Reading status${status ? `: ${status}` : ''}`} aria-haspopup="dialog" onclick={onStatus}><Icon name="status" size={22} /><span>{status || 'Status'}</span><small>Hardcover</small></button>
  {/if}
  {@render children?.()}
</div>
