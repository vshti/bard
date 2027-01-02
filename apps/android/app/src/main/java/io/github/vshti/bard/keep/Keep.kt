package io.github.vshti.bard.keep

import io.github.vshti.bard.drive.AppFiles
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * All there is to keeping and sending the place, for the service, the plugin, the widget and [RetryJob].
 * There must be only one in the process, as two would write over each other's file and race for Drive: get
 * it from `sharedKeep`, and make no part of it yourself.
 *
 * What changes something takes effect in the order of the calls, one after the other in the background, so
 * it can be called from any thread, the main one too. A wait for Drive lets the next one go first. What
 * fails is in the result, so look at it. The rest can be asked at any moment, and waits for nothing.
 */
class Keep(
    disk: Disk,
    val files: AppFiles,
    clock: Clock,
    retry: Retry,
    background: CoroutineDispatcher = Dispatchers.IO,
    tables: Tables = NoTables,
) {
    private val store = PlaceStore(disk, clock, tables)
    private val ownership = Ownership(store, clock, retry)
    private val sender = Sender(store, files, ownership, clock, retry)
    private val lookFirst = LookFirst(store, files, ownership)

    private val turns = CoroutineScope(SupervisorJob() + background.limitedParallelism(1))
    private fun <T> inTurn(step: suspend () -> T): Deferred<T> = turns.async { step() }

    init {
        turns.launch { store.read() }
    }

    /** What native has; null until the disk has been read. See [read]. */
    val state: Stored? get() = if (store.loaded) store.state else null
    val owner: Owner get() = ownership.owner
    fun mayWebWrite(): Boolean = ownership.mayWebWrite()
    val screensMayCommand: Boolean get() = ownership.screensMayCommand

    /** Once this says true there is a [state]. False: the disk can't be read now; the next call tries again. */
    fun read(): Deferred<Boolean> = inTurn { store.read() }

    fun save(place: HeardPlace): Deferred<Saving> = inTurn { ownership.save(place) }
    fun seek(place: HeardPlace): Deferred<Saving> = inTurn { ownership.seek(place) }

    /** Before a late Play or skip. Whoever stops waiting calls [LookTurn.end], and [undo] if that says it moved. */
    fun look(turn: LookTurn): Deferred<Look> = inTurn { lookFirst.lookFirst(turn) }
    fun undo(turn: LookTurn): Deferred<Unit> = inTurn { lookFirst.undo(turn) }
    fun settleGoTo(): Deferred<Boolean> = inTurn { store.settleGoTo() }
    fun followGoTo(): Deferred<Boolean> = inTurn { store.followGoTo() }

    fun shown(): Deferred<Unit> = inTurn { ownership.shown() }
    /** [elapsedMs] is `SystemClock.elapsedRealtime()` at the event, not the date as in [HeardPlace.atMs]. */
    fun left(elapsedMs: Long): Deferred<Unit> = inTurn { ownership.left(elapsedMs) }
    fun leaveDone(): Deferred<Unit> = inTurn { ownership.leaveDone() }
    fun pageGone(): Deferred<Unit> = inTurn { ownership.pageGone() }

    /** See [PlaceStore.putNarration]. */
    fun putNarration(text: String): Deferred<Boolean> = inTurn { store.putNarration(text) }
    fun putHandoff(handoff: Handoff): Deferred<Boolean> = inTurn { ownership.putHandoff(handoff) }
    fun putProgress(bookId: String, progress: JSONObject, loaded: Boolean): Deferred<Boolean> =
        inTurn { ownership.putProgress(bookId, progress, loaded) }
    /** See [PlaceStore.setPhone]. */
    fun setPhone(phone: PhoneSettings): Deferred<Boolean> = inTurn { store.setPhone(phone) }
    fun takeBack(live: suspend () -> Live?): Deferred<GivenBack> = inTurn { ownership.takeBack(live) }
    fun returned(id: Long, live: suspend () -> Live?): Deferred<GivenBack?> = inTurn { ownership.returned(id, live) }

    /** See [Ownership.forget] and [PlaceStore.forget]. */
    fun forget(last: HeardPlace?): Deferred<Unit> = inTurn { ownership.forget(last) }

    /** See [Ownership.switchTo]. */
    fun switchTo(bookId: String, sleep: Sleep?, limitMs: Long): Deferred<Boolean> = inTurn { ownership.switchTo(bookId, sleep, limitMs) }

    fun sendNow(): Deferred<Sent> = inTurn { sender.sendNow() }
    fun onPlayingTick(): Deferred<Sent?> = inTurn { sender.onPlayingTick() }
}
