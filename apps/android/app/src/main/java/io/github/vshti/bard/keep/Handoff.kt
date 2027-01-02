package io.github.vshti.bard.keep

import io.github.vshti.bard.place.BookParts
import io.github.vshti.bard.place.Parsed
import io.github.vshti.bard.place.Part
import io.github.vshti.bard.place.Place
import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.parseRecord
import io.github.vshti.bard.place.readLoosely
import io.github.vshti.bard.play.Uneven
import kotlin.math.abs
import kotlin.math.roundToLong
import org.json.JSONArray
import org.json.JSONObject

// What the screens and the native part give each other. `bridge.ts` has the same names, and says what they mean.

data class Device(val id: String, val name: String)

data class Chapter(val title: String, val startMs: Long, val endMs: Long)

/**
 * A sound inside an ebook, by where it lies in the EPUB [fileId], which is [of] bytes long: another length is
 * another file, and its bytes there are not this sound. [packed]: it takes up so many bytes there, and [size]
 * is what it is unpacked.
 */
data class Slice(val fileId: String, val at: Long, val size: Long, val packed: Long?, val of: Long) {
    fun toJson(): JSONObject = JSONObject()
        .put("fileId", fileId).put("at", at).put("size", size).put("packed", packed.orNull()).put("of", of)
}

data class HandedBook(
    val id: String,
    val title: String,
    val author: String,
    val files: BookParts,
    val chapters: List<Chapter>,
    /** Of an ebook: which table of [Tables] is its narration, and where its sounds lie, by their names. */
    val narration: String? = null,
    val slices: Map<String, Slice> = emptyMap(),
    /** Of an audiobook: its MP3s whose times ExoPlayer would only guess. */
    val uneven: Map<String, Uneven> = emptyMap(),
    /** Without its opening and its credits, in the book's time. Null: from its start, and to its end. */
    val fromMs: Long? = null,
    val toMs: Long? = null,
    /** Where its scenes begin, in the book's time. Empty when that isn't known. */
    val scenes: List<Long> = emptyList(),
) {
    /** Whether a place can be told from another in it: not in an ebook whose table is lost. */
    val isReady get() = narration == null || files.narration != null

    /** Bard's own file in Drive with the place in this book. */
    val fileName get() = "progress/$id.json"
}

/** [n] counts the choices made on this phone. */
data class ChosenPlace(
    override val partFileId: String,
    override val partOffsetMs: Long,
    override val bookPositionMs: Long,
    val n: Long,
) : Place

sealed interface Sleep {
    data class Minutes(val endsAtMs: Long) : Sleep
    data object EndOfChapter : Sleep

    /** Of the one with this index, as long as the book hasn't gone past it. */
    data class EndOfLater(val chapter: Int) : Sleep
}

/** A time in one of a book's files. */
data class FileSpot(val fileId: String, val offsetMs: Long) {
    fun toJson(): JSONObject = JSONObject().put("fileId", fileId).put("offsetMs", offsetMs)
}

/** Plan 6.2: with a sleep timer, where it was [set], and where somebody last [touched] anything. */
data class Awake(val set: FileSpot, val touched: FileSpot) {
    fun toJson(): JSONObject = JSONObject().put("set", set.toJson()).put("touched", touched.toJson())
}

/** What the listener chose for this phone. */
data class PhoneSettings(
    val resumeAfterCall: Boolean,
    val pauseOnUnplug: Boolean,
    /** A shake adds to the sleep timer. */
    val shake: Boolean = true,
    val bedtime: Bedtime? = null,
    /** What is being said is on the lock screen. */
    val lines: Boolean = false,
)

/** At night a sleep timer of [minutes] starts by itself, [from] and [to] being minutes after midnight, once [notBeforeMs] is over. */
data class Bedtime(val from: Int, val to: Int, val minutes: Int, val notBeforeMs: Long) {
    fun toJson(): JSONObject =
        JSONObject().put("from", from).put("to", to).put("minutes", minutes).put("notBeforeMs", notBeforeMs)
}

data class HandedSettings(
    val skipBackMs: Long,
    val skipForwardMs: Long,
    val skipSilence: Boolean,
    val volumeBoost: Boolean,
    val followLastPosition: Boolean,
    val resumeAfterCall: Boolean,
    val pauseOnUnplug: Boolean,
    /** Loud scenes play quieter. */
    val calmLoud: Boolean = false,
    /** A sleep timer of minutes ends with the scene. */
    val waitForScene: Boolean = true,
)

/**
 * The engine's local copy, as it came. A newer Bard may have put something in it that this one doesn't
 * know: then it is kept whole and played from, but nothing is sent on top of it.
 */
class HandedRecord private constructor(private val text: String, val record: ProgressRecord, val clear: Boolean) {
    val json get() = JSONObject(text)

    override fun equals(other: Any?) = other is HandedRecord && other.text == text
    override fun hashCode() = text.hashCode()

    companion object {
        /** Null when its place can't be read. */
        fun of(json: JSONObject): HandedRecord? {
            val text = json.toString()
            return when (val parsed = parseRecord(text)) {
                is Parsed.Known -> HandedRecord(text, parsed.record, clear = true)
                Parsed.Unclear -> readLoosely(json)?.let { HandedRecord(text, it, clear = false) }
            }
        }
    }
}

data class Handoff(
    val device: Device,
    val book: HandedBook,
    val record: HandedRecord?,
    val base: String?,
    val unsent: Boolean,
    val question: Boolean,
    val goTo: ChosenPlace?,
    val latestAt: String?,
    val forgottenAt: Long?,
    val speed: Double,
    val sleep: Sleep?,
    val settings: HandedSettings,
    val awake: Awake? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("v", 1)
        .put("device", JSONObject().put("id", device.id).put("name", device.name))
        .put(
            "book",
            JSONObject().put("id", book.id).put("title", book.title).put("author", book.author)
                .put("read", book.files.read)
                .put("whole", book.files.whole).put("narration", book.narration.orNull())
                .put("parts", JSONArray(book.files.parts.map { part ->
                    JSONObject().put("fileId", part.fileId).put("durationMs", part.durationMs)
                        .also { json -> book.slices[part.fileId]?.let { json.put("inside", it.toJson()) } }
                        .also { json -> book.uneven[part.fileId]?.let { json.put("uneven", it.toJson()) } }
                }))
                .put("chapters", JSONArray(book.chapters.map {
                    JSONObject().put("title", it.title).put("startMs", it.startMs).put("endMs", it.endMs)
                }))
                .put("fromMs", book.fromMs.orNull()).put("toMs", book.toMs.orNull())
                .put("scenes", JSONArray(book.scenes)),
        )
        .put("record", record?.json.orNull())
        .put("base", base.orNull())
        .put("unsent", unsent)
        .put("question", question)
        .put("goTo", goTo?.let { JSONObject().putPlace(it).put("n", it.n) }.orNull())
        .put("latestAt", latestAt.orNull())
        .put("forgottenAt", forgottenAt.orNull())
        .put("speed", speed)
        .put("sleep", sleep.toJson())
        .also { json -> awake?.let { json.put("awake", it.toJson()) } }
        .put(
            "settings",
            JSONObject().put("skipBackMs", settings.skipBackMs).put("skipForwardMs", settings.skipForwardMs)
                .put("skipSilence", settings.skipSilence).put("volumeBoost", settings.volumeBoost)
                .put("followLastPosition", settings.followLastPosition)
                .put("resumeAfterCall", settings.resumeAfterCall).put("pauseOnUnplug", settings.pauseOnUnplug)
                .put("calmLoud", settings.calmLoud).put("waitForScene", settings.waitForScene),
        )
}

private val PROGRESS = listOf("record", "base", "unsent", "question", "latestAt", "forgottenAt")

/** With the `Progress` of `bridge.ts` in place of its own. Throws [Unusable]. */
internal fun Handoff.with(progress: JSONObject): Handoff {
    val json = toJson()
    for (name in PROGRESS) json.put(name, progress.opt(name).orNull())
    // It can be about a choice that only the open book had.
    return handoffOf(json).run { copy(question = question || this@with.question) }
}

/** A place listened to natively; [base] is the Drive version it was listened on top of. */
data class KeptPlace(
    override val partFileId: String,
    override val partOffsetMs: Long,
    override val bookPositionMs: Long,
    val speed: Double,
    val finished: Boolean,
    val listenedAt: String,
    val base: String?,
) : Place {
    fun toJson(): JSONObject = JSONObject().putPlace(this)
        .put("speed", speed).put("finished", finished).put("listenedAt", listenedAt).put("base", base.orNull())
}

/** What native last wrote to Drive, or moved to there. [heard]: its place was listened to natively. */
data class Known(val record: ProgressRecord, val version: String, val heard: Boolean) {
    fun toJson(): JSONObject =
        JSONObject().put("record", JSONObject(record.toJson())).put("version", version).put("heard", heard)
}

/** Where a move went: a record in Drive can hold several places. */
data class MovedTo(
    override val partFileId: String,
    override val partOffsetMs: Long,
    override val bookPositionMs: Long,
) : Place

/** A move native made by itself. The screens don't get [to]: it is for a start before anything is heard there. */
data class Moved(val from: KeptPlace?, val toMs: Long, val deviceName: String, val to: MovedTo) {
    fun toJson(): JSONObject =
        JSONObject().put("from", from?.toJson().orNull()).put("toMs", toMs).put("deviceName", deviceName)
}

/** The player as it is now. */
data class Live(
    val fileIds: List<String>,
    val partIndex: Int,
    val offsetMs: Long,
    val playing: Boolean,
    val speed: Double,
    val finished: Boolean,
    val sleep: Sleep?,
    val pausedAtMs: Long?,
    val lookedAtMs: Long?,
    val awake: Awake? = null,
    /** Somebody switched the timer off here, and wants none tonight. */
    val nightOff: Boolean = false,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("fileIds", JSONArray(fileIds)).put("partIndex", partIndex).put("offsetMs", offsetMs)
        .put("playing", playing).put("speed", speed).put("finished", finished).put("sleep", sleep.toJson())
        .put("pausedAtMs", pausedAtMs.orNull()).put("lookedAtMs", lookedAtMs.orNull())
        .also { json -> awake?.let { json.put("awake", it.toJson()) } }
        .also { json -> if (nightOff) json.put("nightOff", true) }
}

data class NativeReturn(
    val bookId: String,
    val known: Known?,
    val kept: KeptPlace?,
    val moved: Moved?,
    val live: Live?,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("bookId", bookId).put("known", known?.toJson().orNull()).put("kept", kept?.toJson().orNull())
        .put("moved", moved?.toJson().orNull()).put("live", live?.toJson().orNull())
}

/**
 * [others]: places in books that native went on from to another one, since the screens owned the place. [shelf]: the books,
 * by their ids, that native can go on with beside the one of [place].
 */
data class GivenBack(val id: Long, val place: NativeReturn?, val others: List<NativeReturn> = emptyList(), val shelf: List<String> = emptyList()) {
    fun toJson(): JSONObject = JSONObject().put("id", id).put("place", place?.toJson().orNull())
        .also { json -> if (others.isNotEmpty()) json.put("others", JSONArray(others.map(NativeReturn::toJson))) }
        .also { json -> if (shelf.isNotEmpty()) json.put("shelf", JSONArray(shelf)) }
}

/** It can't be used. The message names a field, never what is in it. */
class Unusable(field: String) : Exception("not usable: $field")

internal fun Any?.orNull(): Any = this ?: JSONObject.NULL

internal fun JSONObject.putPlace(p: Place): JSONObject =
    put("partFileId", p.partFileId).put("partOffsetMs", p.partOffsetMs).put("bookPositionMs", p.bookPositionMs)

internal fun Sleep?.toJson(): Any = when (this) {
    null -> JSONObject.NULL
    is Sleep.Minutes -> JSONObject().put("kind", "minutes").put("endsAtMs", endsAtMs)
    Sleep.EndOfChapter -> JSONObject().put("kind", "endOfChapter")
    is Sleep.EndOfLater -> JSONObject().put("kind", "endOfChapter").put("chapter", chapter)
}

/** The largest whole number that JavaScript holds exactly. */
private const val LARGEST = 9_007_199_254_740_991.0

/** Reads fields by their type; the getters of org.json would turn one type into another. */
internal class Reader(val json: JSONObject) {
    fun <T> orNull(name: String, read: Reader.(String) -> T): T? = if (json.isNull(name)) null else read(name)

    fun bad(name: String): Nothing = throw Unusable(name)

    fun text(name: String): String = json.opt(name) as? String ?: bad(name)
    fun id(name: String): String = text(name).ifEmpty { bad(name) }
    fun flag(name: String): Boolean = json.opt(name) as? Boolean ?: bad(name)
    fun number(name: String): Double =
        (json.opt(name) as? Number)?.toDouble()?.takeIf { abs(it) <= LARGEST } ?: bad(name)

    /** The web player can report fractions. */
    fun rounded(name: String): Long = number(name).roundToLong()

    /** A length or a moment. */
    fun ms(name: String): Long = rounded(name).also { if (it < 0) bad(name) }
    fun count(name: String): Long = number(name).let { n -> n.toLong().also { if (n < 0 || it.toDouble() != n) bad(name) } }

    /** What the screens take back as a speed. */
    fun speed(name: String): Double = number(name).also { if (it <= 0 || it >= 10) bad(name) }

    /** Moments, in their order. */
    fun times(name: String): List<Long> {
        val all = json.opt(name) as? JSONArray ?: bad(name)
        return (0 until all.length()).map { i -> (all.opt(i) as? Number)?.toDouble()?.takeIf { it in 0.0..LARGEST }?.roundToLong() ?: bad(name) }.sorted()
    }

    fun inner(name: String): Reader = Reader(json.opt(name) as? JSONObject ?: bad(name))
    fun <T> list(name: String, read: Reader.() -> T): List<T> {
        val all = json.opt(name) as? JSONArray ?: bad(name)
        return (0 until all.length()).map { Reader(all.opt(it) as? JSONObject ?: bad(name)).read() }
    }
}

internal fun Reader.sleep(name: String): Sleep = inner(name).run {
    when (text("kind")) {
        "minutes" -> Sleep.Minutes(ms("endsAtMs"))
        "endOfChapter" -> orNull("chapter") { count(it).toInt() }?.let { Sleep.EndOfLater(it) } ?: Sleep.EndOfChapter
        else -> bad("kind")
    }
}

/** Throws [Unusable]. */
internal fun sliceOf(from: Reader): Slice = from.run {
    val slice = Slice(id("fileId"), count("at"), count("size"), orNull("packed") { count(it) }, count("of"))
    if (slice.at + (slice.packed ?: slice.size) > slice.of) bad("at")
    slice
}

private fun Uneven.toJson(): JSONObject =
    JSONObject().put("durationMs", durationMs).put("guessMs", guessMs).put("at", JSONArray(at))

/** Throws [Unusable]. */
internal fun unevenOf(from: Reader): Uneven = from.run {
    val shares = json.opt("at") as? JSONArray ?: bad("at")
    val at = (0 until shares.length()).map { i -> (shares.opt(i) as? Number)?.toDouble()?.takeIf { it in 0.0..1.0 } ?: bad("at") }
    if (at != at.sorted()) bad("at")
    Uneven(ms("durationMs"), ms("guessMs"), at).also { if (it.durationMs <= 0 || it.guessMs <= 0) bad("durationMs") }
}

/** Throws [Unusable]. A field that isn't known is left out: it can't matter to this version. */
fun handoffOf(json: JSONObject): Handoff = Reader(json).run {
    if (number("v") != 1.0) bad("v")
    val book = inner("book").run {
        val slices = mutableMapOf<String, Slice>()
        val uneven = mutableMapOf<String, Uneven>()
        HandedBook(
            id = id("id"),
            title = text("title"),
            author = text("author"),
            files = BookParts(
                list("parts") {
                    orNull("inside") { slices[id("fileId")] = sliceOf(inner(it)) }
                    orNull("uneven") { uneven[id("fileId")] = unevenOf(inner(it)) }
                    Part(id("fileId"), ms("durationMs"))
                }.ifEmpty { bad("parts") },
                flag("read"),
                whole = orNull("whole") { flag(it) } ?: true,
            ),
            chapters = list("chapters") { Chapter(text("title"), ms("startMs"), ms("endMs")) },
            narration = orNull("narration") { id(it) },
            slices = slices,
            uneven = uneven,
            fromMs = orNull("fromMs") { ms(it) },
            toMs = orNull("toMs") { ms(it) },
            // What an older Bard stored has none.
            scenes = orNull("scenes") { times(it) }.orEmpty(),
        )
    }
    Handoff(
        device = inner("device").run { Device(id("id"), text("name")) },
        book = book,
        record = orNull("record") { name ->
            // A place of another book would be written into this one's file.
            HandedRecord.of(inner(name).json)?.takeIf { it.record.bookId == book.id } ?: bad(name)
        },
        base = orNull("base") { id(it) },
        unsent = flag("unsent"),
        question = flag("question"),
        goTo = orNull("goTo") { name ->
            inner(name).run { ChosenPlace(text("partFileId"), ms("partOffsetMs"), ms("bookPositionMs"), count("n")) }
        },
        latestAt = orNull("latestAt") { text(it) },
        forgottenAt = orNull("forgottenAt") { count(it) },
        speed = speed("speed"),
        sleep = orNull("sleep") { sleep(it) },
        settings = inner("settings").run {
            HandedSettings(
                ms("skipBackMs"), ms("skipForwardMs"), flag("skipSilence"), flag("volumeBoost"),
                flag("followLastPosition"), flag("resumeAfterCall"), flag("pauseOnUnplug"),
                // What an older Bard stored has none.
                calmLoud = orNull("calmLoud") { flag(it) } ?: false,
                waitForScene = orNull("waitForScene") { flag(it) } ?: true,
            )
        },
        // What an older Bard stored has none.
        awake = orNull("awake") { name -> inner(name).run { Awake(spot("set"), spot("touched")) } },
    )
}

// These throw [Unusable] too. They read what [PlaceStore] wrote, so they refuse nothing for its value: odd
// ones can come from a record in Drive.

/** What an older Bard stored has no `shake`, no `bedtime` and no `lines`. */
internal fun phoneOf(from: Reader): PhoneSettings =
    from.run {
        PhoneSettings(
            flag("resumeAfterCall"), flag("pauseOnUnplug"), orNull("shake") { flag(it) } ?: true, orNull("bedtime") { bedtime(it) },
            orNull("lines") { flag(it) } ?: false,
        )
    }

private fun Reader.bedtime(name: String): Bedtime = inner(name).run {
    fun minuteOfDay(name: String) = count(name).also { if (it >= 24 * 60) bad(name) }.toInt()
    Bedtime(minuteOfDay("from"), minuteOfDay("to"), count("minutes").coerceIn(1, 24 * 60).toInt(), ms("notBeforeMs"))
}

private fun Reader.spot(name: String): FileSpot = inner(name).run { FileSpot(id("fileId"), ms("offsetMs")) }

internal fun keptOf(from: Reader): KeptPlace = from.run {
    KeptPlace(
        text("partFileId"), rounded("partOffsetMs"), rounded("bookPositionMs"), number("speed"), flag("finished"),
        text("listenedAt"), orNull("base") { id(it) },
    )
}

internal fun Reader.clearRecord(name: String): ProgressRecord =
    (parseRecord(inner(name).json.toString()) as? Parsed.Known)?.record ?: bad(name)
