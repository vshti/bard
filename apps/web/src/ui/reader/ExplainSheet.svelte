<script lang="ts">
  /** Plan 8: a sentence explained, or where the story was, over the open book. */
  import type { Explaining } from '../../app/explain';
  import Sheet from '../components/Sheet.svelte';
  import ExplainTalk from './ExplainTalk.svelte';

  let {
    open,
    explaining,
    isMissing = false,
    isRecap = false,
    onClose,
  }: {
    open: boolean;
    /** Null: on its way. */
    explaining: Explaining | null;
    /** The text of the page can't be read. */
    isMissing?: boolean;
    /** Known before `explaining` is there. */
    isRecap?: boolean;
    onClose: () => void;
  } = $props();
</script>

<Sheet {open} title={isRecap ? 'Where was I?' : 'Explain'} {onClose}>
  <ExplainTalk {explaining} {isMissing} kind={isRecap ? 'recap' : 'sentence'} />
</Sheet>
