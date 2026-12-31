package gramtv.tv

import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

private const val CONNECT_MS = 5_000
private const val READ_MS = 10_000
private const val READ_DEADLINE_MS = 15_000L
private const val MAX_BODY_BYTES = 256 * 1024
private const val MIN_PAUSE_MS = 1_000L
private const val MAX_MS = 3_600_000L
private const val MAX_COMMANDS = 32
private const val MAX_TEXT = 200
private const val MAX_ID = 128

/** The schedule server at [address], over HTTP. [onOwnThread] brings each answer to the controller's thread. */
class HttpServer(private val address: String, private val version: String, private val onOwnThread: (() -> Unit) -> Unit) : Server {
    private val baseUrl = requireNotNull(httpUrl(address)) { "server address must be http(s)" }

    /** One call at a time, so the server hears them in the order they were made. */
    private val line = Executors.newSingleThreadExecutor()

    override fun next(after: String?, inMs: Long, wake: Boolean, answer: (Answer<Next>) -> Unit) =
        call("next", mapOf("after" to after, "inMs" to inMs, "wake" to wake), answer) { said ->
            when (said.getString("state")) {
                "ready" -> said.getJSONObject("play").let {
                    val id = cleanText(it.getString("playId"), MAX_ID).ifEmpty { throw JSONException("empty playId") }
                    val show = cleanText(it.getString("show"), MAX_TEXT)
                    val video = httpUrl(it.getString("url"))?.toString() ?: throw JSONException("bad video url")
                    Next.Ready(Play(id, show, video, it.optJSONObject("subtitle")?.let(::subtitle)))
                }
                "preparing" -> Next.Preparing(cleanText(said.getString("show"), MAX_TEXT), said.pause("retryMs", Settings().retryMs))
                else -> Next.Waiting(said.pause("retryMs", Settings().retryMs))
            }
        }

    override fun event(event: PlayEvent, answer: (Answer<Unit>) -> Unit) = call(
        "event",
        mapOf(
            "playId" to event.playId,
            "event" to event.what,
            "positionMs" to event.positionMs,
            "durationMs" to event.durationMs,
            "reason" to event.reason,
        ),
        answer,
    ) {}

    override fun heartbeat(beat: Heartbeat, answer: (Answer<List<Command>>) -> Unit) = call(
        "heartbeat",
        mapOf(
            "playId" to beat.playId,
            "state" to beat.state,
            "positionMs" to beat.positionMs,
            "durationMs" to beat.durationMs,
            "error" to beat.error,
            "version" to version,
            "done" to beat.done,
        ),
        answer,
    ) { said ->
        val commands = said.optJSONArray("commands")
        val count = minOf(commands?.length() ?: 0, MAX_COMMANDS)
        List(count) { i ->
            commands!!.getJSONObject(i).let {
                Command(cleanText(it.getString("id"), MAX_ID), cleanText(it.getString("do"), 32))
            }
        }
    }

    /** What was said before still gets there. After that nothing is said any more, and nothing answered. */
    fun close() = line.shutdown()

    private fun <T> call(what: String, body: Map<String, Any?>, answer: (Answer<T>) -> Unit, read: (JSONObject) -> T) {
        if (line.isShutdown) return
        line.execute {
            val said = try {
                post(what, JSONObject(body.mapValues { it.value ?: JSONObject.NULL }).toString())?.let { json ->
                    Answer.Given(read(json), json.optJSONObject("settings")?.let(::settings))
                } ?: Answer.Refused
            } catch (_: IOException) {
                Answer.Unreachable
            } catch (_: JSONException) {
                Answer.Unreachable
            }
            onOwnThread { answer(said) }
        }
    }

    /** Null when the server says no. */
    private fun post(what: String, body: String): JSONObject? {
        val http = URL("$address/api/tv/$what").openConnection() as HttpURLConnection
        try {
            http.connectTimeout = CONNECT_MS
            http.readTimeout = READ_MS
            http.instanceFollowRedirects = false
            http.doOutput = true
            http.setRequestProperty("Content-Type", "application/json")
            http.outputStream.use { it.write(body.toByteArray()) }
            return when (http.responseCode) {
                in 200..299 -> JSONObject(readBounded(http, MAX_BODY_BYTES, READ_DEADLINE_MS).decodeToString())
                in 400..499 -> null
                else -> throw IOException("${http.responseCode}")
            }
        } finally {
            http.disconnect()
        }
    }

    private fun subtitle(said: JSONObject): ServerSubtitle? {
        val raw = said.optString("url")
        if (raw.isEmpty() || raw.any { it.isWhitespace() || Character.isISOControl(it) }) return null
        val resolved = try {
            URL(baseUrl, raw)
        } catch (_: IOException) {
            return null
        }
        val safe = httpUrl(resolved.toString())?.takeIf { sameOrigin(baseUrl, it) } ?: return null
        return ServerSubtitle(safe.toString(), said.optBoolean("hearingImpaired"))
    }

    private fun settings(said: JSONObject): Settings {
        val usual = Settings()
        val subtitles = said.optJSONObject("subtitles") ?: JSONObject()
        val card = said.optJSONObject("card") ?: JSONObject()
        return Settings(
            subtitles = subtitles.optBoolean("on", usual.subtitles),
            language = cleanText(subtitles.optString("language", usual.language), 16).ifEmpty { usual.language },
            preferHearingImpaired = subtitles.optBoolean("preferHearingImpaired", usual.preferHearingImpaired),
            prepareMs = said.pause("prepareMs", usual.prepareMs),
            // These two may be zero: no break, no welcome.
            upNextMs = said.optLong("upNextMs", usual.upNextMs).coerceIn(0, MAX_MS),
            welcomeMs = said.optLong("welcomeMs", usual.welcomeMs).coerceIn(0, MAX_MS),
            greeting = cleanText(card.optString("greeting"), MAX_TEXT),
            signature = cleanText(card.optString("signature"), MAX_TEXT),
            prewarmMs = said.pause("prewarmMs", usual.prewarmMs),
            stallMs = said.pause("stallMs", usual.stallMs),
            retryMs = said.pause("retryMs", usual.retryMs),
            heartbeatMs = said.pause("heartbeatMs", usual.heartbeatMs),
        )
    }

    /** Never zero or extreme: nothing here may race or overflow. */
    private fun JSONObject.pause(name: String, usual: Long) = optLong(name).takeIf { it > 0 }?.coerceIn(MIN_PAUSE_MS, MAX_MS) ?: usual
}
