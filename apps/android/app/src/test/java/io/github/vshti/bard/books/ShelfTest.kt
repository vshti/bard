package io.github.vshti.bard.books

import java.io.File
import java.io.IOException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ShelfTest {
    @get:Rule val folder = TemporaryFolder()
    private val root get() = File(folder.root, "books")
    private val shelf by lazy { Shelf(root) }

    private val one = PartFile("f1", 10, "aa", "2026-01-01T00:00:00Z")
    private val two = PartFile("f2", 20, null, null)

    private fun Shelf.load(bookId: String, part: PartFile, bytes: Int = part.size.toInt()) {
        loading(bookId, part.fileId).writeBytes(ByteArray(bytes) { 7 })
        finish(bookId, part)
    }

    @Test fun aFileIsWholeOnceItIsFinished() {
        shelf.put("b", listOf(one, two))
        shelf.loading("b", "f1").writeBytes(ByteArray(10))
        assertNull(shelf.wholeFile("f1"))
        shelf.finish("b", one)
        assertEquals(10L, shelf.wholeFile("f1")!!.length())
        assertFalse(shelf.loading("b", "f1").exists())
        assertFalse(shelf.isWhole("b"))
        shelf.load("b", two)
        assertTrue(shelf.isWhole("b"))
        assertEquals(30L, shelf.bytesOf("b"))
    }

    @Test fun whatIsHalfLoadedCountsInTheBytesOnly() {
        shelf.put("b", listOf(one, two))
        shelf.load("b", one)
        shelf.loading("b", "f2").writeBytes(ByteArray(5))
        assertEquals(15L, shelf.bytesOf("b"))
        assertNull(shelf.wholeFile("f2"))
    }

    @Test fun anotherSizeIsNotFinished() {
        shelf.put("b", listOf(one))
        for (bytes in listOf(9, 11)) assertThrows(IOException::class.java) { shelf.load("b", one, bytes) }
        assertNull(shelf.wholeFile("f1"))
        assertNull(Shelf(root).wholeFile("f1"))
    }

    @Test fun nothingIsFinishedForABookThatIsGoneOrHasOtherFiles() {
        shelf.put("b", listOf(one))
        shelf.loading("b", "f1").writeBytes(ByteArray(10))
        assertThrows(IOException::class.java) { shelf.finish("b", one.copy(md5 = "bb")) }
        shelf.remove("b")
        assertThrows(IOException::class.java) { shelf.finish("b", one) }
    }

    @Test fun aNewShelfFindsTheSame() {
        shelf.put("b", listOf(one, two))
        shelf.load("b", one)
        shelf.put("c", listOf(two))
        val again = Shelf(root)
        assertEquals(listOf(one, two), again.partsOf("b"))
        assertEquals(setOf("b", "c"), again.books().toSet())
        assertArrayEquals(ByteArray(10) { 7 }, again.wholeFile("f1")!!.readBytes())
        assertNull(again.wholeFile("f2"))
    }

    @Test fun aFileThatWasCutShortSinceIsNotWhole() {
        shelf.put("b", listOf(one))
        shelf.load("b", one)
        shelf.wholeFile("f1")!!.writeBytes(ByteArray(4))
        assertNull(Shelf(root).wholeFile("f1"))
        assertFalse(Shelf(root).isWhole("b"))
    }

    @Test fun aChangedPartLosesItsFilesAndTheOthersStay() {
        for (changed in listOf(one.copy(size = 11), one.copy(md5 = "bb"), one.copy(modified = "2026-02-02T00:00:00Z"))) {
            shelf.put("b", listOf(one, two))
            shelf.load("b", one)
            shelf.loading("b", "f2").writeBytes(ByteArray(5))
            shelf.put("b", listOf(changed, two))
            assertNull(shelf.wholeFile("f1"))
            assertEquals(5L, shelf.bytesOf("b"))
            shelf.remove("b")
        }
        shelf.put("b", listOf(one, two))
        shelf.loading("b", "f1").writeBytes(ByteArray(3))
        shelf.put("b", listOf(one.copy(md5 = "bb"), two))
        assertEquals(0L, shelf.bytesOf("b"))
    }

    @Test fun aPartThatIsNoLongerInTheBookLosesItsFiles() {
        shelf.put("b", listOf(one, two))
        shelf.load("b", one)
        shelf.put("b", listOf(two))
        assertNull(shelf.wholeFile("f1"))
        assertEquals(0L, shelf.bytesOf("b"))
    }

    @Test fun theSameListAgainKeepsEverything() {
        shelf.put("b", listOf(one, two))
        shelf.load("b", one)
        shelf.put("b", listOf(two, one))
        assertEquals(10L, shelf.wholeFile("f1")!!.length())
    }

    @Test fun anUnreadableListIsNoBook() {
        shelf.put("b", listOf(one))
        shelf.load("b", one)
        for (text in listOf("", "{", "[]", """{"v":2,"parts":[]}""", """{"v":1,"parts":[{"fileId":"../x","size":10}]}""")) {
            File(root, "b/parts.json").writeText(text)
            val again = Shelf(root)
            assertNull(again.partsOf("b"))
            assertFalse(again.isWhole("b"))
            assertNull(again.wholeFile("f1"))
        }
        // What is there can't be told to be of this list.
        val again = Shelf(root)
        again.put("b", listOf(one))
        assertNull(again.wholeFile("f1"))
    }

    @Test fun removeTakesAllOfIt() {
        shelf.put("b", listOf(one, two))
        shelf.load("b", one)
        shelf.loading("b", "f2").writeBytes(ByteArray(5))
        shelf.wholeFile("f1")
        shelf.remove("b")
        assertNull(shelf.wholeFile("f1"))
        assertEquals(emptyList<String>(), shelf.books())
        assertFalse(File(root, "b").exists())
        shelf.remove("b")
    }

    @Test fun aFileOfTwoBooksStaysWithTheOther() {
        shelf.put("b", listOf(one))
        shelf.load("b", one)
        shelf.put("c", listOf(one))
        shelf.load("c", one)
        shelf.remove("b")
        assertEquals(10L, shelf.wholeFile("f1")!!.length())
    }

    @Test fun anEmptyShelf() {
        assertEquals(emptyList<String>(), shelf.books())
        assertNull(shelf.wholeFile("f1"))
        assertNull(shelf.partsOf("b"))
        assertFalse(shelf.isWhole("b"))
        assertEquals(0L, shelf.bytesOf("b"))
    }

    @Test fun anIdCannotNameAnotherPlace() {
        for (id in listOf("../x", "a/b", "", ".", "a.part")) {
            assertThrows(IllegalArgumentException::class.java) { shelf.put(id, listOf(one)) }
            assertThrows(IllegalArgumentException::class.java) { shelf.put("b", listOf(one.copy(fileId = id))) }
            assertThrows(IllegalArgumentException::class.java) { shelf.loading("b", id) }
            assertThrows(IllegalArgumentException::class.java) { shelf.remove(id) }
        }
        assertFalse(root.exists())
    }
}
