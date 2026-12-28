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
import android.graphics.Color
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
import io.github.vshti.bard.play.isTall
import io.github.vshti.bard.play.sharedCover
import io.github.vshti.bard.play.textOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.withContext

/** Sharp at the largest size, and small enough to go to the launcher. */
private const val COVER_PX = 420

/** Of its shorter side: as the lyre has them. */
private const val COVER_CORNER = 0.1f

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
    /** With its corners cut off for the look that has it on a card, and as it is. */
    private class Pictures(val from: ByteArray, val rounded: Bitmap?, val whole: Bitmap?)

    private val scope = MainScope()
    private val redraws = Redraws(::draw)
    private val drawings = Drawings(scope)
    private val looks = Looks(SystemClock::elapsedRealtime, { app.getSystemService(PowerManager::class.java).isInteractive }) {
        // Until the disk has been read nobody knows whether there is a book.
        if (sharedKeep(app).state != null) redraws.offer(state())
    }
    private var pictures: Pictures? = null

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

    override fun changed() = looks.changed()
    override fun position(spot: Spot, atMs: Long) = looks.position()

    /** All of them, whether they look any different or not, if [mayRedraw]. */
    fun redraw() {
        if (!mayRedraw(sharedKeep(app).state, isSignedOut(app))) return
        redraws.forget()
        redraws.offer(state())
    }

    /** As [redraw], and waits until they show what is now. */
    suspend fun redrawn() {
        redraw()
        drawings.done()
    }

    private fun state() =
        widgetState(playback.lastBook, isSignedOut(app), playback.wantsSound, playback.problem, playback.settings)

    private fun draw(state: WidgetState?) {
        if (ids.isEmpty()) return drawings.stop()
        drawings.start {
            val pictures = state?.let { picturesOf(it.bookId) }
            val tint = state?.let { sharedCover(app).tintOf(it.bookId) } ?: DEFAULT_TINT
            val light = wallpaperIsLight()
            val styles = stylesOf(app)
            for (id in ids) {
                // Before Android 12 a cover is cut to shape here, each time.
                val views = withContext(Dispatchers.Default) { widget(id, state, pictures, tint, styles.of(id), light) }
                manager?.updateAppWidget(id, views)
            }
        }
    }

    /** Null: the book has none. It is opened once. */
    private suspend fun picturesOf(bookId: String): Pictures? {
        val all = sharedCover(app)
        val image = all.of(bookId) ?: withContext(Dispatchers.IO) { all.open(bookId); all.of(bookId) } ?: return null
        pictures?.takeIf { it.from === image }?.let { return it }
        return withContext(Dispatchers.IO) {
            fun open(it: ByteArray) = BitmapFactory.decodeByteArray(it, 0, it.size)
            val whole = open(image)
            // At the side there is no room for a wide one: whole in a square, as on the screens.
            val square = if (whole != null && isTall(whole.height, whole.width)) all.squareOf(bookId) else null
            Pictures(image, rounded(square ?: image), square?.let(::open) ?: whole)
        }.also { pictures = it }
    }

    @Suppress("DEPRECATION") // the newer way to read them is only there from Android 13 on
    private fun sizesOf(id: Int): List<Pair<Int, Int>> =
        manager!!.getAppWidgetOptions(id).getParcelableArrayList<SizeF>(AppWidgetManager.OPTION_APPWIDGET_SIZES).orEmpty()
            .map { it.width.toInt() to it.height.toInt() }

    private fun wallpaperIsLight(): Boolean = Build.VERSION.SDK_INT >= 31 &&
        WallpaperManager.getInstance(app).getWallpaperColors(WallpaperManager.FLAG_SYSTEM)
            ?.let { it.colorHints and WallpaperColors.HINT_SUPPORTS_DARK_TEXT != 0 } == true

    // ---- one widget

    private fun widget(id: Int, state: WidgetState?, pictures: Pictures?, tint: Tint, style: Style, light: Boolean): RemoteViews {
        val isFull = state != null && style.background == Background.Full
        fun at(size: Size) = widgetViews(app, state, pictures?.rounded, tint, style, light, size)
        if (Build.VERSION.SDK_INT >= 31) return RemoteViews(
            if (isFull) FULL.associate {
                SizeF(it.widthDp.toFloat(), it.heightDp.toFloat()) to fullViews(app, state!!, pictures?.whole, tint, it, sizesDp = sizesOf(id))
            }
            else LEAST.associate { SizeF(it.widthDp.toFloat(), it.heightDp.toFloat()) to at(it.size) },
        )
        // Upright the phone gives it the least width and the most height, sideways the other way round.
        val options = manager!!.getAppWidgetOptions(id)
        val upright = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) to options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
        val sideways = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH) to options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)
        fun at(room: Pair<Int, Int>) =
            if (isFull) fullViews(app, state!!, pictures?.whole, tint, fullFor(room.first, room.second), room)
            else at(sizeFor(room.first, room.second))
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

    fun wordsOf(line: Line) = wordsOf(app, state, line)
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

    views.skips(app, state, shown.controls, look.text)
    views.show(R.id.widget_play_circle, look.button != null)
    look.button?.let { views.paint(R.id.widget_play_circle, it) }
    views.play(app, state, look.onButton)
    views.about(app, listOf(state.chapter, state.book, wordsOf(state.lastLine)))
    return views
}

private fun wordsOf(app: Context, state: WidgetState, line: Line): String = when (line) {
    Line.Chapter -> state.chapter
    Line.Book -> state.book
    Line.Left -> app.getString(R.string.widget_left, state.minutesLeft)
    Line.Trouble -> app.getString(if (state.trouble == Trouble.NoConnection) R.string.widget_no_connection else textOf(state.trouble!!))
    Line.Blank -> ""
}

/** Those of [controls], in that colour. */
private fun RemoteViews.skips(app: Context, state: WidgetState, controls: List<Control>, colour: Int) {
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
    for (skip in skips.filter { it.control in controls }) {
        paint(skip.ring, colour)
        setTextColor(skip.number, colour)
        setTextViewText(skip.number, skip.seconds.toString())
        setContentDescription(skip.button, app.getString(skip.about, skip.seconds))
        setOnClickPendingIntent(skip.button, widgetKey(app, skip.does))
    }
}

private fun RemoteViews.play(app: Context, state: WidgetState, colour: Int) {
    setImageViewResource(R.id.widget_play_icon, if (state.playing) R.drawable.ic_widget_pause else R.drawable.ic_widget_play)
    paint(R.id.widget_play_icon, colour)
    setContentDescription(R.id.widget_play, app.getString(if (state.playing) R.string.widget_pause else R.string.widget_play))
    setOnClickPendingIntent(R.id.widget_play, if (state.playing) widgetKey(app, WidgetKeys.PAUSE) else playKey(app))
}

/** What is read out for the widget itself, and a tap on it. */
private fun RemoteViews.about(app: Context, words: List<String>) {
    setContentDescription(android.R.id.background, words.filter { it.isNotEmpty() }.joinToString(". "))
    setOnClickPendingIntent(android.R.id.background, openBard(app, OPEN_PLAYER))
}

private class Skip(
    val control: Control, val button: Int, val ring: Int, val number: Int, val about: Int, val seconds: Int, val does: String,
)

/**
 * [Background.Full]. From Android 12 on the layout cuts off the corners; before it [roomDp], the size of the widget, is
 * needed for a [picture] that has the shape already. [sizesDp]: those the widget has on this phone, upright and sideways.
 */
@SuppressLint("RemoteViewLayout")
fun fullViews(app: Context, state: WidgetState, picture: Bitmap?, tint: Tint, full: Full, roomDp: Pair<Int, Int>? = null,
    sizesDp: List<Pair<Int, Int>> = emptyList(),
): RemoteViews {
    val views = RemoteViews(
        app.packageName,
        when (full.layout) {
            FullLayout.Row -> R.layout.widget_full_row
            FullLayout.Across -> R.layout.widget_full_across
            FullLayout.Side -> R.layout.widget_full_side
        },
    )
    val density = app.resources.displayMetrics.density
    val across = full.layout == FullLayout.Across
    // A tall cover begins at the top, and its lower part is cut off behind the button. With [roomDp] it is cut here, else in a view of its own.
    // In a widget that is higher still its sides are cut off instead, as of any other.
    val fromTop = across && roomDp == null && picture != null && isTall(picture.width, picture.height) &&
        fillsFromTop(picture.width, picture.height, full, sizesDp)
    views.paint(R.id.widget_card, tint.tint1)
    views.paint(R.id.widget_card_fade, tint.tint2)
    if (across) {
        views.show(R.id.widget_cover, picture != null && !fromTop)
        views.show(R.id.widget_tall_cover, fromTop)
        views.show(R.id.widget_scrim, picture != null)
        // The cover says which book it is. Without one there is not always room for the title and what is wrong.
        views.show(R.id.widget_book, picture == null && state.trouble == null)
        views.setTextViewText(R.id.widget_book, state.book)
    } else {
        // A launcher keeps the views when the widget gets another size, and a new maximum alone doesn't lay them out again.
        views.show(R.id.widget_cover, false)
        views.setInt(R.id.widget_cover, "setMaxWidth", (full.coverDp * density).toInt())
        views.show(R.id.widget_cover, true)
    }
    val shown = picture ?: if (roomDp != null && !across) lyre(app) else null
    val shaped = if (shown != null && roomDp != null) shaped(shown, full, roomDp, app.resources.getDimension(R.dimen.widget_corner) / density) else shown
    if (shaped != null) views.setImageViewBitmap(if (fromTop) R.id.widget_tall_cover else R.id.widget_cover, shaped)
    else if (!across) views.setImageViewResource(R.id.widget_cover, R.drawable.widget_lyre)

    val trouble = if (state.trouble != null) wordsOf(app, state, Line.Trouble) else null
    val (first, second) = state.bookMinutesLeft?.let { timeLeft(app, it) } ?: ("" to "")
    val left = "$first $second".trim()
    views.show(R.id.widget_words, full.words)
    if (across) {
        // Above the button, as there is not always room beside it.
        views.show(R.id.widget_trouble, trouble != null)
        views.setTextViewText(R.id.widget_trouble, trouble.orEmpty())
        views.setTextViewText(R.id.widget_hours, first)
        views.setTextViewText(R.id.widget_left, second)
    } else {
        views.setTextViewText(R.id.widget_chapter, state.chapter)
        views.setTextViewText(R.id.widget_left, trouble ?: left)
        if (full.layout == FullLayout.Side) {
            views.setTextViewText(R.id.widget_book, state.book)
            views.show(R.id.widget_book, trouble == null && app.resources.configuration.fontScale <= LARGE_TEXT)
        }
    }

    views.show(R.id.widget_back, full.back)
    views.show(R.id.widget_forward, full.forward)
    views.skips(app, state, listOfNotNull(Control.Back.takeIf { full.back }, Control.Forward.takeIf { full.forward }), Color.WHITE)
    views.paint(R.id.widget_play_circle, DISC)
    views.paint(R.id.widget_track, RING_REST)
    views.paint(R.id.widget_bar, tint.accent)
    views.setInt(R.id.widget_bar, "setImageLevel", state.bookPercent * 100)
    views.play(app, state, Color.WHITE)
    views.about(
        app, listOf(state.chapter, state.book, if (left.isEmpty()) "" else app.getString(R.string.widget_left_in_book, left), wordsOf(app, state, state.lastLine)),
    )
    return views
}

/** On two lines: "9 hr" and "35 min left", or "35 min" and "left". */
private fun timeLeft(app: Context, all: Int): Pair<String, String> {
    val (hours, minutes) = hoursAndMinutes(all)
    val left = app.getString(R.string.widget_time_left)
    val rest = minutes?.let { app.getString(R.string.widget_minutes, it) }
    return if (hours == null) rest.orEmpty() to left
    else app.getString(R.string.widget_hours, hours) to listOfNotNull(rest, left).joinToString(" ")
}

/** For a book without a cover. */
private fun lyre(app: Context): Bitmap = Bitmap.createBitmap(COVER_PX, COVER_PX, Bitmap.Config.ARGB_8888).also {
    app.getDrawable(R.drawable.widget_lyre)?.apply { setBounds(0, 0, COVER_PX, COVER_PX) }?.draw(Canvas(it))
}

/** Cut to the place it gets in a widget of [roomDp], with the corners of the widget off. */
private fun shaped(picture: Bitmap, full: Full, roomDp: Pair<Int, Int>, cornerDp: Float): Bitmap {
    val (room, high) = maxOf(roomDp.first, 1).toFloat() to maxOf(roomDp.second, 1).toFloat()
    val across = full.layout == FullLayout.Across
    val wide = if (across) room else minOf(high * picture.width / picture.height, full.coverDp.toFloat())
    // No more pixels than the picture has.
    val scale = minOf(picture.width / wide, picture.height / high)
    val cut = Bitmap.createBitmap(maxOf(1, (wide * scale).toInt()), maxOf(1, (high * scale).toInt()), Bitmap.Config.ARGB_8888)
    val corner = cornerDp * scale
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG).apply {
        shader = BitmapShader(picture, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
            val top = if (across && isTall(picture.width, picture.height)) 0f else (cut.height - picture.height) / 2f
            setLocalMatrix(Matrix().apply { setTranslate((cut.width - picture.width) / 2f, top) })
        }
    }
    // At the side only its left corners are those of the widget: the right ones fall outside.
    val end = if (across) cut.width.toFloat() else cut.width + corner
    Canvas(cut).drawRoundRect(0f, 0f, end, cut.height.toFloat(), corner, corner, paint)
    return cut
}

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
