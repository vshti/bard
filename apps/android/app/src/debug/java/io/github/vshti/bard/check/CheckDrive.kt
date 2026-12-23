package io.github.vshti.bard.check

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

private const val FILES = "https://www.googleapis.com/drive/v3/files"
private val AUDIO = setOf("mp3", "m4b", "m4a", "aac", "ogg", "opus", "flac")

/** Its message is shown on the check screen: a step and a status, never a name or an id. */
class CheckFailure(message: String) : Exception(message)

class AudioFile(val id: String, val bytes: Long) {
    val url get() = "$FILES/$id?alt=media"
}

suspend fun largestAudio(token: String): AudioFile {
    val query = "(mimeType contains 'audio/' or name contains '.m4b' or name contains '.mp3') and trashed=false"
    var largest: AudioFile? = null
    var page: String? = null
    do {
        val next = page?.let { "&pageToken=${encode(it)}" } ?: ""
        val body = getJson(
            "$FILES?q=${encode(query)}&fields=${encode("nextPageToken,files(id,name,size)")}&pageSize=1000$next",
            token,
        )
        val files = body.getJSONArray("files")
        for (file in (0 until files.length()).map(files::getJSONObject)) {
            val isAudio = file.getString("name").substringAfterLast('.', "").lowercase() in AUDIO
            val bytes = file.optLong("size")
            if (isAudio && bytes > (largest?.bytes ?: 0)) largest = AudioFile(file.getString("id"), bytes)
        }
        page = body.optString("nextPageToken").ifEmpty { null }
    } while (page != null)
    return largest ?: throw CheckFailure("audio list: no audio file in this Drive")
}

private suspend fun getJson(url: String, token: String): JSONObject = withContext(Dispatchers.IO) {
    val connection = URL(url).openConnection() as HttpURLConnection
    try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 20_000
        connection.readTimeout = 20_000
        connection.setRequestProperty("Authorization", "Bearer $token")
        val status = connection.responseCode
        if (status != HttpURLConnection.HTTP_OK) throw CheckFailure("audio list: http $status")
        JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
    } catch (_: IOException) {
        throw CheckFailure("audio list: no answer from Drive")
    } finally {
        connection.disconnect()
    }
}

private fun encode(text: String): String = URLEncoder.encode(text, "UTF-8")
