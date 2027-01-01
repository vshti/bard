<script lang="ts">
  /** Where Bard can't write down an audiobook itself: asks the Windows app for it, and says how far that is. */
  import { onMount } from 'svelte';
  import { historyStep } from '../../historyStep';
  import { bookTotalMs } from '../../libraryView';
  import { returnFocus } from '../../returnFocus';
  import { askedText } from '../../spokenText';
  import { getAppContext, indexEntries, library, spokenOf } from '../../stores/app';
  import Sheet from '../Sheet.svelte';
  import FoundChapters from './FoundChapters.svelte';

  let { bookId }: { bookId: string } = $props();
  const { spoken, spokenAsks: asks } = getAppContext()!;
  const { books } = spoken;
  const { all } = asks;

  /** What the PC says changes while this is open. */
  const LOOK_AGAIN_MS = 30_000;

  const book = $derived($library.books[bookId]);
  const ask = $derived($all[bookId]);
  const has = $derived($books.has(bookId));
  let written = $state<{ whole: boolean } | null>(null);
  let looked = $state(false);
  let isFar = $state(false);
  $effect(() => {
    void has;
    void ask;
    spoken.textOf(bookId).then(
      (it) => ((written = it), (isFar = false)),
      () => (isFar = true),
    ).finally(() => (looked = true));
  });

  onMount(() => {
    const look = (): void => void Promise.all([spoken.sync(), asks.sync()]);
    look();
    const timer = setInterval(look, LOOK_AGAIN_MS);
    const closed = historyStep('spokenSheet', close);
    return () => {
      clearInterval(timer);
      closed();
    };
  });
  $effect(() => {
    if (!book) close();
  });
  function close(): void {
    spokenOf.set(null);
    void returnFocus();
  }

  const hours = $derived(Math.round(bookTotalMs({ index: $indexEntries }, bookId) / 3_600_000));
  const isOver = $derived(!!ask?.answer?.isOver);
</script>

<Sheet open title="Text of this audiobook" onClose={close}>
  <div class="spoken-sheet">
    {#if written?.whole}
      <p>This book is written down. The player has “Just said” for it: read what was said, search for a line and jump to it, or have it explained.</p>
      <FoundChapters {bookId} />
      <p class="sheet-note">To correct names with the ebook, or to delete the text, open this in Bard on your PC.</p>
    {:else if ask}
      <p role="status">{askedText(ask)}</p>
      {#if ask.answer?.part != null}<progress max="1" value={ask.answer.part} aria-label="How far it is"></progress>{/if}
      {#if !ask.answer}<p class="sheet-note">Bard has to be running there. The small window beside the clock is enough, and nothing needs to be clicked.</p>{/if}
      {#if written}<p class="sheet-note">What is written so far is in the player already.</p>{/if}
      <div class="spoken-ways">
        {#if isOver}<button onclick={() => void asks.ask(bookId)}>Ask again</button>{/if}
        <button onclick={() => void asks.cancel(bookId)}>{isOver ? 'Leave it' : 'Call it off'}</button>
      </div>
    {:else if looked}
      <p>Bard on your PC can listen to this book once and write down what is said. Then you can read what was just said, search for a spoken line, and have it explained, on all your devices. A book without chapters gets them too, if they are announced in it.</p>
      {#if isFar}<p class="sheet-note">This book may be written down already, but Bard can’t reach Google Drive now.</p>{/if}
      <p class="sheet-note">This needs Bard’s Windows app. It costs nothing, and the book is sent to nobody.{hours > 1 ? ` A book of ${hours} hours takes roughly ${Math.max(10, Math.round((hours * 1.5) / 5) * 5)} minutes on a fast PC, and up to three times as long on an older one.` : ''} The very first time, the PC also loads up to 2.4 GB for it.</p>
      <div class="spoken-ways"><button class="primary" onclick={() => void asks.ask(bookId)}>Ask my PC</button></div>
    {:else}
      <p role="status">Looking…</p>
    {/if}
  </div>
</Sheet>
