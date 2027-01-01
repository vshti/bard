<script lang="ts">
  // The open book's chapters: the chapters sheet and the desktop drawer show
  // the same list. A click jumps there. Whoever scrolls it finds the current
  // chapter by `aria-current`.
  import { tick } from 'svelte';
  import { formatClock, getAppContext, indexEntries, spokenOf } from '../../stores/app';
  import { playerSheet } from '../../stores/layout';
  import FoundChapters from '../spoken/FoundChapters.svelte';
  import { clockText, drawnState } from '../../stores/drawnState';

  const ctx = getAppContext();
  const st = $derived($drawnState);
  const chapters = $derived(st?.bookId ? ($indexEntries[st.bookId]?.chapters ?? []) : []);

  function chapterLength(i: number): number {
    return Math.max(0, (chapters[i + 1]?.startMs ?? st?.totalMs ?? 0) - (chapters[i]?.startMs ?? 0));
  }

  /** The list goes first, as the menus do. */
  async function showText(bookId: string): Promise<void> {
    playerSheet.set('');
    await tick();
    spokenOf.set(bookId);
  }
</script>

{#if st}
  <ul class="bm-list">
    {#each chapters as chp, i (i)}
      <li>
        <button
          class={['chapter-row', st.chapterIndex === i ? 'current' : '', i < st.chapterIndex ? 'done' : ''].join(' ')}
          aria-current={st.chapterIndex === i ? 'true' : undefined}
          onclick={() => void ctx?.jumps.by(() => ctx.controller.seekBook(chp.startMs))}
        >
          <span>{i + 1}. {chp.title}</span>
          <span class="ch-dur">
            {#if st.chapterIndex === i}
              {$clockText(Math.max(0, st.bookMs - chp.startMs))} / {formatClock(chapterLength(i))}
            {:else}
              {formatClock(chapterLength(i))}
            {/if}
          </span>
        </button>
      </li>
    {/each}
  </ul>
  {#if st.bookId && ctx?.spoken}<FoundChapters bookId={st.bookId} onText={() => void showText(st.bookId!)} />{/if}
{/if}
