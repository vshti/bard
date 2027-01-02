package io.github.vshti.bard.voice

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.min

/** What somebody may say to Bard. */
sealed interface Ask {
    data object Mark : Ask
    data object Play : Ask
    data object Pause : Ask

    /** It was nothing after all. */
    data object Nothing : Ask

    /** In the direction of [ms]; null is as far as the listener has set. */
    data class Skip(val forward: Boolean, val ms: Long?) : Ask
    data class Sleep(val minutes: Int) : Ask
    data object SleepAtChapterEnd : Ask
    data object NoSleep : Ask

    /** "Sleep" alone. */
    data object SleepHowLong : Ask

    /** [index] in the titles that were given; null for one that isn't among them. */
    data class Start(val index: Int?, val said: String) : Ask
}

private const val SECOND = 1_000L
private const val MINUTE = 60 * SECOND
private const val HOUR = 60 * MINUTE
private const val MOST_SLEEP_MINUTES = 12 * 60

private val SMALL = listOf(
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
    "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
).withIndex().associate { (n, word) -> word to n.toDouble() } + mapOf("a" to 1.0, "an" to 1.0, "couple" to 2.0)
private val TENS = listOf("twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety")
    .withIndex().associate { (n, word) -> word to (n + 2) * 10.0 }

/** What a number before a unit sounds like: "go back to minutes". */
private val SOUNDS_LIKE = mapOf("to" to 2.0, "too" to 2.0, "for" to 4.0, "won" to 1.0, "tree" to 3.0, "ate" to 8.0)

private fun unitOf(word: String): Long? = when (word) {
    "second", "seconds", "sec", "secs", "s" -> SECOND
    "minute", "minutes", "min", "mins", "m" -> MINUTE
    "hour", "hours", "hr", "hrs", "h" -> HOUR
    else -> null
}

private fun wordsOf(text: String): List<String> = text.lowercase()
    .replace(Regex("(\\d)([a-z])"), "$1 $2").replace("½", " half ").replace("1/2", " half ")
    .replace(Regex("['’]"), "").replace(Regex("[^\\p{L}\\p{N}.]+"), " ").replace(Regex("\\.(?!\\d)"), " ")
    .split(' ').filter { it.isNotEmpty() }

/** The time that is said in [words], such as "an hour and a half". [bare] is the unit of a number without one. */
internal fun timeIn(words: List<String>, bare: Long): Long? {
    var sum = 0.0
    var isSaid = false
    var number: Double? = null
    var unit = 0L
    for ((i, word) in words.withIndex()) {
        val next = words.getOrNull(i + 1)
        val its = unitOf(word)
        when {
            its != null -> {
                // "a minute" has its number, and "minutes" alone has none.
                sum += (number ?: continue) * its
                isSaid = true
                unit = its
                number = null
            }
            word == "half" || word == "quarter" || word == "quarters" -> {
                val part = if (word == "half") 0.5 else 0.25
                val isAfter = words.getOrNull(i - 2) == "and" || words.getOrNull(i - 1) == "and"
                when {
                    word == "quarters" -> number = (number ?: 1.0) * part
                    isAfter && number == null && unit > 0 && next?.let(::unitOf) == null -> sum += part * unit
                    isAfter && number != null -> number += part
                    else -> number = part
                }
            }
            (word == "a" || word == "an") && (number != null || next == "half" || next == "quarter") -> Unit
            (word == "a" || word == "an") && next != "couple" && next?.let(::unitOf) == null -> Unit
            word.toDoubleOrNull() != null -> number = word.toDouble()
            word in TENS -> number = TENS[word]
            word in SMALL -> number = if (number != null && number >= 20 && number % 10 == 0.0 && SMALL.getValue(word) < 10 && word != "a") number + SMALL.getValue(word) else SMALL[word]
            number == null && word in SOUNDS_LIKE && next?.let(::unitOf) != null -> number = SOUNDS_LIKE[word]
        }
    }
    if (number != null && !isSaid) {
        sum = number * bare
        isSaid = true
    }
    return if (isSaid && sum > 0 && sum < 1_000 * HOUR) sum.toLong() else null
}

private val BEGINS = listOf(
    "continue reading", "continue listening to", "continue with", "continue", "resume", "listen to", "start reading", "start", "play", "open", "read",
    "switch to", "put on", "carry on with", "go on with",
).map { it.split(' ') }
private val EMPTY_WORDS = setOf("the", "a", "an", "of", "and", "my", "book", "audiobook", "ebook", "please", "by", "in", "to", "listening", "reading", "playing", "it", "on", "again", "bard")

/** What comes after "continue" and the like. */
private fun afterBegin(words: List<String>): List<String>? =
    BEGINS.firstOrNull { words.size >= it.size && words.subList(0, it.size) == it }?.let { words.drop(it.size) }

private fun changes(one: String, two: String): Int {
    var row = IntArray(two.length + 1) { it }
    for (i in one.indices) {
        val next = IntArray(two.length + 1).also { it[0] = i + 1 }
        for (j in two.indices) next[j + 1] = min(min(next[j], row[j + 1]) + 1, row[j] + if (one[i] == two[j]) 0 else 1)
        row = next
    }
    return row[two.length]
}

private fun sounds(one: String, two: String): Boolean = one == two || min(one.length, two.length) >= 4 && changes(one, two) <= maxOf(one.length, two.length) / 4 + 1

/** Which title is meant. The first of those that fit as well, and nobody's guess when only little of it fits. */
internal fun titleMeant(said: List<String>, titles: List<String>): Int? {
    val asked = said.filter { it !in EMPTY_WORDS }.ifEmpty { return null }
    val letters = asked.sumOf { it.length }
    val fits = titles.map { title ->
        val own = wordsOf(title)
        val found = asked.filter { word -> own.any { sounds(word, it) } }.sumOf { it.length }.toDouble() / letters
        // Of two books of a series, the one that is named whole.
        val whole = own.filter { it !in EMPTY_WORDS }.let { all -> if (all.isEmpty()) 0.0 else all.count { word -> asked.any { sounds(it, word) } }.toDouble() / all.size }
        if (found >= 0.6) found + whole / 10 else 0.0
    }
    val best = fits.maxOrNull()?.takeIf { it > 0 } ?: return null
    return fits.indexOfFirst { abs(it - best) < 1e-9 }
}

private fun List<String>.hasAny(vararg words: String) = words.any { it in this }

private fun askIn(text: String, titles: List<String>): Ask? {
    val words = wordsOf(text).let { if (it.firstOrNull() in listOf("bard", "hey", "ok", "okay", "please")) it.drop(1) else it }
    if (words.isEmpty()) return null
    val joined = words.joinToString(" ")
    val named = afterBegin(words)
    // First, as a title may have any word in it: "The Big Sleep".
    named?.let { rest -> titleMeant(rest, titles)?.let { return Ask.Start(it, rest.joinToString(" ")) } }

    if ("bookmark" in joined || "book mark" in joined || ("mark" in words && words.hasAny("this", "here", "it", "place", "spot"))) return Ask.Mark

    val isTimer = words.hasAny("sleep", "asleep", "timer")
    val minutes = timeIn(words, MINUTE)?.let { ceil(it / MINUTE.toDouble()).toInt().coerceIn(1, MOST_SLEEP_MINUTES) }
    val ends = words.hasAny("stop", "pause", "off", "end", "quit")
    val isLater = words.hasAny("in", "after", "at", "for")
    if (isTimer || ends && isLater && (minutes != null || "chapter" in words)) {
        return when {
            minutes != null -> Ask.Sleep(minutes)
            "chapter" in words -> Ask.SleepAtChapterEnd
            words.hasAny("cancel", "off", "no", "remove", "stop", "clear", "end", "without", "dont") -> Ask.NoSleep
            else -> Ask.SleepHowLong
        }
    }

    if (words.hasAny("back", "backward", "backwards", "rewind", "repeat") || joined in listOf("what", "again", "say again", "say that again", "what did they say", "what did she say", "what did he say", "what was that")) {
        return Ask.Skip(forward = false, timeIn(words, SECOND))
    }
    if (words.hasAny("forward", "forwards", "ahead", "skip")) return Ask.Skip(forward = true, timeIn(words, SECOND))

    if (joined in listOf("never mind", "nevermind", "nothing", "cancel", "forget it", "no")) return Ask.Nothing
    if (named != null) return if (named.all { it in EMPTY_WORDS }) Ask.Play else Ask.Start(null, named.joinToString(" "))
    if (joined in listOf("carry on", "go on", "keep going", "go")) return Ask.Play
    if (words.hasAny("pause", "stop", "wait", "quiet")) return Ask.Pause
    return null
}

/** What was asked. [heard]: what it may have been, the likeliest first. [titles]: of the books that can be started, the last one first. */
fun askOf(heard: List<String>, titles: List<String>): Ask? {
    val asks = heard.mapNotNull { askIn(it, titles) }
    // A book that exists is likelier meant than one that doesn't.
    return asks.firstOrNull { it !is Ask.Start || it.index != null } ?: asks.firstOrNull()
}

/** For the one that listens: words to expect. */
val EXPECTED = listOf(
    "bookmark", "sleep in 30 minutes", "sleep at the end of the chapter", "cancel the sleep timer", "go back two minutes", "go back 30 seconds",
    "skip ahead one minute", "continue", "pause", "never mind",
)
