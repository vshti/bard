# foliate-js, a copy

From https://github.com/johnfactotum/foliate-js at commit `78914aef4466eb960965702401634c2cb348e9b1`, MIT licence (`LICENSE`).
Only what Bard uses: `epub.js`, `epubcfi.js`, `paginator.js`. Not in here: every other format, search, notes, the ready-made viewer.

The library calls itself unstable, so this copy is updated by hand. Everything Bard changed is marked `BARD:` in the code:

`paginator.js`
- A chapter is never laid out at width 0. The first one was, which took seconds.
- No fixed wait of 100 ms after a turn. The lock is let go also when a turn fails.
- A turn into another chapter goes there directly, without showing the empty page beside this one.
- A chapter that can't be loaded leaves the page as it was, and says `missing`.
- `relocate` says whether the reader turned the page (`turn`), also into another chapter.
- Without `animated`, nothing follows the finger: the page turns when it lifts, 40 px or more to the side.
- One way through the book at a time: a turn during another does nothing, `goTo` waits, and of several the last counts.
- A chapter that can't be laid out is `missing` too. Nothing throws after `destroy`.
- A second finger, or a touch that the system takes over, turns no page.
- `vw` and `vh` are searched for in a way that no style sheet can make slow.
- A new size while a chapter loads doesn't throw.
- Scrolling: a scroll that ends where a jump ended is the jump's, any other is the reader's. While a chapter loads there is neither.
- Selecting text turns no page. Before the first page was shown, nothing turns.
- `finish` ends a slide or a scroll at once and tells of it. `isRtl` says to which side the book goes on.
- A new size during a slide ends the slide first, so no page stays halfway between two.
- `destroy` ends its size observer. The element is defined once only.
- `no-swipe`: a finger turns nothing. `no-scrollbar`: none is shown while scrolling.

`epub.js`
- Each load of a chapter counts, so two views can show the same one.
- No `Object.groupBy` and `Map.groupBy`.
- Odd metadata doesn't keep a book from opening.
- Chapters are always read with `loadText(path, type)`, which cleans them, and shown as XHTML, whatever type the book gives. Scripts and pages inside pages are never loaded, and only pictures, fonts and sound are served as they are in the book.
- Things that name each other in a circle, or are missing, are left out. The first was served uncleaned, the second took the chapter with it.
- Addresses in style sheets are looked for only as `url("…")`, the way `src/core/reading/css.ts` writes them. No `srcset`.
- Entries of the reading order that name no file are left out everywhere.

The `.d.ts` files are Bard's and name only what Bard calls.
