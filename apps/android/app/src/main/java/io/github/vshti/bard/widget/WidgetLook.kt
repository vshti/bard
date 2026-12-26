package io.github.vshti.bard.widget

/** The colours of a cover as ARGB: those of `coverTint.ts`, which works them out. */
data class Tint(val tint1: Int, val tint2: Int, val accent: Int, val onAccent: Int) {
    fun asText(): String = listOf(tint1, tint2, accent, onAccent).joinToString(" ")
}

/** `DEFAULT_TINT` of the web app, for a cover without colours of its own here. */
val DEFAULT_TINT = Tint(0xFF3D3267.toInt(), 0xFF295470.toInt(), 0xFF8376EF.toInt(), 0xFF14121F.toInt())

private val HEX = Regex("#[0-9a-fA-F]{6}")

/** From `#rrggbb`; null when any of them is something else. */
fun tintOf(tint1: String?, tint2: String?, accent: String?, onAccent: String?): Tint? {
    val colours = listOf(tint1, tint2, accent, onAccent).map {
        if (it == null || !HEX.matches(it)) return null
        (0xFF000000L or it.drop(1).toLong(16)).toInt()
    }
    return Tint(colours[0], colours[1], colours[2], colours[3])
}

/** From [Tint.asText]. */
fun tintOfText(text: String): Tint? {
    val colours = text.split(' ').map { it.toIntOrNull() ?: return null }
    return if (colours.size == 4) Tint(colours[0], colours[1], colours[2], colours[3]) else null
}

/** [Full]: the cover itself, up to the edges. [Cover]: its colours, and the cover on them. */
enum class Background { Full, Cover, None }

/** Only for a widget without a background: the accent of the cover, a see-through circle, or just the icon. */
enum class PlayButton { Cover, Muted, Clear }

/** What the listener chose for one widget. */
data class Style(val background: Background = Background.Full, val button: PlayButton = PlayButton.Cover)

private const val WHITE = 0xFFFFFFFF.toInt()
private const val INK = 0xFF16202B.toInt()

/** Null: that part isn't there. */
data class WidgetLook(
    val card: Pair<Int, Int>?, val text: Int, val dimText: Int, val bar: Int, val track: Int, val button: Int?, val onButton: Int,
    val shadow: Boolean,
)

fun lookOf(tint: Tint, style: Style, lightWallpaper: Boolean): WidgetLook {
    if (style.background != Background.None) return WidgetLook(
        card = tint.tint1 to tint.tint2, text = WHITE, dimText = 0xC7FFFFFF.toInt(), bar = tint.accent, track = 0x3DFFFFFF,
        button = tint.accent, onButton = tint.onAccent, shadow = false,
    )
    val ink = if (lightWallpaper) INK else WHITE
    return WidgetLook(
        card = null, text = ink, dimText = if (lightWallpaper) 0xFF26323E.toInt() else WHITE, bar = ink,
        track = if (lightWallpaper) 0x4716202B else 0x66FFFFFF,
        button = when (style.button) {
            PlayButton.Cover -> tint.accent
            PlayButton.Muted -> if (lightWallpaper) 0x2616202B else 0x40FFFFFF
            PlayButton.Clear -> null
        },
        onButton = if (style.button == PlayButton.Cover) tint.onAccent else ink,
        shadow = !lightWallpaper,
    )
}

/** With the least room that each needs, in dp; the first that fits is the one. */
enum class Size(val widthDp: Int, val heightDp: Int) {
    Wide(310, 150), Medium(250, 150), Slim(250, 40), Small(110, 130), TinyBack(164, 40), Tiny(110, 40)
}

/** From this width and height on, in dp, a widget has [size]. */
data class Least(val widthDp: Int, val heightDp: Int, val size: Size)

/**
 * What Android 12 and later choose from by themselves. They don't take the first that fits but the nearest, so a wide
 * and low [Size.Small] would get [Size.TinyBack], which has no title: it needs a second minimum to come to what
 * [sizeFor] says.
 */
val LEAST = Size.entries.map { Least(it.widthDp, it.heightDp, it) } + Least(135, 130, Size.Small)

fun sizeFor(widthDp: Int, heightDp: Int): Size =
    Size.entries.firstOrNull { widthDp >= it.widthDp && heightDp >= it.heightDp } ?: Size.Tiny

/** With letters larger than this four lines would lie under the buttons of the narrower one. */
const val LARGE_TEXT = 1.2f

/** [Blank] is there and empty: nobody knows the length of the chapter. */
enum class Line { Chapter, Book, Left, Trouble, Blank }

enum class Control { Back, Play, Forward }

/** What fits in one size, from top to bottom and from left to right. Every size has the cover and the bar. */
data class Shown(val lines: List<Line>, val controls: List<Control>)

/** What is wrong, or else how long the chapter still is. */
val WidgetState.lastLine: Line
    get() = if (trouble != null) Line.Trouble else if (minutesLeft != null) Line.Left else Line.Blank

fun shownOn(size: Size, state: WidgetState, fontScale: Float): Shown {
    // Only the large ones have room for a fourth line. In the others a trouble is worth more than the title.
    val hasLastLine = size == Size.Wide || (size == Size.Medium && fontScale <= LARGE_TEXT)
    val second = if (state.trouble != null && !hasLastLine) Line.Trouble else Line.Book
    return Shown(
        lines = when (size) {
            Size.TinyBack, Size.Tiny -> emptyList()
            else -> listOfNotNull(Line.Chapter, second, state.lastLine.takeIf { hasLastLine })
        },
        controls = when (size) {
            Size.Wide, Size.Medium, Size.Slim -> listOf(Control.Back, Control.Play, Control.Forward)
            Size.TinyBack -> listOf(Control.Back, Control.Play)
            Size.Small, Size.Tiny -> listOf(Control.Play)
        },
    )
}
