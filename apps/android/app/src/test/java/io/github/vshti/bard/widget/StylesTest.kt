package io.github.vshti.bard.widget

import org.junit.Assert.assertEquals
import org.junit.Test

class StylesTest {
    private val stored = mutableMapOf<String, String>()
    private val styles = Styles(stored::get) { key, value -> if (value == null) stored.remove(key) else stored[key] = value }

    @Test fun aNewWidgetHasTheWholeCover() = assertEquals(Style(Background.Full, PlayButton.Cover), styles.of(7))

    @Test fun eachWidgetHasItsOwn() {
        styles.set(7, Style(Background.None, PlayButton.Muted))
        styles.set(8, Style(Background.None, PlayButton.Clear))
        assertEquals(Style(Background.None, PlayButton.Muted), styles.of(7))
        assertEquals(Style(Background.None, PlayButton.Clear), styles.of(8))
        assertEquals(Style(), styles.of(9))
    }

    @Test fun whatWasChosenBeforeThereWasAWholeCoverStays() {
        stored["7"] = "Cover Cover"
        assertEquals(Style(Background.Cover), styles.of(7))
    }

    /** Android gives a number again. */
    @Test fun aWidgetThatIsGoneIsForgotten() {
        styles.set(7, Style(Background.None))
        styles.set(8, Style(Background.None))
        styles.forget(intArrayOf(7))
        assertEquals(Style() to Style(Background.None), styles.of(7) to styles.of(8))
        assertEquals(1, stored.size)
    }

    @Test fun whatIsUnknownCountsAsNotChosen() {
        for (odd in listOf("", "Blue", "Blue Muted Clear")) {
            stored["7"] = odd
            assertEquals(Background.Full, styles.of(7).background)
        }
        stored["7"] = "None Round"
        assertEquals(Style(Background.None, PlayButton.Cover), styles.of(7))
    }
}
