<script lang="ts">
  import type { Dictionary } from '../../app/dictionary';
  import PictureView from '../reader/PictureView.svelte';
  import WordSheet from '../reader/WordSheet.svelte';
  import { openLayer } from '../openLayers';
  import '../reader/reader.css';

  let { dictionary, asked, onClose }: { dictionary: Dictionary; asked: { word: string; language: string } | null; onClose: () => void } = $props();
  let picture = $state.raw<{ src: string; alt: string } | null>(null);
  const closePicture = (): void => void (picture = null);
  $effect(() => {
    void asked;
    picture = null;
  });
  $effect(() => (picture ? openLayer(closePicture) : undefined));
  function onKeydown(e: KeyboardEvent): void {
    if (!picture || e.key !== 'Escape') return;
    e.preventDefault();
    closePicture();
  }
</script>

<svelte:window onkeydowncapture={onKeydown} />

<div class="explain-host">
  <WordSheet open={!!asked} word={asked?.word ?? ''} language={asked?.language ?? ''} {asked} {dictionary} pictureFirst onPicture={(src, alt) => (picture = { src, alt })} {onClose} />
  {#if picture}<PictureView src={picture.src} alt={picture.alt} outside onClose={closePicture} />{/if}
</div>
