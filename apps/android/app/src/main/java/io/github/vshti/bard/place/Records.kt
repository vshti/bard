package io.github.vshti.bard.place

import java.time.DateTimeException
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToLong
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

// The records of `progress/<bookId>.json`, as the web app's `core/sync/records.ts` has them.
// Only what Android's org.json and the one the tests run on do alike is used.

/**
 * The numbers a record wrote with a fraction, which the web player can report. Bard judges places in
 * whole milliseconds, but writes back what was there as long as the place is the same.
 */
typealias Fractions = Map<String, Double>

data class ConflictEntry(
    override val bookPositionMs: Long,
    override val partFileId: String?,
    override val partOffsetMs: Long?,
    val deviceId: String,
    val deviceName: String,
    val listenedAt: String,
    val offline: Boolean = false,
    val fractions: Fractions = emptyMap(),
) : Place {
    internal fun json(): JSONObject = JSONObject().also {
        it.putPlace(this, fractions)
        it.put("deviceId", deviceId)
        it.put("deviceName", deviceName)
        it.put("listenedAt", listenedAt)
        if (offline) it.put("offline", true)
    }
}

data class ProgressRecord(
    val bookId: String,
    override val partFileId: String?,
    override val partOffsetMs: Long?,
    override val bookPositionMs: Long,
    val speed: Double,
    val finished: Boolean,
    val updatedAt: String,
    val listenedAt: String? = null,
    val deviceId: String,
    val deviceName: String,
    val pendingConflict: List<ConflictEntry>? = null,
    val markedBy: String? = null,
    val parId: String? = null,
    val fractions: Fractions = emptyMap(),
) : Place {
    fun toJson(): String = JSONObject().also { json ->
        json.put("schemaVersion", 1)
        json.put("bookId", bookId)
        json.putPlace(this, fractions)
        json.put("speed", speed)
        json.put("finished", finished)
        json.put("updatedAt", updatedAt)
        listenedAt?.let { json.put("listenedAt", it) }
        json.put("deviceId", deviceId)
        json.put("deviceName", deviceName)
        pendingConflict?.let { entries -> json.put("pendingConflict", JSONArray(entries.map { it.json() })) }
        markedBy?.let { json.put("markedBy", it) }
        parId?.let { json.put("parId", it) }
    }.toString()
}

private fun JSONObject.putPlace(place: Place, fractions: Fractions) {
    fun putMs(name: String, ms: Long) {
        val written = fractions[name]?.takeIf { it.roundToLong() == ms }
        if (written != null) put(name, written) else put(name, ms)
    }
    putMs("bookPositionMs", place.bookPositionMs)
    place.partFileId?.let { put("partFileId", it) }
    place.partOffsetMs?.let { putMs("partOffsetMs", it) }
}

/** When the place was last listened to. */
fun listenedAtOf(r: ProgressRecord): String = r.listenedAt ?: r.updatedAt

/**
 * The same of a record's text, also when this Bard doesn't know all of it: a later place must be later than
 * these too. None when it can't be read at all.
 */
fun timesIn(text: String): List<Long> {
    if (!StrictJson(text).isValid()) return emptyList()
    val json = try {
        JSONObject(text)
    } catch (e: JSONException) {
        return emptyList()
    }
    val others = json.opt("pendingConflict") as? JSONArray ?: JSONArray()
    val times = (0 until others.length()).map { (others.opt(it) as? JSONObject)?.opt("listenedAt") } +
        (json.opt("listenedAt") ?: json.opt("updatedAt"))
    return times.filterIsInstance<String>().map(::timeOf)
}

/** Every time of listening in a record, also those of the places it is in conflict with. */
fun timesIn(r: ProgressRecord): List<Long> =
    (r.pendingConflict.orEmpty().map { it.listenedAt } + listenedAtOf(r)).map(::timeOf)

sealed interface Parsed {
    data class Known(val record: ProgressRecord) : Parsed

    /** Not a record this Bard knows all of: the native part must not write over it. */
    data object Unclear : Parsed
}

private class NotKnown : Exception()

/** The largest number that JavaScript holds exactly; sums and differences of such stay inside a Long. */
private const val LARGEST = 9_007_199_254_740_991.0

/** Reads one object, and at the end wants to have read every field in it. */
private class Fields(private val json: JSONObject) {
    private val unread = json.keys().asSequence().toMutableSet()
    val fractions = mutableMapOf<String, Double>()

    fun optional(name: String): Any? {
        unread -= name
        return json.opt(name)
    }

    inline fun <reified T> get(name: String): T = optional(name) as? T ?: throw NotKnown()

    inline fun <reified T> find(name: String): T? = optional(name)?.let { it as? T ?: throw NotKnown() }

    private fun number(value: Any?): Double =
        (value as? Number)?.toDouble()?.takeIf { abs(it) <= LARGEST } ?: throw NotKnown()

    fun number(name: String): Double = number(optional(name))

    private fun whole(name: String, value: Any?): Long {
        val written = number(value)
        val whole = written.roundToLong()
        if (written != whole.toDouble()) fractions[name] = written
        return whole
    }

    fun ms(name: String): Long = whole(name, optional(name))

    fun findMs(name: String): Long? = optional(name)?.let { whole(name, it) }

    fun done() {
        if (unread.isNotEmpty()) throw NotKnown()
    }
}

private fun entry(json: JSONObject, whole: Boolean): ConflictEntry {
    val fields = Fields(json)
    return ConflictEntry(
        bookPositionMs = fields.ms("bookPositionMs"),
        partFileId = fields.find("partFileId"),
        partOffsetMs = fields.findMs("partOffsetMs"),
        deviceId = fields.get("deviceId"),
        deviceName = fields.get("deviceName"),
        listenedAt = fields.get("listenedAt"),
        // Present only as true.
        offline = fields.find<Boolean>("offline")?.also { if (!it) throw NotKnown() } ?: false,
        fractions = fields.fractions,
    ).also { if (whole) fields.done() }
}

/** [whole]: only a record of which every field is known. */
private fun record(json: JSONObject, whole: Boolean): ProgressRecord {
    val fields = Fields(json)
    if (whole && fields.number("schemaVersion") != 1.0) throw NotKnown()
    return ProgressRecord(
        bookId = fields.get("bookId"),
        partFileId = fields.find("partFileId"),
        partOffsetMs = fields.findMs("partOffsetMs"),
        bookPositionMs = fields.ms("bookPositionMs"),
        speed = fields.number("speed"),
        finished = fields.get("finished"),
        updatedAt = fields.get("updatedAt"),
        listenedAt = fields.find("listenedAt"),
        deviceId = fields.get("deviceId"),
        deviceName = fields.get("deviceName"),
        pendingConflict = fields.find<JSONArray>("pendingConflict")?.let { entries ->
            (0 until entries.length()).map { entry(entries.opt(it) as? JSONObject ?: throw NotKnown(), whole) }
        },
        markedBy = fields.find("markedBy"),
        parId = fields.find("parId"),
        fractions = fields.fractions,
    ).also { if (whole) fields.done() }
}

fun parseRecord(text: String): Parsed {
    if (!StrictJson(text).isValid()) return Parsed.Unclear
    return try {
        Parsed.Known(record(JSONObject(text), whole = true))
    } catch (e: NotKnown) {
        Parsed.Unclear
    } catch (e: JSONException) {
        Parsed.Unclear // JSON, but no object
    }
}

/**
 * What can be read of a record that a newer Bard may have written: enough to play from its place,
 * never to write over it. Null when even the place can't be read.
 */
fun readLoosely(json: JSONObject): ProgressRecord? = try {
    record(json, whole = false)
} catch (e: NotKnown) {
    null
}

/** A record nests three deep; this stops a broken file from filling the stack. */
private const val DEEPEST = 8

private val LITERAL = Regex("""-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?|true|false|null""")

/**
 * Whether a text is JSON as `JSON.parse` reads it, with no name twice in an object. org.json takes
 * much that isn't, and not the same on Android as elsewhere.
 */
private class StrictJson(private val text: String) {
    private var at = 0

    fun isValid(): Boolean = value(0) && next() == null

    /** The next character that isn't space. */
    private fun next(): Char? {
        while (at < text.length && text[at] in " \t\r\n") at++
        return text.getOrNull(at)
    }

    private fun take(c: Char): Boolean = (next() == c).also { if (it) at++ }

    private fun value(depth: Int): Boolean = depth <= DEEPEST && when (next()) {
        '{' -> {
            val names = mutableSetOf<String>()
            list('}') {
                val name = string()
                // No name of ours needs an escape, and with one two spellings could be one name.
                name != null && '\\' !in name && names.add(name) && take(':') && value(depth + 1)
            }
        }
        '[' -> list(']') { value(depth + 1) }
        '"' -> string() != null
        else -> literal()
    }

    private fun list(end: Char, item: () -> Boolean): Boolean {
        at++
        if (take(end)) return true
        do {
            if (!item()) return false
        } while (take(','))
        return take(end)
    }

    /** What is between the quotes, as written; null if this is no string. */
    private fun string(): String? {
        if (!take('"')) return null
        val from = at
        while (at < text.length) {
            val c = text[at++]
            if (c == '"') return text.substring(from, at - 1)
            if (c < ' ') return null
            if (c == '\\') {
                val escaped = text.getOrNull(at++) ?: return null
                if (escaped == 'u') {
                    if (at + 4 > text.length || !(at until at + 4).all { text[it] in "0123456789abcdefABCDEF" }) return null
                    at += 4
                } else if (escaped !in "\"\\/bfnrt") {
                    return null
                }
            }
        }
        return null
    }

    private fun literal(): Boolean {
        val found = LITERAL.matchAt(text, at) ?: return false
        at = found.range.last + 1
        return true
    }
}

/** The earliest time the web app's dates can hold; the latest is as far from 1970. */
private const val OLDEST_MS = -8_640_000_000_000_000L

/** An ISO date with its offset as a comparable number; one that the web app can't read is the oldest. */
fun timeOf(iso: String): Long = try {
    OffsetDateTime.parse(iso).toInstant().toEpochMilli().takeIf { it in OLDEST_MS..-OLDEST_MS } ?: OLDEST_MS
} catch (e: DateTimeException) {
    OLDEST_MS
} catch (e: ArithmeticException) {
    OLDEST_MS
}

private val ISO = DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).withZone(ZoneOffset.UTC)

/** As JavaScript's `toISOString` writes a date. */
fun isoOf(ms: Long): String = ISO.format(Instant.ofEpochMilli(ms))
