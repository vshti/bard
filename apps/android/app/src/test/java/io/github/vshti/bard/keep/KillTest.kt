package io.github.vshti.bard.keep

import java.io.File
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
    override fun open(): Disk = FolderDisk(dir) { step ->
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
                val world = World(FatedFolder(folder.newFolder(), fate), drive, TestClock { currentTime }, fate)
                val about = "$name, ended at step $step, then $then"
                val killed = try {
                    world.start(name)
                    fate.left = step
                    world.survives(operation).also {
                        fate.left = -1
                        world.goOn()
                        world.comeBack()
                        assertEquals(world.last, world.screens.record!!.number)
                        val written = drive.writes.map { it.text }.map { org.json.JSONObject(it).getLong("partOffsetMs") }
                        assertEquals("written twice", written.distinct(), written)
                        world.flushHere()
                        assertEquals(world.last, drive.record!!.number)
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
        if ("move" in name) otherDevice()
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
                row("take back", 4) { comeBack(rounds = 1) },
                row("take back and accept", 4 + 4) { comeBack() },
                row("hand-off", 4) { handOver() },
                row("follow a choice, save", 4 + 4) { hear() },
                row("move", 4) { look() },
            )
        }
    }
}
