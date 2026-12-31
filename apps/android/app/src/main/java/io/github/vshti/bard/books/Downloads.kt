package io.github.vshti.bard.books

import io.github.vshti.bard.drive.DriveRefused
import io.github.vshti.bard.drive.DriveStream
import io.github.vshti.bard.keep.Clock
import io.github.vshti.bard.keep.Reader
import io.github.vshti.bard.keep.Unusable
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** [byItself]: nobody asked for it. It waits for Wi-Fi whatever [Downloads.wifiOnly] says, and for the books that were asked for. */
data class Wanted(val bookId: String, val title: String, val parts: List<PartFile>, val byItself: Boolean = false) {
    val bytes get() = parts.sumOf { it.size }
}

/** What a book waits for: Wi-Fi, any connection, or the books before it. */
enum class Waits { Wifi, Connection, Turn }

/** How a book stands. */
sealed interface Loading {
    /** All of it is here. */
    data object Whole : Loading

    /** Nothing of it is here any more, or won't be in a moment. */
    data object Gone : Loading
    data class Going(val done: Long, val total: Long, val waits: Waits?) : Loading
    data class Failed(val why: Failure) : Loading
}

typealias DownloadListener = (bookId: String, state: Loading) -> Unit

private const val TELL_EVERY_MS = 500L

/** This many times in a row without a byte, and it is no hiccup any more. */
private const val TRIES = 3

/**
 * The books to download, one after the other, in the order they were asked for. The list outlives the process.
 * [Runner] sees to it that [run] is called when Android allows, also with Bard closed.
 *
 * Its monitor guards all of it, and listeners are called inside it, so that they hear everything in its order:
 * they may be called on any thread, and must only hand it on. It uses the disk, so call it in the background;
 * only [states] and [current] are quick.
 */
class Downloads(
    private val shelf: Shelf,
    private val queueFile: File,
    /** What reads from Drive, over the connections that it is given. */
    private val open: (connect: (URL) -> HttpURLConnection) -> DriveStream,
    private val freeBytes: () -> Long,
    private val clock: Clock,
    private val scope: CoroutineScope,
    private val runner: Runner,
    private val againMs: Long = 1_000,
) {
    interface Runner {
        /** Has [run] called when there is a network for it. In place of the start before, also one that runs. */
        fun start(wifiOnly: Boolean, bytes: Long)
        fun stop()

        /** What is missing right now; null when it may start. */
        fun waitsFor(wifiOnly: Boolean): Waits?

        /** Says from now on, on any thread, when [waitsFor] may have another answer. */
        fun watch(changed: () -> Unit)

        /**
         * A connection that can't leave the network of this moment. Throws an IOException when that is none for it.
         * Android ends [run] only a while after Wi-Fi went, and until then all goes over mobile data by itself.
         */
        fun connect(url: URL, wifiOnly: Boolean): HttpURLConnection
    }

    private val kept = read()
    private val queue = kept.queue.toMutableList()

    /** Until Retry or Cancel. Kept on disk too: with Bard closed nobody sees it fail. */
    private val failed = LinkedHashMap(kept.failed.associateBy { it.first.bookId })

    /** Their files are about to be deleted. */
    private val leaving = mutableSetOf<String>()
    private val listeners = mutableListOf<DownloadListener>()
    private val oneAtATime = Mutex()

    /** [run] is on its way. */
    private var running = false

    /** The book it is at, and how much of that is here. */
    private var loading: Wanted? = null
    private var work: Job? = null
    private var here = 0L
    private var toldAtMs = 0L

    /** The last [run] got nothing from Drive. */
    private var offline = false

    /** Ends [run] as if Android had: the next start has other rules. */
    private var startsAnew = false

    /** Whether the last start was for Wi-Fi alone; null before this process made one. */
    private var startedForWifi: Boolean? = null

    init {
        // Leftovers of a book that was cancelled or failed, when the process ended before they were gone.
        scope.launch {
            synchronized(this@Downloads) {
                for (id in shelf.books()) if (!isWanted(id) && !shelf.isWhole(id)) quietly { shelf.remove(id) }
            }
        }
    }

    var wifiOnly: Boolean = kept.wifiOnly
        @Synchronized get
        @Synchronized set(value) {
            if (value == field) return
            field = value
            quietly(::save)
            if (queue.isEmpty()) return
            if (running) {
                startsAnew = true
                work?.cancel()
            }
            start()
            tell(queue.first().bookId)
        }

    init {
        runner.watch { scope.launch { networkChanged() } }
    }

    /** Android can end [run] before it has another network in place of Wi-Fi: what it waits for is known only now. */
    @Synchronized
    private fun networkChanged() {
        if (!running) queue.firstOrNull()?.let { tell(it.bookId) }
    }

    @Synchronized
    fun add(asked: Wanted) {
        // Asked for once, it stays so.
        val book = if (queue.any { it.bookId == asked.bookId && !it.byItself }) asked.copy(byItself = false) else asked
        failed -= book.bookId
        leaving -= book.bookId
        try {
            shelf.put(book.bookId, book.parts)
            val at = queue.indexOfFirst { it.bookId == book.bookId }
            if (shelf.isWhole(book.bookId)) {
                queue.removeAll { it.bookId == book.bookId }
                save()
                return tellAll(book.bookId, Loading.Whole)
            }
            if (at < 0 || queue[at] != book) {
                val before = if (at < 0) null else queue.removeAt(at)
                val place = when {
                    before?.byItself == book.byItself -> at
                    book.byItself -> -1
                    else -> queue.indexOfFirst { it.byItself }
                }
                queue.add(if (place < 0) queue.size else place, book)
                if (at >= 0 && loading?.bookId == book.bookId) work?.cancel() // it is at the old files
            }
            save()
        } catch (_: IOException) {
            queue.removeAll { it.bookId == book.bookId }
            return fail(book, if (freeBytes() < KEEP_FREE) Failure.Full else Failure.Other)
        }
        tell(book.bookId)
        if (!running) start()
    }

    /** Nothing of it stays on the phone. */
    fun cancel(bookId: String) {
        drop(bookId)
    }

    suspend fun remove(bookId: String) = drop(bookId).join()

    /** Bard was opened: Android may have been waiting for long, or have forgotten it. */
    @Synchronized
    fun resume() {
        if (queue.isNotEmpty() && !running) start()
    }

    /** The listener signed in: that may be what was missing. */
    @Synchronized
    fun signedIn() {
        val again = failed.values.filter { it.second == Failure.SignIn }.map { it.first }
        again.forEach(::add)
        if (again.isEmpty()) resume()
    }

    /** The listener signed out. Whole books stay. */
    @Synchronized
    fun forgetQueue() {
        (queue.map { it.bookId } + failed.keys).forEach(::drop)
    }

    @Synchronized
    private fun drop(bookId: String): Job {
        val old = work.takeIf { loading?.bookId == bookId }
        val hadFailed = failed.remove(bookId) != null
        if (queue.removeAll { it.bookId == bookId } || hadFailed) quietly(::save)
        old?.cancel()
        leaving += bookId
        tellAll(bookId, Loading.Gone)
        if (queue.isEmpty() && !running) runner.stop()
        return scope.launch {
            old?.join()
            synchronized(this@Downloads) { if (leaving.remove(bookId)) quietly { shelf.remove(bookId) } }
        }
    }

    private fun needsWifi(book: Wanted?) = wifiOnly || book?.byItself == true

    /** The network that the last start asked for isn't what the next book needs. */
    private fun startedForOther() = queue.isNotEmpty() && !startsAnew && startedForWifi.let { it != null && it != needsWifi(queue.first()) }

    private fun isWanted(bookId: String) = bookId in failed || queue.any { it.bookId == bookId }

    private fun start() {
        offline = false
        val forWifi = needsWifi(queue.firstOrNull())
        startedForWifi = forWifi
        runner.start(forWifi, queue.sumOf { it.bytes - shelf.bytesOf(it.bookId) }.coerceAtLeast(0))
    }

    // ---- what is told of it

    /** Every book that is on its way, or failed. */
    @Synchronized
    fun states(): Map<String, Loading> =
        queue.associate { it.bookId to goingOf(it) } + failed.mapValues { Loading.Failed(it.value.second) }

    /** The books that are here with all their files. */
    @Synchronized
    fun whole(): List<String> = shelf.books().filter { it !in leaving && !isWanted(it) && shelf.isWhole(it) }

    /** Nothing is told while [work] runs: what it hands on can't be older than what is told after it. */
    @Synchronized
    fun inOrder(work: () -> Unit) = work()

    /** The book that is loading, or that will be the first to; for the notification. */
    val current: Pair<Wanted, Loading.Going>?
        @Synchronized get() = (loading ?: queue.firstOrNull())?.let { it to goingOf(it) }

    private fun goingOf(book: Wanted): Loading.Going {
        val isLoading = loading?.bookId == book.bookId
        val done = if (isLoading) here else shelf.bytesOf(book.bookId)
        val waits = when {
            isLoading -> null
            loading != null || queue.firstOrNull()?.bookId != book.bookId -> Waits.Turn
            running -> null
            else -> runner.waitsFor(needsWifi(book)) ?: Waits.Connection.takeIf { offline }
        }
        return Loading.Going(done.coerceAtMost(book.bytes), book.bytes, waits)
    }

    @Synchronized
    fun add(listener: DownloadListener) {
        listeners += listener
    }

    @Synchronized
    fun remove(listener: DownloadListener) {
        listeners -= listener
    }

    private fun tell(bookId: String) {
        states()[bookId]?.let { tellAll(bookId, it) }
    }

    private fun tellAll(bookId: String, state: Loading) {
        toldAtMs = clock.elapsedMs()
        listeners.toList().forEach { it(bookId, state) }
    }

    // ---- the work

    /** Downloads what there is. True when something is left, to be tried again later. Cancelling it keeps what came. */
    suspend fun run(): Boolean = oneAtATime.withLock {
        synchronized(this) {
            running = true
            offline = false
            startsAnew = false
        }
        try {
            while (true) if (!loadOrFail(next() ?: break)) break
            synchronized(this) { queue.isNotEmpty() }
        } finally {
            synchronized(this) {
                running = false
                // Asked for while one that waits for Wi-Fi was loading: it must not wait for that too.
                if (startedForOther()) start()
                queue.firstOrNull()?.let { tell(it.bookId) }
            }
        }
    }

    /** Whoever adds a book after the last one was done has to start this anew, so that is told in the same step. */
    @Synchronized
    private fun next(): Wanted? {
        if (startedForOther()) {
            startsAnew = true
            start()
        }
        running = queue.isNotEmpty() && !startsAnew
        return queue.firstOrNull()?.takeIf { running }
    }

    /** False when there is no connection. */
    private suspend fun loadOrFail(book: Wanted): Boolean {
        var connected = true
        coroutineScope {
            val job = launch(start = CoroutineStart.LAZY) {
                val failure = try {
                    connected = loadAll(book)
                    if (!connected) return@launch
                    null
                } catch (e: FetchFailed) {
                    e.why
                }
                synchronized(this@Downloads) {
                    if (queue.none { it == book }) return@synchronized // cancelled in the last moment
                    queue -= book
                    if (failure != null) return@synchronized fail(book, failure)
                    quietly(::save)
                    tellAll(book.bookId, Loading.Whole)
                }
            }
            synchronized(this@Downloads) {
                here = shelf.bytesOf(book.bookId)
                // It can be cancelled from here on, and it may have been since it was picked.
                if (queue.none { it == book } || startsAnew) return@synchronized job.cancel()
                loading = book
                work = job
                tell(book.bookId)
            }
            try {
                job.join()
            } finally {
                synchronized(this@Downloads) {
                    loading = null
                    work = null
                }
            }
        }
        return connected
    }

    private fun fail(book: Wanted, why: Failure) {
        failed[book.bookId] = book to why
        quietly(::save)
        tellAll(book.bookId, Loading.Failed(why))
    }

    /** Throws [FetchFailed]. False when nothing comes any more. */
    private suspend fun loadAll(book: Wanted): Boolean {
        if (freeBytes() - (book.bytes - shelf.bytesOf(book.bookId)) < KEEP_FREE) throw FetchFailed(Failure.Full)
        for (part in book.parts) {
            if (shelf.has(book.bookId, part)) continue
            val before = shelf.bytesOf(book.bookId) - shelf.loading(book.bookId, part.fileId).length()
            var tries = 0
            while (true) {
                var brought = false
                try {
                    fetch(shelf, book.bookId, part, { open { runner.connect(it, needsWifi(book)) } }, freeBytes) {
                        brought = true
                        progress(book, before + it)
                    }
                    break
                } catch (e: FetchFailed) {
                    throw e
                } catch (e: IOException) {
                    tries = if (brought) 1 else tries + 1
                    if (tries == TRIES) {
                        if (e is DriveRefused) throw FetchFailed(Failure.Other)
                        synchronized(this) { offline = true }
                        return false
                    }
                    delay(againMs * tries)
                }
            }
        }
        return true
    }

    @Synchronized
    private fun progress(book: Wanted, bytes: Long) {
        if (loading != book) return
        here = bytes
        if (clock.elapsedMs() - toldAtMs >= TELL_EVERY_MS) tell(book.bookId)
    }

    // ---- on disk

    private class Kept(val wifiOnly: Boolean = true, val queue: List<Wanted> = emptyList(), val failed: List<Pair<Wanted, Failure>> = emptyList())

    /** One that can't be read counts as none: what is on the shelf is whole or goes. */
    private fun read(): Kept = try {
        Reader(JSONObject(queueFile.readText())).run {
            if (number("v") != 1.0) bad("v")
            Kept(flag("wifiOnly"), list("queue") { wanted() }, list("failed") { wanted() to why() })
        }
    } catch (_: IOException) {
        Kept()
    } catch (_: JSONException) {
        Kept()
    } catch (_: Unusable) {
        Kept()
    }

    private fun Reader.wanted() = Wanted(id("bookId"), text("title"), list("parts") { partOf(this) }, orNull("byItself") { flag(it) } ?: false)
    private fun Reader.why() = text("why").let { name -> Failure.entries.find { it.name == name } ?: bad("why") }

    private fun Wanted.toJson() = JSONObject().put("bookId", bookId).put("title", title)
        .put("parts", JSONArray(parts.map { it.toJson() })).put("byItself", byItself)

    private fun save() {
        val text = JSONObject().put("v", 1).put("wifiOnly", wifiOnly).put("queue", JSONArray(queue.map { it.toJson() }))
            .put("failed", JSONArray(failed.values.map { (book, why) -> book.toJson().put("why", why.name) })).toString()
        try {
            writeWhole(queueFile, text)
        } catch (e: IOException) {
            if (queue.isEmpty() && failed.isEmpty()) queueFile.delete() // rather the setting lost than a title kept
            throw e
        }
    }

    private inline fun quietly(work: () -> Unit) = try {
        work()
    } catch (_: IOException) {
        // The next change writes all of it again.
    }
}
