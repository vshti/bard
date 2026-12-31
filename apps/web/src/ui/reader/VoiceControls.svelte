<script lang="ts">
  /** Plan 4.3: the narration's buttons under the page. */
  import type { VoiceState } from '../../app/voice';
  import Icon from '../icons/Icon.svelte';

  let { said, onPlay, onPause, onSkip, onSpeed }: { said: VoiceState; onPlay: () => void; onPause: () => void; onSkip: (by: 1 | -1) => void; /** None: the voice isn't this device's. */ onSpeed?: (rate: number) => void } = $props();

  const SPEEDS = [1, 1.25, 1.5, 2];
  /** The player keeps one digit after the point. */
  const nextSpeed = (): number => SPEEDS.find((s) => s > said.speed + 0.06) ?? 1;
  const isOn = $derived(said.playing || said.status === 'getting');
</script>

<button class="reader-icon reader-speed" aria-label={`Speed ${said.speed}×`} disabled={!onSpeed} onclick={() => onSpeed?.(nextSpeed())}>{said.speed}×</button>
<button class="reader-icon" aria-label="Previous sentence" onclick={() => onSkip(-1)}><Icon name="sentence-back" size={28} /></button>
<button class="reader-play" aria-label={isOn ? 'Pause narration' : 'Play narration'} aria-busy={said.status === 'getting'} onclick={() => (isOn ? onPause() : onPlay())}>
  <Icon name={isOn ? 'pause' : 'play'} size={26} />
</button>
<button class="reader-icon" aria-label="Next sentence" onclick={() => onSkip(1)}><Icon name="sentence-next" size={28} /></button>
