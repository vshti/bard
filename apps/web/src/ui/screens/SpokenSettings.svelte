<script lang="ts">
  /** The apps for Windows and Android: the text of audiobooks. */
  import type { Writer } from '../../app/spoken';
  import type { EarName } from '../../platform/types';
  import { EAR_TEXT, percent, leftText, STUCK, WAITS } from '../spokenText';
  import { formatBytes, library, spokenOf } from '../stores/app';

  let { writer }: { writer: Writer } = $props();
  const { step, queue, all, ears } = $derived(writer);
  const title = (id: string): string => $library.books[id]?.title ?? 'a book';
  const later = $derived($queue.filter((id) => !($step.is === 'writing' && $step.bookId === id)).length);
  let failed = $state(false);
  const isOut = (name: EarName): boolean => name === 'card' && $ears?.card === null;
  async function remove(name: EarName): Promise<void> {
    failed = false;
    await writer.removeEar(name).catch(() => (failed = true));
  }
</script>

{#if !writer.isMobile || $step.is !== 'rest' || $ears?.now.isHere}<h3>Text of audiobooks</h3>{/if}
{#if !writer.isMobile}
<label class="set-check">
  <input type="checkbox" aria-describedby="spoken-note" checked={$all} onchange={(e) => void writer.setAll(e.currentTarget.checked)} />
  <span>Write down every audiobook</span>
</label>
<p class="set-note" id="spoken-note">Bard listens to them on this PC, one after another, and your devices get the text: for “Just said”, search and Explain. For a single book, use its menu. Books that aren't downloaded come from Google Drive for this{$ears && !$ears.now.isHere ? `, and the first time Bard loads ${formatBytes($ears.now.bytes)} more` : ''}.</p>
{/if}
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
{#if writer.isMobile}
  {#if $ears?.now.isHere}
    <div class="set-dict">
      <span class="set-label">What Bard needs for listening<small class="set-small">Takes {formatBytes($ears.now.room)} on this device. Texts that are written stay.</small></span>
      <button aria-label="Remove what Bard needs for listening" onclick={() => void remove($ears!.now.name)}>Remove</button>
    </div>
  {/if}
{:else if $ears}
  <fieldset class="set-ears">
    <legend>How Bard listens</legend>
    {#each $ears.ears as { name, bytes, room, isHere } (name)}
      <div class="set-dict">
        <label class="set-check">
          <input type="radio" name="ear" value={name} checked={$ears.now.name === name} disabled={isOut(name)} onchange={() => void writer.setEar(name)} />
          <span>{EAR_TEXT[name].name}<small class="set-small">{#if isOut(name)}This PC has no graphics card that is strong enough.{:else}{EAR_TEXT[name].note} {isHere ? `Takes ${formatBytes(room)} on this PC.` : `Bard loads ${formatBytes(bytes)} for it.`}{/if}</small></span>
        </label>
        {#if isHere}<button aria-label={`Remove: ${EAR_TEXT[name].name}`} onclick={() => void remove(name)}>Remove</button>{/if}
      </div>
    {/each}
  </fieldset>
{/if}
{#if failed}<p class="notice error" role="alert">It couldn't be removed. Try again.</p>{/if}
