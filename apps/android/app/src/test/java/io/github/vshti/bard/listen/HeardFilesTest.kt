package io.github.vshti.bard.listen

import java.io.File
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class HeardFilesTest {
    @get:Rule val folder = TemporaryFolder()
    private val home get() = File(folder.root, "heard")
    private val files get() = HeardFiles(home)
    private fun file(fromMs: Long) = ToHear("b", "A Book", "f", 7, fromMs)
    private fun piece(from: Long, to: Long) = HeardPiece(from, to, JSONArray("""[[$from,"At\n$from",100],[${to - 1},"end",100]]"""))
    private fun HeardFiles.Heard.told() = pieces.joinToString { "${it.fromMs}-${it.toMs}:${it.words.length()}" }

    private fun some() = files.run {
        add(file(0), piece(0, 20))
        add(file(0), piece(20, 50))
    }

    @Test fun `gives back what was heard, also from the middle on`() {
        some()
        assertEquals("0-20:2, 20-50:2", files.of(file(0)).told())
        assertEquals("30-50:1", files.of(file(30)).told())
        assertEquals("", files.of(file(50)).told())
        assertFalse(files.of(file(0)).isWhole)
        files.end(file(0))
        assertTrue(files.of(file(50)).isWhole)
        assertEquals("", files.of(ToHear("b", "A Book", "f", 8, 0)).told())
    }

    @Test fun `goes on after a line that is there only in part`() {
        some()
        File(home, "f-7").appendText("[50,70,[[50,")
        assertEquals("0-20:2, 20-50:2", files.of(file(0)).told())
        files.add(file(0), piece(50, 70))
        assertEquals("0-20:2, 20-50:2, 50-70:2", files.of(file(0)).told())
    }

    @Test fun `leaves no gap`() {
        files.add(file(20), piece(20, 50))
        assertEquals("", files.of(file(60)).told())
        files.add(file(20), piece(20, 50))
        assertEquals("", files.of(file(0)).told())
        assertFalse(File(home, "f-7").exists())
    }
}
