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
import kotlin.concurrent.thread

private const val TRIES = 5
private const val PAUSE_MS = 10_000L
private const val LOOK_MS = 100L
private const val MOST_BYTES = 4 * 1024 * 1024
private const val MAX_CUES = 10_000
private const val MAX_ACTIVE_CUES = 8

/**
 * The server's subtitle, read and shown beside the player. Inside the player a file that does not load stops the picture, and one that
 * never ends keeps the episode from ending. Out here the worst it can do is not to appear.
 */
class SideSubtitle(val url: String, private val view: SubtitleView, private val positionMs: () -> Long) {
    private val main = Handler(Looper.getMainLooper())

    @Volatile private var closed = false
    private var lines = emptyList<CuesWithTiming>()
    private var shown = emptyList<Cue>()

    private val loading = thread(name = "subtitle") { load() }

    fun close() {
        closed = true
        loading.interrupt()
        main.removeCallbacksAndMessages(null)
        view.setCues(null)
    }

    private fun load() {
        repeat(TRIES) { tried ->
            try {
                if (tried > 0) Thread.sleep(PAUSE_MS)
                val read = mutableListOf<CuesWithTiming>()
                SubripParser().parse(download(url, MOST_BYTES) { !closed }, OutputOptions.allCues()) {
                    if (read.size < MAX_CUES) read += it
                }
                main.post {
                    lines = read
                    if (!closed) look()
                }
                return
            } catch (e: Exception) {
                // The pause was called off, or the file is not wanted any more.
                if (closed) return
                Log.w("GramTV", "no subtitle from the server: ${redactUrls(e.toString())}")
            }
        }
    }

    private fun look() {
        val now = positionMs() * 1_000
        val cues = lines.asSequence()
            .filter { it.endTimeUs != C.TIME_UNSET && now in it.startTimeUs..<it.endTimeUs }
            .flatMap { it.cues.asSequence() }
            .take(MAX_ACTIVE_CUES)
            .toList()
        if (cues != shown) view.setCues(cues)
        shown = cues
        main.postDelayed(::look, LOOK_MS)
    }
}
