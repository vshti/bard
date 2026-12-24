package io.github.vshti.bard.place

// Picks the newest listening out of a "which position?" question, as the web app's `core/sync/latest.ts`
// does; `latest-position.json` holds the cases both must pass.

/** An answer of Drive's that leaves open where the book resumes. */
sealed interface PendingOpenResult {
    data class OtherDevice(val local: ProgressRecord?, val remote: ProgressRecord) : PendingOpenResult

    /** [ownLatest]: this device's later listening that never reached Drive, within 30 s of a place in [entries]. */
    data class Conflict(val entries: List<ConflictEntry>, val ownLatest: ConflictEntry? = null) : PendingOpenResult
}

/** [previous] is where Undo goes: this device's entry, else the next newest more than 30 s away. */
data class Latest(val latest: ConflictEntry, val previous: ConflictEntry?)

/** A record's position as a conflict entry. */
internal fun entryOf(r: ProgressRecord) = ConflictEntry(
    r.bookPositionMs, r.partFileId, r.partOffsetMs, r.deviceId, r.deviceName, listenedAtOf(r),
    fractions = r.fractions,
)

/** All the places a record holds: its own, and those it is in conflict with. */
fun placesIn(r: ProgressRecord): List<ConflictEntry> = listOf(entryOf(r)) + r.pendingConflict.orEmpty()

fun pickLatest(result: PendingOpenResult, deviceId: String, book: BookParts? = null): Latest {
    val entries: List<ConflictEntry>
    val isHere: (ConflictEntry) -> Boolean
    when (result) {
        is PendingOpenResult.Conflict -> {
            isHere = { it.deviceId == deviceId }
            val own = result.ownLatest
            entries =
                if (own == null) result.entries
                else result.entries.filter { !isHere(it) || !samePlace(it, own, book) } + own
        }
        is PendingOpenResult.OtherDevice -> {
            // The local copy is this device's place even when another device wrote it.
            val here = result.local?.let(::entryOf)
            entries = listOfNotNull(here, entryOf(result.remote))
            isHere = { it === here }
        }
    }
    // Newest listening first; equal times keep their order.
    val sorted = entries.sortedByDescending { timeOf(it.listenedAt) }
    val newest = sorted.first()
    // Equal times: stay on this device's entry.
    val latest = sorted.find { isHere(it) && timeOf(it.listenedAt) == timeOf(newest.listenedAt) } ?: newest
    if (isHere(latest)) return Latest(latest, previous = null) // nothing moves
    val previous = sorted.find(isHere) ?: sorted.find { !samePlace(it, latest, book) }
    return Latest(latest, previous)
}
