package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Clock
import java.io.File
import java.io.IOException
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import org.json.JSONException
import org.json.JSONObject

/** Where the sound is: a file of the book, and the time in it. */
data class SoundAt(val book: String, val file: String, val ms: Long, val speed: Double)

/** See `Heard` in `core/stats/listening.ts`. */
data class Heard(
    val book: String,
    val file: String,
    val fromMs: Long,
    val toMs: Long,
    /** When it began, in ms since 1970. */
    val at: Long,
    /** Real time. */
    val tookMs: Double,
    val speed: Double,
) {
    fun toJson(): JSONObject = JSONObject().put("book", book).put("file", file).put("fromMs", fromMs).put("toMs", toMs)
        .put("at", at).put("tookMs", tookMs.roundToLong()).put("speed", speed)
}

private const val PIECE_MS = 60_000
private const val LEAST_MS = 3_000
private const val FASTEST = 4.0
private const val SLACK_MS = 2_000
private const val BACK_MS = 500

/**
 * Makes stretches of what the player reports (plan 8): `ListenRecorder` in `core/stats/listening.ts`, where the
 * reasons are. Both are tested with `apps/web/tests/fixtures/heard.json`.
 */
class ListenRecorder(private val give: (Heard) -> Unit) {
    private var now: Heard? = null
    private var last = 0L
    private var isRest = false

    /** [at]: where the sound is at this moment; null when there is none. */
    fun report(at: SoundAt?, nowMs: Long) {
        val cur = now
        if (cur != null && at != null && at.book == cur.book && at.file == cur.file) {
            val passed = max(0, nowMs - last)
            val moved = at.ms - cur.toMs
            if (moved >= -BACK_MS && moved <= passed * FASTEST + SLACK_MS) {
                val sound = max(0, moved) / at.speed + if (moved > 0) BACK_MS else 0
                val grown = cur.copy(toMs = max(cur.toMs, at.ms), tookMs = cur.tookMs + min(passed.toDouble(), sound), speed = at.speed)
                now = grown
                last = nowMs
                if (grown.tookMs < PIECE_MS) return
                end()
                return begin(at, nowMs, true)
            }
        }
        end()
        if (at != null) begin(at, nowMs, false)
    }

    private fun begin(at: SoundAt, nowMs: Long, rest: Boolean) {
        now = Heard(at.book, at.file, at.ms, at.ms, nowMs, 0.0, at.speed)
        last = nowMs
        isRest = rest
    }

    private fun end() {
        val cur = now ?: return
        now = null
        if (cur.toMs <= cur.fromMs || (cur.tookMs < LEAST_MS && !isRest)) return
        val seen = (cur.toMs - cur.fromMs) / cur.tookMs
        val speed = if (cur.tookMs >= LEAST_MS && abs(seen / cur.speed - 1) > 0.1) min(seen, FASTEST) else cur.speed
        give(cur.copy(speed = (speed * 100).roundToInt() / 100.0))
    }
}

/** Nobody hears so much without opening Bard: about a year. */
private const val MOST_BYTES = 4_000_000L

/**
 * Plan 8: what was heard while the screens didn't have the place, until the page takes it into the statistics. One line
 * for each stretch in [file], so that little is lost when Android ends the process. On the player's thread: a line a
 * minute, and one at each pause. What can't be written is left out, as the sound comes first.
 */
class HeardLog(private val file: File, private val playback: Playback, private val clock: Clock) : PlaybackListener {
    private var lastId = 0L
    private val recorder = ListenRecorder(::keep)

    override fun position(spot: Spot, atMs: Long) = look()
    override fun changed() = look()
    override fun accepted() = look()

    private fun look() {
        val shown = if (playback.hasSound && !playback.mayWebWrite()) playback.shown else null
        val part = shown?.run { first.files.parts.getOrNull(second.partIndex) }
        recorder.report(part?.let { SoundAt(shown.first.id, it.fileId, shown.second.offsetMs, playback.rate) }, clock.nowMs())
    }

    private fun keep(heard: Heard) {
        lastId = max(lastId + 1, clock.nowMs())
        try {
            if (file.length() > MOST_BYTES) return
            file.parentFile?.mkdirs()
            // The line break comes first too: a line that was cut off spoils only itself.
            file.appendText("\n" + heard.toJson().put("id", lastId) + "\n")
        } catch (_: IOException) {
            // The disk is full.
        }
    }

    private fun rows(): List<JSONObject> = try {
        if (!file.exists()) emptyList() else file.readLines().mapNotNull { line ->
            try {
                JSONObject(line).takeIf { it.getLong("id") > 0 }
            } catch (_: JSONException) {
                null
            }
        }
    } catch (_: IOException) {
        emptyList()
    }

    /** All there is, the oldest first; the last id of it is for [drop]. */
    fun all(): Pair<List<JSONObject>, Long> = rows().let { rows -> rows to (rows.maxOfOrNull { it.getLong("id") } ?: 0) }

    /** The page has it. */
    fun drop(upTo: Long) {
        val rest = rows().filter { it.getLong("id") > upTo }
        lastId = max(lastId, upTo)
        if (rest.isEmpty()) return clear()
        val next = File(file.path + ".new")
        next.writeText(rest.joinToString("") { "$it\n" })
        if (!next.renameTo(file)) throw IOException("not on disk")
    }

    /** Also when the listener signs out. */
    fun clear() {
        if (!file.delete() && file.exists()) throw IOException("not on disk")
    }
}
