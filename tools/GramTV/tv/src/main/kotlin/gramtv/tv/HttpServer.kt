package gramtv.tv

import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

private const val CONNECT_MS = 5_000
private const val READ_MS = 10_000

/** The schedule server at [address], over HTTP. [onOwnThread] brings each answer to the controller's thread. */
class HttpServer(private val address: String, private val version: String, private val onOwnThread: (() -> Unit) -> Unit) : Server {
    /** One call at a time, so the server hears them in the order they were made. */
    private val line = Executors.newSingleThreadExecutor()

    override fun next(after: String?, inMs: Long, wake: Boolean, answer: (Answer<Next>) -> Unit) =
        call("next", mapOf("after" to after, "inMs" to inMs, "wake" to wake), answer) { said ->
            when (said.getString("state")) {
                "ready" -> said.getJSONObject("play").let {
                    Next.Ready(Play(it.getString("playId"), it.getString("show"), it.getString("url"), it.optJSONObject("subtitle")?.let(::subtitle)))
                }
                "preparing" -> Next.Preparing(said.getString("show"), said.pause("retryMs", Settings().retryMs))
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
        List(commands?.length() ?: 0) { i -> commands!!.getJSONObject(i).let { Command(it.getString("id"), it.getString("do")) } }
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
                in 200..299 -> JSONObject(http.inputStream.use { it.readBytes() }.decodeToString())
                in 400..499 -> null
                else -> throw IOException("${http.responseCode}")
            }
        } finally {
            http.disconnect()
        }
    }

    private fun subtitle(said: JSONObject) =
        ServerSubtitle(URL(URL(address), said.getString("url")).toString(), said.optBoolean("hearingImpaired"))

    private fun settings(said: JSONObject): Settings {
        val usual = Settings()
        val subtitles = said.optJSONObject("subtitles") ?: JSONObject()
        val card = said.optJSONObject("card") ?: JSONObject()
        return Settings(
            subtitles = subtitles.optBoolean("on", usual.subtitles),
            language = subtitles.optString("language", usual.language),
            preferHearingImpaired = subtitles.optBoolean("preferHearingImpaired", usual.preferHearingImpaired),
            prepareMs = said.pause("prepareMs", usual.prepareMs),
            // These two may be zero: no break, no welcome.
            upNextMs = said.optLong("upNextMs", usual.upNextMs).coerceAtLeast(0),
            welcomeMs = said.optLong("welcomeMs", usual.welcomeMs).coerceAtLeast(0),
            greeting = card.optString("greeting"),
            signature = card.optString("signature"),
            prewarmMs = said.pause("prewarmMs", usual.prewarmMs),
            stallMs = said.pause("stallMs", usual.stallMs),
            retryMs = said.pause("retryMs", usual.retryMs),
            heartbeatMs = said.pause("heartbeatMs", usual.heartbeatMs),
        )
    }

    /** Never zero: nothing here may race. */
    private fun JSONObject.pause(name: String, usual: Long) = optLong(name).takeIf { it > 0 } ?: usual
}
