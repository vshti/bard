<script lang="ts">
// In-app copy of the Google key guide (plan 1.1 Task 2). Bundled so it works
// offline and on self-hosted builds. Plan 1.2 Task 13 (M12): converted from
// the Markdown to HTML at build time (`build/markdown.ts`), so it reads as a
// page, with copy buttons for the two scopes.
import guideHtml from '../../../../../docs/google-cloud-setup.md?html';
import Icon from '../icons/Icon.svelte';

const SCOPES = ['https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/drive.appdata'];
let copied = $state('');

async function copy(scope: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(scope);
    copied = scope;
  } catch {
    copied = '';
  }
}
</script>

<main class="guide-screen">
  <p><a href="#/setup/key"><Icon name="chevron-left" size={16} /> Back to setup</a></p>
  <aside class="guide-scopes" aria-label="Scopes to add">
    <p>The two scopes to add in step 3:</p>
    <ul>
      {#each SCOPES as scope (scope)}
        <li>
          <code>{scope}</code>
          <button class="copy" aria-label={`Copy ${scope}`} onclick={() => void copy(scope)}>{copied === scope ? 'Copied' : 'Copy'}</button>
        </li>
      {/each}
    </ul>
  </aside>
  <!-- Our own build-time HTML from a checked-in Markdown file. -->
  <article class="guide">{@html guideHtml}</article>
</main>

<style>
  .guide {
    font-family: inherit;
    line-height: 1.55;
    max-width: 760px;
  }
  .guide :global(table) {
    border-collapse: collapse;
    width: 100%;
  }
  .guide :global(th),
  .guide :global(td) {
    border: 1px solid var(--glass-border);
    padding: 6px 8px;
    text-align: left;
    vertical-align: top;
  }
  .guide :global(blockquote) {
    margin: 0;
    padding: 4px 14px;
    border-left: 3px solid var(--glass-border);
    color: var(--text-dim);
  }
  .guide-scopes ul {
    list-style: none;
    padding: 0;
  }
  .guide-scopes li {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-bottom: 6px;
  }
</style>
