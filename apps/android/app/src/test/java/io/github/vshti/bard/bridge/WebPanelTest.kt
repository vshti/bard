package io.github.vshti.bard.bridge

import org.junit.Assert.assertEquals
import org.junit.Test

class WebPanelTest {
    @Test
    fun `Chrome first, then the listener's own browser, then any`() {
        assertEquals("com.android.chrome", browserFor(listOf("org.a", "com.android.chrome"), "org.a"))
        assertEquals("org.b", browserFor(listOf("org.a", "org.b"), "org.b"))
        assertEquals("org.a", browserFor(listOf("org.a"), "org.c"))
        assertEquals(null, browserFor(emptyList(), "org.c"))
    }
}
