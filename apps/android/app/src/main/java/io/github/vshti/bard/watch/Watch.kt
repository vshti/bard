package io.github.vshti.bard.watch

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import io.github.vshti.bard.R
import io.github.vshti.bard.bridge.MainActivity
import io.github.vshti.bard.drive.isSignedOut
import io.github.vshti.bard.keep.PhoneClock
import io.github.vshti.bard.keep.sharedKeep
import io.github.vshti.bard.play.MarkLog
import io.github.vshti.bard.play.Playback
import io.github.vshti.bard.play.canStartPlaying
import io.github.vshti.bard.play.sharedPlayback
import io.github.vshti.bard.play.textOf
import kotlinx.coroutines.CoroutineScope
import org.json.JSONObject

// A Garmin watch as a remote. Its app asks Garmin Connect on this phone for a web page, and the page is Bard's: the way
// that Garmin has for messages to another app lost them all in 2026 (their CIQQA-4631).

private const val NOTES = "bard-watch"
private const val ON = "on"
private const val ALLOWED = "allowed"
private const val CHANNEL = "watch"
private const val NOTICE_ID = 4003

private fun notes(app: Context) = app.getSharedPreferences(NOTES, Context.MODE_PRIVATE)
private fun isOn(app: Context) = notes(app).getBoolean(ON, false)

private var guests: Guests? = null
private fun sharedGuests(app: Context): Guests = guests ?: Guests(
    PhoneClock, { notes(app).getStringSet(ALLOWED, null).orEmpty() }, { notes(app).edit(commit = true) { putStringSet(ALLOWED, it) } },
).also { guests = it }

private var server: WatchServer? = null

/** For as long as the process of Bard lives. On the player's thread. */
fun hostWatch(app: Context, playback: Playback, marks: MarkLog, scope: CoroutineScope) {
    val desk = Desk(playback, marks, PhoneClock, { app.getString(textOf(it)) }, { isSignedOut(app) }) {
        sharedKeep(app).run {
            read().await()
            canStartPlaying(state, isSignedOut(app))
        }
    }
    server = WatchServer(WATCH_PORT, scope) { ask ->
        val guests = sharedGuests(app)
        if (guests.isAllowed(ask.secret) && ask.body.optString("do") == "tryKey") { // EXPERIMENT
            val audio = app.getSystemService(android.media.AudioManager::class.java)
            for (way in 0..1) audio.dispatchMediaKeyEvent(android.view.KeyEvent(way, android.view.KeyEvent.KEYCODE_MEDIA_PLAY))
            kotlinx.coroutines.delay(3_000)
        }
        if (guests.isAllowed(ask.secret)) desk.answer(ask.body) else guests.asks(ask.secret)?.let { JSONObject().put("v", 1).put("ask", it) }
    }
    server?.open(isOn(app))
}

/** What the page shows of it: `Watch` in `platform/types.ts`. */
fun watchOf(app: Context): JSONObject =
    JSONObject().put("on", isOn(app)).put("watches", sharedGuests(app).count).put("code", sharedGuests(app).code ?: JSONObject.NULL)

/** While Bard is on the screen. */
fun setWatch(app: Context, on: Boolean) {
    notes(app).edit(commit = true) { putBoolean(ON, on) }
    server?.open(on)
    if (on) stayForWatch(app) else waiting?.end()
}

fun allowWatch(app: Context, code: String): Boolean = sharedGuests(app).allow(code)
fun forgetWatches(app: Context) = sharedGuests(app).forgetAll()

/** Each time that Bard comes to the screen: only then Android lets what this starts make sound later, without the screen. */
fun stayForWatch(app: Context) {
    if (!isOn(app)) return
    try {
        ContextCompat.startForegroundService(app, Intent(app, WatchWait::class.java))
    } catch (_: IllegalStateException) {
        // Bard has left the screen already. The watch has it as long as Android leaves it there.
    }
}

/** None yet when it was only just asked for: then it sees itself that it is not wanted any more. */
private var waiting: WatchWait? = null

/** Keeps Bard there, so that the watch finds it. It waits without using anything. */
class WatchWait : Service() {
    override fun onCreate() {
        waiting = this
    }

    override fun onDestroy() {
        waiting = null
    }

    fun end() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channel_watch), NotificationManager.IMPORTANCE_MIN).apply { setShowBadge(false) },
        )
        val open = PendingIntent.getActivity(this, NOTICE_ID, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notice = NotificationCompat.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_lyre)
            .setContentTitle(getString(R.string.watch_waits)).setContentIntent(open).setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_MIN).build()
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE else 0
        try {
            ServiceCompat.startForeground(this, NOTICE_ID, notice, type)
        } catch (_: IllegalStateException) {
            // Started again by Android, with Bard off the screen.
        }
        if (!isOn(this)) {
            end()
            return START_NOT_STICKY
        }
        sharedPlayback(this) // which opens the server
        return START_STICKY
    }
}

/** The phone has restarted, or Bard was updated: the watch finds it again without Bard being opened first. */
class WatchAgain : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) stayForWatch(context.applicationContext)
    }
}
