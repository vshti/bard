package io.github.vshti.bard.quick

import io.github.vshti.bard.keep.Unusable
import io.github.vshti.bard.widget.WidgetState
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test

class QuickTest {
    private fun book(id: String, title: String = "A book", base64: Any = JSONObject.NULL) =
        JSONObject().put("bookId", id).put("title", title).put("base64", base64)
    private fun books(vararg all: JSONObject) = lastBooksOf(JSONObject().put("books", JSONArray(all.toList())))

    @Test fun theBooksComeAsThePageSendsThem() {
        val (one, two) = books(book("b1", "Kindling", "AQID"), book("b2", ""))
        assertEquals(listOf("b1", "Kindling"), listOf(one.id, one.title))
        assertArrayEquals(byteArrayOf(1, 2, 3), one.cover)
        assertEquals(listOf("b2", "", null), listOf(two.id, two.title, two.cover))
        assertEquals(0, books().size)
    }

    @Test fun threeAreEnough() =
        assertEquals(listOf("a", "b", "c"), books(book("a"), book("b"), book("c"), book("d")).map { it.id })

    @Test fun whatIsNoCoverIsRefused() {
        assertThrows(Unusable::class.java) { books(book("a", base64 = "no base64!")) }
        assertThrows(Unusable::class.java) { lastBooksOf(JSONObject()) }
    }

    @Test fun theNameForTheLauncherDoesNotTellTheId() {
        assertEquals(nameOf("a-file-id"), nameOf("a-file-id"))
        assertFalse(nameOf("a-file-id").contains("a-file-id"))
        assertEquals(64, nameOf("a-file-id").length)
        assertFalse(nameOf("a") == nameOf("b"))
    }

    private fun state(playing: Boolean) = WidgetState("b1", "Chapter 1", "A book", 0, null, 0, null, playing, null, 15, 30)

    @Test fun aPressOnTheTile() {
        assertEquals(Press.Pause, pressOf(state(playing = true), canPlay = true))
        assertEquals(Press.Pause, pressOf(state(playing = true), canPlay = false))
        assertEquals(Press.Play, pressOf(state(playing = false), canPlay = true))
        // Nothing to play, or signed out: the listener has to see to it in Bard.
        assertEquals(Press.Open, pressOf(state(playing = false), canPlay = false))
        assertEquals(Press.Open, pressOf(null, canPlay = true))
    }
}
