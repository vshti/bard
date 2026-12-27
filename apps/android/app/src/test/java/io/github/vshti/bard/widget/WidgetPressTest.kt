@file:OptIn(ExperimentalCoroutinesApi::class)

package io.github.vshti.bard.widget

import io.github.vshti.bard.keep.LOOK_MS
import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.keep.MemoryDrive
import io.github.vshti.bard.keep.TestDisk
import io.github.vshti.bard.play.Bard
import io.github.vshti.bard.play.Playback
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val SECOND = 1_000L

/** Where Back leads from the place of [Bard.ready]. */
private const val BACK_AT = 10 * MIN - 10 * SECOND

/** A press on the widget, with Bard closed. */
class WidgetPressTest {
    @get:Rule val folder = TemporaryFolder()

    private fun disk() = TestDisk(folder.root)
    private fun bard(work: suspend Bard.() -> Unit) = runTest { Bard(this, disk()).work() }

    /** When it was drawn, in ms after the press, and how long Android waited. */
    private class Pressed(val drawnMs: Long?, val tookMs: Long)

    private suspend fun Bard.press(signedOut: Boolean = false, act: (Playback.Session) -> Unit): Pressed {
        val began = test.currentTime
        var drawnMs: Long? = null
        pressed(keep, playback, { signedOut }, act) { drawnMs = test.currentTime - began }
        return Pressed(drawnMs, test.currentTime - began)
    }

    /** Drive takes the request and never says a word, until that is completed. */
    private fun Bard.stalls() = CompletableDeferred<Unit>().also { answer -> drive.before = { answer.await() } }

    @Test fun aStepBackIsOnDiskAndInDrive() = runTest {
        val drive = MemoryDrive()
        Bard(this, disk(), drive).ready()
        Bard(this, disk(), drive).run {
            val done = press { it.back() }
            assertNotNull(done.drawnMs)
            assertKept("f1", BACK_AT)
            assertNull(keep.state!!.kept) // the other devices have it too
            assertFalse(playback.wantsSound)
            assertEquals(0, services)
        }
        Bard(this, disk(), drive).run {
            keep.read().await()
            assertKept("f1", BACK_AT)
        }
    }

    @Test fun whenDriveNeverAnswersTheNextPressNeedNotWaitForIt() = runTest {
        val drive = MemoryDrive()
        Bard(this, disk(), drive).ready()
        Bard(this, disk(), drive).run {
            stalls()
            val done = press { it.back() }
            assertEquals(LOOK_MS, done.drawnMs)
            assertTrue("took ${done.tookMs}", done.tookMs <= LOOK_MS + 1_500)
            assertTrue("nothing would send it if the process ended now", retry.isSet)
        }
        // It did.
        Bard(this, disk(), drive).run {
            keep.read().await()
            assertKept("f1", BACK_AT)
            assertNotNull(keep.state!!.kept)
        }
    }

    /** Only the wait for it ends. */
    @Test fun aSlowSendGoesOn() = bard {
        ready()
        val answer = stalls()
        press { it.back() }
        assertNotNull(keep.state!!.kept)
        answer.complete(Unit)
        now()
        assertNull(keep.state!!.kept)
        assertFalse(retry.isSet)
    }

    @Test fun eachOfSeveralPressesOnAStalledConnectionIsDrawnAndKept() = bard {
        ready()
        stalls()
        for (looksMs in listOf(LOOK_MS, 0L, 0L)) {
            val done = press { it.back() }
            assertEquals(looksMs, done.drawnMs)
            assertTrue("took ${done.tookMs}", done.tookMs <= looksMs + 1_500)
        }
        assertKept("f1", 10 * MIN - 30 * SECOND)
        assertTrue(retry.isSet)
    }

    /** The widget may still show Pause from before Android ended Bard. */
    @Test fun pauseWithNothingPlayingIsDrawnOnAStalledConnectionToo() = runTest {
        val drive = MemoryDrive()
        Bard(this, disk(), drive).run {
            ready()
            drive.before = { throw IOException("no connection") }
            press { it.back() }
        }
        Bard(this, disk(), drive).run {
            stalls()
            val done = press { it.pause() }
            assertEquals(0L, done.drawnMs)
            assertTrue("took ${done.tookMs}", done.tookMs <= 1_500)
            assertFalse(playback.wantsSound)
            assertKept("f1", BACK_AT)
        }
    }

    /** Without a connection Android sends it later. */
    @Test fun whatCantBeSentIsTriedAgain() = bard {
        ready()
        drive.before = { throw IOException("no connection") }
        press { it.back() }
        assertKept("f1", BACK_AT)
        assertTrue(retry.isSet)
    }

    @Test fun withoutABookThereIsNothingToWaitFor() = bard {
        val done = press { it.back() }
        assertEquals(0L to 0L, done.drawnMs to done.tookMs)
        assertNull(playback.lastBook)
    }

    @Test fun signedOutItOnlyDraws() = bard {
        ready()
        val before = kept
        var acted = false
        val done = press(signedOut = true) { acted = true }
        assertFalse(acted)
        assertEquals(0L to 0L, done.drawnMs to done.tookMs)
        assertEquals(before, kept)
    }
}
