package io.github.vshti.bard.keep

import io.github.vshti.bard.drive.AppFiles
import io.github.vshti.bard.drive.Remote
import io.github.vshti.bard.drive.Written
import io.github.vshti.bard.place.Parsed
import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.isoOf
import io.github.vshti.bard.place.listenedAtOf
import io.github.vshti.bard.place.parseRecord

enum class Sent {
    Written,

    /** The engine has to settle it: nothing more is sent for this book until the next hand-off. */
    Kept,

    /** Drive could not be reached, or the place is not on disk yet. [Retry] is set. */
    Later,

    /** There was nothing to send, or native may not send now. */
    Nothing,
}

/** While playing, native sends at most this often. */
private const val PLAYING_EVERY_MS = 120_000L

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

    /** On pause and stop, when native has taken over, and from [RetryJob]. */
    suspend fun sendNow(): Sent {
        lastTryMs = clock.elapsedMs()
        // [retry] in the same turn, so that it follows the latest attempt. When native may not send, it stays
        // as [Ownership.takeBack] left it.
        return ownership.sending {
            val sent = attempt()
            val result = if (store.flush()) sent else Sent.Later
            if (result == Sent.Later) retry.set() else retry.cancel()
            result
        } ?: Sent.Nothing
    }

    /** After each save while playing; null when it is too soon to send. */
    suspend fun onPlayingTick(): Sent? {
        val last = lastTryMs
        return if (last == null || clock.elapsedMs() - last >= PLAYING_EVERY_MS) sendNow() else null
    }

    private val Stored.hasUnsent: Boolean
        get() = kept != null || (known == null && handoff != null && handoff.unsent && handoff.record != null)

    private suspend fun attempt(): Sent {
        val before = store.state
        if (!before.hasUnsent) return Sent.Nothing
        val book = before.handoff!!.book
        if (before.handoff.question || before.stopped) return Sent.Kept

        // Always read first: also after a write whose answer got lost.
        val found = files.read(book.fileName)
        if (found == Remote.Unreachable) return Sent.Later
        val what = synchronized(store) {
            // Native has moved meanwhile, so this answer is about another version.
            if (store.state.base != before.base) return Sent.Later
            if (found is Remote.Found) (parseRecord(found.text) as? Parsed.Known)?.record?.let {
                store.saw(it)
                notice(it, found.version)
            }
            if (!store.state.hasUnsent) return Sent.Written
            next(store.state, found)?.also(store::sending) ?: run {
                store.stop()
                return Sent.Kept
            }
        }
        return when (val written = files.write(book.fileName, what.record.toJson(), ownership::maySend)) {
            is Written.Done -> {
                store.written(what, what.record, written.version)
                Sent.Written
            }
            Written.HeldBack -> Sent.Nothing
            Written.Unknown -> Sent.Later
        }
    }

    /** A write whose answer got lost is in Drive after all, when its place and time are there. */
    private fun notice(inDrive: ProgressRecord, version: String) {
        val lost = store.state.sending ?: return
        if (version == store.state.base || !inDrive.pendingConflict.isNullOrEmpty()) return
        val sent = lost.record
        val ours = inDrive.deviceId == sent.deviceId && inDrive.listenedAt == sent.listenedAt &&
            inDrive.partFileId == sent.partFileId && inDrive.partOffsetMs == sent.partOffsetMs &&
            (inDrive.finished || !sent.finished)
        if (ours) store.written(lost, inDrive, version)
    }

    /** What to write, or null when that is not native's to decide. */
    private fun next(state: Stored, found: Remote): Sending? {
        val handoff = state.handoff!!
        val version = (found as? Remote.Found)?.version
        if (version != state.base) return null
        val inDrive = (found as? Remote.Found)?.let { (parseRecord(it.text) as? Parsed.Known)?.record ?: return null }
        if (state.known == null && handoff.record?.clear == false) return null
        val record = state.record
        if (!inDrive?.pendingConflict.isNullOrEmpty() || !record?.pendingConflict.isNullOrEmpty()) return null

        val now = isoOf(clock.nowMs())
        val kept = state.kept
        val next = if (kept == null) {
            record!!.copy(listenedAt = listenedAtOf(record))
        } else {
            ProgressRecord(
                handoff.book.id, kept.partFileId, kept.partOffsetMs, kept.bookPositionMs, kept.speed,
                // A mark made elsewhere stays.
                finished = kept.finished || record?.finished == true,
                updatedAt = now, listenedAt = kept.listenedAt, deviceId = "", deviceName = "",
                pendingConflict = record?.pendingConflict, parId = record?.parId,
            )
        }
        return Sending(
            next.copy(
                updatedAt = now, deviceId = handoff.device.id, deviceName = handoff.device.name, markedBy = null,
                parId = next.parId ?: inDrive?.parId,
            ),
            heard = kept != null,
        )
    }
}
