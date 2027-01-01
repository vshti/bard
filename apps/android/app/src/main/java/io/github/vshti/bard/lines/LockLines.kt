package io.github.vshti.bard.lines

import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.view.View
import android.widget.RemoteViews
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import io.github.vshti.bard.R
import io.github.vshti.bard.bridge.MainActivity
import io.github.vshti.bard.bridge.OPEN_PLAYER
import io.github.vshti.bard.play.Playback
import io.github.vshti.bard.play.PlaybackListener
import io.github.vshti.bard.play.chapterAt
import io.github.vshti.bard.place.bookMsAt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val CHANNEL = "lines"
private const val ID = 7_001

/** Skipped silence and a jump make it go faster than its speed. */
private const val LOOK_EVERY_MS = 1_000L

/** Android takes away what is refused anyway when it comes faster. */
private const val LEAST_MS = 250L

/** Should the process end, the card goes by itself. While it is there it is posted anew with every row. */
private const val GONE_AFTER_MS = 10 * 60_000L

private val ROWS = intArrayOf(R.id.line_5, R.id.line_4, R.id.line_3, R.id.line_2, R.id.line_1, R.id.line_now)

/** So many letters fit on a row of the card, beside its icon and its edges. */
fun lettersIn(screenDp: Int, fontScale: Float): Int = ((screenDp - 155) / (7 * fontScale)).toInt().coerceIn(16, 60)

/**
 * What is being said, on a card of its own on the lock screen, with what came before it. Only there: it goes when the
 * phone is unlocked. And only while the screen is on, as nobody reads it otherwise. Android's own player has room for
 * two lines, which the book and its chapter need.
 */
class LockLines(
    private val app: Context,
    private val playback: Playback,
    private val scope: CoroutineScope,
    private val store: LineStore = sharedLines(app),
) : PlaybackListener {
    private val notices = NotificationManagerCompat.from(app)
    private val lock = app.getSystemService(KeyguardManager::class.java)
    private val power = app.getSystemService(PowerManager::class.java)
    private var following: Job? = null
    private var looked: String? = null
    /** What the card says. Null: there is none. */
    private var shown: Said? = null

    init {
        val channel = NotificationChannel(CHANNEL, app.getString(R.string.channel_lines), NotificationManager.IMPORTANCE_DEFAULT)
        // Not a low one instead: phones can hide those on the lock screen.
        channel.setSound(null, null)
        channel.enableVibration(false)
        channel.setShowBadge(false)
        channel.lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
        app.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        notices.cancel(ID) // of a process that ended
    }

    override fun changed() {
        val id = playback.shown?.first?.id
        if (playback.showsLines && id != null && id != looked) {
            looked = id
            scope.launch {
                withContext(Dispatchers.IO) { store.open(id) }
                follow()
            }
        }
        follow()
    }

    /** The screen went on or off, or the phone was unlocked. */
    fun screen() {
        shown = shown?.copy(rows = emptyList()) // the phone may have put it away
        follow()
    }

    fun end() {
        following?.cancel()
        hide()
    }

    private fun follow() {
        following?.cancel()
        // As it was when the screen went off, until it is on again.
        if (playback.showsLines && !power.isInteractive) return
        if (!playback.showsLines || !lock.isKeyguardLocked) return hide()
        following = scope.launch {
            while (true) {
                val wait = look()
                if (!playback.hasSound) break
                delay(wait)
            }
        }
    }

    /** How long that is true. */
    private fun look(): Long {
        val (book, spot) = playback.shown ?: return LOOK_EVERY_MS.also { hide() }
        val metrics = app.resources.configuration
        val file = book.files.parts.getOrNull(spot.partIndex)?.fileId
        val said = file?.let { store.of(book.id)?.at(it, spot.offsetMs, ROWS.size, lettersIn(metrics.screenWidthDp, metrics.fontScale)) }
        if (said == null) hide()
        else if (said.rows != shown?.rows) show(said, book.chapterAt(bookMsAt(spot.partIndex, spot.offsetMs, book.files.parts)).title)
        val next = said?.untilMs?.let { ((it - spot.offsetMs) / playback.rate).toLong() } ?: LOOK_EVERY_MS
        return next.coerceIn(LEAST_MS, LOOK_EVERY_MS)
    }

    private fun hide() {
        if (shown == null) return
        shown = null
        notices.cancel(ID)
    }

    @SuppressLint("MissingPermission") // Without it Android shows nothing, and says nothing.
    private fun show(said: Said, chapter: String) {
        shown = said
        val open = PendingIntent.getActivity(
            app, 0, Intent(app, MainActivity::class.java).setAction(OPEN_PLAYER).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE,
        )
        val card = NotificationCompat.Builder(app, CHANNEL)
            .setSmallIcon(R.drawable.ic_lyre)
            .setSubText(chapter)
            .setContentTitle(said.rows.last())
            .setContentText(said.rows.dropLast(1).lastOrNull())
            .setStyle(NotificationCompat.DecoratedCustomViewStyle())
            .setCustomContentView(rows(R.layout.lock_lines_small, said.rows, 2))
            .setCustomBigContentView(rows(R.layout.lock_lines, said.rows, ROWS.size))
            .setContentIntent(open)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(false)
            .setShowWhen(false)
            // A watch would tell of each line.
            .setLocalOnly(true)
            .setTimeoutAfter(GONE_AFTER_MS)
            .build()
        notices.notify(ID, card)
    }

    private fun rows(layout: Int, all: List<String>, count: Int) = RemoteViews(app.packageName, layout).apply {
        ROWS.takeLast(count).asReversed().forEachIndexed { back, id ->
            val row = all.getOrNull(all.lastIndex - back)
            setViewVisibility(id, if (row == null) View.GONE else View.VISIBLE)
            setTextViewText(id, row.orEmpty())
        }
    }
}
