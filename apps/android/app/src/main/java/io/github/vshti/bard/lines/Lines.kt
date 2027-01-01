package io.github.vshti.bard.lines

import io.github.vshti.bard.keep.Reader
import io.github.vshti.bard.keep.Unusable
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** The last row is what is said now, those above it came before. [untilMs]: when the next one begins in the same file, if there is one. */
data class Said(val rows: List<String>, val untilMs: Long?)

/**
 * The words of one book with their times, for where there is no page to ask: of a narrated ebook, or of an audiobook
 * that is written down. `lockLines.ts` writes them. A sentence is often longer than a row, so it comes in several,
 * each at the share of the time that its letters have: nobody knows better.
 */
class Lines private constructor(val book: String, val key: String, private val files: List<InFile>) {
    /** [toMs]: from there on nobody has listened yet. Null: it is whole. */
    private class InFile(val id: String, val toMs: Long?, val begin: LongArray, val end: LongArray, val text: List<String>)

    /** Null where there are no words: nothing is better than old ones. At most [count] rows of [most] letters. */
    fun at(fileId: String, ms: Long, count: Int, most: Int): Said? {
        val f = files.indexOfFirst { it.id == fileId }
        val file = files.getOrNull(f)?.takeIf { it.text.isNotEmpty() && (it.toMs == null || ms <= it.toMs) } ?: return null
        // In a pause what was said last; before the first words nothing was.
        val i = file.begin.binarySearch(ms).let { if (it >= 0) it else -it - 2 }
        if (i < 0) return null
        val rows = rowsOf(file.text[i], most)
        val letters = rows.sumOf { it.length }.coerceAtLeast(1)
        val length = (file.end[i] - file.begin[i]).coerceAtLeast(0)
        var before = 0
        val begins = rows.map { row -> (file.begin[i] + length * before / letters).also { before += row.length } }
        val now = begins.indexOfLast { it <= ms }.coerceAtLeast(0)

        val said = ArrayDeque(rows.subList(0, now + 1))
        var (inFile, line) = f to i - 1
        while (said.size < count) {
            if (line < 0) {
                if (--inFile < 0) break
                line = files[inFile].text.lastIndex
                continue
            }
            rowsOf(files[inFile].text[line--], most).asReversed().forEach(said::addFirst)
        }
        return Said(said.takeLast(count), begins.getOrNull(now + 1) ?: file.begin.getOrNull(i + 1))
    }

    companion object {
        /** Throws [Unusable]. */
        fun of(text: String): Lines = try {
            Reader(JSONObject(text)).run {
                if (number("v") != 1.0) bad("v")
                Lines(id("book"), id("key"), list("files") {
                    val (begin, end) = numbers("begin") to numbers("end")
                    val words = json.opt("text") as? JSONArray ?: bad("text")
                    val said = List(words.length()) { words.opt(it) as? String ?: bad("text") }
                    if (begin.size != said.size || end.size != said.size) bad("text")
                    // A line is looked up by its time.
                    for (i in 1 until begin.size) if (begin[i] < begin[i - 1]) bad("begin")
                    InFile(id("id"), if (json.isNull("toMs")) null else rounded("toMs"), begin, end, said)
                })
            }
        } catch (_: JSONException) {
            throw Unusable("lines")
        }

        private fun Reader.numbers(name: String): LongArray {
            val all = json.opt(name) as? JSONArray ?: bad(name)
            return LongArray(all.length()) { (all.opt(it) as? Number ?: bad(name)).toLong() }
        }
    }
}

/** As few rows as it takes, and all about as long: a last one of one word would be gone at once. */
fun rowsOf(text: String, most: Int): List<String> {
    val words = text.split(' ').filter { it.isNotEmpty() }.flatMap { it.chunked(most) }
    if (words.isEmpty()) return listOf("")
    val least = wrap(words, most)
    return (text.length / least.size..most).firstNotNullOfOrNull { width -> wrap(words, width).takeIf { it.size == least.size } } ?: least
}

private fun wrap(words: List<String>, width: Int): List<String> {
    val rows = mutableListOf(StringBuilder(words.first()))
    for (word in words.drop(1)) {
        if (rows.last().length + 1 + word.length <= width) rows.last().append(' ').append(word) else rows += StringBuilder(word)
    }
    return rows.map { it.toString() }
}
