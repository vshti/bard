<script lang="ts">
  /** Windows app: the text of audiobooks. */
  import type { Writer } from '../../app/spoken';
  import { percent, leftText, STUCK, WAITS } from '../spokenText';
  import { formatBytes, library, spokenOf } from '../stores/app';

  let { writer }: { writer: Writer } = $props();
  const { step, queue, all, model } = $derived(writer);
  const title = (id: string): string => $library.books[id]?.title ?? 'a book';
  const later = $derived($queue.filter((id) => !($step.is === 'writing' && $step.bookId === id)).length);
  let failed = $state(false);
  async function remove(): Promise<void> {
    failed = false;
    await writer.removeModel().catch(() => (failed = true));
  }
</script>

<h3>Text of audiobooks</h3>
<label class="set-check">
  <input type="checkbox" aria-describedby="spoken-note" checked={$all} onchange={(e) => void writer.setAll(e.currentTarget.checked)} />
  <span>Write down every audiobook</span>
</label>
<p class="set-note" id="spoken-note">Bard listens to them on this PC, one after another, and your devices get the text: for “Just said”, search and Explain. For a single book, use its menu. Books that aren't downloaded come from Google Drive for this{$model?.isHere === false ? `, and the first time Bard loads ${formatBytes($model.bytes)} more` : ''}.</p>
{#if $step.is !== 'rest'}
  <div class="set-dict">
    <span class="set-label" role="status">
      {#if $step.is === 'model'}Setting up: {percent($step.part)}
      {:else if $step.is === 'writing'}{title($step.bookId)}
        <small class="set-small">{percent($step.part)}{$step.leftMs === null ? '' : `, ${leftText($step.leftMs)}`}{later > 0 ? `. ${later} more after it` : ''}</small>
      {:else}{$step.is === 'stuck' ? STUCK : WAITS[$step.why]}{/if}
    </span>
    {#if $step.is === 'writing'}<button onclick={() => spokenOf.set($step.is === 'writing' ? $step.bookId : null)}>Details</button>
    {:else if $step.is !== 'model'}<button onclick={() => writer.again()}>Try now</button>{/if}
  </div>
{/if}
{#if $model?.isHere}
  <div class="set-dict">
    <span class="set-label">What Bard needs for listening<small class="set-small">About 670 MB on this PC. The texts stay when you remove it.</small></span>
    <button onclick={() => void remove()}>Remove</button>
  </div>
  {#if failed}<p class="notice error" role="alert">It couldn't be removed. Try again.</p>{/if}
{/if}
