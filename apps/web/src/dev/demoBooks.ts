/** The text of the demo's ebooks (plan 4.2 Task 4): the same at every start, so that a place in it means something. */
import { smilOf, type EpubChapter, type EpubOptions } from './makeEpub';

const OPENINGS = ['By the time the tide turned', 'Nobody in the harbour remembered', 'She counted the lamps twice', 'The letter had been folded so often', 'At the top of the stairs', 'He kept the smallest key', 'Long before the bell', 'Under the third window'];
const MIDDLES = ['the rain had settled into the slates', 'a boat came in without a name', 'the map no longer matched the street', 'someone had wound the clock', 'the paper compass pointed at the kettle', 'the last of the gulls had gone inland', 'her brother’s coat still smelled of tar', 'the café on the corner had put out its chairs'];
const ENDINGS = ['and that was how the winter began.', 'though she did not say so aloud.', 'as if the whole town were holding its breath.', 'and he laughed, which surprised them both.', 'so they went on without a light.', 'and nothing in the ledger explained it.', 'while the kettle talked quietly to itself.', 'because a promise is a kind of map.'];

/** Paragraph `p` of chapter `c`. Every one is another, and holds its number so that a test can find it. */
const paragraph = (c: number, p: number): string => `<p>${sentencesOf(c, p).join(' ')}</p>`;

function sentencesOf(c: number, p: number): string[] {
  const sentences = Array.from({ length: 4 + ((c + p) % 4) }, (_, s) => {
    const n = c * 31 + p * 7 + s * 3;
    return `${OPENINGS[n % 8]}, ${MIDDLES[(n + p + s) % 8]}, ${ENDINGS[(n + c) % 8]}`;
  });
  sentences[0] = `[${c}.${p}] ${sentences[0]}`;
  return sentences;
}

/** So long is every spoken sentence of the demo, whole seconds so that a test can reckon with it. */
export const SENTENCE_S = 2;
/** Few enough that the book is made at once, and as many as browsers play. */
const RATE = 4000;

/** A tone for each sentence, one after another, in the place of a voice. */
function voice(sentences: number): Uint8Array {
  const count = sentences * SENTENCE_S * RATE;
  const bytes = new Uint8Array(44 + count);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, s: string): void => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + count, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  ascii(36, 'data');
  view.setUint32(40, count, true);
  for (let i = 0; i < count; i++) {
    const tone = 180 + 20 * (Math.floor(i / RATE / SENTENCE_S) % 8);
    bytes[44 + i] = 128 + 30 * Math.sin((2 * Math.PI * tone * i) / RATE);
  }
  return bytes;
}

/**
 * Paragraphs that are read aloud, and their timing file. `byWord`: with a piece for each word, as some books have it;
 * a sentence is as long as in the others.
 */
function spoken(path: string, audio: string, paragraphs: string[][], startAt: number, byWord: boolean): { html: string[]; smil: string } {
  const clips: Array<[string, number, number]> = [];
  let at = startAt * SENTENCE_S;
  let n = 0;
  const span = (text: string, length: number): string => {
    const id = `s${++n}`;
    clips.push([id, at, at + length]);
    at += length;
    return `<span id="${id}">${text}</span>`;
  };
  const html = paragraphs.map((sentences) => `<p>${sentences.map((s) => {
    const pieces = byWord ? s.split(' ') : [s];
    return pieces.map((w) => span(w, SENTENCE_S / pieces.length)).join(' ');
  }).join(' ')}</p>`);
  return { html, smil: smilOf(path, audio, clips) };
}

const CHAPTERS = ['The Harbour Clock', 'A Map with No North', 'Seven Lamps', 'What the Ledger Said', 'The Smallest Key', 'Low Water', 'The House on Tanner Street', 'Señora Álvarez', 'Letters in the Flour', 'The Third Window', 'Paper and Salt', 'Homeward'];

/** At the end of two chapters: a map with its name below, and a letter. */
const PLATES: Record<number, string> = {
  1: '<figure><img src="images/no-north.svg" alt="image"/><figcaption>The map with no north</figcaption></figure>',
  8: '<p><img src="images/letter.svg" alt="The letter from the flour"/></p>',
};
const NO_NORTH = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600"><rect width="800" height="600" fill="#efe6cf"/><path d="M60 420 C180 300 260 480 400 360 S640 200 760 300" fill="none" stroke="#6b5c48" stroke-width="8"/><circle cx="400" cy="300" r="120" fill="none" stroke="#8a3b2a" stroke-width="4"/><path d="M400 300 L470 230" stroke="#8a3b2a" stroke-width="6"/></svg>`;
const LETTER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 700" width="500" height="700"><rect width="500" height="700" fill="#f7f1e1"/><path d="M60 120 H400 M60 180 H440 M60 240 H420 M60 300 H430 M60 360 H300" stroke="#3a2f22" stroke-width="5"/></svg>`;

export const PAPER_COMPASS: Pick<EpubOptions, 'chapters' | 'files'> = {
  chapters: CHAPTERS.map((title, i) => ({
    title,
    body: `<h1>${title}</h1>${Array.from({ length: 24 }, (_, p) => paragraph(i + 1, p + 1)).join('')}${PLATES[i] ?? ''}`,
  })),
  files: { 'images/no-north.svg': NO_NORTH, 'images/letter.svg': LETTER },
};

/** As if somebody had read The Paper Compass aloud into files of so many seconds, from its beginning: what was heard in each. */
export function compassAloud(seconds: number[]): Array<Array<[beginMs: number, endMs: number, text: string]>> {
  const all = CHAPTERS.flatMap((title, i) => [title, ...Array.from({ length: 24 }, (_, p) => sentencesOf(i + 1, p + 1)).flat()]);
  let next = 0;
  return seconds.map((length) => Array.from({ length: Math.floor(length / SENTENCE_S) }, (_, i) => [i * SENTENCE_S * 1000, (i + 1) * SENTENCE_S * 1000 - 100, all[next++]!]));
}

const MAP = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800" width="600" height="800">
<rect width="600" height="800" fill="#e8dfc8"/>
<path d="M0 520 C120 470 180 560 300 510 S480 430 600 480 V800 H0 Z" fill="#9db8c4"/>
<path d="M80 120 L160 60 L240 140 L320 70 L420 160" fill="none" stroke="#6b5c48" stroke-width="6"/>
<circle cx="300" cy="470" r="12" fill="#8a3b2a"/><circle cx="140" cy="300" r="9" fill="#3a2f22"/><circle cx="460" cy="330" r="9" fill="#3a2f22"/>
<g font-family="Georgia, serif" font-size="26" fill="#3a2f22"><text x="322" y="462">Tidewater</text><text x="160" y="308">The mill</text><text x="350" y="360">Saint Oda’s</text><text x="230" y="660" font-style="italic">The Sound</text></g>
</svg>`;

const PEOPLE = [
  ['Marit Reed', 'Keeps the ferry, and the ferry’s cat.'], ['Old Pell', 'Lamplighter. Has not spoken to the mill in nine years.'], ['Agna Holt', 'Runs the mill, and says so.'],
  ['The surveyor', 'Came to draw the coast and stayed for the soup.'], ['Wren', 'Marit’s sister. Counts things when she is afraid.'],
];

const partText = (i: number): string[][] => Array.from({ length: 14 }, (_, p) => sentencesOf(i + 1, p + 1));
const sentencesIn = (i: number): number => partText(i).flat().length;
/** The first two chapters have a file each, the last two share one; the last is timed by the word. */
const PARTS = ['The First Crossing', 'Fog', 'The Surveyor’s Table', 'Slack Tide'].map((title, i) => ({
  title,
  ...spoken(`part${i + 1}.xhtml`, `audio/${Math.min(i, 2) + 1}.wav`, partText(i), i === 3 ? sentencesIn(2) : 0, i === 3),
}));

const TIDEWATER_CHAPTERS: EpubChapter[] = [
  { path: 'map.xhtml', title: 'Map of the Sound', body: `<h1>Map of the Sound</h1><p><img src="images/map.svg" alt="Map of the Sound"/></p>` },
  { path: 'people.xhtml', title: 'People of Tidewater', body: `<h1>People of Tidewater</h1><dl>${PEOPLE.map(([who, what]) => `<dt><b>${who}</b></dt><dd>${what}</dd>`).join('')}</dl>` },
  ...PARTS.map(({ title, html, smil }, i) => ({
    path: `part${i + 1}.xhtml`,
    title,
    head: '<link rel="stylesheet" href="book.css"/>',
    smil,
    body: `<h1>${title}</h1><p class="first">Marit untied the ferry before the bell<a href="notes.xhtml#note${i + 1}" id="ref${i + 1}"><sup>${i + 1}</sup></a>, as she always did.</p>
${html.join('')}<p class="end">More of the coast is at <a href="https://example.com/coast">example.com</a>, and the whole of it on <a href="map.xhtml">the map</a>.</p>`,
  })),
  {
    path: 'notes.xhtml',
    title: 'Notes',
    aside: true,
    body: `<h1>Notes</h1>${[1, 2, 3, 4].map((n) => `<p id="note${n}">${n}. The bell of Saint Oda’s, cast in the year of the long frost. <a href="part${n}.xhtml#ref${n}">Back</a></p>`).join('')}`,
  },
];

export const TIDEWATER = (): Pick<EpubOptions, 'chapters' | 'files'> => ({
  chapters: TIDEWATER_CHAPTERS,
  files: {
    'audio/1.wav': voice(sentencesIn(0)),
    'audio/2.wav': voice(sentencesIn(1)),
    'audio/3.wav': voice(sentencesIn(2) + sentencesIn(3)),
    'images/map.svg': MAP,
    // As many books are made: black on white, in sizes of its own.
    'book.css': 'body{color:#000;background-color:#fff;font-size:14px}p{margin:0;text-indent:1.4em;text-align:justify;color:black}h1{font-size:28px;text-align:center}.first{text-indent:0}.end{margin-top:2em;text-align:center}',
  },
});

export const HARBOUR_LIGHTS: Pick<EpubOptions, 'chapters'> = {
  chapters: ['Harbour Lights', 'The Naïve Pilot', 'Señora Álvarez'].map((title, i) => ({
    title,
    body: `<h1>${title}</h1>${Array.from({ length: 10 }, (_, p) => paragraph(i + 1, p + 1)).join('')}`,
  })),
};
