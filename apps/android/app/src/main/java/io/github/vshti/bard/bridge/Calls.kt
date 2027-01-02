package io.github.vshti.bard.bridge

import io.github.vshti.bard.keep.NotOnScreen
import io.github.vshti.bard.keep.Reader
import io.github.vshti.bard.keep.Unusable
import io.github.vshti.bard.keep.handoffOf
import io.github.vshti.bard.keep.orNull
import io.github.vshti.bard.keep.phoneOf
import io.github.vshti.bard.keep.sleep
import io.github.vshti.bard.keep.sliceOf
import io.github.vshti.bard.keep.unevenOf
import io.github.vshti.bard.play.HeardLog
import io.github.vshti.bard.play.MarkLog
import io.github.vshti.bard.play.Playback
import io.github.vshti.bard.widget.Tint
import io.github.vshti.bard.widget.tintOf
import java.io.IOException
import java.util.Base64
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** The player isn't the screens' to command now. */
class Refused : Exception("refused")

/** What a page hears of a call that failed: never a text of the error, which could name a book or an account. */
fun codeOf(e: Exception): String = when (e) {
    is Refused -> "refused"
    is NotOnScreen -> "not-on-screen"
    is IOException -> "disk"
    is Unusable, is JSONException, is IllegalArgumentException -> "bad-call"
    else -> "failed"
}

/**
 * What the page may ask of the player and of the place; `BardPlugin` in `bridge.ts` has the names. Called on
 * the player's thread, but for [mayWrite], and in the order in which the page asked. A failure is an
 * exception, for [codeOf].
 */
class Calls(
    private val screen: Stage.Screen,
    private val playback: Playback,
    private val isSignedOut: () -> Boolean,
    private val putCover: suspend (bookId: String, image: ByteArray?, tint: Tint?) -> Unit,
    private val dropToken: suspend () -> Unit,
    /** Resolves once it is on disk that nobody is signed in; false when that failed. */
    private val signOutIsOnDisk: suspend () -> Boolean,
    /** Downloads that are under way end, and leave nothing. Whole books stay. */
    private val forgetDownloads: () -> Unit,
    private val heardLog: HeardLog,
    private val markLog: MarkLog,
) {
    // ---- the player

    fun load(data: JSONObject) = command {
        val files = data.opt("fileIds") as? JSONArray ?: throw Unusable("fileIds")
        val fileIds = (0 until files.length()).map { files.opt(it) as? String ?: throw Unusable("fileIds") }
        val inside = Reader(data).orNull("inside") { name ->
            inner(name).run { json.keys().asSequence().associateWith { sliceOf(inner(it)) } }
        }
        val uneven = Reader(data).orNull("uneven") { name ->
            inner(name).run { json.keys().asSequence().associateWith { unevenOf(inner(it)) } }
        }
        playback.load(
            fileIds, Reader(data).count("partIndex").toInt(), Reader(data).rounded("offsetMs"), inside.orEmpty(), uneven.orEmpty(),
        )
    }
    fun play() = command { playback.play() }
    fun pause() = command { playback.pause() }
    fun seek(data: JSONObject) =
        command { playback.seek(Reader(data).count("partIndex").toInt(), Reader(data).rounded("offsetMs")) }
    fun setRate(data: JSONObject) = command { playback.setRate(Reader(data).number("rate")) }
    fun setVolume(data: JSONObject) = command { playback.setVolume(Reader(data).number("volume").toFloat()) }
    fun setEffects(data: JSONObject) =
        command { Reader(data).run { playback.setEffects(flag("skipSilence"), flag("volumeBoost"), flag("calmLoud")) } }
    fun setSleep(data: JSONObject) = command { playback.setSleep(Reader(data).orNull("sleep") { sleep(it) }) }

    /** Plan 6.2: once, and only to the page that has the screen. */
    fun takeNap(): JSONObject {
        if (!screen.isFront) throw NotOnScreen()
        return JSONObject().put("nap", playback.takeNap()?.toJson().orNull())
    }

    /** Plan 9: what was heard without the page. It stays until the page says that it has it. */
    fun heard(): JSONObject {
        if (!screen.isFront) throw NotOnScreen()
        val (rows, upTo) = heardLog.all()
        return JSONObject().put("heard", JSONArray(rows)).put("upTo", upTo)
    }

    fun dropHeard(data: JSONObject) {
        val upTo = Reader(data).count("upTo")
        if (!screen.isFront) throw NotOnScreen()
        heardLog.drop(upTo)
    }

    /** Bookmarks from a watch. They stay until the page says that it has them. */
    fun marks(): JSONObject {
        if (!screen.isFront) throw NotOnScreen()
        val (rows, upTo) = markLog.all()
        return JSONObject().put("marks", JSONArray(rows)).put("upTo", upTo)
    }

    fun dropMarks(data: JSONObject) {
        val upTo = Reader(data).count("upTo")
        if (!screen.isFront) throw NotOnScreen()
        markLog.drop(upTo)
    }

    private inline fun command(work: () -> Boolean) {
        if (!screen.isFront || !work()) throw Refused()
    }

    // ---- the place

    /** From memory, so it may be called on any thread. */
    fun mayWrite(): Boolean = screen.isFront && screen.wasGiven && playback.mayWebWrite()

    /** Ignored, as by its owner, when the listener has signed out: nothing about their books is stored again. */
    suspend fun putHandoff(data: JSONObject) {
        val handoff = handoffOf(data.optJSONObject("handoff") ?: throw Unusable("handoff"))
        if (screen.isFront && !isSignedOut()) playback.putHandoff(handoff).await()
    }

    /** The narration of an ebook, before the hand-off that names it. */
    suspend fun putNarration(data: JSONObject) {
        val table = Reader(data).text("table")
        if (screen.isFront && !isSignedOut()) playback.putNarration(table).await()
    }

    suspend fun putProgress(data: JSONObject) {
        val bookId = Reader(data).id("bookId")
        val progress = data.optJSONObject("progress") ?: throw Unusable("progress")
        if (screen.isFront && !isSignedOut()) playback.putProgress(bookId, progress).await()
    }

    /** Apart from the hand-off, as there may be no book open on the page. It is nothing of an account's. */
    suspend fun setPhone(data: JSONObject) {
        val phone = phoneOf(Reader(data))
        if (screen.isFront) playback.setPhone(phone).await()
    }

    fun letGo() = screen.letGo()

    /** Whether this Back is still the page's to act on: not when it was so late that Bard has gone to the background. */
    fun actOnBack(data: JSONObject): JSONObject = JSONObject().put("act", screen.actOnBack(Reader(data).count("id")))

    suspend fun leave() {
        if (screen.isFront) playback.leaveDone().join()
    }

    suspend fun takeBack(): JSONObject {
        if (!screen.isFront) throw NotOnScreen()
        return playback.takeBack().await().toJson()
    }

    suspend fun returned(data: JSONObject): JSONObject {
        val id = Reader(data).count("id")
        if (!screen.isFront) throw NotOnScreen()
        return JSONObject().put("back", playback.returned(id).await()?.toJson().orNull())
    }

    suspend fun putCover(data: JSONObject) {
        val bookId = Reader(data).id("bookId")
        val image = Reader(data).orNull("base64") { Base64.getDecoder().decode(text(it)) }
        // Only looks: without it, or with something odd in it, the cover counts all the same.
        val tint = data.optJSONObject("tint")?.run {
            tintOf(optString("tint1"), optString("tint2"), optString("accent"), optString("accentOn"))
        }
        if (!isSignedOut()) putCover(bookId, image, tint)
    }

    // ---- the account

    /**
     * Stops the sound, and drops all that native stored about the account and its books. Each step is taken
     * whatever becomes of the others. The first thing [dropToken] does is to remember that nobody is signed in,
     * so nothing is sent or loaded meanwhile. Nothing is dropped before that is on disk too: else a process that
     * ends here would come back signed in, with its books gone.
     *
     * If that can't be written, signing out goes on, as it is what the listener wants. It is tried again when the
     * rest has made room. Throws IOException if it fails then too: Bard is signed out until its process ends.
     */
    suspend fun signOut() = coroutineScope {
        val token = async(start = CoroutineStart.UNDISPATCHED) { dropToken() }
        var onDisk = false
        try {
            forget { onDisk = signOutIsOnDisk() }
        } finally {
            token.await()
            if (!onDisk && !signOutIsOnDisk()) throw IOException("not on disk")
        }
    }

    /** What signing out leaves behind if the process ends in the middle of it. */
    suspend fun forget(first: suspend () -> Unit = {}) {
        try {
            playback.signOut(first).await()
        } finally {
            forgetDownloads()
            try {
                heardLog.clear()
            } finally {
                try {
                    markLog.clear()
                } finally {
                    putCover("", null, null)
                }
            }
        }
    }
}
