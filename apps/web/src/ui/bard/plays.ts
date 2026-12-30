/**
 * Bard mode: small plays for the travelling stage. Known moments from books that belong to everybody, and scenes as every
 * library has them. None is taken from the listener's own book, so none can tell what comes next in it.
 */
import type { Act, PropName } from './acts';
import type { Look, Kind, WorldId } from './worlds';
import { PEOPLE } from './worlds';

export interface Player {
  who: { kind: Kind; hat?: string; hold?: string } | { look: Look } | { prop: PropName };
  /** Where it stands at first, in hundredths of the stage; below 0 or over 100 it waits in the wings. */
  x: number;
  /** Beside the others' height. */
  big?: number;
  /** Above the floor, in hundredths of the stage. */
  up?: number;
  flip?: boolean;
}
export interface Beat {
  /** In milliseconds from the start. */
  at: number;
  who?: string;
  x?: number;
  up?: number;
  act?: Act;
  say?: string;
  flip?: boolean;
  gone?: boolean;
  /** Over the whole stage. */
  fx?: 'flash' | 'rain' | 'dark' | 'light' | 'hearts' | 'shake' | 'stars';
}
export interface Play {
  id: string;
  title: string;
  /** The book it is from. */
  from?: string;
  world: WorldId;
  set: Array<[PropName, number, number, number]>; // what, x, up, size
  cast: Record<string, Player>;
  beats: Beat[];
  ends: number;
}

const P = PEOPLE;

export const PLAYS: Play[] = [
  {
    id: 'horse', title: 'A Present for Troy', from: 'the Aeneid', world: 'ancient', set: [['castle', 84, 0, 92], ['sun', 14, 62, 40]], ends: 15000,
    cast: { horse: { who: { prop: 'horse' }, x: -20, big: 2 }, guard: { who: { look: { ...P.knight, hat: 'helm', hold: '' } }, x: 66, flip: true }, mouse: { who: { kind: 'mouse', hat: 'helm', hold: 'sword' }, x: -30 } },
    beats: [{ at: 700, who: 'horse', x: 34 }, { at: 2600, who: 'guard', act: 'grand', say: 'A horse! For us?' }, { at: 4700, who: 'guard', act: 'cheer', say: 'How kind!' }, { at: 6400, who: 'guard', act: 'sleep' }, { at: 6500, fx: 'dark' }, { at: 7400, who: 'mouse', x: 36 }, { at: 9200, who: 'mouse', say: 'Shh.', act: 'whisper' }, { at: 10800, who: 'mouse', x: 58, act: 'cheer', say: 'Surprise!' }, { at: 11200, fx: 'light' }, { at: 11300, who: 'guard', act: 'gasp', say: 'I knew it!' }],
  },
  {
    id: 'cyclops', title: 'Nobody Did It', from: 'the Odyssey', world: 'ancient', set: [['fire', 50, 0, 44], ['moon', 82, 58, 40]], ends: 14000,
    cast: { giant: { who: { kind: 'bear' }, x: 74, big: 1.8, flip: true }, hero: { who: { look: { ...P.philosopher, hold: 'cup', beard: '#5a2f22', hair: '#5a2f22' } }, x: -20 } },
    beats: [{ at: 600, who: 'hero', x: 24 }, { at: 2300, who: 'giant', act: 'spooky', say: 'Who are you?' }, { at: 4300, who: 'hero', act: 'bow', say: 'Nobody. Wine?' }, { at: 6400, who: 'giant', act: 'sleep' }, { at: 7600, who: 'hero', act: 'whisper' }, { at: 8600, who: 'hero', x: -25 }, { at: 9600, who: 'giant', act: 'gasp', say: 'Who took my sheep?' }, { at: 11600, who: 'giant', act: 'sad', say: 'Nobody!' }],
  },
  {
    id: 'dragon', title: 'The Knight and the Dragon', world: 'fantasy', set: [['castle', 12, 0, 84], ['tree', 90, 0, 62]], ends: 16500,
    cast: { knight: { who: { look: P.knight }, x: 26 }, dragon: { who: { kind: 'dragon' }, x: 125, big: 1.8, flip: true } },
    beats: [{ at: 600, who: 'dragon', x: 74 }, { at: 1800, fx: 'shake' }, { at: 2000, who: 'dragon', act: 'spooky', say: 'Roar!' }, { at: 3600, who: 'knight', act: 'fight', say: 'Have at thee!' }, { at: 4400, who: 'knight', x: 48 }, { at: 6200, who: 'dragon', act: 'sad', say: 'I can’t sleep.' }, { at: 8300, who: 'knight', act: 'gasp', say: 'Oh.' }, { at: 9800, who: 'knight', act: 'whisper', say: 'Once upon a time…' }, { at: 11600, fx: 'dark' }, { at: 12000, who: 'dragon', act: 'sleep' }, { at: 14200, who: 'knight', act: 'sleep' }],
  },
  {
    id: 'windmill', title: 'Four Arms, Surely a Giant', from: 'Don Quixote', world: 'fantasy', set: [['sun', 20, 62, 42]], ends: 14000,
    cast: { mill: { who: { prop: 'mill' }, x: 80, big: 2.4 }, don: { who: { look: { ...P.knight, hold: 'lance', hair: '#d8d4cc', beard: '#d8d4cc' } }, x: -15 }, pal: { who: { kind: 'pig', hat: 'cap' }, x: -40 } },
    beats: [{ at: 500, who: 'don', x: 30 }, { at: 800, who: 'pal', x: 12 }, { at: 2400, who: 'don', act: 'grand', say: 'A giant!' }, { at: 4200, who: 'pal', say: 'A windmill, sir.' }, { at: 6000, who: 'don', act: 'fight', say: 'Charge!' }, { at: 6500, who: 'don', x: 66 }, { at: 7600, fx: 'flash' }, { at: 7650, who: 'don', x: 44, act: 'fall' }, { at: 9200, who: 'pal', x: 28, say: 'I did say.' }, { at: 11200, who: 'don', act: 'point', say: 'It was enchanted.' }],
  },
  {
    id: 'frog', title: 'Just One Kiss', from: 'the Brothers Grimm', world: 'fantasy', set: [['tree', 88, 0, 70], ['castle', 14, 0, 70]], ends: 13500,
    cast: { queen: { who: { look: P.queen }, x: -15 }, frog: { who: { kind: 'frog', hat: 'crown' }, x: 66, flip: true }, prince: { who: { kind: 'hedgehog', hat: 'crown' }, x: 66, big: 0.01, flip: true } },
    beats: [{ at: 500, who: 'queen', x: 40 }, { at: 2200, who: 'frog', act: 'point', say: 'A kiss, please?' }, { at: 4200, who: 'queen', act: 'sad', say: 'Fine.' }, { at: 5600, who: 'queen', x: 52, act: 'bow' }, { at: 6400, fx: 'flash' }, { at: 6450, who: 'frog', gone: true }, { at: 6460, who: 'prince', act: 'cheer', say: 'I’m free!' }, { at: 8800, who: 'queen', act: 'gasp', say: 'A hedgehog?' }, { at: 10600, fx: 'hearts' }, { at: 10700, who: 'queen', act: 'cheer', say: 'Even better!' }],
  },
  {
    id: 'whale', title: 'Thar She Blows', from: 'Moby-Dick', world: 'sea', set: [['wave', 14, -3, 62], ['wave', 52, -3, 62], ['wave', 90, -3, 62]], ends: 15000,
    cast: { ship: { who: { prop: 'ship' }, x: -10, big: 1.5 }, ahab: { who: { look: { ...P.captain, hat: 'tophat', hold: 'lance' } }, x: -10, up: 14, big: 0.8 }, whale: { who: { kind: 'whale' }, x: 76, up: -46, big: 2, flip: true } },
    beats: [{ at: 500, who: 'ship', x: 28 }, { at: 500, who: 'ahab', x: 28 }, { at: 2600, who: 'ahab', act: 'point', say: 'Where is he?' }, { at: 4600, who: 'whale', up: 0 }, { at: 5400, who: 'whale', say: 'Behind you.' }, { at: 7200, who: 'ahab', act: 'fight', say: 'At last!' }, { at: 8800, fx: 'shake' }, { at: 8900, who: 'ship', x: 14, up: 14 }, { at: 8900, who: 'ahab', x: 14, up: 34, act: 'gasp' }, { at: 10800, who: 'whale', act: 'cheer', say: 'Same time tomorrow?' }, { at: 12800, who: 'whale', up: -60 }],
  },
  {
    id: 'treasure', title: 'X Marks the Spot', from: 'Treasure Island', world: 'sea', set: [['tree', 86, 0, 78], ['wave', 6, -3, 54]], ends: 13500,
    cast: { captain: { who: { look: { ...P.captain, hold: 'spade' } }, x: -15 }, parrot: { who: { kind: 'pigeon', hat: 'tricorn' }, x: -30, up: 0 }, gold: { who: { prop: 'book' }, x: 62, up: -40, big: 0.9 } },
    beats: [{ at: 500, who: 'captain', x: 48 }, { at: 800, who: 'parrot', x: 26 }, { at: 2500, who: 'captain', act: 'fight', say: 'Dig!' }, { at: 4300, who: 'parrot', say: 'Gold! Gold!' }, { at: 6000, who: 'gold', up: 0 }, { at: 6200, fx: 'stars' }, { at: 7000, who: 'captain', act: 'gasp', say: 'A book?' }, { at: 9000, who: 'parrot', act: 'cheer', say: 'First edition!' }, { at: 10800, who: 'captain', act: 'cheer', say: 'We’re rich!' }],
  },
  {
    id: 'proposal', title: 'A Most Ardent Proposal', from: 'Pride and Prejudice', world: 'gaslight', set: [['house', 14, 0, 80], ['rose', 90, 0, 54]], ends: 15000,
    cast: { darcy: { who: { look: P.gentleman }, x: 120, flip: true }, lizzy: { who: { look: { ...P.lady, hold: 'book' } }, x: 32 } },
    beats: [{ at: 600, who: 'darcy', x: 66 }, { at: 2600, who: 'darcy', act: 'bow', say: 'Against my better judgement…' }, { at: 5000, who: 'lizzy', act: 'point', say: 'Excuse me?' }, { at: 6800, who: 'darcy', act: 'sad', say: 'I may have begun badly.' }, { at: 8700, who: 'darcy', x: 120, flip: false }, { at: 10200, who: 'darcy', x: 60, flip: true, say: 'I wrote a letter?' }, { at: 12200, fx: 'hearts' }, { at: 12300, who: 'lizzy', act: 'cheer' }],
  },
  {
    id: 'hound', title: 'The Footprints', from: 'The Hound of the Baskervilles', world: 'gaslight', set: [['tree', 92, 0, 74], ['moon', 16, 60, 40]], ends: 14500,
    cast: { holmes: { who: { look: P.detective }, x: -12 }, watson: { who: { kind: 'bear', hat: 'tophat', hold: 'lantern' }, x: -30 }, hound: { who: { kind: 'black' }, x: 125, big: 0.8, flip: true } },
    beats: [{ at: 200, fx: 'dark' }, { at: 500, who: 'holmes', x: 44 }, { at: 700, who: 'watson', x: 22 }, { at: 2600, who: 'holmes', act: 'whisper', say: 'Footprints, Watson.' }, { at: 4700, who: 'watson', act: 'gasp', say: 'A gigantic hound?' }, { at: 6700, who: 'hound', x: 74 }, { at: 8300, who: 'hound', say: 'Meow.' }, { at: 9900, fx: 'light' }, { at: 10000, who: 'holmes', act: 'point', say: 'Elementary.' }, { at: 12000, who: 'watson', act: 'cheer', say: 'Astounding!' }],
  },
  {
    id: 'rabbit', title: 'Very Late Indeed', from: 'Alice in Wonderland', world: 'gaslight', set: [['clock', 50, 58, 46], ['cup', 84, 0, 48]], ends: 13500,
    cast: { rabbit: { who: { kind: 'rabbit', hat: 'tophat', hold: 'letter' }, x: -15 }, alice: { who: { look: { ...P.lady, hair: '#f0cf7a', style: 'long', coat: '#7fb4e8', hat: '', hold: '' } }, x: -40 }, mouse: { who: { kind: 'mouse', hold: 'cup' }, x: 74, flip: true } },
    beats: [{ at: 400, who: 'rabbit', x: 46, say: 'Late! Late!' }, { at: 2200, who: 'alice', x: 22 }, { at: 3200, who: 'alice', act: 'point', say: 'Late for what?' }, { at: 5200, who: 'mouse', act: 'cheer', say: 'Tea!' }, { at: 6900, who: 'rabbit', x: 120 }, { at: 8200, who: 'alice', act: 'gasp', say: 'It’s six o’clock.' }, { at: 10200, who: 'mouse', act: 'whisper', say: 'It always is.' }],
  },
  {
    id: 'castle', title: 'Do Come In', from: 'Dracula', world: 'haunted', set: [['door', 14, 0, 86], ['moon', 84, 58, 44]], ends: 15000,
    cast: { count: { who: { look: P.vampire }, x: 26 }, guest: { who: { look: { ...P.gentleman, hold: 'book' } }, x: 125, flip: true }, bat: { who: { kind: 'bat' }, x: 26, up: 0, big: 0.01 } },
    beats: [{ at: 300, fx: 'dark' }, { at: 600, who: 'guest', x: 68 }, { at: 2500, who: 'count', act: 'bow', say: 'Welcome to my library.' }, { at: 4700, who: 'guest', act: 'cheer', say: 'So many books!' }, { at: 6700, who: 'count', act: 'spooky', say: 'I have had… time.' }, { at: 8800, who: 'guest', act: 'gasp', say: 'No reflection!' }, { at: 10500, fx: 'flash' }, { at: 10540, who: 'count', gone: true }, { at: 10560, who: 'bat', up: 40, x: 50, act: 'cheer' }, { at: 12000, who: 'guest', act: 'whisper', say: 'May I borrow this?' }],
  },
  {
    id: 'alive', title: 'It’s Alive', from: 'Frankenstein', world: 'haunted', set: [['glass', 10, 34, 44], ['lamp', 90, 0, 50]], ends: 14000,
    cast: { doctor: { who: { look: P.doctor }, x: 26 }, creature: { who: { kind: 'frog', hat: '' }, x: 68, big: 1.8 } },
    beats: [{ at: 300, fx: 'dark' }, { at: 400, who: 'creature', act: 'sleep' }, { at: 1200, who: 'doctor', act: 'grand', say: 'Lightning!' }, { at: 2700, fx: 'flash' }, { at: 3200, fx: 'flash' }, { at: 3700, who: 'creature', act: 'gasp' }, { at: 4300, who: 'doctor', act: 'cheer', say: 'It’s alive!' }, { at: 6300, who: 'creature', act: 'whisper', say: 'Could you keep it down?' }, { at: 8600, who: 'creature', act: 'point', say: 'I was reading.' }, { at: 10600, fx: 'light' }, { at: 10700, who: 'doctor', act: 'bow', say: 'Sorry.' }],
  },
  {
    id: 'heist', title: 'The Perfect Heist', world: 'noir', set: [['clock', 50, 60, 40], ['door', 90, 0, 78]], ends: 15500,
    cast: { thief: { who: { kind: 'black', hat: 'fedora' }, x: -15 }, gem: { who: { prop: 'crown' }, x: 58, up: 0, big: 0.9 }, cop: { who: { look: P.gumshoe }, x: 125, flip: true } },
    beats: [{ at: 200, fx: 'dark' }, { at: 700, who: 'thief', x: 26 }, { at: 2600, who: 'thief', act: 'whisper', say: 'Too easy.' }, { at: 4300, who: 'thief', x: 46 }, { at: 5200, who: 'gem', up: 34 }, { at: 5600, fx: 'flash' }, { at: 6000, fx: 'light' }, { at: 6100, who: 'cop', x: 78 }, { at: 7200, who: 'cop', act: 'point', say: 'Freeze!' }, { at: 9000, who: 'thief', act: 'gasp', say: 'It’s for a friend.' }, { at: 11000, who: 'cop', act: 'sad', say: 'It’s my shift’s end.' }, { at: 12900, who: 'thief', x: -20 }, { at: 12900, who: 'gem', x: -14 }],
  },
  {
    id: 'alibi', title: 'Where Were You at Midnight?', world: 'noir', set: [['lamp', 50, 44, 48]], ends: 14500,
    cast: { cop: { who: { look: P.gumshoe }, x: 24 }, pigeon: { who: { kind: 'pigeon', hat: 'fedora' }, x: 74, flip: true }, wife: { who: { kind: 'pigeon', hat: 'bonnet' }, x: 125, flip: true } },
    beats: [{ at: 200, fx: 'dark' }, { at: 900, who: 'cop', act: 'spooky', say: 'Start talking.' }, { at: 2900, who: 'pigeon', act: 'gasp', say: 'I was at home!' }, { at: 4800, who: 'cop', act: 'point', say: 'Doing what?' }, { at: 6600, who: 'pigeon', act: 'whisper', say: 'Reading… ahead.' }, { at: 8500, who: 'wife', x: 92 }, { at: 9600, who: 'wife', act: 'fight', say: 'Without me?!' }, { at: 11500, who: 'cop', act: 'sad', say: 'Lock him up.' }],
  },
  {
    id: 'stop', title: 'One More Page', world: 'today', set: [['train', 14, 0, 84], ['house', 92, 0, 70]], ends: 14500,
    cast: { reader: { who: { look: { ...P.commuter, hold: 'book' } }, x: 34 }, friend: { who: { kind: 'cat', hat: 'phones', hold: 'phone' }, x: 125, flip: true } },
    beats: [{ at: 900, who: 'reader', act: 'whisper', say: 'One more page.' }, { at: 2900, who: 'friend', x: 74 }, { at: 4400, who: 'friend', act: 'point', say: 'Your stop!' }, { at: 6200, who: 'reader', act: 'sleep' }, { at: 6200, who: 'reader', act: 'whisper', say: 'One more.' }, { at: 8200, fx: 'dark' }, { at: 9000, who: 'friend', act: 'sleep' }, { at: 10400, fx: 'light' }, { at: 10500, who: 'reader', act: 'gasp', say: 'Where are we?' }, { at: 12400, who: 'friend', act: 'cheer', say: 'The seaside!' }],
  },
  {
    id: 'meet', title: 'Same Book', world: 'today', set: [['tree', 8, 0, 74], ['cup', 90, 0, 46]], ends: 14500,
    cast: { a: { who: { look: { ...P.courier, hold: 'book' } }, x: -15 }, b: { who: { look: { ...P.barista, hold: 'book' } }, x: 125, flip: true } },
    beats: [{ at: 400, fx: 'rain' }, { at: 600, who: 'a', x: 42 }, { at: 600, who: 'b', x: 58 }, { at: 2300, fx: 'shake' }, { at: 2400, who: 'a', act: 'gasp', x: 34, say: 'Sorry!' }, { at: 2400, who: 'b', act: 'gasp', x: 66 }, { at: 4300, who: 'b', act: 'point', say: 'You’re reading it too?' }, { at: 6400, who: 'a', act: 'cheer', say: 'Chapter nine!' }, { at: 8300, who: 'b', act: 'whisper', say: 'I’m on ten.' }, { at: 10200, who: 'a', act: 'grand', say: 'Don’t tell me!' }, { at: 11600, fx: 'hearts' }],
  },
  {
    id: 'contact', title: 'They Came to Read', from: 'The War of the Worlds, nearly', world: 'future', set: [['planet', 82, 58, 48], ['house', 12, 0, 70]], ends: 15000,
    cast: { alien: { who: { kind: 'alien', hat: '' }, x: 68, up: 110, flip: true }, astro: { who: { look: P.astronaut }, x: -15 } },
    beats: [{ at: 500, who: 'astro', x: 30 }, { at: 1500, fx: 'flash' }, { at: 1700, who: 'alien', up: 0 }, { at: 3600, who: 'astro', act: 'fight', say: 'We won’t surrender!' }, { at: 5600, who: 'alien', act: 'point', say: 'Is this the library?' }, { at: 7700, who: 'astro', act: 'gasp', say: 'Pardon?' }, { at: 9300, who: 'alien', act: 'whisper', say: 'It’s 400 years overdue.' }, { at: 11600, who: 'astro', act: 'cheer', say: 'Welcome!' }, { at: 12000, fx: 'stars' }],
  },
  {
    id: 'robot', title: 'The Robot Who Felt Something', world: 'future', set: [['rocket', 12, 0, 74], ['planet', 80, 60, 42]], ends: 14500,
    cast: { robot: { who: { kind: 'robot', hold: 'book' }, x: 64, big: 1.3, flip: true }, astro: { who: { look: P.astronaut }, x: 28 } },
    beats: [{ at: 800, who: 'robot', say: 'Chapter 12. Leak found.' }, { at: 2900, who: 'astro', act: 'gasp', say: 'In the hull?' }, { at: 4700, who: 'robot', act: 'sad', say: 'In my eyes.' }, { at: 6700, who: 'astro', act: 'whisper', say: 'That’s crying.' }, { at: 8700, who: 'robot', act: 'gasp', say: 'Turn it off!' }, { at: 10400, who: 'astro', act: 'point', say: 'Read the next one.' }, { at: 12300, who: 'robot', act: 'cheer' }, { at: 12300, fx: 'stars' }],
  },
];

/** The next one of this world; `n` counts them all, and every third comes from somewhere else. */
export function playFor(world: WorldId, n: number): Play {
  const own = PLAYS.filter((p) => p.world === world);
  const others = PLAYS.filter((p) => p.world !== world);
  return n % 3 === 2 ? others[(n * 5) % others.length]! : own[(n - Math.floor(n / 3)) % own.length]!;
}
