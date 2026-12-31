package gramtv.tv

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy.LoadErrorInfo

/** [HubStream] for Media3, whose own reader follows every redirect. */
class HubSource : BaseDataSource(/* isNetwork = */ true) {
    private val stream = HubStream()
    private var uri: Uri? = null
    private var started = false

    override fun open(spec: DataSpec): Long {
        uri = spec.uri
        transferInitializing(spec)
        val length = stream.open(spec.uri.toString(), spec.position, spec.length.takeIf { it != C.LENGTH_UNSET.toLong() })
        started = true
        transferStarted(spec)
        return length ?: C.LENGTH_UNSET.toLong()
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        val read = stream.read(buffer, offset, length)
        if (read < 0) return C.RESULT_END_OF_INPUT
        bytesTransferred(read)
        return read
    }

    override fun getUri() = uri

    override fun close() {
        stream.close()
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
                if (info.exception is HubStream.Lost) return C.TIME_UNSET
                val usual = super.getRetryDelayMsFor(info)
                return if (usual == C.TIME_UNSET) usual else minOf(usual, 2_000)
            }
        }
    }
}
