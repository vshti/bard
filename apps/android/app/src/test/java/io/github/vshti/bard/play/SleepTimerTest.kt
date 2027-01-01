package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Bedtime
import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.keep.NOON
import io.github.vshti.bard.keep.Sleep
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SleepTimerTest {
    private val timer = SleepTimer()

    private fun loudness(nowMs: Long = NOON, bookMs: Long = 0, overMs: Long = 0) = timer.loudness(nowMs, bookMs, overMs)

    @Test fun withoutATimerNothingIsDue() {
        assertNull(timer.leftMs(NOON, 0))
        assertFalse(timer.isOver(NOON, 0))
        assertEquals(1f, loudness())
    }

    @Test fun minutesFadeOverTheLastTenSeconds() {
        timer.set(Sleep.Minutes(NOON + MIN), 0)
        assertEquals(1f, loudness(NOON + 50_000))
        assertEquals(0.5f, loudness(NOON + 55_000))
        assertEquals(0.1f, loudness(NOON + 59_000))
        assertFalse(timer.isOver(NOON + MIN - 1, 0))
        assertTrue(timer.isOver(NOON + MIN, 0))
        assertEquals(0f, loudness(NOON + 2 * MIN))
    }

    @Test fun theEndOfTheChapterGoesByTheBook() {
        timer.set(Sleep.EndOfChapter, 5 * MIN)
        assertFalse(timer.isOver(NOON + 60 * MIN, 5 * MIN - 1))
        assertEquals(0.25f, loudness(bookMs = 5 * MIN - 2_500))
        assertTrue(timer.isOver(NOON, 5 * MIN))
        timer.aim(9 * MIN)
        assertFalse(timer.isOver(NOON, 5 * MIN))
        assertEquals(1f, loudness(bookMs = 5 * MIN))
    }

    /** The place in the book stands still there, and the sound would be gone for the rest of the file. */
    @Test fun aFileThatPlaysOnPastItsGuessedLengthKeepsItsSound() {
        timer.set(Sleep.EndOfChapter, 5 * MIN)
        assertEquals(0.0001f, loudness(bookMs = 5 * MIN - 1, overMs = 1_000), 0.0001f)
        assertEquals(1f, loudness(bookMs = 5 * MIN - 1, overMs = 1_001))
        timer.set(Sleep.Minutes(NOON + 5_000), 0)
        assertEquals(0.5f, loudness(overMs = MIN))
    }

    @Test fun theButtonGoesRound() {
        val steps = generateSequence(nextSleep(null, NOON)) { nextSleep(it, NOON) }.toList()
        assertEquals(
            listOf(Sleep.Minutes(NOON + 15 * MIN), Sleep.Minutes(NOON + 30 * MIN), Sleep.Minutes(NOON + 60 * MIN), Sleep.EndOfChapter),
            steps,
        )
    }

    @Test fun aLaterChapterEndsLikeThisOne() {
        timer.set(Sleep.EndOfLater(3), 5 * MIN)
        assertEquals(MIN, timer.leftMs(NOON, 4 * MIN))
        assertEquals(1f, loudness(bookMs = 5 * MIN - 1, overMs = 1_001))
        assertNull(nextSleep(Sleep.EndOfLater(3), NOON))
        assertEquals(Sleep.Minutes(NOON + 11 * MIN), extended(Sleep.EndOfLater(3), NOON, MIN))
    }

    /** The cases of `rules.test.ts`. */
    @Test fun aSentenceIsHeardToItsEnd() {
        assertEquals(4_000L, untilSentenceEnd(10_000, 6_000, 14_000))
        assertEquals(0L, untilSentenceEnd(10_000, 9_500, 14_000))
        assertEquals(0L, untilSentenceEnd(10_000, 6_000, 30_001))
        assertEquals(0L, untilSentenceEnd(10_000, 6_000, null))
    }

    /** The cases of `rules.test.ts`. */
    @Test fun aSceneIsHeardToItsEndAndFromItsStart() {
        val scenes = listOf(0L, 300_000L, 900_000L, 2_000_000L)
        assertEquals(900_000L, sceneEnd(scenes, 310_000, 60_000))
        assertEquals(900_000L, sceneEnd(scenes, 899_000, 60_000))
        assertNull(sceneEnd(scenes, 900_000, 60_000))
        assertEquals(2_000_000L, sceneEnd(scenes, 1_340_000, 60_000))
        assertNull(sceneEnd(scenes, 2_000_001, 60_000))
        assertNull(sceneEnd(emptyList(), 0, 60_000))
        assertEquals(300_000L, sceneStart(scenes, 500_000))
        assertEquals(0L, sceneStart(scenes, 200_000))
        assertNull(sceneStart(scenes, 320_000))
        assertNull(sceneStart(scenes, 898_000))
        assertNull(sceneStart(scenes, 1_600_000))
        assertNull(sceneStart(emptyList(), 1_000))
    }

    @Test fun theNightGoesPastMidnight() {
        val zone = ZoneId.of("America/Toronto")
        fun at(text: String) = ZonedDateTime.of(LocalDateTime.parse(text), zone).toInstant().toEpochMilli()
        val night = Bedtime(22 * 60, 6 * 60, 30, 0)
        assertNull(night.due(at("2026-12-30T21:59"), zone))
        assertEquals(Sleep.Minutes(at("2026-12-30T22:30")), night.due(at("2026-12-30T22:00"), zone))
        assertEquals(Sleep.Minutes(at("2026-12-31T06:29")), night.due(at("2026-12-31T05:59"), zone))
        assertNull(night.due(at("2026-12-31T06:00"), zone))
        assertNull(night.copy(notBeforeMs = at("2026-12-31T06:00")).due(at("2026-12-31T05:59"), zone))
        assertEquals(at("2026-12-31T06:00"), night.endOfNight(at("2026-12-30T22:00"), zone))
        assertEquals(at("2026-12-31T06:00"), night.endOfNight(at("2026-12-31T05:59"), zone))
        assertNull(Bedtime(60, 60, 30, 0).due(at("2026-12-30T01:00"), zone))
    }

    /** What is left counts, as that is what the button shows. */
    @Test fun theButtonGoesOnFromWhatIsLeft() {
        assertEquals(Sleep.Minutes(NOON + 30 * MIN), nextSleep(Sleep.Minutes(NOON + 12 * MIN), NOON))
        assertEquals(Sleep.EndOfChapter, nextSleep(Sleep.Minutes(NOON + 45 * MIN), NOON))
        assertEquals(Sleep.Minutes(NOON + 15 * MIN), nextSleep(Sleep.Minutes(NOON - 1), NOON))
    }

    @Test fun theMinutesThatAreLeft() {
        val sleep = Sleep.Minutes(15 * 60_000L)
        assertEquals(listOf(15, 15, 14, 1, 1), listOf(0L, 59_999, 60_000, 15 * 60_000L - 1, 16 * 60_000L).map { minutesLeft(sleep, it) })
        assertEquals(listOf(60_000L, 1, 60_000, 1, -60_000), listOf(0L, 59_999, 60_000, 15 * 60_000L - 1, 16 * 60_000L).map { untilNextMinute(sleep, it) })
    }
}
