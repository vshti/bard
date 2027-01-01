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
import io.github.vshti.bard.keep.orNull
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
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

/** Writes down what is said in an audiobook, on this phone. The page says which file comes next, and keeps the words. */
class Scribe(private val app: Context) {
    private val model = Model(File(app.noBackupFilesDir, "listening"), PARAKEET, app.noBackupFilesDir::getUsableSpace, ::openAt)
    private val awake = app.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bard:scribe").apply { setReferenceCounted(false) }

    /** Kept between two files: reading the model takes seconds. */
    private var ear: Ear? = null
    private val turn = Mutex()
    private var now: Job? = null

    private fun can(): Boolean {
        val memory = ActivityManager.MemoryInfo().also(app.getSystemService(ActivityManager::class.java)::getMemoryInfo)
        return Build.SUPPORTED_64_BIT_ABIS.any { it == "arm64-v8a" || it == "x86_64" } && memory.totalMem >= LEAST_MEMORY
    }

    /** The page's `Ears`. */
    fun state(): JSONObject = JSONObject().put("card", JSONObject.NULL).put("ears", JSONArray().apply {
        if (can()) put(JSONObject().put("name", "parakeet").put("bytes", PARAKEET.bytes).put("room", PARAKEET.room).put("isHere", model.isHere))
    })

    private fun isHeldBack() = sharedDownloads(app).wifiOnly && app.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered

    /** [work] in the place of what was going on. */
    suspend fun alone(work: suspend () -> Unit) {
        val before = now
        now = currentCoroutineContext()[Job]
        before?.cancel()
        turn.withLock { work() }
    }

    suspend fun load(came: (Double) -> Unit) = alone {
        working(null) { went ->
            if (!model.isHere && isHeldBack()) throw NotHeard(Trouble.Wifi)
            model.load {
                went()
                if (isHeldBack()) throw NotHeard(Trouble.Wifi)
                came(it)
            }
        }
    }

    suspend fun remove() {
        rest()
        turn.withLock { withContext(Dispatchers.IO) { model.remove() } }
    }

    /** Tells each piece as it is done, to the end of the file. */
    suspend fun write(task: JSONObject, tell: (JSONObject) -> Unit) = alone {
        val (fileId, fromMs, title) = Reader(task).run { Triple(id("fileId"), ms("fromMs"), orNull("title") { text(it) }) }
        var at = fromMs
        working(title) { went ->
            if (isSignedOut(app)) throw NotHeard(Trouble.Signin)
            if (!model.isHere) throw NotHeard(Trouble.Model)
            fun check() = if (sharedShelf(app).wholeFile(fileId) == null && isHeldBack()) throw NotHeard(Trouble.Wifi) else Unit
            check()
            runInterruptible { Sound(app, fileId, at) }.use { sound ->
                while (true) {
                    val piece = runInterruptible { sound.next() } ?: break
                    val words = JSONArray()
                    for ((ms, text) in hear(piece)) words.put(JSONArray().put(piece.fromMs + ms).put(text).put(100))
                    at = piece.toMs
                    tell(JSONObject().put("toMs", at).put("words", words))
                    went()
                    check()
                }
            }
        }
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
    private suspend fun working(title: String?, work: suspend (went: () -> Unit) -> Unit) = withContext(Dispatchers.IO) {
        var last = SystemClock.elapsedRealtime()
        fun went() {
            last = SystemClock.elapsedRealtime()
            awake.acquire(AWAKE_MS)
        }
        startWriting(app, title)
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

    /** As [rest], and nothing is asked for: a model that came only in part isn't needed either. */
    fun finish() {
        rest()
        CoroutineScope(Dispatchers.IO).launch { turn.withLock { model.giveUp() } }
    }

    /** Nothing more to write for now: its memory is given back. */
    fun rest() {
        stop()
        stopWriting(app)
        // It may be in use for a moment yet.
        CoroutineScope(Dispatchers.Main).launch { turn.withLock { dropEar() } }
    }
}
