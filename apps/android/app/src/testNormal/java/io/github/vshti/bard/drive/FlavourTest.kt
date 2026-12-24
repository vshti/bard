package io.github.vshti.bard.drive

import org.junit.Assert.assertEquals
import org.junit.Test

class FlavourTest {
    /** The only address the normal app's token goes to. */
    @Test fun theNormalAppTalksToGoogle() = assertEquals("https://www.googleapis.com", DRIVE_BASE)
}
