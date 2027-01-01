/**
 * The voice of a paired phone, and the page here: the phone reads a narrated ebook aloud, and this device, an e-reader
 * most of the time, shows the page that is spoken. The two talk over Bluetooth, so without a network too. "Phone" here is
 * also any other device that is linked (`voiceSource.ts`).
 *
 * It lies around the voice of this device (`voice.ts`) and looks the same to the reader. While the page goes along with
 * the phone, the place in the book is the phone's, which stores it, and the buttons here are the phone's too.
 */
import { get, writable, type Readable } from 'svelte/store';
import type { Narration, Sentence } from '../core/reading/narration';
import type { TextPlace } from '../core/reading/units';
import { samePlace } from '../core/sync/place';
import type { PairedDevice, PhoneAsk, PhoneLink, PhoneSpeech } from '../platform/types';
import type { OpenedBook, Reading, Unreadable } from './reading';
import { isOn, type PhoneState, type Voice, type VoiceState } from './voice';

export interface FollowingDeps {
  own: Voice;
  link: Pick<PhoneLink, 'call' | 'leave' | 'ask' | 'onSpeech'>;
  /** The phone that was chosen on this device; null without one. */
  phone: Readable<PairedDevice | null>;
  reading: Pick<Reading, 'narrationOf' | 'heard'>;
  /** Whether this device plays anything itself. */
  plays(): boolean;
  pauseOwn(): void;
}

/** The phone speaks once a second. After this long without a word the page waits. */
const AHEAD_MS = 4000;
/** The sound's clock and the timer's differ a little. */
const LEAST_WAIT_MS = 15;
/** Play waits this long for the phone: it may have to get the book first. */
const ANSWER_MS = 8000;
/** What the phone said before it heard of a jump is still on its way for so long. */
const JUMP_MS = 1500;
const NEAR_MS = 3000;
/** So far into a sentence, "previous" says it again. */
const AGAIN_MS = 1500;
/** A page that was opened to go along waits this long for the voice. */
const WISH_MS = 15_000;

type Page = { place: TextPlace; end: TextPlace };

/** What the phone says of the book that is open here. */
interface Said {
  part: number;
  ms: number;
  rate: number;
  plays: boolean;
  sounds: boolean;
  device: string;
  /** By the phone's clock, and by this one's. */
  at: number;
  heardAt: number;
}

export function createFollowing(deps: FollowingDeps): Voice & { stop(): void } {
  const { own, link, reading } = deps;

  let chosen: PairedDevice | null = null;
  let at: { bookId: string; opened: OpenedBook; page(): Page | null } | null = null;
  let said: Said | null = null;
  /** The page goes along whenever the phone reads. */
  let joined = false;
  /** It does so now, and the place is the phone's. */
  let going = false;
  let refused = false;
  let lost = false;
  /** `ReadingPlace.read` when the page was last where Bard, or the phone, had brought it. */
  let readAt = 0;
  /** Where the page was sent to by a button here. */
  let jump: { part: number; ms: number; until: number } | null = null;
  /** Play was asked of the phone, and it hasn't answered. */
  let asking: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isCalling = false;
  /** The page is opened to go along with the voice, whatever it was at before. */
  let wishUntil = 0;

  let ownState: VoiceState = get(own.state);
  let theirs: Pick<VoiceState, 'playing' | 'sentence' | 'status' | 'speed'> = { playing: false, sentence: null, status: 'ready', speed: 1 };
  const store = writable<VoiceState>(ownState);
  let shown = ownState;
  const phone = writable<PhoneState>({ name: '', follows: false, offers: null, lost: false });
  let phoneShown = get(phone);

  function tell(): void {
    const next: VoiceState = joined && at ? { bookId: at.bookId, ...theirs } : ownState;
    const isSame = next.bookId === shown.bookId && next.playing === shown.playing && next.sentence?.index === shown.sentence?.index && next.status === shown.status && next.speed === shown.speed;
    if (!isSame) store.set((shown = next));
    const offers = said?.plays && !joined ? (refused ? 'quietly' : 'asks') : null;
    const now: PhoneState = { name: chosen?.name ?? '', follows: joined, offers, lost };
    if (now.name !== phoneShown.name || now.follows !== phoneShown.follows || now.offers !== phoneShown.offers || now.lost !== phoneShown.lost) phone.set((phoneShown = now));
  }
  const set = (change: Partial<typeof theirs>): void => {
    theirs = { ...theirs, ...change };
    tell();
  };

  const stopOwn = own.state.subscribe((s) => {
    ownState = s;
    if (s.playing && joined) {
      // Play here was chosen over the phone, and this device's own voice has the place now.
      going = false;
      clearTimeout(timer);
      part();
    }
    tell();
  });

  const narration = (): Narration | undefined => (at ? reading.heard(at.bookId) : undefined);
  /** Where the voice is now, as far as it is known. */
  function spot(s: Said): number {
    return s.ms + (s.sounds ? Math.min(Date.now() - s.heardAt, AHEAD_MS) * s.rate : 0);
  }

  // ---- which sentence, by one timer for each
  function follow(): void {
    clearTimeout(timer);
    const n = narration();
    if (!going || !said || !n) return;
    const ms = spot(said);
    set({ sentence: n.at(said.part, ms) });
    const next = said.sounds ? n.nextIn(said.part, ms) : null;
    if (next !== null && Date.now() - said.heardAt < AHEAD_MS) timer = setTimeout(follow, Math.max(LEAST_WAIT_MS, (next - ms) / said.rate));
  }

  function answered(): void {
    clearTimeout(asking);
    asking = undefined;
  }

  /** The voice has the place from here on. */
  function go(): void {
    if (!at || !said) return;
    answered();
    wishUntil = 0;
    going = joined = true;
    refused = lost = false;
    void at.opened.place.spoken();
    theirs = { ...theirs, playing: true, status: 'ready', speed: said.rate };
    follow();
  }

  /** The voice has stopped, or can't be heard: the page has the place again. */
  function rest(): void {
    if (!going || !at || !said) return;
    going = false;
    clearTimeout(timer);
    const n = narration();
    const { place } = at.opened;
    place.silent();
    if (n) {
      const ms = spot(said);
      // Set before `playing`: from here on that is where the page counts from.
      theirs = { ...theirs, sentence: n.at(said.part, ms) };
      void place.along({ place: n.placeAt(said.part, ms), deviceId: said.device, listenedAt: new Date(said.at + ms - said.ms).toISOString() });
    }
    readAt = place.read;
    set({ playing: false });
  }

  /** From here on the page is this device's own again. */
  function part(): void {
    rest();
    answered();
    joined = lost = false;
    theirs = { playing: false, sentence: null, status: 'ready', speed: 1 };
    tell();
  }

  /** Bard never takes the page away from under somebody who reads: only when it still is where Bard had brought it, or where the voice is. */
  function mayGo(n: Narration, s: Said): boolean {
    if (refused || deps.plays() || ownState.status === 'getting') return false;
    const { place } = at!.opened;
    if (!place.asks && !place.holdsRead && place.read === readAt) return true;
    const page = at!.page();
    const sentence = n.at(s.part, s.ms);
    return !!page && !!sentence && (isOn(sentence, page) || samePlace(n.placeOf(sentence), n.placeOf(n.startingOn(page.place, page.end) ?? sentence), n.parts));
  }

  // ---- what the phone says

  let hearings = 0;
  async function onSpeech(speech: PhoneSpeech | null): Promise<void> {
    const now = at;
    if (!now || !isCalling) return;
    const hearing = ++hearings;
    if (!speech) {
      const was = going;
      rest();
      said = null;
      lost = joined && (was || lost);
      return tell();
    }
    lost = false;
    if (speech.v !== 1 || speech.book !== now.bookId || !speech.file) {
      // Another book, or none.
      if (joined && speech.book) part();
      else rest();
      said = null;
      return tell();
    }
    let n = narration();
    if (!n) {
      if (!speech.plays) return tell();
      try {
        n = await reading.narrationOf(now.bookId);
      } catch (err) {
        if (at !== now || hearing !== hearings) return;
        // What the phone reads can't be found on the page.
        if (!refused) {
          joined = true;
          set({ status: err instanceof Error && 'why' in err ? (err.why as Unreadable) : 'offline' });
        }
        return;
      }
      if (at !== now || hearing !== hearings) return; // it has said something newer
    }
    const index = n.parts.parts.findIndex((p) => p.fileId === speech.file);
    if (index < 0) return joined ? set({ status: 'changed' }) : tell();
    const next: Said = {
      part: index,
      ms: speech.ms ?? 0,
      rate: speech.rate || 1,
      plays: speech.plays === true,
      sounds: speech.plays === true && speech.sounds === true,
      device: speech.device ?? '',
      at: speech.at ?? Date.now(),
      heardAt: Date.now(),
    };
    if (jump && Date.now() < jump.until && !(next.part === jump.part && Math.abs(next.ms - jump.ms) < NEAR_MS)) {
      if (next.plays === said?.plays) return; // it hasn't heard of the jump yet
    } else jump = null;
    const was = said;
    said = next;
    if (going) {
      if (!next.plays) {
        // Where it stopped, to the moment.
        return rest();
      }
      void now.opened.place.spoken(); // the place may have come back meanwhile, as Bard came back to the screen
      if (theirs.speed !== next.rate || theirs.status !== 'ready') set({ speed: next.rate, status: 'ready' });
      return follow();
    }
    if (next.plays && (asking || Date.now() < wishUntil || mayGo(n, next))) return go();
    if (joined && next.plays && !was?.plays) {
      // It reads on, and the reader has gone on by themselves since: they are asked.
      joined = false;
    }
    tell();
  }
  const stopLink = link.onSpeech((s) => void onSpeech(s));

  // ---- calling

  function call(): void {
    const wanted = !!at && !!chosen && !(typeof document !== 'undefined' && document.visibilityState === 'hidden');
    if (wanted === isCalling) return;
    isCalling = wanted;
    if (wanted) return void link.call(chosen!.address).catch(() => {});
    rest();
    answered();
    said = null;
    if (theirs.status === 'getting') theirs.status = 'ready';
    tell();
    void link.leave().catch(() => {});
  }
  const stopChosen = deps.phone.subscribe((p) => {
    if (p?.address === chosen?.address) return;
    if (isCalling) {
      const was = at;
      part();
      at = null;
      call();
      at = was;
    }
    chosen = p;
    refused = false;
    call();
    tell();
  });
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', call);

  const ask = (what: PhoneAsk): Promise<boolean> => link.ask(what).catch(() => false);

  function attach(opened: OpenedBook, page: () => Page | null): () => void {
    const leaveOwn = own.attach(opened, page);
    const mine = (at = { bookId: opened.book.id, opened, page });
    said = jump = null;
    joined = refused = lost = false;
    readAt = opened.place.read;
    theirs = { playing: false, sentence: null, status: 'ready', speed: 1 };
    call();
    tell();
    return () => {
      if (at === mine) {
        rest();
        answered();
        joined = lost = false;
        at = null;
        hearings++;
        call();
      }
      leaveOwn();
      tell();
    };
  }

  // ---- the buttons

  /** The sentence that the voice starts with for the page: the one where it stopped, while that is there. */
  function startFor(n: Narration): Sentence | null {
    const page = at?.page();
    if (!page) return null;
    const { sentence } = theirs;
    return sentence && isOn(sentence, page) ? sentence : n.startingOn(page.place, page.end);
  }

  async function send(to: Sentence, n: Narration): Promise<void> {
    if (!at) return;
    jump = { part: to.file, ms: to.beginMs, until: Date.now() + JUMP_MS };
    if (said) said = { ...said, part: to.file, ms: to.beginMs, heardAt: Date.now() };
    if (going) follow();
    await ask({ do: 'seek', book: at.bookId, file: n.parts.parts[to.file]!.fileId, ms: Math.round(to.beginMs) });
  }

  async function play(from?: Sentence | null): Promise<void> {
    const n = narration();
    if (!at || going || asking) return;
    const { bookId } = at;
    set({ status: 'getting' });
    asking = setTimeout(() => {
      asking = undefined;
      set({ status: 'phone' });
    }, ANSWER_MS);
    if (n) {
      const start = from ?? startFor(n);
      if (!start) return answered(), set({ status: 'over' });
      // Else it goes on to the moment.
      if (from || start.index !== theirs.sentence?.index) await send(start, n);
    }
    if ((await ask({ do: 'play', book: bookId })) || !asking) return;
    answered();
    set({ status: 'phone' });
  }

  function pause(): void {
    if (asking) {
      answered();
      set({ status: 'ready' });
    }
    void ask({ do: 'pause' });
  }

  async function skip(by: 1 | -1): Promise<Sentence | null> {
    const n = narration();
    if (!n || !at || asking) return null;
    if (going && said) {
      const ms = spot(said);
      const current = n.at(said.part, ms);
      if (!current) return null;
      const to = by < 0 && ms - current.beginMs > AGAIN_MS ? current : n.sentence(current.index + by);
      if (to) await send(to, n);
      return to;
    }
    const page = at.page();
    if (!page) return null;
    const current = theirs.sentence && isOn(theirs.sentence, page) ? theirs.sentence : null;
    const first = n.startingOn(page.place, page.end);
    const to = current ? n.sentence(current.index + by) : by > 0 ? first : first && n.sentence(first.index - 1);
    if (!to) {
      if (by > 0) set({ status: 'over' });
      return null;
    }
    const { opened } = at;
    set({ sentence: to, status: 'ready' });
    await send(to, n);
    await opened.place.turned({ place: n.toText(n.placeOf(to)), atEnd: false }).catch(() => {});
    readAt = opened.place.read;
    return to;
  }

  function leave(): void {
    refused = true;
    wishUntil = 0;
    part();
  }

  return {
    state: { subscribe: store.subscribe },
    attach,
    play: () => (joined ? play() : own.play()),
    async playFrom(place) {
      if (!joined) return own.playFrom(place);
      const n = narration();
      const to = n?.startingOn(place, { ...place, unit: place.unit + 1 });
      if (!n || !to) return set({ status: n ? 'over' : 'changed' });
      return going ? send(to, n) : play(to);
    },
    ready() {
      if (joined) leave(); // the player here is what they want
      return own.ready();
    },
    pause: () => (joined ? pause() : own.pause()),
    skip: (by) => (joined ? skip(by) : own.skip(by)),
    setSpeed: (rate) => (joined ? undefined : own.setSpeed(rate)),
    back: () => own.back(),
    spokenNow: (bookId) => (going && at?.bookId === bookId ? theirs.sentence : own.spokenNow(bookId)),
    phone: {
      state: { subscribe: phone.subscribe },
      follow() {
        if (!at || !said?.plays) return;
        refused = false;
        if (deps.plays()) deps.pauseOwn();
        go();
      },
      want() {
        wishUntil = Date.now() + WISH_MS;
        if (deps.plays()) deps.pauseOwn();
      },
      leave,
    },
    stop() {
      clearTimeout(timer);
      answered();
      stopOwn();
      stopLink();
      stopChosen();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', call);
      if (isCalling) void link.leave().catch(() => {});
    },
  };
}
