<script lang="ts">
  /**
   * The head of the Library's pages. On a phone they are one place with three parts, as its menu has no room for each;
   * a wide window has them all in its menu.
   */
  import { platformHas } from '../stores/app';
  import { isWide, searchOpen } from '../stores/layout';
  import Icon from '../icons/Icon.svelte';

  let { current, title }: { current: 'books' | 'series' | 'downloads'; title: string } = $props();

  const PARTS = [
    { name: 'books', label: 'Books', href: '#/library' },
    { name: 'series', label: 'Series', href: '#/series' },
    { name: 'downloads', label: 'Downloads', href: '#/downloads' },
  ];
</script>

{#if $isWide}
  <h1>{title}</h1>
{:else}
  <div class="library-head">
    <h1>{current === 'books' ? title : 'Library'}</h1>
    <!-- The books have a field of their own, which finds among them. -->
    {#if current !== 'books'}<button aria-label="Search" aria-haspopup="dialog" onclick={() => searchOpen.set(true)}><Icon name="search" size={20} /></button>{/if}
  </div>
  <nav class="library-tabs" aria-label="Library">
    {#each PARTS.filter((p) => p.name !== 'downloads' || $platformHas.downloads) as p (p.name)}
      <a href={p.href} aria-current={p.name === current ? 'page' : undefined}>{p.label}</a>
    {/each}
  </nav>
{/if}
