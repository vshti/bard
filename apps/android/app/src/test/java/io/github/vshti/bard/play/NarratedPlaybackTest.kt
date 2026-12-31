package io.github.vshti.bard.play

import io.github.vshti.bard.keep.A
import io.github.vshti.bard.keep.C
import io.github.vshti.bard.keep.FolderTables
import io.github.vshti.bard.keep.ONE
import io.github.vshti.bard.keep.TABLE
import io.github.vshti.bard.keep.TestDisk
import io.github.vshti.bard.keep.handoff
import io.github.vshti.bard.keep.narrated
import java.io.File
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** An ebook that was read on the page, and is listened to with Bard off the screen. */
class NarratedPlaybackTest {
    @get:Rule val folder = TemporaryFolder()

    private fun bard(work: suspend Bard.() -> Unit) = runTest {
        Bard(this, TestDisk(File(folder.root, "keep")), tables = FolderTables(File(folder.root, "narration"))).run {
            engine.lengths[A] = 400_000
            engine.lengths[C] = 300_000
            work()
        }
    }

    private fun page(file: String, ms: Long) =
        JSONObject().put("partFileId", file).put("partOffsetMs", ms).put("bookPositionMs", 0).put("n", 1)
    private suspend fun Bard.read(at: JSONObject?, whole: Boolean = false) {
        opens()
        playback.putNarration(TABLE.toString()).await()
        playback.putHandoff(handoff { narrated(whole = whole); put("goTo", at ?: JSONObject.NULL) }).await()
        leaves()
    }

    @Test fun playSpeaksFromThePage() = bard {
        read(page(ONE, 18_000))
        session.play()
        pass(5_100)
        assertEquals(listOf("load $A 60000"), engine.log)
        session.pause()
        now()
        assertEquals(A to 65_000L, kept)
        assertEquals(78_000L, keep.state!!.run { kept ?: known!!.record }.bookPositionMs)
    }

    @Test fun afterHoursItGoesBackToTheStartOfASentence() = bard {
        read(page(ONE, 18_000))
        session.play()
        pass(25_100)
        session.pause()
        now()
        assertEquals(A to 85_000L, kept)
        pass(3_600_000)
        engine.log.clear()
        session.play()
        pass(100)
        assertEquals(A to 60_000L, engine.spot!!.run { listOf(A, C)[partIndex] to offsetMs / 1_000 * 1_000 })
        assertEquals(A to 85_000L, kept)
    }

    @Test fun aSkipLandsOnASentence() = bard {
        read(page(ONE, 18_000))
        session.play()
        pass(25_100) // 85 s, in a sentence that began at 60 s
        engine.log.clear()
        session.back()
        now()
        assertEquals(listOf("seek $A 60000"), engine.log)
        pass(85_000) // 145 s, and the next one begins at 155 s
        engine.log.clear()
        session.forward()
        now()
        assertEquals(listOf("seek $A 155000"), engine.log)
    }

    @Test fun aTimerOfMinutesEndsWithTheSentence() = bard {
        opens()
        playback.putNarration(TABLE.toString()).await()
        val timer = JSONObject().put("kind", "minutes").put("endsAtMs", clock.nowMs() + 80_000)
        playback.putHandoff(handoff { narrated(); put("goTo", page(ONE, 18_000)); put("sleep", timer) }).await()
        leaves()
        session.play()
        pass(82_000) // it plays from 60 s, and would stop at 140 s, but the next sentence begins at 155 s
        assertEquals(PlayState.Playing, state)
        assertEquals(1f, engine.volume)
        pass(8_000)
        assertTrue(engine.volume < 1f)
        pass(10_000)
        assertEquals(PlayState.Paused, state)
        assertEquals(155L, kept!!.second!! / 1_000)
    }

    /** The reader has closed, so the player was sent to the first words after the page. */
    @Test fun whereThePlayerWasSentToForAPageIsNoPlaceOfAListener() = bard {
        opens()
        playback.putNarration(TABLE.toString()).await()
        playback.putHandoff(handoff { narrated() }).await()
        playback.load(listOf(A, C), 0, 0)
        playback.seek(0, 60_000)
        now()
        playback.putHandoff(handoff { narrated(); put("goTo", page(ONE, 18_000)) }).await()
        leaves()
        pass(60_000)
        assertNull(kept)
        session.play()
        pass(1_000)
        assertEquals(A to 60_000L, engine.spot!!.run { listOf(A, C)[partIndex] to offsetMs / 10_000 * 10_000 })
    }

    @Test fun nothingPlaysFromAPageAfterTheLastWords() = bard {
        read(page("E1!OPS/thanks.xhtml", 6_000))
        assertFalse(canStartPlaying(keep.state, signedOut = false))
        session.play()
        pass(5_000)
        assertEquals(emptyList<String>(), engine.log)
        assertNull(kept)
        assertFalse(playback.wantsSound)
    }

    @Test fun aSoundThatStillStandsElsewhereStaysToo() = bard {
        read(page(ONE, 18_000))
        session.play()
        pass(5_100)
        session.pause()
        now()
        opens()
        playback.putHandoff(handoff { narrated(); put("goTo", page("E1!OPS/thanks.xhtml", 6_000).put("n", 2)) }).await()
        leaves()
        engine.log.clear()
        session.play()
        session.back()
        pass(5_000)
        assertEquals(emptyList<String>(), engine.log)
        assertNull(kept)
    }

    @Test fun theEndOfTheNarrationFinishesOnlyABookThatEndsThere() {
        for (whole in listOf(false, true)) {
            folder.root.listFiles()!!.forEach { it.deleteRecursively() }
            bard {
                read(page("E1!OPS/two & three.xhtml", 540_000), whole)
                session.play()
                pass(200_000)
                assertEquals(PlayState.Ended, state)
                val finished = keep.state!!.run { kept?.finished ?: known!!.record.finished }
                assertEquals(whole, finished)
                assertEquals(C, kept!!.first)
            }
        }
    }

    @Test fun playAfterTheEndSaysOnlyTheLastWordsAgain() = bard {
        read(page("E1!OPS/two & three.xhtml", 540_000), false)
        session.play()
        pass(200_000)
        assertEquals(PlayState.Ended, state)
        val end = kept!!.second!!
        val text = keep.state!!.run { kept ?: known!!.record }.bookPositionMs
        session.play()
        pass(3_000)
        session.pause()
        now()
        val again = keep.state!!.run { kept ?: known!!.record }
        assertEquals(C, again.partFileId)
        assertTrue("from ${again.partOffsetMs} after $end", again.partOffsetMs!! > end - 200_000 && again.partOffsetMs!! > 6_000)
        assertEquals(text, again.bookPositionMs)
    }

    @Test fun withoutItsTableItDoesNotPlay() = bard {
        opens()
        playback.putHandoff(handoff { narrated() }).await()
        leaves()
        assertFalse(canStartPlaying(keep.state, signedOut = false))
        session.play()
        pass(5_000)
        assertEquals(emptyList<String>(), engine.log)
        assertTrue(keep.state!!.handoff != null)
    }
}
