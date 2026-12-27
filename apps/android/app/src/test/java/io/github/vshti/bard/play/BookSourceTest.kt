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
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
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
            override suspend fun authorize() = Grant("t", SCOPES, false).also { asked++ }
            override suspend fun clear(token: String) = Unit
        },
        object : SignOutMark { override var signedOut = false },
    ) { 0 }

    /** What is on the shelf. */
    private var whole: File? = null
    private val stream = BookStream({ id -> whole.takeIf { id == ID } }, DriveStream(tokens, "https://www.googleapis.com"))
    private var inDrive = CONTENT

    @Before fun start() = FakeDrive.start { request ->
        val from = request.header("Range")!!.removePrefix("bytes=").substringBefore("-").toInt()
        Reply(
            206, inDrive.copyOfRange(from, inDrive.size),
            headers = listOf("Content-Range: bytes $from-${inDrive.size - 1}/${inDrive.size}"),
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
}
