package io.github.vshti.bard.update

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.IntentCompat
import androidx.core.content.edit
import androidx.core.content.pm.PackageInfoCompat
import io.github.vshti.bard.R
import io.github.vshti.bard.bridge.MainActivity
import io.github.vshti.bard.drive.UPDATES
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val CONNECT_MS = 10_000
private const val READ_MS = 20_000
private const val CHANNEL = "updates"
private const val NOTICE_ID = 3001

/** Set while Bard installs a version of its own, so that the new one can say that it is there. */
private const val INSTALLING = "installing"

private var shared: Updates? = null

/** The one of the process, on the main thread. */
fun sharedUpdates(app: Context): Updates = shared ?: Updates(
    File(app.cacheDir, "update"), PackageInfoCompat.getLongVersionCode(infoOf(app)), UPDATES, ::openUrl, app.cacheDir::getUsableSpace,
).also { shared = it }

fun versionName(app: Context): String = infoOf(app).versionName.orEmpty()
private fun infoOf(app: Context) = app.packageManager.getPackageInfo(app.packageName, 0)

/** GitHub sends it on to where its files lie. */
private fun openUrl(url: String) = (URL(url).openConnection() as HttpURLConnection).run {
    connectTimeout = CONNECT_MS
    readTimeout = READ_MS
    setRequestProperty("User-Agent", "Bard")
    if (responseCode != HttpURLConnection.HTTP_OK) {
        disconnect()
        throw IOException("$responseCode")
    }
    inputStream
}

/** Android's switch that lets Bard install, which only the listener can turn. */
fun mayInstall(context: Context): Boolean = context.packageManager.canRequestPackageInstalls()
fun installSwitch(context: Context) = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))

private fun notes(context: Context) = context.getSharedPreferences("update", Context.MODE_PRIVATE)
private var answer: CompletableDeferred<UpdateTrouble>? = null

/**
 * Hands [apk] to Android, which ends Bard for it. Android asks the listener the first time; from Android 12 on no more
 * after that. So this only comes back when it went wrong.
 */
suspend fun install(app: Context, apk: File) {
    val failed = CompletableDeferred<UpdateTrouble>().also { answer = it }
    notes(app).edit(commit = true) { putBoolean(INSTALLING, true) }
    try {
        withContext(Dispatchers.IO) { commit(app, apk) }
        throw UpdateFailed(failed.await())
    } catch (_: IOException) {
        throw UpdateFailed(if (app.cacheDir.usableSpace < apk.length()) UpdateTrouble.Full else UpdateTrouble.Failed)
    } catch (_: SecurityException) {
        throw UpdateFailed(UpdateTrouble.NotAllowed)
    } finally {
        notes(app).edit(commit = true) { remove(INSTALLING) }
    }
}

@SuppressLint("RequestInstallPackagesPolicy") // for apps in Google's store, where Bard isn't
private fun commit(app: Context, apk: File) {
    val installer = app.packageManager.packageInstaller
    // Of a try that was left.
    for (old in installer.mySessions) runCatching { installer.abandonSession(old.sessionId) }
    val params = SessionParams(SessionParams.MODE_FULL_INSTALL).apply {
        setAppPackageName(app.packageName)
        setSize(apk.length())
        if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(SessionParams.USER_ACTION_NOT_REQUIRED)
    }
    val id = installer.createSession(params)
    installer.openSession(id).use { session ->
        session.openWrite("Bard", 0, apk.length()).use { to ->
            apk.inputStream().use { it.copyTo(to) }
            session.fsync(to)
        }
        // Android writes its answer into it.
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        session.commit(PendingIntent.getBroadcast(app, id, Intent(app, InstallAnswers::class.java), flags).intentSender)
    }
}

/** Only Android writes to it, by the intent above. */
class InstallAnswers : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_SUCCESS -> Unit
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val ask = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
                try {
                    context.startActivity(ask!!.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (_: Exception) {
                    answer?.complete(UpdateTrouble.Failed)
                }
            }
            PackageInstaller.STATUS_FAILURE_STORAGE -> answer?.complete(UpdateTrouble.Full)
            PackageInstaller.STATUS_FAILURE_BLOCKED -> answer?.complete(UpdateTrouble.NotAllowed)
            else -> answer?.complete(UpdateTrouble.Failed)
        }
    }
}

/** The new version is there. Before Android 17 nothing opens it again, so it says so. */
class Updated : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        File(context.cacheDir, "update").deleteRecursively()
        val byItself = notes(context).getBoolean(INSTALLING, false)
        notes(context).edit(commit = true) { remove(INSTALLING) }
        if (!byItself || !NotificationManagerCompat.from(context).areNotificationsEnabled()) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.channel_updates), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
        )
        val open = PendingIntent.getActivity(
            context, 0, Intent(context, MainActivity::class.java).setAction(Intent.ACTION_MAIN).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE,
        )
        manager.notify(
            NOTICE_ID,
            NotificationCompat.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_lyre)
                .setContentTitle(context.getString(R.string.updated)).setContentText(context.getString(R.string.updated_open))
                .setContentIntent(open).setAutoCancel(true).setSilent(true).build(),
        )
    }
}

/** Bard is open: there is nothing left to say, also when Android opened it before [Updated] hears of it. */
fun hideUpdated(context: Context) {
    notes(context).edit { remove(INSTALLING) }
    context.getSystemService(NotificationManager::class.java).cancel(NOTICE_ID)
}
