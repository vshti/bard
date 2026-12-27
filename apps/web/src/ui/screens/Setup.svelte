<script lang="ts">
  import { APP_NAME } from '../constants';
  import { SETUP_DRAFT_KEY } from '../../platform/web/storageKeys';
import { onMount } from 'svelte';
import type { DriveNode } from '../stores/app';
import { folderProblems, getAppContext, library, platformHas, signInError } from '../stores/app';
import { describeFolderError, describeSignInError, type SignInError } from '../signInErrors';
import { parseRoute, setupStepFor } from '../router';
import { openLayer } from '../openLayers';
import type { Credentials } from '../../platform/types';
import Icon from '../icons/Icon.svelte';

// First-run wizard (plan Task 15; plan 1.1 Task 2; screens.html §1):
// 1 key → 2 Google sign-in → 3 library folder → 4 first scan.
let step = $state(1);
/** Plan 3.1 Task 11: where nobody has a key to enter, it begins with 2, which is then called step 1. */
const first = $derived($platformHas.ownKey ? 1 : 2);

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

// Step 3: folder browser. `path[0]` is My Drive; the last entry is current.
let folders = $state<DriveNode[]>([]);
/** Plan 1.2 Task 13 (M8): the folder list's own loading and error states. */
let foldersLoading = $state(false);
let folderError = $state<SignInError | null>(null);
let path = $state<Array<{ id: string; name: string }>>([{ id: 'root', name: 'My Drive' }]);
const current = $derived(path[path.length - 1]);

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
  if (step > first) step -= 1;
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
    if (ctx.auth.state() === 'signed-in') await showFolders();
    else step = 2;
  } catch (e) {
    fail(e);
  } finally {
    busy = false;
  }
}

async function signIn(): Promise<void> {
  const ctx = getAppContext();
  if (!ctx) return;
  error = '';
  signInError.set(null);
  busy = true;
  try {
    await ctx.auth.signIn(); // navigates to Google, or starts the page anew; nothing after runs.
  } catch (e) {
    if (ctx.auth.needsCredentials) fail(e);
    else signInError.set(describeSignInError(e instanceof Error ? e.message : String(e)));
    busy = false;
  }
}

async function showFolders(): Promise<void> {
  path = [{ id: 'root', name: 'My Drive' }];
  step = 3;
  await reloadFolders();
}

async function reloadFolders(): Promise<void> {
  const ctx = getAppContext();
  if (!ctx) return;
  error = '';
  folderError = null;
  foldersLoading = true;
  const at = current.id;
  try {
    const nodes = await ctx.drive.listChildren(at);
    if (current.id === at) folders = nodes.filter((n) => n.isFolder && !n.trashed);
  } catch (e) {
    folders = [];
    folderError = describeFolderError(e instanceof Error ? e.message : String(e));
  } finally {
    if (current.id === at) foldersLoading = false;
  }
}

function openFolder(id: string, name: string): void {
  path = [...path, { id, name }];
  void reloadFolders();
}

function goCrumb(index: number): void {
  path = path.slice(0, index + 1);
  void reloadFolders();
}

// Android's Back goes up a folder first.
$effect(() => (step === 3 && path.length > 1 ? openLayer(() => goCrumb(path.length - 2)) : undefined));

async function useFolder(): Promise<void> {
  const ctx = getAppContext();
  if (!ctx) return;
  busy = true;
  error = '';
  try {
    // `root` is resolved to My Drive's real id by setRootId (A4).
    await ctx.setRootId(current.id);
    step = 4;
    void scan();
  } catch (e) {
    fail(e);
  } finally {
    busy = false;
  }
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
  try {
    await ctx.refreshLibrary((done) => {
      foldersDone = done;
    });
    // With other folders beside it, the refresh goes on without this one.
    const problem = $folderProblems[rootId];
    if (problem) throw new Error(problem === 'gone' ? "This folder can't be found in Drive." : "Bard couldn't read this folder just now.");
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
  const start = setupStepFor(ctx.auth.state(), !!ctx.getRootId(), asked, $platformHas.ownKey);
  if (start === 3) void showFolders();
  else step = start;
});
</script>

<main class="setup-screen">
  <div class="setup-top">
    {#if step > first && !scanning}
      <button class="link" onclick={back}><Icon name="chevron-left" size={16} /> Back</button>
    {:else}
      <span></span>
    {/if}
    <span class="step-label">Step {step - first + 1} of {5 - first}</span>
    <span></span>
  </div>
  <div class="steps" aria-hidden="true">
    {#each [1, 2, 3, 4].slice(first - 1) as n (n)}
      <span class={n <= step ? 'on' : ''}></span>
    {/each}
  </div>

  {#if error}
    <p class="notice error" role="alert">{error}</p>
  {/if}

  {#if step === 1}
    <section class="card">
      <h1>Connect your Google key</h1>
      <p class="dim">
        {APP_NAME} uses your own free Google Cloud key, so only you can reach your Drive.
        <a href="#/guide">How to create one (10 min)</a>
      </p>
      <p class="dim small">
        Authorized JavaScript origin: <code>{origin}</code>
        <button class="copy" aria-label="Copy origin" onclick={() => void copy('origin', origin)}>{copied === 'origin' ? 'Copied' : 'Copy'}</button>
      </p>
      <p class="dim small">
        Authorized redirect URI: <code>{redirectUri}</code>
        <button class="copy" aria-label="Copy redirect URI" onclick={() => void copy('redirect', redirectUri)}>{copied === 'redirect' ? 'Copied' : 'Copy'}</button>
      </p>
      <label>
        Client ID
        <input type="text" bind:value={clientId} autocomplete="off" />
      </label>
      <label>
        Client secret
        <input type="password" bind:value={clientSecret} autocomplete="off" />
      </label>
      <button class="primary" disabled={busy || !clientId.trim() || !clientSecret.trim()} onclick={saveCredentials}>
        {busy ? 'Saving…' : 'Continue'}
      </button>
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
      {#if $platformHas.ownKey}
        <p class="dim">
          Google will say it "hasn't verified this app". That's expected for your own key: choose
          <b>Advanced → Go to {APP_NAME}</b>.
        </p>
      {:else}
        <p class="dim">
          If Google says it "hasn't verified this app", choose <b>Advanced → Go to {APP_NAME}</b>.
        </p>
      {/if}
      <p class="dim">
        {APP_NAME} asks for <b>read-only</b> access to your files and its own hidden folder for progress.
      </p>
      <button class="primary" disabled={busy} onclick={signIn}>Sign in with Google</button>
    </section>
  {:else if step === 3}
    <section class="card">
      <h1>Choose your Audiobooks folder</h1>
      <nav class="crumbs" aria-label="Folder path">
        {#each path as crumb, i (crumb.id)}
          {#if i > 0}<Icon name="chevron-right" size={14} />{/if}
          {#if i < path.length - 1}
            <button class="link" onclick={() => goCrumb(i)}>{crumb.name}</button>
          {:else}
            <strong>{crumb.name}</strong>
          {/if}
        {/each}
      </nav>
      {#if foldersLoading}
        <p class="notice" role="status">Loading folders…</p>
      {:else if folderError}
        <div class="notice error" role="alert">
          <p>{folderError.message}</p>
          <details>
            <summary>Details</summary>
            <p>{folderError.detail}</p>
          </details>
          <button onclick={() => void reloadFolders()}>Try again</button>
        </div>
      {:else if folders.length === 0}
        <p class="notice">No subfolders here. You can still use this folder.</p>
      {:else}
        <ul class="folder-list">
          {#each folders as folder (folder.id)}
            <li>
              <button onclick={() => openFolder(folder.id, folder.name)}><Icon name="folder" size={18} /> {folder.name}</button>
            </li>
          {/each}
        </ul>
      {/if}
      <button class="primary" disabled={busy || foldersLoading || folderError !== null} onclick={useFolder}>Use “{current.name}”</button>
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
          <button onclick={() => void showFolders()}>Choose a different folder</button>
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
  .crumbs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    margin-bottom: 8px;
  }
  .link {
    background: none;
    border: 0;
    color: inherit;
    text-decoration: underline;
    cursor: pointer;
    padding: 0;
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
