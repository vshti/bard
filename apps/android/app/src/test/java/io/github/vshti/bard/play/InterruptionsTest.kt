package io.github.vshti.bard.play

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NORMAL = 0
private const val RINGTONE = 1
private const val IN_CALL = 2
private const val IN_COMMUNICATION = 3

class InterruptionsTest {
    private val interruptions = Interruptions()

    @Test fun eachChangeIsNewsOnce() {
        assertEquals(listOf(true, false, true, false), listOf(true, true, false, false).map(interruptions::suspended))
    }

    @Test fun onlyACallThatShouldNotBeFollowedBySoundIsAPause() {
        interruptions.suspended(true)
        for (call in listOf(RINGTONE, IN_CALL, IN_COMMUNICATION)) {
            assertTrue(interruptions.becomesPause(call, resumeAfterCall = false))
            assertFalse(interruptions.becomesPause(call, resumeAfterCall = true))
        }
        assertFalse(interruptions.becomesPause(NORMAL, resumeAfterCall = false))
    }

    /** As with a call that is refused in the first moment, or taken on another device. */
    @Test fun aCallThatDoesNotStopTheSoundIsNone() {
        assertFalse(interruptions.becomesPause(RINGTONE, resumeAfterCall = false))
    }
}
