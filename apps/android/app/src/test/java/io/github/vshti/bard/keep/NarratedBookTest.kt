package io.github.vshti.bard.keep

import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.findIn
import io.github.vshti.bard.place.isoOf
import java.io.File
import java.io.IOException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private val table = JSONObject(File(System.getProperty("bard.narrationPlace")!!).readText()).getJSONObject("packed")
private const val A = "E1!OPS/a b.mp3"
private const val C = "E1!OPS/c.mp3"
private const val ONE = "E1!OPS/one.xhtml"

/** An ebook on this phone: its places are in the sound here, and may be in the text elsewhere. */
@OptIn(ExperimentalCoroutinesApi::class)
class NarratedBookTest {
    @get:Rule val folder = TemporaryFolder()
    private val drive = MemoryDrive()
    private val disk by lazy { TestDisk(File(folder.root, "keep")) }
    private val dir by lazy { File(folder.root, "narration") }
    private var fails = false
    private fun tables() = FolderTables(dir) { if (fails) throw IOException("full") }
    private fun TestScope.phone() = Phone(disk, TestClock { currentTime }, drive, tables = tables())

    private fun JSONObject.narrated(key: String = "k1") {
        getJSONObject("book").put("narration", key).put("whole", false).put(
            "parts",
            org.json.JSONArray(
                """[{"fileId":"$A","durationMs":400000,"inside":{"fileId":"E1","at":100,"size":5000,"packed":null,"of":20000}},
                {"fileId":"$C","durationMs":300000,"inside":{"fileId":"E1","at":5100,"size":9000,"packed":4000,"of":20000}}]""",
            ),
        )
    }
    private fun rec(file: String, ms: Long, bookMs: Long, at: Long = NOON - 3 * HOUR, device: String = "phone") = ProgressRecord(
        "b1", file, ms, bookMs, 1.0, finished = false, updatedAt = isoOf(at), listenedAt = isoOf(at), deviceId = device, deviceName = device,
    )
    private fun of(record: ProgressRecord?, base: String? = null) = handoff(record, base) { narrated() }
    private fun Phone.hears(index: Int, ms: Long) =
        ownership.save(HeardPlace(listOf(A, C), index, ms, 1.0, clock.nowMs(), under = store.state.handoff.forgettingOf(listOf(A, C))))
    private fun changed(key: String) = JSONObject(table.toString()).put("key", key).toString()

    @Test fun whatIsHeardIsKeptWithItsTimeInTheText() = runTest {
        val phone = phone()
        phone.store.putNarration(table.toString())
        phone.handOver(of(rec(ONE, 18_000, 78_000)))
        // Play starts at the words of the page.
        val state = phone.store.state
        assertEquals(60_000, findIn(state.place!!, state.handoff!!.book.files).offsetMs)
        phone.clock.moreMs += MIN
        assertEquals(Saving.OnDisk, phone.hears(1, 130_000))
        phone.store.state.kept!!.run {
            assertEquals(listOf(C, 130_000L, 1_140_000L), listOf(partFileId, partOffsetMs, bookPositionMs))
        }
    }

    @Test fun theTableIsThereAfterARestart() = runTest {
        phone().run {
            store.putNarration(table.toString())
            handOver(of(null))
        }
        val book = phone().store.state.handoff!!.book
        assertTrue(book.isReady)
        assertFalse(book.files.whole)
        assertEquals(Slice("E1", 5100, 9000, 4000, 20000), book.slices[C])
    }

    @Test fun aBookWithoutItsTableIsNotReadyAndTheTableHeals() = runTest {
        phone().run {
            store.putNarration(table.toString())
            handOver(of(null))
        }
        dir.listFiles()!!.single().writeText("half")
        val phone = phone()
        assertFalse(phone.store.state.handoff!!.book.isReady)
        assertNotNull(phone.store.state.handoff)
        phone.store.putNarration(table.toString())
        assertTrue(phone.store.state.handoff!!.book.isReady)
    }

    @Test fun aTableOfOtherFilesIsNotUsed() = runTest {
        val phone = phone()
        phone.store.putNarration(JSONObject(table.toString()).put("files", org.json.JSONArray(listOf(C, A))).toString())
        phone.handOver(of(null))
        assertFalse(phone.store.state.handoff!!.book.isReady)
    }

    @Test fun onlyTheTableInUseAndTheLastOneStay() = runTest {
        val phone = phone()
        for (key in listOf("k1", "k2", "k3")) {
            phone.store.putNarration(changed(key))
            phone.toScreens()
            phone.ownership.putHandoff(handoff { narrated(key) })
        }
        assertEquals(1, dir.listFiles()!!.size)
        // One that came before its hand-off is not swept away by the hand-off of another book.
        phone.store.putNarration(changed("k4"))
        phone.ownership.putHandoff(handoff())
        assertEquals(1, dir.listFiles()!!.size)
        phone.ownership.putHandoff(handoff { narrated("k4") })
        assertTrue(phone.store.state.handoff!!.book.isReady)
    }

    @Test fun aFullDiskKeepsTheTableInMemory() = runTest {
        val phone = phone()
        fails = true
        assertFalse(phone.store.putNarration(table.toString()))
        phone.handOver(of(null))
        assertTrue(phone.store.state.handoff!!.book.isReady)
        assertEquals(0, dir.listFiles()!!.size)
    }

    @Test fun aTableThatIsRefusedChangesNothing() = runTest {
        val phone = phone()
        phone.store.putNarration(table.toString())
        phone.handOver(of(null))
        assertThrows(Unusable::class.java) { phone.store.putNarration("{}") }
        assertTrue(phone.store.state.handoff!!.book.isReady)
    }

    @Test fun signingOutLeavesNoTable() = runTest {
        val tables = tables()
        tables.put(table.toString())
        tables.drop()
        assertNull(tables.get("k1"))
        assertEquals(0, dir.listFiles()!!.size)
    }

    // ---- newer places from elsewhere

    private suspend fun TestScope.away(): Phone {
        val mine = rec(A, 60_000, 78_000)
        val version = drive.put(mine)
        return phone().also {
            it.store.putNarration(table.toString())
            it.handOver(of(mine, version))
        }
    }

    @Test fun playGoesToTheWordsOfAPageReadElsewhere() = runTest {
        val phone = away()
        drive.put(rec("E1!OPS/two & three.xhtml", 54_000, 654_000, NOON - HOUR, "ipad"))
        assertTrue(phone.look.lookFirst() is Look.Move)
        val state = phone.store.state
        assertEquals(300_000, findIn(state.place!!, state.handoff!!.book.files).offsetMs)
    }

    @Test fun thePageOfTheSameSentenceIsNoMove() = runTest {
        val phone = away()
        drive.put(rec(ONE, 18_000, 78_000, NOON - HOUR, "ipad"))
        assertEquals(Look.Stay, phone.look.lookFirst())
    }

    @Test fun aPageAfterTheNarrationIsLeftToTheScreens() = runTest {
        val phone = away()
        drive.put(rec("E1!OPS/thanks.xhtml", 6_000, 1_326_000, NOON - HOUR, "ipad"))
        assertEquals(Look.Leave, phone.look.lookFirst())
    }
}
