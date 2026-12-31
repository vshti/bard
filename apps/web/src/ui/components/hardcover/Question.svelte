<script lang="ts">
  /** Plan 5: a matched book was begun or finished in Bard. Nothing goes to Hardcover before the answer. */
  import { READ, type Hardcover } from '../../../app/hardcover';
  import { ending } from '../../bookEnd.svelte';
  import { library, statusOf } from '../../stores/app';

  let { hardcover }: { hardcover: Hardcover } = $props();
  const { question } = $derived(hardcover);
  const title = $derived($library.books[$question?.bookId ?? '']?.title);
</script>

<div role="status">
  {#if $question && !$statusOf && $ending !== $question.bookId}
    <div class="banner">
      <span>{$question.status === READ ? `You finished ${title}. Mark it as read on Hardcover too?` : `You are reading ${title}. Tell Hardcover too?`}</span>
      <button class="primary" onclick={() => statusOf.set($question)}>Yes</button>
      <button onclick={() => void hardcover.dismiss()}>Not now</button>
    </div>
  {/if}
</div>
