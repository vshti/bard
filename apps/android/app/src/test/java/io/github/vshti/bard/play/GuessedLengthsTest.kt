package io.github.vshti.bard.play

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val GUESS = 58_500L

class GuessedLengthsTest {
    private val lengths = GuessedLengths()

    @Test fun onlyAGuessIsDoubted() {
        assertFalse(lengths.doubts("f1", 100_000))
        lengths.guessed("f1", GUESS, canReadUpTo = true)
        assertTrue(lengths.doubts("f1", 100_000))
        assertFalse(lengths.doubts("f1", GUESS + 900))
        assertFalse(lengths.doubts("f2", 100_000))
    }

    /** ExoPlayer says 0 when everything was skipped on the way to a place: as a length it would pull the place to 0. */
    @Test fun aLengthOfNothingIsUnknown() {
        assertNull(lengths.lengthOf("f1", 0))
        assertNull(lengths.lengthOf("f1", Long.MIN_VALUE + 1)) // not told yet
        assertEquals(1L, lengths.lengthOf("f1", 1))
        lengths.guessed("f1", GUESS, canReadUpTo = true)
        lengths.wrong("f1")
        lengths.wasRead("f1", 180_000)
        assertEquals(180_000L, lengths.lengthOf("f1", 0))
        assertEquals(180_000L, lengths.lengthOf("f1", GUESS))
        assertNull(lengths.lengthOf("f1", Long.MIN_VALUE + 1))
        lengths.wasRead("f1", 0)
        assertNull(lengths.lengthOf("f1", 0))
    }

    /** ExoPlayer guesses anew each time it opens the file. */
    @Test fun aWrongGuessStaysWrong() {
        lengths.guessed("f1", GUESS, canReadUpTo = true)
        lengths.wrong("f1")
        lengths.guessed("f1", GUESS, canReadUpTo = true)
        assertTrue(lengths.isWrong("f1"))
        assertFalse(lengths.doubts("f1", 100_000))
    }

    /** Resumed at 175 s in a file of 180 s, and skipped to 205 s while it read up to there. */
    @Test fun aSkipPastTheRealEndDoesNotMakeAWrongGuessRight() {
        lengths.guessed("f1", GUESS, canReadUpTo = true)
        lengths.wrong("f1")
        assertNull(lengths.insteadOf("f1", 205_000))
        lengths.wasRead("f1", 180_000)
        assertTrue(lengths.isWrong("f1"))
        assertEquals(180_000L, lengths.realOf("f1"))
        assertEquals(170_000L, lengths.insteadOf("f1", 205_000))
        assertNull(lengths.insteadOf("f1", 180_900))
        assertNull(lengths.insteadOf("f1", 175_000))
    }

    @Test fun aGuessIsRightOnceTheWholeFileIsAsLong() {
        for (real in listOf(GUESS - PAST_END_MS, GUESS + PAST_END_MS)) {
            val lengths = GuessedLengths()
            lengths.guessed("f1", GUESS, canReadUpTo = true)
            lengths.wrong("f1")
            lengths.wasRead("f1", real)
            assertFalse(lengths.isWrong("f1"))
            assertEquals(real - BEFORE_END_MS, lengths.insteadOf("f1", 100_000))
            // Opened again, it is as any other file.
            lengths.guessed("f1", GUESS, canReadUpTo = true)
            assertFalse(lengths.doubts("f1", 100_000))
            assertNull(lengths.realOf("f1"))
            // Until there is another file under the same id.
            lengths.guessed("f1", GUESS / 2, canReadUpTo = true)
            assertTrue(lengths.doubts("f1", 100_000))
        }
        for (real in listOf(GUESS - PAST_END_MS - 1, GUESS + PAST_END_MS + 1)) {
            lengths.guessed("f1", GUESS, canReadUpTo = true)
            lengths.wrong("f1")
            lengths.wasRead("f1", real)
            assertTrue(lengths.isWrong("f1"))
        }
    }

    /** The file may have been replaced since. */
    @Test fun theRealLengthIsOfThisOpeningOnly() {
        lengths.guessed("f1", GUESS, canReadUpTo = true)
        lengths.wrong("f1")
        lengths.wasRead("f1", 180_000)
        lengths.isReadAnew("f1")
        assertNull(lengths.realOf("f1"))
        assertTrue(lengths.isWrong("f1"))
    }

    @Test fun someFilesCantBeReadUpToAPlace() {
        lengths.guessed("f1", GUESS, canReadUpTo = true)
        lengths.guessed("f2", GUESS, canReadUpTo = false)
        assertTrue(lengths.canReadUpTo("f1"))
        assertFalse(lengths.canReadUpTo("f2"))
        assertTrue(lengths.doubts("f2", 100_000))
    }
}
