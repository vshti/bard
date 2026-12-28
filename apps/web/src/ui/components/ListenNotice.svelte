<script lang="ts">
  /** Plan 4.3: a narrated ebook gets ready to be heard, or can't be. */
  import { listenNotice, openAndShow } from '../stores/app';

  /** Mostly it is there at once, and that needs no word. */
  const SHOWS_AFTER_MS = 500;
  let late = $state(false);
  $effect(() => {
    if ($listenNotice?.what !== 'getting') return void (late = false);
    const timer = setTimeout(() => (late = true), SHOWS_AFTER_MS);
    return () => clearTimeout(timer);
  });

  const text = $derived.by((): string => {
    if (!$listenNotice) return '';
    const { book, what } = $listenNotice;
    if (what === 'getting') return `Getting ${book.title} ready to listen to. The first time takes a moment…`;
    if (what === 'offline') return `Listening to ${book.title} needs a connection the first time.`;
    if (what === 'silent') return `${book.title} has no narration that Bard can play.`;
    return `Bard couldn't open the narration of ${book.title}.`;
  });

  function read(): void {
    const { book } = $listenNotice!;
    listenNotice.set(null);
    void openAndShow(book, { as: 'read' });
  }
</script>

<div role="status">
  {#if $listenNotice && ($listenNotice.what !== 'getting' || late)}
    <div class="banner">
      {text}
      {#if $listenNotice.what !== 'getting'}
        <button class="primary" onclick={read}>Read instead</button>
        <button onclick={() => listenNotice.set(null)}>Dismiss</button>
      {/if}
    </div>
  {/if}
</div>
