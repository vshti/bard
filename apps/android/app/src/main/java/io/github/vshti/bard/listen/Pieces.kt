package io.github.vshti.bard.listen

/** Seconds. Longer ones take more memory; in shorter ones fewer words are understood. */
private const val SHORTEST = 18
private const val LONGEST = 28

/** How the loudness is measured: windows a second, and how many are taken together. */
private const val WINDOWS = 100
private const val TOGETHER = 20

/** Seconds. A hole in a file longer than this is an error in its times. */
private const val LONGEST_GAP = 60

/** One channel of samples, from this moment of the file on. */
class Piece(val fromMs: Long, val rate: Int, val samples: FloatArray) {
    val toMs get() = fromMs + samples.size * 1000L / rate
}

/** Cuts sound into pieces that end where it is quiet, so that no word is cut in two. As `sound.rs` in the Windows app. */
class Pieces(private val rate: Int, fromMs: Long) {
    private var ahead = FloatArray((LONGEST + 2) * rate)
    private var count = 0

    /** The moment of the first of them, in samples. */
    private var at = fromMs * rate / 1000

    /** What was decoded, and when it is heard. */
    fun add(sound: FloatArray, length: Int, ms: Double) {
        val start = Math.round(ms * rate / 1000)
        // What is decoded after a jump begins before the moment that was wanted.
        val skipped = if (count == 0 && start < at) minOf(at - start, length.toLong()).toInt() else 0
        if (skipped == length) return
        val gap = start - (at + count)
        // Silence takes the place of what is damaged.
        if (gap > rate / 20 && gap < LONGEST_GAP.toLong() * rate) {
            need(gap.toInt())
            ahead.fill(0f, count, count + gap.toInt())
            count += gap.toInt()
        }
        need(length - skipped)
        sound.copyInto(ahead, count, skipped, length)
        count += length - skipped
    }
    private fun need(more: Int) {
        if (count + more > ahead.size) ahead = ahead.copyOf(maxOf(count + more, ahead.size * 2))
    }

    /** Null: more has to come first, or with [isOver] that was all. */
    fun next(isOver: Boolean): Piece? {
        val most = LONGEST * rate
        if (count == 0 || count < most && !isOver) return null
        val end = if (count < most) count else quietest()
        val piece = Piece(at * 1000 / rate, rate, ahead.copyOf(end))
        ahead.copyInto(ahead, 0, end, count)
        count -= end
        at += end
        return piece
    }

    private fun quietest(): Int {
        val window = rate / WINDOWS
        val loud = FloatArray((LONGEST - SHORTEST) * rate / window) { w ->
            var sum = 0f
            for (i in 0 until window) ahead[SHORTEST * rate + w * window + i].let { sum += it * it }
            sum
        }
        val best = (0..loud.size - TOGETHER).minBy { from -> (from until from + TOGETHER).fold(0f) { sum, i -> sum + loud[i] } }
        return SHORTEST * rate + (best + TOGETHER / 2) * window
    }
}
