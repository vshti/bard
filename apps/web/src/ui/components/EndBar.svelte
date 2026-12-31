<script lang="ts">
  /** An ebook is finished: its last page stays clear, and the ending is a tap away. It comes by itself as the book closes. */
  import { onDestroy } from 'svelte';
  import { bookEnd, ending } from '../bookEnd.svelte';
  import { swallowSecondTap } from '../secondTap';
  import { library } from '../stores/app';
  import Icon from '../icons/Icon.svelte';

  let { bookId, onDone }: { bookId: string; onDone: () => void } = $props();

  const end = bookEnd(() => bookId, () => false);
  const title = $derived($library.books[end.id ?? '']?.title);
  let ended: string | null = null;
  $effect(() => void (ended = end.id));
  onDestroy(() => {
    if (ended) ending.set(ended);
  });

  function press(e: MouseEvent, opens: boolean): void {
    swallowSecondTap(e);
    if (opens) ending.set(end.id);
    else onDone();
    end.clear();
  }
</script>

<div role="status">{#if title}
  <div class="reader-bar">
    <span>You finished {title}</span>
    <button class="reader-strong" aria-haspopup="dialog" onclick={(e) => press(e, true)}>What's next</button>
    <button aria-label="Dismiss" onclick={(e) => press(e, false)}><Icon name="close" size={18} /></button>
  </div>
{/if}</div>
