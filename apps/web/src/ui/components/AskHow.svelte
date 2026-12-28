<script lang="ts">
  /** Plan 4.3: the first tap on a narrated ebook asks once. From then on it opens as it was last used. */
  import { onMount } from 'svelte';
  import { askedHow, library, openAndShow } from '../stores/app';
  import { dropLeftStep, historyStep } from '../historyStep';
  import Icon from '../icons/Icon.svelte';
  import Sheet from './Sheet.svelte';

  const book = $derived($askedHow === null ? undefined : $library.books[$askedHow]);
  const open = $derived(book !== undefined);
  const close = (): void => askedHow.set(null);

  $effect(() => {
    if ($askedHow !== null && !open) close();
  });
  onMount(() => {
    if ($askedHow === null) dropLeftStep('askHow');
  });
  $effect(() => (open ? historyStep('askHow', close) : undefined));

  /** The sheet's step in the browser's history goes first, or it would take the book's away. */
  function choose(as: 'read' | 'listen'): void {
    const chosen = book;
    if (!chosen) return;
    const go = (): void => void openAndShow(chosen, { as });
    if (history.state?.askHow) window.addEventListener('popstate', () => setTimeout(go), { once: true });
    else go();
    close();
  }
</script>

<Sheet {open} title={book?.title} onClose={close}>
  <div class="ask-how">
    <button class="primary" onclick={() => choose('read')}><Icon name="book" size={20} /> Read</button>
    <button class="primary" onclick={() => choose('listen')}><Icon name="headphones" size={20} /> Listen</button>
  </div>
  <p class="ask-note">You can switch at any time. Next time it opens the way you used it last.</p>
</Sheet>

<style>
  .ask-how {
    display: flex;
    gap: 12px;
  }

  .ask-how button {
    display: inline-flex;
    flex: 1;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 52px;
  }

  .ask-note {
    margin: 14px 0 0;
    color: var(--text-dim);
    font-size: 14px;
  }
</style>
