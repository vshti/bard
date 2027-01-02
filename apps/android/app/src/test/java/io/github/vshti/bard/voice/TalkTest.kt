package io.github.vshti.bard.voice

import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.keep.Sleep
import io.github.vshti.bard.keep.TestDisk
import io.github.vshti.bard.play.Bard
import io.github.vshti.bard.play.PlayState
import java.io.File
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val HEARS_MS = 3_000L

/** From three taps to the book that goes on. */
class TalkTest {
    @get:Rule val folder = TemporaryFolder()

    private class Scene(val bard: Bard) : Ear, Answers, Books {
        var heard = Heard(emptyList(), Deaf.Quiet, "Glasses", 0)
        val said = mutableListOf<String>()
        var isOpen = false
        var started: Int? = null
        var canStart = true
        var last: Last? = null
        val talk = Talk(bard.playback, bard.markLog, bard.clock, bard.scope, this, this, this) { last = it }.also(bard.playback::add)

        override suspend fun hear(titles: List<String>): Heard {
            assertFalse("the book still plays", bard.playback.wantsSound)
            isOpen = true
            delay(HEARS_MS)
            return heard
        }
        override suspend fun say(text: String) { said += text; delay(500) }
        override suspend fun close() { isOpen = false }
        override suspend fun titles() = listOf("A title", "Another book")
        override suspend fun start(index: Int) = canStart.also { if (it) started = index }

        override fun marked() = "marked"
        override fun notMarked() = "not marked"
        override fun sleeps(minutes: Int) = "sleeps $minutes"
        override fun sleepsAtChapter() = "sleeps at chapter"
        override fun noSleep() = "no sleep"
        override fun sleepHowLong() = "how long"
        override fun noBook(said: String) = "no book $said"
        override fun unknown(said: String) = "unknown $said"
        override fun deaf(why: Deaf) = "deaf $why"

        /** Three taps, and then these words. */
        fun hears(vararg words: String) {
            heard = Heard(words.toList(), null, "Glasses", 60)
            talk.pressed()
            bard.pass(HEARS_MS + 1_500)
        }
        val atMs get() = bard.engine.spot!!.offsetMs
    }

    private fun scene(work: suspend Scene.() -> Unit) = runTest {
        Bard(this, TestDisk(File(folder.root, "keep"))).run {
            plays(20_000)
            Scene(this).work()
        }
    }

    private fun Scene.goesOn() {
        assertEquals(PlayState.Playing, bard.state)
        assertFalse(isOpen)
        assertFalse(talk.isOn)
    }

    @Test fun aBookmarkIsWhereTheBookWas() = scene {
        val before = atMs
        hears("bookmark")
        assertEquals(listOf("marked"), said)
        assertEquals(before, bard.markLog.all().first.single().getLong("ms"))
        assertTrue("$atMs", atMs - before in 0..1_500)
        goesOn()
    }

    @Test fun itGoesBackByWhatWasSaid() = scene {
        val before = atMs
        hears("go back two minutes")
        assertTrue("$before $atMs", atMs - before in -120_000..-118_000)
        assertTrue(said.isEmpty())
        goesOn()
        val then = atMs
        hears("go back")
        assertTrue("$then $atMs", atMs - then in -10_000..-8_000)
        hears("skip ahead one minute")
        assertTrue(atMs > before - 75_000)
    }

    @Test fun theSleepTimer() = scene {
        hears("sleep in 30 minutes")
        assertEquals(listOf("sleeps 30"), said)
        val ends = (bard.playback.sleep as Sleep.Minutes).endsAtMs
        assertTrue(ends - bard.clock.nowMs() in 29 * MIN..30 * MIN)
        hears("sleep at the end of the chapter")
        assertEquals(Sleep.EndOfChapter, bard.playback.sleep)
        hears("cancel the sleep timer")
        assertNull(bard.playback.sleep)
        goesOn()
    }

    @Test fun pauseStaysPausedAndContinueOfAPauseIsPlay() = scene {
        hears("pause")
        assertEquals(PlayState.Paused, bard.state)
        hears("bookmark")
        assertEquals(PlayState.Paused, bard.state)
        hears("continue")
        goesOn()
    }

    @Test fun anotherBook() = scene {
        hears("continue another book")
        assertEquals(1, started)
        assertFalse(bard.playback.wantsSound) // which is then up to the one that starts it
        canStart = false
        hears("play another book")
        assertEquals("no book Another book", said.last())
        hears("play something strange")
        assertEquals("no book something strange", said.last())
    }

    @Test fun whatIsNotUnderstoodIsSaidAndTheBookGoesOn() = scene {
        hears("nice weather")
        assertEquals("unknown nice weather", said.last())
        assertFalse(last!!.understood)
        goesOn()
        heard = Heard(emptyList(), Deaf.NoMicrophone, null, 0)
        talk.pressed()
        bard.pass(HEARS_MS + 1_500)
        assertEquals("deaf NoMicrophone", said.last())
        goesOn()
    }

    @Test fun aSecondPressCallsItOff() = scene {
        heard = Heard(listOf("bookmark"), null, "Glasses", 60)
        talk.pressed()
        bard.pass(1_000)
        assertTrue(isOpen)
        talk.pressed()
        bard.pass(1_000)
        assertEquals(0, bard.markLog.all().first.size)
        goesOn()
    }

    @Test fun playMeanwhileEndsIt() = scene {
        talk.pressed()
        bard.pass(1_000)
        bard.session.play()
        bard.pass(1_000)
        goesOn()
        assertTrue(said.isEmpty())
    }

    @Test fun withBardOnTheScreenThePageActs() = scene {
        bard.opens()
        bard.page.actions.clear()
        hears("go back two minutes")
        assertTrue("${bard.page.actions}", bard.page.actions.any { it.toString().startsWith("Seek") })
    }
}
