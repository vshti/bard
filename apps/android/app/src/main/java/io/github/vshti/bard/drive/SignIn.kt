package io.github.vshti.bard.drive

import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Collections
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONException
import org.json.JSONObject

/** So long the listener may take on Google's pages. */
private const val PATIENCE_MS = 10 * 60_000L

/** A browser also opens lines on which it says nothing. */
private const val HEAD_MS = 10_000
private const val LONGEST_HEAD = 16 * 1024

/** [why] is safe to show: the page makes words of it (`signInErrors.ts`). */
class SignInFailed(val why: String) : Exception(why)

private val chance = SecureRandom()
private fun encoded(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
private fun random(bytes: Int) = encoded(ByteArray(bytes).also(chance::nextBytes))

/** RFC 7636 */
fun challengeOf(verifier: String): String = encoded(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))

/**
 * One sign-in in the listener's own browser. Google sends it back to an address on this device (RFC 8252), as in Bard
 * for Windows (`signin.rs`). Made on a thread that may wait, and closed when it isn't wanted any more.
 */
class BrowserSignIn(
    private val key: Key, private val adds: Boolean, private val desk: TokenDesk, private val page: String = GOOGLE_SIGN_IN,
) : AutoCloseable {
    private val server = ServerSocket(0, 8, InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)))
    private val address = "http://127.0.0.1:${server.localPort}"
    private val state = random(24)
    private val verifier = random(48)
    private val lines = Collections.synchronizedSet(mutableSetOf<Socket>())

    /** The page to open in the browser. */
    val url: String = page + "?" + listOf(
        "client_id" to key.id,
        "redirect_uri" to address,
        "response_type" to "code",
        "scope" to (if (adds) SCOPES + ADD_SCOPE else SCOPES).joinToString(" "),
        "access_type" to "offline",
        "prompt" to "consent",
        "code_challenge" to challengeOf(verifier),
        "code_challenge_method" to "S256",
        "state" to state,
    ).joinToString("&") { (name, value) -> "$name=${URLEncoder.encode(value, "UTF-8")}" }

    private class Came(val line: Socket, val code: String?, val error: String)

    /**
     * Waits for the browser to come back, and trades what it brings for tokens, which [take] keeps. The browser is told
     * how all that went. Throws [SignInFailed], and [GoogleFailure] without a connection.
     */
    suspend fun finish(take: suspend (Answer) -> Unit) {
        try {
            withTimeoutOrNull(PATIENCE_MS) { coroutineScope { wait(take) } } ?: throw SignInFailed("timed_out")
        } finally {
            close()
        }
    }

    private suspend fun wait(take: suspend (Answer) -> Unit) = coroutineScope {
        val came = Channel<Came>(1)
        val listening = launch(Dispatchers.IO) {
            while (true) {
                val line = try {
                    server.accept()
                } catch (_: IOException) {
                    break // closed
                }
                lines += line
                launch {
                    val it = try {
                        read(line)
                    } catch (_: IOException) {
                        null
                    }
                    if (it == null || came.trySend(it).isFailure) end(line)
                }
            }
        }
        try {
            val it = came.receive()
            var isDone = false
            try {
                take(trade(it.code ?: throw SignInFailed(it.error)))
                isDone = true
            } finally {
                withContext(NonCancellable + Dispatchers.IO) {
                    if (isDone) say(it.line, 200, "Bard is connected", "You can close this page and go back to Bard.")
                    else say(it.line, 200, "Sign-in didn’t finish", "Close this page and go back to Bard: it says what went wrong.")
                }
            }
        } finally {
            close() // or the two kinds of waiting below would not end
            listening.cancel()
        }
    }

    private suspend fun trade(code: String): Answer {
        val answer = try {
            desk.ask(
                mapOf(
                    "grant_type" to "authorization_code",
                    "code" to code,
                    "client_id" to key.id,
                    "client_secret" to key.secret,
                    "redirect_uri" to address,
                    "code_verifier" to verifier,
                ),
            )
        } catch (e: Denied) {
            throw SignInFailed("token exchange failed (${e.status}): ${e.why}")
        }
        if (answer.refresh == null) throw SignInFailed("token exchange failed: no refresh")
        // The permissions have a box each on Google's page.
        if (answer.scopes?.containsAll(SCOPES) == false) throw SignInFailed("missing_permission")
        return Answer(answer.token, answer.refresh, answer.lastsMs, answer.scopes ?: if (adds) SCOPES + ADD_SCOPE else SCOPES)
    }

    /** Null: it was something else, such as the page's icon, and was answered. */
    private fun read(line: Socket): Came? {
        line.soTimeout = HEAD_MS
        val head = StringBuilder()
        val input = line.getInputStream()
        while (!head.endsWith("\r\n\r\n")) {
            val next = input.read()
            if (next < 0 || head.length >= LONGEST_HEAD) return null
            head.append(next.toChar())
        }
        val (method, target) = head.lineSequence().first().split(' ').takeIf { it.size >= 2 } ?: return null
        val query = queryOf(target.substringAfter('?', ""))
        if (method != "GET" || target.substringBefore('?') != "/" || "code" !in query && "error" !in query) {
            say(line, 404, "Nothing here", "")
            return null
        }
        // Any page in the browser can come here. One that doesn't know the state changes nothing.
        if (query["state"] != state) {
            say(line, 400, "This isn’t the sign-in Bard waits for", "Go back to Bard and start again from there.")
            return null
        }
        val error = query["error"]?.filter { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '_' }?.take(60)
        return Came(line, if (error == null) query["code"] else null, error.orEmpty())
    }

    private fun queryOf(text: String): Map<String, String> = text.split('&').filter(String::isNotEmpty).associate {
        try {
            URLDecoder.decode(it.substringBefore('='), "UTF-8") to URLDecoder.decode(it.substringAfter('=', ""), "UTF-8")
        } catch (_: IllegalArgumentException) {
            "" to ""
        }
    }

    private fun say(line: Socket, status: Int, title: String, text: String) {
        val page = "<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Bard</title>" +
            "<style>body{margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;padding:0 24px;box-sizing:border-box;" +
            "background:#fff;color:#111;font:17px/1.5 system-ui,sans-serif}h1{font-size:26px;margin:0 0 6px}p{margin:0}" +
            "@media(prefers-color-scheme:dark){body{background:#0b0b0d;color:#f4f4f6}}</style><h1>$title</h1><p>$text</p></html>"
        val bytes = page.toByteArray()
        val head = "HTTP/1.1 $status OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${bytes.size}\r\n" +
            "Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n" +
            "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nConnection: close\r\n\r\n"
        try {
            line.getOutputStream().run { write(head.toByteArray() + bytes); flush() }
        } catch (_: IOException) {
            // The browser has gone.
        }
        end(line)
    }

    private fun end(line: Socket) {
        lines -= line
        try {
            line.close()
        } catch (_: IOException) {
            // It is closed.
        }
    }

    override fun close() {
        try {
            server.close()
        } catch (_: IOException) {
            // It is closed.
        }
        synchronized(lines) { lines.toList() }.forEach(::end)
    }
}

private const val APP_FILES = "https://www.googleapis.com/drive/v3/files"

/**
 * Whether [new] reaches the hidden folder in Drive in which Bard keeps the places, as [old] does. Each Google project
 * and each account has one of its own, so with the key of another one all places would seem to be gone. Nothing to
 * compare counts as yes. Throws [GoogleFailure] when Drive can't be asked.
 */
suspend fun reachesSameFolder(http: Http, old: String?, new: String): Boolean {
    if (old == null) return true
    try {
        val some = http.ask(HttpRequest("GET", "$APP_FILES?spaces=appDataFolder&pageSize=1&fields=files(id)", old))
        if (some.status !in 200..299) return true
        val id = JSONObject(some.body).optJSONArray("files")?.optJSONObject(0)?.optString("id").orEmpty()
        if (id.isEmpty()) return true
        return when (http.ask(HttpRequest("GET", "$APP_FILES/$id?fields=id", new)).status) {
            in 200..299 -> true
            403, 404 -> false
            else -> throw GoogleFailure("network")
        }
    } catch (_: IOException) {
        throw GoogleFailure("network")
    } catch (_: JSONException) {
        throw GoogleFailure("network")
    }
}
