package io.github.vshti.bard.along

import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONException
import org.json.JSONObject

/** The phone says something at least every [PULSE_MS]. Without that its Bard sleeps, or it is out of reach. */
private const val SILENT_MS = 10_000L

/** So long after a call that nobody took comes the next; the last one again and again. */
private val WAITS_MS = longArrayOf(3_000, 5_000, 10_000, 20_000)

/**
 * The e-reader's side: calls the phone for as long as a book is open there, and hands on what it says. [tell] gets each
 * line of the phone, and null when there is nobody at the other end any more. On the main thread.
 */
class Caller(
    private val scope: CoroutineScope,
    private val silentMs: Long = SILENT_MS,
    private val waitsMs: LongArray = WAITS_MS,
    private val tell: (JSONObject?) -> Unit,
) {
    private var calls: Job? = null
    private var out: Channel<String>? = null

    /** [reach] gets a way to the phone, or throws. It takes some seconds when the phone isn't near. */
    fun start(reach: suspend () -> Wire) {
        stop()
        calls = scope.launch {
            var tries = 0
            while (true) {
                if (talk(reach)) tries = 0
                delay(waitsMs[minOf(tries++, waitsMs.lastIndex)])
            }
        }
    }

    fun stop() {
        calls?.cancel()
        calls = null
        out = null
    }

    /** False when nobody is there to hear it. */
    fun ask(what: JSONObject): Boolean = out?.trySend(what.toString())?.isSuccess == true

    /** True when the phone said something. */
    private suspend fun talk(reach: suspend () -> Wire): Boolean {
        var heard = false
        // Unlike a place, a wish must not get lost to the next.
        val asks = Channel<String>(16)
        try {
            val wire = reach()
            converse(wire, asks, silentMs) { line ->
                val said = try {
                    JSONObject(line)
                } catch (_: JSONException) {
                    return@converse
                }
                heard = true
                out = asks
                tell(said)
            }
        } catch (_: IOException) {
        } catch (_: SecurityException) {
        } catch (_: TimeoutCancellationException) {
        } finally {
            if (out === asks) out = null
        }
        if (heard) tell(null)
        return heard
    }
}
