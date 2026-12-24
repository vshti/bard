package io.github.vshti.bard.keep

import java.io.File
import java.io.IOException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.Rule
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/** A folder where every step of a write is a step of [fate]; a file is half written when the process ends in between. */
class FatedFolder(private val dir: File, private val fate: Fate) : Phones {
    override var onWritten: () -> Unit = {}
    override var failed = false
        private set
    override var full = false
    override fun open(): Disk = FolderDisk(dir) { step ->
        if (step == "write") {
            failed = full
            if (full) throw IOException("full")
        }
        if (step == "folder") onWritten()
        try {
            fate.step()
        } catch (e: Killed) {
            if (step == "sync") File(dir, "place.new").let { it.writeText(it.readText().take(60)) }
            throw e
        }
    }
}

/** The process ends at every single step of an operation, on real files; then Bard goes on in each way. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(Parameterized::class)
class KillTest(private val name: String, private val operation: suspend World.() -> Unit, private val steps: Int) {
    @get:Rule val folder = TemporaryFolder()

    private val goingOn = listOf<Pair<String, suspend World.() -> Unit>>(
        "opened" to {},
        "sent, opened" to { send() },
        "followed, sent, opened" to { follow(); send() },
        "heard, sent, opened" to { hear(); send() },
        "killed again, sent twice, opened" to { restart(); send(); send() },
    )

    @Test fun nothingIsLostOrAppliedTwice() = runTest {
        for ((then, goOn) in goingOn) {
            var step = 0
            do {
                step++
                val fate = Fate()
                val drive = MemoryDrive()
                val disk = FatedFolder(folder.newFolder(), fate)
                val world = World(disk, drive, TestClock { currentTime }, fate)
                val about = "$name, ended at step $step, then $then"
                val killed = try {
                    world.start(name)
                    disk.full = "full disk" in name
                    fate.left = step
                    world.survives(operation).also {
                        fate.left = -1
                        disk.full = false
                        world.goOn()
                        world.comeBack()
                        assertEquals(world.last, world.screens.record!!.number)
                        val written = drive.writes.map { it.text }.map { org.json.JSONObject(it).getLong("partOffsetMs") }
                        assertEquals("written twice", written.distinct(), written)
                        world.allArrives()
                    }
                } catch (e: Throwable) {
                    throw AssertionError("$about: ${e.message}", e)
                }
            } while (killed)
            assertEquals("steps of: $name", steps, step - 1)
        }
    }

    /** Away from the screen: one place in Drive, one heard since; or with the place on screen. */
    private suspend fun World.start(name: String) {
        if ("without a place" in name) {
            comeBack()
            handOver()
            leave(done = true)
            return movesAndHears()
        }
        hearHere()
        flushHere()
        comeBack()
        handOver()
        if ("hand-off" in name) return hearHere()
        if ("choice" in name) {
            chooseHere()
            handOver()
        }
        leave(done = true)
        if ("choice" in name) return
        hear()
        send()
        hear()
        clock.moreMs += MIN
        if ("second move" in name) return movesAndHears()
        if ("move" in name || "collision" in name) otherDevice()
    }

    /** Then the other device went on. */
    private suspend fun World.movesAndHears() {
        otherDevice()
        clock.moreMs += MIN
        look()
        hear()
        clock.moreMs += MIN
        otherDevice()
        clock.moreMs += MIN
    }

    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun all(): List<Array<Any>> {
            fun row(name: String, steps: Int, operation: suspend World.() -> Unit) = arrayOf(name, operation, steps)
            return listOf(
                row("save", 4) { hear() },
                // Two requests to read; what will be written is stored; the write; that it is written is stored.
                row("send", 2 * 2 + 4 + 2 + 4) { send() },
                // The version is another one, so it reads twice; the time it found is stored, then the stop.
                row("send into a collision", 2 * 4 + 4 + 4) { send() },
                // No step of the disk gets past the first; one request more reads what was written, and is told so.
                row("save, send, full disk", 2 * 2 + 2) { hear(); send() },
                row("take back", 4) { comeBack(rounds = 1) },
                row("take back and accept", 4 + 4) { comeBack() },
                row("hand-off", 4) { handOver() },
                row("follow a choice, save", 4 + 4) { hear() },
                row("follow a choice", 4) { follow() },
                row("skip before a choice is followed", 4) { hear(sought = true) },
                // The version is another one, so it reads twice.
                row("move", 2 * 4 + 4) { look() },
                row("move from what was heard after one without a place before it", 2 * 4 + 4) { look() },
                row("no second move from what was heard", 2 * 4 + 4) { look() },
                row("move, called off", 2 * 4 + 4 + 4) { look(Ends.OnceMoved) },
                row("collision that a look finds", 2 * 4 + 4) { otherDevice(elsewhere = true); look() },
            )
        }
    }
}
