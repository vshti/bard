<script module lang="ts">
  export type MenuKind = 'more' | 'download';
</script>

<script lang="ts">
  /** The menus of a book's page and sheet. Beside them, not in them: what lies in a sheet can't stand over it. */
  import type { Book } from '../../../core/types';
  import { downloadedIds, library } from '../../stores/app';
  import BookMenu from '../BookMenu.svelte';
  import PlayerMenu from '../PlayerMenu.svelte';

  let {
    book,
    kind,
    anchor,
    canReset = true,
    canHide = true,
    canDelete = true,
    onLeave = undefined,
    onDone = undefined,
    onClose,
  }: {
    book: Book | undefined;
    kind: MenuKind | null;
    anchor: HTMLElement | null;
    canReset?: boolean;
    canHide?: boolean;
    canDelete?: boolean;
    onLeave?: (then: () => void) => void;
    /** Something was done that the page behind this shows, or that has a bar with Undo. */
    onDone?: () => void;
    onClose: () => void;
  } = $props();

  function done(): void {
    onClose();
    if (kind === 'more') onDone?.();
  }
</script>

<PlayerMenu open={kind !== null && book !== undefined} {anchor} title={book?.title ?? ''} {onClose}>
  {#if book && kind}
    <BookMenu {book} series={book.seriesId ? $library.series[book.seriesId] : undefined} downloaded={$downloadedIds.has(book.id)} only={kind} {canReset} {canHide} {canDelete} {onLeave} onClose={done} />
  {/if}
</PlayerMenu>
