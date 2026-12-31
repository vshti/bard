<script lang="ts">
  /** Shows the ending of the book in the player as it ends, and that of an ebook when the reader asks for it. It stops no sound. */
  import { bookEnd, ending } from '../bookEnd.svelte';
  import { controllerState, jumpOffer, justHidden, library, napOffer, positionMove, resetDone } from '../stores/app';
  import { playerSheet } from '../stores/layout';
  import Ending from './Ending.svelte';

  /** `reading`: an ebook is open. What plays meanwhile waits with its ending. */
  let { reading }: { reading: boolean } = $props();

  const end = bookEnd(() => $controllerState?.bookId ?? null, () => $controllerState?.playing === true);
  /** What the bars over the player offer goes first, such as the way back from a jump to the end. */
  const isFree = $derived(!$positionMove && !$napOffer && !$resetDone && !$justHidden && !$jumpOffer);
  $effect(() => {
    if (reading || !isFree || end.id === null) return;
    ending.set(end.id);
    end.clear();
  });
  const book = $derived($library.books[$ending ?? '']);
  $effect(() => {
    if (book) playerSheet.set('');
  });
  /** The page it came on: it goes with that one. The way out of the reader brings it, and is told of only afterwards. */
  let page = '';
  $effect(() => {
    if ($ending) page = location.hash;
  });
</script>

<svelte:window onhashchange={() => location.hash !== page && ending.set(null)} />

{#if book}{#key book.id}<Ending {book} onClose={() => ending.set(null)} />{/key}{/if}
