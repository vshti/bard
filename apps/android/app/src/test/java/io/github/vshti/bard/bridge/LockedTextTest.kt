package io.github.vshti.bard.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.GeneralSecurityException

/** The Android Keystore itself is only on a device: the emulator check `explain` tries it. */
class LockedTextTest {
    @get:Rule val folder = TemporaryFolder()

    private class Turned(var isLost: Boolean = false) : Lock {
        override fun lock(open: ByteArray) = open.reversedArray()
        override fun unlock(locked: ByteArray) = if (isLost) throw GeneralSecurityException() else locked.reversedArray()
    }

    @Test fun `keeps, replaces and forgets`() {
        val file = File(folder.root, "key")
        val text = LockedText(file, Turned())
        assertNull(text.read())
        text.write(null)
        text.write("first")
        text.write("sec\u00f6nd")
        assertEquals("sec\u00f6nd", LockedText(file, Turned()).read())
        assertFalse(file.readText().contains("sec"))
        assertEquals(1, folder.root.list()!!.size)
        text.write(null)
        assertNull(text.read())
        assertFalse(file.exists())
    }

    @Test fun `without its key there is none, and a new one can be kept`() {
        val lock = Turned()
        val text = LockedText(File(folder.root, "key"), lock)
        text.write("first")
        lock.isLost = true
        assertNull(text.read())
        lock.isLost = false
        text.write("second")
        assertEquals("second", text.read())
    }
}
