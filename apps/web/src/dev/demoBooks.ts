/** The text of the demo's ebooks (plan 4.2 Task 4): the same at every start, so that a place in it means something. */
import type { EpubChapter, EpubOptions } from './makeEpub';

const OPENINGS = ['By the time the tide turned', 'Nobody in the harbour remembered', 'She counted the lamps twice', 'The letter had been folded so often', 'At the top of the stairs', 'He kept the smallest key', 'Long before the bell', 'Under the third window'];
const MIDDLES = ['the rain had settled into the slates', 'a boat came in without a name', 'the map no longer matched the street', 'someone had wound the clock', 'the paper compass pointed at the kettle', 'the last of the gulls had gone inland', 'her brother’s coat still smelled of tar', 'the café on the corner had put out its chairs'];
const ENDINGS = ['and that was how the winter began.', 'though she did not say so aloud.', 'as if the whole town were holding its breath.', 'and he laughed, which surprised them both.', 'so they went on without a light.', 'and nothing in the ledger explained it.', 'while the kettle talked quietly to itself.', 'because a promise is a kind of map.'];

/** Paragraph `p` of chapter `c`. Every one is another, and holds its number so that a test can find it. */
function paragraph(c: number, p: number): string {
  const sentences = Array.from({ length: 4 + ((c + p) % 4) }, (_, s) => {
    const n = c * 31 + p * 7 + s * 3;
    return `${OPENINGS[n % 8]}, ${MIDDLES[(n + p + s) % 8]}, ${ENDINGS[(n + c) % 8]}`;
  });
  return `<p>[${c}.${p}] ${sentences.join(' ')}</p>`;
}

const CHAPTERS = ['The Harbour Clock', 'A Map with No North', 'Seven Lamps', 'What the Ledger Said', 'The Smallest Key', 'Low Water', 'The House on Tanner Street', 'Señora Álvarez', 'Letters in the Flour', 'The Third Window', 'Paper and Salt', 'Homeward'];

export const PAPER_COMPASS: Pick<EpubOptions, 'chapters'> = {
  chapters: CHAPTERS.map((title, i) => ({
    title,
    body: `<h1>${title}</h1>${Array.from({ length: 24 }, (_, p) => paragraph(i + 1, p + 1)).join('')}`,
  })),
};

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

const TIDEWATER_CHAPTERS: EpubChapter[] = [
  { path: 'map.xhtml', title: 'Map of the Sound', body: `<h1>Map of the Sound</h1><p><img src="images/map.svg" alt="Map of the Sound"/></p>` },
  { path: 'people.xhtml', title: 'People of Tidewater', body: `<h1>People of Tidewater</h1><dl>${PEOPLE.map(([who, what]) => `<dt><b>${who}</b></dt><dd>${what}</dd>`).join('')}</dl>` },
  ...['The First Crossing', 'Fog', 'The Surveyor’s Table', 'Slack Tide'].map((title, i) => ({
    path: `part${i + 1}.xhtml`,
    title,
    head: '<link rel="stylesheet" href="book.css"/>',
    body: `<h1>${title}</h1><p class="first">Marit untied the ferry before the bell<a href="notes.xhtml#note${i + 1}" id="ref${i + 1}"><sup>${i + 1}</sup></a>, as she always did.</p>
${Array.from({ length: 14 }, (_, p) => paragraph(i + 1, p + 1)).join('')}<p class="end">More of the coast is at <a href="https://example.com/coast">example.com</a>, and the whole of it on <a href="map.xhtml">the map</a>.</p>`,
  })),
  {
    path: 'notes.xhtml',
    title: 'Notes',
    aside: true,
    body: `<h1>Notes</h1>${[1, 2, 3, 4].map((n) => `<p id="note${n}">${n}. The bell of Saint Oda’s, cast in the year of the long frost. <a href="part${n}.xhtml#ref${n}">Back</a></p>`).join('')}`,
  },
];

export const TIDEWATER: Pick<EpubOptions, 'chapters' | 'files'> = {
  chapters: TIDEWATER_CHAPTERS,
  files: {
    'images/map.svg': MAP,
    // As many books are made: black on white, in sizes of its own.
    'book.css': 'body{color:#000;background-color:#fff;font-size:14px}p{margin:0;text-indent:1.4em;text-align:justify;color:black}h1{font-size:28px;text-align:center}.first{text-indent:0}.end{margin-top:2em;text-align:center}',
  },
};

export const HARBOUR_LIGHTS: Pick<EpubOptions, 'chapters'> = {
  chapters: ['Harbour Lights', 'The Naïve Pilot', 'Señora Álvarez'].map((title, i) => ({
    title,
    body: `<h1>${title}</h1>${Array.from({ length: 10 }, (_, p) => paragraph(i + 1, p + 1)).join('')}`,
  })),
};
