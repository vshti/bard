/** Bard mode: how a story is told. What the hands do, what floats out of it, and what happens on the stage. */

export type Act = 'idle' | 'strum' | 'grand' | 'whisper' | 'spooky' | 'point' | 'gasp' | 'cheer' | 'sleep' | 'bow' | 'fight' | 'sad' | 'fall';

/** Without words to go by: in this order, so that no two alike follow one another. */
const TURNS: Act[] = ['strum', 'grand', 'strum', 'whisper', 'point', 'strum', 'spooky', 'gasp'];
export const nextAct = (n: number): Act => TURNS[n % TURNS.length]!;

/** How a sentence sounds. */
export function actFor(line: string): Act | null {
  const text = line.trim();
  if (text === '') return null;
  if (/\b(whisper|hush|quiet|soft(ly)?|secret|silen(t|ce)|breath)/i.test(text) || /(…|\.\.\.)["”’]?$/.test(text)) return 'whisper';
  if (/\b(dark|shadow|ghost|dead|death|blood|scream|fear|cold|grave|monster)/i.test(text)) return 'spooky';
  if (/!["”’]?(\s|$)/.test(text)) return 'grand';
  if (/\?["”’]?(\s|$)/.test(text)) return 'point';
  if (/\b(laugh|sing|sang|dance|smile|joy)/i.test(text)) return 'cheer';
  return null;
}

export type PropName =
  | 'ship' | 'dragon' | 'castle' | 'moon' | 'heart' | 'sword' | 'key' | 'lamp' | 'tree' | 'skull' | 'crown' | 'cat' | 'rose' | 'fish' | 'rocket' | 'glass'
  | 'cup' | 'clock' | 'letter' | 'bird' | 'horse' | 'fire' | 'map' | 'door' | 'house' | 'wave' | 'planet' | 'book' | 'train' | 'bell' | 'rain' | 'sun' | 'mill';

/** The first one a word asks for, wins. Whole words only: no `cat` in `vacation`. */
const CUES: Array<[PropName, RegExp]> = [
  ['dragon', /\bdragons?\b/i], ['ship', /\b(ships?|boats?|sail(ed|ing|s|ors?)?|vessels?|harbou?r|captain)\b/i],
  ['castle', /\b(castles?|towers?|fortress|palace|kingdom)\b/i], ['sword', /\b(swords?|blades?|knights?|duel|battle|dagger)\b/i],
  ['skull', /\b(skulls?|bones?|dead|death|murder(ed)?|corpse|grave)\b/i], ['heart', /\b(love[ds]?|hearts?|kiss(ed)?|beloved)\b/i],
  ['fire', /\b(fires?|flames?|burn(ed|ing|t)?|smoke)\b/i], ['key', /\b(keys?|lock(ed)?|unlock(ed)?)\b/i], ['clock', /\b(clocks?|watch|o'clock|midnight|hours?|minutes?)\b/i],
  ['letter', /\b(letters?|envelope|wrote|post)\b/i], ['map', /\b(maps?|compass|atlas|treasure)\b/i], ['bell', /\bbells?\b/i], ['rain', /\b(rain(ed|ing|y)?|storm|thunder|clouds?)\b/i],
  ['door', /\b(doors?|knock(ed)?|threshold)\b/i], ['lamp', /\b(lamps?|lanterns?|candles?|lights?)\b/i], ['cup', /\b(tea|coffee|cups?|kettle|drank)\b/i],
  ['train', /\b(trains?|railway|station|platform)\b/i], ['horse', /\b(horses?|rode|gallop(ed)?|saddle)\b/i], ['cat', /\b(cats?|kitten)\b/i],
  ['bird', /\b(birds?|gulls?|ravens?|crows?|wings?|flew)\b/i], ['fish', /\b(fish(es|ing)?|whales?|shark)\b/i], ['rose', /\b(roses?|flowers?|garden)\b/i],
  ['mill', /\b(wind)?mills?\b/i], ['tree', /\b(trees?|forest|woods?|orchard)\b/i], ['crown', /\b(crowns?|kings?|queens?|princess|prince|throne)\b/i], ['rocket', /\b(rockets?|spaceship|launch)\b/i],
  ['planet', /\b(planets?|mars|galaxy|orbit)\b/i], ['moon', /\b(moon(light)?|night|stars?)\b/i], ['sun', /\b(sun(light|rise|set)?|morning|dawn)\b/i],
  ['wave', /\b(sea|waves?|tide|ocean|river|water|shore)\b/i], ['house', /\b(house|home|cottage|roof|slates?)\b/i], ['glass', /\b(clues?|detective|mystery|searched?)\b/i], ['book', /\b(books?|page|chapter|story|ledger)\b/i],
];
export const propsIn = (text: string): PropName[] => CUES.filter(([, sign]) => sign.test(text)).map(([name]) => name);

/** What a world's stories are full of, for a book whose words Bard doesn't have. */
export const PROPS_OF: Record<string, PropName[]> = {
  ancient: ['horse', 'ship', 'sun', 'crown', 'bird'], fantasy: ['dragon', 'castle', 'sword', 'crown', 'moon', 'key'], sea: ['ship', 'wave', 'map', 'fish', 'key'],
  gaslight: ['clock', 'letter', 'cup', 'glass', 'train', 'rose'], haunted: ['skull', 'moon', 'door', 'cat', 'lamp'], noir: ['glass', 'rain', 'letter', 'clock', 'cup'],
  today: ['cup', 'heart', 'train', 'cat', 'house'], future: ['rocket', 'planet', 'clock', 'moon', 'heart'],
};
export function storyProps(title: string, world: string): PropName[] {
  const own = propsIn(title);
  return [...own, ...PROPS_OF[world]!.filter((p) => !own.includes(p))];
}

/** So many sit around the bard: more of them the longer the story goes on. */
export const listenersAt = (playedMs: number, most: number): number => Math.min(most, 2 + Math.floor(playedMs / 40_000));
