package io.github.vshti.bard.keep

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.SystemClock
import io.github.vshti.bard.drive.AppFiles
import io.github.vshti.bard.drive.DriveHttp
import io.github.vshti.bard.drive.sharedTokens
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

private const val JOB_ID = 1

/** The first wait; Android doubles it each time. */
private const val FIRST_WAIT_MS = 30_000L

/** Sends the place once there is a connection, also when Android has closed Bard. */
class RetryJob : JobService() {
    private var sending: Deferred<Sent>? = null

    override fun onStartJob(params: JobParameters): Boolean {
        val keep = sharedKeep(this)
        val sending = keep.sendNow().also { this.sending = it }
        CoroutineScope(Dispatchers.Default).launch { jobFinished(params, runAgain(sending.await(), keep.state)) }
        return true
    }

    /** Android wants it to end, as when the connection is gone. The place is on disk; it starts again later. */
    override fun onStopJob(params: JobParameters): Boolean {
        sending?.cancel()
        return true
    }
}

private class JobRetry(context: Context) : Retry {
    private val scheduler = context.getSystemService(JobScheduler::class.java)
    private val job = JobInfo.Builder(JOB_ID, ComponentName(context, RetryJob::class.java))
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        .setMinimumLatency(FIRST_WAIT_MS)
        .setBackoffCriteria(FIRST_WAIT_MS, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
        .build()

    override fun set() {
        // Setting it again would start the waiting over, and end the job that is running.
        if (scheduler.getPendingJob(JOB_ID) == null) scheduler.schedule(job)
    }

    override fun cancel() = scheduler.cancel(JOB_ID)
}

object PhoneClock : Clock {
    override fun nowMs() = System.currentTimeMillis()
    override fun elapsedMs() = SystemClock.elapsedRealtime()
}

private var shared: Keep? = null

/** The one [Keep] of the process, for the service, the plugin, the widget and [RetryJob]. It waits for nothing. */
@Synchronized
fun sharedKeep(context: Context): Keep = shared ?: context.applicationContext.let { app ->
    val disk = FolderDisk(File(app.noBackupFilesDir, "keep"))
    val tables = FolderTables(File(app.noBackupFilesDir, "narration"))
    Keep(disk, AppFiles(sharedTokens(app), DriveHttp()), PhoneClock, JobRetry(app), tables = tables).also { shared = it }
}
