<script lang="ts">
  /** Plan 4.2 Task 7: the bookmarks of the book, and which of them stay beside the text. */
  import { tick } from 'svelte';
  import type { Bookmark } from '../stores/app';
  import SheetOrPanel from './SheetOrPanel.svelte';
  import Icon from '../icons/Icon.svelte';

  let {
    open,
    docked = false,
    marks,
    marked,
    pageOfMark,
    onMark,
    onPick,
    onPin,
    onRename,
    onRemove,
    onClose,
  }: {
    open: boolean;
    /** In the side panel. */
    docked?: boolean;
    marks: Bookmark[];
    /** The bookmark on the page that shows. */
    marked: Bookmark | undefined;
    pageOfMark: (mark: Bookmark) => number;
    /** This page: bookmark it, or pin it too. */
    onMark: (pinned: boolean) => void;
    onPick: (mark: Bookmark) => void;
    onPin: (mark: Bookmark, pinned: boolean) => void;
    onRename: (mark: Bookmark, name: string) => void;
    onRemove: (mark: Bookmark) => void;
    onClose: () => void;
  } = $props();

  let renaming = $state<string | null>(null);
  let name = $state('');

  $effect(() => {
    if (!open) renaming = null;
  });

  const nameOf = (m: Bookmark): string => m.name || m.note || `Page ${pageOfMark(m)}`;

  async function rename(m: Bookmark): Promise<void> {
    renaming = m.id;
    name = nameOf(m);
    await tick();
    const input = document.querySelector<HTMLInputElement>('.reader-rename input');
    input?.focus();
    input?.select();
  }

  function save(e: SubmitEvent, m: Bookmark): void {
    e.preventDefault();
    if (name.trim() && name.trim() !== m.name) onRename(m, name.trim());
    renaming = null;
  }
</script>

<SheetOrPanel {docked} {open} title="Bookmarks" {onClose}>
  <div class="reader-mark-now">
    <button class="reader-strong" onclick={() => (marked ? onRemove(marked) : onMark(false))}>{marked ? 'Remove bookmark' : 'Bookmark this page'}</button>
    {#if !marked?.pinned}<button class="reader-outlined" onclick={() => (marked ? onPin(marked, true) : onMark(true))}>Pin this page</button>{/if}
  </div>
  <ul class="reader-rows">
    {#each marks as m (m.id)}
      <li class="reader-mark">
        {#if renaming === m.id}
          <form class="reader-rename" onsubmit={(e) => save(e, m)}>
            <input aria-label="Name of the bookmark" maxlength="200" bind:value={name} onkeydown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              renaming = null;
            }} />
            <button type="submit" class="reader-strong">Save</button>
            <button type="button" aria-label={`Remove bookmark ${nameOf(m)}`} onclick={() => onRemove(m)}><Icon name="trash" size={20} /></button>
          </form>
        {:else}
          <button class="reader-row" onclick={() => onPick(m)}>
            <span class="reader-row-name">{nameOf(m)}<small>Page {pageOfMark(m)}</small></span>
          </button>
          <button class="reader-icon" aria-label={`Rename ${nameOf(m)}`} onclick={() => void rename(m)}><Icon name="edit" size={20} /></button>
          <button class={['reader-icon', m.pinned ? 'on' : '']} aria-label={`Pin ${nameOf(m)}`} aria-pressed={!!m.pinned} onclick={() => onPin(m, !m.pinned)}><Icon name="pin" size={20} /></button>
        {/if}
      </li>
    {:else}
      <li class="reader-note">No bookmarks yet</li>
    {/each}
  </ul>
</SheetOrPanel>
