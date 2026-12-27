package io.github.vshti.bard.books

import android.Manifest.permission.ACCESS_NETWORK_STATE
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import androidx.annotation.RequiresPermission
import androidx.core.app.NotificationCompat
import io.github.vshti.bard.R
import io.github.vshti.bard.bridge.MainActivity
import io.github.vshti.bard.bridge.OPEN_DOWNLOADS
import io.github.vshti.bard.drive.DRIVE_BASE
import io.github.vshti.bard.drive.DriveStream
import io.github.vshti.bard.drive.sharedTokens
import io.github.vshti.bard.keep.PhoneClock
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** [io.github.vshti.bard.keep.RetryJob] is the other one. */
private const val JOB_ID = 2
private const val NOTICE_ID = 2
private const val CHANNEL = "downloads"

/** The first wait after a lost connection; Android doubles it each time. */
private const val FIRST_WAIT_MS = 30_000L

/** [userInitiated]: Android lets it run as long as it takes, which it does from Android 14 on. */
data class JobRule(val userInitiated: Boolean, val unmetered: Boolean)

fun jobRule(sdk: Int, wifiOnly: Boolean) = JobRule(userInitiated = sdk >= 34, unmetered = wifiOnly)

/** The same text as on the Downloads screen (`formatBytes` in `libraryView.ts`). */
fun progressText(done: Long, total: Long): String =
    "${bytesText(done)} of ${bytesText(total)} · ${percentOf(done, total)}%"

private fun percentOf(done: Long, total: Long): Int = if (total > 0) (done * 100 / total).toInt() else 0

private fun bytesText(bytes: Long): String {
    val (size, unit) = listOf(1_000_000_000L to "GB", 1_000_000L to "MB", 1_000L to "KB").firstOrNull { bytes >= it.first }
        ?: return "$bytes B"
    return String.format(Locale.ROOT, "%.1f", bytes.toDouble() / size).removeSuffix(".0") + " $unit"
}

/**
 * Has Android run [Downloads.run], with Bard closed too. The notification is there as long as it runs, and
 * makes no sound. It decides nothing.
 */
class DownloadJob : JobService() {
    private val scope = MainScope()
    private var work: Job? = null

    /** The words in the notification: most of what [Downloads] tells changes none of them. */
    private var says = ""

    override fun onStartJob(params: JobParameters): Boolean {
        val downloads = sharedDownloads(this)
        says = ""
        // Cancelled just now. From Android 14 on one that runs must have a notification.
        if (!show(params, downloads)) return false
        val listener: DownloadListener = { _, _ -> scope.launch { if (work?.isActive == true) show(params, downloads) } }
        val before = work
        work = scope.launch {
            before?.join()
            downloads.add(listener)
            val again = try {
                withContext(Dispatchers.Default) { downloads.run() }
            } finally {
                downloads.remove(listener)
            }
            if (work === coroutineContext.job) work = null
            hide()
            jobFinished(params, again)
        }
        return true
    }

    /** Android wants it to end, as when Wi-Fi is gone. What came is on disk; it goes on from there later. */
    override fun onStopJob(params: JobParameters): Boolean {
        work?.cancel()
        hide()
        return true
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    /** False when there is nothing to show. */
    private fun show(params: JobParameters, downloads: Downloads): Boolean {
        val (book, going) = downloads.current ?: return false
        val text = "${book.bookId} ${progressText(going.done, going.total)}"
        if (text == says) return true
        says = text
        val notice = noticeOf(this, book, going)
        if (Build.VERSION.SDK_INT >= 34) setNotification(params, NOTICE_ID, notice, JOB_END_NOTIFICATION_POLICY_REMOVE)
        else getSystemService(NotificationManager::class.java).notify(NOTICE_ID, notice)
        return true
    }

    private fun hide() = hideNotice(this)
}

/** From Android 14 on it goes with its job. */
private fun hideNotice(context: Context) {
    if (Build.VERSION.SDK_INT < 34) context.getSystemService(NotificationManager::class.java).cancel(NOTICE_ID)
}

/** The book in the notification, and its number: a press of Cancel says which it was for, and names no book. */
private var shownBook = ""
private var shownNumber = 0

private fun noticeOf(context: Context, book: Wanted, going: Loading.Going): Notification {
    val channel = NotificationChannel(CHANNEL, context.getString(R.string.channel_downloads), NotificationManager.IMPORTANCE_LOW)
    channel.setSound(null, null)
    channel.enableVibration(false)
    channel.setShowBadge(false)
    context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    if (book.bookId != shownBook) {
        shownBook = book.bookId
        shownNumber++
    }
    val open = PendingIntent.getActivity(
        context, 0, Intent(context, MainActivity::class.java).setAction(OPEN_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        PendingIntent.FLAG_IMMUTABLE,
    )
    val cancel = PendingIntent.getBroadcast(
        context, shownNumber, Intent(context, DownloadKeys::class.java).putExtra(NUMBER, shownNumber), PendingIntent.FLAG_IMMUTABLE,
    )
    return NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.ic_lyre)
        .setContentTitle(context.getString(R.string.downloading, book.title))
        .setContentText(progressText(going.done, going.total))
        .setProgress(100, percentOf(going.done, going.total), false)
        .setContentIntent(open)
        .addAction(0, context.getString(R.string.download_cancel), cancel)
        .setCategory(NotificationCompat.CATEGORY_PROGRESS)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setOngoing(true)
        .build()
}

private const val NUMBER = "number"

/** Cancel in the notification. */
class DownloadKeys : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // First, as it takes away a notification of a process that ended.
        val downloads = sharedDownloads(context)
        // A press on the book before, whose notification was just replaced, is not for this one.
        if (intent.getIntExtra(NUMBER, 0) != shownNumber || shownNumber == 0) return
        val bookId = shownBook
        val done = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                downloads.remove(bookId)
            } finally {
                done.finish()
            }
        }
    }
}

private class JobRunner(private val context: Context) : Downloads.Runner {
    private val scheduler = context.getSystemService(JobScheduler::class.java)
    private val networks = context.getSystemService(ConnectivityManager::class.java)

    /** What Android said last of the network; null before it said anything. */
    @Volatile private var said: Kind? = null

    override fun start(wifiOnly: Boolean, bytes: Long) {
        val rule = jobRule(Build.VERSION.SDK_INT, wifiOnly)
        // Android refuses it while Bard isn't on the screen. An ordinary one takes longer, but it comes.
        if (rule.userInitiated && scheduler.schedule(jobOf(rule, bytes)) == JobScheduler.RESULT_SUCCESS) return
        scheduler.schedule(jobOf(rule.copy(userInitiated = false), bytes))
    }

    @SuppressLint("NewApi") // `jobRule` looks at the version.
    private fun jobOf(rule: JobRule, bytes: Long): JobInfo = JobInfo.Builder(JOB_ID, ComponentName(context, DownloadJob::class.java))
        .setRequiredNetworkType(if (rule.unmetered) JobInfo.NETWORK_TYPE_UNMETERED else JobInfo.NETWORK_TYPE_ANY)
        .setBackoffCriteria(FIRST_WAIT_MS, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
        .apply {
            // The size only here: an ordinary job that can't do it all within its ten minutes would never be started.
            if (rule.userInitiated) setUserInitiated(true).setEstimatedNetworkBytes(bytes, 0)
        }
        .build()

    override fun stop() {
        scheduler.cancel(JOB_ID)
        hideNotice(context)
    }

    @RequiresPermission(ACCESS_NETWORK_STATE)
    override fun waitsFor(wifiOnly: Boolean): Waits? = lacking(said ?: kindOf(networks.activeNetwork), wifiOnly)

    @RequiresPermission(ACCESS_NETWORK_STATE)
    override fun watch(changed: () -> Unit) = networks.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
        // While one of these runs, asking Android could still give the network before.
        override fun onCapabilitiesChanged(network: Network, now: NetworkCapabilities) = hear(kindOf(now))
        override fun onLost(network: Network) = hear(kindOf(null as NetworkCapabilities?))

        /** The strength of the signal comes this way too, every few seconds. */
        private fun hear(now: Kind) {
            if (now == said) return
            said = now
            changed()
        }
    })

    @RequiresPermission(ACCESS_NETWORK_STATE)
    override fun connect(url: URL, wifiOnly: Boolean): HttpURLConnection {
        val network = networks.activeNetwork
        if (network == null || lacking(kindOf(network), wifiOnly) != null) throw IOException("no network for it")
        return network.openConnection(url) as HttpURLConnection
    }

    @RequiresPermission(ACCESS_NETWORK_STATE)
    private fun kindOf(network: Network?) = kindOf(networks.getNetworkCapabilities(network))

    private fun kindOf(now: NetworkCapabilities?): Kind {
        val connected = now?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        return Kind(connected, connected && now.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED))
    }

    private fun lacking(kind: Kind, wifiOnly: Boolean): Waits? =
        if (wifiOnly && !kind.free) Waits.Wifi else if (!kind.connected) Waits.Connection else null

    private data class Kind(val connected: Boolean, val free: Boolean)
}

private var shared: Downloads? = null
private var sharedBooks: Shelf? = null

/** What is on the phone; the player reads from it. */
@Synchronized
fun sharedShelf(context: Context): Shelf =
    sharedBooks ?: Shelf(File(context.applicationContext.noBackupFilesDir, "books")).also { sharedBooks = it }

/** The one [Downloads] of the process, for the job, its notification and the screens. */
@Synchronized
fun sharedDownloads(context: Context): Downloads = shared ?: context.applicationContext.let { app ->
    val folder = app.noBackupFilesDir
    hideNotice(app) // of a process that ended halfway: nothing else would
    Downloads(
        sharedShelf(app), File(folder, "downloads.json"), { DriveStream(sharedTokens(app), DRIVE_BASE, connect = it) },
        folder::getUsableSpace, PhoneClock, CoroutineScope(SupervisorJob() + Dispatchers.IO), JobRunner(app),
    ).also { shared = it }
}
