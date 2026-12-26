package io.github.vshti.bard.widget

import io.github.vshti.bard.keep.Chapter
import io.github.vshti.bard.keep.HOUR
import io.github.vshti.bard.keep.HandedBook
import io.github.vshti.bard.keep.HandedSettings
import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.place.BookParts
import io.github.vshti.bard.place.Part
import io.github.vshti.bard.play.Spot
import io.github.vshti.bard.play.Trouble
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetStateTest {
    private val book = HandedBook(
        "b1", "The book", "Somebody", BookParts(listOf(Part("f1", HOUR), Part("f2", HOUR), Part("f3", HOUR)), true),
        listOf(Chapter("One", 0, 30 * MIN), Chapter("Two", 30 * MIN, 90 * MIN), Chapter("Three", 90 * MIN, 180 * MIN)),
    )
    private val settings = HandedSettings(5_000, 45_000, false, false, true, true, true)

    private fun at(spot: Spot, book: HandedBook = this.book, settings: HandedSettings? = null) =
        widgetState(book to spot, signedOut = false, wantsSound = false, trouble = null, settings)!!

    @Test fun itShowsTheChapter() {
        at(Spot(1, 10 * MIN)).run {
            assertEquals("b1", bookId)
            assertEquals("Two", chapter)
            assertEquals("The book", this.book)
            assertEquals(66, percent)
            assertEquals(20, minutesLeft)
            assertFalse(playing)
            assertNull(trouble)
        }
    }

    @Test fun minutesRoundUp() {
        assertEquals(1, at(Spot(2, HOUR - 1)).minutesLeft)
        assertEquals(0, at(Spot(2, HOUR)).minutesLeft)
        assertEquals(100, at(Spot(2, HOUR)).percent)
        assertEquals(60, at(Spot(0, 30 * MIN)).minutesLeft)
    }

    @Test fun anUnknownLengthIsAnEmptyBar() {
        val odd = HandedBook("b1", "The book", "", BookParts(listOf(Part("f1", 0)), false), emptyList())
        at(Spot(0, 5 * MIN), odd).run {
            assertEquals(0, percent)
            assertNull(minutesLeft)
        }
    }

    @Test fun nothingWithoutABookOrAnAccount() {
        assertNull(widgetState(null, signedOut = false, wantsSound = false, trouble = null, settings = null))
        assertNull(widgetState(book to Spot(0, 0), signedOut = true, wantsSound = false, trouble = null, settings = null))
    }

    @Test fun whatPlaysAndWhatIsWrong() {
        val state = widgetState(book to Spot(0, 0), signedOut = false, wantsSound = true, Trouble.NoConnection, null)!!
        assertTrue(state.playing)
        assertEquals(Trouble.NoConnection, state.trouble)
    }

    @Test fun theSecondsOfTheListener() {
        assertEquals(5 to 45, at(Spot(0, 0), settings = settings).run { backSeconds to forwardSeconds })
        assertEquals(15 to 30, at(Spot(0, 0)).run { backSeconds to forwardSeconds })
    }

    // ---- when it is drawn

    @Test fun onlyWhatIsNewIsDrawn() {
        val drawn = mutableListOf<WidgetState?>()
        val redraws = Redraws { drawn += it }
        repeat(1_000) { redraws.offer(at(Spot(0, it.toLong()))) }
        assertEquals(1, drawn.size)
        redraws.offer(at(Spot(0, 2 * MIN)))
        assertEquals(2, drawn.size)
        redraws.offer(null)
        redraws.offer(null)
        assertEquals(3, drawn.size)
        assertNull(drawn.last())
    }

    /** Before the first drawing nobody knows what an earlier process left on the home screen. */
    @Test fun theFirstIsAlwaysDrawn() {
        var drawn = 0
        val redraws = Redraws { drawn++ }
        redraws.offer(null)
        assertEquals(1, drawn)
        redraws.forget()
        redraws.offer(null)
        assertEquals(2, drawn)
    }
}
