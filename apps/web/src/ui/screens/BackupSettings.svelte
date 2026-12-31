<script lang="ts">
  /** One file with everything of the listener's, saved where they like, and taken back from there. */
  import { onMount } from 'svelte';
  import type { Backups, FoundBackup } from '../../app/backup';

  let { backups }: { backups: Backups } = $props();

  type Doing = 'making' | 'saving' | 'looking' | 'restoring';
  let doing = $state<Doing | null>(null);
  let count = $state('');
  let last = $state<string | null>(null);
  let made = $state.raw<{ name: string; file: Blob } | null>(null);
  let found = $state.raw<FoundBackup | null>(null);
  let done = $state('');
  let problem = $state('');
  let picker = $state<HTMLInputElement>();

  const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  const counting = (n: number, all: number): void => void (count = all > 0 ? ` ${n} of ${all}` : '');
  const readLast = async (): Promise<void> => void (last = await backups.last());
  onMount(() => void readLast());

  const WHY: Record<string, string> = {
    offline: 'Bard couldn’t reach your Drive for all of it. Check your connection and try again.',
    'not-one': 'This file isn’t a backup from Bard.',
    newer: 'This backup is from a newer Bard. Update this one first.',
  };
  const whyOf = (e: unknown): string | undefined => WHY[(e as { why?: string } | null)?.why ?? ''];

  /** One at a time, and what the one before said goes. */
  async function run(what: Doing, work: () => Promise<void>, otherwise: string): Promise<void> {
    if (doing) return;
    [doing, count, done, problem] = [what, '', '', ''];
    try {
      await work();
    } catch (e) {
      problem = what === 'restoring' ? otherwise : (whyOf(e) ?? otherwise);
    }
    doing = null;
  }

  const UNSAVED = 'The backup couldn’t be saved there. Try another place.';
  async function keep(): Promise<void> {
    if (!made || !(await backups.save(made))) return;
    done = `“${made.name}” is saved.`;
    await readLast();
  }
  async function save(): Promise<void> {
    made = found = null;
    await run('making', async () => void (made = await backups.make(counting)), 'The backup couldn’t be made. Try again.');
    if (made) await run('saving', keep, UNSAVED);
  }

  async function look(file: File | undefined): Promise<void> {
    if (picker) picker.value = ''; // the same file once more is a change too
    if (!file) return;
    made = found = null;
    await run('looking', async () => void (found = await backups.look(file, counting)), 'This file couldn’t be read. Try again.');
  }
  /** Its buttons may be below the screen's end. */
  const seen = (box: HTMLElement): void => box.scrollIntoView?.({ block: 'center' });
  const restore = (): Promise<void> =>
    run(
      'restoring',
      async () => {
        await found?.restore(counting);
        found = null;
        done = 'Your backup is back in Bard.';
      },
      'Not all of it is back yet. Check your connection and restore once more: Bard goes on where it stopped.',
    );
</script>

<section class="card">
  <h2>Backup</h2>
  <div class="set-dict">
    <span class="set-label">Save a backup<small class="set-small">{last ? `Last saved ${day(last)} on this device` : 'Not saved on this device yet'}</small></span>
    <button aria-label="Save a backup" disabled={doing !== null} onclick={() => void save()}>{doing === 'making' ? `Reading${count}…` : doing === 'saving' ? 'Saving…' : 'Save'}</button>
  </div>
  <p class="set-note">One file with your places, bookmarks, book edits, statistics and settings. Bard keeps them in a hidden part of your Drive, where they would be gone if you removed the app’s data. Your books and your keys aren’t in it.</p>
  <div class="set-dict">
    <span class="set-label">Restore from a backup</span>
    <button aria-label="Choose a backup to restore" disabled={doing !== null} onclick={() => picker?.click()}>{doing === 'looking' ? `Comparing${count}…` : 'Choose file'}</button>
    <!-- Without `accept`: Android greys out files whose kind it doesn't know. -->
    <input type="file" hidden aria-label="Backup file" bind:this={picker} onchange={(e) => void look(e.currentTarget.files?.[0])} />
  </div>

  {#if found}
    <div class="backup-found" {@attach seen}>
      <p>This backup is from {day(found.madeAt)}{found.device ? `, made on ${found.device}` : ''}.</p>
      {#if found.news.length > 0}
        <p>It brings back:</p>
        <ul>{#each found.news as line (line)}<li>{line}</li>{/each}</ul>
        <p>What is newer in Bard stays as it is.</p>
        <div class="backup-choice">
          <button class="primary" disabled={doing !== null} onclick={() => void restore()}>{doing === 'restoring' ? `Restoring${count}…` : 'Restore'}</button>
          <button disabled={doing !== null} onclick={() => (found = null)}>Cancel</button>
        </div>
      {:else}
        <p>Everything in it is in Bard already.</p>
      {/if}
    </div>
  {/if}
  <div role="status">
    {#if done}<p class="notice">{done}</p>{/if}
  </div>
  {#if problem}<p class="notice error" role="alert">{problem}</p>{/if}
  {#if made && !doing}
    <!-- An iPhone only takes a file right after a tap, and reading may have taken longer. -->
    <button class="backup-again" onclick={() => void run('saving', keep, UNSAVED)}>Save the file again</button>
  {/if}
</section>
