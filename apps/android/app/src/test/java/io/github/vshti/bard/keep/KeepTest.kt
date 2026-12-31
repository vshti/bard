package io.github.vshti.bard.keep

import io.github.vshti.bard.drive.AppFiles
import io.github.vshti.bard.drive.SignOutMark
import io.github.vshti.bard.drive.Tokens
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A disk whose reads and writes wait while it is [slow]. */
private class SlowDisk(private var text: String? = null) : Disk {
    @Volatile var slow: CountDownLatch? = null
    val written = CopyOnWriteArrayList<String>()
    /** Not for ever: a caller that waits here itself could never let it go on. */
    private fun waits() = slow?.let { check(it.await(10, TimeUnit.SECONDS)) { "the caller waits for the disk" } }

    override fun read(): String? {
        waits()
        return text
    }
    override fun setAside() = Unit
    override fun dropAside() = Unit
    override fun write(text: String) {
        waits()
        this.text = text
        written += text
    }
}

/** On real threads, called from this one as if it were the main thread. */
class KeepTest {
    private val clock = TestClock()
    private val drive = MemoryDrive()
    private val disk = SlowDisk()

    private fun keep(): Keep {
        val signedIn = object : SignOutMark { override var signedOut = false; override var adds = false }
        return Keep(disk, AppFiles(Tokens(TestGoogle(drive), signedIn, clock::elapsedMs), drive), clock, FakeRetry())
    }

    private suspend fun Keep.takesOver() {
        shown().await()
        assertNull(returned(takeBack { null }.await().id) { null }.await())
        assertTrue(putHandoff(handoff(record(), drive.put(record()))).await())
        left(clock.elapsedMs()).await()
        leaveDone().await()
    }

    private fun test(work: suspend () -> Unit) = runBlocking { withTimeout(20_000) { work() } }

    @Test fun nothingWaitsForTheDiskAndAllLandsInOrder() = test {
        val keep = keep()
        keep.takesOver()
        disk.written.clear()
        val slow = CountDownLatch(1).also { disk.slow = it }
        val calls = (1L..20).map { keep.save(heard("f2", it, clock.nowMs() + it)) }
        val back = keep.run { shown(); takeBack { null } }
        keep.mayWebWrite()
        keep.screensMayCommand
        assertTrue(calls.none { it.isCompleted })
        slow.countDown()
        assertEquals(List(20) { Saving.OnDisk }, calls.awaitAll())
        assertEquals(20L, back.await().place!!.kept!!.partOffsetMs)
        // Its own write, of the id, is the last.
        assertEquals((1L..20) + 20L, disk.written.map { Stored.of(it).kept!!.partOffsetMs })
    }

    @Test fun startsWithoutWaitingForTheDisk() = test {
        val slow = CountDownLatch(1).also { disk.slow = it }
        val keep = keep()
        assertNull(keep.state)
        assertFalse(keep.mayWebWrite())
        slow.countDown()
        assertTrue(keep.read().await())
        assertEquals(Stored(), keep.state)
    }

    /** What is called during a request does not wait for its answer. */
    @Test fun aSaveGoesFirstWhileDriveIsAsked() = test {
        val keep = keep()
        keep.takesOver()
        keep.save(heard("f2", 1, clock.nowMs())).await()
        var during: Saving? = null
        drive.before = { if (it.isWrite) during = keep.save(heard("f2", 2, clock.nowMs())).await() }
        assertEquals(Sent.Written, keep.sendNow().await())
        assertEquals(Saving.OnDisk, during)
        assertEquals(2L, keep.state!!.kept!!.partOffsetMs)
    }

    @Test fun whatFailsIsInItsResultAndEndsNothing() = test {
        val keep = keep()
        assertTrue(runCatching { keep.takeBack { null }.await() }.exceptionOrNull() is NotOnScreen)
        keep.takesOver()
        assertEquals(Saving.OnDisk, keep.save(heard("f2", 1, clock.nowMs())).await())
    }
}
