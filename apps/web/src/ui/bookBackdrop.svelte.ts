/**
 * What lies behind a book on its own page and on Home: the user's own picture for this window's shape, else the other
 * one, else the colours of its cover. Call it while a component is being set up.
 */
import { untrack } from 'svelte';
import { fromStore } from 'svelte/store';
import { bookBackgrounds, coverUrls, getAppContext } from './stores/app';
import { eInk } from './stores/eInk';
import { glowOf } from './theme/coverGlow';
import { shadeOf } from './theme/heroShade';

export interface BackdropPicture {
  name: string;
  url: string;
  /** 0 to 1: the black that text on it needs. */
  shade: number;
}

export interface BackdropWishes {
  /** Where this holds, the wide picture comes first. By itself as in app.css: from here on Home's text stands beside the cover. */
  wideWhen?: string;
  /** False where the cover's colours aren't used. */
  hasGlow?: boolean;
}

export function bookBackdrop(
  bookId: () => string | undefined,
  { wideWhen = '(min-width: 900px)', hasGlow = true }: BackdropWishes = {},
): { readonly picture: BackdropPicture | null; readonly glow: string[] | null } {
  const ctx = getAppContext();
  const covers = fromStore(coverUrls);
  const backgrounds = fromStore(bookBackgrounds);
  const isEInk = fromStore(eInk);

  /** The light, once the cover's colours are known. The last one stays until then. */
  let glow = $state.raw<string[] | null>(null);
  const coverUrl = $derived(hasGlow ? covers.current[bookId() ?? ''] : undefined);
  $effect(() => {
    const url = coverUrl;
    if (!url) return void (glow = null);
    let isOld = false;
    void glowOf(url).then((colours) => {
      if (!isOld) glow = colours;
    });
    return () => (isOld = true);
  });

  const wideWindow = window.matchMedia?.(wideWhen);
  let isWide = $state(wideWindow?.matches ?? true);
  $effect(() => {
    const look = (): void => void (isWide = wideWindow.matches);
    wideWindow?.addEventListener('change', look);
    return () => wideWindow?.removeEventListener('change', look);
  });
  /** An e-ink screen has none. */
  const wanted = $derived.by(() => {
    const all = backgrounds.current[bookId() ?? ''];
    if (!all || isEInk.current) return [];
    return (isWide ? [all.wide, all.tall] : [all.tall, all.wide]).filter((name) => name !== undefined);
  });
  let picture = $state.raw<BackdropPicture | null>(null);
  /** Not the last book's, until this one's is there. */
  const shown = $derived(picture && wanted.includes(picture.name) ? picture : null);
  /** One is looked for: the colours would only flash by. Not for long, as it may have to come from Drive. */
  let waits = $state(false);
  $effect(() => {
    const names = wanted;
    waits = false; // of an earlier look, which counts no more
    if (names.length === 0) return void (picture = null);
    if (untrack(() => picture?.name) === names[0]) return;
    let isOld = false;
    waits = true;
    const timer = setTimeout(() => (waits = false), 600);
    void (async () => {
      for (const name of names) {
        const image = (await ctx?.services.background(name)) ?? null;
        const shade = image ? await shadeOf(image) : 0;
        if (isOld) return;
        if (!image) continue;
        picture = { name, url: URL.createObjectURL(image), shade };
        return;
      }
      picture = null; // none to be had now: the colours
    })().finally(() => {
      if (!isOld) waits = false;
    });
    return () => {
      isOld = true;
      clearTimeout(timer);
    };
  });
  $effect(() => {
    const url = picture?.url;
    return () => void (url && URL.revokeObjectURL(url));
  });

  return {
    get picture() {
      return shown;
    },
    get glow() {
      return waits ? null : glow;
    },
  };
}
