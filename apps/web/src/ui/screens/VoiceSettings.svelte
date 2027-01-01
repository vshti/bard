<script lang="ts">
  /**
   * Commands by voice. The listener shows Bard once which press should begin it, such as three taps on their glasses, and
   * sees here what came of it: whether the press arrived, which microphone it was, and what the phone understood.
   */
  import { onMount } from 'svelte';
  import type { Voice, VoiceLink, VoiceTrouble } from '../../platform/types';

  const LOOK_MS = 1000;
  const PRESSES = { previous: 'The press for “previous”', next: 'The press for “next”', rewind: 'The press for “rewind”', forward: 'The press for “fast forward”' };

  let { link }: { link: VoiceLink } = $props();

  let voice = $state.raw<Voice | null>(null);
  let isRefused = $state(false);
  /** It waited for a press here, and none came. */
  let hasMissed = $state(false);
  async function look(): Promise<void> {
    const before = voice;
    voice = await link.look().catch(() => null);
    if (before?.learns && voice?.on && !voice.learns) hasMissed = !voice.listens && !voice.last;
    else if (voice?.learns || voice?.last) hasMissed = false;
  }
  onMount(() => {
    void look();
    const timer = setInterval(() => void (voice?.on && document.visibilityState === 'visible' && look()), LOOK_MS);
    return () => clearInterval(timer);
  });
  const onVisible = (): void => void (document.visibilityState === 'visible' && look());

  async function change(box: HTMLInputElement): Promise<void> {
    const on = box.checked;
    isRefused = on && !(await link.allow().catch(() => false));
    if (!isRefused) await link.set(on).catch(() => {});
    await look();
    box.checked = voice?.on === true;
  }
  async function learn(): Promise<void> {
    await link.learn().catch(() => {});
    await look();
  }

  const on = $derived(!!voice?.on && voice.allowed);
  const WHY: Record<VoiceTrouble, string> = {
    closed: 'Android didn’t let Bard listen. Close this screen, open Bard again and try once more.',
    noMicrophone: 'The press arrived, but Bard can’t reach the microphone. In Android’s Bluetooth settings, open your glasses or headphones and turn on calls.',
    quiet: 'The press arrived and Bard listened, but heard nobody speak.',
    noWords: 'Bard heard you, but your phone found no words in it. Try once more: Bard will listen in another way.',
    noSpeech: 'Your phone can’t understand speech by itself yet.',
  };
  const came = $derived.by(() => {
    const last = voice?.last;
    if (!last) return null;
    if (last.trouble) return WHY[last.trouble];
    return last.understood ? `I heard “${last.words}”.${last.did ? ` ${last.did}` : ''}` : `I heard “${last.words}”, which isn’t a command I know.`;
  });
</script>

<svelte:document onvisibilitychange={onVisible} />

{#if voice?.can}
  <label class="set-check">
    <input type="checkbox" aria-describedby="voice-note" checked={on} onchange={(e) => void change(e.currentTarget)} />
    <span>Voice commands from glasses or headphones</span>
  </label>
  <p class="set-note" id="voice-note">
    Press, wait for the tone, and say “bookmark”, “sleep in 30 minutes”, “go back two minutes”, “skip ahead one minute”, “pause” or “continue”. Your phone understands it by itself, in English, and nothing you say leaves it. While this is on, a silent
    notification keeps Bard ready.
  </p>
  {#if isRefused}
    <div class="set-dict">
      <span class="set-label" role="status">Android doesn’t let Bard use the microphone. You can allow it under Permissions.</span>
      <button onclick={() => void link.openSettings('app').catch(() => {})}>App settings</button>
    </div>
  {/if}
  {#if on}
    <div role="status">
      {#if voice.speech === 'missing'}
        <p class="set-note">This phone has no speech recognition of its own, so Bard can’t understand you here.</p>
      {:else if voice.speech === 'loads'}
        <p class="set-note">Your phone is loading what it needs to understand English. That can take a few minutes.</p>
      {/if}
      {#if voice.listens}
        <p class="set-note">Listening…</p>
      {:else if voice.learns}
        <p class="set-note">Play a book on your glasses or headphones. Then make the press that should start a command, such as three taps, and say “bookmark” after the tone.</p>
      {:else if hasMissed}
        <p class="set-note">No press arrived. Bard only gets it while it is the last app that played.</p>
      {:else if came}
        <p class="set-note">{came}</p>
      {/if}
    </div>
    {#if !voice.learns && !voice.listens}
      <div class="set-dict">
        <span class="set-label">
          {voice.key ? PRESSES[voice.key] : 'No press yet'}
          {#if voice.key}<small class="set-small">On {voice.device}. It no longer skips there.</small>{/if}
        </span>
        <button onclick={() => void learn()}>{voice.key ? 'Change' : 'Try again'}</button>
      </div>
    {/if}
  {/if}
{/if}
