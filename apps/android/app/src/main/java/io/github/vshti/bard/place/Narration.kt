package io.github.vshti.bard.place

import io.github.vshti.bard.keep.Reader
import io.github.vshti.bard.keep.Unusable
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** One character of an ebook's text, on the time scale of places. */
const val UNIT_MS = 60L

/** A skip goes no further than this from where it was meant to, as some narrations only mark whole paragraphs. */
private const val MOST_TO_SENTENCE_MS = 20_000L

/** Without this, `E!…` is a place in the sound of an ebook. */
private val TEXT_FILE = Regex("""\.(?:xhtml|html?|xml|svg)$""", RegexOption.IGNORE_CASE)

/** The place of a sentence, in one of the two forms. */
private data class InBook(
    override val partFileId: String,
    override val partOffsetMs: Long,
    override val bookPositionMs: Long,
) : Place

/**
 * The narration inside an ebook: where each sentence is in the text and in the sound. The rules are those of the web
 * app's `core/reading/narration.ts`, and `narration-place.json` holds the cases both must pass.
 *
 * A place that is read has a chapter's file and the time in it; one that is heard has a sound's file. The time in the
 * book is that of the text in both.
 */
class Narration private constructor(
    /** Which version of the book this is of. */
    val key: String,
    /** The chapters as files. */
    private val text: List<Part>,
    /** The names of the sounds, as the hand-off has them. */
    val files: List<String>,
    private val chapter: IntArray,
    private val from: IntArray,
    private val file: IntArray,
    private val begin: IntArray,
) {
    /** By file: its sentences, in the order of time. */
    private val inFile: List<IntArray> = files.indices.map { f -> chapter.indices.filter { file[it] == f }.toIntArray() }

    /** All of them, in the order of the text. */
    private val inText: IntArray = chapter.indices.sortedWith(compareBy({ chapter[it] }, { from[it] }, { it })).toIntArray()
    private val fileAt = files.withIndex().associate { (i, id) -> id to i }
    private val chapterAt = text.indices.reversed().associateBy { text[it].fileId }

    /** The files that places of two forms are compared in. */
    val textParts = BookParts(text, read = true)

    private fun placeInText(i: Int): Place {
        val offset = from[i] * UNIT_MS
        return InBook(text[chapter[i]].fileId, offset, bookMsAt(chapter[i], offset, text))
    }

    /** The same place as one of the text: where the sentence that is spoken then begins. Unchanged when it is one, or isn't in this book. */
    fun toText(p: Place): Place {
        val name = p.partFileId ?: return p
        if (!isHeard(name)) return p
        val at = fileAt[name] ?: return p
        val list = inFile[at]
        // A paired audiobook can have a file without any words of the book: then what was spoken last before it.
        if (list.isEmpty()) return placeInText(maxOf(0, file.indices.count { file[it] < at } - 1))
        val ms = p.partOffsetMs ?: 0
        // In a pause what was spoken last, before the first word that one.
        return placeInText(list[maxOf(0, countUntil(list) { begin[it] <= ms } - 1)])
    }

    private fun sentenceAt(p: Place): Int? {
        val name = p.partFileId ?: return null
        if (isHeard(name)) return null
        val at = chapterAt[name] ?: return null
        val unit = ((p.partOffsetMs ?: 0) + UNIT_MS / 2).floorDiv(UNIT_MS)
        return countUntil(inText) { chapter[it] < at || (chapter[it] == at && from[it] < unit) }
    }

    /** The same place as one of the sound: the first sentence from there on, or the last one of all. Unchanged when it is one, or isn't in this book. */
    fun toAudio(p: Place): Place {
        val i = inText[minOf(sentenceAt(p) ?: return p, inText.lastIndex)]
        return InBook(files[file[i]], begin[i].toLong(), placeInText(i).bookPositionMs)
    }

    /** Whether a page has nothing spoken from there on. */
    fun isAfter(p: Place): Boolean = sentenceAt(p) == inText.size

    /** The time in the text of a place in the sound, as a record holds it. */
    fun textMsOf(partFileId: String, offsetMs: Long): Long = toText(InBook(partFileId, offsetMs, 0)).bookPositionMs

    /** Where the sentence starts that is spoken then in a sound, or that was spoken last. 0 before the first one. */
    fun sentenceStart(partFileId: String, offsetMs: Long): Long {
        val list = fileAt[partFileId]?.let { inFile[it] } ?: return 0
        val next = countUntil(list) { begin[it] <= offsetMs }
        return if (next == 0) 0 else begin[list[next - 1]].toLong()
    }

    /** Where the next one starts, null after the last. */
    fun nextSentence(partFileId: String, offsetMs: Long): Long? {
        val list = fileAt[partFileId]?.let { inFile[it] } ?: return null
        return list.getOrNull(countUntil(list) { begin[it] <= offsetMs })?.let { begin[it].toLong() }
    }

    /** As `skipTo` in `narration.ts`: where a skip lands, so that no sentence is heard from its middle. [after]: null when it goes back. */
    fun skipTo(partFileId: String, toMs: Long, after: Long?): Long {
        val list = fileAt[partFileId]?.let { inFile[it] } ?: return toMs
        val next = countUntil(list) { begin[it] <= toMs }
        val start = list.getOrNull(next - 1)?.let { begin[it].toLong() }
        if (start != null && toMs - start <= MOST_TO_SENTENCE_MS && (after == null || start > after)) return start
        val later = if (after == null) null else list.getOrNull(next)?.let { begin[it].toLong() }
        return if (later != null && later - toMs <= MOST_TO_SENTENCE_MS) later else toMs
    }

    /** Where the last words in a sound begin. */
    fun lastWordsIn(partFileId: String): Long = fileAt[partFileId]?.let { inFile[it].lastOrNull() }?.let { begin[it].toLong() } ?: 0

    override fun equals(other: Any?) = other is Narration && other.key == key
    override fun hashCode() = key.hashCode()

    companion object {
        private fun isHeard(name: String) = name.indexOf('!') > 0 && !TEXT_FILE.containsMatchIn(name)

        /** As `bridge.ts` writes it. Throws [Unusable]. */
        fun of(text: String): Narration = try {
            Reader(JSONObject(text)).run {
                if (number("v") != 1.0) bad("v")
                val chapters = list("chapters") { Part(id("fileId"), count("units") * UNIT_MS) }.ifEmpty { bad("chapters") }
                val names = json.opt("files") as? JSONArray ?: bad("files")
                val files = (0 until names.length()).map { names.opt(it) as? String ?: bad("files") }
                val count = count("count").toInt()
                val bytes = try {
                    Base64.getDecoder().decode(text("rows"))
                } catch (_: IllegalArgumentException) {
                    bad("rows")
                }
                if (count < 1 || bytes.size.toLong() != count * 16L) bad("count")
                val numbers = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asIntBuffer()
                val (chapter, from, file, begin) = List(4) { IntArray(count).also { numbers.get(it) } }
                if (chapter.any { it !in chapters.indices }) bad("chapter")
                if (file.any { it !in files.indices }) bad("file")
                if (from.any { it < 0 }) bad("from")
                if (begin.any { it < 0 }) bad("begin")
                // A sentence is looked up by its time.
                val last = IntArray(files.size) { -1 }
                for (i in 0 until count) {
                    if (begin[i] < last[file[i]]) bad("begin")
                    last[file[i]] = begin[i]
                }
                Narration(id("key"), chapters, files, chapter, from, file, begin)
            }
        } catch (_: JSONException) {
            throw Unusable("narration")
        }
    }
}

/** How many from the start on pass, in a list whose passing ones all come first. */
private inline fun countUntil(list: IntArray, passes: (Int) -> Boolean): Int {
    var low = 0
    var high = list.size
    while (low < high) {
        val mid = (low + high) ushr 1
        if (passes(list[mid])) low = mid + 1 else high = mid
    }
    return low
}
