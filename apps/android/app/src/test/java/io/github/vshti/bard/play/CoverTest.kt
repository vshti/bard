package io.github.vshti.bard.play

import io.github.vshti.bard.widget.Tint
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CoverTest {
    @get:Rule val folder = TemporaryFolder()
    private val dir get() = File(folder.root, "cover")
    private val small = byteArrayOf(1)
    private fun cover() = Cover(dir) { if (it.isEmpty()) null else small }

    @Test fun itIsThereAfterARestartAndOnlyForItsBook() {
        cover().put("secret-id", ByteArray(100))
        cover().run {
            assertNull(of("secret-id"))
            open("secret-id")
            assertArrayEquals(small, of("secret-id"))
            assertNull(of("other"))
        }
        assertEquals(emptyList<String>(), dir.list()!!.filter { "secret" in it })
    }

    @Test fun itsColoursStayWithIt() {
        val tint = Tint(1, -2, 3, -4)
        cover().put("a", ByteArray(100), tint)
        cover().run {
            open("a")
            assertEquals(tint, tintOf("a"))
            assertNull(tintOf("b"))
            put("a", ByteArray(100)) // an edited cover whose colours nobody could tell
            assertNull(tintOf("a"))
        }
        cover().run {
            open("a")
            assertArrayEquals(small, of("a"))
            assertNull(tintOf("a"))
            put("a", ByteArray(100), tint)
            put("", null)
            assertNull(tintOf("a"))
        }
        assertEquals(0, dir.list()!!.size)
    }

    @Test fun oneAtATime() {
        val cover = cover()
        cover.put("a", ByteArray(100))
        cover.put("b", ByteArray(100))
        assertEquals(1, dir.list()!!.size)
        cover.open("a")
        assertNull(cover.of("a"))
    }

    @Test fun whatIsNoPictureOrTooLargeTakesTheOldOneAway() {
        val cover = cover()
        for (bad in listOf(null, ByteArray(0), ByteArray(13 * 1024 * 1024))) {
            cover.put("a", ByteArray(100))
            cover.put("a", bad)
            assertNull(cover.of("a"))
            assertEquals(0, dir.list()!!.size)
        }
    }

    @Test fun signingOutLeavesNothing() {
        val cover = cover()
        cover.put("", null) // without a folder
        cover.put("a", ByteArray(100))
        cover.put("", null)
        assertNull(cover.of("a"))
        assertEquals(0, dir.list()!!.size)
    }
}
