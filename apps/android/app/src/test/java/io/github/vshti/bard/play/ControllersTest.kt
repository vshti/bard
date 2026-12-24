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
        assertTrue(mayConnect(10_200, 10_200, trusted = false, isKey = false))
        assertTrue(mayConnect(1_000, 10_200, trusted = true, isKey = false))
        assertTrue(mayConnect(-1, 10_200, trusted = false, isKey = true))
        assertFalse(mayConnect(10_300, 10_200, trusted = false, isKey = false))
        // It says that it brings a button press, but Android says who it is.
        assertFalse(mayConnect(10_300, 10_200, trusted = false, isKey = true))
        assertFalse(mayConnect(-1, 10_200, trusted = false, isKey = false))
    }

    @Test fun aButtonStartsBardOnlyWhenThereIsSomethingToPlay() {
        assertFalse(canStartPlaying(null, signedOut = false))
        assertFalse(canStartPlaying(Stored(), signedOut = false))
        assertFalse(canStartPlaying(Stored(handoff(record())), signedOut = true))
        assertTrue(canStartPlaying(Stored(handoff(record())), signedOut = false))
        assertTrue(canStartPlaying(Stored(handoff { put("goTo", goTo(1)) }), signedOut = false))
    }
}
