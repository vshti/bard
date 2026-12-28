package io.github.vshti.bard.play

import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.os.SystemClock
import io.github.vshti.bard.drive.sharedTokens
import io.github.vshti.bard.keep.Sleep
import io.github.vshti.bard.keep.handoffOf
import io.github.vshti.bard.keep.sharedKeep
import io.github.vshti.bard.widget.BardWidget
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Does over adb what the screens will do, for tests on the emulator with the demo files:
 *
 *     adb shell am broadcast -n io.github.vshti.bard.demo/io.github.vshti.bard.play.DemoDoor --es do status
 *
 * Every answer is the state, as JSON in the result of the broadcast.
 */
class DemoDoor : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val playback = sharedPlayback(context)
        val pending = goAsync()
        MainScope().launch {
            try {
                act(context, playback, intent)
                pending.resultData = status(context, playback)
            } catch (e: Exception) {
                pending.resultData = "failed: ${e.javaClass.simpleName}"
            } finally {
                pending.finish()
            }
        }
    }

    private suspend fun act(context: Context, playback: Playback, intent: Intent) {
        val ms = intent.getIntExtra("ms", 0).toLong()
        when (intent.getStringExtra("do")) {
            // Opens Bard, hands the book over, and leaves.
            "hand" -> {
                open(playback)
                playback.putHandoff(handoffOf(JSONObject(intent.getStringExtra("json")!!))).await()
                playback.left(SystemClock.elapsedRealtime())
                playback.leaveDone().join()
            }
            "open" -> open(playback)
            "left" -> playback.left(SystemClock.elapsedRealtime())
            "load" -> playback.load(sharedKeep(context).state!!.handoff!!.book.files.parts.map { it.fileId }, intent.getIntExtra("part", 0), ms)
            "screen-play" -> playback.play()
            "play" -> playback.session.play()
            "pause" -> playback.session.pause()
            "back" -> playback.session.back()
            "forward" -> playback.session.forward()
            "seek" -> playback.session.seekInChapter(ms)
            "sleep" -> playback.session.nextSleep()
            // A large picture, to see it made small.
            "cover" -> putCover(context, playback.shown!!.first.id, picture(intent.getIntExtra("ms", 0)))
            "no-cover" -> putCover(context, "", null)
            // The launcher asks whether it may, but only while Bard is on the screen.
            "pin-widget" -> AppWidgetManager.getInstance(context).requestPinAppWidget(ComponentName(context, BardWidget::class.java), null, null)
            "sign-out" -> sharedTokens(context).signOut()
            "sign-in" -> sharedTokens(context).signedIn()
        }
    }

    private fun picture(width: Int): ByteArray {
        val picture = Bitmap.createBitmap(width, width * 3 / 2, Bitmap.Config.RGB_565).apply { eraseColor(Color.RED) }
        return ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    private suspend fun open(playback: Playback) {
        playback.shown().await()
        var back = playback.takeBack().await()
        while (true) back = playback.returned(back.id).await() ?: break
    }

    private suspend fun status(context: Context, playback: Playback): String {
        val keep = sharedKeep(context)
        keep.read().await()
        val live = playback.live()
        val saved = keep.state?.run { kept ?: known?.record?.takeIf { known!!.heard } }
        return JSONObject()
            .put("atMs", System.currentTimeMillis()) // the answer can be seconds late, when the emulator draws
            .put("state", playback.state).put("trouble", playback.problem).put("sound", playback.hasSound)
            .put("suspended", playback.isSuspended).put("part", live?.partIndex).put("offsetMs", live?.offsetMs)
            .put("savedMs", saved?.partOffsetMs).put("sleepEndsAtMs", (playback.sleep as? Sleep.Minutes)?.endsAtMs).put("inDrive", keep.state?.run { kept == null && known != null })
            .put("owner", keep.owner.javaClass.simpleName).toString()
    }
}
