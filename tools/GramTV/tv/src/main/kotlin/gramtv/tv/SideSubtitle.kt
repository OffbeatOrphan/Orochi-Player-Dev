package gramtv.tv

import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.text.Cue
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser.OutputOptions
import androidx.media3.extractor.text.subrip.SubripParser
import androidx.media3.ui.SubtitleView
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

private const val TRIES = 5
private const val PAUSE_MS = 10_000L
private const val LOOK_MS = 100L
private const val MOST_BYTES = 4 * 1024 * 1024

/**
 * The server's subtitle, read and shown beside the player. Inside the player a file that does not load stops the picture, and one that
 * never ends keeps the episode from ending. Out here the worst it can do is not to appear.
 */
class SideSubtitle(val url: String, private val view: SubtitleView, private val positionMs: () -> Long) {
    private val main = Handler(Looper.getMainLooper())

    @Volatile private var closed = false
    private var lines = emptyList<CuesWithTiming>()
    private var shown = emptyList<Cue>()

    init {
        thread(name = "subtitle") { load() }
    }

    fun close() {
        closed = true
        main.removeCallbacksAndMessages(null)
        view.setCues(null)
    }

    private fun load() {
        repeat(TRIES) {
            if (closed) return
            try {
                val read = read()
                main.post {
                    lines = read
                    if (!closed) look()
                }
                return
            } catch (e: Exception) {
                Log.w("GramTV", "no subtitle from the server: $e")
                Thread.sleep(PAUSE_MS)
            }
        }
    }

    private fun read(): List<CuesWithTiming> {
        val http = URL(url).openConnection() as HttpURLConnection
        try {
            http.connectTimeout = 5_000
            http.readTimeout = 20_000
            if (http.responseCode != 200) throw IOException("${http.responseCode}")
            if (http.contentLengthLong > MOST_BYTES) throw IOException("far too long")
            val lines = mutableListOf<CuesWithTiming>()
            SubripParser().parse(http.inputStream.readBytes(), OutputOptions.allCues()) { lines += it }
            return lines
        } finally {
            http.disconnect()
        }
    }

    private fun look() {
        val now = positionMs() * 1_000
        val cues = lines.filter { it.endTimeUs != C.TIME_UNSET && now in it.startTimeUs..<it.endTimeUs }.flatMap { it.cues }
        if (cues != shown) view.setCues(cues)
        shown = cues
        main.postDelayed(::look, LOOK_MS)
    }
}
