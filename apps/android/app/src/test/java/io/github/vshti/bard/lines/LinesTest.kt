package io.github.vshti.bard.lines

import io.github.vshti.bard.keep.Unusable
import java.io.File
import org.json.JSONArray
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

private fun file(id: String, toMs: Long?, vararg lines: Triple<Int, Int, String>) = JSONObject()
    .put("id", id).put("toMs", toMs ?: JSONObject.NULL)
    .put("begin", JSONArray(lines.map { it.first })).put("end", JSONArray(lines.map { it.second })).put("text", JSONArray(lines.map { it.third }))

private fun book(vararg files: JSONObject, id: String = "b", key: String = "k") =
    JSONObject().put("v", 1).put("book", id).put("key", key).put("files", JSONArray(files.toList())).toString()

class LinesTest {
    @get:Rule val folder = TemporaryFolder()

    private val two = Lines.of(
        book(
            file("f1", null, Triple(1_000, 2_000, "One."), Triple(3_000, 4_000, "Two.")),
            file("empty", 0),
            file("f2", 5_000, Triple(0, 4_000, "aaaa bbbb cccc dddd"), Triple(4_500, 5_000, "End.")),
        ),
    )

    @Test fun whatIsSaidNowIsLastAndStaysInAPause() {
        assertEquals(Said(listOf("One."), 3_000), two.at("f1", 1_000, 3, 40))
        assertEquals(Said(listOf("One."), 3_000), two.at("f1", 2_500, 3, 40))
        assertEquals(Said(listOf("One.", "Two."), null), two.at("f1", 9_000, 3, 40))
        assertEquals(listOf("Two."), two.at("f1", 9_000, 1, 40)!!.rows)
    }

    @Test fun whatCameBeforeCanBeInAnEarlierFile() =
        assertEquals(listOf("One.", "Two.", "aaaa bbbb cccc dddd"), two.at("f2", 0, 6, 40)!!.rows)

    @Test fun aLongSentenceComesInRowsAtTheirShareOfItsTime() {
        assertEquals(Said(listOf("Two.", "aaaa bbbb"), 2_000), two.at("f2", 1_999, 2, 10))
        assertEquals(Said(listOf("aaaa bbbb", "cccc dddd"), 4_500), two.at("f2", 2_000, 2, 10))
    }

    @Test fun nothingWhereNoWordsAre() {
        assertNull(two.at("f1", 999, 3, 40))
        assertNull(two.at("f2", 5_001, 3, 40))
        assertNull(two.at("empty", 0, 3, 40))
        assertNull(two.at("other", 0, 3, 40))
    }

    @Test fun rowsAreAsFewAndAsEvenAsCanBe() {
        assertEquals(listOf("one two three", "four five six"), rowsOf("one two three four five six", 24))
        assertEquals(listOf("abcdefghij", "klm no"), rowsOf("abcdefghijklm no", 10))
        assertEquals(listOf(""), rowsOf(" ", 10))
        for (most in 16..60) {
            val rows = rowsOf("It was the best of times, it was the worst of times, it was the age of wisdom.", most)
            assertTrue(rows.all { it.length <= most })
            assertEquals("It was the best of times, it was the worst of times, it was the age of wisdom.", rows.joinToString(" "))
        }
    }

    @Test fun largerLettersLeaveRoomForFewer() {
        assertTrue(lettersIn(411, 1f) in 35..45)
        assertTrue(lettersIn(411, 2f) < lettersIn(411, 1f))
        assertEquals(16, lettersIn(100, 1f))
    }

    @Test fun theStoreHasTheLastBookAlsoAfterARestart() {
        val dir = File(folder.root, "lines")
        LineStore(dir).put(book(file("f", null), id = "secret-id", key = "1"))
        LineStore(dir).run {
            assertNull(of("secret-id")) // not read yet
            assertTrue(has("secret-id", "1"))
            assertFalse(has("secret-id", "2"))
            assertNotNull(of("secret-id"))
            put(book(file("f", null), id = "other"))
            assertNull(open("secret-id"))
        }
        assertEquals(1, dir.list()!!.size)
        assertFalse(dir.list()!!.any { "other" in it })
        LineStore(dir).drop()
        assertNull(LineStore(dir).open("other"))
    }

    @Test fun whatIsOddIsRefused() {
        val odd = listOf(
            "no", "{}", book(file("f", null).put("text", JSONArray(listOf("more")))),
            book(file("f", null, Triple(5, 6, "a"), Triple(1, 2, "b"))), book(file("f", null).put("begin", "x")),
        )
        for (text in odd) assertThrows(Unusable::class.java) { Lines.of(text) }
    }
}
