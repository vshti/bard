package io.github.vshti.bard.widget

/** How [Background.Full] is laid out. */
enum class FullLayout {
    /** One row: the cover at the side, as high as the widget. */
    Row,
    /** The cover everywhere, and the rest on its dark lower edge. */
    Across,
    /** The cover at the side, with room for all the words beside it. */
    Side,
}

/**
 * What the widget shows from this width and height on, in dp. The button with the ring is always there. [coverDp] is
 * the most that the cover may take of the width; [FullLayout.Across] has no use for it.
 */
data class Full(
    val widthDp: Int, val heightDp: Int, val layout: FullLayout, val coverDp: Int = 0, val back: Boolean = false,
    val forward: Boolean = false, val words: Boolean = false,
)

private fun row(widthDp: Int, coverDp: Int, back: Boolean = false, forward: Boolean = false, words: Boolean = false) =
    Full(widthDp, 40, FullLayout.Row, coverDp, back, forward, words)

private fun across(widthDp: Int, heightDp: Int, skips: Boolean = false, words: Boolean = true) =
    Full(widthDp, heightDp, FullLayout.Across, back = skips, forward = skips, words = words)

private fun side(widthDp: Int, coverDp: Int) =
    Full(widthDp, 150, FullLayout.Side, coverDp, back = true, forward = true, words = true)

/**
 * All of them: Android 12 and later choose by themselves, the nearest of those that fit, and take 16 at most. A cover is
 * mostly a square, so the wider the widget the more of its height the cover can have before its sides are cut off.
 */
val FULL: List<Full> = listOf(
    row(110, 46), row(140, 76), row(165, 101), row(200, 96, back = true), row(250, 106, back = true, forward = true),
    row(340, 112, back = true, forward = true, words = true),
    across(110, 130, words = false), across(135, 130), across(160, 130), across(200, 130), across(250, 130, skips = true),
    side(320, 160), side(360, 200), side(400, 240),
    across(250, 250, skips = true), across(360, 250, skips = true),
)

/** The nearest of those that fit, as Android 12 does it. */
fun fullFor(widthDp: Int, heightDp: Int): Full {
    fun squared(n: Int) = n * n
    return FULL.filter { it.widthDp <= widthDp && it.heightDp <= heightDp }
        .minByOrNull { squared(widthDp - it.widthDp) + squared(heightDp - it.heightDp) } ?: FULL.first()
}

/** Whether a picture as wide as the widget is at least as high as it, in every one of the [sizes] that shows as [full]. With none known: yes. */
fun fillsFromTop(width: Int, height: Int, full: Full, sizes: List<Pair<Int, Int>>): Boolean =
    sizes.filter { fullFor(it.first, it.second) == full }.all { (wide, high) -> wide * height >= high * width }

/** The dark disc under the ring, on any cover, and the part of the ring that is not heard yet. */
const val DISC = 0xA0000000.toInt()
const val RING_REST = 0x40FFFFFF

/** Of a time that is left: the hours, null when there are none, and the minutes, null when it is whole hours. */
fun hoursAndMinutes(minutes: Int): Pair<Int?, Int?> {
    val hours = (minutes / 60).takeIf { it > 0 }
    return hours to (minutes % 60).takeIf { it > 0 || hours == null }
}
