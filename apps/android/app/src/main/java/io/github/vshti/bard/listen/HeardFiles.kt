package io.github.vshti.bard.listen

import java.io.File
import java.io.IOException
import org.json.JSONArray
import org.json.JSONException

/** A file of an audiobook, to be heard from [fromMs] on. */
class ToHear(val bookId: String, val title: String, val fileId: String, val size: Long, val fromMs: Long)

/** [words] are the page's: the moment, the word, how sure. They begin at [fromMs] or later. */
class HeardPiece(val fromMs: Long, val toMs: Long, val words: JSONArray)

/**
 * What was heard, by file, in [home]: Android halts the page a minute after the screen goes off, so that it can take it
 * only later. A line for each piece, and the last one of a file says that this was all.
 */
class HeardFiles(private val home: File) {
    class Heard(val pieces: List<HeardPiece>, val isWhole: Boolean)

    private fun fileOf(file: ToHear) = File(home, "${file.fileId}-${file.size}")

    /** From [ToHear.fromMs] on. What doesn't reach to there, or begins after it, is of no use and goes. */
    fun of(file: ToHear): Heard {
        val at = fileOf(file)
        val pieces = mutableListOf<HeardPiece>()
        var isWhole = false
        var good = 0L
        val text = try { at.readBytes() } catch (_: IOException) { return Heard(emptyList(), false) }
        var from = 0
        while (!isWhole) {
            // The last one is there only in part when Bard was ended meanwhile.
            val end = (from until text.size).firstOrNull { text[it] == '\n'.code.toByte() } ?: break
            try {
                val line = JSONArray(String(text, from, end - from))
                if (line.length() == 0) isWhole = true else pieces += HeardPiece(line.getLong(0), line.getLong(1), line.getJSONArray(2))
            } catch (_: JSONException) {
                break
            }
            from = end + 1
            good = from.toLong()
        }
        val begins = pieces.firstOrNull()?.fromMs ?: file.fromMs
        val ends = pieces.lastOrNull()?.toMs ?: file.fromMs
        if (begins > file.fromMs || ends < file.fromMs) {
            at.delete()
            return Heard(emptyList(), false)
        }
        if (good < text.size) java.io.RandomAccessFile(at, "rw").use { it.setLength(good) }
        return Heard(pieces.filter { it.toMs > file.fromMs }.map { it.from(file.fromMs) }, isWhole)
    }

    private fun HeardPiece.from(ms: Long): HeardPiece =
        if (fromMs >= ms) this
        else HeardPiece(ms, toMs, JSONArray().also { those -> for (i in 0 until words.length()) words.getJSONArray(i).let { if (it.getLong(0) >= ms) those.put(it) } })

    fun add(file: ToHear, piece: HeardPiece) = write(file, JSONArray().put(piece.fromMs).put(piece.toMs).put(piece.words))
    fun end(file: ToHear) = write(file, JSONArray())
    private fun write(file: ToHear, line: JSONArray) {
        home.mkdirs()
        fileOf(file).appendText("$line\n")
    }

    fun clear() {
        home.deleteRecursively()
    }
}
