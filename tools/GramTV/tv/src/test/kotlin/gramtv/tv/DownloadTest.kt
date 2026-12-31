package gramtv.tv

import com.sun.net.httpserver.HttpServer as Socket
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress

/** The server's subtitle file over a real connection. */
class DownloadTest {
    private var status = 200
    private var body = ByteArray(0)
    private val socket = Socket.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0).apply {
        createContext("/") { call ->
            // 0: in pieces, without saying how long it is.
            call.sendResponseHeaders(status, 0)
            call.responseBody.use { it.write(body) }
        }
        start()
    }
    private val url = "http://127.0.0.1:${socket.address.port}/s"

    @After
    fun close() = socket.stop(0)

    private fun refused(wanted: Boolean = true) {
        assertThrows(IOException::class.java) { download(url, most = 100_000) { wanted } }
    }

    @Test
    fun `a file comes whole or not at all, and one without end is given up`() {
        body = ByteArray(100_000) { (it % 251).toByte() }
        assertArrayEquals(body, download(url, most = 100_000) { true })
        body = ByteArray(100_001)
        refused()
    }

    @Test
    fun `nothing is read when nobody wants it any more, or the server says no`() {
        body = ByteArray(50_000)
        refused(wanted = false)
        status = 404
        refused()
    }
}
