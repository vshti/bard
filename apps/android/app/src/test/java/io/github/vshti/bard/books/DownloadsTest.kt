package io.github.vshti.bard.books

import io.github.vshti.bard.drive.FakeDrive
import io.github.vshti.bard.drive.Reply
import io.github.vshti.bard.keep.Clock
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.Collections
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DownloadsTest {
    @get:Rule val folder = TemporaryFolder()
    private val drive = BookDrive()
    private val root by lazy { File(folder.root, "books") }
    private val shelf by lazy { Shelf(root) }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var free = 1_000 * MB
    private var clockMs = 0L

    private val runner = object : Downloads.Runner {
        val starts = mutableListOf<Pair<Boolean, Long>>()
        var stops = 0
        var network: Waits? = null
        override fun start(wifiOnly: Boolean, bytes: Long) { starts += wifiOnly to bytes }
        override fun stop() { stops++ }
        var changed: () -> Unit = {}
        override fun waitsFor(wifiOnly: Boolean) = network
        override fun watch(changed: () -> Unit) { this.changed = changed }
        override fun connect(url: URL, wifiOnly: Boolean) =
            if (network == null) url.openConnection() as HttpURLConnection else throw IOException("no network for it")
    }
    private val told = Collections.synchronizedList(mutableListOf<Pair<String, Loading>>())

    private fun make() = Downloads(
        Shelf(root), File(folder.root, "downloads.json"), drive::open, { free },
        object : Clock {
            override fun nowMs() = clockMs
            override fun elapsedMs() = clockMs
        },
        scope, runner, againMs = 10,
    ).also { it.add { id, state -> told += id to state } }

    private val downloads by lazy { make() }

    private lateinit var one: Wanted
    private lateinit var two: Wanted

    @Before fun start() {
        one = Wanted("b1", "One", listOf(drive.put("f1", 1000), drive.put("f2", 500)))
        two = Wanted("b2", "Two", listOf(drive.put("g1", 800)))
        drive.serve()
    }

    @After fun end() {
        scope.cancel()
        FakeDrive.dropConnections = false
    }

    private fun Loading?.going() = this as Loading.Going
    private suspend fun until(what: () -> Boolean) = withTimeout(5_000) { while (!what()) delay(5) }

    /** The first request hangs; the rest of Drive answers. */
    private fun hang(id: String = "f1") =
        drive.serve { if (drive.idOf(it) == id) Reply(206, ByteArray(0), afterMs = 4_000) else drive.whole(it) }

    @Test fun loadsTheBooksInTheirOrder() = runBlocking {
        downloads.add(one)
        downloads.add(two)
        assertEquals(Loading.Going(0, 1500, null), downloads.states()["b1"])
        assertEquals(Loading.Going(0, 800, Waits.Turn), downloads.states()["b2"])
        assertFalse(downloads.run())
        assertEquals(listOf("f1", "f2", "g1"), drive.asked().map { it.first })
        assertTrue(shelf.isWhole("b1") && shelf.isWhole("b2"))
        assertEquals(emptyMap<String, Loading>(), downloads.states())
        assertEquals(listOf("b1", "b2"), told.filter { it.second == Loading.Whole }.map { it.first })
        assertNull(downloads.current)
    }

    @Test fun startsTheRunnerWithWhatIsLeft() = runBlocking {
        downloads.add(one)
        assertEquals(listOf(true to 1500L), runner.starts)
    }

    @Test fun tellsHowFarItIs() = runBlocking {
        drive.serve { drive.whole(it).also { clockMs += 1_000 } }
        downloads.add(one)
        downloads.run()
        val going = told.filter { it.first == "b1" }.mapNotNull { it.second as? Loading.Going }
        assertTrue(going.any { it.done == 1000L && it.waits == null })
        assertTrue(going.all { it.total == 1500L })
        assertEquals(going.map { it.done }.sorted(), going.map { it.done })
    }

    @Test fun tellsAtMostTwiceASecond() = runBlocking {
        val big = Wanted("b3", "Big", listOf(drive.put("big", 3 * MB.toInt())))
        downloads.add(big)
        told.clear()
        downloads.run()
        assertTrue("${told.size}", told.size <= 4)
    }

    @Test fun showsWhichBookIsLoading() = runBlocking {
        hang()
        downloads.add(two)
        downloads.add(one)
        downloads.cancel("b2")
        // The first in line, as a notification is due before anything loads.
        assertEquals(one to Loading.Going(0, 1500, null), downloads.current)
        val run = launch(Dispatchers.Default) { downloads.run() }
        until { drive.asked().isNotEmpty() }
        assertEquals(one, downloads.current!!.first)
        assertEquals(1500L, downloads.current!!.second.total)
        run.cancelAndJoin()
        assertEquals(one, downloads.current!!.first)
        downloads.cancel("b1")
        assertNull(downloads.current)
    }

    @Test fun aNewProcessGoesOnWhereThisOneEnded() = runBlocking {
        downloads.add(one)
        downloads.add(two)
        shelf.loading("b1", "f1").writeBytes(drive.files["f1"]!!.copyOf(400))
        val again = make()
        assertEquals(400L, again.states()["b1"].going().done)
        runner.starts.clear()
        again.resume()
        assertEquals(listOf(true to 1900L), runner.starts)
        assertFalse(again.run())
        assertEquals("f1" to "bytes=400-", drive.asked().first())
        assertTrue(shelf.isWhole("b1") && shelf.isWhole("b2"))
    }

    @Test fun resumeStartsNothingWithoutBooksOrWhileItRuns() = runBlocking {
        downloads.resume()
        assertEquals(0, runner.starts.size)
        hang()
        downloads.add(one)
        val run = launch(Dispatchers.Default) { downloads.run() }
        until { drive.asked().isNotEmpty() }
        downloads.resume()
        downloads.add(two)
        assertEquals(1, runner.starts.size)
        run.cancelAndJoin()
    }

    @Test fun cancelDropsTheBookThatLoadsAndTheNextOneStarts() = runBlocking {
        hang("f2")
        downloads.add(one)
        downloads.add(two)
        val run = async(Dispatchers.Default) { downloads.run() }
        until { drive.asked().any { it.first == "f2" } }
        downloads.cancel("b1")
        assertNull(downloads.states()["b1"])
        assertFalse(withTimeout(3_000) { run.await() })
        until { !File(root, "b1").exists() }
        assertTrue(shelf.isWhole("b2"))
        assertEquals("b1" to Loading.Gone, told.first { it.second !is Loading.Going })
    }

    @Test fun cancelOfTheOnlyBookStopsTheRunner() = runBlocking {
        downloads.add(one)
        downloads.cancel("b1")
        assertEquals(1, runner.stops)
        until { !File(root, "b1").exists() }
        assertEquals(emptyMap<String, Loading>(), make().states())
    }

    @Test fun aBookAddedAgainRightAfterCancelLoads() = runBlocking {
        hang()
        downloads.add(one)
        val run = async(Dispatchers.Default) { downloads.run() }
        until { drive.asked().isNotEmpty() }
        drive.serve()
        downloads.cancel("b1")
        downloads.add(one)
        if (withTimeout(3_000) { run.await() } || !shelf.isWhole("b1")) downloads.run()
        assertTrue(shelf.isWhole("b1"))
    }

    @Test fun removeTakesAWholeBookAndOneThatLoads() = runBlocking {
        downloads.add(two)
        downloads.run()
        told.clear()
        downloads.remove("b2")
        assertFalse(File(root, "b2").exists())
        assertEquals(listOf("b2" to Loading.Gone), told)

        hang()
        downloads.add(one)
        val run = async(Dispatchers.Default) { downloads.run() }
        until { drive.asked().isNotEmpty() }
        downloads.remove("b1")
        assertFalse(File(root, "b1").exists())
        assertFalse(withTimeout(3_000) { run.await() })
    }

    /** Its files go a moment later: until then it must not pass for a book that is here. */
    @Test fun aWholeBookThatIsRemovedIsGoneAtOnce() = runBlocking {
        downloads.add(two)
        downloads.run()
        assertEquals(listOf("b2"), downloads.whole())
        downloads.inOrder {
            downloads.cancel("b2")
            assertEquals(emptyList<String>(), downloads.whole())
        }
        until { !File(root, "b2").exists() }
    }

    @Test fun oneThatIsWantedAgainAtOnceStays() = runBlocking {
        downloads.add(two)
        downloads.run()
        downloads.inOrder {
            downloads.cancel("b2")
            downloads.add(two)
        }
        delay(200)
        assertTrue(shelf.isWhole("b2"))
        assertEquals(listOf("b2"), downloads.whole())
    }

    @Test fun aBookThatFailsDoesNotHoldUpTheNext() = runBlocking {
        drive.files -= "f2"
        downloads.add(one)
        downloads.add(two)
        assertFalse(downloads.run())
        assertEquals(Loading.Failed(Failure.Gone), downloads.states()["b1"])
        assertEquals("b1" to Loading.Failed(Failure.Gone), told.last { it.first == "b1" })
        assertTrue(shelf.isWhole("b2"))
        // Retry goes on from there.
        drive.put("f2", 500)
        downloads.add(one)
        assertFalse(downloads.run())
        assertTrue(shelf.isWhole("b1"))
        assertEquals(1, drive.asked().count { it.first == "f1" })
    }

    @Test fun whatDriveKeepsRefusingIsAFailure() = runBlocking {
        drive.serve { if (drive.idOf(it) == "f1") Reply(403, "") else drive.whole(it) }
        downloads.add(one)
        downloads.add(two)
        assertFalse(downloads.run())
        assertEquals(Loading.Failed(Failure.Other), downloads.states()["b1"])
        assertTrue(shelf.isWhole("b2"))
    }

    @Test fun aBookThatDoesNotFitIsNotBegun() = runBlocking {
        free = 200 * MB + 1400
        downloads.add(one)
        downloads.add(two)
        downloads.run()
        assertEquals(Loading.Failed(Failure.Full), downloads.states()["b1"])
        assertEquals(listOf("g1"), drive.asked().map { it.first })
    }

    @Test fun offlineItIsToBeTriedAgain() = runBlocking {
        FakeDrive.dropConnections = true
        downloads.add(one)
        downloads.add(two)
        assertTrue(downloads.run())
        assertEquals(Waits.Connection, downloads.states()["b1"].going().waits)
        assertEquals(Waits.Turn, downloads.states()["b2"].going().waits)
        assertEquals(Waits.Connection, told.last { it.first == "b1" }.second.going().waits)
        FakeDrive.dropConnections = false
        assertFalse(downloads.run())
        assertTrue(shelf.isWhole("b1") && shelf.isWhole("b2"))
    }

    @Test fun aLineThatBreaksOftenButBringsSomethingGoesOn() = runBlocking {
        val long = Wanted("b3", "Long", listOf(drive.put("l", 1000)))
        // The second answer of each two brings nothing, which ends the first one's reading.
        var n = 0
        drive.serve { if (n++ % 2 == 0) drive.whole(it).let { r -> if (r.body.size > 100) r.cutAfter(100) else r } else Reply(503, "") }
        downloads.add(long)
        assertFalse(downloads.run())
        assertTrue(shelf.isWhole("b3"))
    }

    /** Android ends it only a while after that. */
    @Test fun nothingMoreIsAskedForOnceWifiIsGone() = runBlocking {
        drive.serve { drive.whole(it).cutAfter(300).also { runner.network = Waits.Wifi } }
        downloads.add(one)
        assertTrue(downloads.run())
        assertEquals(1, drive.asked().size)
        assertEquals(300L, shelf.bytesOf("b1"))
        assertEquals(Waits.Wifi, downloads.states()["b1"].going().waits)
        runner.network = null
        drive.serve()
        assertFalse(downloads.run())
        assertEquals("f1" to "bytes=300-", drive.asked().first())
        assertTrue(shelf.isWhole("b1"))
    }

    /** With Bard closed nobody saw it fail. */
    @Test fun aFailureIsStillThereInTheNextProcess() = runBlocking {
        drive.signedIn = false
        downloads.add(one) // first: what no book wants is cleared away at the start
        shelf.put("b1", one.parts)
        shelf.loading("b1", "f1").writeBytes(drive.files["f1"]!!.copyOf(400))
        downloads.add(two)
        downloads.run()
        val again = make()
        delay(200) // what it clears away at the start
        assertEquals(setOf<Loading?>(Loading.Failed(Failure.SignIn)), again.states().values.toSet())
        assertEquals(400L, shelf.bytesOf("b1"))
        drive.signedIn = true
        again.signedIn()
        assertFalse(again.run())
        assertTrue(shelf.isWhole("b1") && shelf.isWhole("b2"))
        assertEquals(emptyMap<String, Loading>(), make().states())
    }

    @Test fun aFailedBookThatIsCancelledOrForgottenIsNotKept() = runBlocking {
        drive.files.clear()
        downloads.add(one)
        downloads.add(two)
        downloads.run()
        downloads.remove("b1")
        assertEquals(setOf("b2"), make().states().keys)
        downloads.forgetQueue()
        assertEquals(emptyMap<String, Loading>(), make().states())
        assertFalse("Two" in File(folder.root, "downloads.json").readText())
    }

    @Test fun saysWhatItWaitsFor() = runBlocking {
        runner.network = Waits.Wifi
        downloads.add(one)
        assertEquals(Waits.Wifi, downloads.states()["b1"].going().waits)
        assertEquals(Waits.Wifi, told.last().second.going().waits)
        runner.network = null
        hang()
        val run = launch(Dispatchers.Default) { downloads.run() }
        until { drive.asked().isNotEmpty() }
        assertNull(downloads.states()["b1"].going().waits)
        // Android ends it, as Wi-Fi went away.
        runner.network = Waits.Wifi
        run.cancelAndJoin()
        assertEquals(Waits.Wifi, told.last().second.going().waits)
    }

    /** Android ends it, and only then another network takes the place of Wi-Fi. */
    @Test fun saysSoWhenTheNetworkIsGoneOnlyAfterItEnded() = runBlocking {
        hang()
        downloads.add(one)
        val run = launch(Dispatchers.Default) { downloads.run() }
        until { drive.asked().isNotEmpty() }
        run.cancelAndJoin()
        assertNull(told.last().second.going().waits)
        runner.network = Waits.Wifi
        runner.changed()
        until { told.last().second.going().waits == Waits.Wifi }
        runner.network = null
        runner.changed()
        until { told.last().second.going().waits == null }
    }

    @Test fun anotherNetworkIsNoNewsWithoutABookThatWaits() = runBlocking {
        downloads
        runner.changed()
        delay(50)
        assertEquals(emptyList<Pair<String, Loading>>(), told.toList())
        hang()
        downloads.add(one)
        val run = launch(Dispatchers.Default) { downloads.run() }
        until { drive.asked().isNotEmpty() }
        val before = told.size
        runner.changed()
        delay(50)
        assertEquals(before, told.size)
        run.cancelAndJoin()
    }

    @Test fun oneThatNobodyAskedForWaitsForWifiAndForTheOthers() = runBlocking {
        downloads.wifiOnly = false
        downloads.add(two.copy(byItself = true))
        assertEquals(listOf(true), runner.starts.map { it.first })
        // One that was asked for goes first, over any network.
        downloads.add(one)
        assertEquals(false, runner.starts.last().first)
        assertEquals("b1", downloads.current!!.first.bookId)
        assertEquals(Waits.Turn, downloads.states()["b2"].going().waits)
        // After it the network is another matter: the next start is for Wi-Fi.
        assertTrue(downloads.run())
        assertTrue(shelf.isWhole("b1"))
        assertFalse(shelf.isWhole("b2"))
        assertEquals(true, runner.starts.last().first)
        assertFalse(downloads.run())
        assertTrue(shelf.isWhole("b2"))
    }

    @Test fun oneAskedForWhileTheOtherLoadsNeedsNoWifi() = runBlocking {
        downloads.wifiOnly = false
        hang("g1")
        downloads.add(two.copy(byItself = true))
        val run = launch(Dispatchers.Default) { downloads.run() }
        until { drive.asked().isNotEmpty() }
        downloads.add(one)
        assertEquals(Waits.Turn, downloads.states()["b1"].going().waits)
        run.cancelAndJoin() // Wi-Fi is gone
        assertEquals(false, runner.starts.last().first)
        assertEquals("b1", downloads.current!!.first.bookId)
    }

    @Test fun askedForAfterAllItStaysAskedFor() = runBlocking {
        downloads.wifiOnly = false
        downloads.add(two.copy(byItself = true))
        downloads.add(two)
        assertEquals(false, runner.starts.last().first)
        downloads.add(two.copy(byItself = true))
        assertEquals(false, runner.starts.last().first)
        // Kept over a restart, as is the other way.
        downloads.add(one.copy(byItself = true))
        val again = make()
        again.resume()
        assertEquals(false, runner.starts.last().first)
        again.cancel("b2")
        until { !shelf.has("b2", two.parts[0]) }
        again.resume()
        assertEquals(true, runner.starts.last().first)
    }

    @Test fun wifiOnlyIsKeptAndStartsAnew() = runBlocking {
        assertTrue(downloads.wifiOnly)
        downloads.wifiOnly = false
        assertEquals(0, runner.starts.size)
        downloads.add(one)
        assertFalse(make().wifiOnly)
        downloads.wifiOnly = true
        downloads.wifiOnly = true
        assertEquals(listOf(false, true), runner.starts.map { it.first })
    }

    @Test fun aChangeWhileItLoadsEndsThatLoading() = runBlocking {
        hang()
        downloads.wifiOnly = false
        downloads.add(one)
        val run = async(Dispatchers.Default) { downloads.run() }
        until { drive.asked().isNotEmpty() }
        downloads.wifiOnly = true
        assertTrue(withTimeout(2_000) { run.await() })
        assertEquals(2, runner.starts.size)
    }

    @Test fun signingOutKeepsWholeBooksOnly() = runBlocking {
        downloads.add(two)
        downloads.run()
        hang("f2")
        downloads.add(one)
        val run = async(Dispatchers.Default) { downloads.run() }
        until { drive.asked().any { it.first == "f2" } }
        downloads.forgetQueue()
        withTimeout(3_000) { run.await() }
        until { !File(root, "b1").exists() }
        assertTrue(shelf.isWhole("b2"))
        assertEquals(emptyMap<String, Loading>(), downloads.states())
        assertFalse("One" in File(folder.root, "downloads.json").readText())
    }

    @Test fun afterSigningInAgainItGoesOn() = runBlocking {
        drive.signedIn = false
        downloads.add(one)
        downloads.run()
        assertEquals(Loading.Failed(Failure.SignIn), downloads.states()["b1"])
        downloads.resume()
        assertEquals(1, runner.starts.size)
        drive.signedIn = true
        downloads.signedIn()
        assertEquals(2, runner.starts.size)
        assertFalse(downloads.run())
        assertTrue(shelf.isWhole("b1"))
    }

    @Test fun aWholeBookStartsNothing() = runBlocking {
        downloads.add(two)
        downloads.run()
        told.clear()
        downloads.add(two)
        assertEquals(listOf("b2" to Loading.Whole), told)
        assertEquals(1, runner.starts.size)
    }

    @Test fun aBookWithANewFileLoadsOnlyThat() = runBlocking {
        downloads.add(two)
        downloads.run()
        drive.serve()
        downloads.add(two.copy(parts = two.parts + drive.put("g2", 300)))
        downloads.run()
        assertEquals(listOf("g2"), drive.asked().map { it.first })
    }

    @Test fun whatACancelLeftBehindGoesAtTheNextStart() = runBlocking {
        shelf.put("b1", one.parts)
        shelf.loading("b1", "f1").writeBytes(ByteArray(400))
        shelf.put("b2", two.parts)
        shelf.loading("b2", "g1").writeBytes(drive.files["g1"]!!)
        shelf.finish("b2", two.parts[0])
        make()
        until { !File(root, "b1").exists() }
        assertTrue(Shelf(root).isWhole("b2"))
    }

    @Test fun anUnreadableQueueIsAnEmptyOne() = runBlocking {
        for (text in listOf("", "[]", """{"v":1,"queue":[{}]}""")) {
            File(folder.root, "downloads.json").writeText(text)
            assertEquals(emptyMap<String, Loading>(), make().states())
        }
        make().add(one)
        assertEquals(1, make().states().size)
    }
}
