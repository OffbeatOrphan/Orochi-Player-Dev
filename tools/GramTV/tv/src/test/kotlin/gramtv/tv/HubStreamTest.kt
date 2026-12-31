package gramtv.tv

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer as Socket
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress

/** A video over a real connection, from a Hub that answers as the test says. */
class HubStreamTest {
    private val film = ByteArray(300_000) { (it % 251).toByte() }
    @Volatile private var asked: String? = null
    @Volatile private var hub: (HttpExchange) -> Unit = ::parts
    private val socket = Socket.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0).apply {
        createContext("/") { call ->
            asked = call.requestHeaders.getFirst("Range")
            hub(call)
            call.close()
        }
        start()
    }
    private val url = "http://127.0.0.1:${socket.address.port}/k/play/v"
    private val stream = HubStream()

    @After
    fun close() {
        stream.close()
        socket.stop(0)
    }

    private fun HttpExchange.say(status: Int, bytes: ByteArray) {
        sendResponseHeaders(status, bytes.size.toLong())
        responseBody.write(bytes)
    }

    /** As the Hub does it with nearly every copy. */
    private fun parts(call: HttpExchange) {
        val range = asked?.removePrefix("bytes=")?.split('-') ?: return call.say(200, film)
        call.say(206, film.copyOfRange(range[0].toInt(), (range[1].toIntOrNull() ?: film.lastIndex) + 1))
    }

    private fun read(): ByteArray {
        val all = ByteArrayOutputStream()
        val some = ByteArray(10_000)
        while (true) {
            val read = stream.read(some, 0, some.size)
            if (read < 0) return all.toByteArray()
            all.write(some, 0, read)
        }
    }

    /** Why it is of no use to ask again. */
    private fun lost(from: Long) = assertThrows(HubStream.Lost::class.java) { stream.open(url, from, null) }.message.also { stream.close() }

    @Test
    fun `a video from its beginning, from the middle, and a part of it`() {
        assertEquals(300_000L, stream.open(url, 0, null))
        assertEquals(null, asked)
        assertArrayEquals(film, read())

        stream.close()
        assertEquals(100_000L, stream.open(url, 200_000, null))
        assertEquals("bytes=200000-", asked)
        assertArrayEquals(film.copyOfRange(200_000, 300_000), read())

        stream.close()
        assertEquals(500L, stream.open(url, 1_000, 500))
        assertEquals("bytes=1000-1499", asked)
        assertArrayEquals(film.copyOfRange(1_000, 1_500), read())
    }

    @Test
    fun `a copy that only comes from its beginning is lost at once when the middle is asked for`() {
        hub = { it.say(200, film) }
        assertEquals("the Hub can only play this copy from its beginning", lost(from = 200_000))
        assertEquals("from the beginning it plays", 300_000L, stream.open(url, 0, null))
        assertArrayEquals(film, read())
    }

    @Test
    fun `a part behind the end means that the video is cut short`() {
        hub = { it.say(200, film) }
        assertEquals("the video is cut short", lost(from = 300_000))
        hub = { it.sendResponseHeaders(416, -1) }
        assertEquals("the video is cut short", lost(from = 300_000))
    }

    @Test
    fun `another copy or a no is an end, and a Hub in trouble is worth another try`() {
        hub = {
            it.responseHeaders.add("Location", "/k/play/another")
            it.sendResponseHeaders(302, -1)
        }
        assertEquals("the Hub lost this copy", lost(from = 0))
        hub = { it.sendResponseHeaders(404, -1) }
        assertEquals("the Hub answered 404", lost(from = 0))
        hub = { it.sendResponseHeaders(503, -1) }
        val trouble = assertThrows(IOException::class.java) { stream.open(url, 0, null) }
        assertEquals(false, trouble is HubStream.Lost)
    }

    @Test
    fun `a connection that breaks is no end`() {
        hub = {
            it.sendResponseHeaders(200, 300_000)
            it.responseBody.write(film, 0, 50_000)
            it.responseBody.flush()
        }
        stream.open(url, 0, null)
        assertThrows(IOException::class.java) { read() }
    }
}
