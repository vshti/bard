<script lang="ts">
  // Plan 1.3 Task 0: the open book's tint goes to --book-* (player-scoped),
  // not --tint-*. The app-wide --tint-* keep their defaults (fixed Bard palette).
  import { continueBook, controllerState, coverUrls, downloadedIds, heardCover, indexEntries, library, platformHas, progressByBook } from '../stores/app';
  import { applyBookTint, applyBookTintFromBlob, placeholderTint } from '../theme/coverTint';

  const bookId = $derived(
    $controllerState?.bookId ??
      continueBook({ library: $library, index: $indexEntries, progress: $progressByBook, downloaded: $downloadedIds, reader: $platformHas.reader })?.id,
  );
  const url = $derived(bookId ? ($coverUrls[heardCover($coverUrls, bookId)] as string | undefined) : undefined);

  let generation = 0;

  $effect(() => {
    const id = bookId;
    const src = url;
    const mine = ++generation;
    if (!id) return;
    if (!src) {
      applyBookTint(placeholderTint(id));
      return;
    }
    void (async () => {
      try {
        const blob = await (await fetch(src)).blob();
        if (mine === generation) await applyBookTintFromBlob(blob, id);
      } catch {
        // Tinting is cosmetic.
      }
    })();
  });
</script>