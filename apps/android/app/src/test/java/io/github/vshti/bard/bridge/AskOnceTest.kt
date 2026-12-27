package io.github.vshti.bard.bridge

import org.junit.Assert.assertEquals
import org.junit.Test

class AskOnceTest {
    private var stored = false
    private val log = mutableListOf<String>()

    private fun once(sdk: Int = 33, granted: Boolean = false) = AskOnce(
        sdk, isGranted = { granted }, wasAsked = { stored }, noteAsked = { stored = true; log += "noted" }, ask = { log += "asked" },
    )

    @Test fun itAsksAtTheFirstUseAndNeverAgain() {
        val once = once()
        assertEquals(emptyList<String>(), log)
        once.onUse()
        once.onUse()
        once().onUse() // Bard was started again
        assertEquals(listOf("noted", "asked"), log)
    }

    @Test fun thereIsNothingToAskWhereItIsAllowed() {
        once(granted = true).onUse()
        once(sdk = 32).onUse()
        assertEquals(emptyList<String>(), log)
    }
}
