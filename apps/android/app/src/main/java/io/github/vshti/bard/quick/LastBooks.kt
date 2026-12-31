package io.github.vshti.bard.quick

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import io.github.vshti.bard.R
import io.github.vshti.bard.bridge.MainActivity
import io.github.vshti.bard.keep.Reader
import io.github.vshti.bard.keep.Unusable
import io.github.vshti.bard.play.shrinkPicture
import io.github.vshti.bard.play.squarePicture
import java.security.MessageDigest
import java.util.Base64
import org.json.JSONObject

/** Bard's icon was held, and one of its books tapped. */
const val OPEN_BOOK = "io.github.vshti.bard.OPEN_BOOK"
private const val BOOK = "book"

/** More than the launcher shows would only take its time. */
private const val MOST = 3

/** An icon that Android cuts to shape: only the middle 72 of 108 are seen. */
private const val ICON_PX = 324
private const val SEEN = 72f / 108f

class LastBook(val id: String, val title: String, val cover: ByteArray?)

/** What the page sends, the last one first. */
fun lastBooksOf(data: JSONObject): List<LastBook> = Reader(data).list("books") {
    val cover = orNull("base64") { name ->
        try {
            Base64.getDecoder().decode(text(name))
        } catch (_: IllegalArgumentException) {
            throw Unusable(name)
        }
    }
    LastBook(id("bookId"), text("title"), cover)
}.take(MOST)

/** The launcher sees this name, so it isn't the id itself, which is a file id of Drive. */
fun nameOf(bookId: String): String =
    MessageDigest.getInstance("SHA-256").digest(bookId.toByteArray()).joinToString("") { "%02x".format(it) }

/** The listener's last books, on the menu of Bard's icon. It opens pictures, so not on the main thread. */
fun putLastBooks(app: Context, books: List<LastBook>) {
    val all = books.mapIndexed { i, book ->
        ShortcutInfoCompat.Builder(app, nameOf(book.id))
            .setShortLabel(book.title.ifBlank { app.getString(R.string.app_name) })
            .setIcon(iconOf(book.cover) ?: IconCompat.createWithResource(app, R.mipmap.ic_launcher))
            .setIntent(Intent(app, MainActivity::class.java).setAction(OPEN_BOOK).putExtra(BOOK, book.id))
            .setRank(i)
            .build()
    }
    try {
        // One that was put on the home screen, and taken from there by signing out, works again.
        ShortcutManagerCompat.enableShortcuts(app, all)
        ShortcutManagerCompat.setDynamicShortcuts(app, all)
    } catch (_: IllegalStateException) {
        // The phone is still locked since it started. The next change brings them.
    } catch (_: IllegalArgumentException) {
        // A launcher that takes fewer of them.
    }
}

/** Signed out: nothing of the books stays on the icon. One on the home screen, which only the listener can take away, goes grey. */
fun forgetLastBooks(app: Context) {
    try {
        val pinned = ShortcutManagerCompat.getShortcuts(app, ShortcutManagerCompat.FLAG_MATCH_PINNED).map { it.id }
        ShortcutManagerCompat.removeAllDynamicShortcuts(app)
        if (pinned.isNotEmpty()) ShortcutManagerCompat.disableShortcuts(app, pinned, app.getString(R.string.book_signed_out))
    } catch (_: IllegalStateException) {
        // As above.
    }
}

/** Null when it isn't one that Bard gave out: every app may start Bard's screen. */
fun bookOf(app: Context, intent: Intent): String? {
    val id = intent.getStringExtra(BOOK) ?: return null
    val given = ShortcutManagerCompat.getShortcuts(
        app, ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or ShortcutManagerCompat.FLAG_MATCH_PINNED,
    )
    return id.takeIf { given.any { it.id == nameOf(id) } }
}

private fun iconOf(cover: ByteArray?): IconCompat? {
    val small = cover?.let(::shrinkPicture) ?: return null
    val square = (squarePicture(small) ?: small).let { BitmapFactory.decodeByteArray(it, 0, it.size) } ?: return null
    val icon = Bitmap.createBitmap(ICON_PX, ICON_PX, Bitmap.Config.ARGB_8888)
    val edge = ICON_PX * (1 - SEEN) / 2
    Canvas(icon).apply {
        drawColor(Color.BLACK)
        drawBitmap(square, null, RectF(edge, edge, ICON_PX - edge, ICON_PX - edge), Paint(Paint.FILTER_BITMAP_FLAG))
    }
    return IconCompat.createWithAdaptiveBitmap(icon)
}
