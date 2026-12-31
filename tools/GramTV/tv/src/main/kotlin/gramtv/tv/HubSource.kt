package gramtv.tv

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceException
import androidx.media3.datasource.DataSpec
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy.LoadErrorInfo
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

private const val CONNECT_MS = 8_000

/** The Hub holds a request for up to 45 seconds while it mends a break. Hanging up earlier would lose that. */
private const val READ_MS = 60_000

/**
 * Reads the video from the Hub. Media3's own reader follows every redirect. Here a redirect means that this copy is lost and another one
 * would begin from its start, so it is an end, like every other no.
 */
class HubSource : BaseDataSource(/* isNetwork = */ true) {
    /** Nothing more comes from this address, however often it is asked. */
    class Lost(reason: String) : IOException(reason)

    private var uri: Uri? = null
    private var http: HttpURLConnection? = null
    private var body: InputStream? = null
    private var left = C.LENGTH_UNSET.toLong()
    private var started = false

    override fun open(spec: DataSpec): Long {
        uri = spec.uri
        transferInitializing(spec)
        val http = URL(spec.uri.toString()).openConnection() as HttpURLConnection
        this.http = http
        http.connectTimeout = CONNECT_MS
        http.readTimeout = READ_MS
        http.instanceFollowRedirects = false
        // No compression: it would hide the length.
        http.setRequestProperty("Accept-Encoding", "identity")
        val end = if (spec.length == C.LENGTH_UNSET.toLong()) "" else "${spec.position + spec.length - 1}"
        if (spec.position > 0 || end.isNotEmpty()) http.setRequestProperty("Range", "bytes=${spec.position}-$end")

        val code = http.responseCode
        if (code == 416) throw DataSourceException(PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE)
        if (code in 300..499) throw Lost("the Hub answered $code in the middle of a video")
        if (code !in 200..299) throw IOException("the Hub answered $code")

        // 200 to a question for a part: the whole file comes, from its first byte.
        val skip = if (code == 200) spec.position else 0
        val length = http.contentLengthLong
        if (length in 0..<skip) throw DataSourceException(PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE)
        left = when {
            spec.length != C.LENGTH_UNSET.toLong() -> spec.length
            length >= 0 -> length - skip
            else -> C.LENGTH_UNSET.toLong()
        }
        val body = http.inputStream
        this.body = body
        discard(body, skip)
        started = true
        transferStarted(spec)
        return left
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (left == 0L) return C.RESULT_END_OF_INPUT
        val read = body!!.read(buffer, offset, if (left > 0) minOf(length.toLong(), left).toInt() else length)
        if (read < 0) {
            // Without a length nobody can tell a broken connection from the end.
            if (left > 0) throw IOException("the connection broke off")
            return C.RESULT_END_OF_INPUT
        }
        if (left > 0) left -= read
        bytesTransferred(read)
        return read
    }

    private fun discard(from: InputStream, bytes: Long) {
        val bin = ByteArray(65_536)
        var rest = bytes
        while (rest > 0) {
            val read = from.read(bin, 0, minOf(rest, bin.size.toLong()).toInt())
            if (read < 0) throw IOException("the connection broke off")
            rest -= read
        }
    }

    override fun getUri() = uri

    override fun close() {
        // Hangs up. Closing the stream first would read a whole film to its end.
        http?.disconnect()
        http = null
        body = null
        if (started) {
            started = false
            transferEnded()
        }
    }

    companion object {
        val factory = DataSource.Factory { HubSource() }

        /**
         * Keeps asking while the buffer plays on. How long a picture may stand still is the controller's to say, so nothing gives up
         * here, except where asking again is of no use.
         */
        val patience = object : DefaultLoadErrorHandlingPolicy(Int.MAX_VALUE) {
            override fun getRetryDelayMsFor(info: LoadErrorInfo): Long {
                if (info.exception is Lost) return C.TIME_UNSET
                val usual = super.getRetryDelayMsFor(info)
                return if (usual == C.TIME_UNSET) usual else minOf(usual, 2_000)
            }
        }
    }
}
