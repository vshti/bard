package io.github.vshti.bard.place

import java.util.Locale
import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** As `JSON.stringify` writes a record with everything in it. */
private const val FULL =
    """{"bookId":"book-1","partFileId":"f2","partOffsetMs":600000,"bookPositionMs":4200000,"speed":1.25,""" +
        """"finished":false,"schemaVersion":1,"updatedAt":"2026-12-20T11:00:00.123Z",""" +
        """"listenedAt":"2026-12-20T10:59:59.007Z","deviceId":"phone","deviceName":"Phone \"A\" \\ / ü",""" +
        """"pendingConflict":[{"bookPositionMs":60000,"partFileId":"f1","partOffsetMs":60000,"deviceId":"car",""" +
        """"deviceName":"Car","listenedAt":"2026-12-19T10:00:00.000Z"}],"markedBy":"car","parId":"p1"}"""

/** A first record of the oldest Bard: no `listenedAt`. */
private const val OLD =
    """{"bookId":"book-1","partFileId":"f1","partOffsetMs":0,"bookPositionMs":0,"speed":1,"finished":true,""" +
        """"schemaVersion":1,"updatedAt":"2026-12-20T11:00:00.000Z","deviceId":"phone","deviceName":"Phone"}"""

/** As plain maps and lists, with every number a Double, to compare JSON by what it says. */
private fun plain(value: Any?): Any? = when (value) {
    is JSONObject -> value.keys().asSequence().associateWith { plain(value.get(it)) }
    is JSONArray -> (0 until value.length()).map { plain(value.get(it)) }
    is Number -> value.toDouble()
    else -> value
}

private fun known(text: String): ProgressRecord {
    val parsed = parseRecord(text)
    assertTrue("$parsed: $text", parsed is Parsed.Known)
    return (parsed as Parsed.Known).record
}

private fun assertRoundTrip(text: String) =
    assertEquals(plain(JSONObject(text)), plain(JSONObject(known(text).toJson())))

private fun assertUnclear(text: String) = assertEquals(text, Parsed.Unclear, parseRecord(text))

private fun changed(change: JSONObject.() -> Unit): String = JSONObject(FULL).apply(change).toString()

private fun changedEntry(change: JSONObject.() -> Unit): String =
    changed { getJSONArray("pendingConflict").getJSONObject(0).change() }

/** [FULL] with one thing in it replaced, which must be there. */
private fun spoiled(old: String, new: String): String {
    assertTrue(old, old in FULL)
    return FULL.replace(old, new)
}

private val NUMBERS = listOf("partOffsetMs", "bookPositionMs")
private val TEXTS = listOf("bookId", "partFileId", "updatedAt", "listenedAt", "deviceId", "deviceName")

class RecordsTest {
    @Test fun readsEveryField() {
        val entry = ConflictEntry(60_000, "f1", 60_000, "car", "Car", "2026-12-19T10:00:00.000Z")
        assertEquals(
            ProgressRecord(
                bookId = "book-1", partFileId = "f2", partOffsetMs = 600_000, bookPositionMs = 4_200_000,
                speed = 1.25, finished = false, updatedAt = "2026-12-20T11:00:00.123Z",
                listenedAt = "2026-12-20T10:59:59.007Z", deviceId = "phone", deviceName = "Phone \"A\" \\ / ü",
                pendingConflict = listOf(entry), markedBy = "car", parId = "p1",
            ),
            known(FULL),
        )
    }

    @Test fun whatTypeScriptWritesRoundTrips() {
        assertRoundTrip(FULL)
        assertRoundTrip(OLD)
        assertRoundTrip(changed { put("pendingConflict", JSONArray()) })
        assertRoundTrip(changedEntry { put("offline", true) })
        assertRoundTrip(" $FULL\n")
    }

    @Test fun recordsWithoutTheFileAreKnownAndGetNone() {
        val bare = JSONObject(OLD).apply { remove("partFileId"); remove("partOffsetMs") }.toString()
        assertRoundTrip(bare)
        assertEquals(null, known(bare).partFileId)
        assertEquals(null, known(bare).partOffsetMs)
        assertRoundTrip(changedEntry { remove("partFileId"); remove("partOffsetMs") })
    }

    @Test fun aChangedPlaceIsWrittenAsChanged() {
        val record = known(spoiled("600000,", "600000.25,"))
        val json = JSONObject(record.copy(partOffsetMs = 700_000, listenedAt = null).toJson())
        assertEquals(700_000L, json.getLong("partOffsetMs"))
        assertTrue(!json.has("listenedAt"))
    }

    // The web player can report parts of a millisecond (`where`, a skip).
    @Test fun aFractionIsRoundedToJudgeAndKeptAsWritten() {
        val text = FULL
            .replace("\"partOffsetMs\":600000,", "\"partOffsetMs\":600000.4999,")
            .replace("\"bookPositionMs\":4200000,", "\"bookPositionMs\":4200000.5,")
            .replace("\"partOffsetMs\":60000,", "\"partOffsetMs\":59999.6,")
        val record = known(text)
        assertEquals(600_000L, record.partOffsetMs)
        assertEquals(4_200_001L, record.bookPositionMs)
        assertEquals(60_000L, record.pendingConflict!![0].partOffsetMs)
        assertRoundTrip(text)
    }

    @Test fun anUnknownFieldIsUnclear() {
        assertUnclear(changed { put("chapter", 3) })
        assertUnclear(changed { put("chapter", JSONObject.NULL) })
        assertUnclear(changedEntry { put("speed", 1) })
    }

    @Test fun anotherSchemaVersionIsUnclear() {
        assertUnclear(changed { put("schemaVersion", 2) })
        assertUnclear(changed { put("schemaVersion", "1") })
        assertUnclear(changed { remove("schemaVersion") })
    }

    @Test fun aWrongTypeIsUnclear() {
        for (name in NUMBERS + "speed") {
            assertUnclear(changed { put(name, "1") })
            assertUnclear(changed { put(name, JSONObject.NULL) })
            assertUnclear(changed { put(name, true) })
        }
        for (name in TEXTS + "markedBy" + "parId") {
            assertUnclear(changed { put(name, 1) })
            assertUnclear(changed { put(name, JSONObject.NULL) })
        }
        for (name in NUMBERS) assertUnclear(changedEntry { put(name, "1") })
        for (name in TEXTS - "bookId" - "updatedAt") assertUnclear(changedEntry { put(name, 1) })
        assertUnclear(changed { put("finished", "false") })
        assertUnclear(changed { put("finished", 0) })
        assertUnclear(changed { put("pendingConflict", JSONObject()) })
        assertUnclear(changed { put("pendingConflict", JSONObject.NULL) })
        assertUnclear(changed { put("pendingConflict", JSONArray().put("x")) })
        assertUnclear(changedEntry { put("offline", false) })
        assertUnclear(changedEntry { put("offline", "true") })
    }

    @Test fun aMissingFieldIsUnclear() {
        for (name in listOf("bookId", "bookPositionMs", "speed", "finished", "updatedAt", "deviceId", "deviceName")) {
            assertUnclear(changed { remove(name) })
        }
        for (name in listOf("bookPositionMs", "deviceId", "deviceName", "listenedAt")) {
            assertUnclear(changedEntry { remove(name) })
        }
    }

    @Test fun aNumberBardCannotHoldIsUnclear() {
        assertUnclear(spoiled("600000,", "1e400,"))
        assertUnclear(spoiled("600000,", "1e300,"))
        assertUnclear(spoiled("600000,", "-1e300,"))
        assertUnclear(spoiled("1.25", "1e400"))
    }

    // org.json takes most of these, and not the same ones on Android as here.
    @Test fun brokenJsonIsUnclear() {
        for (text in listOf("", " ", "null", "[]", "[$FULL]", "\"x\"", "{", "}")) assertUnclear(text)
        assertUnclear(FULL.dropLast(1))
        assertUnclear("$FULL}")
        assertUnclear("$FULL x")
        assertUnclear(FULL + FULL)
        assertUnclear("\uFEFF$FULL")
        assertUnclear(FULL.dropLast(1) + ",}")
        assertUnclear(spoiled("\"car\",", "'car',"))
        assertUnclear(spoiled("\"book-1\"", "book-1"))
        assertUnclear(spoiled("\"bookId\":", "bookId:"))
        assertUnclear(spoiled("\"bookId\":", "\"bookId\"="))
        assertUnclear(spoiled("\"speed\":1.25", "\"speed\":01"))
        assertUnclear(spoiled("\"speed\":1.25", "\"speed\":+1"))
        assertUnclear(spoiled("\"speed\":1.25", "\"speed\":1."))
        assertUnclear(spoiled("\"speed\":1.25", "\"speed\":NaN"))
        assertUnclear(spoiled("false", "FALSE"))
        assertUnclear(spoiled("false,", "false /* x */,"))
        assertUnclear(spoiled("false,", "false;"))
        assertUnclear(spoiled("book-1", "book\n1"))
        assertUnclear(spoiled("book-1", "book\\x1"))
        assertUnclear(spoiled("\"parId\":\"p1\"", "\"parId\":\"p1\",\"parId\":\"p1\""))
        assertUnclear(spoiled("\"parId\":", "\"par\\u0049d\":\"p1\",\"parId\":"))
        assertUnclear("[".repeat(100_000))
    }

    @Test fun datesAreWrittenAsToIsoStringWritesThemWhateverThePhoneIsSetTo() {
        val (locale, zone) = Locale.getDefault() to TimeZone.getDefault()
        try {
            Locale.setDefault(Locale.forLanguageTag("ar-EG-u-nu-arab"))
            TimeZone.setDefault(TimeZone.getTimeZone("Asia/Kathmandu"))
            assertEquals("1970-01-01T00:00:00.000Z", isoOf(0))
            assertEquals("2026-12-20T11:00:00.000Z", isoOf(1_797_764_400_000))
            assertEquals("2026-12-20T10:59:59.007Z", isoOf(1_797_764_399_007))
            assertEquals(1_797_764_399_007, timeOf("2026-12-20T10:59:59.007Z"))
        } finally {
            Locale.setDefault(locale)
            TimeZone.setDefault(zone)
        }
    }

    // The expected numbers are what `Date.parse` gives.
    @Test fun timeOfReadsOffsetsAndAnyFraction() {
        assertEquals(1_797_757_200_000, timeOf("2026-12-20T12:00:00.000+03:00"))
        assertEquals(1_797_764_400_000, timeOf("2026-12-20T11:00:00Z"))
        assertEquals(1_797_764_400_123, timeOf("2026-12-20T11:00:00.123999Z"))
    }

    @Test fun timeOfTreatsAnUnreadableDateAsTheOldest() {
        for (text in listOf("", "not a date", "2026-13-01T00:00:00.000Z", "+999999999-01-01T00:00:00Z")) {
            assertEquals(text, -8_640_000_000_000_000, timeOf(text))
        }
    }
}
