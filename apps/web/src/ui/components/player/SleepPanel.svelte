<script lang="ts">
  import { clockValue, LONGEST_SLEEP, minutesOf, type Bedtime } from '../../../app/bedtime';
  import { readable } from 'svelte/store';
  import type { SleepTimer } from '../../../core/player/rules';
  import Icon from '../../icons/Icon.svelte';
  import { offeredLengths, SLEEP_MINUTES, usualLength, withLength } from '../../sleepLengths';
  import { getAppContext, indexEntries } from '../../stores/app';
  import { clockText, drawnState } from '../../stores/drawnState';
  import { bedtime, bedtimeOffUntil, sleepAtScene, sleepLengths } from '../../stores/playerPrefs';

  let { onDone }: { onDone: () => void } = $props();

  const MORE_MINUTES = 5;

  const ctx = getAppContext();
  const st = $derived($drawnState);
  const chapters = $derived(st?.bookId ? ($indexEntries[st.bookId]?.chapters ?? []) : []);
  const sleep = $derived(st?.sleep ?? null);
  const isRunning = $derived(st?.sleepRemainingMs != null || sleep !== null);
  /** The one it ends with, when it isn't the one that plays. */
  const later = $derived(sleep?.kind === 'endOfChapter' && st && (sleep.chapter ?? -1) > st.chapterIndex ? sleep.chapter! : null);
  const next = $derived(st && st.chapterIndex + 1 < chapters.length ? st.chapterIndex + 1 : null);

  /** Only where the text of the book tells them apart. */
  const scenes = ctx?.scenes ?? readable(false);

  /** In the order they had when the panel opened. */
  const lengths = offeredLengths($sleepLengths);
  // svelte-ignore state_referenced_locally
  let own = $state<number | null>($sleepLengths.filter((m) => !SLEEP_MINUTES.includes(m)).at(-1) ?? null);
  const isLength = (m: number | null): m is number => Number.isInteger(m) && m! >= 1 && m! <= LONGEST_SLEEP;

  function set(timer: SleepTimer): void {
    if (timer?.kind === 'minutes') sleepLengths.update((all) => withLength(all, timer.minutes));
    ctx?.controller.setSleepTimer(timer);
    onDone();
  }

  function startOwn(e: SubmitEvent): void {
    e.preventDefault();
    if (isLength(own)) set({ kind: 'minutes', minutes: own });
  }

  function change(night: Partial<Bedtime>): void {
    bedtimeOffUntil.set(0);
    bedtime.update((b) => ({ ...b, ...night }));
  }

  function switchBedtime(isOn: boolean): void {
    change(isOn ? { isOn, minutes: usualLength($sleepLengths) ?? $bedtime.minutes } : { isOn });
  }

  function onTime(which: 'from' | 'to', input: HTMLInputElement): void {
    const minutes = minutesOf(input.value);
    if (minutes !== null) change({ [which]: minutes });
  }

  function onMinutes(input: HTMLInputElement): void {
    if (isLength(input.valueAsNumber)) change({ minutes: input.valueAsNumber });
    else input.value = String($bedtime.minutes);
  }
</script>

{#snippet choice(text: string, isChosen: boolean, timer: SleepTimer)}
  <button class={isChosen ? 'active' : ''} aria-pressed={isChosen} onclick={() => set(timer)}>
    {#if isChosen}<Icon name="check" size={14} /> {/if}{text}
  </button>
{/snippet}

{#if st}
  {#if isRunning}
    <div class="sleep-state">
      <p class="sleep-now">
        {#if st.sleepRemainingMs !== null}
          {$clockText(st.sleepRemainingMs)} remaining{st.sleepsAtScene ? ', to the end of this scene' : ''}
        {:else if later !== null}
          Stops at the end of {chapters[later]?.title || 'a later chapter'}
        {:else}
          Stops at the end of this chapter
        {/if}
      </p>
      {#if st.sleepRemainingMs !== null}
        <button class="sleep-more" onclick={() => ctx?.controller.extendSleep(MORE_MINUTES)}>+{MORE_MINUTES} min</button>
      {/if}
    </div>
  {/if}
  <div class="sheet-actions">
    {#each lengths as m (m)}
      {@render choice(`${m} min`, sleep?.kind === 'minutes' && sleep.minutes === m, { kind: 'minutes', minutes: m })}
    {/each}
    {@render choice('End of chapter', sleep?.kind === 'endOfChapter' && later === null, { kind: 'endOfChapter' })}
    {#if next !== null}
      {@render choice('End of next chapter', later === next, { kind: 'endOfChapter', chapter: next })}
    {/if}
    {@render choice('Off', !isRunning, null)}
  </div>
  <form class="sleep-own" onsubmit={startOwn}>
    <label for="sleep-own">Any length</label>
    <input id="sleep-own" type="number" inputmode="numeric" min="1" max={LONGEST_SLEEP} step="1" placeholder="25" bind:value={own} />
    <span>min</span>
    <button type="submit" disabled={!isLength(own)}>Start</button>
  </form>
  {#if $scenes}
    <div class="sleep-night">
      <label class="set-check">
        <input type="checkbox" checked={$sleepAtScene} onchange={(e) => sleepAtScene.set(e.currentTarget.checked)} />
        <span>Wait for the end of the scene</span>
      </label>
      {#if $sleepAtScene}<p class="sheet-note">A timer of minutes then ends up to 10 minutes later, in the pause after the scene.</p>{/if}
    </div>
  {/if}
  <div class="sleep-night">
    <label class="set-check">
      <input type="checkbox" checked={$bedtime.isOn} onchange={(e) => switchBedtime(e.currentTarget.checked)} />
      <span>Start by itself at night</span>
    </label>
    {#if $bedtime.isOn}
      <div class="night-times">
        <label><span>From</span> <input type="time" value={clockValue($bedtime.from)} onchange={(e) => onTime('from', e.currentTarget)} /></label>
        <label><span>to</span> <input type="time" value={clockValue($bedtime.to)} onchange={(e) => onTime('to', e.currentTarget)} /></label>
        <label><span>for</span> <input type="number" aria-label="Minutes at night" inputmode="numeric" min="1" max={LONGEST_SLEEP} value={$bedtime.minutes} onchange={(e) => onMinutes(e.currentTarget)} /> min</label>
      </div>
      <p class="sheet-note">Starts whenever you play at night. Off keeps it off until the night ends. On this device only.</p>
    {/if}
  </div>
{/if}
