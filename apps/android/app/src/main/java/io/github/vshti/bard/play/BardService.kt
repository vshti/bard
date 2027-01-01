package io.github.vshti.bard.play

import android.annotation.SuppressLint
import android.app.ForegroundServiceStartNotAllowedException
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.BitmapFactory
import android.media.AudioManager
import android.os.Bundle
import android.os.PowerManager
import android.os.Process
import android.view.KeyEvent
import androidx.annotation.OptIn
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.CommandButton
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaButtonReceiver
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSession.ConnectionResult
import androidx.media3.session.MediaSession.ControllerInfo
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import io.github.vshti.bard.R
import io.github.vshti.bard.along.hostAlong
import io.github.vshti.bard.books.sharedShelf
import io.github.vshti.bard.bridge.MainActivity
import io.github.vshti.bard.drive.DRIVE_BASE
import io.github.vshti.bard.drive.DriveStream
import io.github.vshti.bard.drive.isSignedOut
import io.github.vshti.bard.drive.sharedTokens
import io.github.vshti.bard.keep.PhoneClock
import io.github.vshti.bard.keep.Sleep
import io.github.vshti.bard.keep.sharedKeep
import io.github.vshti.bard.lines.LockLines
import io.github.vshti.bard.voice.takesPress
import io.github.vshti.bard.voice.hostVoice
import io.github.vshti.bard.widget.Tint
import io.github.vshti.bard.watch.hostWatch
import io.github.vshti.bard.widget.WidgetPainter
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val CHANNEL = "playing"

/** Android gives a button press ten seconds. The file that is read is small. */
private const val READ_FOR_KEY_MS = 2_000L

private val SLEEP = SessionCommand("sleep", Bundle.EMPTY)

/** Longer than reading the disk, the look in Drive and the start of the player take. After that Android ends it. */
private const val AWAKE_MS = 10_000L

private var shared: Playback? = null
private var unpacked: Unpacked? = null

/** What a player reads the files of a book with, from this phone or from Drive. [slices]: where the sounds of its ebook lie. */
internal fun filesOf(app: Context, slices: Slices): BookSource.Factory {
    // One for all players: two would write over each other's file.
    val sounds = unpacked ?: Unpacked(File(app.cacheDir, "sounds")).also { unpacked = it }
    return BookSource.Factory(sharedShelf(app)::wholeFile, { DriveStream(sharedTokens(app), DRIVE_BASE) }, slices, sounds)
}

/** The one [Playback] of the process, for the service, the plugin and the widget. On the main thread, as all of it. */
fun sharedPlayback(context: Context): Playback = shared ?: context.applicationContext.let { app ->
    val audio = app.getSystemService(AudioManager::class.java)
    val awake = app.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bard:start")
        .apply { setReferenceCounted(false) }
    val slices = Slices()
    Playback(
        engine = ExoEngine(app, filesOf(app, slices)),
        keep = sharedKeep(app),
        clock = PhoneClock,
        scope = MainScope(),
        audioMode = audio::getMode,
        startService = {
            try {
                app.startService(Intent(app, BardService::class.java))
            } catch (_: IllegalStateException) {
                // Not from the background. A press of a button there comes through the service, so it runs already.
            }
        },
        stayAwake = { if (it) awake.acquire(AWAKE_MS) else if (awake.isHeld) awake.release() },
        slices = slices,
        naps = napsOf(app),
    ).also {
        shared = it
        painter = WidgetPainter(app, it).also(it::add)
        it.add(ShakeSensor(app, it))
        heardLog = HeardLog(File(app.noBackupFilesDir, "heard.jsonl"), it, PhoneClock).also(it::add)
        hostAlong(app, it, MainScope())
        val marks = MarkLog(File(app.noBackupFilesDir, "marks.jsonl"), it, PhoneClock).also { log -> markLog = log }
        hostWatch(app, it, marks, MainScope())
        hostVoice(app, it, marks, MainScope())
    }
}

private var heardLog: HeardLog? = null
private var markLog: MarkLog? = null

/** The bookmarks that wait for the page, from the first [sharedPlayback] on. */
fun sharedMarkLog(context: Context): MarkLog {
    sharedPlayback(context)
    return markLog!!
}

/** What was heard without the screens, from the first [sharedPlayback] on. */
fun sharedHeardLog(context: Context): HeardLog {
    sharedPlayback(context)
    return heardLog!!
}

@SuppressLint("StaticFieldLeak") // It has the context of the app, which lives as long.
private var painter: WidgetPainter? = null

/** The one that draws the widgets, from the first [sharedPlayback] on. */
fun sharedPainter(context: Context): WidgetPainter {
    sharedPlayback(context)
    return painter!!
}

/** The cover of the last book, for the notification and the widget. Null takes it away, also when the listener signs out. */
suspend fun putCover(context: Context, bookId: String, image: ByteArray?, tint: Tint? = null) {
    withContext(Dispatchers.IO) { sharedCover(context).put(bookId, image, tint) }
    withContext(Dispatchers.Main) {
        sharedPlayback(context).coverChanged()
        sharedPainter(context).redraw()
    }
}

fun textOf(trouble: Trouble): Int = when (trouble) {
    Trouble.NoConnection -> R.string.trouble_no_connection
    Trouble.SignInNeeded -> R.string.trouble_sign_in
    Trouble.FileChanged -> R.string.trouble_file_changed
    Trouble.CantPlay -> R.string.trouble_cant_play
    Trouble.PhoneFile -> R.string.trouble_phone_file
}

/**
 * Keeps Bard playing without a screen, and is what the notification, the lock screen, headsets, watches and
 * cars talk to. It decides nothing: see [Playback].
 */
@OptIn(UnstableApi::class)
class BardService : MediaLibraryService(), PlaybackListener {
    private val scope = MainScope()
    private lateinit var playback: Playback
    private lateinit var session: MediaLibrarySession
    private lateinit var lines: LockLines
    private var openedCover: String? = null
    private var nextMinute: Job? = null
    private val screenOn = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            changed()
            lines.screen()
            sharedPainter(context).changed()
        }
    }
    /** Whether somebody has unlocked the phone since the screen was last off. */
    private var unlocked = true
    /**
     * The screen goes off soon after the last touch, by itself or by its button. A message lights it too, and
     * nobody is there: then the phone stays locked.
     */
    private val touch = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val isOff = intent.action == Intent.ACTION_SCREEN_OFF
            if (!isOff || unlocked || !getSystemService(KeyguardManager::class.java).isKeyguardLocked) playback.touched()
            unlocked = !isOff
            lines.screen()
        }
    }
    private val lyre by lazy { jpegOf(BitmapFactory.decodeResource(resources, R.drawable.launcher_art)) }

    override fun onCreate() {
        super.onCreate()
        // Set up before Media3 would do it, so that it never makes a sound.
        val channel = NotificationChannel(CHANNEL, getString(R.string.channel_playing), NotificationManager.IMPORTANCE_LOW)
        channel.setSound(null, null)
        channel.enableVibration(false)
        channel.setShowBadge(false)
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        setMediaNotificationProvider(
            DefaultMediaNotificationProvider.Builder(this)
                .setChannelId(CHANNEL).setChannelName(R.string.channel_playing).build()
                .apply { setSmallIcon(R.drawable.ic_lyre) },
        )
        setListener(object : Listener {
            /** Without the service in front Android stops the sound anyway, at a time nobody knows. */
            @RequiresApi(31)
            override fun onForegroundServiceStartNotAllowedException() = playback.session.pause()
        })

        playback = sharedPlayback(this)
        val cover = sharedCover(this)
        val player = ChapterPlayer(playback, { cover.squareOf(it) ?: lyre }, { getString(textOf(it)) }, getString(R.string.app_name))
        val openBard = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        session = MediaLibrarySession.Builder(this, player, Answers())
            .setSessionActivity(openBard)
            // While another app's sound suspends it, the button is a pause.
            .setShowPlayButtonIfPlaybackIsSuppressed(false)
            .setMediaButtonPreferences(buttons())
            .build()
        addSession(session)
        playback.add(this)
        lines = LockLines(applicationContext, playback, scope).also(playback::add)
        ContextCompat.registerReceiver(
            this, screenOn, IntentFilter(Intent.ACTION_SCREEN_ON), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        val touches = IntentFilter(Intent.ACTION_SCREEN_OFF).apply { addAction(Intent.ACTION_USER_PRESENT) }
        ContextCompat.registerReceiver(this, touch, touches, ContextCompat.RECEIVER_NOT_EXPORTED)
        changed()
    }

    override fun onGetSession(controllerInfo: ControllerInfo) = session

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // At once, whatever comes of the press: Android ends an app that is late with this.
        val pressed = intent?.action == Intent.ACTION_MEDIA_BUTTON
        // Media3 posts its notification when it is ready for that, and then only on a change.
        val hasPosted = session.mediaNotificationControllerInfo != null
        if (pressed) goInFront()
        super.onStartCommand(intent, flags, startId)
        // After the press itself, which is waiting its turn on this thread.
        if (pressed && hasPosted) scope.launch { triggerNotificationUpdate() }
        // Not again by itself: that would be a service with nothing to do. A button press starts it anew.
        return START_NOT_STICKY
    }

    @SuppressLint("InlinedApi") // The type is of Android 10. Before that `ServiceCompat` leaves it out.
    private fun goInFront() {
        val starting = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_lyre).setContentTitle(getString(R.string.app_name)).build()
        try {
            ServiceCompat.startForeground(
                this, DefaultMediaNotificationProvider.DEFAULT_NOTIFICATION_ID, starting,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
            )
        } catch (_: IllegalStateException) {
            // Not allowed now: `onForegroundServiceStartNotAllowedException` comes when it plays.
        }
    }

    /** Bard was swiped away. What plays goes on. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        if (playback.wantsSound) return
        scope.launch {
            playback.leaveOff()
            if (!playback.wantsSound) pauseAllPlayersAndStopSelf()
        }
    }

    override fun rested() = pauseAllPlayersAndStopSelf()

    override fun onDestroy() {
        playback.remove(this)
        playback.remove(lines)
        lines.end()
        unregisterReceiver(screenOn)
        unregisterReceiver(touch)
        scope.cancel()
        session.player.release()
        session.release()
        super.onDestroy()
    }

    override fun changed() {
        val now = buttons()
        if (now != session.mediaButtonPreferences) session.setMediaButtonPreferences(now)
        followSleep()
        val id = playback.shown?.first?.id ?: return
        if (id == openedCover) return
        openedCover = id
        scope.launch {
            withContext(Dispatchers.IO) { sharedCover(this@BardService).open(id) }
            (session.player as ChapterPlayer).changed()
        }
    }

    /** The minutes that are left, as long as somebody can see them. This wait doesn't wake the phone. */
    private fun followSleep() {
        nextMinute?.cancel()
        val sleep = playback.sleep as? Sleep.Minutes ?: return
        val wait = untilNextMinute(sleep, System.currentTimeMillis())
        if (wait <= 0) return
        nextMinute = scope.launch {
            delay(wait)
            if (getSystemService(PowerManager::class.java).isInteractive) changed()
        }
    }

    // ---- the buttons

    private fun buttons(): List<CommandButton> {
        val skip = playback.settings
        val back = when (skip?.skipBackMs) {
            5_000L -> CommandButton.ICON_SKIP_BACK_5
            10_000L -> CommandButton.ICON_SKIP_BACK_10
            15_000L -> CommandButton.ICON_SKIP_BACK_15
            30_000L -> CommandButton.ICON_SKIP_BACK_30
            else -> CommandButton.ICON_SKIP_BACK
        }
        val forward = when (skip?.skipForwardMs) {
            5_000L -> CommandButton.ICON_SKIP_FORWARD_5
            10_000L -> CommandButton.ICON_SKIP_FORWARD_10
            15_000L -> CommandButton.ICON_SKIP_FORWARD_15
            30_000L -> CommandButton.ICON_SKIP_FORWARD_30
            else -> CommandButton.ICON_SKIP_FORWARD
        }
        return listOf(
            CommandButton.Builder(back).setPlayerCommand(Player.COMMAND_SEEK_BACK)
                .setDisplayName(getString(R.string.button_back)).setSlots(CommandButton.SLOT_BACK).build(),
            CommandButton.Builder(forward).setPlayerCommand(Player.COMMAND_SEEK_FORWARD)
                .setDisplayName(getString(R.string.button_forward)).setSlots(CommandButton.SLOT_FORWARD).build(),
            CommandButton.Builder(CommandButton.ICON_UNDEFINED).setSessionCommand(SLEEP)
                .setCustomIconResId(if (playback.sleep == null) R.drawable.ic_sleep else R.drawable.ic_sleep_on)
                .setDisplayName(sleepText()).setSlots(CommandButton.SLOT_OVERFLOW).build(),
        )
    }

    private fun sleepText(): String = when (val sleep = playback.sleep) {
        null -> getString(R.string.sleep_off)
        Sleep.EndOfChapter, is Sleep.EndOfLater -> getString(R.string.sleep_chapter)
        is Sleep.Minutes -> getString(R.string.sleep_minutes, minutesLeft(sleep, System.currentTimeMillis()))
    }

    // ---- what the session is asked

    /** There is nothing to browse: only the last book, for Android's own controls after a restart of the phone. */
    private inner class Answers : MediaLibrarySession.Callback {
        override fun onConnectAsync(session: MediaSession, controller: ControllerInfo): ListenableFuture<ConnectionResult> =
            Futures.immediateFuture(answer(session, controller))

        private fun answer(session: MediaSession, controller: ControllerInfo): ConnectionResult {
            if (!mayConnect(controller.uid, Process.myUid(), controller.isTrusted)) return ConnectionResult.reject()
            val usual = ConnectionResult.AcceptedResultBuilder(session, controller).build()
            return ConnectionResult.AcceptedResultBuilder(session, controller)
                .setAvailableSessionCommands(usual.availableSessionCommands.buildUpon().add(SLEEP).build())
                .build()
        }

        /** A press on a headset. That of the lock screen or of the notification comes as a command, and not here. */
        override fun onMediaButtonEvent(session: MediaSession, controllerInfo: ControllerInfo, intent: Intent): Boolean {
            val press = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
            return press != null && takesPress(this@BardService, press) || super.onMediaButtonEvent(session, controllerInfo, intent)
        }

        override fun onCustomCommand(
            session: MediaSession, controller: ControllerInfo, customCommand: SessionCommand, args: Bundle,
        ): ListenableFuture<SessionResult> {
            if (customCommand == SLEEP) playback.session.nextSleep()
            return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
        }

        /**
         * After a restart of the phone Android asks what Play would start with, and shows it. Play itself
         * doesn't need this: [ChapterPlayer] has the stored book from the start.
         */
        override fun onPlaybackResumption(
            session: MediaSession, controller: ControllerInfo, isForPlayback: Boolean,
        ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
            val answer = SettableFuture.create<MediaSession.MediaItemsWithStartPosition>()
            scope.launch {
                val read = sharedKeep(this@BardService).read().await()
                changed()
                val item = session.player.currentMediaItem
                if (read && item != null && canStartPlaying(sharedKeep(this@BardService).state, isSignedOut(this@BardService))) {
                    answer.set(MediaSession.MediaItemsWithStartPosition(listOf(item), 0, session.player.currentPosition))
                } else {
                    answer.setException(UnsupportedOperationException("nothing to play"))
                }
            }
            return answer
        }

        override fun onGetLibraryRoot(
            session: MediaLibrarySession, browser: ControllerInfo, params: LibraryParams?,
        ): ListenableFuture<LibraryResult<MediaItem>> {
            val about = MediaMetadata.Builder().setIsBrowsable(true).setIsPlayable(false).build()
            return Futures.immediateFuture(
                LibraryResult.ofItem(MediaItem.Builder().setMediaId("empty").setMediaMetadata(about).build(), params),
            )
        }

        override fun onGetChildren(
            session: MediaLibrarySession, browser: ControllerInfo, parentId: String, page: Int, pageSize: Int,
            params: LibraryParams?,
        ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> =
            Futures.immediateFuture(LibraryResult.ofItemList(ImmutableList.of(), params))
    }
}

/** Play from a headset or the widget while Bard isn't running. */
@OptIn(UnstableApi::class)
class PlayKeys : MediaButtonReceiver() {
    /** Asked before the service starts, as from then on Android wants to see it play. */
    override fun shouldStartForegroundService(context: Context, intent: Intent): Boolean {
        val keep = sharedKeep(context)
        runBlocking { withTimeoutOrNull(READ_FOR_KEY_MS) { keep.read().await() } }
        return canStartPlaying(keep.state, isSignedOut(context))
    }

    @RequiresApi(31)
    override fun onForegroundServiceStartNotAllowedException(
        context: Context, intent: Intent, e: ForegroundServiceStartNotAllowedException,
    ) = Unit
}
