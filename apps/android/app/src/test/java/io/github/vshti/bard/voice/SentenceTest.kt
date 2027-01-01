package io.github.vshti.bard.voice

import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SentenceTest {
    /** How long it listens, in ms: pieces of 50 ms of this loudness each. */
    private fun Sentence.lasts(loudness: (Int) -> Int): Int = (1..400).first { isOver(loudness(it * 50)) } * 50

    @Test fun itEndsASecondAfterTheLastWord() {
        val s = Sentence()
        assertTrue(s.lasts { ms -> if (ms in 800..2_500) 60 else 20 } in 3_500..3_700)
        assertTrue(s.hasSpeech)
        assertEquals(60, s.loudest)
    }

    @Test fun aPauseBetweenWordsIsNotTheEnd() {
        assertTrue(Sentence().lasts { ms -> if (ms in 500..1_000 || ms in 1_800..2_600) 60 else 20 } in 3_600..3_800)
    }

    @Test fun aNoisyStreetIsNoVoice() {
        val s = Sentence()
        assertEquals(5_000, s.lasts { 45 + it / 50 % 3 })
        assertFalse(s.hasSpeech)
        assertTrue(Sentence().run { lasts { ms -> if (ms in 800..2_000) 75 else 45 } in 3_000..3_200 })
    }

    @Test fun silenceAndEndlessTalk() {
        assertEquals(5_000, Sentence().lasts { 0 })
        assertEquals(9_000, Sentence().lasts { ms -> if (ms % 400 < 200) 20 else 70 })
    }

    @Test fun loudness() {
        assertEquals(0, loudnessOf(ShortArray(100), 100))
        assertEquals(100, loudnessOf(ShortArray(100) { 32_000 }, 100))
        assertTrue(loudnessOf(ShortArray(100) { 1_000 }, 100) in 60..70)
    }

    @Test fun itListensForEnglish() {
        assertEquals("en-CA", languageOf(Locale.CANADA))
        assertEquals("en-US", languageOf(Locale.GERMANY))
        assertEquals("en-US", languageOf(Locale.ENGLISH))
    }
}
