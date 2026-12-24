package io.github.vshti.bard.keep

import io.github.vshti.bard.drive.AppFiles
import io.github.vshti.bard.drive.Remote
import io.github.vshti.bard.drive.Written
import io.github.vshti.bard.place.Parsed
import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.isoOf
import io.github.vshti.bard.place.listenedAtOf
import io.github.vshti.bard.place.parseRecord
import io.github.vshti.bard.place.timesIn

enum class Sent {
    Written,

    /** The engine has to settle it: nothing more is sent for this book until the next hand-off. */
    Kept,

    /** Drive could not be reached, or the place is not on disk yet. [Retry] is set. */
    Later,

    /** There was nothing to send, or native may not send now. */
    Nothing,
}

/** Whether [RetryJob] is to run again after [sent]. While it runs, [Retry.set] changes nothing. */
fun runAgain(sent: Sent, state: Stored?): Boolean = sent == Sent.Later || state?.hasToSend == true

/** While playing, native sends at most this often. */
private const val PLAYING_EVERY_MS = 120_000L

/** Null also for the record of another book: that is not what belongs in this file. */
internal fun recordIn(text: String, bookId: String) =
    (parseRecord(text) as? Parsed.Known)?.record?.takeIf { it.bookId == bookId }

/** Sends the place to Drive, only over the version this phone knows. Everything else is left to the engine. */
class Sender(
    private val store: PlaceStore,
    private val files: AppFiles,
    private val ownership: Ownership,
    private val clock: Clock,
    private val retry: Retry,
) {
    @Volatile
    private var lastTryMs: Long? = null

    /**
     * On pause and stop, when native has taken over, and from [RetryJob].
     *
     * [retry] is set before anything is asked, as the process can end at any moment, and cancelled only once
     * there is nothing left to send. Both in the same turn, so that it follows the latest attempt.
     */
    suspend fun sendNow(): Sent {
        lastTryMs = clock.elapsedMs()
        return ownership.sending {
            val sent = attempt()
            val result = when {
                !store.flush() || sent == Sent.Later -> if (store.state.forgets) Sent.Nothing else Sent.Later
                else -> sent
            }
            if (result == Sent.Later || store.state.hasToSend) retry.set() else retry.cancel()
            result
        } ?: Sent.Nothing
    }

    /** After each save while playing; null when it is too soon to send. */
    suspend fun onPlayingTick(): Sent? {
        val last = lastTryMs
        return if (last == null || clock.elapsedMs() - last >= PLAYING_EVERY_MS) sendNow() else null
    }

    private suspend fun attempt(): Sent {
        if (!store.read()) return Sent.Later
        val moves = store.moves // first: one that comes in between counts
        val before = store.state
        if (before.forgets || !before.hasUnsent) return Sent.Nothing
        val book = before.handoff!!.book
        if (before.handoff.question || before.stopped) return Sent.Kept
        retry.set()

        // Always read first: also after a write whose answer got lost.
        val found = files.read(book.fileName)
        if (found == Remote.Unreachable) return Sent.Later
        val what = synchronized(store) {
            if (store.state.forgets) return Sent.Nothing // signed out meanwhile
            // Native has moved meanwhile, so this answer is about another version.
            if (store.state.base != before.base) return Sent.Later
            val inDrive = (found as? Remote.Found)?.let { recordIn(it.text, book.id) }
            if (found is Remote.Found) {
                store.saw(timesIn(found.text))
                inDrive?.let { notice(it, found.version) }
            }
            if (!store.state.hasUnsent) return Sent.Written
            next(store.state, found, inDrive)?.also(store::sending) ?: run {
                store.stop()
                return Sent.Kept
            }
        }
        // Asked just before the request: a look can have found something newer since [before], also when the move
        // to it was called off.
        fun mayWrite() = ownership.maySend() && store.moves == moves && store.state.run { sending == what && !stopped && !forgets }
        return when (val written = files.write(book.fileName, what.record.toJson(), ::mayWrite)) {
            is Written.Done -> {
                store.written(what, what.record, written.version)
                Sent.Written
            }
            Written.HeldBack -> Sent.Nothing
            Written.Unknown -> Sent.Later
        }
    }

    /**
     * An earlier write is in Drive after all when a place and its time are there: the one that was being
     * sent, the one still to be sent when that could not be stored, or the one handed over, as a write that
     * [Ownership.takeBack] cut off can arrive later.
     */
    private fun notice(inDrive: ProgressRecord, version: String) {
        val state = store.state
        if (version == state.base || !inDrive.pendingConflict.isNullOrEmpty()) return
        val handed = state.handoff?.record?.record.takeIf { state.known == null && state.handoff!!.unsent }
        val written = listOfNotNull(
            state.sending,
            state.kept?.let { Sending(recordOf(state, it), heard = true) },
            handed?.let { Sending(it, heard = false) },
        ).find { (sent) ->
            inDrive.deviceId == state.handoff?.device?.id && inDrive.listenedAt == sent.listenedAt &&
                inDrive.partFileId == sent.partFileId && inDrive.partOffsetMs == sent.partOffsetMs &&
                (inDrive.finished || !sent.finished)
        }
        if (written != null) store.landed(written, inDrive, version)
    }

    /** The kept place as a record, still without this device's name and the time of writing. */
    private fun recordOf(state: Stored, kept: KeptPlace): ProgressRecord {
        val record = state.record
        return ProgressRecord(
            state.handoff!!.book.id, kept.partFileId, kept.partOffsetMs, kept.bookPositionMs, kept.speed,
            // A mark made elsewhere stays.
            finished = kept.finished || record?.finished == true,
            updatedAt = kept.listenedAt, listenedAt = kept.listenedAt, deviceId = "", deviceName = "",
            pendingConflict = record?.pendingConflict, parId = record?.parId,
        )
    }

    /** What to write, or null when that is not native's to decide. */
    private fun next(state: Stored, found: Remote, inDrive: ProgressRecord?): Sending? {
        val handoff = state.handoff!!
        if ((found as? Remote.Found)?.version != state.base) return null
        if (found is Remote.Found && inDrive == null) return null
        if (state.known == null && handoff.record?.clear == false) return null
        val record = state.record
        if (!inDrive?.pendingConflict.isNullOrEmpty() || !record?.pendingConflict.isNullOrEmpty()) return null

        val kept = state.kept
        val next = if (kept == null) record!!.copy(listenedAt = listenedAtOf(record)) else recordOf(state, kept)
        return Sending(
            next.copy(
                updatedAt = isoOf(clock.nowMs()), deviceId = handoff.device.id, deviceName = handoff.device.name, markedBy = null,
                parId = next.parId ?: inDrive?.parId,
            ),
            heard = kept != null,
        )
    }
}
