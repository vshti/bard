package io.github.vshti.bard.listen

import kotlin.math.roundToInt

/** A word, and when it begins in the piece. */
data class Word(val ms: Int, val text: String)

/** A word is over by then, and a stretch without one that is this long is worth another try. */
private const val WORD_MS = 800
private const val HOLE_MS = 3_000
private const val AROUND_MS = 500

/** The model's parts of words, put together. One that begins with a space begins a word. */
fun wordsOf(tokens: Array<String>, seconds: FloatArray): List<Word> {
    val words = mutableListOf<Pair<Int, StringBuilder>>()
    tokens.forEachIndexed { i, token ->
        val part = token.trimStart(' ', '▁')
        if (words.isEmpty() || part.length < token.length) {
            words += (seconds.getOrElse(i) { 0f }.coerceAtLeast(0f) * 1000).roundToInt() to StringBuilder()
        }
        words.last().second.append(part)
    }
    return words.filter { it.second.isNotEmpty() }.map { (ms, text) -> Word(ms, text.toString()) }
}

/**
 * The model now and then leaves out a whole sentence, most often the first. Where nothing was understood for a while, it
 * hears that stretch once more, by itself. As `ear.rs` in the Windows app.
 */
fun withoutHoles(samples: FloatArray, rate: Int, listen: (FloatArray) -> List<Word>): List<Word> {
    val words = listen(samples)
    val end = (samples.size * 1000L / rate).toInt()
    val begins = words.map { it.ms } + end
    val ends = listOf(0) + words.map { minOf(it.ms + WORD_MS, end) }
    val holes = ends.zip(begins).filter { (from, to) -> to - from >= HOLE_MS && to - from < end }
    val more = holes.flatMap { (from, to) ->
        // A little more on both sides, so that no word is cut in two; what lies there is known already.
        val first = maxOf(0, from - AROUND_MS)
        fun at(ms: Int) = (ms.toLong() * rate / 1000).toInt()
        listen(samples.copyOfRange(at(first), minOf(at(to + AROUND_MS), samples.size)))
            .map { it.copy(ms = first + it.ms) }.filter { it.ms >= from && it.ms < to - AROUND_MS / 2 }
    }
    return (words + more).sortedBy { it.ms }
}
