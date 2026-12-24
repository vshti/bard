package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Chapter
import io.github.vshti.bard.keep.HOUR
import io.github.vshti.bard.keep.HandedBook
import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.place.BookParts
import io.github.vshti.bard.place.Part
import org.junit.Assert.assertEquals
import org.junit.Test

/** What the session is shown of a book, and where its seeks go. */
class ChapterPlayerTest {
    private val parts = listOf(Part("f1", HOUR), Part("f2", HOUR), Part("f3", HOUR))
    private fun book(vararg chapters: Chapter) = HandedBook("b1", "The book", "Somebody", BookParts(parts, true), chapters.toList())

    private val book = book(
        Chapter("One", 0, 30 * MIN), Chapter("Two", 30 * MIN, 90 * MIN), Chapter("Three", 90 * MIN, 180 * MIN),
    )

    @Test fun oneChapterIsShownAsAFile() {
        assertEquals(ShownChapter("One", "The book", 0, 30 * MIN, 5), book.shownAt(Spot(0, 5)))
        assertEquals(ShownChapter("Two", "The book", 30 * MIN, HOUR, 0), book.shownAt(Spot(0, 30 * MIN)))
        // Across a border between files.
        assertEquals(ShownChapter("Two", "The book", 30 * MIN, HOUR, 40 * MIN), book.shownAt(Spot(1, 10 * MIN)))
        assertEquals(ShownChapter("Three", "The book", 90 * MIN, 90 * MIN, 90 * MIN), book.shownAt(Spot(2, HOUR)))
    }

    @Test fun aSeekGoesToTheFileAndTheTimeInIt() {
        assertEquals(Spot(0, 35 * MIN), book.spotIn(Spot(1, 10 * MIN), 5 * MIN))
        assertEquals(Spot(1, 0), book.spotIn(Spot(0, 40 * MIN), 30 * MIN))
        assertEquals(Spot(1, 20 * MIN), book.spotIn(Spot(0, 40 * MIN), 50 * MIN))
    }

    @Test fun aSeekStaysInTheChapter() {
        assertEquals(Spot(0, 30 * MIN), book.spotIn(Spot(0, 40 * MIN), -5))
        assertEquals(Spot(1, 30 * MIN), book.spotIn(Spot(0, 40 * MIN), 99 * HOUR))
        assertEquals(Spot(2, HOUR), book.spotIn(Spot(2, 0), 99 * HOUR))
    }

    @Test fun aBookWithoutChaptersIsOne() {
        assertEquals(ShownChapter("The book", "The book", 0, 3 * HOUR, HOUR + 7), book().shownAt(Spot(1, 7)))
        assertEquals("The book", book(Chapter("", 0, 3 * HOUR)).shownAt(Spot(1, 7)).title)
    }

    @Test fun whatIsBeforeTheFirstChapterIsNotInIt() {
        val late = book(Chapter("One", MIN, 3 * HOUR))
        assertEquals(ShownChapter("The book", "The book", 0, MIN, 10_000), late.shownAt(Spot(0, 10_000)))
    }

    /** The stored length was a guess: the position stays in the chapter, and never runs backwards. */
    @Test fun pastAGuessedLengthItStaysInTheChapter() {
        val shown = book.shownAt(Spot(2, 2 * HOUR))
        assertEquals("Three", shown.title)
        assertEquals(shown.lengthMs, shown.positionMs)
        assertEquals(HOUR - 1, book.shownAt(Spot(0, 2 * HOUR)).positionMs + 30 * MIN)
    }

    @Test fun filesWithoutALengthBreakNothing() {
        val odd = HandedBook("b1", "The book", "", BookParts(listOf(Part("f1", 0), Part("f2", 0)), false), emptyList())
        assertEquals(ShownChapter("The book", "The book", 0, 0, 0), odd.shownAt(Spot(1, 500)))
        assertEquals(Spot(1, 0), odd.spotIn(Spot(0, 0), 10))
    }
}
