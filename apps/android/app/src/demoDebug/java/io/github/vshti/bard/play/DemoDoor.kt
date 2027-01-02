package io.github.vshti.bard.play

import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.SystemClock
import android.view.View
import android.widget.FrameLayout
import io.github.vshti.bard.drive.sharedTokens
import io.github.vshti.bard.keep.Sleep
import io.github.vshti.bard.keep.handoffOf
import io.github.vshti.bard.keep.sharedKeep
import io.github.vshti.bard.voice.Recognised
import io.github.vshti.bard.voice.Recogniser
import io.github.vshti.bard.voice.standIn
import io.github.vshti.bard.widget.BardWidget
import io.github.vshti.bard.widget.DEFAULT_TINT
import io.github.vshti.bard.widget.fullFor
import io.github.vshti.bard.widget.fullViews
import io.github.vshti.bard.widget.widgetState
import java.io.ByteArrayOutputStream
import java.io.File
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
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
                if (intent.getStringExtra("do") == "widget-shapes") return@launch run { pending.resultData = widgetShapes(context, playback).toString() }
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
            // What somebody says to the next commands by voice.
            "says" -> intent.getStringExtra("json")!!.let { words -> standIn = Recogniser { _, _, _ -> delay(ms); Recognised(listOf(words), null) } }
            "sign-out" -> sharedTokens(context).signOut()
            "sign-in" -> sharedTokens(context).signedIn(adds = false)
        }
    }

    private fun picture(width: Int): ByteArray {
        val picture = Bitmap.createBitmap(width, width * 3 / 2, Bitmap.Config.RGB_565).apply { eraseColor(Color.RED) }
        return ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    /**
     * Gives the book a tall cover, a quarter green, the middle red and a quarter blue, and draws the widget with it in some
     * sizes. Answers the colours of some places, and leaves the pictures in the app's own folder.
     */
    private suspend fun widgetShapes(context: Context, playback: Playback): JSONObject {
        val tall = Bitmap.createBitmap(400, 600, Bitmap.Config.ARGB_8888)
        Canvas(tall).run {
            for ((from, colour) in listOf(0f to Color.GREEN, 150f to Color.RED, 450f to Color.BLUE)) drawRect(0f, from, 400f, 600f, Paint().apply { color = colour })
        }
        val id = playback.shown!!.first.id
        putCover(context, id, ByteArrayOutputStream().also { tall.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray())
        val cover = sharedCover(context)
        val own = cover.of(id)!!.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
        val square = cover.squareOf(id)!!.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
        val state = widgetState(playback.lastBook, false, playback.wantsSound, playback.problem, playback.settings)!!
        val density = context.resources.displayMetrics.density
        fun name(colour: Int) = when {
            Color.red(colour) > 150 && Color.green(colour) < 100 && Color.blue(colour) < 100 -> "red"
            Color.green(colour) > 150 && Color.red(colour) < 100 && Color.blue(colour) < 100 -> "green"
            Color.blue(colour) > 200 && Color.red(colour) < 60 && Color.green(colour) < 60 -> "blue"
            else -> "other"
        }
        val places = mapOf(
            (179 to 196) to listOf(89 to 10, 2 to 40, 176 to 40),
            (179 to 400) to listOf(89 to 60, 2 to 60, 176 to 120),
            (364 to 196) to listOf(60 to 10, 60 to 190, 125 to 90, 137 to 90),
            (364 to 96) to listOf(32 to 10, 32 to 90, 60 to 48, 68 to 48),
            (179 to 96) to listOf(32 to 10, 32 to 90, 60 to 48, 68 to 48),
        )
        val answer = JSONObject().put("own", "${own.width}x${own.height}").put("square", "${square.width}x${square.height}")
        for ((size, spots) in places) {
            val (width, height) = size
            val (w, h) = (width * density).toInt() to (height * density).toInt()
            val view = fullViews(context, state, own, DEFAULT_TINT, fullFor(width, height), sizesDp = listOf(size)).apply(context, FrameLayout(context))
            view.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
            view.layout(0, 0, w, h)
            val drawn = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
            File(context.filesDir, "widget-${width}x$height.png").outputStream().use { drawn.compress(Bitmap.CompressFormat.PNG, 100, it) }
            answer.put("${width}x$height", spots.joinToString(" ") { (x, y) -> name(drawn.getPixel((x * density).toInt(), (y * density).toInt())) })
        }
        return answer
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
