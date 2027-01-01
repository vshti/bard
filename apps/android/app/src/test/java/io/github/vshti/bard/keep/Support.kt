package io.github.vshti.bard.keep

import io.github.vshti.bard.drive.AppFiles
import io.github.vshti.bard.drive.Google
import io.github.vshti.bard.drive.Grant
import io.github.vshti.bard.drive.Http
import io.github.vshti.bard.drive.HttpAnswer
import io.github.vshti.bard.drive.HttpRequest
import io.github.vshti.bard.drive.SCOPES
import io.github.vshti.bard.drive.SignOutMark
import io.github.vshti.bard.drive.Tokens
import io.github.vshti.bard.place.Parsed
import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.isoOf
import io.github.vshti.bard.place.parseRecord
import java.io.File
import java.io.IOException
import java.net.URLDecoder
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject

const val HOUR = 3_600_000L
const val MIN = 60_000L

/** 2026-12-22T12:00:00.000Z */
const val NOON = 1_797_940_800_000L

class TestClock(private val runs: () -> Long = { 0 }) : Clock {
    var moreMs = 0L
    var wasSetBack = false
        private set
    var dateMs = NOON
        set(value) {
            if (value < field) wasSetBack = true
            field = value
        }
    override fun nowMs() = dateMs + elapsedMs()
    override fun elapsedMs() = runs() + moreMs
}

class FakeRetry : Retry {
    var isSet = false
    override fun set() { isSet = true }
    override fun cancel() { isSet = false }
}

val PARTS = listOf("f1", "f2", "f3")

fun record(
    file: String = "f1", ms: Long = 10 * MIN, listenedAt: String = isoOf(NOON - 3 * HOUR), device: String = "phone",
    finished: Boolean = false,
) = ProgressRecord(
    bookId = "b1", partFileId = file, partOffsetMs = ms, bookPositionMs = PARTS.indexOf(file) * HOUR + ms, speed = 1.0,
    finished = finished, updatedAt = listenedAt, listenedAt = listenedAt, deviceId = device, deviceName = device,
)

/** As `makeHandoff` writes it; [change] puts other values in. */
fun handoffJson(record: JSONObject? = null, base: String? = null, change: JSONObject.() -> Unit = {}): JSONObject = JSONObject(
    """{"v":1,"device":{"id":"phone","name":"Phone"},
    "book":{"id":"b1","title":"A title","author":"Somebody","read":true,"whole":true,"narration":null,
      "parts":[{"fileId":"f1","durationMs":3600000},{"fileId":"f2","durationMs":3600000},{"fileId":"f3","durationMs":3600000}],
      "chapters":[{"title":"One","startMs":0,"endMs":10800000}],"fromMs":null,"toMs":null,"scenes":[]},
    "record":null,"base":null,"unsent":false,"question":false,"goTo":null,"latestAt":null,"forgottenAt":null,"speed":1,"sleep":null,
    "settings":{"skipBackMs":10000,"skipForwardMs":30000,"skipSilence":false,"volumeBoost":false,"calmLoud":false,"waitForScene":true,
      "followLastPosition":true,"resumeAfterCall":true,"pauseOnUnplug":true}}""",
).put("record", record.orNull()).put("base", base.orNull()).apply(change)

fun handoff(record: ProgressRecord? = null, base: String? = null, change: JSONObject.() -> Unit = {}): Handoff =
    handoffOf(handoffJson(record?.let { JSONObject(it.toJson()) }, base, change))

/** An ebook with narration, as `narration-place.json` has it. */
val TABLE = JSONObject(File(System.getProperty("bard.narrationPlace")!!).readText()).getJSONObject("packed")
const val A = "E1!OPS/a b.mp3"
const val C = "E1!OPS/c.mp3"
const val ONE = "E1!OPS/one.xhtml"

fun JSONObject.narrated(key: String = "k1", whole: Boolean = false) {
    getJSONObject("book").put("narration", key).put("whole", whole).put(
        "parts",
        JSONArray(
            """[{"fileId":"$A","durationMs":400000,"inside":{"fileId":"E1","at":100,"size":5000,"packed":null,"of":20000}},
            {"fileId":"$C","durationMs":300000,"inside":{"fileId":"E1","at":5100,"size":9000,"packed":4000,"of":20000}}]""",
        ),
    )
}

fun goTo(n: Long, file: String = "f3", ms: Long = 5 * MIN): JSONObject = JSONObject()
    .put("partFileId", file).put("partOffsetMs", ms).put("bookPositionMs", PARTS.indexOf(file) * HOUR + ms).put("n", n)

fun heard(file: String, ms: Long, atMs: Long, finished: Boolean = false) =
    HeardPlace(PARTS, PARTS.indexOf(file), ms, 1.0, atMs, finished)

/** The process ends here. An Error, so that nothing takes it for a failing disk. */
class Killed : Error()

interface Phones {
    /** Told when the file has been replaced. */
    var onWritten: () -> Unit

    /** Nothing can be written now. */
    val full: Boolean

    /** The last write did not succeed, so less is on disk than in memory. */
    val failed: Boolean

    fun open(): Disk
}

/** A folder that can be full, or see the process end, at a named step. */
class TestDisk(val dir: File) : Phones {
    override var onWritten: () -> Unit = {}
    override var failed = false
        private set
    override var full = false

    /** How many times reading fails from now on. */
    var unreadable = 0
    var killAt: String? = null

    /** What `NapStore` has there. */
    var nap: String? = null
    val steps = mutableListOf<String>()

    /** What happens elsewhere while a step is taken. */
    var onStep: (String) -> Unit = {}
    override fun open(): Disk = object : Disk {
        private val folder = folder()
        override fun read(): String? {
            if (unreadable > 0) {
                unreadable--
                throw IOException("the storage does not answer")
            }
            return folder.read()
        }
        override fun setAside() = folder.setAside()
        override fun dropAside() = folder.dropAside()
        override fun write(text: String) {
            failed = true
            folder.write(text)
            failed = false
        }
    }

    private fun folder() = FolderDisk(dir) { step ->
        steps += step
        onStep(step)
        if (step == killAt) {
            killAt = null
            // What was being written may be there in part.
            if (step == "sync") File(dir, "place.new").let { it.writeText(it.readText().take(40)) }
            throw Killed()
        }
        if (full && step == "write") throw IOException("full")
    }
}

/** Google Drive's app folder, as far as [AppFiles] uses it. Gives only the `fields` asked for. */
class MemoryDrive : Http {
    class Entry(val id: String, val name: String, var text: String, var version: String)

    /** What the phone wrote, and what it wrote over. */
    class Write(val text: String, val over: String?, val overText: String?)

    val entries = mutableListOf<Entry>()
    val requests = mutableListOf<HttpRequest>()
    val writes = mutableListOf<Write>()
    var takesMs = 10L

    /** How much longer an answer is on its way back; asked for each. */
    var answerTakesMs: () -> Long = { 0 }
    var token = "t1"

    /** As the phone sends it. */
    var onItsWay: suspend (HttpRequest) -> Unit = {}

    /** Before it is carried out, and after that before the answer arrives. */
    var before: suspend (HttpRequest) -> Unit = {}
    var after: suspend (HttpRequest) -> Unit = {}
    var refuse: (HttpRequest) -> Int? = { null }
    private var changes = 0

    fun version(): String = isoOf(NOON - 2 * HOUR + ++changes * 1000L)

    fun put(text: String, name: String = "progress/b1.json"): String {
        val entry = entries.find { it.name == name } ?: Entry("id${++changes}", name, "", "").also(entries::add)
        entry.text = text
        entry.version = version()
        return entry.version
    }
    fun put(record: ProgressRecord): String = put(record.toJson())

    val entry get() = entries.find { it.name == "progress/b1.json" }
    val record: ProgressRecord? get() = entry?.let { (parseRecord(it.text) as Parsed.Known).record }

    override suspend fun ask(request: HttpRequest): HttpAnswer {
        requests += request
        onItsWay(request)
        delay(takesMs)
        before(request)
        if (request.token != token) return HttpAnswer(401, "")
        refuse(request)?.let { return HttpAnswer(it, "") }
        val answer = answer(request)
        after(request)
        delay(answerTakesMs())
        return answer
    }

    private fun answer(request: HttpRequest): HttpAnswer {
        val (path, query) = (request.url.removePrefix("https://www.googleapis.com") + "?").split("?")
        val asked = query.split("&").filter { "=" in it }
            .associate { it.substringBefore("=") to URLDecoder.decode(it.substringAfter("="), "UTF-8") }
        val upload = path.startsWith("/upload")
        val id = path.removePrefix("/upload").removePrefix("/drive/v3/files").removePrefix("/")
        val entry = entries.find { it.id == id }
        fun shown(e: Entry, fields: String) = JSONObject().also {
            if ("id" in fields) it.put("id", e.id)
            if ("name" in fields) it.put("name", e.name)
            if ("modifiedTime" in fields) it.put("modifiedTime", e.version)
        }
        val fields = asked["fields"] ?: "id,name"
        return when {
            upload && id.isEmpty() -> {
                check(request.method == "POST" && asked["uploadType"] == "multipart")
                val parts = request.body!!.split(Regex("--\\S+\r\n")).drop(1)
                    .map { it.substringAfter("\r\n\r\n").substringBefore("\r\n--").trim() }
                val about = JSONObject(parts[0])
                check(about.getJSONArray("parents").getString(0) == "appDataFolder")
                writes += Write(parts[1], null, null)
                entries += Entry("id${++changes}", about.getString("name"), parts[1], version())
                HttpAnswer(200, shown(entries.last(), fields).toString())
            }
            entry == null && id.isNotEmpty() -> HttpAnswer(404, "")
            upload -> {
                check(request.method == "POST" && request.headers["X-HTTP-Method-Override"] == "PATCH")
                check(asked["uploadType"] == "media")
                writes += Write(request.body!!, entry!!.version, entry.text)
                entry.text = request.body!!
                entry.version = version()
                HttpAnswer(200, shown(entry, fields).toString())
            }
            id.isEmpty() -> {
                check(asked["spaces"] == "appDataFolder")
                val from = asked["pageToken"]?.toInt() ?: 0
                val page = JSONArray(entries.drop(from).take(2).map { shown(it, fields) })
                val list = JSONObject().put("files", page)
                if (from + 2 < entries.size) list.put("nextPageToken", "${from + 2}")
                HttpAnswer(200, list.toString())
            }
            asked["alt"] == "media" -> HttpAnswer(200, entry!!.text)
            else -> HttpAnswer(200, shown(entry!!, fields).toString())
        }
    }
}

val HttpRequest.isWrite get() = method != "GET"

/** Hands out the token that [MemoryDrive] takes, once the old one is cleared. */
class TestGoogle(private val drive: MemoryDrive) : Google {
    var cached = drive.token
    var fails = false
    var takesMs = 0L
    override suspend fun authorize(adds: Boolean): Grant {
        delay(takesMs)
        if (fails) throw IOException("somebody@example.com")
        return Grant(cached, SCOPES, needsUi = false)
    }
    override suspend fun clear(token: String) { cached = drive.token }
}

private object SignedIn : SignOutMark {
    override var signedOut = false
    override var adds = false
}

/** The parts of [Keep] as one process has them; another one on the same [disk] is the process after it. */
class Phone(
    disk: Phones, val clock: TestClock, drive: MemoryDrive, val retry: FakeRetry = FakeRetry(), tables: Tables = NoTables,
) {
    val google = TestGoogle(drive)
    val files = AppFiles(Tokens(google, SignedIn, clock::elapsedMs), drive)
    val store = PlaceStore(disk.open(), clock, tables).also { it.read() }
    val ownership = Ownership(store, clock, retry)
    val sender = Sender(store, files, ownership, clock, retry)
    val look = LookFirst(store, files, ownership)

    /** The player is there now. */
    fun heard(file: String, ms: Long, finished: Boolean = false) =
        heard(file, ms, clock.nowMs(), finished).copy(under = store.state.handoff.forgettingOf(PARTS))
    fun leaves() = ownership.left(clock.elapsedMs())

    /** Bard is opened, the screens take the place and hand [h] over, and Bard leaves. */
    suspend fun handOver(h: Handoff) {
        toScreens()
        ownership.putHandoff(h)
        leaves()
        ownership.leaveDone()
    }

    suspend fun toScreens() {
        ownership.shown()
        check(ownership.returned(ownership.takeBack { null }.id) { null } == null)
    }
}

fun JSONObject.fieldNames(): Set<String> = keys().asSequence().toSet()

/** Whether both say the same, with 1 and 1.0 as one number. */
fun sameJson(a: Any?, b: Any?): Boolean = when (a) {
    is JSONObject -> b is JSONObject && a.fieldNames() == b.fieldNames() && a.fieldNames().all { sameJson(a.get(it), b.get(it)) }
    is JSONArray -> b is JSONArray && a.length() == b.length() && (0 until a.length()).all { sameJson(a.get(it), b.get(it)) }
    is Number -> b is Number && a.toDouble() == b.toDouble()
    else -> a == b
}
