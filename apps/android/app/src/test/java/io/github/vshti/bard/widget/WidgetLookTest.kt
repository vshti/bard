package io.github.vshti.bard.widget

import io.github.vshti.bard.R
import io.github.vshti.bard.play.Trouble
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val WHITE = 0xFFFFFFFF.toInt()
private const val INK = 0xFF16202B.toInt()

class WidgetLookTest {
    private val tint = Tint(0xFF17535A.toInt(), 0xFF123C49.toInt(), 0xFFF3A65F.toInt(), 0xFF14121F.toInt())

    @Test fun theColoursOfTheCover() {
        for (background in listOf(Background.Cover, Background.Full)) for (light in listOf(false, true)) lookOf(tint, Style(background), light).run {
            assertEquals(tint.tint1 to tint.tint2, card)
            assertEquals(WHITE, text)
            assertEquals(tint.accent, bar)
            assertEquals(tint.accent to tint.onAccent, button to onButton)
            assertEquals(false, shadow)
        }
    }

    @Test fun withoutABackgroundOnADarkWallpaper() = lookOf(tint, Style(Background.None), lightWallpaper = false).run {
        assertNull(card)
        assertEquals(listOf(WHITE, WHITE, WHITE), listOf(text, dimText, bar))
        assertEquals(0x66FFFFFF, track)
        assertEquals(tint.accent, button)
        assertEquals(true, shadow)
    }

    @Test fun withoutABackgroundOnALightWallpaper() = lookOf(tint, Style(Background.None), lightWallpaper = true).run {
        assertNull(card)
        assertEquals(listOf(INK, INK), listOf(text, bar))
        assertEquals(0x4716202B, track)
        assertEquals(tint.accent, button)
        assertEquals(false, shadow)
    }

    @Test fun theButtonWithoutABackground() {
        fun look(button: PlayButton, light: Boolean) = lookOf(tint, Style(Background.None, button), light).run { this.button to onButton }
        assertEquals(tint.accent to tint.onAccent, look(PlayButton.Cover, light = false))
        assertEquals(0x40FFFFFF to WHITE, look(PlayButton.Muted, light = false))
        assertEquals(0x2616202B to INK, look(PlayButton.Muted, light = true))
        assertEquals(null to WHITE, look(PlayButton.Clear, light = false))
        assertEquals(null to INK, look(PlayButton.Clear, light = true))
    }

    /** The choice belongs to the widget without a background; with one the button has the colour of the cover. */
    @Test fun withABackgroundTheButtonIsColoured() {
        for (button in PlayButton.entries)
            assertEquals(tint.accent, lookOf(tint, Style(Background.Cover, button), lightWallpaper = false).button)
    }

    @Test fun theSizeThatFits() {
        val sizes = mapOf(
            (358 to 172) to Size.Wide, (280 to 172) to Size.Medium, (358 to 80) to Size.Slim, (172 to 172) to Size.Small, (172 to 80) to Size.TinyBack,
            // Two rows of a phone held sideways have no room for all of it.
            (500 to 110) to Size.Slim, (172 to 110) to Size.TinyBack,
            (140 to 60) to Size.Tiny, (60 to 40) to Size.Tiny,
        )
        for ((dp, size) in sizes) assertEquals(size, sizeFor(dp.first, dp.second))
    }

    @Test fun aSizeStartsAtItsMinimum() {
        val below = mapOf(
            Size.Wide to (Size.Medium to Size.Slim), Size.Medium to (Size.Small to Size.Slim), Size.Slim to (Size.TinyBack to Size.Tiny),
            Size.Small to (Size.Tiny to Size.Tiny), Size.TinyBack to (Size.Tiny to Size.Tiny), Size.Tiny to (Size.Tiny to Size.Tiny),
        )
        for ((size, less) in below) size.run {
            assertEquals(size, sizeFor(widthDp, heightDp))
            assertEquals("$size, too narrow", less.first, sizeFor(widthDp - 1, heightDp))
            assertEquals("$size, too low", less.second, sizeFor(widthDp, heightDp - 1))
        }
    }

    /** As `RemoteViews` does it: of those that fit the nearest, and when none does the smallest. */
    private fun sizeOnAndroid12(widthDp: Int, heightDp: Int): Size {
        fun squared(n: Int) = n * n
        val fits = LEAST.filter { it.widthDp <= widthDp && it.heightDp <= heightDp }
        return (fits.minByOrNull { squared(widthDp - it.widthDp) + squared(heightDp - it.heightDp) } ?: LEAST.minBy { it.widthDp * it.heightDp }).size
    }

    @Test fun android12PicksTheSameSize() {
        assertEquals(Size.Small, sizeOnAndroid12(230, 140))
        for (width in 110..419) for (height in 40..399)
            assertEquals("$width x $height", sizeFor(width, height), sizeOnAndroid12(width, height))
    }

    // ---- what a size shows

    private val state = WidgetState("b", "One", "The book", 40, 20, 30, 575, playing = false, trouble = null, backSeconds = 15, forwardSeconds = 30)
    private fun lines(size: Size, state: WidgetState = this.state, fontScale: Float = 1f) = shownOn(size, state, fontScale).lines

    @Test fun theLinesOfEachSize() {
        for (size in listOf(Size.Wide, Size.Medium)) assertEquals(listOf(Line.Chapter, Line.Book, Line.Left), lines(size))
        for (size in listOf(Size.Slim, Size.Small)) assertEquals(listOf(Line.Chapter, Line.Book), lines(size))
        for (size in listOf(Size.TinyBack, Size.Tiny)) assertEquals(emptyList<Line>(), lines(size))
    }

    /** It is worth more than the title, but not more than the chapter. */
    @Test fun aTroubleIsSaidWhereverThereAreWords() {
        for (trouble in Trouble.entries) {
            val wrong = state.copy(trouble = trouble)
            for (size in listOf(Size.Wide, Size.Medium)) assertEquals(listOf(Line.Chapter, Line.Book, Line.Trouble), lines(size, wrong))
            for (size in listOf(Size.Slim, Size.Small)) assertEquals(listOf(Line.Chapter, Line.Trouble), lines(size, wrong))
            for (size in listOf(Size.TinyBack, Size.Tiny)) assertEquals(emptyList<Line>(), lines(size, wrong))
        }
    }

    @Test fun ofAnUnknownLengthNothingIsLeft() {
        val unknown = state.copy(minutesLeft = null)
        for (size in listOf(Size.Wide, Size.Medium)) assertEquals(listOf(Line.Chapter, Line.Book, Line.Blank), lines(size, unknown))
        for (size in listOf(Size.Slim, Size.Small)) assertEquals(listOf(Line.Chapter, Line.Book), lines(size, unknown))
        assertEquals(Line.Trouble, unknown.copy(trouble = Trouble.CantPlay).lastLine)
        assertEquals(Line.Left, state.copy(minutesLeft = 0).lastLine)
    }

    @Test fun withLargeLettersTheNarrowOneHasALineLess() {
        val wrong = state.copy(trouble = Trouble.NoConnection)
        assertEquals(3, lines(Size.Medium, fontScale = 1.2f).size)
        assertEquals(listOf(Line.Chapter, Line.Book), lines(Size.Medium, fontScale = 1.3f))
        assertEquals(listOf(Line.Chapter, Line.Trouble), lines(Size.Medium, wrong, fontScale = 1.3f))
        assertEquals(3, lines(Size.Wide, fontScale = 2f).size)
    }

    @Test fun theButtonsOfEachSize() {
        fun controls(size: Size) = shownOn(size, state, 1f).controls
        for (size in listOf(Size.Wide, Size.Medium, Size.Slim)) assertEquals(listOf(Control.Back, Control.Play, Control.Forward), controls(size))
        assertEquals(listOf(Control.Back, Control.Play), controls(Size.TinyBack))
        for (size in listOf(Size.Small, Size.Tiny)) assertEquals(listOf(Control.Play), controls(size))
    }

    /** A view that a layout doesn't have is passed over without a word. */
    @Test fun theLayoutsHaveWhatTheirSizesShow() {
        val layouts = mapOf(
            Size.Wide to "wide", Size.Medium to "medium", Size.Slim to "slim", Size.Small to "small", Size.TinyBack to "tiny_back", Size.Tiny to "tiny",
        )
        val ids = mapOf(Control.Back to "widget_back", Control.Play to "widget_play", Control.Forward to "widget_forward")
        for ((size, name) in layouts) {
            val own = layout("widget_$name")
            val xml = if ("@layout/widget_side" in own) own + layout("widget_side") else own
            fun has(id: String) = Regex("""android:id="@\+?id/$id"""").containsMatchIn(xml)
            val shown = shownOn(size, state, 1f)
            for ((control, id) in ids) assertEquals("$size $control", control in shown.controls, has(id))
            assertEquals("$size text", shown.lines.isNotEmpty(), has("widget_text"))
        }
    }

    // ---- the shadow

    private fun layout(name: String) = File("src/main/res/layout/$name.xml").readText()

    @Test fun withoutABackgroundTheEmptyWidgetHasAShadowToo() {
        val plain = mapOf(R.layout.widget_empty to R.layout.widget_empty_shadow, R.layout.widget_empty_small to R.layout.widget_empty_small_shadow)
        for (size in Size.entries) {
            val without = emptyLayout(size, shadow = false)
            assertTrue(without !in plain.values)
            // The smallest have no words.
            assertEquals("$size", plain[without] ?: R.layout.widget_starting, emptyLayout(size, shadow = true))
        }
    }

    /** It can't be set from outside, so there are two of each. */
    @Test fun theLayoutsWithAShadowDifferInNothingElse() {
        val shadow = Regex("""\s+android:shadow(Color|Dy|Radius)="[^"]*"""")
        val comment = Regex("""\s*<!--.*?-->""")
        for (name in listOf("widget_text", "widget_empty", "widget_empty_small")) {
            val with = layout("${name}_shadow")
            assertEquals(name, layout(name).replace(comment, ""), with.replace(shadow, "").replace(comment, ""))
            assertEquals(name, 3 * Regex("<TextView").findAll(with).count(), shadow.findAll(with).count())
        }
    }

    @Test fun coloursOfThePage() {
        assertEquals(tint, tintOf("#17535a", "#123c49", "#f3a65f", "#14121f"))
        for (bad in listOf(null, "", "red", "#fff", "#12345g", "#1234567"))
            assertNull(tintOf(bad, "#123c49", "#f3a65f", "#14121f"))
    }

    /** What is on disk; anything else there is no tint. */
    @Test fun aTintAsText() {
        assertEquals(tint, tintOfText(tint.asText()))
        for (bad in listOf("", "1 2 3", "x", "1 2 3 4 x", "1 x 2 3 4", "1 2 3 4 5", "1 2 3 x")) assertNull(bad, tintOfText(bad))
    }

    @Test fun aCoverWithoutColoursHasThoseOfTheWebApp() =
        assertEquals(tintOf("#3d3267", "#295470", "#8376ef", "#14121f"), DEFAULT_TINT)
}
