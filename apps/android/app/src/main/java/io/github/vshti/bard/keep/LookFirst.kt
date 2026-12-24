package io.github.vshti.bard.keep

import io.github.vshti.bard.drive.AppFiles
import io.github.vshti.bard.drive.Remote
import io.github.vshti.bard.place.ConflictEntry
import io.github.vshti.bard.place.PendingOpenResult
import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.entryOf
import io.github.vshti.bard.place.findPlace
import io.github.vshti.bard.place.listenedAtOf
import io.github.vshti.bard.place.pickLatest
import io.github.vshti.bard.place.placesIn
import io.github.vshti.bard.place.samePlace
import io.github.vshti.bard.place.timeOf
import io.github.vshti.bard.place.timesIn
import java.util.concurrent.atomic.AtomicReference

/** How long Play waits for a look in Drive, with the token and all. */
const val LOOK_MS = 2_000L

/** After a longer pause, Play wants a look in Drive no older than this. */
private const val FRESH_MS = 60_000L

/**
 * Whether Play looks in Drive first, as `looksBeforePlay` in `controller.ts` does. [pausedAtMs] and
 * [lookedAtMs], when Drive last answered, are dates; null is long ago. So is one still to come, as the date
 * can be set back. Without any place there is nothing that a short pause could say.
 */
fun looksFirst(state: Stored?, nowMs: Long, pausedAtMs: Long?, lookedAtMs: Long?): Boolean {
    val handoff = state?.handoff ?: return false
    fun isRecent(ms: Long?) = ms != null && nowMs - ms in 0..FRESH_MS
    if (handoff.question || !handoff.settings.followLastPosition || isRecent(lookedAtMs)) return false
    return state.place == null || !isRecent(pausedAtMs)
}

/** What a look came to. After all but [Move], Play goes on from here. */
sealed interface Look {
    /** There is no newer listening more than 30 s away. */
    data object Stay : Look

    /** Native has moved to the place [to], one of those in [record], which Drive has as [version]. */
    data class Move(val to: ConflictEntry, val record: ProgressRecord, val version: String) : Look

    /** There is something that only the screens can settle. Nothing is sent until the next hand-off. */
    data object Leave : Look

    /** Drive did not answer, or too late, or it no longer matters. Nothing has changed. */
    data object NoAnswer : Look
}

/** One look. Its answer and its end can come at the same moment, from two threads: the first one counts. */
class LookTurn {
    private val decided = AtomicReference<Look>()

    /** What a [Look.Move] changed. */
    internal var change: Pair<Stored, Stored>? = null

    internal fun take(found: Look): Boolean = decided.compareAndSet(null, found)

    /** From now on an answer changes nothing any more. Returns what it had come to before. */
    fun end(): Look {
        decided.compareAndSet(null, Look.NoAnswer)
        return decided.get()
    }
}

/** Looks in Drive for newer listening before a late Play, and goes there. */
class LookFirst(private val store: PlaceStore, private val files: AppFiles, private val ownership: Ownership) {
    /** It takes as long as Drive does. [LookTurn.end] is what limits it. */
    suspend fun lookFirst(turn: LookTurn = LookTurn()): Look {
        while (true) {
            if (!store.read()) return Look.NoAnswer
            val asked = store.state
            val book = asked.handoff?.book ?: return Look.NoAnswer
            val found = files.read(book.fileName)
            if (found == Remote.Unreachable) return Look.NoAnswer
            decide(turn, asked, found)?.let { return it }
        }
    }

    /** Weighs the answer against what native has now, and does what follows, as one step. Null: Drive has to be read again. */
    private fun decide(turn: LookTurn, asked: Stored, found: Remote): Look? = synchronized(store) {
        val now = store.state
        if (ownership.owner != Owner.Native || now.handoff !== asked.handoff || now.goTo != null) return Look.NoAnswer
        // Native wrote meanwhile, and the answer may be from before that.
        if (now.base != asked.base) return null
        val look = weigh(now, found)
        if (!turn.take(look)) return Look.NoAnswer
        if (look is Look.Move) {
            ownership.move(look.record, look.version, look.to, look.to.deviceName)
            turn.change = now to store.state
        } else {
            store.saw(if (found is Remote.Found) timesIn(found.text) else emptyList(), stops = look == Look.Leave)
        }
        look
    }

    /** The listener paused or went elsewhere just when [turn] had moved. */
    fun undo(turn: LookTurn) {
        turn.change?.let { (before, after) -> store.unmove(before, after) }
    }
}

/** What [found] means for a phone that stands at [Stored.place]. The web app decides the same in `settleOnce`. */
private fun weigh(state: Stored, found: Remote): Look {
    val handoff = state.handoff!!
    if (found !is Remote.Found || found.version == state.base) return Look.Stay
    val book = handoff.book.files
    val record = recordIn(found.text, handoff.book.id) ?: return Look.Leave
    val here = state.here
    val latest = pickLatest(questionOf(record, here, handoff.device.id), handoff.device.id, book).latest
    if (latest.partFileId == "") return Look.Stay // only marked, never listened to

    val chosen = handoff.goTo?.takeIf { state.followed }
    if (chosen != null && (here == null || !samePlace(here, chosen, book))) {
        // Chosen after all that was known then. What came since can be from before the choice, or after it.
        val knownMs = (listOfNotNull(handoff.latestAt?.let(::timeOf)) + handoff.record?.record?.let(::timesIn).orEmpty()).maxOrNull()
        val isOld = knownMs != null && timeOf(latest.listenedAt) <= knownMs
        return if (isOld || samePlace(latest, chosen, book)) Look.Stay else Look.Leave
    }
    if (here != null && (timeOf(latest.listenedAt) <= timeOf(listenedAtOf(here)) || samePlace(latest, here, book))) return Look.Stay
    // Without the file, or the time in it, native would have to guess.
    if (latest.partOffsetMs == null || findPlace(latest, book.parts).gone) return Look.Leave
    return Look.Move(latest, record, found.version)
}

/** The question the web app's `SyncEngine.weigh` would ask, with this device's listening that Drive lacks in it. */
private fun questionOf(record: ProgressRecord, here: ProgressRecord?, deviceId: String): PendingOpenResult {
    if (record.pendingConflict.isNullOrEmpty()) return PendingOpenResult.OtherDevice(here, record)
    val places = placesIn(record)
    val isUnsent = here?.deviceId == deviceId &&
        places.none { it.deviceId == deviceId && timeOf(it.listenedAt) >= timeOf(listenedAtOf(here)) }
    return PendingOpenResult.Conflict(if (isUnsent) places + entryOf(here!!) else places)
}
