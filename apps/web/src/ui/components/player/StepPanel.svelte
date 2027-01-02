<script lang="ts">
  // In step with another device: how well, what makes up for late headphones, and the way out.
  import { soundDelay } from '../../stores/playerPrefs';
  import { getAppContext } from '../../stores/app';
  import { inSentence, nameOfDevice } from '../../linked';

  let { onDone }: { onDone: () => void } = $props();
  const together = getAppContext()!.together!;
  const { state: step } = together;
  const MOST_MS = 600;
  const STEP_MS = 10;
  const set = (ms: number): void => soundDelay.set(Math.min(MOST_MS, Math.max(-MOST_MS, ms)));
  const name = $derived($step ? inSentence(nameOfDevice($step)) : '');
  const how = $derived(!$step || $step.apartMs === null ? '' : Math.abs($step.apartMs) < 60 ? 'Both play together.' : 'Getting in step…');
</script>

{#if $step}
  <p class="sheet-note" role="status">In step with {name}. {how}</p>
  <div class="sheet-speed">
    <button class="speed-step" aria-label="Sound earlier here" onclick={() => set($soundDelay + STEP_MS)}>−</button>
    <span class="speed-now step-now">{$soundDelay === 0 ? 'Even' : `${Math.abs($soundDelay) / 1000} s ${$soundDelay > 0 ? 'earlier' : 'later'}`}</span>
    <input type="range" aria-label="When it sounds here" data-own-arrows min={-MOST_MS} max={MOST_MS} step={STEP_MS} value={-$soundDelay} oninput={(e) => set(-Number(e.currentTarget.value))} />
    <button class="speed-step" aria-label="Sound later here" onclick={() => set($soundDelay - STEP_MS)}>+</button>
  </div>
  <p class="sheet-note">Bluetooth speakers and headphones sound late. If this device lags behind, move it to the left until both sound as one. Bard remembers it for this device.</p>
  <p class="sheet-note">Play, pause and jumps count for both. {name.charAt(0).toUpperCase() + name.slice(1)} keeps your place.</p>
  <div class="sheet-actions">
    <button onclick={() => (void together.end(), onDone())}>Stop here</button>
  </div>
{/if}
