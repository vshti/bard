<script lang="ts">
  import { APP_NAME } from '../constants';
  import { SETUP_DRAFT_KEY } from '../../platform/web/storageKeys';
import { onMount } from 'svelte';
import { folderProblems, getAppContext, library, signInError } from '../stores/app';
import { describeSignInError } from '../signInErrors';
import { parseRoute, setupStepFor } from '../router';
import { APP_FILES, appAddress, readCode } from '../../core/setup/code';
import KeysFromDevices from '../components/KeysFromDevices.svelte';
import { splitKey } from '../../platform/keyText';
import type { Credentials } from '../../platform/types';
import FolderPicker from '../components/FolderPicker.svelte';
import Icon from '../icons/Icon.svelte';

// First-run wizard (plan Task 15; plan 1.1 Task 2; screens.html §1):
// 1 key → 2 Google sign-in → 3 library folder → 4 first scan.
let step = $state(1);
/** On Android and Windows: there the sign-in goes on in the browser, with another type of key than on the web. */
const inBrowser = getAppContext()?.auth.inBrowser;
/** Signed in without a key of their own, and that goes on until this is done. */
const isOldWay = getAppContext()?.auth.isOldWay?.() === true;

// Plan 1.2 Task 13 (H4): the draft key survives a trip to the guide. Kept in
// sessionStorage (this tab only, never localStorage) and cleared once saved.
const DRAFT_KEY = SETUP_DRAFT_KEY;
function readDraft(): { clientId: string; clientSecret: string } {
  try {
    const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null') as { clientId?: string; clientSecret?: string } | null;
    return { clientId: d?.clientId ?? '', clientSecret: d?.clientSecret ?? '' };
  } catch {
    return { clientId: '', clientSecret: '' };
  }
}
const draft = readDraft();
let clientId = $state(draft.clientId);
let clientSecret = $state(draft.clientSecret);
let draftSaved = false;
$effect(() => {
  if (draftSaved) return;
  try {
    if (clientId || clientSecret) sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ clientId, clientSecret }));
    else sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Private mode without storage: the draft just isn't kept.
  }
});

const origin = typeof location !== 'undefined' ? location.origin : '';
const redirectUri = `${origin}${import.meta.env.BASE_URL}`;
/** A key that was scanned on another device (`core/setup/code.ts`), for the app or for this website. */
let handed = $state('');
const isAndroid = /Android/.test(navigator.userAgent);
let copied = $state('');
async function copy(label: string, text: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(text);
    copied = label;
  } catch {
    copied = '';
  }
}
let error = $state('');
let busy = $state(false);

// Step 4: scan.
let scanning = $state(false);
let foldersDone = $state(0);
/** Plan 1.2 Task 10 (M7): books found once the scan is done; null until then. */
let booksFound = $state<number | null>(null);

function fail(e: unknown): void {
  error = e instanceof Error ? e.message : String(e);
}

function back(): void {
  error = '';
  if (step > 1) step -= 1;
}

async function saveCredentials(): Promise<void> {
  const ctx = getAppContext();
  if (!ctx) return;
  error = '';
  busy = true;
  try {
    const credentials: Credentials = { clientId: clientId.trim(), clientSecret: clientSecret.trim() };
    await ctx.auth.setCredentials(credentials);
    draftSaved = true;
    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch {
      // Nothing was stored.
    }
    if (ctx.auth.state() === 'signed-in' && !isOldWay) step = 3;
    else step = 2;
  } catch (e) {
    fail(e);
  } finally {
    busy = false;
  }
}

/** Both halves can be pasted at once. */
function takeBoth(): void {
  const both = splitKey(clientId);
  if (both) ({ clientId, clientSecret } = both);
}

/** Plan 2.1: the listener stopped the sign-in, so its end is no news. */
let gaveUp = false;
function giveUp(): void {
  gaveUp = true;
  inBrowser?.giveUp();
}

async function signIn(): Promise<void> {
  const ctx = getAppContext();
  if (!ctx) return;
  error = '';
  signInError.set(null);
  busy = true;
  gaveUp = false;
  try {
    await ctx.auth.signIn(); // navigates to Google, or starts the page anew; nothing after runs.
  } catch (e) {
    if (!inBrowser) fail(e);
    else if (!gaveUp) signInError.set(describeSignInError(e instanceof Error ? e.message : String(e)));
    busy = false;
  }
}

function chooseAgain(): void {
  error = '';
  step = 3;
}

async function useFolder(id: string, name: string): Promise<void> {
  // `root` is resolved to My Drive's real id by setRootId (A4).
  await getAppContext()?.setRootId(id, name);
  error = '';
  step = 4;
  void scan();
}

async function scan(): Promise<void> {
  const ctx = getAppContext();
  if (!ctx) return;
  const rootId = ctx.getRootId();
  if (!rootId) return;
  scanning = true;
  error = '';
  foldersDone = 0;
  booksFound = null;
  // Or it would still be said when this scan fails for another reason.
  folderProblems.update(({ [rootId]: _, ...others }) => others);
  try {
    // With other folders beside it, the refresh goes on without this one; else it throws what Drive said.
    const failed = await ctx
      .refreshLibrary((done) => {
        foldersDone = done;
      })
      .then(() => null, (e: unknown) => ({ e }));
    const problem = $folderProblems[rootId];
    if (problem) throw new Error(problem === 'gone' ? "This folder can't be found in Drive." : "Bard couldn't read this folder just now.");
    if (failed) throw failed.e;
    booksFound = Object.keys($library.books).length;
    await ctx.loadProgress();
  } catch (e) {
    fail(e);
  } finally {
    scanning = false;
  }
}

onMount(() => {
  const ctx = getAppContext();
  if (!ctx) return;
  const route = parseRoute(location.hash);
  const asked = route.name === 'setup' ? route.step : undefined;
  if (route.name === 'setup' && route.code !== undefined) {
    const given = readCode(route.code);
    // It must not stay in the browser's history.
    history.replaceState(history.state, '', '#/setup/key');
    if (!given) error = 'This code isn’t whole. Scan it again, or type the key.';
    else if (given.kind === 'app' && !inBrowser) handed = route.code;
    else if (given.kind === 'web' && inBrowser) error = 'This is the key of Bard’s website. The app takes the one of a phone or PC with the app.';
    else if (ctx.auth.state() === 'signed-in' && !isOldWay) return void (location.hash = '#/'); // it has one
    else ({ clientId, clientSecret } = given.key);
  }
  const start = setupStepFor(ctx.auth.state(), !!ctx.getRootId(), asked);
  step = start;
});
</script>

<main class="setup-screen">
  <div class="setup-top">
    {#if step > 1 && !scanning && !(busy && inBrowser)}
      <button class="link" onclick={back}><Icon name="chevron-left" size={16} /> Back</button>
    {:else if step === 1 && isOldWay}
      <button class="link" onclick={() => (location.hash = '#/')}>Not now</button>
    {:else}
      <span></span>
    {/if}
    <span class="step-label">Step {step} of {isOldWay ? 2 : 4}</span>
    <span></span>
  </div>
  <div class="steps" aria-hidden="true">
    {#each isOldWay ? [1, 2] : [1, 2, 3, 4] as n (n)}
      <span class={n <= step ? 'on' : ''}></span>
    {/each}
  </div>

  {#if error}
    <p class="notice error" role="alert">{error}</p>
  {/if}

  {#if handed}
    <section class="card">
      <h1>Set up the Bard app</h1>
      {#if isAndroid}
        <p class="dim">Your other device gives its Google key to the app. Then you only sign in.</p>
        <a class="hand-over" href={appAddress(handed)}>Open the Bard app</a>
        <p class="dim small">Nothing happens? The app has to be on this device first: <a href={APP_FILES}>get it here</a>, then scan the code again.</p>
      {:else}
        <p class="dim">This code is for Bard’s app on Android, and this isn’t an Android device. Here, Bard’s website needs the key of the website: show its code in Settings where the website is open already.</p>
        <button onclick={() => (handed = '')}>Type the key</button>
      {/if}
    </section>
  {:else if step === 1}
    <section class="card">
      <h1>Connect your Google key</h1>
      <p class="dim">
        {APP_NAME} uses your own free Google Cloud key, so only you can reach your Drive.
        <a href="#/guide">How to create one (10 min)</a>
      </p>
      {#if isOldWay}
        <p class="dim">Until now Bard signed in on this device without one. Your books, places and downloads stay, and nothing changes until you have signed in.</p>
      {/if}
      {#if inBrowser}
        <p class="dim small">
          It takes a key of the type <b>Desktop app</b> (step 4a of the guide): the same one on Windows and Android. The one of the website doesn't work here.
        </p>
        {#if isOldWay && getAppContext()?.keyShare}<KeysFromDevices only="google" />{/if}
        <p class="dim small">
          Is Bard connected on another of these devices already? There, <b>Show code</b> in Settings, under Accounts, is for this device’s camera. <b>Copy key</b> copies both halves, for the first field here.
        </p>
      {:else}
      <p class="dim small">
        Authorized JavaScript origin: <code>{origin}</code>
        <button class="copy" aria-label="Copy origin" onclick={() => void copy('origin', origin)}>{copied === 'origin' ? 'Copied' : 'Copy'}</button>
      </p>
      <p class="dim small">
        Authorized redirect URI: <code>{redirectUri}</code>
        <button class="copy" aria-label="Copy redirect URI" onclick={() => void copy('redirect', redirectUri)}>{copied === 'redirect' ? 'Copied' : 'Copy'}</button>
      </p>
      {/if}
      <label>
        Client ID
        <input type="text" bind:value={clientId} oninput={takeBoth} autocomplete="off" autocapitalize="off" spellcheck="false" />
      </label>
      <label>
        Client secret
        <input type="password" bind:value={clientSecret} autocomplete="off" />
      </label>
      <button class="primary" disabled={busy || !clientId.trim() || !clientSecret.trim()} onclick={saveCredentials}>
        {busy ? 'Saving…' : 'Continue'}
      </button>
    </section>
  {:else if step === 2 && busy && inBrowser}
    <section class="card" role="status">
      <h1>Finish signing in in your browser</h1>
      <p class="dim">Bard opened Google's sign-in there. When you have allowed access, come back here.</p>
      <div class="actions">
        <button onclick={() => inBrowser?.openAgain()}>Open the browser again</button>
        <button onclick={giveUp}>Cancel</button>
      </div>
    </section>
  {:else if step === 2}
    <section class="card">
      <h1>Sign in</h1>
      {#if $signInError}
        <div class="notice error" role="alert">
          <p>{$signInError.message}</p>
          <details>
            <summary>Details</summary>
            <p>{$signInError.detail}</p>
          </details>
        </div>
      {/if}
      <p class="dim">
        Google will say it "hasn't verified this app". That's expected for your own key: choose
        <b>Advanced → Go to {APP_NAME}</b>.
      </p>
      <p class="dim">
        {APP_NAME} asks for <b>read-only</b> access to your files and its own hidden folder for progress.
      </p>
      <button class="primary" disabled={busy} onclick={signIn}>Sign in with Google</button>
    </section>
  {:else if step === 3}
    <section class="card">
      <h1>Choose your Audiobooks folder</h1>
      <FolderPicker onPick={useFolder} />
    </section>
  {:else}
    <section class="card">
      <h1>{booksFound !== null && !scanning ? 'Your library is ready' : 'Scanning your library…'}</h1>
      {#if scanning}
        <div class="scan-bar" aria-hidden="true"><span></span></div>
        <p class="dim">Gathering your tales… {foldersDone} folders scanned</p>
        <p class="dim">You can start listening while chapters and covers finish loading.</p>
      {:else if booksFound !== null}
        <p>Gathering your tales… {foldersDone} folders scanned · {booksFound} {booksFound === 1 ? 'book' : 'books'} found</p>
        <button class="primary" onclick={() => (location.hash = '#/library')}>Go to library</button>
      {:else}
        <div class="actions">
          <button class="primary" onclick={scan}>Scan again</button>
          <button onclick={chooseAgain}>Choose a different folder</button>
        </div>
      {/if}
    </section>
  {/if}
</main>

<style>
  .setup-screen {
    max-width: 520px;
    margin: 0 auto;
  }
  .setup-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 8px 0;
    opacity: 0.85;
  }
  .steps {
    display: flex;
    gap: 6px;
    margin-bottom: 16px;
  }
  .steps span {
    flex: 1;
    height: 3px;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.12);
  }
  .steps span.on {
    background: #fff;
  }
  .dim {
    color: rgba(255, 255, 255, 0.65);
    line-height: 1.45;
  }
  .small {
    font-size: 0.85em;
  }
  .link {
    background: none;
    border: 0;
    color: inherit;
    text-decoration: underline;
    cursor: pointer;
    padding: 0;
  }
  .hand-over {
    display: inline-block;
    padding: 12px 22px;
    border-radius: 999px;
    background: var(--tint-accent);
    color: var(--tint-accent-on);
    font-weight: 600;
    text-decoration: none;
  }
  .scan-bar {
    height: 5px;
    border-radius: 3px;
    background: rgba(255, 255, 255, 0.15);
    overflow: hidden;
  }
  .scan-bar span {
    display: block;
    width: 35%;
    height: 100%;
    background: #fff;
    animation: slide 1.2s ease-in-out infinite;
  }
  /* Plan 1.2 Task 13 (L7). */
  @media (prefers-reduced-motion: reduce) {
    .scan-bar span {
      animation: none;
      width: 100%;
      opacity: 0.6;
    }
  }
  @keyframes slide {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(300%);
    }
  }
</style>
