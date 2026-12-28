<script lang="ts">
  /** Plan 4.4: a footnote, without leaving the page. */
  import type { Note } from '../../core/reading/notes';
  import Sheet from '../components/Sheet.svelte';

  let { open, note, onGoTo, onClose }: { open: boolean; note: Note; onGoTo: () => void; onClose: () => void } = $props();
</script>

<Sheet {open} title={/^\d+$/.test(note.mark) ? `Note ${note.mark}` : 'Note'} {onClose}>
  <div class="reader-footnote">
    {#each note.paragraphs as paragraph, i (i)}<p>{paragraph}</p>{/each}
    <button class="word-again" onclick={onGoTo}>Go to the note</button>
  </div>
</Sheet>
