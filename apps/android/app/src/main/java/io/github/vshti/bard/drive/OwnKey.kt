package io.github.vshti.bard.drive

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.json.JSONObject

/** A key that the listener made at Google, of the type "Desktop app". Not a data class: that would print the secret. */
class Key(val id: String, val secret: String) {
    fun isSame(other: Key?) = other != null && id == other.id && secret == other.secret
}

/** Google's answer with an access token. */
class Answer(val token: String, val refresh: String?, val lastsMs: Long, val scopes: Set<String>?)

/** Google said no, and trying again brings nothing else. [why] is Google's word for it, safe to show. */
class Denied(val why: String, val status: Int) : Exception(why)

/** Where a code or a refresh token becomes an access token. */
interface TokenDesk {
    /** Throws [Denied], or [GoogleFailure] when there is no answer that can be used. */
    suspend fun ask(form: Map<String, String>): Answer
}

private const val LIMIT_MS = 20_000
private const val USUAL_SECONDS = 3_600L
private const val MOST_SECONDS = 24 * 3_600L

/** What an answer of [status] with [text] means. Only Google's short words get out of here. */
fun answerOf(status: Int, text: String): Answer {
    val json = try {
        JSONObject(text)
    } catch (_: JSONException) {
        throw GoogleFailure("network")
    }
    val token = json.optString("access_token")
    if (status in 200..299 && token.isNotEmpty()) {
        return Answer(
            token,
            json.optString("refresh_token").ifEmpty { null },
            json.optLong("expires_in", USUAL_SECONDS).coerceIn(0, MOST_SECONDS) * 1_000,
            json.optString("scope").ifEmpty { null }?.split(' ')?.toSet(),
        )
    }
    if (status !in 400..499 || status == 429) throw GoogleFailure("network")
    throw Denied(json.optString("error").filter { it.isLetterOrDigit() || it == '_' }.take(60).ifEmpty { "unknown" }, status)
}

class WebDesk(private val address: String = GOOGLE_TOKEN) : TokenDesk {
    override suspend fun ask(form: Map<String, String>): Answer = withContext(Dispatchers.IO) {
        val (status, text) = try {
            post(form.entries.joinToString("&") { (name, value) -> "$name=${URLEncoder.encode(value, "UTF-8")}" })
        } catch (_: IOException) {
            throw GoogleFailure("network")
        }
        answerOf(status, text)
    }

    private fun post(body: String): Pair<Int, String> {
        val connection = URL(address).openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = LIMIT_MS
            connection.readTimeout = LIMIT_MS
            connection.useCaches = false
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            val bytes = body.toByteArray()
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { it.write(bytes) }
            val status = connection.responseCode
            val from = if (status in 200..299) connection.inputStream else connection.errorStream
            return status to (from?.use { String(it.readBytes()) } ?: "")
        } finally {
            connection.disconnect()
        }
    }
}

/**
 * The listener's own key and the sign-in made with it, in one text that [readText] and [writeText] keep where nobody
 * can read it. Both use the disk, and so does the first question to this class.
 */
class OwnKey(private val readText: () -> String?, private val writeText: (String) -> Unit) {
    /** One sign-in. Not a data class, as [Key]. */
    class Kept(val key: Key, val refresh: String?, val scopes: Set<String>)

    private var isRead = false
    private var kept: Kept? = null

    @Synchronized
    fun now(): Kept? {
        if (!isRead) kept = readText()?.let(::keptOf)
        isRead = true
        return kept
    }

    val isSignedIn: Boolean get() = now()?.refresh != null

    /** Another key has no sign-in yet: the one that is there belongs to the old key. Throws IOException. */
    @Synchronized
    fun set(key: Key) {
        if (!key.isSame(now()?.key)) keep(Kept(key, null, emptySet()))
    }

    /** Throws IOException. */
    @Synchronized
    fun signedIn(key: Key, refresh: String, scopes: Set<String>) {
        // The browser had it for minutes, and meanwhile another key may have come.
        if (!key.isSame(now()?.key)) throw IOException("the key is another one now")
        keep(Kept(key, refresh, scopes))
    }

    /** The key stays. Throws IOException. */
    @Synchronized
    fun signOut() {
        now()?.takeIf { it.refresh != null }?.let { keep(Kept(it.key, null, emptySet())) }
    }

    /** The disk first: what isn't there isn't so. */
    private fun keep(next: Kept) {
        writeText(
            JSONObject().put("id", next.key.id).put("secret", next.key.secret).put("refresh", next.refresh)
                .put("scopes", next.scopes.joinToString(" ")).toString(),
        )
        kept = next
    }

    private fun keptOf(text: String): Kept? = try {
        val json = JSONObject(text)
        Kept(
            Key(json.getString("id"), json.getString("secret")),
            json.optString("refresh").ifEmpty { null },
            json.optString("scopes").split(' ').filter(String::isNotEmpty).toSet(),
        )
    } catch (_: JSONException) {
        null // then it is asked for again
    }
}

/** A token with less than this left is replaced before it is used. */
private const val MARGIN_MS = 120_000L

/** No waiting helps with these: the access was taken back, or the key deleted at Google. */
private val FOR_GOOD = setOf("invalid_grant", "invalid_client", "unauthorized_client", "deleted_client")

/** Tokens for the listener's own key. [Tokens] asks it one thing at a time. */
class OwnGoogle(private val own: OwnKey, private val desk: TokenDesk, private val nowMs: () -> Long) : Google {
    private class Access(val token: String, val of: OwnKey.Kept, val scopes: Set<String>, val untilMs: Long)

    /** Only for the sign-in it was made with: a newer one can allow more, also where Google gives the same refresh token. */
    @Volatile private var access: Access? = null

    override suspend fun authorize(adds: Boolean): Grant {
        val kept = withContext(Dispatchers.IO) { own.now() }
        val refresh = kept?.refresh ?: return NOBODY
        access?.let { if (it.of === kept && it.untilMs > nowMs() + MARGIN_MS) return Grant(it.token, it.scopes, needsUi = false) }
        val answer = try {
            desk.ask(
                mapOf(
                    "grant_type" to "refresh_token",
                    "client_id" to kept.key.id,
                    "client_secret" to kept.key.secret,
                    "refresh_token" to refresh,
                ),
            )
        } catch (e: Denied) {
            if (e.why in FOR_GOOD) return NOBODY
            throw GoogleFailure("google ${e.status}")
        }
        val scopes = answer.scopes ?: kept.scopes
        access = Access(answer.token, kept, scopes, nowMs() + answer.lastsMs)
        return Grant(answer.token, scopes, needsUi = false)
    }

    /** Whatever [token] is: it can also be one from before this sign-in. */
    override suspend fun clear(token: String) {
        access = null
    }

    override suspend fun forget() {
        access = null
        withContext(Dispatchers.IO) { own.signOut() }
    }

    private companion object {
        val NOBODY = Grant(null, emptySet(), needsUi = true)
    }
}

/** What Google's own sign-in on Android says once its key was deleted in the Google project. */
private const val NO_KEY = "api 10"

/**
 * Until 2027 Bard signed in with Google's own sign-in on Android, and with a key that came with the app. Who did that
 * stays signed in so, until they have signed in with a key of their own: [isOwn].
 */
class EitherGoogle(private val own: Google, private val old: Google, private val isOwn: () -> Boolean) : Google {
    private suspend fun owns() = withContext(Dispatchers.IO) { isOwn() }

    override suspend fun authorize(adds: Boolean): Grant {
        if (owns()) return own.authorize(adds)
        return try {
            old.authorize(adds)
        } catch (e: GoogleFailure) {
            if (e.reason == NO_KEY) Grant(null, emptySet(), needsUi = true) else throw e
        }
    }

    override suspend fun clear(token: String) = if (owns()) own.clear(token) else old.clear(token)

    override suspend fun forget() {
        own.forget()
        old.forget()
    }
}
