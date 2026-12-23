package io.github.vshti.bard.place

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/** The cases the web app must pass too; Gradle says where they are. */
private fun cases(): List<JSONObject> {
    val all = JSONArray(File(System.getProperty("bard.latestPosition")!!).readText())
    check(all.length() > 0) { "no cases" }
    return (0 until all.length()).map(all::getJSONObject)
}

/** Null only when it is left out: of another type it is a mistake in the case. */
private fun JSONObject.find(name: String): JSONObject? = if (has(name)) getJSONObject(name) else null

/** A key this test doesn't know may change what a case means. */
private fun JSONObject.only(vararg names: String): JSONObject {
    val unknown = keys().asSequence().toSet() - names.toSet()
    assertTrue("unknown keys $unknown", unknown.isEmpty())
    return this
}

private fun record(json: JSONObject): ProgressRecord {
    val parsed = parseRecord(json.toString())
    assertTrue("$json", parsed is Parsed.Known)
    return (parsed as Parsed.Known).record
}

/** An entry is read where a record holds one, so it is held to the same fields. */
private fun entry(json: JSONObject, within: JSONObject): ConflictEntry {
    val holder = JSONObject(within.toString()).put("pendingConflict", JSONArray().put(json))
    return record(holder).pendingConflict!!.single()
}

private fun question(result: JSONObject): PendingOpenResult = when (val kind = result.getString("kind")) {
    "other-device" -> {
        result.only("kind", "local", "remote")
        val local = if (result.isNull("local")) null else record(result.getJSONObject("local"))
        PendingOpenResult.OtherDevice(local, record(result.getJSONObject("remote")))
    }
    "conflict" -> {
        result.only("kind", "record", "entries", "ownLatest")
        val head = result.getJSONObject("record")
        record(head)
        val entries = result.getJSONArray("entries")
        PendingOpenResult.Conflict(
            (0 until entries.length()).map { entry(entries.getJSONObject(it), head) },
            result.find("ownLatest")?.let { entry(it, head) },
        )
    }
    else -> throw AssertionError("unknown kind $kind")
}

private fun book(json: JSONObject): BookParts {
    json.only("parts", "read")
    val parts = json.getJSONArray("parts")
    return BookParts(
        (0 until parts.length()).map {
            val part = parts.getJSONObject(it).only("fileId", "durationMs")
            Part(part.getString("fileId"), part.getLong("durationMs"))
        },
        json.getBoolean("read"),
    )
}

/** The position the case's input gives a device. */
private fun positionOf(result: PendingOpenResult, deviceId: String): Long? = when (result) {
    is PendingOpenResult.Conflict -> result.entries.find { it.deviceId == deviceId }?.bookPositionMs
    is PendingOpenResult.OtherDevice ->
        listOfNotNull(result.local, result.remote).find { it.deviceId == deviceId }?.bookPositionMs
}

@RunWith(Parameterized::class)
class LatestTest(private val name: String, private val case: JSONObject) {
    @Test fun picksAsTheWebAppDoes() {
        case.only(
            "name", "deviceId", "result", "book", "latest", "previous", "latestPositionMs", "previousPositionMs",
        )
        val result = question(case.getJSONObject("result"))
        val latest = case.getString("latest")
        val previous = if (case.isNull("previous")) null else case.getString("previous")
        assertTrue("previous is missing", case.has("previous"))

        val picked = pickLatest(result, case.getString("deviceId"), case.find("book")?.let(::book))

        assertEquals(latest, picked.latest.deviceId)
        val latestMs =
            if (case.has("latestPositionMs")) case.getLong("latestPositionMs") else positionOf(result, latest)
        assertEquals(latestMs, picked.latest.bookPositionMs)
        assertEquals(previous, picked.previous?.deviceId)
        if (previous != null) {
            val previousMs =
                if (case.has("previousPositionMs")) case.getLong("previousPositionMs") else positionOf(result, previous)
            assertEquals(previousMs, picked.previous?.bookPositionMs)
        }
    }

    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun all(): List<Array<Any>> = cases().map { arrayOf(it.getString("name"), it) }
    }
}
