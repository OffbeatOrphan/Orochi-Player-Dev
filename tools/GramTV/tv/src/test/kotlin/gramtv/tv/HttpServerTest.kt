package gramtv.tv

import com.sun.net.httpserver.HttpServer as Socket
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** The calls of API.md over a real connection, against a server that answers what the test says. */
class HttpServerTest {
    private var status = 200
    private var body = ""
    private val heard = LinkedBlockingQueue<Pair<String, JSONObject>>()
    private val socket = Socket.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0).apply {
        createContext("/") { call ->
            heard += "${call.requestMethod} ${call.requestURI.path}" to JSONObject(call.requestBody.readBytes().decodeToString())
            val bytes = body.toByteArray()
            call.sendResponseHeaders(status, bytes.size.toLong())
            call.responseBody.use { it.write(bytes) }
        }
        start()
    }
    private val server = HttpServer("http://127.0.0.1:${socket.address.port}", version = "42") { it() }

    @After
    fun close() = socket.stop(0)

    private fun <T> said(call: ((Answer<T>) -> Unit) -> Unit): Answer<T> {
        val answers = LinkedBlockingQueue<Answer<T>>()
        call { answers += it }
        return checkNotNull(answers.poll(10, TimeUnit.SECONDS)) { "no answer" }
    }

    private fun sent() = heard.remove().let { (line, json) -> line to json.keys().asSequence().associateWith { plain(json.get(it)) } }

    private fun plain(value: Any): Any? = when (value) {
        JSONObject.NULL -> null
        is JSONArray -> List(value.length()) { i -> value.get(i) }
        else -> value
    }

    @Test
    fun `what plays next`() {
        body = """{"state": "ready", "new": 1, "play": {"playId": "p7", "show": "Harbor Lights", "season": 1, "episode": 2,
            "title": "Fog", "url": "http://192.0.2.1:1337/k/play/v?path=x", "subtitle": null},
            "settings": {"subtitles": {"on": false, "language": "en", "preferHearingImpaired": false},
            "prepareMs": 9000, "prewarmMs": 1000, "upNextMs": 0, "welcomeMs": 0, "card": {"greeting": "Good morning!", "signature": "Love, me"}, "stallMs": 2000, "retryMs": 3000, "heartbeatMs": 4000}}"""
        val play = Play("p7", "Harbor Lights", "http://192.0.2.1:1337/k/play/v?path=x")
        assertEquals(
            Answer.Given(Next.Ready(play), Settings(
                    subtitles = false, preferHearingImpaired = false, prepareMs = 9000, prewarmMs = 1000, upNextMs = 0, welcomeMs = 0,
                    greeting = "Good morning!", signature = "Love, me", stallMs = 2000, retryMs = 3000, heartbeatMs = 4000,
                )),
            said { server.next("p6", 60_000, true, it) },
        )
        assertEquals("POST /api/tv/next" to mapOf("after" to "p6", "inMs" to 60_000, "wake" to true), sent())

        val home = "http://127.0.0.1:${socket.address.port}"
        for (url in listOf("/api/tv/subtitle/p7", "$home/api/tv/subtitle/p7")) {
            body = """{"state": "ready", "play": {"playId": "p7", "show": "Harbor Lights", "url": "${play.url}",
                "subtitle": {"url": "$url", "hearingImpaired": true}}}"""
            val subtitle = ServerSubtitle("$home/api/tv/subtitle/p7", hearingImpaired = true)
            assertEquals(Answer.Given(Next.Ready(play.copy(subtitle = subtitle)), null), said { server.next(null, 0, false, it) })
            heard.clear()
        }

        body = """{"state": "preparing", "show": "Harbor Lights", "retryMs": 2500}"""
        assertEquals(Answer.Given(Next.Preparing("Harbor Lights", 2500), null), said { server.next(null, 0, false, it) })
        assertEquals("null is said, not left out", mapOf("after" to null, "inMs" to 0, "wake" to false), sent().second)

        body = """{"state": "waiting", "retryMs": 15000, "settings": {}}"""
        assertEquals("what is missing has its default", Answer.Given(Next.Waiting(15000), Settings()), said { server.next(null, 0, false, it) })
    }

    @Test
    fun `how long a break may be is the server's to say`() {
        body = """{"state": "waiting", "retryMs": 15000, "settings": {"upNextMs": 900000, "welcomeMs": -1}}"""
        assertEquals(Answer.Given(Next.Waiting(15000), Settings(upNextMs = 900_000, welcomeMs = 0)), said { server.next(null, 0, false, it) })
    }

    @Test
    fun `closed, it still tells what it was given before, and nothing after`() {
        body = "{}"
        val answers = LinkedBlockingQueue<Answer<Unit>>()
        server.event(PlayEvent("p7", "ended", 5, 5)) { answers += it }
        server.close()
        server.event(PlayEvent("p8", "started", 0, 5)) { answers += it }
        assertEquals(Answer.Given(Unit, null), answers.poll(10, TimeUnit.SECONDS))
        assertEquals(null, answers.poll(300, TimeUnit.MILLISECONDS))
        assertEquals(1, heard.size)
    }

    @Test
    fun `what happened`() {
        body = "{}"
        assertEquals(Answer.Given(Unit, null), said { server.event(PlayEvent("p7", "failed", 5, null, "the picture stood still"), it) })
        assertEquals(
            "POST /api/tv/event" to
                mapOf("playId" to "p7", "event" to "failed", "positionMs" to 5, "durationMs" to null, "reason" to "the picture stood still"),
            sent(),
        )
    }

    @Test
    fun `the heartbeat and the page's buttons`() {
        body = """{"commands": [{"id": "c1", "do": "skip"}], "settings": {"heartbeatMs": 0, "retryMs": -5}}"""
        val beat = Heartbeat("p7", "playing", 5, 100, null, listOf("c0"))
        assertEquals(
            "a server that asks for no pause gets the usual one",
            Answer.Given(listOf(Command("c1", "skip")), Settings()),
            said { server.heartbeat(beat, it) },
        )
        assertEquals(
            "POST /api/tv/heartbeat" to
                mapOf(
                    "playId" to "p7", "state" to "playing", "positionMs" to 5, "durationMs" to 100, "error" to null, "version" to "42",
                    "done" to listOf("c0"),
                ),
            sent(),
        )
    }

    @Test
    fun `a no is not an absence`() {
        val event = PlayEvent("p7", "started", 0, null)
        status = 404
        assertEquals(Answer.Refused, said { server.event(event, it) })
        status = 500
        assertEquals(Answer.Unreachable, said { server.event(event, it) })
        status = 200
        body = "<html>"
        assertEquals("something else answers there", Answer.Unreachable, said { server.next(null, 0, true, it) })
        body = """{"state": "ready"}"""
        assertEquals(Answer.Unreachable, said { server.next(null, 0, true, it) })
        socket.stop(0)
        assertEquals(Answer.Unreachable, said { server.event(event, it) })
    }
}
