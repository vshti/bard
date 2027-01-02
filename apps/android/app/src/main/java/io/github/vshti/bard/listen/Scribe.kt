package io.github.vshti.bard.listen

import android.app.ActivityManager
import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import io.github.vshti.bard.books.sharedDownloads
import io.github.vshti.bard.books.sharedShelf
import io.github.vshti.bard.drive.isSignedOut
import io.github.vshti.bard.keep.Reader
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private const val CONNECT_MS = 10_000
private const val READ_MS = 30_000

/** With less memory (a phone "with 4 GB" says 3.6 or so) Android would end the one that listens again and again. */
private const val LEAST_MEMORY = 3_400_000_000L

/** A piece takes seconds, and unpacking the model a minute or two. */
private const val AWAKE_MS = 10 * 60_000L

/** Without a connection it tries again so often, and for so long. */
private const val AGAIN_MS = 10_000L
private const val PATIENT_MS = 8 * 60_000L

/** They are of one book, and another may do. */
private val OF_A_BOOK = setOf(Trouble.Gone, Trouble.Unknown)

/** As Drive's ids are: it becomes the name of a file. */
private val SAFE = Regex("[A-Za-z0-9_-]{1,200}")

/** Files of a model don't ask who wants them: a plain address, without anything of Bard's or the listener's. */
private fun openAt(url: String, from: Long) = (URL(url).openConnection() as HttpURLConnection).run {
    connectTimeout = CONNECT_MS
    readTimeout = READ_MS
    setRequestProperty("User-Agent", "Bard")
    setRequestProperty("Accept-Encoding", "identity")
    setRequestProperty("Range", "bytes=$from-")
    val status = responseCode
    if (status != HttpURLConnection.HTTP_OK && status != HttpURLConnection.HTTP_PARTIAL) {
        disconnect()
        throw IOException("$status")
    }
    inputStream to (status == HttpURLConnection.HTTP_PARTIAL)
}

private var shared: Scribe? = null

/** The one of the process, on the main thread. */
fun sharedScribe(app: Context): Scribe = shared ?: Scribe(app).also { shared = it }

/** Writes down what is said in audiobooks, on this phone. The page says which files, and takes the words when it can. */
class Scribe(private val app: Context) {
    private val model = Model(File(app.noBackupFilesDir, "listening"), PARAKEET, app.noBackupFilesDir::getUsableSpace, ::openAt)
    private val awake = app.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bard:scribe").apply { setReferenceCounted(false) }

    /** Kept between two files: reading the model takes seconds. */
    private var ear: Ear? = null
    private val turn = Mutex()
    private var now: Job? = null
    private val scope = MainScope()
    private val heard = HeardFiles(File(app.noBackupFilesDir, "heard"))
    @Volatile private var later: List<ToHear> = emptyList()

    private fun can(): Boolean {
        val memory = ActivityManager.MemoryInfo().also(app.getSystemService(ActivityManager::class.java)::getMemoryInfo)
        return Build.SUPPORTED_64_BIT_ABIS.any { it == "arm64-v8a" || it == "x86_64" } && memory.totalMem >= LEAST_MEMORY
    }

    /** The page's `Ears`. */
    fun state(): JSONObject = JSONObject().put("card", JSONObject.NULL).put("ears", JSONArray().apply {
        if (can()) put(JSONObject().put("name", "parakeet").put("bytes", PARAKEET.bytes).put("room", PARAKEET.room).put("isHere", model.isHere))
    })

    private fun isHeldBack() = sharedDownloads(app).wifiOnly && app.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered

    /**
     * [work] in the place of what was going on. It goes on without the page, which Android halts a minute after the
     * screen goes off; this only waits until the page's part is done.
     */
    private suspend fun begin(work: suspend (isDone: CompletableDeferred<Unit>) -> Unit) {
        stop()
        val done = CompletableDeferred<Unit>()
        val job = scope.launch {
            turn.withLock {
                try {
                    work(done)
                } catch (e: NotHeard) {
                    done.completeExceptionally(e)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    done.completeExceptionally(NotHeard(Trouble.Failed))
                    dropEar()
                    stopWriting(app)
                }
            }
        }
        now = job
        job.invokeOnCompletion { done.cancel() }
        done.await()
    }

    /** What the page will ask for after this, in this order. */
    fun lineUp(task: JSONObject) {
        later = Reader(task).list("files") { toHear(this) }
    }

    private fun toHear(from: Reader) = from.run { ToHear(id("bookId"), text("title"), id("fileId").also { if (!SAFE.matches(it)) bad("fileId") }, count("size"), ms("fromMs")) }

    /** Then it goes on with what is lined up. */
    suspend fun load(came: (Double) -> Unit) = begin { isDone ->
        working { went ->
            if (!model.isHere) {
                if (isHeldBack()) throw NotHeard(Trouble.Wifi)
                model.load {
                    went()
                    if (isHeldBack()) throw NotHeard(Trouble.Wifi)
                    came(it)
                }
            }
            isDone.complete(Unit)
            hearLater(emptySet(), went)
        }
    }

    suspend fun remove() {
        rest()
        turn.withLock { withContext(Dispatchers.IO) { model.remove(); heard.clear() } }
    }

    /** Tells each piece as it is done, to the end of the file. Then it goes on with what is lined up. */
    suspend fun write(task: JSONObject, tell: (JSONObject) -> Unit) {
        val asked = toHear(Reader(task))
        var told = asked.fromMs
        begin { isDone ->
            working { went ->
                var unheard: String? = null
                if (!isDone.isCompleted) try {
                    hearAll(asked, went) { piece, isAgain ->
                        if (piece.toMs > told) tell(JSONObject().put("toMs", piece.toMs).put("words", piece.words).apply { if (isAgain) put("again", true) })
                        told = maxOf(told, piece.toMs)
                    }
                    isDone.complete(Unit)
                } catch (e: NotHeard) {
                    if (e.why !in OF_A_BOOK) throw e
                    isDone.completeExceptionally(e)
                    unheard = asked.bookId
                }
                hearLater(setOfNotNull(unheard), went)
            }
        }
    }

    /** A book that can't be heard is left to the page, which says so. */
    private suspend fun hearLater(unheard: Set<String>, went: () -> Unit) {
        val left = unheard.toMutableSet()
        while (true) {
            val next = later.firstOrNull { it.bookId !in left && !heard.of(it).isWhole } ?: break
            try {
                hearAll(next, went) { _, _ -> }
            } catch (e: NotHeard) {
                if (e.why !in OF_A_BOOK) throw e
                left += next.bookId
            }
        }
        // The page may be halted, and can't say that this was all.
        dropEar()
        stopWriting(app)
    }

    private suspend fun hearAll(file: ToHear, went: () -> Unit, tell: (piece: HeardPiece, isAgain: Boolean) -> Unit) {
        if (isSignedOut(app)) {
            heard.clear()
            throw NotHeard(Trouble.Signin)
        }
        if (!model.isHere) throw NotHeard(Trouble.Model)
        val before = heard.of(file)
        for (piece in before.pieces) tell(piece, true)
        if (before.isWhole) return
        fun check() = if (sharedShelf(app).wholeFile(file.fileId) == null && isHeldBack()) throw NotHeard(Trouble.Wifi) else Unit
        check()
        startWriting(app, file.title)
        var at = before.pieces.lastOrNull()?.toMs ?: file.fromMs
        runInterruptible { Sound(app, file.fileId, at) }.use { sound ->
            while (true) {
                val piece = runInterruptible { sound.next() } ?: break
                val words = JSONArray()
                for ((ms, text) in hear(piece)) words.put(JSONArray().put(piece.fromMs + ms).put(text).put(100))
                val new = HeardPiece(at, piece.toMs, words)
                keep { heard.add(file, new) }
                at = piece.toMs
                tell(new, false)
                went()
                check()
            }
        }
        keep { heard.end(file) }
    }

    private fun keep(write: () -> Unit) = try {
        write()
    } catch (_: IOException) {
        throw NotHeard(Trouble.Full)
    }

    /** Android may have ended it for its memory: it gets one more try. */
    private suspend fun hear(piece: Piece): List<Word> {
        repeat(2) {
            try {
                val ear = ear ?: Ear.start(app, model.folder).also { ear = it }
                return withContext(Dispatchers.IO) { ear.hear(piece) }
            } catch (_: IOException) {
                dropEar()
            }
        }
        throw NotHeard(Trouble.Failed)
    }

    private fun dropEar() {
        ear?.close()
        ear = null
    }

    /**
     * With a notification, and awake. A connection that is gone for a while is waited for here: from the background the
     * notification couldn't come back, and without it nothing would go on. Anything else gives the memory back.
     * [work] begins again where it was, and calls what it gets each time that it got further.
     */
    private suspend fun working(work: suspend (went: () -> Unit) -> Unit) = withContext(Dispatchers.IO) {
        var last = SystemClock.elapsedRealtime()
        fun went() {
            last = SystemClock.elapsedRealtime()
            awake.acquire(AWAKE_MS)
        }
        startWriting(app, null)
        awake.acquire(AWAKE_MS)
        try {
            while (true) {
                try {
                    return@withContext work(::went)
                } catch (e: NotHeard) {
                    // An interrupt ends a wait for Drive, too, and that is no trouble.
                    currentCoroutineContext().ensureActive()
                    if (e.why != Trouble.Offline || SystemClock.elapsedRealtime() - last > PATIENT_MS) {
                        dropEar()
                        stopWriting(app)
                        throw e
                    }
                    delay(AGAIN_MS)
                }
            }
        } finally {
            awake.release()
        }
    }

    fun stop() {
        now?.cancel()
    }

    /** As [rest], and nothing is asked for: the page has all that was heard, and a model that came only in part isn't needed. */
    fun finish() {
        rest()
        CoroutineScope(Dispatchers.IO).launch { turn.withLock { model.giveUp(); heard.clear() } }
    }

    /** Nothing more to write for now: its memory is given back. */
    fun rest() {
        stop()
        stopWriting(app)
        // It may be in use for a moment yet.
        CoroutineScope(Dispatchers.Main).launch { turn.withLock { dropEar() } }
    }
}
