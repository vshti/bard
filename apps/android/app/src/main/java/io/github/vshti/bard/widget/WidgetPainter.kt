package io.github.vshti.bard.widget

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.app.WallpaperColors
import android.app.WallpaperManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.SizeF
import android.view.KeyEvent
import android.view.View
import android.widget.RemoteViews
import io.github.vshti.bard.R
import io.github.vshti.bard.bridge.MainActivity
import io.github.vshti.bard.bridge.OPEN_PLAYER
import io.github.vshti.bard.drive.isSignedOut
import io.github.vshti.bard.keep.sharedKeep
import io.github.vshti.bard.play.PlayKeys
import io.github.vshti.bard.play.Playback
import io.github.vshti.bard.play.PlaybackListener
import io.github.vshti.bard.play.Spot
import io.github.vshti.bard.play.Trouble
import io.github.vshti.bard.play.sharedCover
import io.github.vshti.bard.play.textOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Sharp at the largest size, and small enough to go to the launcher. */
private const val COVER_PX = 420

/** Of its shorter side: as the lyre has them. */
private const val COVER_CORNER = 0.1f

/** With letters larger than this four lines would lie under the buttons of the narrower one. */
private const val LARGE_TEXT = 1.2f

private const val POSITION_EVERY_MS = 1_000L

/** [Styles] on the phone. */
fun stylesOf(context: Context): Styles {
    val stored = context.getSharedPreferences("widget", Context.MODE_PRIVATE)
    // Null takes it away.
    return Styles({ stored.getString(it, null) }, { key, value -> stored.edit().putString(key, value).apply() })
}

/**
 * Draws the widgets, for as long as the process lives: what is on the home screen stays there without it. There is
 * one, from `sharedPainter`, and it lives on the main thread. What is shown, and in which colours, it asks
 * [widgetState] and [lookOf].
 */
class WidgetPainter(private val app: Context, private val playback: Playback) : PlaybackListener {
    private class Cover(val from: ByteArray, val picture: Bitmap?)

    private val scope = MainScope()
    private val redraws = Redraws(::draw)
    private var drawing: Job? = null
    private var cover: Cover? = null
    private var positionAtMs: Long? = null

    /** Null on a phone that has no widgets. */
    private val manager: AppWidgetManager? = AppWidgetManager.getInstance(app)
    private val ids: IntArray get() = manager?.getAppWidgetIds(ComponentName(app, BardWidget::class.java)) ?: IntArray(0)

    init {
        if (Build.VERSION.SDK_INT >= 31) {
            WallpaperManager.getInstance(app).addOnColorsChangedListener({ _, which ->
                if (which and WallpaperManager.FLAG_SYSTEM != 0 && sharedKeep(app).state != null) redraw()
            }, Handler(Looper.getMainLooper()))
        }
    }

    override fun changed() {
        // Until the disk has been read nobody knows whether there is a book.
        if (sharedKeep(app).state != null) redraws.offer(state())
    }

    override fun position(spot: Spot, atMs: Long) {
        val now = SystemClock.elapsedRealtime()
        if (positionAtMs.let { it != null && now - it < POSITION_EVERY_MS }) return
        positionAtMs = now
        // Nobody sees the bar move then. `BardService` tells when the screen is on again.
        if (app.getSystemService(PowerManager::class.java).isInteractive) changed()
    }

    /**
     * All of them, whether they look any different or not. The answer ends when they are drawn. When the phone doesn't
     * give what is stored they stay as they are: there may well be a book.
     */
    fun redraw(): Job? {
        if (sharedKeep(app).state == null && !isSignedOut(app)) return null
        redraws.forget()
        redraws.offer(state())
        return drawing
    }

    private fun state() =
        widgetState(playback.lastBook, isSignedOut(app), playback.wantsSound, playback.problem, playback.settings)

    private fun draw(state: WidgetState?) {
        drawing?.cancel()
        if (ids.isEmpty()) return
        drawing = scope.launch {
            val picture = state?.let { pictureOf(it.bookId) }
            val tint = state?.let { sharedCover(app).tintOf(it.bookId) } ?: DEFAULT_TINT
            val light = wallpaperIsLight()
            val styles = stylesOf(app)
            for (id in ids) manager?.updateAppWidget(id, widget(id, state, picture, tint, styles.of(id), light))
        }
    }

    /** Null: the book has none. It is opened once. */
    private suspend fun pictureOf(bookId: String): Bitmap? {
        val all = sharedCover(app)
        val image = all.of(bookId) ?: withContext(Dispatchers.IO) { all.open(bookId); all.of(bookId) } ?: return null
        cover?.takeIf { it.from === image }?.let { return it.picture }
        return withContext(Dispatchers.IO) { rounded(image) }.also { cover = Cover(image, it) }
    }

    private fun wallpaperIsLight(): Boolean = Build.VERSION.SDK_INT >= 31 &&
        WallpaperManager.getInstance(app).getWallpaperColors(WallpaperManager.FLAG_SYSTEM)
            ?.let { it.colorHints and WallpaperColors.HINT_SUPPORTS_DARK_TEXT != 0 } == true

    // ---- one widget

    private fun widget(id: Int, state: WidgetState?, picture: Bitmap?, tint: Tint, style: Style, light: Boolean): RemoteViews {
        fun at(size: Size) = widgetViews(app, state, picture, tint, style, light, size)
        if (Build.VERSION.SDK_INT >= 31) {
            return RemoteViews(LEAST.associate { SizeF(it.widthDp.toFloat(), it.heightDp.toFloat()) to at(it.size) })
        }
        // Upright the phone gives it the least width and the most height, sideways the other way round.
        val room = manager!!.getAppWidgetOptions(id)
        val upright = sizeFor(
            room.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH), room.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT),
        )
        val sideways = sizeFor(
            room.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH), room.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT),
        )
        return if (upright == sideways) at(upright) else RemoteViews(at(sideways), at(upright))
    }
}

/** What goes to the launcher. A view that a size doesn't have is passed over there. */
@SuppressLint("RemoteViewLayout") // The layouts hold only what a widget may.
fun widgetViews(
    app: Context, state: WidgetState?, picture: Bitmap?, tint: Tint, style: Style, lightWallpaper: Boolean, size: Size,
): RemoteViews {
    val look = lookOf(tint, style, lightWallpaper)
    if (state == null) return emptyViews(app, look, size)
    val views = RemoteViews(
        app.packageName,
        when (size) {
            Size.Wide -> R.layout.widget_wide
            Size.Medium -> R.layout.widget_medium
            Size.Slim -> R.layout.widget_slim
            Size.Small -> R.layout.widget_small
            Size.TinyBack -> R.layout.widget_tiny_back
            Size.Tiny -> R.layout.widget_tiny
        },
    )
    views.show(R.id.widget_card, look.card != null)
    views.show(R.id.widget_card_fade, look.card != null)
    look.card?.let { (from, to) ->
        views.paint(R.id.widget_card, from)
        views.paint(R.id.widget_card_fade, to)
    }
    if (picture != null) views.setImageViewBitmap(R.id.widget_cover, picture)
    else views.setImageViewResource(R.id.widget_cover, R.drawable.widget_lyre)

    fun wordsOf(line: Line): String = when (line) {
        Line.Chapter -> state.chapter
        Line.Book -> state.book
        Line.Left -> app.getString(R.string.widget_left, state.minutesLeft)
        Line.Trouble -> app.getString(if (state.trouble == Trouble.NoConnection) R.string.widget_no_connection else textOf(state.trouble!!))
        Line.Blank -> ""
    }
    val shown = shownOn(size, state, app.resources.configuration.fontScale)
    val text = RemoteViews(app.packageName, if (look.shadow) R.layout.widget_text_shadow else R.layout.widget_text)
    listOf(R.id.widget_chapter, R.id.widget_book, R.id.widget_left).forEachIndexed { i, id ->
        val line = shown.lines.getOrNull(i)
        text.show(id, line != null)
        if (line != null) text.setTextViewText(id, wordsOf(line))
        text.setTextColor(id, if (line == Line.Chapter) look.text else look.dimText)
    }
    text.bar(state, look)
    views.bar(state, look) // the smallest sizes have it without the text
    views.removeAllViews(R.id.widget_text)
    views.addView(R.id.widget_text, text)

    val skips = listOf(
        Skip(
            Control.Back, R.id.widget_back, R.id.widget_back_ring, R.id.widget_back_seconds, R.string.widget_back,
            state.backSeconds, WidgetKeys.BACK,
        ),
        Skip(
            Control.Forward, R.id.widget_forward, R.id.widget_forward_ring, R.id.widget_forward_seconds, R.string.widget_forward,
            state.forwardSeconds, WidgetKeys.FORWARD,
        ),
    )
    for (skip in skips.filter { it.control in shown.controls }) {
        views.paint(skip.ring, look.text)
        views.setTextColor(skip.number, look.text)
        views.setTextViewText(skip.number, skip.seconds.toString())
        views.setContentDescription(skip.button, app.getString(skip.about, skip.seconds))
        views.setOnClickPendingIntent(skip.button, widgetKey(app, skip.does))
    }
    views.show(R.id.widget_play_circle, look.button != null)
    look.button?.let { views.paint(R.id.widget_play_circle, it) }
    views.setImageViewResource(R.id.widget_play_icon, if (state.playing) R.drawable.ic_widget_pause else R.drawable.ic_widget_play)
    views.paint(R.id.widget_play_icon, look.onButton)
    views.setContentDescription(R.id.widget_play, app.getString(if (state.playing) R.string.widget_pause else R.string.widget_play))
    views.setOnClickPendingIntent(R.id.widget_play, if (state.playing) widgetKey(app, WidgetKeys.PAUSE) else playKey(app))

    views.setContentDescription(
        android.R.id.background, listOf(state.chapter, state.book, wordsOf(state.lastLine)).filter { it.isNotEmpty() }.joinToString(". "),
    )
    views.setOnClickPendingIntent(android.R.id.background, openBard(app, OPEN_PLAYER))
    return views
}

private class Skip(
    val control: Control, val button: Int, val ring: Int, val number: Int, val about: Int, val seconds: Int, val does: String,
)

/** Without a book to show. */
fun emptyLayout(size: Size, shadow: Boolean): Int = when (size) {
    Size.Wide, Size.Slim -> if (shadow) R.layout.widget_empty_shadow else R.layout.widget_empty
    Size.Medium, Size.Small -> if (shadow) R.layout.widget_empty_small_shadow else R.layout.widget_empty_small
    Size.TinyBack, Size.Tiny -> R.layout.widget_starting
}

private fun emptyViews(app: Context, look: WidgetLook, size: Size) = RemoteViews(app.packageName, emptyLayout(size, look.shadow)).apply {
    show(R.id.widget_card, look.card != null)
    setTextColor(R.id.widget_empty_title, look.text)
    setTextColor(R.id.widget_empty_hint, look.dimText)
    setContentDescription(
        android.R.id.background, "${app.getString(R.string.widget_empty_title)}. ${app.getString(R.string.widget_empty_hint)}",
    )
    setOnClickPendingIntent(android.R.id.background, openBard(app, Intent.ACTION_MAIN))
}

private fun RemoteViews.bar(state: WidgetState, look: WidgetLook) {
    paint(R.id.widget_track, look.track)
    paint(R.id.widget_bar, look.bar)
    setInt(R.id.widget_bar, "setImageLevel", state.percent * 100)
}

private fun RemoteViews.show(id: Int, shown: Boolean) = setViewVisibility(id, if (shown) View.VISIBLE else View.GONE)

/** A white picture in that colour. A filter that lets white through would leave it white, so that goes apart. */
private fun RemoteViews.paint(id: Int, colour: Int) {
    setInt(id, "setColorFilter", colour or 0xFF000000.toInt())
    setInt(id, "setImageAlpha", colour ushr 24)
}

// ---- what a press does. Nothing of the book is in them.

private fun openBard(app: Context, action: String): PendingIntent = PendingIntent.getActivity(
    app, 0, Intent(app, MainActivity::class.java).setAction(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE,
)

private fun widgetKey(app: Context, action: String): PendingIntent =
    PendingIntent.getBroadcast(app, 0, Intent(app, WidgetKeys::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE)

/**
 * As from a headset, as only that starts the service with Bard closed. Not the key that is play and pause in one:
 * Media3 takes two of those in a row for a skip.
 */
private fun playKey(app: Context): PendingIntent = PendingIntent.getBroadcast(
    app, 0,
    Intent(app, PlayKeys::class.java).setAction(Intent.ACTION_MEDIA_BUTTON)
        .putExtra(Intent.EXTRA_KEY_EVENT, KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY)),
    PendingIntent.FLAG_IMMUTABLE,
)

/** In its own shape, with the corners cut off: the launcher can't do that for a picture. */
fun rounded(image: ByteArray): Bitmap? {
    val picture = BitmapFactory.decodeByteArray(image, 0, image.size) ?: return null
    val scale = minOf(1f, COVER_PX.toFloat() / maxOf(picture.width, picture.height))
    val width = maxOf(1, (picture.width * scale).toInt())
    val height = maxOf(1, (picture.height * scale).toInt())
    val cut = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply {
        shader = BitmapShader(picture, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
            .apply { setLocalMatrix(Matrix().apply { setScale(scale, scale) }) }
    }
    val corner = minOf(width, height) * COVER_CORNER
    Canvas(cut).drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), corner, corner, paint)
    return cut
}
