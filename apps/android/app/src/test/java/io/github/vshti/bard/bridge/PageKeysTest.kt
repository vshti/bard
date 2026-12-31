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
    private val holds = mutableListOf<String>()
    private val keys = PageKeys().apply { turn = { by, hold -> if (hold == null) turns += by else holds += "$hold $by" } }

    @Test fun `the volume is left alone until the page asks`() {
        assertFalse(keys.take(KEYCODE_VOLUME_DOWN, ACTION_DOWN, 0))
        assertFalse(keys.take(KEYCODE_VOLUME_DOWN, ACTION_UP, 0))
        assertEquals(emptyList<Int>(), turns)
    }

    @Test fun `a press is one page, and a long one says that it is held, and when no more`() {
        keys.on = true
        assertTrue(keys.take(KEYCODE_VOLUME_DOWN, ACTION_DOWN, 0))
        for (repeat in 1..2) assertTrue(keys.take(KEYCODE_VOLUME_DOWN, ACTION_DOWN, repeat))
        assertEquals(emptyList<String>(), holds)
        for (repeat in 3..7) assertTrue(keys.take(KEYCODE_VOLUME_DOWN, ACTION_DOWN, repeat))
        assertTrue(keys.take(KEYCODE_VOLUME_DOWN, ACTION_UP, 0))
        assertTrue(keys.take(KEYCODE_VOLUME_UP, ACTION_DOWN, 0))
        assertTrue(keys.take(KEYCODE_VOLUME_UP, ACTION_UP, 0))
        assertEquals(listOf(1, -1), turns)
        assertEquals(listOf("on 1", "on 1", "over 1"), holds)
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

    @Test fun `a held key ends also when the page no longer wants it`() {
        keys.on = true
        for (repeat in 0..3) keys.take(KEYCODE_VOLUME_UP, ACTION_DOWN, repeat)
        keys.on = false
        for (repeat in 4..9) assertTrue(keys.take(KEYCODE_VOLUME_UP, ACTION_DOWN, repeat))
        assertTrue(keys.take(KEYCODE_VOLUME_UP, ACTION_UP, 0))
        assertEquals(listOf("on -1", "over -1"), holds)
    }

    @Test fun `other keys pass`() {
        keys.on = true
        assertFalse(keys.take(KEYCODE_PAGE_DOWN, ACTION_DOWN, 0))
    }
}
