package io.github.vshti.bard.play

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class UnevenTest {
    private val shared = JSONObject(File("../../web/tests/fixtures/uneven.json").readText())
    private val uneven = shared.getJSONObject("uneven").run {
        Uneven(getLong("durationMs"), getLong("guessMs"), getJSONArray("at").run { (0 until length()).map(::getDouble) })
    }

    @Test fun aPlaceIsWhereTheWebAppHasIt() {
        val cases = shared.getJSONArray("cases")
        for (case in (0 until cases.length()).map(cases::getJSONObject)) {
            val place = case.getLong("placeMs")
            assertEquals("$place", case.getDouble("share"), uneven.shareAt(place), 1e-9)
        }
        assertEquals(60_000L, uneven.timeOf(225_000))
    }
}
