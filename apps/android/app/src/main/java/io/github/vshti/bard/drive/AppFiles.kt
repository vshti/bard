package io.github.vshti.bard.drive

import io.github.vshti.bard.place.timeOf
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** One request to Drive. Not a data class: that would print the token and the text. */
class HttpRequest(
    val method: String,
    val url: String,
    val token: String,
    val headers: Map<String, String> = emptyMap(),
    val body: String? = null,
)

/** [body] is empty when [status] is no success. */
class HttpAnswer(val status: Int, val body: String)

/** No answer came. For a write that says nothing about whether it was carried out. */
class NoAnswer : IOException("no answer from Drive")

interface Http {
    /** Throws [NoAnswer] only. */
    suspend fun ask(request: HttpRequest): HttpAnswer
}

private const val HOST = "https://www.googleapis.com/"

/**
 * Takes requests for Google's API host only, and follows no redirect, so the token goes nowhere else than
 * [base]: Google, or in the demo app the fake Drive that stands in for it. [limitMs] is for connecting and
 * for each wait, [totalMs] for all of it.
 */
class DriveHttp(
    private val limitMs: Int = 20_000,
    private val totalMs: Long = 30_000,
    private val base: String = DRIVE_BASE,
) : Http {
    override suspend fun ask(request: HttpRequest): HttpAnswer {
        require(request.url.startsWith(HOST)) { "not Drive" }
        return withContext(Dispatchers.IO) {
            withTimeoutOrNull(totalMs) {
                val connection = URL("$base/${request.url.removePrefix(HOST)}").openConnection() as HttpURLConnection
                // Reading blocks its thread; only closing the connection from another one ends that.
                val closing = launch(start = CoroutineStart.UNDISPATCHED) {
                    try {
                        awaitCancellation()
                    } finally {
                        connection.disconnect()
                    }
                }
                try {
                    exchange(connection, request)
                } catch (_: IOException) {
                    ensureActive()
                    null // its text can hold the address, and with it a file id
                } finally {
                    closing.cancel()
                }
            }
        } ?: throw NoAnswer()
    }

    private fun exchange(connection: HttpURLConnection, request: HttpRequest): HttpAnswer {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = limitMs
        connection.readTimeout = limitMs
        connection.useCaches = false
        connection.requestMethod = request.method
        connection.setRequestProperty("Authorization", "Bearer ${request.token}")
        for ((name, value) in request.headers) connection.setRequestProperty(name, value)
        if (request.body != null) {
            val bytes = request.body.toByteArray()
            connection.doOutput = true
            // Also keeps Java from sending it a second time by itself when the connection breaks.
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { it.write(bytes) }
        }
        val status = connection.responseCode
        if (status !in 200..299) return HttpAnswer(status, "")
        val bytes = connection.inputStream.use { it.readBytes() }
        // Not every Java says so itself; half a record would look like one that nobody can read.
        if (bytes.size < connection.contentLengthLong) throw IOException("cut off")
        return HttpAnswer(status, String(bytes))
    }
}

/** A file of Bard's own. [Found.version] is Drive's `modifiedTime`, as in the web app's Drive client. */
sealed interface Remote {
    class Found(val text: String, val version: String) : Remote
    data object Missing : Remote

    /** No answer, or none that can be used: also a refused token, a full quota, a server error. */
    data object Unreachable : Remote
}

sealed interface Written {
    class Done(val version: String) : Written

    /** The answer to `mayWrite` was no. Nothing was sent. */
    data object HeldBack : Written

    /** It may be in Drive or not. */
    data object Unknown : Written
}

private const val FILES = "${HOST}drive/v3/files"
private const val UPLOAD = "${HOST}upload/drive/v3/files"
private const val WRITTEN_FIELDS = "fields=id,modifiedTime"

/** Bard's hidden folder in Drive. Nothing is tried a second time here, except after a refused token. */
class AppFiles(private val tokens: Tokens, private val http: Http) {
    private class Entry(val id: String, val version: String)

    /**
     * Drive allows two files of one name, as when two devices store a new book at once. Every device must then use
     * the same one: the one written last (without a time: the oldest), and of equal ones that with the later id.
     * As in the web app's Drive client.
     */
    private val byAge = compareBy<Entry>({ timeOf(it.version) }, { it.id })

    private val entries = ConcurrentHashMap<String, Entry>()

    /** Why there is no result; it goes no further than this class. */
    private class Refused(val status: Int) : Exception()
    private class Held : Exception()

    suspend fun read(name: String): Remote = try {
        val known = entries[name]
        try {
            read(name, known ?: listed(name))
        } catch (e: Refused) {
            if (e.status != 404) throw e
            // Deleted since; there may be another one by now.
            entries.remove(name)
            read(name, listed(name))
        }
    } catch (_: Refused) {
        Remote.Unreachable
    } catch (_: IOException) {
        Remote.Unreachable
    } catch (_: JSONException) {
        Remote.Unreachable
    }

    /** The text first, then its version. If that moved since the one known before, the two may not fit. */
    private suspend fun read(name: String, entry: Entry?): Remote {
        if (entry == null) return Remote.Missing
        var before = entry.version
        repeat(2) {
            val text = ask("GET", "$FILES/${entry.id}?alt=media")
            val version = JSONObject(ask("GET", "$FILES/${entry.id}?$WRITTEN_FIELDS")).getString("modifiedTime")
            entries[name] = Entry(entry.id, version)
            if (version == before) return Remote.Found(text, version)
            before = version
        }
        return Remote.Unreachable
    }

    /** Lists the whole folder, as Drive finds names only by their beginnings. */
    private suspend fun listed(name: String): Entry? {
        val newest = mutableMapOf<String, Entry>()
        var page: String? = null
        do {
            val next = page?.let { "&pageToken=${URLEncoder.encode(it, "UTF-8")}" } ?: ""
            val fields = URLEncoder.encode("nextPageToken,files(id,name,modifiedTime)", "UTF-8")
            val answer = JSONObject(ask("GET", "$FILES?spaces=appDataFolder&pageSize=1000&fields=$fields$next"))
            val files = answer.optJSONArray("files") ?: JSONArray()
            for (file in (0 until files.length()).map(files::getJSONObject)) {
                newest.merge(file.getString("name"), Entry(file.getString("id"), file.optString("modifiedTime"))) { a, b ->
                    maxOf(a, b, byAge)
                }
            }
            page = if (answer.isNull("nextPageToken")) null else answer.getString("nextPageToken")
        } while (page != null)
        entries += newest
        return entries[name]
    }

    /**
     * Call it after [read]: a file that wasn't there is made. [mayWrite] is asked before each request, once
     * the token is there.
     */
    suspend fun write(name: String, text: String, mayWrite: () -> Boolean): Written = try {
        val entry = entries[name]
        val answer = if (entry == null) {
            val limit = "bard-${UUID.randomUUID()}"
            val about = JSONObject().put("name", name).put("parents", JSONArray().put("appDataFolder"))
            val part = "--$limit\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"
            ask(
                "POST", "$UPLOAD?uploadType=multipart&$WRITTEN_FIELDS",
                mapOf("Content-Type" to "multipart/related; boundary=$limit"),
                "$part$about\r\n$part$text\r\n--$limit--", mayWrite,
            )
        } else {
            // Java's own connection knows no PATCH; Google takes it in this header, as its Java client does.
            ask(
                "POST", "$UPLOAD/${entry.id}?uploadType=media&$WRITTEN_FIELDS",
                mapOf("X-HTTP-Method-Override" to "PATCH", "Content-Type" to "application/json; charset=UTF-8"),
                text, mayWrite,
            )
        }
        val made = JSONObject(answer).let { Entry(it.getString("id"), it.getString("modifiedTime")) }
        entries[name] = made
        Written.Done(made.version)
    } catch (_: Held) {
        Written.HeldBack
    } catch (e: Refused) {
        // Deleted since it was read: that is for the next read to weigh.
        if (e.status == 404) entries.remove(name)
        Written.Unknown
    } catch (_: IOException) {
        Written.Unknown
    } catch (_: JSONException) {
        Written.Unknown
    }

    /** The body of the answer. A refused token is replaced once. */
    private suspend fun ask(
        method: String,
        url: String,
        headers: Map<String, String> = emptyMap(),
        body: String? = null,
        mayWrite: () -> Boolean = { true },
    ): String {
        var answer = HttpAnswer(401, "")
        for (force in listOf(false, true)) {
            val token = (tokens.get(force) as? TokenResult.Ok)?.token ?: throw NoAnswer()
            if (!mayWrite()) throw Held()
            answer = http.ask(HttpRequest(method, url, token, headers, body))
            if (answer.status != 401) break
        }
        if (answer.status !in 200..299) throw Refused(answer.status)
        return answer.body
    }
}
