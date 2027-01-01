package io.github.vshti.bard.drive

import android.content.Context
import android.os.SystemClock
import io.github.vshti.bard.bridge.KeystoreLock
import io.github.vshti.bard.bridge.LockedText
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private class SavedSignOutMark(context: Context) : SignOutMark {
    private val saved = context.getSharedPreferences("sign-in", Context.MODE_PRIVATE)

    override var signedOut: Boolean
        get() = saved.getBoolean("signedOut", true)
        set(value) = saved.edit().putBoolean("signedOut", value).apply()

    override var adds: Boolean
        get() = saved.getBoolean("adds", false)
        set(value) = saved.edit().putBoolean("adds", value).apply()

    /** They signed in with their own key. Kept apart from the key itself: Android can lose what is locked. */
    var isOwn: Boolean
        get() = saved.getBoolean("own", false)
        set(value) = saved.edit().putBoolean("own", value).apply()

    /** The setter writes later. This writes what is not there yet, and returns when it is; false if it can't. */
    suspend fun isOnDisk(): Boolean =
        withContext(Dispatchers.IO) { saved.edit().putBoolean("signedOut", signedOut).commit() }
}

private var shared: Tokens? = null
private var sharedKey: OwnKey? = null

/** The listener's own Google key, locked with one that Android gives nobody. */
@Synchronized
fun sharedOwnKey(context: Context): OwnKey = sharedKey ?: context.applicationContext.let { app ->
    val file = LockedText(File(app.noBackupFilesDir, "google-key"), KeystoreLock("bard-google"))
    OwnKey(file::read, file::write).also { sharedKey = it }
}

/** Signed in as before Bard took keys of their own, and with none yet. It uses the disk. */
fun isOldSignIn(context: Context): Boolean =
    SavedSignOutMark(context.applicationContext).run { !signedOut && !isOwn } && !sharedOwnKey(context).isSignedIn

/** Call before [Tokens.signedIn]. */
fun ownsSignIn(context: Context) {
    SavedSignOutMark(context.applicationContext).isOwn = true
}

/** One [Tokens] for the whole process, so that the screens and the player share its queue. */
@Synchronized
fun sharedTokens(context: Context): Tokens = shared ?: context.applicationContext.let { app ->
    val mark = SavedSignOutMark(app)
    val own = sharedOwnKey(app)
    val google = EitherGoogle(OwnGoogle(own, WebDesk(), SystemClock::elapsedRealtime), oldGoogleOf(app)) { mark.isOwn || own.isSignedIn }
    Tokens(google, mark, SystemClock::elapsedRealtime).also { shared = it }
}

/** Whether the listener has signed out of Bard, or never signed in. Reads the disk the first time. */
fun isSignedOut(context: Context): Boolean = SavedSignOutMark(context.applicationContext).signedOut

/** Waits until what [isSignedOut] says is on disk; false when that failed. */
suspend fun signOutIsOnDisk(context: Context): Boolean = SavedSignOutMark(context.applicationContext).isOnDisk()
