package io.github.vshti.bard.books

import io.github.vshti.bard.drive.DriveRefused
import io.github.vshti.bard.drive.FakeDrive
import io.github.vshti.bard.drive.Reply
import java.io.IOException
import kotlin.system.measureTimeMillis
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class FetchTest {
    @get:Rule val folder = TemporaryFolder()
    private val drive = BookDrive()
    private val shelf by lazy { Shelf(folder.root) }
    private lateinit var part: PartFile
    private var free = 1_000 * MB
    private val came = mutableListOf<Long>()

    @Before fun start() {
        part = drive.put("f1", 1000)
        shelf.put("b", listOf(part))
        drive.serve()
    }

    @After fun connected() { FakeDrive.dropConnections = false }

    private suspend fun load(part: PartFile = this.part) = fetch(shelf, "b", part, { drive.open() }, { free }, came::add)

    private fun fails(part: PartFile = this.part): Exception = runBlocking {
        try {
            load(part)
        } catch (e: Exception) {
            return@runBlocking e
        }
        throw AssertionError("it did not fail")
    }

    private fun why(part: PartFile = this.part) = (fails(part) as FetchFailed).why
    private fun half(bytes: Int) = shelf.loading("b", "f1").writeBytes(drive.files["f1"]!!.copyOf(bytes))

    @Test fun loadsAWholeFile() = runBlocking {
        load()
        assertArrayEquals(drive.files["f1"], shelf.wholeFile("f1")!!.readBytes())
        assertEquals(1000L, came.last())
        assertEquals(came.sorted(), came)
        assertEquals("GET", FakeDrive.requests.single().method)
    }

    @Test fun goesOnFromTheLastByteOnDisk() = runBlocking {
        half(400)
        load()
        assertEquals(listOf("f1" to "bytes=400-"), drive.asked())
        assertArrayEquals(drive.files["f1"], shelf.wholeFile("f1")!!.readBytes())
    }

    @Test fun aFileThatOnlyLacksItsNameIsNotAskedForAgain() = runBlocking {
        half(1000)
        load()
        assertEquals(0, drive.asked().size)
        assertTrue(shelf.isWhole("b"))
    }

    @Test fun moreThanAllOfItStartsOver() = runBlocking {
        shelf.loading("b", "f1").writeBytes(ByteArray(1200))
        load()
        assertEquals(listOf("f1" to "bytes=0-"), drive.asked())
        assertTrue(shelf.isWhole("b"))
    }

    @Test fun anEmptyFileIsWhole() = runBlocking {
        val empty = drive.put("f1", 0)
        shelf.put("b", listOf(empty))
        load(empty)
        assertTrue(shelf.isWhole("b"))
    }

    @Test fun aCutConnectionKeepsWhatCame() {
        drive.serve { FakeDrive.dropConnections = true; drive.whole(it).cutAfter(600) }
        val e = fails()
        assertTrue(e is IOException && e !is FetchFailed)
        assertNull(shelf.wholeFile("f1"))
        assertArrayEquals(drive.files["f1"]!!.copyOf(600), shelf.loading("b", "f1").readBytes())
    }

    @Test fun anExpiredTokenIsReplaced() = runBlocking {
        drive.allowed = "token-2"
        load()
        assertTrue(shelf.isWhole("b"))
    }

    @Test fun signedOutIsSaid() {
        drive.signedIn = false
        assertEquals(Failure.SignIn, why())
    }

    @Test fun aFileThatIsNoLongerThereIsGone() {
        drive.files.clear()
        assertEquals(Failure.Gone, why())
    }

    @Test fun anotherSizeIsAnotherFile() {
        for (size in listOf(900, 1100)) {
            for (had in listOf(0, 400, 950)) {
                drive.put("f1", size, seed = 3)
                half(minOf(had, size))
                assertEquals(Failure.Changed, why())
                assertFalse(shelf.loading("b", "f1").exists())
            }
        }
    }

    @Test fun anotherSizeThatDriveDoesNotSayIsNoticedToo() {
        for (size in listOf(900, 1100)) {
            drive.serve { Reply(200, ByteArray(size), declared = null) }
            assertEquals(Failure.Changed, why())
            assertFalse(shelf.loading("b", "f1").exists())
        }
    }

    @Test fun twoHalvesOfDifferentFilesAreNotJoined() {
        half(400)
        drive.put("f1", 1000, seed = 3)
        assertEquals(Failure.Changed, why())
        assertNull(shelf.wholeFile("f1"))
        assertFalse(shelf.loading("b", "f1").exists())
    }

    @Test fun withoutAChecksumTheSizeHasToDo() = runBlocking {
        val plain = part.copy(md5 = null)
        shelf.put("b", listOf(plain))
        load(plain)
        assertTrue(shelf.isWhole("b"))
    }

    @Test fun aFullPhoneIsSaidBeforeAnythingIsAsked() {
        free = 200 * MB - 1
        assertEquals(Failure.Full, why())
        assertEquals(0, drive.asked().size)
    }

    @Test fun aPhoneThatFillsUpMeanwhileKeepsItsRoom() {
        part = drive.put("f1", 4 * MB.toInt())
        shelf.put("b", listOf(part))
        val e = runBlocking {
            runCatching { fetch(shelf, "b", part, { drive.open() }, { free }) { if (it >= MB) free = 200 * MB - 1 } }.exceptionOrNull()
        }
        assertEquals(Failure.Full, (e as FetchFailed).why)
        assertTrue(shelf.bytesOf("b") in MB until 3 * MB)
    }

    @Test fun whatDriveRefusesIsNoLackOfAConnection() {
        drive.serve { Reply(403, "") }
        assertEquals(403, (fails() as DriveRefused).status)
        drive.serve { Reply(503, "") }
        fails().let { assertTrue(it is IOException && it !is DriveRefused && it !is FetchFailed) }
    }

    @Test fun cancellingEndsAHangingRequest() = runBlocking {
        drive.serve { Reply(206, ByteArray(0), afterMs = 5_000) }
        val job = launch(Dispatchers.Default) { load() }
        delay(300)
        assertTrue(measureTimeMillis { job.cancelAndJoin() } < 1_000)
        assertTrue(job.isCancelled)
    }

    @Test fun noFailureNamesAFile() {
        drive.files.clear()
        assertFalse("f1" in fails().toString())
    }
}
