<script lang="ts">
  /** Explains a line of an audiobook, or where its story was, on the sheet that the reader has for it. */
  import { onMount } from 'svelte';
  import '../../reader/reader.css';
  import { historyStep } from '../../historyStep';
  import ExplainSheet from '../../reader/ExplainSheet.svelte';
  import { returnFocus } from '../../returnFocus';
  import { spokenExplained } from '../../stores/app';

  onMount(() => historyStep('spokenExplained', close));

  function close(): void {
    spokenExplained.set(null);
    void returnFocus();
  }
</script>

{#if $spokenExplained}
  <div class="explain-host">
    <ExplainSheet open explaining={$spokenExplained.explaining} isRecap={$spokenExplained.isRecap} isMissing={$spokenExplained.isMissing} onClose={close} />
  </div>
{/if}
