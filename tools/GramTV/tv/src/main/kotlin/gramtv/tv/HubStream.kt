package gramtv.tv

import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection

private const val CONNECT_MS = 8_000

/** The Hub holds a request for up to 45 seconds while it mends a break. Hanging up earlier would lose that. */
private const val READ_MS = 60_000

private const val CUT_SHORT = "the video is cut short"

/**
 * One question to the Hub for a video, or for a part of it. No redirect is followed: it means that this copy is lost and another one would
 * begin from its start, so it is an end, like every other no.
 */
class HubStream {
    /** Nothing more comes from this address, however often it is asked. */
    class Lost(reason: String) : IOException(reason)

    private var http: HttpURLConnection? = null
    private var body: InputStream? = null

    /** The bytes still to come. Null: the Hub does not say. */
    private var left: Long? = null

    /** From this byte on, [length] bytes or up to the end. The answer is how many come, if the Hub says so. */
    fun open(url: String, from: Long, length: Long?): Long? {
        val target = httpUrl(url) ?: throw Lost("not a video address")
        if (from < 0 || (length != null && (length <= 0 || from > Long.MAX_VALUE - length))) throw Lost("not a video range")
        try {
            val http = target.openConnection() as HttpURLConnection
            this.http = http
            http.connectTimeout = CONNECT_MS
            http.readTimeout = READ_MS
            http.instanceFollowRedirects = false
            // No compression: it would hide the length.
            http.setRequestProperty("Accept-Encoding", "identity")
            if (from > 0 || length != null) http.setRequestProperty("Range", "bytes=$from-${length?.let { from + it - 1 } ?: ""}")

            val code = http.responseCode
            if (code in 300..399) throw Lost("the Hub lost this copy")
            if (code == 416) throw Lost(CUT_SHORT)
            if (code in 400..499) throw Lost("the Hub answered $code")
            if (code !in 200..299) throw IOException("the Hub answered $code")

            val announced = http.contentLengthLong.takeIf { it >= 0 }
            // The whole video in place of a part. The Hub does that when the part lies behind the end, and with the few copies it cannot search.
            // To read those up to the part would take longer than a picture may stand still.
            if (code == 200 && from > 0) {
                throw Lost(if (announced != null && announced <= from) CUT_SHORT else "the Hub can only play this copy from its beginning")
            }
            left = length ?: announced
            body = http.inputStream
            return left
        } catch (e: Lost) {
            throw e
        } catch (e: IOException) {
            throw IOException(redactUrls(e.message ?: "the connection broke off"))
        }
    }

    /** How many bytes came, or -1 at the end. */
    fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        val left = left
        if (left == 0L) return -1
        val read = body!!.read(buffer, offset, if (left == null) length else minOf(length.toLong(), left).toInt())
        // Without a length nobody can tell a broken connection from the end.
        if (read < 0 && left != null) throw IOException("the connection broke off")
        if (read > 0 && left != null) this.left = left - read
        return read
    }

    fun close() {
        // Hangs up. Closing the stream first would read a whole film to its end.
        http?.disconnect()
        http = null
        body = null
    }
}
