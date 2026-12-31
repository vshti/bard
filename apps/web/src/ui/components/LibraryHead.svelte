<script lang="ts">
  /**
   * The head of the Library's pages. On a phone they are one place with three parts, as its menu has no room for each;
   * a wide window has them all in its menu.
   */
  import { platformHas } from '../stores/app';
  import { isWide, searchOpen } from '../stores/layout';
  import Icon from '../icons/Icon.svelte';
  import { addOpen, addShare } from '../addBooks';
  import { authState } from '../stores/app';

  let { current, title }: { current: 'books' | 'series' | 'downloads'; title: string } = $props();

  const PARTS = [
    { name: 'books', label: 'Books', href: '#/library' },
    { name: 'series', label: 'Series', href: '#/series' },
    { name: 'downloads', label: 'Downloads', href: '#/downloads' },
  ];
</script>

{#snippet add()}
  {#if $authState === 'signed-in'}
    <button class={['add-books', $isWide && 'wide']} aria-label={$addShare === null ? 'Add books' : `Adding books, ${$addShare}%`} aria-haspopup="dialog" onclick={() => addOpen.set(true)}>
      <Icon name="plus" size={$isWide ? 16 : 20} />{#if $addShare !== null}<span>{$addShare}%</span>{:else if $isWide}<span>Add books</span>{/if}
    </button>
  {/if}
{/snippet}

{#if $isWide}
  {#if current === 'books'}<div class="library-head"><h1>{title}</h1>{@render add()}</div>{:else}<h1>{title}</h1>{/if}
{:else}
  <div class="library-head">
    <h1>{current === 'books' ? title : 'Library'}</h1>
    <!-- The books have a field of their own, which finds among them. -->
    {#if current !== 'books'}<button aria-label="Search" aria-haspopup="dialog" onclick={() => searchOpen.set(true)}><Icon name="search" size={20} /></button>{:else}{@render add()}{/if}
  </div>
  <nav class="library-tabs" aria-label="Library">
    {#each PARTS.filter((p) => p.name !== 'downloads' || $platformHas.downloads) as p (p.name)}
      <a href={p.href} aria-current={p.name === current ? 'page' : undefined}>{p.label}</a>
    {/each}
  </nav>
{/if}

<style>
  .library-head .add-books {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: auto;
    min-width: 44px;
    font-size: 14px;
  }
  .library-head .wide {
    padding: 0 16px;
    border-radius: 999px;
    background: var(--glass);
  }
</style>
