@file:OptIn(ExperimentalCoroutinesApi::class)

package io.github.vshti.bard.widget

import io.github.vshti.bard.keep.Chapter
import io.github.vshti.bard.keep.HOUR
import io.github.vshti.bard.keep.HandedBook
import io.github.vshti.bard.keep.HandedSettings
import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.keep.Stored
import io.github.vshti.bard.place.BookParts
import io.github.vshti.bard.place.Part
import io.github.vshti.bard.play.Spot
import io.github.vshti.bard.play.Trouble
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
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

    @Test fun andHowFarTheBookIs() {
        at(Spot(1, 10 * MIN)).run { assertEquals(38 to 110, bookPercent to bookMinutesLeft) }
        at(Spot(0, 0)).run { assertEquals(0 to 180, bookPercent to bookMinutesLeft) }
        at(Spot(2, HOUR - 1)).run { assertEquals(99 to 1, bookPercent to bookMinutesLeft) }
        at(Spot(2, HOUR)).run { assertEquals(100 to 0, bookPercent to bookMinutesLeft) }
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
            assertEquals(0, bookPercent)
            assertNull(bookMinutesLeft)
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

    /** The phone may not give what is stored, just after a restart: there may well be a book. */
    @Test fun whatCantBeReadIsLeftAsItIsUnlessSignedOut() {
        assertFalse(mayRedraw(null, signedOut = false))
        assertTrue(mayRedraw(null, signedOut = true))
        for (signedOut in listOf(false, true)) assertTrue(mayRedraw(Stored(), signedOut))
    }

    private var nowMs = 5_000L
    private var screenIsOn = true
    private var looked = 0
    private val looks = Looks({ nowMs }, { screenIsOn }) { looked++ }

    @Test fun thePlaceIsLookedAtOnceASecond() {
        repeat(41) { // ten seconds
            looks.position()
            nowMs += 250
        }
        assertEquals(11, looked)
    }

    @Test fun withTheScreenOffThePlaceIsNotLookedAt() {
        screenIsOn = false
        repeat(100) {
            looks.position()
            nowMs += 250
        }
        assertEquals(0, looked)
        screenIsOn = true
        nowMs += 1_000
        looks.position()
        assertEquals(1, looked)
    }

    @Test fun aChangeIsAlwaysLookedAt() {
        looks.position()
        repeat(3) { looks.changed() }
        screenIsOn = false
        looks.changed()
        assertEquals(5, looked)
    }

    /** What ends the process may only come once the widgets show what is now. */
    @Test fun whoWaitsForADrawingWaitsForTheOneThatReplacedIt() = runTest {
        val drawings = Drawings(backgroundScope)
        val drawn = mutableListOf<Int>()
        fun draw(n: Int) = drawings.start {
            delay(100)
            drawn += n
        }
        draw(1)
        val waits = launch { drawings.done() }
        for (n in 2..3) {
            delay(50)
            draw(n)
        }
        waits.join()
        assertEquals(listOf(3), drawn)
    }

    @Test fun withNothingToDrawNobodyWaits() = runTest {
        val drawings = Drawings(backgroundScope)
        drawings.done()
        drawings.start { awaitCancellation() }
        drawings.stop()
        drawings.done()
    }
}
