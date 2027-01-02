<script lang="ts">
  /**
   * Settings screen (plan Task 17): skip intervals, skip-silence / volume
   * boost toggles, and folders, credentials, sign out and cache. Every change goes through `ctx.persistSettings`, which stores
   * the document in `settings.json` (last-write-wins across devices).
   */
  import { onMount } from 'svelte';
  import { desktop, getAppContext, hiddenBooks, libraryFolders, platformHas, settings, signOutState, type Settings } from '../stores/app';
  import { animatedPlayer, downloadOnWifiOnly, lockLines, shakeToExtend, pauseOnUnplug, resumeAfterCall } from '../stores/playerPrefs';
  import { appInkNight, eInk, setAppInkNight, setEInk } from '../stores/eInk';
  import type { Habits } from '../../platform/types';
  import { countOf, watchProblems } from '../stores/checkup';
  import Icon from '../icons/Icon.svelte';
  import BackupSettings from './BackupSettings.svelte';
  import DeviceSettings from './DeviceSettings.svelte';
  import DictionarySettings from './DictionarySettings.svelte';
  import ExplainSettings from './ExplainSettings.svelte';
  import SetupCode from '../components/SetupCode.svelte';
  import SpokenSettings from './SpokenSettings.svelte';
  import HardcoverSettings from './HardcoverSettings.svelte';
  import PhoneSettings from './PhoneSettings.svelte';
  import WatchSettings from './WatchSettings.svelte';
  import UpdateSettings from './UpdateSettings.svelte';

  const ctx = getAppContext();
  const problems = watchProblems(ctx);
  const found = $derived(countOf($problems.open));

  // Plan 1.2 Task 13 (M9): skips from a fixed list, saved on change.
  const SKIP_CHOICES = [5, 10, 15, 30, 45, 60];

  let deviceName = $state(ctx?.device?.name ?? '');
  let deviceSaved = $state(false);
  async function saveDeviceName(): Promise<void> {
    if (!ctx || !deviceName.trim()) return;
    const next = await ctx.services.renameDevice(deviceName.trim());
    deviceName = next.name;
    deviceSaved = true;
  }

  // Plan 2.3: what the Windows app itself does. Windows is asked again after each change.
  let habits = $state<Habits | null>(null);
  let habitsError = $state(false);
  const readHabits = async (): Promise<void> => void (habits = (await $desktop?.habits().catch(() => null)) ?? null);
  async function change(box: HTMLInputElement, habit: keyof Habits, set: (on: boolean) => Promise<void>): Promise<void> {
    habitsError = !(await set(box.checked).then(() => true, () => false));
    await readHabits();
    if (habits) box.checked = habits[habit]; // refused, it is what it was
  }
  onMount(() => void readHabits());

  // Android asks the listener itself, so there is nothing to say but where to find it.
  let playButton = $state<'' | 'added' | 'by-hand'>('');
  async function addPlayButton(): Promise<void> {
    const added = await ctx?.addPlayButton?.().catch(() => null);
    playButton = added ? 'added' : added === null ? 'by-hand' : '';
  }

  let keySuffix = $state<string | null>(null);
  onMount(() => {
    void ctx?.auth.clientIdSuffix?.().then(
      (s) => (keySuffix = s),
      () => {},
    );
  });

  const isOldWay = ctx?.auth.isOldWay?.() === true;
  let codeOpen = $state(false);
  let keyCopied = $state<'' | 'yes' | 'no'>('');
  async function copyKey(): Promise<void> {
    keyCopied = '';
    try {
      const text = await ctx?.auth.keyText?.();
      if (!text) throw new Error('no key');
      await navigator.clipboard.writeText(text);
      keyCopied = 'yes';
    } catch {
      keyCopied = 'no';
    }
  }

  function persist(patch: Partial<Settings>): void {
    if (!ctx) return;
    void ctx.persistSettings({ ...$settings, ...patch });
  }

  /** Sign out, then land on Setup (the sign-in step, or the key step to change credentials). */
  async function signOutToSetup(target: '#/setup/key' | '#/setup/signin' = '#/setup/signin'): Promise<void> {
    if (!ctx) return;
    if (target === '#/setup/signin' && !window.confirm('Sign out of Google on this device? Your progress stays in Drive.')) return;
    const done = await ctx.services.signOut();
    // Also when the phone could not store it: nobody is signed in now, and the message stays.
    if (done || ctx.auth.state() === 'signed-out') location.hash = target;
  }

  /**
   * Plan 1.2 Task 4 (M9): drops the rebuildable library cache (index, tree,
   * covers, progress view); queued progress, settings and sign-in are kept.
   */
  async function clearCache(): Promise<void> {
    if (!ctx) return;
    if (!window.confirm('Clear cached library and covers? Your listening progress is kept.')) return;
    await ctx.services.clearCache();
    location.hash = '#/';
  }
</script>

<main class="settings-screen">
  <h1>Settings</h1>

  <!-- Plan 10: by subject. -->
  <section class="card">
    <h2>Library</h2>
    <button class="set-link-row" aria-label={`Library folders: ${$libraryFolders.length > 1 ? $libraryFolders.length : ($libraryFolders[0]?.name ?? 'none')}`} onclick={() => (location.hash = '#/settings/folders')}><span>Library folders</span><span class="set-value">{$libraryFolders.length > 1 ? $libraryFolders.length : ($libraryFolders[0]?.name ?? 'none')}</span><Icon name="chevron-right" size={16} /></button>
    <button class="set-link-row" aria-label={`Hidden books: ${$hiddenBooks.size || 'none'}`} onclick={() => (location.hash = '#/settings/hidden')}><span>Hidden books</span><span class="set-value">{$hiddenBooks.size || 'none'}</span><Icon name="chevron-right" size={16} /></button>
    <button class="set-link-row" aria-label={`Library check-up: ${found || 'nothing'} to look at`} onclick={() => (location.hash = '#/settings/checkup')}><span>Library check-up</span><span class="set-value">{found ? `${found} to look at` : 'all fine'}</span><Icon name="chevron-right" size={16} /></button>
  </section>

  <section class="card">
    <h2>Listening</h2>

    <label class="set-row">
      <span class="set-label">Skip back</span>
      <select
        aria-label="Skip back"
        value={String($settings.skipBackMs / 1000)}
        onchange={(e) => persist({ skipBackMs: Number(e.currentTarget.value) * 1000 })}
      >
        {#each SKIP_CHOICES as s (s)}<option value={String(s)}>{s} s</option>{/each}
      </select>
    </label>

    <label class="set-row">
      <span class="set-label">Skip forward</span>
      <select
        aria-label="Skip forward"
        value={String($settings.skipForwardMs / 1000)}
        onchange={(e) => persist({ skipForwardMs: Number(e.currentTarget.value) * 1000 })}
      >
        {#each SKIP_CHOICES as s (s)}<option value={String(s)}>{s} s</option>{/each}
      </select>
    </label>

    <!-- Plan 1.5 Task 3 -->
    <label class="set-check">
      <input
        type="checkbox"
        aria-describedby="follow-note"
        checked={$settings.followLastPosition}
        onchange={(e) => persist({ followLastPosition: e.currentTarget.checked })}
      />
      <span>Continue from my last position</span>
    </label>
    <p class="set-note" id="follow-note">Bard picks up where you last listened, on any device. Turn this off to be asked first.</p>

    <label class="set-check">
      <input
        type="checkbox"
        aria-describedby="effects-note"
        checked={$settings.skipSilence}
        onchange={(e) => persist({ skipSilence: e.currentTarget.checked })}
      />
      <span>Skip silence</span>
    </label>

    <label class="set-check">
      <input
        type="checkbox"
        aria-describedby="effects-note"
        checked={$settings.volumeBoost}
        onchange={(e) => persist({ volumeBoost: e.currentTarget.checked })}
      />
      <span>Volume boost</span>
    </label>
    <p class="set-note" id="effects-note">Skip silence and volume boost can also be set for one book, in the player. That book then keeps its own.</p>

    <!-- Plan 3.1 Task 11: of this phone, so kept on it -->
    {#if $platformHas.phoneSettings}
      <label class="set-check">
        <input type="checkbox" checked={$pauseOnUnplug} onchange={(e) => pauseOnUnplug.set(e.currentTarget.checked)} />
        <span>Pause when headphones disconnect</span>
      </label>

      <label class="set-check">
        <input type="checkbox" checked={$resumeAfterCall} onchange={(e) => resumeAfterCall.set(e.currentTarget.checked)} />
        <span>Resume after a call</span>
      </label>

      <label class="set-check">
        <input type="checkbox" checked={$shakeToExtend} onchange={(e) => shakeToExtend.set(e.currentTarget.checked)} />
        <span>Shake to extend sleep timer</span>
      </label>

      <label class="set-check">
        <input type="checkbox" aria-describedby="lock-lines-note" checked={$lockLines} onchange={(e) => lockLines.set(e.currentTarget.checked)} />
        <span>Spoken lines on the lock screen</span>
      </label>
      <p class="set-note" id="lock-lines-note">For narrated ebooks, and audiobooks that have their text. Anyone who sees your phone can read them, also while it's locked.</p>
    {/if}
    {#if ctx?.phone}<PhoneSettings link={ctx.phone} />{/if}
    {#if ctx?.watch}<WatchSettings link={ctx.watch} />{/if}
    {#if ctx?.spoken?.writer}<SpokenSettings writer={ctx.spoken.writer} />{/if}
  </section>

  {#if ctx?.dictionary || ctx?.explain}
    <section class="card">
      <h2>Reading</h2>
      {#if ctx?.dictionary}<DictionarySettings dictionary={ctx.dictionary} />{/if}
      {#if ctx?.explain}<ExplainSettings explain={ctx.explain} />{/if}
    </section>
  {/if}

  <section class="card">
    <h2>Look</h2>
    {#if !$eInk}
    <!-- Plan 1.3 Task 5: animated player toggle -->
    <label class="set-check">
      <input
        type="checkbox"
        checked={$animatedPlayer}
        onchange={(e) => animatedPlayer.set(e.currentTarget.checked)}
      />
      <span>Animated player</span>
    </label>
    <p class="set-note">{$platformHas.wave ? 'Moving background and audio wave in the player' : 'Moving background in the player'}{!$platformHas.phoneSettings && !$platformHas.desktop ? '. Paused while the screen is locked on iPhone and iPad' : ''}</p>

    {/if}

    <!-- Plan 4b -->
    <label class="set-check">
      <input type="checkbox" aria-describedby="e-ink-note" checked={$eInk} onchange={(e) => setEInk(e.currentTarget.checked)} />
      <span>E-ink screen</span>
    </label>
    <p class="set-note" id="e-ink-note">For e-readers: black on white, and nothing moves. Only on this device.</p>
    {#if $eInk}
      <label class="set-check">
        <input type="checkbox" aria-describedby="ink-night-note" checked={$appInkNight} onchange={(e) => setAppInkNight(e.currentTarget.checked)} />
        <span>White on black</span>
      </label>
      <p class="set-note" id="ink-night-note">Home, library and player, as with the sun and moon in the menu. The page of a book has its own button.</p>
    {/if}
  </section>

  <section class="card">
    <h2>Accounts</h2>
    <h3>Google</h3>
    {#if isOldWay}
      <button class="set-link-row" onclick={() => (location.hash = '#/setup/key')}><span>Google key</span><span class="set-value">Add yours</span><Icon name="chevron-right" size={16} /></button>
    {:else}
      <button class="set-link-row" aria-label={`Google key: ${keySuffix ? `…${keySuffix}` : 'set'}`} onclick={() => void signOutToSetup('#/setup/key')}><span>Google key</span><span class="set-value">{keySuffix ? `…${keySuffix}` : 'set'}</span><Icon name="chevron-right" size={16} /></button>
    {/if}
    {#if ctx?.auth.keyText && keySuffix && !isOldWay}
      <div class="set-dict">
        <span class="set-label">Set up another device<small class="set-small">{ctx.auth.inBrowser ? 'An Android phone or tablet: its camera takes your key from this screen.' : 'An iPad, iPhone or computer with Bard’s website: its camera takes your key from this screen.'}</small></span>
        <button onclick={() => (codeOpen = true)}>Show code</button>
      </div>
      {#if codeOpen}<SetupCode onClose={() => (codeOpen = false)} />{/if}
    {/if}
    {#if ctx?.auth.inBrowser && ctx.auth.keyText && keySuffix && !isOldWay}
      <div class="set-dict">
        <span class="set-label">For Bard on your other Android and Windows devices<small class="set-small">It holds your key's secret. Keep it to yourself.</small></span>
        <button onclick={() => void copyKey()}>Copy key</button>
      </div>
      <div role="status">{#if keyCopied}<p class="set-note">{keyCopied === 'yes' ? 'Copied. Paste it in Bard on the other device.' : "Bard couldn't copy it. Try again."}</p>{/if}</div>
    {/if}
    <div class="set-dict">
      <span class="set-label">Bard reads your books from Google Drive</span>
      <button disabled={$signOutState === 'busy'} onclick={() => void signOutToSetup()}>{$signOutState === 'busy' ? 'Signing out…' : 'Sign out'}</button>
    </div>
    <div role="status">
      {#if $signOutState === 'busy'}
        <p class="notice">Bard stores your place first. This can take up to half a minute.</p>
      {/if}
    </div>
    {#if ctx?.hardcover}<HardcoverSettings hardcover={ctx.hardcover} />{/if}
  </section>

  {#if ctx?.links}
    <section class="card">
      <h2>Your devices</h2>
      <DeviceSettings links={ctx.links} />
    </section>
  {/if}

  {#if ctx?.backups}<BackupSettings backups={ctx.backups} />{/if}

  <section class="card">
    <h2>This device</h2>
    <label class="set-row">
      <span class="set-label">Device name</span>
      <input
        type="text"
        aria-label="Device name"
        bind:value={deviceName}
        oninput={() => (deviceSaved = false)}
        onchange={() => void saveDeviceName()}
      />
    </label>
    <p class="set-note">{deviceSaved ? 'Saved.' : 'Your other devices show this name when you last listened here.'}</p>

    {#if $desktop && habits}
      <!-- Plan 2.3 -->
      <label class="set-check">
        <input type="checkbox" checked={habits.keepInTray} onchange={(e) => void change(e.currentTarget, 'keepInTray', $desktop.setKeepInTray)} />
        <span>Keep playing when the window is closed</span>
      </label>
      <p class="set-note">Bard then stays beside the clock. Quit it there with a right click.</p>
      <label class="set-check">
        <input type="checkbox" checked={habits.startWithWindows} onchange={(e) => void change(e.currentTarget, 'startWithWindows', $desktop.setStartWithWindows)} />
        <span>Start with Windows</span>
      </label>
      <p class="set-note">Bard waits beside the clock until you need it.</p>
      {#if habitsError}<p class="notice error" role="alert">Windows didn't take that change. Try again.</p>{/if}
    {/if}

    {#if $platformHas.phoneSettings}
      <label class="set-check">
        <input type="checkbox" checked={$downloadOnWifiOnly} onchange={(e) => downloadOnWifiOnly.set(e.currentTarget.checked)} />
        <span>Download on Wi-Fi only</span>
      </label>
    {/if}
    {#if ctx?.addPlayButton}
      <div class="set-dict">
        <span class="set-label">Play button in Quick Settings<small class="set-small" role="status">{playButton === 'added' ? 'It is there. Swipe down from the top of the screen.' : playButton === 'by-hand' ? 'Swipe down from the top of the screen, tap the pencil, and drag Bard up.' : 'Plays and pauses without opening Bard.'}</small></span>
        <button onclick={() => void addPlayButton()}>Add</button>
      </div>
    {/if}
    {#if ctx?.appUpdates}<UpdateSettings {ctx} updates={ctx.appUpdates} />{/if}
    <div class="set-dict">
      <span class="set-label">Stored library and covers<small class="set-small">Bard gets them from Drive again. Your places are kept.</small></span>
      <button onclick={() => void clearCache()}>Clear cache</button>
    </div>
  </section>
</main>
