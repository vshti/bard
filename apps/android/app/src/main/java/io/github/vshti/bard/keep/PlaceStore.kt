package io.github.vshti.bard.keep

import io.github.vshti.bard.place.Place
import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.bookMsAt
import io.github.vshti.bard.place.findIn
import io.github.vshti.bard.place.isoOf
import io.github.vshti.bard.place.listenedAtOf
import io.github.vshti.bard.place.placesIn
import io.github.vshti.bard.place.storedMs
import io.github.vshti.bard.place.timeOf
import io.github.vshti.bard.place.timesIn
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardOpenOption
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

interface Clock {
    /** The date and time as the phone shows it. It can be set back. */
    fun nowMs(): Long

    /** Counts on, whatever happens to the date; for waiting. */
    fun elapsedMs(): Long
}

/** What a write to Drive is about to say, so that it is known again when its answer got lost. */
data class Sending(val record: ProgressRecord, val heard: Boolean)

/** All that must change together; it is one file. `bridge.ts` says what the fields mean. */
data class Stored(
    val handoff: Handoff? = null,
    val known: Known? = null,
    val kept: KeptPlace? = null,
    val moved: Moved? = null,
    val sending: Sending? = null,
    /** Drive had something that is the engine's to settle: nothing is sent until the next hand-off. */
    val stopped: Boolean = false,
    val done: Long = 0,
    /**
     * Play went to the chosen place of the hand-off, and nothing was heard or loaded since: it starts there
     * again. That outlasts [PlaceStore.accept], as the screens get no place then, and may end before they hand
     * over another.
     */
    val followed: Boolean = false,
    /** Per book, the latest time of listening known. */
    val latest: Map<String, Long> = emptyMap(),
    val lastId: Long = 0,
    val acceptedId: Long = 0,
    /** The listener has signed out, and the screens lack some of this: it goes as soon as they have it. */
    val forgets: Boolean = false,
    /** Null until the screens said it once: then those of the hand-off count, and never again after that. */
    val phone: PhoneSettings? = null,
    /**
     * Books that were open before this one, the last one first, each with all that native knows of it: native can go on
     * with one of them by itself. Of these only what is about the book counts, as [forBook] has it.
     */
    val shelf: List<Stored> = emptyList(),
) {
    /** Places that the screens lack. */
    val hasPlaces: Boolean get() = known != null || kept != null || moved != null

    /** What is about the book. Its narration is read again when it is its turn. */
    internal fun forBook() = Stored(
        handoff?.run { copy(book = book.copy(files = book.files.copy(narration = null)), sleep = null, awake = null) },
        known, kept, moved, sending, stopped, done, followed,
    )

    /** The Drive version the next write builds on. */
    val base: String? get() = if (known != null) known.version else handoff?.base

    /** A chosen place to go to before anything plays, and before anything is saved. */
    val goTo: ChosenPlace? get() = handoff?.goTo?.takeIf { it.n > done }

    /** The last place, where Play starts when there is no [goTo]; null is the start of the book. */
    val place: Place?
        get() = when {
            kept != null -> kept
            moved != null && known?.heard == false -> moved.to
            followed -> handoff?.goTo
            else -> record
        }

    /** The listener has reset the book and heard nothing of it since: the record is at the start and names no file. */
    val isReset: Boolean
        get() = goTo == null && kept == null && record?.run { !finished && partFileId.isNullOrEmpty() && bookPositionMs <= 0 && timeOf(listenedAtOf(this)) > 0 } == true

    /** Somebody read on past the last spoken words of this ebook: nothing plays from there, and what did would drop that page. */
    val isPastSound: Boolean get() = (goTo ?: place)?.let { handoff?.book?.files?.narration?.isAfter(it) } == true

    /** Whether Drive lacks something that native may send. */
    val hasToSend: Boolean
        get() = handoff != null && !handoff.question && !stopped && !forgets && hasUnsent

    val hasUnsent: Boolean get() = kept != null || (known == null && handoff != null && handoff.unsent && handoff.record != null)

    /**
     * What was heard since a move isn't in Drive, and [Moved.from] has the place before it: another move would
     * have to drop one of the two (R22).
     */
    val hasNoRoom: Boolean get() = kept != null && moved?.from != null

    /** What is known of the record in Drive. */
    val record: ProgressRecord? get() = if (known != null) known.record else handoff?.record?.record

    /** The [record] at [place], with who was there and when: a record can hold several places. Null when there is none. */
    val here: ProgressRecord?
        get() {
            val record = record
            fun at(p: Place, listenedAt: String, deviceId: String) = ProgressRecord(
                handoff!!.book.id, p.partFileId, p.partOffsetMs, p.bookPositionMs, speed!!, finished = false,
                updatedAt = listenedAt, listenedAt = listenedAt, deviceId = deviceId, deviceName = "",
            )
            return when {
                kept != null -> at(kept, kept.listenedAt, handoff!!.device.id)
                record != null && moved != null && known?.heard == false ->
                    placesIn(record).find { it.partFileId == moved.to.partFileId && it.partOffsetMs == moved.to.partOffsetMs }
                        ?.let { at(it, it.listenedAt, it.deviceId) } ?: record
                else -> record
            }
        }

    /** When [here] was listened to; null when nobody ever did. */
    val lastHeardMs: Long? get() = here?.let { timeOf(listenedAtOf(it)) }?.takeIf { it > 0 }

    /** After a move it is the other device's, as in the web app. */
    val speed: Double? get() = if (moved == null) handoff?.speed else kept?.speed ?: record?.speed

    internal fun toText(): String = toJson().toString()

    private fun toJson(): JSONObject = JSONObject()
        .put("v", 1)
        .put("handoff", handoff?.toJson().orNull())
        .put("known", known?.toJson().orNull())
        .put("kept", kept?.toJson().orNull())
        .put("moved", moved?.run { toJson().put("to", JSONObject().putPlace(to)) }.orNull())
        .put("sending", sending?.run { JSONObject().put("record", JSONObject(record.toJson())).put("heard", heard) }.orNull())
        .put("stopped", stopped)
        .put("done", done)
        .put("followed", followed)
        .put("latest", JSONObject().also { for ((book, ms) in latest) it.put(book, ms) })
        .put("lastId", lastId)
        .put("acceptedId", acceptedId)
        .put("forgets", forgets)
        .put("thisDevice", phone?.run { JSONObject().put("resumeAfterCall", resumeAfterCall).put("pauseOnUnplug", pauseOnUnplug).put("shake", shake).put("bedtime", bedtime?.toJson().orNull()).put("lines", lines) }.orNull())
        .also { if (shelf.isNotEmpty()) it.put("shelf", JSONArray(shelf.map(Stored::toJson))) }

    /**
     * Without anything about an account or its books. The counters go on, as none may be used twice; and the
     * settings of the phone, which are no account's.
     */
    internal fun forgotten() =
        Stored(done = maxOf(done, handoff?.goTo?.n ?: 0), lastId = lastId, acceptedId = acceptedId, phone = phone)

    /** How to behave on this phone; null while nobody has said it. */
    val onPhone: PhoneSettings?
        get() = phone ?: handoff?.settings?.run { PhoneSettings(resumeAfterCall, pauseOnUnplug) }

    internal companion object {
        /** Throws [Unusable] or JSONException. What is left out has its first value. */
        fun of(text: String): Stored = of(JSONObject(text))

        // Not called `json`: inside a Reader that is its own.
        private fun of(stored: JSONObject): Stored = Reader(stored).run {
            if (number("v") != 1.0) bad("v")
            Stored(
                handoff = orNull("handoff") { handoffOf(inner(it).json) },
                known = orNull("known") { inner(it).run { Known(clearRecord("record"), id("version"), flag("heard")) } },
                kept = orNull("kept") { keptOf(inner(it)) },
                moved = orNull("moved") { name ->
                    inner(name).run {
                        val to = inner("to").run { MovedTo(text("partFileId"), rounded("partOffsetMs"), rounded("bookPositionMs")) }
                        Moved(orNull("from") { keptOf(inner(it)) }, rounded("toMs"), text("deviceName"), to)
                    }
                },
                sending = orNull("sending") { inner(it).run { Sending(clearRecord("record"), flag("heard")) } },
                stopped = orNull("stopped") { flag(it) } ?: false,
                done = orNull("done") { count(it) } ?: 0,
                followed = orNull("followed") { flag(it) } ?: false,
                latest = orNull("latest") { name ->
                    inner(name).run { json.keys().asSequence().associateWith { count(it) } }
                }.orEmpty(),
                lastId = orNull("lastId") { count(it) } ?: 0,
                acceptedId = orNull("acceptedId") { count(it) } ?: 0,
                forgets = orNull("forgets") { flag(it) } ?: false,
                phone = orNull("thisDevice") { phoneOf(inner(it)) },
                shelf = orNull("shelf") { name -> list(name) { of(json) } }.orEmpty(),
            )
        }
    }
}

/**
 * Where the player was, by [Clock.nowMs] at [atMs]. Give it only after sound or a seek: a place that was
 * only loaded wasn't listened to. [under] is [forgettingOf] at that moment.
 */
data class HeardPlace(
    val fileIds: List<String>,
    val partIndex: Int,
    val offsetMs: Long,
    val speed: Double,
    val atMs: Long,
    val finished: Boolean = false,
    val under: Long? = null,
) {
    internal fun isOf(handoff: Handoff?) =
        handoff != null && fileIds == handoff.book.files.parts.map { it.fileId } && partIndex in fileIds.indices

    /**
     * Whether the listener has forgotten the book since. The order tells, as the date can be set back; the
     * time only counts when the book had no hand-off yet.
     */
    internal fun isForgotten(handoff: Handoff): Boolean {
        val forgottenAt = handoff.forgottenAt ?: return false
        return if (under != null) under != forgottenAt else atMs <= forgottenAt
    }
}

/** Whether [mine] is one of the places that this record is in conflict with. */
private fun ProgressRecord.isInConflictWith(mine: ProgressRecord): Boolean = pendingConflict.orEmpty().any {
    it.deviceId == mine.deviceId && timeOf(it.listenedAt) == timeOf(listenedAtOf(mine)) &&
        it.partFileId == mine.partFileId && it.partOffsetMs == mine.partOffsetMs
}

/** Which forgetting of these files' book native knows of: 0 is none, and null that it has no hand-off of the book. */
fun Handoff?.forgettingOf(fileIds: List<String>): Long? =
    this?.takeIf { h -> fileIds == h.book.files.parts.map { it.fileId } }?.run { forgottenAt ?: 0 }

enum class Saving {
    OnDisk,

    /** Only in memory: the disk is full or fails, or can't be read yet. Everything after it tries again. */
    InMemory,

    /** The screens own the place, and save it. */
    NotOurs,

    /** The loaded files aren't those of the book in the hand-off. */
    OtherBook,

    /** It was heard before the listener forgot the book, so it is gone too. */
    Forgotten,

    /** There is a chosen place to go to first; the one that is left isn't saved. */
    GoToFirst,

    /** See [PlaceStore.move]: a place that Drive doesn't have would have to go. Nothing has changed. */
    NoRoom,
}

/** How often a file that is there is tried, when the phone's storage doesn't answer well at first. */
private const val READS = 3
private const val READ_AGAIN_MS = 30L

/** So many books beside the one that is open native can go on with. */
private const val SHELF = 5

/**
 * What native has, in memory and on disk, and each change to it as one step.
 *
 * Its own monitor guards it. [Ownership] takes the same one, so that who owns the place can't change in
 * the middle of a step. A step uses the disk, so it can take long: [Keep] runs them all in the background.
 * Reading [state] waits for nothing. When the disk fails, the state in memory goes on, and every later
 * step and [flush] write all of it again.
 *
 * Until the file has been [read], nothing is known and nothing is written: it may hold the only copy of a
 * place. Every step tries to read it first.
 */
class PlaceStore(private val disk: Disk, private val clock: Clock, private val tables: Tables = NoTables) {
    /** [state] is on disk. */
    private var onDisk = true

    /** Whether [state] is what the last process left, and all since. */
    @Volatile
    var loaded = false
        private set

    @Volatile
    var state: Stored = Stored()
        private set

    /** How often native has moved, also when that was called off. What was read in Drive before is old then. */
    @Volatile
    var moves = 0
        private set

    /** The last place heard before the file could be read. */
    private var early: HeardPlace? = null

    /** False while the file is there but can't be read. One that is read but makes no sense is set aside. */
    @Synchronized
    fun read(): Boolean {
        if (loaded) return true
        state = try {
            readAgain()?.let(Stored::of)?.run { copy(handoff = handoff?.withTable()) } ?: Stored()
        } catch (_: IOException) {
            return false
        } catch (_: JSONException) {
            setAside()
        } catch (_: Unusable) {
            setAside()
        }
        loaded = true
        early?.let { place ->
            early = null
            // Something else was loaded since the hand-off, or this would not have been heard.
            save(place, sought = place.isOf(state.handoff))
        }
        return true
    }

    private fun readAgain(): String? {
        repeat(READS - 1) {
            try {
                return disk.read()
            } catch (_: IOException) {
                Thread.sleep(READ_AGAIN_MS)
            }
        }
        return disk.read()
    }

    private fun setAside(): Stored {
        try {
            disk.setAside()
        } catch (_: IOException) {
            // Then the next write tries that first, and fails with it.
        }
        // The last id is gone too, and one may never be given twice.
        return Stored(lastId = clock.nowMs())
    }

    /** False when the last steps are only in memory. */
    @Synchronized
    fun flush(): Boolean {
        if (!read()) return false
        if (onDisk) return true
        return try {
            disk.write(state.toText())
            onDisk = true
            true
        } catch (_: IOException) {
            false
        }
    }

    private fun change(next: Stored): Boolean {
        if (next != state) {
            state = next
            onDisk = false
        }
        return flush()
    }

    /** With the narration that its book names, if it is there and is of these files. */
    private fun Handoff.withTable(): Handoff {
        val key = book.narration ?: return this
        val table = tables.get(key)?.takeIf { table -> table.files == book.files.parts.map { it.fileId } }
        return copy(book = book.copy(files = book.files.copy(narration = table)))
    }

    /** Comes before the hand-off that names it. Throws [Unusable]. False: only in memory. */
    @Synchronized
    fun putNarration(text: String): Boolean {
        val onDisk = tables.put(text)
        // It is on disk by its name only, so there is nothing to write.
        if (loaded) state = state.copy(handoff = state.handoff?.withTable())
        return onDisk
    }

    /** Replaces what native goes on from. Only while it holds no places of its own. */
    @Synchronized
    fun handOff(handed: Handoff): Boolean {
        if (!read()) return false
        val h = handed.withTable()
        val before = state.handoff?.goTo?.n
        val times = listOfNotNull(h.latestAt?.let(::timeOf)) + h.record?.record?.let(::timesIn).orEmpty()
        val onDisk = change(
            state.copy(
                handoff = h,
                known = null, kept = null, moved = null, sending = null, stopped = false, followed = false, forgets = false,
                done = if (before != null && before != h.goTo?.n) maxOf(state.done, before) else state.done,
                latest = state.latest.knowing(h.book.id, times),
                shelf = shelfWithout(h.book.id),
            ),
        )
        // The table of the hand-off that is on disk stays until this one is.
        if (onDisk) keepTables()
        return onDisk
    }

    private fun keepTables() = tables.keep(state.handoff?.book?.narration, state.shelf.mapNotNull { it.handoff?.book?.narration })

    /** With the book that native has now, when it is another one than [bookId]. What the screens lack is never dropped. */
    private fun shelfWithout(bookId: String): List<Stored> {
        val own = state.takeIf { it.handoff != null && it.handoff.book.id != bookId }?.forBook()
        val others = state.shelf.filter { it.handoff!!.book.id.let { id -> id != bookId && id != own?.handoff?.book?.id } }
        return (listOfNotNull(own) + others).let { all -> all.filterIndexed { i, book -> i < SHELF || book.hasPlaces } }
    }

    /**
     * Native goes on with another book of the [shelf][Stored.shelf], as it was left. The one that it has now takes its
     * place there, with all that is known of it, so the screens get that too. [sleep] goes along, if it is one of minutes.
     * False when there is no such book, or nothing can be read; then nothing has changed.
     */
    @Synchronized
    fun switchTo(bookId: String, sleep: Sleep?): Boolean {
        if (!read() || state.forgets) return false
        val now = state.handoff ?: return false
        val next = state.shelf.find { it.handoff?.book?.id == bookId } ?: return false
        val handed = next.handoff!!
        val done = maxOf(state.done, next.done)
        // A choice that still waits stays one: the numbers of the other book's choices may be higher.
        val goTo = next.goTo?.let { it.copy(n = maxOf(it.n, done + 1)) } ?: handed.goTo
        val of = handed.settings
        change(
            next.copy(
                handoff = handed.copy(
                    device = now.device, goTo = goTo, sleep = sleep as? Sleep.Minutes,
                    // Of these the other ones are the book's own.
                    settings = now.settings.copy(skipSilence = of.skipSilence, volumeBoost = of.volumeBoost, calmLoud = of.calmLoud),
                ).withTable(),
                done = done, latest = state.latest, lastId = state.lastId, acceptedId = state.acceptedId, phone = state.phone,
                shelf = shelfWithout(bookId),
            ),
        )
        return true
    }

    /** Says nothing of a place, so it changes none, and it doesn't matter who owns it. False: only in memory. */
    @Synchronized
    fun setPhone(phone: PhoneSettings): Boolean = read() && change(state.copy(phone = phone))

    /**
     * The screens forgot the book [bookId], or sent it, without having it open. [loaded]: the player has it, so
     * the hand-off is still needed for what is heard. Only while native holds no places of its own.
     * An unsent record that is later than what the screens know is one that they lost: it stays. They know it
     * too when it is in a conflict with their place, but not when only some other place there is later.
     */
    @Synchronized
    fun update(bookId: String, progress: JSONObject, loaded: Boolean): Boolean {
        if (!read()) return false
        val before = state.handoff?.takeIf { it.book.id == bookId } ?: return updateShelf(bookId, progress)
        val next = before.with(progress).withTable()
        val theirs = next.record?.run { timeOf(listenedAtOf(record)) } ?: next.forgottenAt ?: throw Unusable("record")
        val mine = before.record?.record?.takeIf { before.unsent }
        val lost = mine != null && timeOf(listenedAtOf(mine)) > theirs && next.record?.record?.isInConflictWith(mine) != true
        if (lost) return flush()
        val latest = state.latest.knowing(bookId, listOfNotNull(next.latestAt?.let(::timeOf)))
        if (next.record == null && !loaded) return change(state.settled().copy(handoff = null, latest = latest))
        val (was, now) = listOf(before, next).map { it.record?.record }
        val stays = was?.partFileId == now?.partFileId && was?.partOffsetMs == now?.partOffsetMs
        return change(state.copy(handoff = next, latest = latest, stopped = false, followed = state.followed && stays))
    }

    /** As [update], for a book of the [shelf][Stored.shelf]. */
    private fun updateShelf(bookId: String, progress: JSONObject): Boolean {
        val old = state.shelf.find { it.handoff?.book?.id == bookId } ?: return flush()
        if (old.hasPlaces) return flush()
        val next = old.handoff!!.with(progress)
        val (was, now) = listOf(old.handoff, next).map { it.record?.record }
        val theirs = now?.let { timeOf(listenedAtOf(it)) } ?: next.forgottenAt ?: throw Unusable("record")
        val isLost = was != null && old.handoff.unsent && timeOf(listenedAtOf(was)) > theirs && now?.isInConflictWith(was) != true
        if (isLost) return flush()
        val stays = was?.partFileId == now?.partFileId && was?.partOffsetMs == now?.partOffsetMs
        // A choice from before says nothing of a place that came later.
        val book = old.copy(handoff = if (stays) next else next.copy(goTo = null), stopped = false, followed = old.followed && stays)
        return change(
            state.copy(
                shelf = state.shelf.mapNotNull { if (it !== old) it else book.takeIf { now != null } },
                latest = state.latest.knowing(bookId, listOfNotNull(next.latestAt?.let(::timeOf))),
            ),
        )
    }

    /** Only times after 1970 count: a book that was never listened to has that one. */
    private fun Map<String, Long>.knowing(bookId: String, times: List<Long>): Map<String, Long> {
        val latest = maxOf(times.maxOrNull() ?: 0, this[bookId] ?: 0)
        return if (latest > 0) this + (bookId to latest) else this
    }

    /**
     * [sought]: the listener went there, instead of to the place chosen before. That one is void in the same
     * step, so that at any moment one of the two is on disk.
     */
    @Synchronized
    fun save(p: HeardPlace, sought: Boolean = false): Saving {
        if (!read()) {
            early = p.copy(finished = p.finished || (early?.finished == true && early?.fileIds == p.fileIds))
            return Saving.InMemory
        }
        if (!p.isOf(state.handoff)) {
            if (sought) settleGoTo()
            return Saving.OtherBook
        }
        if (p.isForgotten(state.handoff!!)) return Saving.Forgotten
        if (state.goTo != null && !sought) return Saving.GoToFirst

        val state = if (state.goTo != null) state.settled() else state
        val book = state.handoff!!.book
        val file = book.files.parts[p.partIndex].fileId
        val offsetMs = maxOf(0, p.offsetMs)
        val last = state.place
        val finished = state.kept?.finished ?: state.record?.finished ?: false
        val moved = if (last == null || last.partFileId == "") p.partIndex > 0 || offsetMs > 0
        else last.partFileId != file || last.partOffsetMs != offsetMs
        val kept = state.kept
        if (!moved && (finished || !p.finished)) {
            // Nobody listened since, so its time stays: a stop hours after the pause is no listening.
            return saved(change(state.copy(kept = kept?.copy(speed = p.speed))))
        }
        // Later than all that is known, as the date can be set back (R17).
        val listenedMs = maxOf(p.atMs, (state.latest[book.id] ?: 0) + 1)
        // Without the narration the time in an ebook's text can't be told: the one before is nearer than the time in its sound.
        val bookMs = if ('!' in file && book.files.narration == null) last?.bookPositionMs ?: 0 else storedMs(p.partIndex, offsetMs, book.files)
        val place = KeptPlace(
            file, offsetMs, bookMs, p.speed, p.finished || finished,
            isoOf(listenedMs), state.base,
        )
        return saved(change(state.copy(kept = place, followed = false, latest = state.latest + (book.id to listenedMs))))
    }

    private fun saved(onDisk: Boolean) = if (onDisk) Saving.OnDisk else Saving.InMemory

    private fun Stored.settled() = copy(done = maxOf(done, handoff?.goTo?.n ?: 0), followed = false)

    /** The chosen place is void, as somebody else loads or seeks. False: only in memory. */
    @Synchronized
    fun settleGoTo(): Boolean = read() && change(state.settled())

    /**
     * Play goes to the chosen place. That is no listening yet, so it is not kept: it can be another device's
     * place, from hours ago. False: only in memory. That is no reason to wait with the sound, as no later
     * place gets to the disk without this.
     */
    @Synchronized
    fun followGoTo(): Boolean = read() && (state.goTo == null || change(state.settled().copy(followed = true)))

    /**
     * Native goes to [to], a place in [record], which Drive has as [version]. What it leaves is what Undo
     * goes back to; after an earlier move that the screens don't know yet, the place before that one stays, if
     * there was one. Not when it [has no room][Stored.hasNoRoom], and not while there is a chosen place to go
     * to first: the user's choice is newer than any look.
     */
    @Synchronized
    fun move(record: ProgressRecord, version: String, to: Place, deviceName: String): Saving {
        if (!read()) return Saving.OtherBook
        val handoff = state.handoff
        if (handoff == null || record.bookId != handoff.book.id) return Saving.OtherBook
        if (state.goTo != null) return Saving.GoToFirst
        if (state.hasNoRoom) return Saving.NoRoom
        val parts = handoff.book.files.parts
        val at = findIn(to, handoff.book.files)
        val place = MovedTo(to.partFileId.orEmpty(), to.partOffsetMs ?: 0, to.bookPositionMs)
        // Where an earlier move went to, and nobody listened since, is no place to go back to.
        val here = state.record?.takeIf { state.moved == null || state.known?.heard == true }
        val from = state.moved?.from ?: state.kept ?: here?.let { asKept(it, state.base) }?.let {
            val chosen = handoff.goTo.takeIf { state.followed } ?: return@let it
            it.copy(partFileId = chosen.partFileId, partOffsetMs = chosen.partOffsetMs, bookPositionMs = chosen.bookPositionMs)
        }
        moves++
        val onDisk = change(
            state.copy(
                known = Known(record, version, heard = false),
                kept = null,
                followed = false,
                moved = Moved(from, bookMsAt(at.partIndex, at.offsetMs, parts), deviceName, place),
                sending = null,
                latest = state.latest.knowing(handoff.book.id, timesIn(record)),
            ),
        )
        return saved(onDisk)
    }

    /**
     * The move that made [after] of [before] is called off. Not when something came on top of it: the screens may
     * have been told. The times that were read count on, and so does a setting of the phone. [Stored.sending] is
     * back as well: that write may be in Drive by now. If it isn't, [moves] holds it back, as it must not go over
     * what the move had found.
     */
    @Synchronized
    fun unmove(before: Stored, after: Stored) {
        if (state.copy(latest = after.latest, phone = after.phone) == after) change(before.copy(latest = state.latest, phone = state.phone))
    }

    /** Null for a book that was only marked, never listened to. */
    private fun asKept(r: ProgressRecord, base: String?): KeptPlace? {
        val file = r.partFileId?.ifEmpty { null } ?: return null
        val offsetMs = r.partOffsetMs ?: return null
        if (timeOf(listenedAtOf(r)) <= 0) return null
        return KeptPlace(file, offsetMs, r.bookPositionMs, r.speed, r.finished, listenedAtOf(r), base)
    }

    // ---- for [Sender] and [LookFirst]

    /**
     * Drive has listening from these [times]: what is heard from now on is later. [stops]: and something that is
     * the engine's to settle, as with [stop].
     */
    @Synchronized
    fun saw(times: List<Long>, stops: Boolean = false) {
        val id = state.handoff?.book?.id ?: return
        change(state.copy(latest = state.latest.knowing(id, times), stopped = state.stopped || stops))
    }

    /** Before the write: its answer may get lost, or the process may end first. */
    @Synchronized
    fun sending(what: Sending) {
        change(state.copy(sending = what))
    }

    /**
     * [what] is in Drive, as [record] with that [version]. What was heard since stays, on top of it. False
     * when it no longer matters: the screens have taken the place back, or native has moved.
     */
    @Synchronized
    fun written(what: Sending, record: ProgressRecord, version: String): Boolean {
        if (state.sending != what) return false
        landed(what, record, version)
        return true
    }

    /** [what] was found in Drive: an earlier write got there, though its answer did not get here. */
    @Synchronized
    fun landed(what: Sending, record: ProgressRecord, version: String) {
        val sent = what.record
        val kept = state.kept?.takeUnless {
            it.partFileId == sent.partFileId && it.partOffsetMs == sent.partOffsetMs &&
                it.listenedAt == sent.listenedAt && it.speed == sent.speed && (sent.finished || !it.finished)
        }
        change(state.copy(known = Known(record, version, what.heard), kept = kept?.copy(base = version), sending = null))
    }

    /** Drive has something that is the engine's to settle. */
    @Synchronized
    fun stop() {
        change(state.copy(stopped = true))
    }

    // ---- for [Ownership]

    /**
     * The listener has signed out. Places that the screens never got stay until [accept], and go then; nothing is
     * played or sent of them. Throws IOException when something may still be on disk.
     */
    @Synchronized
    fun forget() {
        if (!read()) throw IOException("not read yet")
        val screensHaveAll = !state.hasPlaces && state.shelf.none { it.hasPlaces }
        val onDisk = change(if (screensHaveAll) state.forgotten() else state.copy(forgets = true))
        disk.dropAside()
        tables.drop() // nothing is played any more
        if (!onDisk) throw IOException("not on disk")
    }

    /**
     * Throws IOException when it is not on disk, and the places with it. Given all the same, a place could be
     * taken by the screens, and after a restart the older one from the disk would look like newer listening.
     */
    @Synchronized
    fun nextId(): Long {
        if (!read() || !change(state.copy(lastId = state.lastId + 1))) throw IOException("not on disk")
        return state.lastId
    }

    /**
     * The screens have stored all that was given. It becomes the record of the hand-off, so that this is
     * never older than the last place given back (R18a). Throws IOException, and then has changed nothing.
     */
    @Synchronized
    fun accept(id: Long) {
        if (!read()) throw IOException("not read yet")
        val next = if (state.forgets) state.forgotten().copy(acceptedId = id) else state.copy(
            handoff = state.handoff?.let { accepted(it, state) },
            known = null, kept = null, moved = null, sending = null,
            acceptedId = id,
            shelf = state.shelf.map { if (it.hasPlaces) it.copy(handoff = accepted(it.handoff!!, it), known = null, kept = null, moved = null, sending = null) else it }
                .take(SHELF),
        )
        onDisk = false
        disk.write(next.toText())
        state = next
        onDisk = true
    }

    private fun accepted(h: Handoff, stored: Stored): Handoff {
        val (_, known, kept) = stored
        if (known == null && kept == null) return h
        val json = when {
            known != null -> JSONObject(known.record.toJson())
            h.record != null -> h.record.json
            else -> JSONObject().put("schemaVersion", 1).put("bookId", h.book.id)
        }
        if (kept != null) {
            json.putPlace(kept).put("speed", kept.speed).put("finished", kept.finished)
                .put("listenedAt", kept.listenedAt).put("updatedAt", isoOf(clock.nowMs()))
                .put("deviceId", h.device.id).put("deviceName", h.device.name)
        }
        return h.copy(record = HandedRecord.of(json), base = kept?.base ?: known?.version, unsent = false)
    }
}

/** One small file that is replaced as a whole. All three throw IOException, and then changed nothing that was good. */
interface Disk {
    /** Null when there is none yet. */
    fun read(): String?

    /** Keeps a file that can't be used out of the way of the next one. */
    fun setAside()

    /** Deletes all that was set aside. */
    fun dropAside()

    /** Returns once [text] is there to stay. */
    fun write(text: String)
}

/**
 * The new file is written beside the old one, synced, and takes its name in one step. So when the process
 * or the phone ends at any moment, one of the two is there whole. Syncing the folder is what makes the
 * new name outlast the power going off; for the process ending the rename is enough.
 *
 * [step] is told of each step before it is taken.
 */
class FolderDisk(private val dir: File, private val step: (String) -> Unit = {}) : Disk {
    private val file = File(dir, "place.json")
    private val next = File(dir, "place.new")

    /** The file can't be used, but could not be moved away yet. */
    private var inTheWay = false

    /** `exists()` says no as well when the storage fails, and then the next write would replace a good file. */
    override fun read(): String? = try {
        String(Files.readAllBytes(file.toPath()))
    } catch (_: NoSuchFileException) {
        null
    }

    override fun setAside() {
        inTheWay = true
        val free = generateSequence(1) { it + 1 }.map { File(dir, "unreadable-$it.json") }.first { Files.notExists(it.toPath()) }
        Files.move(file.toPath(), free.toPath(), ATOMIC_MOVE)
        inTheWay = false
    }

    override fun dropAside() {
        dir.listFiles { file -> file.name.startsWith("unreadable-") }?.forEach { Files.deleteIfExists(it.toPath()) }
    }

    override fun write(text: String) {
        if (inTheWay) setAside()
        dir.mkdirs()
        step("write")
        try {
            FileOutputStream(next).use {
                it.write(text.toByteArray())
                step("sync")
                it.fd.sync()
            }
        } catch (e: IOException) {
            next.delete() // it may be what fills the disk
            throw e
        }
        step("rename")
        Files.move(next.toPath(), file.toPath(), ATOMIC_MOVE)
        step("folder")
        syncFolder()
    }

    private fun syncFolder() {
        val folder = try {
            FileChannel.open(dir.toPath(), StandardOpenOption.READ)
        } catch (_: IOException) {
            return // Windows, where the tests run, doesn't open folders
        }
        folder.use { it.force(true) }
    }
}
