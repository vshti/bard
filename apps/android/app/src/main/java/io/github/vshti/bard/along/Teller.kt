package io.github.vshti.bard.along

import io.github.vshti.bard.keep.Clock
import io.github.vshti.bard.play.Playback
import io.github.vshti.bard.play.PlaybackListener
import io.github.vshti.bard.play.PlayState
import io.github.vshti.bard.play.Spot
import io.github.vshti.bard.play.Trouble
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONException
import org.json.JSONObject

/** While it plays the place is told so often; skipped silence makes it go faster than its speed. */
private const val TELL_EVERY_MS = 1_000L

/** Also when nothing happens, so that the other side knows that this one is still there. */
internal const val PULSE_MS = 3_000L

/** A jump, and no small step of the player's own clock. */
private const val JUMP_MS = 500L

/**
 * What the phone says of its player to a device that shows the page: `PhoneSpeech` in `platform/types.ts` has the
 * names. And what that device may ask for. On the player's thread, and as long as nobody listens it does nothing.
 */
class Teller(
    private val playback: Playback,
    private val clock: Clock,
    private val scope: CoroutineScope,
    /** The name of this device in the places that it writes. */
    private val deviceId: () -> String?,
) : PlaybackListener {
    private data class Said(val book: String, val file: String, val rate: Double, val plays: Boolean, val sounds: Boolean)

    private val ears = LinkedHashSet<(String) -> Unit>()
    private var last: Said? = null
    private var lastMs = 0L
    private var lastAtMs = 0L
    private var pulse: Job? = null

    /** [ear] hears how it stands now, and then what changes. */
    fun add(ear: (String) -> Unit) {
        val isFirst = ears.isEmpty()
        ears += ear
        look(always = true)
        if (isFirst) {
            playback.add(this)
            pulse = scope.launch {
                while (isActive) {
                    val left = lastAtMs + PULSE_MS - clock.elapsedMs()
                    if (left > 0) delay(left) else look(always = true)
                }
            }
        }
    }

    fun remove(ear: (String) -> Unit) {
        if (!ears.remove(ear) || ears.isNotEmpty()) return
        playback.remove(this)
        pulse?.cancel()
    }

    override fun position(spot: Spot, atMs: Long) = look()
    override fun state(state: PlayState, trouble: Trouble?) = look()
    override fun silence() = look()
    override fun changed() = look()

    private fun look(always: Boolean = false) {
        val shown = playback.shown
        val file = shown?.run { first.files.parts.getOrNull(second.partIndex)?.fileId }
        val now = file?.let { Said(shown.first.id, it, playback.rate, playback.wantsSound, playback.hasSound) }
        val ms = shown?.second?.offsetMs ?: 0
        val elapsed = clock.elapsedMs()
        val passed = elapsed - lastAtMs
        val expected = lastMs + if (last?.sounds == true) (passed * last!!.rate).toLong() else 0
        if (!always && now == last && abs(ms - expected) < JUMP_MS && (now?.sounds != true || passed < TELL_EVERY_MS)) return
        last = now
        lastMs = ms
        lastAtMs = elapsed
        val line = JSONObject().put("v", 1)
        if (now != null) {
            line.put("book", now.book).put("file", now.file).put("ms", ms).put("rate", now.rate)
                .put("plays", now.plays).put("sounds", now.sounds).put("device", deviceId() ?: "").put("at", clock.nowMs())
        }
        line.toString().let { text -> ears.toList().forEach { it(text) } }
    }

    /** What the other device asks for: Play, Pause, or a place in the book that is open here. Anything else is nothing. */
    fun asked(line: String) {
        val ask = try {
            JSONObject(line)
        } catch (_: JSONException) {
            return
        }
        val session = playback.session
        when (ask.optString("do")) {
            "pause" -> session.pause()
            "play" -> if (playback.shown?.first?.id == ask.optString("book")) session.play()
            "seek" -> {
                val ms = ask.optLong("ms", -1)
                if (ms >= 0) session.goTo(ask.optString("book"), ask.optString("file"), ms)
            }
        }
    }
}
