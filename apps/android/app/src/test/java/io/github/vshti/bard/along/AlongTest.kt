package io.github.vshti.bard.along

import io.github.vshti.bard.keep.FolderTables
import io.github.vshti.bard.keep.TestDisk
import io.github.vshti.bard.play.Bard
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** What the phone says of its player, and what it lets the other device do. */
class TellerTest {
    @get:Rule val folder = TemporaryFolder()
    private val said = mutableListOf<JSONObject>()
    private val ear: (String) -> Unit = { said += JSONObject(it) }

    private fun bard(work: suspend Bard.(Teller) -> Unit) = runTest {
        Bard(this, TestDisk(File(folder.root, "keep")), tables = FolderTables(File(folder.root, "narration"))).run {
            work(Teller(playback, clock, scope) { keep.state?.handoff?.device?.id })
        }
    }

    @Test fun itSaysWhereTheVoiceIsOnceASecond() = bard { teller ->
        plays(5_000)
        teller.add(ear)
        assertEquals(1, said.size)
        assertEquals(listOf("b1", "f1", true, true), said[0].run { listOf(getString("book"), getString("file"), getBoolean("plays"), getBoolean("sounds")) })
        pass(10_000)
        assertTrue("${said.size}", said.size in 9..12)
        assertTrue("${said.last()}", said.last().getLong("ms") - said[0].getLong("ms") in 9_000..10_500)
        assertTrue(said.last().getString("device").isNotEmpty())
        teller.remove(ear)
        pass(10_000)
        assertTrue("${said.size}", said.size in 9..12)
    }

    @Test fun aPauseAndASkipAreToldAtOnce() = bard { teller ->
        plays(20_000)
        teller.add(ear)
        pass(100)
        said.clear()
        val from = playback.shown!!.second.offsetMs
        session.back()
        now()
        assertTrue("$said", said.last().getLong("ms") < from - 1_000)
        said.clear()
        session.pause()
        now()
        assertFalse(said.last().getBoolean("plays"))
        said.clear()
        pass(10 * PULSE_MS + 100)
        assertEquals("it says that it is still there", 10, said.size)
    }

    @Test fun withoutABookItSaysOnlyThatItIsThere() = bard { teller ->
        teller.add(ear)
        assertEquals("""{"v":1}""", said.single().toString())
    }

    @Test fun theOtherDevicePausesAndGoesElsewhere() = bard { teller ->
        plays(5_000)
        teller.asked("""{"do":"seek","book":"b1","file":"f2","ms":60000}""")
        pass(1_000)
        assertAt("f2", 61_000)
        teller.asked("""{"do":"pause"}""")
        now()
        assertFalse(playback.wantsSound)
        assertKept("f2", 61_000)
        teller.asked("""{"do":"play","book":"b1"}""")
        pass(3_000)
        assertTrue(playback.hasSound)
    }

    @Test fun ofAnotherBookOrWithoutSenseItDoesNothing() = bard { teller ->
        plays(5_000)
        val at = playback.shown
        listOf(
            """{"do":"seek","book":"b2","file":"f2","ms":60000}""", """{"do":"seek","book":"b1","file":"f9","ms":60000}""",
            """{"do":"seek","book":"b1","file":"f2","ms":-5}""", """{"do":"seek","book":"b1","file":"f2"}""", """{"do":"erase"}""", "nonsense", "[]", "",
        ).forEach(teller::asked)
        now()
        assertEquals(at, playback.shown)
        assertTrue(playback.hasSound)
        session.pause()
        now()
        teller.asked("""{"do":"play","book":"b2"}""")
        now()
        assertFalse(playback.wantsSound)
    }
}

/** The two sides over a real way between them: a socket of this computer. */
class WireTest {
    @get:Rule val folder = TemporaryFolder()

    private class NetWire(private val socket: Socket) : Wire {
        override val input: InputStream get() = socket.getInputStream()
        override val output: OutputStream get() = socket.getOutputStream()
        override fun close() = socket.close()
    }

    private val server = ServerSocket(0, 5, InetAddress.getLoopbackAddress())
    private suspend fun reach(): Wire = NetWire(Socket(server.inetAddress, server.localPort))
    private val heard = CopyOnWriteArrayList<String>()

    private fun both(silentMs: Long = 2_000, work: suspend CoroutineScope.(Caller) -> Unit) = runBlocking {
        val scope = CoroutineScope(coroutineContext + kotlinx.coroutines.Job())
        try {
            withTimeout(20_000) { work(Caller(scope, silentMs, longArrayOf(20)) { heard += it?.toString() ?: "gone" }) }
        } finally {
            scope.cancel()
            server.close()
        }
    }
    private suspend fun until(what: String, ask: () -> Boolean) {
        val end = System.nanoTime() + 5_000_000_000
        while (!ask()) {
            if (System.nanoTime() > end) throw AssertionError("$what: $heard")
            delay(5)
        }
    }
    private fun Socket.say(line: String) = getOutputStream().run { write("$line\n".toByteArray()); flush() }

    @Test fun linesGoBothWaysAndALossIsToldAndMended() = both { caller ->
        assertFalse(caller.ask(JSONObject()))
        caller.start(::reach)
        val first = waiting(server::close) { server.accept() }
        first.say("""{"v":1,"n":"é"}""")
        until("the line") { heard.size == 1 }
        assertEquals("""{"v":1,"n":"é"}""", heard[0])
        assertTrue(caller.ask(JSONObject().put("do", "pause")))
        assertEquals("""{"do":"pause"}""", waiting(first::close) { first.getInputStream().bufferedReader().readLine() })
        first.close()
        val second = waiting(server::close) { server.accept() }
        second.say("""{"v":2}""")
        until("the next line") { heard.size == 3 }
        assertEquals("gone", heard[1])
        caller.stop()
        assertEquals(-1, waiting(second::close) { second.getInputStream().read() })
        assertFalse(caller.ask(JSONObject()))
    }

    @Test fun onePhoneThatFellSilentIsGone() = both(silentMs = 150) { caller ->
        caller.start(::reach)
        waiting(server::close) { server.accept() }.say("""{"v":1}""")
        until("the silence") { heard.lastOrNull() == "gone" }
    }

    @Test fun nonsenseIsNoPhone() = both { caller ->
        caller.start(::reach)
        val first = waiting(server::close) { server.accept() }
        first.say("hello")
        first.say("x".repeat(5_000))
        waiting(server::close) { server.accept() } // it was given up, and called again
        assertEquals(emptyList<String>(), heard.toList())
    }

    /** The whole way: a player on one side, and what the other one hears. */
    @Test fun theHostTakesCallsUntilItIsClosed() = runTest {
        Bard(this, TestDisk(File(folder.root, "keep"))).run {
            val teller = Teller(playback, clock, scope) { "phone" }
            both { caller ->
                val host = Host(teller, this) {
                    object : Door {
                        override fun next(): Wire = NetWire(server.accept())
                        override fun close() = server.close()
                    }
                }
                host.open(true)
                caller.start(::reach)
                until("what the player does") { heard.isNotEmpty() }
                assertEquals("""{"v":1}""", heard[0])
                host.open(false)
                until("the end") { heard.lastOrNull() == "gone" }
                caller.stop()
            }
        }
    }

    @Test fun nobodyThereIsNoError() = both { caller ->
        var calls = 0
        caller.start { calls++; throw IOException("not near") }
        until("some calls") { calls > 3 }
        assertEquals(emptyList<String>(), heard.toList())
    }
}
