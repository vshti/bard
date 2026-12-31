<script lang="ts">
  /** What is behind the player. It changes at once, so this stays open. */
  import { playerBackground, type PlayerBackground } from '../../stores/playerPrefs';

  let { hasPicture }: { hasPicture: boolean } = $props();

  const CHOICES: [PlayerBackground, string][] = [
    ['picture', "Book's picture"],
    ['cover', 'Cover colours'],
    ['cover-dark', 'Darker cover colours'],
    ['minimal', 'Minimal dark'],
  ];
</script>

<div class="background-panel" role="radiogroup" aria-label="Player background">
  {#each CHOICES as [value, name] (value)}
    <label class="bm-radio">
      <input type="radio" name="player-background" {value} checked={$playerBackground === value} onchange={() => playerBackground.set(value)} />
      {name}
    </label>
  {/each}
</div>
{#if $playerBackground === 'picture' && !hasPicture}
  <p class="sheet-note">This book has no picture, so its cover's colours show. Add one in Edit book.</p>
{/if}
