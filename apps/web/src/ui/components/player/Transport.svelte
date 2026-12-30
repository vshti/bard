<script lang="ts">
  // Plan 1.3 Task 7: the five transport buttons, drawn with the Bard icon
  // set. The accessible names stay exactly as the phone layout had them;
  // the skip buttons draw their seconds inside the icon.
  import { controllerState, getAppContext, settings, silenceText } from '../../stores/app';
  import Icon from '../../icons/Icon.svelte';

  const ctx = getAppContext();
  const st = $derived($controllerState);
  const skipBackSec = $derived(Math.round($settings.skipBackMs / 1000));
  const skipFwdSec = $derived(Math.round($settings.skipForwardMs / 1000));
</script>

<div class="transport">
  <button
    class="ctl"
    aria-label="Previous chapter"
    onclick={() => void ctx?.jumps.by(() => ctx.controller.previousChapter())}
  >
    <Icon name="prev" size={22} />
  </button>
  <button
    class="ctl ctl-skip"
    aria-label={`Skip back ${skipBackSec} seconds`}
    onclick={() => void ctx?.controller.skip(-$settings.skipBackMs)}
  >
    <Icon name="back" size={28} seconds={skipBackSec} />
  </button>
  <button
    class={['ctl ctl-play', $silenceText ? 'no-sound' : '']}
    aria-label={st?.playing ? 'Pause' : 'Play'}
    disabled={st?.awaitingDecision ?? false}
    onclick={() => void ctx?.controller.togglePlay()}
  >
    <Icon name={st?.playing ? 'pause' : 'play'} size={26} />
  </button>
  <button
    class="ctl ctl-skip"
    aria-label={`Skip forward ${skipFwdSec} seconds`}
    onclick={() => void ctx?.controller.skip($settings.skipForwardMs)}
  >
    <Icon name="forward" size={28} seconds={skipFwdSec} />
  </button>
  <button
    class="ctl"
    aria-label="Next chapter"
    onclick={() => void ctx?.jumps.by(() => ctx.controller.nextChapter())}
  >
    <Icon name="next" size={22} />
  </button>
</div>