package io.github.vshti.bard.widget

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the layouts give to a button, the ring and the edges, in dp. */
private const val SKIP = 40
private const val ROW_RING = 52
private const val RING = 60
private const val ROW_EDGES = 12

private fun layout(name: String) = File("src/main/res/layout/widget_full_$name.xml").readText()

class FullLookTest {
    private val rows = FULL.filter { it.layout == FullLayout.Row }

    /** `RemoteViews` refuses more. */
    @Test fun android12TakesNoMoreThan16() = assertTrue(FULL.size <= 16)

    @Test fun whatItIsInTheUsualSizes() {
        // Of the launcher on a Pixel, and of narrower and lower ones.
        for ((width, height) in listOf(179 to 96, 165 to 80, 190 to 110)) fullFor(width, height).run {
            assertEquals(FullLayout.Row, layout)
            assertEquals(listOf(false, false, false), listOf(back, forward, words))
            assertTrue("$width x $height", coverDp >= minOf(height, 96))
        }
        for ((width, height) in listOf(179 to 196, 172 to 172, 148 to 172, 230 to 200, 179 to 400)) fullFor(width, height).run {
            assertEquals(FullLayout.Across, layout)
            assertEquals(listOf(false, false, true), listOf(back, forward, words))
        }
        for ((width, height) in listOf(364 to 196, 330 to 160, 400 to 220)) fullFor(width, height).run {
            assertEquals(FullLayout.Side, layout)
            assertTrue("$width x $height", coverDp >= minOf(height, 160))
        }
        fullFor(364, 96).run { assertEquals(FullLayout.Row to true, layout to words); assertTrue(coverDp >= 96) }
        for ((width, height) in listOf(270 to 196, 364 to 300, 364 to 400)) fullFor(width, height).run {
            assertEquals(FullLayout.Across to true, layout to (back && forward && words))
        }
    }

    /** Beside the cover. */
    @Test fun theButtonsAlwaysFit() {
        for (full in FULL) {
            val skips = SKIP * listOf(full.back, full.forward).count { it }
            val buttons = when (full.layout) {
                FullLayout.Row -> ROW_RING + ROW_EDGES + skips
                FullLayout.Side -> RING + skips
                FullLayout.Across -> RING + 24 + skips
            }
            assertTrue("$full", full.coverDp + buttons <= full.widthDp)
            if (full.words && full.layout != FullLayout.Side) assertTrue("$full", full.widthDp - full.coverDp - buttons >= 43)
        }
    }

    @Test fun theLayoutsGiveThatMuch() {
        fun width(name: String, id: String) = Regex("""android:id="@\+id/$id"\s+android:layout_width="(\d+)dp"""").find(layout(name))!!.groupValues[1].toInt()
        for ((name, ring) in mapOf("row" to ROW_RING, "side" to RING, "across" to RING)) {
            assertEquals(listOf(SKIP, ring, SKIP), listOf("widget_back", "widget_play", "widget_forward").map { width(name, it) })
        }
        assertTrue("""android:paddingHorizontal="${ROW_EDGES / 2}dp"""" in layout("row"))
    }

    @Test fun aTooSmallOneGetsTheSmallest() = assertEquals(FULL.first(), fullFor(60, 30))

    @Test fun aWiderRowNeverHasLess() {
        fun parts(full: Full) = listOf(full.back, full.forward, full.words).count { it }
        for ((less, more) in rows.zipWithNext()) assertTrue(less.widthDp < more.widthDp && parts(less) <= parts(more))
    }

    /** A view that a layout doesn't have is passed over without a word. */
    @Test fun theLayoutsHaveWhatIsPutInThem() {
        val all = listOf(
            "card", "card_fade", "cover", "words", "left", "back", "back_ring", "back_seconds", "play", "play_circle", "track", "bar",
            "play_icon", "forward", "forward_ring", "forward_seconds",
        )
        val own = mapOf("row" to listOf("chapter"), "side" to listOf("chapter", "book"), "across" to listOf("book", "scrim", "hours", "trouble"))
        for ((name, more) in own) {
            val xml = layout(name)
            for (id in all + more) assertEquals("$name $id", 1, Regex("""android:id="@\+id/widget_$id"""").findAll(xml).count())
        }
    }

    @Test fun theTimeThatIsLeft() {
        assertEquals(9 to 35, hoursAndMinutes(575))
        assertEquals(9 to null, hoursAndMinutes(540))
        assertEquals(1 to 1, hoursAndMinutes(61))
        assertEquals(null to 59, hoursAndMinutes(59))
        assertEquals(null to 0, hoursAndMinutes(0))
    }

    /** Otherwise the colour of the card would show below it. */
    @Test fun aTallCoverStartsAtTheTopOnlyWhereItReachesTheBottom() {
        fun fills(width: Int, height: Int, vararg sizes: Pair<Int, Int>) = fillsFromTop(width, height, fullFor(sizes[0].first, sizes[0].second), sizes.toList())
        assertTrue(fills(341, 512, 179 to 196))
        assertTrue("sideways it has another layout", fills(341, 512, 179 to 196, 300 to 96))
        for (size in listOf(179 to 300, 179 to 400, 140 to 220)) assertEquals("$size", false, fills(341, 512, size))
        assertEquals("nearly square", false, fills(490, 512, 179 to 196))
        assertTrue(fillsFromTop(341, 512, fullFor(179, 196), emptyList()))
    }
}
