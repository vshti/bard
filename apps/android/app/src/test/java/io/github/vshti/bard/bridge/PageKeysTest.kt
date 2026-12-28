package io.github.vshti.bard.bridge

import android.view.KeyEvent.ACTION_DOWN
import android.view.KeyEvent.ACTION_UP
import android.view.KeyEvent.KEYCODE_PAGE_DOWN
import android.view.KeyEvent.KEYCODE_VOLUME_DOWN
import android.view.KeyEvent.KEYCODE_VOLUME_UP
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PageKeysTest {
    private val turns = mutableListOf<Int>()
    private val keys = PageKeys().apply { turn = { turns += it } }

    @Test fun `the volume is left alone until the page asks`() {
        assertFalse(keys.take(KEYCODE_VOLUME_DOWN, ACTION_DOWN, 0))
        assertFalse(keys.take(KEYCODE_VOLUME_DOWN, ACTION_UP, 0))
        assertEquals(emptyList<Int>(), turns)
    }

    @Test fun `one press is one page, however long`() {
        keys.on = true
        assertTrue(keys.take(KEYCODE_VOLUME_DOWN, ACTION_DOWN, 0))
        for (repeat in 1..5) assertTrue(keys.take(KEYCODE_VOLUME_DOWN, ACTION_DOWN, repeat))
        assertTrue(keys.take(KEYCODE_VOLUME_DOWN, ACTION_UP, 0))
        assertTrue(keys.take(KEYCODE_VOLUME_UP, ACTION_DOWN, 0))
        assertEquals(listOf(1, -1), turns)
    }

    @Test fun `a press belongs to one side to its end`() {
        keys.on = true
        keys.take(KEYCODE_VOLUME_UP, ACTION_DOWN, 0)
        keys.on = false
        assertTrue(keys.take(KEYCODE_VOLUME_UP, ACTION_UP, 0))
        keys.take(KEYCODE_VOLUME_UP, ACTION_DOWN, 0)
        keys.on = true
        assertFalse(keys.take(KEYCODE_VOLUME_UP, ACTION_DOWN, 1))
        assertFalse(keys.take(KEYCODE_VOLUME_UP, ACTION_UP, 0))
        assertEquals(listOf(-1), turns)
    }

    @Test fun `other keys pass`() {
        keys.on = true
        assertFalse(keys.take(KEYCODE_PAGE_DOWN, ACTION_DOWN, 0))
    }
}
