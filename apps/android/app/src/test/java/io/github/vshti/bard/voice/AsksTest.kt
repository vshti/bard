package io.github.vshti.bard.voice

import org.junit.Assert.assertEquals
import org.junit.Test

class AsksTest {
    private val titles = listOf("Rhythm of War (1 of 6)", "The Big Sleep", "Back to You", "Book 1 - Kindling", "Words of Radiance")

    private fun hears(vararg said: String) = askOf(said.toList(), titles)
    private fun back(ms: Long?) = Ask.Skip(forward = false, ms)
    private fun ahead(ms: Long?) = Ask.Skip(forward = true, ms)

    @Test fun bookmarks() {
        for (said in listOf("Bookmark", "set a bookmark.", "book mark", "mark this place", "Hey, bookmark this")) assertEquals(said, Ask.Mark, hears(said))
    }

    @Test fun theSleepTimer() {
        val said = mapOf(
            "sleep in 30 minutes" to 30, "Sleep in thirty minutes." to 30, "sleep timer 45" to 45, "set a sleep timer for an hour" to 60,
            "sleep in half an hour" to 30, "sleep in an hour and a half" to 90, "sleep in one and a half hours" to 90, "stop in twenty five minutes" to 25,
            "turn off in 10 minutes" to 10, "sleep in 1 hour and 15 minutes" to 75, "sleep for 90 seconds" to 2, "a 20-minute sleep timer" to 20,
            "sleep in a quarter of an hour" to 15, "sleep in three quarters of an hour" to 45, "sleep in 15min" to 15, "pause in a minute" to 1, "sleep in 5000 minutes" to 720,
        )
        for ((text, minutes) in said) assertEquals(text, Ask.Sleep(minutes), hears(text))
        for (text in listOf("sleep at the end of the chapter", "stop at the end of this chapter", "pause after this chapter")) assertEquals(text, Ask.SleepAtChapterEnd, hears(text))
        for (text in listOf("cancel the sleep timer", "turn off the timer", "no sleep timer", "stop the sleep timer")) assertEquals(text, Ask.NoSleep, hears(text))
        assertEquals(Ask.SleepHowLong, hears("sleep timer"))
    }

    @Test fun skips() {
        val said = mapOf(
            "go back two minutes" to back(120_000), "go back to minutes" to back(120_000), "Go back 2 minutes." to back(120_000), "go back for minutes" to back(240_000),
            "back 30" to back(30_000), "rewind thirty seconds" to back(30_000), "go back a minute and a half" to back(90_000), "go back" to back(null),
            "go back a bit" to back(null), "say that again" to back(null), "skip back 1.5 minutes" to back(90_000), "go back a couple of minutes" to back(120_000),
            "skip ahead one minute" to ahead(60_000), "forward" to ahead(null), "fast forward 45 seconds" to ahead(45_000), "skip" to ahead(null),
        )
        for ((text, ask) in said) assertEquals(text, ask, hears(text))
    }

    @Test fun playsAndPauses() {
        for (text in listOf("continue", "play", "resume", "continue my book", "keep going", "start playing", "continue listening")) assertEquals(text, Ask.Play, hears(text))
        for (text in listOf("pause", "stop", "Pause please")) assertEquals(text, Ask.Pause, hears(text))
        for (text in listOf("never mind", "cancel")) assertEquals(text, Ask.Nothing, hears(text))
    }

    @Test fun booksByTheirTitle() {
        val said = mapOf(
            "continue Rhythm of War" to 0, "continue rhythm of wore" to 0, "play the big sleep" to 1, "start back to you" to 2, "listen to kindling" to 3,
            "continue words of radians" to 4,
        )
        for ((text, index) in said) assertEquals(text, index, (hears(text) as Ask.Start).index)
        assertEquals(Ask.Start(null, "oathbringer"), hears("continue Oathbringer"))
        assertEquals(0, (hears("continue written of four", "continue rhythm of war") as Ask.Start).index)
    }

    @Test fun whatIsNoCommandIsNone() {
        for (text in listOf("", "the weather is nice", "hello there", "hmm")) assertEquals(text, null, hears(text))
        assertEquals(Ask.Mark, hears("book park", "bookmark"))
    }
}
