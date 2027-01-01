<script lang="ts">
  /** Where the text stands in the player. It changes at once, so this stays open. */
  import { isLow } from '../../stores/layout';
  import { textPlace, type TextPlace } from '../../stores/playerPrefs';

  const CHOICES: [TextPlace, string][] = [
    ['off', 'No text'],
    ['beside', 'Beside the cover'],
    ['under', 'Under the cover'],
    ['auto', 'To fit the screen'],
  ];
</script>

<div class="background-panel" role="radiogroup" aria-label="Text in the player">
  {#each CHOICES as [value, name] (value)}
    <label class="bm-radio">
      <input type="radio" name="text-place" {value} checked={$textPlace === value} onchange={() => textPlace.set(value)} />
      {name}
    </label>
  {/each}
</div>
{#if $isLow && $textPlace === 'under'}
  <p class="sheet-note">This screen is too low for that now, so the text stands beside the cover.</p>
{:else if $textPlace === 'auto'}
  <p class="sheet-note">Under the cover while the screen is upright, beside it while it is wide.</p>
{/if}
