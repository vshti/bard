<script lang="ts">
  /** Plan 4.3: the narration's buttons under the page, and in the audio panel, which has those for chapters too. */
  import type { VoiceState } from '../../app/voice';
  import Icon from '../icons/Icon.svelte';

  let {
    said,
    onPlay,
    onPause,
    onSkip,
    onSpeed,
    onChapter = undefined,
    isLastChapter = false,
  }: {
    said: VoiceState;
    onPlay: () => void;
    onPause: () => void;
    onSkip: (by: 1 | -1) => void;
    onSpeed: (rate: number) => void;
    onChapter?: (by: 1 | -1) => void;
    isLastChapter?: boolean;
  } = $props();

  const SPEEDS = [1, 1.25, 1.5, 2];
  /** The player keeps one digit after the point. */
  const nextSpeed = (): number => SPEEDS.find((s) => s > said.speed + 0.06) ?? 1;
  const isOn = $derived(said.playing || said.status === 'getting');
</script>

<button class="reader-icon reader-speed" aria-label={`Speed ${said.speed}×`} onclick={() => onSpeed(nextSpeed())}>{said.speed}×</button>
{#if onChapter}<button class="reader-icon" aria-label="Previous chapter" onclick={() => onChapter(-1)}><Icon name="prev" size={22} /></button>{/if}
<button class="reader-icon" aria-label="Previous sentence" onclick={() => onSkip(-1)}><Icon name="sentence-back" size={28} /></button>
<button class="reader-play" aria-label={isOn ? 'Pause narration' : 'Play narration'} aria-busy={said.status === 'getting'} onclick={() => (isOn ? onPause() : onPlay())}>
  <Icon name={isOn ? 'pause' : 'play'} size={26} />
</button>
<button class="reader-icon" aria-label="Next sentence" onclick={() => onSkip(1)}><Icon name="sentence-next" size={28} /></button>
{#if onChapter}<button class="reader-icon" aria-label="Next chapter" disabled={isLastChapter} onclick={() => onChapter(1)}><Icon name="next" size={22} /></button>{/if}
