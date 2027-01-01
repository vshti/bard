package io.github.vshti.bard.keep

import io.github.vshti.bard.place.isoOf
import io.github.vshti.bard.play.Uneven
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HandoffTest {
    private fun refused(change: JSONObject.() -> Unit): String {
        val failure = runCatching { handoffOf(handoffJson(change = change)) }.exceptionOrNull()
        assertTrue("$failure", failure is Unusable)
        return failure!!.message!!
    }

    @Test fun readsWhatTheScreensWriteAndWritesTheSame() {
        val json = handoffJson(JSONObject(record().toJson()), "v1") {
            put("goTo", goTo(7)).put("latestAt", isoOf(NOON)).put("forgottenAt", NOON).put("unsent", true).put("question", true)
            put("sleep", JSONObject().put("kind", "minutes").put("endsAtMs", NOON))
            put("awake", JSONObject().put("set", FileSpot("f1", 5).toJson()).put("touched", FileSpot("f2", 7).toJson()))
        }
        val handoff = handoffOf(json)
        assertEquals(Awake(FileSpot("f1", 5), FileSpot("f2", 7)), handoff.awake)
        assertTrue(sameJson(json, handoff.toJson()))
        assertEquals(handoff, handoffOf(handoff.toJson()))
        assertEquals("progress/b1.json", handoff.book.fileName)
        assertEquals(7, handoff.goTo!!.n)
        assertEquals(NOON, handoff.forgottenAt)
        assertTrue(handoff.record!!.clear)
    }

    @Test fun everyFieldIsNeededWithItsOwnType() {
        val whole = handoffJson(JSONObject(record().toJson()), "v1") { put("goTo", goTo(1)) }
        val nullable = setOf("record", "base", "goTo", "latestAt", "forgottenAt", "sleep", "whole", "narration", "packed", "inside", "calmLoud", "fromMs", "toMs", "scenes", "waitForScene")
        fun check(at: (JSONObject) -> JSONObject) {
            for (name in at(whole).fieldNames()) {
                val json = JSONObject(whole.toString())
                at(json).put(name, JSONObject().put("no", "such"))
                assertTrue(name, runCatching { handoffOf(json) }.exceptionOrNull() is Unusable)
                at(json).remove(name)
                val left = runCatching { handoffOf(json) }.exceptionOrNull()
                if (name in nullable) assertNull(left) else assertTrue(name, left is Unusable)
            }
        }
        check { it }
        check { it.getJSONObject("device") }
        check { it.getJSONObject("book") }
        check { it.getJSONObject("book").getJSONArray("parts").getJSONObject(1) }
        check { it.getJSONObject("book").getJSONArray("chapters").getJSONObject(0) }
        check { it.getJSONObject("goTo") }
        check { it.getJSONObject("settings") }
    }

    @Test fun refusesValuesThatCannotBeTrue() {
        refused { put("v", 2) }
        refused { put("speed", 0) }
        refused { put("base", "") }
        refused { put("goTo", goTo(-1)) }
        refused { put("sleep", JSONObject().put("kind", "never")) }
        refused { getJSONObject("book").put("parts", org.json.JSONArray()) }
        refused { getJSONObject("book").getJSONArray("parts").getJSONObject(0).put("durationMs", -1) }
    }

    @Test fun keepsWhereTheTimesOfAnUnevenMp3Are() {
        fun json(change: JSONObject.() -> Unit = {}) = handoffJson {
            val uneven = JSONObject().put("durationMs", 600_000).put("guessMs", 200_000).put("at", org.json.JSONArray(listOf(0.25, 0.5)))
            getJSONObject("book").getJSONArray("parts").getJSONObject(1).put("uneven", uneven.apply(change))
        }
        val handoff = handoffOf(json())
        assertEquals(mapOf(handoff.book.files.parts[1].fileId to Uneven(600_000, 200_000, listOf(0.25, 0.5))), handoff.book.uneven)
        assertEquals(handoff, handoffOf(handoff.toJson()))
        assertTrue(runCatching { handoffOf(json { put("at", org.json.JSONArray(listOf(0.5, 0.25))) }) }.exceptionOrNull() is Unusable)
        assertTrue(runCatching { handoffOf(json { put("durationMs", 0) }) }.exceptionOrNull() is Unusable)
    }

    @Test fun keepsWhatIsPlayedOfTheBookAndHowLoud() {
        val json = handoffJson {
            getJSONObject("book").put("fromMs", 30_000).put("toMs", 10_000_000)
            getJSONObject("book").put("scenes", org.json.JSONArray(listOf(0, 300_000)))
            getJSONObject("settings").put("calmLoud", true).put("waitForScene", false)
        }
        val handoff = handoffOf(json)
        assertEquals(30_000L to 10_000_000L, handoff.book.fromMs to handoff.book.toMs)
        assertEquals(listOf(0L, 300_000L), handoff.book.scenes)
        assertTrue(handoff.settings.calmLoud)
        assertFalse(handoff.settings.waitForScene)
        assertTrue(sameJson(json, handoff.toJson()))
    }

    @Test fun refusesTheRecordOfAnotherBook() {
        refused { put("record", JSONObject(record().toJson()).put("bookId", "b2")) }
    }

    @Test fun theRefusalSaysNothingAboutTheBook() {
        assertEquals("not usable: parts", refused { getJSONObject("book").put("parts", "A title") })
    }

    /** Refusing it would leave native with the book before, and nothing of this one would be saved. */
    @Test fun takesARecordOfANewerBardWhole() {
        val newer = JSONObject(record().toJson()).put("schemaVersion", 2).put("mood", "happy")
        val handed = handoffOf(handoffJson(newer)).record!!
        assertFalse(handed.clear)
        assertEquals(10 * MIN, handed.record.partOffsetMs)
        assertTrue(sameJson(newer, handed.json))
    }

    /** The web app's time for never; so a book that was only marked. */
    @Test fun takesABookThatWasNeverListenedTo() {
        assertEquals(isoOf(0), handoff { put("latestAt", isoOf(0)) }.latestAt)
    }

    @Test fun aLengthMayHaveAFraction() {
        val parts = handoff { getJSONObject("book").getJSONArray("parts").getJSONObject(0).put("durationMs", 1000.6) }
        assertEquals(1001, parts.book.files.parts[0].durationMs)
    }
}
