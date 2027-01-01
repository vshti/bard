package io.github.vshti.bard.drive

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import io.github.vshti.bard.R
import io.github.vshti.bard.bridge.MainActivity

private const val CHANNEL = "sign-in"
private const val NOTICE_ID = 4001

/**
 * Runs while the listener is in the browser to sign in. Without it Android may stop Bard meanwhile, and then nobody
 * answers when Google sends the browser back. It has three minutes; after them Bard still answers once it is opened.
 */
class SignInWait : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channel_sign_in), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
        )
        val open = PendingIntent.getActivity(this, NOTICE_ID, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notice = NotificationCompat.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_lyre)
            .setContentTitle(getString(R.string.sign_in_waits)).setContentIntent(open).build()
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE else 0
        try {
            ServiceCompat.startForeground(this, NOTICE_ID, notice, type)
        } catch (_: IllegalStateException) {
            stopSelf() // Bard has left the screen already
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int) = stopSelf()
}

/** Bard has to be on the screen. */
fun startSignInWait(app: Context) {
    try {
        app.startService(Intent(app, SignInWait::class.java))
    } catch (_: IllegalStateException) {
        // It only makes the sign-in surer.
    }
}

fun stopSignInWait(app: Context) {
    app.stopService(Intent(app, SignInWait::class.java))
}
