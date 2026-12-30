<script lang="ts">
  /** Plan 6.1: right of the page of a narrated book: its cover and all the buttons of the voice. */
  import { untrack } from 'svelte';
  import { isOn, type VoiceState } from '../../app/voice';
  import { previousChapterTarget } from '../../core/player/rules';
  import type { Narration } from '../../core/reading/narration';
  import CoverArt from '../components/CoverArt.svelte';
  import ChapterProgress from '../components/player/ChapterProgress.svelte';
  import Icon from '../icons/Icon.svelte';
  import { bookFraction, chapterBounds } from '../progress';
  import { drawnState, wholeMinutes } from '../stores/drawnState';
  import type { Shown } from './bookView';
  import VoiceControls from './VoiceControls.svelte';

  let {
    style,
    bookId,
    title,
    said,
    shown,
    getNarration,
    onPlay,
    onPause,
    onSkip,
    onSpeed,
    onSeek,
    onClose,
  }: {
    /** The card's own colours. */
    style: string;
    bookId: string;
    title: string;
    said: VoiceState;
    shown: Shown | null;
    getNarration: () => Promise<Narration>;
    onPlay: () => void;
    onPause: () => void;
    onSkip: (by: 1 | -1) => void;
    onSpeed: (rate: number) => void;
    onSeek: (file: number, ms: number) => void;
    onClose: () => void;
  } = $props();

  let narration = $state.raw<Narration | null>(null);
  // Again when it speaks: without a connection it may not have come before.
  $effect(() => {
    void said.playing;
    if (untrack(() => narration)) return;
    let over = false;
    getNarration().then((n) => over || (narration = n), () => {});
    return () => (over = true);
  });

  const parts = $derived(narration?.parts.parts ?? []);
  const totalMs = $derived(parts.reduce((sum, p) => sum + p.durationMs, 0));
  const startOf = (file: number): number => parts.slice(0, file).reduce((sum, p) => sum + p.durationMs, 0);

  /** Where it speaks, or would on Play. Null after the last words. */
  const bookMs = $derived.by((): number | null => {
    if (!narration) return null;
    const heard = $drawnState?.bookId === bookId ? $drawnState.bookMs : null;
    if (said.playing && heard !== null) return heard;
    if (!shown) return null;
    const next = said.sentence && isOn(said.sentence, shown) ? said.sentence : narration.startingOn(shown.place, shown.end);
    if (!next) return null;
    const from = startOf(next.file);
    return from + ((next === said.sentence ? said.ms : null) ?? next.beginMs);
  });
  const chapters = $derived(narration?.chapters ?? []);
  const chapterIndex = $derived(Math.max(0, chapters.map((c) => c.startMs <= (bookMs ?? 0)).lastIndexOf(true)));

  function seek(ms: number): void {
    let file = 0;
    let left = Math.max(0, ms);
    while (file < parts.length - 1 && left >= parts[file]!.durationMs) left -= parts[file++]!.durationMs;
    onSeek(file, left);
  }
  function chapter(by: 1 | -1): void {
    if (bookMs === null) return;
    const { startMs, endMs } = chapterBounds(chapters, chapterIndex, totalMs);
    if (by > 0) return void (chapterIndex + 1 < chapters.length && seek(endMs));
    seek(chapterIndex === 0 ? 0 : previousChapterTarget(bookMs, startMs, chapters[chapterIndex - 1]!.startMs));
  }
</script>

<aside class="reader-side right" {style} aria-label="Audio panel">
  <button class="reader-icon reader-side-close" aria-label="Close audio panel" onclick={onClose}><Icon name="close" size={18} /></button>
  <div class="reader-voice">
    <CoverArt {bookId} {title} voice ebook class="reader-voice-cover" />
    <p class="reader-voice-title">{title}</p>
    {#if bookMs !== null && chapters.length}
      <p class="reader-voice-chapter">{chapters[chapterIndex]!.title}</p>
      <ChapterProgress at={{ chapters, chapterIndex, bookMs, totalMs }} onSeek={seek} />
    {/if}
    <div class="reader-voice-tools">
      <VoiceControls {said} {onPlay} {onPause} {onSkip} {onSpeed} onChapter={bookMs !== null && chapters.length > 1 ? chapter : undefined} isLastChapter={chapterIndex === chapters.length - 1} />
    </div>
    {#if bookMs !== null}
      <p class="reader-voice-book"><span>{Math.floor(bookFraction(bookMs, totalMs) * 100)}% of book</span><span>{wholeMinutes(totalMs - bookMs)} left</span></p>
    {/if}
  </div>
</aside>
