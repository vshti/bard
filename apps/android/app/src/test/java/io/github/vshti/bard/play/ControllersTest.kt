package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Stored
import io.github.vshti.bard.keep.goTo
import io.github.vshti.bard.keep.handoff
import io.github.vshti.bard.keep.record
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ControllersTest {
    @Test fun onlyBardAndWhatAndroidTrusts() {
        assertTrue(mayConnect(10_200, 10_200, trusted = false))
        assertTrue(mayConnect(1_000, 10_200, trusted = true))
        assertFalse(mayConnect(10_300, 10_200, trusted = false))
        assertFalse(mayConnect(-1, 10_200, trusted = false))
    }

    @Test fun aButtonStartsBardOnlyWhenThereIsSomethingToPlay() {
        // The phone doesn't give what is stored: Play says so, or waits for it.
        assertTrue(canStartPlaying(null, signedOut = false))
        assertFalse(canStartPlaying(null, signedOut = true))
        assertFalse(canStartPlaying(Stored(), signedOut = false))
        assertFalse(canStartPlaying(Stored(handoff(record())), signedOut = true))
        assertTrue(canStartPlaying(Stored(handoff(record())), signedOut = false))
        assertTrue(canStartPlaying(Stored(handoff { put("goTo", goTo(1)) }), signedOut = false))
    }
}
