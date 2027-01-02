package io.github.vshti.bard.keep

import io.github.vshti.bard.place.Place
import io.github.vshti.bard.place.ProgressRecord
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/** Native takes over by itself this long after Bard left the screen. */
const val TAKEOVER_MS = 15_000L

/** How long [Ownership.takeBack] waits for a write on its way. */
const val LAST_WRITE_MS = 5_000L

sealed interface Owner {
    data object Screens : Owner
    data class Leaving(val untilMs: Long) : Owner
    data object Native : Owner
}

class NotOnScreen : Exception("Bard is not on screen")

/** Tries to send again later, also when Bard is closed by then. */
interface Retry {
    fun set()
    fun cancel()
}

/**
 * Who owns the place: only the owner saves it, and only native as the owner sends it. `BardNative` in
 * `bridge.ts` says how it passes on.
 *
 * Every change happens under the monitor of [store], together with the step on disk that belongs to it,
 * and in the order of the calls to [Keep].
 * [owner], [mayWebWrite] and [screensMayCommand] take no lock and wait for nothing.
 */
class Ownership(private val store: PlaceStore, private val clock: Clock, private val retry: Retry) {
    /**
     * [given]: the screens were answered since Bard is on screen, so nothing is sent, and their player
     * is on screen too. [visit] counts the times Bard left it.
     */
    private data class Standing(val owner: Owner, val onScreen: Boolean, val given: Boolean, val visit: Int)

    /** What was given as the last id, to tell whether that is still all. */
    private class Given(val id: Long, val known: Known?, val kept: KeptPlace?, val moved: Moved?, val shelf: List<Stored>)

    @Volatile
    private var standing = Standing(Owner.Native, onScreen = false, given = false, visit = 0)
    private var lastGiven: Given? = null

    private val turn = Mutex()

    /** The attempt to send that is under way. */
    private var attempt: Job? = null

    val owner: Owner get() = standing.now

    private val Standing.now: Owner
        get() = if (owner is Owner.Leaving && clock.elapsedMs() >= owner.untilMs) Owner.Native else owner

    /** Whether the screens own the place, so may save and send it. */
    fun mayWebWrite(): Boolean = owner != Owner.Native

    /** Whether a command to the player may come from the screens: they own it, or are just taking it back. */
    val screensMayCommand: Boolean get() = standing.let { it.given || it.now != Owner.Native }

    /** Whether native may send, and look. [sending] is the way to send; this is for asking once more just before a write. */
    fun maySend(): Boolean = standing.let { it.now == Owner.Native && !it.given }

    // ---- the screen

    /** Android shows Bard. That alone gives the place to nobody: the screens ask for it. */
    fun shown() = synchronized(store) {
        standing = standing.copy(onScreen = true)
    }

    /** Android no longer shows Bard, since [elapsedMs] by [Clock.elapsedMs]: the event can come late. */
    fun left(elapsedMs: Long) = synchronized(store) {
        if (!standing.onScreen) return
        val next = if (owner == Owner.Native) Owner.Native else Owner.Leaving(elapsedMs + TAKEOVER_MS)
        standing = Standing(next, onScreen = false, given = false, visit = standing.visit + 1)
        retryIfUnsent()
    }

    /** [takeBack] stopped it, and off screen the process can end before anything else sends. */
    private fun retryIfUnsent() {
        if (store.state.hasToSend) retry.set()
    }

    /** The screens are done, so native needn't wait. Late, with Bard on screen again, it means nothing. */
    fun leaveDone() = synchronized(store) {
        if (!standing.onScreen) standing = standing.copy(owner = Owner.Native)
    }

    /** The page ended or starts anew, while the service lives on. Bard counts as off screen until [shown] says it of a new one. */
    fun pageGone() = synchronized(store) {
        standing = Standing(Owner.Native, onScreen = false, given = false, visit = standing.visit + 1)
        retryIfUnsent()
    }

    // ---- the place

    /**
     * False when it is ignored, as native owns the place. Throws IOException when it is not on disk; it is
     * what native goes on from all the same.
     */
    fun putHandoff(h: Handoff): Boolean = synchronized(store) {
        if (owner == Owner.Native) return false
        val onDisk = store.handOff(h)
        if (!standing.onScreen) retryIfUnsent()
        if (!onDisk) throw IOException("not on disk")
        true
    }

    /** As [putHandoff], for [PlaceStore.update]. */
    fun putProgress(bookId: String, progress: JSONObject, loaded: Boolean): Boolean = synchronized(store) {
        if (owner == Owner.Native) return false
        if (!store.update(bookId, progress, loaded)) throw IOException("not on disk")
        if (!standing.onScreen) retryIfUnsent()
        true
    }

    /**
     * The listener has signed out. [last] is where the player was, if the screens have not handed that over: they
     * may have failed to save it, so native keeps it for them. Throws IOException when something may still be on disk.
     */
    fun forget(last: HeardPlace? = null) = synchronized(store) {
        retry.cancel()
        if (last != null && owner != Owner.Native) {
            standing = standing.copy(owner = Owner.Native, given = false)
            store.save(last)
        }
        store.forget()
    }

    fun save(p: HeardPlace): Saving = synchronized(store) {
        if (owner == Owner.Native) store.save(p) else Saving.NotOurs
    }

    /** The listener went to [p] on this phone, so an older choice is void, whoever owns the place. */
    fun seek(p: HeardPlace): Saving = synchronized(store) {
        if (owner == Owner.Native) return store.save(p, sought = true)
        store.settleGoTo()
        Saving.NotOurs
    }

    /** Native goes to [to], in this [record] that Drive has as [version]. It has moved when this says OnDisk or InMemory. */
    fun move(record: ProgressRecord, version: String, to: Place, deviceName: String): Saving = synchronized(store) {
        if (owner == Owner.Native) store.move(record, version, to, deviceName) else Saving.NotOurs
    }

    /**
     * Stops sending until Bard has left the screen, and gives what native has. It stays the owner until
     * [returned] accepts. [live] is asked in the background, after the last write and before the places are
     * read: they are never older than it. Throws [NotOnScreen], also when Bard leaves meanwhile, and IOException while what it
     * would give is not on disk.
     */
    suspend fun takeBack(live: suspend () -> Live?): GivenBack {
        val (visit, writing) = synchronized(store) {
            if (!standing.onScreen) throw NotOnScreen()
            standing = standing.copy(owner = Owner.Native, given = true)
            standing.visit to attempt
        }
        // Cut off, it may still arrive: its place is given as not written, and [Stored.sending] remembers it.
        withTimeoutOrNull(LAST_WRITE_MS) { writing?.join() } ?: writing?.cancel()
        val player = live()
        return synchronized(store) {
            if (standing.visit != visit || !standing.onScreen) throw NotOnScreen()
            val id = store.nextId()
            retry.cancel()
            val (handoff, known, kept, moved) = store.state
            lastGiven = Given(id, known, kept, moved, store.state.shelf)
            val others = store.state.shelf.filter { it.hasPlaces }.map { NativeReturn(it.handoff!!.book.id, it.known, it.kept, it.moved, null) }
            GivenBack(id, handoff?.let { NativeReturn(it.book.id, known, kept, moved, player) }, others, store.state.shelf.map { it.handoff!!.book.id })
        }
    }

    /**
     * The screens have stored what they got as [id]. Null: accepted, and they own the place. Otherwise
     * there is something newer. Throws [NotOnScreen], or IOException when it can't be stored; both change nothing.
     */
    suspend fun returned(id: Long, live: suspend () -> Live?): GivenBack? {
        val accepted = synchronized(store) {
            if (!standing.onScreen) throw NotOnScreen()
            val state = store.state
            val given = lastGiven
            when {
                owner != Owner.Native -> id == state.acceptedId
                given?.id != id || !standing.given -> false
                given.known != state.known || given.kept != state.kept || given.moved != state.moved || given.shelf != state.shelf -> false
                else -> {
                    store.accept(id)
                    lastGiven = null
                    standing = standing.copy(owner = Owner.Screens)
                    true
                }
            }
        }
        return if (accepted) null else takeBack(live)
    }

    /**
     * See [PlaceStore.switchTo]. Nothing is being sent meanwhile, as its answer would be taken for one about the other
     * book. False also when something still is after [limitMs], or when native doesn't own the place.
     */
    suspend fun switchTo(bookId: String, sleep: Sleep?, limitMs: Long): Boolean {
        var isDone = false // the time can be over just when it is done
        withTimeoutOrNull(limitMs) {
            turn.withLock { synchronized(store) { isDone = maySend() && store.switchTo(bookId, sleep) } }
        }
        return isDone
    }

    /**
     * Runs [work], which sends, one at a time. Null when native may not send, or when [takeBack] cut it off.
     */
    suspend fun <T : Any> sending(work: suspend () -> T): T? = turn.withLock {
        coroutineScope {
            val job = async(start = CoroutineStart.LAZY) { work() }
            val allowed = synchronized(store) { maySend().also { if (it) attempt = job } }
            if (!allowed) {
                job.cancel()
                return@coroutineScope null
            }
            try {
                job.await()
            } catch (_: CancellationException) {
                ensureActive() // the caller itself was cancelled
                null
            } finally {
                synchronized(store) { attempt = null }
            }
        }
    }
}
