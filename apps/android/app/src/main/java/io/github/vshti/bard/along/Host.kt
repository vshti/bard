package io.github.vshti.bard.along

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope

/** Nobody holds more e-readers. */
private const val MOST_EARS = 3
private const val AGAIN_MS = 5_000L

/** Waits for a device that calls. */
interface Door {
    /** Waits on its thread. Throws IOException once it is closed, or can't be open. */
    fun next(): Wire
    fun close()
}

/**
 * The phone's side of reading along: as long as it is [open], a paired device can call and hears from the [teller]
 * where the voice is. Waiting for one costs nothing; the phone never calls itself, as that would get in the way of the
 * sound to its headphones. On the player's thread.
 */
class Host(private val teller: Teller, private val scope: CoroutineScope, private val doorOf: () -> Door) {
    private var waits: Job? = null
    private var talks = 0

    fun open(on: Boolean) {
        if (on == (waits?.isActive == true)) return
        waits?.cancel()
        waits = if (on) scope.launch { wait() } else null
    }

    private suspend fun wait(): Unit = supervisorScope {
        while (true) {
            var door: Door? = null
            try {
                door = doorOf()
                while (true) {
                    val wire = waiting(door::close) { door.next() }
                    if (talks < MOST_EARS) launch { talk(wire) } else wire.close()
                }
            } catch (_: IOException) {
                // Bluetooth went off, or is about to.
            } catch (_: SecurityException) {
                // The permission is gone, and with it soon this process.
            } finally {
                door?.close()
            }
            delay(AGAIN_MS)
        }
    }

    private suspend fun talk(wire: Wire) {
        // Only the last place counts for one who is slow to listen.
        val out = Channel<String>(Channel.CONFLATED)
        val ear: (String) -> Unit = { out.trySend(it) }
        talks++
        teller.add(ear)
        try {
            converse(wire, out, Long.MAX_VALUE, teller::asked)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // It went away. It calls again by itself.
        } finally {
            teller.remove(ear)
            talks--
        }
    }
}
