package io.github.vshti.bard.bridge

import io.github.vshti.bard.books.Downloads
import io.github.vshti.bard.books.Failure
import io.github.vshti.bard.books.Loading
import io.github.vshti.bard.books.PartFile
import io.github.vshti.bard.books.Shelf
import io.github.vshti.bard.books.Waits
import io.github.vshti.bard.keep.Clock
import io.github.vshti.bard.keep.Unusable
import java.io.File
import java.net.URL
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DownloadCallsTest {
    @get:Rule val folder = TemporaryFolder()
    private val shelf by lazy { Shelf(File(folder.root, "books")) }
    private var starts = 0
    private var signedOut = false
    private val downloads by lazy {
        Downloads(
            shelf, File(folder.root, "downloads.json"), { throw AssertionError("nothing is loaded here") }, { 5_000_000_000 },
            object : Clock {
                override fun nowMs() = 0L
                override fun elapsedMs() = 0L
            },
            CoroutineScope(Dispatchers.Default),
            object : Downloads.Runner {
                override fun start(wifiOnly: Boolean, bytes: Long) { starts++ }
                override fun stop() = Unit
                override fun watch(changed: () -> Unit) = Unit
                override fun waitsFor(wifiOnly: Boolean): Waits? = Waits.Wifi.takeIf { wifiOnly }
                override fun connect(url: URL, wifiOnly: Boolean) = throw AssertionError("nothing is loaded here")
            },
        )
    }
    private val calls by lazy { DownloadCalls(downloads, shelf, { 5_000_000_000 }, { signedOut }) }

    private fun wok(id: String = "wok") = JSONObject(
        """{"bookId":"$id","title":"The Way of Kings","parts":[
            {"fileId":"$id-1","size":1000,"md5":"aa","modified":"2026-01-01T00:00:00Z"},{"fileId":"$id-2","size":500}]}""",
    )

    private fun sorted(value: Any?): String = when (value) {
        is JSONObject -> value.keys().asSequence().sorted().joinToString(prefix = "{", postfix = "}") { "$it: ${sorted(value.get(it))}" }
        is JSONArray -> (0 until value.length()).joinToString(prefix = "[", postfix = "]") { sorted(value.get(it)) }
        else -> "$value"
    }

    private fun assertJson(expected: String, actual: JSONObject) = assertEquals(sorted(JSONObject(expected)), sorted(actual))

    private fun shelve(id: String) {
        val part = PartFile("$id-f", 10, null, null)
        shelf.put(id, listOf(part))
        shelf.loading(id, "$id-f").writeBytes(ByteArray(10))
        shelf.finish(id, part)
    }

    @Test fun oneThatNobodyAskedForSaysSo() {
        calls.download(wok())
        assertFalse(downloads.current!!.first.byItself)
        calls.download(wok("words").put("byItself", true))
        downloads.cancel("wok")
        assertTrue(downloads.current!!.first.byItself)
    }

    @Test fun aBookIsAskedForWithItsFiles() {
        calls.download(wok())
        assertEquals(1, starts)
        assertEquals(
            listOf(PartFile("wok-1", 1000, "aa", "2026-01-01T00:00:00Z"), PartFile("wok-2", 500, null, null)), shelf.partsOf("wok"),
        )
        assertEquals("The Way of Kings", downloads.current!!.first.title)
    }

    @Test fun whatMakesNoSenseIsRefused() {
        val odd = listOf(
            JSONObject(), wok().put("bookId", "../x"), wok().put("bookId", ""), wok().put("parts", 1),
            JSONObject(wok().toString()).also { it.put("parts", JSONArray()) },
            JSONObject(wok().toString()).also { it.getJSONArray("parts").getJSONObject(0).put("fileId", "a/b") },
            JSONObject(wok().toString()).also { it.getJSONArray("parts").getJSONObject(0).put("size", -1) },
        )
        for (data in odd) assertThrows("$data", Unusable::class.java) { calls.download(data) }
        assertEquals(0, starts)
        assertThrows(Unusable::class.java) { calls.cancel(JSONObject().put("bookId", "../x")) }
        assertThrows(Unusable::class.java) { calls.setWifiOnly(JSONObject()) }
    }

    @Test fun nobodySignedInDownloadsNothing() {
        signedOut = true
        calls.download(wok())
        assertEquals(0, starts)
    }

    @Test fun saysAllThereIs() = runBlocking {
        shelve("tress")
        calls.download(wok())
        calls.download(wok("warbreaker"))
        assertJson(
            """{"whole":[{"bookId":"tress","parts":[{"fileId":"tress-f","size":10,"md5":null,"modified":null}],"bytes":10}],"loading":[
                {"bookId":"wok","state":"downloading","done":0,"total":1500,"waits":"wifi"},
                {"bookId":"warbreaker","state":"downloading","done":0,"total":1500,"waits":"turn"}],"freeBytes":4790284800}""",
            calls.all(),
        )
        calls.remove(JSONObject().put("bookId", "tress"))
        calls.cancel(JSONObject().put("bookId", "wok"))
        calls.cancel(JSONObject().put("bookId", "warbreaker"))
        assertJson("""{"whole":[],"loading":[],"freeBytes":4790284800}""", calls.all())
    }

    @Test fun anEventForEachState() {
        shelve("tress")
        assertJson("""{"bookId":"wok","state":"downloading","done":5,"total":10,"waits":null}""", calls.told("wok", Loading.Going(5, 10, null)))
        assertJson(
            """{"bookId":"wok","state":"downloading","done":5,"total":10,"waits":"connection"}""",
            calls.told("wok", Loading.Going(5, 10, Waits.Connection)),
        )
        assertJson("""{"bookId":"tress","state":"done","total":10}""", calls.told("tress", Loading.Whole))
        assertJson("""{"bookId":"wok","state":"none"}""", calls.told("wok", Loading.Gone))
        for ((why, name) in listOf(Failure.SignIn to "signin", Failure.Full to "full", Failure.Gone to "gone", Failure.Changed to "changed", Failure.Other to "other")) {
            assertJson("""{"bookId":"wok","state":"error","why":"$name"}""", calls.told("wok", Loading.Failed(why)))
        }
    }

    @Test fun theNetworkIsTheListenersChoice() {
        calls.setWifiOnly(JSONObject().put("wifiOnly", false))
        assertFalse(downloads.wifiOnly)
    }
}
