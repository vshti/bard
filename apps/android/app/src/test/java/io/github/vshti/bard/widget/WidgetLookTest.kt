package io.github.vshti.bard.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val WHITE = 0xFFFFFFFF.toInt()
private const val INK = 0xFF16202B.toInt()

class WidgetLookTest {
    private val tint = Tint(0xFF17535A.toInt(), 0xFF123C49.toInt(), 0xFFF3A65F.toInt(), 0xFF14121F.toInt())

    @Test fun theColoursOfTheCover() {
        for (light in listOf(false, true)) lookOf(tint, Style(Background.Cover), light).run {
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

    @Test fun coloursOfThePage() {
        assertEquals(tint, tintOf("#17535a", "#123c49", "#f3a65f", "#14121f"))
        for (bad in listOf(null, "", "red", "#fff", "#12345g", "#1234567"))
            assertNull(tintOf(bad, "#123c49", "#f3a65f", "#14121f"))
    }

    /** What is on disk; anything else there is no tint. */
    @Test fun aTintAsText() {
        assertEquals(tint, tintOfText(tint.asText()))
        for (bad in listOf("", "1 2 3", "x")) assertNull(tintOfText(bad))
    }
}
