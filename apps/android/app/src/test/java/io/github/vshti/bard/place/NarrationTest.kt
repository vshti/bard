package io.github.vshti.bard.place

import io.github.vshti.bard.keep.Unusable
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private val shared = JSONObject(File(System.getProperty("bard.narrationPlace")!!).readText())
private fun JSONArray.all() = (0 until length()).map(::getJSONObject).also { check(it.isNotEmpty()) }

private data class P(override val partFileId: String?, override val partOffsetMs: Long?, override val bookPositionMs: Long) : Place
private fun JSONObject.place(name: String) =
    getJSONObject(name).run { P(getString("partFileId"), getLong("partOffsetMs"), getLong("bookPositionMs")) }
private fun Place.plain() = P(partFileId, partOffsetMs, bookPositionMs)

/** The cases that the web app passes too. */
class NarrationTest {
    private val narration = Narration.of(shared.getJSONObject("packed").toString())
    private val book = BookParts(
        shared.getJSONArray("audio").all().map { Part("${shared.getString("epubId")}!${it.getString("path")}", it.getLong("durationMs")) },
        read = true, narration = narration,
    )

    @Test fun placesAreWhereTheWebAppHasThem() {
        for (case in shared.getJSONArray("places").all()) {
            val name = case.getString("name")
            val place = case.place("place")
            assertEquals(name, case.place("text"), narration.toText(place).plain())
            assertEquals(name, case.place("sound"), narration.toAudio(place).plain())
            val found = case.getJSONObject("found")
            assertEquals(name, Found(found.getInt("partIndex"), found.getLong("offsetMs"), found.getBoolean("gone")), findIn(place, book))
            if (!case.isNull("stored")) assertEquals(name, case.getLong("stored"), narration.textMsOf(place.partFileId!!, place.partOffsetMs!!))
        }
    }

    @Test fun skipsLandWhereTheyDoInTheWebApp() {
        for (case in shared.getJSONArray("skips").all()) {
            val after = if (case.isNull("after")) null else case.getLong("after")
            assertEquals(case.getString("name"), case.getLong("at"), narration.skipTo(case.getString("file"), case.getLong("to"), after))
        }
    }

    @Test fun andTheSamePlacesAreTheSame() {
        for (case in shared.getJSONArray("pairs").all()) {
            val (a, b) = case.place("a") to case.place("b")
            assertEquals(case.getString("name"), case.getBoolean("same"), samePlace(a, b, book))
            assertEquals(case.getString("name"), case.getBoolean("same"), samePlace(b, a, book))
        }
    }

    @Test fun aSentenceStartsWhereTheWebAppHasIt() {
        for (case in shared.getJSONArray("starts").all()) {
            val at = case.getLong("offsetMs")
            assertEquals("$at", case.getLong("startMs"), narration.sentenceStart(case.getString("file"), at))
        }
    }

    @Test fun theNextSentence() {
        val sound = "E1!OPS/a b.mp3"
        assertEquals(155_000L, narration.nextSentence(sound, 60_000))
        assertEquals(155_000L, narration.nextSentence(sound, 154_999))
        assertNull(narration.nextSentence(sound, narration.lastWordsIn(sound)))
        assertNull(narration.nextSentence("f1", 0))
    }

    @Test fun onlyAPageAfterTheLastWordsIsAfterThem() {
        fun page(file: String, ms: Long) = P("E1!OPS/$file", ms, 0)
        assertTrue(narration.isAfter(page("thanks.xhtml", 0)))
        assertTrue(narration.isAfter(page("two & three.xhtml", 717_000)))
        assertFalse(narration.isAfter(page("two & three.xhtml", 540_000)))
        assertFalse(narration.isAfter(page("title.xhtml", 0)))
        assertFalse(narration.isAfter(page("c.mp3", 299_000)))
        assertFalse(narration.isAfter(P("", 0, 0)))
    }

    @Test fun withoutItsTableAPlaceInTheTextIsNotFoundInTheSound() {
        val bare = book.copy(narration = null)
        assertTrue(findIn(P("E1!OPS/one.xhtml", 18_000, 78_000), bare).gone)
        assertFalse(samePlace(P("E1!OPS/one.xhtml", 18_000, 78_000), P("E1!OPS/a b.mp3", 60_000, 78_000), bare))
        val other = P("f1", 5, 5)
        assertSame(other, narration.toAudio(other))
    }

    @Test fun aPlaceInAFileWithoutAWordOfTheBookIsAtTheSentenceBeforeIt() {
        val packed = JSONObject(shared.getJSONObject("packed").toString())
        val bytes = Base64.getDecoder().decode(packed.getString("rows"))
        val numbers = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asIntBuffer()
        val count = packed.getInt("count")
        for (i in 2 * count until 3 * count) numbers.put(i, numbers.get(i) * 2 + 1)
        packed.put("files", JSONArray(listOf("opening", "a", "between", "c", "credits").map { "E1!$it.mp3" }))
        packed.put("rows", Base64.getEncoder().encodeToString(bytes))
        val paired = Narration.of(packed.toString())
        fun text(name: String) = paired.toText(P("E1!$name.mp3", 9_000, 0)).run { partFileId to partOffsetMs }
        assertEquals("E1!OPS/one.xhtml" to 20 * UNIT_MS, text("opening"))
        assertEquals("E1!OPS/two & three.xhtml" to 900 * UNIT_MS, text("between"))
        assertEquals("E1!OPS/two & three.xhtml" to 9_000 * UNIT_MS, text("credits"))
    }

    @Test fun aTableThatCannotBeRightIsRefused() {
        fun refused(change: JSONObject.() -> Unit) {
            val text = JSONObject(shared.getJSONObject("packed").toString()).apply(change).toString()
            assertThrows(Unusable::class.java) { Narration.of(text) }
        }
        refused { put("v", 2) }
        refused { put("key", "") }
        refused { put("count", getInt("count") + 1) }
        refused { put("count", 0).put("rows", "") }
        refused { put("rows", "no*base64") }
        refused { put("rows", getString("rows").reversed().trimStart('=')) }
        refused { put("chapters", JSONArray(listOf(getJSONArray("chapters").getJSONObject(0)))) }
        refused { put("files", JSONArray(listOf(getJSONArray("files").getString(0)))) }
        assertThrows(Unusable::class.java) { Narration.of("not json") }
    }
}
