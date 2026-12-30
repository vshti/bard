/**
 * Bard mode: the worlds that stories happen in, one after another along an endless street, oldest first. The open book
 * says where the bard is; each page of the menu lies in another one, so that the times and genres mix.
 */
export type Kind =
  | 'fox' | 'cat' | 'black' | 'mouse' | 'owl' | 'dragon' | 'frog' | 'ghost' | 'robot' | 'alien' | 'octopus' | 'pigeon'
  | 'bat' | 'pumpkin' | 'bear' | 'rabbit' | 'whale' | 'skeleton' | 'hedgehog' | 'pig';

export interface Look {
  skin: string;
  hair: string;
  style?: 'short' | 'long' | 'bun' | 'bald';
  coat: string;
  trim: string;
  sleeve?: string;
  cape?: string;
  legs: string;
  boots: string;
  eyes: string;
  hat: string;
  hold: string;
  scarf?: string;
  beard?: string;
  shades?: boolean;
}

/** Somebody of the street: an animal, or a person in a costume. */
export type Someone = { kind: Kind; hat?: string; hold?: string } | { look: Look };
export type WorldId = 'ancient' | 'fantasy' | 'sea' | 'gaslight' | 'haunted' | 'noir' | 'today' | 'future';
export type Weather = 'petals' | 'fireflies' | 'bubbles' | 'snow' | 'mist' | 'rain' | 'leaves' | 'stars';

export interface World {
  id: WorldId;
  /** The page, what lies on it, and the light over the street. */
  night: string;
  surface: string;
  glow: string;
  /** The houses: far, near, their edges, and lit windows. */
  far: string;
  near: string;
  lit: string;
  accent: string;
  drape: string;
  weather: Weather;
  bard: Look;
  folk: Someone[];
  says: string[];
}

/** The bard is one and the same in all of them; only the clothes and the instrument change. */
const bard = (over: Partial<Look>): Look => ({
  skin: '#ffe0c4', hair: '#a5522f', style: 'short', coat: '#2f8f83', trim: '#ffd06b', sleeve: '#fff3da', legs: '#6b4a86', boots: '#7a4a32', eyes: '#3fb8a8', hat: 'feather', hold: 'lyre', cape: '#d9485f', ...over,
});
const person = (over: Partial<Look>): Look => ({
  skin: '#c98f66', hair: '#2f2433', style: 'short', coat: '#4a90a4', trim: '#fff3da', legs: '#3c3552', boots: '#2f2a42', eyes: '#7a4a32', hat: '', hold: '', ...over,
});

export const PEOPLE = {
  knight: person({ hair: '#e0b04a', skin: '#ffe0c4', coat: '#c6cfe2', sleeve: '#8d98b5', trim: '#e8506e', legs: '#8d98b5', hat: 'helm', hold: 'sword', eyes: '#4a63a0' }),
  queen: person({ hair: '#5a2f22', style: 'long', skin: '#8a5a3c', coat: '#8c3f8f', trim: '#ffd06b', cape: '#b5273f', hat: 'crown' }),
  wizard: person({ hair: '#eceaf5', skin: '#f1c9a5', beard: '#eceaf5', coat: '#4b3a78', trim: '#7df9ff', hat: 'witch', hold: 'staff' }),
  detective: person({ hair: '#4a3626', skin: '#f1c9a5', coat: '#b18a5b', trim: '#6d5645', cape: '#8a6640', hat: 'deerstalker', hold: 'glass' }),
  gumshoe: person({ hair: '#2f2433', skin: '#a86f4a', coat: '#b59a72', trim: '#6d5645', hat: 'fedora', hold: 'lantern' }),
  host: person({ hair: '#2f2433', skin: '#f1c9a5', coat: '#3c3552', trim: '#ffb84d', hat: 'phones', hold: 'mic', shades: true }),
  commuter: person({ hair: '#2f2433', style: 'bun', skin: '#e6b08a', coat: '#d99a3d', trim: '#7a3b22', hat: 'phones', hold: 'phone', scarf: '#d9485f' }),
  barista: person({ hair: '#d9606e', skin: '#ffe0c4', coat: '#3f6f5a', trim: '#fff3da', sleeve: '#fff3da', hat: '', hold: 'cup' }),
  courier: person({ hair: '#2f2433', style: 'long', skin: '#7a4a32', coat: '#e8705a', trim: '#ffd06b', hat: 'cap', hold: 'letter' }),
  astronaut: person({ hair: '#e0b04a', style: 'short', skin: '#e6b08a', coat: '#eef3fa', trim: '#ff8a3d', sleeve: '#eef3fa', legs: '#eef3fa', boots: '#ff8a3d', hat: 'bubble' }),
  captain: person({ hair: '#8a3b22', beard: '#8a3b22', skin: '#f1c9a5', coat: '#34476f', trim: '#ffd06b', hat: 'tricorn', hold: 'sword' }),
  lady: person({ hair: '#5a2f22', style: 'bun', skin: '#ffe0c4', coat: '#e9b6c4', trim: '#fff3da', legs: '#e9b6c4', hat: 'bonnet', hold: 'rose' }),
  gentleman: person({ hair: '#2f2433', skin: '#e6b08a', coat: '#3f4f7a', trim: '#fff3da', hat: 'tophat', scarf: '#fff3da' }),
  vampire: person({ hair: '#1f1a2c', skin: '#dfe3f5', coat: '#3c3552', trim: '#e8506e', cape: '#8a1f3a', eyes: '#e8506e', hat: '' }),
  philosopher: person({ hair: '#d8d4cc', beard: '#d8d4cc', skin: '#c98f66', coat: '#fff3da', trim: '#d9a441', legs: '#c98f66', boots: '#a9754c', hat: 'laurel', hold: 'book' }),
  doctor: person({ hair: '#e9e6f5', skin: '#f1c9a5', coat: '#eef3fa', trim: '#6cbf6b', hat: '', hold: 'lantern' }),
} satisfies Record<string, Look>;

export const WORLDS: World[] = [
  {
    id: 'ancient', night: '#1d1418', surface: '#2b1e22', glow: '#8a4a2c', far: '#3d2a2c', near: '#533834', lit: '#ffcf7a', accent: '#f2b45c', drape: '#9c3f2e', weather: 'petals',
    bard: bard({ hat: 'laurel', coat: '#fff3da', trim: '#d9a441', cape: '#b5473a', legs: '#ffe0c4', boots: '#a9754c' }),
    folk: [{ look: PEOPLE.philosopher }, { kind: 'owl', hat: 'laurel' }, { kind: 'black', hold: 'gem' }, { kind: 'mouse', hold: 'books' }, { kind: 'pig', hat: 'laurel' }],
    says: ['Sing, muse!', 'Is this the part with the horse?', 'I carved chapter one.', 'My scroll ran out.', 'The gods gave it five stars.'],
  },
  {
    id: 'fantasy', night: '#141a24', surface: '#1f2834', glow: '#2f6f6a', far: '#22344a', near: '#2e4659', lit: '#ffd06b', accent: '#ffd06b', drape: '#a82f4a', weather: 'fireflies',
    bard: bard({}),
    folk: [{ look: PEOPLE.knight }, { look: PEOPLE.wizard }, { look: PEOPLE.queen }, { kind: 'dragon', hold: 'book' }, { kind: 'fox', hat: 'feather' }, { kind: 'frog', hat: 'crown' }, { kind: 'hedgehog', hold: 'lantern' }],
    says: ['Mind the dragon.', 'Prophecies are such spoilers.', 'I only came for the map.', 'Is that sword signed?', 'My quest is my reading list.'],
  },
  {
    id: 'sea', night: '#0f1c2b', surface: '#19293b', glow: '#1f6a8f', far: '#1c3d57', near: '#28536f', lit: '#ffe08a', accent: '#7fd6e8', drape: '#23618a', weather: 'bubbles',
    bard: bard({ hat: 'tricorn', hold: 'squeezebox', coat: '#d9485f', cape: undefined, scarf: '#fff3da' }),
    folk: [{ look: PEOPLE.captain }, { kind: 'octopus', hat: 'cap', hold: 'books' }, { kind: 'whale' }, { kind: 'cat', hat: 'tricorn' }, { kind: 'pigeon', hold: 'letter' }],
    says: ['Page ahoy!', 'There be plot twists.', 'I get seasick at cliffhangers.', 'One more chapter, captain.', 'X marks the bookmark.'],
  },
  {
    id: 'gaslight', night: '#1a1720', surface: '#282430', glow: '#7a5a3a', far: '#332d40', near: '#453c50', lit: '#ffc46b', accent: '#f0c078', drape: '#74324f', weather: 'snow',
    bard: bard({ hat: 'tophat', hold: 'fiddle', coat: '#74324f', trim: '#f0c078', cape: '#3c3552' }),
    folk: [{ look: PEOPLE.detective }, { look: PEOPLE.lady }, { look: PEOPLE.gentleman }, { kind: 'rabbit', hat: 'tophat', hold: 'letter' }, { kind: 'mouse', hat: 'bonnet', hold: 'cup' }, { kind: 'hedgehog', hat: 'cap', hold: 'books' }],
    says: ['Elementary!', 'Tea first, then tragedy.', 'It is a truth universally read.', 'Volume two, at last!', 'I say, no spoilers.'],
  },
  {
    id: 'haunted', night: '#15121f', surface: '#221d30', glow: '#4f3a86', far: '#2a2342', near: '#393055', lit: '#b9f27c', accent: '#b9f27c', drape: '#4b2f7a', weather: 'mist',
    bard: bard({ hat: 'witch', hold: 'fiddle', coat: '#5a3f8f', trim: '#ff9b3d', cape: '#2f2442', eyes: '#8fce4a' }),
    folk: [{ look: PEOPLE.vampire }, { kind: 'ghost', hold: 'book' }, { kind: 'skeleton', hat: 'tophat' }, { kind: 'pumpkin', hold: 'lantern' }, { kind: 'bat' }, { kind: 'black', hat: 'witch' }],
    says: ['Boo! Sorry. Go on.', 'Don’t go in the cellar.', 'I died at that part.', 'Who turned the page?', 'I read with the lights on.'],
  },
  {
    id: 'noir', night: '#14161c', surface: '#20232c', glow: '#2f4a63', far: '#242a38', near: '#31394b', lit: '#ffd98a', accent: '#ff6b6b', drape: '#5a2230', weather: 'rain',
    bard: bard({ hat: 'fedora', hold: 'sax', coat: '#b59a72', trim: '#6d5645', sleeve: '#b59a72', cape: undefined, legs: '#3c3552', boots: '#2f2a42', scarf: '#d9485f' }),
    folk: [{ look: PEOPLE.gumshoe }, { look: PEOPLE.host }, { kind: 'black', hat: 'fedora', hold: 'gem' }, { kind: 'pigeon', hat: 'fedora' }, { kind: 'bear', hat: 'cap', hold: 'cup' }],
    says: ['The butler. It’s always him.', 'She walked in on page one.', 'Everybody lies in chapter three.', 'Rain again. Good for reading.', 'I was never here.'],
  },
  {
    id: 'today', night: '#171a22', surface: '#242833', glow: '#8a5470', far: '#2f3444', near: '#3f4559', lit: '#ffdf9e', accent: '#ffab7a', drape: '#b0503f', weather: 'leaves',
    bard: bard({ hat: 'beanie', hold: 'guitar', coat: '#d99a3d', trim: '#7a3b22', sleeve: '#d99a3d', cape: undefined, legs: '#4a63a0', boots: '#fff3da', scarf: '#2f8f83' }),
    folk: [{ look: PEOPLE.commuter }, { look: PEOPLE.barista }, { look: PEOPLE.courier }, { kind: 'cat', hat: 'phones', hold: 'cup' }, { kind: 'bear', hat: 'beanie', hold: 'phone' }, { kind: 'pigeon', hold: 'letter' }, { kind: 'rabbit', hold: 'umbrella' }],
    says: ['I missed my stop again.', 'Just until the kettle boils.', 'The book was better.', 'My library hold came in!', 'Sorry, headphones on.'],
  },
  {
    id: 'future', night: '#11162a', surface: '#1c233d', glow: '#5a3fa8', far: '#232c55', near: '#303c70', lit: '#7df9ff', accent: '#ff7fc0', drape: '#5a2f9a', weather: 'stars',
    bard: bard({ hat: 'bubble', hold: 'keytar', coat: '#eef3fa', sleeve: '#eef3fa', trim: '#ff5fa2', legs: '#eef3fa', boots: '#ff5fa2', cape: '#5a3fa8', eyes: '#5a3fa8' }),
    folk: [{ look: PEOPLE.astronaut }, { kind: 'robot', hold: 'book' }, { kind: 'alien', hold: 'phone' }, { kind: 'cat', hat: 'bubble' }, { kind: 'octopus', hat: 'bubble', hold: 'books' }],
    says: ['Paper? How retro.', 'Beep. Crying module on.', 'On my planet we eat books.', 'The sequel is in orbit.', 'I computed the ending. I won’t tell.'],
  },
];

const byId = new Map(WORLDS.map((w, i) => [w.id, i]));
export const placeOf = (id: WorldId): number => byId.get(id)!;
/** The street goes on for ever: after the future comes the oldest time again. */
export const worldAt = (place: number): World => WORLDS[((place % WORLDS.length) + WORLDS.length) % WORLDS.length]!;

/** Told by genres first, then by what the title says. The first that fits, so the particular stand before the general. */
const SIGNS: Array<[WorldId, RegExp]> = [
  ['future', /sci(ence)?[ -]?fi|science fiction|cyberpunk|space|dystopi|time travel|\brobots?\b|\bgalax|\bstars?hip|\bmars\b|android|quantum/],
  ['haunted', /horror|gothic|paranormal|vampire|ghost|haunt|witch|zombie|occult|dracula|frankenstein|\bcrypt|\bgrave/],
  ['noir', /noir|crime|thriller|detective|murder|heist|spy|espionage|mafia|suspense|\bkill|\bsilen(t|ce)\b/],
  ['sea', /\bseas?\b|nautical|pirate|\bships?\b|sailing|ocean|island|\btides?\b|tidewater|harbou?r|whale|voyage|lighthouse|\bsalt\b/],
  ['ancient', /mytholog|ancient|greek|roman\b|odyssey|iliad|antiquity|egypt|\btroy\b|bible|philosoph/],
  ['fantasy', /fantasy|fairy ?tale|magic|dragon|epic|folklore|\bquest\b|wizard|\belf|\belves|sword|lantern|kingdom|\bthrone/],
  ['gaslight', /mystery|classics?\b|histor|regency|victorian|steampunk|sherlock|austen|dickens|\bclockwork|\bengine\b|orchard|gaslamp/],
  ['today', /contemporary|romance|memoir|biograph|literary|humou?r|self[- ]help|business|true crime|young adult|realis|psycholog|travel|non-?fiction|chick lit/],
];
const NAMES: Array<string> = ['genres', 'title'];

/** A book without any sign has a world of its own all the same, always the same one. */
export function worldOf(book: { id: string; title: string; genres?: readonly string[]; moods?: readonly string[] }): WorldId {
  const said: Record<string, string[]> = { genres: [...(book.genres ?? []), ...(book.moods ?? [])], title: [book.title] };
  for (const name of NAMES) {
    // The most telling genre comes first in Hardcover's list, so each is asked in turn.
    for (const text of said[name]!) {
      const found = SIGNS.find(([, sign]) => sign.test(text.toLowerCase()));
      if (found) return found[0];
    }
  }
  let n = 0;
  for (const letter of book.id) n = (n * 31 + letter.charCodeAt(0)) >>> 0;
  return WORLDS[n % WORLDS.length]!.id;
}

/** How far each page of the menu lies from the book's own world. */
const PAGES: Record<string, number> = { home: 0, library: 1, series: 2, downloads: 3, finished: -1, settings: -2, folders: -2, hidden: -2 };
export const pageAway = (page: string): number => PAGES[page] ?? 0;
