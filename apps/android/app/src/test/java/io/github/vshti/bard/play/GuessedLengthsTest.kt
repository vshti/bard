package io.github.vshti.bard.play

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GuessedLengthsTest {
    private val lengths = GuessedLengths()

    @Test fun onlyAGuessIsDoubted() {
        assertFalse(lengths.doubts("f1", 100_000, 58_000))
        lengths.guessed("f1")
        assertTrue(lengths.doubts("f1", 100_000, 58_000))
        assertFalse(lengths.doubts("f1", 58_900, 58_000))
        assertFalse(lengths.doubts("f2", 100_000, 58_000))
    }

    /** ExoPlayer guesses anew each time it opens the file. */
    @Test fun whatWasFoundOutStays() {
        lengths.guessed("f1")
        lengths.wrong("f1")
        lengths.guessed("f1")
        assertTrue(lengths.isWrong("f1"))
        assertFalse(lengths.doubts("f1", 100_000, 58_000))
        lengths.right("f1")
        lengths.guessed("f1")
        assertFalse(lengths.isWrong("f1"))
        assertFalse(lengths.doubts("f1", 100_000, 58_000))
    }
}
