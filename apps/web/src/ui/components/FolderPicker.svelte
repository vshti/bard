<script lang="ts" module>
  export interface PickedFolder {
    id: string;
    name: string;
  }
  /** Where it starts. `root` is Drive's own name for My Drive. */
  export const START: readonly PickedFolder[] = [{ id: 'root', name: 'My Drive' }];
  /** No folder of Drive has this id. */
  const SHARED: PickedFolder = { id: 'shared-with-me', name: 'Shared with me' };
</script>

<script lang="ts">
  // Plan 4.1 Task 7, out of Setup: walks through the folders in Drive to choose one. It starts in My Drive, whose
  // list also leads to what others share.
  import { tick, untrack } from 'svelte';
  import { getAppContext, type DriveNode } from '../stores/app';
  import { openLayer } from '../openLayers';
  import { describeFolderError, type SignInError } from '../signInErrors';
  import Icon from '../icons/Icon.svelte';

  let {
    onPick,
    path = $bindable(START),
    onGo = (to) => (path = to),
  }: {
    /** What it rejects with is said here. */
    onPick: (id: string, name: string) => Promise<void>;
    /** From the start to the folder that shows. */
    path?: readonly PickedFolder[];
    /** With `path`: who keeps the path elsewhere changes it there. */
    onGo?: (to: readonly PickedFolder[]) => void;
  } = $props();

  let folders = $state<DriveNode[]>([]);
  let loading = $state(true);
  let error = $state<SignInError | null>(null);
  /** Of choosing the folder that shows. */
  let pickError = $state<SignInError | null>(null);
  let busy = $state(false);
  let here = $state<HTMLElement>();

  const current = $derived(path[path.length - 1]!);
  const isShared = $derived(current.id === SHARED.id);

  async function load(): Promise<void> {
    const drive = getAppContext()?.drive;
    if (!drive) return;
    const { id } = current;
    error = null;
    pickError = null;
    loading = true;
    try {
      const nodes = await (id === SHARED.id ? drive.listSharedFolders() : drive.listChildren(id));
      if (current.id === id) folders = nodes.filter((n) => n.isFolder && !n.trashed);
    } catch (e) {
      if (current.id === id) error = describeFolderError(e);
    } finally {
      if (current.id === id) loading = false;
    }
  }

  let shown = '';
  $effect(() => {
    if (current.id === shown) return;
    const isFirst = shown === '';
    shown = current.id;
    untrack(() => void load());
    // What was pressed has gone from the page.
    if (!isFirst) void tick().then(() => here?.focus());
  });

  // Android's Back goes up a folder first.
  $effect(() => (path.length > 1 ? openLayer(() => onGo(path.slice(0, -1))) : undefined));

  async function pick(): Promise<void> {
    if (busy) return;
    const { id, name } = current;
    busy = true;
    try {
      await onPick(id, name);
    } catch (e) {
      if (current.id === id) pickError = describeFolderError(e, "Couldn't choose this folder.");
    } finally {
      busy = false;
    }
  }

  /** It leaves the page, or starts it anew. */
  async function signIn(): Promise<void> {
    await getAppContext()?.auth.signIn().catch(() => {}); // the button stays, to try once more
  }
</script>

{#snippet failure(why: SignInError, again: () => void)}
  <div class="notice error" role="alert">
    <!-- Its words anew each time, so that they are read out again; Try again stays, and keeps the focus. -->
    {#key why}<p>{why.message}</p>{/key}
    <details>
      <summary>Details</summary>
      <p>{why.detail}</p>
    </details>
    {#if why.expired}
      <button class="primary" onclick={signIn}>Sign in again</button>
    {:else}
      <button onclick={again}>Try again</button>
    {/if}
  </div>
{/snippet}

{#snippet row(folder: PickedFolder)}
  <li>
    <button onclick={() => onGo([...path, { id: folder.id, name: folder.name }])}><Icon name="folder" size={18} /> {folder.name}</button>
  </li>
{/snippet}

<nav class="crumbs" aria-label="Folder path">
  {#each path as crumb, i (crumb.id)}
    {#if i > 0}<Icon name="chevron-right" size={14} />{/if}
    {#if i < path.length - 1}
      <!-- What others share is not in My Drive. -->
      <button class="link" onclick={() => onGo(path.slice(0, i + 1))}>{path[i + 1]!.id === SHARED.id ? 'Google Drive' : crumb.name}</button>
    {:else}
      <strong bind:this={here} tabindex="-1">{crumb.name}</strong>
    {/if}
  {/each}
</nav>
{#if loading}
  <p class="notice" role="status">Loading folders…</p>
{:else if error}
  {@render failure(error, () => void load())}
{:else}
  {#if folders.length === 0}
    <p class="notice">{isShared ? 'No one has shared a folder with you.' : 'No subfolders here. You can still use this folder.'}</p>
  {/if}
  <ul class="folder-list">
    {#if path.length === 1}{@render row(SHARED)}{/if}
    {#each folders as folder (folder.id)}{@render row(folder)}{/each}
  </ul>
{/if}
{#if pickError}
  {@render failure(pickError, () => void pick())}
{/if}
{#if !isShared}
  <button class="primary" disabled={busy || loading || error !== null} onclick={pick}>Use “{current.name}”</button>
{/if}

<style>
  .crumbs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    min-height: 44px; /* as with a link in it, so that the list stays where it is */
    margin-bottom: 8px;
  }
  .crumbs strong {
    overflow-wrap: anywhere;
  }
  .link {
    background: none;
    border: 0;
    color: inherit;
    text-decoration: underline;
    cursor: pointer;
    padding: 0;
  }
  .folder-list button {
    min-height: 44px;
    overflow-wrap: anywhere;
  }
</style>
