package io.github.vshti.bard.listen

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import io.github.vshti.bard.R
import io.github.vshti.bard.bridge.MainActivity

private const val CHANNEL = "writing"
private const val NOTICE_ID = 5001
private const val TITLE = "title"

/**
 * Runs while an audiobook is written down, so that this goes on with the screen off or another app in front. The page
 * and [Scribe] do the work. Android gives it some hours a day; after them it goes on while Bard is on the screen.
 */
class WriteService : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channel_writing), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
        )
        val open = PendingIntent.getActivity(this, NOTICE_ID, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val title = intent?.getStringExtra(TITLE)
        val notice = NotificationCompat.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_lyre)
            .setContentTitle(getString(if (title == null) R.string.writing_prepares else R.string.writing))
            .setContentText(title).setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true).build()
        val type = when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            else -> 0
        }
        try {
            // Not through ServiceCompat: it takes away the types it doesn't know, and this one is among them.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(NOTICE_ID, notice, type) else startForeground(NOTICE_ID, notice)
        } catch (_: IllegalStateException) {
            stopSelf() // Bard has left the screen already, or the hours of today are used up
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) = stopSelf()

    /** Bard was swiped away, and the page with it: nobody would keep the words. */
    override fun onTaskRemoved(rootIntent: Intent?) = stopSelf()
}

fun startWriting(app: Context, title: String?) {
    try {
        app.startService(Intent(app, WriteService::class.java).putExtra(TITLE, title))
    } catch (_: IllegalStateException) {
        // Not from the background. It goes on as long as Android lets it, and the next time Bard is opened.
    }
}

fun stopWriting(app: Context) {
    app.stopService(Intent(app, WriteService::class.java))
}
