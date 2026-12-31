package io.github.vshti.bard.play

import io.github.vshti.bard.drive.FakeDrive
import io.github.vshti.bard.drive.Google
import io.github.vshti.bard.drive.Grant
import io.github.vshti.bard.drive.DriveStream
import io.github.vshti.bard.drive.LENGTH_UNKNOWN
import io.github.vshti.bard.drive.OTHER_RANGE
import io.github.vshti.bard.drive.OutOfRange
import io.github.vshti.bard.drive.Reply
import io.github.vshti.bard.drive.SCOPES
import io.github.vshti.bard.drive.SignOutMark
import io.github.vshti.bard.drive.Tokens
import io.github.vshti.bard.keep.Slice
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.zip.Deflater
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val ID = "secret-file-id"
private val CONTENT = ByteArray(1000) { (it % 251).toByte() }

class BookSourceTest {
    @get:Rule val folder = TemporaryFolder()
    private var asked = 0
    private val tokens = Tokens(
        object : Google {
            override suspend fun authorize(adds: Boolean) = Grant("t", SCOPES, false).also { asked++ }
            override suspend fun clear(token: String) = Unit
        },
        object : SignOutMark { override var signedOut = false; override var adds = false },
    ) { 0 }

    /** What is on the shelf. */
    private var whole: File? = null
    private val stream = BookStream({ id -> whole.takeIf { id == ID } }, DriveStream(tokens, "https://www.googleapis.com"))
    private var inDrive = CONTENT

    @Before fun start() = FakeDrive.start { request ->
        val (from, last) = request.header("Range")!!.removePrefix("bytes=").split("-")
        val end = last.toIntOrNull()?.let { minOf(it + 1, inDrive.size) } ?: inDrive.size
        Reply(
            206, inDrive.copyOfRange(from.toInt(), end),
            headers = listOf("Content-Range: bytes $from-${end - 1}/${inDrive.size}"),
        )
    }

    private fun shelve(bytes: ByteArray = CONTENT) {
        whole = File(folder.root, "f").apply { writeBytes(bytes) }
    }

    private fun take(most: Int = Int.MAX_VALUE): ByteArray {
        val got = ByteArrayOutputStream()
        val buffer = ByteArray(64)
        while (got.size() < most) {
            val n = stream.read(buffer, 0, minOf(64, most - got.size()))
            if (n < 0) break
            got.write(buffer, 0, n)
        }
        return got.toByteArray()
    }

    private fun from(at: Int) = CONTENT.copyOfRange(at, CONTENT.size)

    @Test fun aWholeFileIsReadWithoutDrive() {
        shelve()
        assertEquals(1000L, stream.open(ID, 0, LENGTH_UNKNOWN))
        assertArrayEquals(CONTENT, take())
        assertEquals(400L, stream.open(ID, 600, LENGTH_UNKNOWN))
        assertArrayEquals(from(600), take())
        assertEquals(50L, stream.open(ID, 100, 50))
        assertArrayEquals(CONTENT.copyOfRange(100, 150), take())
        assertEquals(500L, stream.open(ID, 990, 500))
        assertArrayEquals(from(990), take())
        assertEquals(0L, stream.open(ID, 1000, LENGTH_UNKNOWN))
        assertEquals(-1, stream.read(ByteArray(4), 0, 4))
        assertEquals(0, FakeDrive.requests.size)
        assertEquals(0, asked)
    }

    @Test fun pastItsEndIsOutOfRange() {
        shelve()
        assertThrows(OutOfRange::class.java) { stream.open(ID, 1001, LENGTH_UNKNOWN) }
    }

    @Test fun aFileThatIsRemovedMeanwhileIsReadToItsEnd() {
        shelve()
        stream.open(ID, 0, LENGTH_UNKNOWN)
        val first = take(100)
        whole!!.delete()
        whole = null
        assertArrayEquals(CONTENT, first + take())
        stream.open(ID, 500, LENGTH_UNKNOWN)
        assertArrayEquals(from(500), take())
        assertEquals(1, FakeDrive.requests.size)
    }

    @Test fun aFileThatIsGoneAllTheSameComesFromDrive() {
        shelve()
        whole!!.delete()
        stream.open(ID, 0, LENGTH_UNKNOWN)
        assertArrayEquals(CONTENT, take())
    }

    @Test fun oneThatCameToThePhoneMeanwhileIsReadFromThere() {
        stream.open(ID, 0, LENGTH_UNKNOWN)
        val first = take(100)
        shelve()
        assertArrayEquals(CONTENT, first + take())
        stream.open(ID, 300, LENGTH_UNKNOWN)
        assertArrayEquals(from(300), take())
        assertEquals(1, FakeDrive.requests.size)
    }

    @Test fun anotherFileThanTheOneBegunWithIsNotReadOn() {
        stream.open(ID, 0, LENGTH_UNKNOWN)
        take(100)
        shelve(ByteArray(900))
        assertEquals(OTHER_RANGE, assertThrows(IOException::class.java) { stream.open(ID, 300, LENGTH_UNKNOWN) }.message)
    }

    @Test fun neitherIsOneInDriveAfterTheOneOnThePhone() {
        shelve()
        stream.open(ID, 0, LENGTH_UNKNOWN)
        take(100)
        whole = null
        inDrive = ByteArray(900)
        assertEquals(OTHER_RANGE, assertThrows(IOException::class.java) { stream.open(ID, 300, LENGTH_UNKNOWN) }.message)
    }

    @Test fun anotherBookHasAnotherSize() {
        stream.open("other", 0, LENGTH_UNKNOWN)
        shelve(ByteArray(900))
        assertEquals(900L, stream.open(ID, 0, LENGTH_UNKNOWN))
    }

    @Test fun closedItGivesNothing() {
        shelve()
        stream.open(ID, 0, LENGTH_UNKNOWN)
        stream.close()
        val e = assertThrows(IOException::class.java) { stream.read(ByteArray(4), 0, 4) }
        assertFalse(ID in e.toString() || folder.root.path in e.toString())
        assertThrows(IOException::class.java) { stream.open(ID, -1, LENGTH_UNKNOWN) }
    }

    // ---- a sound inside an ebook

    private val slices = Slices()
    private val inside by lazy { BookStream(
        { id -> whole.takeIf { id == ID } }, DriveStream(tokens, "https://www.googleapis.com"), slices,
        Unpacked(File(folder.root, "unpacked")),
    ) }
    private fun read(from: BookStream = inside): ByteArray {
        val got = ByteArrayOutputStream()
        val buffer = ByteArray(64)
        while (true) {
            val n = from.read(buffer, 0, 64)
            if (n < 0) return got.toByteArray()
            got.write(buffer, 0, n)
        }
    }
    private val odd = "$ID!OPS/a b#1?&%C3\u00e9.mp3"

    @Test fun aSoundIsReadFromItsPlaceInTheEpub() {
        slices.put(mapOf(odd to Slice(ID, 200, 300, null, 1000)))
        for (onPhone in listOf(false, true)) {
            if (onPhone) shelve()
            assertEquals(300L, inside.open(odd, 0, LENGTH_UNKNOWN))
            assertArrayEquals(CONTENT.copyOfRange(200, 500), read())
            assertEquals(100L, inside.open(odd, 200, LENGTH_UNKNOWN))
            assertArrayEquals(CONTENT.copyOfRange(400, 500), read())
            assertEquals(50L, inside.open(odd, 10, 50))
            assertArrayEquals(CONTENT.copyOfRange(210, 260), read())
            // What comes after it in the EPUB is not of it.
            assertEquals(500L, inside.open(odd, 290, 500))
            assertArrayEquals(CONTENT.copyOfRange(490, 500), read())
            assertEquals(0L, inside.open(odd, 300, LENGTH_UNKNOWN))
            assertEquals(-1, inside.read(ByteArray(4), 0, 4))
            assertThrows(OutOfRange::class.java) { inside.open(odd, 301, LENGTH_UNKNOWN) }
            assertThrows(IOException::class.java) { inside.open(odd, -1, LENGTH_UNKNOWN) }
        }
    }

    @Test fun aSoundOfAnotherEpubThanTheOneReadIsRefused() {
        slices.put(mapOf(odd to Slice(ID, 200, 300, null, 999)))
        assertEquals(OTHER_RANGE, assertThrows(IOException::class.java) { inside.open(odd, 0, LENGTH_UNKNOWN); read() }.message)
        shelve()
        assertEquals(OTHER_RANGE, assertThrows(IOException::class.java) { inside.open(odd, 0, LENGTH_UNKNOWN) }.message)
    }

    @Test fun aSoundThatNobodyNamedCannotBeRead() {
        val e = assertThrows(NotReadable::class.java) { inside.open(odd, 0, LENGTH_UNKNOWN) }
        assertFalse(ID in e.toString())
        assertEquals(0, FakeDrive.requests.size)
    }

    private fun pack(bytes: ByteArray): ByteArray {
        val deflater = Deflater(9, true).apply { setInput(bytes); finish() }
        val got = ByteArrayOutputStream()
        val buffer = ByteArray(256)
        while (!deflater.finished()) got.write(buffer, 0, deflater.deflate(buffer))
        return got.toByteArray()
    }

    @Test fun aPackedSoundIsUnpackedOnceAndReadAnywhere() {
        val packed = pack(CONTENT)
        inDrive = ByteArray(100) + packed + ByteArray(50)
        val slice = Slice(ID, 100, 1000, packed.size.toLong(), inDrive.size.toLong())
        slices.put(mapOf(odd to slice))
        assertEquals(1000L, inside.open(odd, 0, LENGTH_UNKNOWN))
        assertArrayEquals(CONTENT, read())
        assertEquals(400L, inside.open(odd, 600, LENGTH_UNKNOWN))
        assertArrayEquals(from(600), read())
        assertEquals(1, FakeDrive.requests.size)
        // Of three sounds the last two are kept.
        assertEquals(1, File(folder.root, "unpacked").listFiles()!!.size)
        inDrive = ByteArray(100) + packed + packed + ByteArray(50)
        fun at(ms: Long) = Slice(ID, ms, 1000, packed.size.toLong(), inDrive.size.toLong())
        slices.put(mapOf("$ID!0" to at(100), "$ID!1" to at(100L + packed.size)))
        for (name in listOf("$ID!0", "$ID!1")) {
            inside.open(name, 0, LENGTH_UNKNOWN)
            assertArrayEquals(CONTENT, read())
        }
        assertEquals(2, File(folder.root, "unpacked").listFiles()!!.size)
    }

    @Test fun aPackedSoundWithOtherContentIsRefusedAndLeavesNothing() {
        val packed = pack(CONTENT)
        inDrive = packed
        fun refused(size: Long, long: Long) {
            slices.put(mapOf(odd to Slice(ID, 0, size, long, inDrive.size.toLong())))
            assertThrows(NotReadable::class.java) { inside.open(odd, 0, LENGTH_UNKNOWN) }
        }
        refused(999, packed.size.toLong())
        refused(1001, packed.size.toLong())
        refused(1000, packed.size - 5L)
        refused(1000, 65L * 1024 * 1024)
        inDrive = ByteArray(packed.size) { -1 }
        refused(1000, packed.size.toLong())
        assertEquals(0, File(folder.root, "unpacked").listFiles()!!.size)
    }
}
